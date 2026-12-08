import type { PaintingLineGeneratorConfig } from '../../../../editor/model/paintingLineGenerator';

export type PlanarPoint = { x: number; z: number };
export type PaintingLineTrackSample = { position: PlanarPoint; tangent: PlanarPoint };
export type PaintingLineTrack = {
  readonly lengthMeters: number;
  readonly closed: boolean;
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
