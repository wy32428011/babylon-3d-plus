import {
  computePolylinePathMatrices,
  computeTrsMatrices,
  type MatrixDirtyRange,
  type MotionForwardAxis,
} from './motionMatrixMath.ts';
import type {
  MotionMatrixPayload,
  MotionMatrixPolylinePayload,
  MotionMatrixTrsPayload,
  MotionMatrixWorkerRequest,
  MotionMatrixWorkerResponse,
} from './motionMatrix.worker.ts';

export type {
  MatrixDirtyRange,
  MotionForwardAxis,
  MotionMatrixPayload,
  MotionMatrixPolylinePayload,
  MotionMatrixTrsPayload,
};

export type MotionMatrixWorkerLike = {
  onmessage: ((event: MessageEvent<MotionMatrixWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent | { message?: string; preventDefault?: () => void }) => void) | null;
  onmessageerror?: ((event: Event) => void) | null;
  postMessage: (message: MotionMatrixWorkerRequest, transfer?: Transferable[]) => void;
  terminate: () => void;
};

export type MatrixBatchFrameResult = {
  readonly batchKey: string;
  readonly frameId: number;
  readonly activeCount: number;
  /** 完整当前帧矩阵视图（至少 activeCount * 16 floats），可直接喂给 thinInstanceSetBuffer。 */
  readonly matrices: Float32Array;
  /** 合并后的连续脏实例区间（实例行偏移/数量），可直接喂给 thinInstancePartialBufferUpdate。 */
  readonly dirtyRanges: readonly MatrixDirtyRange[];
  readonly dirtyInstanceCount: number;
  readonly mode: 'worker' | 'sync-fallback';
  readonly computeTimeMs: number;
  /** 本帧零变更且活跃实例数未变化时为 true。 */
  readonly skipped: boolean;
};

export type MotionMatrixWorkerMetrics = {
  readonly mode: 'worker' | 'sync-fallback';
  readonly disposed: boolean;
  readonly totalSubmittedFrames: number;
  readonly workerCompletedFrames: number;
  readonly syncFallbackFrames: number;
  readonly coalescedDroppedFrames: number;
  readonly zeroChangeSkippedFrames: number;
  readonly lastDirtyInstanceCount: number;
  readonly lastActiveInstanceCount: number;
  readonly activeBatchCount: number;
  readonly inFlightBatchCount: number;
};

export type MotionMatrixWorkerPipelineOptions = {
  /** 每批次初始预分配实例容量（每个乒乓缓冲槽各持有一块 Float32Array），默认 128。 */
  readonly initialCapacity?: number;
  /** 脏实例判断浮点容差；默认 0（位级比较），可设为如 1e-6 过滤微小抖动。 */
  readonly dirtyEpsilon?: number;
  /** 强制使用同步回退路径（默认 false；在 Node/无 Worker 环境下自动回退）。 */
  readonly forceSyncFallback?: boolean;
  /** 仅供测试或定制加载注入受控 Worker 工厂。 */
  readonly createWorker?: () => MotionMatrixWorkerLike;
  /** 任意批次最新帧计算完成时的统一回调（可用于零 Promise 分配的渲染循环接入）。 */
  readonly onFrameReady?: (result: MatrixBatchFrameResult) => void;
};

export type SubmitFrameOptions = {
  /** 批次标识，默认 'default'；不同批次拥有独立的 A/B 乒乓双缓冲与背压槽位。 */
  readonly batchKey?: string;
  /** 覆盖管线级脏判定容差。 */
  readonly dirtyEpsilon?: number;
  /** 是否在本次提交前清空该批次上一帧差异历史。 */
  readonly resetDiffHistory?: boolean;
};

type PingPongSlot = {
  matrices: Float32Array;
  capacity: number;
  detached: boolean;
};

type PendingSnapshot = {
  readonly payload: MotionMatrixPayload;
  readonly dirtyEpsilon: number;
  readonly resetDiffHistory: boolean;
  readonly resolvers: Array<(result: MatrixBatchFrameResult) => void>;
};

type InFlightJob = {
  readonly frameId: number;
  readonly slotIndex: 0 | 1;
  readonly payload: MotionMatrixPayload;
  readonly dirtyEpsilon: number;
  readonly resetDiffHistory: boolean;
  readonly resolvers: Array<(result: MatrixBatchFrameResult) => void>;
};

type BatchPipelineState = {
  readonly batchKey: string;
  readonly slots: [PingPongSlot, PingPongSlot];
  latestReadableSlot: 0 | 1 | null;
  inFlight: InFlightJob | null;
  pending: PendingSnapshot | null;
  lastActiveCount: number;
  lastResult: MatrixBatchFrameResult | null;
  /** 仅在同步回退路径使用的上一帧权威镜像（Worker 模式下由 Worker 侧维护）。 */
  syncMirror: Float32Array | null;
  syncMirrorCount: number;
};

const DEFAULT_BATCH_KEY = 'default';
const DEFAULT_INITIAL_CAPACITY = 128;

function nextCapacity(needed: number, current: number): number {
  let cap = Math.max(16, current);
  while (cap < needed) cap *= 2;
  return cap;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function clonePayload(payload: MotionMatrixPayload): MotionMatrixPayload {
  if (payload.mode === 'trs') {
    const count = payload.count;
    return {
      mode: 'trs',
      count,
      positions: payload.positions.slice(0, count * 3),
      rotationsQuat: payload.rotationsQuat ? payload.rotationsQuat.slice(0, count * 4) : null,
      scales: payload.scales ? payload.scales.slice(0, count * 3) : null,
    };
  }
  const count = payload.count;
  return {
    mode: 'polyline',
    count,
    waypoints: payload.waypoints.slice(),
    cumulativeLengths: payload.cumulativeLengths.slice(),
    distances: payload.distances.slice(0, count),
    closed: payload.closed,
    scales: payload.scales ? payload.scales.slice(0, count * 3) : null,
    yOffsets: payload.yOffsets ? payload.yOffsets.slice(0, count) : null,
    forwardAxis: payload.forwardAxis,
  };
}

/**
 * 高频轨迹与矩阵计算 Web Worker 管线（Transferable Float32Array 乒乓双缓冲，零跨源隔离头依赖）。
 *
 * 特性：
 * - 每批次预分配 A/B 两块 Float32Array 缓冲，提交计算时将空闲槽位 ArrayBuffer 零拷贝 Transfer 给 Worker，
 *   计算完成后 Transfer 回主线程交替复用，稳态 0 缓冲分配；
 * - 高频背压合并：上一帧未回包时，新状态直接覆写 `pendingSnapshot`，不积压延迟队列；
 * - 优雅降级：Node/NullEngine、无 Worker、构造或运行期故障、或显式 `forceSyncFallback: true` 时，
 *   透明回退同步 `motionMatrixMath.ts`，API 与返回值 100% 一致。
 */
export class MotionMatrixWorkerPipeline {
  private readonly initialCapacity: number;
  private readonly defaultDirtyEpsilon: number;
  private readonly forceSyncFallback: boolean;
  private readonly createWorkerOverride?: () => MotionMatrixWorkerLike;
  private onFrameReadyCallback?: (result: MatrixBatchFrameResult) => void;

  private worker: MotionMatrixWorkerLike | null = null;
  private workerUnavailable = false;
  private disposed = false;
  private nextFrameId = 1;

  private readonly batches = new Map<string, BatchPipelineState>();

  private totalSubmittedFrames = 0;
  private workerCompletedFrames = 0;
  private syncFallbackFrames = 0;
  private coalescedDroppedFrames = 0;
  private zeroChangeSkippedFrames = 0;
  private lastDirtyInstanceCount = 0;
  private lastActiveInstanceCount = 0;

  constructor(options: MotionMatrixWorkerPipelineOptions = {}) {
    this.initialCapacity = Math.max(16, Math.floor(options.initialCapacity ?? DEFAULT_INITIAL_CAPACITY));
    this.defaultDirtyEpsilon = Math.max(0, options.dirtyEpsilon ?? 0);
    this.forceSyncFallback = options.forceSyncFallback === true;
    this.createWorkerOverride = options.createWorker;
    this.onFrameReadyCallback = options.onFrameReady;
    if (this.forceSyncFallback) {
      this.workerUnavailable = true;
    }
  }

  /** 注册或替换帧完成监听回调。 */
  setOnFrameReady(callback: ((result: MatrixBatchFrameResult) => void) | undefined): void {
    if (this.disposed) return;
    this.onFrameReadyCallback = callback;
  }

  /** 提交一帧 TRS/四元数矩阵计算，返回该帧（或背压合并后最新帧）结果。 */
  submitTrsFrame(
    input: Omit<MotionMatrixTrsPayload, 'mode'>,
    options: SubmitFrameOptions = {},
  ): Promise<MatrixBatchFrameResult> {
    return this.submitPayload({ mode: 'trs', ...input }, options);
  }

  /** 提交一帧折线路径距离采样计算，返回该帧（或背压合并后最新帧）结果。 */
  submitPolylineFrame(
    input: Omit<MotionMatrixPolylinePayload, 'mode'>,
    options: SubmitFrameOptions = {},
  ): Promise<MatrixBatchFrameResult> {
    return this.submitPayload({ mode: 'polyline', ...input }, options);
  }

  /**
   * 零 Promise 分配的即发即弃投递入口（配合 `onFrameReady` 回调使用），
   * 在高频 60fps 动画/MQTT 热循环中避免额外 Promise 对象分配。
   */
  enqueueTrsFrame(
    input: Omit<MotionMatrixTrsPayload, 'mode'>,
    options: SubmitFrameOptions = {},
  ): void {
    this.enqueuePayload({ mode: 'trs', ...input }, options, null);
  }

  /** 零 Promise 分配的折线路径采样投递入口（配合 `onFrameReady` 回调使用）。 */
  enqueuePolylineFrame(
    input: Omit<MotionMatrixPolylinePayload, 'mode'>,
    options: SubmitFrameOptions = {},
  ): void {
    this.enqueuePayload({ mode: 'polyline', ...input }, options, null);
  }

  /** 获取某批次最近一次已完成帧的只读结果快照。 */
  getLatestFrame(batchKey = DEFAULT_BATCH_KEY): MatrixBatchFrameResult | null {
    return this.batches.get(batchKey)?.lastResult ?? null;
  }

  /** 清空指定批次（或全部批次）的上一帧差异缓存。 */
  resetBatch(batchKey?: string): void {
    if (this.disposed) return;
    if (batchKey !== undefined) {
      const batch = this.batches.get(batchKey);
      if (batch) {
        batch.syncMirrorCount = 0;
        batch.lastActiveCount = 0;
      }
    } else {
      for (const batch of this.batches.values()) {
        batch.syncMirrorCount = 0;
        batch.lastActiveCount = 0;
      }
    }
    if (this.worker && !this.workerUnavailable) {
      try {
        this.worker.postMessage({ type: 'resetBatch', batchKey });
      } catch {
        // 忽略重置消息通信失败；后续计算仍可回退同步路径。
      }
    }
  }

  /** 获取运行指标快照。 */
  getMetrics(): Readonly<MotionMatrixWorkerMetrics> {
    let inFlightBatchCount = 0;
    for (const batch of this.batches.values()) {
      if (batch.inFlight !== null) inFlightBatchCount += 1;
    }
    const useSync = this.forceSyncFallback
      || this.workerUnavailable
      || (!this.createWorkerOverride && typeof Worker === 'undefined');
    return Object.freeze({
      mode: useSync ? 'sync-fallback' : 'worker',
      disposed: this.disposed,
      totalSubmittedFrames: this.totalSubmittedFrames,
      workerCompletedFrames: this.workerCompletedFrames,
      syncFallbackFrames: this.syncFallbackFrames,
      coalescedDroppedFrames: this.coalescedDroppedFrames,
      zeroChangeSkippedFrames: this.zeroChangeSkippedFrames,
      lastDirtyInstanceCount: this.lastDirtyInstanceCount,
      lastActiveInstanceCount: this.lastActiveInstanceCount,
      activeBatchCount: this.batches.size,
      inFlightBatchCount,
    });
  }

  /** 立即终止 Worker 并释放全部回调与缓冲引用。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onFrameReadyCallback = undefined;
    this.terminateWorker();
    for (const batch of this.batches.values()) {
      batch.inFlight = null;
      batch.pending = null;
      batch.lastResult = null;
      batch.syncMirror = null;
      batch.syncMirrorCount = 0;
    }
    this.batches.clear();
  }

  private submitPayload(
    payload: MotionMatrixPayload,
    options: SubmitFrameOptions,
  ): Promise<MatrixBatchFrameResult> {
    if (this.disposed) {
      return Promise.reject(new Error('MotionMatrixWorkerPipeline 已释放，无法继续提交计算帧。'));
    }
    return new Promise<MatrixBatchFrameResult>((resolve) => {
      this.enqueuePayload(payload, options, resolve);
    });
  }

  private enqueuePayload(
    payload: MotionMatrixPayload,
    options: SubmitFrameOptions,
    resolver: ((result: MatrixBatchFrameResult) => void) | null,
  ): void {
    if (this.disposed) return;
    const batchKey = options.batchKey ?? DEFAULT_BATCH_KEY;
    const dirtyEpsilon = Math.max(0, options.dirtyEpsilon ?? this.defaultDirtyEpsilon);
    const resetDiffHistory = options.resetDiffHistory === true;
    const batch = this.getOrCreateBatch(batchKey);
    this.totalSubmittedFrames += 1;

    const worker = this.ensureWorker();
    if (!worker) {
      const result = this.executeSync(batch, payload, dirtyEpsilon, resetDiffHistory);
      if (resolver) resolver(result);
      this.emitFrameReady(result);
      return;
    }

    // 拷贝独立输入快照，既保护调用方原数组不被覆写，也支持背压覆写与故障同步回退。
    const cloned = clonePayload(payload);

    if (batch.inFlight !== null) {
      if (batch.pending !== null) {
        this.coalescedDroppedFrames += 1;
        const mergedResolvers = batch.pending.resolvers;
        if (resolver) mergedResolvers.push(resolver);
        batch.pending = {
          payload: cloned,
          dirtyEpsilon,
          resetDiffHistory: batch.pending.resetDiffHistory || resetDiffHistory,
          resolvers: mergedResolvers,
        };
      } else {
        batch.pending = {
          payload: cloned,
          dirtyEpsilon,
          resetDiffHistory,
          resolvers: resolver ? [resolver] : [],
        };
      }
      return;
    }

    this.dispatchToWorker(
      worker,
      batch,
      cloned,
      dirtyEpsilon,
      resetDiffHistory,
      resolver ? [resolver] : [],
    );
  }

  private getOrCreateBatch(batchKey: string): BatchPipelineState {
    let batch = this.batches.get(batchKey);
    if (!batch) {
      const cap = this.initialCapacity;
      batch = {
        batchKey,
        slots: [
          { matrices: new Float32Array(cap * 16), capacity: cap, detached: false },
          { matrices: new Float32Array(cap * 16), capacity: cap, detached: false },
        ],
        latestReadableSlot: null,
        inFlight: null,
        pending: null,
        lastActiveCount: 0,
        lastResult: null,
        syncMirror: null,
        syncMirrorCount: 0,
      };
      this.batches.set(batchKey, batch);
    }
    return batch;
  }

  private selectSendSlotIndex(batch: BatchPipelineState): 0 | 1 {
    if (batch.latestReadableSlot === 0 && !batch.slots[1].detached) return 1;
    if (batch.latestReadableSlot === 1 && !batch.slots[0].detached) return 0;
    return !batch.slots[0].detached ? 0 : 1;
  }

  private dispatchToWorker(
    worker: MotionMatrixWorkerLike,
    batch: BatchPipelineState,
    payload: MotionMatrixPayload,
    dirtyEpsilon: number,
    resetDiffHistory: boolean,
    resolvers: Array<(result: MatrixBatchFrameResult) => void>,
  ): void {
    const slotIndex = this.selectSendSlotIndex(batch);
    const slot = batch.slots[slotIndex];
    const needed = payload.count;
    if (slot.detached || slot.capacity < needed || slot.matrices.byteLength < needed * 16 * 4) {
      const cap = nextCapacity(needed, slot.capacity);
      slot.matrices = new Float32Array(cap * 16);
      slot.capacity = cap;
      slot.detached = false;
    }

    const frameId = this.nextFrameId;
    this.nextFrameId += 1;
    const outBuffer = slot.matrices.buffer as ArrayBuffer;
    slot.detached = true;

    const job: InFlightJob = {
      frameId,
      slotIndex,
      payload,
      dirtyEpsilon,
      resetDiffHistory,
      resolvers,
    };
    batch.inFlight = job;

    const request: MotionMatrixWorkerRequest = {
      type: 'compute',
      frameId,
      batchKey: batch.batchKey,
      outputBuffer: outBuffer,
      outputCapacity: slot.capacity,
      dirtyEpsilon,
      resetDiffHistory,
      payload,
    };

    try {
      worker.postMessage(request, [outBuffer]);
    } catch {
      batch.inFlight = null;
      this.disableWorkerAndFallbackAll(batch, job);
    }
  }

  private handleWorkerMessage(response: MotionMatrixWorkerResponse): void {
    if (this.disposed || !response || response.type !== 'result') return;
    const batch = this.batches.get(response.batchKey);
    if (!batch || !batch.inFlight || batch.inFlight.frameId !== response.frameId) {
      return;
    }

    const job = batch.inFlight;
    batch.inFlight = null;

    // 无论成功或失败，均先收回主线程 Transfer 回来的乒乓缓冲所有权。
    const slot = batch.slots[job.slotIndex];
    if (response.outputBuffer && response.outputBuffer.byteLength > 0) {
      slot.capacity = response.outputCapacity;
      slot.matrices = new Float32Array(response.outputBuffer);
      slot.detached = false;
    } else {
      const cap = nextCapacity(job.payload.count, slot.capacity);
      slot.matrices = new Float32Array(cap * 16);
      slot.capacity = cap;
      slot.detached = false;
    }

    let result: MatrixBatchFrameResult;
    if (response.ok) {
      const activeCount = response.activeCount;
      const skipped = response.dirtyRanges.length === 0 && activeCount === batch.lastActiveCount;
      batch.latestReadableSlot = job.slotIndex;
      batch.lastActiveCount = activeCount;
      this.workerCompletedFrames += 1;
      if (skipped) this.zeroChangeSkippedFrames += 1;
      this.lastDirtyInstanceCount = response.dirtyInstanceCount;
      this.lastActiveInstanceCount = activeCount;

      result = {
        batchKey: batch.batchKey,
        frameId: response.frameId,
        activeCount,
        matrices: slot.matrices,
        dirtyRanges: response.dirtyRanges,
        dirtyInstanceCount: response.dirtyInstanceCount,
        mode: 'worker',
        computeTimeMs: response.computeTimeMs,
        skipped,
      };
      batch.lastResult = result;
    } else {
      // Worker 内部计算异常时透明回退同步路径，保持高可用。
      result = this.executeSync(batch, job.payload, job.dirtyEpsilon, job.resetDiffHistory);
    }

    for (let i = 0; i < job.resolvers.length; i += 1) {
      job.resolvers[i](result);
    }
    this.emitFrameReady(result);

    // 立即检查背压槽位：若有最新待算快照，马上调度到另一块空闲乒乓缓冲。
    if (!this.disposed && batch.pending !== null) {
      const next = batch.pending;
      batch.pending = null;
      const worker = this.ensureWorker();
      if (worker) {
        this.dispatchToWorker(
          worker,
          batch,
          next.payload,
          next.dirtyEpsilon,
          next.resetDiffHistory,
          next.resolvers,
        );
      } else {
        const syncResult = this.executeSync(
          batch,
          next.payload,
          next.dirtyEpsilon,
          next.resetDiffHistory,
        );
        for (let i = 0; i < next.resolvers.length; i += 1) {
          next.resolvers[i](syncResult);
        }
        this.emitFrameReady(syncResult);
      }
    }
  }

  private executeSync(
    batch: BatchPipelineState,
    payload: MotionMatrixPayload,
    dirtyEpsilon: number,
    resetDiffHistory: boolean,
  ): MatrixBatchFrameResult {
    const startMs = nowMs();
    const slotIndex = this.selectSendSlotIndex(batch);
    const slot = batch.slots[slotIndex];
    const needed = payload.count;

    if (slot.detached || slot.capacity < needed || slot.matrices.length < needed * 16) {
      const cap = nextCapacity(needed, slot.capacity);
      slot.matrices = new Float32Array(cap * 16);
      slot.capacity = cap;
      slot.detached = false;
    }

    if (resetDiffHistory) {
      batch.syncMirrorCount = 0;
    }
    if (!batch.syncMirror || batch.syncMirror.length < needed * 16) {
      const cap = nextCapacity(needed, batch.syncMirror ? Math.floor(batch.syncMirror.length / 16) : slot.capacity);
      const resized = new Float32Array(cap * 16);
      if (batch.syncMirror && batch.syncMirrorCount > 0) {
        resized.set(batch.syncMirror.subarray(0, batch.syncMirrorCount * 16), 0);
      }
      batch.syncMirror = resized;
    }

    const diffOptions = {
      previousMatrices: batch.syncMirror,
      previousCount: batch.syncMirrorCount,
      dirtyEpsilon,
      syncPreviousMirror: true,
    };

    const stats = payload.mode === 'trs'
      ? computeTrsMatrices(payload, slot.matrices, diffOptions)
      : computePolylinePathMatrices(payload, slot.matrices, diffOptions);

    const frameId = this.nextFrameId;
    this.nextFrameId += 1;
    const skipped = stats.dirtyRanges.length === 0 && stats.activeCount === batch.lastActiveCount;
    batch.syncMirrorCount = stats.activeCount;
    batch.latestReadableSlot = slotIndex;
    batch.lastActiveCount = stats.activeCount;

    this.syncFallbackFrames += 1;
    if (skipped) this.zeroChangeSkippedFrames += 1;
    this.lastDirtyInstanceCount = stats.dirtyInstanceCount;
    this.lastActiveInstanceCount = stats.activeCount;

    const result: MatrixBatchFrameResult = {
      batchKey: batch.batchKey,
      frameId,
      activeCount: stats.activeCount,
      matrices: slot.matrices,
      dirtyRanges: stats.dirtyRanges,
      dirtyInstanceCount: stats.dirtyInstanceCount,
      mode: 'sync-fallback',
      computeTimeMs: Math.max(0, nowMs() - startMs),
      skipped,
    };
    batch.lastResult = result;
    return result;
  }

  private ensureWorker(): MotionMatrixWorkerLike | null {
    if (this.disposed || this.workerUnavailable || this.forceSyncFallback) return null;
    if (this.worker) return this.worker;
    if (!this.createWorkerOverride && typeof Worker === 'undefined') {
      this.workerUnavailable = true;
      return null;
    }

    try {
      const created = this.createWorkerOverride
        ? this.createWorkerOverride()
        : (new Worker(new URL('./motionMatrix.worker.ts', import.meta.url), {
          type: 'module',
        }) as unknown as MotionMatrixWorkerLike);

      created.onmessage = (event: MessageEvent<MotionMatrixWorkerResponse>) => {
        this.handleWorkerMessage(event.data);
      };
      created.onerror = (event) => {
        if (event && typeof event.preventDefault === 'function') {
          event.preventDefault();
        }
        this.disableWorkerAndFallbackAll();
      };
      created.onmessageerror = () => {
        this.disableWorkerAndFallbackAll();
      };

      this.worker = created;
      return created;
    } catch {
      this.workerUnavailable = true;
      return null;
    }
  }

  private disableWorkerAndFallbackAll(
    extraBatch?: BatchPipelineState,
    extraJob?: InFlightJob,
  ): void {
    this.workerUnavailable = true;
    this.terminateWorker();

    if (this.disposed) return;

    const toRun: Array<{
      batch: BatchPipelineState;
      payload: MotionMatrixPayload;
      dirtyEpsilon: number;
      resetDiffHistory: boolean;
      resolvers: Array<(result: MatrixBatchFrameResult) => void>;
    }> = [];

    if (extraBatch && extraJob) {
      toRun.push({
        batch: extraBatch,
        payload: extraJob.payload,
        dirtyEpsilon: extraJob.dirtyEpsilon,
        resetDiffHistory: extraJob.resetDiffHistory,
        resolvers: extraJob.resolvers,
      });
    }

    for (const batch of this.batches.values()) {
      const pending = batch.pending;
      const inFlight = batch.inFlight;
      batch.inFlight = null;
      batch.pending = null;

      if (inFlight && pending) {
        // 既有飞行帧又有更新的 pending，合并两者等待者直接计算最新快照。
        this.coalescedDroppedFrames += 1;
        toRun.push({
          batch,
          payload: pending.payload,
          dirtyEpsilon: pending.dirtyEpsilon,
          resetDiffHistory: inFlight.resetDiffHistory || pending.resetDiffHistory,
          resolvers: [...inFlight.resolvers, ...pending.resolvers],
        });
      } else if (inFlight) {
        toRun.push({
          batch,
          payload: inFlight.payload,
          dirtyEpsilon: inFlight.dirtyEpsilon,
          resetDiffHistory: inFlight.resetDiffHistory,
          resolvers: inFlight.resolvers,
        });
      } else if (pending) {
        toRun.push({
          batch,
          payload: pending.payload,
          dirtyEpsilon: pending.dirtyEpsilon,
          resetDiffHistory: pending.resetDiffHistory,
          resolvers: pending.resolvers,
        });
      }
    }

    for (let i = 0; i < toRun.length; i += 1) {
      const item = toRun[i];
      const result = this.executeSync(
        item.batch,
        item.payload,
        item.dirtyEpsilon,
        item.resetDiffHistory,
      );
      for (let r = 0; r < item.resolvers.length; r += 1) {
        item.resolvers[r](result);
      }
      this.emitFrameReady(result);
    }
  }

  private emitFrameReady(result: MatrixBatchFrameResult): void {
    if (this.disposed || !this.onFrameReadyCallback) return;
    this.onFrameReadyCallback(result);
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
      // 忽略已终止 Worker 的重复清理错误。
    }
  }
}
