import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { assertPathInside, DataPlatformRollbackError } from './dataPlatformTransfer.ts';
import { pathExists, renamePathWithWindowsRetry, toErrorMessage } from './ipcSharedUtils.ts';
import { broadcastSyncProgressToWindows } from './dataPlatformModelCommon.ts';

export const SYNC_RUN_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

/** 校验同步事务 runId，拒绝不安全字符与过长标识。 */
export function normalizeSyncRunId(value: string, errorMessage: string): string {
  if (typeof value !== 'string' || !SYNC_RUN_ID_PATTERN.test(value)) throw new Error(errorMessage);
  return value;
}

/** 校验必填业务上下文标识（非空且不超过上限长度）。 */
export function normalizeRequiredSyncContextKey(value: string, maxLength: number, errorMessage: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(errorMessage);
  return value.trim();
}

/** 校验可选业务上下文标识（允许 null/undefined，非空时须匹配安全模式）。 */
export function normalizeOptionalSyncContextKey(
  value: string | null | undefined,
  pattern: RegExp,
  errorMessage: string,
): string | null {
  if (value === null || value === undefined) return null;
  const normalized = value.trim();
  if (!pattern.test(normalized)) throw new Error(errorMessage);
  return normalized;
}

/** 生成统一的 AbortSignal 中止守卫函数。 */
export function createSyncAbortGuard(message: string): (signal: AbortSignal) => void {
  return (signal: AbortSignal) => {
    if (signal.aborted) throw new Error(message);
  };
}

/** 延迟加载 Electron BrowserWindow 并向全部未销毁窗口广播同步进度（纯 Node 单测安全）。 */
export function createLazyElectronProgressBroadcaster(channel: string): (payload: unknown) => void {
  let loader: (() => Promise<typeof import('electron').BrowserWindow>) | null = null;
  return (payload: unknown) => {
    const loadWindow = loader ??= async () => (await import('electron')).BrowserWindow;
    void loadWindow()
      .then((Win) => broadcastSyncProgressToWindows(() => Win.getAllWindows(), channel, payload))
      .catch(() => undefined);
  };
}

/** 构造安全的 staging/downloads 暂存文件路径列表并逐项校验越界。 */
export function createStagedDownloadEntries<TPlan extends { relativePath: string }>(
  stagingRoot: string,
  downloads: readonly TPlan[],
  label: string,
): Array<{ plan: TPlan; stagedPath: string }> {
  return downloads.map((plan) => {
    const stagedPath = path.join(stagingRoot, 'downloads', ...plan.relativePath.split('/'));
    assertPathInside(stagingRoot, stagedPath, label);
    return { plan, stagedPath };
  });
}

export type KeyedSerialQueueEnqueueOptions = {
  signal?: AbortSignal;
  createAbortError?: () => unknown;
  throwBeforeEnqueue?: boolean;
};

/** 按键串行队列：同键事务 FIFO 串行，排队期取消立即拒绝且不启动回调，在途事务等待清理完成。 */
export function createKeyedSerialQueue() {
  const queues = new Map<string, Promise<void>>();
  return {
    enqueue<T>(queueKey: string, run: () => Promise<T>, options: KeyedSerialQueueEnqueueOptions = {}): Promise<T> {
      const { signal } = options;
      const getAbortError = (): unknown => (options.createAbortError ? options.createAbortError() : signal?.reason);
      if (options.throwBeforeEnqueue && signal?.aborted) return Promise.reject(getAbortError());
      let started = false;
      const result = (queues.get(queueKey) ?? Promise.resolve()).then(() => {
        if (signal?.aborted) throw getAbortError();
        started = true;
        return run();
      });
      const completion = result.then(() => undefined, () => undefined);
      queues.set(queueKey, completion);
      void completion.then(() => { if (queues.get(queueKey) === completion) queues.delete(queueKey); });
      if (!signal) return result;
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => { if (!started) reject(getAbortError()); };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
        result.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    },
  };
}

export type ActiveSyncTask<TContext> = {
  runId: string;
  context: TContext;
  scopeKey: string;
  forceRefresh: boolean;
  controller: AbortController;
  promise: Promise<void>;
};

export type DataPlatformSyncSessionOptions<TContext extends object, TProgress extends object> = {
  getScopeKey: (context: TContext) => string;
  execute: (context: TContext, runId: string, signal: AbortSignal) => Promise<unknown>;
  broadcastProgress: (progress: TProgress) => void;
  isForceRefresh?: (context: TContext) => boolean;
  withForceRefresh?: (context: TContext, forceRefresh: boolean) => TContext;
  cloneContext?: (context: TContext) => TContext;
  cloneProgress?: (progress: TProgress) => TProgress;
  /** 复用未中止的同范围在途任务时是否保留原 lastContext，避免被忽略的重复调用覆写重试目标。 */
  preserveLastContextOnReuse?: boolean;
};

/** 泛型数据中台同步会话状态机：单活复用、强制刷新升级、切范围取消排队、进度广播与 reset/dispose。 */
export function createDataPlatformSyncSession<TContext extends object, TProgress extends object>(
  options: DataPlatformSyncSessionOptions<TContext, TProgress>,
) {
  const isForceRefresh = options.isForceRefresh ?? (() => false);
  const withForceRefresh = options.withForceRefresh ?? ((context: TContext) => context);
  const cloneContext = options.cloneContext ?? ((context: TContext) => ({ ...context }));
  const cloneProgress = options.cloneProgress ?? ((progress: TProgress) => ({ ...progress }));

  let active: ActiveSyncTask<TContext> | null = null;
  let queued: TContext | null = null;
  let latestProgress: TProgress | null = null;
  let lastContext: TContext | null = null;
  let shuttingDown = false;

  const launch = (context: TContext): boolean => {
    if (shuttingDown || active) return false;
    const runId = randomUUID();
    const controller = new AbortController();
    const promise = options.execute(context, runId, controller.signal)
      .then(() => undefined, () => undefined)
      .finally(() => {
        if (active?.runId === runId) active = null;
        const nextQueued = queued;
        queued = null;
        if (!shuttingDown && nextQueued) launch(nextQueued);
      });
    active = { runId, context, scopeKey: options.getScopeKey(context), forceRefresh: isForceRefresh(context), controller, promise };
    return true;
  };

  return {
    isShuttingDown: () => shuttingDown,
    getActive: () => active,
    getQueued: () => queued,
    mergeQueuedForceRefresh(context: TContext): TContext {
      if (queued && isForceRefresh(queued) && options.getScopeKey(queued) === options.getScopeKey(context)) {
        return withForceRefresh(context, true);
      }
      return context;
    },
    recordLastContext(context: TContext): void { lastContext = cloneContext(context); },
    start(rawContext: TContext): boolean {
      if (shuttingDown) return false;
      const context = this.mergeQueuedForceRefresh(rawContext);
      const scopeKey = options.getScopeKey(context);
      const wantsForce = isForceRefresh(context);
      if (active) {
        if (active.scopeKey === scopeKey && (!wantsForce || active.forceRefresh)) {
          if (active.controller.signal.aborted) {
            queued = context;
            lastContext = cloneContext(withForceRefresh(context, active.forceRefresh));
          } else {
            queued = null;
            if (!options.preserveLastContextOnReuse) {
              lastContext = cloneContext(withForceRefresh(context, active.forceRefresh));
            }
          }
          return true;
        }
        lastContext = cloneContext(context);
        queued = context;
        if (!active.controller.signal.aborted) active.controller.abort();
        return true;
      }
      lastContext = cloneContext(context);
      return launch(context);
    },
    retry(restart?: (context: TContext) => boolean): boolean {
      if (active || !lastContext || shuttingDown) return false;
      return restart ? restart(cloneContext(lastContext)) : launch(cloneContext(lastContext));
    },
    cancel(includeQueuedInReturn = false): boolean {
      const requested = active !== null || (includeQueuedInReturn && queued !== null);
      queued = null;
      active?.controller.abort();
      return requested;
    },
    clearRetryContext(): void { lastContext = null; queued = null; },
    async reset(): Promise<void> {
      this.clearRetryContext();
      const current = active;
      current?.controller.abort();
      if (current) await current.promise;
      latestProgress = null;
    },
    async dispose(): Promise<void> {
      shuttingDown = true;
      queued = null;
      const current = active;
      if (!current) return;
      current.controller.abort();
      await current.promise;
    },
    getLatestProgress: () => (latestProgress ? cloneProgress(latestProgress) : null),
    updateProgress(progress: TProgress): void {
      const snapshot = cloneProgress(progress);
      latestProgress = snapshot;
      options.broadcastProgress(cloneProgress(snapshot));
    },
  };
}

export type StagedPromotionItem = {
  label: string;
  target: string;
  staged: string;
  backup: string;
  recursive?: boolean;
};

export type PromoteStagedBatchOptions<TItem extends StagedPromotionItem> = {
  items: readonly TItem[];
  signal?: AbortSignal;
  assertNotAborted?: (signal: AbortSignal) => void;
  exists?: (targetPath: string) => Promise<boolean>;
  prepareTarget?: (item: TItem) => Promise<void>;
  prepareBackup?: (item: TItem) => Promise<void>;
  beforeMoveStaged?: (item: TItem) => Promise<void>;
  removeTargetOnRollback?: (item: TItem) => Promise<void>;
  prepareRestoreOnRollback?: (item: TItem) => Promise<void>;
  formatRollbackItemError?: (item: TItem, rollbackError: unknown) => string;
  formatRollbackError: (error: unknown, rollbackErrors: readonly string[]) => {
    message: string;
    includeCause?: boolean;
  };
};

/** 原子批次推广引擎：逐项备份并移入 staging 产物，失败时严格逆序清理与恢复，回滚不完整抛 DataPlatformRollbackError。 */
export async function promoteStagedBatchWithRollback<TItem extends StagedPromotionItem>(
  options: PromoteStagedBatchOptions<TItem>,
): Promise<void> {
  const exists = options.exists ?? pathExists;
  const prepareTarget = options.prepareTarget ?? (async (item) => { await fs.mkdir(path.dirname(item.target), { recursive: true }); });
  const prepareBackup = options.prepareBackup ?? (async (item) => { await fs.mkdir(path.dirname(item.backup), { recursive: true }); });
  const removeTarget = options.removeTargetOnRollback ?? (async (item) => {
    await fs.rm(item.target, { recursive: item.recursive === true, force: true });
  });
  const formatItemError = options.formatRollbackItemError
    ?? ((item: TItem, rollbackError: unknown) => `${item.label}：${toErrorMessage(rollbackError)}`);
  const states = options.items.map((item) => ({ item, previousMoved: false, stagedMoved: false }));
  try {
    for (const state of states) {
      if (options.signal && options.assertNotAborted) options.assertNotAborted(options.signal);
      await prepareTarget(state.item);
      if (await exists(state.item.target)) {
        await prepareBackup(state.item);
        await renamePathWithWindowsRetry(state.item.target, state.item.backup);
        state.previousMoved = true;
      }
      if (options.beforeMoveStaged) await options.beforeMoveStaged(state.item);
      await renamePathWithWindowsRetry(state.item.staged, state.item.target);
      state.stagedMoved = true;
    }
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const state of [...states].reverse()) {
      try {
        if (state.stagedMoved && await exists(state.item.target)) await removeTarget(state.item);
        if (state.previousMoved && await exists(state.item.backup)) {
          if (options.prepareRestoreOnRollback) await options.prepareRestoreOnRollback(state.item);
          await renamePathWithWindowsRetry(state.item.backup, state.item.target);
        }
      } catch (rollbackError) {
        rollbackErrors.push(formatItemError(state.item, rollbackError));
      }
    }
    if (rollbackErrors.length > 0) {
      const formatted = options.formatRollbackError(error, rollbackErrors);
      throw new DataPlatformRollbackError(formatted.message, formatted.includeCause ? { cause: error } : undefined);
    }
    throw error;
  }
}
