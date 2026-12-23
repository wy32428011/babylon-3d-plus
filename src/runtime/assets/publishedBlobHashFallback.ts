import type {
  PublishedBlobHashWorkerRequest,
  PublishedBlobHashWorkerResponse,
} from './publishedBlobHash.worker.ts';

const ROUNDS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotate = (n: number, bits: number): number => (n >>> bits) | (n << (32 - bits));

/** 增量校验大文件，工作内存与文件大小无关；不复制整份模型到 ArrayBuffer。 */
class BlobSha256 {
  private readonly state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly words = new Uint32Array(64);
  private readonly pending = new Uint8Array(64);
  private length = 0;
  private pendingLength = 0;

  update(bytes: Uint8Array): void {
    this.length += bytes.length;
    let offset = 0;
    if (this.pendingLength) {
      const size = Math.min(64 - this.pendingLength, bytes.length);
      this.pending.set(bytes.subarray(0, size), this.pendingLength);
      this.pendingLength += size;
      offset += size;
      if (this.pendingLength === 64) {
        this.block(new DataView(this.pending.buffer), 0);
        this.pendingLength = 0;
      }
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (offset + 64 <= bytes.length) {
      this.block(view, offset);
      offset += 64;
    }
    if (offset < bytes.length) {
      this.pending.set(bytes.subarray(offset));
      this.pendingLength = bytes.length - offset;
    }
  }

  finish(): string {
    const tail = new Uint8Array(this.pendingLength < 56 ? 64 : 128);
    tail.set(this.pending.subarray(0, this.pendingLength));
    tail[this.pendingLength] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(tail.length - 8, Math.floor(this.length / 0x20000000));
    view.setUint32(tail.length - 4, (this.length * 8) >>> 0);
    for (let offset = 0; offset < tail.length; offset += 64) {
      this.block(view, offset);
    }
    return Array.from(this.state, (word) => word.toString(16).padStart(8, '0')).join('');
  }

  private block(view: DataView, offset: number): void {
    const words = this.words;
    for (let i = 0; i < 16; i += 1) words[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const a = words[i - 15];
      const b = words[i - 2];
      words[i] =
        words[i - 16]
        + (rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3))
        + words[i - 7]
        + (rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = this.state;
    for (let i = 0; i < 64; i += 1) {
      const first =
        (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + ROUNDS[i] + words[i]) >>> 0;
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + first) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (first + second) >>> 0;
    }
    this.state[0] += a;
    this.state[1] += b;
    this.state[2] += c;
    this.state[3] += d;
    this.state[4] += e;
    this.state[5] += f;
    this.state[6] += g;
    this.state[7] += h;
  }
}

const NATIVE_MAX_BYTES = 4 * 1024 * 1024;
const WORKER_MIN_BYTES = 256 * 1024;
const MAIN_THREAD_YIELD_STEP_BYTES = 64 * 1024;
const MAIN_THREAD_YIELD_BUDGET_MS = 16;
const DEFAULT_WORKER_IDLE_MS = 10_000;
const WORKER_STEP_TIMEOUT_MS = 30_000;

export type PublishedBlobHashWorkerLike = {
  postMessage(message: PublishedBlobHashWorkerRequest, transfer?: Transferable[]): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
  terminate(): void;
};

type PendingReply = {
  resolve: (response: PublishedBlobHashWorkerResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

class WorkerInfrastructureFailure extends Error {}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
}

function createAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  return new DOMException('SHA-256 哈希计算已取消。', 'AbortError');
}

let customWorkerFactory: (() => PublishedBlobHashWorkerLike) | null = null;
let workerIdleTimeoutMs = DEFAULT_WORKER_IDLE_MS;

const fallbackDiagnostics = {
  workerHits: 0,
  mainThreadFallbacks: 0,
  workerFailures: 0,
  workerTerminations: 0,
};

/** 维护单个按需拉起、空闲自动释放的 SHA-256 增量 Worker；遇 CSP/故障自动回退主线程。 */
class PublishedBlobHashWorkerClient {
  private worker: PublishedBlobHashWorkerLike | null = null;
  private unavailable = false;
  private nextJobId = 1;
  private readonly activeJobs = new Set<number>();
  private readonly pendingReplies = new Map<number, PendingReply>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  canUse(): boolean {
    if (this.unavailable) return false;
    return customWorkerFactory !== null || typeof Worker === 'function';
  }

  hasLiveWorker(): boolean {
    return this.worker !== null;
  }

  private ensureWorker(): PublishedBlobHashWorkerLike {
    if (this.unavailable) {
      throw new WorkerInfrastructureFailure('SHA-256 Worker 不可用。');
    }
    this.clearIdleTimer();
    if (this.worker) return this.worker;

    let worker: PublishedBlobHashWorkerLike;
    try {
      worker = customWorkerFactory
        ? customWorkerFactory()
        : new Worker(new URL('./publishedBlobHash.worker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      this.unavailable = true;
      fallbackDiagnostics.workerFailures += 1;
      throw new WorkerInfrastructureFailure(
        `SHA-256 Worker 创建失败：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    worker.addEventListener('message', (event) => {
      if (this.worker !== worker) return;
      const data = (event as MessageEvent<PublishedBlobHashWorkerResponse>)?.data;
      if (!data || typeof data.jobId !== 'number') return;
      const pending = this.pendingReplies.get(data.jobId);
      if (!pending) return;
      this.pendingReplies.delete(data.jobId);
      clearTimeout(pending.timer);
      if (data.type === 'error') {
        pending.reject(new WorkerInfrastructureFailure(data.message || 'SHA-256 Worker 计算失败。'));
      } else {
        pending.resolve(data);
      }
    });

    worker.addEventListener('error', (event) => {
      if (this.worker !== worker) return;
      const message = (event as { message?: string })?.message || 'SHA-256 Worker 运行时错误。';
      this.failWorker(new WorkerInfrastructureFailure(message));
    });

    worker.addEventListener('messageerror', () => {
      if (this.worker !== worker) return;
      this.failWorker(new WorkerInfrastructureFailure('SHA-256 Worker 消息反序列化失败。'));
    });

    this.worker = worker;
    return worker;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleTerminate(): void {
    if (!this.worker || this.activeJobs.size > 0) return;
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.activeJobs.size === 0) {
        this.terminateWorker();
      }
    }, workerIdleTimeoutMs);
    unrefTimer(this.idleTimer);
  }

  private terminateWorker(): void {
    this.clearIdleTimer();
    const current = this.worker;
    if (!current) return;
    this.worker = null;
    fallbackDiagnostics.workerTerminations += 1;
    try {
      current.terminate();
    } catch {
      // 终止异常不影响主流程。
    }
  }

  private failWorker(error: WorkerInfrastructureFailure): void {
    this.unavailable = true;
    fallbackDiagnostics.workerFailures += 1;
    this.terminateWorker();
    const pending = [...this.pendingReplies.values()];
    this.pendingReplies.clear();
    this.activeJobs.clear();
    for (const item of pending) {
      clearTimeout(item.timer);
      item.reject(error);
    }
  }

  private sendRequest(
    worker: PublishedBlobHashWorkerLike,
    request: PublishedBlobHashWorkerRequest,
    signal?: AbortSignal,
    transfer?: Transferable[],
  ): Promise<PublishedBlobHashWorkerResponse> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    return new Promise((resolve, reject) => {
      const jobId = request.jobId;
      const cleanupAbort = (): void => {
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = (): void => {
        const entry = this.pendingReplies.get(jobId);
        if (!entry) return;
        this.pendingReplies.delete(jobId);
        clearTimeout(entry.timer);
        cleanupAbort();
        try {
          worker.postMessage({ type: 'cancel', jobId });
        } catch {
          // 忽略已关闭 Worker 的取消投递失败。
        }
        reject(createAbortError(signal));
      };
      const timer = setTimeout(() => {
        if (!this.pendingReplies.has(jobId)) return;
        this.pendingReplies.delete(jobId);
        cleanupAbort();
        this.failWorker(new WorkerInfrastructureFailure('SHA-256 Worker 响应超时。'));
        reject(new WorkerInfrastructureFailure('SHA-256 Worker 响应超时。'));
      }, WORKER_STEP_TIMEOUT_MS);
      unrefTimer(timer);

      this.pendingReplies.set(jobId, {
        resolve: (response) => {
          cleanupAbort();
          resolve(response);
        },
        reject: (error) => {
          cleanupAbort();
          reject(error);
        },
        timer,
      });
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        if (transfer && transfer.length > 0) {
          worker.postMessage(request, transfer);
        } else {
          worker.postMessage(request);
        }
      } catch (error) {
        this.pendingReplies.delete(jobId);
        clearTimeout(timer);
        cleanupAbort();
        const failure = new WorkerInfrastructureFailure(
          `SHA-256 Worker 消息发送失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
        this.failWorker(failure);
        reject(failure);
      }
    });
  }

  /**
   * 双片流水线流式发送 Blob 切片至 Worker：
   * 任意时刻主线程仅持有至多 2 片分块（默认 <= 8 MiB），避免整包 arrayBuffer 内存峰值。
   */
  async hashBlob(blob: Blob, chunkBytes: number, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;
    this.activeJobs.add(jobId);
    let finished = false;

    try {
      await this.sendRequest(worker, { type: 'init', jobId }, signal);
      if (blob.size > 0) {
        let offset = 0;
        let nextRead: Promise<ArrayBuffer> | null = blob
          .slice(0, Math.min(blob.size, chunkBytes))
          .arrayBuffer();

        while (nextRead !== null) {
          const currentBuffer = await nextRead;
          signal?.throwIfAborted();
          offset += chunkBytes;
          nextRead = offset < blob.size
            ? blob.slice(offset, Math.min(blob.size, offset + chunkBytes)).arrayBuffer()
            : null;
          // 在等待 Worker 增量哈希当前片时并发预读下一片，I/O 与哈希重叠且内存严格有界。
          await this.sendRequest(
            worker,
            { type: 'chunk', jobId, chunk: currentBuffer },
            signal,
            [currentBuffer],
          );
        }
      }

      const response = await this.sendRequest(worker, { type: 'finish', jobId }, signal);
      finished = true;
      if (response.type !== 'done') {
        throw new WorkerInfrastructureFailure('SHA-256 Worker 返回了非预期响应。');
      }
      fallbackDiagnostics.workerHits += 1;
      return response.digest;
    } finally {
      this.activeJobs.delete(jobId);
      if (!finished && this.worker === worker) {
        try {
          worker.postMessage({ type: 'cancel', jobId });
        } catch {
          // 忽略已失效 Worker 的取消消息。
        }
      }
      this.scheduleIdleTerminate();
    }
  }

  /** 分片拷贝并 Transferable 发送至 Worker，不破坏调用方源 buffer 所有权。 */
  async hashBytes(bytes: Uint8Array, chunkBytes: number, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const worker = this.ensureWorker();
    const jobId = this.nextJobId++;
    this.activeJobs.add(jobId);
    let finished = false;

    try {
      await this.sendRequest(worker, { type: 'init', jobId }, signal);
      for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
        signal?.throwIfAborted();
        const end = Math.min(bytes.byteLength, offset + chunkBytes);
        const copy = new Uint8Array(end - offset);
        copy.set(bytes.subarray(offset, end));
        await this.sendRequest(
          worker,
          { type: 'chunk', jobId, chunk: copy.buffer },
          signal,
          [copy.buffer],
        );
      }

      const response = await this.sendRequest(worker, { type: 'finish', jobId }, signal);
      finished = true;
      if (response.type !== 'done') {
        throw new WorkerInfrastructureFailure('SHA-256 Worker 返回了非预期响应。');
      }
      fallbackDiagnostics.workerHits += 1;
      return response.digest;
    } finally {
      this.activeJobs.delete(jobId);
      if (!finished && this.worker === worker) {
        try {
          worker.postMessage({ type: 'cancel', jobId });
        } catch {
          // 忽略已失效 Worker 的取消消息。
        }
      }
      this.scheduleIdleTerminate();
    }
  }

  dispose(resetAvailability = true): void {
    this.terminateWorker();
    const pending = [...this.pendingReplies.values()];
    this.pendingReplies.clear();
    this.activeJobs.clear();
    for (const item of pending) {
      clearTimeout(item.timer);
      item.reject(new DOMException('SHA-256 Worker 已释放。', 'AbortError'));
    }
    if (resetAvailability) {
      this.unavailable = false;
    }
  }
}

const workerClient = new PublishedBlobHashWorkerClient();

async function hashBlobOnMainThreadChunked(
  blob: Blob,
  chunkBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  fallbackDiagnostics.mainThreadFallbacks += 1;
  const hash = new BlobSha256();
  let yieldedAt = performance.now();
  for (let offset = 0; offset < blob.size; offset += chunkBytes) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(await blob.slice(offset, offset + chunkBytes).arrayBuffer());
    // 保持大块 I/O，在小段 CPU 工作之间让出渲染线程，避免后台缓存冻结已显示的场景。
    for (let index = 0; index < bytes.length; index += MAIN_THREAD_YIELD_STEP_BYTES) {
      signal?.throwIfAborted();
      hash.update(bytes.subarray(index, index + MAIN_THREAD_YIELD_STEP_BYTES));
      if (performance.now() - yieldedAt >= MAIN_THREAD_YIELD_BUDGET_MS) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        yieldedAt = performance.now();
      }
    }
  }
  signal?.throwIfAborted();
  return hash.finish();
}

async function hashBytesOnMainThreadChunked(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<string> {
  fallbackDiagnostics.mainThreadFallbacks += 1;
  const hash = new BlobSha256();
  let yieldedAt = performance.now();
  for (let index = 0; index < bytes.byteLength; index += MAIN_THREAD_YIELD_STEP_BYTES) {
    signal?.throwIfAborted();
    hash.update(bytes.subarray(index, index + MAIN_THREAD_YIELD_STEP_BYTES));
    if (performance.now() - yieldedAt >= MAIN_THREAD_YIELD_BUDGET_MS) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      yieldedAt = performance.now();
    }
  }
  signal?.throwIfAborted();
  return hash.finish();
}

/** 大 Blob 或非安全上下文回退入口：优先流式 Worker，不可用时降级异步分片让出事件循环。 */
export async function hashPublishedBlobFallback(
  blob: Blob,
  chunkBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const shouldUseWorker =
    workerClient.canUse() && (blob.size > NATIVE_MAX_BYTES || blob.size >= WORKER_MIN_BYTES);

  if (shouldUseWorker) {
    try {
      return await workerClient.hashBlob(blob, chunkBytes, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      // Worker 基础设施不可用时静默回退至主线程异步分片让出路径。
    }
  }

  return hashBlobOnMainThreadChunked(blob, chunkBytes, signal);
}

/** 大内存缓冲或非安全上下文回退入口：优先流式 Worker，不可用时降级异步分片让出事件循环。 */
export async function hashPublishedBytesFallback(
  bytes: Uint8Array,
  chunkBytes: number,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const shouldUseWorker =
    workerClient.canUse()
    && (bytes.byteLength > NATIVE_MAX_BYTES || bytes.byteLength >= WORKER_MIN_BYTES);

  if (shouldUseWorker) {
    try {
      return await workerClient.hashBytes(bytes, chunkBytes, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }

  return hashBytesOnMainThreadChunked(bytes, signal);
}

export function configurePublishedBlobHashFallbackWorker(options: {
  factory?: (() => PublishedBlobHashWorkerLike) | null;
  idleTimeoutMs?: number;
}): void {
  workerClient.dispose(true);
  if ('factory' in options) {
    customWorkerFactory = options.factory ?? null;
  }
  if (typeof options.idleTimeoutMs === 'number' && options.idleTimeoutMs >= 0) {
    workerIdleTimeoutMs = options.idleTimeoutMs;
  } else {
    workerIdleTimeoutMs = DEFAULT_WORKER_IDLE_MS;
  }
}

export function disposePublishedBlobHashFallbackWorker(): void {
  workerClient.dispose(true);
}

export function getPublishedBlobHashFallbackDiagnostics(): Readonly<{
  workerHits: number;
  mainThreadFallbacks: number;
  workerFailures: number;
  workerTerminations: number;
  hasLiveWorker: boolean;
}> {
  return Object.freeze({
    ...fallbackDiagnostics,
    hasLiveWorker: workerClient.hasLiveWorker(),
  });
}
