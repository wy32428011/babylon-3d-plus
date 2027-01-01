/**
 * GIS + Blender 1:1 建模 Step 2 多源采集器：
 * - OSM Overpass API 建筑/道路/水系/围墙抓取（带超时、取消与主备镜像）；
 * - 高分正射卫星底图并发抓取、本地瓦片缓存（gis/raw/tiles/）、自动 GCJ-02 纠偏与精确 ENU 裁切反算拼接。
 */

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { nativeImage, net } from 'electron';
import {
  convertGeoCrs,
  geoToLocalMeters,
  lngLatToTileXY,
  localMetersToGeo,
  tileXYToLngLatBounds,
  type GeoCoordinateSystem,
} from '../shared/geoTransform.ts';
import type {
  GisBlenderElevationSummary,
  GisBlenderGroundOrthoMeta,
  GisBlenderImageryProvider,
  GisBlenderModelingConfig,
  GisBlenderSiteSearchCandidate,
} from '../shared/gisBlenderModelingContract.ts';
import {
  encodeRgbaToRgbPng,
  resizeRgbaImage,
  type RawRgbaImage,
} from '../shared/gisBlenderOrthoImage.ts';
import {
  computeWgs84BBoxForRadius,
  createStandardEnuAnchor,
  type OsmOverpassResponse,
} from '../shared/gisBlenderSiteFeedBuilder.ts';
import { decodeAssetUrl, isAuthorizedAssetFile } from './assetRegistry.js';

const OSM_OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const MAX_OSM_RESPONSE_BYTES = 32 * 1024 * 1024;
const MAX_ORTHO_TILE_COUNT = 256;
const MAX_ORTHO_OUTPUT_WIDTH_PX = 4096;
const TILE_SIZE_PX = 256;

export type TileImageDecoder = (bytes: Buffer) => RawRgbaImage | null;

/** 使用 Electron 原生 nativeImage 解码 PNG/JPG/WEBP 为 RGBA 像素（零外部库依赖）。 */
export function decodeImageWithElectronNative(bytes: Buffer): RawRgbaImage | null {
  try {
    const img = nativeImage.createFromBuffer(bytes);
    if (img.isEmpty()) return null;
    const size = img.getSize();
    if (size.width <= 0 || size.height <= 0) return null;
    const bitmap = img.toBitmap(); // BGRA (premultiplied alpha in Skia/Electron)
    const rgba = new Uint8Array(size.width * size.height * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      const a = bitmap[i + 3];
      if (a === 255) {
        rgba[i] = bitmap[i + 2];     // R
        rgba[i + 1] = bitmap[i + 1]; // G
        rgba[i + 2] = bitmap[i];     // B
        rgba[i + 3] = 255;
      } else if (a > 0) {
        const inv = 255 / a;
        rgba[i] = Math.min(255, Math.round(bitmap[i + 2] * inv));
        rgba[i + 1] = Math.min(255, Math.round(bitmap[i + 1] * inv));
        rgba[i + 2] = Math.min(255, Math.round(bitmap[i] * inv));
        rgba[i + 3] = a;
      }
    }
    return { width: size.width, height: size.height, data: rgba };
  } catch {
    return null;
  }
}

function getFetchFn(): (url: string, init?: RequestInit) => Promise<Response> {
  if (typeof net?.fetch === 'function') {
    return (url, init) => net.fetch(url, init);
  }
  return (url, init) => globalThis.fetch(url, init);
}

/**
 * 尝试将用户输入直接解析为经纬度坐标（支持 "31.525, 120.285" 或 "120.285, 31.525"）。
 * 返回候选列表（若两个数字都在 [-90, 90] 间难以唯一定位则同时给出两种解释供人工点选）。
 */
export function parseCoordinateSearchQuery(rawQuery: string): GisBlenderSiteSearchCandidate[] {
  const cleaned = rawQuery.trim().replace(/[，；;]+/g, ',').replace(/\s+/g, ' ');
  const m = cleaned.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return [];
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return [];

  const results: GisBlenderSiteSearchCandidate[] = [];
  // 常见情况 1：经度, 纬度 (lon, lat)，如 120.285, 31.525
  if (Math.abs(a) <= 180 && Math.abs(b) <= 90) {
    results.push({
      id: `coord-lonlat-${a.toFixed(6)}-${b.toFixed(6)}`,
      displayName: `坐标定位（经度 ${a.toFixed(6)}, 纬度 ${b.toFixed(6)} · WGS-84）`,
      longitude: a,
      latitude: b,
      crs: 'WGS84',
      source: 'coordinate-parse',
      category: 'coordinate',
    });
  }
  // 常见情况 2：纬度, 经度 (lat, lon)，如 31.525, 120.285
  if (Math.abs(a) <= 90 && Math.abs(b) <= 180 && Math.abs(a - b) > 1e-6) {
    const latLonCandidate: GisBlenderSiteSearchCandidate = {
      id: `coord-latlon-${b.toFixed(6)}-${a.toFixed(6)}`,
      displayName: `坐标定位（纬度 ${a.toFixed(6)}, 经度 ${b.toFixed(6)} · WGS-84）`,
      longitude: b,
      latitude: a,
      crs: 'WGS84',
      source: 'coordinate-parse',
      category: 'coordinate',
    };
    // 若第二个数值绝对值 > 90（如中国区域经度 73..136），明确优先 lat,lon
    if (Math.abs(b) > 90) {
      results.unshift(latLonCandidate);
    } else {
      results.push(latLonCandidate);
    }
  }
  return results;
}

/**
 * Step 1 选址检索与地理锚定：支持地名/园区/高校检索（OSM Nominatim）及直接粘贴经纬度解析。
 */
export async function searchGisModelingSiteAnchor(
  rawQuery: string,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {},
): Promise<{ candidates: GisBlenderSiteSearchCandidate[]; warnings: string[] }> {
  const query = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, 160) : '';
  if (!query) {
    return { candidates: [], warnings: ['请输入园区、高校、地标名称或经纬度坐标。'] };
  }

  const coordHits = parseCoordinateSearchQuery(query);
  if (coordHits.length > 0) {
    return { candidates: coordHits, warnings: [] };
  }

  const warnings: string[] = [];
  const fetchFn = options.fetchFn ?? getFetchFn();
  const timeoutMs = options.timeoutMs ?? 12_000;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url =
      `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&q=${encodeURIComponent(query)}`;
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': 'Zending3DEditor-GisBlenderModeling/1.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      warnings.push(`OSM Nominatim 检索返回 HTTP ${res.status}，请稍后重试或直接输入经纬度坐标。`);
      return { candidates: [], warnings };
    }
    const rawJson = (await res.json()) as unknown;
    if (!Array.isArray(rawJson)) {
      return { candidates: [], warnings: ['检索接口返回格式异常。'] };
    }
    const candidates: GisBlenderSiteSearchCandidate[] = [];
    for (let i = 0; i < rawJson.length && candidates.length < 8; i += 1) {
      const item = rawJson[i] as Record<string, unknown>;
      const lon = Number(item.lon);
      const lat = Number(item.lat);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      let boundingBox: [number, number, number, number] | undefined;
      if (Array.isArray(item.boundingbox) && item.boundingbox.length === 4) {
        const nums = item.boundingbox.map(Number);
        if (nums.every(Number.isFinite)) {
          // Nominatim boundingbox = [south, north, west, east] -> [west, south, east, north]
          boundingBox = [nums[2], nums[0], nums[3], nums[1]];
        }
      }
      candidates.push({
        id: `nom-${String(item.place_id ?? i)}`,
        displayName:
          typeof item.display_name === 'string' && item.display_name.trim()
            ? item.display_name.trim()
            : `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
        longitude: lon,
        latitude: lat,
        crs: 'WGS84',
        source: 'nominatim',
        ...(typeof item.type === 'string' ? { category: item.type } : {}),
        ...(boundingBox ? { boundingBox } : {}),
      });
    }
    if (candidates.length === 0) {
      warnings.push(
        `未在 OSM Nominatim 检索到「${query}」；对于国内新建开发区/支路，建议先搜索所在区县或高德拾取精确经纬度后粘贴定位。`,
      );
    }
    return { candidates, warnings };
  } catch (err) {
    if (options.signal?.aborted) throw new Error('地点检索已取消。', { cause: err });
    warnings.push(
      `地点检索暂不可达（${err instanceof Error ? err.message : String(err)}），可直接输入经纬度或使用当前场景 GIS 锚点。`,
    );
    return { candidates: [], warnings };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Step 2 高程基线采样（SKILL.md Step 2.4）：
 * 在目标建图范围 [-radius, +radius] 采样 9×9=81 个点的 OpenTopoData SRTM 30m 高程，
 * 评估地形起伏并判断是否适用平原水网统一 z=0 基准。失败或离线时优雅降级返回 null，不阻断建模。
 */
export async function fetchSrtmElevationBaseline(
  config: GisBlenderModelingConfig,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  } = {},
): Promise<{ elevation: GisBlenderElevationSummary | null; warnings: string[] }> {
  const warnings: string[] = [];
  const gridSize = 9;
  const enuAnchor = createStandardEnuAnchor(config.anchor);
  const r = Math.max(40, config.radiusMeters);

  const gridPts: Array<{ x: number; y: number; lat: number; lon: number }> = [];
  for (let iy = 0; iy < gridSize; iy += 1) {
    const ny = -r + (2 * r * iy) / (gridSize - 1);
    for (let ix = 0; ix < gridSize; ix += 1) {
      const ex = -r + (2 * r * ix) / (gridSize - 1);
      const geo = localMetersToGeo(enuAnchor, { x: ex, y: 0, z: ny }, 'WGS84');
      gridPts.push({
        x: Math.round(ex * 10) / 10,
        y: Math.round(ny * 10) / 10,
        lat: geo.latitude,
        lon: geo.longitude,
      });
    }
  }

  const locationsParam = gridPts
    .map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`)
    .join('|');
  const url = `https://api.opentopodata.org/v1/srtm30m?locations=${encodeURIComponent(locationsParam)}`;

  const fetchFn = options.fetchFn ?? getFetchFn();
  const timeoutMs = options.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Zending3DEditor-GisBlenderModeling/1.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      warnings.push(`OpenTopoData SRTM 30m 高程基线查询返回 HTTP ${res.status}，继续采用统一地面基准 z=0。`);
      return { elevation: null, warnings };
    }
    const json = (await res.json()) as {
      status?: string;
      results?: Array<{ elevation?: number | null }>;
    };
    const results = Array.isArray(json.results) ? json.results : [];
    const samplePoints: Array<{ x: number; y: number; elevationMeters: number }> = [];
    let minE = Infinity;
    let maxE = -Infinity;
    let sumE = 0;

    for (let i = 0; i < Math.min(results.length, gridPts.length); i += 1) {
      const val = results[i]?.elevation;
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      if (val < minE) minE = val;
      if (val > maxE) maxE = val;
      sumE += val;
      samplePoints.push({
        x: gridPts[i].x,
        y: gridPts[i].y,
        elevationMeters: Math.round(val * 100) / 100,
      });
    }

    if (samplePoints.length === 0) {
      warnings.push('SRTM 30m 采样未返回有效高程点，继续采用统一地面基准 z=0。');
      return { elevation: null, warnings };
    }

    const reliefMeters = Math.round((maxE - minE) * 100) / 100;
    const meanElevationMeters = Math.round((sumE / samplePoints.length) * 100) / 100;
    const isFlatPlain = reliefMeters <= 12;
    if (!isFlatPlain) {
      warnings.push(
        `SRTM 30m 9×9 高程采样显示区域起伏达 ${reliefMeters} m（${minE.toFixed(1)}~${maxE.toFixed(1)} m），当前建模仍以局部基准 z=0 贴地展开，丘陵坡地建议结合 DEM 检查基础标高。`,
      );
    }

    return {
      elevation: {
        source: 'opentopodata-srtm30m',
        gridSize,
        sampledCount: samplePoints.length,
        minElevationMeters: Math.round(minE * 100) / 100,
        maxElevationMeters: Math.round(maxE * 100) / 100,
        meanElevationMeters,
        reliefMeters,
        isFlatPlain,
        samplePoints,
      },
      warnings,
    };
  } catch (err) {
    if (options.signal?.aborted) throw new Error('SRTM 高程采样已取消。', { cause: err });
    warnings.push(
      `OpenTopoData SRTM 30m 高程采样暂不可达（${err instanceof Error ? err.message : String(err)}），已自动采用平原基准 z=0。`,
    );
    return { elevation: null, warnings };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/** 抓取目标 BBOX 内的 OSM Overpass 建筑、道路、水系与围墙要素。 */
export async function fetchOsmOverpassData(
  config: GisBlenderModelingConfig,
  options: {
    signal?: AbortSignal;
    cacheFilePath?: string;
    timeoutMs?: number;
  } = {},
): Promise<{ data: OsmOverpassResponse | null; warnings: string[] }> {
  const warnings: string[] = [];
  const bbox = computeWgs84BBoxForRadius(config.anchor, config.radiusMeters + config.osmPaddingMeters);
  const bboxStr = `${bbox.south.toFixed(6)},${bbox.west.toFixed(6)},${bbox.north.toFixed(6)},${bbox.east.toFixed(6)}`;

  const query = [
    '[out:json][timeout:35];',
    '(',
    `  way["building"](${bboxStr});`,
    `  relation["building"](${bboxStr});`,
    `  way["highway"](${bboxStr});`,
    `  way["natural"="water"](${bboxStr});`,
    `  relation["natural"="water"](${bboxStr});`,
    `  way["water"](${bboxStr});`,
    `  relation["water"](${bboxStr});`,
    `  way["waterway"="riverbank"](${bboxStr});`,
    `  relation["waterway"="riverbank"](${bboxStr});`,
    `  way["waterway"~"river|canal|stream"](${bboxStr});`,
    `  way["landuse"~"reservoir|basin"](${bboxStr});`,
    `  way["barrier"~"wall|fence|gate|hedge"](${bboxStr});`,
    ');',
    'out body geom;',
  ].join('\n');

  const fetchFn = getFetchFn();
  const timeoutMs = options.timeoutMs ?? 40_000;

  for (const endpoint of OSM_OVERPASS_ENDPOINTS) {
    if (options.signal?.aborted) throw new Error('GIS 建模采集已取消。');
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': 'Zending3DEditor-GisBlenderModeling/1.0',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      if (!res.ok) {
        warnings.push(`OSM Overpass 节点 ${endpoint} 返回 HTTP ${res.status}，尝试备用节点。`);
        continue;
      }
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_OSM_RESPONSE_BYTES) {
        warnings.push('OSM Overpass 响应超过 32 MiB 上限，已截断跳过。');
        continue;
      }
      const parsed = JSON.parse(text) as OsmOverpassResponse;
      if (options.cacheFilePath) {
        await fs.mkdir(path.dirname(options.cacheFilePath), { recursive: true });
        await fs.writeFile(options.cacheFilePath, text, 'utf8');
      }
      return { data: parsed, warnings };
    } catch (err) {
      if (options.signal?.aborted) throw new Error('GIS 建模采集已取消。', { cause: err });
      warnings.push(
        `OSM Overpass 节点 ${endpoint} 采集失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  warnings.push('所有 OSM Overpass 节点暂不可达，将自动回退使用场景已有 GeoJSON 与自定义核心建筑建模。');
  return { data: null, warnings };
}

type ResolvedImageryTemplate = {
  provider: GisBlenderImageryProvider;
  crs: GeoCoordinateSystem;
  urlTemplate?: string;
  localRootDir?: string;
  tileExtension: 'png' | 'jpg' | 'webp';
  subdomains: string[];
  maxNativeZoom: number;
};

function resolveImageryTemplate(config: GisBlenderModelingConfig): ResolvedImageryTemplate | null {
  switch (config.imageryProvider) {
    case 'none':
      return null;
    case 'google-satellite':
      return {
        provider: 'google-satellite',
        crs: 'WGS84',
        urlTemplate: 'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
        tileExtension: 'jpg',
        subdomains: ['0', '1', '2', '3'],
        maxNativeZoom: 20,
      };
    case 'esri-imagery':
      return {
        provider: 'esri-imagery',
        crs: 'WGS84',
        urlTemplate:
          'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        tileExtension: 'jpg',
        subdomains: [''],
        maxNativeZoom: 19,
      };
    case 'amap-satellite':
      return {
        provider: 'amap-satellite',
        crs: 'GCJ02',
        urlTemplate: 'https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}',
        tileExtension: 'jpg',
        subdomains: ['1', '2', '3', '4'],
        maxNativeZoom: 18,
      };
    case 'amap-vector':
      return {
        provider: 'amap-vector',
        crs: 'GCJ02',
        urlTemplate:
          'https://wprd0{s}.is.autonavi.com/appmaptile?x={x}&y={y}&z={z}&lang=zh_cn&size=1&scl=1&style=7',
        tileExtension: 'png',
        subdomains: ['1', '2', '3', '4'],
        maxNativeZoom: 18,
      };
    case 'scene-basemap': {
      if (config.sceneBasemapLocalRootUrl) {
        try {
          const decoded = decodeAssetUrl(config.sceneBasemapLocalRootUrl);
          if (isAuthorizedAssetFile(decoded)) {
            return {
              provider: 'scene-basemap',
              crs: config.sceneBasemapCrs ?? 'WGS84',
              localRootDir: decoded,
              tileExtension: config.sceneBasemapTileExtension ?? 'png',
              subdomains: [''],
              maxNativeZoom: 20,
            };
          }
        } catch {
          // 回退 URL 模板
        }
      }
      if (config.sceneBasemapUrlTemplate && /^https?:\/\//i.test(config.sceneBasemapUrlTemplate)) {
        return {
          provider: 'scene-basemap',
          crs: config.sceneBasemapCrs ?? 'WGS84',
          urlTemplate: config.sceneBasemapUrlTemplate,
          tileExtension: config.sceneBasemapTileExtension ?? 'png',
          subdomains: ['a', 'b', 'c'],
          maxNativeZoom: 19,
        };
      }
      return null;
    }
    default:
      return null;
  }
}

function computeTileRangeForImagery(
  config: GisBlenderModelingConfig,
  tpl: ResolvedImageryTemplate,
): { zoom: number; xMin: number; xMax: number; yMin: number; yMax: number; tileCount: number } {
  const wgsBbox = computeWgs84BBoxForRadius(config.anchor, config.radiusMeters);
  const sw = convertGeoCrs(wgsBbox.west, wgsBbox.south, 'WGS84', tpl.crs);
  const ne = convertGeoCrs(wgsBbox.east, wgsBbox.north, 'WGS84', tpl.crs);
  const west = Math.min(sw.longitude, ne.longitude);
  const east = Math.max(sw.longitude, ne.longitude);
  const south = Math.min(sw.latitude, ne.latitude);
  const north = Math.max(sw.latitude, ne.latitude);

  let zoom = Math.min(config.imageryZoom, tpl.maxNativeZoom);
  while (zoom >= 14) {
    const nwTile = lngLatToTileXY(west, north, zoom);
    const seTile = lngLatToTileXY(east, south, zoom);
    const xMin = Math.min(nwTile.x, seTile.x);
    const xMax = Math.max(nwTile.x, seTile.x);
    const yMin = Math.min(nwTile.y, seTile.y);
    const yMax = Math.max(nwTile.y, seTile.y);
    const tileCount = (xMax - xMin + 1) * (yMax - yMin + 1);
    if (tileCount <= MAX_ORTHO_TILE_COUNT || zoom === 14) {
      return { zoom, xMin, xMax, yMin, yMax, tileCount };
    }
    zoom -= 1;
  }
  return { zoom: 14, xMin: 0, xMax: 0, yMin: 0, yMax: 0, tileCount: 1 };
}

export function estimateImageryTileCount(config: GisBlenderModelingConfig): number {
  const tpl = resolveImageryTemplate(config);
  if (!tpl) return 0;
  return computeTileRangeForImagery(config, tpl).tileCount;
}

/**
 * 并发抓取正射卫星瓦片并拼接为最大宽 4096 px 的 `ground_base_z19.png` 及精确 ENU 边界元文件 `ground_base_z19.json`。
 */
export async function fetchAndStitchGroundOrthoImage(options: {
  config: GisBlenderModelingConfig;
  workspaceDir: string;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
  decodeImage?: TileImageDecoder;
}): Promise<{
  meta: GisBlenderGroundOrthoMeta | null;
  imagePath: string | null;
  metaPath: string | null;
  warnings: string[];
}> {
  const { config, workspaceDir, signal, onProgress } = options;
  const warnings: string[] = [];
  const tpl = resolveImageryTemplate(config);
  if (!tpl) {
    return { meta: null, imagePath: null, metaPath: null, warnings };
  }

  const range = computeTileRangeForImagery(config, tpl);
  if (range.zoom < config.imageryZoom) {
    warnings.push(
      `当前半径 ${config.radiusMeters}m 在 z${config.imageryZoom} 下瓦片数超限，已自动收敛至 z${range.zoom}（共 ${range.tileCount} 张瓦片）。`,
    );
  }

  const cols = range.xMax - range.xMin + 1;
  const rows = range.yMax - range.yMin + 1;
  const total = cols * rows;
  const rawW = cols * TILE_SIZE_PX;
  const rawH = rows * TILE_SIZE_PX;
  const canvas = new Uint8Array(rawW * rawH * 4);
  // 深灰绿底色填充缺失瓦片
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = 52;
    canvas[i + 1] = 62;
    canvas[i + 2] = 58;
    canvas[i + 3] = 255;
  }

  const cacheKeySuffix = tpl.urlTemplate
    ? createHash('sha256').update(`${tpl.crs}|${tpl.urlTemplate}`).digest('hex').slice(0, 10)
    : 'local';
  const tileCacheDir = path.join(
    workspaceDir,
    'gis',
    'raw',
    'tiles',
    `${tpl.provider}_${cacheKeySuffix}`,
    String(range.zoom),
  );
  await fs.mkdir(tileCacheDir, { recursive: true });

  const tasks: Array<{ tx: number; ty: number; col: number; row: number }> = [];
  for (let ty = range.yMin; ty <= range.yMax; ty += 1) {
    for (let tx = range.xMin; tx <= range.xMax; tx += 1) {
      tasks.push({ tx, ty, col: tx - range.xMin, row: ty - range.yMin });
    }
  }

  const decoder = options.decodeImage ?? decodeImageWithElectronNative;
  const fetchFn = getFetchFn();
  let completed = 0;
  let successTiles = 0;
  let cursor = 0;
  const concurrency = Math.min(16, Math.max(1, total));

  async function loadSingleTile(task: { tx: number; ty: number; col: number; row: number }): Promise<void> {
    if (signal?.aborted) return;
    let buf: Buffer | null = null;
    if (tpl?.localRootDir) {
      const localPath = path.join(
        tpl.localRootDir,
        String(range.zoom),
        String(task.tx),
        `${task.ty}.${tpl.tileExtension}`,
      );
      buf = await fs.readFile(localPath).catch(() => null);
    } else if (tpl?.urlTemplate) {
      const cacheFile = path.join(tileCacheDir, `${task.tx}_${task.ty}.${tpl.tileExtension}`);
      buf = await fs.readFile(cacheFile).catch(() => null);
      if (!buf) {
        const sub = tpl.subdomains[(task.tx + task.ty) % tpl.subdomains.length] ?? '';
        const tmsY = (1 << range.zoom) - 1 - task.ty;
        const url = tpl.urlTemplate
          .replace(/\{s\}/g, sub)
          .replace(/\{z\}/g, String(range.zoom))
          .replace(/\{x\}/g, String(task.tx))
          .replace(/\{-y\}/g, String(tmsY))
          .replace(/\{y\}/g, String(task.ty));

        const ctrl = new AbortController();
        const onAbort = () => ctrl.abort();
        signal?.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => ctrl.abort(), 12_000);
        try {
          const res = await fetchFn(url, {
            method: 'GET',
            headers: { 'User-Agent': 'Zending3DEditor-GisBlenderModeling/1.0' },
            signal: ctrl.signal,
          });
          if (res.ok) {
            const arr = await res.arrayBuffer();
            if (arr.byteLength > 128 && arr.byteLength < 8 * 1024 * 1024) {
              buf = Buffer.from(arr);
              await fs.writeFile(cacheFile, buf).catch(() => undefined);
            }
          }
        } catch {
          buf = null;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        }
      }
    }

    if (buf) {
      const decoded = decoder(buf);
      if (decoded) {
        const tileImg =
          decoded.width === TILE_SIZE_PX && decoded.height === TILE_SIZE_PX
            ? decoded
            : resizeRgbaImage(decoded, TILE_SIZE_PX, TILE_SIZE_PX);
        const dstX = task.col * TILE_SIZE_PX;
        const dstY = task.row * TILE_SIZE_PX;
        for (let py = 0; py < TILE_SIZE_PX; py += 1) {
          const srcOffset = py * TILE_SIZE_PX * 4;
          const dstOffset = ((dstY + py) * rawW + dstX) * 4;
          const rowSlice = tileImg.data.subarray(srcOffset, srcOffset + TILE_SIZE_PX * 4);
          let hasTransparency = false;
          for (let k = 3; k < rowSlice.length; k += 4) {
            if (rowSlice[k] !== 255) {
              hasTransparency = true;
              break;
            }
          }
          if (!hasTransparency) {
            canvas.set(rowSlice, dstOffset);
          } else {
            for (let px = 0; px < TILE_SIZE_PX; px += 1) {
              const s = px * 4;
              const d = dstOffset + s;
              const a = rowSlice[s + 3] / 255;
              const inv = 1 - a;
              canvas[d] = Math.round(rowSlice[s] * a + canvas[d] * inv);
              canvas[d + 1] = Math.round(rowSlice[s + 1] * a + canvas[d + 1] * inv);
              canvas[d + 2] = Math.round(rowSlice[s + 2] * a + canvas[d + 2] * inv);
              canvas[d + 3] = 255;
            }
          }
        }
        successTiles += 1;
      }
    }

    completed += 1;
    onProgress?.(completed, total);
  }

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < tasks.length && !signal?.aborted) {
        const idx = cursor;
        cursor += 1;
        await loadSingleTile(tasks[idx]);
      }
    }),
  );

  if (signal?.aborted) throw new Error('GIS 建模正射底图采集已取消。');
  if (successTiles === 0) {
    warnings.push(
      `正射卫星底图（${tpl.provider} z${range.zoom}）未成功下载任何瓦片，将回退使用程序化参考地表纹理。`,
    );
    return { meta: null, imagePath: null, metaPath: null, warnings };
  }
  if (successTiles < total) {
    warnings.push(`正射卫星底图共 ${total} 张瓦片，成功加载 ${successTiles} 张。`);
  }

  // 计算整块拼接网格的精确地理边界，再经四角 ENU 投影边中点反算严格无偏移边界 [x0, x1, y0, y1]（根治 Pitfall #7）
  const nwBounds = tileXYToLngLatBounds(range.zoom, range.xMin, range.yMin);
  const seBounds = tileXYToLngLatBounds(range.zoom, range.xMax, range.yMax);
  const enuAnchor = createStandardEnuAnchor(config.anchor);
  const alt = enuAnchor.altitudeMeters;
  const swEnu = geoToLocalMeters(enuAnchor, {
    longitude: nwBounds.west,
    latitude: seBounds.south,
    altitudeMeters: alt,
    crs: tpl.crs,
  });
  const seEnu = geoToLocalMeters(enuAnchor, {
    longitude: seBounds.east,
    latitude: seBounds.south,
    altitudeMeters: alt,
    crs: tpl.crs,
  });
  const nwEnu = geoToLocalMeters(enuAnchor, {
    longitude: nwBounds.west,
    latitude: nwBounds.north,
    altitudeMeters: alt,
    crs: tpl.crs,
  });
  const neEnu = geoToLocalMeters(enuAnchor, {
    longitude: seBounds.east,
    latitude: nwBounds.north,
    altitudeMeters: alt,
    crs: tpl.crs,
  });

  const westX = 0.5 * (swEnu.x + nwEnu.x);
  const eastX = 0.5 * (seEnu.x + neEnu.x);
  const southY = 0.5 * (swEnu.z + seEnu.z);
  const northY = 0.5 * (nwEnu.z + neEnu.z);
  const x0 = Math.round(Math.min(westX, eastX) * 1000) / 1000;
  const x1 = Math.round(Math.max(westX, eastX) * 1000) / 1000;
  const y0 = Math.round(Math.min(southY, northY) * 1000) / 1000;
  const y1 = Math.round(Math.max(southY, northY) * 1000) / 1000;

  let finalImg: RawRgbaImage = { width: rawW, height: rawH, data: canvas };
  if (rawW > MAX_ORTHO_OUTPUT_WIDTH_PX) {
    const outW = MAX_ORTHO_OUTPUT_WIDTH_PX;
    const outH = Math.max(64, Math.round((rawH * outW) / rawW));
    finalImg = resizeRgbaImage(finalImg, outW, outH);
  }

  const texDir = path.join(workspaceDir, 'blender', 'tex');
  await fs.mkdir(texDir, { recursive: true });
  const imageFileName = 'ground_base_z19.png';
  const imagePath = path.join(texDir, imageFileName);
  const metaPath = path.join(texDir, 'ground_base_z19.json');

  const pngBytes = encodeRgbaToRgbPng(finalImg);
  await fs.writeFile(imagePath, pngBytes);

  const meta: GisBlenderGroundOrthoMeta = {
    image_file: imageFileName,
    provider: tpl.provider,
    zoom: range.zoom,
    crs: tpl.crs,
    width_px: finalImg.width,
    height_px: finalImg.height,
    x0,
    x1,
    y0,
    y1,
    meters_per_px: Math.round(((x1 - x0) / Math.max(1, finalImg.width)) * 10000) / 10000,
    tile_count: successTiles,
  };
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');

  return { meta, imagePath, metaPath, warnings };
}
