import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, promises as fs, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  geoToLocalMeters,
  localMetersToGeo,
  wgs84ToGcj02,
} from '../../electron/shared/geoTransform.ts';
import {
  computeGisEnvironmentModelYawRadians,
  createDefaultGisBlenderModelingConfig,
  normalizeGisBlenderDroneVideoConfig,
  normalizeGisBlenderModelingConfig,
  sanitizeGisModelingSlug,
  selectGisEnvironmentVariant,
} from '../../electron/shared/gisBlenderModelingContract.ts';
import {
  composeContactSheetRgba,
  computeOrthoZeroShiftCorrelation,
  decodeBasicPngToRgba,
  encodeRgbaToRgbPng,
  renderEnuAuditGridPng,
  type RawRgbaImage,
} from '../../electron/shared/gisBlenderOrthoImage.ts';
import {
  buildGisBlenderPreviewGeometry,
  buildGisBlenderSiteFeed,
  buildSiteOriginMetadata,
  createStandardEnuAnchor,
  type OsmOverpassResponse,
} from '../../electron/shared/gisBlenderSiteFeedBuilder.ts';

const electronStubHost = mkdtempSync(path.join(os.tmpdir(), 'gis-blender-electron-stub-'));
const electronStub = `data:text/javascript,${encodeURIComponent(
  `export const app={isPackaged:false,getPath:()=>${JSON.stringify(electronStubHost)},getAppPath:()=>process.cwd()}; export const dialog={},ipcMain={},net={},shell={},BrowserWindow={},protocol={},session={},nativeImage={createFromBuffer:()=>({isEmpty:()=>true,getSize:()=>({width:0,height:0}),toBitmap:()=>Buffer.alloc(0)})};`,
)}`;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') return next(electronStub, context);
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      if (specifier.endsWith('.js')) {
        const target = new URL(specifier, context.parentURL);
        const source = new URL(`${target.href.slice(0, -3)}.ts`);
        if (!existsSync(fileURLToPath(target)) && existsSync(fileURLToPath(source))) {
          return next(source.href, context);
        }
      }
    }
    return next(specifier, context);
  },
});

after(() => {
  hooks.deregister();
  rmSync(electronStubHost, { recursive: true, force: true });
});

const [
  { listModelPackageVariants, scanModelPackage },
  { importGisBlenderEnvironmentPackageIntoProject },
  {
    inspectGisBlenderToolchain,
    previewGisBlenderSiteFeed,
    runGisBlenderDroneVideoJob,
    runGisBlenderModelingJob,
    scaffoldGisModelingWorkspace,
  },
  {
    fetchSrtmElevationBaseline,
    parseCoordinateSearchQuery,
    searchGisModelingSiteAnchor,
  },
  { createLightingBakeEngineConfigurationService },
  { getSharedLightingBakeEngineConfigurationService },
  { shouldIncludeInLocalConflictCopy },
  { AgentKnowledgeBase },
] = await Promise.all([
  import('../../electron/ipc/modelPackageScanner.ts'),
  import('../../electron/ipc/projectAssetStore.ts'),
  import('../../electron/ipc/gisBlenderModelingService.ts'),
  import('../../electron/ipc/gisBlenderTileFetcher.ts'),
  import('../../electron/ipc/lightingBakeEngineConfiguration.ts'),
  import('../../electron/ipc/lightingBakeService.ts'),
  import('../../electron/ipc/dataPlatformProjectService.ts'),
  import('../../electron/editor-agent/agentKnowledgeBase.ts'),
]);

function createMinimalValidGlb(): Buffer {
  // 最小合法自包含 glTF 2.0 Binary：单个三角形，严格 4 字节对齐
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 0, -10]);
  const binRaw = Buffer.from(positions.buffer);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binChunk = Buffer.concat([binRaw, Buffer.alloc(binPad, 0)]);

  const gltfJson = JSON.stringify({
    asset: { version: '2.0', generator: 'gis-blender-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'Ground_Ortho' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binRaw.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binRaw.length, target: 34962 }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, -10],
        max: [10, 0, 0],
      },
    ],
  });
  const jsonRaw = Buffer.from(gltfJson, 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonChunk.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binChunk.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  return Buffer.concat([header, jsonHdr, jsonChunk, binHdr, binChunk]);
}

function createSyntheticPatternImage(width: number, height: number, shiftX = 0, shiftY = 0): RawRgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sx = x - shiftX;
      const sy = y - shiftY;
      // 非周期多频 + 局部建筑色块特征，确保相关峰唯一尖锐
      const wave =
        Math.sin(sx * 0.17) * Math.cos(sy * 0.13) * 55
        + Math.sin((sx + sy) * 0.07) * 35;
      const blockA = sx >= 28 && sx <= 54 && sy >= 22 && sy <= 60 ? 95 : 0;
      const blockB = sx >= 74 && sx <= 104 && sy >= 64 && sy <= 98 ? -70 : 0;
      const lum = Math.max(10, Math.min(245, Math.round(122 + wave + blockA + blockB)));
      const idx = (y * width + x) * 4;
      data[idx] = lum;
      data[idx + 1] = Math.min(255, lum + 6);
      data[idx + 2] = Math.max(0, lum - 8);
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

test('GIS + Blender 契约归一化、slug 防路径穿越与 URL 安全过滤', () => {
  assert.equal(sanitizeGisModelingSlug('../../etc/passwd'), 'etc_passwd');
  assert.equal(sanitizeGisModelingSlug('..'), 'gis_site');
  assert.equal(sanitizeGisModelingSlug('   '), 'gis_site');
  assert.equal(sanitizeGisModelingSlug('Wuxi-Park_2026!'), 'wuxi-park_2026');

  const cfg = normalizeGisBlenderModelingConfig({
    siteName: '无锡智造园区\u0000\u0007',
    slug: '../../../bad',
    radiusMeters: 99_999,
    imageryZoom: 28,
    sceneBasemapUrlTemplate: 'javascript:alert(1)',
    sceneBasemapLocalRootUrl: 'file:///C:/Windows/System32',
    excludeBoxes: [
      { id: 'b1', x0: 40, y0: 20, x1: -10, y1: -5 },
      { id: 'tiny', x0: 0, y0: 0, x1: 0.1, y1: 0.1 },
    ],
    heroBuildings: [
      {
        id: 'h1',
        name: '1号厂房',
        cx: 12,
        cy: -8,
        lengthMeters: 80,
        widthMeters: 36,
        eaveHeightMeters: 14,
        ridgeHeightMeters: 10, // 故意小于檐高，应自动纠偏
        roofKind: 'gable',
        hasSolarArrays: true,
        facadeKind: 'industrial',
        signText: 'ZENDING',
      },
    ],
  });

  assert.equal(cfg.siteName, '无锡智造园区');
  assert.equal(cfg.slug, 'bad');
  assert.equal(cfg.radiusMeters, 2500);
  assert.equal(cfg.imageryZoom, 20);
  assert.equal(cfg.sceneBasemapUrlTemplate, undefined);
  assert.equal(cfg.sceneBasemapLocalRootUrl, undefined);
  assert.equal(cfg.excludeBoxes.length, 1);
  assert.deepEqual(
    {
      x0: cfg.excludeBoxes[0].x0,
      x1: cfg.excludeBoxes[0].x1,
      y0: cfg.excludeBoxes[0].y0,
      y1: cfg.excludeBoxes[0].y1,
    },
    { x0: -10, x1: 40, y0: -5, y1: 20 },
  );
  assert.ok(cfg.heroBuildings[0].ridgeHeightMeters > cfg.heroBuildings[0].eaveHeightMeters);

  const drone = normalizeGisBlenderDroneVideoConfig({
    mode: 'fpv-flythrough',
    frameCount: 5,
    samples: 999,
    fpvWaypoints: [{ x: 1, y: 2, z: -50 }],
  });
  assert.equal(drone.frameCount, 16);
  assert.equal(drone.samples, 128);
  assert.ok(drone.fpvWaypoints.length >= 2);
});

test('Blender ENU → glTF 2.0 Y-up → Babylon 左手系 1:1 坐标对齐误差 < 1mm', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    for (const northYawDegrees of [0, 30, 90, -45, 135, 180]) {
      const anchor = {
        longitude: 120.3119,
        latitude: 31.4912,
        altitudeMeters: 12,
        northYawDegrees,
        crs: 'WGS84' as const,
      };
      const enuAnchor = createStandardEnuAnchor(anchor);

      // 在真实地球上取目标点：相对原点偏东 85.4m、偏北 142.7m、高 18.5m
      const targetGeo = localMetersToGeo(enuAnchor, { x: 85.4, y: 18.5, z: 142.7 }, 'WGS84');
      // 编辑器场景期望的 Babylon 局部坐标
      const expectedLocal = geoToLocalMeters(anchor, {
        longitude: targetGeo.longitude,
        latitude: targetGeo.latitude,
        altitudeMeters: targetGeo.altitudeMeters,
        crs: 'WGS84',
      });

      // Blender ENU 坐标：(E=85.4, N=142.7, U=18.5) -> glTF 2.0 Y-up: (E, U, -N)
      const ptGltf = new Vector3(85.4, 18.5, -142.7);

      const envRoot = new TransformNode(`envRoot_${northYawDegrees}`, scene);
      envRoot.rotation.y = computeGisEnvironmentModelYawRadians(northYawDegrees);

      // Babylon GLTFLoader 在左手系下的标准 __root__ 变换
      const gltfRoot = new TransformNode(`__root__${northYawDegrees}`, scene);
      gltfRoot.parent = envRoot;
      gltfRoot.rotationQuaternion = new Quaternion(0, 1, 0, 0);
      gltfRoot.scaling = new Vector3(1, 1, -1);

      const actualWorld = Vector3.TransformCoordinates(ptGltf, gltfRoot.computeWorldMatrix(true));
      assert.ok(
        Math.abs(actualWorld.x - expectedLocal.x) < 1e-3,
        `yaw=${northYawDegrees}: X mismatch ${actualWorld.x} vs ${expectedLocal.x}`,
      );
      assert.ok(
        Math.abs(actualWorld.y - expectedLocal.y) < 1e-3,
        `yaw=${northYawDegrees}: Y mismatch ${actualWorld.y} vs ${expectedLocal.y}`,
      );
      assert.ok(
        Math.abs(actualWorld.z - expectedLocal.z) < 1e-3,
        `yaw=${northYawDegrees}: Z mismatch ${actualWorld.z} vs ${expectedLocal.z}`,
      );
    }
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('Step 1–3 核心清洗引擎：拆迁伪框剔除、Hero 去重、多源碎片合并与防穿模树木安全排除掩膜', () => {
  const anchor = {
    longitude: 120.285,
    latitude: 31.525,
    altitudeMeters: 0,
    northYawDegrees: 0,
    crs: 'WGS84' as const,
  };
  const enuAnchor = createStandardEnuAnchor(anchor);
  const enuToLonLat = (x: number, y: number, crs: 'WGS84' | 'GCJ02' = 'WGS84'): [number, number] => {
    const g = localMetersToGeo(enuAnchor, { x, y: 0, z: y }, 'WGS84');
    if (crs === 'GCJ02') {
      const m = wgs84ToGcj02(g.longitude, g.latitude);
      return [m.longitude, m.latitude];
    }
    return [g.longitude, g.latitude];
  };
  const rectRingGeo = (x0: number, y0: number, x1: number, y1: number, crs: 'WGS84' | 'GCJ02' = 'WGS84') => [
    enuToLonLat(x0, y0, crs),
    enuToLonLat(x1, y0, crs),
    enuToLonLat(x1, y1, crs),
    enuToLonLat(x0, y1, crs),
    enuToLonLat(x0, y0, crs),
  ];

  const sceneGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '研发主楼', building: 'commercial', height: 26 },
        geometry: { type: 'Polygon', coordinates: [rectRingGeo(60, 40, 100, 70, 'GCJ02')] },
      },
      {
        type: 'Feature',
        properties: { name: '园区景观河', natural: 'water' },
        geometry: { type: 'Polygon', coordinates: [rectRingGeo(-180, -140, 180, -110, 'WGS84')] },
      },
      {
        type: 'Feature',
        properties: { name: '园区主干道', highway: 'primary' },
        geometry: {
          type: 'LineString',
          coordinates: [enuToLonLat(-200, -80), enuToLonLat(200, -80)],
        },
      },
      {
        type: 'Feature',
        properties: { name: '微碎片退化框', building: 'yes' },
        geometry: { type: 'Polygon', coordinates: [rectRingGeo(10, 10, 11, 11, 'WGS84')] },
      },
    ],
  });

  const osmRectWay = (id: number, x0: number, y0: number, x1: number, y1: number, tags: Record<string, string>) => ({
    type: 'way' as const,
    id,
    tags,
    geometry: rectRingGeo(x0, y0, x1, y1, 'WGS84').map(([lon, lat]) => ({ lat, lon })),
  });

  const osmResponse: OsmOverpassResponse = {
    elements: [
      // 1. 拆迁空地里的幽灵旧房框（落入 excludeBox）
      osmRectWay(101, -120, 60, -80, 90, { building: 'yes', name: '已拆迁旧棚' }),
      // 2. 与 Hero 精细厂房完全重叠的粗略 OSM 框（应被防穿模去除）
      osmRectWay(102, -45, -20, 45, 20, { building: 'industrial', name: '旧OSM厂房框' }),
      // 3. 与场景 GCJ-02 研发主楼重叠的 OSM 重复框（应被多源碎片去重去除，保留场景图层）
      osmRectWay(103, 62, 42, 98, 68, { building: 'yes', name: 'OSM重复框' }),
      // 4. 周边合法独立厂房（应保留）
      osmRectWay(104, -150, -50, -90, -10, { building: 'warehouse', 'building:levels': '2' }),
    ],
  };

  const config = normalizeGisBlenderModelingConfig({
    ...createDefaultGisBlenderModelingConfig(anchor, '测试智造园区'),
    slug: 'test_park',
    radiusMeters: 260,
    sourceMode: 'hybrid',
    generateTrees: true,
    treeDensity: 1.5,
    excludeBoxes: [{ id: 'ex1', label: '北侧平整空地', x0: -130, y0: 50, x1: -70, y1: 100 }],
    heroBuildings: [
      {
        id: 'hero1',
        name: '一号智能车间',
        cx: 0,
        cy: 0,
        lengthMeters: 90,
        widthMeters: 40,
        yawDegrees: 0,
        eaveHeightMeters: 12,
        ridgeHeightMeters: 15,
        roofKind: 'gable',
        hasSolarArrays: true,
        facadeKind: 'industrial',
        signText: 'ZENDING',
        signSide: 'south',
      },
    ],
    sceneVectorInputs: [
      {
        id: 'vec-1',
        name: '园区测绘矢量',
        crs: 'WGS84',
        geoJsonText: sceneGeoJson,
      },
    ],
  });

  // 注：上述研发主楼特意以 GCJ02 传入测算纠偏独立性，这里用单独图层标记 GCJ02
  const gcjLayer = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '研发主楼', building: 'commercial', height: 26 },
        geometry: { type: 'Polygon', coordinates: [rectRingGeo(60, 40, 100, 70, 'GCJ02')] },
      },
    ],
  });
  const wgsLayer = JSON.stringify({
    type: 'FeatureCollection',
    features: JSON.parse(sceneGeoJson).features.slice(1),
  });
  config.sceneVectorInputs = [
    { id: 'vec-gcj', name: 'GCJ02建筑', crs: 'GCJ02', geoJsonText: gcjLayer },
    { id: 'vec-wgs', name: 'WGS84水路', crs: 'WGS84', geoJsonText: wgsLayer },
  ];

  const { feed } = buildGisBlenderSiteFeed({ config, osmResponse, groundOrthoMeta: null });

  assert.equal(feed.stats.excludedByBoxCount, 1, '拆迁区幽灵旧房框必须被精确剔除');
  assert.equal(feed.stats.deduplicatedFragmentCount, 2, 'Hero 重叠框与 OSM 重复框均须被去重');
  assert.equal(feed.stats.droppedDegenerateCount, 1, '面积 < 4m² 的退化碎片必须被过滤');
  assert.equal(feed.stats.buildingCount, 2, '应精确保留研发主楼与周边独立仓库');
  assert.equal(feed.stats.heroBuildingCount, 1);
  assert.equal(feed.stats.waterCount, 1);
  assert.equal(feed.stats.roadCount, 1);
  assert.ok(feed.stats.treeCount > 10, '应生成防穿模乔木');

  // 检验研发主楼经 GCJ02 -> WGS84 纠偏后中心回落至 (80, 55) 误差 < 0.5m
  const office = feed.buildings.find((b) => b.name === '研发主楼');
  assert.ok(office, '应保留高优先级场景研发主楼');
  assert.ok(Math.abs(office.cx - 80) < 0.5 && Math.abs(office.cy - 55) < 0.5);
  assert.equal(office.height_m, 26);

  // 检验每一棵树都严格落在 Hero、水体、拆迁区及道路段缓冲之外（零穿模）
  for (const t of feed.trees) {
    assert.ok(!(t.x >= -48 && t.x <= 48 && t.y >= -23 && t.y <= 23), `树 (${t.x},${t.y}) 穿入 Hero 厂房`);
    assert.ok(!(t.x >= -182 && t.x <= 182 && t.y >= -142 && t.y <= -108), `树 (${t.x},${t.y}) 落入水体`);
    if (t.x >= -200 && t.x <= 200) {
      assert.ok(Math.abs(t.y - -80) >= 9.0, `树 (${t.x},${t.y}) 侵占主干道净空`);
    }
  }

  const origin = buildSiteOriginMetadata(anchor, '测试智造园区', 'test_park');
  assert.equal(origin.blender_unit, '1 unit = 1 meter');
  assert.match(origin.reference_utm, /^EPSG:326\d{2}/);
});

test('回归守护：跨界河道矩形裁切、OSM multipolygon 河湖/中庭建筑、线状 waterway 与 flat 红线不误挤出', () => {
  const anchor = {
    longitude: 102.7123,
    latitude: 25.0406,
    altitudeMeters: 1890, // 高原海拔测试，验证零缩尺偏差
    northYawDegrees: 0,
    crs: 'WGS84' as const,
  };
  const enuAnchor = createStandardEnuAnchor(anchor);
  const enuToLonLat = (x: number, y: number): [number, number] => {
    const g = localMetersToGeo(enuAnchor, { x, y: 0, z: y }, 'WGS84');
    return [g.longitude, g.latitude];
  };
  const rectGeo = (x0: number, y0: number, x1: number, y1: number) => [
    enuToLonLat(x0, y0),
    enuToLonLat(x1, y0),
    enuToLonLat(x1, y1),
    enuToLonLat(x0, y1),
    enuToLonLat(x0, y0),
  ];

  // 1. 场景平面红线图层（polygonMode='flat' 且无 building/height 属性，严禁挤出成巨型大楼）
  const redlineGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { name: '园区规划红线' },
        geometry: { type: 'Polygon', coordinates: [rectGeo(-180, -180, 180, 180)] },
      },
      {
        type: 'Feature',
        properties: { name: '跨界大运河', natural: 'water' },
        // 故意横跨 [-200, 200] 建图边界（从 x=-420 到 x=+420）
        geometry: { type: 'Polygon', coordinates: [rectGeo(-420, -130, 420, -100)] },
      },
    ],
  });

  // 2. OSM relation multipolygon（带河心岛的湖泊 + 带中庭的大型厂房）与线状 waterway
  const splitRingTo2Ways = (coords: [number, number][]) => [
    coords.slice(0, 3).map(([lon, lat]) => ({ lat, lon })),
    coords.slice(2).map(([lon, lat]) => ({ lat, lon })),
  ];
  const [atriumOuterA, atriumOuterB] = splitRingTo2Ways(rectGeo(30, 30, 110, 90));
  const [atriumInnerA, atriumInnerB] = splitRingTo2Ways(rectGeo(55, 48, 85, 72));
  const [lakeOuterA, lakeOuterB] = splitRingTo2Ways(rectGeo(-140, 40, -40, 120));
  const [islandA, islandB] = splitRingTo2Ways(rectGeo(-105, 68, -75, 92));

  const osmResponse: OsmOverpassResponse = {
    elements: [
      {
        type: 'relation',
        id: 9001,
        tags: { type: 'multipolygon', building: 'industrial', name: '中庭研发大楼', height: '24' },
        members: [
          { type: 'way', ref: 1, role: 'outer', geometry: atriumOuterA },
          { type: 'way', ref: 2, role: 'outer', geometry: atriumOuterB },
          { type: 'way', ref: 3, role: 'inner', geometry: atriumInnerA },
          { type: 'way', ref: 4, role: 'inner', geometry: atriumInnerB },
        ],
      },
      {
        type: 'relation',
        id: 9002,
        tags: { type: 'multipolygon', natural: 'water', name: '中心景观湖' },
        members: [
          { type: 'way', ref: 5, role: 'outer', geometry: lakeOuterA },
          { type: 'way', ref: 6, role: 'outer', geometry: lakeOuterB },
          { type: 'way', ref: 7, role: 'inner', geometry: islandA },
          { type: 'way', ref: 8, role: 'inner', geometry: islandB },
        ],
      },
      {
        type: 'way',
        id: 9003,
        tags: { waterway: 'canal', name: '东侧支渠', width: '12' },
        geometry: [enuToLonLat(150, -60), enuToLonLat(150, 100)].map(([lon, lat]) => ({ lat, lon })),
      },
    ],
  };

  const config = normalizeGisBlenderModelingConfig({
    ...createDefaultGisBlenderModelingConfig(anchor, '高原水网园区'),
    slug: 'plateau_park',
    radiusMeters: 200,
    sourceMode: 'hybrid',
    generateTrees: false,
    sceneVectorInputs: [
      {
        id: 'redline',
        name: '规划红线与水系',
        crs: 'WGS84',
        geoJsonText: redlineGeoJson,
        polygonMode: 'flat',
      },
    ],
  });

  const { feed } = buildGisBlenderSiteFeed({ config, osmResponse, groundOrthoMeta: null });

  // 验证 flat 红线未被挤出为建筑，且 OSM multipolygon 中庭建筑被保留（含 inner 洞）
  assert.equal(feed.buildings.length, 1, 'flat 红线绝不能误挤出成建筑，只应保留中庭研发大楼');
  assert.equal(feed.buildings[0].name, '中庭研发大楼');
  assert.equal(feed.buildings[0].holes?.length, 1, 'multipolygon 中庭内洞必须完整保留');
  // 验证高原海拔 1890m 投影中心精确回归 (70, 60)，误差 < 0.05m（无海平面缩尺差）
  assert.ok(Math.abs(feed.buildings[0].cx - 70) < 0.05, `高海拔 cx 偏差过大: ${feed.buildings[0].cx}`);
  assert.ok(Math.abs(feed.buildings[0].cy - 60) < 0.05, `高海拔 cy 偏差过大: ${feed.buildings[0].cy}`);

  // 验证 3 处水体均入库，且跨界大运河被精确裁切进 [-199, 199] 内（确保可真挖孔）
  assert.equal(feed.waters.length, 3, '跨界大运河 + multipolygon 景观湖 + 线状支渠缓冲应全部入库');
  const canal = feed.waters.find((w) => w.name === '跨界大运河');
  assert.ok(canal, '跨界大运河必须被裁切保留');
  for (const [wx, wy] of canal.outer) {
    assert.ok(wx >= -199.01 && wx <= 199.01 && wy >= -199.01 && wy <= 199.01, `水体点 (${wx},${wy}) 超出裁切边界`);
  }
  const lake = feed.waters.find((w) => w.name === '中心景观湖');
  assert.ok(lake && lake.holes?.length === 1, '景观湖河心岛必须保留为 inner hole');
});

test('Step 6 纯 Node PNG 编解码与正射零位移量化相关系数校核', () => {
  const refImg = createSyntheticPatternImage(128, 128, 0, 0);
  const pngBytes = encodeRgbaToRgbPng(refImg);
  const decoded = decodeBasicPngToRgba(pngBytes);
  assert.equal(decoded.width, 128);
  assert.equal(decoded.height, 128);
  assert.equal(decoded.data[0], refImg.data[0]);
  assert.equal(decoded.data[100], refImg.data[100]);

  // 1. 零位移严格通过
  const zeroCheck = computeOrthoZeroShiftCorrelation({
    renderImage: decoded,
    referenceImage: refImg,
    boundsEnu: { x0: -200, x1: 200, y0: -200, y1: 200 },
    renderPath: 'renders/top_ortho.png',
    referencePath: 'blender/tex/ground_base_z19.png',
    gridWidth: 128,
  });
  assert.equal(zeroCheck.passed, true);
  assert.equal(zeroCheck.bestDxPx, 0);
  assert.equal(zeroCheck.bestDyPx, 0);
  assert.ok(zeroCheck.zeroShiftCorr > 0.999);

  // 2. 人为偏移 (render[x, y] = ref[x - 3, y + 2]，故寻找 render[x + 3, y - 2] 对齐 ref[x, y])
  const shiftedImg = createSyntheticPatternImage(128, 128, 3, -2);
  const shiftCheck = computeOrthoZeroShiftCorrelation({
    renderImage: shiftedImg,
    referenceImage: refImg,
    boundsEnu: { x0: -200, x1: 200, y0: -200, y1: 200 },
    renderPath: 'renders/top_ortho_shifted.png',
    referencePath: 'blender/tex/ground_base_z19.png',
    gridWidth: 128,
  });
  assert.equal(shiftCheck.passed, false);
  assert.equal(shiftCheck.bestDxPx, 3);
  assert.equal(shiftCheck.bestDyPx, -2);
  assert.ok(shiftCheck.bestCorr > shiftCheck.zeroShiftCorr);

  // 3. 验证纯 Node 零依赖多图拼合（Contact Sheet / 8 帧时间轴巡检图）
  const sheet = composeContactSheetRgba([refImg, shiftedImg, refImg, shiftedImg], {
    cols: 2,
    tileWidth: 64,
    tileHeight: 64,
    gapPx: 4,
  });
  assert.ok(sheet);
  assert.equal(sheet.width, 2 * 64 + 3 * 4);
  assert.equal(sheet.height, 2 * 64 + 3 * 4);
  const sheetDecoded = decodeBasicPngToRgba(encodeRgbaToRgbPng(sheet));
  assert.equal(sheetDecoded.width, sheet.width);
});

test('标准技能工作区脚手架、Python 真实语法/投影/无缝贴图生成及 9 大避坑静态守卫', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-scaffold-'));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const cfg = createDefaultGisBlenderModelingConfig(undefined, '验证园区');
  const scriptsSrc = path.resolve('electron/gis-modeling');
  const dirs = await scaffoldGisModelingWorkspace({
    workspaceDir: tmpDir,
    config: cfg,
    scriptsSourceDir: scriptsSrc,
  });

  // 校验标准目录树（SKILL.md 第 1 节）及默认航拍配置文件
  const expectedFiles = [
    path.join(tmpDir, 'README.md'),
    path.join(dirs.deliverablesDir, 'drone_orbit_config.json'),
    path.join(dirs.deliverablesDir, 'drone_fpv_config.json'),
    path.join(dirs.blenderDir, 'mesh_builder_lib.py'),
    path.join(dirs.blenderDir, 'texgen_procedural.py'),
    path.join(dirs.blenderDir, 'build_gis_environment.py'),
    path.join(dirs.blenderDir, 'render_drone_video.py'),
    path.join(dirs.gisScriptsDir, 'coord_transform.py'),
    path.join(dirs.gisScriptsDir, 'inspect_render.py'),
    path.join(dirs.gisScriptsDir, 'fetch_overture_template.py'),
  ];
  for (const file of expectedFiles) {
    const stat = await fs.stat(file);
    assert.ok(stat.isFile() && stat.size > 100, `缺少工作区文件：${file}`);
  }

  // 9 大避坑静态合规守卫
  const buildPy = await fs.readFile(path.join(scriptsSrc, 'build_gis_environment.py'), 'utf8');
  const dronePy = await fs.readFile(path.join(scriptsSrc, 'render_drone_video.py'), 'utf8');
  const mblPy = await fs.readFile(path.join(scriptsSrc, 'mesh_builder_lib.py'), 'utf8');

  // Pitfall #8: Blender 无头脚本严禁顶层 import PIL / shapely / duckdb
  for (const [name, src] of [
    ['build_gis_environment.py', buildPy],
    ['render_drone_video.py', dronePy],
    ['mesh_builder_lib.py', mblPy],
  ] as const) {
    assert.doesNotMatch(src, /^\s*(?:import|from)\s+(?:PIL|shapely|duckdb)\b/m, `${name} 不得导入系统专用三方库`);
  }
  assert.match(buildPy, /visible_shadow\s*=\s*False/, 'Pitfall #3: 高空标注必须关闭阴影');
  assert.match(buildPy, /water_canal/, 'Pitfall #4: 水体必须使用图片贴图');
  assert.match(buildPy, /visible_glossy\s*=\s*False/, 'Pitfall #5: 夜景补光 POINT 灯必须关闭镜面高光');
  assert.match(mblPy, /Fog Glow/, 'Pitfall #6: 蓝调夜景必须使用 Fog Glow');
  assert.match(buildPy, /sensor_fit\s*=\s*["']HORIZONTAL["']/, 'Pitfall #7: 正射相机必须显式 HORIZONTAL');
  assert.match(dronePy, /ray_cast\(/, 'Pitfall #9: 低空 FPV 必须具备 ray_cast 净空预检');

  // 本机 Python 真实编译与执行验证
  const pyCheck = spawnSync('python', ['-I', '-X', 'utf8', '--version'], { encoding: 'utf8' });
  if (pyCheck.status === 0) {
    const pyFiles = [
      'coord_transform.py',
      'mesh_builder_lib.py',
      'texgen_procedural.py',
      'build_gis_environment.py',
      'inspect_render.py',
      'render_drone_video.py',
      'fetch_overture_template.py',
    ].map((f) => path.join(scriptsSrc, f));
    const compileRes = spawnSync('python', ['-I', '-X', 'utf8', '-m', 'py_compile', ...pyFiles], {
      encoding: 'utf8',
    });
    assert.equal(compileRes.status, 0, `Python 语法编译失败: ${compileRes.stderr}`);

    // 真实运行 coord_transform.py 双向精度测试
    const coordTest = spawnSync(
      'python',
      [
        '-I',
        '-X',
        'utf8',
        '-c',
        [
          `import sys; sys.path.insert(0, ${JSON.stringify(scriptsSrc)})`,
          'import coord_transform as ct',
          'p = ct.LocalENUProjector(31.525, 120.285)',
          'x, y, z = p.lonlat_to_local(31.5262, 120.2875, 15.0)',
          'lat2, lon2, h2 = p.local_to_lonlat(x, y, z)',
          'assert abs(lat2 - 31.5262) < 1e-8 and abs(lon2 - 120.2875) < 1e-8 and abs(h2 - 15.0) < 1e-4',
          'glat, glon = ct.wgs84_to_gcj02(31.525, 120.285)',
          'wlat, wlon = ct.gcj02_to_wgs84(glat, glon)',
          'assert abs(wlat - 31.525) < 1e-6 and abs(wlon - 120.285) < 1e-6',
          'print("COORD_OK")',
        ].join('; '),
      ],
      { encoding: 'utf8' },
    );
    assert.equal(coordTest.status, 0, `coord_transform.py 测试失败: ${coordTest.stderr}`);
    assert.match(coordTest.stdout, /COORD_OK/);

    // 真实运行 texgen_procedural.py 生成全套 14 张无缝昼夜贴图、压暗直连贴图与水波底图
    const texOut = path.join(tmpDir, 'tex_generated');
    const texRes = spawnSync(
      'python',
      ['-I', '-X', 'utf8', path.join(scriptsSrc, 'texgen_procedural.py'), texOut, '128'],
      { encoding: 'utf8' },
    );
    assert.equal(texRes.status, 0, `texgen_procedural.py 运行失败: ${texRes.stderr}`);

    for (const texName of [
      'facade_industrial.png',
      'facade_industrial_emit.png',
      'facade_glass.png',
      'facade_glass_emit.png',
      'facade_residential.png',
      'facade_residential_emit.png',
      'roof_metal.png',
      'solar_panel.png',
      'road_asphalt.png',
      'road_asphalt_night.png',
      'water_canal.png',
      'water_canal_night.png',
      'ground_fallback.png',
      'ground_fallback_night.png',
    ]) {
      const bytes = await fs.readFile(path.join(texOut, texName));
      const dec = decodeBasicPngToRgba(bytes);
      assert.equal(dec.width, 128, `${texName} 宽度应为 128`);
      assert.equal(dec.height, 128, `${texName} 高度应为 128`);
    }
    const dayWater = decodeBasicPngToRgba(await fs.readFile(path.join(texOut, 'water_canal.png')));
    const nightWater = decodeBasicPngToRgba(await fs.readFile(path.join(texOut, 'water_canal_night.png')));
    assert.ok(nightWater.data[0] < dayWater.data[0] && nightWater.data[1] < dayWater.data[1], '夜景压暗水体贴图应比白天更暗');

    // 真实运行 inspect_render.py ortho --json（验证无 Pillow/numpy 纯标准库 PNG 回退路径）
    const orthoDir = path.join(tmpDir, 'ortho_py_test');
    await fs.mkdir(orthoDir, { recursive: true });
    const refPngPath = path.join(orthoDir, 'ground_base_z19.png');
    const renPngPath = path.join(orthoDir, 'top_ortho.png');
    const metaJsonPath = path.join(orthoDir, 'ground_base_z19.json');
    const patImg = createSyntheticPatternImage(96, 96, 0, 0);
    await fs.writeFile(refPngPath, encodeRgbaToRgbPng(patImg));
    await fs.writeFile(renPngPath, encodeRgbaToRgbPng(patImg));
    await fs.writeFile(
      metaJsonPath,
      JSON.stringify({ image_file: 'ground_base_z19.png', x0: -200, x1: 200, y0: -200, y1: 200 }),
      'utf8',
    );
    const inspectRes = spawnSync(
      'python',
      ['-I', '-X', 'utf8', path.join(scriptsSrc, 'inspect_render.py'), 'ortho', renPngPath, metaJsonPath, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(inspectRes.status, 0, `inspect_render.py 运行失败: ${inspectRes.stderr}`);
    const inspectJson = JSON.parse(inspectRes.stdout.trim()) as { passed: boolean; bestDxPx: number; bestDyPx: number };
    assert.equal(inspectJson.passed, true);
    assert.equal(inspectJson.bestDxPx, 0);
    assert.equal(inspectJson.bestDyPx, 0);
  }
});

test('高保真 Python 运行时仿真执行 build_gis_environment.py 与 render_drone_video.py（验证 GLB 材质链、女儿墙光伏、Mist 与 FPV 碰撞拦截）', async (t) => {
  const pyCheck = spawnSync('python', ['-I', '-X', 'utf8', '--version'], { encoding: 'utf8' });
  if (pyCheck.status !== 0) return;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-bpy-sim-'));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const scriptsSrc = path.resolve('electron/gis-modeling');
  const feedPath = path.join(tmpDir, 'gis', 'processed', 'sim_model_for_blender.json');
  await fs.mkdir(path.dirname(feedPath), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'blender', 'tex'), { recursive: true });
  await fs.writeFile(
    path.join(tmpDir, 'blender', 'tex', 'ground_base_z19.png'),
    encodeRgbaToRgbPng(createSyntheticPatternImage(64, 64)),
  );
  await fs.writeFile(
    feedPath,
    JSON.stringify({
      version: 1,
      slug: 'sim_park',
      site_name: '仿真园区',
      bounds_enu: { x0: -200, x1: 200, y0: -200, y1: 200 },
      ground_ortho: { image_file: 'ground_base_z19.png', x0: -200, x1: 200, y0: -200, y1: 200 },
      buildings: [
        {
          id: 'b1',
          category: 'industrial',
          outer: [[-90, 40], [-50, 40], [-50, 70], [-90, 70]],
          height_m: 11,
          roof_kind: 'gable',
          facade_color: '#d0d8e0',
          roof_color: '#4a6b8a',
        },
        {
          id: 'b_flat',
          category: 'commercial',
          outer: [[-150, 40], [-110, 40], [-110, 75], [-150, 75]],
          height_m: 16,
          roof_kind: 'flat',
        },
      ],
      hero_buildings: [
        {
          id: 'h_flat',
          name: '平顶光伏研发楼',
          cx: 0,
          cy: 0,
          lengthMeters: 60,
          widthMeters: 30,
          yawDegrees: 0,
          eaveHeightMeters: 15,
          ridgeHeightMeters: 15,
          roofKind: 'flat',
          hasSolarArrays: true,
          facadeKind: 'glass-office',
          signText: 'ZENDING',
          signSide: 'south',
        },
        {
          id: 'h_hip',
          name: '四坡综合楼',
          cx: 80,
          cy: 0,
          lengthMeters: 50,
          widthMeters: 24,
          yawDegrees: 0,
          eaveHeightMeters: 12,
          ridgeHeightMeters: 16,
          roofKind: 'hip',
          hasSolarArrays: true,
          facadeKind: 'residential',
        },
      ],
      roads: [{ id: 'r1', road_class: 'bridge', width_m: 10, elevation_m: 2.0, points: [[-80, -80], [80, -80]] }],
      waters: [
        {
          id: 'w_diag_a',
          outer: [[-150, -140], [-70, -60], [-85, -45], [-165, -125]],
          depth_m: 1.4,
        },
        {
          id: 'w_diag_b',
          // 与 w_diag_a 的 AABB 大幅重叠 (x: [-165,-70] vs [-125,-30], y: [-140,-45])，但真实 2D 多边形相距 ~7m 严格分离，两者必须全部挖孔！
          outer: [[-110, -140], [-30, -60], [-45, -45], [-125, -125]],
          depth_m: 1.3,
        },
      ],
      barriers: [{ id: 'bar1', height_m: 2.4, thickness_m: 0.32, points: [[-180, 160], [180, 160]] }],
      trees: [{ x: -120, y: 120, trunk_h: 3.0, crown_r: 3.2, crown_h: 5.0, variant: 1 }],
      signs_3d: [],
      labels: [{ text: '仿真园区', x: 0, y: 0, z: 60 }],
      options: { lighting_mode: 'both', render_preset: 'full-portfolio', include_top_ortho_labels: true, water_depth_m: 1.2 },
    }),
    'utf8',
  );

  const harnessPy = path.join(tmpDir, 'run_sim.py');
  await fs.writeFile(
    harnessPy,
    `# -*- coding: utf-8 -*-
import json, math, sys, types
from pathlib import Path

# ---- 轻量高保真 mathutils 桩 ----
class Vector:
    def __init__(self, coords=(0.0, 0.0, 0.0)):
        self.x, self.y, self.z = float(coords[0]), float(coords[1]), float(coords[2])
    def __sub__(self, o): return Vector((self.x - o.x, self.y - o.y, self.z - o.z))
    def __add__(self, o): return Vector((self.x + o.x, self.y + o.y, self.z + o.z))
    def __neg__(self): return Vector((-self.x, -self.y, -self.z))
    def __mul__(self, s): return Vector((self.x * s, self.y * s, self.z * s))
    __rmul__ = __mul__
    @property
    def length(self): return math.sqrt(self.x*self.x + self.y*self.y + self.z*self.z)
    def normalized(self):
        l = self.length or 1.0
        return Vector((self.x/l, self.y/l, self.z/l))
    def to_track_quat(self, *a):
        return types.SimpleNamespace(to_euler=lambda: (0.0, 0.0, 0.0))

TESS_CALL_LOOPS = []
def tessellate_polygon(loops):
    TESS_CALL_LOOPS.append(len(loops))
    # 简单扇形三角化验证非空循环输出
    tris = []
    n0 = len(loops[0])
    for i in range(1, n0 - 1):
        tris.append((0, i, i + 1))
    return tris

m_mod = types.ModuleType("mathutils")
m_mod.Vector = Vector
mg_mod = types.ModuleType("mathutils.geometry")
mg_mod.tessellate_polygon = tessellate_polygon
m_mod.geometry = mg_mod
sys.modules["mathutils"] = m_mod
sys.modules["mathutils.geometry"] = mg_mod

# ---- 轻量高保真 bpy 桩（追踪节点链接、相机、Mist、GLB 导出瞬间状态） ----
class Socket:
    def __init__(self, name, node=None, default=None):
        self.name = name
        self.node = node
        self.default_value = default
        self.links = []

class SocketList(list):
    def __init__(self, items):
        super().__init__(items)
        self._map = {s.name: s for s in items}
    def __contains__(self, k):
        return k in self._map if isinstance(k, str) else super().__contains__(k)
    def __getitem__(self, k):
        return self._map[k] if isinstance(k, str) else super().__getitem__(k)

class Link:
    def __init__(self, fr, to):
        self.from_socket = fr
        self.to_socket = to
        self.from_node = fr.node
        self.to_node = to.node

class LinkList(list):
    def new(self, fr, to):
        lk = Link(fr, to)
        self.append(lk)
        to.links.append(lk)
        return lk
    def remove(self, lk):
        if lk in self: self.remove_item(lk)
    def remove_item(self, lk):
        super().remove(lk)
        if lk in lk.to_socket.links: lk.to_socket.links.remove(lk)

class Node:
    def __init__(self, ntype):
        self.bl_idname = ntype
        self.type = ntype
        self.location = (0, 0)
        self.extension = "REPEAT"
        self.image = None
        self.data_type = "RGBA"
        self.blend_type = "MIX"
        self.operation = "MULTIPLY"
        self.color_ramp = types.SimpleNamespace(elements=RampElems())
        if ntype == "Principled BSDF":
            self.inputs = SocketList([
                Socket("Base Color", self), Socket("Roughness", self, 0.5), Socket("Metallic", self, 0.0),
                Socket("Specular IOR Level", self, 0.5), Socket("Coat Weight", self, 0.0),
                Socket("Emission Color", self), Socket("Emission Strength", self, 0.0),
                Socket("Alpha", self, 1.0), Socket("Normal", self),
            ])
            self.outputs = SocketList([Socket("BSDF", self)])
        elif ntype == "ShaderNodeMix":
            self.inputs = SocketList([Socket(f"i{i}", self) for i in range(8)])
            self.outputs = SocketList([Socket(f"o{i}", self) for i in range(4)])
        elif ntype == "CompositorNodeGlare":
            self.inputs = SocketList([
                Socket("Image", self), Socket("Type", self, "Streaks"), Socket("Quality", self, "Medium"),
                Socket("Threshold", self, 1.0), Socket("Strength", self, 0.5), Socket("Size", self, 0.5),
            ])
            self.outputs = SocketList([Socket("Image", self)])
        else:
            in_names = ["Color", "Gamma", "Saturation", "Value", "Vector", "Height", "Scale", "Detail", "Roughness",
                        "Strength", "Distance", "Surface", "Fac", "Image", "0", "1"]
            out_names = ["Color", "Background", "Normal", "Fac", "Object", "Generated", "Z", "Value", "Image", "Mist"]
            self.inputs = SocketList([Socket(n, self) for n in in_names])
            self.outputs = SocketList([Socket(n, self) for n in out_names])

class RampElems(list):
    def __init__(self):
        super().__init__([types.SimpleNamespace(position=0.0, color=(0,0,0,1)), types.SimpleNamespace(position=1.0, color=(1,1,1,1))])
    def new(self, pos):
        e = types.SimpleNamespace(position=pos, color=(0,0,0,1))
        self.append(e)
        return e

class NodeList(list):
    def new(self, ntype):
        n = Node(ntype)
        self.append(n)
        return n
    def get(self, name):
        for n in self:
            if n.type == name: return n
        return None
    def clear(self):
        super().clear()

class NodeTree:
    def __init__(self, with_bsdf=True):
        self.nodes = NodeList([Node("Principled BSDF")] if with_bsdf else [])
        self.links = LinkList()
        self.interface = types.SimpleNamespace(new_socket=lambda **kw: None)

class Store(list):
    def __init__(self, factory):
        super().__init__()
        self._factory = factory
    def new(self, *a, **kw):
        obj = self._factory(*a, **kw)
        self.append(obj)
        return obj
    def get(self, name):
        for x in self:
            if getattr(x, "name", None) == name: return x
        return None
    def remove(self, obj, do_unlink=True):
        if obj in self: super().remove(obj)

class MeshData:
    def __init__(self, name):
        self.name = name
        self.vertices = []
        self.polygons = types.SimpleNamespace(foreach_set=lambda *a: None)
        self.materials = []
        self.uv_layers = types.SimpleNamespace(new=lambda name="UVMap": types.SimpleNamespace(data=types.SimpleNamespace(foreach_set=lambda *a: None)))
    def from_pydata(self, verts, edges, faces):
        self.vertices = list(verts)
        self.faces = list(faces)
        self.polygons = PolyList(faces)
    def update(self): pass

class PolyList(list):
    def __init__(self, faces):
        super().__init__([types.SimpleNamespace(material_index=0) for _ in faces])
    def foreach_set(self, *a): pass

class Obj:
    def __init__(self, name, data):
        self.name = name
        self.data = data
        self.type = "EMPTY" if data is None else ("MESH" if isinstance(data, MeshData) else getattr(data, "_otype", "MESH"))
        self.location = Vector((0, 0, 0))
        self.rotation_euler = (0.0, 0.0, 0.0)
        self.matrix_world = types.SimpleNamespace(copy=lambda: None)
        self.visible_shadow = True
        self.visible_glossy = True
        self.hide_viewport = False
        self.hide_render = False
        self._selected = False
        self.constraints = types.SimpleNamespace(new=lambda type: types.SimpleNamespace(target=None, track_axis="", up_axis=""))
    def select_set(self, v): self._selected = bool(v)
    def evaluated_get(self, deps): return self
    def keyframe_insert(self, **kw): pass

class Coll:
    def __init__(self, name):
        self.name = name
        self.children = types.SimpleNamespace(link=lambda c: None)
        self.objects = types.SimpleNamespace(link=self._link)
    def _link(self, ob):
        if ob not in SCENE.objects:
            SCENE.objects.append(ob)

OBSERVATIONS = {"glb_exports": [], "blend_saves": [], "renders": [], "glare_types": []}

def make_scene():
    sc = types.SimpleNamespace(
        objects=[],
        collection=Coll("Master"),
        camera=None,
        world=None,
        compositing_node_group=None,
        view_layers=[types.SimpleNamespace(use_pass_mist=False)],
        view_settings=types.SimpleNamespace(view_transform="", look=""),
        cycles=types.SimpleNamespace(device="", samples=0, use_adaptive_sampling=False, max_bounces=0, diffuse_bounces=0, glossy_bounces=0, use_denoising=False, denoiser=""),
        render=types.SimpleNamespace(
            engine="", use_compositing=False, use_persistent_data=False,
            resolution_x=0, resolution_y=0, resolution_percentage=100, filepath="", fps=24,
            image_settings=types.SimpleNamespace(file_format="PNG", color_mode="RGBA", quality=95),
        ),
        frame_start=1, frame_end=1,
    )
    sc.frame_set = lambda f: None
    sc.ray_cast = lambda deps, origin, direction, distance=25.0: (
        (True, origin + direction * 1.2, Vector((0, 0, 1)), 0, types.SimpleNamespace(name="Buildings_Hero"), None)
        if origin.z < 10.0 else (False, Vector(), Vector(), -1, None, None)
    )
    return sc

SCENE = make_scene()

def walk_upstream_types(socket):
    out = set()
    for lk in socket.links:
        out.add(lk.from_node.type)
        for inp in lk.from_node.inputs:
            out |= walk_upstream_types(inp)
    return out

bpy_mod = types.ModuleType("bpy")
bpy_mod.app = types.SimpleNamespace(version_string="5.2.0-sim")
bpy_mod.data = types.SimpleNamespace(
    materials=Store(lambda name: types.SimpleNamespace(name=name, use_nodes=True, node_tree=NodeTree(True))),
    worlds=Store(lambda name: types.SimpleNamespace(name=name, use_nodes=True, node_tree=NodeTree(False), mist_settings=types.SimpleNamespace(start=5.0, depth=25.0, falloff="QUADRATIC"))),
    lights=Store(lambda name, ltype: types.SimpleNamespace(name=name, _otype="LIGHT", type=ltype, energy=0, angle=0, color=(1,1,1), shadow_soft_size=0)),
    cameras=Store(lambda name: types.SimpleNamespace(name=name, _otype="CAMERA", type="PERSP", sensor_fit="AUTO", ortho_scale=1.0, lens=50.0, clip_start=0.1, clip_end=1000.0)),
    curves=Store(lambda name, ctype: types.SimpleNamespace(name=name, _otype="FONT", body="", font=None, size=1.0, align_x="", align_y="", extrude=0.0, materials=[])),
    meshes=Store(lambda name: MeshData(name)),
    objects=Store(lambda name, data: Obj(name, data)),
    collections=Store(lambda name: Coll(name)),
    node_groups=Store(lambda name, ntype: NodeTree(False)),
    images=types.SimpleNamespace(load=lambda p, check_existing=True: types.SimpleNamespace(filepath=p)),
    fonts=types.SimpleNamespace(load=lambda p: p),
)
bpy_mod.data.meshes.new_from_object = lambda ob: (lambda m: (m.from_pydata([(0,0,0),(1,0,0),(0,1,0)], [], [(0,1,2)]), m)[1])(MeshData("font_mesh"))
bpy_mod.context = types.SimpleNamespace(
    scene=SCENE,
    view_layer=types.SimpleNamespace(update=lambda: None),
    evaluated_depsgraph_get=lambda: object(),
)

def op_read_factory(use_empty=True):
    global SCENE
    SCENE = make_scene()
    bpy_mod.context.scene = SCENE
    for st in (bpy_mod.data.materials, bpy_mod.data.worlds, bpy_mod.data.lights, bpy_mod.data.cameras,
               bpy_mod.data.curves, bpy_mod.data.meshes, bpy_mod.data.objects, bpy_mod.data.collections, bpy_mod.data.node_groups):
        st.clear()

def op_save(filepath):
    OBSERVATIONS["blend_saves"].append({
        "filepath": filepath,
        "has_camera": SCENE.camera is not None,
        "mist_start": SCENE.world.mist_settings.start if SCENE.world else 0,
        "mist_depth": SCENE.world.mist_settings.depth if SCENE.world else 0,
        "labels_hidden": all(o.hide_render for o in SCENE.objects if o.name.startswith("Label_")),
        "labels_shadow_off": all(not o.visible_shadow for o in SCENE.objects if o.name.startswith("Label_")),
        "point_glossy_off": all(not o.visible_glossy for o in SCENE.objects if o.type == "LIGHT" and o.data.type == "POINT"),
    })
    Path(filepath).write_text("SIM_BLEND", encoding="utf-8")

def op_export_gltf(**kw):
    mat_chains = {}
    mat_images = {}
    for m in bpy_mod.data.materials:
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        mat_chains[m.name] = sorted(walk_upstream_types(bsdf.inputs["Base Color"]))
        img_files = [
            getattr(lk.from_node.image, "filepath", "")
            for lk in bsdf.inputs["Base Color"].links
            if lk.from_node.type == "ShaderNodeTexImage" and lk.from_node.image is not None
        ]
        mat_images[m.name] = img_files
    selected_names = [o.name for o in SCENE.objects if o._selected]
    OBSERVATIONS["glb_exports"].append({
        "filepath": kw["filepath"],
        "selected": selected_names,
        "mat_chains": mat_chains,
        "mat_images": mat_images,
    })
    Path(kw["filepath"]).write_text("SIM_GLB", encoding="utf-8")

def op_render(write_still=True):
    OBSERVATIONS["renders"].append({
        "filepath": SCENE.render.filepath,
        "use_compositing": SCENE.render.use_compositing,
        "camera_type": SCENE.camera.data.type if SCENE.camera else None,
        "sensor_fit": SCENE.camera.data.sensor_fit if SCENE.camera else None,
        "res": (SCENE.render.resolution_x, SCENE.render.resolution_y),
    })
    Path(SCENE.render.filepath).write_bytes(b"SIM_IMG")

bpy_mod.ops = types.SimpleNamespace(
    wm=types.SimpleNamespace(read_factory_settings=op_read_factory, save_as_mainfile=op_save, open_mainfile=lambda filepath: None),
    file=types.SimpleNamespace(pack_all=lambda: None),
    object=types.SimpleNamespace(select_all=lambda action="DESELECT": [o.select_set(False) for o in SCENE.objects]),
    export_scene=types.SimpleNamespace(gltf=op_export_gltf),
    render=types.SimpleNamespace(render=op_render),
)
sys.modules["bpy"] = bpy_mod

# 1. 运行 build_gis_environment.py --both
sys.path.insert(0, ${JSON.stringify(scriptsSrc)})
import build_gis_environment as bge
sys.argv = ["blender", "--", "--feed", ${JSON.stringify(feedPath)}, "--workspace", ${JSON.stringify(tmpDir)}, "--both"]
bge.main()

# 校验 1: 导出 GLB 瞬间，所有贴图材质必须是 100% 纯净直连 ShaderNodeTexImage -> Base Color（绝无 Mix/Gamma/HSV）
assert len(OBSERVATIONS["glb_exports"]) == 2, f"应导出昼夜 2 份 GLB: {len(OBSERVATIONS['glb_exports'])}"
for exp in OBSERVATIONS["glb_exports"]:
    is_night_glb = exp["filepath"].endswith("_night.glb")
    assert not any(n.startswith("Label_") for n in exp["selected"]), "GLB 导出不得包含 Label_*"
    for mname in ("ground_ortho", "water_surface", "road_asphalt", "facade_industrial", "facade_glass", "roof_metal", "solar_panel"):
        chain = exp["mat_chains"][mname]
        assert chain == ["ShaderNodeTexImage"], f"{mname} 导出 GLB 必须 100% 直连 TexImage（不得含 Mix/Gamma/HSV）: {chain}"
    if is_night_glb:
        assert exp["mat_images"]["ground_ortho"] and exp["mat_images"]["ground_ortho"][0].endswith("ground_base_z19_night.png"), f"夜景 GLB 地面未切到压暗图片: {exp['mat_images']['ground_ortho']}"
        assert exp["mat_images"]["water_surface"][0].endswith("water_canal_night.png"), f"夜景 GLB 水体未用压暗图片: {exp['mat_images']['water_surface']}"
        assert exp["mat_images"]["road_asphalt"][0].endswith("road_asphalt_night.png"), f"夜景 GLB 道路未用压暗图片: {exp['mat_images']['road_asphalt']}"

# 校验 1b: 导出 GLB 结束后，Cycles 材质链已恢复 Gamma + HueSaturation 精调节点
ground_mat = bpy_mod.data.materials.get("ground_ortho")
post_export_chain = sorted(walk_upstream_types(ground_mat.node_tree.nodes.get("Principled BSDF").inputs["Base Color"]))
assert "ShaderNodeGamma" in post_export_chain and "ShaderNodeHueSaturation" in post_export_chain, f"Cycles 地面调色节点未恢复: {post_export_chain}"

# 校验 2: 绝不存在零厚度共面反向重复面（消除 Cycles 平顶女儿墙与围墙 Z-fighting）
def count_coplanar_opposite_faces(mesh_obj):
    seen = {}
    dup = 0
    verts = mesh_obj.data.vertices
    for f in mesh_obj.data.faces:
        key = frozenset((round(verts[i][0], 3), round(verts[i][1], 3), round(verts[i][2], 3)) for i in f)
        if key in seen:
            dup += 1
        seen[key] = True
    return dup

comm_ob = next(o for o in SCENE.objects if o.name == "Buildings_Commercial")
wall_ob = next(o for o in SCENE.objects if o.name == "Site_Walls_Barriers")
assert count_coplanar_opposite_faces(comm_ob) == 0, "平顶普通建筑女儿墙仍存在零厚度共面 Z-fighting"
assert count_coplanar_opposite_faces(wall_ob) == 0, "Site_Walls_Barriers 仍存在零厚度共面 Z-fighting"
wall_ys = [v[1] for v in wall_ob.data.vertices]
assert (max(wall_ys) - min(wall_ys)) >= 0.28, f"围墙未按 thickness_m 实体化: {max(wall_ys) - min(wall_ys)}"

# 校验 3: 跨河桥为 3D 实心结构（引桥贴地 z≈0.05m + 微拱 + 实心护栏 + 直达河床桥墩 z<-1.8m）
road_ob = next(o for o in SCENE.objects if o.name == "Roads_Network")
bridge_zs = [v[2] for v in road_ob.data.vertices]
assert min(bridge_zs) <= -2.0, f"桥墩未直达河床: min_z={min(bridge_zs)}"
assert max(bridge_zs) >= 2.95, f"缺少高出桥面的 3D 护栏: max_z={max(bridge_zs)}"
end_zs = [v[2] for v in road_ob.data.vertices if abs(abs(v[0]) - 80.0) < 0.5]
assert any(abs(z - 0.05) < 0.08 for z in end_zs), f"引桥两端未衔接地面道路 z=0.05m: {end_zs[:8]}"

# 校验 4: 两条 AABB 重叠但不相交的斜向水体全部保留为 Ground_Ortho 挖孔 (loops = 1 outer + 2 water holes = 3)
assert 3 in TESS_CALL_LOOPS, f"两条非重叠斜向水体应同时进入 Ground_Ortho 挖孔 (expected 3 loops): {TESS_CALL_LOOPS}"

# 校验 5: Step 6 full-portfolio 渲染 10 机位 1600×900 透视图（昼夜各 10 张 = 20 张）且无遮挡避让可用
persp_renders = [r for r in OBSERVATIONS["renders"] if "view_" in r["filepath"]]
assert len(persp_renders) == 20, f"昼夜 full-portfolio 应产出 20 张 8-10 机位透视图，实得 {len(persp_renders)}"
assert all(r["res"] == (1600, 900) for r in persp_renders), "作品集透视图应为 1600x900"
# 直接测试遮挡避让函数：z<10 时 ray_cast 返回命中，应自动把机位抬高脱离遮挡
adjusted = bge._resolve_unobstructed_camera_location(SCENE, object(), (0.0, -40.0, 6.0), (0.0, 0.0, 6.0))
assert adjusted[2] >= 12.0, f"机位遮挡避让未抬升相机避开障碍: {adjusted}"

# 校验 6: .blend 保存时已有主相机、Mist 距离已扩大、Label_* 无阴影且默认隐藏、夜景 POINT 灯关闭镜面反射
for bs in OBSERVATIONS["blend_saves"]:
    assert bs["has_camera"], ".blend 保存时必须存在默认相机"
    assert bs["mist_start"] >= 120.0 and bs["mist_depth"] >= 450.0, f"Mist 未配置: {bs}"
    assert bs["labels_hidden"] and bs["labels_shadow_off"], f"高空标注合规失败: {bs}"
    assert bs["point_glossy_off"], f"夜景 POINT 灯未关闭 visible_glossy: {bs}"

# 校验 3: top_ortho 渲染严格 HORIZONTAL 且临时关闭 Mist 合成器防止雾霾洗白
top_renders = [r for r in OBSERVATIONS["renders"] if r["filepath"].endswith("top_ortho.png")]
assert len(top_renders) == 2
for tr in top_renders:
    assert tr["camera_type"] == "ORTHO" and tr["sensor_fit"] == "HORIZONTAL", f"正射相机错误: {tr}"
    assert tr["use_compositing"] is False, f"正射图渲染未关闭 Mist 合成器: {tr}"

# 校验 4: 平顶 Hero 女儿墙中空 + 3D 光伏高于屋面 ze=15 且零埋没
hero_ob = next(o for o in SCENE.objects if o.name == "Buildings_Hero")
solar_ob = next(o for o in SCENE.objects if o.name == "Roof_Solar_Arrays")
assert len(solar_ob.data.vertices) > 0, "太阳能光伏阵列未生成"
# 检查平顶楼 (cx=0, cy=0, L=60, W=30) 屋面中央 x∈[-10,10], y∈[-5,5] 上空没有 z=15.75 的实心顶盖顶点
flat_cap_verts = [v for v in hero_ob.data.vertices if -10 < v[0] < 10 and -5 < v[1] < 5 and v[2] > 15.1]
assert len(flat_cap_verts) == 0, f"平顶女儿墙存在封死屋面的实心盖顶点: {flat_cap_verts[:4]}"
flat_solar_verts = [v for v in solar_ob.data.vertices if -28 < v[0] < 28 and -14 < v[1] < 14]
assert len(flat_solar_verts) > 0 and max(v[2] for v in flat_solar_verts) > 15.3, "平顶光伏未悬浮在屋面之上"

# 校验 5: 夜景合成器使用 Fog Glow
glare_nodes = [n for n in SCENE.compositing_node_group.nodes if n.type == "CompositorNodeGlare"]
assert len(glare_nodes) == 1 and glare_nodes[0].inputs["Type"].default_value == "Fog Glow"

# 2. 运行 render_drone_video.py 测试低空 FPV 碰撞拦截（预期 sys.exit(2)）
import render_drone_video as rdv
drone_cfg_path = Path(${JSON.stringify(tmpDir)}) / "fpv_low.json"
drone_cfg_path.write_text(json.dumps({
    "mode": "fpv-flythrough",
    "frameCount": 16,
    "fps": 24,
    "width": 640,
    "height": 360,
    "samples": 8,
    "fpvWaypoints": [
        {"x": -50, "y": 0, "z": 5, "lookAtX": 0, "lookAtY": 0, "lookAtZ": 6},
        {"x": 0, "y": 0, "z": 5, "lookAtX": 50, "lookAtY": 0, "lookAtZ": 6},
        {"x": 50, "y": 0, "z": 5, "lookAtX": 90, "lookAtY": 0, "lookAtZ": 6},
    ],
}), encoding="utf-8")
sys.argv = ["blender", "--", "--blend", str(Path(${JSON.stringify(tmpDir)}) / "blender" / "sim_park.blend"),
            "--config", str(drone_cfg_path), "--frames-dir", str(Path(${JSON.stringify(tmpDir)}) / "renders" / "frames_fpv")]
exit_code = 0
try:
    rdv.main()
except SystemExit as se:
    exit_code = int(se.code or 0)
assert exit_code == 2, f"低空 FPV 碰撞未按退出码 2 拦截: {exit_code}"

# 3. 验证 360° 环绕首尾闭合与正常 JPEG 序列帧输出
orbit_cfg_path = Path(${JSON.stringify(tmpDir)}) / "orbit_ok.json"
orbit_cfg_path.write_text(json.dumps({
    "mode": "orbit-360",
    "frameCount": 16,
    "fps": 24,
    "width": 640,
    "height": 360,
    "samples": 8,
    "orbitRadiusMeters": 180,
    "orbitRadiusDeltaMeters": 20,
    "orbitHeightMeters": 90,
    "orbitHeightDeltaMeters": 15,
    "targetX": 0,
    "targetY": 0,
    "targetZ": 10,
}), encoding="utf-8")
orbit_frames = Path(${JSON.stringify(tmpDir)}) / "renders" / "frames_orbit"
sys.argv = ["blender", "--", "--blend", str(Path(${JSON.stringify(tmpDir)}) / "blender" / "sim_park.blend"),
            "--config", str(orbit_cfg_path), "--frames-dir", str(orbit_frames), "--resume"]
rdv.main()
assert len(list(orbit_frames.glob("frame_*.jpg"))) == 16, "360° 环绕未完整输出 16 帧"
print("BPY_SIM_ALL_PASSED")
`,
    'utf8',
  );

  const simRes = spawnSync('python', ['-I', '-X', 'utf8', harnessPy], { encoding: 'utf8' });
  assert.equal(simRes.status, 0, `高保真 bpy 仿真测试失败:\nSTDOUT:\n${simRes.stdout}\nSTDERR:\n${simRes.stderr}`);
  assert.match(simRes.stdout, /BPY_SIM_ALL_PASSED/);
  assert.match(simRes.stdout, /GIS_DRONE_DRYCHECK /);
});

test('GIS + Blender 1:1 米制环境模型包导入（含白天/蓝调夜景双变体与缩略图）', async (t) => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-env-import-'));
  const stagingInputs = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-glb-src-'));
  t.after(async () => {
    await fs.rm(projectRoot, { recursive: true, force: true });
    await fs.rm(stagingInputs, { recursive: true, force: true });
  });

  const glbBytes = createMinimalValidGlb();
  const dayGlb = path.join(stagingInputs, 'demo_park.glb');
  const nightGlb = path.join(stagingInputs, 'demo_park_night.glb');
  const thumbPng = path.join(stagingInputs, 'top_ortho.png');
  await fs.writeFile(dayGlb, glbBytes);
  await fs.writeFile(nightGlb, glbBytes);
  await fs.writeFile(thumbPng, encodeRgbaToRgbPng(createSyntheticPatternImage(32, 32)));

  const res = await importGisBlenderEnvironmentPackageIntoProject({
    primaryGlbPath: dayGlb,
    nightGlbPath: nightGlb,
    thumbnailPath: thumbPng,
    displayName: '测试智造园区 (GIS 1:1)',
    slug: 'demo_park',
    projectRoot,
  });

  assert.equal(res.importedAsset.libraryKind, 'environment');
  assert.equal(res.importedAsset.lengthUnit, 'meter', 'GIS 1:1 环境模型必须强制登记为米制 meter');
  assert.equal(res.importedAsset.unitScaleToMeters, 1, 'GIS 1:1 环境模型缩尺必须为 1');
  assert.equal(res.importedAsset.displayName, '测试智造园区 (GIS 1:1)');
  assert.ok(res.importedAsset.packagePath);
  assert.ok(res.importedAsset.metadataPath?.endsWith('meta.json'), '必须写入标准 meta.json 供 scanner 读取');
  assert.ok(res.importedAsset.thumbnailPath?.endsWith('thumbnail.png'), '必须解析出包内缩略图路径');
  assert.ok(res.importedAsset.thumbnailUrl?.startsWith('editor-asset://local/'), '必须生成合法封面 URL');

  const metaJson = JSON.parse(
    await fs.readFile(path.join(res.importedAsset.packagePath!, 'meta.json'), 'utf8'),
  ) as { lengthUnit: string; unitScaleToMeters: number; source: string; thumbnail: string };
  assert.equal(metaJson.lengthUnit, 'meter');
  assert.equal(metaJson.unitScaleToMeters, 1);
  assert.equal(metaJson.source, 'gis-blender-1to1-modeling');
  assert.equal(metaJson.thumbnail, 'thumbnail.png');

  // 重新扫描包目录，确认冷重扫仍完整保留米制与封面缩略图
  const rescanned = await scanModelPackage(res.importedAsset.packagePath!);
  assert.ok(rescanned.asset);
  assert.equal(rescanned.asset.lengthUnit, 'meter');
  assert.equal(rescanned.asset.unitScaleToMeters, 1);
  assert.equal(rescanned.asset.thumbnailUrl, res.importedAsset.thumbnailUrl);

  const variants = await listModelPackageVariants(res.importedAsset.packagePath!);
  assert.equal(variants.length, 2, '应自动识别白天主模型与蓝调夜景双变体');
  assert.ok(variants.some((v) => v.name.endsWith('_night')));
});

test('runGisBlenderModelingJob 离线脚手架模式端到端产出标准工程与 site_feed', async (t) => {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-job-e2e-'));
  t.after(async () => {
    await fs.rm(projectRoot, { recursive: true, force: true });
  });

  const progressEvents: string[] = [];
  const res = await runGisBlenderModelingJob({
    jobId: 'job_scaffold_e2e',
    rawConfig: {
      siteName: '端到端验证工厂',
      slug: 'e2e_factory',
      anchor: {
        longitude: 120.285,
        latitude: 31.525,
        altitudeMeters: 5,
        northYawDegrees: 30,
        crs: 'WGS84',
      },
      radiusMeters: 220,
      sourceMode: 'scene-vectors',
      imageryProvider: 'none',
      heroBuildings: [
        {
          id: 'h1',
          name: '核心智造车间',
          cx: 0,
          cy: 0,
          lengthMeters: 80,
          widthMeters: 36,
          yawDegrees: 0,
          eaveHeightMeters: 12,
          ridgeHeightMeters: 15,
          roofKind: 'gable',
          hasSolarArrays: true,
          facadeKind: 'industrial',
          signText: 'ZENDING',
        },
      ],
    },
    projectRoot,
    userDataDirectory: electronStubHost,
    signal: new AbortController().signal,
    isProjectCurrent: () => true,
    onProgress: (ev) => progressEvents.push(ev.phase),
    scaffoldOnly: true,
  });

  assert.equal(res.slug, 'e2e_factory');
  assert.equal(res.feedStats.heroBuildingCount, 1);
  assert.ok(progressEvents.includes('origin'));
  assert.ok(progressEvents.includes('clean-feed'));
  assert.ok(progressEvents.includes('complete'));

  const originJson = JSON.parse(await fs.readFile(res.originPath, 'utf8')) as {
    slug: string;
    north_yaw_deg: number;
  };
  assert.equal(originJson.slug, 'e2e_factory');
  assert.equal(originJson.north_yaw_deg, 30);

  const feedJson = JSON.parse(await fs.readFile(res.feedPath, 'utf8')) as {
    hero_buildings: unknown[];
    stats: { treeCount: number };
  };
  assert.equal(feedJson.hero_buildings.length, 1);
  assert.ok(feedJson.stats.treeCount > 0);
  assert.ok(res.auditGridPath && res.auditGridPath.endsWith('audit_feed_complete.png'));
  const auditDecoded = decodeBasicPngToRgba(await fs.readFile(res.auditGridPath));
  assert.ok(auditDecoded.width >= 256 && auditDecoded.height >= 256, 'ENU 50m/100m 审计图必须落盘合法 PNG');
  assert.ok(res.previewGeometry && res.previewGeometry.boundsEnu.x1 > 0);
  assert.ok(
    Math.abs(res.environmentYawRadians - computeGisEnvironmentModelYawRadians(30)) < 1e-9,
  );
});

test('共享 Blender 引擎配置单例与并发租约锁（建模/航拍与配置保存严格互斥并自动释放）', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-lease-'));
  const projectRoot = path.join(tmpDir, 'proj');
  const userDataDir = path.join(tmpDir, 'userdata');
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // 1. 同一 userDataDirectory 严格返回同一个单例对象
  const singletonA = getSharedLightingBakeEngineConfigurationService(userDataDir);
  const singletonB = getSharedLightingBakeEngineConfigurationService(path.join(userDataDir, '.'));
  assert.equal(singletonA, singletonB, '光照烘焙与 GIS 建模必须共享同一引擎配置单例');

  // 2. 当引擎配置正在保存时，GIS 建模与无人机航拍必须被 withBakeJob 立即拦截
  let releaseSaveProbe = () => {};
  let saveProbeStarted = () => {};
  const saveStartedP = new Promise<void>((resolve) => {
    saveProbeStarted = resolve;
  });
  const candidate = path.join(tmpDir, 'blender.exe');
  const mockEngineCfg = createLightingBakeEngineConfigurationService({
    userDataDirectory: userDataDir,
    getEnvironmentPath: () => undefined,
    installationCandidates: async () => [],
    detectEnginePath: async (p, refresh) => {
      if (refresh) {
        saveProbeStarted();
        await new Promise<void>((resolve) => {
          releaseSaveProbe = resolve;
        });
      }
      return {
        available: true,
        path: p,
        version: '5.2.0',
        devices: [{ id: 'cpu', name: 'CPU', backend: 'CPU', type: 'CPU' }],
      };
    },
  });

  // inspectGisBlenderToolchain 使用注入/共享单例
  const tc = await inspectGisBlenderToolchain(userDataDir, mockEngineCfg);
  assert.equal(tc.blender.available, false);

  const saving = mockEngineCfg.saveConfiguration(candidate);
  await saveStartedP;

  // 配置保存期间，非 scaffoldOnly 建模与航拍均须被租约拒绝
  await assert.rejects(
    runGisBlenderModelingJob({
      jobId: 'lease_conflict_build',
      rawConfig: {
        siteName: '租约测试',
        slug: 'lease_test',
        sourceMode: 'scene-vectors',
        imageryProvider: 'none',
        enableSrtmElevationCheck: false,
      },
      projectRoot,
      userDataDirectory: userDataDir,
      engineConfiguration: mockEngineCfg,
      signal: new AbortController().signal,
      isProjectCurrent: () => true,
      onProgress: () => undefined,
      scaffoldOnly: false,
    }),
    /保存/,
  );

  await assert.rejects(
    runGisBlenderDroneVideoJob({
      request: {
        jobId: 'lease_conflict_drone',
        workspaceDir: projectRoot,
        blendPath: path.join(projectRoot, 'fake.blend'),
        slug: 'lease_test',
        config: normalizeGisBlenderDroneVideoConfig({ mode: 'orbit-360' }),
      },
      userDataDirectory: userDataDir,
      engineConfiguration: mockEngineCfg,
      signal: new AbortController().signal,
      onProgress: () => undefined,
    }),
    /保存/,
  );

  releaseSaveProbe();
  const saved = await saving;
  assert.equal(saved.busy, false, '保存完成后租约 busy 必须回落为 false');

  // 3. 跨模块 Blender 排他互斥：光照烘焙占用引擎期间，GIS 建模与航拍必须被排他租约拦截；反之亦然
  const releaseLightingBake = mockEngineCfg.acquireBakeLease();
  try {
    await assert.rejects(
      runGisBlenderModelingJob({
        jobId: 'lease_conflict_with_bake',
        rawConfig: {
          siteName: '与烘焙并发互斥测试',
          slug: 'lease_bake_conflict',
          sourceMode: 'scene-vectors',
          imageryProvider: 'none',
          enableSrtmElevationCheck: false,
        },
        projectRoot,
        userDataDirectory: userDataDir,
        engineConfiguration: mockEngineCfg,
        signal: new AbortController().signal,
        isProjectCurrent: () => true,
        onProgress: () => undefined,
        scaffoldOnly: false,
      }),
      /正在运行/,
    );
    await assert.rejects(
      runGisBlenderDroneVideoJob({
        request: {
          jobId: 'drone_conflict_with_bake',
          workspaceDir: projectRoot,
          blendPath: path.join(projectRoot, 'fake.blend'),
          slug: 'lease_bake_conflict',
          config: normalizeGisBlenderDroneVideoConfig({ mode: 'orbit-360' }),
        },
        userDataDirectory: userDataDir,
        engineConfiguration: mockEngineCfg,
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
      /正在运行/,
    );
  } finally {
    releaseLightingBake();
  }

  // 反向：GIS 排他租约持有期间，光照烘焙也必须被立即拦截，释放后恢复可用
  const releaseGisExclusive = mockEngineCfg.acquireBakeLease({
    exclusive: true,
    label: 'GIS + Blender 1:1 环境建模',
  });
  try {
    assert.throws(() => mockEngineCfg.acquireBakeLease(), /占用本机 Blender/);
    assert.throws(
      () => mockEngineCfg.acquireBakeLease({ exclusive: true, label: '并发 GIS' }),
      /占用本机 Blender/,
    );
  } finally {
    releaseGisExclusive();
  }
  assert.equal((await mockEngineCfg.getConfiguration()).busy, false, '排他租约释放后 busy 必须回落为 false');
});

test('Step 1 地名/坐标检索、Step 2 Overture 优先级融合与 SRTM 30m 9×9 高程基线及 Step 3 ENU 审计图', async () => {
  // 1. 坐标直接解析
  const coordLatLon = parseCoordinateSearchQuery('31.5250, 120.2850');
  assert.ok(coordLatLon.length >= 1);
  assert.equal(coordLatLon[0].latitude, 31.525);
  assert.equal(coordLatLon[0].longitude, 120.285);

  const coordLonLat = parseCoordinateSearchQuery('120.2850, 31.5250');
  assert.ok(coordLonLat.length >= 1);
  assert.equal(coordLonLat[0].longitude, 120.285);
  assert.equal(coordLonLat[0].latitude, 31.525);

  // 2. Nominatim 地名检索（使用注入 mock fetchFn，零外网依赖）
  const searchRes = await searchGisModelingSiteAnchor('无锡智造园区', {
    fetchFn: async () =>
      new Response(
        JSON.stringify([
          {
            place_id: 42,
            display_name: '无锡智造园区, 江苏省, 中国',
            lon: '120.3119',
            lat: '31.4912',
            type: 'industrial',
            boundingbox: ['31.48', '31.50', '120.30', '120.32'],
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  });
  assert.equal(searchRes.candidates.length, 1);
  assert.equal(searchRes.candidates[0].source, 'nominatim');
  assert.equal(searchRes.candidates[0].longitude, 120.3119);
  assert.deepEqual(searchRes.candidates[0].boundingBox, [120.3, 31.48, 120.32, 31.5]);

  // 3. SRTM 30m 9×9 = 81 点高程基线采样与起伏告警
  const anchor = {
    longitude: 120.285,
    latitude: 31.525,
    altitudeMeters: 4,
    northYawDegrees: 0,
    crs: 'WGS84' as const,
  };
  const cfg = createDefaultGisBlenderModelingConfig(anchor, 'Overture融合园区');
  let requestedPoints = 0;
  const srtmRes = await fetchSrtmElevationBaseline(cfg, {
    fetchFn: async (url) => {
      const locParam = new URL(url).searchParams.get('locations') ?? '';
      const pts = locParam.split('|').filter(Boolean);
      requestedPoints = pts.length;
      return new Response(
        JSON.stringify({
          status: 'OK',
          results: pts.map((_, idx) => ({ elevation: 8 + (idx % 9) * 0.5 })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });
  assert.equal(requestedPoints, 81, 'SRTM 高程基线必须采样 9×9=81 个网格点');
  assert.ok(srtmRes.elevation);
  assert.equal(srtmRes.elevation.gridSize, 9);
  assert.equal(srtmRes.elevation.sampledCount, 81);
  assert.equal(srtmRes.elevation.reliefMeters, 4);
  assert.equal(srtmRes.elevation.isFlatPlain, true);

  // 4. Overture GeoJSON 属性解析（names.primary / roof_shape / roof_color / facade_color）与优先级 > OSM
  const enuAnchor = createStandardEnuAnchor(anchor);
  const pt = (x: number, y: number): [number, number] => {
    const g = localMetersToGeo(enuAnchor, { x, y: 0, z: y }, 'WGS84');
    return [g.longitude, g.latitude];
  };
  const rect = (x0: number, y0: number, x1: number, y1: number) => [
    pt(x0, y0), pt(x1, y0), pt(x1, y1), pt(x0, y1), pt(x0, y0),
  ];

  const overtureGeoJson = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'ovt_b1',
        properties: {
          _overture_type: 'building',
          names: { primary: 'Overture 精细智造楼' },
          num_floors: 4,
          bclass: 'industrial',
          roof_shape: 'gabled',
          roof_color: '#3b6ea5',
          facade_color: '#d8e0e8',
        },
        geometry: { type: 'Polygon', coordinates: [rect(20, 20, 70, 55)] },
      },
    ],
  });
  const osmDup: OsmOverpassResponse = {
    elements: [
      {
        type: 'way',
        id: 888,
        tags: { building: 'yes', name: 'OSM粗糙重复框' },
        geometry: rect(22, 22, 68, 53).map(([lon, lat]) => ({ lat, lon })),
      },
    ],
  };
  const { feed } = buildGisBlenderSiteFeed({
    config: normalizeGisBlenderModelingConfig({
      ...cfg,
      overtureGeoJsonInputs: [{ id: 'ovt-1', name: 'overture.geojson', crs: 'WGS84', geoJsonText: overtureGeoJson }],
    }),
    osmResponse: osmDup,
    elevationBaseline: srtmRes.elevation,
  });

  assert.equal(feed.buildings.length, 1, 'Overture 应优先保留并去重同位置 OSM 粗糙框');
  assert.equal(feed.buildings[0].source, 'overture');
  assert.equal(feed.buildings[0].name, 'Overture 精细智造楼');
  assert.equal(feed.buildings[0].roof_kind, 'gable');
  assert.equal(feed.buildings[0].roof_color, '#3b6ea5');
  assert.equal(feed.buildings[0].facade_color, '#d8e0e8');
  assert.equal(feed.elevation_baseline?.reliefMeters, 4);

  // 5. ENU 50m/100m 审计图与前端 2D 预览几何快照
  const auditPng = renderEnuAuditGridPng({
    feed,
    excludeBoxes: [{ id: 'ex', x0: -80, y0: -60, x1: -20, y1: -10 }],
    widthPx: 320,
  });
  const decodedAudit = decodeBasicPngToRgba(auditPng);
  assert.equal(decodedAudit.width, 320);
  const previewGeom = buildGisBlenderPreviewGeometry(feed);
  assert.equal(previewGeom.buildings.length, 1);
});

test('昼夜双变体选择、工程冲突备份排除 .babylon-editor/gis-modeling 与 Agent 知识库同步', () => {
  // 1. 昼夜变体选择
  const variants = [
    { name: 'gis_demo_park', sourcePath: 'Assets/Environments/gis_demo_park/gis_demo_park.glb', sourceUrl: 'editor-asset://local/a.glb' },
    { name: 'gis_demo_park_night', sourcePath: 'Assets/Environments/gis_demo_park/gis_demo_park_night.glb', sourceUrl: 'editor-asset://local/a_night.glb' },
  ];
  assert.equal(selectGisEnvironmentVariant(variants, 'day')?.name, 'gis_demo_park');
  assert.equal(selectGisEnvironmentVariant(variants, 'night')?.name, 'gis_demo_park_night');
  assert.equal(selectGisEnvironmentVariant([], 'night'), null);

  // 2. 冲突副本过滤器必须排除 .babylon-editor/gis-modeling 及内部全部缓存产物，保留普通工程资产
  assert.equal(shouldIncludeInLocalConflictCopy('.babylon-editor/gis-modeling'), false);
  assert.equal(shouldIncludeInLocalConflictCopy('.babylon-editor/gis-modeling/demo/blender/demo.blend'), false);
  assert.equal(shouldIncludeInLocalConflictCopy('.babylon-editor\\gis-modeling\\demo\\gis\\raw\\tiles\\19\\1.jpg'), false);
  assert.equal(shouldIncludeInLocalConflictCopy('.babylon-editor/data-platform-open-123/tmp'), false);
  assert.equal(shouldIncludeInLocalConflictCopy('.babylon-editor/digital-twin-publish-123/tmp'), false);
  assert.equal(shouldIncludeInLocalConflictCopy('Scenes/main.scene.json'), true);
  assert.equal(shouldIncludeInLocalConflictCopy('Assets/Environments/gis_demo/gis_demo.glb'), true);

  // 3. 内置 Editor Agent 知识库可检索到 GIS + Blender 1:1 建模工作台规范
  const kb = new AgentKnowledgeBase(
    {
      assertFeatures: () => undefined,
      hasFeature: () => true,
    } as unknown as import('../../electron/editor-agent/agentLicenseService.ts').AgentLicenseService,
    { userDataDir: electronStubHost },
  );
  const kbRes = kb.search({
    query: 'GIS Blender 1:1 环境建模 蓝调夜景 航拍',
    category: 'gis_spatial',
    topK: 5,
  });
  assert.ok(
    kbRes.hits.some((h) => h.chunkId === 'kb-gis-blender-1to1-modeling'),
    `内置知识库应命中 kb-gis-blender-1to1-modeling，实际命中: ${kbRes.hits.map((h) => h.chunkId).join(', ')}`,
  );
});

test('深度回归：父目录/slug含night变体选择、预览Overture告警、女儿墙/桥端封口/水体挖孔顺序/2点桥机位与PLTE PNG解码', async (t) => {
  // 1. 父目录或 slug 含 night 时，昼夜变体仍精准命中对应文件
  const parentNightVariants = [
    {
      name: 'gis_park',
      sourcePath: 'C:/Users/night/proj/Assets/Environments/gis_park/gis_park.glb',
      sourceUrl: 'editor-asset://local/C:/Users/night/proj/gis_park.glb',
    },
    {
      name: 'gis_park_night',
      sourcePath: 'C:/Users/night/proj/Assets/Environments/gis_park/gis_park_night.glb',
      sourceUrl: 'editor-asset://local/C:/Users/night/proj/gis_park_night.glb',
    },
  ];
  assert.equal(selectGisEnvironmentVariant(parentNightVariants, 'night')?.name, 'gis_park_night');
  assert.equal(selectGisEnvironmentVariant(parentNightVariants, 'day')?.name, 'gis_park');

  const hyphenSlugVariants = [
    { name: 'gis_night-park', sourcePath: 'Assets/gis_night-park.glb', sourceUrl: 'editor-asset://local/gis_night-park.glb' },
    { name: 'gis_night-park_night', sourcePath: 'Assets/gis_night-park_night.glb', sourceUrl: 'editor-asset://local/gis_night-park_night.glb' },
  ];
  assert.equal(selectGisEnvironmentVariant(hyphenSlugVariants, 'night')?.name, 'gis_night-park_night');
  assert.equal(selectGisEnvironmentVariant(hyphenSlugVariants, 'day')?.name, 'gis_night-park');

  // 2. previewGisBlenderSiteFeed 启用 Overture 且为纯离线模式时应明确告知跳过在线 Overture 检索
  const previewOfflineOvt = await previewGisBlenderSiteFeed(
    {
      siteName: '离线Overture提示测试',
      slug: 'offline_ovt',
      sourceMode: 'scene-vectors',
      enableOvertureMaps: true,
      enableSrtmElevationCheck: false,
      imageryProvider: 'none',
    },
    { userDataDirectory: electronStubHost },
  );
  assert.ok(
    previewOfflineOvt.warnings.some((w) => w.includes('Overture')),
    `纯离线开启 Overture 预演应输出明确告警: ${previewOfflineOvt.warnings.join(' | ')}`,
  );

  // 3. 验证对话框交互拾取模式绝不通过三元表达式劫持 activePickMode（防止点击静默丢失）
  const dialogSrc = await fs.readFile(
    path.resolve('src/editor/panels/GisBlenderModelingDialog.tsx'),
    'utf8',
  );
  assert.doesNotMatch(
    dialogSrc,
    /activePickMode=\{mapPickMode === 'inspect'/,
    'GisBlenderModelingDialog 不得用三元表达式篡改 activePickMode 导致 handleMapPickPoint 静默失效',
  );

  // 4. Python 几何与解码边界真跑回归
  const pyCheck = spawnSync('python', ['-I', '-X', 'utf8', '--version'], { encoding: 'utf8' });
  if (pyCheck.status !== 0) return;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-edge-py-'));
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const scriptsSrc = path.resolve('electron/gis-modeling');
  const pyEdgeRes = spawnSync(
    'python',
    [
      '-I',
      '-X',
      'utf8',
      '-c',
      `
import math, struct, sys, types, zlib
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(scriptsSrc)})

# (a) 验证 PLTE 调色板索引 PNG (colorType=3) 可被 read_png_rgb 正常解码与压暗
import texgen_procedural as tp
def chunk(ct, data):
    return struct.pack(">I", len(data)) + ct + data + struct.pack(">I", zlib.crc32(ct + data) & 0xFFFFFFFF)
ihdr = struct.pack(">IIBBBBB", 2, 2, 8, 3, 0, 0, 0)
plte = bytes([200, 100, 50, 40, 120, 220])
raw = zlib.compress(bytes([0, 0, 1, 0, 1, 0]))
plte_png = Path(${JSON.stringify(tmpDir)}) / "indexed.png"
plte_png.write_bytes(b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", ihdr) + chunk(b"PLTE", plte) + chunk(b"IDAT", raw) + chunk(b"IEND", b""))
w, h, rgb = tp.read_png_rgb(plte_png)
assert (w, h) == (2, 2) and list(rgb[:6]) == [200, 100, 50, 40, 120, 220], f"PLTE decode mismatch: {list(rgb[:6])}"

# (b) 验证 fetch_overture_template SQL 单引号转义
import fetch_overture_template as fot
assert fot._sql_quote("C:/O'Brien/out.parquet") == "'C:/O''Brien/out.parquet'"

# (c) 桩环境验证 solid_parapet_ring / add_bridge_3d / build_ground_and_water / _polyline_midpoint
class Vector:
    def __init__(self, c=(0,0,0)): self.x,self.y,self.z = float(c[0]),float(c[1]),float(c[2])
    def __sub__(self, o): return Vector((self.x-o.x, self.y-o.y, self.z-o.z))
    @property
    def length(self): return math.hypot(self.x, self.y, self.z)
    def normalized(self):
        l = self.length or 1.0
        return Vector((self.x/l, self.y/l, self.z/l))

m_mod = types.ModuleType("mathutils"); m_mod.Vector = Vector
TESS_CALLS = []
def fake_tess(loops):
    TESS_CALLS.append(loops)
    # 故意让含 x≈10 的水体洞三角化失败，其余成功
    if len(loops) > 1 and any(abs(p.x - 10.0) < 0.01 for lp in loops[1:] for p in lp):
        return []
    return [(0, 1, 2)]
mg_mod = types.ModuleType("mathutils.geometry"); mg_mod.tessellate_polygon = fake_tess
m_mod.geometry = mg_mod
sys.modules["mathutils"] = m_mod; sys.modules["mathutils.geometry"] = mg_mod

bpy_mod = types.ModuleType("bpy")
bpy_mod.data = types.SimpleNamespace(
    meshes=types.SimpleNamespace(new=lambda n: types.SimpleNamespace(from_pydata=lambda *a: None, materials=[], polygons=types.SimpleNamespace(foreach_set=lambda *a: None), uv_layers=types.SimpleNamespace(new=lambda **kw: types.SimpleNamespace(data=types.SimpleNamespace(foreach_set=lambda *a: None))), update=lambda: None)),
    objects=types.SimpleNamespace(new=lambda n, d: types.SimpleNamespace(name=n, data=d)),
)
sys.modules["bpy"] = bpy_mod
import mesh_builder_lib as mbl
mbl._MATS = {k: object() for k in ("ground_ortho", "water_surface", "water_bed", "water_bank", "fascia_trim", "road_asphalt", "bridge_concrete")}
import build_gis_environment as bge

# 1. solid_parapet_ring 即使 tessellate_polygon 返回空也 100% 闭合顶环（4 段顶盖四边形）
mg_mod.tessellate_polygon = lambda loops: []
mb_p1 = mbl.MB("parapet_rect")
mb_p1.solid_parapet_ring([(0,0), (20,0), (20,10), (0,10)], 10.0, 10.5, 0.30, "fascia_trim")
top_faces = [f for f in mb_p1.faces if all(abs(mb_p1.verts[i][2] - 10.5) < 1e-4 for i in f)]
assert len(top_faces) == 4, f"solid_parapet_ring 顶盖不应依赖 tessellate_polygon: {len(top_faces)}"

# 2. L 形极窄翼复杂凹多边形触发回退时，女儿墙必须严格保持在建筑边界内不向外悬空突出
l_narrow = [(0,0), (20,0), (20,0.4), (10,0.4), (10,12), (0,12)]
mb_p2 = mbl.MB("parapet_concave")
mb_p2.solid_parapet_ring(l_narrow, 10.0, 10.5, 0.30, "fascia_trim")
assert min(v[0] for v in mb_p2.verts) >= -1e-6 and max(v[0] for v in mb_p2.verts) <= 20.0 + 1e-6
assert min(v[1] for v in mb_p2.verts) >= -1e-6 and max(v[1] for v in mb_p2.verts) <= 12.0 + 1e-6

# 3. add_bridge_3d 起止端头 6 个垂直封口面（2 梁端桥台 + 4 护栏端头）全部存在且引桥端头埋地防悬空
mb_br = mbl.MB("bridge_closed")
mbl.add_bridge_3d(mb_br, [(-80, 0), (80, 0)], 10.0, 2.0, "road_asphalt", "bridge_concrete", "fascia_trim")
end_cap_faces = [f for f in mb_br.faces if all(abs(abs(mb_br.verts[i][0]) - 80.0) < 0.05 for i in f)]
assert len(end_cap_faces) == 6, f"桥梁起止端头应有 6 个封闭端面，实得 {len(end_cap_faces)}"

# 4. build_ground_and_water: 跨界河道自动裁切入洞 + 大湖优先于重叠小支渠 + 失败洞河心岛不叠画 z=0
mg_mod.tessellate_polygon = fake_tess
TESS_CALLS.clear()
coll = types.SimpleNamespace(objects=types.SimpleNamespace(link=lambda o: None))
bge.build_ground_and_water({
    "bounds_enu": {"x0": -200, "x1": 200, "y0": -200, "y1": 200},
    "waters": [
        {"id": "tiny_canal", "outer": [(-50, -5), (50, -5), (50, 5), (-50, 5)], "depth_m": 1.0},
        {"id": "big_lake", "outer": [(-80, -80), (80, -80), (80, 80), (-80, 80)], "depth_m": 1.5},
        {"id": "cross_river", "outer": [(-260, 120), (260, 120), (260, 150), (-260, 150)], "depth_m": 1.2},
        {"id": "bad_hole_with_island", "outer": [(10, -160), (90, -160), (90, -110), (10, -110)],
         "holes": [[(30, -145), (70, -145), (70, -125), (30, -125)]], "depth_m": 1.1},
    ],
}, coll)
# 最终成功的 Ground_Ortho 应保留 big_lake + cross_river 共 2 个洞，且不得在 z=0 叠画失败洞的河心岛 (x=30)
ground_multi_hole = [loops for loops in TESS_CALLS if len(loops) == 3 and abs(loops[0][0].x + 200.0) < 0.01]
assert len(ground_multi_hole) >= 1, f"应保留大湖与跨界河道 2 个有效挖孔: {[len(x) for x in TESS_CALLS]}"
single_island_caps = [loops for loops in TESS_CALLS if len(loops) == 1 and any(abs(p.x - 30.0) < 0.01 for p in loops[0])]
assert len(single_island_caps) == 0, "挖孔失败的水体严禁在 z=0 叠画河心岛造成共面 Z-fighting"

# 5. _polyline_midpoint 对 2 点直线桥精确命中桥跨中心 (0, -80)
mx, my = bge._polyline_midpoint([[-80, -80], [80, -80]])
assert abs(mx - 0.0) < 1e-6 and abs(my + 80.0) < 1e-6, f"2点桥梁中点计算错误: {(mx, my)}"
print("EDGE_PY_ALL_PASSED")
`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(pyEdgeRes.status, 0, `Python 边界回归失败:\n${pyEdgeRes.stdout}\n${pyEdgeRes.stderr}`);
  assert.match(pyEdgeRes.stdout, /EDGE_PY_ALL_PASSED/);
});

test('工作台与 GIS 面板全流程「?」图标使用提示（HelpTip variant="help"）及只读可查阅契约', async () => {
  const { createRequire } = await import('node:module');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const ts = (await import('typescript')).default;

  const req = createRequire(import.meta.url);

  async function compileTsxModule(relativePath: string, mocks: Record<string, unknown>) {
    const source = await fs.readFile(new URL(relativePath, import.meta.url), 'utf8');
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

  // 0. 验证 HelpTip 源码：采用 popover="auto" 避免与点击锁定/Esc 冲突，注册 document capture 阶段 Escape 守卫防止 <dialog> 误关，且不因 showModal 自动聚焦误弹
  const helpTipSource = await fs.readFile(path.resolve('src/editor/ui/HelpTip.tsx'), 'utf8');
  assert.match(
    helpTipSource,
    /document\.addEventListener\('keydown',\s*handleDocumentKeyDown,\s*true\)/,
    'HelpTip 应在 document capture 阶段拦截 Escape，确保悬停打开且焦点在表单输入时按 Esc 仅关闭提示而不误关 <dialog>',
  );
  assert.match(
    helpTipSource,
    /event\.preventDefault\(\);[\s\S]*?event\.stopPropagation\(\);[\s\S]*?dismissByEscape\(\);/,
    'HelpTip 在 Escape 关闭时应调用 preventDefault() 与 stopPropagation() 防止触发外层 <dialog> 的 cancel 事件',
  );
  assert.doesNotMatch(
    helpTipSource,
    /\binterestfor\b/,
    'HelpTip 不应绑定 interestfor 以免在 Electron 42 / Chromium 148 中破坏点击锁定与按 Esc 不反弹契约',
  );

  const helpTipExports = await compileTsxModule('../../src/editor/ui/HelpTip.tsx', {
    './HelpTip.css': {},
  });
  const gisBlenderHelpTipsExports = await compileTsxModule(
    '../../src/editor/panels/gisBlenderHelpTips.tsx',
    {
      '../ui/HelpTip': helpTipExports,
    },
  );
  const enuMapExports = await compileTsxModule(
    '../../src/editor/panels/GisBlenderEnuMapPreview.tsx',
    {
      './gisBlenderHelpTips': gisBlenderHelpTipsExports,
    },
  );
  const contractModule = await import('../../electron/shared/gisBlenderModelingContract.ts');
  const idsModule = await import('../../src/shared/ids.ts');
  const { createDefaultSceneGisConfig } = await import('../../electron/shared/sceneGisContract.ts');

  const storeState = {
    scene: { name: '无锡测试园区', sceneSettings: { gis: createDefaultSceneGisConfig(true) } },
    sceneSessionId: 'session-test',
    runtimeMode: 'edit',
    environmentRuntimeSnapshot: { bounds: null },
    requestEnvironmentApply: () => 'req-1',
    updateSceneGisConfig: () => {},
    syncSceneGisSolarAngles: () => {},
    createLightWallFencesFromGisPolygons: () => 0,
    pushLog: () => {},
  };
  const useEditorStoreMock = Object.assign(
    (selector: (s: typeof storeState) => unknown) => selector(storeState),
    {
      getState: () => storeState,
      setState: () => {},
    },
  );

  const dialogExports = await compileTsxModule(
    '../../src/editor/panels/GisBlenderModelingDialog.tsx',
    {
      '../../../electron/shared/gisBlenderModelingContract': contractModule,
      '../../shared/ids': idsModule,
      '../assets/environmentAssets': { loadEnvironmentFromAsset: async () => null },
      '../store/editorStore': { useEditorStore: useEditorStoreMock },
      './GisBlenderEnuMapPreview': enuMapExports,
      './gisBlenderHelpTips': gisBlenderHelpTipsExports,
      './LightingBakeEngineDialog': { LightingBakeEngineDialog: () => null },
      './GisBlenderModelingDialog.css': {},
    },
  );
  const GisBlenderModelingDialog = dialogExports.GisBlenderModelingDialog as React.ComponentType<{
    open: boolean;
    gis: ReturnType<typeof createDefaultSceneGisConfig>;
    readOnly?: boolean;
    initialTab?: 'setup' | 'hero' | 'build' | 'drone';
    onClose: () => void;
  }>;

  const gisConfig = createDefaultSceneGisConfig(true);
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {};

  try {
    // 1. open=false 时零渲染
    const closedHtml = renderToStaticMarkup(
      React.createElement(GisBlenderModelingDialog, {
        open: false,
        gis: gisConfig,
        onClose: () => {},
      }),
    );
    assert.equal(closedHtml, '');

    // 2. 逐一渲染全部 4 个页签（包含 readOnly=true 只读预览态）并校验所有「?」图标与操作说明
    const tabExpectations: Array<{
      tab: 'setup' | 'hero' | 'build' | 'drone';
      readOnly: boolean;
      requiredLabels: string[];
      requiredSnippets: string[];
    }> = [
      {
        tab: 'setup',
        readOnly: true,
        requiredLabels: [
          'GIS + Blender 1:1 建模完整使用方法',
          '工具链前置环境配置使用方法',
          'Step 1 选址与原点锁定使用方法',
          'Step 2 数据源与底图选择使用方法',
          'Step 3 脏数据清洗与预演使用方法',
          '2D ENU 网格地图交互拾取使用方法',
          '工作区生成与一键建模按钮使用方法',
        ],
        requiredSnippets: [
          'blender.exe',
          '纯离线/内网同样可用',
          '同步锚点到场景',
          '预演采集与清洗统计',
          '拉框拆迁排除区',
          '红线为南北零线',
          '蓝线为东西零线',
          '仅生成标准技能工作区',
        ],
      },
      {
        tab: 'hero',
        readOnly: false,
        requiredLabels: [
          'GIS + Blender 1:1 建模完整使用方法',
          '核心精细建筑 Hero 配置使用方法',
          '独立 3D 立体招牌配置使用方法',
          '昼夜光照与渲染预设使用方法',
          '2D ENU 网格地图交互拾取使用方法',
          '工作区生成与一键建模按钮使用方法',
        ],
        requiredSnippets: [
          '点选核心建筑',
          '3D 光伏板阵列',
          '点选 3D',
          '昼夜双版一次产出',
          'top_ortho.png',
        ],
      },
      {
        tab: 'build',
        readOnly: true,
        requiredLabels: [
          'GIS + Blender 1:1 建模完整使用方法',
          '建模产物应用与昼夜切换使用方法',
          '正射零位移量化校核使用方法',
          '工作区生成与一键建模按钮使用方法',
        ],
        requiredSnippets: [
          '应用白天 1:1 环境',
          '应用蓝调夜景 1:1',
          'dx = 0 px, dy = 0 px',
          '导出标准技能项目包',
        ],
      },
      {
        tab: 'drone',
        readOnly: false,
        requiredLabels: [
          'GIS + Blender 1:1 建模完整使用方法',
          'Step 7 无人机航拍漫游使用方法',
          '2D ENU 网格地图交互拾取使用方法',
          '工作区生成与一键建模按钮使用方法',
        ],
        requiredSnippets: [
          '点选环绕中心',
          '默认带有示例航点',
          '点选 FPV',
          '--dry-check',
          '--resume',
          'H.264 MP4',
        ],
      },
    ];

    for (const item of tabExpectations) {
      const html = renderToStaticMarkup(
        React.createElement(GisBlenderModelingDialog, {
          open: true,
          gis: gisConfig,
          readOnly: item.readOnly,
          initialTab: item.tab,
          onClose: () => {},
        }),
      );

      for (const label of item.requiredLabels) {
        assert.ok(
          html.includes(`aria-label="${label}"`),
          `页签 ${item.tab} 缺少「?」使用说明图标：${label}`,
        );
      }
      for (const snippet of item.requiredSnippets) {
        assert.ok(
          html.includes(snippet),
          `页签 ${item.tab} 的使用提示缺少关键指引：${snippet}`,
        );
      }

      // 所有工作台内的 HelpTip 均必须渲染「?」问号 SVG（而非「i」图标）
      const questionIconMatches = html.match(/M6\.2 6\.2a1\.85 1\.85/g) ?? [];
      assert.ok(
        questionIconMatches.length >= item.requiredLabels.length,
        `页签 ${item.tab} 期望至少 ${item.requiredLabels.length} 个「?」问号图标，实得 ${questionIconMatches.length}`,
      );
      assert.doesNotMatch(
        html,
        /M8 7\.2v4\.1/,
        `页签 ${item.tab} 不应混用「i」信息图标，应统一使用「?」问号图标`,
      );
      // 原生 Popover 无障碍与非禁用约束（即使 readOnly=true 也能随时打开查看用法）
      assert.match(html, /role="tooltip"/);
      assert.match(html, /popover="auto"/);
      assert.doesNotMatch(html, /\binterestfor=/i);
      assert.doesNotMatch(html, /class="help-tip-trigger[^"]*"[^>]*disabled/);
      assert.doesNotMatch(html, /红线为东向轴/, 'ENU 地图轴向说明不得将 E=0 竖轴误写为东向轴');
    }

    // 3. 验证 SceneGisPanel 外层入口的「GIS + Blender 1:1 环境建模」提示也采用「?」图标并包含 5 步使用方法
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

    const panelExports = await compileTsxModule('../../src/editor/panels/SceneGisPanel.tsx', {
      '../model/sceneGis': sceneGisModel,
      '../model/sceneGisPresets': sceneGisPresets,
      '../model/sceneGisFenceExtract': sceneGisFenceExtract,
      '../model/sceneGisPlatformLayers': sceneGisPlatformLayers,
      '../../../electron/shared/geoTransform.ts': geoTransform,
      '../../runtime/assets/editorAssetUrl': editorAssetUrl,
      '../store/editorStore': { useEditorStore: useEditorStoreMock },
      '../ui/CollapsibleFieldset': collapsibleExports,
      '../ui/HelpTip': helpTipExports,
      './gisViewportToolState': gisViewportToolState,
      './SceneGisPanel.css': {},
    });
    const SceneGisPanel = panelExports.SceneGisPanel as React.ComponentType<{ readOnly?: boolean }>;
    const panelHtml = renderToStaticMarkup(React.createElement(SceneGisPanel, { readOnly: true }));

    assert.ok(panelHtml.includes('aria-label="GIS + Blender 1:1 环境建模说明"'));
    assert.ok(panelHtml.includes('GIS + Blender 1:1 环境建模使用方法'));
    assert.ok(panelHtml.includes('help-tip-wide'));
    assert.match(panelHtml, /M6\.2 6\.2a1\.85 1\.85/, 'SceneGisPanel 的 GIS + Blender 入口应使用「?」问号图标');
    assert.ok(panelHtml.includes('配置本机'));
    assert.ok(panelHtml.includes('--dry-check'));
    assert.doesNotMatch(panelHtml, /class="help-tip-trigger[^"]*"[^>]*disabled/);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});
