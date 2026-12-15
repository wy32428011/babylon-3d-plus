import {
  decodePaintingLinePath,
  type PaintingLineMapPoint,
  type PaintingLineMapSegment,
} from './paintingLineMapContract.ts';

export type PaintingLineControlGeometry = {
  position: PaintingLineMapPoint;
  matchStatus: 'matched' | 'boundary' | 'unresolved';
  gapMeters: number;
};

type PairConstraint = {
  incomingIndex: number;
  outgoingIndex: number;
  costs: [number, number, number, number];
  confidence: number;
};

const CONTROL_MATCH_TOLERANCE_METERS = 0.1;

function distance(left: PaintingLineMapPoint, right: PaintingLineMapPoint): number {
  return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
}

function average(points: readonly PaintingLineMapPoint[]): PaintingLineMapPoint {
  const divisor = Math.max(1, points.length);
  return points.reduce((result, point) => ({
    x: result.x + point.x / divisor,
    y: result.y + point.y / divisor,
    z: result.z + point.z / divisor,
  }), { x: 0, y: 0, z: 0 });
}

function midpoint(left: PaintingLineMapPoint, right: PaintingLineMapPoint): PaintingLineMapPoint {
  return average([left, right]);
}

function encodePath(points: readonly PaintingLineMapPoint[]): string {
  return points.map(point => [point.x, point.y, point.z]
    .map(value => Object.is(value, -0) ? '0' : value.toFixed(9)).join(',')).join(';');
}

function reversePath(points: readonly PaintingLineMapPoint[]): string {
  return encodePath([...points].reverse());
}

function endpoint(
  points: readonly PaintingLineMapPoint[],
  reversed: boolean,
  kind: 'start' | 'end',
): PaintingLineMapPoint {
  if (kind === 'start') return reversed ? points[points.length - 1] : points[0];
  return reversed ? points[0] : points[points.length - 1];
}

function connectionPoint(
  points: readonly PaintingLineMapPoint[],
  reversed: boolean,
  role: 'incoming' | 'outgoing',
): PaintingLineMapPoint {
  return endpoint(points, reversed, role === 'incoming' ? 'end' : 'start');
}

function connectionCost(
  decoded: readonly PaintingLineMapPoint[][],
  incomingIndex: number,
  outgoingIndex: number,
  incomingReversed: boolean,
  outgoingReversed: boolean,
): number {
  return distance(
    connectionPoint(decoded[incomingIndex], incomingReversed, 'incoming'),
    connectionPoint(decoded[outgoingIndex], outgoingReversed, 'outgoing'),
  );
}

function createPairConstraints(
  segments: readonly PaintingLineMapSegment[],
  decoded: readonly PaintingLineMapPoint[][],
): PairConstraint[] {
  const nodeIds = [...new Set(segments.flatMap(segment => [segment.from, segment.to]))];
  const constraints: PairConstraint[] = [];
  for (const nodeId of nodeIds) {
    const incoming = segments
      .map((segment, index) => ({ segment, index }))
      .filter(entry => entry.segment.kind !== 'junction' && entry.segment.to === nodeId);
    const outgoing = segments
      .map((segment, index) => ({ segment, index }))
      .filter(entry => entry.segment.kind !== 'junction' && entry.segment.from === nodeId);
    for (const before of incoming) {
      for (const after of outgoing) {
        const costs = [0, 1, 2, 3].map(value => {
          const incomingReversed = (value & 2) !== 0;
          const outgoingReversed = (value & 1) !== 0;
          return connectionCost(
            decoded, before.index, after.index, incomingReversed, outgoingReversed,
          );
        }) as PairConstraint['costs'];
        const sorted = [...costs].sort((left, right) => left - right);
        constraints.push({
          incomingIndex: before.index,
          outgoingIndex: after.index,
          costs,
          confidence: sorted[1] - sorted[0],
        });
      }
    }
  }
  return constraints;
}

function orientSegments(
  segments: readonly PaintingLineMapSegment[],
  decoded: readonly PaintingLineMapPoint[][],
): PaintingLineMapSegment[] {
  const constraints = createPairConstraints(segments, decoded);
  const votes = segments.map(() => [0, 0]);
  for (const constraint of constraints) {
    const best = constraint.costs.reduce(
      (bestIndex, cost, index) => cost < constraint.costs[bestIndex] ? index : bestIndex,
      0,
    );
    if (constraint.confidence <= 1e-9) continue;
    votes[constraint.incomingIndex][(best & 2) >> 1] += constraint.confidence;
    votes[constraint.outgoingIndex][best & 1] += constraint.confidence;
  }
  const oriented = segments.map((segment, index) => {
    const reversed = votes[index][1] > votes[index][0];
    if (!reversed || segment.kind === 'junction') return { ...segment, geometry: { ...segment.geometry } };
    return {
      ...segment,
      geometry: {
        ...segment.geometry,
        path: reversePath(decoded[index]),
      },
    };
  });
  return oriented.map((segment, index) => {
    if (segment.kind !== 'junction') return segment;
    const incoming = oriented.filter(candidate => candidate.kind !== 'junction'
      && candidate.to === segment.from);
    const outgoing = oriented.filter(candidate => candidate.kind !== 'junction'
      && candidate.from === segment.from);
    const points = decoded[index];
    const candidates = [points[0], points[points.length - 1]];
    const nearest = (point: PaintingLineMapPoint, targets: readonly PaintingLineMapPoint[]) => (
      targets.length ? Math.min(...targets.map(target => distance(point, target))) : Infinity
    );
    const outgoingPoints = outgoing.map(candidate => {
      const path = decodePaintingLinePath(candidate.geometry.path)!;
      return path[0];
    });
    const incomingPoints = incoming.map(candidate => {
      const path = decodePaintingLinePath(candidate.geometry.path)!;
      return path[path.length - 1];
    });
    const control = outgoingPoints.length
      ? candidates.reduce((best, point) => nearest(point, outgoingPoints) < nearest(best, outgoingPoints)
        ? point : best)
      : null;
    const entry = !control && incomingPoints.length
      ? candidates.reduce((best, point) => nearest(point, incomingPoints) < nearest(best, incomingPoints)
        ? point : best)
      : null;
    const shouldReverse = control ? points[0] === control : entry ? points[points.length - 1] === entry : false;
    return shouldReverse ? {
      ...segment,
      geometry: { ...segment.geometry, path: reversePath(points) },
    } : segment;
  });
}

function resolveControlPositions(
  segments: readonly PaintingLineMapSegment[],
): Map<string, PaintingLineControlGeometry> {
  const decoded = segments.map(segment => decodePaintingLinePath(segment.geometry.path)!);
  const nodeIds = [...new Set(segments.flatMap(segment => [segment.from, segment.to]))];
  const controls = new Map<string, PaintingLineControlGeometry>();
  for (const nodeId of nodeIds) {
    const incoming = segments
      .map((segment, index) => ({ segment, points: decoded[index] }))
      .filter(entry => entry.segment.kind !== 'junction' && entry.segment.to === nodeId);
    const outgoing = segments
      .map((segment, index) => ({ segment, points: decoded[index] }))
      .filter(entry => entry.segment.kind !== 'junction' && entry.segment.from === nodeId);
    const junction = segments
      .map((segment, index) => ({ segment, points: decoded[index] }))
      .find(entry => entry.segment.kind === 'junction' && entry.segment.from === nodeId);
    if (junction) {
      const targets = outgoing.length
        ? outgoing.map(entry => entry.points[0])
        : incoming.map(entry => entry.points[entry.points.length - 1]);
      const candidates = [junction.points[0], junction.points[junction.points.length - 1]];
      const position = candidates.reduce((best, point) => {
        const gap = targets.length ? Math.min(...targets.map(target => distance(point, target))) : 0;
        const bestGap = targets.length ? Math.min(...targets.map(target => distance(best, target))) : 0;
        return gap < bestGap ? point : best;
      });
      controls.set(nodeId, { position: { ...position }, matchStatus: 'matched', gapMeters: 0 });
      continue;
    }
    const incomingPoints = incoming.map(entry => entry.points[entry.points.length - 1]);
    const outgoingPoints = outgoing.map(entry => entry.points[0]);
    if (incomingPoints.length && outgoingPoints.length) {
      const pairs = incomingPoints.flatMap(before => outgoingPoints.map(after => ({
        before,
        after,
        gap: distance(before, after),
      })));
      const nearest = pairs.reduce((best, pair) => pair.gap < best.gap ? pair : best);
      const position = incomingPoints.length === 1 && outgoingPoints.length === 1
        ? midpoint(nearest.before, nearest.after)
        : outgoingPoints.length === 1 ? outgoingPoints[0] : incomingPoints[0];
      const gapMeters = incomingPoints.length === 1 && outgoingPoints.length === 1
        ? nearest.gap
        : Math.max(
          ...incomingPoints.map(point => Math.min(...outgoingPoints.map(target => distance(point, target)))),
          ...outgoingPoints.map(point => Math.min(...incomingPoints.map(target => distance(point, target)))),
        );
      controls.set(nodeId, {
        position: { ...position },
        matchStatus: incomingPoints.length === 1 && outgoingPoints.length === 1
          && gapMeters > CONTROL_MATCH_TOLERANCE_METERS ? 'unresolved' : 'matched',
        gapMeters,
      });
      continue;
    }
    const boundaryPoints = incomingPoints.length ? incomingPoints : outgoingPoints;
    if (!boundaryPoints.length) continue;
    controls.set(nodeId, {
      position: average(boundaryPoints),
      matchStatus: 'boundary',
      gapMeters: 0,
    });
  }
  return controls;
}

export function resolvePaintingLineBusinessGeometry(
  segments: readonly PaintingLineMapSegment[],
): {
  segments: PaintingLineMapSegment[];
  controls: Map<string, PaintingLineControlGeometry>;
} {
  const decoded = segments.map(segment => {
    const points = decodePaintingLinePath(segment.geometry.path);
    if (!points) throw new Error(`轨道段 ${segment.id} 缺少有效几何。`);
    return points;
  });
  const oriented = orientSegments(segments, decoded);
  return { segments: oriented, controls: resolveControlPositions(oriented) };
}
