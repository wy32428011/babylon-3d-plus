import type { PublishedBlobHashWorkerLike } from './publishedBlobHashFallback.ts';

export type { PublishedBlobHashWorkerLike };

export const PUBLISHED_BLOB_HASH_DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
/** 超过 4 MiB 的 Blob 不再整包调用 blob.arrayBuffer()，按需懒加载流式 Worker / 分片增量实现。 */
export const PUBLISHED_BLOB_HASH_NATIVE_MAX_BYTES = 4 * 1024 * 1024;
const NATIVE_DIGEST_MIN_CHUNK_BYTES = 64 * 1024;

type FallbackModule = typeof import('./publishedBlobHashFallback.ts');
type WorkerTestConfig = {
  factory?: (() => PublishedBlobHashWorkerLike) | null;
  idleTimeoutMs?: number;
};

let nativeHits = 0;
let fallbackModulePromise: Promise<FallbackModule> | null = null;
let loadedFallbackModule: FallbackModule | null = null;
let pendingWorkerConfig: WorkerTestConfig | null = null;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function normalizeChunkBytes(chunkBytes: number): number {
  if (!Number.isFinite(chunkBytes) || chunkBytes <= 0) {
    return PUBLISHED_BLOB_HASH_DEFAULT_CHUNK_BYTES;
  }
  return Math.max(1, Math.floor(chunkBytes));
}

function loadFallbackModule(): Promise<FallbackModule> {
  if (loadedFallbackModule) return Promise.resolve(loadedFallbackModule);
  fallbackModulePromise ??= import('./publishedBlobHashFallback.ts')
    .then((mod) => {
      loadedFallbackModule = mod;
      if (pendingWorkerConfig) {
        mod.configurePublishedBlobHashFallbackWorker(pendingWorkerConfig);
        pendingWorkerConfig = null;
      }
      return mod;
    })
    .catch((error) => {
      fallbackModulePromise = null;
      throw error;
    });
  return fallbackModulePromise;
}

async function tryNativeDigestBytes(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<string | null> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') return null;
  try {
    const input =
      bytes.buffer instanceof ArrayBuffer
        ? (bytes as Uint8Array<ArrayBuffer>)
        : new Uint8Array(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
    signal?.throwIfAborted();
    nativeHits += 1;
    return toHex(new Uint8Array(digest));
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

/**
 * 计算发布 Blob 的标准 SHA-256 摘要：
 * - <= 4 MiB 且安全上下文优先原生 WebCrypto 硬件加速（首屏零额外代码）；
 * - > 4 MiB 或非安全上下文按需懒加载流式 Worker / 分片让出实现，彻底消除整包内存峰值与主线程阻塞。
 */
export async function hashPublishedBlob(
  blob: Blob,
  signal?: AbortSignal,
  chunkBytes = PUBLISHED_BLOB_HASH_DEFAULT_CHUNK_BYTES,
): Promise<string> {
  signal?.throwIfAborted();
  const effectiveChunkBytes = normalizeChunkBytes(chunkBytes);

  if (
    typeof globalThis.crypto?.subtle?.digest === 'function'
    && blob.size <= PUBLISHED_BLOB_HASH_NATIVE_MAX_BYTES
    && effectiveChunkBytes >= NATIVE_DIGEST_MIN_CHUNK_BYTES
  ) {
    try {
      const buffer = await blob.arrayBuffer();
      signal?.throwIfAborted();
      const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
      signal?.throwIfAborted();
      nativeHits += 1;
      return toHex(new Uint8Array(digest));
    } catch (error) {
      if (signal?.aborted) throw error;
      // 非安全上下文或运行时受限时安全回退至按需加载的 Worker / 纯 JS 增量实现。
    }
  }

  const fallback = await loadFallbackModule();
  return fallback.hashPublishedBlobFallback(blob, effectiveChunkBytes, signal);
}

/**
 * 计算压缩内存缓冲（Draco / Meshopt / KTX2 / 元信息）的标准 SHA-256 摘要：
 * - <= 4 MiB 优先原生 WebCrypto；
 * - > 4 MiB 或非安全上下文按需懒加载 Worker / 分片让出实现。
 */
export async function hashPublishedBytes(
  source: ArrayBuffer | ArrayBufferView,
  signal?: AbortSignal,
  chunkBytes = PUBLISHED_BLOB_HASH_DEFAULT_CHUNK_BYTES,
): Promise<string> {
  signal?.throwIfAborted();
  const effectiveChunkBytes = normalizeChunkBytes(chunkBytes);
  const bytes =
    source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);

  if (
    bytes.byteLength <= PUBLISHED_BLOB_HASH_NATIVE_MAX_BYTES
    && effectiveChunkBytes >= NATIVE_DIGEST_MIN_CHUNK_BYTES
  ) {
    const nativeDigest = await tryNativeDigestBytes(bytes, signal);
    if (nativeDigest !== null) return nativeDigest;
  }

  const fallback = await loadFallbackModule();
  return fallback.hashPublishedBytesFallback(bytes, effectiveChunkBytes, signal);
}

/** 测试/诊断钩子：替换或重置 SHA-256 Worker 构造器与空闲释放时长（不拉入首屏静态依赖）。 */
export function configurePublishedBlobHashWorkerForTests(options: WorkerTestConfig): void {
  if (loadedFallbackModule) {
    loadedFallbackModule.configurePublishedBlobHashFallbackWorker(options);
    return;
  }
  pendingWorkerConfig = { ...(pendingWorkerConfig ?? {}), ...options };
}

export function disposePublishedBlobHashWorker(): void {
  loadedFallbackModule?.disposePublishedBlobHashFallbackWorker();
}

export function getPublishedBlobHashDiagnostics(): Readonly<{
  nativeHits: number;
  workerHits: number;
  mainThreadFallbacks: number;
  workerFailures: number;
  workerTerminations: number;
  hasLiveWorker: boolean;
}> {
  if (!loadedFallbackModule) {
    return Object.freeze({
      nativeHits,
      workerHits: 0,
      mainThreadFallbacks: 0,
      workerFailures: 0,
      workerTerminations: 0,
      hasLiveWorker: false,
    });
  }
  return Object.freeze({
    nativeHits,
    ...loadedFallbackModule.getPublishedBlobHashFallbackDiagnostics(),
  });
}
