/**
 * GIS + Blender 1:1 建模 Step 1–3 核心数据准备、脏数据清洗与统一 Site Feed 构建引擎。
 *
 * 纯算法零外部依赖，支持：
 * 1. 基于 WGS-84 椭球精确生成 `site_origin.json`（与 coord_transform_template.py 数学一致）；
 * 2. 解析标准 GeoJSON（含 WGS-84 / GCJ-02 自动纠偏）与 OSM Overpass JSON 要素；
 * 3. 确定性脏数据清洗：拆迁伪框 excludeBoxes 剔除、Hero 建筑底框防穿模去除、
 *    多源重叠建筑碎片去重、退化多边形过滤、水体负高程规范化及防穿模树木排除掩膜采样；
 * 4. 产出统一 `<slug>_model_for_blender.json` Feed 供 Blender 无头高速合批建模消费。
 */

import {
  convertGeoCrs,
  geoToLocalMeters,
  localMetersToGeo,
  WGS84_ECCENTRICITY_SQ,
  WGS84_SEMI_MAJOR_AXIS,
  type GeoAnchorLike,
  type GeoBounds,
  type GeoCoordinateSystem,
} from './geoTransform.ts';
import type {
  GisBlenderElevationSummary,
  GisBlenderExcludeBox,
  GisBlenderFeedBarrier,
  GisBlenderFeedBuilding,
  GisBlenderFeedLabel,
  GisBlenderFeedRoad,
  GisBlenderFeedStats,
  GisBlenderFeedTree,
  GisBlenderFeedWater,
  GisBlenderGroundOrthoMeta,
  GisBlenderHeroBuildingSpec,
  GisBlenderModelingConfig,
  GisBlenderOriginMetadata,
  GisBlenderPreviewGeometry,
  GisBlenderSceneVectorInput,
  GisBlenderSiteFeed,
} from './gisBlenderModelingContract.ts';
import type { GisGeoAnchor } from './sceneGisContract.ts';

type Pt2 = [number, number];
type BBox2D = { minX: number; minY: number; maxX: number; maxY: number };

export type OsmOverpassElement =
  | {
      type: 'node';
      id: number;
      lat: number;
      lon: number;
      tags?: Record<string, string>;
    }
  | {
      type: 'way';
      id: number;
      nodes?: number[];
      geometry?: Array<{ lat: number; lon: number }>;
      tags?: Record<string, string>;
    }
  | {
      type: 'relation';
      id: number;
      members?: Array<{
        type: string;
        ref: number;
        role?: string;
        geometry?: Array<{ lat: number; lon: number }>;
      }>;
      tags?: Record<string, string>;
    };

export type OsmOverpassResponse = {
  elements?: OsmOverpassElement[];
};

const DEG_TO_RAD = Math.PI / 180;

/** 锁定严格正北（northYaw=0）WGS-84 切平面原点元数据，与 coord_transform_template.py 一致。 */
export function buildSiteOriginMetadata(
  anchor: GisGeoAnchor,
  siteName: string,
  slug: string,
): GisBlenderOriginMetadata {
  const wgs = convertGeoCrs(anchor.longitude, anchor.latitude, anchor.crs, 'WGS84');
  const lat0Rad = wgs.latitude * DEG_TO_RAD;
  const sinLat0 = Math.sin(lat0Rad);
  const cosLat0 = Math.cos(lat0Rad);
  const w0 = Math.sqrt(1 - WGS84_ECCENTRICITY_SQ * sinLat0 * sinLat0);
  const m0 = (WGS84_SEMI_MAJOR_AXIS * (1 - WGS84_ECCENTRICITY_SQ)) / (w0 * w0 * w0);
  const n0 = WGS84_SEMI_MAJOR_AXIS / w0;
  const utmZone = Math.floor((wgs.longitude + 180) / 6) + 1;
  const epsg = wgs.latitude >= 0 ? 32600 + utmZone : 32700 + utmZone;
  return {
    projection: 'WGS84_Local_ENU_Tangent_Plane',
    ellipsoid: 'WGS84',
    site_name: siteName,
    slug,
    origin_lat: wgs.latitude,
    origin_lon: wgs.longitude,
    origin_alt_m: Number.isFinite(anchor.altitudeMeters) ? anchor.altitudeMeters : 0,
    source_anchor_crs: anchor.crs,
    north_yaw_deg: Number.isFinite(anchor.northYawDegrees) ? anchor.northYawDegrees : 0,
    meters_per_deg_lon: Math.round(n0 * cosLat0 * DEG_TO_RAD * 1e6) / 1e6,
    meters_per_deg_lat: Math.round(m0 * DEG_TO_RAD * 1e6) / 1e6,
    axes: { x: 'East (m)', y: 'North (m)', z: 'Up (m)' },
    blender_unit: '1 unit = 1 meter',
    reference_utm: `EPSG:${epsg} (UTM Zone ${utmZone})`,
  };
}

/** 创建严格标准 ENU 投影锚点（northYaw=0, WGS84），确保 Blender 模型坐标 x=East, y=North。 */
export function createStandardEnuAnchor(anchor: GisGeoAnchor): GeoAnchorLike {
  const wgs = convertGeoCrs(anchor.longitude, anchor.latitude, anchor.crs, 'WGS84');
  return {
    longitude: wgs.longitude,
    latitude: wgs.latitude,
    altitudeMeters: Number.isFinite(anchor.altitudeMeters) ? anchor.altitudeMeters : 0,
    northYawDegrees: 0,
    crs: 'WGS84',
  };
}

/** 计算给定 ENU 半径（含外扩）的 WGS-84 经纬度包围盒。 */
export function computeWgs84BBoxForRadius(
  anchor: GisGeoAnchor,
  radiusMeters: number,
): GeoBounds {
  const enuAnchor = createStandardEnuAnchor(anchor);
  const r = Math.max(20, radiusMeters);
  const sw = localMetersToGeo(enuAnchor, { x: -r, y: 0, z: -r }, 'WGS84');
  const ne = localMetersToGeo(enuAnchor, { x: r, y: 0, z: r }, 'WGS84');
  const nw = localMetersToGeo(enuAnchor, { x: -r, y: 0, z: r }, 'WGS84');
  const se = localMetersToGeo(enuAnchor, { x: r, y: 0, z: -r }, 'WGS84');
  return {
    west: Math.min(sw.longitude, ne.longitude, nw.longitude, se.longitude),
    south: Math.min(sw.latitude, ne.latitude, nw.latitude, se.latitude),
    east: Math.max(sw.longitude, ne.longitude, nw.longitude, se.longitude),
    north: Math.max(sw.latitude, ne.latitude, nw.latitude, se.latitude),
  };
}

function projectLonLatToEnu2D(
  enuAnchor: GeoAnchorLike,
  lon: number,
  lat: number,
  crs: GeoCoordinateSystem,
): Pt2 {
  // geoToLocalMeters 当 northYawDegrees=0 时：x=East, z=North, y=Up；沿用锚点海拔避免高原径向缩尺差
  const local = geoToLocalMeters(enuAnchor, {
    longitude: lon,
    latitude: lat,
    altitudeMeters: enuAnchor.altitudeMeters,
    crs,
  });
  return [roundCoord(local.x), roundCoord(local.z)];
}

function roundCoord(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function signedRingArea(ring: readonly Pt2[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return 0.5 * sum;
}

function cleanRing(raw: readonly Pt2[]): Pt2[] {
  const out: Pt2[] = [];
  for (const pt of raw) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    const prev = out[out.length - 1];
    if (prev && Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) < 0.05) continue;
    out.push([roundCoord(pt[0]), roundCoord(pt[1])]);
  }
  while (
    out.length >= 2
    && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 0.05
  ) {
    out.pop();
  }
  return out;
}

function ensureCcw(ring: Pt2[]): Pt2[] {
  return signedRingArea(ring) >= 0 ? ring : [...ring].reverse();
}

function ensureCw(ring: Pt2[]): Pt2[] {
  return signedRingArea(ring) <= 0 ? ring : [...ring].reverse();
}

function ringBounds(ring: readonly Pt2[]): BBox2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function ringCentroid(ring: readonly Pt2[]): Pt2 {
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area2) < 1e-6) {
    const sx = ring.reduce((acc, p) => acc + p[0], 0);
    const sy = ring.reduce((acc, p) => acc + p[1], 0);
    return [roundCoord(sx / Math.max(1, ring.length)), roundCoord(sy / Math.max(1, ring.length))];
  }
  return [roundCoord(cx / (3 * area2)), roundCoord(cy / (3 * area2))];
}

/**
 * Sutherland-Hodgman 2D 多边形矩形裁切：
 * 将跨界水体/河道精确裁切至 [x0, x1] × [y0, y1] 内部，确保 Blender 对 Ground_Ortho 执行真实布尔挖孔。
 */
function clipRingToRect(
  ring: readonly Pt2[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Pt2[] {
  type EdgeFn = (p: Pt2) => boolean;
  type IntersectFn = (a: Pt2, b: Pt2) => Pt2;

  const clipAgainstEdge = (pts: Pt2[], inside: EdgeFn, intersect: IntersectFn): Pt2[] => {
    if (pts.length === 0) return [];
    const out: Pt2[] = [];
    let prev = pts[pts.length - 1];
    let prevIn = inside(prev);
    for (const curr of pts) {
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) out.push(intersect(prev, curr));
        out.push(curr);
      } else if (prevIn) {
        out.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    return out;
  };

  const intersectX = (edgeX: number): IntersectFn => (a, b) => {
    const dx = b[0] - a[0];
    if (Math.abs(dx) < 1e-12) return [edgeX, a[1]];
    const t = (edgeX - a[0]) / dx;
    return [roundCoord(edgeX), roundCoord(a[1] + t * (b[1] - a[1]))];
  };
  const intersectY = (edgeY: number): IntersectFn => (a, b) => {
    const dy = b[1] - a[1];
    if (Math.abs(dy) < 1e-12) return [a[0], edgeY];
    const t = (edgeY - a[1]) / dy;
    return [roundCoord(a[0] + t * (b[0] - a[0])), roundCoord(edgeY)];
  };

  let pts: Pt2[] = [...ring];
  pts = clipAgainstEdge(pts, (p) => p[0] >= x0, intersectX(x0));
  pts = clipAgainstEdge(pts, (p) => p[0] <= x1, intersectX(x1));
  pts = clipAgainstEdge(pts, (p) => p[1] >= y0, intersectY(y0));
  pts = clipAgainstEdge(pts, (p) => p[1] <= y1, intersectY(y1));
  return cleanRing(pts);
}

/** 将线状河道（waterway=river/canal/stream）按给定宽度缓冲为简化水面多边形。 */
function bufferPolylineToPolygon(pts: readonly Pt2[], widthM: number): Pt2[] {
  if (pts.length < 2) return [];
  const half = Math.max(1.5, widthM * 0.5);
  const left: Pt2[] = [];
  const right: Pt2[] = [];
  for (let i = 0; i < pts.length; i += 1) {
    let dx: number;
    let dy: number;
    let miter = 1.0;
    if (i === 0) {
      dx = pts[1][0] - pts[0][0];
      dy = pts[1][1] - pts[0][1];
    } else if (i === pts.length - 1) {
      dx = pts[i][0] - pts[i - 1][0];
      dy = pts[i][1] - pts[i - 1][1];
    } else {
      const d1x = pts[i][0] - pts[i - 1][0];
      const d1y = pts[i][1] - pts[i - 1][1];
      const d2x = pts[i + 1][0] - pts[i][0];
      const d2y = pts[i + 1][1] - pts[i][1];
      const l1 = Math.hypot(d1x, d1y) || 1;
      const l2 = Math.hypot(d2x, d2y) || 1;
      dx = d1x / l1 + d2x / l2;
      dy = d1y / l1 + d2y / l2;
      const dot = (d1x / l1) * (d2x / l2) + (d1y / l1) * (d2y / l2);
      miter = Math.min(2.2, 1 / Math.max(0.45, Math.sqrt(Math.max(0, (1 + dot) * 0.5))));
    }
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * half * miter;
    const ny = (dx / len) * half * miter;
    left.push([roundCoord(pts[i][0] + nx), roundCoord(pts[i][1] + ny)]);
    right.push([roundCoord(pts[i][0] - nx), roundCoord(pts[i][1] - ny)]);
  }
  return cleanRing([...left, ...right.reverse()]);
}

/** 将 OSM multipolygon relation 的多段折线首尾连接为闭合多边形环列表。 */
function stitchOsmMemberWaysToRings(segments: Pt2[][]): Pt2[][] {
  const remaining = segments.map((s) => [...s]).filter((s) => s.length >= 2);
  const rings: Pt2[][] = [];
  const samePt = (a: Pt2, b: Pt2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.35;

  while (remaining.length > 0) {
    const chain = remaining.shift()!;
    let progressed = true;
    while (progressed && !(chain.length >= 4 && samePt(chain[0], chain[chain.length - 1]))) {
      progressed = false;
      const tail = chain[chain.length - 1];
      const head = chain[0];
      for (let i = 0; i < remaining.length; i += 1) {
        const seg = remaining[i];
        const segStart = seg[0];
        const segEnd = seg[seg.length - 1];
        if (samePt(tail, segStart)) {
          chain.push(...seg.slice(1));
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
        if (samePt(tail, segEnd)) {
          chain.push(...seg.slice(0, -1).reverse());
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
        if (samePt(head, segEnd)) {
          chain.unshift(...seg.slice(0, -1));
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
        if (samePt(head, segStart)) {
          chain.unshift(...seg.slice(1).reverse());
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
      }
    }
    const cleaned = cleanRing(chain);
    if (cleaned.length >= 3) rings.push(cleaned);
  }
  return rings;
}

function bboxIntersects(a: BBox2D, b: BBox2D, pad = 0): boolean {
  return !(
    a.maxX + pad < b.minX
    || a.minX - pad > b.maxX
    || a.maxY + pad < b.minY
    || a.minY - pad > b.maxY
  );
}

function bboxIntersectionArea(a: BBox2D, b: BBox2D): number {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return w > 0 && h > 0 ? w * h : 0;
}

function isPointInRing(x: number, y: number, ring: readonly Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const hit = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function isPointInPolygon(x: number, y: number, outer: readonly Pt2[], holes?: readonly Pt2[][]): boolean {
  if (!isPointInRing(x, y, outer)) return false;
  if (holes) {
    for (const h of holes) {
      if (h.length >= 3 && isPointInRing(x, y, h)) return false;
    }
  }
  return true;
}

function pointToSegmentDistance(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function pointToPolylineDistance(px: number, py: number, pts: readonly Pt2[]): number {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const d = pointToSegmentDistance(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (d < best) best = d;
  }
  return best;
}

function pointToPolygonDistance(px: number, py: number, outer: readonly Pt2[], holes?: readonly Pt2[][]): number {
  if (isPointInPolygon(px, py, outer, holes)) return 0;
  let best = Infinity;
  for (let i = 0; i < outer.length; i += 1) {
    const a = outer[i];
    const b = outer[(i + 1) % outer.length];
    const d = pointToSegmentDistance(px, py, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

function orientedRectRing(hero: GisBlenderHeroBuildingSpec): Pt2[] {
  const ang = (hero.yawDegrees * Math.PI) / 180;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const hx = hero.lengthMeters / 2;
  const hy = hero.widthMeters / 2;
  return [
    [-hx, -hy],
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
  ].map(([u, v]) => [roundCoord(hero.cx + u * ca - v * sa), roundCoord(hero.cy + u * sa + v * ca)]);
}

/** 用格点采样估算两个多边形的重叠面积比例（相对较小多边形），完全零外部几何库依赖。 */
function estimatePolygonOverlapRatio(
  outerA: readonly Pt2[],
  bboxA: BBox2D,
  outerB: readonly Pt2[],
  bboxB: BBox2D,
  minArea: number,
): number {
  if (!bboxIntersects(bboxA, bboxB)) return 0;
  const interBoxArea = bboxIntersectionArea(bboxA, bboxB);
  if (interBoxArea <= 0 || minArea <= 0) return 0;
  if (interBoxArea / minArea < 0.15) return 0;

  const ix0 = Math.max(bboxA.minX, bboxB.minX);
  const ix1 = Math.min(bboxA.maxX, bboxB.maxX);
  const iy0 = Math.max(bboxA.minY, bboxB.minY);
  const iy1 = Math.min(bboxA.maxY, bboxB.maxY);
  const gridN = 8;
  let hits = 0;
  for (let gx = 0; gx < gridN; gx += 1) {
    const px = ix0 + ((gx + 0.5) / gridN) * (ix1 - ix0);
    for (let gy = 0; gy < gridN; gy += 1) {
      const py = iy0 + ((gy + 0.5) / gridN) * (iy1 - iy0);
      if (isPointInRing(px, py, outerA) && isPointInRing(px, py, outerB)) {
        hits += 1;
      }
    }
  }
  const approxOverlapArea = (hits / (gridN * gridN)) * interBoxArea;
  return approxOverlapArea / minArea;
}

function parseNumericMeters(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(m|meter|meters|米)?$/i);
  if (!match) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

function inferBuildingHeight(
  props: Record<string, unknown>,
  areaM2: number,
  fallbackHeight: number,
  heightProperty?: string,
): number {
  const propKeys = [
    ...(heightProperty ? [heightProperty] : []),
    'height',
    'building:height',
    'elevation_height',
    'h',
  ];
  for (const key of propKeys) {
    const parsed = parseNumericMeters(props[key]);
    if (parsed !== null) return Math.max(2.5, Math.min(400, parsed));
  }
  const levelKeys = ['building:levels', 'levels', 'num_floors', 'floors'];
  for (const key of levelKeys) {
    const raw = props[key];
    const levels = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
    if (Number.isFinite(levels) && levels >= 1 && levels <= 120) {
      const isIndustrial = String(props.building ?? props.class ?? '').toLowerCase().includes('industrial')
        || String(props.building ?? '').toLowerCase().includes('warehouse');
      return Math.max(3, Math.min(400, Math.round(levels * (isIndustrial ? 5.2 : 3.2) * 10) / 10));
    }
  }
  if (areaM2 >= 1800) return Math.max(fallbackHeight, 12.5);
  if (areaM2 >= 600) return Math.max(fallbackHeight, 10.5);
  return Math.max(3.5, Math.min(200, fallbackHeight));
}

function inferBuildingCategory(
  props: Record<string, unknown>,
  areaM2: number,
  heightM: number,
): GisBlenderFeedBuilding['category'] {
  const tag = `${props.building ?? ''} ${props.bclass ?? ''} ${props.subtype ?? ''} ${props.landuse ?? ''} ${props.name ?? ''}`
    .toLowerCase();
  if (/(industrial|warehouse|factory|manufacture|workshop|厂房|车间|仓库|物流)/.test(tag)) {
    return 'industrial';
  }
  if (/(office|commercial|retail|hotel|mall|tower|研发|办公|大厦|商业)/.test(tag)) {
    return 'commercial';
  }
  if (/(residential|apartments|house|dormitory|住宅|小区|公寓|宿舍)/.test(tag)) {
    return 'residential';
  }
  if (areaM2 >= 1200 && heightM <= 18) return 'industrial';
  if (heightM >= 22) return 'commercial';
  return 'generic';
}

function inferRoofKind(
  props: Record<string, unknown>,
  category: GisBlenderFeedBuilding['category'],
  areaM2: number,
): 'flat' | 'gable' | 'hip' {
  const shape = String(props['roof:shape'] ?? props.roof_shape ?? '').toLowerCase();
  if (shape.includes('gabled') || shape === 'gable') return 'gable';
  if (shape.includes('hipped') || shape === 'hip' || shape.includes('pyramidal')) return 'hip';
  if (shape === 'flat') return 'flat';
  if (category === 'industrial' && areaM2 >= 400) return 'gable';
  return 'flat';
}

function classifyRoadSpec(props: Record<string, unknown>): {
  roadClass: GisBlenderFeedRoad['road_class'];
  widthM: number;
  elevationM: number;
} {
  const hw = String(props.highway ?? '').toLowerCase();
  const isBridge = props.bridge === 'yes' || props.bridge === true;
  if (isBridge) {
    return { roadClass: 'bridge', widthM: 10.0, elevationM: 1.8 };
  }
  if (/(motorway|trunk|primary)/.test(hw)) {
    return { roadClass: 'primary', widthM: 14.0, elevationM: 0.06 };
  }
  if (/(secondary|tertiary|unclassified|residential)/.test(hw)) {
    return { roadClass: 'secondary', widthM: 9.0, elevationM: 0.05 };
  }
  if (/(footway|path|cycleway|pedestrian|steps)/.test(hw)) {
    return { roadClass: 'footway', widthM: 3.0, elevationM: 0.04 };
  }
  return { roadClass: 'service', widthM: 6.0, elevationM: 0.05 };
}

function isInsideExcludeBox(
  cx: number,
  cy: number,
  bbox: BBox2D,
  excludeBoxes: readonly GisBlenderExcludeBox[],
): boolean {
  for (const box of excludeBoxes) {
    if (cx >= box.x0 && cx <= box.x1 && cy >= box.y0 && cy <= box.y1) {
      return true;
    }
    const inter = bboxIntersectionArea(bbox, {
      minX: box.x0,
      minY: box.y0,
      maxX: box.x1,
      maxY: box.y1,
    });
    const boxArea = Math.max(1e-6, (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY));
    if (inter / boxArea >= 0.45) return true;
  }
  return false;
}

/** 确定性伪随机数（Mulberry32），确保同一输入生成完全一致的树木点位分布。 */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

type RawPolygonCandidate = {
  id: string;
  name?: string;
  source: 'scene-vector' | 'overture' | 'osm';
  outer: Pt2[];
  holes?: Pt2[][];
  props: Record<string, unknown>;
  defaultHeightMeters: number;
  heightProperty?: string;
  forceKind?: 'building' | 'water' | 'barrier';
};

type RawPolylineCandidate = {
  id: string;
  name?: string;
  points: Pt2[];
  props: Record<string, unknown>;
  kind: 'road' | 'barrier';
};

function extractGeoJsonCandidates(
  geoJsonText: string,
  layerId: string,
  crs: GeoCoordinateSystem,
  enuAnchor: GeoAnchorLike,
  defaultHeightMeters: number,
  heightProperty: string | undefined,
  polygonMode: 'flat' | 'extrude' | 'light-wall-fence' | undefined,
  polygonsOut: RawPolygonCandidate[],
  linesOut: RawPolylineCandidate[],
  warnings: string[],
  sourceKind: 'scene-vector' | 'overture' = 'scene-vector',
): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(geoJsonText);
  } catch {
    warnings.push(`GeoJSON 图层 ${layerId} 解析失败，已跳过。`);
    return 0;
  }
  if (!parsed || typeof parsed !== 'object') return 0;

  const features: Array<{ geometry: Record<string, unknown>; properties: Record<string, unknown>; id?: unknown }> = [];
  const root = parsed as Record<string, unknown>;
  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) {
    for (const f of root.features) {
      if (f && typeof f === 'object' && (f as Record<string, unknown>).geometry) {
        const frec = f as Record<string, unknown>;
        features.push({
          geometry: frec.geometry as Record<string, unknown>,
          properties:
            frec.properties && typeof frec.properties === 'object'
              ? (frec.properties as Record<string, unknown>)
              : {},
          id: frec.id,
        });
      }
    }
  } else if (root.type === 'Feature' && root.geometry && typeof root.geometry === 'object') {
    features.push({
      geometry: root.geometry as Record<string, unknown>,
      properties:
        root.properties && typeof root.properties === 'object'
          ? (root.properties as Record<string, unknown>)
          : {},
      id: root.id,
    });
  } else if (typeof root.type === 'string' && root.coordinates) {
    features.push({ geometry: root, properties: {} });
  }

  let featureIndex = 0;
  const projectRing = (coords: unknown): Pt2[] => {
    if (!Array.isArray(coords)) return [];
    const pts: Pt2[] = [];
    for (const c of coords) {
      if (!Array.isArray(c) || c.length < 2) continue;
      const lon = Number(c[0]);
      const lat = Number(c[1]);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      pts.push(projectLonLatToEnu2D(enuAnchor, lon, lat, crs));
    }
    return cleanRing(pts);
  };

  for (const feat of features) {
    featureIndex += 1;
    const geom = feat.geometry;
    const props = feat.properties;
    const fid = `${layerId}_${String(feat.id ?? featureIndex)}`;
    const namesPrimary =
      props.names && typeof props.names === 'object'
        ? (props.names as Record<string, unknown>).primary
        : undefined;
    const rawName = typeof props.name === 'string' ? props.name : typeof namesPrimary === 'string' ? namesPrimary : '';
    const name = rawName.trim() ? rawName.trim() : undefined;
    const gtype = geom.type;

    const isWater =
      props._overture_type === 'water'
      || props.natural === 'water'
      || typeof props.water === 'string'
      || typeof props.waterway === 'string'
      || props.landuse === 'reservoir'
      || props.landuse === 'basin';
    const isBarrier = typeof props.barrier === 'string' || polygonMode === 'light-wall-fence';
    const hasExplicitBuildingTag =
      props._overture_type === 'building'
      || (typeof props.building === 'string' && props.building.toLowerCase() !== 'no')
      || props.building === true
      || typeof props.bclass === 'string'
      || parseNumericMeters(props.height) !== null
      || parseNumericMeters(props['building:height']) !== null
      || (heightProperty ? parseNumericMeters(props[heightProperty]) !== null : false)
      || Number.isFinite(Number(props['building:levels'] ?? props.levels ?? props.num_floors));
    // 当图层为平面贴地模式（如园区红线、绿化带、行政区划）且无建筑语义标签时，禁止强行挤出为建筑体块
    const isFlatNonBuildingArea = polygonMode === 'flat' && !hasExplicitBuildingTag && !isWater && !isBarrier;

    if (gtype === 'Polygon' && Array.isArray(geom.coordinates)) {
      const rings = geom.coordinates.map(projectRing).filter((r) => r.length >= 3);
      if (rings.length > 0) {
        if (isFlatNonBuildingArea) {
          continue;
        }
        if (isBarrier && !isWater && !props.building) {
          linesOut.push({
            id: fid,
            name,
            points: [...rings[0], rings[0][0]],
            props,
            kind: 'barrier',
          });
        } else {
          polygonsOut.push({
            id: fid,
            name,
            source: sourceKind,
            outer: ensureCcw(rings[0]),
            ...(rings.length > 1 ? { holes: rings.slice(1).map(ensureCw) } : {}),
            props,
            defaultHeightMeters,
            heightProperty,
            forceKind: isWater ? 'water' : 'building',
          });
        }
      }
    } else if (gtype === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      if (isFlatNonBuildingArea) {
        continue;
      }
      let partIdx = 0;
      for (const polyCoords of geom.coordinates) {
        if (!Array.isArray(polyCoords)) continue;
        partIdx += 1;
        const rings = polyCoords.map(projectRing).filter((r) => r.length >= 3);
        if (rings.length === 0) continue;
        if (isBarrier && !isWater && !props.building) {
          linesOut.push({
            id: `${fid}_p${partIdx}`,
            name,
            points: [...rings[0], rings[0][0]],
            props,
            kind: 'barrier',
          });
        } else {
          polygonsOut.push({
            id: `${fid}_p${partIdx}`,
            name,
            source: sourceKind,
            outer: ensureCcw(rings[0]),
            ...(rings.length > 1 ? { holes: rings.slice(1).map(ensureCw) } : {}),
            props,
            defaultHeightMeters,
            heightProperty,
            forceKind: isWater ? 'water' : 'building',
          });
        }
      }
    } else if (gtype === 'LineString' && Array.isArray(geom.coordinates)) {
      const pts = projectRing(geom.coordinates);
      if (pts.length >= 2) {
        linesOut.push({
          id: fid,
          name,
          points: pts,
          props,
          kind: isBarrier ? 'barrier' : 'road',
        });
      }
    } else if (gtype === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      let partIdx = 0;
      for (const lineCoords of geom.coordinates) {
        partIdx += 1;
        const pts = projectRing(lineCoords);
        if (pts.length >= 2) {
          linesOut.push({
            id: `${fid}_l${partIdx}`,
            name,
            points: pts,
            props,
            kind: isBarrier ? 'barrier' : 'road',
          });
        }
      }
    }
  }
  return features.length;
}

function extractOsmCandidates(
  osm: OsmOverpassResponse | null | undefined,
  enuAnchor: GeoAnchorLike,
  defaultHeightMeters: number,
  polygonsOut: RawPolygonCandidate[],
  linesOut: RawPolylineCandidate[],
): number {
  const elements = Array.isArray(osm?.elements) ? osm.elements : [];
  if (elements.length === 0) return 0;

  const nodeMap = new Map<number, { lat: number; lon: number }>();
  for (const el of elements) {
    if (el.type === 'node' && Number.isFinite(el.lat) && Number.isFinite(el.lon)) {
      nodeMap.set(el.id, { lat: el.lat, lon: el.lon });
    }
  }

  const isWaterTags = (tags: Record<string, string>): boolean =>
    tags.natural === 'water'
    || Boolean(tags.water)
    || tags.waterway === 'riverbank'
    || tags.landuse === 'reservoir'
    || tags.landuse === 'basin';

  let count = 0;
  for (const el of elements) {
    if (el.type === 'relation') {
      const tags = el.tags ?? {};
      const isBld = Boolean(tags.building && tags.building !== 'no');
      const isWat = isWaterTags(tags);
      if (!isBld && !isWat) continue;
      if (!Array.isArray(el.members) || el.members.length === 0) continue;

      const outerSegs: Pt2[][] = [];
      const innerSegs: Pt2[][] = [];
      for (const m of el.members) {
        if (m.type !== 'way' || !Array.isArray(m.geometry) || m.geometry.length < 2) continue;
        const seg = m.geometry
          .filter((g) => Number.isFinite(g.lat) && Number.isFinite(g.lon))
          .map((g) => projectLonLatToEnu2D(enuAnchor, g.lon, g.lat, 'WGS84'));
        if (seg.length < 2) continue;
        if (m.role === 'inner') innerSegs.push(seg);
        else outerSegs.push(seg);
      }

      const outerRings = stitchOsmMemberWaysToRings(outerSegs).map(ensureCcw);
      const innerRings = stitchOsmMemberWaysToRings(innerSegs).map(ensureCw);
      if (outerRings.length === 0) continue;
      const name = typeof tags.name === 'string' && tags.name.trim() ? tags.name.trim() : undefined;
      count += 1;

      for (let oi = 0; oi < outerRings.length; oi += 1) {
        const outer = outerRings[oi];
        const matchedHoles = innerRings.filter((hole) => {
          const [hx, hy] = ringCentroid(hole);
          return isPointInRing(hx, hy, outer);
        });
        polygonsOut.push({
          id: `osm_rel_${el.id}_${oi + 1}`,
          name,
          source: 'osm',
          outer,
          ...(matchedHoles.length > 0 ? { holes: matchedHoles } : {}),
          props: tags,
          defaultHeightMeters,
          forceKind: isWat ? 'water' : 'building',
        });
      }
      continue;
    }

    if (el.type !== 'way') continue;
    const tags = el.tags ?? {};
    let rawPts: Pt2[] = [];
    if (Array.isArray(el.geometry) && el.geometry.length >= 2) {
      rawPts = el.geometry
        .filter((g) => Number.isFinite(g.lat) && Number.isFinite(g.lon))
        .map((g) => projectLonLatToEnu2D(enuAnchor, g.lon, g.lat, 'WGS84'));
    } else if (Array.isArray(el.nodes) && el.nodes.length >= 2) {
      for (const nid of el.nodes) {
        const nd = nodeMap.get(nid);
        if (nd) rawPts.push(projectLonLatToEnu2D(enuAnchor, nd.lon, nd.lat, 'WGS84'));
      }
    }
    if (rawPts.length < 2) continue;

    const isClosed =
      rawPts.length >= 4
      && Math.hypot(
        rawPts[0][0] - rawPts[rawPts.length - 1][0],
        rawPts[0][1] - rawPts[rawPts.length - 1][1],
      ) < 0.25;

    const name = typeof tags.name === 'string' && tags.name.trim() ? tags.name.trim() : undefined;
    count += 1;

    if (tags.building && tags.building !== 'no') {
      const ring = cleanRing(rawPts);
      if (ring.length >= 3) {
        polygonsOut.push({
          id: `osm_way_${el.id}`,
          name,
          source: 'osm',
          outer: ensureCcw(ring),
          props: tags,
          defaultHeightMeters,
          forceKind: 'building',
        });
      }
    } else if (isWaterTags(tags)) {
      const ring = cleanRing(rawPts);
      if (ring.length >= 3) {
        polygonsOut.push({
          id: `osm_water_${el.id}`,
          name,
          source: 'osm',
          outer: ensureCcw(ring),
          props: tags,
          defaultHeightMeters: 1,
          forceKind: 'water',
        });
      }
    } else if (tags.waterway && /^(river|canal|stream|drain)$/.test(tags.waterway) && !isClosed) {
      const pts = cleanRing(rawPts);
      if (pts.length >= 2) {
        const defaultWidth = tags.waterway === 'river' ? 20 : tags.waterway === 'canal' ? 14 : 6;
        const widthM = Math.max(3, Math.min(80, parseNumericMeters(tags.width) ?? defaultWidth));
        const buffered = bufferPolylineToPolygon(pts, widthM);
        if (buffered.length >= 3) {
          polygonsOut.push({
            id: `osm_waterway_${el.id}`,
            name,
            source: 'osm',
            outer: ensureCcw(buffered),
            props: tags,
            defaultHeightMeters: 1,
            forceKind: 'water',
          });
        }
      }
    } else if (tags.highway) {
      const pts = cleanRing(rawPts);
      if (pts.length >= 2) {
        linesOut.push({
          id: `osm_road_${el.id}`,
          name,
          points: isClosed ? [...pts, pts[0]] : pts,
          props: tags,
          kind: 'road',
        });
      }
    } else if (tags.barrier && /(wall|fence|gate|hedge)/.test(tags.barrier)) {
      const pts = cleanRing(rawPts);
      if (pts.length >= 2) {
        linesOut.push({
          id: `osm_barrier_${el.id}`,
          name,
          points: isClosed ? [...pts, pts[0]] : pts,
          props: tags,
          kind: 'barrier',
        });
      }
    }
  }
  return count;
}

export type BuildSiteFeedInput = {
  config: GisBlenderModelingConfig;
  osmResponse?: OsmOverpassResponse | null;
  overtureGeoJsonInputs?: GisBlenderSceneVectorInput[];
  groundOrthoMeta?: GisBlenderGroundOrthoMeta | null;
  elevationBaseline?: GisBlenderElevationSummary | null;
};

export type BuildSiteFeedOutput = {
  feed: GisBlenderSiteFeed;
  warnings: string[];
};

/**
 * 构建完整 `<slug>_model_for_blender.json` 统一地理数据 Feed，
 * 包含 Step 3 全部确定性脏数据清洗与防穿模树木安全排除掩膜。
 */
export function buildGisBlenderSiteFeed(input: BuildSiteFeedInput): BuildSiteFeedOutput {
  const {
    config,
    osmResponse,
    overtureGeoJsonInputs = [],
    groundOrthoMeta,
    elevationBaseline = null,
  } = input;
  const warnings: string[] = [];
  const origin = buildSiteOriginMetadata(config.anchor, config.siteName, config.slug);
  const enuAnchor = createStandardEnuAnchor(config.anchor);

  const rawPolygons: RawPolygonCandidate[] = [];
  const rawLines: RawPolylineCandidate[] = [];
  let rawFeatureCount = 0;

  if (config.sourceMode === 'scene-vectors' || config.sourceMode === 'hybrid') {
    for (const vec of config.sceneVectorInputs) {
      rawFeatureCount += extractGeoJsonCandidates(
        vec.geoJsonText,
        vec.id,
        vec.crs,
        enuAnchor,
        vec.defaultHeightMeters ?? config.defaultBuildingHeightMeters,
        vec.heightProperty,
        vec.polygonMode,
        rawPolygons,
        rawLines,
        warnings,
        'scene-vector',
      );
    }
  }

  // Overture Maps / 外部导入 GeoJSON（来源既支持配置中的本地导入文件，也支持 Step 2 DuckDB 实时拉取）
  const combinedOvertureInputs = [
    ...(config.overtureGeoJsonInputs ?? []),
    ...overtureGeoJsonInputs,
  ];
  for (const ovt of combinedOvertureInputs) {
    rawFeatureCount += extractGeoJsonCandidates(
      ovt.geoJsonText,
      ovt.id,
      ovt.crs,
      enuAnchor,
      ovt.defaultHeightMeters ?? config.defaultBuildingHeightMeters,
      ovt.heightProperty,
      ovt.polygonMode,
      rawPolygons,
      rawLines,
      warnings,
      'overture',
    );
  }

  if (config.sourceMode === 'osm-overpass' || config.sourceMode === 'hybrid') {
    rawFeatureCount += extractOsmCandidates(
      osmResponse,
      enuAnchor,
      config.defaultBuildingHeightMeters,
      rawPolygons,
      rawLines,
    );
  }

  const radius = config.radiusMeters;
  const boundsEnu = groundOrthoMeta
    ? {
        x0: groundOrthoMeta.x0,
        x1: groundOrthoMeta.x1,
        y0: groundOrthoMeta.y0,
        y1: groundOrthoMeta.y1,
      }
    : {
        x0: -radius,
        x1: radius,
        y0: -radius,
        y1: radius,
      };

  const heroFootprints = config.heroBuildings.map((hero) => {
    const ring = orientedRectRing(hero);
    return {
      hero,
      ring,
      bbox: ringBounds(ring),
      area: hero.lengthMeters * hero.widthMeters,
    };
  });

  // 清洗计数
  let excludedByBoxCount = 0;
  let deduplicatedFragmentCount = 0;
  let droppedDegenerateCount = 0;

  const waters: GisBlenderFeedWater[] = [];
  const candidateBuildings: Array<{
    building: GisBlenderFeedBuilding;
    bbox: BBox2D;
    priority: number;
  }> = [];

  for (const poly of rawPolygons) {
    if (poly.outer.length < 3) {
      droppedDegenerateCount += 1;
      continue;
    }
    const areaM2 = Math.abs(signedRingArea(poly.outer));
    if (areaM2 < 4.0) {
      droppedDegenerateCount += 1;
      continue;
    }
    const bbox = ringBounds(poly.outer);
    // 严格在建图外扩范围内裁剪，防止超大远方要素拉坏包围盒
    const clipLimit = radius + Math.max(150, config.osmPaddingMeters);
    if (
      bbox.maxX < -clipLimit
      || bbox.minX > clipLimit
      || bbox.maxY < -clipLimit
      || bbox.minY > clipLimit
    ) {
      continue;
    }

    if (poly.forceKind === 'water') {
      // 将跨界河流/湖泊严格裁切至地面正射矩形内缩 1.0m 区域内，确保 Blender 稳定执行 Ground_Ortho 真挖孔
      const waterMargin = 1.0;
      const clippedOuter = clipRingToRect(
        poly.outer,
        boundsEnu.x0 + waterMargin,
        boundsEnu.y0 + waterMargin,
        boundsEnu.x1 - waterMargin,
        boundsEnu.y1 - waterMargin,
      );
      if (clippedOuter.length < 3) continue;
      const clippedArea = Math.abs(signedRingArea(clippedOuter));
      if (clippedArea < 6.0) continue;

      const clippedHoles: Pt2[][] = [];
      if (poly.holes) {
        for (const hole of poly.holes) {
          const ch = clipRingToRect(
            hole,
            boundsEnu.x0 + waterMargin + 0.5,
            boundsEnu.y0 + waterMargin + 0.5,
            boundsEnu.x1 - waterMargin - 0.5,
            boundsEnu.y1 - waterMargin - 0.5,
          );
          if (ch.length >= 3 && Math.abs(signedRingArea(ch)) >= 4.0) {
            clippedHoles.push(ensureCw(ch));
          }
        }
      }

      const depthM = Math.max(
        0.55,
        Math.min(1.8, clippedArea >= 2000 ? config.waterDepthMeters : config.waterDepthMeters * 0.72),
      );
      waters.push({
        id: poly.id,
        ...(poly.name ? { name: poly.name } : {}),
        outer: ensureCcw(clippedOuter),
        ...(clippedHoles.length > 0 ? { holes: clippedHoles } : {}),
        depth_m: Math.round(depthM * 100) / 100,
        area_m2: Math.round(clippedArea * 10) / 10,
      });
      continue;
    }

    const [cx, cy] = ringCentroid(poly.outer);

    // Step 3a: 拆迁空地历史幽灵旧房框剔除
    if (isInsideExcludeBox(cx, cy, bbox, config.excludeBoxes)) {
      excludedByBoxCount += 1;
      continue;
    }

    // Step 3b: 与 Hero 精细建筑重叠的底框自动去除防穿模
    let overlapsHero = false;
    for (const hf of heroFootprints) {
      const ratio = estimatePolygonOverlapRatio(
        poly.outer,
        bbox,
        hf.ring,
        hf.bbox,
        Math.min(areaM2, hf.area),
      );
      if (ratio >= 0.35) {
        overlapsHero = true;
        break;
      }
    }
    if (overlapsHero) {
      deduplicatedFragmentCount += 1;
      continue;
    }

    const heightM = inferBuildingHeight(
      poly.props,
      areaM2,
      poly.defaultHeightMeters,
      poly.heightProperty,
    );
    const category = inferBuildingCategory(poly.props, areaM2, heightM);
    const roofKind = inferRoofKind(poly.props, category, areaM2);
    const roofColor =
      typeof poly.props['roof:colour'] === 'string'
        ? poly.props['roof:colour']
        : typeof poly.props.roof_color === 'string'
          ? poly.props.roof_color
          : undefined;
    const facadeColor =
      typeof poly.props['building:colour'] === 'string'
        ? poly.props['building:colour']
        : typeof poly.props.facade_color === 'string'
          ? poly.props.facade_color
          : undefined;
    const building: GisBlenderFeedBuilding = {
      id: poly.id,
      ...(poly.name ? { name: poly.name } : {}),
      source: poly.source,
      category,
      outer: poly.outer,
      ...(poly.holes && poly.holes.length > 0 ? { holes: poly.holes } : {}),
      height_m: Math.round(heightM * 100) / 100,
      roof_kind: roofKind,
      ...(roofColor ? { roof_color: roofColor } : {}),
      ...(facadeColor ? { facade_color: facadeColor } : {}),
      area_m2: Math.round(areaM2 * 10) / 10,
      cx,
      cy,
    };

    // 场景矢量图层 > Overture Maps > OSM 公共数据，同类按面积从大到小保留完整主体
    const sourceScore = poly.source === 'scene-vector' ? 1000 : poly.source === 'overture' ? 600 : 0;
    const priority = sourceScore + (poly.name ? 100 : 0) + Math.min(500, areaM2 * 0.01);
    candidateBuildings.push({ building, bbox, priority });
  }

  // Step 3c: 多源重叠建筑碎片去重（高优先级先保留，低优先级重叠 >= 45% 视为碎片剔除）
  candidateBuildings.sort((a, b) => b.priority - a.priority);
  const keptBuildings: Array<{ building: GisBlenderFeedBuilding; bbox: BBox2D }> = [];
  for (const cand of candidateBuildings) {
    let duplicated = false;
    for (const kept of keptBuildings) {
      const minArea = Math.min(cand.building.area_m2, kept.building.area_m2);
      const ratio = estimatePolygonOverlapRatio(
        cand.building.outer,
        cand.bbox,
        kept.building.outer,
        kept.bbox,
        minArea,
      );
      if (ratio >= 0.45) {
        duplicated = true;
        break;
      }
    }
    if (duplicated) {
      deduplicatedFragmentCount += 1;
      continue;
    }
    keptBuildings.push({ building: cand.building, bbox: cand.bbox });
  }
  const buildings = keptBuildings.map((item) => item.building);

  // 道路与围墙
  const roads: GisBlenderFeedRoad[] = [];
  const barriers: GisBlenderFeedBarrier[] = [];
  for (const line of rawLines) {
    if (line.points.length < 2) continue;
    const bbox = ringBounds(line.points);
    const clipLimit = radius + Math.max(150, config.osmPaddingMeters);
    if (
      bbox.maxX < -clipLimit
      || bbox.minX > clipLimit
      || bbox.maxY < -clipLimit
      || bbox.minY > clipLimit
    ) {
      continue;
    }
    if (line.kind === 'barrier') {
      const h = parseNumericMeters(line.props.height) ?? 2.4;
      barriers.push({
        id: line.id,
        ...(line.name ? { name: line.name } : {}),
        height_m: Math.max(1.0, Math.min(12, h)),
        thickness_m: 0.28,
        points: line.points,
      });
    } else {
      const spec = classifyRoadSpec(line.props);
      roads.push({
        id: line.id,
        ...(line.name ? { name: line.name } : {}),
        road_class: spec.roadClass,
        width_m: spec.widthM,
        elevation_m: spec.elevationM,
        points: line.points,
      });
    }
  }

  // Step 3d: 构建防穿模树木安全排除掩膜（建筑 + Hero + 道路缓冲区 + 水体缓冲区 + 拆迁区外生成树木）
  const trees: GisBlenderFeedTree[] = [];
  if (config.generateTrees) {
    const rng = createSeededRng(hashSeed(`${config.slug}:${origin.origin_lat.toFixed(5)}:${origin.origin_lon.toFixed(5)}`));
    const spacing = Math.max(16, Math.round(34 / Math.sqrt(Math.max(0.2, config.treeDensity))));
    const margin = 18;
    const maxTrees = 320;
    const waterBBoxes = waters.map((w) => ({ water: w, bbox: ringBounds(w.outer) }));
    const roadBBoxes = roads.map((r) => ({ road: r, bbox: ringBounds(r.points) }));

    const isSafeTreeSpot = (tx: number, ty: number): boolean => {
      // 排除拆迁区
      for (const ex of config.excludeBoxes) {
        if (tx >= ex.x0 - 2 && tx <= ex.x1 + 2 && ty >= ex.y0 - 2 && ty <= ex.y1 + 2) return false;
      }
      // 排除 Hero 建筑 + 4.5m 安全缓冲
      for (const hf of heroFootprints) {
        if (
          tx >= hf.bbox.minX - 5
          && tx <= hf.bbox.maxX + 5
          && ty >= hf.bbox.minY - 5
          && ty <= hf.bbox.maxY + 5
        ) {
          if (pointToPolygonDistance(tx, ty, hf.ring) < 4.5) return false;
        }
      }
      // 排除普通建筑 + 4.0m 安全缓冲
      for (const kb of keptBuildings) {
        if (
          tx >= kb.bbox.minX - 4.5
          && tx <= kb.bbox.maxX + 4.5
          && ty >= kb.bbox.minY - 4.5
          && ty <= kb.bbox.maxY + 4.5
        ) {
          if (pointToPolygonDistance(tx, ty, kb.building.outer, kb.building.holes) < 4.0) {
            return false;
          }
        }
      }
      // 排除水体 + 3.0m 安全缓冲
      for (const wb of waterBBoxes) {
        if (
          tx >= wb.bbox.minX - 3.5
          && tx <= wb.bbox.maxX + 3.5
          && ty >= wb.bbox.minY - 3.5
          && ty <= wb.bbox.maxY + 3.5
        ) {
          if (pointToPolygonDistance(tx, ty, wb.water.outer, wb.water.holes) < 3.0) {
            return false;
          }
        }
      }
      // 排除道路 + 半宽 + 2.5m 安全缓冲
      for (const rb of roadBBoxes) {
        const pad = rb.road.width_m * 0.5 + 2.5;
        if (
          tx >= rb.bbox.minX - pad
          && tx <= rb.bbox.maxX + pad
          && ty >= rb.bbox.minY - pad
          && ty <= rb.bbox.maxY + pad
        ) {
          if (pointToPolylineDistance(tx, ty, rb.road.points) < pad) return false;
        }
      }
      return true;
    };

    for (
      let gx = boundsEnu.x0 + margin;
      gx <= boundsEnu.x1 - margin && trees.length < maxTrees;
      gx += spacing
    ) {
      for (
        let gy = boundsEnu.y0 + margin;
        gy <= boundsEnu.y1 - margin && trees.length < maxTrees;
        gy += spacing
      ) {
        const jx = gx + (rng() - 0.5) * spacing * 0.65;
        const jy = gy + (rng() - 0.5) * spacing * 0.65;
        if (Math.hypot(jx, jy) > radius * 0.96) continue;
        if (!isSafeTreeSpot(jx, jy)) continue;
        const variant = (Math.floor(rng() * 3) % 3) as 0 | 1 | 2;
        trees.push({
          x: roundCoord(jx),
          y: roundCoord(jy),
          trunk_h: Math.round((2.6 + rng() * 1.4) * 100) / 100,
          crown_r: Math.round((2.8 + rng() * 1.8) * 100) / 100,
          crown_h: Math.round((4.5 + rng() * 2.8) * 100) / 100,
          variant,
        });
      }
    }
  }

  // 计算最高建筑高度并生成高空正射中文标注（统一抬升至最高建筑之上，Blender 内强制 visible_shadow=False）
  let maxBuildingHeight = 12;
  for (const b of buildings) {
    if (b.height_m > maxBuildingHeight) maxBuildingHeight = b.height_m;
  }
  for (const h of config.heroBuildings) {
    if (h.ridgeHeightMeters > maxBuildingHeight) maxBuildingHeight = h.ridgeHeightMeters;
  }
  const labelZ = Math.round((Math.max(45, maxBuildingHeight + 18)) * 10) / 10;

  const labels: GisBlenderFeedLabel[] = [];
  if (config.includeTopOrthoLabels) {
    labels.push({
      text: config.siteName,
      x: 0,
      y: 0,
      z: labelZ + 6,
    });
    for (const h of config.heroBuildings.slice(0, 8)) {
      labels.push({
        text: h.name,
        x: h.cx,
        y: h.cy,
        z: labelZ,
      });
    }
    for (const b of buildings) {
      if (labels.length >= 16) break;
      if (b.name && b.area_m2 >= 300) {
        labels.push({
          text: b.name,
          x: b.cx,
          y: b.cy,
          z: labelZ,
        });
      }
    }
  }

  const stats: GisBlenderFeedStats = {
    rawFeatureCount,
    buildingCount: buildings.length,
    heroBuildingCount: config.heroBuildings.length,
    roadCount: roads.length,
    waterCount: waters.length,
    barrierCount: barriers.length,
    treeCount: trees.length,
    signCount:
      config.signs.length + config.heroBuildings.filter((h) => Boolean(h.signText?.trim())).length,
    excludedByBoxCount,
    deduplicatedFragmentCount,
    droppedDegenerateCount,
    maxBuildingHeightMeters: Math.round(maxBuildingHeight * 10) / 10,
  };

  if (buildings.length === 0 && config.heroBuildings.length === 0) {
    warnings.push('当前范围内未采集到建筑面要素；将生成地面正射底图与道路/水体基底，建议补充场景 GeoJSON、切换 OSM 采集或添加核心建筑。');
  }

  const feed: GisBlenderSiteFeed = {
    version: 1,
    slug: config.slug,
    site_name: config.siteName,
    generated_at: new Date().toISOString(),
    origin,
    bounds_enu: boundsEnu,
    ground_ortho: groundOrthoMeta ?? null,
    ...(elevationBaseline ? { elevation_baseline: elevationBaseline } : {}),
    buildings,
    hero_buildings: config.heroBuildings,
    roads,
    waters,
    barriers,
    trees,
    signs_3d: config.signs,
    labels,
    options: {
      lighting_mode: config.lightingMode,
      render_preset: config.renderPreset,
      include_top_ortho_labels: config.includeTopOrthoLabels,
      water_depth_m: config.waterDepthMeters,
    },
    stats,
  };

  return { feed, warnings };
}

/** 构造供前端 2D ENU 网格交互地图使用的轻量几何快照（避免大场景 IPC 负载过大）。 */
export function buildGisBlenderPreviewGeometry(feed: GisBlenderSiteFeed): GisBlenderPreviewGeometry {
  return {
    boundsEnu: feed.bounds_enu,
    buildings: feed.buildings.slice(0, 600).map((b) => ({
      id: b.id,
      ...(b.name ? { name: b.name } : {}),
      category: b.category,
      outer: b.outer.slice(0, 48),
      height_m: b.height_m,
    })),
    waters: feed.waters.slice(0, 120).map((w) => ({
      id: w.id,
      ...(w.name ? { name: w.name } : {}),
      outer: w.outer.slice(0, 96),
    })),
    roads: feed.roads.slice(0, 400).map((r) => ({
      id: r.id,
      road_class: r.road_class,
      width_m: r.width_m,
      points: r.points.slice(0, 64),
    })),
    barriers: feed.barriers.slice(0, 150).map((bar) => ({
      id: bar.id,
      points: bar.points.slice(0, 64),
    })),
    trees: feed.trees.slice(0, 320).map((t) => ({
      x: t.x,
      y: t.y,
      crown_r: t.crown_r,
    })),
  };
}
