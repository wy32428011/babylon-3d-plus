import { hashPublishedBlob, hashPublishedBytes } from './publishedBlobHash.ts';
import { IndexedDbPublishedCacheStore, PUBLISHED_CACHE_MAX_ENTRY_BYTES } from './publishedCacheStore.ts';
import type { PublishedOpfsStore } from './publishedOpfsStore.ts';
import { SceneLoadDiagnostics } from '../babylon/SceneLoadDiagnostics.ts';

export interface PublishedCacheStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown, bytes: number): Promise<void>;
  close?(): void;
}
export type PublishedResourceIdentity = { sha256: string; size: number };
type CacheOptions = {
  baseUrl: string;
  revision: string;
  assetBase: string;
  documentUrls: string[];
  store?: PublishedCacheStore;
  rawStore?: PublishedCacheStore;
  opfsStore?: PublishedOpfsStore | null;
  verifyRevision?: () => Promise<void>;
  resources?: ReadonlyMap<string, PublishedResourceIdentity>;
};
export type AssetReadProgress = (loaded: number, total: number | null) => void;
type CachedResponse = { blob: Blob; type: string; sha256?: string };
type SharedResponse = { blob: Blob; status: number; statusText: string; headers: [string, string][] };

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** 只在 Viewer 读取到本次发布标识后启用；不缓存入口、实时配置、接口或其他来源。 */
export class PublishedAssetCache {
  readonly metrics = { resourceHits: 0, downloads: 0, decodeHits: 0, decodes: 0, storageFailures: 0 };
  private readonly namespace: string;
  private readonly base: URL;
  private readonly assetBase: URL;
  private readonly documents: Set<string>;
  private readonly store: PublishedCacheStore;
  private readonly rawStore?: PublishedCacheStore;
  private readonly opfsStore: PublishedOpfsStore | null;
  private rawAvailable = true;
  private opfsAvailable: boolean;
  private readonly opfsStats = { hits: 0, writes: 0, fallbacks: 0 };
  private readonly inFlight = new Map<string, Promise<SharedResponse>>();
  private readonly pendingWrites = new Map<string, { record: CachedResponse; promise: Promise<void> }>();
  private readonly verifiedResources = new Map<string, PublishedResourceIdentity>();
  private readonly verifyRevision?: () => Promise<void>;
  private readonly resources?: ReadonlyMap<string, PublishedResourceIdentity>;
  private readonly controller = new AbortController();
  private storageAvailable = true;
  private readonly loadDiagnostics = new SceneLoadDiagnostics();

  getLoadDiagnostics() {
    return { ...this.loadDiagnostics.snapshot(), scope: 'published-cache-session' as const };
  }

  getStorageDiagnostics() {
    return Object.freeze({
      opfsConfigured: this.opfsStore !== null,
      opfsAvailable: this.opfsAvailable,
      opfsHits: this.opfsStats.hits,
      opfsWrites: this.opfsStats.writes,
      opfsFallbacks: this.opfsStats.fallbacks,
      rawAvailable: this.rawAvailable,
      storageAvailable: this.storageAvailable,
    });
  }

  constructor(options: CacheOptions) {
    this.base = new URL(options.baseUrl);
    this.assetBase = new URL(options.assetBase, this.base);
    this.namespace = JSON.stringify([this.base.href, options.revision]);
    this.documents = new Set(options.documentUrls.map((url) => new URL(url, this.base).href));
    this.store = options.store ?? new IndexedDbPublishedCacheStore();
    this.rawStore = options.rawStore;
    this.opfsStore = options.opfsStore ?? null;
    this.opfsAvailable = this.opfsStore !== null;
    this.verifyRevision = options.verifyRevision;
    this.resources = options.resources;
  }

  private hasDedicatedRawBackend(): boolean {
    return Boolean(this.rawStore || this.opfsStore);
  }

  accepts(source: string): boolean {
    try {
      const url = new URL(source, this.base);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== this.base.origin || url.username || url.password) return false;
      url.hash = '';
      if (this.resources) return this.resources.has(this.resourceUrl(url));
      return this.documents.has(url.href) || (url.origin === this.assetBase.origin
        && this.assetBase.pathname !== this.base.pathname && this.assetBase.pathname.startsWith(this.base.pathname)
        && url.pathname.startsWith(this.assetBase.pathname));
    } catch { return false; }
  }

  async fetch(source: string, init: RequestInit = {}, onProgress?: AssetReadProgress, maxBytes?: number): Promise<Response> {
    init.signal?.throwIfAborted();
    if (!this.hasDedicatedRawBackend() || !this.accepts(source) || init.headers || init.body || (init.method && init.method !== 'GET')) {
      return this.fetchResource(source, init, onProgress, maxBytes);
    }
    const url = this.resourceUrl(new URL(source, this.base));
    if (maxBytes !== undefined) {
      const identity = this.resources?.get(url);
      if (!identity) return this.fetchResource(source, init, onProgress, maxBytes);
      if (identity.size > maxBytes) throw new Error(`资源超过读取上限（${maxBytes} 字节）。`);
      // 已知清单大小由共享读取逐块校验，允许天空盒与预热合并下载，同时保留各读取者的限额。
    }
    let pending = this.inFlight.get(url);
    if (!pending) {
      pending = this.fetchResource(url, { ...init, signal: undefined }, onProgress).then(async (response) => ({
        blob: await response.blob(),
        status: response.status,
        statusText: response.statusText,
        headers: [...response.headers.entries()],
      })).finally(() => this.inFlight.delete(url));
      this.inFlight.set(url, pending);
    }
    // 一个读取者取消不能中断其它读取者，页面销毁仍由共享 controller 终止。
    const response = await new Promise<SharedResponse>((resolve, reject) => {
      const cleanup = () => init.signal?.removeEventListener('abort', abort);
      const abort = () => { cleanup(); reject(init.signal?.reason); };
      init.signal?.addEventListener('abort', abort, { once: true });
      pending!.then((value) => { cleanup(); resolve(value); }, (error) => { cleanup(); reject(error); });
    });
    onProgress?.(response.blob.size, response.blob.size);
    // 共用不可变 Blob，每个读取者独立创建流，避免 Response.clone 未消费分支缓冲整个大模型。
    return new Response([204, 205, 304].includes(response.status) ? null : response.blob,
      { status: response.status, statusText: response.statusText, headers: response.headers });
  }

  private async fetchResource(source: string, init: RequestInit = {}, onProgress?: AssetReadProgress, maxBytes?: number): Promise<Response> {
    if (!this.accepts(source) || (init.method && init.method !== 'GET') || init.headers || init.body) return fetch(source, init);
    const signal = init.signal ? AbortSignal.any([init.signal, this.controller.signal]) : this.controller.signal;
    signal.throwIfAborted();
    const url = new URL(source, this.base); url.hash = '';
    const canonicalUrl = this.resourceUrl(url);
    const key = this.resourceKey(url);
    const identity = this.resources?.get(canonicalUrl);
    const pendingWrite = this.pendingWrites.get(key);
    if (pendingWrite && (!identity || (pendingWrite.record.blob.size === identity.size && pendingWrite.record.sha256 === identity.sha256))) {
      if (maxBytes !== undefined && pendingWrite.record.blob.size > maxBytes) throw new Error(`资源超过读取上限（${maxBytes} 字节）。`);
      if (identity) this.verifiedResources.set(canonicalUrl, identity);
      this.metrics.resourceHits++;
      onProgress?.(pendingWrite.record.blob.size, pendingWrite.record.blob.size);
      return this.response(pendingWrite.record);
    }
    const cached = await this.readRaw(key, source) as CachedResponse | undefined;
    signal.throwIfAborted();
    if (cached?.blob instanceof Blob && typeof cached.type === 'string'
      && (!this.hasDedicatedRawBackend() || !identity || await this.validateCachedRecord(cached, identity, source))) {
      if (maxBytes !== undefined && cached.blob.size > maxBytes) throw new Error(`资源超过读取上限（${maxBytes} 字节）。`);
      if (identity) this.verifiedResources.set(canonicalUrl, identity);
      this.metrics.resourceHits++;
      onProgress?.(cached.blob.size, cached.blob.size);
      return this.response(cached);
    }
    this.metrics.downloads++;
    // 新发布即使复用文件名，也不能读到上一版 HTTP 缓存。
    const response = await this.loadDiagnostics.measureAsync('networkRequest',
      () => fetch(url.href, { ...init, cache: 'no-store', signal }), source);
    if (response.status !== 200) return response;
    const lengthHeader = response.headers.get('content-length');
    const length = lengthHeader && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null;
    if (maxBytes !== undefined && length !== null && length > maxBytes) {
      await response.body?.cancel();
      throw new Error(`资源超过读取上限（${maxBytes} 字节）。`);
    }
    if (!this.hasDedicatedRawBackend() && length !== null && length > PUBLISHED_CACHE_MAX_ENTRY_BYTES) return response;
    let loaded = 0;
    onProgress?.(0, length);
    const stream = response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) {
      loaded += chunk.byteLength;
      if (identity && loaded > identity.size) throw new Error('发布资源与清单不一致：文件大小超出清单。');
      if (maxBytes !== undefined && loaded > maxBytes) throw new Error(`资源超过读取上限（${maxBytes} 字节）。`);
      onProgress?.(loaded, length); controller.enqueue(chunk);
    } }), { signal });
    const blob = await this.loadDiagnostics.measureAsync('networkBodyRead',
      () => stream ? new Response(stream).blob() : response.blob(), source);
    if (maxBytes !== undefined && blob.size > maxBytes) throw new Error(`资源超过读取上限（${maxBytes} 字节）。`);
    signal.throwIfAborted();
    if (identity) {
      await this.loadDiagnostics.measureAsync('integrityCheck', async () => {
        if (blob.size !== identity.size || await hashPublishedBlob(blob, signal) !== identity.sha256) {
          throw new Error('发布资源与清单不一致，可能已重新发布，请重新加载场景。');
        }
      }, source);
      this.verifiedResources.set(canonicalUrl, identity);
    }
    // 稳定发布地址可能在下载途中被新版本替换，校验后才允许写入旧版本的缓存空间。
    await this.verifyRevision?.();
    signal.throwIfAborted();
    const record: CachedResponse = { blob, type: response.headers.get('content-type') ?? 'application/octet-stream', sha256: identity?.sha256 };
    // 校验完成后立即交付 Babylon 解码渲染，OPFS/IndexedDB 写盘在后台异步执行，不阻塞首帧。
    this.scheduleWriteRaw(key, record, blob.size, source);
    return this.response(record);
  }

  async decode<T>(signature: string, source: ArrayBuffer | ArrayBufferView, decode: () => Promise<T>,
    validate: (value: unknown) => value is T, byteLength: (value: T) => number): Promise<T> {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    const key = `${this.namespace}:decoded:${signature}:${await hashPublishedBytes(source, signal)}`;
    const cached = await this.read(key);
    signal.throwIfAborted();
    if (validate(cached)) { this.metrics.decodeHits++; return cached; }
    this.metrics.decodes++;
    const result = await decode();
    signal.throwIfAborted();
    if (validate(result)) await this.write(key, result, byteLength(result));
    return result;
  }

  private response(record: CachedResponse): Response {
    return new Response(record.blob, { headers: { 'Content-Type': record.type, 'Content-Length': String(record.blob.size) } });
  }

  private resourceKey(url: URL): string {
    return `${this.namespace}:resource:${this.hasDedicatedRawBackend() ? this.resourceUrl(url) : url.href}`;
  }

  isVerifiedResource(source: string, sha256: string, size: number): boolean {
    try {
      const url = new URL(source, this.base);
      const verified = this.verifiedResources.get(this.resourceUrl(url));
      return verified !== undefined && verified.size === size && verified.sha256 === sha256.toLowerCase();
    } catch { return false; }
  }

  async flushPendingWrites(): Promise<void> {
    if (!this.pendingWrites.size) return;
    await Promise.allSettled([...this.pendingWrites.values()].map((entry) => entry.promise));
  }

  async hasResource(source: string): Promise<boolean> {
    const url = new URL(source, this.base);
    const key = this.resourceKey(url);
    const pending = this.pendingWrites.get(key);
    if (pending) await pending.promise;
    const identity = this.resources?.get(this.resourceUrl(url));
    const record = await this.readRaw(key, source) as CachedResponse | undefined;
    return record?.blob instanceof Blob && (!identity || (record.blob.size === identity.size && record.sha256 === identity.sha256));
  }

  /**
   * 写入发布专属隔离库前已通过全量 SHA-256 校验；热读按已校验元数据与字节长度 O(1) 放行，
   * 避免每次刷新都在主线程重算大型 GLB/ENV 的 SHA-256。
   */
  private async validateCachedRecord(cached: CachedResponse, identity: PublishedResourceIdentity, source: string): Promise<boolean> {
    const mismatch = new Error('发布缓存资源与清单不一致。');
    try {
      await this.loadDiagnostics.measureAsync('integrityCheck', async () => {
        if (cached.blob.size !== identity.size || cached.sha256 !== identity.sha256) throw mismatch;
      }, source);
      return true;
    } catch (error) {
      if (error === mismatch) return false;
      throw error;
    }
  }

  private scheduleWriteRaw(key: string, record: CachedResponse, bytes: number, resource: string): void {
    const entry: { record: CachedResponse; promise: Promise<void> } = {
      record,
      promise: Promise.resolve(),
    };
    entry.promise = this.writeRaw(key, record, bytes, resource).finally(() => {
      if (this.pendingWrites.get(key) === entry) this.pendingWrites.delete(key);
    });
    this.pendingWrites.set(key, entry);
  }

  private async tryReadOpfs(key: string): Promise<unknown> {
    if (!this.opfsStore || !this.opfsAvailable || this.controller.signal.aborted) return undefined;
    try {
      if (!(await this.opfsStore.isAvailable())) {
        this.opfsAvailable = false;
        return undefined;
      }
      const value = await this.opfsStore.get(key);
      if (value !== undefined) {
        this.opfsStats.hits += 1;
      }
      return value;
    } catch (error) {
      if (this.controller.signal.aborted || isAbortError(error)) return undefined;
      // OPFS 失败自动静默降级并交由并行 IDB 回退，绝不阻断加载。
      this.opfsAvailable = false;
      this.opfsStats.fallbacks += 1;
      return undefined;
    }
  }

  private async tryWriteOpfs(key: string, record: CachedResponse, bytes: number): Promise<boolean> {
    if (!this.opfsStore || !this.opfsAvailable || this.controller.signal.aborted) return false;
    try {
      if (!(await this.opfsStore.isAvailable())) {
        this.opfsAvailable = false;
        return false;
      }
      await this.opfsStore.put(key, record, bytes);
      this.opfsStats.writes += 1;
      return true;
    } catch (error) {
      if (this.controller.signal.aborted || isAbortError(error)) return false;
      // OPFS 配额或权限异常时静默降级并透明回退至分块 IDB 写入。
      this.opfsAvailable = false;
      this.opfsStats.fallbacks += 1;
      return false;
    }
  }

  private async readRaw(key: string, resource: string): Promise<unknown> {
    if (!this.opfsStore) {
      if (!this.rawStore) return this.read(key, resource);
      if (!this.rawAvailable) return undefined;
      try { return await this.loadDiagnostics.measureAsync('rawCacheRead', () => this.rawStore!.get(key), resource); }
      catch (error) { this.rawFailure(error); return undefined; }
    }
    return this.loadDiagnostics.measureAsync('rawCacheRead', async () => {
      const fast = await this.tryReadOpfs(key);
      if (fast !== undefined) return fast;
      if (this.rawStore) {
        if (!this.rawAvailable) return undefined;
        try { return await this.rawStore.get(key); }
        catch (error) { this.rawFailure(error); return undefined; }
      }
      if (!this.storageAvailable) return undefined;
      try { return await this.store.get(key); }
      catch (error) { this.storageFailure(error); return undefined; }
    }, resource);
  }

  private async writeRaw(key: string, record: CachedResponse, bytes: number, resource: string): Promise<void> {
    if (!this.opfsStore) {
      if (!this.rawStore) return this.write(key, record, bytes, resource);
      if (!this.rawAvailable) return;
      try { await this.loadDiagnostics.measureAsync('cacheWrite', () => this.rawStore!.put(key, record, bytes), resource); }
      catch (error) { this.rawFailure(error); }
      return;
    }
    await this.loadDiagnostics.measureAsync('cacheWrite', async () => {
      if (await this.tryWriteOpfs(key, record, bytes)) return;
      if (this.rawStore) {
        if (!this.rawAvailable) return;
        try { await this.rawStore.put(key, record, bytes); }
        catch (error) { this.rawFailure(error); }
        return;
      }
      if (!this.storageAvailable || bytes > PUBLISHED_CACHE_MAX_ENTRY_BYTES) return;
      try { await this.store.put(key, record, bytes); }
      catch (error) { this.storageFailure(error); }
    }, resource);
  }

  private rawFailure(error: unknown): void {
    if (!this.rawAvailable || this.controller.signal.aborted) return;
    this.rawAvailable = false; this.metrics.storageFailures++;
    this.rawStore?.close?.();
    console.warn('[Viewer cache] 发布文件缓存不可用，本次继续正常加载。', error);
  }

  private resourceUrl(url: URL): string {
    const resource = new URL(url); resource.search = ''; resource.hash = '';
    return resource.href;
  }

  private async read(key: string, resource?: string): Promise<unknown> {
    if (!this.storageAvailable) return undefined;
    try { return await (resource ? this.loadDiagnostics.measureAsync('rawCacheRead', () => this.store.get(key), resource) : this.store.get(key)); }
    catch (error) { this.storageFailure(error); return undefined; }
  }

  private async write(key: string, value: unknown, bytes: number, resource?: string): Promise<void> {
    if (!this.storageAvailable || bytes > PUBLISHED_CACHE_MAX_ENTRY_BYTES) return;
    try { await (resource ? this.loadDiagnostics.measureAsync('cacheWrite', () => this.store.put(key, value, bytes), resource) : this.store.put(key, value, bytes)); }
    catch (error) { this.storageFailure(error); }
  }

  private storageFailure(error: unknown): void {
    if (!this.storageAvailable || this.controller.signal.aborted) return;
    this.storageAvailable = false;
    this.metrics.storageFailures++;
    this.store.close?.();
    console.warn('[Viewer cache] 持久缓存不可用，本次继续正常加载。', error);
  }

  dispose(): void {
    this.controller.abort();
    this.opfsStore?.close();
    this.store.close?.();
    this.rawStore?.close?.();
    this.inFlight.clear();
    this.pendingWrites.clear();
    this.verifiedResources.clear();
  }
}
