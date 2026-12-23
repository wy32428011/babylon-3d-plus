import { createRestCarrierDistances } from './paintingLineKinematics';
import type { PaintingLineRigMeasurements } from '../../../../editor/model/paintingLineRig';
import type {
  PaintingLineTrafficRoute,
  PaintingLineTrafficVehicle,
} from './paintingLineStopperTraffic';

export const PAINTING_LINE_LIFT_DEVICE_TYPE = 'lift_tz';
/** 载货台下轨道底面相对载货台节点局部原点的 Y 偏移：GLB 下轨道局部 Y ∈ [0.28, 0.38]，与线体下轨道底面（paintingLineMap 标高 8.5970 / 4.2070）平齐对齐。 */
export const PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y = 0.28;
/** 小车四轮轮轴中心到小车最低点（吊挂货底）的标定距离，用于地面装卸支撑高度。 */
export const PAINTING_LINE_LIFT_DEFAULT_AXLE_ABOVE_GROUND_METERS = 2.451;
export const PAINTING_LINE_LIFT_HANDOFF_TIMEOUT_SECONDS = 20;

const LEVEL_EPSILON_METERS = 0.005;
const DISTANCE_EPSILON_METERS = 0.002;
const DEFAULT_REST_SPAN_METERS = 3.12;

export type PaintingLineLiftLinkConfig = {
  liftId: string;
  liftAssetCode: string;
  sourceId: string;
  staleAfterMs: number;
  upstreamStopperId: string;
  downstreamStopperId: string;
  mode: 'auto' | 'level' | 'ground';
  hoistSpeedMetersPerSecond: number;
  groundDwellSeconds: number;
  groundHeightOffsetMeters: number;
  /** 以下均为产生器 owner 空间坐标（与车辆 route.track 同空间）。 */
  upPoint: { x: number; y: number; z: number };
  downPoint: { x: number; y: number; z: number };
  groundBaseY: number;
  axleAboveGroundMeters?: number;
  initialCarriageAxleY?: number | null;
};

/** lift_tz 报文归一后的辅助参考点位；fresh=false 时不参与速度/到位参考调制。 */
export type PaintingLineLiftAuxTelemetry = {
  lowerInPosition: number | null;
  upperInPosition: number | null;
  carInStart: number | null;
  carOutStart: number | null;
  fresh: boolean;
};

export type PaintingLineLiftVehiclePose = {
  liftId: string;
  centerX: number;
  centerZ: number;
  axleY: number;
  dirX: number;
  dirZ: number;
  followCarriageHeight?: boolean;
};

export type PaintingLineLiftPhase =
  | 'idle'
  | 'enter'
  | 'hoist'
  | 'ground-dwell'
  | 'hoist-exit'
  | 'exit'
  | 'await-receive';

export type PaintingLineLiftCarriageState = {
  liftId: string;
  axleOwnerY: number;
  phase: PaintingLineLiftPhase;
  activeSkidNo: string | null;
  waitingCount: number;
  modeResolved: 'level' | 'ground';
  statusText: string;
};

type LiftGeometry = {
  upX: number;
  upZ: number;
  upAxleY: number;
  downAxleY: number;
  groundAxleY: number;
  dirX: number;
  dirZ: number;
  spanS: number;
  marginOffset: number;
  restLengthHintMeters: number;
  sUpQueue: number;
  sCarriage: number;
  sDownQueue: number;
  baseCenterOffset: number;
};

type LiftSession = {
  config: PaintingLineLiftLinkConfig;
  geometry: LiftGeometry;
  phase: PaintingLineLiftPhase;
  activeSkidNo: string | null;
  centerS: number;
  carriageAxleY: number;
  phaseElapsed: number;
  modeResolved: 'level' | 'ground';
  waitingSkidNos: string[];
  /** 捕获瞬间车辆在轴线上的 s 坐标，保证等待车位从当前位置平滑补位不跳变。 */
  waitingStartS: Map<string, number>;
  initialAxleSynced: boolean;
  idleTargetAxleY: number | null;
  hasAuxPositionSignal: boolean;
};

export type PaintingLineLiftTrafficHost = {
  getVehicle(skidNo: string): PaintingLineTrafficVehicle | undefined;
  isReportedAtStopper(skidNo: string, stopperId: string): boolean;
  createDownstreamArrivalRoute(
    downstreamStopperId: string,
    approachDirection: { x: number; z: number },
    queueLengthHintMeters: number,
  ): PaintingLineTrafficRoute | null;
  removeLiftVehicle(vehicle: PaintingLineTrafficVehicle): void;
};

/**
 * 涂装线提升机小车转运协调器（纯 TS，无 Babylon 依赖）。
 * 车辆释放时机与车号/车型/颜色由上下游 stopper_tz 决定；lift_tz 仅作轿厢待机层位与进出车速度辅助参考。
 */
export class PaintingLineLiftTrafficCoordinator {
  private readonly sessions = new Map<string, LiftSession>();
  private readonly byUpstreamStopper = new Map<string, LiftSession>();
  private readonly byDownstreamStopper = new Map<string, LiftSession>();
  private speedMetersPerSecond = 0.6;
  private spacingMeters = 3.62;
  private restSpanMeters = DEFAULT_REST_SPAN_METERS;
  private baseCenterOffsetMeters = DEFAULT_REST_SPAN_METERS * 0.5;

  constructor(private readonly host: PaintingLineLiftTrafficHost) {}

  updateKinematics(options: {
    speedMetersPerSecond?: number;
    spacingMeters?: number;
    restSpanMeters?: number;
    measurements?: PaintingLineRigMeasurements | null;
  }): void {
    if (options.spacingMeters !== undefined
      && Number.isFinite(options.spacingMeters) && options.spacingMeters > 0) {
      this.spacingMeters = options.spacingMeters;
    }
    if (options.speedMetersPerSecond !== undefined
      && Number.isFinite(options.speedMetersPerSecond) && options.speedMetersPerSecond > 0) {
      this.speedMetersPerSecond = options.speedMetersPerSecond;
    }
    let nextRestSpan = this.restSpanMeters;
    let nextCenterOffset = this.baseCenterOffsetMeters;
    if (options.restSpanMeters !== undefined
      && Number.isFinite(options.restSpanMeters) && options.restSpanMeters > 0.1) {
      nextRestSpan = options.restSpanMeters;
    }
    if (options.measurements) {
      nextCenterOffset = computeRestBaseCenterOffset(options.measurements);
    }
    if (Math.abs(nextRestSpan - this.restSpanMeters) < 1e-6
      && Math.abs(nextCenterOffset - this.baseCenterOffsetMeters) < 1e-6) return;
    this.restSpanMeters = nextRestSpan;
    this.baseCenterOffsetMeters = nextCenterOffset;
    for (const session of this.sessions.values()) {
      session.geometry = buildLiftGeometry(session.config, this.restSpanMeters, this.baseCenterOffsetMeters);
    }
  }

  syncLinks(configs: readonly PaintingLineLiftLinkConfig[]): void {
    const validConfigs = configs.filter(config => (
      config.upstreamStopperId && config.downstreamStopperId
      && config.upstreamStopperId !== config.downstreamStopperId
    ));
    for (const [liftId, session] of [...this.sessions]) {
      const next = validConfigs.find(config => config.liftId === liftId);
      if (!next || next.upstreamStopperId !== session.config.upstreamStopperId
        || next.downstreamStopperId !== session.config.downstreamStopperId) {
        this.releaseSessionVehicles(session);
        this.sessions.delete(liftId);
      }
    }
    for (const config of validConfigs) {
      const existing = this.sessions.get(config.liftId);
      if (existing) {
        if (!existing.initialAxleSynced && config.initialCarriageAxleY != null
          && Number.isFinite(config.initialCarriageAxleY)
          && existing.phase === 'idle' && !existing.activeSkidNo) {
          existing.carriageAxleY = config.initialCarriageAxleY;
          existing.initialAxleSynced = true;
        }
        if (Math.abs(existing.config.upPoint.y - config.upPoint.y) > 1e-6
          || Math.abs(existing.config.downPoint.y - config.downPoint.y) > 1e-6) {
          existing.idleTargetAxleY = null;
        }
        existing.config = config;
        existing.geometry = buildLiftGeometry(config, this.restSpanMeters, this.baseCenterOffsetMeters);
        existing.modeResolved = resolveLiftTransferMode(config.mode, existing.geometry);
        continue;
      }
      const geometry = buildLiftGeometry(config, this.restSpanMeters, this.baseCenterOffsetMeters);
      const initialAxleY = config.initialCarriageAxleY ?? geometry.upAxleY;
      this.sessions.set(config.liftId, {
        config,
        geometry,
        phase: 'idle',
        activeSkidNo: null,
        centerS: geometry.sUpQueue,
        carriageAxleY: Number.isFinite(initialAxleY) ? initialAxleY : geometry.upAxleY,
        phaseElapsed: 0,
        modeResolved: resolveLiftTransferMode(config.mode, geometry),
        waitingSkidNos: [],
        waitingStartS: new Map(),
        initialAxleSynced: config.initialCarriageAxleY != null && Number.isFinite(config.initialCarriageAxleY),
        idleTargetAxleY: null,
        hasAuxPositionSignal: false,
      });
    }
    this.rebuildIndexes();
  }

  hasLinkForUpstreamStopper(stopperId: string): boolean {
    return this.byUpstreamStopper.has(stopperId);
  }

  hasLinkForDownstreamStopper(stopperId: string): boolean {
    return this.byDownstreamStopper.has(stopperId);
  }

  getApproachDirectionForDownstream(downstreamStopperId: string): { x: number; z: number } | null {
    const session = this.byDownstreamStopper.get(downstreamStopperId);
    return session ? { x: session.geometry.dirX, z: session.geometry.dirZ } : null;
  }

  isManaging(skidNo: string): boolean {
    for (const session of this.sessions.values()) {
      if (session.activeSkidNo === skidNo || session.waitingSkidNos.includes(skidNo)) return true;
    }
    return false;
  }

  /** 上游停止器释放小车时接管；返回 true 表示车辆进入本提升机队列，不再走普通线体路线。 */
  captureReleasedVehicle(vehicle: PaintingLineTrafficVehicle): boolean {
    const session = vehicle.stopperId ? this.byUpstreamStopper.get(vehicle.stopperId) : undefined;
    if (!session) return false;
    if (session.activeSkidNo === vehicle.skidNo || session.waitingSkidNos.includes(vehicle.skidNo)) return true;
    const track = vehicle.route.track;
    const sample = track.sampleAtDistance(clamp(vehicle.distanceMeters + session.geometry.baseCenterOffset, 0, track.lengthMeters));
    const projectedS = projectS(session.geometry, sample.position.x, sample.position.z);
    const initialS = Number.isFinite(projectedS) ? projectedS : session.geometry.sUpQueue;
    vehicle.state = 'lift';
    vehicle.stopperId = null;
    vehicle.originStopperId = session.config.upstreamStopperId;
    session.waitingSkidNos.push(vehicle.skidNo);
    session.waitingStartS.set(vehicle.skidNo, initialS);
    vehicle.liftPose = makePose(session, initialS, session.geometry.upAxleY, false);
    this.tryStartNextFromQueue(session);
    this.syncSessionVehicles(session, 0);
    return true;
  }

  tick(deltaSeconds: number, auxByLiftId?: ReadonlyMap<string, PaintingLineLiftAuxTelemetry>): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) return;
    const dt = Math.min(deltaSeconds, 0.25);
    for (const session of [...this.sessions.values()]) {
      this.pruneSession(session);
      this.stepSession(session, dt, auxByLiftId?.get(session.config.liftId));
      this.syncSessionVehicles(session, dt);
    }
  }

  getCarriageStates(): PaintingLineLiftCarriageState[] {
    return [...this.sessions.values()].map(session => ({
      liftId: session.config.liftId,
      axleOwnerY: session.carriageAxleY,
      phase: session.phase,
      activeSkidNo: session.activeSkidNo,
      waitingCount: session.waitingSkidNos.length,
      modeResolved: session.modeResolved,
      statusText: formatPhaseStatus(session),
    }));
  }

  reset(): void {
    this.sessions.clear();
    this.byUpstreamStopper.clear();
    this.byDownstreamStopper.clear();
  }

  private rebuildIndexes(): void {
    this.byUpstreamStopper.clear();
    this.byDownstreamStopper.clear();
    for (const session of this.sessions.values()) {
      this.byUpstreamStopper.set(session.config.upstreamStopperId, session);
      this.byDownstreamStopper.set(session.config.downstreamStopperId, session);
    }
  }

  private pruneSession(session: LiftSession): void {
    if (session.activeSkidNo) {
      const active = this.host.getVehicle(session.activeSkidNo);
      if (!active || active.state !== 'lift') {
        session.activeSkidNo = null;
        session.phase = 'idle';
        session.phaseElapsed = 0;
        session.idleTargetAxleY = session.hasAuxPositionSignal ? session.carriageAxleY : null;
      }
    }
    session.waitingSkidNos = session.waitingSkidNos.filter(skidNo => {
      const vehicle = this.host.getVehicle(skidNo);
      return Boolean(vehicle && vehicle.state === 'lift' && skidNo !== session.activeSkidNo);
    });
  }

  private stepSession(
    session: LiftSession,
    dt: number,
    aux: PaintingLineLiftAuxTelemetry | undefined,
  ): void {
    const geo = session.geometry;
    const hoistSpeed = Math.max(0.05, session.config.hoistSpeedMetersPerSecond);
    const transferSpeed = Math.max(0.1, this.speedMetersPerSecond);
    session.phaseElapsed += dt;

    if (!session.activeSkidNo) {
      const idleTarget = session.waitingSkidNos.length === 0
        ? resolveIdleTargetAxleY(session, aux)
        : geo.upAxleY;
      session.carriageAxleY = moveTowards(session.carriageAxleY, idleTarget, hoistSpeed * dt);
      if (session.waitingSkidNos.length > 0
        && Math.abs(session.carriageAxleY - geo.upAxleY) < LEVEL_EPSILON_METERS) {
        session.carriageAxleY = geo.upAxleY;
        this.tryStartNextFromQueue(session);
      }
      return;
    }

    switch (session.phase) {
      case 'idle':
      case 'enter': {
        session.carriageAxleY = moveTowards(session.carriageAxleY, geo.upAxleY, hoistSpeed * dt);
        session.phase = 'enter';
        if (Math.abs(session.carriageAxleY - geo.upAxleY) >= LEVEL_EPSILON_METERS) {
          session.centerS = moveTowards(session.centerS, geo.sUpQueue, transferSpeed * dt);
          break;
        }
        session.carriageAxleY = geo.upAxleY;
        const factor = aux?.fresh && aux.carInStart !== null ? (aux.carInStart === 1 ? 1 : 0.65) : 1;
        session.centerS = moveTowards(session.centerS, geo.sCarriage, transferSpeed * factor * dt);
        if (Math.abs(session.centerS - geo.sCarriage) < DISTANCE_EPSILON_METERS) {
          session.centerS = geo.sCarriage;
          session.phase = 'hoist';
          session.phaseElapsed = 0;
        }
        break;
      }
      case 'hoist': {
        const target = session.modeResolved === 'ground' ? geo.groundAxleY : geo.downAxleY;
        session.carriageAxleY = moveTowards(session.carriageAxleY, target, hoistSpeed * dt);
        if (Math.abs(session.carriageAxleY - target) < DISTANCE_EPSILON_METERS) {
          session.carriageAxleY = target;
          session.phase = session.modeResolved === 'ground' ? 'ground-dwell' : 'exit';
          session.phaseElapsed = 0;
        }
        break;
      }
      case 'ground-dwell': {
        session.carriageAxleY = moveTowards(session.carriageAxleY, geo.groundAxleY, hoistSpeed * dt);
        const minDwell = Math.min(1, session.config.groundDwellSeconds);
        const earlyOut = Boolean(aux?.fresh && aux.carOutStart === 1 && session.phaseElapsed >= minDwell);
        if (session.phaseElapsed >= session.config.groundDwellSeconds || earlyOut) {
          session.phase = 'hoist-exit';
          session.phaseElapsed = 0;
        }
        break;
      }
      case 'hoist-exit': {
        session.carriageAxleY = moveTowards(session.carriageAxleY, geo.downAxleY, hoistSpeed * dt);
        if (Math.abs(session.carriageAxleY - geo.downAxleY) < DISTANCE_EPSILON_METERS) {
          session.carriageAxleY = geo.downAxleY;
          session.phase = 'exit';
          session.phaseElapsed = 0;
        }
        break;
      }
      case 'exit': {
        session.carriageAxleY = moveTowards(session.carriageAxleY, geo.downAxleY, hoistSpeed * dt);
        const factor = aux?.fresh && aux.carOutStart !== null ? (aux.carOutStart === 1 ? 1 : 0.65) : 1;
        session.centerS = moveTowards(session.centerS, geo.sDownQueue, transferSpeed * factor * dt);
        if (Math.abs(session.centerS - geo.sDownQueue) < DISTANCE_EPSILON_METERS) {
          session.centerS = geo.sDownQueue;
          if (this.host.isReportedAtStopper(session.activeSkidNo, session.config.downstreamStopperId)) {
            this.completeHandoff(session);
            return;
          }
          session.phase = 'await-receive';
          session.phaseElapsed = 0;
        }
        break;
      }
      case 'await-receive': {
        session.centerS = geo.sDownQueue;
        session.carriageAxleY = moveTowards(session.carriageAxleY, geo.downAxleY, hoistSpeed * dt);
        if (this.host.isReportedAtStopper(session.activeSkidNo, session.config.downstreamStopperId)) {
          this.completeHandoff(session);
          return;
        }
        if (session.phaseElapsed >= PAINTING_LINE_LIFT_HANDOFF_TIMEOUT_SECONDS) {
          const vehicle = this.host.getVehicle(session.activeSkidNo);
          session.activeSkidNo = null;
          session.phase = 'idle';
          session.phaseElapsed = 0;
          session.idleTargetAxleY = session.hasAuxPositionSignal ? session.carriageAxleY : null;
          if (vehicle) this.host.removeLiftVehicle(vehicle);
          this.tryStartNextFromQueue(session);
        }
        break;
      }
      default:
        session.phase = 'idle';
    }
  }

  private tryStartNextFromQueue(session: LiftSession): void {
    if (session.activeSkidNo || session.waitingSkidNos.length === 0) return;
    if (Math.abs(session.carriageAxleY - session.geometry.upAxleY) >= LEVEL_EPSILON_METERS) return;
    const nextSkid = session.waitingSkidNos.shift()!;
    session.waitingStartS.delete(nextSkid);
    session.activeSkidNo = nextSkid;
    const vehicle = this.host.getVehicle(nextSkid);
    session.centerS = vehicle?.liftPose
      ? projectS(session.geometry, vehicle.liftPose.centerX, vehicle.liftPose.centerZ)
      : session.geometry.sUpQueue;
    session.phase = 'enter';
    session.phaseElapsed = 0;
  }

  private completeHandoff(session: LiftSession): void {
    const vehicle = session.activeSkidNo ? this.host.getVehicle(session.activeSkidNo) : undefined;
    session.activeSkidNo = null;
    session.phase = 'idle';
    session.phaseElapsed = 0;
    session.idleTargetAxleY = session.hasAuxPositionSignal ? session.carriageAxleY : null;
    if (!vehicle) return;
    const downstreamId = session.config.downstreamStopperId;
    const geo = session.geometry;
    const route = this.host.createDownstreamArrivalRoute(
      downstreamId,
      { x: geo.dirX, z: geo.dirZ },
      geo.restLengthHintMeters + 12,
    );
    vehicle.liftPose = undefined;
    if (!route) {
      this.host.removeLiftVehicle(vehicle);
      this.tryStartNextFromQueue(session);
      return;
    }
    vehicle.route = route;
    vehicle.state = 'queued';
    vehicle.stopperId = downstreamId;
    vehicle.originStopperId = null;
    const centerX = geo.upX + session.centerS * geo.dirX;
    const centerZ = geo.upZ + session.centerS * geo.dirZ;
    const pts = route.track.getPathPoints();
    const start = pts[0] ?? { x: centerX, z: centerZ };
    const centerArc = (centerX - start.x) * geo.dirX + (centerZ - start.z) * geo.dirZ;
    vehicle.distanceMeters = clamp(centerArc - geo.baseCenterOffset, 0, route.track.lengthMeters);
    vehicle.positionInitialized = true;
    this.tryStartNextFromQueue(session);
  }

  private syncSessionVehicles(session: LiftSession, dt: number): void {
    const geo = session.geometry;
    const transferSpeed = Math.max(0.1, this.speedMetersPerSecond);
    for (let index = 0; index < session.waitingSkidNos.length; index += 1) {
      const vehicle = this.host.getVehicle(session.waitingSkidNos[index]);
      if (!vehicle) continue;
      const targetS = geo.sUpQueue - index * this.spacingMeters;
      const currentS = vehicle.liftPose
        ? projectS(geo, vehicle.liftPose.centerX, vehicle.liftPose.centerZ)
        : (session.waitingStartS.get(vehicle.skidNo) ?? targetS);
      const nextS = dt > 0 ? moveTowards(currentS, targetS, transferSpeed * dt) : currentS;
      vehicle.liftPose = makePose(session, nextS, geo.upAxleY, false);
    }
    if (!session.activeSkidNo) return;
    const active = this.host.getVehicle(session.activeSkidNo);
    if (!active) return;
    const inEnterPhase = session.phase === 'enter';
    active.liftPose = makePose(
      session,
      session.centerS,
      inEnterPhase ? geo.upAxleY : session.carriageAxleY,
      !inEnterPhase,
    );
  }

  private releaseSessionVehicles(session: LiftSession): void {
    const ids = [session.activeSkidNo, ...session.waitingSkidNos].filter((id): id is string => Boolean(id));
    session.activeSkidNo = null;
    session.waitingSkidNos = [];
    for (const id of ids) {
      const vehicle = this.host.getVehicle(id);
      if (vehicle) this.host.removeLiftVehicle(vehicle);
    }
  }
}

export function resolveLiftTransferMode(
  mode: 'auto' | 'level' | 'ground',
  geometry: { upAxleY: number; downAxleY: number },
): 'level' | 'ground' {
  if (mode === 'level' || mode === 'ground') return mode;
  return Math.abs(geometry.downAxleY - geometry.upAxleY) > 0.3 ? 'level' : 'ground';
}

export function computeRestBaseCenterOffset(measurements: PaintingLineRigMeasurements): number {
  const distances = createRestCarrierDistances(0, measurements);
  return (distances[0] + distances[1] + distances[2] + distances[3]) * 0.25;
}

function buildLiftGeometry(
  config: PaintingLineLiftLinkConfig,
  restSpanMeters: number,
  baseCenterOffsetMeters: number,
): LiftGeometry {
  const upX = config.upPoint.x;
  const upZ = config.upPoint.z;
  const dx = config.downPoint.x - upX;
  const dz = config.downPoint.z - upZ;
  const span = Math.hypot(dx, dz);
  const dirX = span > 1e-4 ? dx / span : 1;
  const dirZ = span > 1e-4 ? dz / span : 0;
  const upAxleY = config.upPoint.y;
  const downAxleY = config.downPoint.y;
  const groundAxleY = config.groundBaseY
    + (config.axleAboveGroundMeters ?? PAINTING_LINE_LIFT_DEFAULT_AXLE_ABOVE_GROUND_METERS)
    + config.groundHeightOffsetMeters;
  const marginOffset = Math.max(0.2, restSpanMeters - baseCenterOffsetMeters + 0.05);
  const sUpQueue = -marginOffset;
  const sDownQueue = Math.max(sUpQueue, span - marginOffset);
  const sCarriage = clamp(span * 0.5, sUpQueue + 0.2, Math.max(sUpQueue + 0.2, sDownQueue));
  return {
    upX,
    upZ,
    upAxleY,
    downAxleY,
    groundAxleY,
    dirX,
    dirZ,
    spanS: span,
    marginOffset,
    restLengthHintMeters: restSpanMeters,
    sUpQueue,
    sCarriage,
    sDownQueue,
    baseCenterOffset: baseCenterOffsetMeters,
  };
}

function resolveIdleTargetAxleY(session: LiftSession, aux: PaintingLineLiftAuxTelemetry | undefined): number {
  const geo = session.geometry;
  if (aux?.fresh) {
    if (aux.upperInPosition === 1 && aux.lowerInPosition !== 1) {
      session.hasAuxPositionSignal = true;
      session.idleTargetAxleY = Math.max(geo.upAxleY, geo.downAxleY);
      return session.idleTargetAxleY;
    }
    if (aux.lowerInPosition === 1 && aux.upperInPosition !== 1) {
      session.hasAuxPositionSignal = true;
      session.idleTargetAxleY = Math.min(geo.upAxleY, geo.downAxleY);
      return session.idleTargetAxleY;
    }
  }
  return session.idleTargetAxleY ?? geo.upAxleY;
}

function projectS(geo: LiftGeometry, x: number, z: number): number {
  return (x - geo.upX) * geo.dirX + (z - geo.upZ) * geo.dirZ;
}

function makePose(
  session: LiftSession,
  centerS: number,
  axleY: number,
  followCarriageHeight: boolean,
): PaintingLineLiftVehiclePose {
  const geo = session.geometry;
  return {
    liftId: session.config.liftId,
    centerX: geo.upX + centerS * geo.dirX,
    centerZ: geo.upZ + centerS * geo.dirZ,
    axleY,
    dirX: geo.dirX,
    dirZ: geo.dirZ,
    followCarriageHeight,
  };
}

function moveTowards(current: number, target: number, maxDelta: number): number {
  if (Math.abs(target - current) <= maxDelta) return target;
  return current + Math.sign(target - current) * maxDelta;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatPhaseStatus(session: LiftSession): string {
  const labels: Record<PaintingLineLiftPhase, string> = {
    idle: '待机',
    enter: '进车中',
    hoist: session.modeResolved === 'ground' ? '下降至地面' : '层间升降中',
    'ground-dwell': '地面卸货/装货',
    'hoist-exit': '抬升回线体层位',
    exit: '出车中',
    'await-receive': '等待下游停止器接收',
  };
  return labels[session.phase];
}
