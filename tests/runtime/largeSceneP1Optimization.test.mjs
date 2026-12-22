import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { Scene } from '@babylonjs/core/scene.js';

import { encodeModelGlb, readModelGlb } from '../../scripts/lib/phase2AssetSemantics.mjs';
import {
  analyzeMaterialConsolidationPlan,
  consolidateGlbMaterials,
  verifyMaterialConsolidationOutput,
} from '../../scripts/lib/phase2MaterialConsolidation.mjs';
import { optimizeEnvironment, parseOptions } from '../../scripts/optimize-environment-glb.mjs';
import {
  parsePreprocessArgs,
  preprocessDigitalTwinAsset,
} from '../../scripts/preprocess-digital-twin-asset.mjs';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(specifier + '.js', context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(root.href)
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
    if (url.startsWith(root.href) && /\.(?:png|jpg|webp|svg)$/.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(root.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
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

let STATIC_BATCH_SLOT_ATTRIBUTE;
let StaticBatchDataTexturePlugin;
let StaticGeometryDataTextureBatch;
let readStaticDtxBatchFromMesh;
let MotionStaticBatchRuntime;
let EnvironmentOcclusionCullingController;
let resolveLargeScenePerformancePreset;
let AssetLoadScheduler;
try {
  ({
    STATIC_BATCH_SLOT_ATTRIBUTE,
    StaticBatchDataTexturePlugin,
  } = await import('../../src/runtime/babylon/StaticBatchDataTexturePlugin.ts'));
  ({
    StaticGeometryDataTextureBatch,
    readStaticDtxBatchFromMesh,
  } = await import('../../src/runtime/babylon/StaticGeometryDataTextureBatch.ts'));
  ({ MotionStaticBatchRuntime } = await import('../../src/runtime/babylon/MotionStaticBatchRuntime.ts'));
  ({ EnvironmentOcclusionCullingController } = await import('../../src/runtime/babylon/EnvironmentOcclusionCullingController.ts'));
  ({ resolveLargeScenePerformancePreset } = await import('../../src/runtime/babylon/largeScenePerformanceProfile.ts'));
  ({ AssetLoadScheduler } = await import('../../src/runtime/babylon/AssetLoadScheduler.ts'));
} finally {
  hooks.deregister();
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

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

function makeSyntheticPng(width, height, fill = 0x55) {
  const buf = Buffer.alloc(33 + 64, fill);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function buildConsolidationTestGlb() {
  const pngBytes = makeSyntheticPng(4, 4, 0x42);
  const pos1 = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const pos2 = new Float32Array([2, 0, 0, 3, 0, 0, 2, 1, 0]);
  const pos3 = new Float32Array([4, 0, 0, 5, 0, 0, 4, 1, 0]);
  const pos4 = new Float32Array([6, 0, 0, 7, 0, 0, 6, 1, 0]);
  const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
  const idx = new Uint16Array([0, 1, 2]);
  const existingColor = new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]);

  const chunks = [];
  const bufferViews = [];
  const accessors = [];
  let cursor = 0;
  const pushBuf = (buf, target) => {
    const viewIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: cursor, byteLength: buf.length, ...(target ? { target } : {}) });
    chunks.push(buf);
    cursor += buf.length;
    const pad = (4 - (buf.length % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      cursor += pad;
    }
    return viewIndex;
  };
  const pushPos = (arr) => {
    const view = pushBuf(Buffer.from(arr.buffer), 34962);
    const acc = accessors.length;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < arr.length; i += 3) {
      minX = Math.min(minX, arr[i]); maxX = Math.max(maxX, arr[i]);
      minY = Math.min(minY, arr[i + 1]); maxY = Math.max(maxY, arr[i + 1]);
      minZ = Math.min(minZ, arr[i + 2]); maxZ = Math.max(maxZ, arr[i + 2]);
    }
    accessors.push({ bufferView: view, componentType: 5126, count: arr.length / 3, type: 'VEC3', min: [minX, minY, minZ], max: [maxX, maxY, maxZ] });
    return acc;
  };

  const p1 = pushPos(pos1);
  const p2 = pushPos(pos2);
  const p3 = pushPos(pos3);
  const p4 = pushPos(pos4);
  const uvAcc = accessors.length;
  accessors.push({ bufferView: pushBuf(Buffer.from(uv.buffer), 34962), componentType: 5126, count: 3, type: 'VEC2' });
  const colorAcc = accessors.length;
  accessors.push({ bufferView: pushBuf(Buffer.from(existingColor.buffer), 34962), componentType: 5126, count: 3, type: 'VEC4' });
  const idxAcc = accessors.length;
  accessors.push({ bufferView: pushBuf(Buffer.from(idx.buffer), 34963), componentType: 5123, count: 3, type: 'SCALAR' });
  const imgView = pushBuf(pngBytes);

  const binary = Buffer.concat(chunks);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 3, 4] }],
    nodes: [
      { name: 'dup_a', mesh: 0 },
      { name: 'dup_b', mesh: 1 },
      { name: 'solid_red', mesh: 2 },
      { name: 'solid_blue', mesh: 3 },
      { name: 'textured', mesh: 4 },
    ],
    meshes: [
      { name: 'm0', primitives: [{ attributes: { POSITION: p1 }, indices: idxAcc, material: 0, mode: 4 }] },
      { name: 'm1', primitives: [{ attributes: { POSITION: p2 }, indices: idxAcc, material: 1, mode: 4 }] },
      { name: 'm2', primitives: [{ attributes: { POSITION: p3 }, indices: idxAcc, material: 2, mode: 4 }] },
      { name: 'm3', primitives: [{ attributes: { POSITION: p4 }, indices: idxAcc, material: 3, mode: 4 }] },
      { name: 'm4', primitives: [{ attributes: { POSITION: p1, TEXCOORD_0: uvAcc, COLOR_0: colorAcc }, indices: idxAcc, material: 4, mode: 4 }] },
    ],
    materials: [
      { name: 'DupOne', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.8, 0.2, 1], metallicFactor: 0.1, roughnessFactor: 0.6 } },
      { name: 'DupTwo', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.8, 0.2, 1], metallicFactor: 0.1, roughnessFactor: 0.6 } },
      { name: 'SolidRed', pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
      { name: 'SolidBlue', pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1], metallicFactor: 0, roughnessFactor: 0.5 } },
      { name: 'TexturedMat', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } },
    ],
    textures: [{ source: 0 }],
    images: [{ bufferView: imgView, mimeType: 'image/png', name: 'atlas' }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: binary.length }],
  };
  return encodeModelGlb(json, binary);
}

test('P1-1: StaticBatchDataTexturePlugin 仅在片元着色器采样并按 RGBA8 双行布局更新状态', () => {
  const { scene, dispose } = createNullScene();
  try {
    const pbr = new PBRMaterial('pbr', scene);
    const std = new StandardMaterial('std', scene);
    const pbrPlugin = new StaticBatchDataTexturePlugin(pbr, scene, 4);
    const stdPlugin = new StaticBatchDataTexturePlugin(std, scene, 2);

    const pbrVert = pbrPlugin.getCustomCode('vertex');
    const pbrFrag = pbrPlugin.getCustomCode('fragment');
    const stdFrag = stdPlugin.getCustomCode('fragment');

    assert.ok(pbrVert.CUSTOM_VERTEX_DEFINITIONS.includes(STATIC_BATCH_SLOT_ATTRIBUTE));
    assert.ok(!pbrVert.CUSTOM_VERTEX_DEFINITIONS.includes('texture2D'));
    assert.ok(!pbrVert.CUSTOM_VERTEX_MAIN_BEGIN.includes('texture2D'));
    assert.ok(pbrFrag.CUSTOM_FRAGMENT_DEFINITIONS.includes('zendingStaticBatchDtx'));
    assert.ok(pbrFrag.CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR.includes('finalColor.rgb'));
    assert.ok(stdFrag.CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR.includes('color.rgb'));

    assert.equal(pbrPlugin.flush(), false);
    pbrPlugin.setSlotVisible(1, false);
    pbrPlugin.setSlotTint(1, 0.5, 0.25, 1);
    pbrPlugin.setSlotHighlight(1, 1, 0.5, 0, 0.5);
    assert.equal(pbrPlugin.flush(), true);
    assert.equal(pbrPlugin.flush(), false);

    const data = pbrPlugin.getStateDataSnapshot();
    const width = pbrPlugin.getSlotCapacity();
    assert.equal(width, 4);
    // slot 0 默认白且可见
    assert.deepEqual([...data.subarray(0, 4)], [255, 255, 255, 255]);
    // slot 1 row 0: tint + hidden
    assert.deepEqual([...data.subarray(4, 8)], [128, 64, 255, 0]);
    // slot 1 row 1: highlight + strength
    const row1 = (width + 1) * 4;
    assert.deepEqual([...data.subarray(row1, row1 + 4)], [255, 128, 0, 128]);

    pbrPlugin.dispose();
    stdPlugin.dispose();
    pbr.dispose();
    std.dispose();
  } finally {
    dispose();
  }
});

test('P1-1: StaticGeometryDataTextureBatch 支持异形合批、负缩放绕序反转、faceId 二分反查与安全释放', () => {
  const { scene, dispose } = createNullScene();
  try {
    const sharedMat = new PBRMaterial('shared', scene);
    const box = MeshBuilder.CreateBox('box', { size: 1 }, scene);
    const cyl = MeshBuilder.CreateCylinder('cyl', { height: 2, diameter: 1, tessellation: 8 }, scene);
    box.material = sharedMat;
    cyl.material = sharedMat;
    box.position.set(2, 0, 0);
    cyl.position.set(4, 0, 0);
    // 负缩放验证有索引三角形绕序反转
    box.scaling.set(-1, 1, 1);
    box.computeWorldMatrix(true);
    cyl.computeWorldMatrix(true);

    const origBoxTris = box.getTotalIndices() / 3;
    const origCylTris = cyl.getTotalIndices() / 3;

    const batch = StaticGeometryDataTextureBatch.create(
      scene,
      [
        { entityId: 'entity-box', mesh: box },
        { entityId: 'entity-cyl', mesh: cyl },
      ],
      { namePrefix: '__testDtx' },
    );
    assert.ok(batch);
    assert.equal(batch.meshes.length, 1);
    const carrier = batch.meshes[0];
    assert.equal(readStaticDtxBatchFromMesh(carrier), batch);
    assert.equal(carrier.getTotalIndices() / 3, origBoxTris + origCylTris);
    assert.ok(carrier.isVerticesDataPresent(STATIC_BATCH_SLOT_ATTRIBUTE));
    assert.notEqual(carrier.material, sharedMat);

    // 验证第一个负缩放三角形绕序确实与未翻转原索引不同
    const origIndices = box.getIndices();
    const mergedIndices = carrier.getIndices();
    assert.equal(mergedIndices[0], origIndices[0]);
    assert.equal(mergedIndices[1], origIndices[2]);
    assert.equal(mergedIndices[2], origIndices[1]);

    // faceId 二分反查覆盖边界与越界
    assert.equal(batch.resolvePickByFaceId(0, carrier)?.entityId, 'entity-box');
    assert.equal(batch.resolvePickByFaceId(origBoxTris - 1, carrier)?.entityId, 'entity-box');
    assert.equal(batch.resolvePickByFaceId(origBoxTris, carrier)?.entityId, 'entity-cyl');
    assert.equal(batch.resolvePickByFaceId(origBoxTris + origCylTris - 1, carrier)?.entityId, 'entity-cyl');
    assert.equal(batch.resolvePickByFaceId(origBoxTris + origCylTris, carrier), null);
    assert.equal(batch.resolvePickByFaceId(-1, carrier), null);

    // 状态纹理更新
    batch.setEntityVisible('entity-cyl', false);
    batch.setEntityTint('entity-box', 0.5, 1, 0.5);
    assert.equal(batch.flushStateTexture(), true);
    const snap = batch.getPlugin(0).getStateDataSnapshot();
    const cylSlot = batch.getSlotForEntity('entity-cyl');
    assert.equal(snap[cylSlot * 4 + 3], 0);

    // dispose 不释放源网格与源材质
    batch.dispose();
    assert.equal(box.isDisposed(), false);
    assert.equal(cyl.isDisposed(), false);
    assert.ok(scene.materials.includes(sharedMat));
  } finally {
    dispose();
  }
});

test('P1-1: MotionStaticBatchRuntime 默认关闭跨形状合批，显式开启后暴露诊断字段', () => {
  const { scene, dispose } = createNullScene();
  try {
    const models = new Map();
    const runtime = new MotionStaticBatchRuntime(
      scene,
      {
        getDocument: () => null,
        getModels: () => models,
        getMotionTargets: () => ({ moving: [], fixed: [], known: true }),
        isEntityVisible: () => true,
        isEntityPickable: () => true,
        onBatchAdded: () => {},
        onBatchRemoved: () => {},
        onChanged: () => {},
        isSceneSafe: () => true,
      },
      false,
    );
    const before = runtime.getDiagnostics();
    assert.equal(before.crossGeometryBatchingEnabled, false);
    assert.equal(before.crossGeometryGroups, 0);
    assert.equal(before.crossGeometryBatchedParts, 0);

    runtime.setCrossGeometryBatchingEnabled(true);
    const after = runtime.getDiagnostics();
    assert.equal(after.crossGeometryBatchingEnabled, true);
    runtime.dispose();
  } finally {
    dispose();
  }
});

test('P1-1: MotionStaticBatchRuntime 跨形状合批按纹理身份隔离并在世界矩阵漂移后自动回退', () => {
  const { engine, scene, dispose } = createNullScene();
  try {
    engine.getCaps().instancedArrays = true;
    const sharedMat = new StandardMaterial('dtxShared', scene);
    const rootA = new TransformNode('rootA', scene);
    const rootB = new TransformNode('rootB', scene);
    const box = MeshBuilder.CreateBox('dtxBox', { size: 1 }, scene);
    const cyl = MeshBuilder.CreateCylinder('dtxCyl', { height: 2, diameter: 1, tessellation: 8 }, scene);
    box.parent = rootA;
    cyl.parent = rootB;
    box.material = sharedMat;
    cyl.material = sharedMat;
    rootA.position.set(1, 0, 0);
    rootB.position.set(3, 0, 0);
    rootA.computeWorldMatrix(true);
    rootB.computeWorldMatrix(true);
    box.computeWorldMatrix(true);
    cyl.computeWorldMatrix(true);

    const models = new Map([
      ['ent-a', {
        root: rootA,
        contentRoot: rootA,
        meshes: [box],
        measurementReady: true,
        externalScriptStarting: false,
        readinessError: null,
        parameterSignature: 'same',
        assetRevision: 'r1',
        externalScriptSignature: '',
        entitySnapshot: { components: { modelAsset: { assetCode: 'a' } } },
      }],
      ['ent-b', {
        root: rootB,
        contentRoot: rootB,
        meshes: [cyl],
        measurementReady: true,
        externalScriptStarting: false,
        readinessError: null,
        parameterSignature: 'same',
        assetRevision: 'r1',
        externalScriptSignature: '',
        entitySnapshot: { components: { modelAsset: { assetCode: 'b' } } },
      }],
    ]);
    const doc = { sceneSettings: { lighting: { version: 2, bake: { enabled: true }, result: null } } };
    const runtime = new MotionStaticBatchRuntime(
      scene,
      {
        getDocument: () => doc,
        getModels: () => models,
        getMotionTargets: () => ({ moving: [], fixed: [], known: true }),
        isEntityVisible: () => true,
        isEntityPickable: () => true,
        onBatchAdded: () => {},
        onBatchRemoved: () => {},
        onChanged: () => {},
        isSceneSafe: () => true,
      },
      true,
    );
    runtime.setCrossGeometryBatchingEnabled(true);
    runtime.sync();
    const diag = runtime.getDiagnostics();
    assert.equal(diag.crossGeometryGroups, 1, `expected 1 dtx group, fallbackReason=${diag.fallbackReason}`);
    assert.equal(diag.crossGeometryBatchedParts, 2);

    // 模拟根节点漂移（静态烘焙体过期），beforeActive 须清空并退回原件
    rootA.position.x = 12;
    rootA.computeWorldMatrix(true);
    box.computeWorldMatrix(true);
    scene.onBeforeActiveMeshesEvaluationObservable.notifyObservers(scene);
    assert.equal(runtime.getDiagnostics().crossGeometryGroups, 0);
    assert.equal(runtime.getDiagnostics().suspendedMeshes, 0);
    runtime.dispose();
  } finally {
    dispose();
  }
});

test('P1-2: EnvironmentOcclusionCullingController 按门槛过滤透明与小网格并 100% 还原原属性', () => {
  const { scene, dispose } = createNullScene();
  try {
    const wall = MeshBuilder.CreateBox('wall', { width: 10, height: 4, depth: 0.5 }, scene);
    wall.computeWorldMatrix(true);
    const detail = MeshBuilder.CreateSphere('detail', { diameter: 1, segments: 20 }, scene);
    detail.computeWorldMatrix(true);
    const glass = MeshBuilder.CreateSphere('glass', { diameter: 2, segments: 20 }, scene);
    const glassMat = new PBRMaterial('glassMat', scene);
    glassMat.alpha = 0.3;
    glass.material = glassMat;
    glass.computeWorldMatrix(true);

    // 预设特殊初始值以校验 100% 还原
    detail.occlusionType = AbstractMesh.OCCLUSION_TYPE_STRICT;
    detail.occlusionQueryAlgorithmType = AbstractMesh.OCCLUSION_ALGORITHM_TYPE_ACCURATE;
    detail.occlusionRetryCount = 7;

    // 默认引擎无硬件遮挡查询时安全降级
    const fallbackCtrl = new EnvironmentOcclusionCullingController(scene);
    assert.equal(fallbackCtrl.activate([wall, detail, glass]), false);
    assert.deepEqual(fallbackCtrl.getMetrics(), {
      enabled: true,
      active: false,
      occluderCount: 0,
      occludeeCount: 0,
    });
    fallbackCtrl.dispose();

    // 模拟支持硬件遮挡查询
    const ctrl = new EnvironmentOcclusionCullingController(scene, { assumeSupported: true });
    assert.equal(ctrl.activate([wall, detail, glass]), true);
    assert.deepEqual(ctrl.getMetrics(), {
      enabled: true,
      active: true,
      occluderCount: 1,
      occludeeCount: 1,
    });
    assert.equal(detail.occlusionType, AbstractMesh.OCCLUSION_TYPE_OPTIMISTIC);
    assert.equal(detail.occlusionQueryAlgorithmType, AbstractMesh.OCCLUSION_ALGORITHM_TYPE_CONSERVATIVE);
    assert.equal(detail.occlusionRetryCount, 2);
    // 透明球与低面数墙体不被设为 occludee（未加载 query 扩展时原值可为 undefined）
    assert.equal(glass.occlusionType ?? AbstractMesh.OCCLUSION_TYPE_NONE, AbstractMesh.OCCLUSION_TYPE_NONE);
    assert.equal(wall.occlusionType ?? AbstractMesh.OCCLUSION_TYPE_NONE, AbstractMesh.OCCLUSION_TYPE_NONE);

    ctrl.restore();
    assert.equal(detail.occlusionType, AbstractMesh.OCCLUSION_TYPE_STRICT);
    assert.equal(detail.occlusionQueryAlgorithmType, AbstractMesh.OCCLUSION_ALGORITHM_TYPE_ACCURATE);
    assert.equal(detail.occlusionRetryCount, 7);
    assert.deepEqual(ctrl.getMetrics(), {
      enabled: true,
      active: false,
      occluderCount: 0,
      occludeeCount: 0,
    });
    ctrl.dispose();
  } finally {
    dispose();
  }
});

test('P1-2 & P1-3: largeScenePerformanceProfile 预设正确映射遮挡剔除与视锥优先加载', () => {
  const fidelity = resolveLargeScenePerformancePreset('fidelity');
  const balanced = resolveLargeScenePerformancePreset('balanced');
  const performancePreset = resolveLargeScenePerformancePreset('performance');

  assert.equal(fidelity.enableOcclusionCulling, false);
  assert.equal(fidelity.enableViewportPriorityLoading, false);

  assert.equal(balanced.enableOcclusionCulling, false);
  assert.equal(balanced.enableViewportPriorityLoading, true);

  assert.equal(performancePreset.enableOcclusionCulling, true);
  assert.equal(performancePreset.enableViewportPriorityLoading, true);
});

test('P1-2: 离线 GLB 材质收敛支持严格去重、可选纯色烘焙及 CLI 端到端守恒校验', async () => {
  const inputGlb = buildConsolidationTestGlb();
  const plan = analyzeMaterialConsolidationPlan(inputGlb);
  assert.equal(plan.materialCount, 5);
  assert.equal(plan.duplicateMaterialCount, 1);
  // 2 个重复材质桶各可省 1 个：(DupOne/DupTwo) + (SolidRed/SolidBlue) = 2
  assert.equal(plan.solidColorMergeableCount, 2);

  // 阶段 A：默认仅去重，不动纯色材质
  const dedupOnly = consolidateGlbMaterials(inputGlb);
  assert.equal(dedupOnly.status, 'PASS');
  assert.equal(dedupOnly.beforeMaterialCount, 5);
  assert.equal(dedupOnly.afterMaterialCount, 4);
  assert.equal(dedupOnly.dedupedMaterials, 1);
  assert.equal(dedupOnly.bakedSolidMaterials, 0);
  verifyMaterialConsolidationOutput(inputGlb, dedupOnly.bytes);

  // 阶段 B + C：显式开启纯色烘焙 + 空间切块
  const consolidated = consolidateGlbMaterials(inputGlb, {
    bakeSolidColors: true,
    spatialChunk: true,
    chunkSizeMeters: 20,
  });
  assert.equal(consolidated.status, 'PASS');
  // 阶段 A 去重剩 4 个：DupOne(单桶保留) + SolidRed/SolidBlue(合并为 1 个白色材质) + TexturedMat = 3 个材质
  assert.equal(consolidated.afterMaterialCount, 3);
  assert.equal(consolidated.bakedSolidPrimitives, 2);
  const { json } = readModelGlb(consolidated.bytes);
  assert.equal(json.materials.length, 3);
  assert.ok(json.materials.some((mat) => mat.name === 'TexturedMat'));
  assert.ok(json.materials.some((mat) => mat.name === '__consolidated_solid_0'));
  verifyMaterialConsolidationOutput(inputGlb, consolidated.bytes);

  // CLI 端到端测试
  const dir = await mkdtemp(path.join(tmpdir(), 'p1-mat-consolidate-'));
  try {
    const inputPath = path.join(dir, 'scene.glb');
    const outputPath = path.join(dir, 'scene.consolidated.glb');
    await writeFile(inputPath, inputGlb);
    const parsed = parseOptions([
      inputPath,
      outputPath,
      '--mode',
      'env-material-consolidate',
      '--bake-solid-colors',
      '--spatial-chunk',
    ]);
    assert.equal(parsed.mode, 'env-material-consolidate');
    assert.equal(parsed.bakeSolidColors, true);
    assert.equal(parsed.spatialChunk, true);
    const report = await optimizeEnvironment(parsed);
    assert.equal(report.status, 'PASS');
    assert.equal(report.after.materials, 3);
    const readBack = await readFile(outputPath);
    verifyMaterialConsolidationOutput(inputGlb, readBack);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P1-3: AssetLoadScheduler 支持优先级出队、同优先级 FIFO 及排队计数', async () => {
  const scheduler = new AssetLoadScheduler(1);
  const order = [];
  const blocker = Promise.withResolvers();

  const pBlock = scheduler.run(async () => {
    order.push('blocker');
    await blocker.promise;
  });
  const pLow = scheduler.run(async () => { order.push('low'); }, undefined, { priority: -10 });
  const pMid1 = scheduler.run(async () => { order.push('mid1'); });
  const pHigh1 = scheduler.run(async () => { order.push('high1'); }, undefined, { priority: 500 });
  const pHigh2 = scheduler.run(async () => { order.push('high2'); }, undefined, { priority: 500 });
  const pMid2 = scheduler.run(async () => { order.push('mid2'); }, undefined, { priority: 0 });

  assert.equal(scheduler.getPendingCount(), 5);
  blocker.resolve();
  await Promise.all([pBlock, pLow, pMid1, pHigh1, pHigh2, pMid2]);

  assert.deepEqual(order, ['blocker', 'high1', 'high2', 'mid1', 'mid2', 'low']);
  assert.equal(scheduler.getPendingCount(), 0);
  assert.equal(scheduler.getActiveCount(), 0);
  scheduler.dispose();
});

test('P1-3: preprocess-digital-twin-asset 串联诊断、收敛、切块并在缺外部工具链时安全跳过', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'p1-preprocess-cli-'));
  try {
    const inputPath = path.join(dir, 'factory.glb');
    const outDir = path.join(dir, 'out');
    const inputBytes = buildConsolidationTestGlb();
    const inputSha = sha256(inputBytes);
    await writeFile(inputPath, inputBytes);

    const parsed = parsePreprocessArgs([
      inputPath,
      outDir,
      '--mode',
      'environment',
      '--bake-solid-colors',
      '--enable-ktx2',
      '--enable-meshopt',
    ]);
    const manifest = await preprocessDigitalTwinAsset(parsed, {});
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.effectiveMode, 'environment');
    assert.equal(manifest.input.sha256, inputSha);
    assert.equal(manifest.sourceUnchanged, true);
    assert.equal(sha256(await readFile(inputPath)), inputSha);

    const outBytes = await readFile(manifest.output.path);
    verifyMaterialConsolidationOutput(inputBytes, outBytes);

    const byName = Object.fromEntries(manifest.steps.map((step) => [step.name, step]));
    assert.equal(byName['baseline-diagnosis'].status, 'PASS');
    assert.equal(byName['material-consolidation'].status, 'PASS');
    assert.equal(byName['spatial-chunk'].status, 'PASS');
    assert.equal(byName.ktx2.status, 'SKIPPED');
    assert.equal(byName.meshopt.status, 'SKIPPED');

    const savedManifest = JSON.parse(await readFile(path.join(outDir, 'preprocess-manifest.json'), 'utf8'));
    assert.equal(savedManifest.output.sha256, sha256(outBytes));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
