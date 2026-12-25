import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { resolvePaintingLineTrackPoints, type PaintingLineMapDeclaration } from '../../../../editor/model/paintingLineMap';
import type { ClickEventBindingComponent } from '../../../../editor/model/components';
import { sanitizePaintingLineGeneratorConfig, type PaintingLineGeneratorConfig } from '../../../../editor/model/paintingLineGenerator';
import { paintingLineSimulationSession } from '../../../paintingLineSimulationSession';
import type {
  PaintingLineRigDeclaration,
  PaintingLineRigMeasurements,
} from '../../../../editor/model/paintingLineRig';
import {
  advancePaintingLineDrive,
  getPaintingLineLeadRange,
  solvePaintingLineCarrier,
  type CarrierDistances,
} from './paintingLineKinematics';
import { PaintingLineRig } from './PaintingLineRig';
import { PaintingLineMotionArrowRenderer } from './PaintingLineMotionArrowRenderer';
import {
  PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS,
  createPaintingLinePolylineTrack,
  createPaintingLineTrack,
  type PaintingLineTrack,
} from './paintingLineTrack';
import {
  applyPaintingLineOwnerTransform,
  copyMatrixValues,
  ensureSyncedWorldMatrix,
  matrixValuesEqual,
} from './paintingLineRuntimeTransforms';
import { PaintingLineStopperInteractionRuntime } from './PaintingLineStopperInteractionRuntime';
import type { RuntimeWorldBounds } from '../../runtimeNodeGeometry';
import {
  PaintingLineTrafficRuntime,
  transformPaintingLineTrafficDeclaration,
  type PaintingLineCarrierModelFactory,
  type PaintingLineTrafficLiftDependencies,
} from './PaintingLineTrafficRuntime';

export type PaintingLineResolvedMap = {
  root: TransformNode;
  declaration: PaintingLineMapDeclaration;
};

export type PaintingLineRuntimeStatus = {
  state: 'unbound' | 'waiting' | 'ready' | 'error' | 'external';
  message: string;
  distanceMeters: number;
};

export class PaintingLineGeneratorRuntime {
  readonly rig: PaintingLineRig;
  private config: PaintingLineGeneratorConfig;
  private track: PaintingLineTrack;
  private routeSignature = '';
  private mapTransformVersion = 0;
  private hasMapTransformCache = false;
  private mapTrackIdCache: string | null = null;
  private readonly lastMapWorldValues = new Float32Array(16);
  private readonly lastOwnerWorldValues = new Float32Array(16);
  private mapDeclaration: PaintingLineMapDeclaration | null = null;
  private mapConnectionCount = 0;
  private mapError: { state: 'waiting' | 'error'; message: string } | null = null;
  private targetEntityId: string | null = null;
  private pathMeshes: Mesh[] = [];
  private pathMaterial: StandardMaterial | null = null;
  private distanceMeters = 0;
  private direction: 1 | -1 = 1;
  private previous: CarrierDistances | undefined;
  private active = true;
  private suspended = false;
  private claimedTarget: TransformNode | null = null;
  private measurements: PaintingLineRigMeasurements | null = null;
  private rigSignature = '';
  private finished = false;
  private simulationRunId = 0;
  private traffic: PaintingLineTrafficRuntime | null = null;
  private trafficMapVersion = -1;
  private readonly singleMotionArrows: PaintingLineMotionArrowRenderer;
  private lastArrowDistance: number | null = null;
  private mapToOwnerMatrix = Matrix.Identity();
  private mapToOwnerScale = 1;
  private readonly stopperInteraction: PaintingLineStopperInteractionRuntime;
  private stopperClickEnabled = false;
  private resolvedMap: PaintingLineResolvedMap | null = null;
  private resolvedMapEntityId: string | null = null;
  private status: PaintingLineRuntimeStatus = {
    state: 'unbound',
    message: '请拖入涂装线小车。',
    distanceMeters: 0,
  };

  constructor(
    private readonly id: string,
    private readonly scene: Scene,
    private readonly ownerRoot: TransformNode,
    private readonly resolveTarget: (id: string) => TransformNode | null,
    private readonly resolveRig: (id: string) => PaintingLineRigDeclaration | null,
    private readonly resolveMap: (id: string) => PaintingLineResolvedMap | null,
    private readonly canRun: () => boolean,
    private readonly targetOwners: Map<TransformNode, string>,
    component: PaintingLineGeneratorConfig,
    private readonly carrierFactory: PaintingLineCarrierModelFactory | null = null,
    private readonly liftDeps: PaintingLineTrafficLiftDependencies | null = null,
  ) {
    this.config = sanitizePaintingLineGeneratorConfig(component);
    this.track = createPaintingLineTrack(this.config.route);
    this.rig = new PaintingLineRig(scene);
    this.singleMotionArrows = new PaintingLineMotionArrowRenderer(scene, ownerRoot, id);
    this.stopperInteraction = new PaintingLineStopperInteractionRuntime(scene, id);
    this.update(component);
  }

  get meshes(): readonly Mesh[] { return this.pathMeshes; }
  get materials(): readonly StandardMaterial[] { return this.pathMaterial ? [this.pathMaterial] : []; }
  getStatus(): PaintingLineRuntimeStatus { return this.status; }
  getCurrentDistance(): number { return this.distanceMeters; }
  getDistances(): readonly number[] | null { return this.previous ?? null; }
  getMeasurements(): PaintingLineRigMeasurements | null { return this.measurements; }
  getStopperWorldBounds(runtimeEntityId: string): RuntimeWorldBounds | null {
    return this.stopperInteraction.getStopperWorldBounds(runtimeEntityId);
  }
  syncHighlightedStoppers(highlightedEntityIds: ReadonlySet<string>): {
    meshes: Map<string, Mesh>;
    releaseStale: () => void;
  } {
    return this.stopperInteraction.syncHighlightedStoppers(highlightedEntityIds);
  }

  run(binding: ClickEventBindingComponent | undefined): void {
    this.stopperClickEnabled = binding?.events.some(event => event.eventType === 'click'
      && event.target === 'painting-line-stopper') ?? false;
    this.syncStopperInteraction();
  }

  update(component: PaintingLineGeneratorConfig): void {
    const next = sanitizePaintingLineGeneratorConfig(component);
    if (this.config && (this.config.drive.mode !== next.drive.mode
      || JSON.stringify(this.config.defaultTarget) !== JSON.stringify(next.defaultTarget))) {
      this.disposeTraffic();
    }
    const routeSignature = JSON.stringify(next.route);
    if (routeSignature !== this.routeSignature) {
      this.disposeTraffic();
      this.clearSingleMotionArrows();
      this.hasMapTransformCache = false;
      this.mapTrackIdCache = null;
      this.mapError = null;
      if (next.route.kind !== 'model') {
        this.mapConnectionCount = 0;
        this.resolvedMap = null;
        this.resolvedMapEntityId = null;
        this.track = createPaintingLineTrack(next.route);
        this.rebuildPath();
      }
      this.routeSignature = routeSignature;
      this.previous = undefined;
      this.distanceMeters = next.drive.initialDistanceMeters;
      this.finished = false;
    }
    if (this.config?.drive.initialDistanceMeters !== next.drive.initialDistanceMeters
      || this.config?.drive.mode !== next.drive.mode) {
      this.distanceMeters = next.drive.initialDistanceMeters;
      this.previous = undefined;
      this.finished = false;
    }
    if (this.targetEntityId !== next.targetEntityId) {
      this.rig.detach();
      this.releaseTarget();
      this.targetEntityId = next.targetEntityId;
      this.measurements = null;
      this.rigSignature = '';
      this.previous = undefined;
      this.status = {
        state: next.targetEntityId ? 'waiting' : 'unbound',
        message: next.targetEntityId ? '等待涂装线小车加载。' : '请拖入涂装线小车。',
        distanceMeters: this.distanceMeters,
      };
    }
    this.direction = next.drive.direction;
    this.config = next;
    if (!next.motionArrows.enabled) this.clearSingleMotionArrows();
    this.traffic?.update(next.drive, {
      skidTypeRules: next.skidTypeRules,
      cargoPaint: next.cargoPaint,
      motionArrows: next.motionArrows,
    });
    if (next.route.kind === 'model') this.refreshModelTrack();
    this.syncStopperInteraction();
    this.applyPathVisibility();
  }

  setActive(active: boolean): void {
    this.active = active;
    this.applyPathVisibility();
    this.syncStopperInteraction();
    if (!active) {
      this.rig.detach();
      this.releaseTarget();
      this.disposeTraffic();
      this.clearSingleMotionArrows();
    }
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended;
    this.syncStopperInteraction();
    if (suspended) {
      this.rig.detach();
      this.releaseTarget();
      this.disposeTraffic();
      this.clearSingleMotionArrows();
    }
  }

  setTravelDistance(distanceMeters: number): void {
    if (!Number.isFinite(distanceMeters)) return;
    this.distanceMeters = this.normalizeDriveDistance(distanceMeters);
    this.finished = false;
  }

  appendTravelDistance(deltaDistanceMeters: number): void {
    if (Number.isFinite(deltaDistanceMeters)) this.setTravelDistance(this.distanceMeters + deltaDistanceMeters);
  }

  tick(deltaSeconds: number): void {
    this.syncStopperInteraction();
    const simulating = paintingLineSimulationSession.isActive(this.id);
    const simulationRunId = paintingLineSimulationSession.getRunId(this.id);
    if (simulating && simulationRunId !== this.simulationRunId) {
      this.simulationRunId = simulationRunId;
      this.distanceMeters = this.config.drive.initialDistanceMeters;
      this.direction = this.config.drive.direction;
      this.previous = undefined;
      this.finished = false;
    }
    if ((!this.canRun() && !simulating) || !this.active || this.suspended) {
      this.rig.detach();
      this.releaseTarget();
      this.disposeTraffic();
      this.clearSingleMotionArrows();
      return;
    }
    if (this.config.route.kind === 'model') {
      this.refreshModelTrack();
      this.syncStopperInteraction();
      if (this.mapError) {
        this.rig.detach();
        this.releaseTarget();
        this.disposeTraffic();
        this.clearSingleMotionArrows();
        this.status = { ...this.mapError, distanceMeters: this.distanceMeters };
        this.publishSimulationDiagnostic();
        return;
      }
    }
    if (this.config.drive.mode === 'stopper' && !simulating) {
      this.rig.detach();
      this.releaseTarget();
      this.clearSingleMotionArrows();
      const trafficStatus = this.tickTraffic(deltaSeconds);
      this.status = { ...trafficStatus, distanceMeters: this.distanceMeters };
      this.publishSimulationDiagnostic();
      return;
    }
    if (!this.targetEntityId || !this.config) {
      this.rig.detach();
      this.releaseTarget();
      this.clearSingleMotionArrows();
      this.status = { state: 'unbound', message: '请先在共享生成模板中拖入并绑定涂装线小车。', distanceMeters: this.distanceMeters };
      this.publishSimulationDiagnostic();
      return;
    }
    const target = this.resolveTarget(this.targetEntityId);
    if (!target) {
      this.rig.detach();
      this.releaseTarget();
      this.clearSingleMotionArrows();
      this.status = { state: 'waiting', message: '等待涂装线小车加载。', distanceMeters: this.distanceMeters };
      this.publishSimulationDiagnostic();
      return;
    }
    const declaration = this.resolveRig(this.targetEntityId);
    if (!declaration) {
      this.rig.detach();
      this.releaseTarget();
      this.clearSingleMotionArrows();
      this.status = {
        state: 'error',
        message: '模型包 meta.json 缺少有效的 paintingLineRig 装配声明。',
        distanceMeters: this.distanceMeters,
      };
      this.publishSimulationDiagnostic();
      return;
    }
    const rigSignature = JSON.stringify(declaration);
    if (this.rig.getTargetRoot() !== target || this.rigSignature !== rigSignature) {
      this.rig.detach();
      this.releaseTarget();
      if (!this.claimTarget(target)) {
        this.publishSimulationDiagnostic();
        return;
      }
      const attached = this.rig.attach(target, declaration);
      const measurements = this.rig.getMeasurements();
      if (attached.state !== 'ready' || !measurements) {
        this.releaseTarget();
        this.status = { state: 'error', message: attached.message, distanceMeters: this.distanceMeters };
        this.publishSimulationDiagnostic();
        return;
      }
      this.measurements = measurements;
      this.rigSignature = rigSignature;
      this.distanceMeters = this.normalizeDriveDistance(this.distanceMeters);
      this.previous = undefined;
      this.finished = false;
    }
    if (!this.measurements) {
      this.status = { state: 'error', message: '涂装线装配尺寸尚未测量完成。', distanceMeters: this.distanceMeters };
      this.publishSimulationDiagnostic();
      return;
    }
    if (!this.applyOwnerTransform(target)) {
      this.publishSimulationDiagnostic();
      return;
    }

    if ((this.config.drive.mode === 'demo' || simulating) && !this.finished && deltaSeconds > 0) {
      const next = advancePaintingLineDrive(
        this.distanceMeters,
        this.direction * this.config.drive.speedMetersPerSecond * deltaSeconds,
        this.track,
        this.config.drive.playback,
        this.measurements,
      );
      this.distanceMeters = next.distanceMeters;
      this.direction = next.direction;
      this.finished = next.finished;
    }
    const result = solvePaintingLineCarrier(this.track, this.distanceMeters, this.measurements, this.previous);
    if (!result.ok) {
      this.status = { state: 'error', message: result.reason, distanceMeters: this.distanceMeters };
      this.publishSimulationDiagnostic();
      return;
    }
    this.previous = result.solution.distances;
    const heightMeters = (this.track.heightMeters ?? this.config.route.heightMeters)
      + this.resolveModelWheelCenterOffsetOwnerY();
    this.rig.apply(this.track, result.solution.distances, heightMeters);
    this.updateSingleMotionArrows(deltaSeconds, heightMeters);
    this.status = {
      state: !simulating && this.config.drive.mode === 'external' ? 'external' : 'ready',
      message: simulating
        ? this.finished ? '模拟已到达路线终点。'
          : `编辑模拟运行中${this.mapConnectionCount ? `，含 ${this.mapConnectionCount} 处业务汇合过渡` : ''}，不读取 MQTT。`
        : this.config.drive.mode === 'external' ? '由外部累计行程驱动。'
          : this.config.route.kind === 'model' ? '按场景线体路线运行。' : '内置演示运行中。',
      distanceMeters: this.distanceMeters,
    };
    this.publishSimulationDiagnostic();
  }

  dispose(): void {
    this.stopperInteraction.dispose();
    this.disposeTraffic();
    this.singleMotionArrows.dispose();
    this.rig.dispose();
    this.releaseTarget();
    this.disposePath();
  }

  private tickTraffic(deltaSeconds: number): { state: 'unbound' | 'waiting' | 'ready' | 'error'; message: string } {
    if (this.config.route.kind !== 'model') {
      return { state: 'error', message: '停止器 MQTT 驱动需要选择涂装线线体业务图。' };
    }
    if (!this.mapDeclaration || this.mapDeclaration.version !== 2) {
      return { state: 'error', message: '停止器 MQTT 驱动需要 paintingLineMap v2 业务图。' };
    }
    if (!this.config.defaultTarget) {
      this.disposeTraffic();
      return { state: 'unbound', message: '请先拖入涂装线小车共享生成模板。' };
    }
    if (this.trafficMapVersion !== this.mapTransformVersion || !this.traffic) {
      this.disposeTraffic();
      const declaration = transformPaintingLineTrafficDeclaration(this.mapDeclaration, this.mapToOwnerMatrix);
      this.traffic = new PaintingLineTrafficRuntime(
        this.scene,
        this.ownerRoot,
        declaration,
        this.carrierFactory,
        this.config.drive,
        this.config.defaultTarget,
        {
          skidTypeRules: this.config.skidTypeRules,
          cargoPaint: this.config.cargoPaint,
          motionArrows: this.config.motionArrows,
        },
        this.liftDeps,
        PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS * this.mapToOwnerScale,
        this.mapToOwnerScale,
        this.id,
      );
      this.trafficMapVersion = this.mapTransformVersion;
    }
    return this.traffic.tick(deltaSeconds);
  }

  private clearSingleMotionArrows(): void {
    this.singleMotionArrows.clear();
    this.lastArrowDistance = null;
  }

  private updateSingleMotionArrows(deltaSeconds: number, wheelCenterHeightMeters: number): void {
    const config = this.config.motionArrows;
    if (!config.enabled || config.opacity <= 0 || config.intensity <= 0 || !this.measurements) {
      this.clearSingleMotionArrows();
      return;
    }
    let deltaDistance = 0;
    if (this.lastArrowDistance !== null) {
      deltaDistance = this.distanceMeters - this.lastArrowDistance;
      if (this.track.closed) {
        const half = this.track.lengthMeters * 0.5;
        if (deltaDistance > half) deltaDistance -= this.track.lengthMeters;
        else if (deltaDistance < -half) deltaDistance += this.track.lengthMeters;
      }
    }
    this.lastArrowDistance = this.distanceMeters;
    const motionDirection: 1 | -1 | 0 = Math.abs(deltaDistance) > 1e-6
      ? (deltaDistance > 0 ? 1 : -1)
      : 0;

    this.singleMotionArrows.beginFrame();
    if (motionDirection !== 0 && !this.finished) {
      const restSpan = this.measurements.baseLengthMeters
        + (this.measurements.pairLengthsMeters[0] + this.measurements.pairLengthsMeters[1]) * 0.5;
      const center = this.track.normalizeDistance(this.distanceMeters + restSpan * 0.5);
      let start: number;
      let end: number;
      if (this.track.closed) {
        const lookAhead = config.maxLengthMeters > 0
          ? Math.min(this.track.lengthMeters, config.maxLengthMeters)
          : Math.min(this.track.lengthMeters * 0.45, 12);
        if (motionDirection === 1) {
          start = center;
          end = center + lookAhead;
        } else {
          start = center - lookAhead;
          end = center;
        }
      } else if (motionDirection === 1) {
        start = center;
        end = config.maxLengthMeters > 0
          ? Math.min(this.track.lengthMeters, center + config.maxLengthMeters)
          : this.track.lengthMeters;
      } else {
        end = center;
        start = config.maxLengthMeters > 0
          ? Math.max(0, center - config.maxLengthMeters)
          : 0;
      }
      const heightOffset = config.heightOffsetMeters
        * (this.config.route.kind === 'model' ? this.mapToOwnerScale : 1);
      this.singleMotionArrows.updateActive('single', {
        routeKey: this.routeSignature,
        track: this.track,
        startDistanceMeters: start,
        endDistanceMeters: end,
        direction: motionDirection,
        heightMeters: wheelCenterHeightMeters + heightOffset,
        config,
      });
    }
    this.singleMotionArrows.endFrame(config, deltaSeconds);
  }

  private disposeTraffic(): void {
    this.traffic?.dispose();
    this.traffic = null;
    this.trafficMapVersion = -1;
  }

  private syncStopperInteraction(): void {
    if (!this.resolvedMap || !this.resolvedMapEntityId) {
      this.stopperInteraction.disable();
      return;
    }
    this.stopperInteraction.sync({
      mapEntityId: this.resolvedMapEntityId,
      mapRoot: this.resolvedMap.root,
      declaration: this.resolvedMap.declaration,
      enabled: this.stopperClickEnabled && this.active && !this.suspended && this.canRun(),
    });
  }

  private publishSimulationDiagnostic(): void {
    if (paintingLineSimulationSession.isActive(this.id)) {
      paintingLineSimulationSession.setDiagnostic(this.id, this.status.message);
    }
  }

  private claimTarget(target: TransformNode): boolean {
    const owner = this.targetOwners.get(target);
    if (owner && owner !== this.id) {
      this.status = {
        state: 'error',
        message: `目标小车已由另一个涂装线产生器接管：${owner}`,
        distanceMeters: this.distanceMeters,
      };
      return false;
    }
    this.targetOwners.set(target, this.id);
    this.claimedTarget = target;
    return true;
  }

  private releaseTarget(): void {
    if (this.claimedTarget && this.targetOwners.get(this.claimedTarget) === this.id) {
      this.targetOwners.delete(this.claimedTarget);
    }
    this.claimedTarget = null;
  }

  private normalizeDriveDistance(distanceMeters: number): number {
    if (!this.config) return distanceMeters;
    if (this.track.closed || this.config.drive.playback === 'loop') return this.track.normalizeDistance(distanceMeters);
    if (!this.measurements) return distanceMeters;
    const range = getPaintingLineLeadRange(this.track, this.measurements);
    return Math.min(range.max, Math.max(range.min, distanceMeters));
  }

  private applyOwnerTransform(target: TransformNode): boolean {
    const error = applyPaintingLineOwnerTransform(this.ownerRoot, target);
    if (error) {
      this.status = { state: 'error', message: error, distanceMeters: this.distanceMeters };
      return false;
    }
    return true;
  }

  private refreshModelTrack(): void {
    const mapEntityId = this.config.route.mapEntityId;
    if (!mapEntityId) {
      this.resolvedMap = null;
      this.resolvedMapEntityId = null;
      this.mapError = { state: 'error', message: '请选择已拖入场景的涂装线线体。' };
      return;
    }
    const resolved = this.resolveMap(mapEntityId);
    if (!resolved) {
      this.resolvedMap = null;
      this.resolvedMapEntityId = null;
      this.mapError = { state: 'waiting', message: '等待涂装线线体及主路线声明加载。' };
      return;
    }
    this.resolvedMap = resolved;
    this.resolvedMapEntityId = mapEntityId;
    const mapWorld = ensureSyncedWorldMatrix(resolved.root);
    const ownerWorld = ensureSyncedWorldMatrix(this.ownerRoot);
    const requestedTrackId = this.config.route.trackId;
    if (
      this.hasMapTransformCache
      && this.mapDeclaration === resolved.declaration
      && this.mapTrackIdCache === requestedTrackId
      && matrixValuesEqual(mapWorld.m, this.lastMapWorldValues)
      && matrixValuesEqual(ownerWorld.m, this.lastOwnerWorldValues)
    ) {
      return;
    }

    const resolvedTrack = resolvePaintingLineTrackPoints(resolved.declaration, requestedTrackId);
    if (!resolvedTrack) {
      this.hasMapTransformCache = false;
      this.mapError = { state: 'error', message: '涂装线线体主路线缺少有效的业务线段或几何。' };
      return;
    }
    const declarationTrack = resolvedTrack.track;
    const ownerInverse = Matrix.Invert(ownerWorld);

    const scaling = new Vector3();
    const rotation = Quaternion.Identity();
    const position = new Vector3();
    mapWorld.decompose(scaling, rotation, position);
    if (Math.abs(scaling.x - scaling.y) > 1e-6 || Math.abs(scaling.x - scaling.z) > 1e-6) {
      this.hasMapTransformCache = false;
      this.mapError = { state: 'error', message: '涂装线线体只支持统一缩放，避免真实轨道尺寸失真。' };
      return;
    }
    const matrix = mapWorld.multiply(ownerInverse);
    this.mapToOwnerMatrix = matrix.clone();
    const verticalScale = Math.hypot(matrix.m[4], matrix.m[5], matrix.m[6]);
    this.mapToOwnerScale = Number.isFinite(verticalScale) && verticalScale > 1e-6 ? verticalScale : 1;
    const points = resolvedTrack.points.map(point => {
      const transformed = Vector3.TransformCoordinates(new Vector3(point.x, point.y, point.z), matrix);
      return { x: transformed.x, y: transformed.y, z: transformed.z };
    });
    const track = createPaintingLinePolylineTrack(points, declarationTrack.closed);
    if (!Number.isFinite(track.lengthMeters) || track.lengthMeters <= 0.01) {
      this.hasMapTransformCache = false;
      this.mapError = { state: 'error', message: '涂装线线体主路线长度无效。' };
      return;
    }
    this.track = track;
    this.mapConnectionCount = resolvedTrack.connections.length;
    this.mapDeclaration = resolved.declaration;
    this.mapTrackIdCache = requestedTrackId;
    copyMatrixValues(mapWorld.m, this.lastMapWorldValues);
    copyMatrixValues(ownerWorld.m, this.lastOwnerWorldValues);
    this.hasMapTransformCache = true;
    this.mapTransformVersion += 1;
    this.mapError = null;
    this.previous = undefined;
    this.distanceMeters = this.normalizeDriveDistance(this.distanceMeters);
    this.finished = false;
    this.rebuildPath();
  }

  private resolveModelWheelCenterOffsetOwnerY(): number {
    return this.config?.route.kind === 'model'
      ? PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS * this.mapToOwnerScale
      : 0;
  }

  private rebuildPath(): void {
    this.disposePath();
    if (!this.config) return;
    const height = (this.track.heightMeters ?? this.config.route.heightMeters)
      + this.resolveModelWheelCenterOffsetOwnerY();
    const points = this.track.getPathPoints().map(point => new Vector3(point.x, height, point.z));
    const path = MeshBuilder.CreateLines(`${this.id}_paintingLinePath`, { points }, this.scene);
    const start = this.track.sampleAtDistance(0);
    const side = { x: -start.tangent.z, z: start.tangent.x };
    const tip = new Vector3(start.position.x, height + 0.025, start.position.z);
    const arrowPoints = [
      new Vector3(tip.x - start.tangent.x * 0.6 + side.x * 0.25, tip.y, tip.z - start.tangent.z * 0.6 + side.z * 0.25),
      tip,
      new Vector3(tip.x - start.tangent.x * 0.6 - side.x * 0.25, tip.y, tip.z - start.tangent.z * 0.6 - side.z * 0.25),
    ];
    const arrow = MeshBuilder.CreateLines(`${this.id}_paintingLineDirection`, { points: arrowPoints }, this.scene);
    this.pathMaterial = new StandardMaterial(`${this.id}_paintingLinePathMaterial`, this.scene);
    this.pathMaterial.disableLighting = true;
    this.pathMaterial.emissiveColor = Color3.FromHexString('#20dfff');
    this.pathMaterial.alpha = 0.75;
    this.pathMaterial.freeze();
    for (const mesh of [path, arrow]) {
      mesh.parent = this.ownerRoot;
      mesh.material = this.pathMaterial;
      mesh.isPickable = false;
    }
    this.pathMeshes = [path, arrow];
    this.applyPathVisibility();
  }

  private applyPathVisibility(): void {
    const visible = this.active && this.config?.route.showPath === true;
    for (const mesh of this.pathMeshes) mesh.isVisible = visible;
  }

  private disposePath(): void {
    for (const mesh of this.pathMeshes.splice(0)) mesh.dispose(false, false);
    this.pathMaterial?.dispose();
    this.pathMaterial = null;
  }
}
