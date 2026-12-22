import type { DeviceTelemetrySnapshot } from '../../../mqtt/deviceTelemetry';
import { resolvePaintingLineBusinessGeometry } from '../../../../../electron/shared/paintingLineBusinessGeometry';
import {
  decodePaintingLinePath,
  type PaintingLineMapDeclaration,
  type PaintingLineMapPoint,
  type PaintingLineMapSegment,
} from '../../../../../electron/shared/paintingLineMapContract';
import { resolvePaintingLineTrackPoints } from '../../../../editor/model/paintingLineMap';
import { createPaintingLinePolylineTrack, type PaintingLineTrack, type PaintingLineTrackSample } from './paintingLineTrack';

export const PAINTING_LINE_STOPPER_DEVICE_TYPE = 'stopper_tz';
const STOPPER_END_MARGIN_METERS = 0.05;
const MAX_ROUTE_NODES = 512;

export type PaintingLineStopperState = {
  assetCode: string;
  occupiedSkidNos: readonly string[];
  /** 与 occupiedSkidNos 下标对齐的小车类型；字段缺失时可省略。 */
  occupiedSkidWorkpieceTypes?: readonly (string | null)[];
  /** 与 occupiedSkidNos 下标对齐的货物颜色原始值；字段缺失时可省略。 */
  occupiedSkidPaintColors?: readonly (string | null)[];
};

type NormalizedPaintingLineStopperState = {
  assetCode: string;
  occupiedSkidNos: readonly string[];
  occupiedSkidWorkpieceTypes: readonly (string | null)[];
  occupiedSkidPaintColors: readonly (string | null)[];
};

type PaintingLineVehicleAppearance = {
  workpieceType: string | null;
  paintColorValue: string | null;
};

export type PaintingLineTrafficRoute = {
  key: string;
  segmentIds: readonly string[];
  track: PaintingLineTrack;
  originStopperId: string | null;
  destinationStopperId: string | null;
  destinationReported: boolean;
  switchDistances: readonly number[];
};

export type PaintingLineTrafficVehicle = {
  readonly skidNo: string;
  route: PaintingLineTrafficRoute;
  distanceMeters: number;
  state: 'queued' | 'moving';
  stopperId: string | null;
  originStopperId: string | null;
  positionInitialized: boolean;
  workpieceType: string | null;
  paintColorValue: string | null;
};

type TrafficVehicleHooks = {
  createVehicle(vehicle: PaintingLineTrafficVehicle): void;
  disposeVehicle(vehicle: PaintingLineTrafficVehicle): void;
  isVehicleKnown?(skidNo: string): boolean;
};

type RouteSearchEntry = {
  nodeId: string;
  segmentIds: string[];
  distanceMeters: number;
};

type VehicleSpacingContext = {
  routeVehicles: Map<string, PaintingLineTrafficVehicle[]>;
  samples: Map<PaintingLineTrafficVehicle, PaintingLineTrackSample>;
  grid: Map<string, PaintingLineTrafficVehicle[]>;
  cellSize: number;
};

export function readPaintingLineStopperState(
  snapshot: DeviceTelemetrySnapshot,
): PaintingLineStopperState | null {
  if (snapshot.deviceType !== PAINTING_LINE_STOPPER_DEVICE_TYPE || !/^ST\d+$/.test(snapshot.assetCode)) {
    return null;
  }
  const value = snapshot.fields.occupiedSkidNos;
  if (!Array.isArray(value)) return null;
  const rawTypes = snapshot.fields.occupiedSkidWorkpieceTypes;
  const rawColors = snapshot.fields.occupiedSkidPaintColors;
  const occupiedSkidNos: string[] = [];
  const occupiedSkidWorkpieceTypes: (string | null)[] = [];
  const occupiedSkidPaintColors: (string | null)[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== 'string' && typeof item !== 'number') return null;
    const skidNo = String(item).trim();
    if (!skidNo || skidNo.length > 128 || (typeof item === 'number' && !Number.isFinite(item))) return null;
    if (seen.has(skidNo)) continue;
    seen.add(skidNo);
    occupiedSkidNos.push(skidNo);
    occupiedSkidWorkpieceTypes.push(readAlignedArrayItem(rawTypes, index));
    occupiedSkidPaintColors.push(readAlignedArrayItem(rawColors, index));
  }
  return {
    assetCode: snapshot.assetCode,
    occupiedSkidNos,
    ...(Array.isArray(rawTypes) ? { occupiedSkidWorkpieceTypes } : {}),
    ...(Array.isArray(rawColors) ? { occupiedSkidPaintColors } : {}),
  };
}

function readAlignedArrayItem(source: unknown, index: number): string | null {
  if (!Array.isArray(source)) return null;
  const item = source[index];
  if (typeof item === 'number') return Number.isFinite(item) ? String(item) : null;
  if (typeof item !== 'string') return null;
  const text = item.trim();
  return text ? text.slice(0, 128) : null;
}

function normalizeAlignedArray(source: readonly (string | null)[] | undefined, length: number): (string | null)[] {
  return Array.from({ length }, (_, index) => readAlignedArrayItem(source, index));
}

export class PaintingLineTrafficGraph {
  private readonly segments = new Map<string, PaintingLineMapSegment>();
  private readonly outgoing = new Map<string, PaintingLineMapSegment[]>();
  private readonly incoming = new Map<string, PaintingLineMapSegment[]>();
  private readonly junctions = new Map<string, PaintingLineMapSegment>();
  private readonly downstreamStoppers = new Map<string, ReadonlyMap<string, number>>();
  private readonly departureRouteCache = new Map<string, PaintingLineTrafficRoute | null>();
  private readonly declaration: PaintingLineMapDeclaration;

  constructor(declaration: PaintingLineMapDeclaration) {
    if (declaration.version !== 2) throw new Error('停止器调度需要 paintingLineMap v2 业务图。');
    const geometry = resolvePaintingLineBusinessGeometry(declaration.segments);
    this.declaration = { ...declaration, segments: geometry.segments };
    for (const segment of geometry.segments) {
      this.segments.set(segment.id, segment);
      if (segment.kind === 'junction') {
        this.junctions.set(segment.from, segment);
        continue;
      }
      appendMapValue(this.outgoing, segment.from, segment);
      appendMapValue(this.incoming, segment.to, segment);
    }
  }

  hasStopper(stopperId: string): boolean {
    return this.outgoing.has(stopperId) || this.incoming.has(stopperId) || this.junctions.has(stopperId);
  }

  resolveDownstreamOwner(stopperIds: readonly string[]): string | null {
    const candidates = [...new Set(stopperIds)]
      .filter(stopperId => this.hasStopper(stopperId))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    let selected = candidates[0] ?? null;
    for (const candidate of candidates.slice(1)) {
      if (!selected || candidate === selected) continue;
      const selectedToCandidate = this.getDownstreamStoppers(selected).get(candidate) ?? Infinity;
      const candidateToSelected = this.getDownstreamStoppers(candidate).get(selected) ?? Infinity;
      if (selectedToCandidate < candidateToSelected) selected = candidate;
    }
    return selected;
  }

  private getDownstreamStoppers(originStopperId: string): ReadonlyMap<string, number> {
    const cached = this.downstreamStoppers.get(originStopperId);
    if (cached) return cached;
    const downstream = new Map<string, number>();
    const visited = new Set<string>();
    const queue: RouteSearchEntry[] = [{ nodeId: originStopperId, segmentIds: [], distanceMeters: 0 }];
    while (queue.length > 0 && visited.size < MAX_ROUTE_NODES) {
      queue.sort((left, right) => left.distanceMeters - right.distanceMeters);
      const current = queue.shift()!;
      if (visited.has(current.nodeId)) continue;
      visited.add(current.nodeId);
      if (current.nodeId !== originStopperId && /^ST\d+$/.test(current.nodeId)) {
        downstream.set(current.nodeId, current.distanceMeters);
      }
      for (const segment of this.outgoing.get(current.nodeId) ?? []) {
        if (visited.has(segment.to)) continue;
        queue.push({
          nodeId: segment.to,
          segmentIds: [],
          distanceMeters: current.distanceMeters + segmentLength(segment),
        });
      }
    }
    this.downstreamStoppers.set(originStopperId, downstream);
    return downstream;
  }

  createDepartureRoute(
    originStopperId: string,
    skidNo: string,
    states: ReadonlyMap<string, PaintingLineStopperState>,
  ): PaintingLineTrafficRoute | null {
    const downstreamStoppers = this.getDownstreamStoppers(originStopperId);
    const destinationStopperId = this.resolveDownstreamOwner(
      [...states].flatMap(([stopperId, state]) => (
        stopperId !== originStopperId && downstreamStoppers.has(stopperId)
          && state.occupiedSkidNos.includes(skidNo) ? [stopperId] : []
      )),
    );
    const cacheKey = `${originStopperId}=>${destinationStopperId ?? ''}`;
    if (this.departureRouteCache.has(cacheKey)) {
      return this.departureRouteCache.get(cacheKey) ?? null;
    }
    const queue: RouteSearchEntry[] = [{ nodeId: originStopperId, segmentIds: [], distanceMeters: 0 }];
    const visited = new Set<string>();
    let fallback: RouteSearchEntry | null = null;
    while (queue.length > 0 && visited.size < MAX_ROUTE_NODES) {
      queue.sort((left, right) => left.distanceMeters - right.distanceMeters);
      const current = queue.shift()!;
      if (visited.has(current.nodeId)) continue;
      visited.add(current.nodeId);
      if (current.nodeId !== originStopperId && /^ST\d+$/.test(current.nodeId)) {
        if (current.nodeId === destinationStopperId) {
          const resolved = this.createRoute(
            withJunctionSuffix(current.segmentIds, this.junctions.get(current.nodeId)),
            originStopperId,
            current.nodeId,
            true,
          );
          this.departureRouteCache.set(cacheKey, resolved);
          return resolved;
        }
        fallback ??= current;
        if (!destinationStopperId) continue;
      }
      const outgoing = this.outgoing.get(current.nodeId) ?? [];
      if (outgoing.length === 0 && current.segmentIds.length > 0) fallback ??= current;
      for (const segment of outgoing) {
        if (visited.has(segment.to)) continue;
        queue.push({
          nodeId: segment.to,
          segmentIds: withJunctionPrefix(
            current.segmentIds,
            current.nodeId === originStopperId ? undefined : this.junctions.get(current.nodeId),
            segment,
          ),
          distanceMeters: current.distanceMeters + segmentLength(segment),
        });
      }
    }
    const resolved = fallback
      ? this.createRoute(
        withJunctionSuffix(fallback.segmentIds, this.junctions.get(fallback.nodeId)),
        originStopperId,
        /^ST\d+$/.test(fallback.nodeId) ? fallback.nodeId : null,
        false,
      )
      : null;
    this.departureRouteCache.set(cacheKey, resolved);
    return resolved;
  }

  createArrivalRoute(stopperId: string, requiredLengthMeters = 24): PaintingLineTrafficRoute | null {
    const segmentIds: string[] = [];
    const visitedNodes = new Set<string>([stopperId]);
    let currentNodeId = stopperId;
    let length = 0;
    const appendJunction = (nodeId: string): void => {
      const junction = this.junctions.get(nodeId);
      if (!junction || segmentIds.includes(junction.id)) return;
      segmentIds.unshift(junction.id);
      length += segmentLength(junction);
    };
    appendJunction(stopperId);
    while (length < Math.max(8, requiredLengthMeters) && segmentIds.length < MAX_ROUTE_NODES) {
      const candidates = (this.incoming.get(currentNodeId) ?? [])
        .filter(segment => !visitedNodes.has(segment.from))
        .sort((left, right) => segmentLength(right) - segmentLength(left));
      const segment = candidates[0];
      if (!segment) break;
      segmentIds.unshift(segment.id);
      length += segmentLength(segment);
      currentNodeId = segment.from;
      visitedNodes.add(currentNodeId);
      appendJunction(currentNodeId);
    }
    return segmentIds.length > 0 ? this.createRoute(segmentIds, null, stopperId, true) : null;
  }

  private createRoute(
    segmentIds: readonly string[],
    originStopperId: string | null,
    destinationStopperId: string | null,
    destinationReported: boolean,
  ): PaintingLineTrafficRoute | null {
    if (segmentIds.length === 0) return null;
    const resolved = resolvePaintingLineTrackPoints({
      ...this.declaration,
      tracks: [{ id: 'runtime', name: '运行时路线', closed: false, segmentIds: [...segmentIds] }],
    }, 'runtime');
    if (!resolved) return null;
    const track = createPaintingLinePolylineTrack(resolved.points, false);
    if (!Number.isFinite(track.lengthMeters) || track.lengthMeters <= STOPPER_END_MARGIN_METERS * 2) return null;
    const switchDistances: number[] = [];
    let distance = 0;
    for (const segmentId of segmentIds) {
      const segment = this.segments.get(segmentId)!;
      if (segment.kind !== 'junction' && segment.from.startsWith('DC')
        && (this.outgoing.get(segment.from)?.length ?? 0) > 1) switchDistances.push(distance);
      distance += segmentLength(segment);
    }
    return {
      key: segmentIds.join('|'),
      segmentIds: [...segmentIds],
      track,
      originStopperId,
      destinationStopperId,
      destinationReported,
      switchDistances,
    };
  }
}

export class PaintingLineStopperTrafficController {
  private readonly vehicles = new Map<string, PaintingLineTrafficVehicle>();
  private readonly states = new Map<string, NormalizedPaintingLineStopperState>();
  private readonly owners = new Map<string, string>();
  private readonly issues = new Set<string>();
  private speedMetersPerSecond: number;
  private gapMeters: number;
  private vehicleEnvelopeMeters = 0;
  private vehicleRestSpanMeters = 0;

  constructor(
    private readonly graph: PaintingLineTrafficGraph,
    private readonly hooks: TrafficVehicleHooks,
    options: { speedMetersPerSecond: number; gapMeters: number },
  ) {
    this.speedMetersPerSecond = options.speedMetersPerSecond;
    this.gapMeters = options.gapMeters;
  }

  getVehicles(): readonly PaintingLineTrafficVehicle[] { return [...this.vehicles.values()]; }
  hasVehicle(skidNo: string): boolean { return this.vehicles.has(skidNo); }
  getStates(): ReadonlyMap<string, NormalizedPaintingLineStopperState> { return this.states; }
  getIssues(): readonly string[] { return [...this.issues]; }
  getSpacingMeters(): number { return Math.max(0.2, this.vehicleEnvelopeMeters + this.gapMeters); }

  updateOptions(options: { speedMetersPerSecond: number; gapMeters: number }): void {
    this.speedMetersPerSecond = options.speedMetersPerSecond;
    this.gapMeters = options.gapMeters;
  }

  setVehicleEnvelope(pairLengthsMeters: readonly number[], baseLengthMeters: number): void {
    const envelope = baseLengthMeters + Math.max(...pairLengthsMeters);
    const restSpan = baseLengthMeters + (pairLengthsMeters[0] + pairLengthsMeters[1]) / 2;
    if (Number.isFinite(envelope) && envelope > 0) this.vehicleEnvelopeMeters = envelope;
    if (Number.isFinite(restSpan) && restSpan > 0) this.vehicleRestSpanMeters = restSpan;
  }

  sync(states: readonly PaintingLineStopperState[]): void {
    const nextStates = new Map<string, NormalizedPaintingLineStopperState>();
    for (const state of states) {
      if (!this.graph.hasStopper(state.assetCode)) continue;
      nextStates.set(state.assetCode, {
        assetCode: state.assetCode,
        occupiedSkidNos: [...state.occupiedSkidNos],
        occupiedSkidWorkpieceTypes: normalizeAlignedArray(state.occupiedSkidWorkpieceTypes, state.occupiedSkidNos.length),
        occupiedSkidPaintColors: normalizeAlignedArray(state.occupiedSkidPaintColors, state.occupiedSkidNos.length),
      });
    }

    let queuesChanged = nextStates.size !== this.states.size;
    for (const [stopperId, previous] of this.states) {
      const next = nextStates.get(stopperId);
      if (!next) {
        queuesChanged = true;
        for (const vehicle of this.vehicles.values()) {
          if (vehicle.state === 'queued' && vehicle.stopperId === stopperId) this.removeVehicle(vehicle);
        }
        continue;
      }
      if (sameQueue(previous.occupiedSkidNos, next.occupiedSkidNos)) continue;
      queuesChanged = true;
      const frontSkidNo = previous.occupiedSkidNos[0];
      const vehicle = frontSkidNo ? this.vehicles.get(frontSkidNo) : null;
      if (vehicle?.state === 'queued' && vehicle.stopperId === stopperId) {
        this.releaseVehicle(vehicle, nextStates);
      }
    }

    for (const [stopperId] of this.states) {
      if (!nextStates.has(stopperId)) this.states.delete(stopperId);
    }
    for (const [stopperId, state] of nextStates) this.states.set(stopperId, state);
    this.updateOwnership();
    if (queuesChanged) {
      this.replanMovingVehicles();
      this.reassignQueuedVehicles();
    }
    const appearances = this.resolveVehicleAppearances(nextStates);
    for (const vehicle of this.vehicles.values()) {
      const appearance = appearances.get(vehicle.skidNo);
      if (!appearance) continue;
      vehicle.workpieceType = appearance.workpieceType;
      vehicle.paintColorValue = appearance.paintColorValue;
    }

    for (const state of [...nextStates.values()].sort((left, right) => (
      left.assetCode.localeCompare(right.assetCode, undefined, { numeric: true })
    ))) {
      for (const skidNo of state.occupiedSkidNos) {
        if (this.owners.get(skidNo) !== state.assetCode) continue;
        if (this.vehicles.has(skidNo) || this.hooks.isVehicleKnown?.(skidNo)) continue;
        const queueIndex = this.effectiveQueue(state.assetCode).indexOf(skidNo);
        const route = this.graph.createArrivalRoute(
          state.assetCode,
          (queueIndex + 1) * this.getSpacingMeters() + 8,
        );
        if (!route) {
          this.issues.add(`${state.assetCode} 缺少可供 ${skidNo} 排队的上游路线。`);
          continue;
        }
        const appearance = appearances.get(skidNo);
        const vehicle: PaintingLineTrafficVehicle = {
          skidNo,
          route,
          distanceMeters: 0,
          state: 'queued',
          stopperId: state.assetCode,
          originStopperId: null,
          positionInitialized: false,
          workpieceType: appearance?.workpieceType ?? null,
          paintColorValue: appearance?.paintColorValue ?? null,
        };
        vehicle.distanceMeters = this.findSpawnDistance(vehicle, this.queueTargetDistance(vehicle));
        this.vehicles.set(skidNo, vehicle);
        this.hooks.createVehicle(vehicle);
      }
    }
  }

  tick(deltaSeconds: number): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) return;
    const travel = Math.max(0, this.speedMetersPerSecond) * Math.min(deltaSeconds, 0.25);
    const spacingContext = this.createSpacingContext();
    const candidates = new Map<PaintingLineTrafficVehicle, number>();
    for (const vehicle of this.vehicles.values()) {
      const target = vehicle.state === 'queued'
        ? this.queueTargetDistance(vehicle)
        : this.movingTargetDistance(vehicle);
      if (!vehicle.positionInitialized) {
        candidates.set(vehicle, target);
        continue;
      }
      const desired = Math.min(target, vehicle.distanceMeters + travel);
      candidates.set(vehicle, this.applySpacingConstraints(
        vehicle,
        Math.max(vehicle.distanceMeters, desired),
        spacingContext,
      ));
    }

    const arrivals: PaintingLineTrafficVehicle[] = [];
    for (const [vehicle, candidate] of candidates) {
      vehicle.distanceMeters = candidate;
      if (vehicle.state !== 'moving' || candidate + 1e-7 < this.movingTargetDistance(vehicle)) continue;
      const destination = vehicle.route.destinationStopperId;
      const reported = destination !== null
        && this.owners.get(vehicle.skidNo) === destination
        && this.states.get(destination)?.occupiedSkidNos.includes(vehicle.skidNo) === true;
      if (destination && reported) {
        vehicle.state = 'queued';
        vehicle.stopperId = destination;
        vehicle.originStopperId = null;
      } else if (candidate >= this.routeEndDistance(vehicle) - 1e-7) {
        arrivals.push(vehicle);
      }
    }
    for (const vehicle of arrivals) this.removeVehicle(vehicle);
  }

  markPositionInitialized(vehicle: PaintingLineTrafficVehicle): void {
    if (this.vehicles.get(vehicle.skidNo) === vehicle) vehicle.positionInitialized = true;
  }

  setVehicleDistance(vehicle: PaintingLineTrafficVehicle, distanceMeters: number): void {
    if (this.vehicles.get(vehicle.skidNo) === vehicle && Number.isFinite(distanceMeters)) {
      vehicle.distanceMeters = distanceMeters;
    }
  }

  reset(): void {
    for (const vehicle of [...this.vehicles.values()]) this.removeVehicle(vehicle);
    this.states.clear();
    this.owners.clear();
    this.issues.clear();
  }

  dispose(): void { this.reset(); }

  private updateOwnership(): void {
    this.owners.clear();
    const candidates = new Map<string, string[]>();
    for (const [stopperId, state] of this.states) {
      for (const skidNo of state.occupiedSkidNos) {
        const stoppers = candidates.get(skidNo) ?? [];
        stoppers.push(stopperId);
        candidates.set(skidNo, stoppers);
      }
    }
    for (const [skidNo, stoppers] of candidates) {
      const owner = this.graph.resolveDownstreamOwner(stoppers);
      if (owner) this.owners.set(skidNo, owner);
    }
  }

  private resolveVehicleAppearances(
    nextStates: ReadonlyMap<string, NormalizedPaintingLineStopperState>,
  ): Map<string, PaintingLineVehicleAppearance> {
    const result = new Map<string, PaintingLineVehicleAppearance>();
    const sorted = [...nextStates.values()].sort((left, right) => (
      left.assetCode.localeCompare(right.assetCode, undefined, { numeric: true })
    ));
    for (const state of sorted) {
      for (let index = 0; index < state.occupiedSkidNos.length; index += 1) {
        const skidNo = state.occupiedSkidNos[index];
        let entry = result.get(skidNo);
        if (!entry) {
          entry = { workpieceType: null, paintColorValue: null };
          result.set(skidNo, entry);
        }
        const workpieceType = state.occupiedSkidWorkpieceTypes[index] ?? null;
        const paintColorValue = state.occupiedSkidPaintColors[index] ?? null;
        if (entry.workpieceType === null && workpieceType !== null) entry.workpieceType = workpieceType;
        if (entry.paintColorValue === null && paintColorValue !== null) entry.paintColorValue = paintColorValue;
      }
    }
    for (const [skidNo, ownerStopperId] of this.owners) {
      const state = nextStates.get(ownerStopperId);
      const entry = result.get(skidNo);
      if (!state || !entry) continue;
      const index = state.occupiedSkidNos.indexOf(skidNo);
      if (index < 0) continue;
      const workpieceType = state.occupiedSkidWorkpieceTypes[index] ?? null;
      const paintColorValue = state.occupiedSkidPaintColors[index] ?? null;
      if (workpieceType !== null) entry.workpieceType = workpieceType;
      if (paintColorValue !== null) entry.paintColorValue = paintColorValue;
    }
    return result;
  }

  private reassignQueuedVehicles(): void {
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.state !== 'queued') continue;
      const owner = this.owners.get(vehicle.skidNo);
      if (!owner || owner === vehicle.stopperId) continue;
      const queueIndex = this.effectiveQueue(owner).indexOf(vehicle.skidNo);
      const route = this.graph.createArrivalRoute(
        owner,
        (Math.max(0, queueIndex) + 1) * this.getSpacingMeters() + 8,
      );
      if (!route) {
        this.issues.add(`${owner} 缺少可供 ${vehicle.skidNo} 排队的上游路线。`);
        continue;
      }
      vehicle.route = route;
      vehicle.stopperId = owner;
      vehicle.originStopperId = null;
      vehicle.positionInitialized = false;
      vehicle.distanceMeters = this.findSpawnDistance(vehicle, this.queueTargetDistance(vehicle));
    }
  }

  private releaseVehicle(
    vehicle: PaintingLineTrafficVehicle,
    states: ReadonlyMap<string, PaintingLineStopperState>,
  ): void {
    const originStopperId = vehicle.stopperId!;
    const route = this.graph.createDepartureRoute(originStopperId, vehicle.skidNo, states);
    if (!route) {
      this.issues.add(`${originStopperId} 没有可供 ${vehicle.skidNo} 释放的出口路线。`);
      this.removeVehicle(vehicle);
      return;
    }
    vehicle.route = route;
    vehicle.distanceMeters = STOPPER_END_MARGIN_METERS;
    vehicle.state = 'moving';
    vehicle.stopperId = null;
    vehicle.originStopperId = originStopperId;
  }

  private replanMovingVehicles(): void {
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.state !== 'moving' || !vehicle.originStopperId) continue;
      if (vehicle.route.switchDistances.some(distance => distance <= vehicle.distanceMeters + 0.1)) continue;
      const route = this.graph.createDepartureRoute(vehicle.originStopperId, vehicle.skidNo, this.states);
      if (!route || route === vehicle.route) continue;
      if (route.key === vehicle.route.key) {
        if (route.destinationReported !== vehicle.route.destinationReported
          || route.destinationStopperId !== vehicle.route.destinationStopperId) {
          vehicle.route = route;
        }
        continue;
      }
      vehicle.route = route;
      vehicle.distanceMeters = Math.min(vehicle.distanceMeters, this.routeEndDistance(vehicle));
    }
  }

  private queueTargetDistance(vehicle: PaintingLineTrafficVehicle): number {
    const stopperId = vehicle.state === 'queued' ? vehicle.stopperId : vehicle.route.destinationStopperId;
    const queue = stopperId ? this.effectiveQueue(stopperId) : [];
    const index = Math.max(0, queue.indexOf(vehicle.skidNo));
    return Math.max(
      STOPPER_END_MARGIN_METERS,
      this.routeEndDistance(vehicle) - index * this.getSpacingMeters(),
    );
  }

  private effectiveQueue(stopperId: string): string[] {
    return (this.states.get(stopperId)?.occupiedSkidNos ?? [])
      .filter(skidNo => this.owners.get(skidNo) === stopperId);
  }

  private movingTargetDistance(vehicle: PaintingLineTrafficVehicle): number {
    const destination = vehicle.route.destinationStopperId;
    const reported = destination !== null
      && this.owners.get(vehicle.skidNo) === destination
      && this.states.get(destination)?.occupiedSkidNos.includes(vehicle.skidNo) === true;
    return reported ? this.queueTargetDistance(vehicle) : this.routeEndDistance(vehicle);
  }

  private routeEndDistance(vehicle: PaintingLineTrafficVehicle): number {
    return Math.max(
      STOPPER_END_MARGIN_METERS,
      vehicle.route.track.lengthMeters - this.vehicleRestSpanMeters - STOPPER_END_MARGIN_METERS,
    );
  }

  private createSpacingContext(): VehicleSpacingContext {
    const context: VehicleSpacingContext = {
      routeVehicles: new Map(),
      samples: new Map(),
      grid: new Map(),
      cellSize: this.getSpacingMeters(),
    };
    for (const vehicle of this.vehicles.values()) {
      appendMapValue(context.routeVehicles, vehicle.route.key, vehicle);
      const sample = vehicle.route.track.sampleAtDistance(vehicle.distanceMeters);
      context.samples.set(vehicle, sample);
      const key = this.spatialKey(sample.position.x, sample.position.z, context.cellSize);
      appendMapValue(context.grid, key, vehicle);
    }
    return context;
  }

  private applySpacingConstraints(
    vehicle: PaintingLineTrafficVehicle,
    requested: number,
    context: VehicleSpacingContext,
  ): number {
    let candidate = requested;
    const spacing = this.getSpacingMeters();
    for (const other of context.routeVehicles.get(vehicle.route.key) ?? []) {
      if (other !== vehicle && other.distanceMeters > vehicle.distanceMeters) {
        candidate = Math.min(candidate, other.distanceMeters - spacing);
      }
    }
    if (candidate <= vehicle.distanceMeters + 1e-7) return vehicle.distanceMeters;
    const current = context.samples.get(vehicle)!;
    const cellX = Math.floor(current.position.x / context.cellSize);
    const cellZ = Math.floor(current.position.z / context.cellSize);
    for (let x = cellX - 1; x <= cellX + 1; x += 1) {
      for (let z = cellZ - 1; z <= cellZ + 1; z += 1) {
        for (const other of context.grid.get(`${x}:${z}`) ?? []) {
          if (other === vehicle) continue;
          if (this.wouldViolateSpatialSpacing(vehicle, candidate, other, spacing, context)) {
            return vehicle.distanceMeters;
          }
        }
      }
    }
    return Math.max(vehicle.distanceMeters, candidate);
  }

  private spatialKey(x: number, z: number, cellSize: number): string {
    return `${Math.floor(x / cellSize)}:${Math.floor(z / cellSize)}`;
  }

  private wouldViolateSpatialSpacing(
    vehicle: PaintingLineTrafficVehicle,
    candidateDistance: number,
    other: PaintingLineTrafficVehicle,
    spacing: number,
    context: VehicleSpacingContext,
  ): boolean {
    const current = context.samples.get(vehicle)!;
    const otherPosition = context.samples.get(other)!.position;
    const dx = otherPosition.x - current.position.x;
    const dz = otherPosition.z - current.position.z;
    const longitudinal = dx * current.tangent.x + dz * current.tangent.z;
    if (longitudinal <= 0 || longitudinal > spacing * 1.5) return false;
    const lateralSquared = Math.max(0, dx * dx + dz * dz - longitudinal * longitudinal);
    if (lateralSquared > Math.min(1, spacing * 0.25) ** 2) return false;
    const candidate = vehicle.route.track.sampleAtDistance(candidateDistance).position;
    return Math.hypot(candidate.x - otherPosition.x, candidate.z - otherPosition.z) < spacing;
  }

  private findSpawnDistance(vehicle: PaintingLineTrafficVehicle, requested: number): number {
    const spacing = this.getSpacingMeters();
    let candidate = requested;
    while (candidate > STOPPER_END_MARGIN_METERS) {
      const position = vehicle.route.track.sampleAtDistance(candidate).position;
      const occupied = [...this.vehicles.values()].some(other => {
        if (other === vehicle) return false;
        const otherPosition = other.route.track.sampleAtDistance(other.distanceMeters).position;
        return Math.hypot(position.x - otherPosition.x, position.z - otherPosition.z) < spacing * 0.9;
      });
      if (!occupied) return candidate;
      candidate -= spacing;
    }
    return requested;
  }

  private removeVehicle(vehicle: PaintingLineTrafficVehicle): void {
    if (this.vehicles.get(vehicle.skidNo) !== vehicle) return;
    this.vehicles.delete(vehicle.skidNo);
    this.hooks.disposeVehicle(vehicle);
  }
}

function appendMapValue<T>(
  map: Map<string, T[]>,
  key: string,
  value: T,
): void {
  const values = map.get(key) ?? [];
  values.push(value);
  map.set(key, values);
}

function withJunctionPrefix(
  segmentIds: readonly string[],
  junction: PaintingLineMapSegment | undefined,
  next: PaintingLineMapSegment,
): string[] {
  const result = [...segmentIds];
  if (junction && result[result.length - 1] !== junction.id) result.push(junction.id);
  result.push(next.id);
  return result;
}

function withJunctionSuffix(
  segmentIds: readonly string[],
  junction: PaintingLineMapSegment | undefined,
): string[] {
  const result = [...segmentIds];
  if (junction && result[result.length - 1] !== junction.id) result.push(junction.id);
  return result;
}

function segmentLength(segment: PaintingLineMapSegment): number {
  const points = decodePaintingLinePath(segment.geometry.path) ?? [];
  return points.slice(1).reduce((sum, point, index) => sum + pointDistance(points[index], point), 0);
}

function pointDistance(left: PaintingLineMapPoint, right: PaintingLineMapPoint): number {
  return Math.hypot(right.x - left.x, right.y - left.y, right.z - left.z);
}

function sameQueue(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
