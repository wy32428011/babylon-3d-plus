import type { PaintingLineGeneratorConfig } from '../../../../editor/model/paintingLineGenerator';

export type PlanarPoint = { x: number; z: number };
export type PaintingLineTrackSample = { position: PlanarPoint; tangent: PlanarPoint };
export type PaintingLineTrack = {
  readonly lengthMeters: number;
  readonly closed: boolean;
  readonly heightMeters?: number;
  normalizeDistance(distanceMeters: number): number;
  sampleAtDistance(distanceMeters: number): PaintingLineTrackSample;
  getPathPoints(): PlanarPoint[];
};

export function createPaintingLineTrack(
  route: PaintingLineGeneratorConfig['route'],
): PaintingLineTrack {
  const length = route.straightLengthMeters;
  const radius = route.radiusMeters;
  if (route.kind === 'oval') return new OvalTrack(length, radius);
  if (route.kind === 's-curve') return new SCurveTrack(length, radius);
  return new StraightTrack(length);
}

export function createPaintingLinePolylineTrack(
  points: readonly { x: number; y: number; z: number }[],
  closed: boolean,
): PaintingLineTrack {
  return new PolylineTrack(points, closed);
}

abstract class BaseTrack implements PaintingLineTrack {
  abstract readonly lengthMeters: number;
  abstract readonly closed: boolean;
  abstract sampleAtDistance(distanceMeters: number): PaintingLineTrackSample;

  normalizeDistance(distanceMeters: number): number {
    if (this.closed) {
      const wrapped = distanceMeters % this.lengthMeters;
      return wrapped < 0 ? wrapped + this.lengthMeters : wrapped;
    }
    return Math.min(this.lengthMeters, Math.max(0, distanceMeters));
  }

  getPathPoints(): PlanarPoint[] {
    const count = this.closed ? 192 : 128;
    const points: PlanarPoint[] = [];
    for (let index = 0; index <= count; index += 1) {
      points.push(this.sampleAtDistance(this.lengthMeters * index / count).position);
    }
    return points;
  }
}

class PolylineTrack extends BaseTrack {
  readonly lengthMeters: number;
  readonly heightMeters: number;
  private readonly points: PlanarPoint[];
  private readonly distances: number[] = [0];

  constructor(points: readonly { x: number; y: number; z: number }[], readonly closed: boolean) {
    super();
    this.points = points.map(point => ({ x: point.x, z: point.z }));
    this.heightMeters = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    for (let index = 1; index < this.points.length; index += 1) {
      this.distances.push(this.distances[index - 1] + planarDistance(this.points[index - 1], this.points[index]));
    }
    if (closed) this.distances.push(this.distances[this.distances.length - 1]
      + planarDistance(this.points[this.points.length - 1], this.points[0]));
    this.lengthMeters = this.distances[this.distances.length - 1];
  }

  sampleAtDistance(distanceMeters: number): PaintingLineTrackSample {
    const distance = this.normalizeDistance(distanceMeters);
    const position = this.sampleRaw(distance).position;
    const window = Math.min(0.25, this.lengthMeters / 100);
    const before = this.sampleRaw(this.normalizeDistance(distance - window)).position;
    const after = this.sampleRaw(this.normalizeDistance(distance + window)).position;
    const tangent = normalizePoint({ x: after.x - before.x, z: after.z - before.z });
    return { position, tangent };
  }

  override getPathPoints(): PlanarPoint[] {
    return this.closed ? [...this.points, this.points[0]] : [...this.points];
  }

  private sampleRaw(distanceMeters: number): PaintingLineTrackSample {
    const distance = this.closed
      ? this.normalizeDistance(distanceMeters)
      : Math.min(this.lengthMeters, Math.max(0, distanceMeters));
    let low = 0;
    let high = this.distances.length - 1;
    while (low + 1 < high) {
      const middle = (low + high) >> 1;
      if (this.distances[middle] <= distance) low = middle;
      else high = middle;
    }
    const start = this.points[low % this.points.length];
    const end = this.points[(low + 1) % this.points.length];
    const segmentLength = this.distances[low + 1] - this.distances[low];
    const ratio = segmentLength > 0 ? (distance - this.distances[low]) / segmentLength : 0;
    return {
      position: { x: start.x + (end.x - start.x) * ratio, z: start.z + (end.z - start.z) * ratio },
      tangent: normalizePoint({ x: end.x - start.x, z: end.z - start.z }),
    };
  }
}

function planarDistance(left: PlanarPoint, right: PlanarPoint): number {
  return Math.hypot(right.x - left.x, right.z - left.z);
}

function normalizePoint(point: PlanarPoint): PlanarPoint {
  const length = Math.hypot(point.x, point.z);
  return length > 1e-12 ? { x: point.x / length, z: point.z / length } : { x: 1, z: 0 };
}

class StraightTrack extends BaseTrack {
  readonly closed = false;
  constructor(readonly lengthMeters: number) { super(); }

  sampleAtDistance(distanceMeters: number): PaintingLineTrackSample {
    return {
      position: { x: this.normalizeDistance(distanceMeters) - this.lengthMeters / 2, z: 0 },
      tangent: { x: 1, z: 0 },
    };
  }
}

class OvalTrack extends BaseTrack {
  readonly closed = true;
  readonly lengthMeters: number;
  private readonly arcLength: number;

  constructor(private readonly straightLength: number, private readonly radius: number) {
    super();
    this.arcLength = Math.PI * radius;
    this.lengthMeters = straightLength * 2 + this.arcLength * 2;
  }

  sampleAtDistance(distanceMeters: number): PaintingLineTrackSample {
    const s = this.normalizeDistance(distanceMeters);
    if (s <= this.straightLength) {
      return { position: { x: -this.straightLength / 2 + s, z: this.radius }, tangent: { x: 1, z: 0 } };
    }
    if (s <= this.straightLength + this.arcLength) {
      const angle = Math.PI / 2 - (s - this.straightLength) / this.radius;
      return {
        position: {
          x: this.straightLength / 2 + this.radius * Math.cos(angle),
          z: this.radius * Math.sin(angle),
        },
        tangent: { x: Math.sin(angle), z: -Math.cos(angle) },
      };
    }
    const bottomStart = this.straightLength + this.arcLength;
    if (s <= bottomStart + this.straightLength) {
      return {
        position: { x: this.straightLength / 2 - (s - bottomStart), z: -this.radius },
        tangent: { x: -1, z: 0 },
      };
    }
    const angle = -Math.PI / 2 - (s - bottomStart - this.straightLength) / this.radius;
    return {
      position: {
        x: -this.straightLength / 2 + this.radius * Math.cos(angle),
        z: this.radius * Math.sin(angle),
      },
      tangent: { x: Math.sin(angle), z: -Math.cos(angle) },
    };
  }
}

class SCurveTrack extends BaseTrack {
  readonly closed = false;
  readonly lengthMeters: number;
  private readonly arcLength: number;

  constructor(private readonly endLength: number, private readonly radius: number) {
    super();
    this.arcLength = Math.PI * radius / 2;
    this.lengthMeters = endLength * 2 + this.arcLength * 2;
  }

  sampleAtDistance(distanceMeters: number): PaintingLineTrackSample {
    const s = this.normalizeDistance(distanceMeters);
    if (s <= this.endLength) {
      return { position: { x: s - this.endLength, z: 0 }, tangent: { x: 1, z: 0 } };
    }
    if (s <= this.endLength + this.arcLength) {
      const angle = -Math.PI / 2 + (s - this.endLength) / this.radius;
      return {
        position: {
          x: this.radius * Math.cos(angle),
          z: this.radius + this.radius * Math.sin(angle),
        },
        tangent: { x: -Math.sin(angle), z: Math.cos(angle) },
      };
    }
    const secondStart = this.endLength + this.arcLength;
    if (s <= secondStart + this.arcLength) {
      const angle = Math.PI - (s - secondStart) / this.radius;
      return {
        position: {
          x: this.radius * 2 + this.radius * Math.cos(angle),
          z: this.radius + this.radius * Math.sin(angle),
        },
        tangent: { x: Math.sin(angle), z: -Math.cos(angle) },
      };
    }
    return {
      position: { x: this.radius * 2 + s - secondStart - this.arcLength, z: this.radius * 2 },
      tangent: { x: 1, z: 0 },
    };
  }
}
