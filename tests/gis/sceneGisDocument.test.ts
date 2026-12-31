import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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
  { createEmptySceneDocument, createPoiEffectEntity },
  { deserializeScene, hasSceneDocumentChanges, serializeScene },
  {
    createDefaultSceneGisConfig,
    isSafeGisUrl,
    normalizeSceneGisConfig,
  },
  { extractGeoJsonPolygonsForLightWallFence },
  { createCommandHistory, executeCommand, redoCommand, undoCommand },
  {
    createLightWallFencesFromGisCommand,
    syncSceneGisSolarAnglesCommand,
    updateSceneGisCommand,
  },
  { sanitizeLightWallFence, validateLightWallPoints },
] = await Promise.all([
  import('../../src/editor/model/SceneDocument.ts'),
  import('../../src/editor/project/SceneSerializer.ts'),
  import('../../src/editor/model/sceneGis.ts'),
  import('../../src/editor/model/sceneGisFenceExtract.ts'),
  import('../../src/editor/commands/CommandHistory.ts'),
  import('../../src/editor/commands/sceneGisCommands.ts'),
  import('../../src/editor/model/lightWallFence.ts'),
]);
hooks.deregister();

test('旧场景缺失 sceneSettings.gis 时绝不补写字段且不产生虚假脏状态', () => {
  const emptyDoc = createEmptySceneDocument('旧仓库场景');
  assert.equal(emptyDoc.sceneSettings.gis, undefined);

  const serialized = serializeScene(emptyDoc);
  const parsedRaw = JSON.parse(serialized) as { scene: { sceneSettings: Record<string, unknown> } };
  assert.equal('gis' in parsedRaw.scene.sceneSettings, false);

  const reloaded = deserializeScene(serialized);
  assert.equal(reloaded.sceneSettings.gis, undefined);
  assert.equal(hasSceneDocumentChanges(reloaded, serialized), false);
});

test('启用 GIS 后完整序列化/反序列化一致且严格清洗非法 URL/协议/路径穿越', () => {
  assert.equal(isSafeGisUrl('https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png'), true);
  assert.equal(isSafeGisUrl('http://10.0.0.8:8080/tiles/{z}/{x}/{y}.png'), true);
  assert.equal(isSafeGisUrl('/tiles/{z}/{x}/{y}.png'), true);
  assert.equal(isSafeGisUrl('./gis/park.geojson'), true);
  assert.equal(isSafeGisUrl('editor-asset://local/C%3A%2Ftiles', { allowEditorAsset: true }), true);
  assert.equal(isSafeGisUrl('editor-asset://local/C%3A%2Ftiles', { allowEditorAsset: false }), false);

  // 危险协议与路径穿越必须拒绝
  assert.equal(isSafeGisUrl('javascript:alert(1)'), false);
  assert.equal(isSafeGisUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeGisUrl('file:///C:/Windows/System32/drivers/etc/hosts'), false);
  assert.equal(isSafeGisUrl('//evil.example.com/tiles/{z}/{x}/{y}.png'), false);
  assert.equal(isSafeGisUrl('/tiles/../../etc/passwd'), false);
  assert.equal(isSafeGisUrl('https://example.com/tiles/%2e%2e/secret'), false);
  assert.equal(isSafeGisUrl('https://example.com/tiles\r\nInjected: 1'), false);
  // editor-asset://local/ 同样必须阻断解码后与未解码路径穿越
  assert.equal(isSafeGisUrl('editor-asset://local/C%3A%2Ftiles%2F..%2F..%2FWindows%2Fwin.ini', { allowEditorAsset: true }), false);
  assert.equal(isSafeGisUrl('editor-asset://local/C%3A%2Ftiles%2F%252e%252e%2Fsecret', { allowEditorAsset: true }), false);

  const dirty = normalizeSceneGisConfig({
    version: 1,
    enabled: true,
    anchor: { longitude: 999, latitude: -999, altitudeMeters: 12, northYawDegrees: 30, crs: 'GCJ02' },
    basemap: {
      visible: true,
      providerKind: 'online-xyz',
      urlTemplate: 'javascript:evil()',
      publishedUrlTemplate: 'file:///C:/bad',
      crs: 'WGS84',
      minZoom: 18,
      maxZoom: 10,
      tileSize: 512,
      elevationOffsetMeters: -0.05,
      opacity: 1.8,
      radiusMeters: 3000,
      fadeEdgeRatio: 0.9,
    },
    tilesetLayers: [
      {
        id: 'ts-1',
        name: '园区倾斜摄影',
        visible: true,
        sourceKind: 'url',
        url: 'https://gis.internal/park/tileset.json',
        sourceUpAxis: 'z-up',
        geoAlignMode: 'auto-anchor',
        offsetMeters: { x: 1, y: -2, z: 3 },
        yawDegrees: 15,
        scale: 1,
        maxScreenSpaceError: 12,
        maxCacheMiB: 256,
      },
      {
        id: 'ts-1', // 重复 ID 应自动去重
        name: '非法协议图层',
        visible: true,
        sourceKind: 'url',
        url: 'javascript:void(0)',
      },
    ],
    vectorLayers: [
      {
        id: 'vec-1',
        name: '建筑白模',
        visible: true,
        sourceKind: 'url',
        sourceUrl: '/gis/buildings.geojson',
        crs: 'WGS84',
        elevationOffsetMeters: 0,
        style: { polygonMode: 'extrude', polygonColor: '#3B82F6', defaultExtrudeHeightMeters: 18 },
      },
    ],
  });

  assert.ok(dirty);
  assert.equal(dirty.anchor.longitude, 180);
  assert.ok(dirty.anchor.latitude > -86 && dirty.anchor.latitude < -85);
  assert.equal(dirty.basemap.urlTemplate, '');
  assert.equal(dirty.basemap.publishedUrlTemplate, undefined);
  assert.equal(dirty.basemap.maxZoom, 18);
  assert.equal(dirty.basemap.opacity, 1);
  assert.equal(dirty.basemap.fadeEdgeRatio, 0.6);
  assert.equal(dirty.tilesetLayers.length, 2);
  assert.notEqual(dirty.tilesetLayers[0].id, dirty.tilesetLayers[1].id);
  assert.equal(dirty.tilesetLayers[1].url, '');
  assert.equal(dirty.vectorLayers[0].style.polygonColor, '#3b82f6');

  const doc = createEmptySceneDocument('GIS园区场景');
  doc.sceneSettings.gis = dirty;
  const serialized = serializeScene(doc);
  const reloaded = deserializeScene(serialized);
  assert.deepEqual(reloaded.sceneSettings.gis, dirty);
  assert.equal(hasSceneDocumentChanges(reloaded, serialized), false);
});

test('GIS 命令栈 Undo/Redo 严格隔离且不篡改其余设置', () => {
  const initial = createEmptySceneDocument('撤销测试');
  const initialCameraViewDist = initial.sceneSettings.camera.viewDistance;
  const history0 = createCommandHistory();

  const enabledGis = createDefaultSceneGisConfig(true);
  enabledGis.anchor.longitude = 121.5;
  enabledGis.anchor.latitude = 31.25;

  const step1 = executeCommand(
    initial,
    history0,
    updateSceneGisCommand(initial.sceneSettings.gis, enabledGis, '启用 GIS'),
  );
  assert.equal(step1.scene.sceneSettings.gis?.enabled, true);
  assert.equal(step1.scene.sceneSettings.camera.viewDistance, initialCameraViewDist);

  // 同步真实太阳角后撤销，验证仅恢复光照配置而保留 GIS
  const beforeAz = step1.scene.sceneSettings.lighting.main.azimuthDegrees;
  const step2 = executeCommand(
    step1.scene,
    step1.history,
    syncSceneGisSolarAnglesCommand(182.5, 68.4),
  );
  assert.equal(step2.scene.sceneSettings.lighting.main.azimuthDegrees, 182.5);
  assert.equal(step2.scene.sceneSettings.lighting.main.elevationDegrees, 68.4);

  const undoSolar = undoCommand(step2.scene, step2.history);
  assert.equal(undoSolar.scene.sceneSettings.lighting.main.azimuthDegrees, beforeAz);
  assert.equal(undoSolar.scene.sceneSettings.gis?.enabled, true);

  // 继续撤销 GIS 启用，恢复为 undefined
  const undoGis = undoCommand(undoSolar.scene, undoSolar.history);
  assert.equal(undoGis.scene.sceneSettings.gis, undefined);

  // 重做
  const redoGis = redoCommand(undoGis.scene, undoGis.history);
  assert.equal(redoGis.scene.sceneSettings.gis?.enabled, true);
  assert.equal(redoGis.scene.sceneSettings.gis?.anchor.longitude, 121.5);
});

test('GeoJSON 面一键提取并创建可撤销 LightWallFence 实体', () => {
  const anchor = {
    longitude: 121.4737,
    latitude: 31.2304,
    altitudeMeters: 0,
    northYawDegrees: 0,
    crs: 'WGS84' as const,
  };
  const geoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '东区围栏' },
        geometry: {
          type: 'Polygon',
          coordinates: [[
            [121.4735, 31.2302],
            [121.4739, 31.2302],
            [121.4739, 31.2306],
            [121.4735, 31.2306],
            [121.4735, 31.2302],
          ]],
        },
      },
    ],
  });

  const extracted = extractGeoJsonPolygonsForLightWallFence(geoJson, anchor, 'WGS84');
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].name, '东区围栏');
  assert.equal(validateLightWallPoints(extracted[0].points), null);

  const entity = createPoiEffectEntity('light-wall-fence', {
    x: extracted[0].center.x,
    y: 0,
    z: extracted[0].center.z,
  });
  entity.name = extracted[0].name;
  entity.components.poiEffect!.lightWall = sanitizeLightWallFence({
    height: 8,
    opacity: 0.75,
    points: [...extracted[0].points],
  });

  const doc0 = createEmptySceneDocument('围栏测试');
  const hist0 = createCommandHistory();
  const added = executeCommand(doc0, hist0, createLightWallFencesFromGisCommand([entity]));
  assert.equal(added.scene.entityIds.includes(entity.id), true);
  assert.equal(added.scene.entities[entity.id].name, '东区围栏');

  const undone = undoCommand(added.scene, added.history);
  assert.equal(undone.scene.entityIds.includes(entity.id), false);
});
