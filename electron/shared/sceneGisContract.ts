/**
 * 场景 GIS 融合配置契约（跨 Electron 主进程、编辑器模型、运行时与 SOURCE/DIST 发布导出共用）。
 *
 * 兼容性硬约束：
 * - 旧场景未配置 `sceneSettings.gis` 时保持 `undefined`，不写入 `.scene.json`；
 * - 所有 URL 严格清洗，拒绝 `javascript:` / `vbscript:` / `data:` / `file:` / 控制字符与路径穿越；
 * - 轻量本地 GeoJSON 文件大小上限 16 MiB，随 SOURCE/DIST 打包并重写为受控虚拟路径。
 */

export type GisCoordinateSystem = 'WGS84' | 'GCJ02';

export type GisGeoAnchor = {
  /** 经度 -180..180 */
  longitude: number;
  /** 纬度 -85.05112878..85.05112878 */
  latitude: number;
  /** 海拔高度（米）-500..9000 */
  altitudeMeters: number;
  /** 场景 +Z 相对正北顺时针偏角（度）-180..180 */
  northYawDegrees: number;
  crs: GisCoordinateSystem;
};

export type GisBasemapProviderKind =
  | 'online-xyz'
  | 'offline-local-xyz'
  | 'platform-relative-xyz';

export type GisTileExtension = 'png' | 'jpg' | 'webp';

export type GisBasemapFilterPreset = 'original' | 'dark-tech' | 'tech-blue' | 'grayscale';

export type GisCutoutPoint2D = {
  x: number;
  z: number;
};

export type GisBasemapConfig = {
  visible: boolean;
  providerKind: GisBasemapProviderKind;
  presetId?: string;
  urlTemplate: string;
  /** 仅 offline-local-xyz 使用受控 editor-asset:// 根目录。 */
  localRootUrl?: string;
  /** 当桌面端使用本地离线目录预览时，可选配置发布到 Web Viewer/内网时的托管 XYZ URL 模板。 */
  publishedUrlTemplate?: string;
  tileExtension?: GisTileExtension;
  crs: GisCoordinateSystem;
  minZoom: number;
  maxZoom: number;
  tileSize: 256 | 512;
  /** 默认 -0.05m，防止与室内地坪 Z-fighting。 */
  elevationOffsetMeters: number;
  opacity: number;
  /** 覆盖半径（米），默认 5000m。 */
  radiusMeters: number;
  /** 边缘径向渐隐比例 0..0.6，默认 0.25。 */
  fadeEdgeRatio: number;
  /** 可选工业底图色调/滤镜预设；缺省视为 'original'（不写入旧场景 JSON）。 */
  filterPreset?: GisBasemapFilterPreset;
  /** 可选底图亮度倍率 0.2..2.0；缺省视为 1（不写入旧场景 JSON）。 */
  brightness?: number;
  /** 可选底图对比度倍率 0.2..2.0；缺省视为 1（不写入旧场景 JSON）。 */
  contrast?: number;
  /** 厂房地基挖洞区域（米制局部 XZ 多边形）。 */
  cutoutPolygons?: GisCutoutPoint2D[][];
};

export type GisFlattenPolygon = {
  points: GisCutoutPoint2D[];
  targetElevationMeters: number;
};

export type GisTilesetLayerConfig = {
  id: string;
  name: string;
  visible: boolean;
  sourceKind: 'url' | 'local-file';
  url: string;
  /** 本地 tileset.json 预览时，可选配置发布态可访问的公网/内网 tileset.json URL。 */
  publishedUrl?: string;
  sourceUpAxis: 'z-up' | 'y-up';
  geoAlignMode: 'auto-anchor' | 'local-origin';
  offsetMeters: { x: number; y: number; z: number };
  yawDegrees: number;
  scale: number;
  maxScreenSpaceError: number;
  maxCacheMiB: number;
  /** 可选 3D Tiles 图层不透明度 0.05..1；缺省视为 1（不写入旧场景 JSON）。 */
  opacity?: number;
  flattenPolygons?: GisFlattenPolygon[];
};

export type GisVectorPolygonMode = 'flat' | 'extrude' | 'light-wall-fence';

export type GisVectorLayerStyle = {
  pointColor: string;
  pointSizeMeters: number;
  showPointLabel: boolean;
  labelProperty?: string;
  lineColor: string;
  lineWidthMeters: number;
  lineElevationMeters: number;
  polygonMode: GisVectorPolygonMode;
  polygonColor: string;
  polygonOpacity: number;
  extrudeHeightProperty?: string;
  defaultExtrudeHeightMeters: number;
};

export type GisVectorLayerConfig = {
  id: string;
  name: string;
  visible: boolean;
  sourceKind: 'url' | 'local-file' | 'inline';
  sourceUrl?: string;
  inlineGeoJson?: string;
  crs: GisCoordinateSystem;
  elevationOffsetMeters: number;
  /** 可选是否允许在视口中点击查询只读 properties 属性；缺省 false（不写入旧场景 JSON）。 */
  pickable?: boolean;
  style: GisVectorLayerStyle;
};

export type SceneGisConfig = {
  version: 1;
  enabled: boolean;
  anchor: GisGeoAnchor;
  basemap: GisBasemapConfig;
  tilesetLayers: GisTilesetLayerConfig[];
  vectorLayers: GisVectorLayerConfig[];
};

export const GIS_GEOJSON_MAX_BYTES = 16 * 1024 * 1024;
export const GIS_MAX_TILESET_LAYERS = 16;
export const GIS_MAX_VECTOR_LAYERS = 32;
export const GIS_MAX_CUTOUT_POLYGONS = 16;
export const GIS_MAX_FLATTEN_POLYGONS = 16;
export const GIS_MAX_POLYGON_VERTICES = 256;
export const GIS_INLINE_GEOJSON_MAX_CHARS = 2 * 1024 * 1024;

export const DEFAULT_GIS_GEO_ANCHOR: Readonly<GisGeoAnchor> = Object.freeze({
  longitude: 121.4737,
  latitude: 31.2304,
  altitudeMeters: 0,
  northYawDegrees: 0,
  crs: 'WGS84',
});

export const DEFAULT_GIS_BASEMAP_CONFIG: Readonly<GisBasemapConfig> = Object.freeze({
  visible: true,
  providerKind: 'online-xyz',
  presetId: 'osm-dark',
  urlTemplate: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
  tileExtension: 'png',
  crs: 'WGS84',
  minZoom: 10,
  maxZoom: 19,
  tileSize: 256,
  elevationOffsetMeters: -0.05,
  opacity: 0.92,
  radiusMeters: 5000,
  fadeEdgeRatio: 0.25,
});

export const DEFAULT_GIS_VECTOR_LAYER_STYLE: Readonly<GisVectorLayerStyle> = Object.freeze({
  pointColor: '#38bdf8',
  pointSizeMeters: 2.5,
  showPointLabel: true,
  labelProperty: 'name',
  lineColor: '#22d3ee',
  lineWidthMeters: 1.5,
  lineElevationMeters: 0.15,
  polygonMode: 'extrude',
  polygonColor: '#3b82f6',
  polygonOpacity: 0.65,
  extrudeHeightProperty: 'height',
  defaultExtrudeHeightMeters: 12,
});

export const DEFAULT_SCENE_GIS_CONFIG: Readonly<SceneGisConfig> = Object.freeze({
  version: 1,
  enabled: false,
  anchor: DEFAULT_GIS_GEO_ANCHOR,
  basemap: DEFAULT_GIS_BASEMAP_CONFIG,
  tilesetLayers: [],
  vectorLayers: [],
});

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const LOCAL_EDITOR_ASSET_PREFIX = 'editor-asset://local/';
const SAFE_HTTP_PREFIX = /^https?:\/\//i;
const FORBIDDEN_PROTOCOL_PATTERN = /^(?:javascript|vbscript|data|file|blob):/i;
const MAX_URL_LENGTH = 2048;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasPathTraversalSegments(rawPath: string): boolean {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0];
  const segments = withoutQuery.split(/[\\/]/);
  for (const segment of segments) {
    if (segment === '..') return true;
    let decoded = segment;
    for (let pass = 0; pass < 3; pass += 1) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded && pass > 0) break;
        decoded = next;
      } catch {
        return true;
      }
      if (
        decoded === '..'
        || decoded.includes('/..')
        || decoded.includes('\\..')
        || decoded.startsWith('../')
        || decoded.startsWith('..\\')
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 校验 GIS 资源 URL 或模板字符串安全性：
 * - 允许 `http://` / `https://`；
 * - 允许同源相对路径（`/path/...` 或 `./path/...`，禁止 `//` 协议相对与 `..` 穿越）；
 * - 允许受控 `editor-asset://local/...`（仅在 allowEditorAsset=true 时）；
 * - 严格拒绝 `javascript:`、`data:`、`file:`、控制字符及越界长度。
 */
export function isSafeGisUrl(
  value: unknown,
  options: { allowEditorAsset?: boolean; allowEmpty?: boolean } = {},
): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return Boolean(options.allowEmpty);
  if (trimmed.length > MAX_URL_LENGTH || hasAsciiControlChars(trimmed)) return false;
  if (FORBIDDEN_PROTOCOL_PATTERN.test(trimmed)) return false;

  if (trimmed.startsWith(LOCAL_EDITOR_ASSET_PREFIX)) {
    if (!options.allowEditorAsset) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'editor-asset:' || parsed.hostname !== 'local' || parsed.pathname.length <= 1) {
        return false;
      }
      if (hasPathTraversalSegments(parsed.pathname)) return false;
      const decodedPath = decodeURIComponent(parsed.pathname.slice(1));
      if (!decodedPath || hasAsciiControlChars(decodedPath) || hasPathTraversalSegments(decodedPath)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  if (SAFE_HTTP_PREFIX.test(trimmed)) {
    // 先检查原始未折叠路径，防止 WHATWG URL 解析器把 /../ 或 /%2e%2e/ 折叠后绕过检查
    const rawAfterScheme = trimmed.replace(SAFE_HTTP_PREFIX, '');
    const slashIdx = rawAfterScheme.indexOf('/');
    if (slashIdx >= 0 && hasPathTraversalSegments(rawAfterScheme.slice(slashIdx))) {
      return false;
    }
    // 模板中可能带有 {z}/{x}/{y}/{-y}/{s}，替换为占位数字后做 URL 语法校验
    const sample = trimmed.replace(/\{[-a-z0-9_]+\}/gi, '0');
    try {
      const parsed = new URL(sample);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (hasPathTraversalSegments(parsed.pathname)) return false;
      return Boolean(parsed.hostname);
    } catch {
      return false;
    }
  }

  // 允许同源相对路径：/xxx 或 ./xxx，拒绝 //xxx、反斜杠与路径穿越
  if ((trimmed.startsWith('/') && !trimmed.startsWith('//')) || trimmed.startsWith('./')) {
    if (trimmed.includes('\\') || /\s/.test(trimmed)) return false;
    return !hasPathTraversalSegments(trimmed);
  }

  return false;
}

export function sanitizeGisUrl(
  value: unknown,
  fallback = '',
  options: { allowEditorAsset?: boolean } = {},
): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return isSafeGisUrl(trimmed, options) ? trimmed : fallback;
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function sanitizeCrs(value: unknown, fallback: GisCoordinateSystem): GisCoordinateSystem {
  return value === 'WGS84' || value === 'GCJ02' ? value : fallback;
}

function sanitizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function sanitizeBoundedString(value: unknown, maxLen: number, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed || fallback;
}

function sanitizePolygon2D(raw: unknown): GisCutoutPoint2D[] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const points: GisCutoutPoint2D[] = [];
  for (const item of raw.slice(0, GIS_MAX_POLYGON_VERTICES)) {
    if (!isPlainRecord(item)) return null;
    const x = item.x;
    const z = item.z;
    if (
      typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 100_000
      || typeof z !== 'number' || !Number.isFinite(z) || Math.abs(z) > 100_000
    ) {
      return null;
    }
    points.push({ x, z });
  }
  return points.length >= 3 ? points : null;
}

function sanitizeCutoutPolygons(raw: unknown): GisCutoutPoint2D[][] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const polygons: GisCutoutPoint2D[][] = [];
  for (const poly of raw.slice(0, GIS_MAX_CUTOUT_POLYGONS)) {
    const clean = sanitizePolygon2D(poly);
    if (clean) polygons.push(clean);
  }
  return polygons.length > 0 ? polygons : undefined;
}

function sanitizeFlattenPolygons(raw: unknown): GisFlattenPolygon[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const result: GisFlattenPolygon[] = [];
  for (const entry of raw.slice(0, GIS_MAX_FLATTEN_POLYGONS)) {
    if (!isPlainRecord(entry)) continue;
    const points = sanitizePolygon2D(entry.points);
    if (!points) continue;
    result.push({
      points,
      targetElevationMeters: clampFinite(entry.targetElevationMeters, -500, 9000, 0),
    });
  }
  return result.length > 0 ? result : undefined;
}

export function normalizeGisGeoAnchor(raw: unknown): GisGeoAnchor {
  const obj = isPlainRecord(raw) ? raw : {};
  const d = DEFAULT_GIS_GEO_ANCHOR;
  return {
    longitude: clampFinite(obj.longitude, -180, 180, d.longitude),
    latitude: clampFinite(obj.latitude, -85.05112878, 85.05112878, d.latitude),
    altitudeMeters: clampFinite(obj.altitudeMeters, -500, 9000, d.altitudeMeters),
    northYawDegrees: clampFinite(obj.northYawDegrees, -180, 180, d.northYawDegrees),
    crs: sanitizeCrs(obj.crs, d.crs),
  };
}

export function normalizeGisBasemapConfig(raw: unknown): GisBasemapConfig {
  const obj = isPlainRecord(raw) ? raw : {};
  const d = DEFAULT_GIS_BASEMAP_CONFIG;
  const providerKind: GisBasemapProviderKind =
    obj.providerKind === 'online-xyz'
    || obj.providerKind === 'offline-local-xyz'
    || obj.providerKind === 'platform-relative-xyz'
      ? obj.providerKind
      : d.providerKind;

  const minZoom = Math.round(clampFinite(obj.minZoom, 0, 20, d.minZoom));
  const maxZoom = Math.max(minZoom, Math.round(clampFinite(obj.maxZoom, 0, 20, d.maxZoom)));
  const tileSize: 256 | 512 = obj.tileSize === 512 ? 512 : 256;
  const tileExtension: GisTileExtension =
    obj.tileExtension === 'jpg' || obj.tileExtension === 'webp' ? obj.tileExtension : 'png';

  const rawTemplate = typeof obj.urlTemplate === 'string' ? obj.urlTemplate.trim() : undefined;
  const urlTemplate = rawTemplate === undefined
    ? d.urlTemplate
    : rawTemplate === ''
      ? ''
      : sanitizeGisUrl(rawTemplate, '', { allowEditorAsset: providerKind === 'offline-local-xyz' });

  const localRootUrl = typeof obj.localRootUrl === 'string'
    ? sanitizeGisUrl(obj.localRootUrl, '', { allowEditorAsset: true })
    : '';
  const publishedUrlTemplate = typeof obj.publishedUrlTemplate === 'string'
    ? sanitizeGisUrl(obj.publishedUrlTemplate, '', { allowEditorAsset: false })
    : '';
  const presetId = typeof obj.presetId === 'string' && obj.presetId.trim()
    ? obj.presetId.trim().slice(0, 64)
    : undefined;
  const filterPreset: GisBasemapFilterPreset | undefined =
    obj.filterPreset === 'dark-tech'
    || obj.filterPreset === 'tech-blue'
    || obj.filterPreset === 'grayscale'
      ? obj.filterPreset
      : undefined;
  const rawBrightness = typeof obj.brightness === 'number' && Number.isFinite(obj.brightness)
    ? clampFinite(obj.brightness, 0.2, 2.0, 1)
    : undefined;
  const brightness = rawBrightness !== undefined && Math.abs(rawBrightness - 1) > 1e-4
    ? rawBrightness
    : undefined;
  const rawContrast = typeof obj.contrast === 'number' && Number.isFinite(obj.contrast)
    ? clampFinite(obj.contrast, 0.2, 2.0, 1)
    : undefined;
  const contrast = rawContrast !== undefined && Math.abs(rawContrast - 1) > 1e-4
    ? rawContrast
    : undefined;
  const cutoutPolygons = sanitizeCutoutPolygons(obj.cutoutPolygons);

  return {
    visible: typeof obj.visible === 'boolean' ? obj.visible : d.visible,
    providerKind,
    ...(presetId ? { presetId } : {}),
    urlTemplate,
    ...(localRootUrl ? { localRootUrl } : {}),
    ...(publishedUrlTemplate ? { publishedUrlTemplate } : {}),
    tileExtension,
    crs: sanitizeCrs(obj.crs, d.crs),
    minZoom,
    maxZoom,
    tileSize,
    elevationOffsetMeters: clampFinite(obj.elevationOffsetMeters, -500, 500, d.elevationOffsetMeters),
    opacity: clampFinite(obj.opacity, 0, 1, d.opacity),
    radiusMeters: clampFinite(obj.radiusMeters, 200, 50_000, d.radiusMeters),
    fadeEdgeRatio: clampFinite(obj.fadeEdgeRatio, 0, 0.6, d.fadeEdgeRatio),
    ...(filterPreset ? { filterPreset } : {}),
    ...(brightness !== undefined ? { brightness } : {}),
    ...(contrast !== undefined ? { contrast } : {}),
    ...(cutoutPolygons ? { cutoutPolygons } : {}),
  };
}

export function normalizeGisTilesetLayer(raw: unknown, index = 0): GisTilesetLayerConfig | null {
  if (!isPlainRecord(raw)) return null;
  const sourceKind: 'url' | 'local-file' = raw.sourceKind === 'local-file' ? 'local-file' : 'url';
  const url = sanitizeGisUrl(raw.url, '', { allowEditorAsset: sourceKind === 'local-file' });
  const publishedUrl = typeof raw.publishedUrl === 'string'
    ? sanitizeGisUrl(raw.publishedUrl, '', { allowEditorAsset: false })
    : '';
  const rawOffset = isPlainRecord(raw.offsetMeters) ? raw.offsetMeters : {};
  const rawOpacity = typeof raw.opacity === 'number' && Number.isFinite(raw.opacity)
    ? clampFinite(raw.opacity, 0.05, 1, 1)
    : undefined;
  const opacity = rawOpacity !== undefined && rawOpacity < 0.9999 ? rawOpacity : undefined;
  const flattenPolygons = sanitizeFlattenPolygons(raw.flattenPolygons);

  return {
    id: sanitizeBoundedString(raw.id, 64, `tileset-${index + 1}`),
    name: sanitizeBoundedString(raw.name, 128, `倾斜摄影图层 ${index + 1}`),
    visible: typeof raw.visible === 'boolean' ? raw.visible : true,
    sourceKind,
    url,
    ...(publishedUrl ? { publishedUrl } : {}),
    sourceUpAxis: raw.sourceUpAxis === 'y-up' ? 'y-up' : 'z-up',
    geoAlignMode: raw.geoAlignMode === 'local-origin' ? 'local-origin' : 'auto-anchor',
    offsetMeters: {
      x: clampFinite(rawOffset.x, -100_000, 100_000, 0),
      y: clampFinite(rawOffset.y, -10_000, 10_000, 0),
      z: clampFinite(rawOffset.z, -100_000, 100_000, 0),
    },
    yawDegrees: clampFinite(raw.yawDegrees, -180, 180, 0),
    scale: clampFinite(raw.scale, 0.001, 1000, 1),
    maxScreenSpaceError: clampFinite(raw.maxScreenSpaceError, 1, 256, 16),
    maxCacheMiB: Math.round(clampFinite(raw.maxCacheMiB, 32, 2048, 256)),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(flattenPolygons ? { flattenPolygons } : {}),
  };
}

export function normalizeGisVectorLayerStyle(raw: unknown): GisVectorLayerStyle {
  const obj = isPlainRecord(raw) ? raw : {};
  const d = DEFAULT_GIS_VECTOR_LAYER_STYLE;
  const polygonMode: GisVectorPolygonMode =
    obj.polygonMode === 'flat' || obj.polygonMode === 'extrude' || obj.polygonMode === 'light-wall-fence'
      ? obj.polygonMode
      : d.polygonMode;
  const labelProperty = typeof obj.labelProperty === 'string' && obj.labelProperty.trim()
    ? obj.labelProperty.trim().slice(0, 64)
    : undefined;
  const extrudeHeightProperty = typeof obj.extrudeHeightProperty === 'string' && obj.extrudeHeightProperty.trim()
    ? obj.extrudeHeightProperty.trim().slice(0, 64)
    : undefined;

  return {
    pointColor: sanitizeHexColor(obj.pointColor, d.pointColor),
    pointSizeMeters: clampFinite(obj.pointSizeMeters, 0.2, 200, d.pointSizeMeters),
    showPointLabel: typeof obj.showPointLabel === 'boolean' ? obj.showPointLabel : d.showPointLabel,
    ...(labelProperty ? { labelProperty } : {}),
    lineColor: sanitizeHexColor(obj.lineColor, d.lineColor),
    lineWidthMeters: clampFinite(obj.lineWidthMeters, 0.1, 100, d.lineWidthMeters),
    lineElevationMeters: clampFinite(obj.lineElevationMeters, -100, 500, d.lineElevationMeters),
    polygonMode,
    polygonColor: sanitizeHexColor(obj.polygonColor, d.polygonColor),
    polygonOpacity: clampFinite(obj.polygonOpacity, 0.05, 1, d.polygonOpacity),
    ...(extrudeHeightProperty ? { extrudeHeightProperty } : {}),
    defaultExtrudeHeightMeters: clampFinite(obj.defaultExtrudeHeightMeters, 0.5, 1000, d.defaultExtrudeHeightMeters),
  };
}

export function normalizeGisVectorLayer(raw: unknown, index = 0): GisVectorLayerConfig | null {
  if (!isPlainRecord(raw)) return null;
  const sourceKind: 'url' | 'local-file' | 'inline' =
    raw.sourceKind === 'local-file' || raw.sourceKind === 'inline' ? raw.sourceKind : 'url';
  const sourceUrl = typeof raw.sourceUrl === 'string'
    ? sanitizeGisUrl(raw.sourceUrl, '', { allowEditorAsset: sourceKind === 'local-file' })
    : '';
  const inlineGeoJson = typeof raw.inlineGeoJson === 'string' && raw.inlineGeoJson.length <= GIS_INLINE_GEOJSON_MAX_CHARS
    ? raw.inlineGeoJson
    : undefined;

  return {
    id: sanitizeBoundedString(raw.id, 64, `vector-${index + 1}`),
    name: sanitizeBoundedString(raw.name, 128, `矢量图层 ${index + 1}`),
    visible: typeof raw.visible === 'boolean' ? raw.visible : true,
    sourceKind,
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(inlineGeoJson !== undefined && sourceKind === 'inline' ? { inlineGeoJson } : {}),
    crs: sanitizeCrs(raw.crs, 'WGS84'),
    elevationOffsetMeters: clampFinite(raw.elevationOffsetMeters, -500, 500, 0),
    ...(raw.pickable === true ? { pickable: true } : {}),
    style: normalizeGisVectorLayerStyle(raw.style),
  };
}

/** 深拷贝 SceneGisConfig；输入为 undefined 时返回 undefined。 */
export function cloneSceneGisConfig(config?: SceneGisConfig): SceneGisConfig | undefined {
  if (!config) return undefined;
  return {
    version: 1,
    enabled: Boolean(config.enabled),
    anchor: { ...config.anchor },
    basemap: {
      ...config.basemap,
      ...(config.basemap.cutoutPolygons
        ? { cutoutPolygons: config.basemap.cutoutPolygons.map((poly) => poly.map((pt) => ({ ...pt }))) }
        : {}),
    },
    tilesetLayers: config.tilesetLayers.map((layer) => ({
      ...layer,
      offsetMeters: { ...layer.offsetMeters },
      ...(layer.flattenPolygons
        ? {
            flattenPolygons: layer.flattenPolygons.map((poly) => ({
              targetElevationMeters: poly.targetElevationMeters,
              points: poly.points.map((pt) => ({ ...pt })),
            })),
          }
        : {}),
    })),
    vectorLayers: config.vectorLayers.map((layer) => ({
      ...layer,
      style: { ...layer.style },
    })),
  };
}

/** 创建一份独立可编辑的默认 GIS 配置（默认 enabled=false）。 */
export function createDefaultSceneGisConfig(enabled = false): SceneGisConfig {
  const cloned = cloneSceneGisConfig(DEFAULT_SCENE_GIS_CONFIG)!;
  cloned.enabled = enabled;
  return cloned;
}

/**
 * 归一化并校验场景级 GIS 配置。
 * 缺省、null 或非法输入返回 undefined，保证旧场景不补写 `sceneSettings.gis`。
 */
export function normalizeSceneGisConfig(raw: unknown): SceneGisConfig | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (!isPlainRecord(raw)) return undefined;
  if (raw.version !== undefined && raw.version !== 1) return undefined;

  const hasSignal =
    raw.version === 1
    || typeof raw.enabled === 'boolean'
    || isPlainRecord(raw.anchor)
    || isPlainRecord(raw.basemap)
    || Array.isArray(raw.tilesetLayers)
    || Array.isArray(raw.vectorLayers);
  if (!hasSignal) return undefined;

  const tilesetLayers: GisTilesetLayerConfig[] = [];
  const seenTilesetIds = new Set<string>();
  if (Array.isArray(raw.tilesetLayers)) {
    for (const [idx, item] of raw.tilesetLayers.slice(0, GIS_MAX_TILESET_LAYERS).entries()) {
      const normalized = normalizeGisTilesetLayer(item, idx);
      if (!normalized) continue;
      let id = normalized.id;
      while (seenTilesetIds.has(id)) id = `${normalized.id}-${idx + 1}`;
      seenTilesetIds.add(id);
      tilesetLayers.push({ ...normalized, id });
    }
  }

  const vectorLayers: GisVectorLayerConfig[] = [];
  const seenVectorIds = new Set<string>();
  if (Array.isArray(raw.vectorLayers)) {
    for (const [idx, item] of raw.vectorLayers.slice(0, GIS_MAX_VECTOR_LAYERS).entries()) {
      const normalized = normalizeGisVectorLayer(item, idx);
      if (!normalized) continue;
      let id = normalized.id;
      while (seenVectorIds.has(id)) id = `${normalized.id}-${idx + 1}`;
      seenVectorIds.add(id);
      vectorLayers.push({ ...normalized, id });
    }
  }

  return {
    version: 1,
    enabled: raw.enabled === true,
    anchor: normalizeGisGeoAnchor(raw.anchor),
    basemap: normalizeGisBasemapConfig(raw.basemap),
    tilesetLayers,
    vectorLayers,
  };
}

/** 解析运行时或表单展示用配置；缺省时返回禁用态默认副本（不回写文档）。 */
export function resolveSceneGisConfig(config?: SceneGisConfig): SceneGisConfig {
  return normalizeSceneGisConfig(config) ?? createDefaultSceneGisConfig(false);
}

export type MutableGisReferences = {
  gis: Record<string, unknown>;
  basemap: Record<string, unknown> | null;
  tilesetLayers: Record<string, unknown>[];
  vectorLayers: Record<string, unknown>[];
};

/** 收集原始场景 JSON 中的可写 GIS 引用对象，供 SOURCE/DIST 发布导出和打开授权使用。 */
export function collectSceneGisReferences(sceneValue: unknown): MutableGisReferences | null {
  if (!isPlainRecord(sceneValue)) return null;
  const settings = isPlainRecord(sceneValue.sceneSettings) ? sceneValue.sceneSettings : null;
  const gis = settings && isPlainRecord(settings.gis) ? settings.gis : null;
  if (!gis) return null;

  const basemap = isPlainRecord(gis.basemap) ? gis.basemap : null;
  const tilesetLayers = Array.isArray(gis.tilesetLayers)
    ? gis.tilesetLayers.filter((item): item is Record<string, unknown> => isPlainRecord(item))
    : [];
  const vectorLayers = Array.isArray(gis.vectorLayers)
    ? gis.vectorLayers.filter((item): item is Record<string, unknown> => isPlainRecord(item))
    : [];

  return { gis, basemap, tilesetLayers, vectorLayers };
}
