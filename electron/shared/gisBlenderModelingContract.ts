/**
 * GIS + Blender 1:1 真实地理环境建模契约与归一化校验
 * （跨 Electron 主进程、编辑器面板与自动化测试共用）。
 *
 * 严格遵循 gis-blender-1to1-modeling 技能规范：
 * - 统一局部 ENU 切平面米制坐标（x=East, y=North, z=Up, 1 Blender unit = 1 m）；
 * - 严格隔离每个项目/场地 slug 与输出目录，禁止路径穿越、控制字符与非法 URL；
 * - 提供 Babylon.js 左手系加载 glTF 2.0 后的 1:1 对齐旋转角换算。
 */

import {
  DEFAULT_GIS_GEO_ANCHOR,
  isSafeGisUrl,
  normalizeGisGeoAnchor,
  type GisCoordinateSystem,
  type GisGeoAnchor,
} from './sceneGisContract.ts';

export type GisBlenderModelingSourceMode = 'scene-vectors' | 'osm-overpass' | 'hybrid';

export type GisBlenderImageryProvider =
  | 'none'
  | 'scene-basemap'
  | 'google-satellite'
  | 'esri-imagery'
  | 'amap-satellite'
  | 'amap-vector';

export type GisBlenderLightingMode = 'day' | 'night' | 'both';

export type GisBlenderRenderPreset = 'glb-only' | 'glb-and-ortho' | 'full-portfolio';

export type GisBlenderHeroRoofKind = 'flat' | 'gable' | 'hip';

export type GisBlenderHeroFacadeKind = 'industrial' | 'glass-office' | 'residential';

export type GisBlenderSignSide = 'south' | 'north' | 'east' | 'west';

export type GisBlenderDroneVideoMode = 'none' | 'orbit-360' | 'fpv-flythrough';

export type GisBlenderExcludeBox = {
  id: string;
  label?: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

export type GisBlenderHeroBuildingSpec = {
  id: string;
  name: string;
  /** 局部 ENU 中心 X（东向，米） */
  cx: number;
  /** 局部 ENU 中心 Y（北向，米） */
  cy: number;
  /** 长度（米，沿主轴） */
  lengthMeters: number;
  /** 宽度（米，垂直主轴） */
  widthMeters: number;
  /** 逆时针偏角（度，0° 表示主轴沿正东） */
  yawDegrees: number;
  /** 檐口高度（米） */
  eaveHeightMeters: number;
  /** 屋脊总高度（米，flat 模式下等于檐高） */
  ridgeHeightMeters: number;
  roofKind: GisBlenderHeroRoofKind;
  hasSolarArrays: boolean;
  facadeKind: GisBlenderHeroFacadeKind;
  /** 可选立面真 3D 立体字招牌 */
  signText?: string;
  signSide?: GisBlenderSignSide;
};

export type GisBlenderSignSpec = {
  id: string;
  text: string;
  x: number;
  y: number;
  z: number;
  yawDegrees: number;
  sizeMeters: number;
  extrudeMeters: number;
  colorHex: string;
};

export type GisBlenderSceneVectorInput = {
  id: string;
  name: string;
  crs: GisCoordinateSystem;
  geoJsonText: string;
  defaultHeightMeters?: number;
  heightProperty?: string;
  polygonMode?: 'flat' | 'extrude' | 'light-wall-fence';
};

export type GisBlenderFpvWaypoint = {
  x: number;
  y: number;
  z: number;
  lookAtX?: number;
  lookAtY?: number;
  lookAtZ?: number;
};

export type GisBlenderDroneVideoConfig = {
  mode: GisBlenderDroneVideoMode;
  night: boolean;
  /** 帧数（默认 120 帧 = 5s @24fps；完整环绕推荐 240 帧） */
  frameCount: number;
  fps: number;
  width: number;
  height: number;
  samples: number;
  /** 360° 环绕基准半径（米） */
  orbitRadiusMeters: number;
  /** 360° 呼吸变距幅度（米） */
  orbitRadiusDeltaMeters: number;
  /** 360° 基准高度（米） */
  orbitHeightMeters: number;
  /** 360° 高度起伏幅度（米） */
  orbitHeightDeltaMeters: number;
  /** 环绕注视中心 ENU 坐标 */
  targetX: number;
  targetY: number;
  targetZ: number;
  /** 低空 FPV 样条控制点（至少 3 个） */
  fpvWaypoints: GisBlenderFpvWaypoint[];
  /** 是否仅运行 --dry-check 14 向净空碰撞预检 */
  dryCheckOnly: boolean;
  /** 是否断点续渲已存在的帧 */
  resume: boolean;
  /** 是否在渲染完帧序列后尝试用 ffmpeg 自动合成 MP4 */
  encodeMp4: boolean;
};

export type GisBlenderModelingConfig = {
  siteName: string;
  slug: string;
  anchor: GisGeoAnchor;
  /** 建图半径（米），默认 450m，范围 80..2500m */
  radiusMeters: number;
  /** OSM 采集额外外扩（米），默认 150m */
  osmPaddingMeters: number;
  sourceMode: GisBlenderModelingSourceMode;
  imageryProvider: GisBlenderImageryProvider;
  /** 卫星瓦片缩放级别 17..20，默认 19 */
  imageryZoom: number;
  /** 当 imageryProvider === 'scene-basemap' 时使用的模板 URL */
  sceneBasemapUrlTemplate?: string;
  sceneBasemapCrs?: GisCoordinateSystem;
  /** 若当前底图为本地离线目录，可传 editor-asset://local/... */
  sceneBasemapLocalRootUrl?: string;
  sceneBasemapTileExtension?: 'png' | 'jpg' | 'webp';
  lightingMode: GisBlenderLightingMode;
  renderPreset: GisBlenderRenderPreset;
  /** 是否生成高空正射中文标注（强制 visible_shadow=False，导出 GLB 时自动排除） */
  includeTopOrthoLabels: boolean;
  /** 是否在防穿模排除掩膜外程序化种植乔木 */
  generateTrees: boolean;
  /** 树木密度倍率 0.2..2.5，默认 1.0 */
  treeDensity: number;
  /** 水体河道/湖泊负高程下切深度（米），默认 1.1m（范围 0.4..2.5） */
  waterDepthMeters: number;
  /** 未提供高度属性时的默认建筑高度（米），默认 10m */
  defaultBuildingHeightMeters: number;
  /** 拆迁平整区历史幽灵旧房框剔除矩形（局部 ENU 米） */
  excludeBoxes: GisBlenderExcludeBox[];
  /** 核心精细建模建筑（双坡/四坡屋顶、光伏阵列、3D 立体字招牌） */
  heroBuildings: GisBlenderHeroBuildingSpec[];
  /** 独立真 3D 立体招牌/门牌景墙 */
  signs: GisBlenderSignSpec[];
  /** 建模完成后是否自动以 1:1 米制导入工程环境库 */
  autoImportToEnvironment: boolean;
  /** 是否在系统 Python 具备 duckdb 时自动拉取 Overture Maps STAC 建筑与水体分片 */
  enableOvertureMaps?: boolean;
  /** 是否调用 OpenTopoData SRTM 30m 采样 9×9 高程基线报告地形起伏 */
  enableSrtmElevationCheck?: boolean;
  /** 本地导入的 Overture / 外部 GeoJSON 矢量（离线/混合建模直接消费） */
  overtureGeoJsonInputs?: GisBlenderSceneVectorInput[];
  /** 来自当前场景已有 GeoJSON 矢量图层的数据（离线/混合建模直接复用） */
  sceneVectorInputs: GisBlenderSceneVectorInput[];
};

export type GisBlenderSiteSearchCandidate = {
  id: string;
  displayName: string;
  longitude: number;
  latitude: number;
  crs: GisCoordinateSystem;
  source: 'nominatim' | 'coordinate-parse';
  category?: string;
  boundingBox?: [number, number, number, number];
};

export type GisBlenderElevationSummary = {
  source: 'opentopodata-srtm30m';
  gridSize: number;
  sampledCount: number;
  minElevationMeters: number;
  maxElevationMeters: number;
  meanElevationMeters: number;
  reliefMeters: number;
  isFlatPlain: boolean;
  samplePoints?: Array<{ x: number; y: number; elevationMeters: number }>;
};

export type GisBlenderPreviewGeometry = {
  boundsEnu: { x0: number; x1: number; y0: number; y1: number };
  buildings: Array<{
    id: string;
    name?: string;
    category: GisBlenderFeedBuilding['category'];
    outer: [number, number][];
    height_m: number;
  }>;
  waters: Array<{ id: string; name?: string; outer: [number, number][] }>;
  roads: Array<{ id: string; road_class: GisBlenderFeedRoad['road_class']; width_m: number; points: [number, number][] }>;
  barriers: Array<{ id: string; points: [number, number][] }>;
  trees: Array<{ x: number; y: number; crown_r: number }>;
};

export type GisBlenderToolchainStatus = {
  blender: {
    available: boolean;
    path?: string;
    version?: string;
    meetsRecommended52: boolean;
    message?: string;
  };
  python: {
    available: boolean;
    path?: string;
    version?: string;
    packages: {
      pillow: boolean;
      numpy: boolean;
      scipy: boolean;
      shapely: boolean;
      duckdb: boolean;
    };
  };
  ffmpeg: {
    available: boolean;
    path?: string;
    version?: string;
  };
};

export type GisBlenderOriginMetadata = {
  projection: 'WGS84_Local_ENU_Tangent_Plane';
  ellipsoid: 'WGS84';
  site_name: string;
  slug: string;
  origin_lat: number;
  origin_lon: number;
  origin_alt_m: number;
  source_anchor_crs: GisCoordinateSystem;
  north_yaw_deg: number;
  meters_per_deg_lon: number;
  meters_per_deg_lat: number;
  axes: { x: 'East (m)'; y: 'North (m)'; z: 'Up (m)' };
  blender_unit: '1 unit = 1 meter';
  reference_utm: string;
};

export type GisBlenderGroundOrthoMeta = {
  image_file: string;
  provider: GisBlenderImageryProvider;
  zoom: number;
  crs: GisCoordinateSystem;
  width_px: number;
  height_px: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  meters_per_px: number;
  tile_count: number;
};

export type GisBlenderFeedBuilding = {
  id: string;
  name?: string;
  source: 'scene-vector' | 'overture' | 'osm' | 'custom';
  category: 'industrial' | 'commercial' | 'residential' | 'generic';
  /** 外环局部 ENU 2D 坐标 [[x, y], ...]（逆时针） */
  outer: [number, number][];
  /** 可选内洞局部 ENU 2D 坐标 */
  holes?: [number, number][][];
  height_m: number;
  roof_kind: 'flat' | 'gable' | 'hip';
  roof_color?: string;
  facade_color?: string;
  area_m2: number;
  cx: number;
  cy: number;
};

export type GisBlenderFeedRoad = {
  id: string;
  name?: string;
  road_class: 'primary' | 'secondary' | 'service' | 'footway' | 'bridge';
  width_m: number;
  elevation_m: number;
  points: [number, number][];
};

export type GisBlenderFeedWater = {
  id: string;
  name?: string;
  outer: [number, number][];
  holes?: [number, number][][];
  depth_m: number;
  area_m2: number;
};

export type GisBlenderFeedBarrier = {
  id: string;
  name?: string;
  height_m: number;
  thickness_m: number;
  points: [number, number][];
};

export type GisBlenderFeedTree = {
  x: number;
  y: number;
  trunk_h: number;
  crown_r: number;
  crown_h: number;
  variant: 0 | 1 | 2;
};

export type GisBlenderFeedLabel = {
  text: string;
  x: number;
  y: number;
  z: number;
};

export type GisBlenderFeedStats = {
  rawFeatureCount: number;
  buildingCount: number;
  heroBuildingCount: number;
  roadCount: number;
  waterCount: number;
  barrierCount: number;
  treeCount: number;
  signCount: number;
  excludedByBoxCount: number;
  deduplicatedFragmentCount: number;
  droppedDegenerateCount: number;
  maxBuildingHeightMeters: number;
};

export type GisBlenderSiteFeed = {
  version: 1;
  slug: string;
  site_name: string;
  generated_at: string;
  origin: GisBlenderOriginMetadata;
  bounds_enu: {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
  };
  ground_ortho: GisBlenderGroundOrthoMeta | null;
  elevation_baseline?: GisBlenderElevationSummary | null;
  buildings: GisBlenderFeedBuilding[];
  hero_buildings: GisBlenderHeroBuildingSpec[];
  roads: GisBlenderFeedRoad[];
  waters: GisBlenderFeedWater[];
  barriers: GisBlenderFeedBarrier[];
  trees: GisBlenderFeedTree[];
  signs_3d: GisBlenderSignSpec[];
  labels: GisBlenderFeedLabel[];
  options: {
    lighting_mode: GisBlenderLightingMode;
    render_preset: GisBlenderRenderPreset;
    include_top_ortho_labels: boolean;
    water_depth_m: number;
  };
  stats: GisBlenderFeedStats;
};

export type GisBlenderOrthoCheckResult = {
  checked: boolean;
  passed: boolean;
  reason?: string;
  renderPath: string;
  referencePath: string;
  zeroShiftCorr: number;
  bestCorr: number;
  bestDxPx: number;
  bestDyPx: number;
  metersPerPx: number;
  meanAbsLumDiff: number;
  quadrants?: Record<'NW' | 'NE' | 'SW' | 'SE', { renderMean: number; refMean: number }>;
};

export type GisBlenderFpvDryCheckResult = {
  framesChecked: number;
  segmentCollisions: number;
  minClearanceMeters: number;
  requiredMinClearanceMeters: number;
  passed: boolean;
  issues: Array<{
    frame: number;
    kind: 'segment-collision' | 'clearance-low';
    distanceMeters: number;
    obstacleName?: string;
  }>;
};

export type GisBlenderModelingPhase =
  | 'preflight'
  | 'origin'
  | 'fetch-gis'
  | 'fetch-imagery'
  | 'clean-feed'
  | 'blender-textures'
  | 'blender-build'
  | 'blender-export'
  | 'blender-render'
  | 'ortho-check'
  | 'import-environment'
  | 'drone-dry-check'
  | 'drone-render'
  | 'drone-encode'
  | 'complete'
  | 'cancelled'
  | 'error';

export type GisBlenderModelingProgress = {
  jobId: string;
  phase: GisBlenderModelingPhase;
  progress: number;
  message: string;
  detail?: string;
};

export type GisBlenderPreviewFeedResult = {
  slug: string;
  origin: GisBlenderOriginMetadata;
  stats: GisBlenderFeedStats;
  warnings: string[];
  estimatedImageryTileCount: number;
  elevation?: GisBlenderElevationSummary | null;
  previewGeometry?: GisBlenderPreviewGeometry;
  feedPreview: {
    boundsEnu: GisBlenderSiteFeed['bounds_enu'];
    sampleBuildings: Array<{ name: string; category: string; heightMeters: number; areaM2: number }>;
  };
};

export type GisBlenderModelingRunResult = {
  jobId: string;
  slug: string;
  siteName: string;
  workspaceDir: string;
  originPath: string;
  feedPath: string;
  auditGridPath: string | null;
  groundMetaPath: string | null;
  groundImagePath: string | null;
  elevation?: GisBlenderElevationSummary | null;
  previewGeometry?: GisBlenderPreviewGeometry;
  blendPath: string | null;
  blendNightPath: string | null;
  glbDayPath: string | null;
  glbNightPath: string | null;
  topOrthoPath: string | null;
  contactSheetPath: string | null;
  renderPaths: string[];
  orthoCheck: GisBlenderOrthoCheckResult | null;
  feedStats: GisBlenderFeedStats;
  buildStats: {
    objectCount?: number;
    vertexCount?: number;
    faceCount?: number;
    buildSeconds?: number;
    blenderVersion?: string;
  } | null;
  warnings: string[];
  /** 用于编辑器按 1:1 米制 + 精准 ENU 朝向应用环境模型（单位：弧度）。 */
  environmentYawRadians: number;
  importedEnvironmentAsset?: import('../types.js').ProjectModelAssetEntry | null;
  reproCommands: {
    blenderDay?: string;
    blenderNight?: string;
    orthoCheck?: string;
    orbitVideo?: string;
    fpvDryCheck?: string;
  };
};

export type GisBlenderDroneVideoRequest = {
  jobId: string;
  workspaceDir: string;
  blendPath: string;
  slug: string;
  config: GisBlenderDroneVideoConfig;
};

export type GisBlenderDroneVideoResult = {
  jobId: string;
  mode: Exclude<GisBlenderDroneVideoMode, 'none'>;
  dryCheckOnly: boolean;
  dryCheck: GisBlenderFpvDryCheckResult | null;
  framesDir: string | null;
  frameCountRendered: number;
  timelineQaPath: string | null;
  mp4Path: string | null;
  ffmpegAvailable: boolean;
  ffmpegCommand: string;
  warnings: string[];
};

export const GIS_BLENDER_RADIUS_MIN = 80;
export const GIS_BLENDER_RADIUS_MAX = 2500;
export const GIS_BLENDER_MAX_EXCLUDE_BOXES = 64;
export const GIS_BLENDER_MAX_HERO_BUILDINGS = 32;
export const GIS_BLENDER_MAX_SIGNS = 32;
export const GIS_BLENDER_MAX_FPV_WAYPOINTS = 64;
export const GIS_BLENDER_FPV_MIN_CLEARANCE_METERS = 2.0;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function cleanText(raw: unknown, fallback: string, maxLen = 80): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) cleaned += raw[i];
  }
  const trimmed = cleaned.trim().slice(0, maxLen);
  return trimmed || fallback;
}

/** 严格清洗项目 slug，仅允许 ASCII 字母/数字/短横线/下划线，防路径穿越和命令注入。 */
export function sanitizeGisModelingSlug(raw: unknown, fallback = 'gis_site'): string {
  if (typeof raw !== 'string') return fallback;
  const ascii = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 48);
  if (!ascii || ascii === '.' || ascii === '..') return fallback;
  return ascii;
}

/** 将角度归一至 (-π, π] 弧度。 */
export function normalizeRadians(rad: number): number {
  if (!Number.isFinite(rad)) return 0;
  let r = ((rad + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  if (r <= -Math.PI) r += 2 * Math.PI;
  return Math.abs(r) < 1e-12 ? 0 : r;
}

/**
 * 计算 Blender ENU 1:1 导出 glTF 2.0 (.glb) 在 Babylon.js 左手系中的精确绕 Y 轴旋转角（弧度）。
 *
 * 推导并经 NullEngine 实测验证：
 * - Blender ENU 坐标 (E, N, U) 导出为 Y-up glTF 坐标 (E, U, -N)；
 * - Babylon.js 左手系 GLTFLoader 为 __root__ 附加 rotationY(π) + scale(1, 1, -1)，
 *   将 (E, U, -N) 映射为 (-E, U, -N)；
 * - 对环境根节点施加 rotation.y = π - northYawRadians 后，
 *   精确得到 Babylon 局部米制坐标 (E cosθ - N sinθ, U, E sinθ + N cosθ)，
 *   与 electron/shared/geoTransform.ts 的 geoToLocalMeters() 误差 < 1e-4 m。
 */
export function computeGisEnvironmentModelYawRadians(northYawDegrees: number): number {
  const safeYawDeg = Number.isFinite(northYawDegrees) ? northYawDegrees : 0;
  return normalizeRadians(Math.PI - (safeYawDeg * Math.PI) / 180);
}

/**
 * 在双变体环境模型包（白天主模型 + `_night.glb` 蓝调夜景变体）中按偏好选中要激活的变体。
 * 仅按变体名/模型文件名结尾（`_night` / `-night`）判定，避免父目录或 slug 含 `night` 时误判白天主模型。
 */
export function selectGisEnvironmentVariant<
  T extends { name: string; sourcePath?: string; sourceUrl: string },
>(variants: readonly T[], preferred: 'day' | 'night'): T | null {
  if (variants.length === 0) return null;
  const extractStem = (raw: string): string => {
    const noQuery = raw.split(/[?#]/)[0] ?? '';
    const lastSeg = noQuery.split(/[\\/]/).pop() ?? '';
    return lastSeg.replace(/\.(?:glb|gltf)$/i, '').trim().toLowerCase();
  };
  const isNightVariant = (v: T): boolean => {
    const stems = [v.name, v.sourcePath ?? '', v.sourceUrl]
      .map(extractStem)
      .filter((s) => s.length > 0);
    return stems.some((stem) => stem === 'night' || /[_-]night$/.test(stem));
  };
  if (preferred === 'night') {
    return variants.find(isNightVariant) ?? variants[0];
  }
  return variants.find((v) => !isNightVariant(v)) ?? variants[0];
}

export function createDefaultGisBlenderDroneVideoConfig(): GisBlenderDroneVideoConfig {
  return {
    mode: 'orbit-360',
    night: false,
    frameCount: 120,
    fps: 24,
    width: 1280,
    height: 720,
    samples: 28,
    orbitRadiusMeters: 280,
    orbitRadiusDeltaMeters: 35,
    orbitHeightMeters: 110,
    orbitHeightDeltaMeters: 20,
    targetX: 0,
    targetY: 0,
    targetZ: 12,
    fpvWaypoints: [
      { x: -160, y: -90, z: 22 },
      { x: -50, y: -40, z: 16 },
      { x: 60, y: 20, z: 18 },
      { x: 150, y: 90, z: 26 },
    ],
    dryCheckOnly: false,
    resume: true,
    encodeMp4: true,
  };
}

export function createDefaultGisBlenderModelingConfig(
  anchor: GisGeoAnchor = DEFAULT_GIS_GEO_ANCHOR,
  siteName = '数字孪生园区',
): GisBlenderModelingConfig {
  return {
    siteName: cleanText(siteName, '数字孪生园区', 64),
    slug: 'gis_site',
    anchor: normalizeGisGeoAnchor(anchor),
    radiusMeters: 400,
    osmPaddingMeters: 150,
    sourceMode: 'hybrid',
    imageryProvider: 'esri-imagery',
    imageryZoom: 19,
    lightingMode: 'day',
    renderPreset: 'glb-and-ortho',
    includeTopOrthoLabels: true,
    generateTrees: true,
    treeDensity: 1.0,
    waterDepthMeters: 1.1,
    defaultBuildingHeightMeters: 10,
    excludeBoxes: [],
    heroBuildings: [],
    signs: [],
    autoImportToEnvironment: true,
    enableOvertureMaps: false,
    enableSrtmElevationCheck: true,
    overtureGeoJsonInputs: [],
    sceneVectorInputs: [],
  };
}

export function normalizeGisBlenderExcludeBoxes(raw: unknown): GisBlenderExcludeBox[] {
  if (!Array.isArray(raw)) return [];
  const result: GisBlenderExcludeBox[] = [];
  for (let i = 0; i < raw.length && result.length < GIS_BLENDER_MAX_EXCLUDE_BOXES; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const xA = Number(rec.x0);
    const yA = Number(rec.y0);
    const xB = Number(rec.x1);
    const yB = Number(rec.y1);
    if (![xA, yA, xB, yB].every(Number.isFinite)) continue;
    const x0 = clamp(Math.min(xA, xB), -10_000, 10_000, 0);
    const x1 = clamp(Math.max(xA, xB), -10_000, 10_000, 0);
    const y0 = clamp(Math.min(yA, yB), -10_000, 10_000, 0);
    const y1 = clamp(Math.max(yA, yB), -10_000, 10_000, 0);
    if (x1 - x0 < 0.5 || y1 - y0 < 0.5) continue;
    result.push({
      id: cleanText(rec.id, `ex-${i + 1}`, 48),
      ...(typeof rec.label === 'string' && rec.label.trim()
        ? { label: cleanText(rec.label, '', 64) }
        : {}),
      x0,
      y0,
      x1,
      y1,
    });
  }
  return result;
}

export function normalizeGisBlenderHeroBuildings(raw: unknown): GisBlenderHeroBuildingSpec[] {
  if (!Array.isArray(raw)) return [];
  const result: GisBlenderHeroBuildingSpec[] = [];
  for (let i = 0; i < raw.length && result.length < GIS_BLENDER_MAX_HERO_BUILDINGS; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const roofKind: GisBlenderHeroRoofKind =
      rec.roofKind === 'gable' || rec.roofKind === 'hip' ? rec.roofKind : 'flat';
    const facadeKind: GisBlenderHeroFacadeKind =
      rec.facadeKind === 'glass-office' || rec.facadeKind === 'residential'
        ? rec.facadeKind
        : 'industrial';
    const signSide: GisBlenderSignSide =
      rec.signSide === 'north' || rec.signSide === 'east' || rec.signSide === 'west'
        ? rec.signSide
        : 'south';
    const eaveHeightMeters = clamp(Number(rec.eaveHeightMeters), 2.5, 350, 12);
    const defaultRidge = roofKind === 'flat' ? eaveHeightMeters : eaveHeightMeters + 2.8;
    const ridgeHeightMeters =
      roofKind === 'flat'
        ? eaveHeightMeters
        : clamp(Number(rec.ridgeHeightMeters), eaveHeightMeters + 0.5, eaveHeightMeters + 35, defaultRidge);
    const signText =
      typeof rec.signText === 'string' && rec.signText.trim()
        ? cleanText(rec.signText, '', 48)
        : undefined;
    result.push({
      id: cleanText(rec.id, `hero-${i + 1}`, 48),
      name: cleanText(rec.name, `核心建筑 ${i + 1}`, 64),
      cx: clamp(Number(rec.cx), -10_000, 10_000, 0),
      cy: clamp(Number(rec.cy), -10_000, 10_000, 0),
      lengthMeters: clamp(Number(rec.lengthMeters), 4, 600, 60),
      widthMeters: clamp(Number(rec.widthMeters), 4, 400, 32),
      yawDegrees: clamp(Number(rec.yawDegrees), -180, 180, 0),
      eaveHeightMeters,
      ridgeHeightMeters,
      roofKind,
      hasSolarArrays: Boolean(rec.hasSolarArrays),
      facadeKind,
      ...(signText ? { signText, signSide } : {}),
    });
  }
  return result;
}

export function normalizeGisBlenderSigns(raw: unknown): GisBlenderSignSpec[] {
  if (!Array.isArray(raw)) return [];
  const result: GisBlenderSignSpec[] = [];
  for (let i = 0; i < raw.length && result.length < GIS_BLENDER_MAX_SIGNS; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const text = cleanText(rec.text, '', 48);
    if (!text) continue;
    const colorHex =
      typeof rec.colorHex === 'string' && HEX_COLOR_RE.test(rec.colorHex.trim())
        ? rec.colorHex.trim()
        : '#f8fafc';
    result.push({
      id: cleanText(rec.id, `sign-${i + 1}`, 48),
      text,
      x: clamp(Number(rec.x), -10_000, 10_000, 0),
      y: clamp(Number(rec.y), -10_000, 10_000, 0),
      z: clamp(Number(rec.z), 0.5, 400, 10),
      yawDegrees: clamp(Number(rec.yawDegrees), -180, 180, 0),
      sizeMeters: clamp(Number(rec.sizeMeters), 0.4, 24, 2.4),
      extrudeMeters: clamp(Number(rec.extrudeMeters), 0.04, 2.0, 0.18),
      colorHex,
    });
  }
  return result;
}

export function normalizeGisBlenderDroneVideoConfig(raw: unknown): GisBlenderDroneVideoConfig {
  const defaults = createDefaultGisBlenderDroneVideoConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const rec = raw as Record<string, unknown>;
  const mode: GisBlenderDroneVideoMode =
    rec.mode === 'orbit-360' || rec.mode === 'fpv-flythrough' || rec.mode === 'none'
      ? rec.mode
      : defaults.mode;
  const rawWaypoints = Array.isArray(rec.fpvWaypoints) ? rec.fpvWaypoints : defaults.fpvWaypoints;
  const fpvWaypoints: GisBlenderFpvWaypoint[] = [];
  for (let i = 0; i < rawWaypoints.length && fpvWaypoints.length < GIS_BLENDER_MAX_FPV_WAYPOINTS; i += 1) {
    const wp = rawWaypoints[i];
    if (!wp || typeof wp !== 'object') continue;
    const wrec = wp as Record<string, unknown>;
    const x = Number(wrec.x);
    const y = Number(wrec.y);
    const z = Number(wrec.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const item: GisBlenderFpvWaypoint = {
      x: clamp(x, -10_000, 10_000, 0),
      y: clamp(y, -10_000, 10_000, 0),
      z: clamp(z, 2, 1500, 18),
    };
    if (Number.isFinite(Number(wrec.lookAtX))) item.lookAtX = clamp(Number(wrec.lookAtX), -10_000, 10_000, 0);
    if (Number.isFinite(Number(wrec.lookAtY))) item.lookAtY = clamp(Number(wrec.lookAtY), -10_000, 10_000, 0);
    if (Number.isFinite(Number(wrec.lookAtZ))) item.lookAtZ = clamp(Number(wrec.lookAtZ), 0, 1500, 10);
    fpvWaypoints.push(item);
  }
  return {
    mode,
    night: Boolean(rec.night),
    frameCount: Math.round(clamp(Number(rec.frameCount), 16, 1200, defaults.frameCount)),
    fps: Math.round(clamp(Number(rec.fps), 12, 60, defaults.fps)),
    width: Math.round(clamp(Number(rec.width), 320, 3840, defaults.width)),
    height: Math.round(clamp(Number(rec.height), 240, 2160, defaults.height)),
    samples: Math.round(clamp(Number(rec.samples), 8, 128, defaults.samples)),
    orbitRadiusMeters: clamp(Number(rec.orbitRadiusMeters), 30, 3000, defaults.orbitRadiusMeters),
    orbitRadiusDeltaMeters: clamp(
      Number(rec.orbitRadiusDeltaMeters),
      0,
      800,
      defaults.orbitRadiusDeltaMeters,
    ),
    orbitHeightMeters: clamp(Number(rec.orbitHeightMeters), 10, 1200, defaults.orbitHeightMeters),
    orbitHeightDeltaMeters: clamp(
      Number(rec.orbitHeightDeltaMeters),
      0,
      400,
      defaults.orbitHeightDeltaMeters,
    ),
    targetX: clamp(Number(rec.targetX), -10_000, 10_000, defaults.targetX),
    targetY: clamp(Number(rec.targetY), -10_000, 10_000, defaults.targetY),
    targetZ: clamp(Number(rec.targetZ), 0, 400, defaults.targetZ),
    fpvWaypoints: fpvWaypoints.length >= 2 ? fpvWaypoints : defaults.fpvWaypoints,
    dryCheckOnly: Boolean(rec.dryCheckOnly),
    resume: rec.resume !== false,
    encodeMp4: rec.encodeMp4 !== false,
  };
}

export function normalizeGisBlenderModelingConfig(raw: unknown): GisBlenderModelingConfig {
  const defaults = createDefaultGisBlenderModelingConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const rec = raw as Record<string, unknown>;

  const sourceMode: GisBlenderModelingSourceMode =
    rec.sourceMode === 'scene-vectors'
    || rec.sourceMode === 'osm-overpass'
    || rec.sourceMode === 'hybrid'
      ? rec.sourceMode
      : defaults.sourceMode;

  const imageryProvider: GisBlenderImageryProvider =
    rec.imageryProvider === 'none'
    || rec.imageryProvider === 'scene-basemap'
    || rec.imageryProvider === 'google-satellite'
    || rec.imageryProvider === 'esri-imagery'
    || rec.imageryProvider === 'amap-satellite'
    || rec.imageryProvider === 'amap-vector'
      ? rec.imageryProvider
      : defaults.imageryProvider;

  const lightingMode: GisBlenderLightingMode =
    rec.lightingMode === 'day' || rec.lightingMode === 'night' || rec.lightingMode === 'both'
      ? rec.lightingMode
      : defaults.lightingMode;

  const renderPreset: GisBlenderRenderPreset =
    rec.renderPreset === 'glb-only'
    || rec.renderPreset === 'glb-and-ortho'
    || rec.renderPreset === 'full-portfolio'
      ? rec.renderPreset
      : defaults.renderPreset;

  const sceneBasemapUrlTemplate =
    typeof rec.sceneBasemapUrlTemplate === 'string'
    && isSafeGisUrl(rec.sceneBasemapUrlTemplate, { allowEditorAsset: false, allowEmpty: false })
      ? rec.sceneBasemapUrlTemplate.trim()
      : undefined;

  const sceneBasemapLocalRootUrl =
    typeof rec.sceneBasemapLocalRootUrl === 'string'
    && isSafeGisUrl(rec.sceneBasemapLocalRootUrl, { allowEditorAsset: true, allowEmpty: false })
      ? rec.sceneBasemapLocalRootUrl.trim()
      : undefined;

  const sceneBasemapTileExtension =
    rec.sceneBasemapTileExtension === 'jpg' || rec.sceneBasemapTileExtension === 'webp'
      ? rec.sceneBasemapTileExtension
      : 'png';

  const normalizeVectorInputs = (rawList: unknown, prefix: string): GisBlenderSceneVectorInput[] => {
    const out: GisBlenderSceneVectorInput[] = [];
    if (!Array.isArray(rawList)) return out;
    for (let i = 0; i < rawList.length && out.length < 32; i += 1) {
      const item = rawList[i];
      if (!item || typeof item !== 'object') continue;
      const vrec = item as Record<string, unknown>;
      if (typeof vrec.geoJsonText !== 'string' || !vrec.geoJsonText.trim()) continue;
      if (vrec.geoJsonText.length > 16 * 1024 * 1024) continue;
      out.push({
        id: cleanText(vrec.id, `${prefix}-${i + 1}`, 64),
        name: cleanText(vrec.name, `图层 ${i + 1}`, 80),
        crs: vrec.crs === 'GCJ02' ? 'GCJ02' : 'WGS84',
        geoJsonText: vrec.geoJsonText,
        ...(Number.isFinite(Number(vrec.defaultHeightMeters))
          ? { defaultHeightMeters: clamp(Number(vrec.defaultHeightMeters), 1, 500, 10) }
          : {}),
        ...(typeof vrec.heightProperty === 'string' && vrec.heightProperty.trim()
          ? { heightProperty: cleanText(vrec.heightProperty, 'height', 48) }
          : {}),
        ...(vrec.polygonMode === 'flat'
        || vrec.polygonMode === 'extrude'
        || vrec.polygonMode === 'light-wall-fence'
          ? { polygonMode: vrec.polygonMode }
          : {}),
      });
    }
    return out;
  };
  const sceneVectorInputs = normalizeVectorInputs(rec.sceneVectorInputs, 'vec');
  const overtureGeoJsonInputs = normalizeVectorInputs(rec.overtureGeoJsonInputs, 'ovt');

  return {
    siteName: cleanText(rec.siteName, defaults.siteName, 64),
    slug: sanitizeGisModelingSlug(rec.slug, defaults.slug),
    anchor: normalizeGisGeoAnchor(rec.anchor),
    radiusMeters: clamp(
      Number(rec.radiusMeters),
      GIS_BLENDER_RADIUS_MIN,
      GIS_BLENDER_RADIUS_MAX,
      defaults.radiusMeters,
    ),
    osmPaddingMeters: clamp(Number(rec.osmPaddingMeters), 0, 600, defaults.osmPaddingMeters),
    sourceMode,
    imageryProvider,
    imageryZoom: Math.round(clamp(Number(rec.imageryZoom), 17, 20, defaults.imageryZoom)),
    ...(sceneBasemapUrlTemplate ? { sceneBasemapUrlTemplate } : {}),
    ...(rec.sceneBasemapCrs === 'GCJ02' || rec.sceneBasemapCrs === 'WGS84'
      ? { sceneBasemapCrs: rec.sceneBasemapCrs }
      : {}),
    ...(sceneBasemapLocalRootUrl ? { sceneBasemapLocalRootUrl } : {}),
    sceneBasemapTileExtension,
    lightingMode,
    renderPreset,
    includeTopOrthoLabels: rec.includeTopOrthoLabels !== false,
    generateTrees: rec.generateTrees !== false,
    treeDensity: clamp(Number(rec.treeDensity), 0.2, 2.5, defaults.treeDensity),
    waterDepthMeters: clamp(Number(rec.waterDepthMeters), 0.4, 2.5, defaults.waterDepthMeters),
    defaultBuildingHeightMeters: clamp(
      Number(rec.defaultBuildingHeightMeters),
      2.5,
      300,
      defaults.defaultBuildingHeightMeters,
    ),
    excludeBoxes: normalizeGisBlenderExcludeBoxes(rec.excludeBoxes),
    heroBuildings: normalizeGisBlenderHeroBuildings(rec.heroBuildings),
    signs: normalizeGisBlenderSigns(rec.signs),
    autoImportToEnvironment: rec.autoImportToEnvironment !== false,
    enableOvertureMaps: Boolean(rec.enableOvertureMaps),
    enableSrtmElevationCheck: rec.enableSrtmElevationCheck !== false,
    overtureGeoJsonInputs,
    sceneVectorInputs,
  };
}
