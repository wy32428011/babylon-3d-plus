import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { Ray } from '@babylonjs/core/Culling/ray.js';
import { Scene } from '@babylonjs/core/scene.js';

import {
  MeshBvh,
  MeshBvhCache,
  createMeshBvhRaycastHit,
} from '../../src/runtime/babylon/spatial/MeshBvh.ts';
import {
  MeshBvhWorkerClient,
  buildMeshBvhAsync,
  disposeSharedMeshBvhWorkerClient,
  type MeshBvhWorkerLike,
} from '../../src/runtime/babylon/spatial/meshBvhWorkerClient.ts';
import {
  LightingProbeOcclusionQuery,
  clearLightingProbeOcclusionBvhCache,
  type LightingProbeOccluder,
} from '../../src/runtime/babylon/lightingProbeOcclusion.ts';
import type { GpuPickerLike } from '../../src/runtime/babylon/HybridGpuPickingController.ts';

const projectRoot = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(specifier + '.js', context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(projectRoot.href)
      && !context.parentURL.includes('/node_modules/')
    ) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(candidate.href + '.ts'))) {
        return { url: new URL(candidate.href + '.ts').href, shortCircuit: true };
      }
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(projectRoot.href) && /\.(?:png|jpg|webp|svg|bin)(?:\?.*)?$/.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(projectRoot.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

let HybridGpuPickingController: typeof import('../../src/runtime/babylon/HybridGpuPickingController.ts').HybridGpuPickingController;
let StaticGeometryDataTextureBatch: typeof import('../../src/runtime/babylon/StaticGeometryDataTextureBatch.ts').StaticGeometryDataTextureBatch;
let ScenePickingAndSelectionController: typeof import('../../src/runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts').ScenePickingAndSelectionController;
let EDITOR_ENTITY_ID_METADATA_KEY: string;
try {
  ({ HybridGpuPickingController } = await import(
    '../../src/runtime/babylon/HybridGpuPickingController.ts'
  ));
  ({ StaticGeometryDataTextureBatch } = await import(
    '../../src/runtime/babylon/StaticGeometryDataTextureBatch.ts'
  ));
  ({ ScenePickingAndSelectionController } = await import(
    '../../src/runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts'
  ));
  ({ EDITOR_ENTITY_ID_METADATA_KEY } = await import(
    '../../src/runtime/babylon/scene-runtime/sceneRuntimeTypes.ts'
  ));
} finally {
  hooks.deregister();
}

function createNullScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  return {
    engine,
    scene,
    dispose: () => {
      scene.dispose();
      engine.dispose();
    },
  };
}

/** 暴力逐三角形 Möller–Trumbore 参考实现，用于验证 BVH 100% 数值等价。 */
function bruteForceRaycast(
  positions: Float32Array,
  indices: Uint32Array | null,
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDistance: number,
  eps = 1e-6,
): { distance: number; faceId: number } | null {
  const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9);
  let bestDist = maxDistance;
  let bestFaceId = -1;
  for (let f = 0; f < triCount; f += 1) {
    const i0 = indices ? indices[f * 3] * 3 : f * 9;
    const i1 = indices ? indices[f * 3 + 1] * 3 : f * 9 + 3;
    const i2 = indices ? indices[f * 3 + 2] * 3 : f * 9 + 6;
    const ax = positions[i0];
    const ay = positions[i0 + 1];
    const az = positions[i0 + 2];
    const e1x = positions[i1] - ax;
    const e1y = positions[i1 + 1] - ay;
    const e1z = positions[i1 + 2] - az;
    const e2x = positions[i2] - ax;
    const e2y = positions[i2 + 1] - ay;
    const e2z = positions[i2 + 2] - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det === 0) continue;
    const invDet = 1 / det;
    const tx = ox - ax;
    const ty = oy - ay;
    const tz = oz - az;
    const bv = (tx * px + ty * py + tz * pz) * invDet;
    if (bv < -eps || bv > 1 + eps) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const bw = (dx * qx + dy * qy + dz * qz) * invDet;
    if (bw < -eps || bv + bw > 1 + eps) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (dist < 0) continue;
    if (bestFaceId === -1 ? dist > bestDist : dist >= bestDist) continue;
    bestDist = dist;
    bestFaceId = f;
  }
  return bestFaceId >= 0 ? { distance: bestDist, faceId: bestFaceId } : null;
}

test('P1-3 MeshBvh: 扁平 TypedArray SAH 构建不篡改源索引，零 GC 复用命中且与暴力检测 100% 数值等价', () => {
  const { scene, dispose } = createNullScene();
  try {
    const sphere = MeshBuilder.CreateSphere('hiSphere', { diameter: 4, segments: 24 }, scene);
    const rawPos = sphere.getVerticesData(VertexBuffer.PositionKind)!;
    const rawIdx = sphere.getIndices()!;
    const positions = new Float32Array(rawPos);
    const indices = new Uint32Array(rawIdx);
    const indicesBefore = indices.slice();
    const positionsBefore = positions.slice();

    const bvh = MeshBvh.build(positions, indices, { strategy: 'SAH', maxLeafTris: 10 });
    assert.ok(bvh.nodeCount > 1);
    assert.ok(bvh.leafCount > 1);
    assert.equal(bvh.triangleCount, indices.length / 3);
    assert.equal(bvh.nodeBuffer.byteLength, bvh.nodeCount * 32);

    // 严禁原地篡改源索引与顶点缓冲！
    assert.deepEqual(indices, indicesBefore);
    assert.deepEqual(positions, positionsBefore);

    // triangleOrder 必须是 0..triangleCount-1 的完整双射排列
    const seen = new Uint8Array(bvh.triangleCount);
    for (let i = 0; i < bvh.triangleOrder.length; i += 1) {
      seen[bvh.triangleOrder[i]] = 1;
    }
    assert.ok(seen.every((flag) => flag === 1));

    // 多角度、多距离、内外起点射线与暴力检测 100% 数值等价
    const reusableHit = createMeshBvhRaycastHit();
    let hitCount = 0;
    let seed = 1337;
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    for (let i = 0; i < 200; i += 1) {
      const ox = (nextRand() - 0.5) * 10;
      const oy = (nextRand() - 0.5) * 10;
      const oz = (nextRand() - 0.5) * 10;
      const tx = (nextRand() - 0.5) * 4;
      const ty = (nextRand() - 0.5) * 4;
      const tz = (nextRand() - 0.5) * 4;
      const len = Math.hypot(tx - ox, ty - oy, tz - oz);
      if (len < 1e-4) continue;
      const dx = (tx - ox) / len;
      const dy = (ty - oy) / len;
      const dz = (tz - oz) / len;
      const maxDist = i % 5 === 0 ? len * 0.45 : 50;

      const ref = bruteForceRaycast(positions, indices, ox, oy, oz, dx, dy, dz, maxDist);
      const hit = bvh.raycastFirst(ox, oy, oz, dx, dy, dz, maxDist, reusableHit);
      const occluded = bvh.hasAnyOcclusionHit(ox, oy, oz, dx, dy, dz, maxDist);

      assert.equal(Boolean(hit), Boolean(ref), `ray #${i} hit mismatch`);
      assert.equal(occluded, Boolean(ref), `ray #${i} occlusion mismatch`);
      if (hit && ref) {
        hitCount += 1;
        assert.equal(hit, reusableHit, '必须复用调用方传入的 outHit 实现零 GC');
        assert.ok(Math.abs(hit.distance - ref.distance) < 1e-5, `ray #${i} dist mismatch`);
        assert.equal(hit.faceId, ref.faceId, `ray #${i} faceId mismatch`);
        // 验证局部坐标与重心坐标自洽
        assert.ok(Math.abs(hit.pointX - (ox + dx * hit.distance)) < 1e-5);
        assert.ok(Math.abs(hit.pointY - (oy + dy * hit.distance)) < 1e-5);
        assert.ok(Math.abs(hit.pointZ - (oz + dz * hit.distance)) < 1e-5);
        assert.ok(Math.abs(hit.barycentricU + hit.barycentricV + hit.barycentricW - 1) < 1e-5);
      }
    }
    assert.ok(hitCount > 50);

    // 序列化与反序列化保持结果一致，且 cloneBuffers=true 不破坏原实例
    const { data: clonedData, transfer } = bvh.serializeToTransferable(true);
    assert.equal(transfer.length, 4);
    const restored = MeshBvh.fromSerialized(clonedData);
    assert.deepEqual(restored.getStats(), bvh.getStats());
    const h1 = bvh.raycastFirst(0, 0, -5, 0, 0, 1, 20);
    const h2 = restored.raycastFirst(0, 0, -5, 0, 0, 1, 20);
    assert.ok(h1 && h2);
    assert.equal(h1.faceId, h2.faceId);
    assert.ok(Math.abs(h1.distance - h2.distance) < 1e-6);

    // CENTER 与 AVERAGE 策略、无索引网格及含 NaN 脏三角形均安全构建
    const unindexedPos = new Float32Array([
      0, 0, 0, 2, 0, 0, 0, 2, 0,
      NaN, 0, 0, 1, 1, 1, 2, 2, 2,
      0, 0, 3, 2, 0, 3, 0, 2, 3,
    ]);
    const centerBvh = MeshBvh.build(unindexedPos, null, { strategy: 'CENTER', maxLeafTris: 1 });
    const avgBvh = MeshBvh.build(unindexedPos, null, { strategy: 'AVERAGE', maxLeafTris: 1 });
    assert.equal(centerBvh.triangleCount, 2);
    assert.equal(avgBvh.triangleCount, 2);
    const frontHit = centerBvh.raycastFirst(0.5, 0.5, -2, 0, 0, 1, 10);
    assert.ok(frontHit);
    assert.equal(frontHit.faceId, 0);
    assert.ok(Math.abs(frontHit.distance - 2) < 1e-6);

    // 空网格不抛错
    const emptyBvh = MeshBvh.build(new Float32Array(0), null);
    assert.equal(emptyBvh.nodeCount, 0);
    assert.equal(emptyBvh.raycastFirst(0, 0, -5, 0, 0, 1, 10), null);
    assert.equal(emptyBvh.hasAnyOcclusionHit(0, 0, -5, 0, 0, 1, 10), false);
  } finally {
    dispose();
  }
});

test('P1-3 MeshBvhWorkerClient: Node 自动同步回退、受控 Worker Transferable 协议与故障透明回退', async () => {
  const positions = new Float32Array([
    -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);

  // 1) Node 环境无全局 Worker，自动透明同步构建不报错
  const fallbackBvh = await buildMeshBvhAsync(positions, indices, { maxLeafTris: 2 });
  assert.equal(fallbackBvh.triangleCount, 2);
  assert.equal(fallbackBvh.hasAnyOcclusionHit(0, 0, -2, 0, 0, 1, 5), true);
  disposeSharedMeshBvhWorkerClient();

  // 2) 注入模拟 Worker 验证 Transferable 拷贝保护、零拷贝恢复与空闲销毁
  let terminated = 0;
  let capturedTransferCount = 0;
  let workerInstance: MeshBvhWorkerLike | null = null;
  const client = new MeshBvhWorkerClient({
    idleTimeoutMs: 0,
    createWorker: () => {
      const stub: MeshBvhWorkerLike = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage(message, transfer) {
          capturedTransferCount = transfer?.length ?? 0;
          // 确认传输的是拷贝缓冲，而非调用方原始 positions.buffer
          assert.notEqual(message.positions.buffer, positions.buffer);
          assert.notEqual(message.indices?.buffer, indices.buffer);
          const built = MeshBvh.build(message.positions, message.indices, message.options);
          const { data } = built.serializeToTransferable(false);
          queueMicrotask(() => {
            stub.onmessage?.({ data: { id: message.id, ok: true, serialized: data } } as MessageEvent);
          });
        },
        terminate() {
          terminated += 1;
        },
      };
      workerInstance = stub;
      return stub;
    },
  });

  const asyncBvh = await client.buildAsync(positions, indices, { maxLeafTris: 1 });
  assert.ok(workerInstance);
  assert.equal(capturedTransferCount, 2);
  assert.equal(asyncBvh.triangleCount, 2);
  assert.equal(asyncBvh.hasAnyOcclusionHit(0.2, 0.2, -3, 0, 0, 1, 10), true);
  assert.equal(client.getMetrics().workerBuildCount, 1);
  assert.equal(terminated, 1, 'idleTimeoutMs=0 时任务完成后应立即释放 Worker');
  client.dispose();

  // 3) Worker 运行报错时自动透明回退同步构建，绝不向业务抛错
  const faultyClient = new MeshBvhWorkerClient({
    createWorker: () => {
      const stub: MeshBvhWorkerLike = {
        onmessage: null,
        onerror: null,
        onmessageerror: null,
        postMessage() {
          queueMicrotask(() => {
            stub.onerror?.({ message: 'simulated worker crash', preventDefault() {} });
          });
        },
        terminate() {},
      };
      return stub;
    },
  });
  const recovered = await faultyClient.buildAsync(positions, indices);
  assert.equal(recovered.triangleCount, 2);
  assert.equal(faultyClient.getMetrics().syncFallbackCount, 1);
  faultyClient.dispose();
});

test('P1-3 LightingProbeOcclusionQuery: MeshBvh 加速动态探针遮挡且与原逐三角形检测 100% 等价并支持几何变更失效', () => {
  clearLightingProbeOcclusionBvhCache();
  const { scene, dispose } = createNullScene();
  try {
    const complexWall = MeshBuilder.CreateSphere('complexWall', { diameter: 3, segments: 24, updatable: true }, scene);
    const parent = new TransformNode('mirroredParent', scene);
    parent.scaling.set(-1.3, 0.85, 1.6);
    parent.rotation.set(0.2, 0.5, -0.15);
    parent.position.set(0.5, 0.2, -0.3);
    complexWall.parent = parent;

    const distant = MeshBuilder.CreateBox('distantBox', { size: 1 }, scene);
    distant.position.set(120, 0, 0);

    const sources: LightingProbeOccluder[] = [complexWall, distant].map((mesh) => ({
      key: mesh.name,
      mesh,
      getWorldMatrix: () => mesh.computeWorldMatrix(true),
    }));

    const legacyVisible = (position: Vector3, point: readonly [number, number, number], receiverKey = '') => {
      const offset = Vector3.FromArray(point).subtract(position);
      const distance = offset.length();
      if (distance < 0.001) return true;
      const direction = offset.scale(1 / distance);
      const ray = new Ray(position.add(direction.scale(0.005)), direction, Math.max(0, distance - 0.01));
      for (const source of sources) {
        if (source.key === receiverKey) continue;
        const world = source.getWorldMatrix();
        if (!world) continue;
        const hit = source.mesh.intersects(Ray.Transform(ray, Matrix.Invert(world)), true, undefined, false, world);
        if (hit.hit && hit.distance < distance - 0.01) return false;
      }
      return true;
    };

    const cache = new MeshBvhCache({ minTriangles: 1 });
    const q1 = new LightingProbeOcclusionQuery(sources, cache);

    const origins = [
      new Vector3(-5, 0, 0),
      new Vector3(5, 0, 0),
      new Vector3(0, 5, 0),
      new Vector3(0.5, 0.2, -5),
    ];
    const targets: Array<readonly [number, number, number]> = [
      [5, 0, 0],
      [-5, 0, 0],
      [0.5, 0.2, 5],
      [0.5, 4, 0],
      [5, 4, 5],
      [-5, -4, -5],
    ];

    for (const from of origins) {
      for (const to of targets) {
        for (const receiverKey of ['', 'complexWall']) {
          assert.equal(
            q1.visible(from, to, receiverKey),
            legacyVisible(from, to, receiverKey),
            `from=${from.toString()} to=${to.join(',')} receiver=${receiverKey}`,
          );
        }
      }
    }

    assert.ok(q1.bvhStats.bvhTests > 0, '复杂静态网格必须命中 MeshBvh 遮挡加速');
    assert.equal(q1.bvhStats.fallbackTests, 0);
    assert.equal(q1.bvhStats.bvhBuilds, 1, '远端未命中包围盒网格不应构建 BVH');
    assert.deepEqual(Object.keys(q1.stats).sort(), ['boundsTests', 'matrixInversions', 'matrixReads', 'triangleTests']);

    // 第二次查询实例命中已有 BVH 缓存，不重复构建
    const q2 = new LightingProbeOcclusionQuery(sources, cache);
    assert.equal(q2.visible(new Vector3(-5, 0, 0), [5, 0, 0]), false);
    assert.equal(q2.bvhStats.bvhCacheHits, 1);
    assert.equal(q2.bvhStats.bvhBuilds, 0);

    // 原地修改顶点坐标后缓存必须自动失效并反映新几何
    const rawPos = complexWall.getVerticesData(VertexBuffer.PositionKind)!;
    const moved = new Float32Array(rawPos.length);
    for (let i = 0; i < rawPos.length; i += 3) {
      moved[i] = rawPos[i];
      moved[i + 1] = rawPos[i + 1];
      moved[i + 2] = rawPos[i + 2] + 60;
    }
    complexWall.updateVerticesData(VertexBuffer.PositionKind, moved, true);

    const q3 = new LightingProbeOcclusionQuery(sources, cache);
    assert.equal(q3.visible(new Vector3(-5, 0, 0), [5, 0, 0]), true);
    assert.equal(q3.visible(new Vector3(-5, 0, 0), [5, 0, 0]), legacyVisible(new Vector3(-5, 0, 0), [5, 0, 0]));
    // 射向移动后的新位置（局部 z+60 经父节点缩放 z*1.6 后位于世界新位置），触发 BVH 签名失效并按新几何遮挡
    const movedCenter = Vector3.TransformCoordinates(new Vector3(0, 0, 60), complexWall.computeWorldMatrix(true));
    const movedFrom = movedCenter.add(new Vector3(-5, 0, 0));
    const movedTo: [number, number, number] = [movedCenter.x + 5, movedCenter.y, movedCenter.z];
    assert.equal(q3.visible(movedFrom, movedTo), false);
    assert.equal(q3.visible(movedFrom, movedTo), legacyVisible(movedFrom, movedTo));
    assert.ok(cache.getMetrics().invalidations >= 1);

    cache.dispose();
    assert.equal(cache.getMetrics().cachedEntries, 0);
  } finally {
    clearLightingProbeOcclusionBvhCache();
    dispose();
  }
});

test('P1-3 HybridGpuPickingController: 兼容独立 staticBatchPickResolver，命中 DTX 或普通网格均零全场景 CPU 扫描', async () => {
  const { scene, dispose } = createNullScene();
  try {
    const sharedMat = new PBRMaterial('shared', scene);
    const normalMesh = MeshBuilder.CreateBox('normal', { size: 1 }, scene);
    const dtxA = MeshBuilder.CreateBox('dtxA', { size: 1 }, scene);
    const dtxB = MeshBuilder.CreateBox('dtxB', { size: 1 }, scene);
    dtxA.material = sharedMat;
    dtxB.material = sharedMat;
    dtxA.position.set(-2, 0, 0);
    dtxB.position.set(2, 0, 0);
    dtxA.computeWorldMatrix(true);
    dtxB.computeWorldMatrix(true);

    const dtxBatch = StaticGeometryDataTextureBatch.create(scene, [
      { entityId: 'device-a', mesh: dtxA },
      { entityId: 'device-b', mesh: dtxB },
    ]);
    assert.ok(dtxBatch);
    const dtxCarrier = dtxBatch.meshes[0];

    const captured: { list: unknown[] | null } = { list: null };
    let gpuTarget: 'normal-zero' | 'dtx-carrier' = 'dtx-carrier';
    let cpuFallbackCalls = 0;
    let localRaycastCalls = 0;

    const controller = new HybridGpuPickingController(scene, {
      minMeshThreshold: 1,
      assumeSupported: true,
      staticBatchPickResolver: (mesh, faceId) => dtxBatch.resolvePickByFaceId(faceId, mesh)?.entityId ?? null,
      raycastStaticBatchFaceId: (mesh) => {
        localRaycastCalls += 1;
        assert.equal(mesh, dtxCarrier);
        // 落在第二个实体（dtxB，每个 box 12 个三角面）的 faceId
        return 14;
      },
      createPickerOverride: async (): Promise<GpuPickerLike> => ({
        pickingInProgress: false,
        setPickingList: (list) => { captured.list = list; },
        clearPickingList: () => { captured.list = null; },
        pickAsync: async () => {
          if (gpuTarget === 'normal-zero') return { mesh: normalMesh, thinInstanceIndex: 0 };
          return { mesh: dtxCarrier };
        },
        dispose: () => {},
      }),
    });

    controller.setEnabled(true);

    // 1) GPU 命中 DTX 载体：载体进入 picking list，仅单网格局部求交反查 faceId，0 次全场景 CPU 回退
    const dtxHit = await controller.pickAsync<string>(100, 100, {
      collectPickableMeshes: () => [normalMesh, dtxCarrier],
      resolveHit: (_mesh, _thin, _faceId, staticBatchEntityId) => staticBatchEntityId ?? null,
      fallbackCpuPick: () => {
        cpuFallbackCalls += 1;
        return 'should-not-fallback';
      },
    });
    assert.ok(captured.list?.includes(dtxCarrier), '配置 staticBatchPickResolver 后 DTX 载体应参与 GPU 深度测试');
    assert.deepEqual(dtxHit, { source: 'gpu', result: 'device-b' });
    assert.equal(localRaycastCalls, 1);
    assert.equal(cpuFallbackCalls, 0);

    // 2) GPU 命中普通网格（thinInstanceIndex = 0）：0 次 CPU 复核，严格保留 thinInstanceIndex = 0
    gpuTarget = 'normal-zero';
    const normalHit = await controller.pickAsync<string>(100, 100, {
      collectPickableMeshes: () => [normalMesh, dtxCarrier],
      resolveHit: (mesh, thinIndex) => `${mesh.name}:${thinIndex}`,
      fallbackCpuPick: () => {
        cpuFallbackCalls += 1;
        return 'should-not-fallback';
      },
    });
    assert.deepEqual(normalHit, { source: 'gpu', result: 'normal:0' });
    assert.equal(cpuFallbackCalls, 0);
    assert.equal(controller.getMetrics().staticBatchGpuHitCount, 1);
    assert.equal(controller.getMetrics().staticBatchLocalRaycastCount, 1);

    controller.dispose();
    dtxBatch.dispose();
  } finally {
    dispose();
  }
});

test('P1-3 ScenePickingAndSelectionController: GPU 单网格 MeshBvh 精查 pickedPoint、ThinInstance=0、DTX 与高模 CPU BVH 加速', async () => {
  const engine = new NullEngine({
    renderWidth: 400,
    renderHeight: 400,
    textureSize: 512,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  });
  const scene = new Scene(engine);
  const dispose = () => {
    scene.dispose();
    engine.dispose();
  };
  try {
    const camera = new FreeCamera('cam', new Vector3(0, 0, -10), scene);
    camera.setTarget(Vector3.Zero());
    scene.activeCamera = camera;
    camera.getViewMatrix(true);
    camera.getProjectionMatrix(true);

    // 高模静态网格（segments=36 => > 2400 三角面）
    const hiMesh = MeshBuilder.CreateSphere('hiDevice', { diameter: 2, segments: 36 }, scene);
    hiMesh.metadata = { [EDITOR_ENTITY_ID_METADATA_KEY]: 'ent-hi' };
    hiMesh.computeWorldMatrix(true);
    assert.ok(hiMesh.getTotalIndices() / 3 >= 2048);

    // ThinInstance 阵列测试网格（验证 thinInstanceIndex === 0 局部矩阵求交）
    const arrayMesh = MeshBuilder.CreateBox('arrayMesh', { size: 1 }, scene);
    arrayMesh.thinInstanceSetBuffer(
      'matrix',
      new Float32Array([
        ...Matrix.Translation(0, 0, -3).toArray(),
        ...Matrix.Translation(5, 0, 0).toArray(),
      ]),
      16,
      true,
    );
    arrayMesh.computeWorldMatrix(true);

    // 独立静态 DTX 模拟网格（兼容 P1-2 StaticDeviceDataTextureBatchController）
    const dtxMesh = MeshBuilder.CreateBox('customDtx', { size: 2 }, scene);
    dtxMesh.metadata = { staticDeviceDtxBatch: true };
    dtxMesh.computeWorldMatrix(true);

    const presentationMeshes = new Map<string, unknown>([['ent-hi', hiMesh]]);
    const arrayBatchStub = {
      hasPickableEntities: () => true,
      getEntityIdForThinInstance: (_mesh: unknown, idx: number) => (idx === 0 ? 'arr-0' : 'arr-1'),
    };
    const modelArrayBatchByMeshUniqueId = new Map<number, unknown>([[arrayMesh.uniqueId, arrayBatchStub]]);

    let gpuMode: 'hi' | 'array-zero' | 'dtx' = 'hi';
    const controller = new ScenePickingAndSelectionController(
      { scene, pushLog: () => {} } as never,
      {
        document: {
          syncedEntities: new Map(),
          hasGeneratedUnitClickBinding: () => false,
          isEntityVisible: () => true,
          isRuntimeModelSceneSelectable: () => true,
          isEntityScenePickable: () => true,
          appendBuiltInSlotEntityIdsForHost: () => {},
          syncEntityPresentation: () => {},
          resolveSpawnedDeviceModel: () => null,
        },
        patrol: { autoPatrolMarkerRuntime: { readPick: () => null } as never, manualRoamSpawnRuntime: { has: () => false } as never },
        presentation: { meshes: presentationMeshes as never, lightMarkerRuntime: { has: () => false } as never },
        locators: { locators: new Map(), refreshSlotHighlightOverlay: () => {}, refreshLocatorPresentation: () => {}, disposeSlotHighlightOverlay: () => {} },
        arrays: {
          modelArrayBatchByMeshUniqueId: modelArrayBatchByMeshUniqueId as never,
          modelArrayInstanceEntities: new Set(['arr-0', 'arr-1']),
          modelArrayTelemetryProxies: new Map(),
          resolveModelArrayBatchForEntityId: () => null,
        },
        assets: { models: new Map() },
        outputs: { modelGenerators: new Map(), deviceSpawnerMarkers: new Map(), generatedOutputOwners: new Map() },
        effects: { poiEffectRuntime: { has: () => false } as never, clickEventBindingRuntime: { has: () => false } as never },
        environment: { skyboxRuntime: { hasEntity: () => false } as never, lightingRuntime: { getSelectionMeshes: (_id: string, m?: unknown[]) => m ?? [] } as never },
        telemetry: { motionStaticBatchRuntime: { isSuspended: () => false, getBatchesForEntity: () => [], getSourceMeshForEntity: () => null } as never },
      } as never,
      {
        meshBvhMinTriangles: 2048,
        hybridGpuPicking: {
          minMeshThreshold: 1,
          assumeSupported: true,
          createPickerOverride: async (): Promise<GpuPickerLike> => ({
            pickingInProgress: false,
            setPickingList: () => {},
            clearPickingList: () => {},
            pickAsync: async () => {
              if (gpuMode === 'hi') return { mesh: hiMesh };
              if (gpuMode === 'array-zero') return { mesh: arrayMesh, thinInstanceIndex: 0 };
              return { mesh: dtxMesh };
            },
            dispose: () => {},
          }),
        },
      },
    );
    controller.modelSelectionOutlineLayer = { dispose: () => {} } as never;

    const fakeCanvas = {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 400, width: 400, height: 400 }),
    } as unknown as HTMLCanvasElement;

    // 监视 scene.multiPick 调用次数，验证 GPU 命中单网格精查绝不触发全场景 CPU 扫描
    const originalMultiPick = scene.multiPick.bind(scene);
    let multiPickCalls = 0;
    scene.multiPick = ((...args: Parameters<typeof scene.multiPick>) => {
      multiPickCalls += 1;
      return originalMultiPick(...args);
    }) as typeof scene.multiPick;

    // 0) 验证默认未开启时零开销懒加载契约（同步指标立即可读、未触发 GPU 拾取加载）
    assert.equal(controller.getHybridGpuPickingMetrics().enabled, false);
    assert.equal(controller.getHybridGpuPickingMetrics().loaded, false);
    assert.equal(controller.getMeshBvhPickingMetrics().enabled, false);
    assert.equal(controller.getMeshBvhPickingMetrics().cache.cachedEntries, 0);

    // 确认源码对 MeshBvh / meshBvhWorkerClient / HybridGpuPickingController 仅含 import type 与动态 import()，防止打入 Viewer 首屏
    const pickerCtrlSource = readFileSync(
      new URL('../../src/runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts', import.meta.url),
      'utf8',
    );
    const parsedSource = ts.createSourceFile(
      'ScenePickingAndSelectionController.ts',
      pickerCtrlSource,
      ts.ScriptTarget.ES2022,
      true,
    );
    const forbiddenStaticImports = parsedSource.statements.filter((stmt) => {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return false;
      const spec = stmt.moduleSpecifier.text;
      if (
        !spec.includes('spatial/MeshBvh')
        && !spec.includes('spatial/meshBvhWorkerClient')
        && !spec.includes('spatial/meshBvhPickingRuntime')
        && !spec.includes('HybridGpuPickingController')
      ) {
        return false;
      }
      return !stmt.importClause?.isTypeOnly;
    });
    assert.equal(
      forbiddenStaticImports.length,
      0,
      'ScenePickingAndSelectionController 不得静态值导入默认关闭的 MeshBvh / Worker / HybridGpuPickingController',
    );

    // 1) GPU Picking + 单网格 MeshBvh 精查 pickedPoint
    controller.setHybridGpuPickingEnabled(true);
    const hiDetail = await controller.pickDetailedAtCanvasPointAsync(200, 200, fakeCanvas, 'editable');
    assert.ok(hiDetail);
    assert.equal(hiDetail.source, 'gpu');
    assert.equal(hiDetail.entityId, 'ent-hi');
    assert.equal(hiDetail.precise, true);
    assert.equal(multiPickCalls, 0, 'GPU 命中单网格补查 pickedPoint 严禁全场景 CPU multiPick');
    assert.ok(hiDetail.pickedPoint);
    // 相机在 (0,0,-10) 且默认 minZ=1，createPickingRay 起点位于近裁剪面 z=-9；
    // 球体中心 (0,0,0) 半径 1，前表面命中应接近 (0,0,-1)，距离约 8
    assert.ok(Math.abs(hiDetail.pickedPoint.z - (-1)) < 0.05, `unexpected z=${hiDetail.pickedPoint.z}`);
    assert.ok(Math.abs(hiDetail.distance - 8) < 0.05, `unexpected dist=${hiDetail.distance}`);
    assert.ok(hiDetail.faceId !== null && hiDetail.faceId >= 0);

    // 2) GPU Picking 命中 thinInstanceIndex === 0：应用第 0 号实例平移 (0,0,-3)，前表面 z=-3.5，距近裁剪面约 5.5
    gpuMode = 'array-zero';
    const arrDetail = await controller.pickDetailedAtCanvasPointAsync(200, 200, fakeCanvas, 'editable');
    assert.ok(arrDetail);
    assert.equal(arrDetail.source, 'gpu');
    assert.equal(arrDetail.entityId, 'arr-0');
    assert.equal(arrDetail.thinInstanceIndex, 0);
    assert.equal(multiPickCalls, 0);
    assert.ok(arrDetail.pickedPoint);
    assert.ok(Math.abs(arrDetail.pickedPoint.z - (-3.5)) < 0.05);
    assert.ok(Math.abs(arrDetail.distance - 5.5) < 0.05);

    // 3) 兼容 P1-2 独立 DTX 批次：注册 staticBatchPickResolver 后 GPU 命中仅单网格 BVH 求 faceId
    controller.setStaticBatchPickResolver((mesh, faceId) => (
      mesh === dtxMesh && faceId >= 0 ? 'p1-2-static-device' : null
    ));
    gpuMode = 'dtx';
    const dtxId = await controller.pickEntityIdAtCanvasPointAsync(200, 200, fakeCanvas, 'editable');
    const dtxDetail = await controller.pickDetailedAtCanvasPointAsync(200, 200, fakeCanvas, 'editable');
    assert.equal(dtxId, 'p1-2-static-device');
    assert.ok(dtxDetail);
    assert.equal(dtxDetail.source, 'gpu');
    assert.equal(dtxDetail.entityId, 'p1-2-static-device');
    assert.equal(multiPickCalls, 0);
    assert.ok(dtxDetail.pickedPoint && Math.abs(dtxDetail.pickedPoint.z - (-1)) < 0.05);

    // 4) 关闭 GPU Picking，开启 MeshBvh CPU 回退加速：高模由 MeshBvh 缓存接管，避免全量线性扫面
    controller.setHybridGpuPickingEnabled(false);
    arrayMesh.setEnabled(false);
    dtxMesh.setEnabled(false);
    controller.setMeshBvhPickingEnabled(true, { minTriangles: 2048 });
    const prewarm = await controller.prewarmMeshBvhAsync([hiMesh]);
    assert.equal(prewarm.built + prewarm.skipped, 1);

    const cpuHit = controller.pickDetailedSceneEntityHitAtCanvasPoint(200, 200, fakeCanvas, 'editable');
    assert.ok(cpuHit);
    assert.equal(cpuHit.source, 'cpu');
    assert.equal(cpuHit.entityId, 'ent-hi');
    assert.ok(cpuHit.pickedPoint && Math.abs(cpuHit.pickedPoint.z - (-1)) < 0.05);
    assert.ok(controller.getMeshBvhPickingMetrics().cpuAcceleratedMeshCount >= 1);

    // 5) 销毁后 BVH 缓存彻底清空，不泄漏
    controller.dispose();
    assert.equal(controller.getMeshBvhPickingMetrics().cache.cachedEntries, 0);
  } finally {
    dispose();
  }
});
