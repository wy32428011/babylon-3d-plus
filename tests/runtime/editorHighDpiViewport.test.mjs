import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ArcRotateCamera,
  Camera,
  FreeCamera,
  MeshBuilder,
  NullEngine,
  Scene,
  Vector3,
} from '@babylonjs/core';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

function assertClose(actual, expected, epsilon = 1e-9, message) {
  assert.ok(
    Math.abs(actual - expected) < epsilon,
    message ?? `期望 ${actual} 接近 ${expected}（误差 ${Math.abs(actual - expected)}）`,
  );
}

function createLightEntity(id = 'light-dpi-test') {
  return {
    id,
    name: '高分屏测试点光源',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 4, y: 3, z: -2 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      light: {
        lightKind: 'point',
        color: '#ffffff',
        intensity: 1,
        range: 20,
      },
    },
  };
}

function createRouteEntity(id = 'route-dpi-test') {
  return {
    id,
    name: '高分屏测试巡检路线',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      autoPatrol: {
        enabled: true,
        autoStart: false,
        pathType: 'linear',
        playbackMode: 'loop',
        waypoints: [
          {
            id: 'wp-1',
            travelDurationSeconds: 1,
            dwellSeconds: 0,
            arrivalActions: [],
            pose: {
              alpha: -Math.PI / 2,
              beta: Math.PI / 2,
              radius: 2,
              target: { x: 5, y: 2, z: 3 },
            },
          },
        ],
      },
    },
  };
}

test('编辑器高分屏 DPR 适配与交互/辅助视觉补偿回归测试', async (t) => {
  const server = await createP4SsrTestModules([
    '/src/runtime/babylon/createEngine.ts',
    '/src/runtime/babylon/AdaptiveResolutionController.ts',
    '/src/runtime/babylon/cameraControlStandard.ts',
    '/src/runtime/babylon/EditorAutoPatrolRuntime.ts',
    '/src/runtime/babylon/EditorLightMarkerRuntime.ts',
    '/src/runtime/babylon/sceneSelectionHighlight.ts',
  ]);

  try {
    const createEngineModule = await server.ssrLoadModule('/src/runtime/babylon/createEngine.ts');
    const adaptiveModule = await server.ssrLoadModule('/src/runtime/babylon/AdaptiveResolutionController.ts');
    const cameraModule = await server.ssrLoadModule('/src/runtime/babylon/cameraControlStandard.ts');
    const autoPatrolModule = await server.ssrLoadModule('/src/runtime/babylon/EditorAutoPatrolRuntime.ts');
    const lightMarkerModule = await server.ssrLoadModule('/src/runtime/babylon/EditorLightMarkerRuntime.ts');
    const highlightModule = await server.ssrLoadModule('/src/runtime/babylon/sceneSelectionHighlight.ts');

    const {
      MAX_EDITOR_RENDER_PIXEL_RATIO,
      MIN_EDITOR_RENDER_PIXEL_RATIO,
      resolveEditorViewportHardwareScalingLevel,
      subscribeDevicePixelRatioChange,
      syncEditorViewportRenderSize,
    } = createEngineModule;
    const { AdaptiveResolutionController } = adaptiveModule;
    const { applyDigitalTwinCameraControlStandard, syncDigitalTwinCameraPanScale } = cameraModule;
    const { EditorAutoPatrolRuntime } = autoPatrolModule;
    const { EditorLightMarkerRuntime } = lightMarkerModule;
    const {
      createSceneSelectionHighlightLayer,
      SCENE_SELECTION_GLOW_BLUR_PIXELS,
      setSceneSelectionHighlightGroups,
    } = highlightModule;

    await t.test('基础 DPR 缩放等级正确钳制在 [1, 2] 且非法输入安全回退到 1', () => {
      assert.equal(MIN_EDITOR_RENDER_PIXEL_RATIO, 1);
      assert.equal(MAX_EDITOR_RENDER_PIXEL_RATIO, 2);
      assert.equal(resolveEditorViewportHardwareScalingLevel(1), 1);
      assertClose(resolveEditorViewportHardwareScalingLevel(1.25), 0.8);
      assertClose(resolveEditorViewportHardwareScalingLevel(1.5), 2 / 3);
      assert.equal(resolveEditorViewportHardwareScalingLevel(2), 0.5);
      assert.equal(resolveEditorViewportHardwareScalingLevel(3), 0.5);
      assert.equal(resolveEditorViewportHardwareScalingLevel(0.5), 1);
      assert.equal(resolveEditorViewportHardwareScalingLevel(0), 1);
      assert.equal(resolveEditorViewportHardwareScalingLevel(-2), 1);
      assert.equal(resolveEditorViewportHardwareScalingLevel(Number.NaN), 1);
      assert.equal(resolveEditorViewportHardwareScalingLevel(undefined), 1);
      assertClose(resolveEditorViewportHardwareScalingLevel(2, 1.5), 2 / 3);
    });

    await t.test('主视口 DPR 同步与 AdaptiveResolutionController 协作不触发 yieldOwnership', () => {
      let currentLevel = 1;
      let resizeCalls = 0;
      const engine = {
        getHardwareScalingLevel: () => currentLevel,
        setHardwareScalingLevel: (value) => { currentLevel = value; },
      };
      let adaptive = null;
      const setAdaptive = (enabled) => {
        if (!enabled) {
          adaptive?.dispose();
          adaptive = null;
          return;
        }
        adaptive ??= new AdaptiveResolutionController(engine);
      };
      const setBaseHardwareScalingLevel = (level) => {
        const state = adaptive?.getSnapshot();
        if (state && Math.abs(state.baselineLevel - level) <= 0.001) return;
        const reenable = adaptive !== null;
        if (reenable) setAdaptive(false);
        if (Math.abs(engine.getHardwareScalingLevel() - level) > 0.001) {
          engine.setHardwareScalingLevel(level);
        }
        if (reenable && engine.getHardwareScalingLevel() === level) setAdaptive(true);
      };
      const viewport = {
        setBaseHardwareScalingLevel,
        resize: () => { resizeCalls += 1; },
      };

      assert.equal(syncEditorViewportRenderSize(viewport, 2), 0.5);
      assert.equal(currentLevel, 0.5);
      assert.equal(resizeCalls, 1);

      setAdaptive(true);
      adaptive.update({ enabled: true, moving: true, now: 10 });
      assertClose(currentLevel, 0.75);
      assert.equal(adaptive.getSnapshot().status, 'reduced');

      // 同 DPR 重复 resize 不得打断运动降分辨率，也不得触发 yieldOwnership。
      syncEditorViewportRenderSize(viewport, 2);
      adaptive.update({ enabled: true, moving: true, now: 20 });
      assertClose(currentLevel, 0.75);
      assert.equal(adaptive.getSnapshot().status, 'reduced');
      assert.equal(adaptive.getSnapshot().suspended, false);

      // 跨屏拖动 DPR 变为 1.25 时安全切换到新基线 0.8 并重启自适应周期。
      assertClose(syncEditorViewportRenderSize(viewport, 1.25), 0.8);
      assertClose(currentLevel, 0.8);
      assert.equal(adaptive.getSnapshot().baselineLevel, 0.8);
      assert.equal(adaptive.getSnapshot().suspended, false);
      adaptive.update({ enabled: true, moving: true, now: 30 });
      assertClose(currentLevel, 1.2);
      assert.equal(adaptive.getSnapshot().status, 'reduced');
      setAdaptive(false);
      assertClose(currentLevel, 0.8);
    });

    await t.test('跨屏 devicePixelRatio 监听在每次变化后重新注册并可在清理时彻底解除', () => {
      const queries = [];
      const hostWindow = {
        devicePixelRatio: 1,
        matchMedia(media) {
          const listeners = new Set();
          const query = {
            media,
            addEventListener(type, listener) {
              if (type === 'change') listeners.add(listener);
            },
            removeEventListener(type, listener) {
              if (type === 'change') listeners.delete(listener);
            },
            fire() {
              for (const listener of [...listeners]) {
                listeners.delete(listener);
                listener();
              }
            },
            listenerCount: () => listeners.size,
          };
          queries.push(query);
          return query;
        },
      };

      let changeCount = 0;
      const unsubscribe = subscribeDevicePixelRatioChange(() => { changeCount += 1; }, hostWindow);
      assert.equal(queries.length, 1);
      assert.equal(queries[0].media, '(resolution: 1dppx)');
      assert.equal(queries[0].listenerCount(), 1);

      hostWindow.devicePixelRatio = 2;
      queries[0].fire();
      assert.equal(changeCount, 1);
      assert.equal(queries.length, 2);
      assert.equal(queries[1].media, '(resolution: 2dppx)');
      assert.equal(queries[1].listenerCount(), 1);

      unsubscribe();
      assert.equal(queries[1].listenerCount(), 0);
      hostWindow.devicePixelRatio = 1.5;
      queries[1].fire();
      assert.equal(changeCount, 1);

      // 无 matchMedia 环境安全降级。
      const noopUnsubscribe = subscribeDevicePixelRatioChange(() => { changeCount += 1; }, undefined);
      noopUnsubscribe();
      assert.equal(changeCount, 1);
    });

    await t.test('高 DPI 下相机平移速度基于 CSS 逻辑高度，与 1x 手感完全一致', () => {
      const cases = [
        { width: 1280, height: 720, level: 1 },
        { width: 1920, height: 1080, level: 2 / 3 },
        { width: 2560, height: 1440, level: 0.5 },
        // 模拟 2x DPR 下运动自适应临时乘 1.5（0.5 -> 0.75，物理尺寸缩为 1707x960）
        { width: 1707, height: 960, level: 0.75 },
      ];
      const speeds = [];
      const horizontalFixedSpeeds = [];

      for (const item of cases) {
        const engine = new NullEngine({ renderWidth: item.width, renderHeight: item.height });
        engine.getHardwareScalingLevel = () => item.level;
        const scene = new Scene(engine);
        const camera = new ArcRotateCamera('dpi-pan-camera', Math.PI / 4, Math.PI / 3, 25, Vector3.Zero(), scene);
        try {
          applyDigitalTwinCameraControlStandard(camera, { zoom: 10, pan: 10, rotate: 10 });
          speeds.push(camera.movement.panSpeed);

          camera.fovMode = Camera.FOVMODE_HORIZONTAL_FIXED;
          syncDigitalTwinCameraPanScale(camera);
          horizontalFixedSpeeds.push(camera.movement.panSpeed);
        } finally {
          scene.dispose();
          engine.dispose();
        }
      }

      for (const speed of speeds.slice(1)) {
        assertClose(speed, speeds[0], 1e-10, '高 DPI 垂直 FOV 平移速度应与 1x 保持一致');
      }
      for (const speed of horizontalFixedSpeeds.slice(1)) {
        assertClose(speed, horizontalFixedSpeeds[0], 1e-4, '高 DPI 水平 FOV 平移速度应与 1x 保持一致');
      }
    });

    await t.test('高 DPI 下巡检图标与灯光标记维持相同 CSS 像素尺寸，不缩小为 1/DPR', () => {
      const configs = [
        { width: 1280, height: 720, level: 1 },
        { width: 1920, height: 1080, level: 2 / 3 },
        { width: 2560, height: 1440, level: 0.5 },
      ];
      const patrolRouteScales = [];
      const patrolWaypointScales = [];
      const lightMarkerScales = [];

      for (const config of configs) {
        const engine = new NullEngine({ renderWidth: config.width, renderHeight: config.height });
        engine.getHardwareScalingLevel = () => config.level;
        const scene = new Scene(engine);
        const camera = new ArcRotateCamera('dpi-marker-camera', -Math.PI / 2, 1.1, 40, Vector3.Zero(), scene);
        scene.activeCamera = camera;
        camera.getViewMatrix();
        const patrolRuntime = new EditorAutoPatrolRuntime(scene);
        const lightRuntime = new EditorLightMarkerRuntime(scene);
        try {
          patrolRuntime.sync(createRouteEntity(), true, true, true);
          lightRuntime.sync(createLightEntity(), true, true, true);
          scene.incrementRenderId();
          camera.getViewMatrix();
          camera.getProjectionMatrix();
          scene.onBeforeRenderObservable.notifyObservers(scene);

          const routeVisual = scene.transformNodes.find((node) => node.name.endsWith('_autoPatrolVisualRoot'));
          const waypointVisual = scene.transformNodes.find((node) => node.name.endsWith('_autoPatrolWaypointVisualRoot'));
          const lightVisual = scene.transformNodes.find((node) => node.name.endsWith('_lightMarkerVisualRoot'));
          assert.ok(routeVisual && waypointVisual && lightVisual);

          patrolRouteScales.push(routeVisual.scaling.x);
          patrolWaypointScales.push(waypointVisual.scaling.x);
          lightMarkerScales.push(lightVisual.scaling.x);
        } finally {
          patrolRuntime.dispose();
          lightRuntime.dispose();
          scene.dispose();
          engine.dispose();
        }
      }

      for (let index = 1; index < configs.length; index += 1) {
        assertClose(patrolRouteScales[index], patrolRouteScales[0], 1e-9, '路线标记在高 DPI 下应维持同 CSS 尺寸');
        assertClose(patrolWaypointScales[index], patrolWaypointScales[0], 1e-9, '航点标记在高 DPI 下应维持同 CSS 尺寸');
        assertClose(lightMarkerScales[index], lightMarkerScales[0], 1e-9, '灯光标记在高 DPI 下应维持同 CSS 尺寸');
      }
    });

    await t.test('高 DPI 下选区光晕半径与降级描边粗细按 1/hardwareScalingLevel 等比补偿', async () => {
      const engine = new NullEngine({ renderWidth: 640, renderHeight: 360 });
      let currentLevel = 1;
      engine.getHardwareScalingLevel = () => currentLevel;
      const scene = new Scene(engine);
      scene.activeCamera = new FreeCamera('dpi-highlight-camera', new Vector3(0, 0, -4), scene);
      const mesh = MeshBuilder.CreateBox('dpi-highlight-mesh', {}, scene);
      const layer = createSceneSelectionHighlightLayer(scene);

      try {
        setSceneSelectionHighlightGroups(layer, [[mesh]]);
        const deadline = Date.now() + 2_000;
        while (!layer.isLayerReady() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(layer.isLayerReady(), true);

        const internalLayer = layer;
        const mergeEffect = internalLayer._thinEffectLayer._mergeDrawWrapper[0]?.effect;
        assert.ok(mergeEffect);
        const recordedFloats = [];
        const originalSetFloat = mergeEffect.setFloat.bind(mergeEffect);
        mergeEffect.setFloat = (name, value) => {
          recordedFloats.push({ name, value });
          return originalSetFloat(name, value);
        };

        // 1x: glowRadius === 5
        currentLevel = 1;
        recordedFloats.length = 0;
        layer.render();
        assert.equal(
          recordedFloats.find((entry) => entry.name === 'glowRadius')?.value,
          SCENE_SELECTION_GLOW_BLUR_PIXELS,
        );

        // 2x: glowRadius === 10（逻辑 blurPixels 仍为 5）
        currentLevel = 0.5;
        recordedFloats.length = 0;
        layer.render();
        assert.equal(
          recordedFloats.find((entry) => entry.name === 'glowRadius')?.value,
          SCENE_SELECTION_GLOW_BLUR_PIXELS * 2,
        );
        assert.equal(layer.blurPixels, SCENE_SELECTION_GLOW_BLUR_PIXELS);

        // 1.5x: glowRadius === 7.5
        currentLevel = 2 / 3;
        recordedFloats.length = 0;
        layer.render();
        assertClose(
          recordedFloats.find((entry) => entry.name === 'glowRadius')?.value,
          SCENE_SELECTION_GLOW_BLUR_PIXELS * 1.5,
        );

        // 降级路径在 2x 下将 outlineThickness 临时放大至 2 并在合成后还原为 1
        internalLayer.activateBuiltInOutlineFallback('dpi-fallback-test');
        const fallbackDeadline = Date.now() + 2_000;
        while (!layer.isLayerReady() && Date.now() < fallbackDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(layer.isLayerReady(), true);
        const fallbackEffect = internalLayer._thinEffectLayer._mergeDrawWrapper[0]?.effect;
        assert.ok(fallbackEffect);
        const fallbackFloats = [];
        const originalFallbackSetFloat = fallbackEffect.setFloat.bind(fallbackEffect);
        fallbackEffect.setFloat = (name, value) => {
          fallbackFloats.push({ name, value });
          return originalFallbackSetFloat(name, value);
        };

        currentLevel = 0.5;
        layer.render();
        assert.equal(
          fallbackFloats.find((entry) => entry.name === 'outlineThickness')?.value,
          2,
        );
        assert.equal(layer.outlineThickness, 1, '降级合成结束后必须还原逻辑 outlineThickness，避免累计倍乘');
      } finally {
        layer.dispose();
        scene.dispose();
        engine.dispose();
      }
    });

    await t.test('编辑器主视口与次级视口均使用正确的倒数 hardwareScalingLevel 契约', () => {
      const sceneViewSource = readFileSync(
        new URL('../../src/editor/panels/SceneViewPanel.tsx', import.meta.url),
        'utf8',
      );
      const authoringViewportSource = readFileSync(
        new URL('../../src/editor/authoring/viewport.ts', import.meta.url),
        'utf8',
      );
      const avatarPreviewSource = readFileSync(
        new URL('../../src/editor/panels/ManualRoamAvatarPreviewDialog.tsx', import.meta.url),
        'utf8',
      );

      assert.match(sceneViewSource, /syncEditorViewportRenderSize\(/);
      assert.match(sceneViewSource, /subscribeDevicePixelRatioChange\(/);
      assert.doesNotMatch(authoringViewportSource, /Math\.max\(1,\s*window\.devicePixelRatio\s*\/\s*1\.5\)/);
      assert.match(authoringViewportSource, /1\s*\/\s*Math\.min\(1\.5,\s*Math\.max\(1,\s*window\.devicePixelRatio\s*\|\|\s*1\)\)/);
      assert.doesNotMatch(avatarPreviewSource, /Math\.max\(1,\s*window\.devicePixelRatio\s*\/\s*1\.5\)/);
      assert.match(avatarPreviewSource, /1\s*\/\s*Math\.min\(1\.5,\s*Math\.max\(1,\s*window\.devicePixelRatio\s*\|\|\s*1\)\)/);
    });
  } finally {
    await server.close();
  }
});
