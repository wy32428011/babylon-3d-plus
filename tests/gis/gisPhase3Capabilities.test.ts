import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { GeofencePolygon, GeofenceTransitionEvent } from '../../src/runtime/babylon/gis/gisGeofenceEvaluator.ts';
import type { DigitalTwinFocusBounds, DigitalTwinMessageEvent } from '../../src/player/DigitalTwinInteractionController.ts';
import type { HistoryReplayRuntimeHost } from '../../src/player/history/HistoryReplayController.ts';
import type { HistoryReadApi } from '../../src/player/history/historyReadContract.ts';
import type { ModelRuntimeEntry } from '../../src/runtime/babylon/scene-runtime/sceneRuntimeTypes.ts';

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
  { geoToLocalMeters, localMetersToGeo, wgs84ToGcj02 },
  { createDefaultSceneGisConfig },
  { createOpeningPublishPlan },
  {
    GisGeofenceTracker,
    collectLightWallFenceGeofences,
    gisGeofenceAlarmStore,
    isPointInGeofencePolygon,
    isPointInRing2D,
  },
  {
    computeGeoHeadingDegreesFromDisplacement,
    computeSceneHeadingRadiansFromDisplacement,
    extractGeoTelemetrySample,
    geoHeadingDegreesToModelYawRadians,
    projectGeoTelemetrySampleToLocal,
    resolveShortestYawRadians,
    smoothYawRadians,
  },
  { GisGeoTelemetryRuntime },
  { GisVectorLayerRuntime },
  { computeGisFlyInTimelineFrame, projectLngLatToMercator01 },
  {
    createDefaultSceneOpeningGisFlyIn,
    normalizeSceneOpeningAnimation,
    normalizeSceneOpeningConfig,
    resolveGisFlyInTarget,
    resolvePackageOpeningSettings,
    resolveRunnableOpeningSettings,
  },
  {
    applyPlatformLayerOptionToSceneGis,
    classifyPlatformGisLayerType,
    normalizeGisPublicLayerOptions,
    resolvePlatformBasemapTemplateUrl,
  },
  {
    DIGITAL_TWIN_BRIDGE_CHANNEL,
    DIGITAL_TWIN_BRIDGE_VERSION,
    DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
    DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE,
    parseDigitalTwinFocusGeoPointMessage,
  },
  { RuntimeClock },
  { deviceTelemetryStore, ingestDeviceTelemetryMessage, setActiveTelemetryInputChannel },
  { createEmptySceneDocument, createPoiEffectEntity },
  { deserializeScene, hasSceneDocumentChanges, serializeScene },
  { createDefaultDeviceSpawner, sanitizeDeviceSpawnerComponent },
  { createDefaultTelemetryBinding, normalizeTelemetryBindingComponent },
  { createCommandHistory, executeCommand, redoCommand, undoCommand },
  { updateSceneOpeningAnimationCommand },
  { DigitalTwinInteractionController },
  { HistoryReplayController, normalizeHistoryReplayMqttPayload },
] = await Promise.all([
  import('../../electron/shared/geoTransform.ts'),
  import('../../electron/shared/sceneGisContract.ts'),
  import('../../electron/shared/openingPublishPlan.ts'),
  import('../../src/runtime/babylon/gis/gisGeofenceEvaluator.ts'),
  import('../../src/runtime/babylon/gis/gisGeoTelemetryDrive.ts'),
  import('../../src/runtime/babylon/gis/GisGeoTelemetryRuntime.ts'),
  import('../../src/runtime/babylon/gis/GisVectorLayerRuntime.ts'),
  import('../../src/runtime/opening/GisFlyInOpeningRuntime.ts'),
  import('../../src/editor/model/sceneOpeningAnimation.ts'),
  import('../../src/editor/model/sceneGisPlatformLayers.ts'),
  import('../../src/player/digitalTwinInteractionProtocol.ts'),
  import('../../src/runtime/clock/RuntimeClock.ts'),
  import('../../src/runtime/mqtt/deviceTelemetry.ts'),
  import('../../src/editor/model/SceneDocument.ts'),
  import('../../src/editor/project/SceneSerializer.ts'),
  import('../../src/editor/model/deviceSpawner.ts'),
  import('../../src/editor/model/telemetryBinding.ts'),
  import('../../src/editor/commands/CommandHistory.ts'),
  import('../../src/editor/commands/sceneOpeningAnimationCommands.ts'),
  import('../../src/player/DigitalTwinInteractionController.ts'),
  import('../../src/player/history/HistoryReplayController.ts'),
]);
hooks.deregister();

function createHeadlessScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 60, -60), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  return { engine, scene };
}

function createFakeGeoModel(
  scene: Scene,
  options: {
    assetCode: string;
    deviceType?: string;
    coordinateMode: 'geo-wgs84' | 'geo-gcj02';
    geoFields?: { longitude?: string; latitude?: string; altitude?: string; heading?: string; speed?: string };
    geoTrackEnabled?: boolean;
    geoGeofenceAlarmEnabled?: boolean;
    modelForwardAxis?: 'x' | '-x' | 'z' | '-z';
  },
): ModelRuntimeEntry {
  const root = new TransformNode(`geo_model_${options.assetCode}`, scene);
  const contentRoot = new TransformNode(`geo_model_${options.assetCode}_content`, scene);
  contentRoot.parent = root;
  const binding = normalizeTelemetryBindingComponent({
    ...createDefaultTelemetryBinding(options.deviceType ?? 'agv', options.modelForwardAxis ?? 'z'),
    assetCode: options.assetCode,
    coordinateMode: options.coordinateMode,
    ...(options.geoFields ? { geoFields: options.geoFields } : {}),
    ...(options.geoTrackEnabled ? { geoTrackEnabled: true } : {}),
    ...(options.geoGeofenceAlarmEnabled ? { geoGeofenceAlarmEnabled: true } : {}),
  });
  assert.ok(binding, '创建模拟 GPS 遥测绑定不应失败');
  return {
    sourceUrl: '/mock/vehicle.glb',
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
    assetHandle: {
      url: '/mock/vehicle.glb',
      rootNode: contentRoot,
      meshes: [],
      dispose: () => undefined,
    } as unknown as ModelRuntimeEntry['assetHandle'],
    meshes: [],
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
    stackerTelemetryReady: true,
    telemetryPreviewBaseline: null,
  };
}

// ============================================================================
// 1. 室外 GPS / 北斗遥测模型、坐标换算、自动朝向推算与电子围栏告警
// ============================================================================

test('DeviceSpawner 与 TelemetryBinding GPS 坐标配置：旧场景零漂移、新配置无损序列化', () => {
  // 默认/本地米制不写入额外字段
  const defaultSpawner = createDefaultDeviceSpawner();
  assert.equal('coordinateMode' in defaultSpawner, false);
  const sanitizedLocal = sanitizeDeviceSpawnerComponent({
    ...defaultSpawner,
    coordinateMode: 'local-meters',
    geoTrackEnabled: false,
    geoGeofenceAlarmEnabled: false,
  });
  assert.ok(sanitizedLocal);
  assert.equal('coordinateMode' in sanitizedLocal, false);
  assert.equal('geoFields' in sanitizedLocal, false);
  assert.equal('geoTrackEnabled' in sanitizedLocal, false);
  assert.equal('geoGeofenceAlarmEnabled' in sanitizedLocal, false);

  const defaultBinding = createDefaultTelemetryBinding('agv');
  const normalizedLocalBinding = normalizeTelemetryBindingComponent({
    ...defaultBinding,
    coordinateMode: 'local-meters',
  });
  assert.ok(normalizedLocalBinding);
  assert.equal('coordinateMode' in normalizedLocalBinding, false);

  // 启用 GPS 配置后完整序列化往返
  const doc = createEmptySceneDocument('室外园区GPS');
  doc.sceneSettings.gis = createDefaultSceneGisConfig(true);
  doc.entityIds.push('spawner_gps_1');
  doc.entities.spawner_gps_1 = {
    id: 'spawner_gps_1',
    name: '室外运输车产生器',
    isFolder: false,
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
      deviceSpawner: {
        spawnerCode: 'YARD_TRUCKS',
        templateEntityId: null,
        timeoutSeconds: 45,
        templateRules: [],
        coordinateMode: 'geo-wgs84',
        geoFields: { longitude: 'gps_lon', latitude: 'gps_lat', altitude: 'gps_alt', heading: 'course', speed: 'spd' },
        geoTrackEnabled: true,
        geoGeofenceAlarmEnabled: true,
      },
      telemetryBinding: normalizeTelemetryBindingComponent({
        ...createDefaultTelemetryBinding('agv', 'z'),
        assetCode: 'TRUCK-STATIC-01',
        coordinateMode: 'geo-gcj02',
        geoFields: { longitude: 'lon', latitude: 'lat', heading: 'bearing' },
        geoTrackEnabled: true,
        geoGeofenceAlarmEnabled: true,
      })!,
    },
  };

  const json = serializeScene(doc);
  const reloaded = deserializeScene(json);
  const spawner = reloaded.entities.spawner_gps_1?.components.deviceSpawner;
  assert.ok(spawner);
  assert.equal(spawner.coordinateMode, 'geo-wgs84');
  assert.deepEqual(spawner.geoFields, {
    longitude: 'gps_lon',
    latitude: 'gps_lat',
    altitude: 'gps_alt',
    heading: 'course',
    speed: 'spd',
  });
  assert.equal(spawner.geoTrackEnabled, true);
  assert.equal(spawner.geoGeofenceAlarmEnabled, true);
  const bindingReloaded = reloaded.entities.spawner_gps_1?.components.telemetryBinding;
  assert.ok(bindingReloaded);
  assert.equal(bindingReloaded.coordinateMode, 'geo-gcj02');
  assert.deepEqual(bindingReloaded.geoFields, { longitude: 'lon', latitude: 'lat', heading: 'bearing' });
  assert.equal(bindingReloaded.geoTrackEnabled, true);
  assert.equal(bindingReloaded.geoGeofenceAlarmEnabled, true);
  assert.equal(hasSceneDocumentChanges(reloaded, json), false);
});

test('GPS 坐标投影、自定义别名字段、四向模型朝向与位移防抖航向推算', () => {
  const anchor = {
    longitude: 121.4737,
    latitude: 31.2304,
    altitudeMeters: 10,
    northYawDegrees: 0,
    crs: 'WGS84' as const,
  };

  // 默认别名（lon/lat/alt/course/speed）与 GCJ-02 纠偏投影一致
  const expectedLocal = { x: 120, y: 5, z: 80 };
  const expectedGeoWgs = localMetersToGeo(anchor, expectedLocal, 'WGS84');
  const expectedGeoGcj = wgs84ToGcj02(expectedGeoWgs.longitude, expectedGeoWgs.latitude);

  const sampleGcj = extractGeoTelemetrySample(
    { lon: expectedGeoGcj.longitude, lat: expectedGeoGcj.latitude, alt: expectedGeoWgs.altitudeMeters, course: 90, speed: 6.5 },
    'geo-gcj02',
  );
  assert.ok(sampleGcj);
  const projected = projectGeoTelemetrySampleToLocal(anchor, sampleGcj, 0);
  assert.ok(Math.abs(projected.x - expectedLocal.x) < 0.05);
  assert.ok(Math.abs(projected.z - expectedLocal.z) < 0.05);
  assert.ok(Math.abs(projected.y - expectedLocal.y) < 0.05);

  // 自定义字段映射优先于默认别名
  const customSample = extractGeoTelemetrySample(
    { myLng: 121.48, myLat: 31.24, lng: 0, lat: 0 },
    'geo-wgs84',
    { longitude: 'myLng', latitude: 'myLat' },
  );
  assert.ok(customSample);
  assert.equal(customSample.longitude, 121.48);
  assert.equal(customSample.latitude, 31.24);

  // 非法经纬度拒绝
  assert.equal(extractGeoTelemetrySample({ lng: 999, lat: 31 }, 'geo-wgs84'), null);
  assert.equal(extractGeoTelemetrySample({ lng: 121, lat: -89 }, 'geo-wgs84'), null);

  // 地理真北顺时针航向角换算 Babylon 左手系 rotation.y（0°=正北+Z，90°=正东+X）
  assert.ok(Math.abs(geoHeadingDegreesToModelYawRadians(0, 0, 'z') - 0) < 1e-6);
  assert.ok(Math.abs(geoHeadingDegreesToModelYawRadians(90, 0, 'z') - Math.PI * 0.5) < 1e-6);
  assert.ok(Math.abs(geoHeadingDegreesToModelYawRadians(90, 0, 'x') - 0) < 1e-6);
  assert.ok(Math.abs(geoHeadingDegreesToModelYawRadians(90, 30, 'z') - (60 * Math.PI) / 180) < 1e-6);

  // 位移推算航向与防静止抖动阈值
  assert.equal(computeSceneHeadingRadiansFromDisplacement({ x: 0, z: 0 }, { x: 0.05, z: 0.05 }, 0.2), null);
  const eastDeg = computeGeoHeadingDegreesFromDisplacement({ x: 0, z: 0 }, { x: 10, z: 0 }, 0, 0.2);
  assert.ok(eastDeg !== null && Math.abs(eastDeg - 90) < 1e-6);
  const northDeg = computeGeoHeadingDegreesFromDisplacement({ x: 0, z: 0 }, { x: 0, z: 10 }, 0, 0.2);
  assert.ok(northDeg !== null && Math.abs(northDeg - 0) < 1e-6);

  // 最短弧角平滑避免 ±π 翻转
  const nearPi = Math.PI - 0.1;
  const wrappedTarget = -Math.PI + 0.1;
  const shortest = resolveShortestYawRadians(wrappedTarget, nearPi);
  assert.ok(Math.abs(shortest - (Math.PI + 0.1)) < 1e-6);
  const smoothed = smoothYawRadians(nearPi, wrappedTarget, 0.5);
  assert.ok(Math.abs(smoothed - Math.PI) < 1e-6);
});

test('gisGeofenceEvaluator：射线法含凹多边形/内洞、LightWallFence 轮廓采集与进出边沿事件', () => {
  // 带凹口 U 形多边形
  const uShape = [
    { x: 0, z: 0 },
    { x: 20, z: 0 },
    { x: 20, z: 20 },
    { x: 14, z: 20 },
    { x: 14, z: 8 },
    { x: 6, z: 8 },
    { x: 6, z: 20 },
    { x: 0, z: 20 },
  ];
  assert.equal(isPointInRing2D({ x: 3, z: 15 }, uShape), true);
  assert.equal(isPointInRing2D({ x: 10, z: 15 }, uShape), false); // 位于凹槽外部
  assert.equal(isPointInRing2D({ x: 10, z: 4 }, uShape), true);
  assert.equal(isPointInRing2D({ x: 0, z: 10 }, uShape), true); // 边上点

  // 带内洞围栏多边形
  const donutFence: GeofencePolygon = {
    id: 'fence-donut',
    name: '核心禁区环',
    source: 'geojson',
    outer: [
      { x: -50, z: -50 },
      { x: 50, z: -50 },
      { x: 50, z: 50 },
      { x: -50, z: 50 },
    ],
    holes: [[
      { x: -10, z: -10 },
      { x: 10, z: -10 },
      { x: 10, z: 10 },
      { x: -10, z: 10 },
    ]],
  };
  assert.equal(isPointInGeofencePolygon({ x: 25, z: 0 }, donutFence), true);
  assert.equal(isPointInGeofencePolygon({ x: 0, z: 0 }, donutFence), false); // 落在内洞中

  // 边沿事件追踪器：进入 → 停留在内（无重复事件）→ 越界离开（exit + breached）
  const tracker = new GisGeofenceTracker();
  const res1 = tracker.evaluate('dev-1', 'TRUCK-01', { x: 25, z: 0 }, [donutFence], 1000);
  assert.equal(res1.insideAny, true);
  assert.equal(res1.breached, false);
  assert.equal(res1.transitions.length, 1);
  assert.equal(res1.transitions[0].kind, 'enter');

  const res2 = tracker.evaluate('dev-1', 'TRUCK-01', { x: 30, z: 5 }, [donutFence], 2000);
  assert.equal(res2.transitions.length, 0);
  assert.equal(res2.breached, false);

  const res3 = tracker.evaluate('dev-1', 'TRUCK-01', { x: 80, z: 0 }, [donutFence], 3000);
  assert.equal(res3.insideAny, false);
  assert.equal(res3.breached, true);
  assert.equal(res3.transitions.length, 1);
  assert.equal(res3.transitions[0].kind, 'exit');
  assert.equal(res3.transitions[0].fenceId, 'fence-donut');

  // LightWallFence 实体世界变换轮廓采集（含平移 + 2x 缩放）
  const doc = createEmptySceneDocument('围栏采集测试');
  const fenceEntity = createPoiEffectEntity('light-wall-fence', { x: 100, y: 0, z: 200 });
  fenceEntity.name = '东门光墙围栏';
  fenceEntity.components.transform.scale = { x: 2, y: 1, z: 2 };
  fenceEntity.components.poiEffect!.lightWall = {
    height: 4,
    opacity: 0.75,
    points: [
      { x: -5, z: -5 },
      { x: 5, z: -5 },
      { x: 5, z: 5 },
      { x: -5, z: 5 },
    ],
  };
  doc.entityIds.push(fenceEntity.id);
  doc.entities[fenceEntity.id] = fenceEntity;

  const collected = collectLightWallFenceGeofences(doc);
  assert.equal(collected.length, 1);
  assert.equal(collected[0].source, 'light-wall-fence');
  assert.equal(isPointInGeofencePolygon({ x: 108, z: 208 }, collected[0]), true);
  assert.equal(isPointInGeofencePolygon({ x: 112, z: 208 }, collected[0]), false);
});

test('GisGeoTelemetryRuntime：NullEngine 实时 GPS 驱动、自动航向、轨迹尾迹与 GeoJSON 围栏越界告警', () => {
  const { engine, scene } = createHeadlessScene();
  deviceTelemetryStore.clear();
  gisGeofenceAlarmStore.clear();
  setActiveTelemetryInputChannel('live');

  try {
    const gisConfig = createDefaultSceneGisConfig(true);
    gisConfig.anchor = {
      longitude: 121.4737,
      latitude: 31.2304,
      altitudeMeters: 0,
      northYawDegrees: 0,
      crs: 'WGS84',
    };

    // 构建一个以锚点为中心约 ±40m 的 GeoJSON 围栏面
    const sw = localMetersToGeo(gisConfig.anchor, { x: -40, y: 0, z: -40 }, 'WGS84');
    const ne = localMetersToGeo(gisConfig.anchor, { x: 40, y: 0, z: 40 }, 'WGS84');
    const vectorRuntime = new GisVectorLayerRuntime(scene);
    vectorRuntime.sync(gisConfig.anchor, [{
      id: 'yard-fence',
      name: '作业围栏区',
      visible: true,
      sourceKind: 'inline',
      inlineGeoJson: JSON.stringify({
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: { name: '装卸区电子围栏' },
          geometry: {
            type: 'Polygon',
            coordinates: [[
              [sw.longitude, sw.latitude],
              [ne.longitude, sw.latitude],
              [ne.longitude, ne.latitude],
              [sw.longitude, ne.latitude],
              [sw.longitude, sw.latitude],
            ]],
          },
        }],
      }),
      crs: 'WGS84',
      elevationOffsetMeters: 0,
      style: {
        pointColor: '#38bdf8',
        pointSizeMeters: 2,
        showPointLabel: false,
        lineColor: '#22d3ee',
        lineWidthMeters: 1,
        lineElevationMeters: 0.1,
        polygonMode: 'light-wall-fence',
        polygonColor: '#22d3ee',
        polygonOpacity: 0.6,
        defaultExtrudeHeightMeters: 6,
      },
    }]);

    const model = createFakeGeoModel(scene, {
      assetCode: 'TRUCK-01',
      deviceType: 'agv',
      coordinateMode: 'geo-wgs84',
      geoTrackEnabled: true,
      geoGeofenceAlarmEnabled: true,
      modelForwardAxis: 'z',
    });

    const events: GeofenceTransitionEvent[] = [];
    const logs: string[] = [];
    const geoRuntime = new GisGeoTelemetryRuntime(scene, {
      getSceneGisConfig: () => gisConfig,
      getDocument: () => null,
      getGeoJsonGeofencePolygons: () => vectorRuntime.getGeofencePolygons(),
      collectModels: () => [{ entityId: 'truck_1', model }],
      pushLog: (msg) => logs.push(msg),
      onGeofenceEvent: (event) => events.push(event),
    });

    // 采样 1：位于围栏内部 (0, 0)
    const p1 = localMetersToGeo(gisConfig.anchor, { x: 0, y: 0, z: 0 }, 'WGS84');
    ingestDeviceTelemetryMessage(
      'dt/factory/logistics/agv/TRUCK-01/twindatadriven/joint',
      JSON.stringify({
        ts: 1000,
        seq: 1,
        data: [
          { e: 'TRUCK-01', p: 'lng', v: p1.longitude },
          { e: 'TRUCK-01', p: 'lat', v: p1.latitude },
        ],
      }),
      { receivedAt: 1000 },
    );
    geoRuntime.applyFrame(0.5, 1000);
    assert.ok(Math.abs(model.root.position.x) < 0.05);
    assert.ok(Math.abs(model.root.position.z) < 0.05);
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, 'enter');
    assert.equal(events[0].fenceName, '装卸区电子围栏');
    assert.equal(gisGeofenceAlarmStore.getSnapshot('truck_1')?.breached, false);

    // 采样 2：向正东驶出围栏到 (60, 0)，不带 heading，应自动推算朝向 +X（rotation.y ≈ π/2）并触发越界告警与轨迹尾迹
    const p2 = localMetersToGeo(gisConfig.anchor, { x: 60, y: 0, z: 0 }, 'WGS84');
    ingestDeviceTelemetryMessage(
      'dt/factory/logistics/agv/TRUCK-01/twindatadriven/joint',
      JSON.stringify({
        ts: 2000,
        seq: 2,
        data: [
          { e: 'TRUCK-01', p: 'lng', v: p2.longitude },
          { e: 'TRUCK-01', p: 'lat', v: p2.latitude },
        ],
      }),
      { receivedAt: 2000 },
    );
    geoRuntime.applyFrame(1.0, 2000);
    assert.ok(Math.abs(model.root.position.x - 60) < 0.1);
    assert.ok(model.root.rotation.y > 0.5 && model.root.rotation.y <= Math.PI * 0.5 + 0.05);
    assert.equal(events.length, 2);
    assert.equal(events[1].kind, 'exit');
    assert.equal(gisGeofenceAlarmStore.getSnapshot('truck_1')?.breached, true);
    assert.ok(logs.some((line) => line.includes('越界离开') && line.includes('TRUCK-01')));

    // 验证轨迹 LinesMesh 已生成且不参与拾取，dispose 后零残留
    const trackMeshes = scene.meshes.filter((m) => m.name.startsWith('__gis_geo_track_'));
    assert.equal(trackMeshes.length, 1);
    assert.equal(trackMeshes[0].isPickable, false);

    geoRuntime.dispose();
    vectorRuntime.dispose();
    assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_geo_track_') && !m.isDisposed()).length, 0);
    assert.equal(gisGeofenceAlarmStore.getSnapshot('truck_1'), null);
  } finally {
    deviceTelemetryStore.clear();
    gisGeofenceAlarmStore.clear();
    scene.dispose();
    engine.dispose();
  }
});

// ============================================================================
// 2. 时光回溯 v2 GPS 快照无缝还原轨迹与朝向
// ============================================================================

test('时光回溯 v2：扁平 GPS 快照归一化与 HistoryReplayController 预热快进无缝还原位姿与朝向', async () => {
  const { engine, scene } = createHeadlessScene();
  deviceTelemetryStore.clear();
  setActiveTelemetryInputChannel('live');

  try {
    const topic = 'dt/factory/logistics/agv/TRUCK-H1/twindatadriven/joint';
    // 验证扁平 GPS JSON 自动适配为标准 EPV 报文
    const adapted = normalizeHistoryReplayMqttPayload(
      topic,
      JSON.stringify({ ts: 10_000, seq: 1, lng: 121.4737, lat: 31.2304, alt: 2.5, speed: 4.5 }),
      { kind: 'epv' },
    );
    const parsedAdapted = JSON.parse(adapted) as { ts: number; seq: number; data: Array<{ p: string; v: unknown }> };
    assert.equal(parsedAdapted.ts, 10_000);
    assert.equal(parsedAdapted.seq, 1);
    assert.ok(parsedAdapted.data.some((item) => item.p === 'lng' && item.v === 121.4737));
    assert.ok(parsedAdapted.data.some((item) => item.p === 'lat' && item.v === 31.2304));

    // 验证标准 EPV 保持原样
    const epvRaw = JSON.stringify({ ts: 10_000, data: [{ e: 'TRUCK-H1', p: 'lng', v: 121.4737 }] });
    assert.equal(normalizeHistoryReplayMqttPayload(topic, epvRaw, { kind: 'epv' }), epvRaw);

    // 端到端模拟 HistoryReplayController Seek 还原室外 GPS 车辆轨迹与朝向
    const gisConfig = createDefaultSceneGisConfig(true);
    gisConfig.anchor = { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' };
    const model = createFakeGeoModel(scene, {
      assetCode: 'TRUCK-H1',
      deviceType: 'agv',
      coordinateMode: 'geo-wgs84',
      geoTrackEnabled: true,
      modelForwardAxis: 'z',
    });
    const geoRuntime = new GisGeoTelemetryRuntime(scene, {
      getSceneGisConfig: () => gisConfig,
      getDocument: () => null,
      getGeoJsonGeofencePolygons: () => [],
      collectModels: () => [{ entityId: 'truck_h1', model }],
      pushLog: () => undefined,
    });

    const pStart = localMetersToGeo(gisConfig.anchor, { x: 0, y: 0, z: 0 }, 'WGS84');
    const pMid = localMetersToGeo(gisConfig.anchor, { x: 0, y: 0, z: 25 }, 'WGS84');
    const pEnd = localMetersToGeo(gisConfig.anchor, { x: 0, y: 0, z: 50 }, 'WGS84');

    const clock = new RuntimeClock();
    const host: HistoryReplayRuntimeHost = {
      runtimeClock: clock,
      prepareHistoryReplay: async () => undefined,
      enterHistoryReplay: (initialMs) => {
        clock.enterReplay(initialMs, true, 1);
        setActiveTelemetryInputChannel('replay');
      },
      exitHistoryReplay: async () => {
        clock.exitReplay();
        geoRuntime.reset();
        deviceTelemetryStore.clear();
        setActiveTelemetryInputChannel('live');
      },
      resetHistoryReplayState: () => {
        geoRuntime.reset();
        deviceTelemetryStore.clear();
      },
      stepHistoryReplayFrame: (deltaSeconds, nowMs) => {
        geoRuntime.applyFrame(deltaSeconds, nowMs, { replayReadOnly: true });
      },
      applyHistoricalInventorySnapshot: () => undefined,
    };

    const api: HistoryReadApi = {
      coverage: async () => ({
        projectId: 'p1',
        range: { from: 1000, to: 10_000 },
        sourceName: '测试录制',
        sourceQuality: 'exact',
        earliestMs: 1000,
        queryableThrough: 10_000,
        publishedVersionId: '1',
        gaps: [],
        versionBoundaries: [],
        events: [],
      }),
      keyframe: async () => ({
        projectId: 'p1',
        requestedAt: 1000,
        keyframeAt: 1000,
        publishedVersionId: '1',
        deviceFrames: [{
          kind: 'mqtt',
          at: 1000,
          seq: '1',
          topic,
          payload: JSON.stringify({ ts: 1000, seq: 1, lng: pStart.longitude, lat: pStart.latitude }),
        }],
        inventoryRecords: null,
      }),
      streamEvents: async () => ({
        projectId: 'p1',
        from: 1000,
        to: 10_000,
        nextCursor: null,
        hasMore: false,
        items: [
          {
            kind: 'mqtt',
            at: 2000,
            seq: '2',
            topic,
            payload: JSON.stringify({ ts: 2000, seq: 2, lng: pMid.longitude, lat: pMid.latitude }),
          },
          {
            kind: 'mqtt',
            at: 3000,
            seq: '3',
            topic,
            payload: JSON.stringify({ ts: 3000, seq: 3, lng: pEnd.longitude, lat: pEnd.latitude }),
          },
        ],
      }),
    };

    const controller = new HistoryReplayController({
      api,
      host,
      projectId: 'p1',
      preRollSeconds: 10,
    });
    await controller.openRange({ from: 1000, to: 10_000 }, 4000);
    // 经过 [1000, 4000] 预热快进，车辆应精确到达 (0, 0, 50) 且车头朝正北 (+Z, rotation.y ≈ 0)
    assert.ok(Math.abs(model.root.position.x) < 0.1);
    assert.ok(Math.abs(model.root.position.z - 50) < 0.1);
    assert.ok(Math.abs(model.root.rotation.y) < 0.05);
    assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_geo_track_')).length, 1);

    await controller.returnLive();
    controller.dispose();
    geoRuntime.dispose();
    assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_geo_track_') && !m.isDisposed()).length, 0);
  } finally {
    setActiveTelemetryInputChannel('live');
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  }
});

// ============================================================================
// 3. 动态地理飞行下钻开场（'gis-fly-in' 模板）
// ============================================================================

test('gis-fly-in 开场模型、自动锚点复用、旧模板零回归、序列化撤销与发布透传', async () => {
  // 旧模板零回归
  const legacy = { enabled: true, template: 'reference-huishan' as const };
  assert.equal(resolvePackageOpeningSettings(legacy).enabled, false);
  assert.equal(resolveRunnableOpeningSettings(legacy).enabled, false);

  // 默认配置与自动复用 sceneSettings.gis.anchor
  const flyInDefaults = createDefaultSceneOpeningGisFlyIn();
  assert.equal(flyInDefaults.targetLongitude, undefined);
  const resolvedFromAnchor = resolveGisFlyInTarget(flyInDefaults, {
    longitude: 120.3123,
    latitude: 31.4911,
    crs: 'GCJ02',
  });
  assert.equal(resolvedFromAnchor.fromSceneAnchor, true);
  assert.equal(resolvedFromAnchor.longitude, 120.3123);
  assert.equal(resolvedFromAnchor.latitude, 31.4911);
  assert.equal(resolvedFromAnchor.crs, 'GCJ02');

  // 归一化与边界钳制
  const normalizedCfg = normalizeSceneOpeningConfig({
    template: 'gis-fly-in',
    enabled: true,
    gisFlyIn: {
      durationSeconds: 999,
      startAltitudeMeters: 100,
      targetLongitude: 121.5,
      targetLatitude: 31.2,
      crs: 'WGS84',
      title: '智慧港口',
      subtitle: '实时孪生',
      showFlights: true,
      flights: [
        { name: '北京', longitude: 116.4, latitude: 39.9 },
        { name: '非法点', longitude: 500, latitude: 20 },
      ],
      allowSkip: false,
      motionPreference: 'reduced',
    },
  });
  assert.ok(normalizedCfg);
  assert.equal(normalizedCfg.template, 'gis-fly-in');
  assert.equal(normalizedCfg.enabled, true);
  assert.equal(normalizedCfg.allowSkip, false);
  assert.equal(normalizedCfg.motionPreference, 'reduced');
  assert.equal(normalizedCfg.gisFlyIn?.durationSeconds, 60);
  assert.equal(normalizedCfg.gisFlyIn?.startAltitudeMeters, 500);
  assert.equal(normalizedCfg.gisFlyIn?.flights.length, 1);
  assert.equal(resolveRunnableOpeningSettings(normalizedCfg).enabled, true);

  // SceneSerializer 往返 + CommandHistory Undo/Redo
  const doc = createEmptySceneDocument('地理飞行开场测试');
  const history0 = createCommandHistory();
  const step1 = executeCommand(
    doc,
    history0,
    updateSceneOpeningAnimationCommand(doc.sceneSettings.openingAnimation, normalizedCfg),
  );
  const serialized = serializeScene(step1.scene);
  const reloaded = deserializeScene(serialized);
  assert.equal(reloaded.sceneSettings.openingAnimation?.template, 'gis-fly-in');
  assert.equal(reloaded.sceneSettings.openingAnimation?.gisFlyIn?.title, '智慧港口');
  assert.equal(hasSceneDocumentChanges(reloaded, serialized), false);

  const undone = undoCommand(step1.scene, step1.history);
  assert.equal(undone.scene.sceneSettings.openingAnimation, undefined);
  const redone = redoCommand(undone.scene, undone.history);
  assert.equal(redone.scene.sceneSettings.openingAnimation?.template, 'gis-fly-in');

  // SOURCE / DIST 发布计划透传（不误判为旧内置未迁移开场）
  const ac = new AbortController();
  const distEnabledPlan = await createOpeningPublishPlan(
    { scene: { sceneSettings: { openingAnimation: normalizedCfg } } },
    { mode: 'dist', signal: ac.signal, resolve: async () => null },
  );
  assert.equal(distEnabledPlan.warnings.length, 0);
  assert.equal(distEnabledPlan.scene.scene.sceneSettings.openingAnimation?.template, 'gis-fly-in');

  const distDisabledPlan = await createOpeningPublishPlan(
    { scene: { sceneSettings: { openingAnimation: { ...normalizedCfg, enabled: false } } } },
    { mode: 'dist', signal: ac.signal, resolve: async () => null },
  );
  assert.equal(distDisabledPlan.warnings.length, 0);
  assert.equal(distDisabledPlan.scene.scene.sceneSettings.openingAnimation, undefined);

  const sourcePlan = await createOpeningPublishPlan(
    { scene: { sceneSettings: { openingAnimation: { ...normalizedCfg, enabled: false } } } },
    { mode: 'source', signal: ac.signal, resolve: async () => null },
  );
  assert.equal(sourcePlan.warnings.length, 0);
  assert.equal((sourcePlan.scene.scene.sceneSettings.openingAnimation as { template?: string })?.template, 'gis-fly-in');
});

test('GisFlyInOpeningRuntime 时间轴阶段、Web Mercator 投影与减少动态模式', () => {
  const [mx0, my0] = projectLngLatToMercator01(0, 0);
  assert.ok(Math.abs(mx0 - 0.5) < 1e-6);
  assert.ok(Math.abs(my0 - 0.5) < 1e-6);

  const settings = createDefaultSceneOpeningGisFlyIn({ longitude: 121.4737, latitude: 31.2304, crs: 'WGS84' });
  settings.durationSeconds = 10;

  const f0 = computeGisFlyInTimelineFrame(0, settings, 31.2304, false);
  assert.equal(f0.stage, 'overview');
  assert.equal(f0.opacity, 1);

  const fMid = computeGisFlyInTimelineFrame(5.5, settings, 31.2304, false);
  assert.equal(fMid.stage, 'fly-in');
  assert.ok(fMid.zoom > f0.zoom);
  assert.ok(fMid.altitudeMeters < f0.altitudeMeters);

  const fHandoff = computeGisFlyInTimelineFrame(9.1, settings, 31.2304, false);
  assert.equal(fHandoff.stage, 'handoff');
  assert.equal(fHandoff.phase, 'handoff');
  assert.ok(fHandoff.opacity < 1 && fHandoff.opacity > 0);

  const fEnd = computeGisFlyInTimelineFrame(10, settings, 31.2304, false);
  assert.equal(fEnd.stage, 'complete');
  assert.equal(fEnd.phase, 'complete');
  assert.equal(fEnd.opacity, 0);

  // 减少动态偏好：短时长快速淡出
  const fReduced = computeGisFlyInTimelineFrame(0, settings, 31.2304, true);
  assert.ok(fReduced.totalDurationSeconds <= 1.5);
  assert.equal(normalizeSceneOpeningAnimation({ template: 'gis-fly-in', enabled: true }).template, 'gis-fly-in');
});

// ============================================================================
// 4. 跨仓大屏联动 focusGeoPoint 与中台 GIS 图层快捷拉取适配
// ============================================================================

test('focusGeoPoint 协议严格校验、启用 GIS 平滑聚焦并取消巡检、未启用 GIS 安全忽略', async () => {
  // 直发与标准信封双格式解析
  const direct = parseDigitalTwinFocusGeoPointMessage({
    type: DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE,
    longitude: 121.475,
    latitude: 31.231,
    altitudeMeters: 15,
    crs: 'WGS84',
    radiusMeters: 80,
    label: '1号门岗',
  });
  assert.ok(direct);
  assert.equal(direct.kind, 'direct');
  assert.equal(direct.payload.label, '1号门岗');

  const envelope = parseDigitalTwinFocusGeoPointMessage({
    channel: DIGITAL_TWIN_BRIDGE_CHANNEL,
    version: DIGITAL_TWIN_BRIDGE_VERSION,
    sessionId: 'sess-1',
    requestId: 'req-1',
    type: DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE,
    payload: { longitude: 121.475, latitude: 31.231, crs: 'GCJ02', radiusMeters: 40 },
  });
  assert.ok(envelope);
  assert.equal(envelope.kind, 'envelope');

  // 非法载荷拦截
  assert.equal(parseDigitalTwinFocusGeoPointMessage({ type: 'focusGeoPoint', longitude: 181, latitude: 31 }), null);
  assert.equal(parseDigitalTwinFocusGeoPointMessage({ type: 'focusGeoPoint', longitude: 121, latitude: -88 }), null);
  assert.equal(parseDigitalTwinFocusGeoPointMessage({ type: 'focusGeoPoint', longitude: 121, latitude: 31, radiusMeters: -5 }), null);
  assert.equal(parseDigitalTwinFocusGeoPointMessage({ type: 'focusGeoPoint', longitude: 121, latitude: 31, label: 'bad\nctrl' }), null);

  // Controller 实测：启用 GIS / 未启用 GIS / 非法经纬度
  const parentWindow = {};
  let dispatchMessage: ((event: DigitalTwinMessageEvent) => void) | null = null;
  const controller = new DigitalTwinInteractionController({
    parentWindow,
    viewerOrigin: 'https://twin.example.com',
    subscribeToMessages: (listener) => {
      dispatchMessage = listener;
      return () => { dispatchMessage = null; };
    },
    postToParent: () => undefined,
  });

  const anchor = { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' as const };
  let activeAnchor: typeof anchor | null = anchor;
  let patrolPaused = false;
  let occupyingCancelled = false;
  const focusedBounds: DigitalTwinFocusBounds[] = [];
  const diagnostics: string[] = [];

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
    getPatrolPhase: () => 'moving',
    pausePatrol: () => { patrolPaused = true; },
    notifyCameraChangedWhilePaused: () => undefined,
    getGisAnchor: () => activeAnchor,
    cancelOccupyingCameraModes: () => { occupyingCancelled = true; },
    onDiagnosticLog: (msg) => diagnostics.push(msg),
  });

  // 发送合法 focusGeoPoint
  const targetGeo = { longitude: 121.4757, latitude: 31.2314, altitudeMeters: 12, crs: 'WGS84' as const };
  const expectedLocal = geoToLocalMeters(anchor, targetGeo);
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: { type: 'focusGeoPoint', ...targetGeo, radiusMeters: 120, label: '变电站' },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(patrolPaused, true);
  assert.equal(occupyingCancelled, true);
  assert.equal(focusedBounds.length, 1);
  assert.ok(Math.abs(focusedBounds[0].center.x - expectedLocal.x) < 1e-4);
  assert.ok(Math.abs(focusedBounds[0].center.y - expectedLocal.y) < 1e-4);
  assert.ok(Math.abs(focusedBounds[0].center.z - expectedLocal.z) < 1e-4);
  assert.equal(focusedBounds[0].radiusMeters, 120);

  // 未启用 GIS 时安全忽略并记录诊断日志
  activeAnchor = null;
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: { type: 'focusGeoPoint', longitude: 121.47, latitude: 31.23 },
  });
  assert.equal(focusedBounds.length, 1);
  assert.ok(diagnostics.some((d) => d.includes('未启用 GIS')));

  // 非法经纬度安全忽略并记录诊断日志
  activeAnchor = anchor;
  dispatchMessage!({
    source: parentWindow,
    origin: 'https://twin.example.com',
    data: { type: 'focusGeoPoint', longitude: Number.NaN, latitude: 31.23 },
  });
  assert.equal(focusedBounds.length, 1);
  assert.ok(diagnostics.some((d) => d.includes('格式无效')));

  controller.dispose();
});

test('SceneGisPanel 中台 GIS 图层拉取归一化、危险协议拦截与一键填入', () => {
  const options = normalizeGisPublicLayerOptions({
    code: 0,
    data: [
      {
        id: '1900000000000000001',
        projectId: '1900000000000000099',
        name: '内网高清影像底图',
        layerType: 'XYZ_TILES',
        crs: 'WGS84',
        minZoom: 12,
        maxZoom: 19,
        tileFormat: 'webp',
        tmsFlipY: true,
        publicUrl: '/api/v1/gis/tiles/1900000000000000001/{z}/{x}/{y}.webp',
      },
      {
        id: '1900000000000000002',
        projectId: '1900000000000000099',
        name: '厂区倾斜摄影',
        layerType: 'TILESET_3D',
        crs: 'WGS84',
        minZoom: null,
        maxZoom: null,
        tileFormat: null,
        tmsFlipY: false,
        publicUrl: '/api/v1/gis/tilesets/1900000000000000002/tileset.json',
      },
      {
        id: '1900000000000000003',
        projectId: null,
        name: '园区电子围栏矢量',
        layerType: 'GEOJSON',
        crs: 'GCJ02',
        minZoom: null,
        maxZoom: null,
        tileFormat: null,
        tmsFlipY: false,
        publicUrl: '/api/v1/gis/vectors/1900000000000000003.geojson',
      },
      {
        id: '999',
        projectId: null,
        name: '恶意协议图层',
        layerType: 'GEOJSON',
        crs: 'WGS84',
        tmsFlipY: false,
        publicUrl: 'javascript:alert(1)',
      },
    ],
  });

  // 危险协议自动过滤，Long ID 严格保留字符串
  assert.equal(options.length, 3);
  assert.equal(options[0].id, '1900000000000000001');
  assert.equal(classifyPlatformGisLayerType(options[0].layerType), 'basemap');
  assert.equal(classifyPlatformGisLayerType(options[1].layerType), 'tileset');
  assert.equal(classifyPlatformGisLayerType(options[2].layerType), 'geojson');
  assert.equal(
    resolvePlatformBasemapTemplateUrl('/tiles/{z}/{x}/{y}.png', true),
    '/tiles/{z}/{x}/{-y}.png',
  );

  // 一键填入底图（含 platform-relative-xyz 与 TMS {-y}）、3D Tiles 与 GeoJSON
  let gis = createDefaultSceneGisConfig(true);
  const resBasemap = applyPlatformLayerOptionToSceneGis(gis, options[0]);
  gis = resBasemap.next;
  assert.equal(gis.basemap.providerKind, 'platform-relative-xyz');
  assert.equal(gis.basemap.urlTemplate, '/api/v1/gis/tiles/1900000000000000001/{z}/{x}/{-y}.webp');
  assert.equal(gis.basemap.tileExtension, 'webp');
  assert.equal(gis.basemap.minZoom, 12);
  assert.equal(gis.basemap.maxZoom, 19);

  const resTileset = applyPlatformLayerOptionToSceneGis(gis, options[1]);
  gis = resTileset.next;
  assert.equal(gis.tilesetLayers.length, 1);
  assert.equal(gis.tilesetLayers[0].url, '/api/v1/gis/tilesets/1900000000000000002/tileset.json');

  // 重复填入同一 URL 不产生重复图层
  const resTilesetDup = applyPlatformLayerOptionToSceneGis(gis, options[1]);
  assert.equal(resTilesetDup.next.tilesetLayers.length, 1);

  const resVector = applyPlatformLayerOptionToSceneGis(gis, options[2]);
  gis = resVector.next;
  assert.equal(gis.vectorLayers.length, 1);
  assert.equal(gis.vectorLayers[0].sourceUrl, '/api/v1/gis/vectors/1900000000000000003.geojson');
  assert.equal(gis.vectorLayers[0].crs, 'GCJ02');
});
