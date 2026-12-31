import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { DigitalTwinFocusBounds, DigitalTwinMessageEvent } from '../../src/player/DigitalTwinInteractionController.ts';
import type { ModelRuntimeEntry } from '../../src/runtime/babylon/scene-runtime/sceneRuntimeTypes.ts';
import type { GeofenceTransitionEvent } from '../../src/runtime/babylon/gis/gisGeofenceEvaluator.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/\.(png|jpe?g|webp|gif|svg|glb|gltf)$/i.test(specifier)) {
      return next('data:text/javascript,export default ""', context);
    }
    if (specifier.startsWith('@babylonjs/') && !specifier.endsWith('.js') && specifier.split('/').length > 2) {
      return next(`${specifier}.js`, context);
    }
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      if (specifier.endsWith('.js')) {
        const target = new URL(specifier, context.parentURL);
        const source = new URL(`${target.href.slice(0, -3)}.ts`);
        if (!existsSync(fileURLToPath(target)) && existsSync(fileURLToPath(source))) {
          return next(source.href, context);
        }
      } else if (!/\.[a-z0-9]+$/i.test(specifier)) {
        const tsCandidate = new URL(`${specifier}.ts`, context.parentURL);
        if (existsSync(fileURLToPath(tsCandidate))) {
          return next(tsCandidate.href, context);
        }
      }
    }
    return next(specifier, context);
  },
});

const [
  { localMetersToGeo },
  { createDefaultSceneGisConfig, normalizeSceneGisConfig },
  { normalizeGisPlatformBaseUrl, resolveGisRuntimeUrl },
  { parseGisPublicLayerOptionsResponse },
  {
    GisGeofenceTracker,
    collectLightWallFenceGeofences,
    gisGeofenceAlarmStore,
    isPointInGeofencePolygon,
  },
  { GisGeoTelemetryRuntime, resolveGeoModelForwardAxis },
  { GisGeoTelemetrySimulator, collectGeoSimulatorTargets },
  { GisViewportMeasureOverlay },
  { GisGeoFocusBeaconController },
  { GisBasemapRuntime, computeBasemapTilePlan },
  { GisTilesetLayerRuntime },
  { GisVectorLayerRuntime, simplifyPolygonRingForTriangulation },
  {
    ExternalTileset3DController,
    detectGlbVersion,
    resolveTilesetContentPluginExtension,
  },
  { createGisCameraViewDistanceController },
  { layoutFlightLabelsWithoutOverlap },
  { createDefaultSceneOpeningGisFlyIn, normalizeSceneOpeningConfig },
  {
    clearGisViewportToolPoints,
    getGisViewportToolSnapshot,
    recordGisViewportPickedPoint,
    setGisViewportToolMode,
    stopGisViewportTool,
    undoLastGisViewportPickedPoint,
  },
  {
    DIGITAL_TWIN_BRIDGE_CHANNEL,
    DIGITAL_TWIN_BRIDGE_VERSION,
    DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
    DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE,
  },
  { DigitalTwinInteractionController },
  { deviceTelemetryStore, ingestDeviceTelemetryMessage, setActiveTelemetryInputChannel },
  { createEmptySceneDocument, createPoiEffectEntity },
  { createDefaultTelemetryBinding, normalizeTelemetryBindingComponent },
  { deserializeScene, serializeScene },
] = await Promise.all([
  import('../../electron/shared/geoTransform.ts'),
  import('../../electron/shared/sceneGisContract.ts'),
  import('../../electron/shared/gisRuntimeUrl.ts'),
  import('../../electron/shared/gisPlatformLayerContract.ts'),
  import('../../src/runtime/babylon/gis/gisGeofenceEvaluator.ts'),
  import('../../src/runtime/babylon/gis/GisGeoTelemetryRuntime.ts'),
  import('../../src/runtime/babylon/gis/GisGeoTelemetrySimulator.ts'),
  import('../../src/runtime/babylon/gis/GisViewportMeasureOverlay.ts'),
  import('../../src/runtime/babylon/gis/GisGeoFocusBeacon.ts'),
  import('../../src/runtime/babylon/gis/GisBasemapRuntime.ts'),
  import('../../src/runtime/babylon/gis/GisTilesetLayerRuntime.ts'),
  import('../../src/runtime/babylon/gis/GisVectorLayerRuntime.ts'),
  import('../../src/runtime/babylon/streaming/ExternalTileset3DController.ts'),
  import('../../src/runtime/babylon/gis/gisCameraAdaptation.ts'),
  import('../../src/runtime/opening/GisFlyInOpeningRuntime.ts'),
  import('../../src/editor/model/sceneOpeningAnimation.ts'),
  import('../../src/editor/panels/gisViewportToolState.ts'),
  import('../../src/player/digitalTwinInteractionProtocol.ts'),
  import('../../src/player/DigitalTwinInteractionController.ts'),
  import('../../src/runtime/mqtt/deviceTelemetry.ts'),
  import('../../src/editor/model/SceneDocument.ts'),
  import('../../src/editor/model/telemetryBinding.ts'),
  import('../../src/editor/project/SceneSerializer.ts'),
]);
hooks.deregister();

function createHeadlessScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 80, -80), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  return { engine, scene };
}

function createFakeGeoModel(
  scene: Scene,
  options: {
    assetCode: string;
    deviceType?: string;
    coordinateMode?: 'geo-wgs84' | 'geo-gcj02' | 'local-meters';
    geoTrackEnabled?: boolean;
    geoGeofenceAlarmEnabled?: boolean;
    modelForwardAxis?: 'x' | '-x' | 'z' | '-z';
    assetLoaded?: boolean;
    telemetryReady?: boolean;
    parent?: TransformNode | null;
    withMesh?: boolean;
  },
): ModelRuntimeEntry {
  const root = new TransformNode(`geo_ref_${options.assetCode}`, scene);
  if (options.parent) root.parent = options.parent;
  const contentRoot = new TransformNode(`geo_ref_${options.assetCode}_content`, scene);
  contentRoot.parent = root;
  const meshes = [];
  if (options.withMesh) {
    const mesh = MeshBuilder.CreateBox(`geo_box_${options.assetCode}`, { size: 2 }, scene);
    mesh.parent = contentRoot;
    const mat = new StandardMaterial(`geo_mat_${options.assetCode}`, scene);
    mat.diffuseColor = new Color3(0.4, 0.6, 0.8);
    mesh.material = mat;
    meshes.push(mesh);
  }
  const binding = normalizeTelemetryBindingComponent({
    ...createDefaultTelemetryBinding(options.deviceType ?? 'geo', options.modelForwardAxis),
    assetCode: options.assetCode,
    coordinateMode: options.coordinateMode ?? 'geo-wgs84',
    ...(options.geoTrackEnabled ? { geoTrackEnabled: true } : {}),
    ...(options.geoGeofenceAlarmEnabled ? { geoGeofenceAlarmEnabled: true } : {}),
  });
  assert.ok(binding);
  return {
    sourceUrl: '/mock/generic.glb',
    assetRevision: null,
    assetSignature: 'mock',
    entitySnapshot: null,
    assetCode: options.assetCode,
    telemetryBinding: binding,
    stackerCapable: false,
    conveyorCapable: false,
    rgvCapable: false,
    liftCapable: false,
    root,
    contentRoot,
    assetHandle: options.assetLoaded === false
      ? null
      : ({ url: '/mock/generic.glb', rootNode: contentRoot, meshes, dispose: () => undefined } as unknown as ModelRuntimeEntry['assetHandle']),
    meshes,
    modelArraySuspendedMeshes: new Set(),
    modelArrayBatch: null,
    modelArraySourceSignature: '',
    modelArrayFailureSignature: '',
    highlighted: false,
    loadToken: 1,
    cancelLoad: null,
    parameterSignature: '',
    parameterBaseline: new Map(),
    textureCache: new Map(),
    externalScriptRuntime: null,
    externalScriptSignature: '',
    externalScriptStarting: false,
    measurementReady: true,
    stackerTelemetry: {} as ModelRuntimeEntry['stackerTelemetry'],
    conveyorTelemetry: {} as ModelRuntimeEntry['conveyorTelemetry'],
    rgvTelemetry: {} as ModelRuntimeEntry['rgvTelemetry'],
    rgvNlTelemetry: {} as ModelRuntimeEntry['rgvNlTelemetry'],
    shuttleTelemetry: {} as ModelRuntimeEntry['shuttleTelemetry'],
    liftTelemetry: {} as ModelRuntimeEntry['liftTelemetry'],
    hcliftTelemetry: {} as ModelRuntimeEntry['hcliftTelemetry'],
    stackerTelemetryReady: options.telemetryReady ?? true,
    telemetryPreviewBaseline: null,
  };
}

// ============================================================================
// 1. P0-1 ~ P0-5 + P1-2：GPS 朝向一致、未就绪基线保护、嵌套父节点、围栏全清理与一键试跑器
// ============================================================================

test('P0-1/2/3/4/5：朝向默认一致、未就绪防污染、嵌套父节点世界换算、首次越界与下线/关轨迹全清理', () => {
  assert.equal(resolveGeoModelForwardAxis({ resolvedModelAsset: undefined, entitySnapshot: null }, { deviceType: 'agv' }), 'x');
  assert.equal(resolveGeoModelForwardAxis({ resolvedModelAsset: undefined, entitySnapshot: null }, { deviceType: 'geo' }), 'z');
  assert.equal(
    resolveGeoModelForwardAxis({ resolvedModelAsset: undefined, entitySnapshot: null }, { deviceType: 'agv', modelForwardAxis: '-z' }),
    '-z',
  );

  const { engine, scene } = createHeadlessScene();
  deviceTelemetryStore.clear();
  gisGeofenceAlarmStore.clear();
  setActiveTelemetryInputChannel('live');

  try {
    const gisConfig = createDefaultSceneGisConfig(true);
    gisConfig.anchor = { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' };

    // A. 未就绪模型（assetHandle=null 或 stackerTelemetryReady=false）绝不修改 root.position
    const pendingModel = createFakeGeoModel(scene, {
      assetCode: 'PENDING-01',
      assetLoaded: false,
      telemetryReady: false,
    });
    pendingModel.root.position.set(11, 22, 33);

    // B. 嵌套父节点模型：父节点平移 (100, 5, -50) 并绕 Y 顺时针转 90°
    const parentFolder = new TransformNode('parent_folder', scene);
    parentFolder.position.set(100, 5, -50);
    parentFolder.rotation.y = Math.PI * 0.5;
    parentFolder.computeWorldMatrix(true);

    const nestedModel = createFakeGeoModel(scene, {
      assetCode: 'TRUCK-NESTED',
      deviceType: 'geo',
      geoTrackEnabled: true,
      geoGeofenceAlarmEnabled: true,
      parent: parentFolder,
      withMesh: true,
    });

    // 构建嵌套父节点下的 LightWallFence（父节点平移 (20, 0, 10) + 隐藏父节点验证）
    const doc = createEmptySceneDocument('嵌套围栏测试');
    doc.entityIds.push('folder_vis', 'folder_hid');
    doc.entities.folder_vis = {
      id: 'folder_vis',
      name: '可见围栏组',
      isFolder: true,
      visible: true,
      locked: false,
      parentId: null,
      childrenIds: [],
      components: {
        transform: {
          position: { x: 20, y: 0, z: 10 },
          rotation: { x: 0, y: 90, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
      },
    };
    doc.entities.folder_hid = {
      id: 'folder_hid',
      name: '隐藏围栏组',
      isFolder: true,
      visible: false,
      locked: false,
      parentId: null,
      childrenIds: [],
      components: {
        transform: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
      },
    };
    const fenceVis = createPoiEffectEntity('light-wall-fence', { x: 0, y: 0, z: 0 });
    fenceVis.parentId = 'folder_vis';
    fenceVis.name = '嵌套光墙围栏';
    fenceVis.components.poiEffect!.lightWall = {
      height: 4,
      opacity: 0.7,
      points: [
        { x: -10, z: -10 },
        { x: 10, z: -10 },
        { x: 10, z: 10 },
        { x: -10, z: 10 },
      ],
    };
    const fenceHid = createPoiEffectEntity('light-wall-fence', { x: 0, y: 0, z: 0 });
    fenceHid.parentId = 'folder_hid';
    fenceHid.name = '隐藏围栏';
    fenceHid.components.poiEffect!.lightWall = {
      height: 4,
      opacity: 0.7,
      points: [
        { x: -5, z: -5 },
        { x: 5, z: -5 },
        { x: 5, z: 5 },
        { x: -5, z: 5 },
      ],
    };
    doc.entityIds.push(fenceVis.id, fenceHid.id);
    doc.entities[fenceVis.id] = fenceVis;
    doc.entities[fenceHid.id] = fenceHid;

    const collectedFences = collectLightWallFenceGeofences(doc);
    assert.equal(collectedFences.length, 1);
    assert.equal(collectedFences[0].name, '嵌套光墙围栏');
    assert.equal(isPointInGeofencePolygon({ x: 20, z: 10 }, collectedFences[0]), true);
    assert.equal(isPointInGeofencePolygon({ x: 0, z: 0 }, collectedFences[0]), false);

    // 验证 GisGeofenceTracker 首次上线即位于全部围栏外触发 initialBreach
    const tracker = new GisGeofenceTracker();
    const firstOutside = tracker.evaluate('dev-out', 'OUT-01', { x: 99, z: 99 }, collectedFences, 1000);
    assert.equal(firstOutside.breached, true);
    assert.equal(firstOutside.transitions.length, 1);
    assert.equal(firstOutside.transitions[0].kind, 'exit');
    assert.equal(firstOutside.transitions[0].initialBreach, true);

    let activeEntries: Array<{ entityId: string; model: ModelRuntimeEntry }> = [
      { entityId: 'pending_1', model: pendingModel },
      { entityId: 'nested_1', model: nestedModel },
    ];
    const events: GeofenceTransitionEvent[] = [];
    const geoRuntime = new GisGeoTelemetryRuntime(scene, {
      getSceneGisConfig: () => gisConfig,
      getDocument: () => doc,
      getGeoJsonGeofencePolygons: () => [],
      collectModels: () => activeEntries,
      pushLog: () => undefined,
      onGeofenceEvent: (ev) => events.push(ev),
    });

    // 投递初始位于围栏外的 GPS 点 (60, 0, 10) 与 pendingModel 数据
    const pOut1 = localMetersToGeo(gisConfig.anchor, { x: 60, y: 0, z: 10 }, 'WGS84');
    const pOut2 = localMetersToGeo(gisConfig.anchor, { x: 75, y: 0, z: 10 }, 'WGS84');
    ingestDeviceTelemetryMessage(
      'dt/factory/logistics/geo/PENDING-01/twindatadriven/joint',
      JSON.stringify({ ts: 1000, seq: 1, data: [{ e: 'PENDING-01', p: 'lng', v: pOut1.longitude }, { e: 'PENDING-01', p: 'lat', v: pOut1.latitude }] }),
      { receivedAt: 1000 },
    );
    ingestDeviceTelemetryMessage(
      'dt/factory/logistics/geo/TRUCK-NESTED/twindatadriven/joint',
      JSON.stringify({ ts: 1000, seq: 1, data: [{ e: 'TRUCK-NESTED', p: 'lng', v: pOut1.longitude }, { e: 'TRUCK-NESTED', p: 'lat', v: pOut1.latitude }] }),
      { receivedAt: 1000 },
    );
    geoRuntime.applyFrame(0.5, 1000);

    // 未就绪模型坐标未被污染
    assert.deepEqual(
      { x: pendingModel.root.position.x, y: pendingModel.root.position.y, z: pendingModel.root.position.z },
      { x: 11, y: 22, z: 33 },
    );
    // 嵌套模型世界坐标精准落到 (60, 0, 10)
    nestedModel.root.computeWorldMatrix(true);
    const absPos = nestedModel.root.getAbsolutePosition();
    assert.ok(Math.abs(absPos.x - 60) < 0.15, `世界 X 应为 60，实际 ${absPos.x}`);
    assert.ok(Math.abs(absPos.z - 10) < 0.15, `世界 Z 应为 10，实际 ${absPos.z}`);
    // 首次上线在围栏外即触发越界事件与告警与 3D 红色呼吸高亮
    assert.equal(events.length, 1);
    assert.equal(events[0].initialBreach, true);
    assert.equal(gisGeofenceAlarmStore.getSnapshot('nested_1')?.breached, true);

    // 再投递一点形成轨迹
    ingestDeviceTelemetryMessage(
      'dt/factory/logistics/geo/TRUCK-NESTED/twindatadriven/joint',
      JSON.stringify({ ts: 2000, seq: 2, data: [{ e: 'TRUCK-NESTED', p: 'lng', v: pOut2.longitude }, { e: 'TRUCK-NESTED', p: 'lat', v: pOut2.latitude }] }),
      { receivedAt: 2000 },
    );
    geoRuntime.applyFrame(0.5, 2000);
    assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_geo_track_')).length, 1);

    // 断流静止期关闭 geoTrackEnabled：不来新报文也要立刻清理 LinesMesh
    nestedModel.telemetryBinding = normalizeTelemetryBindingComponent({
      ...nestedModel.telemetryBinding!,
      geoTrackEnabled: false,
    });
    geoRuntime.applyFrame(0.1, 2200);
    assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_geo_track_') && !m.isDisposed()).length, 0);

    // 下线/移除模型后自动清理 geofenceTracker 与 gisGeofenceAlarmStore
    activeEntries = [];
    geoRuntime.applyFrame(0.1, 2400);
    assert.equal(gisGeofenceAlarmStore.getSnapshot('nested_1'), null);

    geoRuntime.dispose();
  } finally {
    deviceTelemetryStore.clear();
    gisGeofenceAlarmStore.clear();
    scene.dispose();
    engine.dispose();
  }
});

test('P1-2：GisGeoTelemetrySimulator 零 Broker 采集目标并注入合法 GPS 报文', () => {
  deviceTelemetryStore.clear();
  setActiveTelemetryInputChannel('live');
  try {
    const doc = createEmptySceneDocument('GPS 试跑场景');
    const gisConfig = createDefaultSceneGisConfig(true);
    doc.sceneSettings.gis = gisConfig;
    doc.entityIds.push('truck_sim_1');
    doc.entities.truck_sim_1 = {
      id: 'truck_sim_1',
      name: '试跑卡车',
      isFolder: false,
      visible: true,
      locked: false,
      parentId: null,
      childrenIds: [],
      components: {
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        telemetryBinding: normalizeTelemetryBindingComponent({
          ...createDefaultTelemetryBinding('geo', 'z'),
          assetCode: 'SIM-TRUCK-1',
          coordinateMode: 'geo-wgs84',
          geoTrackEnabled: true,
          geoGeofenceAlarmEnabled: true,
        })!,
      },
    };

    const targets = collectGeoSimulatorTargets(doc);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].assetCode, 'SIM-TRUCK-1');

    const sim = new GisGeoTelemetrySimulator({ sceneDocument: doc, gisConfig, intervalMs: 5000 });
    try {
      const status = sim.start();
      assert.equal(status.running, true);
      assert.equal(status.targetCount, 1);
      assert.ok(status.tickCount >= 1);

      // 验证已向 deviceTelemetryStore 写入可读取的经纬度字段
      const sample = deviceTelemetryStore.getSnapshot('SIM-TRUCK-1', 'geo');
      assert.ok(sample);
      assert.equal(typeof sample.fields.lng, 'number');
      assert.equal(typeof sample.fields.lat, 'number');
    } finally {
      sim.dispose();
    }
  } finally {
    deviceTelemetryStore.clear();
  }
});

// ============================================================================
// 2. P0-6 + P1-1：视口面积量测、撤点、64 点上限提示与 3D 测量覆盖层
// ============================================================================

test('P0-6 + P1-1：视口 area 面积量测、撤点、切模式清点、64 点上限与 3D 覆盖层隔离释放', () => {
  const { engine, scene } = createHeadlessScene();
  const anchor = { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' as const };
  const makePick = (x: number, z: number) => ({
    localMeters: { x, y: 0, z },
    wgs84: localMetersToGeo(anchor, { x, y: 0, z }, 'WGS84'),
    gcj02: { longitude: 121.478, latitude: 31.228 },
  });

  try {
    stopGisViewportTool();
    setGisViewportToolMode('area');
    recordGisViewportPickedPoint(makePick(0, 0));
    recordGisViewportPickedPoint(makePick(100, 0));
    recordGisViewportPickedPoint(makePick(100, 100));
    recordGisViewportPickedPoint(makePick(0, 100));

    const areaSnap = getGisViewportToolSnapshot();
    assert.equal(areaSnap.mode, 'area');
    assert.equal(areaSnap.points.length, 4);
    assert.ok(Math.abs(areaSnap.areaSquareMeters - 10_000) < 60, `面积应约 10000 m²，实际 ${areaSnap.areaSquareMeters}`);
    assert.ok(Math.abs(areaSnap.perimeterMeters - 400) < 2, `周长应约 400 m，实际 ${areaSnap.perimeterMeters}`);

    // 3D 覆盖层同步并校验 editorOverlay / doNotSerialize 隔离契约
    const overlay = new GisViewportMeasureOverlay(scene);
    overlay.sync(areaSnap);
    const overlayMeshes = scene.meshes.filter((m) => (m.metadata as { gisMeasureOverlay?: boolean } | null)?.gisMeasureOverlay === true);
    assert.ok(overlayMeshes.length >= 6, '应包含 4 个顶点、1 条闭合折线与 1 个半透明填充面');
    for (const mesh of overlayMeshes) {
      assert.equal(mesh.doNotSerialize, true);
      assert.equal(mesh.isPickable, false);
      assert.equal(mesh.receiveShadows, false);
      assert.equal((mesh.metadata as { editorOverlay?: boolean }).editorOverlay, true);
    }

    // 撤点重算
    assert.equal(undoLastGisViewportPickedPoint(), true);
    assert.equal(getGisViewportToolSnapshot().points.length, 3);
    assert.ok(Math.abs(getGisViewportToolSnapshot().areaSquareMeters - 5_000) < 40);

    // 切换模式自动清点
    setGisViewportToolMode('measure');
    assert.equal(getGisViewportToolSnapshot().points.length, 0);

    // 超 64 点上限保留已有 64 点并设置明确 notice
    for (let i = 0; i < 66; i += 1) {
      recordGisViewportPickedPoint(makePick(i * 2, 0));
    }
    const capped = getGisViewportToolSnapshot();
    assert.equal(capped.points.length, 64);
    assert.ok(capped.notice && capped.notice.includes('64'));

    clearGisViewportToolPoints();
    assert.equal(getGisViewportToolSnapshot().points.length, 0);

    overlay.dispose();
    assert.equal(
      scene.meshes.filter((m) => (m.metadata as { gisMeasureOverlay?: boolean } | null)?.gisMeasureOverlay === true && !m.isDisposed()).length,
      0,
    );
  } finally {
    stopGisViewportTool();
    scene.dispose();
    engine.dispose();
  }
});

// ============================================================================
// 3. P0-7 + P1-4：底图退避重试、极端 minZoom 防卡死与工业滤镜配置
// ============================================================================

test('P0-7 + P1-4：极端 minZoom+大半径防冻结、404/5xx 退避重试与工业底图滤镜零漂移序列化', async () => {
  // 1. 极端配置（minZoom=18, radius=50km）在 < 150ms 内有界返回，不冻结主线程
  const defaultGis = createDefaultSceneGisConfig(true);
  const startMs = performance.now();
  const plan = computeBasemapTilePlan(
    { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' },
    {
      ...defaultGis.basemap,
      visible: true,
      crs: 'WGS84',
      radiusMeters: 50_000,
      minZoom: 18,
      maxZoom: 19,
    },
    { x: 0, y: 1500, z: -1500 },
    0.8,
    1080,
    96,
  );
  const elapsedMs = performance.now() - startMs;
  assert.ok(elapsedMs < 150, `极端瓦片计划耗时过长：${elapsedMs.toFixed(1)}ms`);
  assert.ok(plan.tiles.length > 0 && plan.tiles.length <= 96);

  // 2. 工业滤镜配置归一化与旧场景零写入
  const serializedDefault = serializeScene({
    ...createEmptySceneDocument('默认底图'),
    sceneSettings: { ...createEmptySceneDocument('默认底图').sceneSettings, gis: defaultGis },
  });
  assert.equal(serializedDefault.includes('filterPreset'), false);

  const styledGis = normalizeSceneGisConfig({
    ...defaultGis,
    basemap: { ...defaultGis.basemap, filterPreset: 'dark-tech', brightness: 1.15, contrast: 1.2 },
    tilesetLayers: [{ id: 'ts1', name: 'T1', visible: true, sourceKind: 'url', url: '/t/tileset.json', opacity: 0.75 }],
    vectorLayers: [{ id: 'v1', name: 'V1', visible: true, sourceKind: 'inline', inlineGeoJson: '{}', pickable: true }],
  });
  assert.ok(styledGis);
  assert.equal(styledGis.basemap.filterPreset, 'dark-tech');
  assert.equal(styledGis.basemap.brightness, 1.15);
  assert.equal(styledGis.basemap.contrast, 1.2);
  assert.equal(styledGis.tilesetLayers[0].opacity, 0.75);
  assert.equal(styledGis.vectorLayers[0].pickable, true);

  // 3. 404 长冷却 vs 5xx 指数退避 + retryFailedTiles 立刻触发重试
  const { engine, scene } = createHeadlessScene();
  try {
    let loadAttempts = 0;
    let fakeNow = 100_000;
    const basemap = new GisBasemapRuntime(scene, {
      now: () => fakeNow,
      loadTileTexture: async () => {
        loadAttempts += 1;
        const err = new Error('HTTP 503') as Error & { httpStatus?: number };
        err.httpStatus = 503;
        throw err;
      },
    });
    basemap.sync(defaultGis.anchor, {
      ...defaultGis.basemap,
      visible: true,
      radiusMeters: 300,
      minZoom: 16,
      maxZoom: 16,
      opacity: 1,
      fadeEdgeRatio: 0,
      filterPreset: 'tech-blue',
    });
    basemap.updateForCamera(new Vector3(0, 80, -80), Vector3.Zero());
    await new Promise((r) => setTimeout(r, 30));
    const attemptsAfterFirst = loadAttempts;
    assert.ok(attemptsAfterFirst > 0);
    assert.ok(basemap.getMetrics().failedTileCount > 0);

    // 1 秒后尚在 5s 退避期内，不重复下载
    fakeNow += 1_000;
    basemap.updateForCamera(new Vector3(0, 80, -80), Vector3.Zero());
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(loadAttempts, attemptsAfterFirst);

    // 手动 retryFailedTiles 立即清空冷却重拉
    basemap.retryFailedTiles();
    basemap.updateForCamera(new Vector3(0, 80, -80), Vector3.Zero());
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(loadAttempts > attemptsAfterFirst);

    basemap.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

// ============================================================================
// 4. P0-8 ~ P0-10 + P1-3 + P1-6：3D Tiles 包围球/热更新/延迟加载 & GeoJSON 缓存/抽稀/拾取
// ============================================================================

test('P0-8/9/10 + P1-3/6：3D Tiles 包围球相机适配、延迟加载热更新、GLB 校验 & GeoJSON 缓存抽稀拾取', async () => {
  // 1. 无后缀/带 query GLB pluginExtension 与 glTF 1.0 魔数检测
  assert.equal(resolveTilesetContentPluginExtension('https://cdn.example.com/tile?id=1&token=abc', 'glb'), '.glb');
  assert.equal(resolveTilesetContentPluginExtension('https://cdn.example.com/tile/model.gltf?v=2', 'gltf'), '.gltf');
  const glb1 = new Uint8Array(12);
  new DataView(glb1.buffer).setUint32(0, 0x46546c67, true);
  new DataView(glb1.buffer).setUint32(4, 1, true);
  assert.equal(detectGlbVersion(glb1), 1);

  // 2. 纯 3D Tiles 隐藏底图时的动态包围球相机适配
  const { engine, scene } = createHeadlessScene();
  try {
    const cam = new ArcRotateCamera('arc', 0, 1.1, 120, Vector3.Zero(), scene);
    const gisHiddenBasemap = createDefaultSceneGisConfig(true);
    gisHiddenBasemap.basemap.visible = false;
    const camCtrl = createGisCameraViewDistanceController(cam, 500);
    camCtrl.setGisConfig(gisHiddenBasemap);
    camCtrl.setDynamicExtentMeters(12_000);
    assert.ok((cam.upperRadiusLimit ?? 0) >= 12_000, '隐藏底图加载大范围 3D Tiles 应自动抬升 upperRadiusLimit');
    assert.ok(cam.maxZ >= 12_000, '隐藏底图加载大范围 3D Tiles 应自动抬升 maxZ');

    // 3. 3D Tiles 延迟加载（visible=false 不拉取）、包围球导出与 SSE/缓存/opacity 热更新零重拉
    let tilesetFetchCount = 0;
    const tilesetRuntime = new GisTilesetLayerRuntime(scene, {
      fetchTilesetJson: async () => {
        tilesetFetchCount += 1;
        return {
          asset: { version: '1.0' },
          geometricError: 100,
          root: {
            boundingVolume: { sphere: [100, 0, 200, 500] },
            geometricError: 10,
          },
        };
      },
    });
    const hiddenLayer = {
      id: 'ts-lazy',
      name: '懒加载倾斜摄影',
      visible: false,
      sourceKind: 'url' as const,
      url: 'https://tiles.example.com/tileset.json',
      sourceUpAxis: 'y-up' as const,
      geoAlignMode: 'local-origin' as const,
      offsetMeters: { x: 0, y: 0, z: 0 },
      yawDegrees: 0,
      scale: 1,
      maxScreenSpaceError: 16,
      maxCacheMiB: 256,
      opacity: 1,
    };
    tilesetRuntime.sync(gisHiddenBasemap.anchor, [hiddenLayer]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tilesetFetchCount, 0, 'visible=false 必须延迟加载');

    tilesetRuntime.sync(gisHiddenBasemap.anchor, [{ ...hiddenLayer, visible: true }]);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(tilesetFetchCount, 1);

    const bounds = tilesetRuntime.getLayerWorldBounds('ts-lazy');
    assert.ok(bounds && bounds.radiusMeters >= 500);
    assert.ok(tilesetRuntime.getAllVisibleWorldExtentMeters() >= 500);

    // 热更新 SSE、缓存与不透明度不重新请求 tileset.json
    tilesetRuntime.sync(gisHiddenBasemap.anchor, [{
      ...hiddenLayer,
      visible: true,
      maxScreenSpaceError: 8,
      maxCacheMiB: 128,
      opacity: 0.65,
    }]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tilesetFetchCount, 1);
    tilesetRuntime.dispose();

    // 4. ExternalTileset3DController 暴露根包围球与非标准格式(.i3dm)校验
    const ctrl = new ExternalTileset3DController(scene, {
      fetchTilesetJson: async () => ({
        asset: { version: '1.0' },
        geometricError: 50,
        root: {
          boundingVolume: { sphere: [0, 0, 0, 40] },
          geometricError: 0,
          content: { uri: 'tile.i3dm' },
        },
      }),
    });
    await ctrl.loadTilesetFromUrl('https://tiles.example.com/tileset.json');
    assert.ok(ctrl.getRootBoundingSphere());
    ctrl.dispose();

    // 5. GeoJSON 缓存投影改样式零重拉、内洞围栏、轮廓描边、大顶点数抽稀与 pickable 反查
    const bigRing: Array<{ x: number; z: number }> = [];
    for (let i = 0; i < 600; i += 1) {
      const a = (i / 600) * Math.PI * 2;
      bigRing.push({ x: Math.cos(a) * 100, z: Math.sin(a) * 100 });
    }
    const simplified = simplifyPolygonRingForTriangulation(bigRing, 256);
    assert.ok(simplified.length <= 256 && simplified.length >= 16);

    let vectorFetchCount = 0;
    const anchor = gisHiddenBasemap.anchor;
    const sw = localMetersToGeo(anchor, { x: -30, y: 0, z: -30 }, 'WGS84');
    const ne = localMetersToGeo(anchor, { x: 30, y: 0, z: 30 }, 'WGS84');
    const hSw = localMetersToGeo(anchor, { x: -8, y: 0, z: -8 }, 'WGS84');
    const hNe = localMetersToGeo(anchor, { x: 8, y: 0, z: 8 }, 'WGS84');
    const geoJsonBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { name: '1号主厂房', areaCode: 'BLDG-A1' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [sw.longitude, sw.latitude],
              [ne.longitude, sw.latitude],
              [ne.longitude, ne.latitude],
              [sw.longitude, ne.latitude],
              [sw.longitude, sw.latitude],
            ],
            [
              [hSw.longitude, hSw.latitude],
              [hNe.longitude, hSw.latitude],
              [hNe.longitude, hNe.latitude],
              [hSw.longitude, hNe.latitude],
              [hSw.longitude, hSw.latitude],
            ],
          ],
        },
      }],
    });
    const vectorRuntime = new GisVectorLayerRuntime(scene, {
      fetchText: async () => {
        vectorFetchCount += 1;
        return geoJsonBody;
      },
    });
    const baseVectorLayer = {
      id: 'vec-1',
      name: '厂房区划',
      visible: true,
      sourceKind: 'url' as const,
      sourceUrl: 'https://vec.example.com/zones.geojson',
      crs: 'WGS84' as const,
      elevationOffsetMeters: 0,
      pickable: true,
      style: {
        pointColor: '#38bdf8',
        pointSizeMeters: 2,
        showPointLabel: false,
        lineColor: '#22d3ee',
        lineWidthMeters: 1,
        lineElevationMeters: 0.1,
        polygonMode: 'light-wall-fence' as const,
        polygonColor: '#22d3ee',
        polygonOpacity: 0.55,
        defaultExtrudeHeightMeters: 8,
      },
    };
    vectorRuntime.sync(anchor, [baseVectorLayer]);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(vectorFetchCount, 1);

    // 内洞光墙围栏合批于单 Mesh：4 条外环边 + 4 条内洞边 = 8 条边 × 4 顶点 = 32 顶点
    const wallMesh = scene.meshes.find((m) => m.name === '__gis_poly_wall_vec-1');
    assert.ok(wallMesh, '应生成光墙围栏网格');
    assert.equal(wallMesh.getTotalVertices(), 32, 'light-wall-fence 应同时合批外环与内洞围栏墙体');

    // 切换为 extrude 改色不重新 fetch，自动生成轮廓描边并支持 pickable 属性反查
    vectorRuntime.sync(anchor, [{
      ...baseVectorLayer,
      style: { ...baseVectorLayer.style, polygonMode: 'extrude', polygonColor: '#f59e0b' },
    }]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(vectorFetchCount, 1, '仅改样式不得重复 fetch GeoJSON');
    assert.ok(scene.meshes.some((m) => m.name === '__gis_poly_extrude_outline_vec-1'), 'extrude 模式应生成轮廓描边');

    const pickableMesh = scene.meshes.find((m) => m.isPickable && (m.metadata as { gisVectorFeature?: boolean } | null)?.gisVectorFeature === true);
    assert.ok(pickableMesh);
    const picked = vectorRuntime.resolvePickedFeature(pickableMesh, { x: 0, y: 1, z: 0 });
    assert.ok(picked);
    assert.equal(picked.layerName, '厂房区划');
    assert.equal(picked.properties.areaCode, 'BLDG-A1');

    vectorRuntime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

// ============================================================================
// 5. P0-11 + P1-7：GisFlyInOpeningRuntime 默认锚点不硬写死、模式切换与标签 2D 避让
// ============================================================================

test('P0-11 + P1-7：飞入开场默认留空跟随场景锚点、支持切回 package、飞线标签 2D 避让', () => {
  const def = createDefaultSceneOpeningGisFlyIn();
  assert.equal(def.targetLongitude, undefined);
  assert.equal(def.targetLatitude, undefined);

  const pkg = normalizeSceneOpeningConfig({ template: 'package', enabled: false });
  assert.ok(pkg);
  assert.equal(pkg.template, 'package');

  // 密集重叠的 4 个飞线中文标签经过 2D 避让后两两互不重叠
  const boxes = layoutFlightLabelsWithoutOverlap(
    [
      { name: '北京总部', anchorX: 400, anchorY: 300, textWidth: 70, textHeight: 18 },
      { name: '天津港', anchorX: 405, anchorY: 302, textWidth: 60, textHeight: 18 },
      { name: '雄安新区', anchorX: 402, anchorY: 304, textWidth: 70, textHeight: 18 },
      { name: '石家庄中心', anchorX: 408, anchorY: 301, textWidth: 82, textHeight: 18 },
    ],
    { x: 640, y: 360 },
    { width: 1280, height: 720 },
  );
  assert.equal(boxes.length, 4);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = !(
        a.x + a.width <= b.x
        || b.x + b.width <= a.x
        || a.y + a.height <= b.y
        || b.y + b.height <= a.y
      );
      assert.equal(overlap, false, `标签 ${a.name} 与 ${b.name} 存在重叠`);
    }
  }
});

// ============================================================================
// 6. P0-12/13 + P1-5：中台双态 URL、ApiResult 校验、focusGeoPoint ACK/暂存/脉冲信标与围栏上报
// ============================================================================

test('P0-12/13 + P1-5：中台双态 URL、ApiResult 严格校验、focusGeoPoint ACK/暂存/信标与围栏上报', async () => {
  // 1. 双态 URL：桌面预览态拼 platformBaseUrl；发布态保持站内相对路径并适配反代前缀
  assert.equal(normalizeGisPlatformBaseUrl('http://192.168.1.10:8000/'), 'http://192.168.1.10:8000');
  assert.equal(
    resolveGisRuntimeUrl('/api/v1/gis/layers/1/tiles/{z}/{x}/{y}.png', 'http://127.0.0.1:5173/', 'http://192.168.1.10:8000'),
    'http://192.168.1.10:8000/api/v1/gis/layers/1/tiles/{z}/{x}/{y}.png',
  );
  assert.equal(
    resolveGisRuntimeUrl('/api/v1/gis/layers/1/tiles/{z}/{x}/{y}.png', 'https://twin.company.com/cdp/digital-twin/p1/index.html'),
    '/cdp/api/v1/gis/layers/1/tiles/{z}/{x}/{y}.png',
  );
  assert.throws(
    () => parseGisPublicLayerOptionsResponse({ code: 40101, message: '未登录或令牌失效' }),
    /未登录或令牌失效/,
  );

  // 2. focusGeoPoint 暂存 + command.result ACK + 信标触发 + 围栏事件上报
  const parentWindow = {};
  let dispatchMessage: ((event: DigitalTwinMessageEvent) => void) | null = null;
  const posted: Array<Record<string, unknown>> = [];
  const controller = new DigitalTwinInteractionController({
    parentWindow,
    viewerOrigin: 'https://twin.example.com',
    subscribeToMessages: (listener) => {
      dispatchMessage = listener;
      return () => { dispatchMessage = null; };
    },
    postToParent: (msg) => { posted.push(msg as unknown as Record<string, unknown>); },
  });

  // 先建立 host.hello 握手，但暂不调用 markViewerReady，验证 focusGeoPoint 暂存
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId: 'sess-geo',
      type: 'host.hello',
    },
  });
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId: 'sess-geo',
      requestId: 'req-queued',
      type: DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
      payload: { longitude: 121.475, latitude: 31.231, radiusMeters: 90, label: '暂存门岗' },
    },
  });

  const anchor = { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' as const };
  let activeAnchor: typeof anchor | null = anchor;
  const focusedBounds: DigitalTwinFocusBounds[] = [];
  const beacons: Array<{ label?: string; radiusMeters: number }> = [];

  controller.markViewerReady({
    hardwareGpuVerified: true,
    assetIndex: { byCode: new Map(), ambiguousCodes: new Set() },
    slotIndex: { byLocatorEntityId: new Map() },
    getFocusBounds: () => null,
    focusOnBounds: (bounds) => { focusedBounds.push(bounds); },
    triggerTargetClick: () => undefined,
    cancelCameraTransition: () => false,
    setExternalHighlightEntityIds: () => undefined,
    setExternalSlotHighlight: () => undefined,
    clearExternalHighlight: () => undefined,
    getPatrolPhase: () => 'idle',
    pausePatrol: () => undefined,
    notifyCameraChangedWhilePaused: () => undefined,
    getGisAnchor: () => activeAnchor,
    showGeoFocusBeacon: (opts) => { beacons.push({ label: opts.label, radiusMeters: opts.radiusMeters }); },
  });

  await new Promise((r) => setTimeout(r, 25));
  assert.equal(focusedBounds.length, 1);
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].label, '暂存门岗');
  assert.ok(posted.some((m) => m.type === 'command.result' && m.requestId === 'req-queued' && m.ok === true));

  // GIS_DISABLED ACK
  activeAnchor = null;
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId: 'sess-geo',
      requestId: 'req-disabled',
      type: DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
      payload: { longitude: 121.475, latitude: 31.231 },
    },
  });
  assert.ok(posted.some((m) => (
    m.type === 'command.result'
    && m.requestId === 'req-disabled'
    && m.ok === false
    && (m.error as { code?: string } | undefined)?.code === 'GIS_DISABLED'
  )));

  // INVALID_PAYLOAD ACK
  activeAnchor = anchor;
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: {
      channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
      version: DIGITAL_TWIN_BRIDGE_VERSION,
      sessionId: 'sess-geo',
      requestId: 'req-invalid',
      type: DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
      payload: { longitude: 999, latitude: 31.231 },
    },
  });
  assert.ok(posted.some((m) => (
    m.type === 'command.result'
    && m.requestId === 'req-invalid'
    && m.ok === false
    && (m.error as { code?: string } | undefined)?.code === 'INVALID_PAYLOAD'
  )));

  // 电子围栏事件上报
  const sent = controller.emitGeofenceTransition({
    kind: 'exit',
    deviceKey: 'truck_1',
    assetCode: 'TRUCK-01',
    fenceId: 'fence-1',
    fenceName: '作业区',
    fenceSource: 'geojson',
    timestampMs: 123456,
    position: { x: 50, z: 20 },
    breached: true,
    insideFenceIds: [],
    insideFenceNames: [],
  });
  assert.equal(sent, true);
  assert.ok(posted.some((m) => m.type === DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE));
  controller.dispose();

  // 3. GisGeoFocusBeaconController 8 秒生命周期、替换与清理
  const { engine, scene } = createHeadlessScene();
  try {
    const beacon = new GisGeoFocusBeaconController(scene);
    beacon.show({ position: { x: 10, y: 0, z: 20 }, label: '点位A', radiusMeters: 60, durationMs: 8000 }, 1000);
    assert.equal(beacon.isActive(), true);
    const meshes1 = scene.meshes.filter((m) => (m.metadata as { gisGeoFocusBeacon?: boolean } | null)?.gisGeoFocusBeacon === true);
    assert.ok(meshes1.length >= 4);
    for (const m of meshes1) {
      assert.equal(m.doNotSerialize, true);
      assert.equal(m.isPickable, false);
    }
    // 新聚焦自动替换旧信标
    beacon.show({ position: { x: 30, y: 0, z: 40 }, label: '点位B', radiusMeters: 60, durationMs: 8000 }, 2000);
    assert.equal(beacon.isActive(), true);
    // 8 秒后到期自动释放
    beacon.stepAnimation(10_500);
    assert.equal(beacon.isActive(), false);
    assert.equal(
      scene.meshes.filter((m) => (m.metadata as { gisGeoFocusBeacon?: boolean } | null)?.gisGeoFocusBeacon === true && !m.isDisposed()).length,
      0,
    );
    beacon.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('GIS 面板内置可折叠使用说明与全流程图标 Tip，且运行预览态保持可查看', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createRequire } = await import('node:module');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const ts = (await import('typescript')).default;

  const req = createRequire(import.meta.url);

  async function compileTsxModule(relativePath: string, mocks: Record<string, unknown>) {
    const source = await readFile(new URL(relativePath, import.meta.url), 'utf8');
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const mod: { exports: Record<string, unknown> } = { exports: {} };
    new Function('require', 'module', 'exports', transpiled)(
      (id: string) => (id in mocks ? mocks[id] : req(id)),
      mod,
      mod.exports,
    );
    return mod.exports;
  }

  const helpTipExports = await compileTsxModule('../../src/editor/ui/HelpTip.tsx', {
    './HelpTip.css': {},
  });
  const HelpTip = helpTipExports.HelpTip as React.ComponentType<{
    label: string;
    title?: string;
    children: React.ReactNode;
    variant?: 'info' | 'help';
  }>;

  // 1. HelpTip 无障碍与原生 Popover 契约
  const tipHtml = renderToStaticMarkup(
    React.createElement(HelpTip, { label: '测试提示', title: '提示标题' }, '提示正文'),
  );
  assert.match(tipHtml, /aria-label="测试提示"/);
  assert.match(tipHtml, /aria-expanded="false"/);
  assert.match(tipHtml, /popovertarget="help-tip-/i);
  assert.match(tipHtml, /popovertargetaction="show"/i);
  assert.match(tipHtml, /role="tooltip"/);
  assert.match(tipHtml, /popover="(auto|hint)"/);
  assert.ok(tipHtml.includes('提示标题'));
  assert.ok(tipHtml.includes('提示正文'));
  assert.doesNotMatch(tipHtml, /\bdisabled\b/);

  // 2. SceneGisPanel：未启用 GIS + 运行预览态仍显示可折叠「GIS 使用说明」与非禁用图标 Tip
  const collapsibleExports = await compileTsxModule('../../src/editor/ui/CollapsibleFieldset.tsx', {
    './CollapsibleFieldset.css': {},
  });
  const sceneGisModel = await import('../../src/editor/model/sceneGis.ts');
  const sceneGisPresets = await import('../../src/editor/model/sceneGisPresets.ts');
  const sceneGisFenceExtract = await import('../../src/editor/model/sceneGisFenceExtract.ts');
  const sceneGisPlatformLayers = await import('../../src/editor/model/sceneGisPlatformLayers.ts');
  const geoTransform = await import('../../electron/shared/geoTransform.ts');
  const editorAssetUrl = await import('../../src/runtime/assets/editorAssetUrl.ts');
  const gisViewportToolState = await import('../../src/editor/panels/gisViewportToolState.ts');

  const createStoreMock = (gisConfig: unknown, runtimeMode: 'edit' | 'preview') => {
    const storeState = {
      scene: { sceneSettings: { gis: gisConfig } },
      runtimeMode,
      environmentRuntimeSnapshot: { bounds: null },
      updateSceneGisConfig: () => {},
      syncSceneGisSolarAngles: () => {},
      createLightWallFencesFromGisPolygons: () => 0,
      pushLog: () => {},
    };
    return {
      useEditorStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
    };
  };

  const renderGisPanel = async (gisConfig: unknown, runtimeMode: 'edit' | 'preview') => {
    const panelExports = await compileTsxModule('../../src/editor/panels/SceneGisPanel.tsx', {
      '../model/sceneGis': sceneGisModel,
      '../model/sceneGisPresets': sceneGisPresets,
      '../model/sceneGisFenceExtract': sceneGisFenceExtract,
      '../model/sceneGisPlatformLayers': sceneGisPlatformLayers,
      '../../../electron/shared/geoTransform.ts': geoTransform,
      '../../runtime/assets/editorAssetUrl': editorAssetUrl,
      '../store/editorStore': createStoreMock(gisConfig, runtimeMode),
      '../ui/CollapsibleFieldset': collapsibleExports,
      '../ui/HelpTip': helpTipExports,
      './gisViewportToolState': gisViewportToolState,
      './SceneGisPanel.css': {},
    });
    const SceneGisPanel = panelExports.SceneGisPanel as React.ComponentType<{ readOnly?: boolean }>;
    return renderToStaticMarkup(React.createElement(SceneGisPanel, { readOnly: runtimeMode === 'preview' }));
  };

  const previewDisabledHtml = await renderGisPanel(undefined, 'preview');
  assert.match(previewDisabledHtml, /<details class="gis-guide-details">/);
  assert.ok(previewDisabledHtml.includes('GIS 使用说明'));
  assert.ok(previewDisabledHtml.includes('4 步上手'));
  assert.ok(previewDisabledHtml.includes('发布防踩坑'));
  assert.match(previewDisabledHtml, /aria-label="启用 GIS 融合说明"/);
  assert.match(previewDisabledHtml, /aria-label="视口地理测量工具说明"/);
  // 图标 Tip 按钮在预览只读态也不应被 disabled，保证随时可点开查看说明
  assert.doesNotMatch(previewDisabledHtml, /class="help-tip-trigger[^"]*"[^>]*disabled/);

  // 3. 启用 GIS 且含 3D Tiles 与 GeoJSON 图层时，各分区与关键参数均展示对应图标 Tip
  const enabledConfig = createDefaultSceneGisConfig(true);
  enabledConfig.tilesetLayers = [
    {
      id: 'ts-1',
      name: '周边倾斜摄影',
      visible: true,
      sourceKind: 'local-file',
      url: 'editor-asset://local/park/tileset.json',
      geoAlignMode: 'auto-anchor',
      sourceUpAxis: 'z-up',
      offsetMeters: { x: 0, y: 0, z: 0 },
      yawDegrees: 0,
      scale: 1,
      maxScreenSpaceError: 16,
      maxCacheMiB: 256,
    },
  ];
  enabledConfig.vectorLayers = [
    {
      id: 'vec-1',
      name: '园区围栏',
      visible: true,
      sourceKind: 'url',
      sourceUrl: '/api/v1/gis/layers/1/geojson',
      crs: 'WGS84',
      elevationOffsetMeters: 0.1,
      style: { ...sceneGisModel.DEFAULT_GIS_VECTOR_LAYER_STYLE },
    },
  ];
  const enabledHtml = await renderGisPanel(enabledConfig, 'edit');
  for (const label of [
    '地理锚点说明',
    '一键试跑 GPS 轨迹说明',
    '锚点坐标系说明',
    '正北偏角 (°)说明',
    '从中台选择 GIS 图层说明',
    '瓦片底图说明',
    '瓦片来源模式说明',
    '工业色调滤镜说明',
    '底图地基挖洞说明',
    '3D Tiles 倾斜摄影说明',
    '发布态 URL说明',
    'SSE 误差阈值说明',
    '倾斜摄影地基压平说明',
    'GeoJSON 矢量图层说明',
    '允许点击查属性说明',
    '面渲染模式说明',
    '转为独立光墙围栏说明',
  ]) {
    assert.ok(enabledHtml.includes(`aria-label="${label}"`), `缺少图标 Tip：${label}`);
  }

  // 4. TelemetryGeoFieldsEditor 室外 GPS 定位图标 Tip
  const telemetryGeoExports = await compileTsxModule('../../src/editor/panels/TelemetryGeoFieldsEditor.tsx', {
    '../ui/HelpTip': helpTipExports,
  });
  const TelemetryGeoFieldsEditor = telemetryGeoExports.TelemetryGeoFieldsEditor as React.ComponentType<{
    coordinateMode?: 'local-meters' | 'geo-wgs84' | 'geo-gcj02';
    geoFields?: Record<string, string>;
    geoTrackEnabled?: boolean;
    geoGeofenceAlarmEnabled?: boolean;
    sceneGisEnabled: boolean;
    disabled: boolean;
    onChange: () => void;
  }>;
  const geoFieldsHtml = renderToStaticMarkup(
    React.createElement(TelemetryGeoFieldsEditor, {
      coordinateMode: 'geo-wgs84',
      geoFields: undefined,
      geoTrackEnabled: true,
      geoGeofenceAlarmEnabled: true,
      sceneGisEnabled: true,
      disabled: false,
      onChange: () => {},
    }),
  );
  for (const label of [
    '室外定位坐标系说明',
    'GPS 经纬度与航向字段映射说明',
    '航向字段说明',
    '运行时轨迹尾迹说明',
    '电子围栏越界告警说明',
  ]) {
    assert.ok(geoFieldsHtml.includes(`aria-label="${label}"`), `室外 GPS 表单缺少图标 Tip：${label}`);
  }
});
