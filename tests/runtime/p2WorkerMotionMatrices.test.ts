import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  computePolylineCumulativeLengths,
  computePolylinePathMatrices,
  computeTrsMatrices,
  diffMatrixBuffers,
  writeComposeMatrix,
} from '../../src/runtime/babylon/motion/motionMatrixMath.ts';
import {
  createMotionMatrixWorkerState,
  handleMotionMatrixWorkerMessage,
  type MotionMatrixWorkerRequest,
  type MotionMatrixWorkerResponse,
} from '../../src/runtime/babylon/motion/motionMatrix.worker.ts';
import {
  MotionMatrixWorkerPipeline,
  type MatrixBatchFrameResult,
  type MotionMatrixWorkerLike,
} from '../../src/runtime/babylon/motion/MotionMatrixWorkerPipeline.ts';
import { getMatrixUploadMetrics } from '../../src/runtime/babylon/thinInstanceSparseUpdates.ts';

// 涂装线既有模块使用省略 .ts 的相对导入，这里挂载轻量解析钩子供纯 Node 测试直接加载。
const SOURCE_ROOT = new URL('../../src/', import.meta.url);
const tsResolveHooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(SOURCE_ROOT.href)) {
      const candidate = new URL(specifier, context.parentURL);
      const tsCandidate = new URL(
        candidate.href.endsWith('.js')
          ? `${candidate.href.slice(0, -3)}.ts`
          : `${candidate.href}.ts`,
      );
      if (!existsSync(candidate) && existsSync(tsCandidate)) {
        return nextResolve(tsCandidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

let PaintingLineCarrierBatchRenderer: typeof import('../../src/runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts').PaintingLineCarrierBatchRenderer;
try {
  ({ PaintingLineCarrierBatchRenderer } = await import(
    '../../src/runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts'
  ));
} finally {
  tsResolveHooks.deregister();
}

function assertMatrixNear(
  actual: Float32Array,
  offset: number,
  expected: Matrix,
  tolerance = 1e-5,
  label = '',
): void {
  const ref = expected.m;
  for (let i = 0; i < 16; i += 1) {
    const diff = Math.abs(actual[offset + i] - ref[i]);
    assert.ok(
      diff <= tolerance,
      `${label} 分量 [${i}] 超出容差：actual=${actual[offset + i]}, expected=${ref[i]}, diff=${diff}`,
    );
  }
}

/**
 * 贴近浏览器 Transferable 语义的受控 Worker 测试桩：
 * - 验证所有发往 Worker 的消息均通过 Transferable 传递 outputBuffer 且不含 SharedArrayBuffer；
 * - 记录每个传出/传回的底层 ArrayBuffer 身份以验证乒乓双缓冲零重复分配；
 * - 支持手动门控回包时机，精确测试高频背压合并与运行期故障回退。
 */
class MockTransferableMotionWorker implements MotionMatrixWorkerLike {
  onmessage: ((event: MessageEvent<MotionMatrixWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent | { message?: string; preventDefault?: () => void }) => void) | null = null;
  onmessageerror: ((event: Event) => void) | null = null;

  readonly state = createMotionMatrixWorkerState();
  readonly postedRequests: Array<{ request: MotionMatrixWorkerRequest; transfer: Transferable[] }> = [];
  readonly seenOutputBuffers = new Set<ArrayBuffer>();
  readonly outputBufferOrder: ArrayBuffer[] = [];
  terminated = false;
  manualFlush = false;

  private readonly pendingDeliveries: Array<() => void> = [];

  postMessage(message: MotionMatrixWorkerRequest, transfer: Transferable[] = []): void {
    assert.equal(this.terminated, false, '不应向已 terminate 的 Worker 发送消息');
    this.postedRequests.push({ request: message, transfer: [...transfer] });

    if (message.type === 'compute') {
      // 严禁使用 SharedArrayBuffer，且必须将 outputBuffer 放进 Transferable 列表实现零拷贝转让。
      assert.equal(
        typeof SharedArrayBuffer !== 'undefined' && message.outputBuffer instanceof SharedArrayBuffer,
        false,
        '禁止依赖 SharedArrayBuffer',
      );
      assert.ok(
        message.outputBuffer instanceof ArrayBuffer,
        'outputBuffer 必须是标准 ArrayBuffer',
      );
      assert.ok(
        transfer.includes(message.outputBuffer),
        'outputBuffer 必须通过 Transferable transfer 列表零拷贝转让',
      );
      this.seenOutputBuffers.add(message.outputBuffer);
      this.outputBufferOrder.push(message.outputBuffer);
    }

    const handled = handleMotionMatrixWorkerMessage(message, this.state);
    if (!handled) return;

    const deliver = () => {
      if (this.terminated || !this.onmessage) return;
      assert.ok(
        handled.transfer.includes(handled.response.outputBuffer),
        'Worker 回包必须把 outputBuffer 通过 Transferable 零拷贝归还主线程',
      );
      this.onmessage({ data: handled.response } as MessageEvent<MotionMatrixWorkerResponse>);
    };

    if (this.manualFlush) {
      this.pendingDeliveries.push(deliver);
    } else {
      queueMicrotask(deliver);
    }
  }

  flushOne(): boolean {
    const next = this.pendingDeliveries.shift();
    if (!next) return false;
    next();
    return true;
  }

  flushAll(): number {
    let count = 0;
    while (this.flushOne()) count += 1;
    return count;
  }

  triggerError(message = 'simulated worker crash'): void {
    if (this.onerror) {
      this.onerror({ message, preventDefault: () => {} });
    }
  }

  terminate(): void {
    this.terminated = true;
    this.pendingDeliveries.length = 0;
  }
}

test('TRS/四元数矩阵计算内核与 Babylon Matrix.Compose 100% 数值一致（误差 < 1e-5）', () => {
  const count = 96;
  const positions = new Float32Array(count * 3);
  const rotationsQuat = new Float32Array(count * 4);
  const scales = new Float32Array(count * 3);
  const out = new Float32Array(count * 16);

  const expectedMatrices: Matrix[] = [];
  for (let i = 0; i < count; i += 1) {
    const px = (i - 48) * 1.375 + Math.sin(i * 0.7) * 12;
    const py = Math.cos(i * 0.43) * 4.25;
    const pz = Math.sin(i * 0.29) * 35.5;
    const yaw = (i * 0.37) % (Math.PI * 2) - Math.PI;
    const pitch = Math.sin(i * 0.51) * 1.2;
    const roll = Math.cos(i * 0.63) * 0.9;
    const quat = Quaternion.RotationYawPitchRoll(yaw, pitch, roll);
    // 故意混入若干非单位四元数验证内核自动归一化
    const qScale = i % 7 === 0 ? 2.5 : 1;
    const sx = i % 11 === 0 ? -1.25 : 0.4 + (i % 5) * 0.35;
    const sy = 0.5 + (i % 4) * 0.4;
    const sz = 0.75 + (i % 6) * 0.25;

    positions[i * 3] = px;
    positions[i * 3 + 1] = py;
    positions[i * 3 + 2] = pz;
    rotationsQuat[i * 4] = quat.x * qScale;
    rotationsQuat[i * 4 + 1] = quat.y * qScale;
    rotationsQuat[i * 4 + 2] = quat.z * qScale;
    rotationsQuat[i * 4 + 3] = quat.w * qScale;
    scales[i * 3] = sx;
    scales[i * 3 + 1] = sy;
    scales[i * 3 + 2] = sz;

    const normalizedQuat = quat.clone().normalize();
    expectedMatrices.push(
      Matrix.Compose(new Vector3(sx, sy, sz), normalizedQuat, new Vector3(px, py, pz)),
    );
  }

  const stats = computeTrsMatrices({ count, positions, rotationsQuat, scales }, out);
  assert.equal(stats.activeCount, count);
  assert.deepEqual(stats.dirtyRanges, [{ offset: 0, count }]);
  assert.equal(stats.dirtyInstanceCount, count);

  for (let i = 0; i < count; i += 1) {
    assertMatrixNear(out, i * 16, expectedMatrices[i], 1e-5, `TRS[${i}]`);
  }

  // 验证退化零四元数安全回退为单位旋转矩阵（无 NaN）
  const zeroOut = new Float32Array(16);
  writeComposeMatrix(3, 4, 5, 0, 0, 0, 0, 2, 3, 4, zeroOut, 0);
  const expectedIdentityRot = Matrix.Compose(
    new Vector3(2, 3, 4),
    Quaternion.Identity(),
    new Vector3(3, 4, 5),
  );
  assertMatrixNear(zeroOut, 0, expectedIdentityRot, 1e-6, 'zeroQuat');
});

test('折线路径距离采样（开路径与闭路径）：二分求段、线性插值、切线朝向与 Babylon 一致', () => {
  // 开路径：3 段折线 (0,0,0) -> (10,0,0) -> (10,0,20) -> (0,0,20)
  const waypoints = new Float32Array([
    0, 0, 0,
    10, 0, 0,
    10, 0, 20,
    0, 0, 20,
  ]);
  const openCum = computePolylineCumulativeLengths(waypoints, false);
  assert.deepEqual([...openCum], [0, 10, 30, 40]);

  const distances = new Float32Array([-5, 0, 5, 15, 35, 99]);
  const scales = new Float32Array([
    1, 1, 1,
    1, 1, 1,
    2, 1, 1.5,
    1, 2, 1,
    1, 1, 1,
    1, 1, 1,
  ]);
  const yOffsets = new Float32Array([0, 0.5, 1, 0, -0.5, 0]);
  const out = new Float32Array(distances.length * 16);

  const stats = computePolylinePathMatrices(
    {
      count: distances.length,
      waypoints,
      cumulativeLengths: openCum,
      distances,
      closed: false,
      scales,
      yOffsets,
      forwardAxis: '+z',
    },
    out,
  );
  assert.equal(stats.activeCount, distances.length);

  // 逐样本对比 Babylon Matrix.Compose + RotationYawPitchRoll(atan2(tx, tz), 0, 0)
  const expectedSamples: Array<{ pos: [number, number, number]; dir: [number, number]; scale: [number, number, number] }> = [
    { pos: [0, 0, 0], dir: [1, 0], scale: [1, 1, 1] },
    { pos: [0, 0.5, 0], dir: [1, 0], scale: [1, 1, 1] },
    { pos: [5, 1, 0], dir: [1, 0], scale: [2, 1, 1.5] },
    { pos: [10, 0, 5], dir: [0, 1], scale: [1, 2, 1] },
    { pos: [5, -0.5, 20], dir: [-1, 0], scale: [1, 1, 1] },
    { pos: [0, 0, 20], dir: [-1, 0], scale: [1, 1, 1] },
  ];

  for (let i = 0; i < expectedSamples.length; i += 1) {
    const s = expectedSamples[i];
    const yaw = Math.atan2(s.dir[0], s.dir[1]);
    const ref = Matrix.Compose(
      new Vector3(s.scale[0], s.scale[1], s.scale[2]),
      Quaternion.RotationYawPitchRoll(yaw, 0, 0),
      new Vector3(s.pos[0], s.pos[1], s.pos[2]),
    );
    assertMatrixNear(out, i * 16, ref, 1e-5, `openPolyline[${i}]`);
  }

  // 闭合路径（总长 60m，末段从 (0,0,20) 回到 (0,0,0)，切线 (0,0,-1)）
  const closedCum = computePolylineCumulativeLengths(waypoints, true);
  assert.deepEqual([...closedCum], [0, 10, 30, 40, 60]);
  const closedDistances = new Float32Array([-10, 50, 70]);
  const closedOut = new Float32Array(3 * 16);
  computePolylinePathMatrices(
    {
      count: 3,
      waypoints,
      cumulativeLengths: closedCum,
      distances: closedDistances,
      closed: true,
    },
    closedOut,
  );
  // -10 mod 60 === 50 => (0,0,10)，朝向 (0,0,-1)；70 mod 60 === 10 => 折点 (10,0,0) 进入 +Z 段
  assertMatrixNear(
    closedOut,
    0,
    Matrix.Compose(Vector3.One(), Quaternion.RotationYawPitchRoll(Math.PI, 0, 0), new Vector3(0, 0, 10)),
    1e-5,
    'closed[-10]',
  );
  assertMatrixNear(
    closedOut,
    16,
    Matrix.Compose(Vector3.One(), Quaternion.RotationYawPitchRoll(Math.PI, 0, 0), new Vector3(0, 0, 10)),
    1e-5,
    'closed[50]',
  );
  assertMatrixNear(
    closedOut,
    32,
    Matrix.Compose(Vector3.One(), Quaternion.RotationYawPitchRoll(0, 0, 0), new Vector3(10, 0, 0)),
    1e-5,
    'closed[70]',
  );

  // 验证 forwardAxis='+x' 与 3D 斜坡折线矩阵正交性（行列式 = +1）且无 NaN
  const slopeWaypoints = new Float32Array([0, 0, 0, 6, 8, 0]);
  const slopeCum = computePolylineCumulativeLengths(slopeWaypoints, false);
  assert.ok(Math.abs(slopeCum[1] - 10) < 1e-5);
  const slopeOut = new Float32Array(16);
  computePolylinePathMatrices(
    {
      count: 1,
      waypoints: slopeWaypoints,
      cumulativeLengths: slopeCum,
      distances: new Float32Array([5]),
      forwardAxis: '+x',
    },
    slopeOut,
  );
  assert.ok(Math.abs(slopeOut[12] - 3) < 1e-5);
  assert.ok(Math.abs(slopeOut[13] - 4) < 1e-5);
  assert.ok(Math.abs(slopeOut[14] - 0) < 1e-5);
  // 物体局部 +X 对齐切线 (0.6, 0.8, 0)
  assert.ok(Math.abs(slopeOut[0] - 0.6) < 1e-5);
  assert.ok(Math.abs(slopeOut[1] - 0.8) < 1e-5);
  assert.ok(Math.abs(slopeOut[2] - 0) < 1e-5);
  const slopeMatrix = Matrix.FromArray(slopeOut, 0);
  assert.ok(Math.abs(slopeMatrix.determinant() - 1) < 1e-5);
});

test('静止实例 0 写入、0 脏区间，相邻脏行精确合并且支持 dirtyEpsilon 滤波', () => {
  const count = 32;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = i * 2;
  }
  const matrices = new Float32Array(count * 16);

  // 首帧写入
  const first = computeTrsMatrices({ count, positions }, matrices);
  assert.deepEqual(first.dirtyRanges, [{ offset: 0, count: 32 }]);
  assert.equal(first.writtenInstanceCount, 32);

  // 第 2 帧完全静止（原地缓冲）：严格 0 写入、0 脏区间
  const still = computeTrsMatrices(
    { count, positions },
    matrices,
    { previousMatrices: matrices, previousCount: count },
  );
  assert.deepEqual(still.dirtyRanges, []);
  assert.equal(still.dirtyInstanceCount, 0);
  assert.equal(still.writtenInstanceCount, 0);

  // 第 3 帧仅移动 3、4、5 和 20、21：应合并成两段，且仅写入 5 行
  positions[3 * 3] += 1;
  positions[4 * 3] += 1;
  positions[5 * 3] += 1;
  positions[20 * 3 + 2] += 2;
  positions[21 * 3 + 2] += 2;
  const partial = computeTrsMatrices(
    { count, positions },
    matrices,
    { previousMatrices: matrices, previousCount: count },
  );
  assert.deepEqual(partial.dirtyRanges, [
    { offset: 3, count: 3 },
    { offset: 20, count: 2 },
  ]);
  assert.equal(partial.dirtyInstanceCount, 5);
  assert.equal(partial.writtenInstanceCount, 5);

  // 第 4 帧微小浮点抖动在 dirtyEpsilon=1e-4 内被忽略（0 写入、0 脏区间）
  positions[10 * 3] += 1e-5;
  const filtered = computeTrsMatrices(
    { count, positions },
    matrices,
    { previousMatrices: matrices, previousCount: count, dirtyEpsilon: 1e-4 },
  );
  assert.deepEqual(filtered.dirtyRanges, []);
  assert.equal(filtered.writtenInstanceCount, 0);

  // diffMatrixBuffers 独立核对
  const clone = matrices.slice();
  clone[7 * 16 + 12] += 0.5;
  clone[8 * 16 + 12] += 0.5;
  assert.deepEqual(diffMatrixBuffers(matrices, clone, count), [{ offset: 7, count: 2 }]);
});

test('模拟 Dedicated Worker 乒乓双缓冲零拷贝转让、动态扩容与跨帧完整性校验', async () => {
  const mockWorker = new MockTransferableMotionWorker();
  const receivedFrames: MatrixBatchFrameResult[] = [];

  const pipeline = new MotionMatrixWorkerPipeline({
    initialCapacity: 16,
    createWorker: () => mockWorker,
    onFrameReady: (frame) => receivedFrames.push(frame),
  });

  const positions = new Float32Array(12 * 3);
  for (let i = 0; i < 12; i += 1) positions[i * 3] = i;

  // 帧 1（缓冲 A）
  const f1 = await pipeline.submitTrsFrame({ count: 12, positions }, { batchKey: 'carriers' });
  assert.equal(f1.mode, 'worker');
  assert.equal(f1.activeCount, 12);
  assert.deepEqual(f1.dirtyRanges, [{ offset: 0, count: 12 }]);
  assert.equal(f1.skipped, false);

  // 帧 2（缓冲 B）：仅实例 4 移动
  positions[4 * 3] = 104;
  const f2 = await pipeline.submitTrsFrame({ count: 12, positions }, { batchKey: 'carriers' });
  assert.deepEqual(f2.dirtyRanges, [{ offset: 4, count: 1 }]);
  assert.equal(f2.matrices[4 * 16 + 12], 104);
  // 验证即使在另一块乒乓缓冲中，未变动实例矩阵依然完整准确
  assert.equal(f2.matrices[9 * 16 + 12], 9);

  // 帧 3（回到缓冲 A）：完全静止 => 零脏区间 + skipped=true
  const f3 = await pipeline.submitTrsFrame({ count: 12, positions }, { batchKey: 'carriers' });
  assert.deepEqual(f3.dirtyRanges, []);
  assert.equal(f3.skipped, true);
  assert.equal(f3.matrices[4 * 16 + 12], 104);

  // 帧 4（回到缓冲 B）：仅实例 11 移动
  positions[11 * 3 + 2] = 77;
  const f4 = await pipeline.submitTrsFrame({ count: 12, positions }, { batchKey: 'carriers' });
  assert.deepEqual(f4.dirtyRanges, [{ offset: 11, count: 1 }]);
  assert.equal(f4.matrices[11 * 16 + 14], 77);
  assert.equal(f4.matrices[4 * 16 + 12], 104);

  // 校验严格乒乓双缓冲：4 帧只流转了恰好 2 块 ArrayBuffer，且交替 A -> B -> A -> B
  assert.equal(mockWorker.seenOutputBuffers.size, 2, '稳定容量下应只复用 A/B 两块 ArrayBuffer');
  assert.notEqual(mockWorker.outputBufferOrder[0], mockWorker.outputBufferOrder[1]);
  assert.equal(mockWorker.outputBufferOrder[0], mockWorker.outputBufferOrder[2]);
  assert.equal(mockWorker.outputBufferOrder[1], mockWorker.outputBufferOrder[3]);

  // 帧 5：动态扩容（从 12 扩至 40，超过初始容量 16）
  const grownPositions = new Float32Array(40 * 3);
  grownPositions.set(positions, 0);
  for (let i = 12; i < 40; i += 1) grownPositions[i * 3] = i * 3;
  const f5 = await pipeline.submitTrsFrame({ count: 40, positions: grownPositions }, { batchKey: 'carriers' });
  assert.equal(f5.activeCount, 40);
  assert.ok(f5.matrices.length >= 40 * 16);
  assert.deepEqual(f5.dirtyRanges, [{ offset: 12, count: 28 }]);
  assert.equal(f5.matrices[39 * 16 + 12], 39 * 3);

  const metrics = pipeline.getMetrics();
  assert.equal(metrics.mode, 'worker');
  assert.equal(metrics.totalSubmittedFrames, 5);
  assert.equal(metrics.workerCompletedFrames, 5);
  assert.equal(metrics.syncFallbackFrames, 0);
  assert.equal(metrics.zeroChangeSkippedFrames, 1);
  assert.equal(metrics.lastDirtyInstanceCount, 28);
  assert.equal(receivedFrames.length, 5);

  pipeline.dispose();
  assert.equal(mockWorker.terminated, true);
  assert.equal(pipeline.getMetrics().disposed, true);
  await assert.rejects(() => pipeline.submitTrsFrame({ count: 1, positions: new Float32Array(3) }));
});

test('高频背压合并保护：Worker 忙碌期间覆写 pendingSnapshot 仅保留最新帧', async () => {
  const mockWorker = new MockTransferableMotionWorker();
  mockWorker.manualFlush = true;

  const pipeline = new MotionMatrixWorkerPipeline({
    initialCapacity: 16,
    createWorker: () => mockWorker,
  });

  const makePos = (x: number) => new Float32Array([x, 0, 0, x + 1, 0, 0]);

  // 帧 1 立即进入 Worker 执行
  const p1 = pipeline.submitTrsFrame({ count: 2, positions: makePos(10) }, { batchKey: 'agv' });
  // Worker 尚未回包，连续高频提交帧 2、3、4、5
  const p2 = pipeline.submitTrsFrame({ count: 2, positions: makePos(20) }, { batchKey: 'agv' });
  const p3 = pipeline.submitTrsFrame({ count: 2, positions: makePos(30) }, { batchKey: 'agv' });
  const p4 = pipeline.submitTrsFrame({ count: 2, positions: makePos(40) }, { batchKey: 'agv' });
  const p5 = pipeline.submitTrsFrame({ count: 2, positions: makePos(50) }, { batchKey: 'agv' });

  // 此时 Worker 只收到了第 1 帧，没有无限排队积压
  assert.equal(mockWorker.postedRequests.length, 1);
  assert.equal(pipeline.getMetrics().coalescedDroppedFrames, 3);

  // 放行帧 1 回包 => 自动立刻派发最新合并帧（第 5 帧）
  assert.equal(mockWorker.flushOne(), true);
  const r1 = await p1;
  assert.equal(r1.matrices[12], 10);
  assert.equal(mockWorker.postedRequests.length, 2);

  // 放行最新合并帧回包
  assert.equal(mockWorker.flushOne(), true);
  const [r2, r3, r4, r5] = await Promise.all([p2, p3, p4, p5]);
  assert.equal(r5.matrices[12], 50);
  assert.equal(r5.matrices[16 + 12], 51);
  // 被合并的 Promise 收到同一份最新结果，绝不悬空泄漏
  assert.equal(r2.frameId, r5.frameId);
  assert.equal(r3.frameId, r5.frameId);
  assert.equal(r4.frameId, r5.frameId);

  const metrics = pipeline.getMetrics();
  assert.equal(metrics.totalSubmittedFrames, 5);
  assert.equal(metrics.workerCompletedFrames, 2);
  assert.equal(metrics.coalescedDroppedFrames, 3);
  pipeline.dispose();
});

test('无 Worker / 强制同步回退 / 运行期崩溃自动优雅回退同步路径且输出一致', async () => {
  // 1) Node 环境（或显式 forceSyncFallback）自动同步回退
  const waypoints = new Float32Array([0, 0, 0, 20, 0, 0, 20, 0, 20]);
  const cum = computePolylineCumulativeLengths(waypoints, false);

  const syncPipeline = new MotionMatrixWorkerPipeline({ forceSyncFallback: true });
  const workerPipeline = new MotionMatrixWorkerPipeline({
    createWorker: () => new MockTransferableMotionWorker(),
  });

  const distances = new Float32Array([0, 5, 10, 25, 40]);
  const syncFrame = await syncPipeline.submitPolylineFrame({
    count: 5,
    waypoints,
    cumulativeLengths: cum,
    distances,
  });
  const workerFrame = await workerPipeline.submitPolylineFrame({
    count: 5,
    waypoints,
    cumulativeLengths: cum,
    distances,
  });

  assert.equal(syncFrame.mode, 'sync-fallback');
  assert.equal(workerFrame.mode, 'worker');
  assert.deepEqual(syncFrame.dirtyRanges, workerFrame.dirtyRanges);
  assert.deepEqual(
    Array.from(syncFrame.matrices.subarray(0, 5 * 16)),
    Array.from(workerFrame.matrices.subarray(0, 5 * 16)),
  );
  assert.equal(syncPipeline.getMetrics().syncFallbackFrames, 1);

  // 2) Worker 构造抛错自动同步回退
  const brokenCtorPipeline = new MotionMatrixWorkerPipeline({
    createWorker: () => {
      throw new Error('CSP blocked worker');
    },
  });
  const fallbackFrame = await brokenCtorPipeline.submitTrsFrame({
    count: 2,
    positions: new Float32Array([1, 2, 3, 4, 5, 6]),
  });
  assert.equal(fallbackFrame.mode, 'sync-fallback');
  assert.equal(fallbackFrame.matrices[12], 1);
  assert.equal(fallbackFrame.matrices[16 + 14], 6);

  // 3) Worker 运行期 onerror 崩溃时，飞行中帧透明回退同步完成且不抛错
  const crashingWorker = new MockTransferableMotionWorker();
  crashingWorker.manualFlush = true;
  const crashPipeline = new MotionMatrixWorkerPipeline({
    createWorker: () => crashingWorker,
  });
  const inflightPromise = crashPipeline.submitTrsFrame({
    count: 1,
    positions: new Float32Array([9, 8, 7]),
  });
  crashingWorker.triggerError('OOM in worker');
  const recovered = await inflightPromise;
  assert.equal(recovered.mode, 'sync-fallback');
  assert.equal(recovered.matrices[12], 9);
  assert.equal(recovered.matrices[13], 8);
  assert.equal(recovered.matrices[14], 7);
  assert.equal(crashingWorker.terminated, true);

  // 验证 resetBatch 与 enqueueTrsFrame（零 Promise 回调模式）
  const callbackFrames: MatrixBatchFrameResult[] = [];
  const cbPipeline = new MotionMatrixWorkerPipeline({
    initialCapacity: 16,
    forceSyncFallback: true,
    onFrameReady: (frame) => callbackFrames.push(frame),
  });
  const staticPos = new Float32Array([1, 2, 3, 4, 5, 6]);
  cbPipeline.enqueueTrsFrame({ count: 2, positions: staticPos }, { batchKey: 'cb' });
  cbPipeline.enqueueTrsFrame({ count: 2, positions: staticPos }, { batchKey: 'cb' });
  assert.equal(callbackFrames.length, 2);
  assert.equal(callbackFrames[1].skipped, true);
  cbPipeline.resetBatch('cb');
  cbPipeline.enqueueTrsFrame({ count: 2, positions: staticPos }, { batchKey: 'cb' });
  assert.equal(callbackFrames[2].skipped, false);
  assert.deepEqual(callbackFrames[2].dirtyRanges, [{ offset: 0, count: 2 }]);
  assert.equal(cbPipeline.getLatestFrame('cb')?.frameId, callbackFrames[2].frameId);
  cbPipeline.dispose();

  syncPipeline.dispose();
  workerPipeline.dispose();
  brokenCtorPipeline.dispose();
  crashPipeline.dispose();
});

test('涂装线载具批次轻接入：applyPrecomputedPartMatrices 走局部上传、保持上下文恢复权威源一致并支持扩容', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const count = 20;

  const baseMesh = MeshBuilder.CreateBox('carrier_part', { size: 1 }, scene);
  const roots: TransformNode[] = [];
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const root = new TransformNode(`carrier_${i}`, scene);
    root.position.set(i * 2, 0, 0);
    const mesh = i === 0 ? baseMesh : baseMesh.clone(`carrier_part_${i}`, root, true, false);
    if (i === 0) mesh.parent = root;
    else baseMesh.geometry!.applyToMesh(mesh);
    mesh.metadata = { generatedUnitEntityId: `car_${i}` };
    root.computeWorldMatrix(true);
    roots.push(root);
    entries.push({
      key: `C${i}`,
      root,
      dirty: true,
      minimumWorld: new Vector3(i * 2 - 0.5, -0.5, -0.5),
      maximumWorld: new Vector3(i * 2 + 0.5, 0.5, 0.5),
    });
  }

  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  renderer.sync(entries);
  const keys = renderer.getBatchKeys();
  assert.equal(keys.length, 1);
  const partKey = keys[0];

  const batchMesh = scene.meshes.find(m => m.metadata?.paintingLineCarrierBatch) as Mesh | undefined;
  assert.ok(batchMesh);
  assert.equal(batchMesh.thinInstanceCount, count);

  const gpuBuffer = batchMesh._thinInstanceDataStorage.matrixBuffer!;
  const uploadCalls: Array<{ offset: number; floats: number; vertexCount?: number; sampleX: number }> = [];
  gpuBuffer.updateDirectly = (values: Float32Array | number[], offset?: number, vertexCount?: number) => {
    const arr = values as Float32Array;
    uploadCalls.push({ offset: offset ?? 0, floats: arr.length, vertexCount, sampleX: arr[12] });
  };

  // 使用 Worker 管线生成初始帧与增量脏帧
  const pipeline = new MotionMatrixWorkerPipeline({
    initialCapacity: 32,
    createWorker: () => new MockTransferableMotionWorker(),
  });
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) positions[i * 3] = i * 2;

  // 帧 1 全量初始化（thinInstanceBufferUpdated 传入完整容量缓冲 32*16 及 vertexCount=20）
  const f1 = await pipeline.submitTrsFrame({ count, positions }, { batchKey: partKey });
  assert.equal(renderer.applyPrecomputedPartMatrices(partKey, f1.matrices, f1.activeCount, f1.dirtyRanges), true);
  assert.equal(uploadCalls.length, 1);
  assert.equal(uploadCalls[0].offset, 0);
  assert.ok(uploadCalls[0].floats >= count * 16);
  assert.equal(uploadCalls[0].vertexCount, count);

  // 帧 2 仅移动 3、4 两台小车 => 走 thinInstancePartialBufferUpdate 局部上传（仅 2 * 16 floats！）
  positions[3 * 3] = 333;
  positions[4 * 3] = 444;
  const f2 = await pipeline.submitTrsFrame({ count, positions }, { batchKey: partKey });
  assert.deepEqual(f2.dirtyRanges, [{ offset: 3, count: 2 }]);
  assert.equal(renderer.applyPrecomputedPartMatrices(partKey, f2.matrices, f2.activeCount, f2.dirtyRanges), true);
  assert.equal(uploadCalls.length, 2);
  assert.equal(uploadCalls[1].offset, 3 * 16);
  assert.equal(uploadCalls[1].floats, 2 * 16);
  assert.equal(uploadCalls[1].sampleX, 333);

  // 帧 3 全员静止 => 0 GPU 上传，skippedUploads 累加
  const f3 = await pipeline.submitTrsFrame({ count, positions }, { batchKey: partKey });
  assert.equal(f3.skipped, true);
  const skippedBefore = getMatrixUploadMetrics(scene).skippedUploads;
  assert.equal(renderer.applyPrecomputedPartMatrices(partKey, f3.matrices, f3.activeCount, f3.dirtyRanges), true);
  assert.equal(uploadCalls.length, 2);
  assert.equal(getMatrixUploadMetrics(scene).skippedUploads, skippedBefore + 1);

  // 触发 WebGL 上下文丢失恢复 => 从 CPU 权威缓冲重传全量矩阵，且包含最新 333/444 位置！
  engine.onContextRestoredObservable.notifyObservers(engine);
  assert.equal(uploadCalls.length, 3);
  assert.equal(uploadCalls[2].vertexCount, count);
  assert.equal(batchMesh.thinInstanceGetWorldMatrices()[3].m[12], 333);
  assert.equal(batchMesh.thinInstanceGetWorldMatrices()[4].m[12], 444);

  // 越界/重叠 dirtyRanges 拒绝且不破坏已有缓冲
  assert.throws(
    () => renderer.applyPrecomputedPartMatrices(partKey, f2.matrices, count, [{ offset: 18, count: 5 }]),
    /无效/,
  );
  assert.throws(
    () => renderer.applyPrecomputedPartMatrices(partKey, new Float32Array(16), 2),
    /无效/,
  );

  // 动态扩容：从 20 扩至 48（触发 thinInstanceSetBuffer 重建缓冲）
  const grownPos = new Float32Array(48 * 3);
  for (let i = 0; i < 48; i += 1) grownPos[i * 3] = i * 5;
  const f4 = await pipeline.submitTrsFrame({ count: 48, positions: grownPos }, { batchKey: partKey });
  assert.equal(renderer.applyPrecomputedPartMatrices(partKey, f4.matrices, f4.activeCount, f4.dirtyRanges), true);
  assert.equal(batchMesh.thinInstanceCount, 48);
  assert.equal(batchMesh.thinInstanceGetWorldMatrices()[47].m[12], 47 * 5);

  // 未知 partKey 安全返回 false
  assert.equal(renderer.applyPrecomputedPartMatrices('non-existent-part', f4.matrices, 1), false);

  // 既有默认 sync() 与 dispose() 行为不受影响：释放后原网格完整恢复
  pipeline.dispose();
  renderer.dispose();
  assert.equal(baseMesh.isEnabled(), true);
  assert.equal(baseMesh.isPickable, true);
  scene.dispose();
  engine.dispose();
});

test('涂装线默认同步路径回归：原网格抑制恢复与可见集合动态增删保持完全不变', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const roots = ['A', 'B'].map((key, index) => {
    const root = new TransformNode(`reg_carrier_${key}`, scene);
    root.position.x = index * 50;
    const mesh = MeshBuilder.CreateBox(`reg_cargo_${key}`, { size: 1 }, scene);
    mesh.parent = root;
    mesh.layerMask = 0x1000;
    mesh.metadata = { generatedUnitEntityId: `${key}_cargo` };
    root.computeWorldMatrix(true);
    return root;
  });
  roots[0].getChildMeshes()[0].geometry!.applyToMesh(roots[1].getChildMeshes()[0] as Mesh);

  const entries = roots.map((root, index) => ({
    key: index === 0 ? 'A' : 'B',
    root,
    dirty: true,
    minimumWorld: new Vector3(index * 50 - 0.5, -0.5, -0.5),
    maximumWorld: new Vector3(index * 50 + 0.5, 0.5, 0.5),
  }));

  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  renderer.sync([entries[0]]);
  assert.equal(roots[0].getChildMeshes()[0].isEnabled(), false);
  assert.equal(roots[0].getChildMeshes()[0].layerMask, 0);
  const batch = scene.meshes.find(m => m.metadata?.paintingLineCarrierBatch) as Mesh | undefined;
  assert.ok(batch);
  assert.equal(batch.thinInstanceCount, 1);

  renderer.sync(entries);
  assert.equal(batch.thinInstanceCount, 2);
  renderer.sync([entries[1]]);
  assert.equal(batch.thinInstanceCount, 1);
  assert.equal(batch.thinInstanceGetWorldMatrices()[0].getTranslation().x, 50);

  renderer.dispose();
  assert.equal(roots[0].getChildMeshes()[0].isEnabled(), true);
  assert.equal(roots[0].getChildMeshes()[0].layerMask, 0x1000);
  assert.equal(roots[1].getChildMeshes()[0].isEnabled(), true);
  scene.dispose();
  engine.dispose();
});

test('红线静态约束审计：无 SharedArrayBuffer、无 @babylonjs/core 根路径值导入、涂装线无静态 Worker 导入', () => {
  const mathSrc = readFileSync('src/runtime/babylon/motion/motionMatrixMath.ts', 'utf8');
  const workerSrc = readFileSync('src/runtime/babylon/motion/motionMatrix.worker.ts', 'utf8');
  const pipelineSrc = readFileSync('src/runtime/babylon/motion/MotionMatrixWorkerPipeline.ts', 'utf8');
  const carrierSrc = readFileSync('src/runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts', 'utf8');

  for (const [name, src] of [
    ['motionMatrixMath.ts', mathSrc],
    ['motionMatrix.worker.ts', workerSrc],
    ['MotionMatrixWorkerPipeline.ts', pipelineSrc],
  ] as const) {
    assert.equal(src.includes('SharedArrayBuffer'), false, `${name} 不得依赖 SharedArrayBuffer`);
    assert.equal(src.includes('@babylonjs/core'), false, `${name} 应保持纯数值零 Babylon 依赖`);
  }

  assert.equal(
    carrierSrc.includes('MotionMatrixWorkerPipeline'),
    false,
    'PaintingLineCarrierBatchRenderer.ts 不得静态导入 Worker 管线，避免增大首屏 JS 体积',
  );
  assert.equal(
    carrierSrc.includes('motionMatrix.worker'),
    false,
    'PaintingLineCarrierBatchRenderer.ts 不得静态引用 Worker 文件',
  );
});
