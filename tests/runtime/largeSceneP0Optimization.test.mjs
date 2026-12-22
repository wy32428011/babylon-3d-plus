import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

import { AssetContainer } from '@babylonjs/core/assetContainer.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';

import { scanModelScriptSource } from '../../scripts/scan-model-script-patterns.mjs';
import { encodeModelGlb } from '../../scripts/lib/phase2AssetSemantics.mjs';
import {
  analyzeEnvironmentSpatialChunkPlan,
  optimizeEnvironmentSpatialChunks,
  validateSpatialChunkSize,
  verifySpatialChunkOutput,
} from '../../scripts/lib/phase2EnvironmentSpatialChunk.mjs';
import { analyzeGlbOptimizationPlan } from '../../scripts/lib/phase2TextureTiering.mjs';
import { optimizeEnvironment, parseOptions } from '../../scripts/optimize-environment-glb.mjs';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(specifier + '.js', context);
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith(root.href) && !context.parentURL.includes('/node_modules/')) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(candidate.href + '.ts'))) {
        return { url: new URL(candidate.href + '.ts').href, shortCircuit: true };
      }
      if (!existsSync(candidate) && candidate.href.endsWith('.js') && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))) {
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

let cloneModelAssetContainer;
let applyEnvironmentMaterialAntiAliasing;
let SceneEnvironmentRuntime;
let getScriptStartMaterialDirtyGuardMetrics;
let isScriptStartMaterialDirtyGuardEnabled;
let setScriptStartMaterialDirtyGuardEnabled;
let isLargeScenePerformanceProfileId;
let readRequestedPerformanceProfile;
let recommendPerformanceProfileForGpu;
let resolveLargeScenePerformancePreset;
let EnvironmentSelectionOctreeController;
let parsePlayerRuntimeConfig;
try {
  ({ cloneModelAssetContainer } = await import('../../src/runtime/babylon/cloneModelAssetContainer.ts'));
  ({ applyEnvironmentMaterialAntiAliasing, SceneEnvironmentRuntime } = await import('../../src/runtime/babylon/SceneEnvironmentRuntime.ts'));
  ({
    getScriptStartMaterialDirtyGuardMetrics,
    isScriptStartMaterialDirtyGuardEnabled,
    setScriptStartMaterialDirtyGuardEnabled,
  } = await import('../../src/runtime/babylon/ExternalModelScriptRuntime.ts'));
  ({
    isLargeScenePerformanceProfileId,
    readRequestedPerformanceProfile,
    recommendPerformanceProfileForGpu,
    resolveLargeScenePerformancePreset,
  } = await import('../../src/runtime/babylon/largeScenePerformanceProfile.ts'));
  ({ EnvironmentSelectionOctreeController } = await import('../../src/runtime/babylon/EnvironmentSelectionOctreeController.ts'));
  ({ parsePlayerRuntimeConfig } = await import('../../src/player/runtimeConfig.ts'));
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

function makeSyntheticPng(width, height, fill = 0x33) {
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

function buildSpatialChunkFixtureGlb() {
  const positions = new Float32Array([
    0, 0, 0,
    2, 0, 0,
    0, 2, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2]);
  const animInput = new Float32Array([0, 1]);
  const animOutput = new Float32Array([0, 0, 0, 1, 0, 0]);
  const pngBytes = makeSyntheticPng(16, 16, 0x5a);

  const segments = [
    Buffer.from(positions.buffer),
    Buffer.from(normals.buffer),
    Buffer.from(uvs.buffer),
    Buffer.from(indices.buffer),
    Buffer.from(animInput.buffer),
    Buffer.from(animOutput.buffer),
    pngBytes,
  ];
  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, idx) => seg.copy(binary, bufferViews[idx].byteOffset));

  const json = {
    asset: { version: '2.0', generator: 'large-scene-p0-fixture' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 3, 4] }],
    nodes: [
      { name: 'static-a', mesh: 0, translation: [1, 0, 0] },
      { name: 'static-b', mesh: 0, translation: [3, 0, 0] },
      { name: 'static-mirrored', mesh: 0, translation: [5, 0, 0], scale: [-1, 1, 1] },
      { name: 'static-far', mesh: 0, translation: [25, 0, 0] },
      { name: 'animated-node', mesh: 0, translation: [2, 5, 0] },
    ],
    meshes: [
      {
        name: 'tri-mesh',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'shared-mat',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor: 0.2,
          roughnessFactor: 0.6,
        },
      },
    ],
    textures: [{ source: 0 }],
    images: [{ name: 'albedo.png', bufferView: 6, mimeType: 'image/png' }],
    animations: [
      {
        name: 'slide',
        samplers: [{ input: 4, output: 5, interpolation: 'LINEAR' }],
        channels: [{ sampler: 0, target: { node: 4, path: 'translation' } }],
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 5, componentType: 5126, count: 2, type: 'VEC3' },
    ],
    bufferViews,
    buffers: [{ byteLength: binary.length }],
  };
  return { glb: encodeModelGlb(json, binary), pngSha256: sha256(pngBytes) };
}

test('P0-1: cloneModelAssetContainer 在克隆多材质容器期间启用 dirty guard 并保持材质隔离', () => {
  const { scene, dispose } = createNullScene();
  try {
    const source = new AssetContainer(scene);
    const mesh = MeshBuilder.CreateBox('box', { size: 1 }, scene);
    const subA = new PBRMaterial('subA', scene);
    const subB = new StandardMaterial('subB', scene);
    const multi = new MultiMaterial('multi', scene);
    multi.subMaterials = [subA, subB];
    mesh.material = multi;
    source.meshes.push(mesh);
    source.materials.push(subA, subB);
    source.multiMaterials.push(multi);
    source.removeAllFromScene();

    const transitions = [];
    const original = scene._forceBlockMaterialDirtyMechanism.bind(scene);
    scene._forceBlockMaterialDirtyMechanism = (value) => {
      transitions.push(value);
      return original(value);
    };

    const cloned = cloneModelAssetContainer(source);
    assert.equal(transitions[0], true);
    assert.equal(transitions.at(-1), false, '退出 cloneModelAssetContainer 后必须恢复原 dirty 开关');
    assert.equal(scene.blockMaterialDirtyMechanism, false);
    assert.equal(cloned.meshes.length, 1);
    assert.notEqual(cloned.meshes[0].material, multi);
    cloned.dispose();
    source.dispose();
  } finally {
    dispose();
  }
});

test('P0-1: 环境材质抗锯齿与透明度批量更新启用 dirty guard 并在退出后刷新冻结材质', () => {
  const { scene, dispose } = createNullScene();
  try {
    const matA = new PBRMaterial('envA', scene);
    const matB = new PBRMaterial('envB', scene);
    matA.freeze();
    matB.freeze();

    const events = [];
    const originalForce = scene._forceBlockMaterialDirtyMechanism.bind(scene);
    scene._forceBlockMaterialDirtyMechanism = (value) => {
      events.push(`guard:${value}`);
      return originalForce(value);
    };
    const origMarkA = matA.markDirty.bind(matA);
    matA.markDirty = (force) => {
      events.push(`dirtyA:${force}:${scene.blockMaterialDirtyMechanism}`);
      return origMarkA(force);
    };

    applyEnvironmentMaterialAntiAliasing([matA, matB], 8);
    assert.equal(matA.enableSpecularAntiAliasing, true);
    assert.equal(matB.enableSpecularAntiAliasing, true);
    assert.ok(events.indexOf('guard:true') >= 0);
    assert.ok(events.indexOf('guard:false') > events.indexOf('guard:true'));
    assert.ok(events.includes('dirtyA:true:false'), 'markDirty 必须在退出 guard 后调用');

    const envRuntime = new SceneEnvironmentRuntime(scene, {
      loadAssetContainer: async () => new AssetContainer(scene),
    });
    const opacityEvents = [];
    matA.markDirty = (force) => {
      opacityEvents.push(`dirty:${force}:${scene.blockMaterialDirtyMechanism}`);
      return origMarkA(force);
    };
    envRuntime['applyEntryMaterialOpacity'](
      {
        materialBaselines: [
          {
            material: matA,
            alpha: 1,
            transparencyMode: matA.transparencyMode,
            disableDepthWrite: matA.disableDepthWrite,
            forceDepthWrite: matA.forceDepthWrite,
            needDepthPrePass: matA.needDepthPrePass,
            lighting: null,
          },
        ],
      },
      0.5,
    );
    assert.equal(matA.alpha, 0.5);
    assert.ok(opacityEvents.includes('dirty:true:false'));
    envRuntime.dispose();
  } finally {
    dispose();
  }
});

test('P0-1: ExternalModelScriptRuntime 默认关闭准备期 guard，显式开关及指标接口可用', () => {
  assert.equal(isScriptStartMaterialDirtyGuardEnabled(), false);
  const before = getScriptStartMaterialDirtyGuardMetrics();
  assert.equal(before.enabled, false);
  setScriptStartMaterialDirtyGuardEnabled(true);
  assert.equal(isScriptStartMaterialDirtyGuardEnabled(), true);
  setScriptStartMaterialDirtyGuardEnabled(false);
  assert.equal(isScriptStartMaterialDirtyGuardEnabled(), false);
});

test('P0-1: 慢脚本扫描器检出 onStart 直接材质克隆与循环内新建材质，并放行 cloneDetachedModelMaterial', () => {
  const findings = scanModelScriptSource([
    'export class Motor {',
    '  onStart() {',
    '    const copy = this.baseMat.clone("m");',
    '    const safe = cloneDetachedModelMaterial(this.baseMat, this.baseMat.clone, "ok");',
    '    for (let i = 0; i < 3; i++) {',
    '      const tmp = new PBRMaterial("t" + i, this.scene);',
    '    }',
    '    items.forEach(() => { const x = this.panelMaterial.clone("p"); });',
    '  }',
    '}',
  ].join('\n'));
  const rules = findings.map((f) => f.rule);
  assert.ok(rules.includes('onstart-repeated-material-clone'));
  assert.ok(rules.includes('onstart-material-creation-in-loop'));
  assert.equal(
    findings.filter((f) => f.line === 4).length,
    0,
    'cloneDetachedModelMaterial 包装调用应放行',
  );
  assert.equal(findings.filter((f) => f.line === 3).length, 1);
  assert.equal(findings.filter((f) => f.line === 6).length, 1);
  assert.deepEqual(
    findings.filter((f) => f.line === 8).map((f) => f.rule).sort(),
    ['onstart-material-creation-in-loop', 'onstart-repeated-material-clone'],
  );
});

test('P0-2: 空间切块合并降低 Draw Call、翻转负缩放绕序、保留动画节点与图片字节并通过守恒校验', async () => {
  const { glb, pngSha256 } = buildSpatialChunkFixtureGlb();
  assert.equal(validateSpatialChunkSize(undefined), 20);
  assert.throws(() => validateSpatialChunkSize(0), /chunk-size/);

  const plan = analyzeEnvironmentSpatialChunkPlan(glb, { chunkSizeMeters: 10 });
  assert.equal(plan.available, true);
  assert.equal(plan.totalPrimitives, 5);
  assert.equal(plan.staticEligiblePrimitives, 4);
  assert.equal(plan.preservedNonStaticPrimitives, 1);
  assert.equal(plan.spatialCellCount, 2);
  assert.equal(plan.mergedBucketCount, 2);
  assert.equal(plan.estimatedDrawCallBefore, 5);
  assert.equal(plan.estimatedDrawCallAfter, 3);
  assert.equal(plan.estimatedDrawCallReduction, 2);
  assert.equal(plan.recommended, true);

  const optimized = optimizeEnvironmentSpatialChunks(glb, { chunkSizeMeters: 10 });
  assert.equal(optimized.status, 'PASS');
  assert.equal(optimized.improved, true);
  verifySpatialChunkOutput(glb, optimized.bytes);

  // 检查镜像三角形索引绕序已翻转为 (i0, i2, i1)
  const jsonLen = optimized.bytes.readUInt32LE(12);
  const outJson = JSON.parse(optimized.bytes.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  const bin = optimized.bytes.subarray(binStart);
  assert.equal(outJson.animations.length, 1);
  assert.equal(outJson.images.length, 1);
  const imgView = outJson.bufferViews[outJson.images[0].bufferView];
  assert.equal(sha256(bin.subarray(imgView.byteOffset, imgView.byteOffset + imgView.byteLength)), pngSha256);

  // 找到靠近原点合并了 3 个静态节点的块，验证第 3 个三角形绕序反转
  const nearChunk = outJson.meshes.find((mesh) => mesh.name.startsWith('__env_chunk_0_0_0_'));
  assert.ok(nearChunk);
  const idxAcc = outJson.accessors[nearChunk.primitives[0].indices];
  const idxView = outJson.bufferViews[idxAcc.bufferView];
  const idxSlice = bin.subarray(idxView.byteOffset, idxView.byteOffset + idxView.byteLength);
  const idxArr = new Uint16Array(idxSlice.buffer, idxSlice.byteOffset, idxSlice.byteLength / 2);
  assert.deepEqual([...idxArr.subarray(0, 3)], [0, 1, 2]);
  assert.deepEqual([...idxArr.subarray(3, 6)], [3, 4, 5]);
  assert.deepEqual([...idxArr.subarray(6, 9)], [6, 8, 7], '负缩放三角形必须反转绕序');

  // 诊断规划集成校验
  const fullPlan = analyzeGlbOptimizationPlan(glb);
  assert.equal(fullPlan.spatialChunkRecommendation.available, true);
  assert.equal(fullPlan.spatialChunkRecommendation.recommended, true);

  // CLI 端到端校验
  const dir = await mkdtemp(path.join(tmpdir(), 'p0-spatial-chunk-'));
  try {
    const inputPath = path.join(dir, 'env.glb');
    const outputPath = path.join(dir, 'env.chunked.glb');
    await writeFile(inputPath, glb);
    const opts = parseOptions([inputPath, outputPath, '--mode', 'env-spatial-chunk', '--chunk-size', '10']);
    assert.equal(opts.chunkSizeMeters, 10);
    const report = await optimizeEnvironment(opts);
    assert.equal(report.status, 'PASS');
    assert.equal(report.spatialChunk.estimatedDrawCallReduction, 2);
    const writtenReport = JSON.parse(await readFile(opts.reportPath, 'utf8'));
    assert.equal(writtenReport.mode, 'env-spatial-chunk');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('P0-3: 性能档位预设、URL 解析、T0 推荐与 runtime-config 兼容契约', () => {
  assert.equal(isLargeScenePerformanceProfileId('fidelity'), true);
  assert.equal(isLargeScenePerformanceProfileId('balanced'), true);
  assert.equal(isLargeScenePerformanceProfileId('performance'), true);
  assert.equal(isLargeScenePerformanceProfileId('ultra'), false);
  assert.equal(resolveLargeScenePerformancePreset('fidelity').opaqueCanvas, false);
  assert.equal(resolveLargeScenePerformancePreset('performance').maxRenderPixelRatio, 1);
  assert.equal(readRequestedPerformanceProfile('?perfProfile=performance'), 'performance');
  assert.equal(readRequestedPerformanceProfile('?perfProfile=invalid'), null);
  assert.equal(recommendPerformanceProfileForGpu({ status: 'measured', tier: 'T0' }), 'performance');
  assert.equal(recommendPerformanceProfileForGpu({ status: 'measured', tier: 'T2' }), null);
  assert.equal(recommendPerformanceProfileForGpu({ status: 'unavailable', tier: 'T0' }), null);

  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { baseURI: 'https://example.local/viewer/' },
  });
  try {
    const baseConfig = (viewerExtra = {}) => ({
      version: 1,
      page: { title: 't', loadingText: 'l', backgroundColor: '#111111' },
      paths: { scene: './scene.json', assetManifest: './manifest.json', assetBase: './assets/' },
      viewer: { showGrid: false, allowCameraControl: true, showStatusOverlay: false, ...viewerExtra },
      mqtt: {
        enabled: false,
        ip: '',
        address: '',
        topic: '',
        subscriptions: [],
        simulatorEnabled: false,
        simulatorAssetCode: '',
        simulatorScenario: 'cycle',
        simulatorIntervalMs: 500,
      },
    });
    const legacy = parsePlayerRuntimeConfig(baseConfig());
    assert.equal(Object.hasOwn(legacy.viewer, 'performanceProfile'), false);
    const configured = parsePlayerRuntimeConfig(baseConfig({ performanceProfile: 'performance' }));
    assert.equal(configured.viewer.performanceProfile, 'performance');
    assert.throws(() => parsePlayerRuntimeConfig(baseConfig({ performanceProfile: 'bad' })), /performanceProfile/);
  } finally {
    if (prevDocument) Object.defineProperty(globalThis, 'document', prevDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('P0-3: EnvironmentSelectionOctreeController 仅索引静态网格，动态网格进入 dynamicContent 且不改动 doNotSyncBoundingInfo', async () => {
  const { scene, dispose } = createNullScene();
  try {
    const staticMeshes = [];
    for (let i = 0; i < 8; i += 1) {
      const box = MeshBuilder.CreateBox(`static_${i}`, { size: 1 }, scene);
      box.position.set(i * 4, 0, 0);
      box.computeWorldMatrix(true);
      staticMeshes.push(box);
    }
    const dynamicMesh = MeshBuilder.CreateBox('dynamic_existing', { size: 1 }, scene);
    dynamicMesh.position.set(0, 5, 0);
    const originalProvider = scene.getActiveMeshCandidates;

    const controller = new EnvironmentSelectionOctreeController(scene, { minStaticMeshCount: 4 });
    const activated = await controller.activate(staticMeshes);
    assert.equal(activated, true);
    assert.equal(controller.getMetrics().active, true);
    assert.equal(controller.getMetrics().staticMeshCount, 8);
    assert.equal(controller.getMetrics().dynamicMeshCount, 1);
    for (const mesh of staticMeshes) {
      assert.equal(mesh.doNotSyncBoundingInfo, false, '严禁修改静态阴影候选的 doNotSyncBoundingInfo');
    }

    const lateDynamic = new Mesh('dynamic_late', scene);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(controller.getMetrics().dynamicMeshCount, 2);
    lateDynamic.dispose();
    assert.equal(controller.getMetrics().dynamicMeshCount, 1);

    controller.disable();
    assert.equal(controller.getMetrics().active, false);
    assert.equal(scene.getActiveMeshCandidates, originalProvider);
    controller.dispose();
    new TransformNode('cleanup', scene).dispose();
  } finally {
    dispose();
  }
});
