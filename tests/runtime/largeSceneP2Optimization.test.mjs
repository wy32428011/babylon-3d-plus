import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js';
import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';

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

let readRequestedWebGpuOptions;
let readRequestedWebGpuSnapshotMode;
let resolveViewportBackend;
let WebGpuSnapshotRenderingController;
let ClusteredLightingController;
let HybridGpuPickingController;
let StaticGeometryDataTextureBatch;
let SceneFrameGraphController;
try {
  ({
    readRequestedWebGpuOptions,
    readRequestedWebGpuSnapshotMode,
    resolveViewportBackend,
  } = await import('../../src/runtime/babylon/viewportBackend.ts'));
  ({ WebGpuSnapshotRenderingController } = await import('../../src/runtime/babylon/WebGpuSnapshotRenderingController.ts'));
  ({ ClusteredLightingController } = await import('../../src/runtime/babylon/ClusteredLightingController.ts'));
  ({ HybridGpuPickingController } = await import('../../src/runtime/babylon/HybridGpuPickingController.ts'));
  ({ StaticGeometryDataTextureBatch } = await import('../../src/runtime/babylon/StaticGeometryDataTextureBatch.ts'));
  ({ SceneFrameGraphController } = await import('../../src/runtime/babylon/SceneFrameGraphController.ts'));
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

function createBaseDocument({ shadowsEnabled = false, bakedGi = false } = {}) {
  return {
    entityIds: [],
    entities: {},
    sceneSettings: {
      lighting: {
        shadows: { enabled: shadowsEnabled },
        bake: { enabled: bakedGi },
        result: bakedGi ? { version: 1 } : null,
      },
      modelEntrance: { enabled: false },
    },
  };
}

test('P2-1: viewportBackend 默认保持严格拦截，显式实验覆写可在无烘焙 GI 时放行 WebGPU 并输出报告', () => {
  const shadowDoc = createBaseDocument({ shadowsEnabled: true, bakedGi: false });
  const defaultDecision = resolveViewportBackend(shadowDoc, 'webgpu');
  assert.equal(defaultDecision.backend, 'webgl');
  assert.ok(defaultDecision.reasons.some((reason) => reason.includes('混合阴影缓存')));
  assert.equal(defaultDecision.compatibilityReport?.snapshotRenderingEligible, false);

  const overrideDecision = resolveViewportBackend(shadowDoc, 'webgpu', { allowNativeShadows: true });
  assert.equal(overrideDecision.backend, 'webgpu');
  assert.equal(overrideDecision.reasons.length, 0);
  assert.equal(overrideDecision.compatibilityReport?.snapshotRenderingEligible, true);
  assert.equal(overrideDecision.compatibilityReport?.experimentalOverrides.length, 1);

  const bakedDoc = createBaseDocument({ shadowsEnabled: true, bakedGi: true });
  const bakedDecision = resolveViewportBackend(bakedDoc, 'webgpu', { allowNativeShadows: true });
  assert.equal(bakedDecision.backend, 'webgl');
  assert.ok(bakedDecision.reasons.some((reason) => reason.includes('烘焙光照')));

  assert.equal(readRequestedWebGpuSnapshotMode(''), 'off');
  assert.equal(readRequestedWebGpuSnapshotMode('?snapshotRendering=standard'), 'standard');
  assert.equal(readRequestedWebGpuSnapshotMode('?snapshotRendering=fast'), 'fast');
  assert.equal(readRequestedWebGpuSnapshotMode('?snapshotRendering=invalid'), 'off');
  assert.deepEqual(readRequestedWebGpuOptions('?webgpuAllowShadows=1'), {
    allowNativeShadows: true,
    allowStaticChartMarkers: false,
  });
});

test('P2-1: WebGpuSnapshotRenderingController 在 WebGL 安全降级，在 WebGPU 合并同帧重置并在 dispose 还原', () => {
  const { engine, scene, dispose } = createNullScene();
  try {
    const controller = new WebGpuSnapshotRenderingController(scene);
    assert.equal(controller.setMode('standard'), false);
    assert.equal(controller.getMetrics().active, false);
    assert.equal(controller.getMetrics().supported, false);

    // 模拟 WebGPU 引擎能力
    let resetCalls = 0;
    let snapshotRendering = false;
    let snapshotRenderingMode = -1;
    Object.defineProperty(engine, 'isWebGPU', { configurable: true, get: () => true });
    Object.defineProperty(engine, 'snapshotRendering', {
      configurable: true,
      get: () => snapshotRendering,
      set: (value) => { snapshotRendering = Boolean(value); },
    });
    Object.defineProperty(engine, 'snapshotRenderingMode', {
      configurable: true,
      get: () => snapshotRenderingMode,
      set: (value) => { snapshotRenderingMode = value; },
    });
    engine.snapshotRenderingReset = () => { resetCalls += 1; };

    assert.equal(controller.setMode('standard'), true);
    assert.equal(snapshotRendering, true);
    assert.equal(snapshotRenderingMode, Constants.SNAPSHOTRENDERING_STANDARD);
    assert.equal(resetCalls, 1);

    assert.equal(controller.setMode('fast'), true);
    assert.equal(snapshotRenderingMode, Constants.SNAPSHOTRENDERING_FAST);
    assert.equal(resetCalls, 2);

    // 同帧连续结构变化合并为一次 reset
    const mesh = MeshBuilder.CreateBox('snapBox', { size: 1 }, scene);
    scene.onNewMeshAddedObservable.notifyObservers(mesh);
    scene.onMeshRemovedObservable.notifyObservers(mesh);
    assert.equal(resetCalls, 2);
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(resetCalls, 3);
    // 无新变化不再重复 reset
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(resetCalls, 3);

    controller.dispose();
    assert.equal(snapshotRendering, false);
    assert.equal(controller.getMetrics().active, false);
    // 卸载观察者后通知不再计数
    scene.onNewMeshAddedObservable.notifyObservers(mesh);
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(resetCalls, 3);
  } finally {
    dispose();
  }
});

test('P2-2: ClusteredLightingController 默认关闭、按门槛过滤主灯、NullEngine 降级安全且 dispose 全量归还灯光', async () => {
  const { scene, dispose } = createNullScene();
  try {
    const mainDir = new DirectionalLight('__SceneLightingMain', new Vector3(0, -1, 0), scene);
    mainDir.metadata = { sceneLightingOwned: true };
    const lights = [];
    for (let i = 0; i < 6; i += 1) {
      lights.push(new PointLight(`p${i}`, new Vector3(i, 2, 0), scene));
    }

    // 灯数不足 8 盏时不激活
    const underCtrl = new ClusteredLightingController(scene);
    assert.equal(await underCtrl.setEnabled(true), false);
    assert.equal(underCtrl.getMetrics().active, false);
    assert.equal(underCtrl.getMetrics().candidateLightCount, 6);
    underCtrl.dispose();

    // 补齐到 8 盏无阴影灯（6 Point + 2 Spot）
    lights.push(new SpotLight('s0', new Vector3(0, 4, 0), Vector3.Down(), Math.PI / 3, 2, scene));
    lights.push(new SpotLight('s1', new Vector3(3, 4, 0), Vector3.Down(), Math.PI / 3, 2, scene));
    const initialTotal = scene.lights.length;
    assert.equal(initialTotal, 9);

    // 真实 ClusteredLightContainer 在 NullEngine 上通常 isSupported === false，验证安全降级且零丢灯
    const realCtrl = new ClusteredLightingController(scene);
    const realActivated = await realCtrl.setEnabled(true);
    assert.equal(typeof realActivated, 'boolean');
    if (!realActivated) {
      assert.equal(scene.lights.length, initialTotal);
    }
    realCtrl.dispose();
    assert.equal(scene.lights.length, initialTotal);

    // 注入受控容器桩，验证移出 scene.lights 托管及 disable/dispose 100% 归还
    const managedByStub = new Set();
    let disposedStub = false;
    const stubCtrl = new ClusteredLightingController(scene, {
      createContainerOverride: async () => ({
        isSupported: true,
        horizontalTiles: 0,
        verticalTiles: 0,
        depthSlices: 0,
        addLight: (light) => {
          managedByStub.add(light);
          scene.removeLight(light);
        },
        removeLight: (light) => {
          if (!managedByStub.delete(light)) return -1;
          scene.addLight(light);
          return 0;
        },
        dispose: () => { disposedStub = true; },
      }),
      isLightSupportedOverride: () => true,
    });
    assert.equal(await stubCtrl.setEnabled(true), true);
    assert.equal(stubCtrl.getMetrics().active, true);
    assert.equal(stubCtrl.getMetrics().clusteredLightCount, 8);
    assert.equal(managedByStub.has(mainDir), false);
    assert.equal(scene.lights.length, 1);

    stubCtrl.dispose();
    assert.equal(disposedStub, true);
    assert.equal(managedByStub.size, 0);
    assert.equal(scene.lights.length, initialTotal);
  } finally {
    dispose();
  }
});

test('P2-3: HybridGpuPickingController 仅调 pickAsync、保留 thinInstanceIndex=0、排除 DTX 并支持 CPU 回退', async () => {
  const { scene, dispose } = createNullScene();
  try {
    const sharedMat = new PBRMaterial('dtxMat', scene);
    const normalMesh = MeshBuilder.CreateBox('normal', { size: 1 }, scene);
    const boxA = MeshBuilder.CreateBox('dtxA', { size: 1 }, scene);
    const boxB = MeshBuilder.CreateBox('dtxB', { size: 1 }, scene);
    boxA.material = sharedMat;
    boxB.material = sharedMat;
    const dtxBatch = StaticGeometryDataTextureBatch.create(scene, [
      { entityId: 'ea', mesh: boxA },
      { entityId: 'eb', mesh: boxB },
    ]);
    assert.ok(dtxBatch);
    const dtxCarrier = dtxBatch.meshes[0];

    let capturedList = null;
    let mode = 'hit-zero';
    let pickAsyncCalls = 0;
    const controller = new HybridGpuPickingController(scene, {
      minMeshThreshold: 1,
      assumeSupported: true,
      createPickerOverride: async () => ({
        pickingInProgress: false,
        setPickingList: (list) => { capturedList = list; },
        clearPickingList: () => { capturedList = null; },
        pickAsync: async () => {
          pickAsyncCalls += 1;
          if (mode === 'hit-zero') return { mesh: normalMesh, thinInstanceIndex: 0 };
          if (mode === 'miss') return null;
          throw new Error('gpu failure');
        },
        multiPickAsync: () => {
          assert.fail('严禁调用 Babylon 9.12 有缺陷的 multiPickAsync');
        },
        dispose: () => {},
      }),
    });

    // 默认关闭走 CPU
    const disabledRes = await controller.pickAsync(10, 20, {
      collectPickableMeshes: () => [normalMesh, dtxCarrier],
      resolveHit: () => 'gpu-entity',
      fallbackCpuPick: () => 'cpu-entity',
    });
    assert.deepEqual(disabledRes, { source: 'cpu', result: 'cpu-entity' });
    assert.equal(pickAsyncCalls, 0);

    // 子校验 A：无 DTX 时走 GPU 单点 pickAsync，并严格保留合法 thinInstanceIndex = 0
    controller.setEnabled(true);
    let capturedThinIndex = -1;
    const hitRes = await controller.pickAsync(10, 20, {
      collectPickableMeshes: () => [normalMesh],
      resolveHit: (mesh, thinIndex) => {
        capturedThinIndex = thinIndex;
        return `${mesh.name}#${thinIndex}`;
      },
      fallbackCpuPick: () => 'cpu-entity',
    });
    assert.equal(capturedThinIndex, 0);
    assert.deepEqual(hitRes, { source: 'gpu', result: 'normal#0' });
    assert.equal(capturedList.includes(normalMesh), true);

    // 子校验 B：含 DTX 载体时必须排除出 GPU picking list 并由 CPU 复核
    controller.invalidatePickingList();
    const dtxRes = await controller.pickAsync(10, 20, {
      collectPickableMeshes: () => [normalMesh, dtxCarrier],
      resolveHit: (mesh, thinIndex) => `${mesh.name}#${thinIndex}`,
      fallbackCpuPick: () => 'cpu-entity',
    });
    assert.equal(capturedList.includes(normalMesh), true);
    assert.equal(capturedList.includes(dtxCarrier), false);
    assert.deepEqual(dtxRes, { source: 'cpu', result: 'cpu-entity' });

    // GPU 未命中与异常自动回退 CPU
    mode = 'miss';
    const missRes = await controller.pickAsync(10, 20, {
      collectPickableMeshes: () => [normalMesh],
      resolveHit: () => 'gpu-entity',
      fallbackCpuPick: () => 'cpu-fallback',
    });
    assert.deepEqual(missRes, { source: 'cpu', result: 'cpu-fallback' });

    mode = 'error';
    const errRes = await controller.pickAsync(10, 20, {
      collectPickableMeshes: () => [normalMesh],
      resolveHit: () => 'gpu-entity',
      fallbackCpuPick: () => 'cpu-after-error',
    });
    assert.deepEqual(errRes, { source: 'cpu', result: 'cpu-after-error' });

    controller.dispose();
    dtxBatch.dispose();
  } finally {
    dispose();
  }
});

test('P2-4: SceneFrameGraphController 校验兼容门禁、NullEngine 容错降级并可动态构建与卸载 FrameGraph', async () => {
  const { engine, scene, dispose } = createNullScene();
  try {
    const controller = new SceneFrameGraphController(scene);
    // 无相机阻断
    const noCam = controller.evaluateCompatibility();
    assert.equal(noCam.compatible, false);
    assert.ok(noCam.reasons.some((r) => r.includes('activeCamera')));

    const camera = new FreeCamera('fgCam', new Vector3(0, 5, -10), scene);
    scene.activeCamera = camera;

    // 模拟传统 effectLayer 阻断
    scene.effectLayers = [{}];
    const blocked = controller.evaluateCompatibility();
    assert.equal(blocked.compatible, false);
    assert.ok(blocked.reasons.some((r) => r.includes('effectLayers')));
    const refused = await controller.activate({ waitForReadiness: false });
    assert.equal(refused.active, false);
    assert.equal(scene.frameGraph, null);

    // 清除阻断后，原生 NullEngine 缺少 WebGL context，构建失败必须安全降级且不残留 scene.frameGraph
    scene.effectLayers = [];
    const ok = controller.evaluateCompatibility();
    assert.equal(ok.compatible, true);
    const degraded = await controller.activate({ waitForReadiness: false });
    assert.equal(degraded.active, false);
    assert.equal(scene.frameGraph, null);
    assert.ok(degraded.reasons.some((r) => r.includes('FrameGraph 构建失败')));

    // 在测试引擎上提供最小公开 buildTextureLayout 桩，验证真实 FrameGraph 动态构建、挂载与卸载
    engine.buildTextureLayout = (textureStatus) => textureStatus.map((_, index) => index);
    const activated = await controller.activate({ waitForReadiness: false });
    assert.equal(activated.active, true, `FrameGraph activate failed: ${JSON.stringify(activated.reasons)}`);
    assert.ok(scene.frameGraph);
    assert.equal(controller.getMetrics().taskCount, 2);

    controller.disable();
    assert.equal(scene.frameGraph, null);
    assert.equal(controller.getMetrics().active, false);
    controller.dispose();
  } finally {
    dispose();
  }
});
