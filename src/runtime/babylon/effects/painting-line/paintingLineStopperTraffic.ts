import type { DeviceTelemetrySnapshot } from '../../../mqtt/deviceTelemetry';
import { resolvePaintingLineBusinessGeometry } from '../../../../../electron/shared/paintingLineBusinessGeometry';
import {
  decodePaintingLinePath,
  type PaintingLineMapDeclaration,
  type PaintingLineMapPoint,
  type PaintingLineMapSegment,
} from '../../../../../electron/shared/paintingLineMapContract';
import type { PaintingLineRigMeasurements } from '../../../../editor/model/paintingLineRig';
import { solvePaintingLineCarrier } from './paintingLineKinematics';
import { createPaintingLinePolylineTrack, type PaintingLineTrack, type PaintingLineTrackSample } from './paintingLineTrack';
import {
  PaintingLineLiftTrafficCoordinator,
  type PaintingLineLiftAuxTelemetry,
  type PaintingLineLiftCarriageState,
  type PaintingLineLiftLinkConfig,
  type PaintingLineLiftVehiclePose,
} from './paintingLineLiftTraffic';

export const PAINTING_LINE_STOPPER_DEVICE_TYPE = 'stopper_tz';
const STOPPER_END_MARGIN_METERS = 0.05;
const MAX_ROUTE_NODES = 512;
const VERTICAL_LAYER_SEPARATION_METERS = 2.0;
const MICRO_STUB_MAX_LENGTH_METERS = 0.05;
const MICRO_STUB_DOT_THRESHOLD = 0.2;
const JUNCTION_SLICE_GAP_THRESHOLD_METERS = 1.5;
const ROUTE_BACKOFF_STEP_METERS = 0.02;
const ROUTE_BACKOFF_MAX_METERS = 1.5;
const CROSS_STOPPER_CLEARANCE_METERS = 0.35;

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

export type PaintingLineRouteSegmentSpan = {
  segmentId: string;
  from: string;
  to: string;
  kind: PaintingLineMapSegment['kind'];
  startDistance: number;
  endDistance: number;
};

export type PaintingLineTrafficRoute = {
  key: string;
  segmentIds: readonly string[];
  segmentIdSet: ReadonlySet<string>;
  nodeIdSet: ReadonlySet<string>;
  segmentSpans: readonly PaintingLineRouteSegmentSpan[];
  heightMeters: number;
  track: PaintingLineTrack;
  originStopperId: string | null;
  destinationStopperId: string | null;
  destinationReported: boolean;
  switchDistances: readonly number[];
  prefixSegmentCount: number;
  prefixLengthMeters: number;
};

export type PaintingLineResolvedDepartureRoute = {
  route: PaintingLineTrafficRoute;
  prefixLengthMeters: number;
};

export type PaintingLineExtendedRoute = {
  route: PaintingLineTrafficRoute;
  addedLengthMeters: number;
};

export type PaintingLineTrafficVehicle = {
  readonly skidNo: string;
  route: PaintingLineTrafficRoute;
  distanceMeters: number;
  state: 'queued' | 'moving' | 'lift';
  stopperId: string | null;
  originStopperId: string | null;
  positionInitialized: boolean;
  workpieceType: string | null;
  paintColorValue: string | null;
  /** state === 'lift' 时由提升机协调器逐帧写入的小车装配基准位置（owner 空间）。 */
  liftPose?: PaintingLineLiftVehiclePose;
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

type VehiclePose = {
  distance: number;
  center: { x: number; z: number };
  tangent: { x: number; z: number };
  y: number;
  cellX: number;
  cellZ: number;
};

type VehicleSpacingContext = {
  routeVehicles: Map<string, PaintingLineTrafficVehicle[]>;
  poses: Map<PaintingLineTrafficVehicle, VehiclePose>;
  grid: Map<string, Set<PaintingLineTrafficVehicle>>;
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
  private readonly controlPositions = new Map<string, PaintingLineMapPoint>();
  private liftRouteLinks: Array<{ upstreamStopperId: string; downstreamStopperId: string; planarLengthMeters: number }> = [];
  private liftRouteLinksSignature = '';
  private readonly downstreamStoppers = new Map<string, ReadonlyMap<string, number>>();
  private readonly departureRouteCache = new Map<string, PaintingLineTrafficRoute | null>();
  private readonly extendedDepartureRouteCache = new Map<string, PaintingLineResolvedDepartureRoute>();
  private readonly decodedPaths = new Map<string, readonly PaintingLineMapPoint[]>();
  private readonly stopperBufferLengthCache = new Map<string, number | null>();

  constructor(declaration: PaintingLineMapDeclaration) {
    if (declaration.version !== 2) throw new Error('停止器调度需要 paintingLineMap v2 业务图。');
    const geometry = resolvePaintingLineBusinessGeometry(declaration.segments);
    for (const [nodeId, control] of geometry.controls) {
      this.controlPositions.set(nodeId, { ...control.position });
    }
    for (const segment of geometry.segments) {
      this.segments.set(segment.id, segment);
      const rawPoints = decodePaintingLinePath(segment.geometry.path) ?? [];
      this.decodedPaths.set(segment.id, stripEndpointMicroStubs(rawPoints, segment.geometry.kind));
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

  /** 节点控制点在当前图坐标系（产生器 owner 空间）中的位置。 */
  getNodePosition(nodeId: string): PaintingLineMapPoint | null {
    const position = this.controlPositions.get(nodeId);
    return position ? { ...position } : null;
  }

  /** 当前停止器向上游追溯至最近 ST/DC 节点的专属缓冲区间长度（米）；无进入段返回 null。 */
  getStopperBufferLengthMeters(stopperId: string): number | null {
    if (this.stopperBufferLengthCache.has(stopperId)) {
      return this.stopperBufferLengthCache.get(stopperId) ?? null;
    }
    let length = 0;
    let hasGeometry = false;
    const ownJunction = this.junctions.get(stopperId);
    if (ownJunction) {
      length += segmentLength(ownJunction);
      hasGeometry = true;
    }
    let currentNode = stopperId;
    const visited = new Set<string>([stopperId]);
    for (let step = 0; step < MAX_ROUTE_NODES; step += 1) {
      const candidates = (this.incoming.get(currentNode) ?? [])
        .filter(segment => !visited.has(segment.from))
        .sort((left, right) => segmentLength(right) - segmentLength(left));
      const segment = candidates[0];
      if (!segment) break;
      length += segmentLength(segment);
      hasGeometry = true;
      if (/^ST\d+$/.test(segment.from) || segment.from.startsWith('DC')) break;
      visited.add(segment.from);
      currentNode = segment.from;
    }
    const result = hasGeometry && Number.isFinite(length) && length > 0 ? length : null;
    this.stopperBufferLengthCache.set(stopperId, result);
    return result;
  }

  /** 登记跨提升机断口的逻辑连接（仅用于下游可达/所有权计算，不进入普通线体轨迹寻路）。 */
  setLiftRouteLinks(links: readonly { upstreamStopperId: string; downstreamStopperId: string }[]): void {
    const signature = links.map(link => `${link.upstreamStopperId}>${link.downstreamStopperId}`).join('|');
    if (signature === this.liftRouteLinksSignature) return;
    this.liftRouteLinksSignature = signature;
    this.liftRouteLinks = links.map(link => {
      const up = this.controlPositions.get(link.upstreamStopperId);
      const down = this.controlPositions.get(link.downstreamStopperId);
      const planarLengthMeters = up && down ? Math.hypot(down.x - up.x, down.z - up.z) : 5;
      return { ...link, planarLengthMeters };
    });
    this.downstreamStoppers.clear();
  }

  /** 断口停止器（如下游无进入段的提升机后停止器）的水平直线到达路线，标高固定为该停止器标高。 */
  createFlatArrivalRouteAtNode(
    nodeId: string,
    approachDirection: { x: number; z: number },
    requiredLengthMeters: number,
  ): PaintingLineTrafficRoute | null {
    const position = this.controlPositions.get(nodeId);
    if (!position) return null;
    const rawLength = Math.hypot(approachDirection.x, approachDirection.z);
    const dirX = rawLength > 1e-6 ? approachDirection.x / rawLength : 1;
    const dirZ = rawLength > 1e-6 ? approachDirection.z / rawLength : 0;
    const lengthMeters = Math.max(12, requiredLengthMeters);
    const start = { x: position.x - dirX * lengthMeters, y: position.y, z: position.z - dirZ * lengthMeters };
    const end = { x: position.x, y: position.y, z: position.z };
    const track = createPaintingLinePolylineTrack([start, end], false);
    if (!Number.isFinite(track.lengthMeters) || track.lengthMeters <= STOPPER_END_MARGIN_METERS * 2) return null;
    const segmentIds = [`__lift_flat_arrival__:${nodeId}`];
    return {
      key: `flat:${nodeId}:${dirX.toFixed(5)},${dirZ.toFixed(5)}:${lengthMeters.toFixed(3)}`,
      segmentIds,
      segmentIdSet: new Set(segmentIds),
      nodeIdSet: new Set([nodeId]),
      segmentSpans: [{
        segmentId: segmentIds[0],
        from: nodeId,
        to: nodeId,
        kind: 'segment',
        startDistance: 0,
        endDistance: track.lengthMeters,
      }],
      heightMeters: track.heightMeters ?? position.y,
      track,
      originStopperId: null,
      destinationStopperId: nodeId,
      destinationReported: true,
      switchDistances: [],
      prefixSegmentCount: 0,
      prefixLengthMeters: 0,
    };
  }

  hasNearMerge(route: PaintingLineTrafficRoute, withinMeters: number): boolean {
    if (!Number.isFinite(withinMeters) || withinMeters <= 0) return false;
    let dist = 0;
    for (const segId of route.segmentIds) {
      const seg = this.segments.get(segId);
      if (!seg) continue;
      const len = segmentLength(seg);
      if (seg.kind !== 'junction'
        && (this.incoming.get(seg.to)?.length ?? 0) >= 2
        && dist + len <= withinMeters) {
        return true;
      }
      dist += len;
      if (dist > withinMeters) break;
    }
    return false;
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
      if (selectedToCandidate < candidateToSelected) {
        selected = candidate;
      } else if (selectedToCandidate === Infinity && candidateToSelected === Infinity) {
        const selectedHasOut = (this.outgoing.get(selected)?.length ?? 0) > 0;
        const candidateHasOut = (this.outgoing.get(candidate)?.length ?? 0) > 0;
        if (candidateHasOut && !selectedHasOut) {
          selected = candidate;
        } else if (candidateHasOut === selectedHasOut
          && candidate.localeCompare(selected, undefined, { numeric: true }) > 0) {
          selected = candidate;
        }
      }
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
      for (const link of this.liftRouteLinks) {
        if (link.upstreamStopperId !== current.nodeId || visited.has(link.downstreamStopperId)) continue;
        queue.push({
          nodeId: link.downstreamStopperId,
          segmentIds: [],
          distanceMeters: current.distanceMeters + link.planarLengthMeters,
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

  createDepartureRouteForVehicle(
    originStopperId: string,
    skidNo: string,
    states: ReadonlyMap<string, PaintingLineStopperState>,
    minLengthMeters: number,
    preferredPrefixSegmentIds?: readonly string[],
    minPrefixLengthMeters = 0,
  ): PaintingLineResolvedDepartureRoute | null {
    const baseRoute = this.createDepartureRoute(originStopperId, skidNo, states);
    if (!baseRoute) return null;
    if (baseRoute.track.lengthMeters >= minLengthMeters && minPrefixLengthMeters <= 0) {
      return { route: baseRoute, prefixLengthMeters: 0 };
    }
    const targetLength = Math.max(minLengthMeters + 4, 8);
    const prefixIds: string[] = [];
    const usedSegments = new Set<string>(baseRoute.segmentIds);
    const visitedNodes = new Set<string>();
    for (const segmentId of baseRoute.segmentIds) {
      const seg = this.segments.get(segmentId);
      if (seg) visitedNodes.add(seg.to);
    }
    const originJunction = this.junctions.get(originStopperId);
    if (originJunction && !usedSegments.has(originJunction.id)) {
      prefixIds.unshift(originJunction.id);
      usedSegments.add(originJunction.id);
    }
    let currentNodeId = originStopperId;
    visitedNodes.add(currentNodeId);
    let prefixLength = this.computeSegmentIdsLength(prefixIds);
    let length = prefixLength + baseRoute.track.lengthMeters;

    if (preferredPrefixSegmentIds && preferredPrefixSegmentIds.length > 0) {
      let endIdx = -1;
      for (let i = preferredPrefixSegmentIds.length - 1; i >= 0; i -= 1) {
        const seg = this.segments.get(preferredPrefixSegmentIds[i]);
        if (!seg) continue;
        if (seg.kind !== 'junction' && seg.to === originStopperId) {
          endIdx = i;
          break;
        }
      }
      for (
        let i = endIdx;
        i >= 0 && (length < targetLength || prefixLength < minPrefixLengthMeters) && prefixIds.length < MAX_ROUTE_NODES;
        i -= 1
      ) {
        const segId = preferredPrefixSegmentIds[i];
        const seg = this.segments.get(segId);
        if (!seg || usedSegments.has(segId)) break;
        const segLen = segmentLength(seg);
        if (seg.kind === 'junction') {
          if (seg.from !== currentNodeId) break;
          prefixIds.unshift(segId);
          usedSegments.add(segId);
          prefixLength += segLen;
          length += segLen;
          continue;
        }
        if (seg.to !== currentNodeId || visitedNodes.has(seg.from)) break;
        prefixIds.unshift(segId);
        usedSegments.add(segId);
        prefixLength += segLen;
        length += segLen;
        currentNodeId = seg.from;
        visitedNodes.add(currentNodeId);
      }
    }

    const prependJunction = (nodeId: string): void => {
      const junction = this.junctions.get(nodeId);
      if (!junction || usedSegments.has(junction.id)) return;
      const segLen = segmentLength(junction);
      prefixIds.unshift(junction.id);
      usedSegments.add(junction.id);
      prefixLength += segLen;
      length += segLen;
    };
    prependJunction(currentNodeId);
    while ((length < targetLength || prefixLength < minPrefixLengthMeters) && prefixIds.length < MAX_ROUTE_NODES) {
      const candidates = (this.incoming.get(currentNodeId) ?? [])
        .filter(segment => !usedSegments.has(segment.id) && !visitedNodes.has(segment.from))
        .sort((left, right) => segmentLength(right) - segmentLength(left));
      const segment = candidates[0];
      if (!segment) break;
      const segLen = segmentLength(segment);
      prefixIds.unshift(segment.id);
      usedSegments.add(segment.id);
      prefixLength += segLen;
      length += segLen;
      currentNodeId = segment.from;
      visitedNodes.add(currentNodeId);
      prependJunction(currentNodeId);
    }
    if (prefixIds.length === 0) return { route: baseRoute, prefixLengthMeters: 0 };
    const cacheKey = `${prefixIds.join('|')}=>${baseRoute.key}|${baseRoute.destinationStopperId ?? ''}|${baseRoute.destinationReported ? 1 : 0}`;
    const cached = this.extendedDepartureRouteCache.get(cacheKey);
    if (cached) return cached;
    const rawCombined = this.createRoute(
      [...prefixIds, ...baseRoute.segmentIds],
      originStopperId,
      baseRoute.destinationStopperId,
      baseRoute.destinationReported,
      prefixIds.length,
      0,
    );
    if (!rawCombined) return { route: baseRoute, prefixLengthMeters: 0 };
    const prefixLengthMeters = Math.max(0, rawCombined.track.lengthMeters - baseRoute.track.lengthMeters);
    const combinedRoute: PaintingLineTrafficRoute = {
      ...rawCombined,
      prefixLengthMeters,
    };
    const resolved: PaintingLineResolvedDepartureRoute = {
      route: combinedRoute,
      prefixLengthMeters,
    };
    this.extendedDepartureRouteCache.set(cacheKey, resolved);
    return resolved;
  }

  extendRouteUpstream(
    route: PaintingLineTrafficRoute,
    requiredLengthMeters: number,
  ): PaintingLineExtendedRoute | null {
    const firstSeg = this.segments.get(route.segmentIds[0]);
    if (!firstSeg) return null;
    const prefixIds: string[] = [];
    const usedSegments = new Set<string>(route.segmentIds);
    const visitedNodes = new Set<string>();
    for (const segId of route.segmentIds) {
      const seg = this.segments.get(segId);
      if (!seg) continue;
      if (seg.kind !== 'junction') visitedNodes.add(seg.to);
    }
    let currentNodeId = firstSeg.from;
    visitedNodes.add(currentNodeId);
    let length = route.track.lengthMeters;
    const targetLength = Math.max(8, requiredLengthMeters);
    const prependJunction = (nodeId: string): void => {
      const junction = this.junctions.get(nodeId);
      if (!junction || usedSegments.has(junction.id)) return;
      prefixIds.unshift(junction.id);
      usedSegments.add(junction.id);
      length += segmentLength(junction);
    };
    if (firstSeg.kind !== 'junction') prependJunction(currentNodeId);
    while (length < targetLength && prefixIds.length + route.segmentIds.length < MAX_ROUTE_NODES) {
      const candidates = (this.incoming.get(currentNodeId) ?? [])
        .filter(segment => !usedSegments.has(segment.id) && !visitedNodes.has(segment.from))
        .sort((left, right) => segmentLength(right) - segmentLength(left));
      const segment = candidates[0];
      if (!segment) break;
      prefixIds.unshift(segment.id);
      usedSegments.add(segment.id);
      length += segmentLength(segment);
      currentNodeId = segment.from;
      visitedNodes.add(currentNodeId);
      prependJunction(currentNodeId);
    }
    if (prefixIds.length === 0) return null;
    const nextPrefixSegmentCount = route.originStopperId ? prefixIds.length + route.prefixSegmentCount : 0;
    const rawCombined = this.createRoute(
      [...prefixIds, ...route.segmentIds],
      route.originStopperId,
      route.destinationStopperId,
      route.destinationReported,
      nextPrefixSegmentCount,
      0,
    );
    if (!rawCombined) return null;
    const addedLengthMeters = Math.max(0, rawCombined.track.lengthMeters - route.track.lengthMeters);
    const combinedRoute: PaintingLineTrafficRoute = {
      ...rawCombined,
      prefixLengthMeters: route.originStopperId ? route.prefixLengthMeters + addedLengthMeters : 0,
    };
    return {
      route: combinedRoute,
      addedLengthMeters,
    };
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

  private computeSegmentIdsLength(segmentIds: readonly string[]): number {
    let total = 0;
    for (const segId of segmentIds) {
      const seg = this.segments.get(segId);
      if (seg) total += segmentLength(seg);
    }
    return total;
  }

  private resolveTrafficRoutePoints(
    segmentIds: readonly string[],
    switchStartIndex: number,
  ): {
    points: PaintingLineMapPoint[];
    switchDistances: number[];
    segmentSpans: PaintingLineRouteSegmentSpan[];
  } | null {
    const points: PaintingLineMapPoint[] = [];
    const switchDistances: number[] = [];
    const segmentSpans: PaintingLineRouteSegmentSpan[] = [];
    let planarArc = 0;
    for (let index = 0; index < segmentIds.length; index += 1) {
      const segmentId = segmentIds[index];
      const segment = this.segments.get(segmentId);
      if (!segment) return null;
      const rawPoints = this.decodedPaths.get(segmentId);
      if (!rawPoints || rawPoints.length < 2) return null;
      let segPts: readonly PaintingLineMapPoint[] = rawPoints;
      const previous = points[points.length - 1];
      if (previous && segment.kind === 'junction' && segPts.length >= 3) {
        const gapToStart = pointDistance(previous, segPts[0]);
        if (gapToStart > JUNCTION_SLICE_GAP_THRESHOLD_METERS) {
          let bestIdx = 0;
          let bestDist = gapToStart;
          for (let pIdx = 1; pIdx < segPts.length - 1; pIdx += 1) {
            const candidateDist = pointDistance(previous, segPts[pIdx]);
            if (candidateDist < bestDist) {
              bestDist = candidateDist;
              bestIdx = pIdx;
            }
          }
          if (bestIdx > 0 && bestDist < gapToStart * 0.5) {
            segPts = segPts.slice(bestIdx);
          }
        }
      }
      const start = segPts[0];
      const gapMeters = previous ? pointDistance(previous, start) : 0;
      const added: PaintingLineMapPoint[] = [];
      if (previous && gapMeters > 0.1) {
        added.push(...createBusinessTransition(points, segPts));
      }
      const append = previous && gapMeters <= 0.1 ? segPts.slice(1) : segPts;
      for (const pt of append) added.push({ x: pt.x, y: pt.y, z: pt.z });
      const spanStart = planarArc;
      for (const pt of added) {
        const prev = points[points.length - 1];
        if (prev) planarArc += Math.hypot(pt.x - prev.x, pt.z - prev.z);
        points.push(pt);
      }
      segmentSpans.push({
        segmentId: segment.id,
        from: segment.from,
        to: segment.to,
        kind: segment.kind,
        startDistance: spanStart,
        endDistance: planarArc,
      });
      if (index >= switchStartIndex && segment.kind !== 'junction' && segment.from.startsWith('DC')
        && (this.outgoing.get(segment.from)?.length ?? 0) > 1) {
        const segStartDistance = index === 0 ? 0 : Math.max(0, planarArc - polylinePlanarLength(segPts));
        switchDistances.push(segStartDistance);
      }
    }
    return points.length >= 2 ? { points, switchDistances, segmentSpans } : null;
  }

  private createRoute(
    segmentIds: readonly string[],
    originStopperId: string | null,
    destinationStopperId: string | null,
    destinationReported: boolean,
    prefixSegmentCount = 0,
    prefixLengthMeters = 0,
  ): PaintingLineTrafficRoute | null {
    if (segmentIds.length === 0) return null;
    const resolved = this.resolveTrafficRoutePoints(segmentIds, prefixSegmentCount);
    if (!resolved) return null;
    const track = createPaintingLinePolylineTrack(resolved.points, false);
    if (!Number.isFinite(track.lengthMeters) || track.lengthMeters <= STOPPER_END_MARGIN_METERS * 2) return null;
    const segmentIdSet = new Set<string>(segmentIds);
    const nodeIdSet = new Set<string>();
    for (const segmentId of segmentIds) {
      const segment = this.segments.get(segmentId);
      if (!segment) continue;
      nodeIdSet.add(segment.from);
      nodeIdSet.add(segment.to);
    }
    if (originStopperId) nodeIdSet.add(originStopperId);
    if (destinationStopperId) nodeIdSet.add(destinationStopperId);
    return {
      key: segmentIds.join('|'),
      segmentIds: [...segmentIds],
      segmentIdSet,
      nodeIdSet,
      segmentSpans: resolved.segmentSpans,
      heightMeters: track.heightMeters ?? 0,
      track,
      originStopperId,
      destinationStopperId,
      destinationReported,
      switchDistances: resolved.switchDistances,
      prefixSegmentCount,
      prefixLengthMeters,
    };
  }
}

export class PaintingLineStopperTrafficController {
  private readonly vehicles = new Map<string, PaintingLineTrafficVehicle>();
  private readonly states = new Map<string, NormalizedPaintingLineStopperState>();
  private readonly owners = new Map<string, string>();
  private readonly staleReports = new Map<string, Set<string>>();
  private readonly issues = new Set<string>();
  private speedMetersPerSecond: number;
  private gapMeters: number;
  private vehicleEnvelopeMeters = 0;
  private hasMeasuredOuterLength = false;
  private vehicleRestSpanMeters = 0;
  private measurements: PaintingLineRigMeasurements | null = null;
  private solvableEndCache = new WeakMap<PaintingLineTrafficRoute, number>();
  private movedLastTick = new Set<string>();
  private readonly liftCoordinator: PaintingLineLiftTrafficCoordinator;

  constructor(
    private readonly graph: PaintingLineTrafficGraph,
    private readonly hooks: TrafficVehicleHooks,
    options: { speedMetersPerSecond: number; gapMeters: number },
  ) {
    this.speedMetersPerSecond = options.speedMetersPerSecond;
    this.gapMeters = options.gapMeters;
    this.liftCoordinator = new PaintingLineLiftTrafficCoordinator({
      getVehicle: skidNo => this.vehicles.get(skidNo),
      isReportedAtStopper: (skidNo, stopperId) => (
        this.owners.get(skidNo) === stopperId
        && this.states.get(stopperId)?.occupiedSkidNos.includes(skidNo) === true
      ),
      createDownstreamArrivalRoute: (downstreamStopperId, approachDirection, queueLengthHintMeters) => (
        this.graph.createFlatArrivalRouteAtNode(downstreamStopperId, approachDirection, queueLengthHintMeters)
      ),
      removeLiftVehicle: vehicle => this.removeVehicle(vehicle),
    });
  }

  getVehicles(): readonly PaintingLineTrafficVehicle[] { return [...this.vehicles.values()]; }
  hasVehicle(skidNo: string): boolean { return this.vehicles.has(skidNo); }
  getStates(): ReadonlyMap<string, NormalizedPaintingLineStopperState> { return this.states; }
  getIssues(): readonly string[] { return [...this.issues]; }
  getSpacingMeters(): number { return Math.max(0.2, this.vehicleEnvelopeMeters + this.gapMeters); }
  getVehicleEnvelopeMeters(): number { return this.vehicleEnvelopeMeters; }
  getMaxGapMeters(): number { return this.gapMeters; }
  getMinSpacingMeters(): number {
    return this.hasMeasuredOuterLength
      ? Math.max(0.2, this.vehicleEnvelopeMeters)
      : Math.max(0.2, this.vehicleEnvelopeMeters + Math.min(this.gapMeters, CROSS_STOPPER_CLEARANCE_METERS));
  }
  getQueueSpacingMeters(stopperId: string | null): number {
    const maxSpacing = this.getSpacingMeters();
    // 未提供实测外廓的旧纯控制器调用保留向上游延伸的既有间距语义。
    if (!this.hasMeasuredOuterLength || !stopperId) return maxSpacing;
    const minSpacing = this.getMinSpacingMeters();
    const count = this.effectiveQueue(stopperId).length;
    if (count <= 1) return maxSpacing;
    const bufferLength = this.graph.getStopperBufferLengthMeters(stopperId);
    if (bufferLength === null) return maxSpacing;
    const fitSpacing = (bufferLength - this.vehicleEnvelopeMeters - STOPPER_END_MARGIN_METERS) / (count - 1);
    return Math.min(maxSpacing, Math.max(minSpacing, fitSpacing));
  }
  getVehicleRestSpanMeters(): number { return this.vehicleRestSpanMeters; }
  getSpeedMetersPerSecond(): number { return this.speedMetersPerSecond; }
  getMovingTargetDistance(vehicle: PaintingLineTrafficVehicle): number {
    return this.movingTargetDistance(vehicle);
  }
  isVehicleAdvancing(skidNo: string): boolean {
    const vehicle = this.vehicles.get(skidNo);
    return Boolean(vehicle && vehicle.state === 'moving' && this.movedLastTick.has(skidNo));
  }

  updateOptions(options: { speedMetersPerSecond: number; gapMeters: number }): void {
    const gapChanged = options.gapMeters !== this.gapMeters;
    this.speedMetersPerSecond = options.speedMetersPerSecond;
    this.gapMeters = options.gapMeters;
    if (gapChanged) this.ensureQueuedRoutesLongEnough();
    this.liftCoordinator.updateKinematics({
      speedMetersPerSecond: options.speedMetersPerSecond,
      spacingMeters: this.getSpacingMeters(),
    });
  }

  /** 同步当前产生器接管的提升机断口配置；配置签名不变时不重建在途会话。 */
  setLiftLinks(configs: readonly PaintingLineLiftLinkConfig[]): void {
    const signature = JSON.stringify(configs);
    if (signature === this.liftLinksSignature) return;
    this.liftLinksSignature = signature;
    this.liftCoordinator.updateKinematics({
      speedMetersPerSecond: this.speedMetersPerSecond,
      spacingMeters: this.getSpacingMeters(),
      restSpanMeters: this.vehicleRestSpanMeters > 0 ? this.vehicleRestSpanMeters : undefined,
      measurements: this.measurements,
    });
    this.liftCoordinator.syncLinks(configs);
    const seenUpstream = new Set<string>();
    const routeLinks: Array<{ upstreamStopperId: string; downstreamStopperId: string }> = [];
    for (const config of configs) {
      if (!config.upstreamStopperId || !config.downstreamStopperId || seenUpstream.has(config.upstreamStopperId)) continue;
      seenUpstream.add(config.upstreamStopperId);
      routeLinks.push({ upstreamStopperId: config.upstreamStopperId, downstreamStopperId: config.downstreamStopperId });
    }
    this.graph.setLiftRouteLinks(routeLinks);
  }

  private liftLinksSignature = '';

  getLiftCarriageStates(): PaintingLineLiftCarriageState[] {
    return this.liftCoordinator.getCarriageStates();
  }

  setVehicleEnvelope(
    pairLengthsMeters: readonly number[],
    baseLengthMeters: number,
    outerLengthMeters?: number,
  ): void {
    const prevEnvelope = this.vehicleEnvelopeMeters;
    const prevRestSpan = this.vehicleRestSpanMeters;
    const wheelSpan = baseLengthMeters + Math.max(...pairLengthsMeters);
    const hasOuter = typeof outerLengthMeters === 'number'
      && Number.isFinite(outerLengthMeters)
      && outerLengthMeters > 0;
    const envelope = hasOuter ? Math.max(wheelSpan, outerLengthMeters) : wheelSpan;
    const restSpan = baseLengthMeters + (pairLengthsMeters[0] + pairLengthsMeters[1]) / 2;
    if (hasOuter) this.hasMeasuredOuterLength = true;
    if (Number.isFinite(envelope) && envelope > this.vehicleEnvelopeMeters) {
      this.vehicleEnvelopeMeters = envelope;
    }
    if (Number.isFinite(restSpan) && restSpan > 0) this.vehicleRestSpanMeters = restSpan;
    if (pairLengthsMeters.length >= 2
      && Number.isFinite(pairLengthsMeters[0]) && pairLengthsMeters[0] > 0
      && Number.isFinite(pairLengthsMeters[1]) && pairLengthsMeters[1] > 0
      && Number.isFinite(baseLengthMeters) && baseLengthMeters > 0) {
      this.measurements = {
        pairLengthsMeters: [pairLengthsMeters[0], pairLengthsMeters[1]],
        baseLengthMeters,
      };
      this.solvableEndCache = new WeakMap();
    }
    if (this.vehicleEnvelopeMeters > prevEnvelope + 1e-6
      || this.vehicleRestSpanMeters > prevRestSpan + 1e-6) {
      this.ensureQueuedRoutesLongEnough();
    }
    this.liftCoordinator.updateKinematics({
      restSpanMeters: this.vehicleRestSpanMeters > 0 ? this.vehicleRestSpanMeters : undefined,
      spacingMeters: this.getSpacingMeters(),
      measurements: this.measurements,
    });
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

    // 1. 清理已经从对应停止器报文中消失的历史滞后标记，确保未来真实回环再次入站时可重新持有。
    for (const [stopperId, staleSkids] of [...this.staleReports]) {
      const next = nextStates.get(stopperId);
      if (!next) {
        this.staleReports.delete(stopperId);
        continue;
      }
      for (const skidNo of [...staleSkids]) {
        if (!next.occupiedSkidNos.includes(skidNo)) staleSkids.delete(skidNo);
      }
      if (staleSkids.size === 0) this.staleReports.delete(stopperId);
    }

    // 2. 排除历史滞后上报后按最下游优先计算所有权，并将同车号的其他上游停止器标记为滞后。
    const nextOwners = this.computeOwnershipAndMarkStale(nextStates);

    // 3. 检测队列内容或所有权是否变化。
    let queuesChanged = nextStates.size !== this.states.size || nextOwners.size !== this.owners.size;
    if (!queuesChanged) {
      for (const [stopperId, previous] of this.states) {
        const next = nextStates.get(stopperId);
        if (!next || !sameQueue(previous.occupiedSkidNos, next.occupiedSkidNos)) {
          queuesChanged = true;
          break;
        }
      }
    }
    if (!queuesChanged) {
      for (const [skidNo, owner] of nextOwners) {
        if (this.owners.get(skidNo) !== owner) {
          queuesChanged = true;
          break;
        }
      }
    }

    // 4. 构造过滤滞后上报后的有效状态图（仅用于出站寻路与改路，避免滞后上游劫持回环路线）。
    const effectiveStates = this.buildEffectiveStates(nextStates);

    for (const [stopperId] of this.states) {
      if (!nextStates.has(stopperId)) this.states.delete(stopperId);
    }
    for (const [stopperId, state] of nextStates) this.states.set(stopperId, state);
    this.owners.clear();
    for (const [skidNo, owner] of nextOwners) this.owners.set(skidNo, owner);

    // 5. 逐车校验排队车辆是否真正离开所属停止器：支持任意下标及多车同时离开，队尾新增不误放行队首。
    for (const vehicle of [...this.vehicles.values()]) {
      if (vehicle.state !== 'queued' || !vehicle.stopperId) continue;
      const nextState = this.states.get(vehicle.stopperId);
      if (!nextState) {
        this.removeVehicle(vehicle);
        continue;
      }
      const removed = !nextState.occupiedSkidNos.includes(vehicle.skidNo);
      const staleAtLiftUpstream = this.liftCoordinator.hasLinkForUpstreamStopper(vehicle.stopperId)
        && this.isStaleReport(vehicle.stopperId, vehicle.skidNo);
      if (removed || staleAtLiftUpstream) {
        if (!this.liftCoordinator.captureReleasedVehicle(vehicle)) {
          this.releaseVehicle(vehicle, effectiveStates);
        }
      }
    }

    if (queuesChanged) {
      this.replanMovingVehicles(effectiveStates);
      this.reassignQueuedVehicles();
      this.ensureQueuedRoutesLongEnough();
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
        const queueSpacing = this.getQueueSpacingMeters(state.assetCode);
        const requiredRouteLength = (Math.max(0, queueIndex) + 1) * queueSpacing + this.vehicleRestSpanMeters + 8;
        const route = this.graph.createArrivalRoute(state.assetCode, requiredRouteLength)
          ?? (this.liftCoordinator.hasLinkForDownstreamStopper(state.assetCode)
            ? this.graph.createFlatArrivalRouteAtNode(
              state.assetCode,
              this.liftCoordinator.getApproachDirectionForDownstream(state.assetCode) ?? { x: 1, z: 0 },
              requiredRouteLength,
            )
            : null);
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
        vehicle.distanceMeters = this.queueTargetDistance(vehicle);
        this.vehicles.set(skidNo, vehicle);
        this.hooks.createVehicle(vehicle);
      }
    }
  }

  tick(deltaSeconds: number, liftAuxByLiftId?: ReadonlyMap<string, PaintingLineLiftAuxTelemetry>): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) return;
    this.liftCoordinator.tick(deltaSeconds, liftAuxByLiftId);
    const travel = Math.max(0, this.speedMetersPerSecond) * Math.min(deltaSeconds, 0.25);
    const spacingContext = this.createSpacingContext();

    type TickEntry = {
      vehicle: PaintingLineTrafficVehicle;
      target: number;
      queueIndex: number;
      remaining: number;
      willAdvance: boolean;
      tier: number;
    };
    const entries: TickEntry[] = [];
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.state === 'lift') continue;
      const target = vehicle.state === 'queued'
        ? this.queueTargetDistance(vehicle)
        : this.movingTargetDistance(vehicle);
      const stopperId = vehicle.state === 'queued' ? vehicle.stopperId : vehicle.route.destinationStopperId;
      const queue = stopperId ? this.effectiveQueue(stopperId) : [];
      const queueIndex = Math.max(0, queue.indexOf(vehicle.skidNo));
      const remaining = Math.max(0, target - vehicle.distanceMeters);
      const willAdvance = !vehicle.positionInitialized || target > vehicle.distanceMeters + 1e-7;
      const tier = !willAdvance ? 0 : vehicle.state === 'moving' ? 1 : 2;
      entries.push({ vehicle, target, queueIndex, remaining, willAdvance, tier });
    }

    entries.sort((left, right) => {
      if (left.tier !== right.tier) return left.tier - right.tier;
      if (left.tier === 1) {
        if (Math.abs(left.remaining - right.remaining) > 1e-6) return left.remaining - right.remaining;
        if (left.queueIndex !== right.queueIndex) return left.queueIndex - right.queueIndex;
      } else if (left.tier === 2) {
        if (left.queueIndex !== right.queueIndex) return left.queueIndex - right.queueIndex;
      }
      return left.vehicle.skidNo.localeCompare(right.vehicle.skidNo, undefined, { numeric: true });
    });

    const prevMoved = this.movedLastTick;
    const nextMoved = deltaSeconds > 0 ? new Set<string>() : null;
    const positioned = new Set<PaintingLineTrafficVehicle>();
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.positionInitialized) positioned.add(vehicle);
    }
    const arrivals: PaintingLineTrafficVehicle[] = [];
    for (const entry of entries) {
      const { vehicle, target } = entry;
      const wasInitialized = vehicle.positionInitialized;
      const prevDistance = vehicle.distanceMeters;
      let candidate: number;
      let blocker: PaintingLineTrafficVehicle | null = null;
      if (!vehicle.positionInitialized) {
        candidate = this.findSpawnDistance(vehicle, target, spacingContext, positioned);
      } else {
        const desired = Math.min(target, vehicle.distanceMeters + travel);
        const constrained = this.applySpacingConstraints(
          vehicle,
          Math.max(vehicle.distanceMeters, desired),
          spacingContext,
        );
        candidate = constrained.distance;
        blocker = constrained.blocker;
      }
      vehicle.distanceMeters = candidate;
      this.commitVehiclePose(spacingContext, vehicle, candidate);
      positioned.add(vehicle);
      if (nextMoved && wasInitialized && candidate > prevDistance + 1e-5) {
        nextMoved.add(vehicle.skidNo);
      }

      if (vehicle.state !== 'moving') continue;
      const targetDistance = this.movingTargetDistance(vehicle);
      const destination = vehicle.route.destinationStopperId;
      const reported = destination !== null
        && this.owners.get(vehicle.skidNo) === destination
        && this.states.get(destination)?.occupiedSkidNos.includes(vehicle.skidNo) === true;
      const reachedTarget = candidate + 1e-4 >= targetDistance;
      let blockedByDestinationQueue = false;
      if (
        !reachedTarget
        && destination
        && reported
        && blocker !== null
        && blocker.state === 'queued'
        && blocker.stopperId === destination
        && !prevMoved.has(blocker.skidNo)
        && candidate <= prevDistance + 1e-5
      ) {
        const destQueue = this.effectiveQueue(destination);
        const blockerIndex = destQueue.indexOf(blocker.skidNo);
        const vehicleIndex = destQueue.indexOf(vehicle.skidNo);
        blockedByDestinationQueue = blockerIndex >= 0 && vehicleIndex > blockerIndex;
      }
      if (destination && reported && (reachedTarget || blockedByDestinationQueue)) {
        vehicle.state = 'queued';
        vehicle.stopperId = destination;
        vehicle.originStopperId = null;
        nextMoved?.delete(vehicle.skidNo);
        this.ensureVehicleQueuedRouteLongEnough(vehicle);
      } else if (!reported && candidate >= this.routeEndDistance(vehicle) - 1e-4) {
        arrivals.push(vehicle);
      }
    }
    for (const vehicle of arrivals) {
      nextMoved?.delete(vehicle.skidNo);
      this.removeVehicle(vehicle);
    }
    if (nextMoved) this.movedLastTick = nextMoved;
  }

  markPositionInitialized(vehicle: PaintingLineTrafficVehicle): void {
    if (this.vehicles.get(vehicle.skidNo) === vehicle) vehicle.positionInitialized = true;
  }

  setVehicleDistance(vehicle: PaintingLineTrafficVehicle, distanceMeters: number): void {
    if (this.vehicles.get(vehicle.skidNo) === vehicle && Number.isFinite(distanceMeters)) {
      if (distanceMeters < vehicle.distanceMeters - 1e-6) {
        this.movedLastTick.delete(vehicle.skidNo);
      }
      vehicle.distanceMeters = distanceMeters;
    }
  }

  reset(): void {
    for (const vehicle of [...this.vehicles.values()]) this.removeVehicle(vehicle);
    this.liftCoordinator.reset();
    this.liftLinksSignature = '';
    this.states.clear();
    this.owners.clear();
    this.staleReports.clear();
    this.movedLastTick.clear();
    this.issues.clear();
  }

  dispose(): void { this.reset(); }

  private isStaleReport(stopperId: string, skidNo: string): boolean {
    return this.staleReports.get(stopperId)?.has(skidNo) === true;
  }

  private markStaleReport(stopperId: string, skidNo: string): void {
    let set = this.staleReports.get(stopperId);
    if (!set) {
      set = new Set<string>();
      this.staleReports.set(stopperId, set);
    }
    set.add(skidNo);
  }

  private computeOwnershipAndMarkStale(
    nextStates: ReadonlyMap<string, NormalizedPaintingLineStopperState>,
  ): Map<string, string> {
    const nextOwners = new Map<string, string>();
    const candidates = new Map<string, string[]>();
    for (const [stopperId, state] of nextStates) {
      for (const skidNo of state.occupiedSkidNos) {
        if (this.isStaleReport(stopperId, skidNo)) continue;
        const stoppers = candidates.get(skidNo) ?? [];
        stoppers.push(stopperId);
        candidates.set(skidNo, stoppers);
      }
    }
    for (const [skidNo, stoppers] of candidates) {
      const owner = this.graph.resolveDownstreamOwner(stoppers);
      if (!owner) continue;
      nextOwners.set(skidNo, owner);
      if (stoppers.length > 1) {
        for (const stopperId of stoppers) {
          if (stopperId !== owner) this.markStaleReport(stopperId, skidNo);
        }
      }
    }
    return nextOwners;
  }

  private buildEffectiveStates(
    nextStates: ReadonlyMap<string, NormalizedPaintingLineStopperState>,
  ): Map<string, PaintingLineStopperState> {
    const effective = new Map<string, PaintingLineStopperState>();
    for (const [stopperId, state] of nextStates) {
      const stale = this.staleReports.get(stopperId);
      if (!stale || stale.size === 0) {
        effective.set(stopperId, state);
        continue;
      }
      effective.set(stopperId, {
        ...state,
        occupiedSkidNos: state.occupiedSkidNos.filter(skidNo => !stale.has(skidNo)),
      });
    }
    return effective;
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
      const queueSpacing = this.getQueueSpacingMeters(owner);
      const requiredRouteLength = (Math.max(0, queueIndex) + 1) * queueSpacing + this.vehicleRestSpanMeters + 8;
      const route = this.graph.createArrivalRoute(owner, requiredRouteLength)
        ?? (this.liftCoordinator.hasLinkForDownstreamStopper(owner)
          ? this.graph.createFlatArrivalRouteAtNode(
            owner,
            this.liftCoordinator.getApproachDirectionForDownstream(owner) ?? { x: 1, z: 0 },
            requiredRouteLength,
          )
          : null);
      if (!route) {
        this.issues.add(`${owner} 缺少可供 ${vehicle.skidNo} 排队的上游路线。`);
        continue;
      }
      vehicle.route = route;
      vehicle.stopperId = owner;
      vehicle.originStopperId = null;
      vehicle.positionInitialized = false;
      vehicle.distanceMeters = this.queueTargetDistance(vehicle);
    }
  }

  private ensureQueuedRoutesLongEnough(): void {
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.state !== 'queued') continue;
      this.ensureVehicleQueuedRouteLongEnough(vehicle);
    }
  }

  private ensureVehicleQueuedRouteLongEnough(vehicle: PaintingLineTrafficVehicle): void {
    const stopperId = vehicle.stopperId;
    if (!stopperId) return;
    const queue = this.effectiveQueue(stopperId);
    const queueIndex = Math.max(0, queue.indexOf(vehicle.skidNo));
    const spacing = this.getQueueSpacingMeters(stopperId);
    const target = this.routeEndDistance(vehicle) - queueIndex * spacing;
    if (target >= STOPPER_END_MARGIN_METERS) return;
    const extended = this.graph.extendRouteUpstream(
      vehicle.route,
      (queueIndex + 1) * spacing + this.vehicleRestSpanMeters + 6,
    );
    if (!extended) return;
    vehicle.route = extended.route;
    vehicle.distanceMeters += extended.addedLengthMeters;
  }

  private hasBlockingVehicleNearDepartureStart(
    vehicle: PaintingLineTrafficVehicle,
    baseRoute: PaintingLineTrafficRoute,
  ): boolean {
    const startCenter = baseRoute.track.sampleAtDistance(
      Math.min(baseRoute.track.lengthMeters, STOPPER_END_MARGIN_METERS + this.vehicleRestSpanMeters * 0.5),
    ).position;
    const minDist = this.getSpacingMeters();
    for (const other of this.vehicles.values()) {
      if (other === vehicle || !other.positionInitialized) continue;
      if (other.route.key === baseRoute.key) continue;
      if (Math.abs(baseRoute.heightMeters - other.route.heightMeters) >= VERTICAL_LAYER_SEPARATION_METERS) continue;
      const otherCenter = this.sampleCurrentVehicleCenter(other).position;
      if (Math.hypot(startCenter.x - otherCenter.x, startCenter.z - otherCenter.z) < minDist) {
        return true;
      }
    }
    return false;
  }

  private releaseVehicle(
    vehicle: PaintingLineTrafficVehicle,
    states: ReadonlyMap<string, PaintingLineStopperState>,
  ): void {
    const originStopperId = vehicle.stopperId!;
    const oldRoute = vehicle.route;
    const oldDistance = vehicle.distanceMeters;
    const distBeforeOrigin = Math.max(
      this.vehicleRestSpanMeters + STOPPER_END_MARGIN_METERS,
      oldRoute.track.lengthMeters - oldDistance,
    );
    const minLength = this.computeRequiredDepartureLength(originStopperId, vehicle.skidNo, states);
    const baseRoute = this.graph.createDepartureRoute(originStopperId, vehicle.skidNo, states);
    const nearMergeDistance = this.vehicleRestSpanMeters + this.getSpacingMeters() + 0.5;
    const requirePrefix = baseRoute !== null && (
      baseRoute.track.lengthMeters < minLength
      || this.graph.hasNearMerge(baseRoute, nearMergeDistance)
      || this.hasBlockingVehicleNearDepartureStart(vehicle, baseRoute)
    );
    const minPrefixLength = requirePrefix
      ? Math.max(distBeforeOrigin + 1.0, this.vehicleRestSpanMeters + 1.0)
      : 0;
    const resolved = this.graph.createDepartureRouteForVehicle(
      originStopperId,
      vehicle.skidNo,
      states,
      minLength,
      oldRoute.segmentIds,
      minPrefixLength,
    );
    if (!resolved) {
      this.issues.add(`${originStopperId} 没有可供 ${vehicle.skidNo} 释放的出口路线。`);
      this.removeVehicle(vehicle);
      return;
    }
    vehicle.route = resolved.route;
    vehicle.distanceMeters = resolved.prefixLengthMeters > 0
      ? Math.max(
        STOPPER_END_MARGIN_METERS,
        Math.min(this.routeEndDistance(vehicle), resolved.prefixLengthMeters - distBeforeOrigin),
      )
      : STOPPER_END_MARGIN_METERS;
    vehicle.state = 'moving';
    vehicle.stopperId = null;
    vehicle.originStopperId = originStopperId;
  }

  private computeRequiredDepartureLength(
    originStopperId: string,
    skidNo: string,
    states: ReadonlyMap<string, PaintingLineStopperState>,
  ): number {
    const baseMin = this.vehicleRestSpanMeters > 0 ? this.vehicleRestSpanMeters + 0.5 : 0;
    const baseRoute = this.graph.createDepartureRoute(originStopperId, skidNo, states);
    const destination = baseRoute?.destinationStopperId ?? null;
    if (!destination) return baseMin;
    const reported = this.owners.get(skidNo) === destination
      && states.get(destination)?.occupiedSkidNos.includes(skidNo) === true;
    if (!reported) return baseMin;
    const queueIndex = Math.max(0, this.effectiveQueue(destination).indexOf(skidNo));
    if (queueIndex === 0) return baseMin;
    return Math.max(
      baseMin,
      (queueIndex + 1) * this.getQueueSpacingMeters(destination) + this.vehicleRestSpanMeters + 0.5,
    );
  }

  private replanMovingVehicles(states: ReadonlyMap<string, PaintingLineStopperState>): void {
    const nearMergeDistance = this.vehicleRestSpanMeters + this.getSpacingMeters() + 0.5;
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.state !== 'moving' || !vehicle.originStopperId) continue;
      if (vehicle.route.switchDistances.some(distance => distance <= vehicle.distanceMeters + 0.1)) continue;
      const oldRoute = vehicle.route;
      const minLength = this.computeRequiredDepartureLength(vehicle.originStopperId, vehicle.skidNo, states);
      const baseRoute = this.graph.createDepartureRoute(vehicle.originStopperId, vehicle.skidNo, states);
      const minPrefixLength = Math.max(
        oldRoute.prefixLengthMeters,
        baseRoute && this.graph.hasNearMerge(baseRoute, nearMergeDistance)
          ? this.vehicleRestSpanMeters + 1.0
          : 0,
      );
      const resolved = this.graph.createDepartureRouteForVehicle(
        vehicle.originStopperId,
        vehicle.skidNo,
        states,
        minLength,
        oldRoute.segmentIds,
        minPrefixLength,
      );
      if (!resolved) continue;
      const route = resolved.route;
      if (route === oldRoute) continue;
      if (route.key === oldRoute.key) {
        if (route.destinationReported !== oldRoute.destinationReported
          || route.destinationStopperId !== oldRoute.destinationStopperId) {
          vehicle.route = route;
        }
        continue;
      }
      // 已前拼上游段的短出发路线在终点未变时保持不变，避免退回短段导致起步求解失败。
      if (oldRoute.track.lengthMeters >= minLength
        && route.destinationStopperId === oldRoute.destinationStopperId
        && route.destinationReported === oldRoute.destinationReported
        && oldRoute.segmentIds.length > route.segmentIds.length
        && oldRoute.key.endsWith(`|${route.key}`)) {
        continue;
      }
      const distPastOrigin = vehicle.distanceMeters - oldRoute.prefixLengthMeters;
      vehicle.route = route;
      vehicle.distanceMeters = Math.max(
        STOPPER_END_MARGIN_METERS,
        Math.min(this.routeEndDistance(vehicle), route.prefixLengthMeters + distPastOrigin),
      );
    }
  }

  private queueTargetDistance(vehicle: PaintingLineTrafficVehicle): number {
    const stopperId = vehicle.state === 'queued' ? vehicle.stopperId : vehicle.route.destinationStopperId;
    const queue = stopperId ? this.effectiveQueue(stopperId) : [];
    const index = Math.max(0, queue.indexOf(vehicle.skidNo));
    return Math.max(
      STOPPER_END_MARGIN_METERS,
      this.routeEndDistance(vehicle) - index * this.getQueueSpacingMeters(stopperId),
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
    const nominal = Math.max(
      STOPPER_END_MARGIN_METERS,
      vehicle.route.track.lengthMeters - this.vehicleRestSpanMeters - STOPPER_END_MARGIN_METERS,
    );
    if (!this.measurements || vehicle.route.track.lengthMeters <= this.vehicleRestSpanMeters + STOPPER_END_MARGIN_METERS * 2) {
      return nominal;
    }
    const cached = this.solvableEndCache.get(vehicle.route);
    if (cached !== undefined) return cached;
    if (solvePaintingLineCarrier(vehicle.route.track, nominal, this.measurements).ok) {
      this.solvableEndCache.set(vehicle.route, nominal);
      return nominal;
    }
    const minSearch = Math.max(STOPPER_END_MARGIN_METERS, nominal - ROUTE_BACKOFF_MAX_METERS);
    let foundLow = -1;
    for (let probe = nominal - ROUTE_BACKOFF_STEP_METERS; probe >= minSearch; probe -= ROUTE_BACKOFF_STEP_METERS) {
      if (solvePaintingLineCarrier(vehicle.route.track, probe, this.measurements).ok) {
        foundLow = probe;
        break;
      }
    }
    if (foundLow < 0) {
      if (minSearch < nominal && solvePaintingLineCarrier(vehicle.route.track, minSearch, this.measurements).ok) {
        foundLow = minSearch;
      } else {
        this.solvableEndCache.set(vehicle.route, nominal);
        return nominal;
      }
    }
    let low = foundLow;
    let high = Math.min(nominal, foundLow + ROUTE_BACKOFF_STEP_METERS);
    for (let i = 0; i < 6; i += 1) {
      const mid = (low + high) * 0.5;
      if (solvePaintingLineCarrier(vehicle.route.track, mid, this.measurements).ok) low = mid;
      else high = mid;
    }
    this.solvableEndCache.set(vehicle.route, low);
    return low;
  }

  private sampleCurrentVehicleCenter(
    vehicle: PaintingLineTrafficVehicle,
  ): PaintingLineTrackSample & { y: number } {
    if (vehicle.state === 'lift' && vehicle.liftPose) {
      return {
        position: { x: vehicle.liftPose.centerX, z: vehicle.liftPose.centerZ },
        tangent: { x: vehicle.liftPose.dirX, z: vehicle.liftPose.dirZ },
        y: vehicle.liftPose.axleY,
      };
    }
    return this.sampleVehicleCenter(vehicle, vehicle.distanceMeters);
  }

  private sampleVehicleCenter(
    vehicle: PaintingLineTrafficVehicle,
    distanceMeters: number,
  ): PaintingLineTrackSample & { y: number } {
    const centerDistance = Math.min(
      vehicle.route.track.lengthMeters,
      Math.max(0, distanceMeters + this.vehicleRestSpanMeters * 0.5),
    );
    const sample = vehicle.route.track.sampleAtDistance(centerDistance);
    return {
      position: sample.position,
      tangent: sample.tangent,
      y: vehicle.route.heightMeters,
    };
  }

  private createSpacingContext(): VehicleSpacingContext {
    const cellSize = Math.max(this.getSpacingMeters(), this.vehicleRestSpanMeters + 1);
    const context: VehicleSpacingContext = {
      routeVehicles: new Map(),
      poses: new Map(),
      grid: new Map(),
      cellSize,
    };
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.state !== 'lift') appendMapValue(context.routeVehicles, vehicle.route.key, vehicle);
      if (!vehicle.positionInitialized) continue;
      const sample = this.sampleCurrentVehicleCenter(vehicle);
      const cellX = Math.floor(sample.position.x / cellSize);
      const cellZ = Math.floor(sample.position.z / cellSize);
      context.poses.set(vehicle, {
        distance: vehicle.distanceMeters,
        center: sample.position,
        tangent: sample.tangent,
        y: sample.y,
        cellX,
        cellZ,
      });
      this.addToGrid(context.grid, cellX, cellZ, vehicle);
    }
    return context;
  }

  private addToGrid(
    grid: Map<string, Set<PaintingLineTrafficVehicle>>,
    cellX: number,
    cellZ: number,
    vehicle: PaintingLineTrafficVehicle,
  ): void {
    const key = `${cellX}:${cellZ}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = new Set();
      grid.set(key, bucket);
    }
    bucket.add(vehicle);
  }

  private commitVehiclePose(
    context: VehicleSpacingContext,
    vehicle: PaintingLineTrafficVehicle,
    distanceMeters: number,
  ): void {
    const prev = context.poses.get(vehicle);
    const sample = this.sampleVehicleCenter(vehicle, distanceMeters);
    const cellX = Math.floor(sample.position.x / context.cellSize);
    const cellZ = Math.floor(sample.position.z / context.cellSize);
    if (prev && (prev.cellX !== cellX || prev.cellZ !== cellZ)) {
      const oldKey = `${prev.cellX}:${prev.cellZ}`;
      context.grid.get(oldKey)?.delete(vehicle);
      this.addToGrid(context.grid, cellX, cellZ, vehicle);
    } else if (!prev) {
      this.addToGrid(context.grid, cellX, cellZ, vehicle);
    }
    context.poses.set(vehicle, {
      distance: distanceMeters,
      center: sample.position,
      tangent: sample.tangent,
      y: sample.y,
      cellX,
      cellZ,
    });
  }

  private getRequiredSpacing(
    vehicle: PaintingLineTrafficVehicle,
    other: PaintingLineTrafficVehicle,
    forSpawn: boolean,
  ): number {
    const minSpacing = this.getMinSpacingMeters();
    const vStopper = vehicle.state === 'queued' ? vehicle.stopperId : vehicle.route.destinationStopperId;
    const oStopper = other.state === 'queued' ? other.stopperId : other.route.destinationStopperId;
    // 不同停止器归属（含前车正驶往其他停止器或驶离产线）仅保留物理防穿模最小间距，
    // 防止后车补位被自身停止器的最大额外间距上限锁死。
    if (vStopper !== oStopper && (vStopper !== null || oStopper !== null)) {
      return minSpacing;
    }
    const base = this.getQueueSpacingMeters(vStopper);
    return forSpawn ? Math.max(minSpacing, base * 0.9) : base;
  }

  private applySpacingConstraints(
    vehicle: PaintingLineTrafficVehicle,
    requested: number,
    context: VehicleSpacingContext,
  ): { distance: number; blocker: PaintingLineTrafficVehicle | null } {
    let candidate = requested;
    let blocker: PaintingLineTrafficVehicle | null = null;
    for (const other of context.routeVehicles.get(vehicle.route.key) ?? []) {
      if (other === vehicle) continue;
      const otherPose = context.poses.get(other);
      if (!otherPose) continue;
      if (otherPose.distance > vehicle.distanceMeters + 1e-7) {
        const pairSpacing = this.getRequiredSpacing(vehicle, other, false);
        const limit = otherPose.distance - pairSpacing;
        if (limit < candidate) {
          candidate = limit;
          blocker = other;
        }
      }
    }
    if (candidate <= vehicle.distanceMeters + 1e-7) {
      return { distance: vehicle.distanceMeters, blocker };
    }

    const current = context.poses.get(vehicle)!;
    const candSample = this.sampleVehicleCenter(vehicle, candidate);
    const candCellX = Math.floor(candSample.position.x / context.cellSize);
    const candCellZ = Math.floor(candSample.position.z / context.cellSize);

    const neighbors = new Set<PaintingLineTrafficVehicle>();
    const collectNeighbors = (centerX: number, centerZ: number): void => {
      for (let x = centerX - 1; x <= centerX + 1; x += 1) {
        for (let z = centerZ - 1; z <= centerZ + 1; z += 1) {
          const bucket = context.grid.get(`${x}:${z}`);
          if (!bucket) continue;
          for (const other of bucket) {
            if (other !== vehicle) neighbors.add(other);
          }
        }
      }
    };
    collectNeighbors(current.cellX, current.cellZ);
    if (candCellX !== current.cellX || candCellZ !== current.cellZ) {
      collectNeighbors(candCellX, candCellZ);
    }

    const basePhysicalMin = Math.max(0.2, this.vehicleEnvelopeMeters * 0.55);
    for (const other of neighbors) {
      const otherPose = context.poses.get(other)!;
      if (Math.abs(vehicle.route.heightMeters - otherPose.y) >= VERTICAL_LAYER_SEPARATION_METERS) continue;

      const requiredSpacing = this.getRequiredSpacing(vehicle, other, false);
      const physicalMin = Math.min(requiredSpacing, basePhysicalMin);
      const currDist = Math.hypot(current.center.x - otherPose.center.x, current.center.z - otherPose.center.z);
      const candidateCenter = this.sampleVehicleCenter(vehicle, candidate).position;
      const candDist = Math.hypot(candidateCenter.x - otherPose.center.x, candidateCenter.z - otherPose.center.z);
      // 正在拉开距离时放行，确保前车能顺利驶离并解开短暂重叠或同时放行。
      if (candDist > currDist + 1e-6) continue;

      const related = routesShareActiveTopology(
        vehicle,
        vehicle.distanceMeters,
        other,
        otherPose.distance,
        this.vehicleRestSpanMeters,
      ) || routesShareActiveTopology(
        vehicle,
        candidate,
        other,
        otherPose.distance,
        this.vehicleRestSpanMeters,
      );
      let conflicts = false;
      if (related) {
        conflicts = candDist < requiredSpacing && (candDist < currDist - 1e-6 || currDist < requiredSpacing);
      } else {
        if (candDist < physicalMin) {
          conflicts = true;
        } else {
          const dx = otherPose.center.x - current.center.x;
          const dz = otherPose.center.z - current.center.z;
          const longitudinal = dx * current.tangent.x + dz * current.tangent.z;
          if (longitudinal > 0 && longitudinal <= requiredSpacing * 1.5) {
            const lateralSquared = Math.max(0, dx * dx + dz * dz - longitudinal * longitudinal);
            if (lateralSquared <= Math.min(1, requiredSpacing * 0.25) ** 2 && candDist < requiredSpacing) {
              conflicts = true;
            }
          }
        }
      }
      if (!conflicts) continue;

      const threshold = related
        ? requiredSpacing
        : candDist < physicalMin ? physicalMin : requiredSpacing;
      if (currDist < threshold) {
        return { distance: vehicle.distanceMeters, blocker: other };
      }
      let low = vehicle.distanceMeters;
      let high = candidate;
      for (let i = 0; i < 14; i += 1) {
        const mid = (low + high) * 0.5;
        const midCenter = this.sampleVehicleCenter(vehicle, mid).position;
        const midDist = Math.hypot(midCenter.x - otherPose.center.x, midCenter.z - otherPose.center.z);
        if (midDist >= threshold) low = mid;
        else high = mid;
      }
      if (low < candidate) {
        candidate = low;
        blocker = other;
      }
      if (candidate <= vehicle.distanceMeters + 1e-7) {
        return { distance: vehicle.distanceMeters, blocker };
      }
    }
    return { distance: Math.max(vehicle.distanceMeters, candidate), blocker };
  }

  private findSpawnDistance(
    vehicle: PaintingLineTrafficVehicle,
    requested: number,
    context?: VehicleSpacingContext,
    positioned?: ReadonlySet<PaintingLineTrafficVehicle>,
  ): number {
    const spacing = this.getSpacingMeters();
    const backoffStep = Math.min(spacing, Math.max(0.25, Math.min(0.5, spacing * 0.15)));
    const basePhysicalMin = Math.max(0.2, this.vehicleEnvelopeMeters * 0.55);
    const evaluateCandidate = (
      probe: number,
    ): { occupied: boolean; minMargin: number; minActual: number } => {
      const center = this.sampleVehicleCenter(vehicle, probe).position;
      let occupied = false;
      let minMargin = Infinity;
      let minActual = Infinity;
      const checkOther = (other: PaintingLineTrafficVehicle): void => {
        if (other === vehicle) return;
        if (positioned && !positioned.has(other)) return;
        const otherPose = context?.poses.get(other);
        const otherCenter = otherPose
          ? otherPose.center
          : this.sampleCurrentVehicleCenter(other).position;
        const otherY = otherPose ? otherPose.y : this.sampleCurrentVehicleCenter(other).y;
        if (Math.abs(vehicle.route.heightMeters - otherY) >= VERTICAL_LAYER_SEPARATION_METERS) return;
        const otherDistance = otherPose ? otherPose.distance : other.distanceMeters;
        const related = routesShareActiveTopology(
          vehicle,
          probe,
          other,
          otherDistance,
          this.vehicleRestSpanMeters,
        );
        const relatedMin = this.getRequiredSpacing(vehicle, other, true);
        const physicalMin = Math.min(relatedMin, basePhysicalMin);
        const minDist = related ? relatedMin : physicalMin;
        const actual = Math.hypot(center.x - otherCenter.x, center.z - otherCenter.z);
        const margin = actual - minDist;
        if (actual < minActual) minActual = actual;
        if (margin < minMargin) minMargin = margin;
        if (actual < minDist) occupied = true;
      };
      if (context) {
        const cellX = Math.floor(center.x / context.cellSize);
        const cellZ = Math.floor(center.z / context.cellSize);
        for (let x = cellX - 1; x <= cellX + 1; x += 1) {
          for (let z = cellZ - 1; z <= cellZ + 1; z += 1) {
            const bucket = context.grid.get(`${x}:${z}`);
            if (!bucket) continue;
            for (const other of bucket) checkOther(other);
          }
        }
      } else {
        for (const other of this.vehicles.values()) checkOther(other);
      }
      return { occupied, minMargin, minActual };
    };

    let candidate = Math.max(STOPPER_END_MARGIN_METERS, requested);
    let extensionsLeft = 12;
    let bestFallbackDistance = candidate;
    let bestFallbackActual = -Infinity;
    let bestFallbackMargin = -Infinity;
    const considerFallback = (
      probe: number,
      evaluation: { minMargin: number; minActual: number },
    ): void => {
      if (evaluation.minActual > bestFallbackActual + 1e-4
        || (Math.abs(evaluation.minActual - bestFallbackActual) <= 1e-4
          && evaluation.minMargin > bestFallbackMargin + 1e-4)) {
        bestFallbackActual = evaluation.minActual;
        bestFallbackMargin = evaluation.minMargin;
        bestFallbackDistance = probe;
      }
    };

    while (true) {
      while (candidate >= STOPPER_END_MARGIN_METERS - 1e-7) {
        const probe = Math.max(STOPPER_END_MARGIN_METERS, candidate);
        const evaluation = evaluateCandidate(probe);
        if (!evaluation.occupied) return probe;
        considerFallback(probe, evaluation);
        if (probe <= STOPPER_END_MARGIN_METERS + 1e-7) break;
        candidate = probe - backoffStep;
      }
      if (extensionsLeft > 0) {
        const extended = this.graph.extendRouteUpstream(
          vehicle.route,
          vehicle.route.track.lengthMeters + spacing * 3,
        );
        if (extended && extended.addedLengthMeters > 1e-6) {
          extensionsLeft -= 1;
          const oldRouteKey = vehicle.route.key;
          vehicle.route = extended.route;
          if (context && oldRouteKey !== extended.route.key) {
            const oldBucket = context.routeVehicles.get(oldRouteKey);
            if (oldBucket) {
              const index = oldBucket.indexOf(vehicle);
              if (index >= 0) oldBucket.splice(index, 1);
            }
            appendMapValue(context.routeVehicles, extended.route.key, vehicle);
          }
          requested += extended.addedLengthMeters;
          bestFallbackDistance += extended.addedLengthMeters;
          candidate = Math.max(
            STOPPER_END_MARGIN_METERS,
            STOPPER_END_MARGIN_METERS + extended.addedLengthMeters - backoffStep,
          );
          continue;
        }
      }
      return bestFallbackDistance;
    }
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

function routesShareTopology(
  left: PaintingLineTrafficVehicle,
  right: PaintingLineTrafficVehicle,
): boolean {
  if (left.route.key === right.route.key) return true;
  if (left.stopperId !== null && left.stopperId === right.stopperId) return true;
  if (left.route.destinationStopperId !== null
    && left.route.destinationStopperId === right.route.destinationStopperId) return true;
  for (const segmentId of left.route.segmentIdSet) {
    if (right.route.segmentIdSet.has(segmentId)) return true;
  }
  for (const nodeId of left.route.nodeIdSet) {
    if (right.route.nodeIdSet.has(nodeId)) return true;
  }
  return false;
}

function findActiveSegmentIndex(
  route: PaintingLineTrafficRoute,
  centerDistanceMeters: number,
): number {
  const spans = route.segmentSpans;
  const clamped = Math.min(route.track.lengthMeters, Math.max(0, centerDistanceMeters));
  for (let i = 0; i < spans.length; i += 1) {
    if (clamped <= spans[i].endDistance + 1e-6) return i;
  }
  return spans.length - 1;
}

function routesShareActiveTopology(
  left: PaintingLineTrafficVehicle,
  leftDistanceMeters: number,
  right: PaintingLineTrafficVehicle,
  rightDistanceMeters: number,
  restSpanMeters: number,
): boolean {
  if (left.route.key === right.route.key) return true;
  if (left.stopperId !== null && left.stopperId === right.stopperId) return true;
  if (left.route.destinationStopperId !== null
    && left.route.destinationStopperId === right.route.destinationStopperId) return true;
  const leftSpans = left.route.segmentSpans;
  const rightSpans = right.route.segmentSpans;
  if (left.state === 'lift' || right.state === 'lift'
    || leftSpans.length === 0 || rightSpans.length === 0) {
    return routesShareTopology(left, right);
  }
  const halfSpan = restSpanMeters * 0.5;
  const leftIdx = findActiveSegmentIndex(left.route, leftDistanceMeters + halfSpan);
  const rightIdx = findActiveSegmentIndex(right.route, rightDistanceMeters + halfSpan);
  const leftCurrentFrom = leftSpans[leftIdx].from;
  const rightCurrentFrom = rightSpans[rightIdx].from;
  for (let i = leftIdx; i < leftSpans.length; i += 1) {
    const ls = leftSpans[i];
    for (let j = rightIdx; j < rightSpans.length; j += 1) {
      const rs = rightSpans[j];
      if (ls.segmentId === rs.segmentId
        || ls.to === rs.to
        || ls.to === rightCurrentFrom
        || rs.to === leftCurrentFrom) {
        return true;
      }
    }
  }
  return false;
}

function stripEndpointMicroStubs(
  points: readonly PaintingLineMapPoint[],
  kind: PaintingLineMapSegment['geometry']['kind'],
): readonly PaintingLineMapPoint[] {
  if (kind !== 'composite' || points.length < 3) return points;
  let start = 0;
  let end = points.length - 1;
  while (end - start >= 2) {
    const segLen = pointDistance(points[start], points[start + 1]);
    if (segLen > MICRO_STUB_MAX_LENGTH_METERS) break;
    const nextLen = pointDistance(points[start + 1], points[start + 2]);
    if (segLen <= 1e-6 || nextLen <= 1e-6) {
      start += 1;
      continue;
    }
    const dot = (
      (points[start + 1].x - points[start].x) * (points[start + 2].x - points[start + 1].x)
      + (points[start + 1].z - points[start].z) * (points[start + 2].z - points[start + 1].z)
    ) / (segLen * nextLen);
    if (dot < MICRO_STUB_DOT_THRESHOLD) {
      start += 1;
      continue;
    }
    break;
  }
  while (end - start >= 2) {
    const segLen = pointDistance(points[end - 1], points[end]);
    if (segLen > MICRO_STUB_MAX_LENGTH_METERS) break;
    const prevLen = pointDistance(points[end - 2], points[end - 1]);
    if (segLen <= 1e-6 || prevLen <= 1e-6) {
      end -= 1;
      continue;
    }
    const dot = (
      (points[end - 1].x - points[end - 2].x) * (points[end].x - points[end - 1].x)
      + (points[end - 1].z - points[end - 2].z) * (points[end].z - points[end - 1].z)
    ) / (segLen * prevLen);
    if (dot < MICRO_STUB_DOT_THRESHOLD) {
      end -= 1;
      continue;
    }
    break;
  }
  return start === 0 && end === points.length - 1 ? points : points.slice(start, end + 1);
}

function polylinePlanarLength(points: readonly PaintingLineMapPoint[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(points[index].x - points[index - 1].x, points[index].z - points[index - 1].z);
  }
  return length;
}

function createBusinessTransition(
  points: readonly PaintingLineMapPoint[],
  next: readonly PaintingLineMapPoint[],
): PaintingLineMapPoint[] {
  const start = points[points.length - 1];
  const end = next[0];
  const before = points[points.length - 2] ?? start;
  const after = next[1] ?? end;
  const gap = pointDistance(start, end);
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
