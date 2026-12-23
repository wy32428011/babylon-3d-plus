import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  ArcRotateCamera,
  Camera,
  Matrix,
  MeshBuilder,
  NullEngine,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
} from '@babylonjs/core';
import { build } from 'vite';
import {
  applySlotInteractionPreset,
  DEFAULT_SLOT_FOCUS_SETTINGS,
  type SlotFocusSettings,
} from '../../src/editor/model/sceneSlotInteraction.ts';
import {
  DIGITAL_TWIN_CAMERA_CONTROL_STANDARD,
  resolveSafeFocusCameraPoseBelowGround,
  resolveSlotFocusCameraAlpha,
  resolveSlotFocusCameraBeta,
  resolveSlotFocusCameraRadius,
} from '../../src/runtime/babylon/cameraControlStandard.ts';

const output = await mkdtemp(path.resolve('node_modules/.slot-focus-picking-'));
const cleanup = async () => {
  if (
    path.dirname(output) !== path.resolve('node_modules')
    || !path.basename(output).startsWith('.slot-focus-picking-')
  ) {
    throw new Error('invalid fixture output');
  }
  await rm(output, { recursive: true, force: true });
};
after(cleanup);

await build({
  configFile: false,
  publicDir: false,
  logLevel: 'silent',
  ssr: { noExternal: ['@babylonjs/core'] },
  build: {
    ssr: true,
    outDir: output,
    rollupOptions: {
      input: {
        controller: 'src/runtime/babylon/ArcRotateCameraViewController.ts',
        engine: 'src/runtime/babylon/createEngine.ts',
        bounds: 'src/runtime/babylon/scene-runtime/SceneWorldBoundsController.ts',
        picking: 'src/runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts',
        interaction: 'src/player/DigitalTwinInteractionController.ts',
        protocol: 'src/player/digitalTwinInteractionProtocol.ts',
        assetCodes: 'src/shared/digitalTwinAssetCodes.ts',
        docController: 'src/runtime/babylon/scene-runtime/SceneDocumentController.ts',
        sceneRuntime: 'src/runtime/babylon/SceneRuntime.ts',
      },
      output: { entryFileNames: '[name].mjs' },
    },
  },
}).catch(async (error) => {
  await cleanup();
  throw error;
});

const [
  { ArcRotateCameraViewController },
  { focusArcRotateCameraViewOnBounds },
  { SceneWorldBoundsController },
  { ScenePickingAndSelectionController },
  { DigitalTwinInteractionController },
  { DIGITAL_TWIN_BRIDGE_CHANNEL, DIGITAL_TWIN_BRIDGE_VERSION },
  { buildDigitalTwinAssetIndex },
  { SceneDocumentController },
  { SceneRuntime },
] = await Promise.all([
  import(pathToFileURL(path.join(output, 'controller.mjs')).href) as Promise<typeof import('../../src/runtime/babylon/ArcRotateCameraViewController.ts')>,
  import(pathToFileURL(path.join(output, 'engine.mjs')).href) as Promise<typeof import('../../src/runtime/babylon/createEngine.ts')>,
  import(pathToFileURL(path.join(output, 'bounds.mjs')).href) as Promise<typeof import('../../src/runtime/babylon/scene-runtime/SceneWorldBoundsController.ts')>,
  import(pathToFileURL(path.join(output, 'picking.mjs')).href) as Promise<typeof import('../../src/runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts')>,
  import(pathToFileURL(path.join(output, 'interaction.mjs')).href) as Promise<typeof import('../../src/player/DigitalTwinInteractionController.ts')>,
  import(pathToFileURL(path.join(output, 'protocol.mjs')).href) as Promise<typeof import('../../src/player/digitalTwinInteractionProtocol.ts')>,
  import(pathToFileURL(path.join(output, 'assetCodes.mjs')).href) as Promise<typeof import('../../src/shared/digitalTwinAssetCodes.ts')>,
  import(pathToFileURL(path.join(output, 'docController.mjs')).href) as Promise<typeof import('../../src/runtime/babylon/scene-runtime/SceneDocumentController.ts')>,
  import(pathToFileURL(path.join(output, 'sceneRuntime.mjs')).href) as Promise<typeof import('../../src/runtime/babylon/SceneRuntime.ts')>,
]).catch(async (error) => {
  await cleanup();
  throw error;
});

function assertClose(actual: number, expected: number, epsilon = 1e-5, message?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    message ?? `期望 ${actual} 接近 ${expected}（允许误差 ${epsilon}）`,
  );
}

function normalizeAngleDelta(left: number, right: number): number {
  return Math.atan2(Math.sin(left - right), Math.cos(left - right));
}

function createCameraFixture(alpha = 0.5, beta = 1.0, radius = 20, target = Vector3.Zero()) {
  const engine = new NullEngine({ renderWidth: 800, renderHeight: 600 });
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera('slot-focus-camera', alpha, beta, radius, target, scene);
  scene.activeCamera = camera;
  let nowMs = 0;
  const controller = new ArcRotateCameraViewController(camera, engine, scene, {
    now: () => nowMs,
    prefersReducedMotion: () => false,
  });
  return {
    engine,
    scene,
    camera,
    controller,
    setNow: (value: number) => { nowMs = value; },
    dispose: () => {
      controller.dispose();
      scene.dispose();
      engine.dispose();
    },
  };
}

function createThinInstanceLocatorEntry(
  scene: Scene,
  entityId: string,
  options: {
    columns: number;
    layers: number;
    length: number;
    height: number;
    width: number;
    columnStepX: number;
    layerStepY: number;
    rowNumber?: number;
    startColumn?: number;
    startLayer?: number;
    columnReversed?: boolean;
  },
) {
  const root = new TransformNode(`${entityId}_locatorRoot`, scene);
  const material = new StandardMaterial(`${entityId}_locatorMat`, scene);
  const fillMesh = MeshBuilder.CreateBox(
    `${entityId}_locatorFill`,
    { width: options.length, height: options.height, depth: options.width },
    scene,
  );
  fillMesh.parent = root;
  fillMesh.material = material;

  const cellCount = options.columns * options.layers;
  const matrices = new Float32Array(cellCount * 16);
  for (let layer = 0; layer < options.layers; layer += 1) {
    for (let col = 0; col < options.columns; col += 1) {
      const idx = layer * options.columns + col;
      Matrix.Translation(
        col * options.columnStepX,
        options.height / 2 + layer * options.layerStepY,
        0,
      ).copyToArray(matrices, idx * 16);
    }
  }
  fillMesh.thinInstanceSetBuffer('matrix', matrices, 16, true);
  fillMesh.thinInstanceRefreshBoundingInfo(true);

  return {
    entityId,
    root,
    fillMesh,
    edgeLines: null as unknown,
    columnLabelsRoot: new TransformNode(`${entityId}_labels`, scene),
    columnLabels: [],
    cellSteps: { columnStepX: options.columnStepX, layerStepY: options.layerStepY },
    cellSize: { length: options.length, height: options.height, width: options.width },
    material,
    assetId: 'LOC-01',
    signature: '',
    columns: options.columns,
    layers: options.layers,
    startColumn: options.startColumn ?? 1,
    startLayer: options.startLayer ?? 1,
    columnReversed: options.columnReversed ?? false,
    deviceAssetCode: '',
    aisleCode: '',
    rowNumber: options.rowNumber ?? 1,
    storageDepth: 'near' as const,
    kind: 'slot' as const,
    platformTrackEndWorld: null,
    retainCargo: false,
  };
}

function createBoundsController(scene: Scene, locators: Map<string, ReturnType<typeof createThinInstanceLocatorEntry>>) {
  const emptyMap = new Map();
  const context = { scene } as never;
  const deps = {
    assets: { models: emptyMap },
    arrays: { modelArrayInstanceEntities: emptyMap },
    document: {
      resolveRuntimeModelByEntityId: () => null,
      syncedEntities: emptyMap,
      resolveSpawnedDeviceModel: () => null,
    },
    locators: { locators },
    outputs: { modelGenerators: emptyMap, generatedOutputOwners: emptyMap, deviceSpawnerMarkers: emptyMap },
    cad: { cadReferences: emptyMap },
    presentation: { meshes: emptyMap, lights: emptyMap },
    environment: { skyboxRuntime: { hasEntity: () => false } },
    effects: {
      poiEffectRuntime: { getWorldBoundsMeshes: () => [], has: () => false },
      clickEventBindingRuntime: { getWorldBoundsMeshes: () => [] },
    },
    patrol: { manualRoamSpawnRuntime: { getWorldBoundsMeshes: () => [] } },
    variants: { modelArrayParameterVariantByEntityId: emptyMap },
  } as never;
  return new SceneWorldBoundsController(context, deps);
}

test('非连续薄实例虚拟货格 getEntityWorldBounds 合并全部格子，不再退化为原点单格', () => {
  const engine = new NullEngine({ renderWidth: 800, renderHeight: 600 });
  const scene = new Scene(engine);
  try {
    const entry = createThinInstanceLocatorEntry(scene, 'locator-1', {
      columns: 4,
      layers: 3,
      length: 1.0,
      height: 1.2,
      width: 0.8,
      columnStepX: 1.5,
      layerStepY: 1.4,
    });
    entry.root.position.set(10, 2, -4);
    entry.root.setEnabled(false);

    const locators = new Map([['locator-1', entry]]);
    const boundsController = createBoundsController(scene, locators);

    const bounds = boundsController.getEntityWorldBounds('locator-1');
    assert.ok(bounds, '应返回非连续薄实例货格的完整世界包围盒');
    // x: 10 + [-0.5, 3*1.5 + 0.5] = [9.5, 15.0]
    // y: 2 + [0, 2*1.4 + 1.2] = [2.0, 6.0]（不能掉到 2 - 0.6 = 1.4）
    // z: -4 + [-0.4, 0.4] = [-4.4, -3.6]
    assertClose(bounds.minimum.x, 9.5);
    assertClose(bounds.maximum.x, 15.0);
    assertClose(bounds.minimum.y, 2.0);
    assertClose(bounds.maximum.y, 6.0);
    assertClose(bounds.minimum.z, -4.4);
    assertClose(bounds.maximum.z, -3.6);

    // 验证单格包围盒返回正面法向轴，并随货格世界旋转更新。
    entry.root.rotation.y = Math.PI / 2;
    const cellBounds = boundsController.getLocatorCellWorldBounds('locator-1', { row: 1, column: 2, layer: 2 });
    assert.ok(cellBounds);
    assert.equal(cellBounds.isSlotCell, true);
    assert.ok(cellBounds.slotFrontAxisXZ, '应返回货格正面水平法向轴');
    assertClose(Math.abs(cellBounds.slotFrontAxisXZ.x), 1, 1e-5, '绕 Y 旋转 90° 后局部 +Z 应指向 ±X');
    assertClose(cellBounds.slotFrontAxisXZ.z, 0, 1e-5);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('pickBuiltInSlotCellAtCanvasPoint 刷新禁用节点世界矩阵，并忽略隐藏货架或隐藏货格', () => {
  const engine = new NullEngine({ renderWidth: 800, renderHeight: 600 });
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera('pick-cam', -Math.PI / 2, Math.PI / 2, 12, new Vector3(12, 1.5, 0), scene);
  scene.activeCamera = camera;
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);

  const canvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement;

  try {
    const hostRoot = new TransformNode('shelf-host', scene);
    const entry = createThinInstanceLocatorEntry(scene, 'slot-1', {
      columns: 3,
      layers: 2,
      length: 1.0,
      height: 1.0,
      width: 1.0,
      columnStepX: 1.2,
      layerStepY: 1.2,
      rowNumber: 2,
      startColumn: 1,
      startLayer: 1,
    });
    entry.root.parent = hostRoot;
    // 模拟运行预览/发布 Viewer 中内置货格默认禁用，随后宿主平移到新位置但未提前手动刷新 root 矩阵。
    entry.root.setEnabled(false);
    hostRoot.position.set(10.8, 0.3, 0);

    const visibility = new Map<string, boolean>([
      ['slot-1', true],
      ['shelf-1', true],
    ]);
    const syncedEntities = new Map<string, { id: string; components: { locator?: { builtInBinding?: { hostEntityId: string } } } }>([
      ['slot-1', { id: 'slot-1', components: { locator: { builtInBinding: { hostEntityId: 'shelf-1' } } } }],
      ['shelf-1', { id: 'shelf-1', components: {} }],
    ]);

    const picking = new ScenePickingAndSelectionController(
      { scene } as never,
      {
        document: {
          syncedEntities,
          isEntityVisible: (id: string) => visibility.get(id) !== false,
        },
        locators: { locators: new Map([['slot-1', entry]]) },
      } as never,
    );

    // 相机瞄准 (12, 1.5, 0)：相对宿主 (10.8, 0.3, 0) 为 local=(1.2, 1.2, 0) -> colIndex=1(列2), layerIndex=1(层2)。
    const hit = picking.pickBuiltInSlotCellAtCanvasPoint(400, 300, canvas);
    assert.ok(hit, '禁用内置货格在宿主移动后必须刷新世界矩阵并正确命中');
    assert.equal(hit.locatorEntityId, 'slot-1');
    assert.equal(hit.hostEntityId, 'shelf-1');
    assert.equal(hit.row, 2);
    assert.equal(hit.column, 2);
    assert.equal(hit.layer, 2);

    // 隐藏内置货格自身时，射线不得命中。
    visibility.set('slot-1', false);
    assert.equal(picking.pickBuiltInSlotCellAtCanvasPoint(400, 300, canvas), null);

    // 恢复货格但隐藏宿主货架时，射线同样不得命中。
    visibility.set('slot-1', true);
    visibility.set('shelf-1', false);
    assert.equal(picking.pickBuiltInSlotCellAtCanvasPoint(400, 300, canvas), null);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('虚拟货格聚焦 3 种 angleMode（front-normal / fixed-isometric / preserve）行为准确', () => {
  const target = { x: 4, y: 2, z: -3 };
  const baseBounds = {
    center: target,
    radiusMeters: 0.9,
    slotFrontAxisXZ: { x: 0, z: 1 },
  };

  // 1. front-normal：相机在 -Z 侧时自动选 -Z 正面（alpha ≈ -π/2），在 +Z 侧时选 +Z 正面（alpha ≈ π/2）。
  {
    const f = createCameraFixture(-Math.PI / 3, 0.7, 15, new Vector3(4, 2, -3));
    try {
      const slotFocus: SlotFocusSettings = { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'front-normal', pitchDegrees: 22, durationMs: 0 };
      focusArcRotateCameraViewOnBounds(f.controller, f.camera, f.engine, baseBounds, { animate: false, slotFocus });
      assertClose(normalizeAngleDelta(f.camera.alpha, -Math.PI / 2), 0, 1e-5, '相机在 -Z 侧应自动对准 -Z 正面');
      assertClose(f.camera.beta, resolveSlotFocusCameraBeta(22), 1e-5, '应使用 22° 微俯角（beta=68°）');
    } finally {
      f.dispose();
    }
  }
  {
    const f = createCameraFixture(Math.PI / 3, 0.7, 15, new Vector3(4, 2, -3));
    try {
      const slotFocus: SlotFocusSettings = { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'front-normal', pitchDegrees: 22, durationMs: 0 };
      focusArcRotateCameraViewOnBounds(f.controller, f.camera, f.engine, baseBounds, { animate: false, slotFocus });
      assertClose(normalizeAngleDelta(f.camera.alpha, Math.PI / 2), 0, 1e-5, '相机在 +Z 侧应自动对准 +Z 正面');
    } finally {
      f.dispose();
    }
  }
  // 旋转 90° 的货格（法向沿 X 轴），相机在 +X 侧自动对准 alpha=0；法向缺失时回退保留原 alpha。
  {
    const f = createCameraFixture(0.3, 0.9, 15, new Vector3(4, 2, -3));
    try {
      const slotFocus: SlotFocusSettings = { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'front-normal', pitchDegrees: 25 };
      focusArcRotateCameraViewOnBounds(
        f.controller,
        f.camera,
        f.engine,
        { ...baseBounds, slotFrontAxisXZ: { x: 1, z: 0 } },
        { animate: false, slotFocus },
      );
      assertClose(normalizeAngleDelta(f.camera.alpha, 0), 0, 1e-5, '货格法向为 +X 时应对准 alpha=0');
      assertClose(f.camera.beta, resolveSlotFocusCameraBeta(25), 1e-5);

      f.camera.alpha = 1.23;
      focusArcRotateCameraViewOnBounds(
        f.controller,
        f.camera,
        f.engine,
        { center: target, radiusMeters: 0.9 },
        { animate: false, slotFocus },
      );
      assertClose(f.camera.alpha, 1.23, 1e-5, '法向缺失时应回退保留原水平角');
    } finally {
      f.dispose();
    }
  }

  // 2. fixed-isometric：保持当前水平角 alpha，应用 pitchDegrees 俯角。
  {
    const f = createCameraFixture(1.15, 0.4, 18, Vector3.Zero());
    try {
      const slotFocus: SlotFocusSettings = { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'fixed-isometric', pitchDegrees: 35 };
      focusArcRotateCameraViewOnBounds(f.controller, f.camera, f.engine, baseBounds, { animate: false, slotFocus });
      assertClose(f.camera.alpha, 1.15, 1e-5, 'fixed-isometric 应保留原水平角');
      assertClose(f.camera.beta, resolveSlotFocusCameraBeta(35), 1e-5);
    } finally {
      f.dispose();
    }
  }

  // 3. preserve：常规俯视保持原 alpha 与 beta；正交投影不破坏标准视角锁。
  {
    const f = createCameraFixture(0.95, 1.05, 18, Vector3.Zero());
    try {
      const slotFocus: SlotFocusSettings = { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'preserve' };
      focusArcRotateCameraViewOnBounds(f.controller, f.camera, f.engine, baseBounds, { animate: false, slotFocus });
      assertClose(f.camera.alpha, 0.95, 1e-5);
      assertClose(f.camera.beta, 1.05, 1e-5);

      f.controller.setCameraProjection('orthographic');
      f.controller.setCameraOrientation('front', { animate: false });
      const lockedBeta = f.camera.beta;
      focusArcRotateCameraViewOnBounds(
        f.controller,
        f.camera,
        f.engine,
        baseBounds,
        { animate: false, slotFocus: { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'front-normal' } },
      );
      assert.equal(f.controller.getNavigationMode(), 'standard', '正交投影下货格聚焦不得破坏六面视角锁');
      assertClose(f.camera.beta, lockedBeta, 1e-5);
    } finally {
      f.dispose();
    }
  }
});

test('radiusScale 先于 [minRadiusMeters, maxRadiusMeters] 钳制，且 preserve 仰视底层触发防钻地保护', () => {
  // 纯函数验证：先乘 1.08 * radiusScale，再做 [min, max] 钳制，绝不乘超 maxRadiusMeters。
  const baseSettings = { radiusScale: 1.35, minRadiusMeters: 1.2, maxRadiusMeters: 6.0 };
  assertClose(resolveSlotFocusCameraRadius(0.5, baseSettings), 1.2, 1e-6, '极小格受 minRadiusMeters 保护');
  assertClose(resolveSlotFocusCameraRadius(1.5, baseSettings), 1.5 * 1.08 * 1.35, 1e-6, '中等格按倍率缩放');
  assertClose(resolveSlotFocusCameraRadius(10, baseSettings), 6.0, 1e-6, '超大格即使乘倍率也严格封顶在 maxRadiusMeters');
  assertClose(
    resolveSlotFocusCameraRadius(10, { radiusScale: 1.4, minRadiusMeters: 2.5, maxRadiusMeters: 0 }),
    10 * 1.08 * 1.4,
    1e-6,
    'maxRadiusMeters=0 表示不设上限',
  );
  // 验证小料箱格不再先锁 2.5 再乘 1.4 变 3.5m。
  const f = createCameraFixture(0.5, 1.0, 20, Vector3.Zero());
  try {
    focusArcRotateCameraViewOnBounds(
      f.controller,
      f.camera,
      f.engine,
      { center: { x: 0, y: 1.5, z: 0 }, radiusMeters: 0.5, slotFrontAxisXZ: { x: 0, z: 1 } },
      { animate: false, slotFocus: DEFAULT_SLOT_FOCUS_SETTINGS },
    );
    assert.ok(f.camera.radius >= 1.2 && f.camera.radius < 2.5, `小格默认聚焦半径应紧凑而非旧版 3.5m，实际=${f.camera.radius}`);

    // 大货格受 maxRadiusMeters 封顶。
    focusArcRotateCameraViewOnBounds(
      f.controller,
      f.camera,
      f.engine,
      { center: { x: 0, y: 2, z: 0 }, radiusMeters: 4.5, slotFrontAxisXZ: { x: 0, z: 1 } },
      { animate: false, slotFocus: { ...DEFAULT_SLOT_FOCUS_SETTINGS, radiusScale: 2.0, maxRadiusMeters: 5.5 } },
    );
    assertClose(f.camera.radius, 5.5, 1e-5, 'radiusScale 不得突破 maxRadiusMeters');

    // preserve 模式下仰视低层货格，触发防钻地保护，相机高度不低于 0.05m。
    f.camera.beta = (115 * Math.PI) / 180;
    focusArcRotateCameraViewOnBounds(
      f.controller,
      f.camera,
      f.engine,
      { center: { x: 0, y: 0.4, z: 0 }, radiusMeters: 0.8 },
      { animate: false, slotFocus: { ...DEFAULT_SLOT_FOCUS_SETTINGS, angleMode: 'preserve' } },
    );
    f.camera.getViewMatrix(true);
    assert.ok(
      f.camera.position.y >= DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.focus.minCameraHeightMeters - 1e-5,
      `preserve 仰视低层时相机不得钻入地下，实际 y=${f.camera.position.y}`,
    );
  } finally {
    f.dispose();
  }

  // 防钻地纯函数与正面法向辅助边界检查。
  const safePose = resolveSafeFocusCameraPoseBelowGround(2.0, (120 * Math.PI) / 180, 0.3, 0.05);
  assert.ok(0.3 + safePose.radius * Math.cos(safePose.beta) >= 0.05 - 1e-9);
  assert.equal(resolveSlotFocusCameraAlpha(0.77, { x: 0, z: 0 }), 0.77);
});

test('外部 command.focusAsset 命中货格时标记 isSlotCell 且保持 animate=false 契约', () => {
  const listeners = new Set<(event: { data: unknown; origin: string; source: unknown }) => void>();
  const parentWindow = {};
  const origin = 'https://host.example';
  const focusCalls: Array<{ bounds: { isSlotCell?: boolean; slotFrontAxisXZ?: { x: number; z: number } }; options: { animate?: boolean; onCompleted?: () => void } }> = [];
  const runtime: import('../../src/player/DigitalTwinInteractionController.ts').DigitalTwinInteractionRuntime = {
    hardwareGpuVerified: true,
    assetIndex: buildDigitalTwinAssetIndex({ entityIds: [], entities: {} } as never),
    slotIndex: {
      locators: [{
        entityId: 'slot-1',
        assetId: 'RACK-01',
        rowNumber: 1,
        startColumn: 1,
        startLayer: 1,
        columns: 5,
        layers: 3,
        builtIn: true,
        hostEntityId: 'shelf-1',
      }],
      standaloneEntityIdsByAssetId: new Map(),
      effectiveVisibilityByEntityId: new Map([['slot-1', true], ['shelf-1', true]]),
    },
    getFocusBounds: () => ({
      center: { x: 2, y: 1, z: 0 },
      radiusMeters: 0.7,
      geometryReady: true,
      requestedEntityCount: 1,
      resolvedEntityCount: 1,
      geometryReadyEntityCount: 1,
      slotFrontAxisXZ: { x: 0, z: 1 },
    }),
    focusOnBounds: (bounds, options) => {
      focusCalls.push({ bounds, options });
      options.onCompleted?.();
    },
    triggerTargetClick: () => {},
    cancelCameraTransition: () => false,
    setExternalHighlightEntityIds: () => {},
    setExternalSlotHighlight: () => {},
    clearExternalHighlight: () => {},
    getPatrolPhase: () => 'idle',
    pausePatrol: () => {},
    notifyCameraChangedWhilePaused: () => {},
  };

  const controller = new DigitalTwinInteractionController({
    parentWindow,
    viewerOrigin: origin,
    subscribeToMessages: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    postToParent: () => {},
  });
  try {
    controller.setAllowedParentOrigins([origin]);
    controller.markViewerReady(runtime);
    for (const listener of listeners) {
      listener({
        data: { channel: DIGITAL_TWIN_BRIDGE_CHANNEL, version: DIGITAL_TWIN_BRIDGE_VERSION, sessionId: 's1', type: 'host.hello' },
        origin,
        source: parentWindow,
      });
      listener({
        data: {
          channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
          version: DIGITAL_TWIN_BRIDGE_VERSION,
          sessionId: 's1',
          requestId: 'req-1',
          type: 'command.focusAsset',
          payload: { assetCode: '1-2-2' },
        },
        origin,
        source: parentWindow,
      });
    }
    assert.equal(focusCalls.length, 1);
    assert.equal(focusCalls[0].bounds.isSlotCell, true, '命中货格应自动标记 isSlotCell=true');
    assert.equal(focusCalls[0].options.animate, false, '外部 focusAsset 必须保持无动画瞬切契约');

    // 验证 legacy 预设关闭 applyToExternalSearch，默认预设开启 applyToExternalSearch。
    assert.equal(applySlotInteractionPreset('tech-cyan').focus.applyToExternalSearch, true);
    assert.equal(applySlotInteractionPreset('legacy').focus.applyToExternalSearch, false);
  } finally {
    controller.dispose();
  }
});

test('SceneDocumentController 同步文档时把 sceneSettings.slotInteraction 透传给 SceneLocatorController', () => {
  const received: unknown[] = [];
  const noop = () => undefined;
  const controller = new SceneDocumentController(
    {} as never,
    {
      telemetry: {
        telemetryPreviewActive: false,
        hasConveyorSurfaceArrows: false,
        conveyorSurfaceArrowSystem: { clear: noop },
        hasStackerMotionArrows: false,
        stackerMotionArrowSystem: { clear: noop },
        hasRgvMotionArrows: false,
        rgvMotionArrowSystem: { clear: noop },
        hasLiftMotionArrows: false,
        liftMotionArrowSystem: { clear: noop },
      },
      transforms: {
        compositionArrayPreview: null,
        entityArrayPreview: null,
        clearEntityArrayPreview: noop,
        disposeStaleModelArrayGizmoProxy: noop,
        cancelFolderGroupTransforms: noop,
      },
      arrays: {
        modelArrayIdentityMode: 'device',
        modelArrayInstanceEntities: new Map(),
        syncAllModelArrayBatches: noop,
        syncModelArrayTelemetryProxies: noop,
        syncDevicePartTelemetryProxies: noop,
      },
      selection: {
        selectedEntityIds: new Set(),
        localHighlightedEntityIds: new Set(),
        externalHighlightedEntityIds: new Set(),
        setHierarchySelectionIds: noop,
        resolveSelectedEntityIds: () => new Set(),
        isEntityHighlighted: () => false,
        rebuildModelSelectionOutline: noop,
      },
      readiness: {
        modelStatisticsEnvironmentSourceUrl: undefined,
        modelReadinessErrors: new Map(),
        invalidateModelStatistics: noop,
      },
      environment: {
        lightingRuntime: null,
        syncAppearance: noop,
        syncLighting: noop,
        syncSkybox: noop,
      },
      effects: {
        alarmRuntime: { sync: noop },
        alarmManagerIds: new Set(),
        syncDeviceFloatingBoards: noop,
        deviceFloatingBoardIds: new Set(),
        poiEffectRuntime: { setDocument: noop, disposeMissing: noop },
        effectPoseNodes: new Map(),
        clickEventBindingRuntime: { disposeMissing: noop },
        dataPlatformScreenTextures: new Map(),
      },
      outputs: {
        defaultCargoGeneratorId: null,
        modelGenerators: new Map(),
        deviceSpawnerMarkers: new Map(),
      },
      patrol: {
        autoPatrolMarkerRuntime: { disposeMissing: noop },
        manualRoamSpawnRuntime: { disposeMissing: noop },
      },
      presentation: {
        meshes: new Map(),
        lights: new Map(),
        lightMarkerRuntime: { disposeMissing: noop },
      },
      locators: {
        locators: new Map(),
        rebuildLocatorTargetIndex: noop,
        setSlotInteractionSettings: (value: unknown) => { received.push(value); },
      },
      cad: { cadReferences: new Map() },
      assets: { models: new Map() },
    } as never,
  );

  const customSettings = applySlotInteractionPreset('emerald');
  controller.syncDocument({
    id: 'scene-1',
    name: 'test',
    entityIds: [],
    entities: {},
    selectedEntityId: null,
    sceneSettings: { slotInteraction: customSettings },
  } as never);
  controller.syncDocument({
    id: 'scene-1',
    name: 'test',
    entityIds: [],
    entities: {},
    selectedEntityId: null,
    sceneSettings: {},
  } as never);

  assert.deepEqual(received, [customSettings, undefined]);
});

test('SceneRuntime 仅调用 setSlotInteractionSettings 后，getSlotInteractionSettings 与聚焦选项立即生效', () => {
  const engine = new NullEngine({ renderWidth: 800, renderHeight: 600 });
  const scene = new Scene(engine);
  const runtime = new SceneRuntime(scene);
  try {
    // 初始缺省返回最新默认值。
    assert.equal(runtime.getSlotInteractionSettings().preset, 'tech-cyan');
    const initialClick = runtime.getSlotFocusTransitionOptions('click');
    assert.equal(initialClick?.animate, true);
    assert.equal(initialClick?.durationMs, DEFAULT_SLOT_FOCUS_SETTINGS.durationMs);
    assert.equal(initialClick?.slotFocus?.angleMode, 'front-normal');
    assert.equal(runtime.getSlotFocusTransitionOptions('external-search')?.slotFocus?.applyToExternalSearch, true);

    // 仅调用 setSlotInteractionSettings（不走完整 syncDocument），立即反映到读取与聚焦选项。
    const custom = {
      ...applySlotInteractionPreset('amber-alert'),
      preset: 'custom' as const,
      focus: {
        angleMode: 'fixed-isometric' as const,
        pitchDegrees: 38,
        radiusScale: 2.1,
        minRadiusMeters: 1.5,
        maxRadiusMeters: 8.5,
        durationMs: 0,
        applyToExternalSearch: false,
      },
    };
    runtime.setSlotInteractionSettings(custom);
    const updated = runtime.getSlotInteractionSettings();
    assert.equal(updated.preset, 'custom');
    assert.equal(updated.focus.angleMode, 'fixed-isometric');
    assert.equal(updated.focus.pitchDegrees, 38);
    assert.equal(updated.focus.durationMs, 0);

    const updatedClick = runtime.getSlotFocusTransitionOptions('click');
    assert.equal(updatedClick?.animate, false, 'durationMs=0 时 animate 应立即切换为 false');
    assert.equal(updatedClick?.durationMs, 0);
    assert.equal(updatedClick?.slotFocus?.radiusScale, 2.1);
    assert.equal(
      runtime.getSlotFocusTransitionOptions('external-search'),
      undefined,
      'applyToExternalSearch=false 时外部搜索应回落到默认标准聚焦',
    );

    // 传入 undefined 恢复默认配置。
    runtime.setSlotInteractionSettings(undefined);
    assert.equal(runtime.getSlotInteractionSettings().preset, 'tech-cyan');
    assert.equal(runtime.getSlotFocusTransitionOptions('external-search')?.slotFocus?.applyToExternalSearch, true);
  } finally {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  }
});
