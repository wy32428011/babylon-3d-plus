import {
  geoToLocalMeters,
  type GeoAnchorLike,
  type GeoCoordinateSystem,
} from '../../../electron/shared/geoTransform.ts';
import type { LightWallFencePoint } from './components.ts';
import { LIGHT_WALL_MAX_POINTS, validateLightWallPoints } from './lightWallFence.ts';

export type ExtractedGeoJsonFencePolygon = {
  readonly name: string;
  readonly points: readonly LightWallFencePoint[];
  readonly center: { readonly x: number; readonly z: number };
};

function isFiniteCoordinatePair(value: unknown): value is readonly [number, number, ...number[]] {
  return (
    Array.isArray(value)
    && value.length >= 2
    && typeof value[0] === 'number' && Number.isFinite(value[0])
    && typeof value[1] === 'number' && Number.isFinite(value[1])
  );
}

/** 简化环点集：去重闭合尾点与过近点，并在超 128 点时均匀抽稀以适配 LightWallFence 校验。 */
function simplifyRingToLightWallPoints(raw: readonly LightWallFencePoint[]): LightWallFencePoint[] {
  const cleaned: LightWallFencePoint[] = [];
  for (const pt of raw) {
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.z - prev.z) >= 0.01) {
      cleaned.push({ x: Math.round(pt.x * 1000) / 1000, z: Math.round(pt.z * 1000) / 1000 });
    }
  }
  if (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(first.x - last.x, first.z - last.z) < 0.01) {
      cleaned.pop();
    }
  }
  if (cleaned.length <= LIGHT_WALL_MAX_POINTS) return cleaned;
  const sampled: LightWallFencePoint[] = [];
  const step = cleaned.length / LIGHT_WALL_MAX_POINTS;
  for (let i = 0; i < LIGHT_WALL_MAX_POINTS; i += 1) {
    sampled.push(cleaned[Math.floor(i * step)]);
  }
  return sampled;
}

/**
 * 将 GeoJSON 文本中的 Polygon / MultiPolygon 外环投影到局部米制坐标，
 * 生成可用于创建独立 LightWallFence 光墙围栏实体的局部轮廓（相对于中心点平移归零）。
 */
export function extractGeoJsonPolygonsForLightWallFence(
  geoJsonText: string,
  anchor: GeoAnchorLike,
  sourceCrs: GeoCoordinateSystem,
): ExtractedGeoJsonFencePolygon[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(geoJsonText);
  } catch {
    return [];
  }

  const results: ExtractedGeoJsonFencePolygon[] = [];
  const pushRing = (ring: unknown, label: string): void => {
    if (!Array.isArray(ring) || ring.length < 3) return;
    const projected: LightWallFencePoint[] = [];
    for (const coord of ring) {
      if (!isFiniteCoordinatePair(coord)) continue;
      const local = geoToLocalMeters(anchor, {
        longitude: coord[0],
        latitude: coord[1],
        altitudeMeters: anchor.altitudeMeters,
        crs: sourceCrs,
      });
      projected.push({ x: local.x, z: local.z });
    }
    const simplified = simplifyRingToLightWallPoints(projected);
    if (simplified.length < 3) return;
    let sumX = 0;
    let sumZ = 0;
    for (const pt of simplified) {
      sumX += pt.x;
      sumZ += pt.z;
    }
    const cx = Math.round((sumX / simplified.length) * 1000) / 1000;
    const cz = Math.round((sumZ / simplified.length) * 1000) / 1000;
    const centered = simplified.map((pt) => ({
      x: Math.round((pt.x - cx) * 1000) / 1000,
      z: Math.round((pt.z - cz) * 1000) / 1000,
    }));
    if (validateLightWallPoints(centered) !== null) return;
    results.push({
      name: label,
      points: centered,
      center: { x: cx, z: cz },
    });
  };

  const visitGeometry = (geometry: unknown, baseName: string, depth = 0): void => {
    if (depth > 8 || !geometry || typeof geometry !== 'object') return;
    const record = geometry as Record<string, unknown>;
    const type = record.type;
    if (type === 'Polygon' && Array.isArray(record.coordinates) && record.coordinates.length > 0) {
      pushRing(record.coordinates[0], baseName);
    } else if (type === 'MultiPolygon' && Array.isArray(record.coordinates)) {
      record.coordinates.forEach((poly, idx) => {
        if (Array.isArray(poly) && poly.length > 0) {
          pushRing(poly[0], `${baseName}-${idx + 1}`);
        }
      });
    } else if (type === 'GeometryCollection' && Array.isArray(record.geometries)) {
      record.geometries.forEach((child, idx) => visitGeometry(child, `${baseName}-${idx + 1}`, depth + 1));
    }
  };

  const visitNode = (node: unknown, idxHint: number): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (record.type === 'FeatureCollection' && Array.isArray(record.features)) {
      record.features.forEach((feature, idx) => visitNode(feature, idx + 1));
      return;
    }
    if (record.type === 'Feature') {
      const props = record.properties && typeof record.properties === 'object'
        ? (record.properties as Record<string, unknown>)
        : null;
      const propName = typeof props?.name === 'string' && props.name.trim()
        ? props.name.trim()
        : `GIS光墙围栏 ${idxHint}`;
      visitGeometry(record.geometry, propName);
      return;
    }
    visitGeometry(record, `GIS光墙围栏 ${idxHint}`);
  };

  visitNode(parsed, 1);
  return results;
}
