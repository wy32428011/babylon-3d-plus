import { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';
import { configureLocalBabylonDecoders } from '../../runtime/babylon/localDecoderConfiguration';
import type { PublishedCacheStore } from '../../runtime/assets/publishedAssetCache.ts';
import { hashPublishedBytes } from '../../runtime/assets/publishedBlobHash.ts';
import {
  installBabylonDecodeCacheWrappers,
  type BabylonDecodeCacheWrappersHandle,
  type BabylonDecodeKind,
} from '../../player/publishedBabylonCache';

export const EDITOR_DECODE_CACHE_DATABASE = 'zending-editor-decoded-assets-v1';
export const EDITOR_DECODE_CACHE_SCHEMA_VERSION = 'editor-decode-v1';
export const EDITOR_DECODE_CACHE_MAX_BYTES = 512 * 1024 * 1024;
export const EDITOR_DECODE_CACHE_MAX_ENTRY_BYTES = 128 * 1024 * 1024;
export const EDITOR_DECODE_CACHE_MAX_ENTRIES = 2048;
export const EDITOR_DECODE_CACHE_LOCAL_STORAGE_KEY = 'zending:editor:decodeCache';

const MAX_PENDING_WRITE_BYTES = 64 * 1024 * 1024;
const OPEN_TIMEOUT_MS = 10_000;
const TRANSACTION_IDLE_TIMEOUT_MS = 30_000;
const TOUCH_BATCH_DELAY_MS = 150;

type LruMetadata = { key: string; bytes: number; usedAt: number };
type WatchRequest = <T>(request: IDBRequest<T>, onSuccess?: (result: T) => void) => void;

export type EditorDecodedStoreOptions = {
  databaseName?: string;
  maxBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
};

export type EditorBabylonDecodeCacheOptions = {
  /** 显式开关；false 时跳过安装（便于 A/B 对比）。 */
  enabled?: boolean;
  databaseName?: string;
  maxBytes?: number;
  maxEntryBytes?: number;
  maxEntries?: number;
  /** 可覆盖解码器版本用于隔离测试，默认严格绑定 AbstractEngine.Version。 */
  decoderVersion?: string;
  /** 可选自定义存储（如单元测试内存实现），省略时使用独立 IndexedDB 库。 */
  store?: PublishedCacheStore;
};

export type EditorBabylonDecodeCacheMetrics = Readonly<{
  hits: number;
  misses: number;
  writes: number;
  writeSkips: number;
  storageFailures: number;
  hashFailures: number;
  dracoHits: number;
  dracoMisses: number;
  meshoptHits: number;
  meshoptMisses: number;
  ktx2Hits: number;
  ktx2Misses: number;
}>;

export type EditorBabylonDecodeCacheDiagnostics = Readonly<{
  installed: boolean;
  enabled: boolean;
  disableReason: string | null;
  storageAvailable: boolean;
  databaseName: string;
  schemaVersion: string;
  decoderVersion: string;
  maxBytes: number;
  maxEntryBytes: number;
  maxEntries: number;
  pendingWriteCount: number;
  pendingWriteBytes: number;
  leaseCount: number;
  metrics: EditorBabylonDecodeCacheMetrics;
}>;

export type EditorBabylonDecodeCacheHandle = {
  readonly active: boolean;
  readonly disableReason: string | null;
  flushPendingWrites(): Promise<void>;
  getDiagnostics(): EditorBabylonDecodeCacheDiagnostics;
  dispose(): void;
};

export type EditorBabylonDecodeCacheLease = {
  readonly active: boolean;
  readonly disableReason: string | null;
  flushPendingWrites(): Promise<void>;
  getDiagnostics(): EditorBabylonDecodeCacheDiagnostics;
  release(): void;
};

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
}

function isDisabledFlag(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '0' || normalized === 'false' || normalized === 'off' || normalized === 'disabled';
}

function isTruthyFlag(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on';
}

function readViteEnvValue(name: string): string | undefined {
  const env = (import.meta as ImportMeta & { env?: Record<string, unknown> }).env;
  const value = env?.[name];
  return typeof value === 'string' ? value : undefined;
}

function readNodeEnvValue(name: string): string | undefined {
  const globalProcess = (globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  }).process;
  return globalProcess?.env?.[name];
}

/** 判定编辑器持久化解码缓存是否被显式关闭或当前宿主不支持 IndexedDB。 */
export function resolveEditorBabylonDecodeCacheDisableReason(
  options: Pick<EditorBabylonDecodeCacheOptions, 'enabled' | 'store'> = {},
): string | null {
  if (options.enabled === false) return 'option-disabled';
  if (
    isTruthyFlag(readViteEnvValue('VITE_DISABLE_EDITOR_DECODE_CACHE'))
    || isDisabledFlag(readViteEnvValue('VITE_EDITOR_DECODE_CACHE'))
    || isDisabledFlag(readNodeEnvValue('ZENDING_EDITOR_DECODE_CACHE'))
    || isTruthyFlag(readNodeEnvValue('ZENDING_DISABLE_EDITOR_DECODE_CACHE'))
  ) {
    return 'env-disabled';
  }
  try {
    if (isDisabledFlag(globalThis.localStorage?.getItem(EDITOR_DECODE_CACHE_LOCAL_STORAGE_KEY))) {
      return 'local-storage-disabled';
    }
  } catch {
    // 隐私模式或受限存储策略下读取 localStorage 抛错时忽略开关检查。
  }
  try {
    const search = globalThis.location?.search;
    if (typeof search === 'string' && search.length > 1) {
      const param = new URLSearchParams(search).get('editorDecodeCache');
      if (isDisabledFlag(param)) return 'query-disabled';
    }
  } catch {
    // 忽略异常 location。
  }
  if (!options.store && typeof indexedDB === 'undefined') {
    return 'indexeddb-unavailable';
  }
  return null;
}

/**
 * 编辑器专用独立 IndexedDB LRU 存储：
 * 与 Web Viewer 发布库（zending-published-assets-v1）完全隔离，默认配额 512 MiB / 2048 条。
 */
export class EditorDecodedIndexedDbStore implements PublishedCacheStore {
  private readonly databaseName: string;
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;
  private readonly maxEntries: number;
  private database: Promise<IDBDatabase> | null = null;
  private closed = false;
  private readonly activeOperations = new Set<(error: Error) => void>();
  private readonly pendingTouches = new Map<string, number>();
  private touchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: EditorDecodedStoreOptions = {}) {
    this.databaseName = options.databaseName ?? EDITOR_DECODE_CACHE_DATABASE;
    this.maxBytes = Math.max(1, Math.floor(options.maxBytes ?? EDITOR_DECODE_CACHE_MAX_BYTES));
    this.maxEntryBytes = Math.max(
      1,
      Math.min(this.maxBytes, Math.floor(options.maxEntryBytes ?? EDITOR_DECODE_CACHE_MAX_ENTRY_BYTES)),
    );
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? EDITOR_DECODE_CACHE_MAX_ENTRIES));
  }

  private open(): Promise<IDBDatabase> {
    if (this.closed) return Promise.reject(new DOMException('编辑器解码缓存已关闭。', 'AbortError'));
    this.database ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('当前环境不支持 IndexedDB。'));
        return;
      }
      let settled = false;
      const fail = (error: unknown): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeOperations.delete(fail);
        reject(error);
      };
      const timer = setTimeout(() => fail(new Error('打开编辑器解码缓存超时。')), OPEN_TIMEOUT_MS);
      unrefTimer(timer);
      this.activeOperations.add(fail);

      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(this.databaseName, 1);
      } catch (error) {
        fail(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('values')) db.createObjectStore('values');
        if (!db.objectStoreNames.contains('metadata')) db.createObjectStore('metadata', { keyPath: 'key' });
      };
      request.onsuccess = () => {
        if (settled || this.closed) {
          request.result.close();
          fail(new DOMException('编辑器解码缓存已关闭。', 'AbortError'));
          return;
        }
        settled = true;
        clearTimeout(timer);
        this.activeOperations.delete(fail);
        request.result.onversionchange = () => {
          request.result.close();
          this.database = null;
        };
        resolve(request.result);
      };
      request.onerror = () => fail(request.error ?? new Error('打开编辑器解码缓存失败。'));
      request.onblocked = () => fail(new Error('编辑器解码缓存被其他窗口阻塞。'));
    });
    return this.database;
  }

  async get(key: string): Promise<unknown> {
    const database = await this.open();
    const value = await this.transaction(database, ['values'], 'readonly', (transaction, setResult, watch) => {
      watch(transaction.objectStore('values').get(key), setResult);
    });
    if (value !== undefined && !this.closed) {
      this.recordTouch(database, key);
    }
    return value;
  }

  async put(key: string, value: unknown, bytes: number): Promise<void> {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.maxEntryBytes) {
      return;
    }
    const database = await this.open();
    await this.flushTouches(database);
    await this.transaction(database, ['values', 'metadata'], 'readwrite', (transaction, _setResult, watch) => {
      const metadata = transaction.objectStore('metadata');
      const values = transaction.objectStore('values');
      watch(metadata.getAll(), (records: LruMetadata[]) => {
        const entries = records
          .filter((entry) => entry.key !== key)
          .sort((a, b) => a.usedAt - b.usedAt);
        let totalBytes = bytes + entries.reduce((sum, entry) => sum + entry.bytes, 0);
        let count = entries.length + 1;
        for (const entry of entries) {
          if (totalBytes <= this.maxBytes && count <= this.maxEntries) break;
          watch(values.delete(entry.key));
          watch(metadata.delete(entry.key));
          totalBytes -= entry.bytes;
          count -= 1;
        }
        watch(values.put(value, key));
        watch(metadata.put({ key, bytes, usedAt: Date.now() } satisfies LruMetadata));
      });
    });
  }

  async clear(): Promise<void> {
    this.pendingTouches.clear();
    if (this.touchTimer !== null) {
      clearTimeout(this.touchTimer);
      this.touchTimer = null;
    }
    const database = await this.open();
    await this.transaction(database, ['values', 'metadata'], 'readwrite', (transaction, _setResult, watch) => {
      watch(transaction.objectStore('values').clear());
      watch(transaction.objectStore('metadata').clear());
    });
  }

  private recordTouch(database: IDBDatabase, key: string): void {
    if (this.pendingTouches.size < this.maxEntries || this.pendingTouches.has(key)) {
      this.pendingTouches.set(key, Date.now());
    }
    if (this.touchTimer !== null) return;
    this.touchTimer = setTimeout(() => {
      this.touchTimer = null;
      void this.flushTouches(database).catch(() => undefined);
    }, TOUCH_BATCH_DELAY_MS);
    unrefTimer(this.touchTimer);
  }

  private async flushTouches(database: IDBDatabase): Promise<void> {
    if (this.touchTimer !== null) {
      clearTimeout(this.touchTimer);
      this.touchTimer = null;
    }
    const touches = Array.from(this.pendingTouches);
    this.pendingTouches.clear();
    if (!touches.length || this.closed) return;
    await this.transaction(database, ['metadata'], 'readwrite', (transaction, _setResult, watch) => {
      const metadata = transaction.objectStore('metadata');
      for (const [key, usedAt] of touches) {
        watch(metadata.get(key), (entry: LruMetadata | undefined) => {
          if (entry && entry.usedAt < usedAt) {
            watch(metadata.put({ ...entry, usedAt }));
          }
        });
      }
    });
  }

  private transaction(
    database: IDBDatabase,
    stores: string[],
    mode: IDBTransactionMode,
    start: (transaction: IDBTransaction, setResult: (value: unknown) => void, watch: WatchRequest) => void,
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new DOMException('编辑器解码缓存已关闭。', 'AbortError'));
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(stores, mode);
      let result: unknown;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let abortReason: unknown;

      const finish = (failure?: { error: unknown }): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        this.activeOperations.delete(cancel);
        if (failure) reject(failure.error);
        else resolve(result);
      };

      const stop = (error: unknown): void => {
        if (settled) return;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        abortReason = error;
        try {
          transaction.abort();
        } catch (abortError) {
          if (!(abortError instanceof DOMException && abortError.name === 'InvalidStateError')) {
            finish({ error: abortError });
            return;
          }
        }
        finish({ error });
      };

      const cancel = (error: Error): void => stop(error);
      const refreshDeadline = (): void => {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => stop(new Error('编辑器解码缓存读写超时。')), TRANSACTION_IDLE_TIMEOUT_MS);
        unrefTimer(timer);
      };

      const watch: WatchRequest = (request, onSuccess) => {
        request.onsuccess = () => {
          if (settled) return;
          refreshDeadline();
          try {
            onSuccess?.(request.result);
          } catch (error) {
            stop(error);
          }
        };
      };

      transaction.oncomplete = () => finish();
      transaction.onabort = () =>
        finish({ error: abortReason ?? transaction.error ?? new Error('编辑器解码缓存事务已中止。') });
      transaction.onerror = () => {
        abortReason ??= transaction.error ?? new Error('编辑器解码缓存读写失败。');
      };

      this.activeOperations.add(cancel);
      refreshDeadline();
      try {
        start(transaction, (value) => { result = value; }, watch);
      } catch (error) {
        stop(error);
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.touchTimer !== null) {
      clearTimeout(this.touchTimer);
      this.touchTimer = null;
    }
    this.pendingTouches.clear();
    for (const cancel of this.activeOperations) {
      cancel(new DOMException('编辑器解码缓存已关闭。', 'AbortError'));
    }
    void this.database?.then((database) => database.close(), () => undefined);
  }
}

type ActiveSession = {
  readonly databaseName: string;
  readonly decoderVersion: string;
  readonly maxBytes: number;
  readonly maxEntryBytes: number;
  readonly maxEntries: number;
  readonly store: PublishedCacheStore;
  readonly wrappers: BabylonDecodeCacheWrappersHandle;
  readonly controller: AbortController;
  readonly pendingWrites: Set<Promise<void>>;
  storageAvailable: boolean;
  pendingWriteBytes: number;
  disposed: boolean;
  leaseCount: number;
  readonly metrics: {
    hits: number;
    misses: number;
    writes: number;
    writeSkips: number;
    storageFailures: number;
    hashFailures: number;
    dracoHits: number;
    dracoMisses: number;
    meshoptHits: number;
    meshoptMisses: number;
    ktx2Hits: number;
    ktx2Misses: number;
  };
};

let activeSession: ActiveSession | null = null;
let lastDisableReason: string | null = null;

function buildEmptyMetrics(): EditorBabylonDecodeCacheMetrics {
  return Object.freeze({
    hits: 0,
    misses: 0,
    writes: 0,
    writeSkips: 0,
    storageFailures: 0,
    hashFailures: 0,
    dracoHits: 0,
    dracoMisses: 0,
    meshoptHits: 0,
    meshoptMisses: 0,
    ktx2Hits: 0,
    ktx2Misses: 0,
  });
}

function recordKindOutcome(session: ActiveSession, kind: BabylonDecodeKind, hit: boolean): void {
  if (hit) {
    session.metrics.hits += 1;
    if (kind === 'draco') session.metrics.dracoHits += 1;
    else if (kind === 'meshopt') session.metrics.meshoptHits += 1;
    else session.metrics.ktx2Hits += 1;
    return;
  }
  session.metrics.misses += 1;
  if (kind === 'draco') session.metrics.dracoMisses += 1;
  else if (kind === 'meshopt') session.metrics.meshoptMisses += 1;
  else session.metrics.ktx2Misses += 1;
}

function degradeSessionStorage(session: ActiveSession, error: unknown): void {
  if (!session.storageAvailable || session.disposed) return;
  session.storageAvailable = false;
  session.metrics.storageFailures += 1;
  session.store.close?.();
  console.warn('[Editor decode cache] 持久化解码缓存不可用，后续继续直接解码。', error);
}

function scheduleSessionWrite(session: ActiveSession, key: string, value: unknown, bytes: number): void {
  if (session.disposed || !session.storageAvailable) return;
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > session.maxEntryBytes) {
    session.metrics.writeSkips += 1;
    return;
  }
  if (session.pendingWriteBytes + bytes > MAX_PENDING_WRITE_BYTES) {
    session.metrics.writeSkips += 1;
    return;
  }
  let snapshot: unknown;
  try {
    snapshot = structuredClone(value);
  } catch {
    session.metrics.writeSkips += 1;
    return;
  }
  session.pendingWriteBytes += bytes;
  const writePromise = session.store
    .put(key, snapshot, bytes)
    .then(() => {
      if (!session.disposed) {
        session.metrics.writes += 1;
      }
    })
    .catch((error) => {
      degradeSessionStorage(session, error);
    })
    .finally(() => {
      session.pendingWriteBytes = Math.max(0, session.pendingWriteBytes - bytes);
      session.pendingWrites.delete(writePromise);
    });
  session.pendingWrites.add(writePromise);
}

async function runCachedEditorDecode<T>(
  session: ActiveSession,
  kind: BabylonDecodeKind,
  signature: string,
  source: ArrayBuffer | ArrayBufferView,
  decode: () => Promise<T>,
  validate: (value: unknown) => value is T,
  byteLength: (value: T) => number,
): Promise<T> {
  if (session.disposed || !session.storageAvailable) {
    recordKindOutcome(session, kind, false);
    return decode();
  }

  let contentHash: string;
  try {
    contentHash = await hashPublishedBytes(source, session.controller.signal);
  } catch {
    if (!session.disposed) {
      session.metrics.hashFailures += 1;
    }
    recordKindOutcome(session, kind, false);
    return decode();
  }

  if (session.disposed || !session.storageAvailable) {
    recordKindOutcome(session, kind, false);
    return decode();
  }

  const cacheKey = `${EDITOR_DECODE_CACHE_SCHEMA_VERSION}:${session.decoderVersion}:${kind}:${signature}:${contentHash}`;
  let cached: unknown;
  try {
    cached = await session.store.get(cacheKey);
  } catch (error) {
    degradeSessionStorage(session, error);
    recordKindOutcome(session, kind, false);
    return decode();
  }

  if (!session.disposed && validate(cached)) {
    recordKindOutcome(session, kind, true);
    return cached;
  }

  recordKindOutcome(session, kind, false);
  const decoded = await decode();
  if (!session.disposed && session.storageAvailable && validate(decoded)) {
    scheduleSessionWrite(session, cacheKey, decoded, byteLength(decoded));
  }
  return decoded;
}

function disposeActiveSession(target: ActiveSession): void {
  if (target.disposed) return;
  target.disposed = true;
  target.controller.abort();
  target.wrappers.dispose();
  target.store.close?.();
  if (activeSession === target) {
    activeSession = null;
  }
}

export function getEditorBabylonDecodeCacheDiagnostics(): EditorBabylonDecodeCacheDiagnostics {
  if (!activeSession) {
    const disableReason = lastDisableReason ?? resolveEditorBabylonDecodeCacheDisableReason();
    return Object.freeze({
      installed: false,
      enabled: disableReason === null,
      disableReason,
      storageAvailable: false,
      databaseName: EDITOR_DECODE_CACHE_DATABASE,
      schemaVersion: EDITOR_DECODE_CACHE_SCHEMA_VERSION,
      decoderVersion: AbstractEngine.Version,
      maxBytes: EDITOR_DECODE_CACHE_MAX_BYTES,
      maxEntryBytes: EDITOR_DECODE_CACHE_MAX_ENTRY_BYTES,
      maxEntries: EDITOR_DECODE_CACHE_MAX_ENTRIES,
      pendingWriteCount: 0,
      pendingWriteBytes: 0,
      leaseCount: 0,
      metrics: buildEmptyMetrics(),
    });
  }
  return Object.freeze({
    installed: true,
    enabled: true,
    disableReason: null,
    storageAvailable: activeSession.storageAvailable,
    databaseName: activeSession.databaseName,
    schemaVersion: EDITOR_DECODE_CACHE_SCHEMA_VERSION,
    decoderVersion: activeSession.decoderVersion,
    maxBytes: activeSession.maxBytes,
    maxEntryBytes: activeSession.maxEntryBytes,
    maxEntries: activeSession.maxEntries,
    pendingWriteCount: activeSession.pendingWrites.size,
    pendingWriteBytes: activeSession.pendingWriteBytes,
    leaseCount: activeSession.leaseCount,
    metrics: Object.freeze({ ...activeSession.metrics }),
  });
}

function ensureSessionInstalled(options: EditorBabylonDecodeCacheOptions): ActiveSession | null {
  if (activeSession && !activeSession.disposed) {
    return activeSession;
  }
  const disableReason = resolveEditorBabylonDecodeCacheDisableReason(options);
  lastDisableReason = disableReason;
  if (disableReason !== null) {
    return null;
  }

  // 先确保本地解码器（含 KTX2 Worker 池）已完成挂载，缓存包装永远位于最外层。
  configureLocalBabylonDecoders();

  const databaseName = options.databaseName ?? EDITOR_DECODE_CACHE_DATABASE;
  const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? EDITOR_DECODE_CACHE_MAX_BYTES));
  const maxEntryBytes = Math.max(
    1,
    Math.min(maxBytes, Math.floor(options.maxEntryBytes ?? EDITOR_DECODE_CACHE_MAX_ENTRY_BYTES)),
  );
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? EDITOR_DECODE_CACHE_MAX_ENTRIES));
  const decoderVersion = options.decoderVersion ?? AbstractEngine.Version;
  const store = options.store ?? new EditorDecodedIndexedDbStore({
    databaseName,
    maxBytes,
    maxEntryBytes,
    maxEntries,
  });

  const session: ActiveSession = {
    databaseName,
    decoderVersion,
    maxBytes,
    maxEntryBytes,
    maxEntries,
    store,
    wrappers: { dispose() {} },
    controller: new AbortController(),
    pendingWrites: new Set(),
    storageAvailable: true,
    pendingWriteBytes: 0,
    disposed: false,
    leaseCount: 0,
    metrics: {
      hits: 0,
      misses: 0,
      writes: 0,
      writeSkips: 0,
      storageFailures: 0,
      hashFailures: 0,
      dracoHits: 0,
      dracoMisses: 0,
      meshoptHits: 0,
      meshoptMisses: 0,
      ktx2Hits: 0,
      ktx2Misses: 0,
    },
  };

  const wrappers = installBabylonDecodeCacheWrappers({
    decoderVersion,
    stableSignatures: true,
    run: (kind, signature, source, decode, validate, byteLength) =>
      runCachedEditorDecode(session, kind, signature, source, decode, validate, byteLength),
  });
  (session as { wrappers: BabylonDecodeCacheWrappersHandle }).wrappers = wrappers;
  activeSession = session;
  return session;
}

/**
 * 幂等安装编辑器 Draco / Meshopt / KTX2 解码持久化缓存。
 * 在 Node / 无 IndexedDB 环境或显式关闭开关下静默跳过并返回非活动句柄。
 */
export function installEditorBabylonDecodeCache(
  options: EditorBabylonDecodeCacheOptions = {},
): EditorBabylonDecodeCacheHandle {
  const session = ensureSessionInstalled(options);
  if (!session) {
    const reason = lastDisableReason;
    return {
      active: false,
      disableReason: reason,
      async flushPendingWrites() {},
      getDiagnostics: getEditorBabylonDecodeCacheDiagnostics,
      dispose() {},
    };
  }
  return {
    active: true,
    disableReason: null,
    async flushPendingWrites() {
      if (session.pendingWrites.size === 0) return;
      await Promise.allSettled([...session.pendingWrites]);
    },
    getDiagnostics: getEditorBabylonDecodeCacheDiagnostics,
    dispose() {
      disposeActiveSession(session);
    },
  };
}

/**
 * 引用计数租约入口：适配 React StrictMode 与视口重建，避免重复叠套原型包装或提前卸载。
 */
export function acquireEditorBabylonDecodeCache(
  options: EditorBabylonDecodeCacheOptions = {},
): EditorBabylonDecodeCacheLease {
  const session = ensureSessionInstalled(options);
  if (!session) {
    const reason = lastDisableReason;
    return {
      active: false,
      disableReason: reason,
      async flushPendingWrites() {},
      getDiagnostics: getEditorBabylonDecodeCacheDiagnostics,
      release() {},
    };
  }
  session.leaseCount += 1;
  let released = false;
  return {
    active: true,
    disableReason: null,
    async flushPendingWrites() {
      if (session.pendingWrites.size === 0) return;
      await Promise.allSettled([...session.pendingWrites]);
    },
    getDiagnostics: getEditorBabylonDecodeCacheDiagnostics,
    release() {
      if (released) return;
      released = true;
      session.leaseCount = Math.max(0, session.leaseCount - 1);
      if (session.leaseCount === 0) {
        disposeActiveSession(session);
      }
    },
  };
}

export function resetEditorBabylonDecodeCacheForTests(): void {
  if (activeSession) {
    disposeActiveSession(activeSession);
  }
  lastDisableReason = null;
}
