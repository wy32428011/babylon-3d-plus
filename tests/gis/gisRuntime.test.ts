import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  computeEcefToLocalMatrix,
  geodeticToEcef,
  localMetersToGeo,
} from '../../electron/shared/geoTransform.ts';
import {
  applyGisDeploymentMountPrefix,
  extractGisDeploymentMountPrefix,
  isSameOriginAsGisPage,
  resolveGisRuntimeUrl,
} from '../../electron/shared/gisRuntimeUrl.ts';
import { createDefaultSceneGisConfig } from '../../electron/shared/sceneGisContract.ts';
import { VramBudgetLedger } from '../../src/runtime/assets/vramBudgetLedger.ts';
import {
  GIS_CAMERA_MAX_FAR_CLIP_METERS,
  GIS_CAMERA_MAX_UPPER_RADIUS_METERS,
  computeArcRotateCameraDistanceFromOrigin,
  createGisCameraViewDistanceController,
  resolveEffectiveGisCameraLimits,
  resolveGisCoverageRadiusMeters,
  resolveSmoothedGisCameraMaxZ,
} from '../../src/runtime/babylon/gis/gisCameraAdaptation.ts';
import {
  applyDigitalTwinCameraControlStandard,
  syncDigitalTwinCameraPanScale,
} from '../../src/runtime/babylon/cameraControlStandard.ts';
import {
  summarizeLatestScenePerformanceGis,
  summarizeSceneGisMetrics,
} from '../../src/runtime/babylon/gis/gisPerformanceSummary.ts';
import { createEditorPerformanceRunSession } from '../../src/editor/runtime/editorPerformanceRunSession.ts';
import { startPlayerPerformanceSession } from '../../src/player/playerPerformanceDiagnostics.ts';
import {
  GisBasemapRuntime,
  buildCutoutEdgesUniformData,
  buildCutoutRectsFlatArray,
  computeBasemapTilePlan,
  resolveBasemapTileUrl,
} from '../../src/runtime/babylon/gis/GisBasemapRuntime.ts';
import {
  GisTilesetLayerRuntime,
  applyFlattenPolygonsToMesh,
  isPointInPolygon2D,
} from '../../src/runtime/babylon/gis/GisTilesetLayerRuntime.ts';
import {
  GisVectorLayerRuntime,
  parseAndProjectGeoJson,
  triangulatePolygonWithHoles,
} from '../../src/runtime/babylon/gis/GisVectorLayerRuntime.ts';
import { SceneGisRuntime } from '../../src/runtime/babylon/gis/SceneGisRuntime.ts';
import {
  ExternalTileset3DController,
  resolveTilesetChildUrl,
} from '../../src/runtime/babylon/streaming/ExternalTileset3DController.ts';

const electronStubHost = mkdtempSync(path.join(os.tmpdir(), 'zending-gis-electron-host-'));
after(() => rmSync(electronStubHost, { recursive: true, force: true }));

const electronStub = `data:text/javascript,${encodeURIComponent(
  `export const app={isPackaged:false,getPath:()=>${JSON.stringify(electronStubHost)},getAppPath:()=>process.cwd()}; export const dialog={},ipcMain={},net={},shell={},BrowserWindow={},protocol={},session={};`,
)}`;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return next(electronStub, context);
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
  {
    importGeoJsonFileIntoProject,
    inspectAndAuthorizeOfflineTileDirectory,
    inspectAndAuthorizeTilesetFile,
    readLocalGeoJsonAssetTexts,
    statLocalGeoJsonAssetUrls,
  },
  { prepareDeploymentExport },
  { buildDigitalTwinSourcePackage },
  { bindSourceResourceIntegrity },
  { relocateDataPlatformScene },
  { createEmptySceneDocument },
  { serializeScene },
  { ScenePerformanceMonitor },
  { ArcRotateCameraViewController },
  { createLazyGisCameraViewBridge, focusArcRotateCameraViewOnBounds },
] = await Promise.all([
  import('../../electron/ipc/gisAssetStore.ts'),
  import('../../electron/ipc/deploymentExportScene.ts'),
  import('../../electron/ipc/digitalTwinSourcePackage.ts'),
  import('../../electron/ipc/digitalTwinSourceResourcePlan.ts'),
  import('../../electron/ipc/dataPlatformSceneRelocation.ts'),
  import('../../src/editor/model/SceneDocument.ts'),
  import('../../src/editor/project/SceneSerializer.ts'),
  import('../../src/runtime/babylon/ScenePerformanceMonitor.ts'),
  import('../../src/runtime/babylon/ArcRotateCameraViewController.ts'),
  import('../../src/runtime/babylon/createEngine.ts'),
]);
hooks.deregister();

function createHeadlessScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 120, -120), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  return { engine, scene, camera };
}

function triangleArea2D(
  verts: readonly { x: number; z: number }[],
  indices: readonly number[],
): number {
  let total = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = verts[indices[i]];
    const b = verts[indices[i + 1]];
    const c = verts[indices[i + 2]];
    total += Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) * 0.5;
  }
  return total;
}

test('GisBasemapRuntime：四叉树 LOD 规划、挖洞数组、LRU 淘汰、VRAM 记账与 dispose 零泄漏', async () => {
  const { engine, scene } = createHeadlessScene();
  const ledger = new VramBudgetLedger({
    softLimitBytes: 1024 * 1024,
    hardLimitBytes: 2 * 1024 * 1024,
  });

  const config = createDefaultSceneGisConfig(true);
  config.basemap.minZoom = 12;
  config.basemap.maxZoom = 18;
  config.basemap.radiusMeters = 1500;
  config.basemap.cutoutPolygons = [[
    { x: -20, z: -15 },
    { x: 20, z: -15 },
    { x: 20, z: 15 },
    { x: -20, z: 15 },
  ]];

  const cutouts = buildCutoutRectsFlatArray(config.basemap.cutoutPolygons);
  assert.equal(cutouts.count, 1);
  assert.deepEqual(cutouts.flatVec4.slice(0, 4), [-20, -15, 20, 15]);

  // 离线本地目录 URL 拼接测试
  const offlineUrl = resolveBasemapTileUrl(
    {
      ...config.basemap,
      providerKind: 'offline-local-xyz',
      localRootUrl: 'editor-asset://local/C%3A%5Ctiles',
      tileExtension: 'webp',
    },
    15,
    27439,
    13358,
  );
  assert.ok(offlineUrl && offlineUrl.includes('15') && offlineUrl.includes('27439') && offlineUrl.includes('13358.webp'));

  // 规划上限保护
  const plan = computeBasemapTilePlan(
    config.anchor,
    config.basemap,
    { x: 0, y: 120, z: 0 },
    0.8,
    720,
    16,
  );
  assert.ok(plan.tiles.length > 0 && plan.tiles.length <= 16);

  let disposedTextures = 0;
  const basemapRuntime = new GisBasemapRuntime(scene, {
    maxConcurrentLoads: 4,
    maxCachedTiles: 4,
    maxCacheBytes: 160 * 1024,
    maxVisibleTilesPerFrame: 6,
    vramLedger: ledger,
    loadTileTexture: async () => ({
      texture: null,
      estimatedBytes: 40 * 1024,
      dispose: () => { disposedTextures += 1; },
    }),
  });

  basemapRuntime.sync(config.anchor, config.basemap);
  basemapRuntime.updateForCamera({ x: 0, y: 120, z: 0 }, 0.8, 720);
  await new Promise((r) => setTimeout(r, 30));

  const m1 = basemapRuntime.getMetrics();
  assert.ok(m1.cachedTileCount > 0, '应缓存加载完成的瓦片');
  assert.ok(ledger.getSnapshot().totalBytes > 0, 'VRAM 账本应已记账');

  // 所有底图网格必须不可拾取
  const tileMeshes = scene.meshes.filter((m) => m.name.startsWith('__gis_tile_'));
  assert.ok(tileMeshes.length > 0);
  for (const mesh of tileMeshes) {
    assert.equal(mesh.isPickable, false);
  }

  // 移动相机触发新一轮瓦片，迫使超出 maxCachedTiles=4 的旧瓦片被 LRU 淘汰
  basemapRuntime.updateForCamera({ x: 0, y: 1600, z: 0 }, 0.8, 720);
  await new Promise((r) => setTimeout(r, 30));
  const m2 = basemapRuntime.getMetrics();
  assert.ok(m2.cachedTileCount <= 4 || m2.evictedTileCount > 0);

  // dispose 必须 100% 清理 Mesh、自定义纹理与 VRAM 账本
  basemapRuntime.dispose();
  assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_tile_')).length, 0);
  assert.equal(ledger.getSnapshot().totalBytes, 0);
  assert.ok(disposedTextures > 0);

  ledger.dispose();
  scene.dispose();
  engine.dispose();
});

test('GisVectorLayerRuntime：带洞多边形耳切三角化、点线面与光墙围栏生成及 dispose 零泄漏', () => {
  // 带内洞的正方形：10x10 挖掉 4x4 内洞，精确面积 = 100 - 16 = 84
  const outer = [
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 10, z: 10 },
    { x: 0, z: 10 },
  ];
  const hole = [
    { x: 3, z: 3 },
    { x: 7, z: 3 },
    { x: 7, z: 7 },
    { x: 3, z: 7 },
  ];
  const tri = triangulatePolygonWithHoles(outer, [hole]);
  assert.ok(tri.indices.length >= 24);
  const computedArea = triangleArea2D(tri.vertices, tri.indices);
  assert.ok(Math.abs(computedArea - 84) < 1e-4, `带洞多边形三角化面积=${computedArea}`);

  // 凹多边形（L 形）：10x10 切去右上 5x5，面积 = 75
  const concave = [
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 10, z: 5 },
    { x: 5, z: 5 },
    { x: 5, z: 10 },
    { x: 0, z: 10 },
  ];
  const concaveTri = triangulatePolygonWithHoles(concave);
  assert.ok(Math.abs(triangleArea2D(concaveTri.vertices, concaveTri.indices) - 75) < 1e-4);

  const { engine, scene } = createHeadlessScene();
  const config = createDefaultSceneGisConfig(true);
  const p = (x: number, z: number) => {
    const g = localMetersToGeo(config.anchor, { x, y: 0, z }, 'WGS84');
    return [g.longitude, g.latitude];
  };
  const inlineGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: '1号门' }, geometry: { type: 'Point', coordinates: p(0, 0) } },
      { type: 'Feature', properties: { name: '主干道' }, geometry: { type: 'LineString', coordinates: [p(-20, 0), p(20, 0)] } },
      {
        type: 'Feature',
        properties: { name: '主厂房', height: 15 },
        geometry: { type: 'Polygon', coordinates: [[p(-10, -10), p(10, -10), p(10, 10), p(-10, 10), p(-10, -10)]] },
      },
    ],
  });

  const projected = parseAndProjectGeoJson(inlineGeoJson, config.anchor, 'WGS84');
  assert.equal(projected.points.length, 1);
  assert.equal(projected.lines.length, 1);
  assert.equal(projected.polygons.length, 1);

  const vectorRuntime = new GisVectorLayerRuntime(scene);
  vectorRuntime.sync(config.anchor, [
    {
      id: 'v-extrude',
      name: '厂房白模',
      visible: true,
      sourceKind: 'inline',
      inlineGeoJson,
      crs: 'WGS84',
      elevationOffsetMeters: 0,
      style: {
        pointColor: '#38bdf8',
        pointSizeMeters: 2,
        showPointLabel: false,
        lineColor: '#22d3ee',
        lineWidthMeters: 1.5,
        lineElevationMeters: 0.2,
        polygonMode: 'extrude',
        polygonColor: '#3b82f6',
        polygonOpacity: 0.7,
        extrudeHeightProperty: 'height',
        defaultExtrudeHeightMeters: 10,
      },
    },
    {
      id: 'v-wall',
      name: '园区光墙',
      visible: true,
      sourceKind: 'inline',
      inlineGeoJson,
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
        polygonColor: '#00e5ff',
        polygonOpacity: 0.75,
        defaultExtrudeHeightMeters: 6,
      },
    },
  ]);

  const vm = vectorRuntime.getMetrics();
  assert.equal(vm.layerCount, 2);
  assert.equal(vm.totalPoints, 2);
  assert.equal(vm.totalLines, 2);
  assert.equal(vm.totalPolygons, 2);
  const vectorMeshes = scene.meshes.filter((m) => m.name.startsWith('__gis_'));
  assert.ok(vectorMeshes.length >= 6);
  for (const m of vectorMeshes) assert.equal(m.isPickable, false);

  vectorRuntime.dispose();
  assert.equal(scene.meshes.filter((m) => m.name.startsWith('__gis_')).length, 0);

  scene.dispose();
  engine.dispose();
});

test('ExternalTileset3DController 接入 GeoAnchor 外部矩阵配准、地基压平与 SceneGisRuntime 反查', async () => {
  const { engine, scene, camera } = createHeadlessScene();
  const config = createDefaultSceneGisConfig(true);
  const ecefTransform = computeEcefToLocalMatrix(config.anchor);

  // 验证 ECEF 大坐标点（锚点东偏 50m）经 externalRootMatrix 精准落到局部 (+50, 12, -30)
  const targetGeo = localMetersToGeo(config.anchor, { x: 50, y: 12, z: -30 }, 'WGS84');
  const targetEcef = geodeticToEcef(targetGeo.longitude, targetGeo.latitude, targetGeo.altitudeMeters);

  const ctrl = new ExternalTileset3DController(scene, {
    rtcCenter: ecefTransform.anchorEcef,
    externalRootMatrix: ecefTransform.rowMajorMatrix,
    loadTileContent: async ({ parentNode }) => {
      const box = MeshBuilder.CreateBox('tile_mesh', { size: 4 }, scene);
      box.parent = parentNode;
      return { meshes: [box] };
    },
  });
  const mapped = ctrl.convertTilesPointToScenePoint(targetEcef);
  assert.ok(Math.abs(mapped.x - 50) < 1e-3, `mapped.x=${mapped.x}`);
  assert.ok(Math.abs(mapped.y - 12) < 1e-3, `mapped.y=${mapped.y}`);
  assert.ok(Math.abs(mapped.z - (-30)) < 1e-3, `mapped.z=${mapped.z}`);
  assert.equal(ctrl.getMetrics().sceneRightHandedUntouched, true);
  ctrl.dispose();

  // 地基压平算法测试：构造 10m 高盒子，中心在 (0, 5, 0)，将 [-10, 10] 区域压平至 y = 0.5
  const box = MeshBuilder.CreateBox('flatten_target', { size: 10 }, scene);
  box.position.set(0, 5, 0);
  const flattenArea = [
    { x: -10, z: -10 },
    { x: 10, z: -10 },
    { x: 10, z: 10 },
    { x: -10, z: 10 },
  ];
  assert.equal(isPointInPolygon2D(0, 0, flattenArea), true);
  assert.equal(isPointInPolygon2D(50, 50, flattenArea), false);
  const modified = applyFlattenPolygonsToMesh(box, [
    { points: flattenArea, targetElevationMeters: 0.5 },
  ]);
  assert.ok(modified > 0, '顶面顶点应被压平');
  const updatedPositions = box.getVerticesData(VertexBuffer.PositionKind)!;
  let maxWorldY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < updatedPositions.length; i += 3) {
    const wy = updatedPositions[i + 1] + box.position.y;
    if (wy > maxWorldY) maxWorldY = wy;
  }
  assert.ok(maxWorldY <= 0.5 + 1e-4, `压平后最高世界 Y=${maxWorldY}`);
  box.dispose();

  // 完整 SceneGisRuntime 协调 + 3D Tiles 图层加载 + 经纬度反查
  const tilesetRuntime = new GisTilesetLayerRuntime(scene, {
    fetchTilesetJson: async () => ({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { sphere: [0, 0, 0, 30] },
        geometricError: 0,
        content: { uri: 'root.b3dm' },
      },
    }),
    loadTileContent: async ({ parentNode }) => {
      const m = MeshBuilder.CreateBox('ts_root', { size: 2 }, scene);
      m.parent = parentNode;
      return { meshes: [m] };
    },
  });
  tilesetRuntime.sync(config.anchor, [{
    id: 'ts-demo',
    name: '演示倾斜',
    visible: true,
    sourceKind: 'url',
    url: 'https://tiles.example.com/tileset.json',
    sourceUpAxis: 'z-up',
    geoAlignMode: 'local-origin',
    offsetMeters: { x: 0, y: 0, z: 0 },
    yawDegrees: 0,
    scale: 1,
    maxScreenSpaceError: 16,
    maxCacheMiB: 128,
  }]);
  await new Promise((r) => setTimeout(r, 30));
  camera.position.set(0, 20, -25);
  tilesetRuntime.stepFrame(true);
  await new Promise((r) => setTimeout(r, 30));
  tilesetRuntime.stepFrame(true);
  assert.equal(tilesetRuntime.getMetrics().layerCount, 1);
  assert.equal(tilesetRuntime.getMetrics().layers[0].phase, 'ready');
  tilesetRuntime.dispose();

  const gisHub = new SceneGisRuntime(scene, {
    basemap: { loadTileTexture: async () => ({ texture: null, estimatedBytes: 1024 }) },
  });
  gisHub.sync(config);
  const picked = gisHub.resolveGeoCoordinateForLocalPoint({ x: 0, y: 5, z: 0 });
  assert.ok(picked);
  assert.ok(Math.abs(picked.wgs84.longitude - config.anchor.longitude) < 1e-6);
  assert.ok(Math.abs(picked.wgs84.latitude - config.anchor.latitude) < 1e-6);
  assert.ok(Math.abs(picked.wgs84.altitudeMeters - 5) < 1e-3);
  gisHub.dispose();

  scene.dispose();
  engine.dispose();
});

test('Electron 本地 GIS 资产预检与 SOURCE/DIST 发布导出（GeoJSON 打包、本地路径审计与发布 URL 替换）', async () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'zending-gis-test-'));
  try {
    const projectRoot = path.join(tempRoot, 'project');
    mkdirSync(projectRoot, { recursive: true });

    // 1. 本地离线 XYZ 瓦片目录预检
    const tileRoot = path.join(tempRoot, 'offline-tiles');
    mkdirSync(path.join(tileRoot, '14', '13719'), { recursive: true });
    mkdirSync(path.join(tileRoot, '16', '54878'), { recursive: true });
    writeFileSync(path.join(tileRoot, '14', '13719', '6679.png'), Buffer.from([137, 80, 78, 71]));
    writeFileSync(path.join(tileRoot, '16', '54878', '26716.png'), Buffer.from([137, 80, 78, 71]));

    const tileInfo = await inspectAndAuthorizeOfflineTileDirectory(tileRoot);
    assert.equal(tileInfo.minZoom, 14);
    assert.equal(tileInfo.maxZoom, 16);
    assert.equal(tileInfo.tileExtension, 'png');
    assert.equal(tileInfo.sampledTileCount, 2);
    assert.ok(tileInfo.localRootUrl.startsWith('editor-asset://local/'));

    // 2. 本地 tileset.json 预检
    const tilesetDir = path.join(tempRoot, 'park-3dtiles');
    mkdirSync(tilesetDir, { recursive: true });
    const tilesetPath = path.join(tilesetDir, 'tileset.json');
    writeFileSync(tilesetPath, JSON.stringify({
      asset: { version: '1.1' },
      geometricError: 120,
      root: {
        boundingVolume: { region: [2.11, 0.54, 2.12, 0.55, 0, 50] },
        geometricError: 10,
      },
    }));
    const tilesetInfo = await inspectAndAuthorizeTilesetFile(tilesetPath);
    assert.equal(tilesetInfo.assetVersion, '1.1');
    assert.equal(tilesetInfo.boundingVolumeKind, 'region');
    assert.ok(tilesetInfo.sourceUrl.startsWith('editor-asset://local/'));

    // 3. 本地 GeoJSON 导入到项目 Assets/Gis/
    const srcGeoJsonPath = path.join(tempRoot, 'campus.geojson');
    writeFileSync(srcGeoJsonPath, JSON.stringify({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'A栋' }, geometry: { type: 'Point', coordinates: [121.4737, 31.2304] } },
      ],
    }));
    const importedGeoJson = await importGeoJsonFileIntoProject(projectRoot, srcGeoJsonPath);
    assert.equal(importedGeoJson.featureCount, 1);
    assert.ok(importedGeoJson.filePath.includes(path.join('Assets', 'Gis')));
    assert.ok(importedGeoJson.sourceUrl.startsWith('editor-asset://local/'));

    // 拒绝非法后缀或非 GeoJSON 文件
    const badPath = path.join(tempRoot, 'not-geojson.json');
    writeFileSync(badPath, JSON.stringify({ hello: 'world' }));
    await assert.rejects(() => importGeoJsonFileIntoProject(projectRoot, badPath), /无效的 GeoJSON 类型/);

    // 4. DIST 发布导出场景 A：未填发布 URL 时产生明确告警并彻底剥离本机路径，且 GeoJSON 打包进 project/assets/gis/
    const docA = createEmptySceneDocument('GIS导出告警测试');
    const gisA = createDefaultSceneGisConfig(true);
    gisA.basemap.providerKind = 'offline-local-xyz';
    gisA.basemap.localRootUrl = tileInfo.localRootUrl;
    gisA.tilesetLayers = [
      {
        id: 'local-ts',
        name: '本机倾斜摄影',
        visible: true,
        sourceKind: 'local-file',
        url: tilesetInfo.sourceUrl,
        sourceUpAxis: 'z-up',
        geoAlignMode: 'auto-anchor',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 16,
        maxCacheMiB: 256,
      },
      {
        id: 'online-ts',
        name: '在线倾斜摄影',
        visible: true,
        sourceKind: 'url',
        url: 'https://tiles.example.com/campus/tileset.json',
        sourceUpAxis: 'z-up',
        geoAlignMode: 'auto-anchor',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 16,
        maxCacheMiB: 256,
      },
    ];
    gisA.vectorLayers = [
      {
        id: 'local-vec',
        name: '园区矢量',
        visible: true,
        sourceKind: 'local-file',
        sourceUrl: importedGeoJson.sourceUrl,
        crs: 'WGS84',
        elevationOffsetMeters: 0,
        style: {
          pointColor: '#38bdf8',
          pointSizeMeters: 2,
          showPointLabel: true,
          lineColor: '#22d3ee',
          lineWidthMeters: 1.5,
          lineElevationMeters: 0.15,
          polygonMode: 'extrude',
          polygonColor: '#3b82f6',
          polygonOpacity: 0.65,
          defaultExtrudeHeightMeters: 12,
        },
      },
    ];
    docA.sceneSettings.gis = gisA;

    const preparedA = await prepareDeploymentExport(
      serializeScene(docA),
      'GIS导出告警测试',
      [],
      new AbortController().signal,
      () => undefined,
      { sourceAssetContext: { projectRoot } },
    );

    // 离线瓦片与本地 tileset 未配置发布 URL 时应有两条清晰告警
    assert.ok(preparedA.warnings.some((w) => w.includes('离线目录')));
    assert.ok(preparedA.warnings.some((w) => w.includes('本机倾斜摄影')));
    // GeoJSON 必须进入打包文件清单且大体积离线瓦片不能进入打包清单
    assert.ok(preparedA.assetFiles.some((f) => f.destinationRelativePath.startsWith('project/assets/gis/')));
    assert.equal(preparedA.assetFiles.some((f) => f.sourcePath.startsWith(tileRoot)), false);
    assert.equal(preparedA.assetFiles.some((f) => f.sourcePath.startsWith(tilesetDir)), false);

    const exportedSceneA = JSON.parse(preparedA.sceneContent) as {
      scene: { sceneSettings: { gis: Record<string, unknown> } };
    };
    const outGisA = exportedSceneA.scene.sceneSettings.gis as {
      basemap: { visible: boolean; localRootUrl?: string };
      tilesetLayers: Array<{ id: string; visible: boolean; url: string }>;
      vectorLayers: Array<{ id: string; sourceUrl: string }>;
    };
    assert.equal(outGisA.basemap.localRootUrl, undefined);
    assert.equal(outGisA.basemap.visible, false);
    assert.equal(outGisA.tilesetLayers[0].visible, false);
    assert.equal(outGisA.tilesetLayers[0].url, '');
    assert.equal(outGisA.tilesetLayers[1].url, 'https://tiles.example.com/campus/tileset.json');
    assert.ok(outGisA.vectorLayers[0].sourceUrl.startsWith('editor-asset://local/project%2Fassets%2Fgis%2F'));

    // 5. DIST 发布导出场景 B：填写了发布态托管 URL 时自动改写，零告警
    const docB = createEmptySceneDocument('GIS导出映射测试');
    const gisB = createDefaultSceneGisConfig(true);
    gisB.basemap.providerKind = 'offline-local-xyz';
    gisB.basemap.localRootUrl = tileInfo.localRootUrl;
    gisB.basemap.publishedUrlTemplate = '/tiles/{z}/{x}/{y}.png';
    gisB.tilesetLayers = [
      {
        id: 'mapped-ts',
        name: '已映射倾斜',
        visible: true,
        sourceKind: 'local-file',
        url: tilesetInfo.sourceUrl,
        publishedUrl: '/tilesets/park/tileset.json',
        sourceUpAxis: 'z-up',
        geoAlignMode: 'auto-anchor',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 16,
        maxCacheMiB: 256,
      },
    ];
    docB.sceneSettings.gis = gisB;

    const preparedB = await prepareDeploymentExport(
      serializeScene(docB),
      'GIS导出映射测试',
      [],
      new AbortController().signal,
      () => undefined,
      { sourceAssetContext: { projectRoot } },
    );
    assert.equal(preparedB.warnings.length, 0);
    const exportedSceneB = JSON.parse(preparedB.sceneContent) as {
      scene: { sceneSettings: { gis: { basemap: { providerKind: string; urlTemplate: string; localRootUrl?: string }; tilesetLayers: Array<{ sourceKind: string; url: string }> } } };
    };
    assert.equal(exportedSceneB.scene.sceneSettings.gis.basemap.providerKind, 'platform-relative-xyz');
    assert.equal(exportedSceneB.scene.sceneSettings.gis.basemap.urlTemplate, '/tiles/{z}/{x}/{y}.png');
    assert.equal(exportedSceneB.scene.sceneSettings.gis.basemap.localRootUrl, undefined);
    assert.equal(exportedSceneB.scene.sceneSettings.gis.tilesetLayers[0].sourceKind, 'url');
    assert.equal(exportedSceneB.scene.sceneSettings.gis.tilesetLayers[0].url, '/tilesets/park/tileset.json');

    // 6. SOURCE + DIST 联合发布完整性校验（Assets/Gis/*.geojson 必须进入 SOURCE、通过 bindSourceResourceIntegrity 且跨机可重定位；大体积离线目录/tileset 不进 SOURCE ZIP）
    const scenesDir = path.join(projectRoot, 'Scenes');
    mkdirSync(scenesDir, { recursive: true });
    const entryScenePath = path.join(scenesDir, 'campus-gis.scene.json');
    writeFileSync(entryScenePath, serializeScene(docA), 'utf8');
    const sharedRoot = path.join(tempRoot, 'shared');
    const sourceOutRoot = path.join(tempRoot, 'source-out');
    mkdirSync(sharedRoot, { recursive: true });

    const sourcePkg = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: entryScenePath,
      outputRoot: sourceOutRoot,
      manifest: {
        projectId: 'gis-proj-1',
        projectName: 'GIS园区联调',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: 'rev-1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
    });

    // SOURCE 打包必须包含本地 GeoJSON 且大体积离线目录/本地 tileset 不进 SOURCE 资源列表
    assert.ok(sourcePkg.resourceFiles.some((f) => f.sourcePath.toLowerCase().endsWith('.geojson')));
    assert.equal(sourcePkg.resourceFiles.some((f) => f.sourcePath.startsWith(tileRoot)), false);
    assert.equal(sourcePkg.resourceFiles.some((f) => f.sourcePath.startsWith(tilesetDir)), false);
    assert.ok(sourcePkg.warnings.some((w) => w.includes('离线目录')));
    assert.ok(sourcePkg.warnings.some((w) => w.includes('本机倾斜摄影')));

    // 用 SOURCE 输出的 entrySceneContent 构建 DIST 并校验 bindSourceResourceIntegrity 零报错通过
    const preparedFromSource = await prepareDeploymentExport(
      sourcePkg.entrySceneContent,
      'GIS园区联调',
      [],
      new AbortController().signal,
      () => undefined,
      { sourceAssetContext: sourcePkg.sourceAssetContext },
    );
    const boundAssets = bindSourceResourceIntegrity(
      preparedFromSource.assetFiles,
      sourcePkg.resourceFiles,
    );
    assert.ok(boundAssets.some((a) => a.destinationRelativePath.startsWith('project/assets/gis/')));

    // 校验 SOURCE 便携场景中本地 GeoJSON 已转为便携路径且本机盘符离线路径已剥离，在新机器上可正确重定位
    const portableParsed = JSON.parse(sourcePkg.sceneContents[0]) as {
      scene: {
        sceneSettings: {
          gis: {
            basemap: { localRootUrl?: string };
            tilesetLayers: Array<{ url: string }>;
            vectorLayers: Array<{ sourceUrl: string }>;
          };
        };
      };
    };
    assert.equal(portableParsed.scene.sceneSettings.gis.basemap.localRootUrl, undefined);
    assert.equal(portableParsed.scene.sceneSettings.gis.tilesetLayers[0].url, '');
    assert.ok(portableParsed.scene.sceneSettings.gis.vectorLayers[0].sourceUrl.includes('Assets%2FGis%2F'));

    const newMachineRoot = path.join(tempRoot, 'RelocatedMachine');
    const relocated = relocateDataPlatformScene(portableParsed, newMachineRoot) as typeof portableParsed;
    const relocatedUrl = relocated.scene.sceneSettings.gis.vectorLayers[0].sourceUrl;
    assert.ok(
      decodeURIComponent(new URL(relocatedUrl).pathname.slice(1)).startsWith(path.resolve(newMachineRoot, 'Assets', 'Gis')),
      `跨机重定位后的 GeoJSON 路径应位于新工程 Assets/Gis 下，实际=${relocatedUrl}`,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('回归守护：3D Tiles 本地相对 URI 解析、ECEF root.transform + 真实 B3DM/GLB 配准、静止相机自动可见、多级祖先底图回溯与内洞侧壁法线', async () => {
  // 1. 本地 editor-asset://local/ 与 /__editor_asset__/ 相对子瓦片 URL 解析（含拒绝 .. 越权）
  const resolvedLocalChild = resolveTilesetChildUrl(
    'Data/Tile_0/Tile_0.b3dm',
    'editor-asset://local/C%3A%5Cpark%5Ctileset.json',
  );
  assert.equal(
    resolvedLocalChild,
    `editor-asset://local/${encodeURIComponent('C:\\park\\Data\\Tile_0\\Tile_0.b3dm')}`,
  );
  const resolvedDevChild = resolveTilesetChildUrl(
    'sub/child.json?v=2',
    'http://127.0.0.1:5173/__editor_asset__/C%3A%5Cpark%5Ctileset.json',
  );
  assert.equal(
    resolvedDevChild,
    `http://127.0.0.1:5173/__editor_asset__/${encodeURIComponent('C:\\park\\sub\\child.json')}?v=2`,
  );
  // 目录穿越不得解析到父目录
  const blockedTraversal = resolveTilesetChildUrl(
    '../../Windows/win.ini',
    'editor-asset://local/C%3A%5Cpark%5Ctileset.json',
  );
  assert.equal(blockedTraversal.includes('Windows'), true);
  assert.equal(blockedTraversal.startsWith('editor-asset://local/'), false);

  // 2. 精确多边形挖洞边表数据校验（旋转 45° 菱形 + L 形）
  const diamond = [
    { x: 0, z: -20 },
    { x: 20, z: 0 },
    { x: 0, z: 20 },
    { x: -20, z: 0 },
  ];
  const cutoutData = buildCutoutEdgesUniformData([diamond]);
  assert.equal(cutoutData.edgeCount, 4);
  assert.deepEqual(cutoutData.globalBounds, [-20, -20, 20, 20]);
  assert.deepEqual(cutoutData.edgeEndFlags.slice(0, 4), [0, 0, 0, 1]);

  const { engine, scene, camera } = createHeadlessScene();
  const cfg = createDefaultSceneGisConfig(true);

  // 3. 多级祖先瓦片回溯：从 Z14 骤然放大到 Z17（跨 3 级）时，未就绪子瓦片期间 Z14 祖先瓦片仍保留可见垫底
  let pendingTileLoads: Array<() => void> = [];
  const basemapRt = new GisBasemapRuntime(scene, {
    maxConcurrentLoads: 8,
    maxCachedTiles: 64,
    maxVisibleTilesPerFrame: 8,
    loadTileTexture: async () => {
      await new Promise<void>((resolve) => { pendingTileLoads.push(resolve); });
      return { texture: null, estimatedBytes: 4096 };
    },
  });
  const bmCfg = { ...cfg.basemap, minZoom: 12, maxZoom: 19, radiusMeters: 5000 };
  basemapRt.sync(cfg.anchor, bmCfg);
  basemapRt.updateForCamera({ x: 0, y: 2400, z: 0 }, 0.8, 720);
  const firstZoom = basemapRt.getMetrics().activeZoom;
  for (const r of pendingTileLoads) r();
  pendingTileLoads = [];
  await new Promise((r) => setTimeout(r, 20));
  basemapRt.updateForCamera({ x: 0, y: 2400, z: 0 }, 0.8, 720);
  assert.ok(basemapRt.getMetrics().visibleTileCount > 0);

  // 骤然俯冲拉近 3 级以上（新瓦片处于加载中尚未完成）
  basemapRt.updateForCamera({ x: 0, y: 60, z: 0 }, 0.8, 720);
  assert.ok(basemapRt.getMetrics().activeZoom >= firstZoom + 2, '应跨多级切换目标 zoom');
  assert.ok(basemapRt.getMetrics().visibleTileCount > 0, '跨多级缩放加载中必须保留缓存祖先瓦片垫底防白块');
  basemapRt.dispose();

  // 4. GisTilesetLayerRuntime 静止相机下，最后一个瓦片异步加载完成后通过普通渲染帧（force=false）自动变为可见
  let finishTileLoad: (() => void) | null = null;
  const staticCamRt = new GisTilesetLayerRuntime(scene, {
    fetchTilesetJson: async () => ({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { sphere: [0, 0, 0, 30] },
        geometricError: 0,
        content: { uri: 'root.glb' },
      },
    }),
    loadTileContent: async ({ parentNode }) => {
      await new Promise<void>((r) => { finishTileLoad = r; });
      const m = MeshBuilder.CreateBox('static_cam_box', { size: 2 }, scene);
      m.parent = parentNode;
      return { meshes: [m] };
    },
  });
  camera.position.set(0, 20, -25);
  camera.setTarget(Vector3.Zero());
  camera.getViewMatrix(true);
  staticCamRt.sync(cfg.anchor, [{
    id: 'static-ts',
    name: '静止相机倾斜',
    visible: true,
    sourceKind: 'url',
    url: 'https://tiles.example.com/tileset.json',
    sourceUpAxis: 'z-up',
    geoAlignMode: 'local-origin',
    offsetMeters: { x: 0, y: 0, z: 0 },
    yawDegrees: 0,
    scale: 1,
    maxScreenSpaceError: 16,
    maxCacheMiB: 128,
  }]);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(finishTileLoad, '应发起瓦片下载');
  finishTileLoad!();
  await new Promise((r) => setTimeout(r, 20));
  // 模拟静止相机下的普通渲染帧（不移动相机、不传 force=true）
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(staticCamRt.getMetrics().layers[0].loadedTiles, 1);
  assert.equal(staticCamRt.getMetrics().layers[0].visibleTiles, 1, '静止相机下最后一块瓦片加载完必须自动可见');
  staticCamRt.dispose();

  // 5. 真实二进制 B3DM（内嵌 GLB）+ 标准 ENU-to-ECEF root.transform 经 defaultLoadGlbTileContent 加载后顶点精确落位且零镜像
  const ecef = computeEcefToLocalMatrix(cfg.anchor);
  const targetGeo = localMetersToGeo(cfg.anchor, { x: 50, y: 12, z: -30 }, 'WGS84');
  const targetEcef = geodeticToEcef(targetGeo.longitude, targetGeo.latitude, targetGeo.altitudeMeters);
  const rootTransformColMajor = [
    ecef.axisXInEcef.x, ecef.axisXInEcef.y, ecef.axisXInEcef.z, 0,
    ecef.axisZInEcef.x, ecef.axisZInEcef.y, ecef.axisZInEcef.z, 0,
    ecef.axisYInEcef.x, ecef.axisYInEcef.y, ecef.axisYInEcef.z, 0,
    targetEcef.x, targetEcef.y, targetEcef.z, 1,
  ];
  // 构造内嵌单个三角形的最小合法 GLB（顶点 0 在 glTF 局部 (4, 6, -2)，按 OGC glTF Y-up->ENU 应落到 local (50+4, 12+6, -30+2) = (54, 18, -28)）
  const positions = new Float32Array([4, 6, -2, 5, 6, -2, 4, 7, -2]);
  const binBytes = new Uint8Array(positions.buffer);
  const gltfJson = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binBytes.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binBytes.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [4, 6, -2], max: [5, 7, -2] }],
  });
  const padTo = (b: Uint8Array, align: number, fill: number) => {
    const r = b.byteLength % align;
    if (r === 0) return b;
    const out = new Uint8Array(b.byteLength + (align - r));
    out.set(b, 0);
    out.fill(fill, b.byteLength);
    return out;
  };
  const jChunk = padTo(new TextEncoder().encode(gltfJson), 4, 0x20);
  const bChunk = padTo(binBytes, 4, 0x00);
  const glbTotal = 12 + 8 + jChunk.byteLength + 8 + bChunk.byteLength;
  const glb = new Uint8Array(glbTotal);
  const gdv = new DataView(glb.buffer);
  gdv.setUint32(0, 0x46546c67, true);
  gdv.setUint32(4, 2, true);
  gdv.setUint32(8, glbTotal, true);
  gdv.setUint32(12, jChunk.byteLength, true);
  gdv.setUint32(16, 0x4e4f534a, true);
  glb.set(jChunk, 20);
  const bo = 20 + jChunk.byteLength;
  gdv.setUint32(bo, bChunk.byteLength, true);
  gdv.setUint32(bo + 4, 0x004e4942, true);
  glb.set(bChunk, bo + 8);

  const ftJson = padTo(new TextEncoder().encode(JSON.stringify({ BATCH_LENGTH: 1 })), 8, 0x20);
  const b3dmTotal = 28 + ftJson.byteLength + glb.byteLength;
  const b3dm = new Uint8Array(b3dmTotal);
  const bdv = new DataView(b3dm.buffer);
  b3dm.set([0x62, 0x33, 0x64, 0x6d], 0); // 'b3dm'
  bdv.setUint32(4, 1, true);
  bdv.setUint32(8, b3dmTotal, true);
  bdv.setUint32(12, ftJson.byteLength, true);
  b3dm.set(ftJson, 28);
  b3dm.set(glb, 28 + ftJson.byteLength);

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(b3dm, { status: 200 })) as typeof fetch;
  try {
    let loadedMeshes: readonly import('@babylonjs/core/Meshes/abstractMesh.js').AbstractMesh[] = [];
    const ecefCtrl = new ExternalTileset3DController(scene, {
      rtcCenter: ecef.anchorEcef,
      externalRootMatrix: ecef.rowMajorMatrix,
      onTileContentLoaded: ({ meshes }) => { loadedMeshes = meshes; },
    });
    ecefCtrl.loadTilesetFromJson({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        transform: rootTransformColMajor,
        boundingVolume: { sphere: [0, 0, 0, 20] },
        geometricError: 0,
        content: { uri: 'https://mock.test/tile.b3dm' },
      },
    });
    ecefCtrl.setEnabled(true);
    camera.position.set(50, 40, -60);
    camera.setTarget(new Vector3(50, 12, -30));
    camera.getViewMatrix(true);
    ecefCtrl.update(camera, { width: 1280, height: 720 });
    await new Promise((r) => setTimeout(r, 80));
    ecefCtrl.update(camera, { width: 1280, height: 720 });
    const prim = loadedMeshes.find((m) => m.getTotalVertices() > 0);
    assert.ok(prim, '应通过真实 glTF Loader 解包加载 B3DM 网格');
    const wm = prim.computeWorldMatrix(true);
    const v0World = Vector3.TransformCoordinates(new Vector3(4, 6, -2), wm);
    assert.ok(Math.abs(v0World.x - 54) < 1e-2, `v0World.x=${v0World.x}`);
    assert.ok(Math.abs(v0World.y - 18) < 1e-2, `v0World.y=${v0World.y}`);
    assert.ok(Math.abs(v0World.z - (-28)) < 1e-2, `v0World.z=${v0World.z}`);
    // tileNode 本身施加纯刚体旋转（det=+1），与 glTF Loader 的 __root__（det=-1）组合后 prim 世界矩阵 det=-1，
    // 精确保持 Babylon 左手系下 glTF 正面绕序与法线朝外（零里外翻转）
    const tileNodeMatrix = prim.parent?.parent?.computeWorldMatrix(true);
    assert.ok(tileNodeMatrix && tileNodeMatrix.determinant() > 0.99, `tileNode 行列式应≈+1，实际=${tileNodeMatrix?.determinant()}`);
    assert.ok(wm.determinant() < -0.99, `glTF 网格组合世界矩阵行列式应≈-1（保留 glTF 右手→左手绕序），实际=${wm.determinant()}`);
    ecefCtrl.dispose();
  } finally {
    globalThis.fetch = origFetch;
  }

  // 6. 内洞侧壁法线方向回归：10×10 建筑挖 3..7 内洞，x=3 内壁法线必须指向洞口中心 (+1, 0, 0)
  const pt = (x: number, z: number) => {
    const g = localMetersToGeo(cfg.anchor, { x, y: 0, z }, 'WGS84');
    return [g.longitude, g.latitude];
  };
  const holeGeoJson = JSON.stringify({
    type: 'Feature',
    properties: { height: 10 },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10), pt(0, 0)],
        [pt(3, 3), pt(7, 3), pt(7, 7), pt(3, 7), pt(3, 3)],
      ],
    },
  });
  const vecRt = new GisVectorLayerRuntime(scene);
  vecRt.sync(cfg.anchor, [{
    id: 'hole-normal-check',
    name: '内洞法线',
    visible: true,
    sourceKind: 'inline',
    inlineGeoJson: holeGeoJson,
    crs: 'WGS84',
    elevationOffsetMeters: 0,
    style: {
      pointColor: '#ffffff',
      pointSizeMeters: 2,
      showPointLabel: false,
      lineColor: '#ffffff',
      lineWidthMeters: 1,
      lineElevationMeters: 0,
      polygonMode: 'extrude',
      polygonColor: '#3b82f6',
      polygonOpacity: 1,
      defaultExtrudeHeightMeters: 10,
    },
  }]);
  const extMesh = scene.meshes.find((m) => m.name.includes('hole-normal-check'));
  assert.ok(extMesh);
  const vPos = extMesh.getVerticesData(VertexBuffer.PositionKind)!;
  const vNrm = extMesh.getVerticesData(VertexBuffer.NormalKind)!;
  let checkedHoleVerts = 0;
  for (let i = 0; i < vPos.length; i += 3) {
    if (Math.abs(vPos[i] - 3) < 0.2 && vPos[i + 2] > 2.8 && vPos[i + 2] < 7.2 && Math.abs(vNrm[i + 1]) < 0.1 && Math.abs(vNrm[i]) > 0.5) {
      assert.ok(vNrm[i] > 0.9, `内洞 x=3 侧壁法线应指向洞口空心 +X，实际 nx=${vNrm[i]}`);
      checkedHoleVerts += 1;
    }
  }
  assert.ok(checkedHoleVerts >= 4, '应检测到内洞侧壁顶点');
  vecRt.dispose();

  scene.dispose();
  engine.dispose();
});

test('大视距 GIS 相机 maxZ 与 upperRadiusLimit 平滑扩展与关闭恢复（保留相机契约）', () => {
  // 1. 无 GIS 或禁用 GIS：严格保持原 camera.viewDistance
  const noGis = resolveEffectiveGisCameraLimits(12_000, undefined, 28);
  assert.equal(noGis.upperRadiusLimit, 12_000);
  assert.equal(noGis.maxZ, 12_000);
  assert.equal(noGis.gisExpanded, false);

  const disabledGis = createDefaultSceneGisConfig(false);
  disabledGis.basemap.radiusMeters = 50_000;
  const disabledLimits = resolveEffectiveGisCameraLimits(4_500, disabledGis, 100);
  assert.equal(disabledLimits.upperRadiusLimit, 4_500);
  assert.equal(disabledLimits.maxZ, 4_500);
  assert.equal(disabledLimits.gisExpanded, false);

  // 2. 启用 GIS 且半径 50km：平滑扩展 upperRadiusLimit 与 maxZ，拉远鸟瞰不截断
  const largeGis = createDefaultSceneGisConfig(true);
  largeGis.basemap.radiusMeters = 50_000;
  const nearLimits = resolveEffectiveGisCameraLimits(12_000, largeGis, 28);
  assert.equal(nearLimits.gisExpanded, true);
  assert.equal(nearLimits.upperRadiusLimit, 75_000);
  assert.ok(nearLimits.maxZ >= 67_500, `原点平视 maxZ 应覆盖 50km 边缘，实际=${nearLimits.maxZ}`);

  const aerialLimits = resolveEffectiveGisCameraLimits(12_000, largeGis, 50_000);
  assert.equal(aerialLimits.upperRadiusLimit, 75_000);
  assert.ok(aerialLimits.maxZ >= 125_000, `50km 鸟瞰 maxZ 应覆盖 100km 跨度，实际=${aerialLimits.maxZ}`);
  assert.ok(aerialLimits.maxZ <= GIS_CAMERA_MAX_FAR_CLIP_METERS);

  // 3. 隐藏底图但存在远距偏移 3D Tiles 时仍保留大视距；全部图层隐藏则恢复基准视距
  const tilesetOnlyGis = createDefaultSceneGisConfig(true);
  tilesetOnlyGis.basemap.visible = false;
  tilesetOnlyGis.basemap.radiusMeters = 8_000;
  tilesetOnlyGis.tilesetLayers = [{
    id: 'far-ts',
    name: '远区倾斜摄影',
    visible: true,
    sourceKind: 'url',
    url: 'https://tiles.example.com/far/tileset.json',
    sourceUpAxis: 'z-up',
    geoAlignMode: 'auto-anchor',
    offsetMeters: { x: 25_000, y: 0, z: 0 },
    yawDegrees: 0,
    scale: 1,
    maxScreenSpaceError: 16,
    maxCacheMiB: 256,
  }];
  assert.ok(resolveGisCoverageRadiusMeters(tilesetOnlyGis) >= 33_000);
  const tsLimits = resolveEffectiveGisCameraLimits(12_000, tilesetOnlyGis, 10_000);
  assert.ok(tsLimits.upperRadiusLimit > 12_000 && tsLimits.upperRadiusLimit <= GIS_CAMERA_MAX_UPPER_RADIUS_METERS);
  assert.ok(tsLimits.maxZ > 12_000);

  tilesetOnlyGis.tilesetLayers[0].visible = false;
  assert.equal(resolveGisCoverageRadiusMeters(tilesetOnlyGis), 0);
  assert.equal(resolveEffectiveGisCameraLimits(6_000, tilesetOnlyGis, 28).maxZ, 6_000);

  // 4. 迟滞平滑函数：拉远立即扩、微动不抖、明显拉近再收紧（回到基线精确落回 minMaxZFloor）
  const expandedMaxZ = resolveSmoothedGisCameraMaxZ(70_000, 125_000, 67_500);
  assert.ok(expandedMaxZ >= 125_000, '需求超出当前 maxZ 必须立即扩展');
  const stableMaxZ = resolveSmoothedGisCameraMaxZ(expandedMaxZ, 120_000, 67_500);
  assert.equal(stableMaxZ, expandedMaxZ, '迟滞死区内应保持原 maxZ 避免每帧投影矩阵重建');
  const tightenedMaxZ = resolveSmoothedGisCameraMaxZ(160_000, 70_000, 67_500);
  assert.ok(tightenedMaxZ < 160_000 && tightenedMaxZ >= 70_000, `大幅拉近应平滑收紧保护深度精度，实际=${tightenedMaxZ}`);
  const floorTightenedMaxZ = resolveSmoothedGisCameraMaxZ(23_375, 12_000, 12_000);
  assert.equal(floorTightenedMaxZ, 12_000, '拉近回到基准需求时应精确收紧至 minMaxZFloor');

  // 4b. 平移相机至 50km 园区西侧边缘低空平视对侧：maxZ 必须计入相机距原点偏移避免截断对侧底图
  const edgeLimits = resolveEffectiveGisCameraLimits(12_000, largeGis, 500, 40_500);
  assert.ok(edgeLimits.maxZ >= 113_125, `平移到 40.5km 边缘时 maxZ 应覆盖 90.5km 跨度，实际=${edgeLimits.maxZ}`);

  // 5. SceneGisRuntime.getRecommendedCameraLimits 联动启用与停用
  const { engine, scene } = createHeadlessScene();
  try {
    const hub = new SceneGisRuntime(scene, {
      basemap: { loadTileTexture: async () => ({ texture: null, estimatedBytes: 512 }) },
    });
    hub.sync(largeGis);
    assert.equal(hub.getRecommendedCameraLimits(12_000, 28).upperRadiusLimit, 75_000);
    assert.ok(hub.getRecommendedCameraLimits(12_000, 500, 40_500).maxZ >= 113_125);
    hub.sync({ ...largeGis, enabled: false });
    assert.equal(hub.getRecommendedCameraLimits(12_000, 28).upperRadiusLimit, 12_000);
    assert.equal(hub.getRecommendedCameraLimits(12_000, 28).maxZ, 12_000);
    hub.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }

  // 6. 真实 ArcRotateCamera + ArcRotateCameraViewController + onBeforeRender 渲染帧端到端回归
  const arcEngine = new NullEngine({ renderWidth: 1280, renderHeight: 720 });
  const arcScene = new Scene(arcEngine);
  const arcCamera = new ArcRotateCamera('gisArcCam', Math.PI / 4, Math.PI / 3, 28, Vector3.Zero(), arcScene);
  applyDigitalTwinCameraControlStandard(arcCamera, { zoom: 10, pan: 10, rotate: 10 });
  const viewController = new ArcRotateCameraViewController(arcCamera, arcEngine, arcScene);
  const gisCamCtrl = createGisCameraViewDistanceController(arcCamera, 12_000);
  const frameObs = arcScene.onBeforeRenderObservable.add(() => {
    gisCamCtrl.syncDynamicFrame();
    syncDigitalTwinCameraPanScale(arcCamera);
  });
  try {
    // 6a. 默认 5km GIS 场景：拉远到 12km 扩展 maxZ 至 ~23375，再拉近回室内 2m 必须收紧回 12000（不永久卡死）
    const defaultGis = createDefaultSceneGisConfig(true);
    gisCamCtrl.setBaseViewDistance(12_000);
    gisCamCtrl.setGisConfig(defaultGis);
    assert.equal(arcCamera.maxZ, 12_000);
    arcCamera.radius = 12_000;
    arcScene.onBeforeRenderObservable.notifyObservers(arcScene);
    assert.ok(arcCamera.maxZ >= 21_250, `默认 5km GIS 拉远到 12km 应扩展 maxZ，实际=${arcCamera.maxZ}`);
    arcCamera.radius = 2;
    arcScene.onBeforeRenderObservable.notifyObservers(arcScene);
    assert.equal(arcCamera.maxZ, 12_000, '从 12km 拉近回室内 2m 后必须精准收紧回基准 12000m');
    assert.equal(arcCamera.minZ, 0.02, '室内 2m 必须保持 2cm 动态近裁剪下限');

    // 6b. 50km GIS 场景：加载已保存 65km 高空鸟瞰视角后立即（首帧前）覆盖 65km 跨度
    gisCamCtrl.setGisConfig(largeGis);
    viewController.applyCameraView({
      savedPose: { alpha: Math.PI / 4, beta: Math.PI / 4, radius: 65_000, target: { x: 0, y: 0, z: 0 } },
      savedOrientation: 'orbit',
      savedProjection: 'perspective',
      viewDistance: 12_000,
    }, { animate: false, lockStandardOrientation: false });
    gisCamCtrl.syncDynamicFrame();
    assert.equal(arcCamera.radius, 65_000);
    assert.ok(arcCamera.maxZ >= 143_750, `高空 65km 保存视角应用后首帧前 maxZ 必须立即覆盖，实际=${arcCamera.maxZ}`);

    // 6c. 中键平移至 40km 园区西侧边缘 + 低空 500m：maxZ 应自动容纳对侧 50km 底图
    arcCamera.target.set(-40_000, 0, 0);
    arcCamera.radius = 500;
    assert.ok(computeArcRotateCameraDistanceFromOrigin(arcCamera) >= 39_500);
    arcScene.onBeforeRenderObservable.notifyObservers(arcScene);
    assert.ok(arcCamera.maxZ >= 110_000, `平移至 40km 边缘低空时 maxZ 不得被压低导致对侧截断，实际=${arcCamera.maxZ}`);

    // 6d. CAD 超大范围聚焦（ensureBoundsVisible）外部抬升 maxZ=190000：后续普通帧与无关 GIS 样式更新均不得压低
    arcCamera.target.set(0, 0, 0);
    arcCamera.radius = 100;
    arcCamera.upperRadiusLimit = 95_000;
    arcCamera.maxZ = 190_000;
    arcScene.onBeforeRenderObservable.notifyObservers(arcScene);
    assert.equal(arcCamera.maxZ, 190_000, '外部 ensureBoundsVisible 抬升的 maxZ 不得被 GIS 帧循环压低');
    gisCamCtrl.setGisConfig({ ...largeGis, basemap: { ...largeGis.basemap, opacity: 0.65 } });
    assert.equal(arcCamera.maxZ, 190_000, '不改 GIS 覆盖半径的样式更新不得冲掉 ensureBoundsVisible 抬升');
    assert.equal(arcCamera.upperRadiusLimit, 95_000);

    // 6e. 高空鸟瞰 65km 时关闭 GIS：upperRadiusLimit、maxZ 与超限 radius 全部精确恢复原 camera.viewDistance
    arcCamera.radius = 65_000;
    gisCamCtrl.setGisConfig({ ...largeGis, enabled: false });
    assert.equal(arcCamera.upperRadiusLimit, 12_000);
    assert.equal(arcCamera.maxZ, 12_000);
    assert.equal(arcCamera.radius, 12_000);
    // 验证 cameraControlStandard 键位未被破坏
    assert.equal(arcCamera.movement.input.resolveInteraction('pointer', { button: 0, modifiers: { ctrl: false } }), null);
    assert.equal(arcCamera.movement.input.resolveInteraction('pointer', { button: 2 })?.interaction, 'rotate');
    assert.equal(arcCamera.movement.input.resolveInteraction('pointer', { button: 1 })?.interaction, 'pan');
    assert.equal(arcCamera.movement.input.resolveInteraction('pointer', { button: 0, modifiers: { ctrl: true } })?.interaction, 'pan');
  } finally {
    arcScene.onBeforeRenderObservable.remove(frameObs);
    viewController.dispose();
    arcScene.dispose();
    arcEngine.dispose();
  }

  // 7. 源码接线核对：SceneViewPanel 与 PlayerApp 均同步 GIS 相机范围且保留原有 setViewDistance 契约
  const sceneViewSource = readFileSync(new URL('../../src/editor/panels/SceneViewPanel.tsx', import.meta.url), 'utf8');
  const playerAppSource = readFileSync(new URL('../../src/player/PlayerApp.tsx', import.meta.url), 'utf8');
  assert.match(sceneViewSource, /setGisCameraConfig\?\.\(/);
  assert.match(playerAppSource, /setViewDistance\(sceneDocument\.sceneSettings\.camera\.viewDistance\)/);
  assert.match(playerAppSource, /setGisCameraConfig\?\.\(sceneDocument\.sceneSettings\.gis\)/);
});

test('发布态外网子路径反代下的相对路径 GIS URL 适配（底图、3D Tiles 与 GeoJSON）', async () => {
  const subpathViewerUrl = 'https://outer.example.com/subpath/digital-twin/projects/123/';
  const nestedReleaseUrl = 'https://outer.example.com/a/b/digital-twin/releases/123/4/index.html';
  const subpathEditorUrl = 'https://outer.example.com/subpath/editor/projects/123/';
  const rootViewerUrl = 'https://outer.example.com/digital-twin/projects/123/';
  const rootEditorUrl = 'https://outer.example.com/editor/projects/123/';
  const plainViewerUrl = 'https://outer.example.com/viewer/index.html';

  // 1. 挂载前缀提取
  assert.equal(extractGisDeploymentMountPrefix(subpathViewerUrl), '/subpath');
  assert.equal(extractGisDeploymentMountPrefix(nestedReleaseUrl), '/a/b');
  assert.equal(extractGisDeploymentMountPrefix(subpathEditorUrl), '/subpath');
  assert.equal(extractGisDeploymentMountPrefix('https://outer.example.com/subpath/digital-twin'), '/subpath');
  assert.equal(extractGisDeploymentMountPrefix(rootViewerUrl), '');
  assert.equal(extractGisDeploymentMountPrefix(rootEditorUrl), '');
  assert.equal(extractGisDeploymentMountPrefix(plainViewerUrl), '');
  assert.equal(extractGisDeploymentMountPrefix('file:///C:/app/index.html'), '');
  assert.equal(extractGisDeploymentMountPrefix('https://outer.example.com/%2e%2e/digital-twin/projects/1/'), '');
  assert.equal(
    extractGisDeploymentMountPrefix('https://outer.example.com/digital-twin/foo/editor/projects'),
    '',
    '命中根路径 /digital-twin/ 后不得再误落 trailing /editor/projects 匹配',
  );
  assert.equal(
    extractGisDeploymentMountPrefix('https://outer.example.com/subpath/editor/projects/123/digital-twin/preview/'),
    '/subpath',
    '多锚点并存时必须取最靠左的挂载锚点',
  );
  assert.equal(
    extractGisDeploymentMountPrefix('https://outer.example.com/a//b/digital-twin/projects/1/'),
    '',
    '包含连续双斜杠的异常前缀必须被拒绝',
  );
  assert.equal(isSameOriginAsGisPage('https://outer.example.com/api/v1/gis/park/tileset.json', subpathViewerUrl), true);
  assert.equal(isSameOriginAsGisPage('https://cdn-tiles.thirdparty.com/city/tileset.json', subpathViewerUrl), false);

  // 2. 前缀拼接、防重复拼接与段边界防误判
  assert.equal(
    applyGisDeploymentMountPrefix('/api/v1/gis/tiles/{z}/{x}/{y}.png', subpathViewerUrl),
    '/subpath/api/v1/gis/tiles/{z}/{x}/{y}.png',
  );
  assert.equal(
    applyGisDeploymentMountPrefix('/api/v1/gis/tiles/{z}/{x}/{y}.png', rootViewerUrl),
    '/api/v1/gis/tiles/{z}/{x}/{y}.png',
  );
  assert.equal(
    applyGisDeploymentMountPrefix('/subpath/api/v1/gis/tiles/{z}/{x}/{y}.png', subpathViewerUrl),
    '/subpath/api/v1/gis/tiles/{z}/{x}/{y}.png',
    '已含该挂载前缀不得重复拼接',
  );
  assert.equal(
    applyGisDeploymentMountPrefix('/subpath/api/v1/gis/data.geojson', 'https://outer.example.com/sub/digital-twin/projects/1/'),
    '/sub/subpath/api/v1/gis/data.geojson',
    '仅前缀名字母相同但非完整路径段边界时必须正常补齐',
  );
  assert.equal(resolveGisRuntimeUrl('https://cdn.example.com/tiles/1/2/3.png', subpathViewerUrl), 'https://cdn.example.com/tiles/1/2/3.png');
  assert.equal(resolveGisRuntimeUrl('./gis/park.geojson', subpathViewerUrl), './gis/park.geojson');
  assert.equal(resolveGisRuntimeUrl('editor-asset://local/C%3A%2Fgis%2Fpark.geojson', subpathViewerUrl), 'editor-asset://local/C%3A%2Fgis%2Fpark.geojson');
  assert.equal(resolveGisRuntimeUrl('/__editor_asset__/C%3A%2Fgis%2Fpark.geojson', subpathViewerUrl), '/__editor_asset__/C%3A%2Fgis%2Fpark.geojson');
  assert.equal(resolveGisRuntimeUrl('//evil.example.com/a.png', subpathViewerUrl), '//evil.example.com/a.png');

  // 3. 底图 platform-relative-xyz 瓦片 URL 适配
  const cfg = createDefaultSceneGisConfig(true);
  cfg.basemap.providerKind = 'platform-relative-xyz';
  cfg.basemap.urlTemplate = '/api/v1/gis/tiles/{z}/{x}/{y}.png?theme=dark';
  assert.equal(
    resolveBasemapTileUrl(cfg.basemap, 15, 27439, 13358, subpathViewerUrl),
    '/subpath/api/v1/gis/tiles/15/27439/13358.png?theme=dark',
  );
  assert.equal(
    resolveBasemapTileUrl(cfg.basemap, 15, 27439, 13358, rootViewerUrl),
    '/api/v1/gis/tiles/15/27439/13358.png?theme=dark',
  );
  assert.equal(
    resolveBasemapTileUrl(
      { ...cfg.basemap, urlTemplate: '/subpath/api/v1/gis/tiles/{z}/{x}/{y}.png' },
      15,
      27439,
      13358,
      subpathViewerUrl,
    ),
    '/subpath/api/v1/gis/tiles/15/27439/13358.png',
  );

  // 4. 3D Tiles 入口与相对/根相对子瓦片 URI 适配
  assert.equal(
    resolveTilesetChildUrl('Data/Tile_0/Tile_0.b3dm', '/subpath/api/v1/gis/park/tileset.json', subpathViewerUrl),
    '/subpath/api/v1/gis/park/Data/Tile_0/Tile_0.b3dm',
  );
  assert.equal(
    resolveTilesetChildUrl('/api/v1/gis/shared/Tile_1.b3dm', '/subpath/api/v1/gis/park/tileset.json', subpathViewerUrl),
    '/subpath/api/v1/gis/shared/Tile_1.b3dm',
  );
  assert.equal(
    resolveTilesetChildUrl('/subpath/api/v1/gis/shared/Tile_1.b3dm', '/subpath/api/v1/gis/park/tileset.json', subpathViewerUrl),
    '/subpath/api/v1/gis/shared/Tile_1.b3dm',
  );
  assert.equal(
    resolveTilesetChildUrl('/api/v1/gis/shared/Tile_1.b3dm', 'https://outer.example.com/subpath/api/v1/gis/park/tileset.json', subpathViewerUrl),
    'https://outer.example.com/subpath/api/v1/gis/shared/Tile_1.b3dm',
  );
  assert.equal(
    resolveTilesetChildUrl('/city/tiles/Tile_0.b3dm', 'https://cdn-tiles.thirdparty.com/city/tileset.json', subpathViewerUrl),
    'https://cdn-tiles.thirdparty.com/city/tiles/Tile_0.b3dm',
    '跨源第三方 3D Tiles 的根相对子瓦片绝不能被污染本平台反代前缀',
  );
  assert.equal(
    resolveTilesetChildUrl('Data/Tile_0.b3dm', './tiles/tileset.json?token=a/b', subpathViewerUrl),
    './tiles/Data/Tile_0.b3dm',
    '相对 baseUrl 带含斜杠查询参数时不得把路径切进 query',
  );

  // 5. 三个运行时端到端请求 URL 验证（底图 + 3D Tiles + GeoJSON）
  const { engine, scene, camera } = createHeadlessScene();
  try {
    const requestedBasemapUrls: string[] = [];
    const requestedTilesetJsonUrls: string[] = [];
    const requestedTileContentUrls: string[] = [];
    const requestedVectorUrls: string[] = [];

    const hub = new SceneGisRuntime(scene, {
      pageBaseUrl: subpathViewerUrl,
      basemap: {
        maxVisibleTilesPerFrame: 4,
        loadTileTexture: async ({ url }) => {
          requestedBasemapUrls.push(url);
          return { texture: null, estimatedBytes: 1024 };
        },
      },
      tilesets: {
        fetchTilesetJson: async (url) => {
          requestedTilesetJsonUrls.push(url);
          return {
            asset: { version: '1.1' },
            geometricError: 100,
            root: {
              boundingVolume: { sphere: [0, 0, 0, 30] },
              geometricError: 0,
              content: { uri: 'Data/root.glb' },
            },
          };
        },
        loadTileContent: async ({ resolvedUrl, parentNode }) => {
          requestedTileContentUrls.push(resolvedUrl);
          const m = MeshBuilder.CreateBox('subpath_ts_box', { size: 2 }, scene);
          m.parent = parentNode;
          return { meshes: [m] };
        },
      },
      vectors: {
        fetchText: async (url) => {
          requestedVectorUrls.push(url);
          return JSON.stringify({
            type: 'FeatureCollection',
            features: [{
              type: 'Feature',
              properties: { name: '入口' },
              geometry: { type: 'Point', coordinates: [cfg.anchor.longitude, cfg.anchor.latitude] },
            }],
          });
        },
      },
    });

    camera.position.set(0, 25, -25);
    camera.setTarget(Vector3.Zero());
    camera.getViewMatrix(true);

    hub.sync({
      ...cfg,
      basemap: {
        ...cfg.basemap,
        providerKind: 'platform-relative-xyz',
        urlTemplate: '/api/v1/gis/tiles/{z}/{x}/{y}.png',
        radiusMeters: 800,
      },
      tilesetLayers: [{
        id: 'ts-subpath',
        name: '子路径倾斜',
        visible: true,
        sourceKind: 'url',
        url: '/api/v1/gis/park/tileset.json',
        sourceUpAxis: 'z-up',
        geoAlignMode: 'local-origin',
        offsetMeters: { x: 0, y: 0, z: 0 },
        yawDegrees: 0,
        scale: 1,
        maxScreenSpaceError: 16,
        maxCacheMiB: 128,
      }],
      vectorLayers: [{
        id: 'vec-subpath',
        name: '子路径矢量',
        visible: true,
        sourceKind: 'url',
        sourceUrl: '/api/v1/gis/campus.geojson',
        crs: 'WGS84',
        elevationOffsetMeters: 0,
        style: {
          pointColor: '#38bdf8',
          pointSizeMeters: 2,
          showPointLabel: false,
          lineColor: '#22d3ee',
          lineWidthMeters: 1,
          lineElevationMeters: 0.1,
          polygonMode: 'flat',
          polygonColor: '#3b82f6',
          polygonOpacity: 0.5,
          defaultExtrudeHeightMeters: 10,
        },
      }],
    });

    hub.basemapRuntime.updateForCamera({ x: 0, y: 120, z: 0 }, 0.8, 720);
    await new Promise((r) => setTimeout(r, 30));
    hub.tilesetRuntime.stepFrame(true);
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(requestedBasemapUrls.length > 0 && requestedBasemapUrls.every((u) => u.startsWith('/subpath/api/v1/gis/tiles/')));
    assert.deepEqual(requestedTilesetJsonUrls, ['/subpath/api/v1/gis/park/tileset.json']);
    assert.deepEqual(requestedTileContentUrls, ['/subpath/api/v1/gis/park/Data/root.glb']);
    assert.deepEqual(requestedVectorUrls, ['/subpath/api/v1/gis/campus.geojson']);

    // 6. 直接调用 ExternalTileset3DController.loadTilesetFromJson(json, '/api/...') 同样自动补齐反代前缀
    const directTileUrls: string[] = [];
    const directCtrl = new ExternalTileset3DController(scene, {
      pageBaseUrl: subpathViewerUrl,
      loadTileContent: async ({ resolvedUrl, parentNode }) => {
        directTileUrls.push(resolvedUrl);
        const m = MeshBuilder.CreateBox('direct_subpath_box', { size: 2 }, scene);
        m.parent = parentNode;
        return { meshes: [m] };
      },
    });
    directCtrl.loadTilesetFromJson({
      asset: { version: '1.1' },
      geometricError: 100,
      root: {
        boundingVolume: { sphere: [0, 0, 0, 30] },
        geometricError: 0,
        content: { uri: 'sub/tile_0.glb' },
      },
    }, '/api/v1/gis/direct/tileset.json');
    directCtrl.setEnabled(true);
    directCtrl.update(camera, { width: 1280, height: 720 });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(directTileUrls, ['/subpath/api/v1/gis/direct/sub/tile_0.glb']);
    directCtrl.dispose();

    hub.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('性能监控 HUD 展示 GIS 指标与复制性能报告摘要（未启用 GIS 零额外渲染）', () => {
  const sampleGisMetrics = {
    enabled: true,
    basemap: {
      visible: true,
      activeZoom: 16,
      desiredTileCount: 16,
      visibleTileCount: 12,
      cachedTileCount: 24,
      cachedBytes: 24 * 1024 * 1024,
      activeDownloads: 0,
      queuedDownloads: 0,
      failedTileCount: 0,
      evictedTileCount: 2,
    },
    tilesets: {
      layerCount: 1,
      visibleLayerCount: 1,
      totalTiles: 20,
      loadedTiles: 9,
      visibleTiles: 5,
      cachedBytes: Math.round(64.5 * 1024 * 1024),
      failedTileCount: 0,
      layers: [{
        id: 'ts-secret-id',
        name: '机密园区名称',
        visible: true,
        phase: 'ready' as const,
        error: null,
        totalTiles: 20,
        loadedTiles: 9,
        visibleTiles: 5,
        cachedBytes: Math.round(64.5 * 1024 * 1024),
        failedTileCount: 0,
      }],
    },
    vectors: {
      layerCount: 2,
      visibleLayerCount: 2,
      totalPoints: 3,
      totalLines: 4,
      totalPolygons: 8,
      layers: [{
        id: 'vec-secret',
        name: '涉密边界名称',
        visible: true,
        phase: 'ready' as const,
        error: null,
        pointCount: 3,
        lineCount: 4,
        polygonCount: 8,
      }],
    },
  };

  // 1. 纯数值摘要与禁用/非法回退
  assert.equal(summarizeSceneGisMetrics(null), null);
  assert.equal(summarizeSceneGisMetrics({ ...sampleGisMetrics, enabled: false }), null);
  const summary = summarizeSceneGisMetrics(sampleGisMetrics)!;
  assert.equal(summary.basemapActiveZoom, 16);
  assert.equal(summary.basemapVisibleTiles, 12);
  assert.equal(summary.basemapCachedMiB, 24);
  assert.equal(summary.tilesetVisibleTiles, 5);
  assert.equal(summary.tilesetCachedMiB, 64.5);
  assert.equal(summary.vectorTotalFeatures, 15);
  assert.equal(summarizeLatestScenePerformanceGis([{ gis: null }]), null);

  // 2. ScenePerformanceMonitor.sample() 与 createReport()：未启用零字段，启用带摘要
  const { engine, scene } = createHeadlessScene();
  try {
    let activeGis: typeof sampleGisMetrics | null = null;
    const monitor = new ScenePerformanceMonitor(engine, scene, {
      getRuntimeMetrics: () => ({
        loading: {} as never,
        fullSyncCount: 0,
        selectionSyncCount: 0,
        lastFullSyncDurationMs: 0,
        maxFullSyncDurationMs: 0,
        lastSelectionSyncDurationMs: 0,
        maxSelectionSyncDurationMs: 0,
        lastSelectionChangedEntityCount: 0,
        modelRuntimeCount: 0,
        modelArrayInstanceEntityCount: 0,
        modelArrayParameterVariantCount: 0,
        modelArrayBatchCount: 0,
        modelArrayBatchEntityCount: 0,
        modelArrayBatchMeshCount: 0,
        modelArrayScreenSpaceProxyBatchCount: 0,
        modelArraySolidProxyEntityCount: 0,
        modelArrayFrameProxyEntityCount: 0,
        modelArrayProxyEntityCount: 0,
        modelArrayDetailedEntityCount: 0,
        gis: activeGis,
      }),
      getEditThinInstancePlanMetrics: () => ({
        planCount: 0,
        lastDurationMs: 0,
        maxDurationMs: 0,
        entityCount: 0,
        groupCount: 0,
        thinInstanceEntityCount: 0,
      }),
      collectDetailedGpuWorkloads: false,
    });

    const offSnap = monitor.sample();
    assert.equal('gis' in offSnap, false, '未启用 GIS 时性能快照不应包含 gis 键');
    const offReport = JSON.parse(monitor.createReport()) as { summary: Record<string, unknown> };
    assert.equal('gis' in offReport.summary, false, '未启用 GIS 时性能报告摘要不应包含 gis 键');

    activeGis = sampleGisMetrics;
    const onSnap = monitor.sample();
    assert.equal(onSnap.gis?.enabled, true);
    const onReport = JSON.parse(monitor.createReport()) as {
      summary: { gis?: typeof summary };
    };
    assert.equal(onReport.summary.gis?.basemapActiveZoom, 16);
    assert.equal(onReport.summary.gis?.tilesetVisibleTiles, 5);
    assert.equal(onReport.summary.gis?.vectorTotalFeatures, 15);
    monitor.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }

  // 3. EditorPerformanceRunSession 与 PlayerPerformanceSession 白名单报告：包含纯数值 GIS 摘要且不泄漏图层名
  const telemetry = {
    frames: 0,
    candidateRebuilds: 0,
    contextSignatureBuilds: 0,
    diagnosticWrites: 0,
    lastFrameTimeMs: null,
    maxFrameTimeMs: null,
  };
  let now = 0;
  const runSession = createEditorPerformanceRunSession(telemetry, () => now);
  now = 3000;
  const basePerfSnapshot = {
    sampledAt: new Date(3000).toISOString(),
    fps: 60,
    frameTimeMs: 12,
    renderTimeMs: 8,
    activeMeshesEvaluationMs: 1,
    gpuFrameTimeMs: null,
    cpuFrameMs: 12,
    gpuFrameMs: null,
    gpuTimingStatus: 'unsupported' as const,
    gpuFrameSamples: 0,
    shaderCompilationMs: 0,
    drawCalls: 42,
    activeMeshes: 20,
    totalMeshes: 30,
    totalVertices: 5000,
    thinInstances: 0,
    activeThinInstances: 0,
    estimatedActiveVertexInvocations: 5000,
    estimatedActiveTriangleInvocations: 1600,
    longTaskCount: 0,
    longTaskDurationMs: 0,
    gpuMaterialTotals: {
      doubleSidedVertexInvocations: 0,
      alphaTestedVertexInvocations: 0,
      alphaBlendedVertexInvocations: 0,
    },
    runtime: {
      modelArrayDetailedEntityCount: 0,
      modelArrayProxyEntityCount: 0,
      lastFullSyncDurationMs: 0,
      lastSelectionSyncDurationMs: 0,
      lastSelectionChangedEntityCount: 0,
    },
    editThinInstancePlan: { lastDurationMs: 0, entityCount: 0 },
  };
  runSession.record({ ...basePerfSnapshot, gis: sampleGisMetrics }, telemetry);
  const runReportText = runSession.createReport();
  const runReport = JSON.parse(runReportText) as {
    summary: { gis?: typeof summary };
    samples: Array<{ gis?: typeof summary }>;
  };
  assert.equal(runReport.summary.gis?.basemapActiveZoom, 16);
  assert.equal(runReport.samples[0].gis?.vectorTotalFeatures, 15);
  assert.equal(runReportText.includes('机密园区名称'), false, '性能运行报告不得泄漏图层名称');
  assert.equal(runReportText.includes('涉密边界名称'), false, '性能运行报告不得泄漏矢量图层名称');

  let emitPlayerSample: ((snap: typeof basePerfSnapshot & { gis?: typeof sampleGisMetrics }) => void) | null = null;
  const playerSession = startPlayerPerformanceSession(
    true,
    () => ({
      start: (cb) => { emitPlayerSample = cb as typeof emitPlayerSample; },
      dispose() {},
    }),
    () => {},
    () => 3000,
  )!;
  emitPlayerSample!({ ...basePerfSnapshot, gis: sampleGisMetrics });
  const playerReportText = playerSession.createReport();
  const playerReport = JSON.parse(playerReportText) as { summary: { gis?: typeof summary } };
  assert.equal(playerReport.summary.gis?.tilesetCachedMiB, 64.5);
  assert.equal(playerReportText.includes('机密园区名称'), false);
  playerSession.dispose();

  // 4. 实际渲染 ScenePerformanceHud：启用 GIS 展示完整指标，未启用零额外渲染
  const hudFile = new URL('../../src/editor/panels/scene-view/ScenePerformanceHud.tsx', import.meta.url);
  const hudSource = readFileSync(hudFile, 'utf8');
  const hudModule: { exports: { ScenePerformanceHud?: React.ComponentType<Record<string, unknown>> } } = { exports: {} };
  runInNewContext(
    ts.transpileModule(hudSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
      },
    }).outputText,
    { exports: hudModule.exports, module: hudModule, require: createRequire(hudFile) },
  );
  const HudComponent = hudModule.exports.ScenePerformanceHud!;
  const commonHudProps = {
    showPerformanceHud: true,
    isPerformanceHudExpanded: true,
    hasStoppedPerformanceReport: false,
    isPerformanceRun: false,
    setPerformanceRunHudExpanded: () => {},
    setPerformanceHudExpanded: () => {},
    handleCopyPerformanceRunReport: async () => {},
    handleCopyPerformanceReport: async () => {},
  };

  // 未启用 GIS（无 gis 字段 & enabled=false）：零 GIS 渲染
  const htmlWithoutGis = renderToStaticMarkup(
    React.createElement(HudComponent, { ...commonHudProps, performanceSnapshot: basePerfSnapshot }),
  );
  assert.doesNotMatch(htmlWithoutGis, /GIS 底图|GIS 3D Tiles|GIS GeoJSON/);

  const htmlDisabledGis = renderToStaticMarkup(
    React.createElement(HudComponent, {
      ...commonHudProps,
      performanceSnapshot: { ...basePerfSnapshot, gis: { ...sampleGisMetrics, enabled: false } },
    }),
  );
  assert.doesNotMatch(htmlDisabledGis, /GIS 底图|GIS 3D Tiles|GIS GeoJSON/);

  // 显式 performanceSnapshot.gis.enabled === false 时，即使 runtime.gis 残留 enabled=true 也不得误渲染
  const htmlExplicitDisabledOverStaleRuntime = renderToStaticMarkup(
    React.createElement(HudComponent, {
      ...commonHudProps,
      performanceSnapshot: {
        ...basePerfSnapshot,
        gis: { ...sampleGisMetrics, enabled: false },
        runtime: { ...basePerfSnapshot.runtime, gis: sampleGisMetrics },
      },
    }),
  );
  assert.doesNotMatch(htmlExplicitDisabledOverStaleRuntime, /GIS 底图|GIS 3D Tiles|GIS GeoJSON/);

  // 启用 GIS（performanceSnapshot.gis.enabled === true）：展示底图缩放级/活跃瓦片/缓存显存、3D Tiles 与 GeoJSON
  const htmlWithGis = renderToStaticMarkup(
    React.createElement(HudComponent, {
      ...commonHudProps,
      performanceSnapshot: { ...basePerfSnapshot, gis: sampleGisMetrics },
    }),
  );
  assert.match(htmlWithGis, /GIS 底图<\/dt><dd>Z16 · 12\/16 瓦片 · 24\.0 MiB/);
  assert.match(htmlWithGis, /GIS 3D Tiles<\/dt><dd>5\/9 瓦片 · 64\.5 MiB/);
  assert.match(htmlWithGis, /GIS GeoJSON<\/dt><dd>15 要素（点 3 \/ 线 4 \/ 面 8）/);
  assert.doesNotMatch(htmlWithGis, /NaN|undefined/);

  // 兼容仅挂载在 runtime.gis 的旧快照结构
  const htmlWithRuntimeGis = renderToStaticMarkup(
    React.createElement(HudComponent, {
      ...commonHudProps,
      performanceSnapshot: {
        ...basePerfSnapshot,
        runtime: { ...basePerfSnapshot.runtime, gis: sampleGisMetrics },
      },
    }),
  );
  assert.match(htmlWithRuntimeGis, /GIS 底图<\/dt><dd>Z16 · 12\/16 瓦片 · 24\.0 MiB/);

  // 5. 发布态 Viewer ?performance=1 面板（PlayerPerformanceDiagnosticsOverlay）源码包含条件 GIS 摘要渲染
  const playerAppSource = readFileSync(new URL('../../src/player/PlayerApp.tsx', import.meta.url), 'utf8');
  assert.match(playerAppSource, /performanceSnapshot\.gis\?\.enabled/);
  assert.match(playerAppSource, /basemapActiveZoom[\s\S]*tilesetVisibleTiles[\s\S]*vectorTotalFeatures/);
});

test('按需懒加载 GIS 相机桥（createLazyGisCameraViewBridge）：异步 chunk 未结算窗口期高空鸟瞰视角零截断与交错竞态守护', async () => {
  const engine = new NullEngine({ renderWidth: 1280, renderHeight: 720 });
  const scene = new Scene(engine);
  const camera = new ArcRotateCamera('lazyGisCam', Math.PI / 4, Math.PI / 3, 28, Vector3.Zero(), scene);
  applyDigitalTwinCameraControlStandard(camera, { zoom: 10, pan: 10, rotate: 10 });
  const viewController = new ArcRotateCameraViewController(camera, engine, scene);

  let loadCount = 0;
  let releaseChunk!: () => void;
  const gatePromise = new Promise<void>((resolve) => {
    releaseChunk = resolve;
  });

  const bridge = createLazyGisCameraViewBridge(camera, {
    loadControllerModule: async () => {
      loadCount += 1;
      await gatePromise;
      return import('../../src/runtime/babylon/gis/gisCameraAdaptation.ts');
    },
  });
  const obs = scene.onBeforeRenderObservable.add(() => {
    bridge.syncDynamicFrame();
    syncDigitalTwinCameraPanScale(camera);
  });

  try {
    // 1. 非 GIS 场景绝不触发动态 import()
    bridge.setBaseViewDistance(5_000);
    bridge.setGisConfig(undefined);
    assert.equal(loadCount, 0);
    assert.equal(camera.maxZ, 5_000);
    assert.equal(camera.upperRadiusLimit, 5_000);

    // 2. GIS 大场景（覆盖半径 30km）+ 保存了 25km 高空鸟瞰视角：在动态 chunk 下载完成前渲染首帧或二次 setViewDistance 绝不截断 radius
    const gis30k = createDefaultSceneGisConfig(true);
    gis30k.basemap.radiusMeters = 30_000;
    bridge.setGisConfig(gis30k);
    assert.equal(loadCount, 1);
    assert.equal(camera.upperRadiusLimit, 45_000, '异步 chunk 未到达前必须立即放宽 upperRadiusLimit');
    assert.ok(camera.maxZ >= 40_500, '异步 chunk 未到达前首帧 maxZ 必须立即覆盖 30km 底图');

    viewController.applyCameraView(
      {
        savedPose: { alpha: Math.PI / 4, beta: Math.PI / 4, radius: 25_000, target: { x: 0, y: 0, z: 0 } },
        savedOrientation: 'orbit',
        savedProjection: 'perspective',
        viewDistance: 5_000,
      },
      { animate: false, lockStandardOrientation: false },
    );
    bridge.syncDynamicFrame();
    // 模拟 chunk 未到达期间 React useEffect 二次同步 setViewDistance 及 Babylon 首帧渲染（触发 _checkLimits）
    bridge.setBaseViewDistance(5_000);
    scene.render();
    assert.equal(camera.radius, 25_000, '首帧渲染与二次 setViewDistance 不得把保存的 25km 鸟瞰视角砍回 5km');
    assert.ok(camera.maxZ >= 68_750);

    // 模拟悬空期内外部超大聚焦（ensureBoundsVisible）抬升 maxZ 至 180km，随后 chunk 到达应保留该外部抬升
    focusArcRotateCameraViewOnBounds(
      viewController,
      camera,
      engine,
      { center: { x: 0, y: 0, z: 0 }, radiusMeters: 90_000 },
      { animate: false, useModelFocusAngle: false, maxRadiusMeters: Number.POSITIVE_INFINITY, ensureBoundsVisible: true },
    );
    const expandedExternalMaxZ = camera.maxZ;
    assert.ok(expandedExternalMaxZ > 150_000);

    releaseChunk();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(camera.maxZ, expandedExternalMaxZ, '动态 chunk 到达后必须保留悬空期内的 ensureBoundsVisible 抬升');

    // 3. 悬空期内启用 GIS -> ensureBoundsVisible 抬升 -> 悬空期内立刻关闭 GIS(null)：chunk 到达后必须精确恢复 baseViewDistance 且不卡死在外部 maxZ
    const cam2 = new ArcRotateCamera('lazyGisCam2', Math.PI / 4, Math.PI / 3, 28, Vector3.Zero(), scene);
    const vc2 = new ArcRotateCameraViewController(cam2, engine, scene);
    let release2!: () => void;
    const gate2 = new Promise<void>((r) => {
      release2 = r;
    });
    const bridge2 = createLazyGisCameraViewBridge(cam2, {
      loadControllerModule: async () => {
        await gate2;
        return import('../../src/runtime/babylon/gis/gisCameraAdaptation.ts');
      },
    });
    bridge2.setBaseViewDistance(6_000);
    bridge2.setGisConfig(gis30k);
    focusArcRotateCameraViewOnBounds(
      vc2,
      cam2,
      engine,
      { center: { x: 0, y: 0, z: 0 }, radiusMeters: 80_000 },
      { animate: false, useModelFocusAngle: false, maxRadiusMeters: Number.POSITIVE_INFINITY, ensureBoundsVisible: true },
    );
    assert.ok(cam2.maxZ > 100_000);
    // 在 chunk resolve 前关闭 GIS
    bridge2.setGisConfig(null);
    assert.equal(cam2.maxZ, 6_000);
    assert.equal(cam2.upperRadiusLimit, 6_000);
    release2();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(cam2.maxZ, 6_000, '悬空期已关闭 GIS 后，迟到 resolve 的 chunk 不得重新恢复旧外部 maxZ');
    assert.equal(cam2.upperRadiusLimit, 6_000);
    vc2.dispose();
  } finally {
    scene.onBeforeRenderObservable.remove(obs);
    viewController.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('gisAssetStore 受控本地 GeoJSON stat/read：支持非 cwd 工程相对路径、绝对路径、>16MiB 拦截与路径穿越防御', async () => {
  const tempWs = mkdtempSync(path.join(os.tmpdir(), 'zending-gis-stat-read-'));
  try {
    const projectRoot = path.join(tempWs, 'CampusProject');
    const outsideDir = path.join(tempWs, 'Outside');
    const gisImportDir = path.join(projectRoot, 'Assets', 'Gis', 'Import-real');
    mkdirSync(gisImportDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const validGeoJson = JSON.stringify({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: '真实磁盘园区围栏' },
          geometry: {
            type: 'Polygon',
            coordinates: [[[120.1, 30.1], [120.2, 30.1], [120.2, 30.2], [120.1, 30.2], [120.1, 30.1]]],
          },
        },
      ],
    });
    const validPath = path.join(gisImportDir, 'redline.geojson');
    writeFileSync(validPath, validGeoJson, 'utf8');

    const outsidePath = path.join(outsideDir, 'secret.geojson');
    writeFileSync(outsidePath, validGeoJson, 'utf8');

    // 通过工程导入接口生成的编码绝对路径 URL
    const imported = await importGeoJsonFileIntoProject(projectRoot, validPath);
    // 项目相对 URL（常见于跨机器打开 SOURCE 包或夹具）
    const relLocalUrl = 'editor-asset://local/Assets/Gis/Import-real/redline.geojson';
    const relProjectUrl = 'editor-asset://project/Assets/Gis/Import-real/redline.geojson';
    const missingUrl = 'editor-asset://local/Assets/Gis/Import-real/missing.geojson';
    const traversalUrl = 'editor-asset://local/Assets/Gis/../../../Outside/secret.geojson';
    const outsideAbsUrl = `editor-asset://local/${encodeURIComponent(outsidePath)}`;

    const stats = await statLocalGeoJsonAssetUrls(
      [imported.sourceUrl, relLocalUrl, relProjectUrl, missingUrl, traversalUrl, outsideAbsUrl],
      { projectRoot },
    );
    assert.equal(stats[imported.sourceUrl]?.exists, true);
    assert.equal(stats[imported.sourceUrl]?.sizeBytes, Buffer.byteLength(validGeoJson, 'utf8'));
    assert.equal(stats[relLocalUrl]?.exists, true, '非 process.cwd() 下的工程相对 editor-asset://local/Assets/... 必须正确解析至 projectRoot');
    assert.equal(stats[relProjectUrl]?.exists, true, 'editor-asset://project/Assets/... 必须正确解析至 projectRoot');
    assert.equal(stats[missingUrl]?.exists, false);
    assert.equal(stats[traversalUrl]?.exists, false, '路径穿越必须拒绝');
    assert.equal(stats[outsideAbsUrl]?.exists, false, '未授权外部目录必须拒绝');

    const texts = await readLocalGeoJsonAssetTexts(
      [imported.sourceUrl, relLocalUrl, relProjectUrl, missingUrl, traversalUrl, outsideAbsUrl],
      { projectRoot },
    );
    assert.equal(texts[imported.sourceUrl], validGeoJson);
    assert.equal(texts[relLocalUrl], validGeoJson);
    assert.equal(texts[relProjectUrl], validGeoJson);
    assert.equal(texts[missingUrl], undefined);
    assert.equal(texts[traversalUrl], undefined);
    assert.equal(texts[outsideAbsUrl], undefined);
  } finally {
    rmSync(tempWs, { recursive: true, force: true });
  }
});
