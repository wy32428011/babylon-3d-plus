import type { PublishedAssetCache } from '../runtime/assets/publishedAssetCache.ts';
import { parsePublishedReleaseManifest } from './publishedReleaseManifest.ts';
import { prefetchPublishedReleaseFiles, type PublishedReleaseCacheState } from './publishedReleasePrefetch.ts';
import { installPublishedResponseCache, type PublishedResponseCacheSession } from './publishedResponseCache.ts';
import { openPublishedReleaseStorage } from './publishedReleaseStorage.ts';
import { withPublishedCacheSetupBudget } from './publishedCacheSetup.ts';

type ReleaseConfig = { cacheRevision?: string; cacheManifest?: string };
type StateListener = (state: PublishedReleaseCacheState) => void;
type PreparePublishedReleaseCacheOptions = {
  prefetchIdleDelayMs?: number;
  openStorage?: typeof openPublishedReleaseStorage;
  installResponseCache?: typeof installPublishedResponseCache;
};

const PREFETCH_IDLE_DELAY_MS = 1_500;

function waitForIdlePrefetchWindow(signal: AbortSignal, delayMs = PREFETCH_IDLE_DELAY_MS): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (delayMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      const requestIdle = (globalThis as typeof globalThis & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }).requestIdleCallback;
      if (typeof requestIdle === 'function') {
        requestIdle(() => resolve(), { timeout: 1_000 });
      } else {
        resolve();
      }
    }, delayMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** 清单、容量准入与两种持久存储共享一个完成状态；失败始终允许普通 Viewer 继续运行。 */
export async function preparePublishedReleaseCache(config: ReleaseConfig, baseUrl: string, signal: AbortSignal,
  onState?: StateListener, options?: PreparePublishedReleaseCacheOptions) {
  if (!config.cacheManifest || !config.cacheRevision) return null;
  const openStorage = options?.openStorage ?? openPublishedReleaseStorage;
  const installResponseCache = options?.installResponseCache ?? installPublishedResponseCache;
  const prefetchIdleDelayMs = options?.prefetchIdleDelayMs ?? PREFETCH_IDLE_DELAY_MS;
  let warningReported = false;
  let disposed = false;
  const publish = (state: PublishedReleaseCacheState) => {
    if (disposed || signal.aborted) return;
    const snapshot = Object.freeze({ ...state });
    (globalThis as typeof globalThis & { __ZENDING_RELEASE_CACHE__?: PublishedReleaseCacheState }).__ZENDING_RELEASE_CACHE__ = snapshot;
    onState?.(snapshot);
    if (snapshot.phase === 'partial' && !warningReported) {
      warningReported = true;
      console.warn('[Viewer cache] 发布缓存未全部完成，已缓存的模型、环境模型和天空盒仍可复用。', snapshot);
    }
  };
  let state: PublishedReleaseCacheState = { phase: 'checking', completedFiles: 0, totalFiles: 0, completedBytes: 0, totalBytes: 0 };
  publish(state);
  const cleanup: Array<() => void> = [];
  let responseSession: PublishedResponseCacheSession | null = null;
  try {
    // 首屏前只读取发布清单并建立轻量存储租约；Service Worker 注册/接管与全量缓存扫描全部延后至首帧后后台执行。
    const { manifest, lifetime } = await withPublishedCacheSetupBudget(signal, async setupSignal => {
      const response = await fetch(new URL(config.cacheManifest!, baseUrl), { cache: 'no-store', signal: setupSignal });
      if (!response.ok) throw new Error(`读取发布缓存清单失败：HTTP ${response.status}。`);
      const manifest = parsePublishedReleaseManifest(await response.json(), baseUrl, config.cacheRevision!);
      setupSignal.throwIfAborted();
      state = { ...state, totalFiles: manifest.files.length, totalBytes: manifest.totalBytes }; publish(state);
      const lifetime = await openStorage(baseUrl, manifest, setupSignal);
      cleanup.push(() => lifetime.dispose());
      setupSignal.throwIfAborted();
      return { manifest, lifetime };
    });
    const resources = new Map(manifest.files.filter(file => file.storage === 'asset')
      .map(file => [file.url, { sha256: file.sha256, size: file.size }]));
    let started = false;
    return {
      resources, rawStore: lifetime.rawStore,
      prefetch(cache: PublishedAssetCache, verifyVersion: () => Promise<void>): void {
        if (started || disposed || signal.aborted) return;
        started = true;
        void (async () => {
          await waitForIdlePrefetchWindow(signal, prefetchIdleDelayMs);
          if (disposed || signal.aborted) return;
          const capacity = await lifetime.evaluatePrefetchAdmission(signal);
          if (disposed || signal.aborted) return;
          if (!capacity.admitted) {
            state = { ...state, phase: 'partial', reason: capacity.reason };
            await lifetime.markComplete(state);
            publish(state);
            return;
          }
          const session = await installResponseCache(baseUrl, manifest, signal);
          // 卸载竞态保护：若在等待 SW 安装期间已调用 dispose() 或 signal 中止，立即释放新建会话防泄漏。
          if (disposed || signal.aborted) {
            session.dispose();
            return;
          }
          responseSession = session;
          const reason = capacity.reason ?? session.reason;
          state = await prefetchPublishedReleaseFiles(manifest.files, async file => {
            if (file.storage === 'response') return responseSession?.available ? responseSession.ensure(file) : false;
            const loaded = await cache.fetch(file.url, { signal });
            if (!loaded.ok) throw new Error(`缓存发布资源失败：HTTP ${loaded.status}，${file.path}`);
            await loaded.body?.cancel();
            return cache.hasResource(file.url);
          }, signal, next => {
            // 文件补齐后还需版本复核及完成记录提交，不能提前向界面报告 ready。
            state = { ...next, phase: 'caching', reason: next.reason ?? reason }; publish(state);
          });
          if (disposed || signal.aborted) return;
          await verifyVersion();
          if (disposed || signal.aborted) return;
          state = { ...state, reason: state.phase === 'ready' ? undefined : reason ?? state.reason };
          await lifetime.markComplete(state);
          publish(state);
        })().catch(error => {
          if (disposed || signal.aborted) return;
          state = { ...state, phase: 'partial', reason: error instanceof Error ? error.message : '发布资源缓存未完成。' };
          publish(state);
        });
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        const currentSession = responseSession;
        responseSession = null;
        currentSession?.dispose();
        lifetime.dispose();
      },
    };
  } catch (error) {
    for (const dispose of cleanup.reverse()) dispose();
    signal.throwIfAborted();
    publish({ ...state, phase: 'partial', reason: error instanceof Error ? error.message : '完整缓存不可用。' });
    return null;
  }
}
