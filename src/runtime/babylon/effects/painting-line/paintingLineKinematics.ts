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

const TMP_POINTS: [PlanarPoint, PlanarPoint, PlanarPoint, PlanarPoint] = [
  { x: 0, z: 0 },
  { x: 0, z: 0 },
  { x: 0, z: 0 },
  { x: 0, z: 0 },
];
const TMP_RESIDUAL: [number, number, number] = [0, 0, 0];
const TMP_NEXT_RESIDUAL: [number, number, number] = [0, 0, 0];
const TMP_FORWARD: [number, number, number] = [0, 0, 0];
const TMP_BACKWARD: [number, number, number] = [0, 0, 0];
const TMP_SHIFTED: CarrierDistances = [0, 0, 0, 0];
const TMP_NEXT: CarrierDistances = [0, 0, 0, 0];
const TMP_STEP: [number, number, number] = [0, 0, 0];
const TMP_AUGMENTED: [number[], number[], number[]] = [
  [0, 0, 0, 0],
  [0, 0, 0, 0],
  [0, 0, 0, 0],
];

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
  const candidate: CarrierDistances = previous?.length === 4 && previous.every(Number.isFinite)
    ? [
      track.normalizeDistance(previous[0] + leadDistanceMeters - previous[0]),
      track.normalizeDistance(previous[1] + leadDistanceMeters - previous[0]),
      track.normalizeDistance(previous[2] + leadDistanceMeters - previous[0]),
      track.normalizeDistance(previous[3] + leadDistanceMeters - previous[0]),
    ]
    : rest.map(track.normalizeDistance, track) as CarrierDistances;
  candidate[0] = track.normalizeDistance(leadDistanceMeters);
  if (!isCandidateValid(track, candidate)) return { ok: false, reason: '初始行程超出四轮组有效范围。' };

  let residualNorm = computeResidual(track, candidate, measurements, TMP_RESIDUAL);
  for (let iteration = 0; iteration < SOLVER_MAX_ITERATIONS; iteration += 1) {
    if (residualNorm <= SOLVER_TOLERANCE_METERS) {
      return { ok: true, solution: { distances: candidate, maxResidualMeters: residualNorm } };
    }
    fillJacobianAndRhs(track, candidate, measurements, TMP_RESIDUAL);
    const solved = solve3x3InPlace(TMP_AUGMENTED, TMP_STEP);
    if (!solved) return { ok: false, reason: '当前曲率下装配约束奇异，无法保持刚性连接。' };
    const largestStep = Math.max(Math.abs(TMP_STEP[0]), Math.abs(TMP_STEP[1]), Math.abs(TMP_STEP[2]));
    if (largestStep > SOLVER_MAX_STEP_METERS) {
      const scale = SOLVER_MAX_STEP_METERS / largestStep;
      TMP_STEP[0] *= scale; TMP_STEP[1] *= scale; TMP_STEP[2] *= scale;
    }

    let accepted = false;
    for (let lineSearch = 0; lineSearch < 8; lineSearch += 1) {
      const scale = 1 / 2 ** lineSearch;
      TMP_NEXT[0] = candidate[0];
      TMP_NEXT[1] = track.normalizeDistance(candidate[1] + TMP_STEP[0] * scale);
      TMP_NEXT[2] = track.normalizeDistance(candidate[2] + TMP_STEP[1] * scale);
      TMP_NEXT[3] = track.normalizeDistance(candidate[3] + TMP_STEP[2] * scale);
      if (!isCandidateValid(track, TMP_NEXT)) continue;
      const nextNorm = computeResidual(track, TMP_NEXT, measurements, TMP_NEXT_RESIDUAL);
      if (!Number.isFinite(nextNorm) || nextNorm >= residualNorm) continue;
      candidate[1] = TMP_NEXT[1];
      candidate[2] = TMP_NEXT[2];
      candidate[3] = TMP_NEXT[3];
      TMP_RESIDUAL[0] = TMP_NEXT_RESIDUAL[0];
      TMP_RESIDUAL[1] = TMP_NEXT_RESIDUAL[1];
      TMP_RESIDUAL[2] = TMP_NEXT_RESIDUAL[2];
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

function samplePoint(track: PaintingLineTrack, distanceMeters: number, target: PlanarPoint): void {
  if (track.samplePositionToRef) {
    track.samplePositionToRef(distanceMeters, target);
    return;
  }
  const position = track.sampleAtDistance(distanceMeters).position;
  target.x = position.x;
  target.z = position.z;
}

function computeResidual(
  track: PaintingLineTrack,
  distances: CarrierDistances,
  measurements: PaintingLineRigMeasurements,
  out: [number, number, number],
): number {
  samplePoint(track, distances[0], TMP_POINTS[0]);
  samplePoint(track, distances[1], TMP_POINTS[1]);
  samplePoint(track, distances[2], TMP_POINTS[2]);
  samplePoint(track, distances[3], TMP_POINTS[3]);
  const p0 = TMP_POINTS[0];
  const p1 = TMP_POINTS[1];
  const p2 = TMP_POINTS[2];
  const p3 = TMP_POINTS[3];
  const firstPivotX = (p0.x + p1.x) * 0.5;
  const firstPivotZ = (p0.z + p1.z) * 0.5;
  const secondPivotX = (p2.x + p3.x) * 0.5;
  const secondPivotZ = (p2.z + p3.z) * 0.5;
  const r0 = Math.hypot(p0.x - p1.x, p0.z - p1.z) - measurements.pairLengthsMeters[0];
  const r1 = Math.hypot(p2.x - p3.x, p2.z - p3.z) - measurements.pairLengthsMeters[1];
  const r2 = Math.hypot(firstPivotX - secondPivotX, firstPivotZ - secondPivotZ) - measurements.baseLengthMeters;
  out[0] = r0;
  out[1] = r1;
  out[2] = r2;
  return Math.hypot(r0, r1, r2);
}

function fillJacobianAndRhs(
  track: PaintingLineTrack,
  distances: CarrierDistances,
  measurements: PaintingLineRigMeasurements,
  residual: readonly [number, number, number],
): void {
  const invTwoStep = 1 / (SOLVER_DERIVATIVE_STEP_METERS * 2);
  TMP_SHIFTED[0] = distances[0];
  TMP_SHIFTED[1] = distances[1];
  TMP_SHIFTED[2] = distances[2];
  TMP_SHIFTED[3] = distances[3];
  for (let column = 0; column < 3; column += 1) {
    const distanceIndex = column + 1;
    const base = distances[distanceIndex];
    TMP_SHIFTED[distanceIndex] = base + SOLVER_DERIVATIVE_STEP_METERS;
    computeResidual(track, TMP_SHIFTED, measurements, TMP_FORWARD);
    TMP_SHIFTED[distanceIndex] = base - SOLVER_DERIVATIVE_STEP_METERS;
    computeResidual(track, TMP_SHIFTED, measurements, TMP_BACKWARD);
    TMP_SHIFTED[distanceIndex] = base;
    TMP_AUGMENTED[0][column] = (TMP_FORWARD[0] - TMP_BACKWARD[0]) * invTwoStep;
    TMP_AUGMENTED[1][column] = (TMP_FORWARD[1] - TMP_BACKWARD[1]) * invTwoStep;
    TMP_AUGMENTED[2][column] = (TMP_FORWARD[2] - TMP_BACKWARD[2]) * invTwoStep;
  }
  TMP_AUGMENTED[0][3] = -residual[0];
  TMP_AUGMENTED[1][3] = -residual[1];
  TMP_AUGMENTED[2][3] = -residual[2];
}

function solve3x3InPlace(augmented: [number[], number[], number[]], out: [number, number, number]): boolean {
  for (let column = 0; column < 3; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 3; row += 1) {
      if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
    }
    if (Math.abs(augmented[pivot][column]) < 1e-10 || !Number.isFinite(augmented[pivot][column])) return false;
    if (pivot !== column) {
      const swap = augmented[column];
      augmented[column] = augmented[pivot];
      augmented[pivot] = swap;
    }
    const pivotRow = augmented[column];
    const divisor = pivotRow[column];
    for (let entry = column; entry < 4; entry += 1) pivotRow[entry] /= divisor;
    for (let row = 0; row < 3; row += 1) {
      if (row === column) continue;
      const targetRow = augmented[row];
      const factor = targetRow[column];
      for (let entry = column; entry < 4; entry += 1) targetRow[entry] -= factor * pivotRow[entry];
    }
  }
  const r0 = augmented[0][3];
  const r1 = augmented[1][3];
  const r2 = augmented[2][3];
  if (!Number.isFinite(r0) || !Number.isFinite(r1) || !Number.isFinite(r2)) return false;
  out[0] = r0;
  out[1] = r1;
  out[2] = r2;
  return true;
}

function isCandidateValid(track: PaintingLineTrack, distances: CarrierDistances): boolean {
  if (!Number.isFinite(distances[0]) || !Number.isFinite(distances[1])
    || !Number.isFinite(distances[2]) || !Number.isFinite(distances[3])) return false;
  if (track.closed) return true;
  const max = track.lengthMeters + 1e-8;
  return distances[0] >= -1e-8 && distances[0] <= max
    && distances[1] >= -1e-8 && distances[1] <= max
    && distances[2] >= -1e-8 && distances[2] <= max
    && distances[3] >= -1e-8 && distances[3] <= max
    && distances[0] < distances[1] && distances[1] < distances[2] && distances[2] < distances[3];
}
