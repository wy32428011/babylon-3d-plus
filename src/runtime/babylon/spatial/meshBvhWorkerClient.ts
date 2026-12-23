import {
  MeshBvh,
  type MeshBvhBuildOptions,
} from './MeshBvh.ts';
import type {
  MeshBvhWorkerRequest,
  MeshBvhWorkerResponse,
} from './meshBvh.worker.ts';

export type MeshBvhWorkerLike = {
  onmessage: ((event: MessageEvent<MeshBvhWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent | { message?: string; preventDefault?: () => void }) => void) | null;
  onmessageerror?: ((event: Event) => void) | null;
  postMessage: (message: MeshBvhWorkerRequest, transfer?: Transferable[]) => void;
  terminate: () => void;
};

export type MeshBvhWorkerClientOptions = {
  /** Worker 空闲自动释放时长（毫秒），默认 15s；<= 0 表示任务完成后立即释放。 */
  idleTimeoutMs?: number;
  /** 仅供测试注入受控 Worker 桩；生产环境自动创建原生模块 Worker。 */
  createWorker?: () => MeshBvhWorkerLike;
};

export type MeshBvhAsyncBuildOptions = MeshBvhBuildOptions & {
  signal?: AbortSignal;
};

type PendingJob = {
  readonly id: number;
  readonly positionsCopy: Float32Array;
  readonly indicesCopy: Uint32Array | null;
  readonly buildOptions: MeshBvhBuildOptions;
  readonly resolve: (bvh: MeshBvh) => void;
  readonly reject: (error: unknown) => void;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => void;
};

function createAbortError(): DOMException {
  return new DOMException('MeshBvh 异步构建已取消。', 'AbortError');
}

function cloneToFloat32(raw: ArrayLike<number>): Float32Array {
  if (raw instanceof Float32Array) return raw.slice();
  const out = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i];
  }
  return out;
}

function cloneToUint32(raw: ArrayLike<number> | null): Uint32Array | null {
  if (!raw || raw.length === 0) return null;
  if (raw instanceof Uint32Array) return raw.slice();
  const out = new Uint32Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw[i] >>> 0;
  }
  return out;
}

/**
 * 扁平 MeshBvh 异步构建客户端：
 * - 在真实浏览器支持 Worker 时拷贝几何缓冲并通过 Transferable 送入独立 Worker 建树再零拷贝回传；
 * - 绝不 transfer 或篡改源网格的原始 ArrayBuffer；
 * - 在 Node / NullEngine / CSP 受限 / Worker 故障时自动透明回退同步 MeshBvh.build，绝不报错。
 */
export class MeshBvhWorkerClient {
  private readonly idleTimeoutMs: number;
  private readonly createWorkerOverride?: () => MeshBvhWorkerLike;
  private worker: MeshBvhWorkerLike | null = null;
  private workerUnavailable = false;
  private nextRequestId = 1;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<number, PendingJob>();
  private disposed = false;

  private workerBuildCount = 0;
  private syncFallbackCount = 0;

  constructor(options: MeshBvhWorkerClientOptions = {}) {
    this.idleTimeoutMs = options.idleTimeoutMs ?? 15_000;
    this.createWorkerOverride = options.createWorker;
  }

  getMetrics(): Readonly<{
    workerBuildCount: number;
    syncFallbackCount: number;
    workerActive: boolean;
    pendingCount: number;
  }> {
    return Object.freeze({
      workerBuildCount: this.workerBuildCount,
      syncFallbackCount: this.syncFallbackCount,
      workerActive: this.worker !== null,
      pendingCount: this.pending.size,
    });
  }

  async buildAsync(
    positions: ArrayLike<number>,
    indices: ArrayLike<number> | null = null,
    options: MeshBvhAsyncBuildOptions = {},
  ): Promise<MeshBvh> {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    if (this.disposed) {
      throw createAbortError();
    }

    const buildOptions: MeshBvhBuildOptions = {
      strategy: options.strategy,
      maxLeafTris: options.maxLeafTris,
      maxDepth: options.maxDepth,
      sahBuckets: options.sahBuckets,
    };

    const worker = this.ensureWorker();
    if (!worker) {
      this.syncFallbackCount += 1;
      return MeshBvh.build(positions, indices, buildOptions);
    }

    // 拷贝独立副本用于 Transferable 传输；同时保留可回退副本以应对 Worker 异常崩溃。
    const positionsTransfer = cloneToFloat32(positions);
    const indicesTransfer = cloneToUint32(indices);
    const positionsFallback = positionsTransfer.slice();
    const indicesFallback = indicesTransfer ? indicesTransfer.slice() : null;

    this.clearIdleTimer();
    const id = this.nextRequestId;
    this.nextRequestId += 1;

    return new Promise<MeshBvh>((resolve, reject) => {
      const cleanupJob = (job: PendingJob): void => {
        if (job.signal && job.onAbort) {
          job.signal.removeEventListener('abort', job.onAbort);
        }
      };

      const onAbort = (): void => {
        const job = this.pending.get(id);
        if (!job) return;
        this.pending.delete(id);
        cleanupJob(job);
        reject(createAbortError());
        this.scheduleIdleRelease();
      };

      const job: PendingJob = {
        id,
        positionsCopy: positionsFallback,
        indicesCopy: indicesFallback,
        buildOptions,
        resolve: (bvh) => {
          cleanupJob(job);
          resolve(bvh);
        },
        reject: (err) => {
          cleanupJob(job);
          reject(err);
        },
        signal: options.signal,
        onAbort,
      };

      this.pending.set(id, job);
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        const transfer: Transferable[] = [positionsTransfer.buffer];
        if (indicesTransfer) transfer.push(indicesTransfer.buffer);
        worker.postMessage(
          {
            id,
            positions: positionsTransfer,
            indices: indicesTransfer,
            options: buildOptions,
          },
          transfer,
        );
      } catch {
        this.pending.delete(id);
        this.disableWorkerAndFallbackPending(job);
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearIdleTimer();
    this.terminateWorker();
    const pendingJobs = [...this.pending.values()];
    this.pending.clear();
    for (const job of pendingJobs) {
      job.reject(createAbortError());
    }
  }

  private ensureWorker(): MeshBvhWorkerLike | null {
    if (this.disposed || this.workerUnavailable) return null;
    if (this.worker) return this.worker;
    if (!this.createWorkerOverride && typeof Worker === 'undefined') {
      this.workerUnavailable = true;
      return null;
    }

    try {
      const created = this.createWorkerOverride
        ? this.createWorkerOverride()
        : (new Worker(new URL('./meshBvh.worker.ts', import.meta.url), {
          type: 'module',
        }) as unknown as MeshBvhWorkerLike);

      created.onmessage = (event: MessageEvent<MeshBvhWorkerResponse>) => {
        const data = event.data;
        if (!data || typeof data.id !== 'number') return;
        const job = this.pending.get(data.id);
        if (!job) {
          this.scheduleIdleRelease();
          return;
        }
        this.pending.delete(data.id);

        if (data.ok) {
          try {
            const bvh = MeshBvh.fromSerialized(data.serialized);
            this.workerBuildCount += 1;
            job.resolve(bvh);
            this.scheduleIdleRelease();
            return;
          } catch {
            // 反序列化异常时透明回退同步构建。
          }
        }

        this.syncFallbackCount += 1;
        job.resolve(MeshBvh.build(job.positionsCopy, job.indicesCopy, job.buildOptions));
        this.scheduleIdleRelease();
      };

      created.onerror = (event) => {
        if (event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
        this.disableWorkerAndFallbackPending();
      };

      created.onmessageerror = () => {
        this.disableWorkerAndFallbackPending();
      };

      this.worker = created;
      return created;
    } catch {
      this.workerUnavailable = true;
      return null;
    }
  }

  private disableWorkerAndFallbackPending(extraJob?: PendingJob): void {
    this.workerUnavailable = true;
    this.clearIdleTimer();
    this.terminateWorker();

    const jobs = [...this.pending.values()];
    this.pending.clear();
    if (extraJob) jobs.push(extraJob);

    for (const job of jobs) {
      if (job.signal?.aborted || this.disposed) {
        job.reject(createAbortError());
        continue;
      }
      this.syncFallbackCount += 1;
      job.resolve(MeshBvh.build(job.positionsCopy, job.indicesCopy, job.buildOptions));
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleRelease(): void {
    if (this.disposed || this.pending.size > 0 || !this.worker) return;
    this.clearIdleTimer();
    if (this.idleTimeoutMs <= 0) {
      this.terminateWorker();
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pending.size === 0) {
        this.terminateWorker();
      }
    }, this.idleTimeoutMs);
    // 在 Node 环境下避免空闲定时器阻止进程退出。
    if (typeof (this.idleTimer as unknown as { unref?: () => void }).unref === 'function') {
      (this.idleTimer as unknown as { unref: () => void }).unref();
    }
  }

  private terminateWorker(): void {
    if (!this.worker) return;
    const target = this.worker;
    this.worker = null;
    target.onmessage = null;
    target.onerror = null;
    target.onmessageerror = null;
    try {
      target.terminate();
    } catch {
      // 忽略已终止 Worker 的重复销毁异常。
    }
  }
}

let sharedWorkerClient: MeshBvhWorkerClient | null = null;

/** 使用共享 Worker 客户端异步构建 MeshBvh（Node 或受限环境自动同步回退）。 */
export function buildMeshBvhAsync(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null = null,
  options: MeshBvhAsyncBuildOptions = {},
): Promise<MeshBvh> {
  if (!sharedWorkerClient) {
    sharedWorkerClient = new MeshBvhWorkerClient();
  }
  return sharedWorkerClient.buildAsync(positions, indices, options);
}

/** 主动释放共享 Worker 客户端（适用于场景销毁或测试清理）。 */
export function disposeSharedMeshBvhWorkerClient(): void {
  if (!sharedWorkerClient) return;
  sharedWorkerClient.dispose();
  sharedWorkerClient = null;
}
