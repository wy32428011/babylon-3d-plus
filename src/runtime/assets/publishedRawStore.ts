import { IndexedDbPublishedCacheStore } from './publishedCacheStore.ts';
import type { PublishedCacheStore } from './publishedAssetCache.ts';
import type { PublishedOpfsStore } from './publishedOpfsStore.ts';
import { createSkyboxCacheGeneration } from '../babylon/skyboxContentHash.ts';

const CHUNK_BYTES = 16 * 1024 * 1024;
export const PUBLISHED_RAW_STORE_DEFAULT_READ_CONCURRENCY = 4;

type ChunkStore = PublishedCacheStore & { delete(key: string): Promise<void> };
type BlobRecord = { blob: Blob; type: string; sha256?: string };
type BlobHead = {
  format: 'release-blob-v1';
  chunks: string[];
  size: number;
  type: string;
  sha256?: string;
};
type OpfsStoreLike = Pick<PublishedOpfsStore, 'isAvailable' | 'get' | 'put' | 'close'>;

export type PublishedRawStoreOptions = {
  /** IndexedDB 分块暖读并发度，默认 4，消除 200-500 MiB 大文件串行读盘延迟。 */
  readConcurrency?: number;
  /**
   * 可选 OPFS 渐进高速快路：
   * - 传入 PublishedOpfsStore 实例或 'auto' 时，优先读写 OPFS 绕开 IDB 序列化与分块拼装；
   * - OPFS 不可用或单次 I/O 异常时自动静默回退至并行 IDB 分块存储。
   */
  opfs?: PublishedOpfsStore | 'auto' | false | null;
};

export type PublishedRawStoreDiagnostics = Readonly<{
  readConcurrency: number;
  opfsConfigured: boolean;
  opfsAvailable: boolean;
  opfsHits: number;
  opfsWrites: number;
  opfsFallbacks: number;
  idbHits: number;
  idbWrites: number;
}>;

let opfsModulePromise: Promise<typeof import('./publishedOpfsStore.ts')> | null = null;

function loadPublishedOpfsModule(): Promise<typeof import('./publishedOpfsStore.ts')> {
  opfsModulePromise ??= import('./publishedOpfsStore.ts').catch((error) => {
    opfsModulePromise = null;
    throw error;
  });
  return opfsModulePromise;
}

function isOpfsStoreLike(value: unknown): value is OpfsStoreLike {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<OpfsStoreLike>;
  return (
    typeof candidate.isAvailable === 'function'
    && typeof candidate.get === 'function'
    && typeof candidate.put === 'function'
    && typeof candidate.close === 'function'
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function normalizeReadConcurrency(value?: number): number {
  if (!Number.isFinite(value) || !value || value < 1) {
    return PUBLISHED_RAW_STORE_DEFAULT_READ_CONCURRENCY;
  }
  return Math.max(1, Math.min(16, Math.floor(value)));
}

/** 发布原始文件按版本独立保留；支持 OPFS 渐进快路（按需动态加载）与受控并发分块 IDB 暖读。 */
export class PublishedRawStore implements PublishedCacheStore {
  private readonly store: ChunkStore;
  private readonly chunkBytes: number;
  private readonly databaseName: string;
  private readonly readConcurrency: number;
  private readonly controller = new AbortController();
  private readonly opfsConfigured: boolean;
  private readonly opfsAutoMode: boolean;
  private opfsStore: OpfsStoreLike | null;
  private opfsStorePromise: Promise<OpfsStoreLike | null> | null = null;
  private opfsAvailable: boolean;
  private closed = false;
  private readonly stats = {
    opfsHits: 0,
    opfsWrites: 0,
    opfsFallbacks: 0,
    idbHits: 0,
    idbWrites: 0,
  };

  constructor(
    databaseName: string,
    store?: ChunkStore,
    chunkBytes = CHUNK_BYTES,
    options?: PublishedRawStoreOptions,
  ) {
    this.databaseName = databaseName;
    this.store =
      store ?? new IndexedDbPublishedCacheStore({ databaseName, evict: false, maxEntryBytes: CHUNK_BYTES });
    this.chunkBytes = chunkBytes;
    this.readConcurrency = normalizeReadConcurrency(options?.readConcurrency);
    if (options?.opfs === 'auto') {
      this.opfsConfigured = true;
      this.opfsAutoMode = true;
      this.opfsStore = null;
      this.opfsAvailable = typeof globalThis.navigator?.storage?.getDirectory === 'function';
    } else if (isOpfsStoreLike(options?.opfs)) {
      this.opfsConfigured = true;
      this.opfsAutoMode = false;
      this.opfsStore = options.opfs;
      this.opfsAvailable = true;
    } else {
      this.opfsConfigured = false;
      this.opfsAutoMode = false;
      this.opfsStore = null;
      this.opfsAvailable = false;
    }
  }

  getDiagnostics(): PublishedRawStoreDiagnostics {
    return Object.freeze({
      readConcurrency: this.readConcurrency,
      opfsConfigured: this.opfsConfigured,
      opfsAvailable: this.opfsAvailable,
      ...this.stats,
    });
  }

  private async resolveOpfsStore(): Promise<OpfsStoreLike | null> {
    if (!this.opfsAvailable || this.closed) return null;
    if (this.opfsStore) return this.opfsStore;
    if (!this.opfsAutoMode) return null;
    if (typeof globalThis.navigator?.storage?.getDirectory !== 'function') {
      this.opfsAvailable = false;
      return null;
    }
    this.opfsStorePromise ??= loadPublishedOpfsModule()
      .then(({ PublishedOpfsStore: OpfsStoreCtor }) => {
        if (this.closed) return null;
        const created = new OpfsStoreCtor({ releaseId: this.databaseName });
        this.opfsStore = created;
        return created;
      })
      .catch(() => {
        this.opfsAvailable = false;
        return null;
      });
    return this.opfsStorePromise;
  }

  async get(key: string): Promise<unknown> {
    this.checkOpen();
    if (this.opfsConfigured && this.opfsAvailable) {
      try {
        const opfs = await this.resolveOpfsStore();
        this.checkOpen();
        if (opfs && (await opfs.isAvailable())) {
          this.checkOpen();
          const fastRecord = await opfs.get(key);
          this.checkOpen();
          if (fastRecord) {
            this.stats.opfsHits += 1;
            return fastRecord;
          }
        } else {
          this.opfsAvailable = false;
        }
      } catch (error) {
        if (this.closed || isAbortError(error)) {
          this.checkOpen();
          throw error;
        }
        // OPFS 单次读取异常时静默回退至并行 IDB，不阻断加载。
        this.opfsAvailable = false;
        this.stats.opfsFallbacks += 1;
      }
    }
    return this.getFromIdb(key);
  }

  private async getFromIdb(key: string): Promise<unknown> {
    this.checkOpen();
    const head = (await this.store.get(key)) as Partial<BlobHead> | undefined;
    this.checkOpen();
    if (
      head?.format !== 'release-blob-v1'
      || !Array.isArray(head.chunks)
      || !Number.isSafeInteger(head.size)
      || (head.size as number) < 0
      || typeof head.type !== 'string'
    ) {
      return undefined;
    }
    const chunks = head.chunks;
    const expectedPrefix = `${key}:chunk:`;
    for (const chunk of chunks) {
      if (typeof chunk !== 'string' || !chunk.startsWith(expectedPrefix)) return undefined;
    }
    if (chunks.length === 0) {
      if (head.size !== 0) return undefined;
      this.stats.idbHits += 1;
      return { blob: new Blob([], { type: head.type }), type: head.type, sha256: head.sha256 };
    }

    const parts = new Array<Blob>(chunks.length);
    const workerCount = Math.min(this.readConcurrency, chunks.length);
    let nextIndex = 0;
    let invalid = false;
    let failed = false;
    let firstError: unknown;

    const runWorker = async (): Promise<void> => {
      while (!invalid && !failed) {
        this.checkOpen();
        const index = nextIndex;
        nextIndex += 1;
        if (index >= chunks.length) return;
        const part = await this.store.get(chunks[index]);
        this.checkOpen();
        if (!(part instanceof Blob)) {
          invalid = true;
          return;
        }
        parts[index] = part;
      }
    };

    const settled = await Promise.allSettled(
      Array.from({ length: workerCount }, () =>
        runWorker().catch((error) => {
          if (!failed) {
            failed = true;
            firstError = error;
          }
          throw error;
        }),
      ),
    );

    this.checkOpen();
    if (failed) {
      throw firstError;
    }
    for (const outcome of settled) {
      if (outcome.status === 'rejected') {
        throw outcome.reason;
      }
    }
    if (invalid) return undefined;

    let size = 0;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (!(part instanceof Blob)) return undefined;
      size += part.size;
    }
    if (size !== head.size) return undefined;

    this.stats.idbHits += 1;
    return { blob: new Blob(parts, { type: head.type }), type: head.type, sha256: head.sha256 };
  }

  async put(key: string, value: unknown, bytes: number): Promise<void> {
    this.checkOpen();
    const record = value as BlobRecord;
    if (!(record?.blob instanceof Blob) || record.blob.size !== bytes || typeof record.type !== 'string') {
      throw new Error('发布原始文件记录无效。');
    }

    if (this.opfsConfigured && this.opfsAvailable) {
      try {
        const opfs = await this.resolveOpfsStore();
        this.checkOpen();
        if (opfs && (await opfs.isAvailable())) {
          this.checkOpen();
          await opfs.put(key, record, bytes);
          this.stats.opfsWrites += 1;
          return;
        }
        this.opfsAvailable = false;
      } catch (error) {
        if (this.closed || isAbortError(error)) {
          this.checkOpen();
          throw error;
        }
        // OPFS 写入受限或配额异常时静默降级并透明回退至分块 IDB 写入。
        this.opfsAvailable = false;
        this.stats.opfsFallbacks += 1;
      }
    }

    const locks = globalThis.navigator?.locks;
    if (locks) {
      // 页面级共享租约保护整个版本，此处单独串行同一文件的代际提交，避免跨页遗留孤儿大块。
      await locks.request(
        `${this.databaseName}:write:${key}`,
        { mode: 'exclusive', signal: this.controller.signal },
        () => this.putRecord(key, record, bytes),
      );
    } else {
      await this.putRecord(key, record, bytes);
    }
  }

  private async putRecord(key: string, record: BlobRecord, bytes: number): Promise<void> {
    this.checkOpen();
    const previous = (await this.store.get(key)) as Partial<BlobHead> | undefined;
    const generation = createSkyboxCacheGeneration();
    const chunks: string[] = [];
    try {
      for (let offset = 0; offset < bytes; offset += this.chunkBytes) {
        this.checkOpen();
        const chunk = `${key}:chunk:${generation}:${chunks.length}`;
        const blob = record.blob.slice(offset, Math.min(bytes, offset + this.chunkBytes));
        chunks.push(chunk);
        await this.store.put(chunk, blob, blob.size);
      }
      this.checkOpen();
      const head: BlobHead = {
        format: 'release-blob-v1',
        chunks,
        size: bytes,
        type: record.type,
        sha256: record.sha256,
      };
      // 完成标记最后单独提交；崩溃或配额不足时，部分数据绝不成为可用文件。
      await this.store.put(key, head, JSON.stringify(head).length * 2);
      this.stats.idbWrites += 1;
    } catch (error) {
      await Promise.allSettled(chunks.map((chunk) => this.store.delete(chunk)));
      throw error;
    }
    if (previous?.format === 'release-blob-v1' && Array.isArray(previous.chunks)) {
      for (const chunk of previous.chunks) {
        if (typeof chunk === 'string' && chunk.startsWith(`${key}:chunk:`)) {
          await this.store.delete(chunk);
        }
      }
    }
  }

  private checkOpen(): void {
    if (this.closed) throw new DOMException('发布缓存已关闭。', 'AbortError');
  }

  close(): void {
    this.closed = true;
    this.controller.abort();
    this.opfsStore?.close();
    this.store.close?.();
  }
}
