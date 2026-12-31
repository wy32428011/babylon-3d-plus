import { Constants } from '@babylonjs/core/Engines/constants.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector4 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';
import {
  lngLatToTileXY,
  localMetersToGeo,
  resolveTileUrlTemplate,
  selectLodZoomForCamera,
  tileBoundsToLocalRectMeters,
  type LocalTileRectMeters,
} from '../../../../electron/shared/geoTransform.ts';
import type {
  GisBasemapConfig,
  GisCutoutPoint2D,
  GisGeoAnchor,
} from '../../../../electron/shared/sceneGisContract.ts';
import { resolveGisRuntimeUrl } from '../../../../electron/shared/gisRuntimeUrl.ts';
import {
  createLocalEditorAssetUrl,
  decodeLocalEditorAssetPath,
  resolveRuntimeAssetUrl,
} from '../../assets/editorAssetUrl.ts';
import type { VramBudgetLedger } from '../../assets/vramBudgetLedger.ts';

export type BasemapPlannedTile = {
  readonly key: string;
  readonly parentKey: string | null;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly rect: LocalTileRectMeters;
  readonly distanceMeters: number;
};

export type BasemapLoadedTexture = {
  readonly texture: Texture | null;
  readonly estimatedBytes: number;
  readonly dispose?: () => void;
};

export type BasemapTileTextureLoader = (input: {
  readonly key: string;
  readonly url: string;
  readonly tileSize: 256 | 512;
  readonly signal: AbortSignal;
  readonly scene: Scene;
}) => Promise<BasemapLoadedTexture>;

export type GisBasemapRuntimeOptions = {
  readonly maxConcurrentLoads?: number;
  readonly maxCachedTiles?: number;
  readonly maxCacheBytes?: number;
  readonly maxVisibleTilesPerFrame?: number;
  readonly vramLedger?: VramBudgetLedger | null;
  readonly pageBaseUrl?: string;
  readonly platformBaseUrl?: string;
  readonly now?: () => number;
  readonly loadTileTexture?: BasemapTileTextureLoader;
};

export type GisBasemapMetrics = {
  readonly visible: boolean;
  readonly activeZoom: number;
  readonly desiredTileCount: number;
  readonly visibleTileCount: number;
  readonly cachedTileCount: number;
  readonly cachedBytes: number;
  readonly activeDownloads: number;
  readonly queuedDownloads: number;
  readonly failedTileCount: number;
  readonly evictedTileCount: number;
};

type CachedTileEntry = {
  readonly key: string;
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly mesh: Mesh;
  readonly material: Material;
  readonly texture: Texture | null;
  readonly customDispose?: () => void;
  readonly estimatedBytes: number;
  readonly rect: LocalTileRectMeters;
  lastUsedFrame: number;
};

type PendingTileRequest = {
  readonly tile: BasemapPlannedTile;
  readonly url: string;
  readonly controller: AbortController;
  priority: number;
};

type FailedTileRecord = {
  attempts: number;
  httpStatus: number | null;
  nextRetryAtMs: number;
};

const MAX_CUTOUT_RECTS = 8;
const MAX_CUTOUT_EDGES = 64;
const DEFAULT_MAX_CONCURRENT = 6;
const DEFAULT_MAX_CACHED_TILES = 256;
const DEFAULT_MAX_CACHE_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_VISIBLE_TILES = 64;
const TILE_LOAD_TIMEOUT_MS = 15_000;
const TILE_404_COOLDOWN_MS = 120_000;
const TILE_TRANSIENT_BACKOFF_MS: readonly number[] = [5_000, 15_000, 60_000];

/** 计算瓦片失败冷却时长：404/410 走 120s 长冷却，网络错误/5xx/超时走指数退避 5s→15s→60s。 */
export function computeBasemapTileRetryDelayMs(httpStatus: number | null, attemptCount: number): number {
  if (httpStatus === 404 || httpStatus === 410) {
    return TILE_404_COOLDOWN_MS;
  }
  const idx = Math.max(0, Math.min(TILE_TRANSIENT_BACKOFF_MS.length - 1, Math.floor(attemptCount) - 1));
  return TILE_TRANSIENT_BACKOFF_MS[idx];
}

function readHttpStatusFromError(error: unknown): number | null {
  if (error && typeof error === 'object' && 'httpStatus' in error) {
    const val = (error as { httpStatus?: unknown }).httpStatus;
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  if (error instanceof Error) {
    const match = /HTTP\s+(\d{3})/i.exec(error.message);
    if (match) return Number(match[1]);
  }
  return null;
}

export type BasemapShaderFilterUniforms = {
  readonly brightness: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly invert: number;
  readonly tintColor: readonly [number, number, number];
  readonly tintStrength: number;
};

/** 将底图滤镜预设与亮度/对比度映射为片元着色器参数；默认 'original' 保持原始色彩零漂移。 */
export function resolveBasemapFilterUniforms(basemap: Pick<GisBasemapConfig, 'filterPreset' | 'brightness' | 'contrast'>): BasemapShaderFilterUniforms {
  const brightness = typeof basemap.brightness === 'number' && Number.isFinite(basemap.brightness)
    ? Math.max(0.2, Math.min(2.0, basemap.brightness))
    : 1.0;
  const contrast = typeof basemap.contrast === 'number' && Number.isFinite(basemap.contrast)
    ? Math.max(0.2, Math.min(2.0, basemap.contrast))
    : 1.0;

  switch (basemap.filterPreset) {
    case 'dark-tech':
      return {
        brightness: brightness * 0.82,
        contrast: contrast * 1.18,
        saturation: 0.35,
        invert: 0.92,
        tintColor: [0.06, 0.13, 0.24],
        tintStrength: 0.38,
      };
    case 'tech-blue':
      return {
        brightness: brightness * 0.9,
        contrast: contrast * 1.22,
        saturation: 0.18,
        invert: 0.85,
        tintColor: [0.05, 0.32, 0.62],
        tintStrength: 0.56,
      };
    case 'grayscale':
      return {
        brightness,
        contrast,
        saturation: 0.0,
        invert: 0.0,
        tintColor: [0, 0, 0],
        tintStrength: 0.0,
      };
    default:
      return {
        brightness,
        contrast,
        saturation: 1.0,
        invert: 0.0,
        tintColor: [0, 0, 0],
        tintStrength: 0.0,
      };
  }
}

/** 当底图完全不透明且无径向渐隐时关闭透明混合，保护 WebGL 深度排序与不透明队列。 */
export function shouldBasemapUseAlphaBlending(
  basemap: Pick<GisBasemapConfig, 'opacity' | 'fadeEdgeRatio'>,
): boolean {
  return basemap.opacity < 0.999 || basemap.fadeEdgeRatio > 0.001;
}

const BASEMAP_VERTEX_SHADER = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 world;
uniform mat4 worldViewProjection;
varying vec2 vUv;
varying vec2 vWorldXZ;
void main() {
  vUv = uv;
  vec4 worldPos = world * vec4(position, 1.0);
  vWorldXZ = worldPos.xz;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}`;

const BASEMAP_FRAGMENT_SHADER = `
precision highp float;
varying vec2 vUv;
varying vec2 vWorldXZ;
uniform sampler2D tileSampler;
uniform float uOpacity;
uniform float uRadiusMeters;
uniform float uFadeEdgeRatio;
uniform float uBrightness;
uniform float uContrast;
uniform float uSaturation;
uniform float uInvert;
uniform vec3 uTintColor;
uniform float uTintStrength;
uniform int uCutoutEdgeCount;
uniform vec4 uCutoutGlobalBounds;
uniform vec4 uCutoutEdges[${MAX_CUTOUT_EDGES}];
uniform float uCutoutEdgeEnd[${MAX_CUTOUT_EDGES}];
void main() {
  if (
    uCutoutEdgeCount > 0
    && vWorldXZ.x >= uCutoutGlobalBounds.x
    && vWorldXZ.x <= uCutoutGlobalBounds.z
    && vWorldXZ.y >= uCutoutGlobalBounds.y
    && vWorldXZ.y <= uCutoutGlobalBounds.w
  ) {
    bool inside = false;
    for (int i = 0; i < ${MAX_CUTOUT_EDGES}; i++) {
      if (i >= uCutoutEdgeCount) break;
      vec4 e = uCutoutEdges[i];
      bool cond = (e.y > vWorldXZ.y) != (e.w > vWorldXZ.y);
      if (cond) {
        float ix = e.x + (e.z - e.x) * (vWorldXZ.y - e.y) / (e.w - e.y);
        if (vWorldXZ.x < ix) {
          inside = !inside;
        }
      }
      if (uCutoutEdgeEnd[i] > 0.5) {
        if (inside) discard;
        inside = false;
      }
    }
  }
  float dist = length(vWorldXZ);
  if (dist > uRadiusMeters) discard;
  float innerRadius = uRadiusMeters * (1.0 - clamp(uFadeEdgeRatio, 0.0, 0.6));
  float edgeFade = uFadeEdgeRatio <= 0.001
    ? 1.0
    : 1.0 - smoothstep(innerRadius, uRadiusMeters, dist);
  vec4 texColor = texture2D(tileSampler, vUv);
  vec3 col = texColor.rgb;
  if (uInvert > 0.001) {
    col = mix(col, vec3(1.0) - col, clamp(uInvert, 0.0, 1.0));
  }
  if (abs(uSaturation - 1.0) > 0.001) {
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, uSaturation);
  }
  col = (col - 0.5) * uContrast + 0.5;
  col *= uBrightness;
  if (uTintStrength > 0.001) {
    col = mix(col, uTintColor, clamp(uTintStrength, 0.0, 1.0));
  }
  col = clamp(col, 0.0, 1.0);
  float alpha = texColor.a * uOpacity * edgeFade;
  if (alpha <= 0.005) discard;
  gl_FragColor = vec4(col, alpha);
}`;

export type CutoutEdgesUniformData = {
  readonly edgeCount: number;
  readonly globalBounds: readonly [number, number, number, number];
  readonly flatEdges: number[];
  readonly edgeEndFlags: number[];
};

/**
 * 将任意 2D 地基挖洞多边形集合（支持旋转矩形、L 形、凹多边形）打包为 WebGL1/2 通用边表 Uniform，
 * 附带全局外接盒早退，园区外 99% 片元 0 循环开销，园区内亚像素精确裁剪。
 */
export function buildCutoutEdgesUniformData(
  cutoutPolygons: readonly (readonly GisCutoutPoint2D[])[] | undefined,
): CutoutEdgesUniformData {
  const flatEdges = new Array<number>(MAX_CUTOUT_EDGES * 4).fill(0);
  const edgeEndFlags = new Array<number>(MAX_CUTOUT_EDGES).fill(0);
  if (!cutoutPolygons || cutoutPolygons.length === 0) {
    return {
      edgeCount: 0,
      globalBounds: [0, 0, 0, 0],
      flatEdges,
      edgeEndFlags,
    };
  }

  let edgeCount = 0;
  let gMinX = Number.POSITIVE_INFINITY;
  let gMinZ = Number.POSITIVE_INFINITY;
  let gMaxX = Number.NEGATIVE_INFINITY;
  let gMaxZ = Number.NEGATIVE_INFINITY;

  for (const rawPoly of cutoutPolygons) {
    if (edgeCount >= MAX_CUTOUT_EDGES) break;
    if (!Array.isArray(rawPoly) || rawPoly.length < 3) continue;

    // 去重相邻极近点与首尾重合点
    const pts: GisCutoutPoint2D[] = [];
    for (const pt of rawPoly) {
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.z - prev.z) > 1e-4) {
        pts.push(pt);
      }
    }
    if (pts.length >= 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].z - pts[pts.length - 1].z) <= 1e-4) {
      pts.pop();
    }
    if (pts.length < 3) continue;

    const remainingSlots = MAX_CUTOUT_EDGES - edgeCount;
    if (remainingSlots < 3) break;

    let sampled = pts;
    if (pts.length > remainingSlots) {
      sampled = [];
      const step = pts.length / remainingSlots;
      for (let i = 0; i < remainingSlots; i += 1) {
        sampled.push(pts[Math.floor(i * step)]);
      }
    }

    const startEdge = edgeCount;
    for (let i = 0; i < sampled.length; i += 1) {
      const a = sampled[i];
      const b = sampled[(i + 1) % sampled.length];
      if (a.x < gMinX) gMinX = a.x;
      if (a.x > gMaxX) gMaxX = a.x;
      if (a.z < gMinZ) gMinZ = a.z;
      if (a.z > gMaxZ) gMaxZ = a.z;
      const offset = edgeCount * 4;
      flatEdges[offset + 0] = a.x;
      flatEdges[offset + 1] = a.z;
      flatEdges[offset + 2] = b.x;
      flatEdges[offset + 3] = b.z;
      edgeEndFlags[edgeCount] = 0;
      edgeCount += 1;
    }
    if (edgeCount > startEdge) {
      edgeEndFlags[edgeCount - 1] = 1;
    }
  }

  return {
    edgeCount,
    globalBounds: edgeCount > 0 ? [gMinX, gMinZ, gMaxX, gMaxZ] : [0, 0, 0, 0],
    flatEdges,
    edgeEndFlags,
  };
}

/** 构建 2D 挖洞多边形的外接矩形集合（最多 8 个），供片元着色器零开销裁剪厂房地基。 */
export function buildCutoutRectsFlatArray(
  cutoutPolygons: readonly (readonly GisCutoutPoint2D[])[] | undefined,
): { count: number; flatVec4: number[] } {
  const flatVec4 = new Array<number>(MAX_CUTOUT_RECTS * 4).fill(0);
  if (!cutoutPolygons || cutoutPolygons.length === 0) {
    return { count: 0, flatVec4 };
  }
  let count = 0;
  for (const poly of cutoutPolygons) {
    if (count >= MAX_CUTOUT_RECTS) break;
    if (!Array.isArray(poly) || poly.length < 3) continue;
    let minX = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const pt of poly) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.z < minZ) minZ = pt.z;
      if (pt.z > maxZ) maxZ = pt.z;
    }
    if (maxX > minX && maxZ > minZ) {
      const offset = count * 4;
      flatVec4[offset + 0] = minX;
      flatVec4[offset + 1] = minZ;
      flatVec4[offset + 2] = maxX;
      flatVec4[offset + 3] = maxZ;
      count += 1;
    }
  }
  return { count, flatVec4 };
}

/** 根据本地离线目录 `editor-asset://local/...` 或 URL 模板解析单个瓦片请求地址（支持桌面中台基址与发布态反代前缀）。 */
export function resolveBasemapTileUrl(
  basemap: GisBasemapConfig,
  z: number,
  x: number,
  y: number,
  pageBaseUrl?: string,
  platformBaseUrl?: string | null,
): string | null {
  if (basemap.providerKind === 'offline-local-xyz') {
    const rootUrl = basemap.localRootUrl?.trim();
    if (!rootUrl) return null;
    const decodedRoot = decodeLocalEditorAssetPath(rootUrl);
    if (!decodedRoot) return null;
    const ext = basemap.tileExtension ?? 'png';
    const sep = decodedRoot.includes('\\') ? '\\' : '/';
    const trimmedRoot = decodedRoot.replace(/[\\/]+$/, '');
    const fullPath = `${trimmedRoot}${sep}${z}${sep}${x}${sep}${y}.${ext}`;
    return resolveRuntimeAssetUrl(createLocalEditorAssetUrl(fullPath));
  }
  const template = basemap.urlTemplate?.trim();
  if (!template) return null;
  const resolved = resolveTileUrlTemplate(template, z, x, y);
  return resolveGisRuntimeUrl(resolved, pageBaseUrl, platformBaseUrl) || null;
}

/**
 * 纯函数计算当前相机视野内需要渲染的最优 LOD 瓦片集合（自动限制单帧瓦片上限防 OOM）。
 */
export function computeBasemapTilePlan(
  anchor: GisGeoAnchor,
  basemap: GisBasemapConfig,
  cameraPosition: { readonly x: number; readonly y: number; readonly z: number },
  fovRadians: number,
  viewportHeightPx: number,
  maxTiles = DEFAULT_MAX_VISIBLE_TILES,
): { zoom: number; tiles: BasemapPlannedTile[] } {
  const safeMaxTiles = Math.max(4, Math.floor(maxTiles));
  const altitude = Math.max(2, Math.abs(cameraPosition.y - basemap.elevationOffsetMeters));
  let zoom = selectLodZoomForCamera(
    altitude,
    fovRadians,
    viewportHeightPx,
    basemap.minZoom,
    basemap.maxZoom,
    anchor.latitude,
    basemap.tileSize,
  );

  // 有效可视水平半径：兼顾用户配置的覆盖半径与相机当前可见范围，避免低空加载远处海量瓦片
  const cameraSpanRadius = Math.min(basemap.radiusMeters, Math.max(250, altitude * 4.5));
  const focusCenterX = Math.max(-basemap.radiusMeters, Math.min(basemap.radiusMeters, cameraPosition.x));
  const focusCenterZ = Math.max(-basemap.radiusMeters, Math.min(basemap.radiusMeters, cameraPosition.z));

  const sampleCorners = [
    { x: focusCenterX - cameraSpanRadius, y: 0, z: focusCenterZ - cameraSpanRadius },
    { x: focusCenterX + cameraSpanRadius, y: 0, z: focusCenterZ - cameraSpanRadius },
    { x: focusCenterX + cameraSpanRadius, y: 0, z: focusCenterZ + cameraSpanRadius },
    { x: focusCenterX - cameraSpanRadius, y: 0, z: focusCenterZ + cameraSpanRadius },
  ];
  const geoCorners = sampleCorners.map((pt) => localMetersToGeo(anchor, pt, basemap.crs));
  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const g of geoCorners) {
    if (g.longitude < minLng) minLng = g.longitude;
    if (g.longitude > maxLng) maxLng = g.longitude;
    if (g.latitude < minLat) minLat = g.latitude;
    if (g.latitude > maxLat) maxLat = g.latitude;
  }

  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;

  // 若当前缩放级覆盖的瓦片数超过上限，自动逐级降 zoom 以保障帧率与显存安全
  while (zoom >= basemap.minZoom) {
    const nw = lngLatToTileXY(minLng, maxLat, zoom);
    const se = lngLatToTileXY(maxLng, minLat, zoom);
    minX = Math.min(nw.x, se.x);
    maxX = Math.max(nw.x, se.x);
    minY = Math.min(nw.y, se.y);
    maxY = Math.max(nw.y, se.y);
    const count = (maxX - minX + 1) * (maxY - minY + 1);
    if (count <= safeMaxTiles || zoom === basemap.minZoom) break;
    zoom -= 1;
  }

  const maxIndex = (1 << zoom) - 1;
  let scanMinX = Math.max(0, minX);
  let scanMaxX = Math.min(maxIndex, maxX);
  let scanMinY = Math.max(0, minY);
  let scanMaxY = Math.min(maxIndex, maxY);

  // 高 minZoom + 超大 radiusMeters 时防止枚举数十万瓦片冻结主线程：围绕相机焦点瓦片钳制安全扫描窗口
  const maxScanCells = Math.max(safeMaxTiles * 4, 256);
  const rawSpanX = scanMaxX - scanMinX + 1;
  const rawSpanY = scanMaxY - scanMinY + 1;
  if (rawSpanX * rawSpanY > maxScanCells) {
    const focusGeo = localMetersToGeo(anchor, { x: focusCenterX, y: 0, z: focusCenterZ }, basemap.crs);
    const centerTile = lngLatToTileXY(focusGeo.longitude, focusGeo.latitude, zoom);
    const halfSpan = Math.max(2, Math.ceil(Math.sqrt(maxScanCells) * 0.5));
    scanMinX = Math.max(scanMinX, centerTile.x - halfSpan);
    scanMaxX = Math.min(scanMaxX, centerTile.x + halfSpan);
    scanMinY = Math.max(scanMinY, centerTile.y - halfSpan);
    scanMaxY = Math.min(scanMaxY, centerTile.y + halfSpan);
  }

  const tiles: BasemapPlannedTile[] = [];
  for (let x = scanMinX; x <= scanMaxX; x += 1) {
    for (let y = scanMinY; y <= scanMaxY; y += 1) {
      const rect = tileBoundsToLocalRectMeters(anchor, zoom, x, y, basemap.crs);
      const distFromOrigin = Math.hypot(rect.centerX, rect.centerZ);
      const tileHalfDiag = Math.hypot(rect.widthMeters, rect.heightMeters) * 0.5;
      if (distFromOrigin - tileHalfDiag > basemap.radiusMeters) continue;

      const distanceMeters = Math.hypot(rect.centerX - cameraPosition.x, rect.centerZ - cameraPosition.z);
      const parentKey = zoom > basemap.minZoom
        ? `${zoom - 1}/${Math.floor(x / 2)}/${Math.floor(y / 2)}`
        : null;
      tiles.push({
        key: `${zoom}/${x}/${y}`,
        parentKey,
        z: zoom,
        x,
        y,
        rect,
        distanceMeters,
      });
    }
  }

  tiles.sort((a, b) => a.distanceMeters - b.distanceMeters);
  if (tiles.length > safeMaxTiles) {
    tiles.length = safeMaxTiles;
  }
  return { zoom, tiles };
}

async function defaultLoadTileTexture(input: {
  readonly key: string;
  readonly url: string;
  readonly tileSize: 256 | 512;
  readonly signal: AbortSignal;
  readonly scene: Scene;
}): Promise<BasemapLoadedTexture> {
  if (input.signal.aborted || input.scene.isDisposed) {
    throw new DOMException('Tile texture load aborted', 'AbortError');
  }
  const isHttpRemote = /^https?:\/\//i.test(input.url);
  const timeoutController = new AbortController();
  const onParentAbort = () => timeoutController.abort();
  input.signal.addEventListener('abort', onParentAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeoutController.abort();
  }, TILE_LOAD_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(
      input.url,
      isHttpRemote
        ? { signal: timeoutController.signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' }
        : { signal: timeoutController.signal },
    );
  } catch (error) {
    if (timedOut && !input.signal.aborted) {
      throw new Error(`瓦片加载超时：${input.key}`, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener('abort', onParentAbort);
  }

  if (!response.ok) {
    const err = new Error(`瓦片加载失败（HTTP ${response.status}）：${input.key}`) as Error & { httpStatus?: number };
    err.httpStatus = response.status;
    throw err;
  }
  const blob = await response.blob();
  if (input.signal.aborted || input.scene.isDisposed) {
    throw new DOMException('Tile texture load aborted', 'AbortError');
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const texture = await new Promise<Texture>((resolve, reject) => {
      const tex = new Texture(
        objectUrl,
        input.scene,
        false,
        true,
        Texture.TRILINEAR_SAMPLINGMODE,
        () => resolve(tex),
        (message) => {
          tex.dispose();
          reject(new Error(message || `瓦片纹理解码失败：${input.key}`));
        },
      );
      tex.wrapU = Texture.CLAMP_ADDRESSMODE;
      tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    });
    if (input.signal.aborted || input.scene.isDisposed) {
      texture.dispose();
      throw new DOMException('Tile texture load aborted', 'AbortError');
    }
    const size = texture.getSize();
    const w = size.width > 0 ? size.width : input.tileSize;
    const h = size.height > 0 ? size.height : input.tileSize;
    return {
      texture,
      estimatedBytes: Math.round(w * h * 4 * 1.33),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Babylon.js 原生四叉树 LOD 瓦片底图运行时：
 * - 独立 TransformNode 隔离，所有底图网格 isPickable = false；
 * - 支持在线 XYZ/TMS、同源相对路径与桌面端受控本地离线目录；
 * - 支持边缘径向柔化、厂房地基挖洞、父级过渡防白块、并发队列 + Abort 取消 + LRU 显存池 + VRAM 记账。
 */
export class GisBasemapRuntime {
  private readonly maxConcurrentLoads: number;
  private readonly maxCachedTiles: number;
  private readonly maxCacheBytes: number;
  private readonly maxVisibleTilesPerFrame: number;
  private readonly vramLedger: VramBudgetLedger | null;
  private readonly pageBaseUrl?: string;
  private platformBaseUrl: string;
  private readonly now: () => number;
  private readonly loadTileTexture: BasemapTileTextureLoader;

  private readonly rootNode: TransformNode;
  private readonly cache = new Map<string, CachedTileEntry>();
  private readonly pendingQueue = new Map<string, PendingTileRequest>();
  private readonly activeLoads = new Map<string, PendingTileRequest>();
  private readonly failedTiles = new Map<string, FailedTileRecord>();
  private readonly unsubVramPressure: (() => void) | null;
  private readonly renderObserver: Observer<Scene> | null;

  private anchor: GisGeoAnchor | null = null;
  private basemap: GisBasemapConfig | null = null;
  private sourceSignature = '';
  private activeDesiredKeys = new Set<string>();
  private cachedBytes = 0;
  private frameId = 0;
  private activeZoom = 0;
  private desiredTileCount = 0;
  private visibleTileCount = 0;
  private evictedTileCount = 0;
  private lastCameraSignature = '';
  private needsReplan = true;
  private nextFailedRetryCheckAtMs = Number.POSITIVE_INFINITY;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    options: GisBasemapRuntimeOptions = {},
  ) {
    this.maxConcurrentLoads = Math.max(1, Math.floor(options.maxConcurrentLoads ?? DEFAULT_MAX_CONCURRENT));
    this.maxCachedTiles = Math.max(4, Math.floor(options.maxCachedTiles ?? DEFAULT_MAX_CACHED_TILES));
    this.maxCacheBytes = Math.max(64 * 1024, Math.floor(options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES));
    this.maxVisibleTilesPerFrame = Math.max(4, Math.floor(options.maxVisibleTilesPerFrame ?? DEFAULT_MAX_VISIBLE_TILES));
    this.vramLedger = options.vramLedger ?? null;
    this.pageBaseUrl = options.pageBaseUrl;
    this.platformBaseUrl = options.platformBaseUrl?.trim() ?? '';
    this.now = options.now ?? (() => Date.now());
    this.loadTileTexture = options.loadTileTexture ?? defaultLoadTileTexture;

    this.rootNode = new TransformNode('__gis_basemap_root__', this.scene);
    this.rootNode.metadata = { gisBasemapRoot: true };

    this.unsubVramPressure = this.vramLedger
      ? this.vramLedger.onPressure(() => {
          this.evictCache(Math.floor(this.maxCacheBytes * 0.6), Math.floor(this.maxCachedTiles * 0.6));
        })
      : null;

    this.renderObserver = this.scene.onBeforeRenderObservable.add(() => {
      if (this.disposed || !this.anchor || !this.basemap || !this.basemap.visible) return;
      const camera = this.scene.activeCamera;
      if (!camera) return;
      const pos = camera.globalPosition ?? camera.position;
      const sig = `${Math.round(pos.x * 4)},${Math.round(pos.y * 4)},${Math.round(pos.z * 4)},${Math.round((camera.fov || 0.8) * 100)}`;
      const retryDue = this.failedTiles.size > 0 && this.now() >= this.nextFailedRetryCheckAtMs;
      // 静止且无状态变更（瓦片新到达/冷却到期）时跳过全量规划，防止在途下载导致 60fps 每帧空耗
      if (sig === this.lastCameraSignature && !this.needsReplan && !retryDue) {
        return;
      }
      this.lastCameraSignature = sig;
      this.needsReplan = false;
      this.updateForCamera(pos, camera.fov || 0.8);
    });
  }

  /** 更新桌面预览中台服务基址；当底图采用站内相对路径且基址变化时自动触发重拉。 */
  setPlatformBaseUrl(baseUrl?: string | null): void {
    const next = baseUrl?.trim() ?? '';
    if (next === this.platformBaseUrl) return;
    this.platformBaseUrl = next;
    if (this.anchor && this.basemap && this.basemap.providerKind === 'platform-relative-xyz') {
      this.clearAllTiles();
      this.lastCameraSignature = '';
      this.needsReplan = true;
    }
  }

  /** 清空失败冷却队列并立即重试所有视野内缺失瓦片。 */
  retryFailedTiles(): void {
    if (this.disposed || !this.anchor || !this.basemap) return;
    this.failedTiles.clear();
    this.nextFailedRetryCheckAtMs = Number.POSITIVE_INFINITY;
    this.lastCameraSignature = '';
    this.needsReplan = true;
    const camera = this.scene.activeCamera;
    if (camera && this.basemap.visible) {
      const pos = camera.globalPosition ?? camera.position;
      this.updateForCamera(pos, camera.fov || 0.8);
    }
  }

  /** 清空全部已缓存底图瓦片与失败记录并立即重新加载。 */
  refreshBasemap(): void {
    if (this.disposed || !this.anchor || !this.basemap) return;
    this.clearAllTiles();
    this.lastCameraSignature = '';
    this.needsReplan = true;
    const camera = this.scene.activeCamera;
    if (camera && this.basemap.visible) {
      const pos = camera.globalPosition ?? camera.position;
      this.updateForCamera(pos, camera.fov || 0.8);
    }
  }

  getRootNode(): TransformNode {
    return this.rootNode;
  }

  /** 同步锚点与底图配置；源模板或坐标系变化时重置瓦片缓存，样式参数变化时原地更新 Shader Uniform。 */
  sync(anchor: GisGeoAnchor, basemap: GisBasemapConfig): void {
    if (this.disposed) return;
    const nextSourceSig = JSON.stringify({
      anchor,
      providerKind: basemap.providerKind,
      urlTemplate: basemap.urlTemplate,
      localRootUrl: basemap.localRootUrl ?? '',
      tileExtension: basemap.tileExtension ?? 'png',
      crs: basemap.crs,
      minZoom: basemap.minZoom,
      maxZoom: basemap.maxZoom,
      tileSize: basemap.tileSize,
    });

    const sourceChanged = nextSourceSig !== this.sourceSignature;
    this.anchor = { ...anchor };
    this.basemap = {
      ...basemap,
      ...(basemap.cutoutPolygons
        ? { cutoutPolygons: basemap.cutoutPolygons.map((p) => p.map((pt) => ({ ...pt }))) }
        : {}),
    };
    this.rootNode.setEnabled(basemap.visible);
    this.rootNode.position.y = basemap.elevationOffsetMeters;

    if (!basemap.visible) {
      this.abortAllPendingLoads();
      this.visibleTileCount = 0;
      return;
    }

    if (sourceChanged) {
      this.sourceSignature = nextSourceSig;
      this.clearAllTiles();
    } else {
      this.refreshCachedMaterialUniforms();
    }

    this.lastCameraSignature = '';
    this.needsReplan = true;
    const camera = this.scene.activeCamera;
    if (camera) {
      const pos = camera.globalPosition ?? camera.position;
      this.updateForCamera(pos, camera.fov || 0.8);
    }
  }

  /** 按指定相机位置触发一次四叉树瓦片规划、队列调度与 LRU 淘汰（支持渲染循环和单测直调）。 */
  updateForCamera(
    cameraPosition: { readonly x: number; readonly y: number; readonly z: number },
    fovRadians = 0.8,
    viewportHeightPx?: number,
  ): { zoom: number; desiredCount: number; visibleCount: number } {
    this.frameId += 1;
    const currentFrame = this.frameId;

    if (this.disposed || !this.anchor || !this.basemap || !this.basemap.visible) {
      return { zoom: 0, desiredCount: 0, visibleCount: 0 };
    }

    const engine = this.scene.getEngine?.();
    const vpHeight = Math.max(64, viewportHeightPx ?? engine?.getRenderHeight?.() ?? 720);
    const plan = computeBasemapTilePlan(
      this.anchor,
      this.basemap,
      cameraPosition,
      fovRadians,
      vpHeight,
      this.maxVisibleTilesPerFrame,
    );

    this.activeZoom = plan.zoom;
    this.desiredTileCount = plan.tiles.length;

    const desiredMap = new Map<string, BasemapPlannedTile>();
    const visibleKeys = new Set<string>();
    const fallbackAncestors = new Map<string, number>();

    for (const tile of plan.tiles) {
      desiredMap.set(tile.key, tile);
      const cached = this.cache.get(tile.key);
      if (cached) {
        visibleKeys.add(tile.key);
        cached.lastUsedFrame = currentFrame;
        this.touchLru(tile.key, cached);
      } else {
        // 子瓦片尚未就绪时，向上多级回溯查找最近的已缓存祖先瓦片作为垫底过渡，彻底消除快速缩放白块
        let az = tile.z - 1;
        let ax = Math.floor(tile.x / 2);
        let ay = Math.floor(tile.y / 2);
        while (az >= this.basemap.minZoom) {
          const ancestorKey = `${az}/${ax}/${ay}`;
          if (this.cache.has(ancestorKey)) {
            const levelDiff = tile.z - az;
            const prevDiff = fallbackAncestors.get(ancestorKey);
            if (prevDiff === undefined || levelDiff < prevDiff) {
              fallbackAncestors.set(ancestorKey, levelDiff);
            }
            break;
          }
          az -= 1;
          ax = Math.floor(ax / 2);
          ay = Math.floor(ay / 2);
        }
      }
    }
    this.activeDesiredKeys = new Set(desiredMap.keys());

    for (const parentKey of fallbackAncestors.keys()) {
      const parentEntry = this.cache.get(parentKey);
      if (parentEntry) {
        parentEntry.lastUsedFrame = currentFrame;
        this.touchLru(parentKey, parentEntry);
      }
    }

    let visibleCount = 0;
    for (const [key, entry] of this.cache.entries()) {
      const isPrimary = visibleKeys.has(key);
      const fallbackDepth = !isPrimary ? fallbackAncestors.get(key) : undefined;
      const isFallbackParent = fallbackDepth !== undefined;
      const shouldShow = isPrimary || isFallbackParent;
      entry.mesh.setEnabled(shouldShow);
      entry.mesh.isVisible = shouldShow;
      // 垫底祖先瓦片按层级差逐级微沉（每级 15mm），避免与刚就绪的精细子瓦片发生 Z-fighting
      entry.mesh.position.y = isFallbackParent ? -0.015 * fallbackDepth : 0;
      if (shouldShow) visibleCount += 1;
    }
    this.visibleTileCount = visibleCount;

    // 取消离开当前规划视野的排队与在途请求
    for (const [key, req] of [...this.pendingQueue.entries()]) {
      if (!desiredMap.has(key)) {
        this.pendingQueue.delete(key);
        req.controller.abort();
      }
    }
    for (const [key, req] of [...this.activeLoads.entries()]) {
      if (!desiredMap.has(key)) {
        this.activeLoads.delete(key);
        req.controller.abort();
      }
    }

    // 排入缺失瓦片（距离越近优先级越高）；遵循失败退避冷却时间
    const nowMs = this.now();
    let earliestRetryAt = Number.POSITIVE_INFINITY;
    for (const tile of plan.tiles) {
      if (this.cache.has(tile.key) || this.activeLoads.has(tile.key) || this.pendingQueue.has(tile.key)) {
        continue;
      }
      const failed = this.failedTiles.get(tile.key);
      if (failed && nowMs < failed.nextRetryAtMs) {
        if (failed.nextRetryAtMs < earliestRetryAt) earliestRetryAt = failed.nextRetryAtMs;
        continue;
      }
      const url = resolveBasemapTileUrl(
        this.basemap,
        tile.z,
        tile.x,
        tile.y,
        this.pageBaseUrl,
        this.platformBaseUrl,
      );
      if (!url) continue;
      this.pendingQueue.set(tile.key, {
        tile,
        url,
        controller: new AbortController(),
        priority: -tile.distanceMeters,
      });
    }
    this.nextFailedRetryCheckAtMs = earliestRetryAt;

    this.pumpQueue();
    this.evictCache(this.maxCacheBytes, this.maxCachedTiles);

    return {
      zoom: plan.zoom,
      desiredCount: plan.tiles.length,
      visibleCount: this.visibleTileCount,
    };
  }

  getMetrics(): GisBasemapMetrics {
    return {
      visible: Boolean(this.basemap?.visible),
      activeZoom: this.activeZoom,
      desiredTileCount: this.desiredTileCount,
      visibleTileCount: this.visibleTileCount,
      cachedTileCount: this.cache.size,
      cachedBytes: this.cachedBytes,
      activeDownloads: this.activeLoads.size,
      queuedDownloads: this.pendingQueue.size,
      failedTileCount: this.failedTiles.size,
      evictedTileCount: this.evictedTileCount,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.renderObserver) {
      this.scene.onBeforeRenderObservable.remove(this.renderObserver);
    }
    this.unsubVramPressure?.();
    this.clearAllTiles();
    if (!this.rootNode.isDisposed()) {
      this.rootNode.dispose(false, false);
    }
  }

  private pumpQueue(): void {
    if (this.disposed || !this.basemap?.visible) return;
    while (this.activeLoads.size < this.maxConcurrentLoads && this.pendingQueue.size > 0) {
      let best: PendingTileRequest | null = null;
      for (const req of this.pendingQueue.values()) {
        if (!best || req.priority > best.priority) best = req;
      }
      if (!best) break;
      this.pendingQueue.delete(best.tile.key);
      this.startLoad(best);
    }
  }

  private startLoad(req: PendingTileRequest): void {
    const key = req.tile.key;
    if (req.controller.signal.aborted || !this.basemap) return;
    this.activeLoads.set(key, req);
    const expectedSourceSig = this.sourceSignature;

    void this.loadTileTexture({
      key,
      url: req.url,
      tileSize: this.basemap.tileSize,
      signal: req.controller.signal,
      scene: this.scene,
    })
      .then((loaded) => {
        const stillCurrent = this.activeLoads.get(key) === req;
        if (stillCurrent) this.activeLoads.delete(key);

        if (
          this.disposed
          || this.scene.isDisposed
          || !stillCurrent
          || req.controller.signal.aborted
          || expectedSourceSig !== this.sourceSignature
          || !this.basemap
        ) {
          loaded.texture?.dispose();
          loaded.dispose?.();
          return;
        }

        this.failedTiles.delete(key);
        this.insertLoadedTile(req.tile, loaded);
        // 触发下一次刷新使刚到达的子瓦片接替父瓦片
        this.needsReplan = true;
      })
      .catch((error: unknown) => {
        const stillCurrent = this.activeLoads.get(key) === req;
        if (stillCurrent) this.activeLoads.delete(key);
        if (!req.controller.signal.aborted && !this.disposed && expectedSourceSig === this.sourceSignature) {
          const prev = this.failedTiles.get(key);
          const attempts = (prev?.attempts ?? 0) + 1;
          const httpStatus = readHttpStatusFromError(error);
          const delayMs = computeBasemapTileRetryDelayMs(httpStatus, attempts);
          const nextRetryAtMs = this.now() + delayMs;
          this.failedTiles.set(key, { attempts, httpStatus, nextRetryAtMs });
          if (nextRetryAtMs < this.nextFailedRetryCheckAtMs) {
            this.nextFailedRetryCheckAtMs = nextRetryAtMs;
          }
        }
      })
      .finally(() => {
        this.pumpQueue();
      });
  }

  private insertLoadedTile(tile: BasemapPlannedTile, loaded: BasemapLoadedTexture): void {
    if (!this.basemap) return;
    const existing = this.cache.get(tile.key);
    if (existing) {
      this.disposeTileEntry(existing);
      this.cache.delete(tile.key);
    }

    const mesh = this.createTileMesh(tile);
    const material = this.createTileMaterial(tile.key, loaded.texture, this.basemap);
    mesh.material = material;
    const isDesiredNow = this.activeDesiredKeys.size === 0 || this.activeDesiredKeys.has(tile.key);
    mesh.setEnabled(isDesiredNow);
    mesh.isVisible = isDesiredNow;

    const bytes = Math.max(0, Math.round(loaded.estimatedBytes));
    const entry: CachedTileEntry = {
      key: tile.key,
      z: tile.z,
      x: tile.x,
      y: tile.y,
      mesh,
      material,
      texture: loaded.texture,
      customDispose: loaded.dispose,
      estimatedBytes: bytes,
      rect: tile.rect,
      lastUsedFrame: this.frameId,
    };

    this.cache.set(tile.key, entry);
    this.cachedBytes += bytes;
    this.vramLedger?.record({
      resourceKey: `gis:basemap:${tile.key}`,
      category: 'texture',
      label: `GIS瓦片 ${tile.key}`,
      bytes,
      referenceCount: 1,
    });
    this.evictCache(this.maxCacheBytes, this.maxCachedTiles);
  }

  private createTileMesh(tile: BasemapPlannedTile): Mesh {
    const mesh = new Mesh(`__gis_tile_${tile.z}_${tile.x}_${tile.y}`, this.scene);
    mesh.parent = this.rootNode;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.receiveShadows = true;
    mesh.metadata = { gisBasemapTile: true, tileKey: tile.key };

    const [nw, ne, se, sw] = tile.rect.corners;
    const cx = tile.rect.centerX;
    const cz = tile.rect.centerZ;
    mesh.position.set(cx, 0, cz);

    // 直接采用 4 个投影角点相对中心坐标构建贴合瓦片，天然对齐 GCJ-02/WGS-84 纠偏与 northYaw 旋转
    const positions = [
      nw.x - cx, 0, nw.z - cz, // 0: NW
      ne.x - cx, 0, ne.z - cz, // 1: NE
      se.x - cx, 0, se.z - cz, // 2: SE
      sw.x - cx, 0, sw.z - cz, // 3: SW
    ];
    const normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0];
    // 纹理 V=1 为瓦片北缘（上边），V=0 为南缘（下边）
    const uvs = [0, 1, 1, 1, 1, 0, 0, 0];
    const indices = [0, 1, 2, 0, 2, 3];

    const vertexData = new VertexData();
    vertexData.positions = positions;
    vertexData.normals = normals;
    vertexData.uvs = uvs;
    vertexData.indices = indices;
    vertexData.applyToMesh(mesh);
    return mesh;
  }

  private createTileMaterial(key: string, texture: Texture | null, basemap: GisBasemapConfig): Material {
    const engineName = this.scene.getEngine?.()?.constructor?.name ?? '';
    const canUseCustomShader = Boolean(texture) && !engineName.includes('NullEngine');
    const needsBlending = shouldBasemapUseAlphaBlending(basemap);

    if (canUseCustomShader && texture) {
      const mat = new ShaderMaterial(
        `__gis_tile_shader_${key}`,
        this.scene,
        {
          vertexSource: BASEMAP_VERTEX_SHADER,
          fragmentSource: BASEMAP_FRAGMENT_SHADER,
        },
        {
          attributes: ['position', 'uv'],
          uniforms: [
            'world',
            'worldViewProjection',
            'uOpacity',
            'uRadiusMeters',
            'uFadeEdgeRatio',
            'uBrightness',
            'uContrast',
            'uSaturation',
            'uInvert',
            'uTintColor',
            'uTintStrength',
            'uCutoutEdgeCount',
            'uCutoutGlobalBounds',
            'uCutoutEdges',
            'uCutoutEdgeEnd',
          ],
          samplers: ['tileSampler'],
          needAlphaBlending: needsBlending,
        },
      );
      mat.backFaceCulling = false;
      mat.alphaMode = Constants.ALPHA_COMBINE;
      mat.setTexture('tileSampler', texture);
      this.applyShaderUniforms(mat, basemap);
      return mat;
    }

    const fallback = new StandardMaterial(`__gis_tile_mat_${key}`, this.scene);
    fallback.disableLighting = true;
    fallback.emissiveColor = Color3.White();
    fallback.backFaceCulling = false;
    fallback.alpha = basemap.opacity;
    if (texture) {
      fallback.emissiveTexture = texture;
      fallback.diffuseTexture = texture;
    }
    return fallback;
  }

  private applyShaderUniforms(material: ShaderMaterial, basemap: GisBasemapConfig): void {
    const needsBlending = shouldBasemapUseAlphaBlending(basemap);
    material.needAlphaBlending = () => needsBlending;
    material.setFloat('uOpacity', basemap.opacity);
    material.setFloat('uRadiusMeters', basemap.radiusMeters);
    material.setFloat('uFadeEdgeRatio', basemap.fadeEdgeRatio);
    const filter = resolveBasemapFilterUniforms(basemap);
    material.setFloat('uBrightness', filter.brightness);
    material.setFloat('uContrast', filter.contrast);
    material.setFloat('uSaturation', filter.saturation);
    material.setFloat('uInvert', filter.invert);
    material.setColor3('uTintColor', new Color3(filter.tintColor[0], filter.tintColor[1], filter.tintColor[2]));
    material.setFloat('uTintStrength', filter.tintStrength);
    const cutouts = buildCutoutEdgesUniformData(basemap.cutoutPolygons);
    material.setInt('uCutoutEdgeCount', cutouts.edgeCount);
    material.setVector4('uCutoutGlobalBounds', new Vector4(
      cutouts.globalBounds[0],
      cutouts.globalBounds[1],
      cutouts.globalBounds[2],
      cutouts.globalBounds[3],
    ));
    material.setArray4('uCutoutEdges', cutouts.flatEdges);
    material.setFloats('uCutoutEdgeEnd', cutouts.edgeEndFlags);
  }

  private refreshCachedMaterialUniforms(): void {
    if (!this.basemap) return;
    for (const entry of this.cache.values()) {
      if (entry.material instanceof ShaderMaterial) {
        this.applyShaderUniforms(entry.material, this.basemap);
      } else if (entry.material instanceof StandardMaterial) {
        entry.material.alpha = this.basemap.opacity;
      }
    }
  }

  private touchLru(key: string, entry: CachedTileEntry): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
  }

  private evictCache(targetMaxBytes: number, targetMaxTiles: number): void {
    if (this.cachedBytes <= targetMaxBytes && this.cache.size <= targetMaxTiles) return;
    for (const [key, entry] of [...this.cache.entries()]) {
      if (this.cachedBytes <= targetMaxBytes && this.cache.size <= targetMaxTiles) break;
      if (entry.lastUsedFrame === this.frameId) continue;
      this.cache.delete(key);
      this.disposeTileEntry(entry);
      this.evictedTileCount += 1;
    }
  }

  private disposeTileEntry(entry: CachedTileEntry): void {
    this.cachedBytes = Math.max(0, this.cachedBytes - entry.estimatedBytes);
    this.vramLedger?.remove(`gis:basemap:${entry.key}`);
    try {
      entry.customDispose?.();
    } catch { /* ignore */ }
    try {
      if (entry.texture) entry.texture.dispose();
    } catch { /* ignore */ }
    try {
      entry.material.dispose(true, false);
    } catch { /* ignore */ }
    try {
      if (!entry.mesh.isDisposed()) entry.mesh.dispose(false, false);
    } catch { /* ignore */ }
  }

  private abortAllPendingLoads(): void {
    for (const req of this.pendingQueue.values()) req.controller.abort();
    this.pendingQueue.clear();
    for (const req of this.activeLoads.values()) req.controller.abort();
    this.activeLoads.clear();
  }

  private clearAllTiles(): void {
    this.abortAllPendingLoads();
    for (const entry of this.cache.values()) {
      this.disposeTileEntry(entry);
    }
    this.cache.clear();
    this.failedTiles.clear();
    this.nextFailedRetryCheckAtMs = Number.POSITIVE_INFINITY;
    this.activeDesiredKeys.clear();
    this.cachedBytes = 0;
    this.visibleTileCount = 0;
    this.desiredTileCount = 0;
  }
}
