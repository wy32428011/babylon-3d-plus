import type { PaintingLineRigMeasurements } from '../../../../editor/model/paintingLineRig';
import type { PaintingLineTrack, PlanarPoint } from './paintingLineTrack';

export type CarrierDistances = [number, number, number, number];
export type CarrierKinematicsSolution = {
  distances: CarrierDistances;
  maxResidualMeters: number;
};
export type CarrierKinematicsResult =
  | { ok: true; solution: CarrierKinematicsSolution }
  | { ok: false; reason: string };

const SOLVER_TOLERANCE_METERS = 1e-7;
const SOLVER_MAX_ITERATIONS = 24;
const SOLVER_DERIVATIVE_STEP_METERS = 1e-5;
const SOLVER_MAX_STEP_METERS = 0.75;
const OPEN_TRACK_ENDPOINT_MARGIN_METERS = 0.05;

export function createRestCarrierDistances(
  leadDistanceMeters: number,
  measurements: PaintingLineRigMeasurements,
): CarrierDistances {
  const { pairLengthsMeters, baseLengthMeters } = measurements;
  const secondPairLead = leadDistanceMeters + baseLengthMeters
    + (pairLengthsMeters[0] - pairLengthsMeters[1]) / 2;
  return [
    leadDistanceMeters,
    leadDistanceMeters + pairLengthsMeters[0],
    secondPairLead,
    secondPairLead + pairLengthsMeters[1],
  ];
}

export function getPaintingLineLeadRange(
  track: PaintingLineTrack,
  measurements: PaintingLineRigMeasurements,
): { min: number; max: number } {
  if (track.closed) return { min: 0, max: track.lengthMeters };
  const restSpan = measurements.baseLengthMeters
    + (measurements.pairLengthsMeters[0] + measurements.pairLengthsMeters[1]) / 2;
  return {
    min: 0,
    max: Math.max(0, track.lengthMeters - restSpan - OPEN_TRACK_ENDPOINT_MARGIN_METERS),
  };
}

export function solvePaintingLineCarrier(
  track: PaintingLineTrack,
  leadDistanceMeters: number,
  measurements: PaintingLineRigMeasurements,
  previous?: readonly number[],
): CarrierKinematicsResult {
  const rest = createRestCarrierDistances(leadDistanceMeters, measurements);
  let candidate: CarrierDistances = previous?.length === 4 && previous.every(Number.isFinite)
    ? [
      track.normalizeDistance(previous[0] + leadDistanceMeters - previous[0]),
      track.normalizeDistance(previous[1] + leadDistanceMeters - previous[0]),
      track.normalizeDistance(previous[2] + leadDistanceMeters - previous[0]),
      track.normalizeDistance(previous[3] + leadDistanceMeters - previous[0]),
    ]
    : rest.map(track.normalizeDistance, track) as CarrierDistances;
  candidate[0] = track.normalizeDistance(leadDistanceMeters);
  if (!isCandidateValid(track, candidate)) return { ok: false, reason: '初始行程超出四轮组有效范围。' };

  let residual = residualVector(track, candidate, measurements);
  let residualNorm = vectorLength(residual);
  for (let iteration = 0; iteration < SOLVER_MAX_ITERATIONS; iteration += 1) {
    if (residualNorm <= SOLVER_TOLERANCE_METERS) {
      return { ok: true, solution: { distances: candidate, maxResidualMeters: residualNorm } };
    }
    const jacobian = createJacobian(track, candidate, measurements);
    const step = solve3x3(jacobian, residual.map(value => -value));
    if (!step) return { ok: false, reason: '当前曲率下装配约束奇异，无法保持刚性连接。' };
    const largestStep = Math.max(...step.map(Math.abs));
    if (largestStep > SOLVER_MAX_STEP_METERS) {
      const scale = SOLVER_MAX_STEP_METERS / largestStep;
      step[0] *= scale; step[1] *= scale; step[2] *= scale;
    }

    let accepted = false;
    for (let lineSearch = 0; lineSearch < 8; lineSearch += 1) {
      const scale = 1 / 2 ** lineSearch;
      const next: CarrierDistances = [
        candidate[0],
        track.normalizeDistance(candidate[1] + step[0] * scale),
        track.normalizeDistance(candidate[2] + step[1] * scale),
        track.normalizeDistance(candidate[3] + step[2] * scale),
      ];
      if (!isCandidateValid(track, next)) continue;
      const nextResidual = residualVector(track, next, measurements);
      const nextNorm = vectorLength(nextResidual);
      if (!Number.isFinite(nextNorm) || nextNorm >= residualNorm) continue;
      candidate = next;
      residual = nextResidual;
      residualNorm = nextNorm;
      accepted = true;
      break;
    }
    if (!accepted) return { ok: false, reason: '当前路线曲率过大或包含不连续点，装配求解未收敛。' };
  }
  return residualNorm <= SOLVER_TOLERANCE_METERS
    ? { ok: true, solution: { distances: candidate, maxResidualMeters: residualNorm } }
    : { ok: false, reason: '装配求解超过迭代上限。' };
}

export function advancePaintingLineDrive(
  currentDistanceMeters: number,
  signedDeltaMeters: number,
  track: PaintingLineTrack,
  playback: 'once' | 'loop' | 'ping-pong',
  measurements: PaintingLineRigMeasurements,
): { distanceMeters: number; direction: 1 | -1; finished: boolean } {
  if (track.closed || playback === 'loop') {
    return { distanceMeters: track.normalizeDistance(currentDistanceMeters + signedDeltaMeters), direction: signedDeltaMeters < 0 ? -1 : 1, finished: false };
  }
  const range = getPaintingLineLeadRange(track, measurements);
  const requested = currentDistanceMeters + signedDeltaMeters;
  if (playback === 'once') {
    const distanceMeters = Math.min(range.max, Math.max(range.min, requested));
    return {
      distanceMeters,
      direction: signedDeltaMeters < 0 ? -1 : 1,
      finished: distanceMeters === range.min || distanceMeters === range.max,
    };
  }

  let distanceMeters = requested;
  let direction: 1 | -1 = signedDeltaMeters < 0 ? -1 : 1;
  for (let iteration = 0; iteration < 8 && (distanceMeters < range.min || distanceMeters > range.max); iteration += 1) {
    if (distanceMeters > range.max) distanceMeters = range.max - (distanceMeters - range.max);
    else distanceMeters = range.min + (range.min - distanceMeters);
    direction = direction === 1 ? -1 : 1;
  }
  return {
    distanceMeters: Math.min(range.max, Math.max(range.min, distanceMeters)),
    direction,
    finished: false,
  };
}

function residualVector(
  track: PaintingLineTrack,
  distances: CarrierDistances,
  measurements: PaintingLineRigMeasurements,
): [number, number, number] {
  const points = distances.map(distance => track.sampleAtDistance(distance).position) as [PlanarPoint, PlanarPoint, PlanarPoint, PlanarPoint];
  const firstPivot = midpoint(points[0], points[1]);
  const secondPivot = midpoint(points[2], points[3]);
  return [
    distance(points[0], points[1]) - measurements.pairLengthsMeters[0],
    distance(points[2], points[3]) - measurements.pairLengthsMeters[1],
    distance(firstPivot, secondPivot) - measurements.baseLengthMeters,
  ];
}

function createJacobian(
  track: PaintingLineTrack,
  distances: CarrierDistances,
  measurements: PaintingLineRigMeasurements,
): number[][] {
  const columns = [1, 2, 3].map(index => {
    const shifted = [...distances] as CarrierDistances;
    shifted[index] += SOLVER_DERIVATIVE_STEP_METERS;
    const forward = residualVector(track, shifted, measurements);
    shifted[index] -= SOLVER_DERIVATIVE_STEP_METERS * 2;
    const backward = residualVector(track, shifted, measurements);
    return forward.map((value, row) => (value - backward[row]) / (SOLVER_DERIVATIVE_STEP_METERS * 2));
  });
  return [0, 1, 2].map(row => columns.map(column => column[row]));
}

function solve3x3(matrix: number[][], values: number[]): [number, number, number] | null {
  const augmented = matrix.map((row, index) => [...row, values[index]]);
  for (let column = 0; column < 3; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 3; row += 1) {
      if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    }
    if (Math.abs(augmented[pivot][column]) < 1e-10 || !Number.isFinite(augmented[pivot][column])) return null;
    [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
    const divisor = augmented[column][column];
    for (let entry = column; entry < 4; entry += 1) augmented[column][entry] /= divisor;
    for (let row = 0; row < 3; row += 1) {
      if (row === column) continue;
      const factor = augmented[row][column];
      for (let entry = column; entry < 4; entry += 1) augmented[row][entry] -= factor * augmented[column][entry];
    }
  }
  const result = [augmented[0][3], augmented[1][3], augmented[2][3]] as [number, number, number];
  return result.every(Number.isFinite) ? result : null;
}

function isCandidateValid(track: PaintingLineTrack, distances: CarrierDistances): boolean {
  if (!distances.every(Number.isFinite)) return false;
  if (track.closed) return true;
  return distances.every(distance => distance >= -1e-8 && distance <= track.lengthMeters + 1e-8)
    && distances[0] < distances[1] && distances[1] < distances[2] && distances[2] < distances[3];
}

function midpoint(a: PlanarPoint, b: PlanarPoint): PlanarPoint {
  return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
}

function distance(a: PlanarPoint, b: PlanarPoint): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function vectorLength(vector: readonly number[]): number {
  return Math.hypot(...vector);
}
