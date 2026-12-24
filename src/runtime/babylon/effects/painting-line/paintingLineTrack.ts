import type { PaintingLineGeneratorConfig } from '../../../../editor/model/paintingLineGenerator';

export type PlanarPoint = { x: number; z: number };
export type PaintingLineTrackSample = { position: PlanarPoint; tangent: PlanarPoint };
/** 涂装线线体 paintingLineMap 记录下层钢轨外底面（localY=0）；100mm C 型轨道内腔 [0.009, 0.091] 中心相对轨底抬升 0.05m，使 82mm 滚轮完整嵌入轨槽。 */
export const PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS = 0.05;
/** ST/DC 文字立标中心相对线体业务节点的高度偏移（米），高于线体内部梁柱钢构。 */
export const PAINTING_LINE_DEVICE_LABEL_HEIGHT_OFFSET_METERS = 2.2;
export type PaintingLineTrack = {
  readonly lengthMeters: number;
  readonly closed: boolean;
  readonly heightMeters?: number;
  normalizeDistance(distanceMeters: number): number;
  sampleAtDistance(distanceMeters: number): PaintingLineTrackSample;
  samplePositionToRef?(distanceMeters: number, target: PlanarPoint): PlanarPoint;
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

  samplePositionToRef(distanceMeters: number, target: PlanarPoint): PlanarPoint {
    const position = this.sampleAtDistance(distanceMeters).position;
    target.x = position.x;
    target.z = position.z;
    return target;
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
  private lastSegmentIndex = 0;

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
    const position = { x: 0, z: 0 };
    this.samplePositionRawToRef(distance, position);
    const window = Math.min(0.25, this.lengthMeters / 100);
    const before = { x: 0, z: 0 };
    const after = { x: 0, z: 0 };
    this.samplePositionRawToRef(this.normalizeDistance(distance - window), before);
    this.samplePositionRawToRef(this.normalizeDistance(distance + window), after);
    const tangent = normalizePoint({ x: after.x - before.x, z: after.z - before.z });
    return { position, tangent };
  }

  override samplePositionToRef(distanceMeters: number, target: PlanarPoint): PlanarPoint {
    return this.samplePositionRawToRef(distanceMeters, target);
  }

  override getPathPoints(): PlanarPoint[] {
    return this.closed ? [...this.points, this.points[0]] : [...this.points];
  }

  private findSegmentIndex(distance: number): number {
    const distances = this.distances;
    const maxIndex = distances.length - 2;
    if (maxIndex <= 0) return 0;
    const cached = this.lastSegmentIndex;
    if (cached >= 0 && cached <= maxIndex) {
      if (distances[cached] <= distance && distance <= distances[cached + 1]) return cached;
      if (cached + 1 <= maxIndex && distances[cached + 1] <= distance && distance <= distances[cached + 2]) {
        this.lastSegmentIndex = cached + 1;
        return cached + 1;
      }
      if (cached > 0 && distances[cached - 1] <= distance && distance <= distances[cached]) {
        this.lastSegmentIndex = cached - 1;
        return cached - 1;
      }
    }
    let low = 0;
    let high = distances.length - 1;
    while (low + 1 < high) {
      const middle = (low + high) >> 1;
      if (distances[middle] <= distance) low = middle;
      else high = middle;
    }
    this.lastSegmentIndex = low;
    return low;
  }

  private samplePositionRawToRef(distanceMeters: number, target: PlanarPoint): PlanarPoint {
    const distance = this.closed
      ? this.normalizeDistance(distanceMeters)
      : Math.min(this.lengthMeters, Math.max(0, distanceMeters));
    const low = this.findSegmentIndex(distance);
    const pointCount = this.points.length;
    const start = this.points[low % pointCount];
    const end = this.points[(low + 1) % pointCount];
    const segmentLength = this.distances[low + 1] - this.distances[low];
    const ratio = segmentLength > 0 ? (distance - this.distances[low]) / segmentLength : 0;
    target.x = start.x + (end.x - start.x) * ratio;
    target.z = start.z + (end.z - start.z) * ratio;
    return target;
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

  override samplePositionToRef(distanceMeters: number, target: PlanarPoint): PlanarPoint {
    target.x = this.normalizeDistance(distanceMeters) - this.lengthMeters / 2;
    target.z = 0;
    return target;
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
