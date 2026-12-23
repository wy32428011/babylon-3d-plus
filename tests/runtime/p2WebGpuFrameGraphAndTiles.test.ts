import assert from 'node:assert/strict';
import test from 'node:test';

import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';

import { ClusteredLightingController } from '../../src/runtime/babylon/ClusteredLightingController.ts';
import { SceneFrameGraphController } from '../../src/runtime/babylon/SceneFrameGraphController.ts';
import {
  ExternalTileset3DController,
  type Tileset3DJson,
} from '../../src/runtime/babylon/streaming/ExternalTileset3DController.ts';
import {
  readRequestedWebGpuOptions,
  resolveViewportBackend,
} from '../../src/runtime/babylon/viewportBackend.ts';
import { WebGpuSnapshotRenderingController } from '../../src/runtime/babylon/WebGpuSnapshotRenderingController.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';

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

function createDoc(overrides?: {
  shadowsEnabled?: boolean;
  bakedGi?: boolean;
  entities?: Record<string, unknown>;
}): SceneDocument {
  const entities = overrides?.entities ?? {};
  return {
    entityIds: Object.keys(entities),
    entities,
    sceneSettings: {
      lighting: {
        shadows: { enabled: overrides?.shadowsEnabled ?? false },
        bake: { enabled: overrides?.bakedGi ?? false },
        result: overrides?.bakedGi ? { version: 1 } : null,
      },
      modelEntrance: { enabled: false },
    },
  } as unknown as SceneDocument;
}

function makeMockWebGpuEngine(engine: NullEngine) {
  let resetCalls = 0;
  let snapshotRendering = false;
  let snapshotRenderingMode = -1;
  Object.defineProperty(engine, 'isWebGPU', { configurable: true, get: () => true });
  Object.defineProperty(engine, 'snapshotRendering', {
    configurable: true,
    get: () => snapshotRendering,
    set: (value: boolean) => { snapshotRendering = Boolean(value); },
  });
  Object.defineProperty(engine, 'snapshotRenderingMode', {
    configurable: true,
    get: () => snapshotRenderingMode,
    set: (value: number) => { snapshotRenderingMode = value; },
  });
  (engine as unknown as { snapshotRenderingReset: () => void }).snapshotRenderingReset = () => {
    resetCalls += 1;
  };
  return {
    get resetCalls() { return resetCalls; },
    get snapshotRendering() { return snapshotRendering; },
    get snapshotRenderingMode() { return snapshotRenderingMode; },
  };
}

test('P2-4A: SceneFrameGraphController 精准放行受管 SelectionOutlineLayer，拦截 Glow/Highlight/未知层并完整维护恢复 cameraToUseForPointers', async () => {
  const { engine, scene, dispose } = createNullScene();
  try {
    const cam1 = new FreeCamera('cam1', new Vector3(0, 5, -10), scene);
    const cam2 = new FreeCamera('cam2', new Vector3(5, 5, -10), scene);
    const originalPointerCam = new FreeCamera('origPtrCam', new Vector3(1, 2, -3), scene);
    scene.activeCamera = cam1;
    scene.cameraToUseForPointers = originalPointerCam;

    const controller = new SceneFrameGraphController(scene);

    // 1. 仅挂载项目内置 SelectionOutlineLayer（无选中高亮）不再被一刀切拦截
    const trackedSelection = new Set<unknown>();
    const managedSelectionLayer = {
      name: 'EditorModelSelectionHighlightLayer',
      getClassName: () => 'SelectionOutlineLayer',
      getTrackedSelectionMeshes: () => trackedSelection,
      shouldRender: () => trackedSelection.size > 0,
    };
    (scene as unknown as { effectLayers: unknown[] }).effectLayers = [managedSelectionLayer];

    const compatIdle = controller.evaluateCompatibility();
    assert.equal(compatIdle.compatible, true);
    assert.equal(compatIdle.managedSelectionOutlineCount, 1);
    assert.equal(compatIdle.selectionOutlineActive, false);
    assert.equal(compatIdle.selectionOutlineCompatibilityMode, 'managed-passthrough');
    assert.deepEqual(compatIdle.blockingEffectLayerNames, []);

    // 显式关闭兼容开关时恢复严格拦截
    const compatStrict = controller.evaluateCompatibility({
      allowSelectionOutlineCompatibility: false,
    });
    assert.equal(compatStrict.compatible, false);
    assert.equal(compatStrict.selectionOutlineCompatibilityMode, 'blocked');
    assert.ok(compatStrict.reasons.some((r) => r.includes('effectLayers')));

    // 存在活跃选中时默认托管放行，但 allowWhenSelectionActive=false 时保守拦截
    trackedSelection.add({ name: 'selectedBox' });
    const compatActiveDefault = controller.evaluateCompatibility();
    assert.equal(compatActiveDefault.compatible, true);
    assert.equal(compatActiveDefault.selectionOutlineActive, true);
    const compatActiveBlocked = controller.evaluateCompatibility({
      allowWhenSelectionActive: false,
    });
    assert.equal(compatActiveBlocked.compatible, false);

    // 2. 叠加真正的阻断型特效层（GlowLayer / HighlightLayer / 未知自定义层）必须精准拦截
    (scene as unknown as { effectLayers: unknown[] }).effectLayers = [
      managedSelectionLayer,
      { name: 'sceneGlow', getClassName: () => 'GlowLayer' },
      { name: 'alarmHighlight', getClassName: () => 'HighlightLayer' },
    ];
    const blocked = controller.evaluateCompatibility();
    assert.equal(blocked.compatible, false);
    assert.ok(blocked.blockingEffectLayerNames?.some((n) => n.includes('GlowLayer')));
    assert.ok(blocked.blockingEffectLayerNames?.some((n) => n.includes('HighlightLayer')));

    // 3. 回到仅受管 SelectionOutlineLayer，提供最小 buildTextureLayout 桩激活 FrameGraph，校验 cameraToUseForPointers 绑定与完整恢复
    (scene as unknown as { effectLayers: unknown[] }).effectLayers = [managedSelectionLayer];
    (engine as unknown as { buildTextureLayout: (s: unknown[]) => number[] }).buildTextureLayout =
      (textureStatus) => textureStatus.map((_, index) => index);

    const activated = await controller.activate({ waitForReadiness: false });
    assert.equal(activated.active, true);
    assert.ok(scene.frameGraph);
    assert.equal(scene.cameraToUseForPointers, cam1);
    assert.equal(controller.getMetrics().selectionOutlineManaged, true);
    assert.equal(controller.getMetrics().pointerCameraBound, true);
    assert.equal(controller.getMetrics().taskCount, 2);

    // 切换活动相机时自动同步 pointer camera
    scene.activeCamera = cam2;
    assert.equal(scene.cameraToUseForPointers, cam2);

    // 停用并销毁后完整恢复 scene.frameGraph=null 与原 cameraToUseForPointers
    controller.disable();
    assert.equal(scene.frameGraph, null);
    assert.equal(scene.cameraToUseForPointers, originalPointerCam);
    assert.equal(controller.getMetrics().active, false);
    assert.equal(controller.getMetrics().selectionOutlineManaged, false);
    assert.equal(controller.getMetrics().pointerCameraBound, false);

    controller.dispose();
  } finally {
    dispose();
  }
});

test('P2-4B: viewportBackend 展示模式精细化评估放行静态标准阴影与受管选区，仍对未知外置脚本与未适配特效回退 WebGL2', () => {
  // 默认仍是严格 WebGL2
  const shadowDoc = createDoc({ shadowsEnabled: true, bakedGi: false });
  assert.equal(resolveViewportBackend(shadowDoc, 'webgl').backend, 'webgl');
  const strictWebGpu = resolveViewportBackend(shadowDoc, 'webgpu');
  assert.equal(strictWebGpu.backend, 'webgl');
  assert.equal(strictWebGpu.compatibilityReport?.showcaseModeEligible, true);
  assert.equal(strictWebGpu.compatibilityReport?.managedSelectionOutlineAllowed, false);

  // 显式开启 webgpuViewerShowcaseMode 放行纯静态展示场景的原生标准阴影与受管 SelectionOutlineLayer
  const showcaseDecision = resolveViewportBackend(shadowDoc, 'webgpu', {
    webgpuViewerShowcaseMode: true,
  });
  assert.equal(showcaseDecision.backend, 'webgpu');
  assert.equal(showcaseDecision.reasons.length, 0);
  assert.equal(showcaseDecision.compatibilityReport?.managedSelectionOutlineAllowed, true);
  assert.equal(showcaseDecision.compatibilityReport?.snapshotRenderingEligible, true);
  assert.ok(
    showcaseDecision.compatibilityReport?.experimentalOverrides.some((m) => m.includes('SelectionOutlineLayer')),
  );

  // 含未知外置脚本模型的场景即使开启 showcase 模式也必须安全回退 WebGL2
  const scriptDoc = createDoc({
    shadowsEnabled: true,
    entities: {
      e1: {
        components: {
          modelAsset: {
            sourcePath: 'models/robot.glb',
            sourceUrl: 'models/robot.glb',
            scriptAssets: [{ path: 'scripts/robot.ts' }],
          },
        },
      },
    },
  });
  const scriptDecision = resolveViewportBackend(scriptDoc, 'webgpu', {
    webgpuViewerShowcaseMode: true,
  });
  assert.equal(scriptDecision.backend, 'webgl');
  assert.equal(scriptDecision.compatibilityReport?.hasScriptModels, true);
  assert.equal(scriptDecision.compatibilityReport?.showcaseModeEligible, false);

  // 含未适配特效（POI）同样安全回退 WebGL2
  const poiDoc = createDoc({
    entities: {
      e2: {
        components: { poiEffect: { enabled: true } },
      },
    },
  });
  const poiDecision = resolveViewportBackend(poiDoc, 'webgpu', {
    webgpuViewerShowcaseMode: true,
  });
  assert.equal(poiDecision.backend, 'webgl');
  assert.equal(poiDecision.compatibilityReport?.hasUnsupportedEffects, true);

  // URL 解析：保持旧参数完全兼容，新参数按需出现
  assert.deepEqual(readRequestedWebGpuOptions('?webgpuAllowShadows=1'), {
    allowNativeShadows: true,
    allowStaticChartMarkers: false,
  });
  assert.deepEqual(readRequestedWebGpuOptions('?webgpuViewerShowcaseMode=1'), {
    allowNativeShadows: false,
    allowStaticChartMarkers: false,
    webgpuViewerShowcaseMode: true,
  });
});

test('P2-4C: WebGpuSnapshotRenderingController 集成 SnapshotRenderingHelper 局部更新、executeWhenReady 与 WebGL2 安全降级', async () => {
  const { engine, scene, dispose } = createNullScene();
  try {
    const box = MeshBuilder.CreateBox('dynBox', { size: 1 }, scene);

    // 1. WebGL2 / NullEngine 下零副作用安全降级
    const webglCtrl = new WebGpuSnapshotRenderingController(scene);
    assert.equal(await webglCtrl.enableWhenReady('fast'), false);
    assert.deepEqual(webglCtrl.notifyDynamicMeshesChanged(box), {
      updatedCount: 0,
      triggeredFullReset: false,
      usedHelper: false,
    });
    webglCtrl.dispose();

    // 2. 模拟 WebGPU 引擎 + 受控 SnapshotRenderingHelper 桩 + 延迟 executeWhenReady
    const gpu = makeMockWebGpuEngine(engine);
    let readyCallback: (() => void) | null = null;
    (scene as unknown as { executeWhenReady: (cb: () => void) => void }).executeWhenReady = (cb) => {
      readyCallback = cb;
    };

    const helperUpdatedBatches: unknown[][] = [];
    let fixMeshesCalls = 0;
    let helperDisposed = false;
    const ctrl = new WebGpuSnapshotRenderingController(scene, {
      createHelperOverride: () => ({
        isReady: true,
        fixMeshes: () => { fixMeshesCalls += 1; },
        updateMesh: (mesh) => {
          helperUpdatedBatches.push(Array.isArray(mesh) ? [...mesh] : [mesh]);
        },
        dispose: () => { helperDisposed = true; },
      }),
    });

    const enablePromise = ctrl.enableWhenReady('fast');
    assert.equal(ctrl.getMetrics().pendingReadyActivation, true);
    assert.equal(gpu.snapshotRendering, false);

    // 触发 executeWhenReady 回调后才正式开启录制
    assert.ok(readyCallback);
    readyCallback!();
    assert.equal(await enablePromise, true);
    assert.equal(gpu.snapshotRendering, true);
    assert.equal(gpu.snapshotRenderingMode, Constants.SNAPSHOTRENDERING_FAST);
    assert.equal(fixMeshesCalls, 1);
    assert.equal(gpu.resetCalls, 1);
    assert.equal(ctrl.getMetrics().helperAttached, true);

    // 动态物体非结构变化（如位姿移动）走 SnapshotRenderingHelper.updateMesh，不触发整场 reset
    box.position.set(3, 1, 2);
    const localResult = ctrl.notifyDynamicMeshesChanged([box]);
    assert.deepEqual(localResult, {
      updatedCount: 1,
      triggeredFullReset: false,
      usedHelper: true,
    });
    assert.equal(helperUpdatedBatches.length, 1);
    assert.equal(helperUpdatedBatches[0][0], box);
    assert.equal(gpu.resetCalls, 1);
    assert.equal(ctrl.getMetrics().dynamicMeshUpdateCount, 1);

    // 结构性变更（如显隐开关）才合并触发一次全量 reset
    const structResult = ctrl.notifyDynamicMeshesChanged(box, { structural: true });
    assert.equal(structResult.triggeredFullReset, true);
    assert.equal(gpu.resetCalls, 1);
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(gpu.resetCalls, 2);
    assert.equal(ctrl.getMetrics().dynamicMeshStructuralResetCount, 1);

    // Standard 模式下 notifyDynamicMeshesChanged 不触发全量 reset 且卸载 Fast helper
    assert.equal(ctrl.setMode('standard'), true);
    assert.equal(helperDisposed, true);
    const beforeStdReset = gpu.resetCalls;
    const stdResult = ctrl.notifyDynamicMeshesChanged(box);
    assert.deepEqual(stdResult, {
      updatedCount: 1,
      triggeredFullReset: false,
      usedHelper: false,
    });
    assert.equal(gpu.resetCalls, beforeStdReset);

    ctrl.dispose();
    assert.equal(gpu.snapshotRendering, false);
  } finally {
    dispose();
  }
});

test('P2-5A: ClusteredLightingController 修复 9.12 #19217 禁用灯占槽、强制 range 收敛守卫并支持动态阈值', async () => {
  const { scene, dispose } = createNullScene();
  try {
    const lights: (PointLight | SpotLight)[] = [];
    for (let i = 0; i < 6; i += 1) {
      const p = new PointLight(`workstation_${i}`, new Vector3(i * 4, 3, 0), scene);
      // 保留前 3 盏默认无限 range (Number.MAX_VALUE)，其余 3 盏设置合理 range=20m
      if (i >= 3) p.range = 20;
      lights.push(p);
    }
    const spotOverRange = new SpotLight('spot_over', new Vector3(0, 6, 0), Vector3.Down(), Math.PI / 3, 2, scene);
    spotOverRange.range = 5000; // 超过安全阈值 1000m，须自动收敛
    lights.push(spotOverRange);

    const managedByStub = new Set<unknown>();
    const addLog: string[] = [];
    const removeLog: string[] = [];
    const ctrl = new ClusteredLightingController(scene, {
      fallbackMaxLightRange: 48,
      maxAllowedLightRange: 1000,
      createContainerOverride: async () => ({
        isSupported: true,
        horizontalTiles: 0,
        verticalTiles: 0,
        depthSlices: 0,
        maxRange: 16383,
        addLight: (light) => {
          managedByStub.add(light);
          addLog.push(light.name);
          scene.removeLight(light);
        },
        removeLight: (light) => {
          if (!managedByStub.delete(light)) return -1;
          removeLog.push(light.name);
          scene.addLight(light);
          return 0;
        },
        dispose: () => {},
      }),
      isLightSupportedOverride: () => true,
    });

    // 默认门槛 8 盏：当前 7 盏不激活；调用 setMinLightCountThreshold(4) 灵活适配夜间工位场景
    assert.equal(await ctrl.setEnabled(true), false);
    assert.equal(ctrl.setMinLightCountThreshold(4), 4);
    assert.equal(ctrl.getMetrics().minLightThreshold, 4);

    assert.equal(await ctrl.sync(), true);
    assert.equal(ctrl.getMetrics().active, true);
    assert.equal(ctrl.getMetrics().clusteredLightCount, 7);

    // 校验 range 守卫：3 盏 Number.MAX_VALUE + 1 盏 5000m 全部自动收敛至 48m，原 20m 保持不变
    assert.equal(ctrl.getMetrics().clampedLightRangesCount, 4);
    assert.equal(lights[0].range, 48);
    assert.equal(lights[1].range, 48);
    assert.equal(lights[2].range, 48);
    assert.equal(spotOverRange.range, 48);
    assert.equal(lights[3].range, 20);
    assert.equal(lights[4].range, 20);

    // 校验 #19217 禁用灯修复：禁用 lights[0] 与 lights[1]，sync() 必须立刻 removeLight 移出容器避免占槽
    lights[0].setEnabled(false);
    lights[1].setEnabled(false);
    assert.equal(await ctrl.sync(), true);
    assert.equal(managedByStub.has(lights[0]), false);
    assert.equal(managedByStub.has(lights[1]), false);
    assert.equal(ctrl.getMetrics().clusteredLightCount, 5);
    assert.equal(ctrl.getMetrics().disabledExcludedLightCount, 2);
    // 移出容器时原 Number.MAX_VALUE range 被无损还原
    assert.equal(lights[0].range, Number.MAX_VALUE);

    // 验证每帧 beforeRender 实时守卫：中途禁用 lights[2] 在下一帧渲染前自动移出容器，重新启用 lights[0] 自动加回容器
    lights[2].setEnabled(false);
    lights[0].setEnabled(true);
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(managedByStub.has(lights[2]), false);
    assert.equal(managedByStub.has(lights[0]), true);
    assert.equal(lights[0].range, 48);
    assert.equal(ctrl.getMetrics().clusteredLightCount, 5);

    // 重新启用全部灯并 sync，确认全员归队
    lights[1].setEnabled(true);
    lights[2].setEnabled(true);
    assert.equal(await ctrl.sync(), true);
    assert.equal(managedByStub.size, 7);
    assert.equal(ctrl.getMetrics().disabledExcludedLightCount, 0);

    // disable / dispose 后 100% 归还 scene.lights 且还原全部被收敛的原始 range
    ctrl.dispose();
    assert.equal(managedByStub.size, 0);
    assert.equal(scene.lights.length, 7);
    assert.equal(lights[0].range, Number.MAX_VALUE);
    assert.equal(spotOverRange.range, 5000);
    assert.equal(lights[3].range, 20);
    assert.ok(addLog.length >= 7);
    assert.ok(removeLog.length >= 7);
  } finally {
    dispose();
  }
});

test('P2-5B: ExternalTileset3DController 严守左手系隔离、支持 box/sphere/region、SSE+skipLevelOfDetail、AbortSignal 取消与 LRU+resourceTracker 零泄漏释放', async () => {
  const { scene, dispose } = createNullScene();
  try {
    // 红线陷阱：拦截任何试图改写 scene.useRightHandedSystem 的非法操作
    assert.equal(scene.useRightHandedSystem, false);
    const originalUseRightHanded = scene.useRightHandedSystem;
    let rightHandedWriteAttempted = false;
    Object.defineProperty(scene, 'useRightHandedSystem', {
      configurable: true,
      get: () => originalUseRightHanded,
      set: () => {
        rightHandedWriteAttempted = true;
        throw new Error('严禁全局修改 scene.useRightHandedSystem！');
      },
    });

    const camera = new FreeCamera('tilesCam', new Vector3(0, 5, -20), scene);
    camera.fov = Math.PI / 3;
    camera.minZ = 0.5;
    camera.maxZ = 5000;
    camera.setTarget(new Vector3(0, 0, 0));
    scene.activeCamera = camera;

    // 构造 3 层 REPLACE 瓦片树（root -> mid -> leafA/leafB）+ 1 个视锥外远端兄弟瓦片
    // 注意：源 tileset 采用标准 OGC 3D Tiles 右手 Z-up，单位米
    // Z-up (x, y, z) -> Babylon 左手 Y-up (x, z, y)
    const tileset: Tileset3DJson = {
      asset: { version: '1.1' },
      geometricError: 400,
      root: {
        boundingVolume: {
          // 中心 (0, 0, 0)，半轴 X=50, Y=50, Z=20
          box: [0, 0, 0, 50, 0, 0, 0, 50, 0, 0, 0, 20],
        },
        geometricError: 300,
        refine: 'REPLACE',
        content: { uri: 'root.glb' },
        children: [
          {
            boundingVolume: {
              sphere: [0, 0, 0, 20],
            },
            geometricError: 120,
            refine: 'REPLACE',
            content: { uri: 'mid_redundant.glb' },
            children: [
              {
                boundingVolume: {
                  box: [0, 0, 0, 6, 0, 0, 0, 6, 0, 0, 0, 6],
                },
                geometricError: 0,
                refine: 'REPLACE',
                content: { uri: 'leaf_detail.glb' },
              },
            ],
          },
          {
            // 位于相机后方 Z-up y=-400（即 Babylon z=-400，相机在 z=-20 看向 +z），必在视锥外
            boundingVolume: {
              sphere: [0, -400, 0, 10],
            },
            geometricError: 50,
            refine: 'REPLACE',
            content: { uri: 'behind_camera.glb' },
          },
        ],
      },
    };

    const requestedUris: string[] = [];
    const abortedUris: string[] = [];
    const pendingResolvers = new Map<string, () => void>();
    const sharedTexture = new RawTexture(
      new Uint8Array([255, 255, 255, 255]),
      1,
      1,
      Constants.TEXTUREFORMAT_RGBA,
      scene,
      false,
      false,
    );
    let sharedTextureDisposed = false;
    sharedTexture.onDisposeObservable.add(() => {
      sharedTextureDisposed = true;
    });
    let customDisposeCount = 0;

    const controller = new ExternalTileset3DController(scene, {
      maxScreenSpaceError: 16,
      skipLevelOfDetail: true,
      baseScreenSpaceError: 100,
      skipScreenSpaceErrorFactor: 4,
      skipLevels: 1,
      maxConcurrentRequests: 2,
      maxCacheBytes: 1500, // 故意设置紧凑显存上限以触发 LRU 精确淘汰
      sourceUpAxis: 'z-up',
      worldOffset: { x: 0, y: 0, z: 0 },
      loadTileContent: (ctx) => {
        requestedUris.push(ctx.uri);
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            abortedUris.push(ctx.uri);
            reject(new DOMException('aborted', 'AbortError'));
          };
          if (ctx.signal.aborted) {
            onAbort();
            return;
          }
          ctx.signal.addEventListener('abort', onAbort, { once: true });

          const finish = () => {
            ctx.signal.removeEventListener('abort', onAbort);
            const mesh = MeshBuilder.CreateBox(`mesh_${ctx.uri}`, { size: 1 }, ctx.scene);
            const mat = new PBRMaterial(`mat_${ctx.uri}`, ctx.scene);
            mesh.material = mat;
            mesh.parent = ctx.parentNode;
            resolve({
              meshes: [mesh],
              materials: [mat],
              textures: [sharedTexture],
              estimatedBytes: 1000,
              dispose: () => { customDisposeCount += 1; },
            });
          };
          pendingResolvers.set(ctx.uri, finish);
        });
      },
    });

    // 验证左手系隔离坐标变换：Z-up (10, 20, 3) -> 左手 Y-up (10, 3, 20)，且根矩阵行列式 = -1
    const mapped = controller.convertTilesPointToScenePoint({ x: 10, y: 20, z: 3 });
    assert.equal(mapped.x, 10);
    assert.equal(mapped.y, 3);
    assert.equal(mapped.z, 20);
    assert.ok(Math.abs(controller.getRootCoordinateTransformMatrix().determinant() + 1) < 1e-6);

    // 验证默认关闭时不启动任何下载
    controller.loadTilesetFromJson(tileset, 'https://tiles.example.test/campus/');
    const disabledStep = controller.update(camera, { width: 1280, height: 720 });
    assert.equal(disabledStep.visitedTiles, 0);
    assert.equal(requestedUris.length, 0);

    // 1. 相机骤然贴近原点（触发 skipLevelOfDetail 跳过 root & mid_redundant，直接加载 leaf_detail.glb！）
    controller.setEnabled(true);
    camera.position.set(0, 2, -12);
    camera.setTarget(new Vector3(0, 0, 0));
    camera.getViewMatrix(true);

    const jumpStep = controller.update(camera, { width: 1280, height: 720 });
    assert.ok(jumpStep.skippedIntermediateTiles >= 1);
    assert.ok(requestedUris.includes('leaf_detail.glb'));
    assert.equal(requestedUris.includes('mid_redundant.glb'), false, 'skipLevelOfDetail 应跳过中间冗余瓦片下载');
    assert.equal(requestedUris.includes('behind_camera.glb'), false, '视锥外瓦片必须被裁剪不下载');

    // 完成 leaf_detail.glb 下载并刷新一帧，应可见
    pendingResolvers.get('leaf_detail.glb')!();
    await Promise.resolve();
    await Promise.resolve();
    const afterLeaf = controller.update(camera, { width: 1280, height: 720 });
    assert.equal(afterLeaf.visibleTiles, 1);
    assert.equal(controller.getMetrics().cachedBytes, 1000);

    // 2. 拉远相机，使 root.glb 满足 SSE <= 16 直接成为目标层；随后在下载中突然转头取消下载（校验 AbortSignal！）
    camera.position.set(0, 100, -18000);
    camera.setTarget(new Vector3(0, 0, 0));
    camera.maxZ = 30000;
    camera.getViewMatrix(true);
    controller.update(camera, { width: 1280, height: 720 });
    assert.ok(requestedUris.includes('root.glb'));
    assert.equal(controller.getMetrics().activeDownloads, 1);

    // 立刻将相机转向完全反方向（看向 -Z），使 root.glb 出视锥 -> 立刻 AbortSignal 中止下载！
    camera.setTarget(new Vector3(0, 100, -25000));
    camera.getViewMatrix(true);
    const abortStep = controller.update(camera, { width: 1280, height: 720 });
    assert.equal(abortStep.abortedRequests, 1);
    assert.ok(abortedUris.includes('root.glb'));
    assert.equal(controller.getMetrics().abortedRequestCount, 1);
    await Promise.resolve();

    // 3. 再次看向原点，完成 root.glb 加载，此时缓存 2000B > maxCacheBytes(1500B)：
    //    leaf_detail.glb 已非活跃，必须被 LRU 淘汰并精确释放其独享资源，而共享纹理 sharedTexture 因 root.glb 仍在引用绝不被提前释放！
    camera.setTarget(new Vector3(0, 0, 0));
    camera.getViewMatrix(true);
    controller.update(camera, { width: 1280, height: 720 });
    pendingResolvers.get('root.glb')!();
    await Promise.resolve();
    await Promise.resolve();

    const evictStep = controller.update(camera, { width: 1280, height: 720 });
    assert.equal(evictStep.evictedTiles, 1);
    assert.equal(controller.getMetrics().cachedTileCount, 1);
    assert.equal(controller.getMetrics().cachedBytes, 1000);
    assert.equal(customDisposeCount, 1);
    // 共享纹理在还有 1 块瓦片引用时未被提前 dispose（释放所有权隔离！）
    assert.equal(sharedTextureDisposed, false);
    assert.equal(scene.textures.includes(sharedTexture), true);

    // 4. 验证 region 地理区域自动 RTC 降精度解析 + dispose 彻底释放全部资源（含共享纹理归零释放）
    const regionController = new ExternalTileset3DController(scene, {
      sourceUpAxis: 'z-up',
      autoComputeRtcCenter: true,
    });
    regionController.loadTilesetFromJson({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: {
          // 约 120°E, 30°N 周边约 100m 工业园区
          region: [2.094395, 0.523598, 2.094415, 0.523618, 0, 30],
        },
        geometricError: 0,
      },
    });
    const regionMetrics = regionController.getMetrics();
    assert.ok(Math.hypot(regionMetrics.rtcCenter.x, regionMetrics.rtcCenter.y, regionMetrics.rtcCenter.z) > 6_000_000);
    assert.equal(regionMetrics.sceneRightHandedUntouched, true);
    regionController.dispose();

    // dispose 主控制器后，共享纹理引用计数归零被精确释放
    controller.dispose();
    assert.equal(sharedTextureDisposed, true);
    assert.equal(scene.textures.includes(sharedTexture), false);
    assert.equal(controller.getRootNode().isDisposed(), true);
    assert.equal(rightHandedWriteAttempted, false, '3D Tiles 全程严禁修改 scene.useRightHandedSystem');
    assert.equal(scene.useRightHandedSystem, false);
  } finally {
    dispose();
  }
});

test('P2-5B: ExternalTileset3DController 支持 ADD 叠加细化、外部子 tileset.json 展开、Y-up 隔离变换与迟到孤儿自动释放', async () => {
  const { scene, dispose } = createNullScene();
  try {
    const camera = new FreeCamera('addCam', new Vector3(0, 4, -15), scene);
    camera.fov = Math.PI / 3;
    camera.setTarget(new Vector3(0, 0, 0));
    scene.activeCamera = camera;

    let orphanDisposed = false;
    let resolveOrphan: (() => void) | null = null;
    const loadedUris: string[] = [];

    const ctrl = new ExternalTileset3DController(scene, {
      sourceUpAxis: 'y-up',
      maxScreenSpaceError: 16,
      skipLevelOfDetail: false,
      fetchTilesetJson: async (url) => {
        if (url.endsWith('root-tileset.json')) {
          return {
            asset: { version: '1.1' },
            geometricError: 200,
            root: {
              boundingVolume: { box: [0, 0, 0, 20, 0, 0, 0, 20, 0, 0, 0, 20] },
              geometricError: 100,
              refine: 'ADD',
              content: { uri: 'base_add.glb' },
              children: [
                {
                  boundingVolume: { sphere: [0, 0, 0, 10] },
                  geometricError: 40,
                  refine: 'ADD',
                  content: { uri: 'sub/child-tileset.json' },
                },
              ],
            },
          };
        }
        return {
          asset: { version: '1.1' },
          geometricError: 10,
          root: {
            boundingVolume: { sphere: [0, 0, 0, 5] },
            geometricError: 0,
            content: { uri: 'sub_leaf.glb' },
          },
        };
      },
      loadTileContent: async (ctx) => {
        loadedUris.push(ctx.uri);
        if (ctx.uri === 'sub_leaf.glb') {
          await new Promise<void>((resolve) => {
            resolveOrphan = resolve;
          });
          return {
            estimatedBytes: 512,
            dispose: () => { orphanDisposed = true; },
          };
        }
        const mesh = MeshBuilder.CreateBox(`add_${ctx.uri}`, { size: 1 }, ctx.scene);
        mesh.parent = ctx.parentNode;
        return { meshes: [mesh], estimatedBytes: 512 };
      },
    });

    // 验证 Y-up 右手系 -> 左手系 Y-up: (3, 4, 5) -> (3, 4, -5)
    const pt = ctrl.convertTilesPointToScenePoint({ x: 3, y: 4, z: 5 });
    assert.deepEqual([pt.x, pt.y, pt.z], [3, 4, -5]);

    await ctrl.loadTilesetFromUrl('https://tiles.example.test/campus/root-tileset.json');
    ctrl.setEnabled(true);

    // 第 1 帧：ADD 模式同时触发 base_add.glb 与外部子 sub/child-tileset.json 加载
    ctrl.update(camera, { width: 1280, height: 720 });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // 第 2 帧：子 tileset 展开后应发现 sub_leaf.glb 并开始下载，同时 base_add.glb 保持可见
    const step2 = ctrl.update(camera, { width: 1280, height: 720 });
    assert.equal(step2.visibleTiles, 1);
    assert.ok(loadedUris.includes('base_add.glb'));
    assert.ok(loadedUris.includes('sub_leaf.glb'));
    assert.ok(resolveOrphan);

    // 在 sub_leaf.glb 完成前销毁控制器，随后让悬空 promise 迟到 resolve -> 必须自动调用 dispose 防泄漏！
    ctrl.dispose();
    resolveOrphan!();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(orphanDisposed, true);
    assert.equal(scene.useRightHandedSystem, false);
  } finally {
    dispose();
  }
});
