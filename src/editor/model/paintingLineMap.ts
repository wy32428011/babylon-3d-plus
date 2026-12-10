import type { Entity } from './Entity';
import {
  decodePaintingLinePath,
  type PaintingLineMapDeclaration as PaintingLineMapDeclarationV2,
  type PaintingLineMapPoint,
  type PaintingLineMapSegment,
} from '../../../electron/shared/paintingLineMapContract';

export const PAINTING_LINE_MAP_META_KEY = 'paintingLineMap';

export type LegacyPaintingLineMapDeclaration = {
  version: 1;
  kind: 'carry-track-centerline';
  sourceNode: string;
  referenceLayer: 'lower';
  coordinateSpace: 'normalized-model-meters';
  tracks: Array<{
    id: string;
    name: string;
    closed: boolean;
    points: PaintingLineMapPoint[];
  }>;
};
export type PaintingLineMapDeclaration = PaintingLineMapDeclarationV2 | LegacyPaintingLineMapDeclaration;
export type { PaintingLineMapPoint, PaintingLineMapSegment } from '../../../electron/shared/paintingLineMapContract';

type PaintingLineMapSource = { metaExtensions?: Record<string, unknown> };
const declarationCache = new WeakMap<object, PaintingLineMapDeclaration | null>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

function readPoint(value: unknown): PaintingLineMapPoint | null {
  if (!isPlainObject(value)) return null;
  const coordinates = [value.x, value.y, value.z];
  if (!coordinates.every(coordinate => typeof coordinate === 'number'
    && Number.isFinite(coordinate) && Math.abs(coordinate) <= 1000000)) return null;
  return { x: value.x as number, y: value.y as number, z: value.z as number };
}

function readPoints(value: unknown): PaintingLineMapPoint[] | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 50000) return null;
  const points = value.map(readPoint);
  return points.some(point => point === null) ? null : points as PaintingLineMapPoint[];
}

function pathLength(points: readonly PaintingLineMapPoint[]): number {
  return points.slice(1).reduce((sum, point, index) => {
    const previous = points[index];
    return sum + Math.hypot(point.x - previous.x, point.y - previous.y, point.z - previous.z);
  }, 0);
}

function sanitizeLegacyDeclaration(value: Record<string, unknown>): LegacyPaintingLineMapDeclaration | null {
  if (value.kind !== 'carry-track-centerline' || value.referenceLayer !== 'lower'
    || value.coordinateSpace !== 'normalized-model-meters'
    || !Array.isArray(value.tracks) || value.tracks.length === 0 || value.tracks.length > 128) return null;
  const sourceNode = readText(value.sourceNode, 256);
  if (!sourceNode) return null;
  const trackIds = new Set<string>();
  const tracks: LegacyPaintingLineMapDeclaration['tracks'] = [];
  for (const rawTrack of value.tracks) {
    if (!isPlainObject(rawTrack) || typeof rawTrack.closed !== 'boolean') return null;
    const id = readText(rawTrack.id, 128);
    const name = readText(rawTrack.name, 256);
    const points = readPoints(rawTrack.points);
    if (!id || !name || trackIds.has(id) || !points || pathLength(points) < 0.01) return null;
    trackIds.add(id);
    tracks.push({ id, name, closed: rawTrack.closed, points });
  }
  return {
    version: 1,
    kind: 'carry-track-centerline',
    sourceNode,
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    tracks,
  };
}

function sanitizeSegment(value: unknown): PaintingLineMapSegment | null {
  if (!isPlainObject(value) || (value.kind !== 'segment' && value.kind !== 'junction')
    || !isPlainObject(value.geometry) || (value.geometry.kind !== 'line' && value.geometry.kind !== 'composite')) return null;
  const id = readText(value.id, 256);
  const sourceNode = readText(value.sourceNode, 256);
  const from = readText(value.from, 128);
  const to = readText(value.to, 128);
  const path = typeof value.geometry.path === 'string' ? value.geometry.path : null;
  const points = path ? decodePaintingLinePath(path) : null;
  if (!id || !sourceNode || !from || !to || !path || !points || pathLength(points) < 0.0001) return null;
  if (value.geometry.kind === 'line' && points.length !== 2) return null;
  if (value.geometry.kind === 'composite' && points.length < 3) return null;
  if (value.kind === 'junction' && from !== to) return null;
  const branch = value.branch === undefined ? undefined : value.branch === 'FB' || value.branch === 'FS' ? value.branch : null;
  if (branch === null) return null;
  return {
    id, sourceNode, from, to, kind: value.kind,
    ...(branch ? { branch } : {}),
    geometry: { kind: value.geometry.kind, path },
  };
}

function sanitizeDeclarationV2(value: Record<string, unknown>): PaintingLineMapDeclarationV2 | null {
  if (value.kind !== 'carry-track-business-graph' || value.parserVersion !== 1
    || value.referenceLayer !== 'lower' || value.coordinateSpace !== 'normalized-model-meters'
    || !Array.isArray(value.segments) || value.segments.length === 0 || value.segments.length > 512
    || !Array.isArray(value.tracks) || value.tracks.length === 0 || value.tracks.length > 128) return null;
  const sourceNode = readText(value.sourceNode, 256);
  const sourceGlbFile = readText(value.sourceGlbFile, 256);
  const sourceGlbSha256 = readText(value.sourceGlbSha256, 64);
  if (!sourceNode || !sourceGlbFile || !sourceGlbSha256 || !/^[0-9a-f]{64}$/.test(sourceGlbSha256)) return null;
  const segments = value.segments.map(sanitizeSegment);
  if (segments.some(segment => segment === null)) return null;
  const validSegments = segments as PaintingLineMapSegment[];
  const segmentById = new Map(validSegments.map(segment => [segment.id, segment]));
  if (segmentById.size !== validSegments.length) return null;
  const trackIds = new Set<string>();
  const tracks: PaintingLineMapDeclarationV2['tracks'] = [];
  for (const rawTrack of value.tracks) {
    if (!isPlainObject(rawTrack) || typeof rawTrack.closed !== 'boolean'
      || !Array.isArray(rawTrack.segmentIds) || rawTrack.segmentIds.length === 0 || rawTrack.segmentIds.length > 512) return null;
    const id = readText(rawTrack.id, 128);
    const name = readText(rawTrack.name, 256);
    const segmentIds = rawTrack.segmentIds.map(segmentId => readText(segmentId, 256));
    if (!id || !name || trackIds.has(id) || segmentIds.some(segmentId => !segmentId || !segmentById.has(segmentId))) return null;
    const validIds = segmentIds as string[];
    for (let index = 1; index < validIds.length; index += 1) {
      if (segmentById.get(validIds[index - 1])!.to !== segmentById.get(validIds[index])!.from) return null;
    }
    trackIds.add(id);
    tracks.push({ id, name, closed: rawTrack.closed, segmentIds: validIds });
  }
  return {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode,
    sourceGlbFile,
    sourceGlbSha256,
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: validSegments,
    tracks,
  };
}

function sanitizeDeclaration(value: unknown): PaintingLineMapDeclaration | null {
  if (!isPlainObject(value)) return null;
  if (value.version === 1) return sanitizeLegacyDeclaration(value);
  if (value.version === 2) return sanitizeDeclarationV2(value);
  return null;
}

export function getPaintingLineMapDeclaration(
  source: PaintingLineMapSource | null | undefined,
): PaintingLineMapDeclaration | null {
  const raw = source?.metaExtensions?.[PAINTING_LINE_MAP_META_KEY];
  if (!isPlainObject(raw)) return null;
  if (!declarationCache.has(raw)) declarationCache.set(raw, sanitizeDeclaration(raw));
  return declarationCache.get(raw) ?? null;
}

export function resolvePaintingLineTrackPoints(
  declaration: PaintingLineMapDeclaration,
  trackId: string | null,
): {
  track: { id: string; name: string; closed: boolean };
  points: PaintingLineMapPoint[];
  connections: Array<{ before: string; after: string; gapMeters: number }>;
} | null {
  if (declaration.version === 1) {
    const track = declaration.tracks.find(candidate => candidate.id === trackId) ?? declaration.tracks[0];
    return track ? { track, points: track.points.map(point => ({ ...point })), connections: [] } : null;
  }
  const track = declaration.tracks.find(candidate => candidate.id === trackId) ?? declaration.tracks[0];
  if (!track) return null;
  const segmentById = new Map(declaration.segments.map(segment => [segment.id, segment]));
  const points: PaintingLineMapPoint[] = [];
  const connections: Array<{ before: string; after: string; gapMeters: number }> = [];
  let previousSegmentId = '';
  for (const segmentId of track.segmentIds) {
    const segment = segmentById.get(segmentId);
    if (!segment) return null;
    const segmentPoints = decodePaintingLinePath(segment.geometry.path);
    if (!segmentPoints) return null;
    const previous = points[points.length - 1];
    const start = segmentPoints[0];
    const gapMeters = previous ? Math.hypot(start.x - previous.x, start.y - previous.y, start.z - previous.z) : 0;
    if (previous && gapMeters > 0.1) {
      connections.push({ before: previousSegmentId, after: segmentId, gapMeters });
      points.push(...createBusinessTransition(points, segmentPoints));
    }
    const append = previous && gapMeters <= 0.01 ? segmentPoints.slice(1) : segmentPoints;
    points.push(...append.map(point => ({ ...point })));
    previousSegmentId = segmentId;
  }
  return points.length >= 2 ? { track, points, connections } : null;
}

function createBusinessTransition(
  points: readonly PaintingLineMapPoint[],
  next: readonly PaintingLineMapPoint[],
): PaintingLineMapPoint[] {
  const start = points[points.length - 1];
  const end = next[0];
  const before = points[points.length - 2] ?? start;
  const after = next[1] ?? end;
  const gap = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
  const startVector = [start.x - before.x, start.y - before.y, start.z - before.z];
  const endVector = [after.x - end.x, after.y - end.y, after.z - end.z];
  const startLength = Math.hypot(...startVector) || 1;
  const endLength = Math.hypot(...endVector) || 1;
  const result: PaintingLineMapPoint[] = [];
  for (let index = 1; index < 16; index += 1) {
    const t = index / 16;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    result.push({
      x: h00 * start.x + h10 * startVector[0] / startLength * gap + h01 * end.x + h11 * endVector[0] / endLength * gap,
      y: h00 * start.y + h10 * startVector[1] / startLength * gap + h01 * end.y + h11 * endVector[1] / endLength * gap,
      z: h00 * start.z + h10 * startVector[2] / startLength * gap + h01 * end.z + h11 * endVector[2] / endLength * gap,
    });
  }
  return result;
}

export function isPaintingLineMapEntity(entity: Entity | undefined): boolean {
  return !!entity?.components.modelAsset && getPaintingLineMapDeclaration(entity.components.modelAsset) !== null;
}
