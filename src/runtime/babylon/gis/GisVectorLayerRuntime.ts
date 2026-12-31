import { Constants } from '@babylonjs/core/Engines/constants.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { geoToLocalMeters, type GeoAnchorLike, type GeoCoordinateSystem } from '../../../../electron/shared/geoTransform.ts';
import type {
  GisGeoAnchor,
  GisVectorLayerConfig,
  GisVectorLayerStyle,
} from '../../../../electron/shared/sceneGisContract.ts';
import { resolveGisRuntimeUrl } from '../../../../electron/shared/gisRuntimeUrl.ts';
import { resolveRuntimeAssetUrl } from '../../assets/editorAssetUrl.ts';
import { isPointInGeofencePolygon, type GeofencePolygon } from './gisGeofenceEvaluator.ts';

export type ProjectedPoint2D = {
  readonly x: number;
  readonly z: number;
};

export type ProjectedGeoPointFeature = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly properties: Record<string, unknown>;
};

export type ProjectedGeoLineFeature = {
  readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[];
  readonly properties: Record<string, unknown>;
};

export type ProjectedGeoPolygonFeature = {
  readonly outer: readonly ProjectedPoint2D[];
  readonly holes: readonly (readonly ProjectedPoint2D[])[];
  readonly properties: Record<string, unknown>;
};

export type ProjectedGeoJsonData = {
  readonly points: readonly ProjectedGeoPointFeature[];
  readonly lines: readonly ProjectedGeoLineFeature[];
  readonly polygons: readonly ProjectedGeoPolygonFeature[];
  readonly totalVertices: number;
};

export type GisVectorLayerStatus = {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly error: string | null;
  readonly pointCount: number;
  readonly lineCount: number;
  readonly polygonCount: number;
  readonly labelCount: number;
  readonly truncatedLabelCount: number;
};

export type GisVectorRuntimeMetrics = {
  readonly layerCount: number;
  readonly visibleLayerCount: number;
  readonly totalPoints: number;
  readonly totalLines: number;
  readonly totalPolygons: number;
  readonly totalLabels: number;
  readonly totalTruncatedLabels: number;
  readonly layers: readonly GisVectorLayerStatus[];
};

export type GisVectorWorldBounds = {
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly radiusMeters: number;
};

export type GisVectorPickedFeature = {
  readonly layerId: string;
  readonly layerName: string;
  readonly featureKind: 'point' | 'line' | 'polygon';
  readonly properties: Readonly<Record<string, unknown>>;
  readonly localMeters: { readonly x: number; readonly y: number; readonly z: number };
};

export type GisVectorLayerRuntimeOptions = {
  readonly fetchText?: (url: string, signal: AbortSignal) => Promise<string>;
  readonly pageBaseUrl?: string;
  readonly platformBaseUrl?: string;
  readonly onBoundsChanged?: () => void;
};

type LabelBillboardEntry = {
  readonly mesh: Mesh;
  readonly basePosition: Vector3;
  readonly baseWidth: number;
  readonly baseHeight: number;
};

type ManagedVectorLayer = {
  config: GisVectorLayerConfig;
  anchor: GisGeoAnchor;
  dataSignature: string;
  styleSignature: string;
  root: TransformNode;
  meshes: Array<Mesh | LinesMesh>;
  materials: Material[];
  textures: DynamicTexture[];
  wallMaterials: ShaderMaterial[];
  labelBillboards: LabelBillboardEntry[];
  abortController: AbortController | null;
  phase: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  projectedData: ProjectedGeoJsonData | null;
  pointCount: number;
  lineCount: number;
  polygonCount: number;
  labelCount: number;
  truncatedLabelCount: number;
  polygons: ProjectedGeoPolygonFeature[];
  worldBounds: GisVectorWorldBounds | null;
  hasStartedLoad: boolean;
};

const MAX_GEOJSON_VERTICES = 200_000;
const MAX_GEOJSON_DEPTH = 8;
const MAX_POINT_LABELS = 128;
const MAX_EARCLIP_RING_VERTICES = 256;

const GIS_WALL_VERTEX_SHADER = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 worldViewProjection;
varying vec2 vWallUv;
void main() {
  vWallUv = uv;
  gl_Position = worldViewProjection * vec4(position, 1.0);
}`;

const GIS_WALL_FRAGMENT_SHADER = `
precision highp float;
varying vec2 vWallUv;
uniform vec3 wallColor;
uniform float wallOpacity;
uniform float flowPhase;
void main() {
  float h = clamp(vWallUv.y, 0.0, 1.0);
  float heightFade = pow(1.0 - h, 1.5);
  float baseGlow = exp(-h * 16.0);
  float flowBand = pow(0.5 + 0.5 * cos((h * 3.0 - flowPhase) * 6.28318530718), 10.0);
  float alpha = wallOpacity * heightFade * (0.35 + 0.45 * baseGlow + 0.20 * flowBand);
  if (alpha <= 0.005) discard;
  vec3 col = wallColor * (0.95 + 0.75 * baseGlow + 0.45 * flowBand);
  gl_FragColor = vec4(col, alpha);
}`;

function signedArea2D(ring: readonly ProjectedPoint2D[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.x * b.z - b.x * a.z;
  }
  return sum * 0.5;
}

function cleanRing2D(raw: readonly ProjectedPoint2D[]): ProjectedPoint2D[] {
  const out: ProjectedPoint2D[] = [];
  for (const pt of raw) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.z - prev.z) > 1e-5) {
      out.push(pt);
    }
  }
  if (out.length >= 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.z - last.z) <= 1e-5) {
      out.pop();
    }
  }
  return out;
}

function pointToSegmentDistanceSq2D(
  p: ProjectedPoint2D,
  a: ProjectedPoint2D,
  b: ProjectedPoint2D,
): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-12) {
    return (p.x - a.x) * (p.x - a.x) + (p.z - a.z) * (p.z - a.z);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq));
  const px = a.x + t * dx;
  const pz = a.z + t * dz;
  return (p.x - px) * (p.x - px) + (p.z - pz) * (p.z - pz);
}

function simplifyPolylineDouglasPeucker(
  points: readonly ProjectedPoint2D[],
  tolerance: number,
): ProjectedPoint2D[] {
  if (points.length <= 2) return [...points];
  const tolSq = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    let maxDistSq = -1;
    let maxIdx = -1;
    const a = points[start];
    const b = points[end];
    for (let i = start + 1; i < end; i += 1) {
      const dSq = pointToSegmentDistanceSq2D(points[i], a, b);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxIdx > start && maxDistSq > tolSq) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: ProjectedPoint2D[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

/**
 * 对超大多边形环执行 Douglas-Peucker 安全抽稀，保证耳切三角化顶点上限在安全范围内，
 * 防止数千顶点行政边界触发 $O(N^3)$ 卡死主线程。
 */
export function simplifyPolygonRingForTriangulation(
  ring: readonly ProjectedPoint2D[],
  maxVertices = MAX_EARCLIP_RING_VERTICES,
): ProjectedPoint2D[] {
  const cleaned = cleanRing2D(ring);
  const limit = Math.max(16, Math.floor(maxVertices));
  if (cleaned.length <= limit) return cleaned;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const pt of cleaned) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }
  const diag = Math.max(1e-3, Math.hypot(maxX - minX, maxZ - minZ));
  const closed = [...cleaned, cleaned[0]];

  let tolerance = diag * 0.0005;
  let current = cleaned;
  for (let pass = 0; pass < 10 && current.length > limit; pass += 1) {
    const simplified = cleanRing2D(simplifyPolylineDouglasPeucker(closed, tolerance));
    if (simplified.length >= 3) {
      current = simplified;
    }
    tolerance *= 2.1;
  }

  if (current.length <= limit) return current;
  // 极端退化兜底：均匀步进采样至 limit 点
  const sampled: ProjectedPoint2D[] = [];
  const step = current.length / limit;
  for (let i = 0; i < limit; i += 1) {
    sampled.push(current[Math.floor(i * step)]);
  }
  return cleanRing2D(sampled);
}

function ensureWinding(ring: readonly ProjectedPoint2D[], ccw: boolean): ProjectedPoint2D[] {
  const area = signedArea2D(ring);
  const isCcw = area > 0;
  return isCcw === ccw ? [...ring] : [...ring].reverse();
}

function cross2D(a: ProjectedPoint2D, b: ProjectedPoint2D, c: ProjectedPoint2D): number {
  return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
}

function isPointInTriangle2D(
  p: ProjectedPoint2D,
  a: ProjectedPoint2D,
  b: ProjectedPoint2D,
  c: ProjectedPoint2D,
): boolean {
  const c1 = cross2D(a, b, p);
  const c2 = cross2D(b, c, p);
  const c3 = cross2D(c, a, p);
  const hasNeg = c1 < -1e-9 || c2 < -1e-9 || c3 < -1e-9;
  const hasPos = c1 > 1e-9 || c2 > 1e-9 || c3 > 1e-9;
  return !(hasNeg && hasPos);
}

function findRightmostVertexIndex(ring: readonly ProjectedPoint2D[]): number {
  let best = 0;
  for (let i = 1; i < ring.length; i += 1) {
    if (ring[i].x > ring[best].x || (ring[i].x === ring[best].x && ring[i].z > ring[best].z)) {
      best = i;
    }
  }
  return best;
}

/** 将内洞通过可见桥接边合并入外环（Eberly 经典无交桥接算法），形成单环供耳切法剖分。 */
function mergeHolesIntoOuterRing(
  outerCCW: readonly ProjectedPoint2D[],
  holesCW: readonly (readonly ProjectedPoint2D[])[],
): ProjectedPoint2D[] {
  let ring = [...outerCCW];
  const sortedHoles = [...holesCW]
    .filter((h) => h.length >= 3)
    .map((hole) => {
      const rightmostIdx = findRightmostVertexIndex(hole);
      return { hole, rightmostIdx, maxX: hole[rightmostIdx].x };
    })
    .sort((a, b) => b.maxX - a.maxX);

  for (const { hole, rightmostIdx } of sortedHoles) {
    const holePt = hole[rightmostIdx];
    let bestIntersectX = Number.POSITIVE_INFINITY;
    let bestEdgeStartIdx = -1;

    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if ((a.z <= holePt.z && b.z >= holePt.z) || (b.z <= holePt.z && a.z >= holePt.z)) {
        if (Math.abs(a.z - b.z) < 1e-12) continue;
        const t = (holePt.z - a.z) / (b.z - a.z);
        if (t < 0 || t > 1) continue;
        const ix = a.x + t * (b.x - a.x);
        if (ix >= holePt.x - 1e-9 && ix < bestIntersectX) {
          bestIntersectX = ix;
          bestEdgeStartIdx = i;
        }
      }
    }

    let bridgeIdx = 0;
    if (bestEdgeStartIdx >= 0) {
      const a = ring[bestEdgeStartIdx];
      const b = ring[(bestEdgeStartIdx + 1) % ring.length];
      const intersectPt = { x: bestIntersectX, z: holePt.z };
      const hitA = Math.hypot(a.x - intersectPt.x, a.z - intersectPt.z) < 1e-7;
      const hitB = Math.hypot(b.x - intersectPt.x, b.z - intersectPt.z) < 1e-7;
      const candidateIdx = hitA
        ? bestEdgeStartIdx
        : hitB
          ? (bestEdgeStartIdx + 1) % ring.length
          : a.x >= b.x
            ? bestEdgeStartIdx
            : (bestEdgeStartIdx + 1) % ring.length;
      const candidate = ring[candidateIdx];

      let bestReflexIdx = candidateIdx;
      let bestAngle = Number.POSITIVE_INFINITY;
      let bestDistSq = Number.POSITIVE_INFINITY;
      if (!hitA && !hitB) {
        for (let i = 0; i < ring.length; i += 1) {
          if (i === candidateIdx) continue;
          const p = ring[i];
          if (p.x < holePt.x - 1e-9) continue;
          if (Math.hypot(p.x - candidate.x, p.z - candidate.z) < 1e-7) continue;
          const prev = ring[(i - 1 + ring.length) % ring.length];
          const next = ring[(i + 1) % ring.length];
          if (cross2D(prev, p, next) >= 1e-9) continue;
          if (isPointInTriangle2D(p, holePt, intersectPt, candidate)) {
            const angle = Math.abs(Math.atan2(p.z - holePt.z, p.x - holePt.x));
            const distSq = (p.x - holePt.x) * (p.x - holePt.x) + (p.z - holePt.z) * (p.z - holePt.z);
            if (angle < bestAngle - 1e-9 || (Math.abs(angle - bestAngle) <= 1e-9 && distSq < bestDistSq)) {
              bestAngle = angle;
              bestDistSq = distSq;
              bestReflexIdx = i;
            }
          }
        }
      }
      bridgeIdx = bestReflexIdx;
    } else {
      let minDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < ring.length; i += 1) {
        const d = Math.hypot(ring[i].x - holePt.x, ring[i].z - holePt.z);
        if (d < minDist) {
          minDist = d;
          bridgeIdx = i;
        }
      }
    }

    const rotatedHole: ProjectedPoint2D[] = [];
    for (let k = 0; k < hole.length; k += 1) {
      rotatedHole.push(hole[(rightmostIdx + k) % hole.length]);
    }

    ring = [
      ...ring.slice(0, bridgeIdx + 1),
      ...rotatedHole,
      hole[rightmostIdx],
      ring[bridgeIdx],
      ...ring.slice(bridgeIdx + 1),
    ];
  }

  return ring;
}

/**
 * 纯 TypeScript 零依赖带洞多边形耳切三角剖分（Ear Clipping，含超大多边形 Douglas-Peucker 安全抽稀）。
 * 返回合并后的 2D 顶点列表与 CCW 三角形索引数组（每 3 个一组）。
 */
export function triangulatePolygonWithHoles(
  outerRing: readonly ProjectedPoint2D[],
  holes: readonly (readonly ProjectedPoint2D[])[] = [],
): { vertices: ProjectedPoint2D[]; indices: number[] } {
  const cleanedOuter = simplifyPolygonRingForTriangulation(outerRing, MAX_EARCLIP_RING_VERTICES);
  if (cleanedOuter.length < 3 || Math.abs(signedArea2D(cleanedOuter)) < 1e-8) {
    return { vertices: [], indices: [] };
  }

  const outerCCW = ensureWinding(cleanedOuter, true);
  const cleanHolesCW = holes
    .map((h) => simplifyPolygonRingForTriangulation(h, Math.max(32, Math.floor(MAX_EARCLIP_RING_VERTICES * 0.5))))
    .filter((h) => h.length >= 3 && Math.abs(signedArea2D(h)) >= 1e-8)
    .map((h) => ensureWinding(h, false));

  const merged = cleanHolesCW.length > 0
    ? mergeHolesIntoOuterRing(outerCCW, cleanHolesCW)
    : outerCCW;

  const remaining: number[] = merged.map((_, i) => i);
  const indices: number[] = [];
  let guard = remaining.length * remaining.length + 16;

  while (remaining.length > 3 && guard > 0) {
    guard -= 1;
    let earFound = false;

    for (let i = 0; i < remaining.length; i += 1) {
      const prevIdx = remaining[(i - 1 + remaining.length) % remaining.length];
      const currIdx = remaining[i];
      const nextIdx = remaining[(i + 1) % remaining.length];
      const a = merged[prevIdx];
      const b = merged[currIdx];
      const c = merged[nextIdx];

      if (cross2D(a, b, c) <= 1e-10) continue;

      let containsOther = false;
      for (let j = 0; j < remaining.length; j += 1) {
        const testIdx = remaining[j];
        if (testIdx === prevIdx || testIdx === currIdx || testIdx === nextIdx) continue;
        const p = merged[testIdx];
        if (
          (Math.abs(p.x - a.x) < 1e-9 && Math.abs(p.z - a.z) < 1e-9)
          || (Math.abs(p.x - b.x) < 1e-9 && Math.abs(p.z - b.z) < 1e-9)
          || (Math.abs(p.x - c.x) < 1e-9 && Math.abs(p.z - c.z) < 1e-9)
        ) {
          continue;
        }
        if (isPointInTriangle2D(p, a, b, c)) {
          containsOther = true;
          break;
        }
      }

      if (!containsOther) {
        indices.push(prevIdx, currIdx, nextIdx);
        remaining.splice(i, 1);
        earFound = true;
        break;
      }
    }

    if (!earFound) {
      let bestRemove = 0;
      let minAbsArea = Number.POSITIVE_INFINITY;
      for (let i = 0; i < remaining.length; i += 1) {
        const prevIdx = remaining[(i - 1 + remaining.length) % remaining.length];
        const currIdx = remaining[i];
        const nextIdx = remaining[(i + 1) % remaining.length];
        const area = Math.abs(cross2D(merged[prevIdx], merged[currIdx], merged[nextIdx]));
        if (area < minAbsArea) {
          minAbsArea = area;
          bestRemove = i;
        }
      }
      const prevIdx = remaining[(bestRemove - 1 + remaining.length) % remaining.length];
      const currIdx = remaining[bestRemove];
      const nextIdx = remaining[(bestRemove + 1) % remaining.length];
      if (minAbsArea > 1e-10) {
        indices.push(prevIdx, currIdx, nextIdx);
      }
      remaining.splice(bestRemove, 1);
    }
  }

  if (remaining.length === 3) {
    indices.push(remaining[0], remaining[1], remaining[2]);
  }

  return { vertices: merged, indices };
}

function isValidCoord(value: unknown): value is readonly [number, number, ...number[]] {
  return (
    Array.isArray(value)
    && value.length >= 2
    && typeof value[0] === 'number' && Number.isFinite(value[0])
    && typeof value[1] === 'number' && Number.isFinite(value[1])
  );
}

/**
 * 解析并投影标准 GeoJSON（支持 FeatureCollection / Feature / Geometry），
 * 强制限制顶点数与嵌套深度防止异常文件阻塞渲染线程。
 */
export function parseAndProjectGeoJson(
  input: string | Record<string, unknown>,
  anchor: GeoAnchorLike,
  sourceCrs: GeoCoordinateSystem,
): ProjectedGeoJsonData {
  const parsed = typeof input === 'string' ? JSON.parse(input) : input;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('GeoJSON 根节点必须是 JSON 对象。');
  }

  const points: ProjectedGeoPointFeature[] = [];
  const lines: ProjectedGeoLineFeature[] = [];
  const polygons: ProjectedGeoPolygonFeature[] = [];
  let totalVertices = 0;

  const projectCoord = (coord: readonly [number, number, ...number[]]) => {
    totalVertices += 1;
    if (totalVertices > MAX_GEOJSON_VERTICES) {
      throw new Error(`GeoJSON 顶点数超过安全上限（${MAX_GEOJSON_VERTICES}）。`);
    }
    const alt = typeof coord[2] === 'number' && Number.isFinite(coord[2])
      ? coord[2]
      : anchor.altitudeMeters;
    return geoToLocalMeters(anchor, {
      longitude: coord[0],
      latitude: coord[1],
      altitudeMeters: alt,
      crs: sourceCrs,
    });
  };

  const projectRing2D = (ring: unknown): ProjectedPoint2D[] => {
    if (!Array.isArray(ring)) return [];
    const pts: ProjectedPoint2D[] = [];
    for (const coord of ring) {
      if (!isValidCoord(coord)) continue;
      const p = projectCoord(coord);
      pts.push({ x: p.x, z: p.z });
    }
    return cleanRing2D(pts);
  };

  const visitGeometry = (
    geometry: unknown,
    properties: Record<string, unknown>,
    depth: number,
  ): void => {
    if (depth > MAX_GEOJSON_DEPTH) {
      throw new Error(`GeoJSON 几何嵌套层级超过安全上限（${MAX_GEOJSON_DEPTH}）。`);
    }
    if (!geometry || typeof geometry !== 'object') return;
    const g = geometry as Record<string, unknown>;
    const type = g.type;

    if (type === 'Point') {
      if (isValidCoord(g.coordinates)) {
        const p = projectCoord(g.coordinates);
        points.push({ x: p.x, y: p.y, z: p.z, properties });
      }
      return;
    }

    if (type === 'MultiPoint' && Array.isArray(g.coordinates)) {
      for (const coord of g.coordinates) {
        if (!isValidCoord(coord)) continue;
        const p = projectCoord(coord);
        points.push({ x: p.x, y: p.y, z: p.z, properties });
      }
      return;
    }

    if (type === 'LineString' && Array.isArray(g.coordinates)) {
      const pts = g.coordinates.filter(isValidCoord).map(projectCoord);
      if (pts.length >= 2) lines.push({ points: pts, properties });
      return;
    }

    if (type === 'MultiLineString' && Array.isArray(g.coordinates)) {
      for (const line of g.coordinates) {
        if (!Array.isArray(line)) continue;
        const pts = line.filter(isValidCoord).map(projectCoord);
        if (pts.length >= 2) lines.push({ points: pts, properties });
      }
      return;
    }

    if (type === 'Polygon' && Array.isArray(g.coordinates) && g.coordinates.length > 0) {
      const outer = projectRing2D(g.coordinates[0]);
      if (outer.length >= 3) {
        const holes = g.coordinates.slice(1).map(projectRing2D).filter((h) => h.length >= 3);
        polygons.push({ outer, holes, properties });
      }
      return;
    }

    if (type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
      for (const poly of g.coordinates) {
        if (!Array.isArray(poly) || poly.length === 0) continue;
        const outer = projectRing2D(poly[0]);
        if (outer.length >= 3) {
          const holes = poly.slice(1).map(projectRing2D).filter((h) => h.length >= 3);
          polygons.push({ outer, holes, properties });
        }
      }
      return;
    }

    if (type === 'GeometryCollection' && Array.isArray(g.geometries)) {
      for (const child of g.geometries) {
        visitGeometry(child, properties, depth + 1);
      }
    }
  };

  const root = parsed as Record<string, unknown>;
  if (root.type === 'FeatureCollection' && Array.isArray(root.features)) {
    for (const feature of root.features) {
      if (!feature || typeof feature !== 'object') continue;
      const f = feature as Record<string, unknown>;
      const props = f.properties && typeof f.properties === 'object' && !Array.isArray(f.properties)
        ? (f.properties as Record<string, unknown>)
        : {};
      visitGeometry(f.geometry, props, 0);
    }
  } else if (root.type === 'Feature') {
    const props = root.properties && typeof root.properties === 'object' && !Array.isArray(root.properties)
      ? (root.properties as Record<string, unknown>)
      : {};
    visitGeometry(root.geometry, props, 0);
  } else {
    visitGeometry(root, {}, 0);
  }

  return { points, lines, polygons, totalVertices };
}

function readExtrudeHeight(
  properties: Record<string, unknown>,
  style: GisVectorLayerStyle,
): number {
  const key = style.extrudeHeightProperty;
  if (key && key in properties) {
    const raw = properties[key];
    const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
    if (Number.isFinite(parsed) && parsed > 0.1) {
      return Math.min(1000, parsed);
    }
  }
  return style.defaultExtrudeHeightMeters;
}

function computeProjectedDataBounds(
  data: ProjectedGeoJsonData,
  elevationOffsetMeters: number,
  style: GisVectorLayerStyle,
): GisVectorWorldBounds | null {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let hasAny = false;

  const include = (x: number, y: number, z: number): void => {
    hasAny = true;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (const pt of data.points) {
    include(pt.x, pt.y + elevationOffsetMeters, pt.z);
  }
  for (const line of data.lines) {
    for (const pt of line.points) {
      include(pt.x, pt.y + elevationOffsetMeters + style.lineElevationMeters, pt.z);
    }
  }
  for (const poly of data.polygons) {
    const h = style.polygonMode === 'flat' ? 0.05 : readExtrudeHeight(poly.properties, style);
    for (const pt of poly.outer) {
      include(pt.x, elevationOffsetMeters, pt.z);
      include(pt.x, elevationOffsetMeters + h, pt.z);
    }
  }

  if (!hasAny) return null;
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const radius = Math.max(5, Math.hypot(maxX - cx, maxY - cy, maxZ - cz));
  return {
    center: { x: cx, y: cy, z: cz },
    radiusMeters: radius,
  };
}

async function defaultFetchText(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`加载 GeoJSON 失败（HTTP ${response.status}）：${url}`);
  }
  return response.text();
}

/**
 * Babylon.js 原生 GeoJSON 矢量图层运行时：
 * - 缓存 `ProjectedGeoJsonData`，调色/透明度/模式/挤出高/标签/pickable 零 HTTP 重拉；
 * - 点要素：thinInstance 定位柱 + 距离自适应高清标牌（带超限截断统计）；
 * - 线要素：宽条带道路/管网合批网格；
 * - 面要素：支持 flat 贴地着色（含轮廓描边）、extrude 3D 建筑白模合批（含轮廓描边）、light-wall-fence 动态光墙围栏（完整含内洞）；
 * - 可选 `pickable` 支持视口点击精确反查只读 `properties`；暴露图层包围盒供一键聚焦与相机大视距适配。
 */
export class GisVectorLayerRuntime {
  private readonly rootNode: TransformNode;
  private readonly layers = new Map<string, ManagedVectorLayer>();
  private readonly fetchText: (url: string, signal: AbortSignal) => Promise<string>;
  private readonly pageBaseUrl?: string;
  private platformBaseUrl: string;
  private readonly onBoundsChanged?: () => void;
  private readonly animateObserver: Observer<Scene> | null;
  private wallFlowPhase = 0;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    options: GisVectorLayerRuntimeOptions = {},
  ) {
    this.fetchText = options.fetchText ?? defaultFetchText;
    this.pageBaseUrl = options.pageBaseUrl;
    this.platformBaseUrl = options.platformBaseUrl?.trim() ?? '';
    this.onBoundsChanged = options.onBoundsChanged;
    this.rootNode = new TransformNode('__gis_vectors_root__', this.scene);
    this.rootNode.metadata = { gisVectorsRoot: true };

    this.animateObserver = this.scene.onBeforeRenderObservable.add(() => {
      if (this.disposed) return;
      const dt = Math.min(0.1, (this.scene.getEngine?.()?.getDeltaTime?.() ?? 16) / 1000);
      this.wallFlowPhase = (this.wallFlowPhase + dt * 0.45) % 1;
      const camera = this.scene.activeCamera;
      const camPos = camera ? (camera.globalPosition ?? camera.position) : null;

      for (const layer of this.layers.values()) {
        if (!layer.config.visible) continue;
        for (const mat of layer.wallMaterials) {
          mat.setFloat('flowPhase', this.wallFlowPhase);
        }
        if (camPos && layer.labelBillboards.length > 0) {
          const elevY = layer.config.elevationOffsetMeters;
          for (let i = 0; i < layer.labelBillboards.length; i += 1) {
            const item = layer.labelBillboards[i];
            if (item.mesh.isDisposed()) continue;
            const dist = Math.hypot(
              camPos.x - item.basePosition.x,
              camPos.y - (item.basePosition.y + elevY),
              camPos.z - item.basePosition.z,
            );
            // 轻量级距离自适应缩放：近看不过大遮挡，远看清晰可读
            const scaleFactor = Math.max(0.65, Math.min(3.2, dist / 65));
            item.mesh.scaling.set(scaleFactor, scaleFactor, scaleFactor);
          }
        }
      }
    });
  }

  getRootNode(): TransformNode {
    return this.rootNode;
  }

  /** 更新桌面预览中台服务基址；当存在站内相对路径的 URL 矢量图层时自动重拉。 */
  setPlatformBaseUrl(baseUrl?: string | null): void {
    const next = baseUrl?.trim() ?? '';
    if (next === this.platformBaseUrl) return;
    this.platformBaseUrl = next;
    for (const layer of this.layers.values()) {
      if (layer.config.sourceKind === 'url' && layer.config.sourceUrl?.startsWith('/')) {
        this.retryLayer(layer.config.id);
      }
    }
  }

  /** 返回全部可见 GeoJSON 图层已投影的多边形轮廓，供 GIS 电子围栏实时判定。 */
  getGeofencePolygons(): GeofencePolygon[] {
    const fences: GeofencePolygon[] = [];
    for (const layer of this.layers.values()) {
      if (!layer.config.visible || layer.polygons.length === 0) continue;
      for (let idx = 0; idx < layer.polygons.length; idx += 1) {
        const poly = layer.polygons[idx];
        if (poly.outer.length < 3) continue;
        const propName = typeof poly.properties.name === 'string' && poly.properties.name.trim()
          ? poly.properties.name.trim()
          : `${layer.config.name}#${idx + 1}`;
        fences.push({
          id: `geojson:${layer.config.id}:${idx}`,
          name: propName,
          source: 'geojson',
          outer: poly.outer,
          ...(poly.holes.length > 0 ? { holes: poly.holes } : {}),
        });
      }
    }
    return fences;
  }

  /** 获取单个矢量图层的世界包围球，供面板「一键聚焦」使用。 */
  getLayerWorldBounds(layerId: string): GisVectorWorldBounds | null {
    const layer = this.layers.get(layerId);
    return layer?.worldBounds ?? null;
  }

  /** 获取全部可见已加载矢量图层距场景原点的最大世界外延（米），供大视距相机适配。 */
  getAllVisibleWorldExtentMeters(): number {
    let maxExtent = 0;
    for (const layer of this.layers.values()) {
      if (!layer.config.visible || !layer.worldBounds) continue;
      const b = layer.worldBounds;
      const extent = Math.hypot(b.center.x, b.center.y, b.center.z) + b.radiusMeters;
      if (extent > maxExtent) maxExtent = extent;
    }
    return maxExtent;
  }

  /** 按图层 ID 重新拉取并重建矢量几何（支持错误重试）。 */
  retryLayer(layerId: string): boolean {
    if (this.disposed) return false;
    const managed = this.layers.get(layerId);
    if (!managed) return false;
    managed.abortController?.abort();
    managed.abortController = null;
    managed.projectedData = null;
    managed.hasStartedLoad = false;
    this.clearLayerGeometry(managed);
    if (managed.config.visible) {
      this.startLayerDataLoad(managed);
    } else {
      managed.phase = 'idle';
      managed.error = null;
    }
    return true;
  }

  /**
   * 依据 Babylon 射线拾取命中的网格与世界坐标反查所属可拾取 GeoJSON 图层要素及其 `properties`。
   */
  resolvePickedFeature(
    mesh: { readonly metadata?: unknown },
    worldPoint: { readonly x: number; readonly y: number; readonly z: number },
    thinInstanceIndex = -1,
  ): GisVectorPickedFeature | null {
    const meta = mesh.metadata as {
      gisVectorFeature?: boolean;
      layerId?: string;
      featureKind?: 'point' | 'line' | 'polygon';
    } | undefined;
    if (!meta?.gisVectorFeature || !meta.layerId || !meta.featureKind) return null;
    const layer = this.layers.get(meta.layerId);
    if (!layer || !layer.config.visible || !layer.config.pickable || !layer.projectedData) return null;

    if (meta.featureKind === 'point') {
      const idx = thinInstanceIndex >= 0 && thinInstanceIndex < layer.projectedData.points.length
        ? thinInstanceIndex
        : this.findNearestPointIndex(layer.projectedData.points, worldPoint);
      const pt = idx >= 0 ? layer.projectedData.points[idx] : null;
      if (!pt) return null;
      return {
        layerId: layer.config.id,
        layerName: layer.config.name,
        featureKind: 'point',
        properties: pt.properties,
        localMeters: { x: pt.x, y: pt.y + layer.config.elevationOffsetMeters, z: pt.z },
      };
    }

    if (meta.featureKind === 'polygon') {
      const hitPoly = layer.projectedData.polygons.find((poly) =>
        isPointInGeofencePolygon({ x: worldPoint.x, z: worldPoint.z }, poly),
      ) ?? this.findNearestPolygon(layer.projectedData.polygons, worldPoint);
      if (!hitPoly) return null;
      return {
        layerId: layer.config.id,
        layerName: layer.config.name,
        featureKind: 'polygon',
        properties: hitPoly.properties,
        localMeters: { x: worldPoint.x, y: worldPoint.y, z: worldPoint.z },
      };
    }

    const hitLine = this.findNearestLine(layer.projectedData.lines, worldPoint);
    if (!hitLine) return null;
    return {
      layerId: layer.config.id,
      layerName: layer.config.name,
      featureKind: 'line',
      properties: hitLine.properties,
      localMeters: { x: worldPoint.x, y: worldPoint.y, z: worldPoint.z },
    };
  }

  /** 同步 GeoJSON 矢量图层集合；数据源未变时样式变更复用缓存投影数据原地重建，零 HTTP 重拉。 */
  sync(anchor: GisGeoAnchor, layerConfigs: readonly GisVectorLayerConfig[]): void {
    if (this.disposed) return;
    const activeIds = new Set<string>();
    let boundsMayHaveChanged = false;

    for (const config of layerConfigs) {
      activeIds.add(config.id);
      const dataSig = this.computeDataSignature(anchor, config);
      const styleSig = this.computeStyleSignature(config);
      const existing = this.layers.get(config.id);

      if (existing && existing.dataSignature === dataSig) {
        const wasVisible = existing.config.visible;
        const styleChanged = existing.styleSignature !== styleSig;
        existing.config = config;
        existing.anchor = { ...anchor };
        existing.root.position.y = config.elevationOffsetMeters;
        existing.root.setEnabled(config.visible);

        if (wasVisible !== config.visible) boundsMayHaveChanged = true;

        if (!existing.hasStartedLoad && config.visible) {
          existing.styleSignature = styleSig;
          this.startLayerDataLoad(existing);
        } else if (styleChanged) {
          existing.styleSignature = styleSig;
          if (existing.projectedData) {
            this.rebuildLayerGeometryFromCache(existing);
            boundsMayHaveChanged = true;
          }
        }
        continue;
      }

      if (existing) {
        this.disposeManagedLayer(existing);
        this.layers.delete(config.id);
      }

      const managed = this.createManagedLayer(anchor, config, dataSig, styleSig);
      this.layers.set(config.id, managed);
      boundsMayHaveChanged = true;
    }

    for (const [id, managed] of [...this.layers.entries()]) {
      if (!activeIds.has(id)) {
        this.disposeManagedLayer(managed);
        this.layers.delete(id);
        boundsMayHaveChanged = true;
      }
    }

    if (boundsMayHaveChanged) {
      this.onBoundsChanged?.();
    }
  }

  getMetrics(): GisVectorRuntimeMetrics {
    let visibleLayerCount = 0;
    let totalPoints = 0;
    let totalLines = 0;
    let totalPolygons = 0;
    let totalLabels = 0;
    let totalTruncatedLabels = 0;
    const statuses: GisVectorLayerStatus[] = [];

    for (const layer of this.layers.values()) {
      if (layer.config.visible) visibleLayerCount += 1;
      totalPoints += layer.pointCount;
      totalLines += layer.lineCount;
      totalPolygons += layer.polygonCount;
      totalLabels += layer.labelCount;
      totalTruncatedLabels += layer.truncatedLabelCount;
      statuses.push({
        id: layer.config.id,
        name: layer.config.name,
        visible: layer.config.visible,
        phase: layer.phase,
        error: layer.error,
        pointCount: layer.pointCount,
        lineCount: layer.lineCount,
        polygonCount: layer.polygonCount,
        labelCount: layer.labelCount,
        truncatedLabelCount: layer.truncatedLabelCount,
      });
    }

    return {
      layerCount: this.layers.size,
      visibleLayerCount,
      totalPoints,
      totalLines,
      totalPolygons,
      totalLabels,
      totalTruncatedLabels,
      layers: statuses,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.animateObserver) {
      this.scene.onBeforeRenderObservable.remove(this.animateObserver);
    }
    for (const layer of this.layers.values()) {
      this.disposeManagedLayer(layer);
    }
    this.layers.clear();
    if (!this.rootNode.isDisposed()) {
      this.rootNode.dispose(false, false);
    }
  }

  private computeDataSignature(anchor: GisGeoAnchor, config: GisVectorLayerConfig): string {
    return JSON.stringify({
      anchor,
      sourceKind: config.sourceKind,
      sourceUrl: config.sourceUrl ?? '',
      inlineGeoJson: config.sourceKind === 'inline' ? (config.inlineGeoJson ?? '') : '',
      crs: config.crs,
    });
  }

  private computeStyleSignature(config: GisVectorLayerConfig): string {
    return JSON.stringify({
      elevationOffsetMeters: config.elevationOffsetMeters,
      pickable: config.pickable === true,
      style: config.style,
    });
  }

  private createManagedLayer(
    anchor: GisGeoAnchor,
    config: GisVectorLayerConfig,
    dataSignature: string,
    styleSignature: string,
  ): ManagedVectorLayer {
    const root = new TransformNode(`__gis_vector_${config.id}`, this.scene);
    root.parent = this.rootNode;
    root.position.y = config.elevationOffsetMeters;
    root.setEnabled(config.visible);

    const managed: ManagedVectorLayer = {
      config,
      anchor: { ...anchor },
      dataSignature,
      styleSignature,
      root,
      meshes: [],
      materials: [],
      textures: [],
      wallMaterials: [],
      labelBillboards: [],
      abortController: null,
      phase: 'idle',
      error: null,
      projectedData: null,
      pointCount: 0,
      lineCount: 0,
      polygonCount: 0,
      labelCount: 0,
      truncatedLabelCount: 0,
      polygons: [],
      worldBounds: null,
      hasStartedLoad: false,
    };

    if (config.visible) {
      this.startLayerDataLoad(managed);
    }
    return managed;
  }

  private startLayerDataLoad(managed: ManagedVectorLayer): void {
    const config = managed.config;
    managed.hasStartedLoad = true;

    if (config.sourceKind === 'inline') {
      if (!config.inlineGeoJson?.trim()) {
        managed.phase = 'ready';
        managed.error = null;
        return;
      }
      try {
        managed.projectedData = parseAndProjectGeoJson(config.inlineGeoJson, managed.anchor, config.crs);
        this.rebuildLayerGeometryFromCache(managed);
        managed.phase = 'ready';
        managed.error = null;
        this.onBoundsChanged?.();
      } catch (error) {
        managed.phase = 'error';
        managed.error = error instanceof Error ? error.message : String(error);
      }
      return;
    }

    const resolvedUrl = config.sourceUrl
      ? resolveGisRuntimeUrl(resolveRuntimeAssetUrl(config.sourceUrl), this.pageBaseUrl, this.platformBaseUrl)
      : '';
    if (!resolvedUrl) {
      managed.phase = 'idle';
      return;
    }

    const controller = new AbortController();
    managed.abortController = controller;
    managed.phase = 'loading';
    managed.error = null;
    void this.fetchText(resolvedUrl, controller.signal)
      .then((text) => {
        if (this.disposed || controller.signal.aborted || this.layers.get(config.id) !== managed) {
          return;
        }
        managed.projectedData = parseAndProjectGeoJson(text, managed.anchor, managed.config.crs);
        this.rebuildLayerGeometryFromCache(managed);
        managed.phase = 'ready';
        managed.error = null;
        this.onBoundsChanged?.();
      })
      .catch((error: unknown) => {
        if (this.disposed || controller.signal.aborted || this.layers.get(config.id) !== managed) {
          return;
        }
        managed.phase = 'error';
        managed.error = error instanceof Error ? error.message : String(error);
      });
  }

  private rebuildLayerGeometryFromCache(managed: ManagedVectorLayer): void {
    this.clearLayerGeometry(managed);
    const data = managed.projectedData;
    if (!data) return;

    managed.pointCount = data.points.length;
    managed.lineCount = data.lines.length;
    managed.polygonCount = data.polygons.length;
    managed.polygons = [...data.polygons];
    managed.worldBounds = computeProjectedDataBounds(
      data,
      managed.config.elevationOffsetMeters,
      managed.config.style,
    );
    const style = managed.config.style;

    if (data.points.length > 0) {
      this.buildPointsGeometry(managed, data.points, style);
    }
    if (data.lines.length > 0) {
      this.buildLinesGeometry(managed, data.lines, style);
    }
    if (data.polygons.length > 0) {
      if (style.polygonMode === 'flat') {
        this.buildFlatPolygonsGeometry(managed, data.polygons, style);
      } else if (style.polygonMode === 'extrude') {
        this.buildExtrudedPolygonsGeometry(managed, data.polygons, style);
      } else {
        this.buildLightWallPolygonsGeometry(managed, data.polygons, style);
      }
    }
  }

  private buildPointsGeometry(
    managed: ManagedVectorLayer,
    points: readonly ProjectedGeoPointFeature[],
    style: GisVectorLayerStyle,
  ): void {
    const isPickable = managed.config.pickable === true;
    const marker = MeshBuilder.CreateCylinder(
      `__gis_pts_${managed.config.id}`,
      {
        diameterTop: style.pointSizeMeters * 0.7,
        diameterBottom: style.pointSizeMeters * 0.25,
        height: style.pointSizeMeters * 1.4,
        tessellation: 12,
      },
      this.scene,
    );
    marker.parent = managed.root;
    marker.isPickable = isPickable;
    marker.checkCollisions = false;
    marker.metadata = {
      gisVectorFeature: true,
      layerId: managed.config.id,
      featureKind: 'point',
    };

    const mat = new StandardMaterial(`__gis_pts_mat_${managed.config.id}`, this.scene);
    const col = Color3.FromHexString(style.pointColor);
    mat.diffuseColor = col;
    mat.emissiveColor = col.scale(0.55);
    marker.material = mat;

    const matrices = new Float32Array(points.length * 16);
    const halfH = style.pointSizeMeters * 0.7;
    const tmp = Matrix.Identity();
    for (let i = 0; i < points.length; i += 1) {
      const pt = points[i];
      Matrix.TranslationToRef(pt.x, pt.y + halfH, pt.z, tmp);
      tmp.copyToArray(matrices, i * 16);
    }
    marker.thinInstanceSetBuffer('matrix', matrices, 16, true);
    if (isPickable) {
      marker.thinInstanceRefreshBoundingInfo(true);
    }
    managed.meshes.push(marker);
    managed.materials.push(mat);

    const labelKey = style.labelProperty || 'name';
    const labeledPoints: Array<{ idx: number; pt: ProjectedGeoPointFeature; text: string }> = [];
    if (style.showPointLabel) {
      for (let i = 0; i < points.length; i += 1) {
        const pt = points[i];
        const rawText = pt.properties[labelKey];
        const labelText = typeof rawText === 'string'
          ? rawText.trim()
          : typeof rawText === 'number'
            ? String(rawText)
            : '';
        if (labelText) labeledPoints.push({ idx: i, pt, text: labelText });
      }
    }

    const plannedCount = Math.min(labeledPoints.length, MAX_POINT_LABELS);
    managed.labelCount = plannedCount;
    managed.truncatedLabelCount = Math.max(0, labeledPoints.length - plannedCount);

    const canDrawLabels = style.showPointLabel && typeof document !== 'undefined';
    if (!canDrawLabels) return;
    const engineName = this.scene.getEngine?.()?.constructor?.name ?? '';
    if (engineName.includes('NullEngine')) return;

    for (let i = 0; i < plannedCount; i += 1) {
      const { idx, pt, text } = labeledPoints[i];
      const baseWidth = Math.max(2.4, style.pointSizeMeters * 4.8);
      const baseHeight = Math.max(0.7, style.pointSizeMeters * 1.28);
      const plane = MeshBuilder.CreatePlane(
        `__gis_pt_label_${managed.config.id}_${idx}`,
        { width: baseWidth, height: baseHeight },
        this.scene,
      );
      plane.parent = managed.root;
      const basePosition = new Vector3(pt.x, pt.y + style.pointSizeMeters * 2.4, pt.z);
      plane.position.copyFrom(basePosition);
      plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
      plane.isPickable = false;

      const tex = new DynamicTexture(
        `__gis_pt_label_tex_${managed.config.id}_${idx}`,
        { width: 384, height: 96 },
        this.scene,
        true,
      );
      tex.hasAlpha = true;
      const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
      ctx.clearRect(0, 0, 384, 96);
      ctx.fillStyle = 'rgba(10, 18, 32, 0.84)';
      ctx.fillRect(6, 8, 372, 80);
      ctx.strokeStyle = style.pointColor;
      ctx.lineWidth = 4;
      ctx.strokeRect(6, 8, 372, 80);
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 30px "Segoe UI", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const displayText = text.length > 22 ? `${text.slice(0, 21)}…` : text;
      ctx.fillText(displayText, 192, 48);
      tex.update();

      const labelMat = new StandardMaterial(`__gis_pt_label_mat_${managed.config.id}_${idx}`, this.scene);
      labelMat.disableLighting = true;
      labelMat.emissiveTexture = tex;
      labelMat.opacityTexture = tex;
      labelMat.backFaceCulling = false;
      plane.material = labelMat;

      managed.meshes.push(plane);
      managed.materials.push(labelMat);
      managed.textures.push(tex);
      managed.labelBillboards.push({ mesh: plane, basePosition, baseWidth, baseHeight });
    }
  }

  private buildLinesGeometry(
    managed: ManagedVectorLayer,
    lines: readonly ProjectedGeoLineFeature[],
    style: GisVectorLayerStyle,
  ): void {
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const halfWidth = Math.max(0.05, style.lineWidthMeters * 0.5);
    const baseY = style.lineElevationMeters;

    for (const line of lines) {
      const pts = line.points;
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-4) continue;
        const nx = (-dz / len) * halfWidth;
        const nz = (dx / len) * halfWidth;

        const v = positions.length / 3;
        positions.push(
          a.x - nx, a.y + baseY, a.z - nz,
          a.x + nx, a.y + baseY, a.z + nz,
          b.x + nx, b.y + baseY, b.z + nz,
          b.x - nx, b.y + baseY, b.z - nz,
        );
        normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
        indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
      }
    }

    if (indices.length === 0) return;
    const mesh = new Mesh(`__gis_lines_${managed.config.id}`, this.scene);
    mesh.parent = managed.root;
    mesh.isPickable = managed.config.pickable === true;
    mesh.checkCollisions = false;
    mesh.metadata = {
      gisVectorFeature: true,
      layerId: managed.config.id,
      featureKind: 'line',
    };

    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.indices = indices;
    vd.applyToMesh(mesh);

    const mat = new StandardMaterial(`__gis_lines_mat_${managed.config.id}`, this.scene);
    const col = Color3.FromHexString(style.lineColor);
    mat.disableLighting = true;
    mat.emissiveColor = col;
    mat.backFaceCulling = false;
    mesh.material = mat;

    managed.meshes.push(mesh);
    managed.materials.push(mat);
  }

  private buildFlatPolygonsGeometry(
    managed: ManagedVectorLayer,
    polygons: readonly ProjectedGeoPolygonFeature[],
    style: GisVectorLayerStyle,
  ): void {
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const outlineLines: Vector3[][] = [];

    for (const poly of polygons) {
      const tri = triangulatePolygonWithHoles(poly.outer, poly.holes);
      if (tri.indices.length === 0) continue;
      const baseVertex = positions.length / 3;
      for (const v of tri.vertices) {
        positions.push(v.x, 0.03, v.z);
        normals.push(0, 1, 0);
      }
      for (const idx of tri.indices) {
        indices.push(baseVertex + idx);
      }

      const rings = [poly.outer, ...poly.holes];
      for (const ring of rings) {
        if (ring.length < 3) continue;
        const pts = ring.map((p) => new Vector3(p.x, 0.06, p.z));
        pts.push(pts[0].clone());
        outlineLines.push(pts);
      }
    }

    if (indices.length === 0) return;
    const mesh = new Mesh(`__gis_poly_flat_${managed.config.id}`, this.scene);
    mesh.parent = managed.root;
    mesh.isPickable = managed.config.pickable === true;
    mesh.checkCollisions = false;
    mesh.metadata = {
      gisVectorFeature: true,
      layerId: managed.config.id,
      featureKind: 'polygon',
    };

    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.indices = indices;
    vd.applyToMesh(mesh);

    const mat = new StandardMaterial(`__gis_poly_flat_mat_${managed.config.id}`, this.scene);
    const col = Color3.FromHexString(style.polygonColor);
    mat.diffuseColor = col;
    mat.emissiveColor = col.scale(0.35);
    mat.alpha = style.polygonOpacity;
    mat.backFaceCulling = false;
    mesh.material = mat;

    managed.meshes.push(mesh);
    managed.materials.push(mat);

    if (outlineLines.length > 0) {
      const outline = MeshBuilder.CreateLineSystem(
        `__gis_poly_flat_outline_${managed.config.id}`,
        { lines: outlineLines },
        this.scene,
      );
      outline.parent = managed.root;
      outline.color = Color3.Lerp(col, Color3.White(), 0.45);
      outline.isPickable = false;
      outline.checkCollisions = false;
      managed.meshes.push(outline);
    }
  }

  private buildExtrudedPolygonsGeometry(
    managed: ManagedVectorLayer,
    polygons: readonly ProjectedGeoPolygonFeature[],
    style: GisVectorLayerStyle,
  ): void {
    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const outlineLines: Vector3[][] = [];

    const appendWallRing = (ring: readonly ProjectedPoint2D[], height: number, outwardFlip: boolean): void => {
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 1e-5) continue;
        const sign = outwardFlip ? -1 : 1;
        const nx = (dz / len) * sign;
        const nz = (-dx / len) * sign;

        const base = positions.length / 3;
        positions.push(
          a.x, 0, a.z,
          b.x, 0, b.z,
          b.x, height, b.z,
          a.x, height, a.z,
        );
        normals.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
        indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    };

    for (const poly of polygons) {
      const height = readExtrudeHeight(poly.properties, style);
      const tri = triangulatePolygonWithHoles(poly.outer, poly.holes);
      if (tri.indices.length === 0) continue;

      const topBase = positions.length / 3;
      for (const v of tri.vertices) {
        positions.push(v.x, height, v.z);
        normals.push(0, 1, 0);
      }
      for (const idx of tri.indices) {
        indices.push(topBase + idx);
      }

      const outerWound = ensureWinding(poly.outer, true);
      appendWallRing(outerWound, height, false);
      const topOutline = outerWound.map((p) => new Vector3(p.x, height + 0.04, p.z));
      if (topOutline.length >= 3) {
        topOutline.push(topOutline[0].clone());
        outlineLines.push(topOutline);
      }

      for (const hole of poly.holes) {
        const holeWound = ensureWinding(hole, false);
        appendWallRing(holeWound, height, false);
        const holeTopOutline = holeWound.map((p) => new Vector3(p.x, height + 0.04, p.z));
        if (holeTopOutline.length >= 3) {
          holeTopOutline.push(holeTopOutline[0].clone());
          outlineLines.push(holeTopOutline);
        }
      }
    }

    if (indices.length === 0) return;
    const mesh = new Mesh(`__gis_poly_extrude_${managed.config.id}`, this.scene);
    mesh.parent = managed.root;
    mesh.isPickable = managed.config.pickable === true;
    mesh.checkCollisions = false;
    mesh.receiveShadows = true;
    mesh.metadata = {
      gisVectorFeature: true,
      layerId: managed.config.id,
      featureKind: 'polygon',
    };

    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.indices = indices;
    vd.applyToMesh(mesh);

    const mat = new StandardMaterial(`__gis_poly_extrude_mat_${managed.config.id}`, this.scene);
    const col = Color3.FromHexString(style.polygonColor);
    mat.diffuseColor = col;
    mat.emissiveColor = col.scale(0.18);
    mat.specularColor = new Color3(0.2, 0.2, 0.2);
    mat.alpha = style.polygonOpacity;
    mat.backFaceCulling = false;
    mesh.material = mat;

    managed.meshes.push(mesh);
    managed.materials.push(mat);

    if (outlineLines.length > 0) {
      const outline = MeshBuilder.CreateLineSystem(
        `__gis_poly_extrude_outline_${managed.config.id}`,
        { lines: outlineLines },
        this.scene,
      );
      outline.parent = managed.root;
      outline.color = Color3.Lerp(col, Color3.White(), 0.55);
      outline.isPickable = false;
      outline.checkCollisions = false;
      managed.meshes.push(outline);
    }
  }

  private buildLightWallPolygonsGeometry(
    managed: ManagedVectorLayer,
    polygons: readonly ProjectedGeoPolygonFeature[],
    style: GisVectorLayerStyle,
  ): void {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    const appendRingWall = (ring: readonly ProjectedPoint2D[], height: number): void => {
      if (ring.length < 3) return;
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const base = positions.length / 3;
        positions.push(
          a.x, 0, a.z,
          b.x, 0, b.z,
          a.x, height, a.z,
          b.x, height, b.z,
        );
        const u0 = i / ring.length;
        const u1 = (i + 1) / ring.length;
        uvs.push(u0, 0, u1, 0, u0, 1, u1, 1);
        indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
      }
    };

    for (const poly of polygons) {
      const height = readExtrudeHeight(poly.properties, style);
      appendRingWall(poly.outer, height);
      for (const hole of poly.holes) {
        appendRingWall(hole, height);
      }
    }

    if (indices.length === 0) return;
    const mesh = new Mesh(`__gis_poly_wall_${managed.config.id}`, this.scene);
    mesh.parent = managed.root;
    mesh.isPickable = managed.config.pickable === true;
    mesh.checkCollisions = false;
    mesh.metadata = {
      gisVectorFeature: true,
      layerId: managed.config.id,
      featureKind: 'polygon',
    };

    const vd = new VertexData();
    vd.positions = positions;
    vd.uvs = uvs;
    vd.indices = indices;
    vd.applyToMesh(mesh);

    const engineName = this.scene.getEngine?.()?.constructor?.name ?? '';
    if (!engineName.includes('NullEngine')) {
      const mat = new ShaderMaterial(
        `__gis_poly_wall_mat_${managed.config.id}`,
        this.scene,
        {
          vertexSource: GIS_WALL_VERTEX_SHADER,
          fragmentSource: GIS_WALL_FRAGMENT_SHADER,
        },
        {
          attributes: ['position', 'uv'],
          uniforms: ['worldViewProjection', 'wallColor', 'wallOpacity', 'flowPhase'],
          needAlphaBlending: true,
        },
      );
      mat.backFaceCulling = false;
      mat.disableDepthWrite = true;
      mat.alphaMode = Constants.ALPHA_ADD;
      mat.setColor3('wallColor', Color3.FromHexString(style.polygonColor));
      mat.setFloat('wallOpacity', style.polygonOpacity);
      mat.setFloat('flowPhase', this.wallFlowPhase);
      mesh.material = mat;
      managed.materials.push(mat);
      managed.wallMaterials.push(mat);
    } else {
      const mat = new StandardMaterial(`__gis_poly_wall_fallback_${managed.config.id}`, this.scene);
      const col = Color3.FromHexString(style.polygonColor);
      mat.disableLighting = true;
      mat.emissiveColor = col;
      mat.alpha = style.polygonOpacity;
      mat.backFaceCulling = false;
      mesh.material = mat;
      managed.materials.push(mat);
    }

    managed.meshes.push(mesh);
  }

  private findNearestPointIndex(
    points: readonly ProjectedGeoPointFeature[],
    worldPoint: { readonly x: number; readonly z: number },
  ): number {
    let bestIdx = -1;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < points.length; i += 1) {
      const dx = points[i].x - worldPoint.x;
      const dz = points[i].z - worldPoint.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private findNearestPolygon(
    polygons: readonly ProjectedGeoPolygonFeature[],
    worldPoint: { readonly x: number; readonly z: number },
  ): ProjectedGeoPolygonFeature | null {
    let best: ProjectedGeoPolygonFeature | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const poly of polygons) {
      for (let i = 0; i < poly.outer.length; i += 1) {
        const a = poly.outer[i];
        const b = poly.outer[(i + 1) % poly.outer.length];
        const dSq = pointToSegmentDistanceSq2D(worldPoint, a, b);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = poly;
        }
      }
    }
    return best;
  }

  private findNearestLine(
    lines: readonly ProjectedGeoLineFeature[],
    worldPoint: { readonly x: number; readonly z: number },
  ): ProjectedGeoLineFeature | null {
    let best: ProjectedGeoLineFeature | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const line of lines) {
      for (let i = 0; i < line.points.length - 1; i += 1) {
        const dSq = pointToSegmentDistanceSq2D(worldPoint, line.points[i], line.points[i + 1]);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = line;
        }
      }
    }
    return best;
  }

  private clearLayerGeometry(managed: ManagedVectorLayer): void {
    for (const tex of managed.textures) {
      try { tex.dispose(); } catch { /* ignore */ }
    }
    for (const mat of managed.materials) {
      try { mat.dispose(true, false); } catch { /* ignore */ }
    }
    for (const mesh of managed.meshes) {
      try { if (!mesh.isDisposed()) mesh.dispose(false, false); } catch { /* ignore */ }
    }
    managed.textures.length = 0;
    managed.materials.length = 0;
    managed.wallMaterials.length = 0;
    managed.meshes.length = 0;
    managed.labelBillboards.length = 0;
    managed.labelCount = 0;
    managed.truncatedLabelCount = 0;
  }

  private disposeManagedLayer(managed: ManagedVectorLayer): void {
    managed.abortController?.abort();
    managed.abortController = null;
    this.clearLayerGeometry(managed);
    if (!managed.root.isDisposed()) {
      managed.root.dispose(false, false);
    }
  }
}
