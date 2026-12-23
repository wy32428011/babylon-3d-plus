import {
  computePolylinePathMatrices,
  computeTrsMatrices,
  type MatrixDirtyRange,
  type MotionForwardAxis,
} from './motionMatrixMath.ts';

export type MotionMatrixTrsPayload = {
  readonly mode: 'trs';
  readonly count: number;
  readonly positions: Float32Array;
  readonly rotationsQuat?: Float32Array | null;
  readonly scales?: Float32Array | null;
};

export type MotionMatrixPolylinePayload = {
  readonly mode: 'polyline';
  readonly count: number;
  readonly waypoints: Float32Array;
  readonly cumulativeLengths: Float32Array;
  readonly distances: Float32Array;
  readonly closed?: boolean;
  readonly scales?: Float32Array | null;
  readonly yOffsets?: Float32Array | null;
  readonly forwardAxis?: MotionForwardAxis;
};

export type MotionMatrixPayload = MotionMatrixTrsPayload | MotionMatrixPolylinePayload;

export type MotionMatrixWorkerRequest =
  | {
    readonly type: 'compute';
    readonly frameId: number;
    readonly batchKey: string;
    readonly outputBuffer: ArrayBuffer;
    readonly outputCapacity: number;
    readonly dirtyEpsilon: number;
    readonly resetDiffHistory?: boolean;
    readonly payload: MotionMatrixPayload;
  }
  | {
    readonly type: 'resetBatch';
    readonly batchKey?: string;
  };

export type MotionMatrixWorkerResponse =
  | {
    readonly type: 'result';
    readonly ok: true;
    readonly frameId: number;
    readonly batchKey: string;
    readonly activeCount: number;
    readonly outputBuffer: ArrayBuffer;
    readonly outputCapacity: number;
    readonly dirtyRanges: MatrixDirtyRange[];
    readonly dirtyInstanceCount: number;
    readonly computeTimeMs: number;
  }
  | {
    readonly type: 'result';
    readonly ok: false;
    readonly frameId: number;
    readonly batchKey: string;
    readonly outputBuffer: ArrayBuffer;
    readonly outputCapacity: number;
    readonly error: string;
  };

type WorkerBatchMirror = {
  prevMatrices: Float32Array;
  prevCount: number;
};

export type MotionMatrixWorkerState = {
  readonly batchMirrors: Map<string, WorkerBatchMirror>;
};

export function createMotionMatrixWorkerState(): MotionMatrixWorkerState {
  return {
    batchMirrors: new Map(),
  };
}

function nextPowerOfTwoCapacity(needed: number, current: number): number {
  let cap = Math.max(16, current);
  while (cap < needed) cap *= 2;
  return cap;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * 纯消息处理器（供 Dedicated Worker 与纯 Node Transferable 模拟测试共用）：
 * 接收主线程 Transfer 过来的乒乓输出 ArrayBuffer，原地计算 4x4 矩阵与合并脏区间，
 * 并返回需经 Transferable 零拷贝还给主线程的响应与 transfer 列表。
 */
export function handleMotionMatrixWorkerMessage(
  request: MotionMatrixWorkerRequest,
  state: MotionMatrixWorkerState,
): { response: MotionMatrixWorkerResponse; transfer: Transferable[] } | null {
  if (request.type === 'resetBatch') {
    if (request.batchKey !== undefined) {
      state.batchMirrors.delete(request.batchKey);
    } else {
      state.batchMirrors.clear();
    }
    return null;
  }

  const startMs = nowMs();
  let outputBuffer = request.outputBuffer;
  let outputCapacity = request.outputCapacity;
  const { frameId, batchKey, dirtyEpsilon, resetDiffHistory, payload } = request;

  try {
    const needed = payload.count;
    if (outputCapacity < needed || outputBuffer.byteLength < needed * 16 * 4) {
      outputCapacity = nextPowerOfTwoCapacity(needed, outputCapacity);
      outputBuffer = new ArrayBuffer(outputCapacity * 16 * 4);
    }
    const outMatrices = new Float32Array(outputBuffer, 0, outputCapacity * 16);

    if (resetDiffHistory) {
      state.batchMirrors.delete(batchKey);
    }
    let mirror = state.batchMirrors.get(batchKey);
    if (!mirror) {
      mirror = {
        prevMatrices: new Float32Array(Math.max(16, outputCapacity) * 16),
        prevCount: 0,
      };
      state.batchMirrors.set(batchKey, mirror);
    } else if (mirror.prevMatrices.length < needed * 16) {
      const nextMirrorCap = nextPowerOfTwoCapacity(needed, Math.floor(mirror.prevMatrices.length / 16));
      const resized = new Float32Array(nextMirrorCap * 16);
      if (mirror.prevCount > 0) {
        resized.set(mirror.prevMatrices.subarray(0, mirror.prevCount * 16), 0);
      }
      mirror.prevMatrices = resized;
    }

    const diffOptions = {
      previousMatrices: mirror.prevMatrices,
      previousCount: mirror.prevCount,
      dirtyEpsilon,
      syncPreviousMirror: true,
    };

    const stats = payload.mode === 'trs'
      ? computeTrsMatrices(payload, outMatrices, diffOptions)
      : computePolylinePathMatrices(payload, outMatrices, diffOptions);

    mirror.prevCount = stats.activeCount;

    const response: MotionMatrixWorkerResponse = {
      type: 'result',
      ok: true,
      frameId,
      batchKey,
      activeCount: stats.activeCount,
      outputBuffer,
      outputCapacity,
      dirtyRanges: stats.dirtyRanges,
      dirtyInstanceCount: stats.dirtyInstanceCount,
      computeTimeMs: Math.max(0, nowMs() - startMs),
    };
    return { response, transfer: [outputBuffer] };
  } catch (error) {
    const response: MotionMatrixWorkerResponse = {
      type: 'result',
      ok: false,
      frameId,
      batchKey,
      outputBuffer,
      outputCapacity,
      error: error instanceof Error ? error.message : String(error),
    };
    return { response, transfer: [outputBuffer] };
  }
}

// 仅在真实 Worker 全局域挂载消息循环，允许在 Node 环境下安全导入处理器做单元测试。
const maybeWorkerScope = typeof self !== 'undefined' && typeof (self as { postMessage?: unknown }).postMessage === 'function'
  ? (self as unknown as {
    onmessage: ((event: MessageEvent<MotionMatrixWorkerRequest>) => void) | null;
    postMessage: (message: MotionMatrixWorkerResponse, options?: { transfer?: Transferable[] }) => void;
  })
  : null;

if (maybeWorkerScope) {
  const workerState = createMotionMatrixWorkerState();
  maybeWorkerScope.onmessage = (event: MessageEvent<MotionMatrixWorkerRequest>) => {
    const handled = handleMotionMatrixWorkerMessage(event.data, workerState);
    if (!handled) return;
    maybeWorkerScope.postMessage(handled.response, { transfer: handled.transfer });
  };
}
