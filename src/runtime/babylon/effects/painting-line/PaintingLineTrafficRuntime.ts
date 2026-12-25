import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import {
  resolvePaintingLineSkidTypeTarget,
  type PaintingLineGeneratorConfig,
  type PaintingLineSkidTypeRule,
} from '../../../../editor/model/paintingLineGenerator';
import {
  createDefaultPaintingLineCargoPaintConfig,
  matchesPaintingLineCargoMesh,
  normalizePaintingLineCargoKeywords,
  resolvePaintingLineCargoColor,
  type PaintingLineCargoPaintConfig,
} from '../../../../editor/model/paintingLineCargoPaint';
import {
  createDefaultPaintingLineMotionArrowsConfig,
  type PaintingLineMotionArrowsConfig,
} from '../../../../editor/model/paintingLineMotionArrows';
import type { ModelGeneratorModelTarget } from '../../../../editor/model/components';
import type { PaintingLineRigDeclaration } from '../../../../editor/model/paintingLineRig';
import {
  decodePaintingLinePath,
  encodePaintingLinePath,
  type PaintingLineMapDeclaration,
} from '../../../../../electron/shared/paintingLineMapContract';
import {
  deviceTelemetryStore,
  type DeviceTelemetryFields,
  type DeviceTelemetrySnapshot,
} from '../../../mqtt/deviceTelemetry';
import { telemetryRuntimeDiagnosticsStore } from '../../../mqtt/telemetryRuntimeDiagnostics';
import type { CarrierDistances } from './paintingLineKinematics';
import { createRestCarrierDistances, solvePaintingLineCarrier } from './paintingLineKinematics';
import {
  PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS,
  createPaintingLinePolylineTrack,
  type PaintingLineTrack,
} from './paintingLineTrack';
import {
  validatePaintingLineLiftStopperFields,
  PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME,
  PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME,
  PAINTING_LINE_LIFT_DRIVE_AND_CHAINS_NODE_NAME,
  type PaintingLineLiftResolvedConfig,
} from '../../../../editor/model/paintingLineLift';
import {
  PaintingLineLiftNodeAnimator,
  findPaintingLineLiftNodes,
} from './PaintingLineLiftNodeAnimator';
import {
  PAINTING_LINE_LIFT_DEFAULT_AXLE_ABOVE_GROUND_METERS,
  computeRestBaseCenterOffset,
  type PaintingLineLiftAuxTelemetry,
  type PaintingLineLiftLinkConfig,
} from './paintingLineLiftTraffic';
import {
  PaintingLineTrafficGraph,
} from './paintingLineStopperTraffic';
import { PaintingLineRig } from './PaintingLineRig';
import { PaintingLineMotionArrowRenderer } from './PaintingLineMotionArrowRenderer';
import { PaintingLineCarrierBatchRenderer, type PaintingLineCarrierBatchEntry } from './PaintingLineCarrierBatchRenderer';
import {
  applyPaintingLineOwnerTransform,
  copyMatrixValues,
  ensureSyncedWorldMatrix,
  matrixValuesEqual,
} from './paintingLineRuntimeTransforms';
import {
  PaintingLineStopperTrafficController,
  readPaintingLineStopperState,
  type PaintingLineStopperState,
  type PaintingLineTrafficVehicle,
} from './paintingLineStopperTraffic';

export type PaintingLineCarrierModelHandle = {
  getRoot(): TransformNode | null;
  getRigDeclaration(): PaintingLineRigDeclaration | null;
  getError(): string | null;
  rebind?(skidNo: string): Record<string, unknown>;
  dispose(): void;
};

export type PaintingLineCarrierModelFactory = (
  skidNo: string,
  target: ModelGeneratorModelTarget,
) => PaintingLineCarrierModelHandle;

type VehicleVisual = PaintingLineCarrierBatchEntry & {
  handle: PaintingLineCarrierModelHandle;
  rig: PaintingLineRig;
  previous: CarrierDistances | undefined;
  appliedDistance: number;
  appliedRoute: PaintingLineTrafficVehicle['route'] | null;
  appliedOwnerVersion: number;
  envelopeRadius: number;
  envelopeBaseScale: number;
  targetKey: string;
  modelAssetKey: string;
  materialVersion: number;
  materialOverrides: Map<AbstractMesh, Material>;
  appliedCargoKey: string;
  appliedLiftPose: { x: number; z: number; y: number; ownerVersion: number } | null;
};

export type PaintingLineTrafficLiftDependencies = {
  getLiftConfigs: () => readonly PaintingLineLiftResolvedConfig[];
  resolveLiftModelRoot: (entityId: string) => TransformNode | null;
};

export type PaintingLineTrafficAppearanceOptions = {
  skidTypeRules?: readonly PaintingLineSkidTypeRule[];
  cargoPaint?: PaintingLineCargoPaintConfig;
  motionArrows?: PaintingLineMotionArrowsConfig;
};

export type PaintingLineTrafficRuntimeStatus = {
  state: 'waiting' | 'ready' | 'error';
  message: string;
};

export class PaintingLineTrafficRuntime {
  private static readonly sceneRuntimes = new WeakMap<Scene, Set<PaintingLineTrafficRuntime>>();
  private static nextRuntimeInstanceId = 1;

  private readonly instanceId = PaintingLineTrafficRuntime.nextRuntimeInstanceId++;
  private readonly graph: PaintingLineTrafficGraph;
  private readonly controller: PaintingLineStopperTrafficController;
  private readonly batchRenderer: PaintingLineCarrierBatchRenderer;
  private readonly visuals = new Map<PaintingLineTrafficVehicle, VehicleVisual>();
  private readonly pooledVisuals: VehicleVisual[] = [];
  private readonly maxPooledVehicles = 128;
  private readonly visualList: VehicleVisual[] = [];
  private readonly errors = new Map<string, string>();
  private readonly telemetryQueues = new Map<string, string>();
  private readonly stopperStates = new Map<string, PaintingLineStopperState>();
  private readonly stopperReceivedAt = new Map<string, number>();
  private readonly dirtyStopperSnapshots = new Map<string, DeviceTelemetrySnapshot>();
  private fullTelemetrySyncNeeded = true;
  private readonly unsubscribeTelemetry: () => void;
  private readonly lastOwnerWorldValues = new Float32Array(16);
  private hasOwnerWorldCache = false;
  private ownerTransformVersion = 0;
  private telemetryDirty = true;
  private appliedVehicleCount = 0;
  private telemetrySyncCount = 0;
  private receivedStopperCount = 0;
  private skidTypeRules: readonly PaintingLineSkidTypeRule[];
  private cargoPaint: PaintingLineCargoPaintConfig;
  private motionArrows: PaintingLineMotionArrowsConfig;
  private readonly motionArrowRenderer: PaintingLineMotionArrowRenderer;
  private readonly heightScale: number;
  private cargoKeywordsLower: string[] = [];
  private cargoKeywordsKey = '';
  private readonly tintedMaterials = new Map<string, Material>();
  private readonly staleVisuals: PaintingLineTrafficVehicle[] = [];
  private readonly liftDeps: PaintingLineTrafficLiftDependencies | null;
  private readonly wheelCenterOffsetMeters: number;
  private readonly liftNodeAnimator = new PaintingLineLiftNodeAnimator();
  private readonly initialCarriageAxleOwnerY = new Map<string, number>();
  private readonly liftStraightTracks = new Map<string, {
    key: string;
    track: PaintingLineTrack;
    originX: number;
    originZ: number;
    dirX: number;
    dirZ: number;
  }>();
  private lastDiagnosticLiftIds = new Set<string>();

  constructor(
    private readonly scene: Scene,
    private readonly ownerRoot: TransformNode,
    declaration: PaintingLineMapDeclaration,
    private readonly factory: PaintingLineCarrierModelFactory | null,
    drive: PaintingLineGeneratorConfig['drive'],
    private readonly target: ModelGeneratorModelTarget,
    appearance?: PaintingLineTrafficAppearanceOptions,
    liftDeps?: PaintingLineTrafficLiftDependencies | null,
    wheelCenterOffsetMeters = PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS,
    heightScale = 1,
    generatorId = '',
  ) {
    this.liftDeps = liftDeps ?? null;
    this.wheelCenterOffsetMeters = Number.isFinite(wheelCenterOffsetMeters)
      ? wheelCenterOffsetMeters
      : PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS;
    this.heightScale = Number.isFinite(heightScale) && heightScale > 1e-6 ? heightScale : 1;
    this.motionArrowRenderer = new PaintingLineMotionArrowRenderer(scene, ownerRoot, generatorId);
    this.batchRenderer = new PaintingLineCarrierBatchRenderer(scene);
    this.graph = new PaintingLineTrafficGraph(declaration);
    this.controller = new PaintingLineStopperTrafficController(
      this.graph,
      {
        createVehicle: vehicle => this.createVehicle(vehicle),
        disposeVehicle: vehicle => this.disposeVehicle(vehicle),
        isVehicleKnown: skidNo => this.isVehicleKnownInScene(skidNo),
      },
      { speedMetersPerSecond: drive.speedMetersPerSecond, gapMeters: drive.vehicleGapMeters },
    );
    this.skidTypeRules = appearance?.skidTypeRules ?? [];
    this.cargoPaint = appearance?.cargoPaint ?? createDefaultPaintingLineCargoPaintConfig();
    this.motionArrows = appearance?.motionArrows ?? createDefaultPaintingLineMotionArrowsConfig();
    this.updateCargoKeywords();
    const runtimes = PaintingLineTrafficRuntime.sceneRuntimes.get(scene) ?? new Set<PaintingLineTrafficRuntime>();
    runtimes.add(this);
    PaintingLineTrafficRuntime.sceneRuntimes.set(scene, runtimes);
    this.unsubscribeTelemetry = deviceTelemetryStore.subscribe(snapshot => {
      if (!snapshot) {
        this.dirtyStopperSnapshots.clear();
        this.fullTelemetrySyncNeeded = true;
        this.telemetryDirty = true;
        return;
      }
      if (snapshot.deviceType !== 'stopper_tz') return;
      const signature = createStopperSnapshotSignature(snapshot.fields);
      if (this.telemetryQueues.get(snapshot.assetCode) === signature) return;
      this.dirtyStopperSnapshots.set(snapshot.assetCode, snapshot);
      this.telemetryDirty = true;
    });
  }

  update(drive: PaintingLineGeneratorConfig['drive'], appearance?: PaintingLineTrafficAppearanceOptions): void {
    this.controller.updateOptions({
      speedMetersPerSecond: drive.speedMetersPerSecond,
      gapMeters: drive.vehicleGapMeters,
    });
    if (appearance?.skidTypeRules) this.skidTypeRules = appearance.skidTypeRules;
    if (appearance?.cargoPaint) {
      this.cargoPaint = appearance.cargoPaint;
      this.updateCargoKeywords();
    }
    if (appearance?.motionArrows) {
      this.motionArrows = appearance.motionArrows;
      if (!appearance.motionArrows.enabled) this.motionArrowRenderer.clear();
    }
  }

  tick(deltaSeconds: number): PaintingLineTrafficRuntimeStatus {
    if (this.telemetryDirty) this.syncTelemetry();
    const ownerWorld = ensureSyncedWorldMatrix(this.ownerRoot);
    if (!this.hasOwnerWorldCache || !matrixValuesEqual(ownerWorld.m, this.lastOwnerWorldValues)) {
      copyMatrixValues(ownerWorld.m, this.lastOwnerWorldValues);
      this.hasOwnerWorldCache = true;
      this.ownerTransformVersion += 1;
    }
    const ownerVersion = this.ownerTransformVersion;
    const staleVisuals = this.staleVisuals;
    staleVisuals.length = 0;
    for (const [vehicle, visual] of this.visuals) {
      const target = resolvePaintingLineSkidTypeTarget(vehicle.workpieceType, this.skidTypeRules, this.target);
      if (target && this.targetKeyFor(target) !== visual.targetKey) staleVisuals.push(vehicle);
    }
    for (let index = 0; index < staleVisuals.length; index += 1) {
      const vehicle = staleVisuals[index];
      if (!this.visuals.has(vehicle)) continue;
      this.disposeVehicle(vehicle);
      this.createVehicle(vehicle);
    }
    for (const [vehicle, visual] of this.visuals) this.prepareVehicle(vehicle, visual, ownerVersion);
    const ownedLiftConfigs = this.syncLiftLinksForTick();
    const liftAux = this.buildLiftAuxiliaryFrames(ownedLiftConfigs);
    this.controller.tick(deltaSeconds, liftAux);
    const { carriageStates, actualAxleOwnerYByLiftId } = this.applyLiftCarriages();
    this.appliedVehicleCount = 0;
    const visualList = this.visualList;
    visualList.length = 0;
    for (const [vehicle, visual] of this.visuals) {
      this.applyCargoAppearance(vehicle, visual);
      if (vehicle.state === 'lift') this.applyLiftVehicle(vehicle, visual, ownerVersion, actualAxleOwnerYByLiftId);
      else this.applyVehicle(vehicle, visual, ownerVersion);
      if (vehicle.positionInitialized) visualList.push(visual);
    }
    this.publishLiftDiagnostics(ownedLiftConfigs, carriageStates, liftAux);
    this.updateMotionArrows(deltaSeconds);
    this.batchRenderer.sync(visualList);
    if (this.errors.size > 0) {
      return { state: 'error', message: [...this.errors.values()][0] };
    }
    if (this.receivedStopperCount === 0) {
      return { state: 'waiting', message: '等待 stopper_tz 停止器 MQTT 数据。' };
    }
    const vehicles = this.controller.getVehicles();
    let moving = 0;
    for (let index = 0; index < vehicles.length; index += 1) {
      if (vehicles[index].state === 'moving') moving += 1;
    }
    const activeLifts = carriageStates.filter(state => state.phase !== 'idle').length;
    const liftSuffix = ownedLiftConfigs.length > 0 ? `；提升机 ${ownedLiftConfigs.length} 台（作业 ${activeLifts}）` : '';
    return {
      state: 'ready',
      message: `停止器 MQTT：${vehicles.length} 辆小车，${moving} 辆行驶中，车身外廓 ${this.controller.getVehicleEnvelopeMeters().toFixed(2)} m，最大额外间距 ${this.controller.getMaxGapMeters().toFixed(2)} m${liftSuffix}。`,
    };
  }

  getVehicleCount(): number { return this.controller.getVehicles().length; }
  getPerformanceMetrics(): {
    appliedVehicleCount: number;
    telemetrySyncCount: number;
    batchCount: number;
    instanceCount: number;
    sourceMeshCount: number;
  } {
    return {
      appliedVehicleCount: this.appliedVehicleCount,
      telemetrySyncCount: this.telemetrySyncCount,
      ...this.batchRenderer.getMetrics(),
    };
  }
  getVehicleDistance(skidNo: string): number | null {
    return this.controller.getVehicles().find(vehicle => vehicle.skidNo === skidNo)?.distanceMeters ?? null;
  }

  private updateMotionArrows(deltaSeconds: number): void {
    const config = this.motionArrows;
    if (
      !config.enabled
      || config.opacity <= 0
      || config.intensity <= 0
      || this.controller.getSpeedMetersPerSecond() <= 0
    ) {
      this.motionArrowRenderer.clear();
      return;
    }
    this.motionArrowRenderer.beginFrame();
    const restSpan = this.controller.getVehicleRestSpanMeters();
    const halfSpan = restSpan * 0.5;
    const byRoute = new Map<string, PaintingLineTrafficVehicle[]>();
    for (const vehicle of this.controller.getVehicles()) {
      if (vehicle.state === 'lift' || !vehicle.positionInitialized) continue;
      let group = byRoute.get(vehicle.route.key);
      if (!group) {
        group = [];
        byRoute.set(vehicle.route.key, group);
      }
      group.push(vehicle);
    }
    for (const group of byRoute.values()) {
      if (group.length > 1) group.sort((a, b) => a.distanceMeters - b.distanceMeters);
      for (let i = 0; i < group.length; i += 1) {
        const vehicle = group[i];
        if (vehicle.state !== 'moving' || !this.controller.isVehicleAdvancing(vehicle.skidNo)) continue;
        const track = vehicle.route.track;
        const sStart = Math.max(0, Math.min(track.lengthMeters, vehicle.distanceMeters + halfSpan));
        const targetLead = this.controller.getMovingTargetDistance(vehicle);
        let sEnd = Math.min(track.lengthMeters, Math.max(sStart, targetLead + restSpan));
        if (i + 1 < group.length) {
          const nextCenter = Math.min(track.lengthMeters, group[i + 1].distanceMeters + halfSpan);
          sEnd = Math.min(sEnd, nextCenter - 0.2);
        }
        if (config.maxLengthMeters > 0) {
          sEnd = Math.min(sEnd, sStart + config.maxLengthMeters);
        }
        if (sEnd - sStart <= 0.05) continue;
        const heightMeters = (track.heightMeters ?? 0)
          + this.wheelCenterOffsetMeters
          + config.heightOffsetMeters * this.heightScale;
        this.motionArrowRenderer.updateActive(vehicle.skidNo, {
          routeKey: vehicle.route.key,
          track,
          startDistanceMeters: sStart,
          endDistanceMeters: sEnd,
          direction: 1,
          heightMeters,
          config,
        });
      }
    }
    this.motionArrowRenderer.endFrame(config, deltaSeconds);
  }

  dispose(): void {
    this.unsubscribeTelemetry();
    this.dirtyStopperSnapshots.clear();
    this.stopperStates.clear();
    this.stopperReceivedAt.clear();
    for (const liftId of this.lastDiagnosticLiftIds) telemetryRuntimeDiagnosticsStore.delete(liftId);
    this.lastDiagnosticLiftIds.clear();
    this.motionArrowRenderer.dispose();
    this.liftNodeAnimator.dispose();
    this.liftStraightTracks.clear();
    this.initialCarriageAxleOwnerY.clear();
    this.batchRenderer.dispose();
    for (const material of this.tintedMaterials.values()) material.dispose(false, false);
    this.tintedMaterials.clear();
    this.controller.dispose();
    this.visuals.clear();
    for (let index = 0; index < this.pooledVisuals.length; index += 1) {
      const pooled = this.pooledVisuals[index];
      pooled.rig.dispose();
      pooled.handle.dispose();
    }
    this.pooledVisuals.length = 0;
    this.visualList.length = 0;
    this.errors.clear();
    const runtimes = PaintingLineTrafficRuntime.sceneRuntimes.get(this.scene);
    runtimes?.delete(this);
    if (runtimes?.size === 0) PaintingLineTrafficRuntime.sceneRuntimes.delete(this.scene);
  }

  private isVehicleKnownInScene(skidNo: string): boolean {
    for (const runtime of PaintingLineTrafficRuntime.sceneRuntimes.get(this.scene) ?? []) {
      if (runtime !== this && runtime.controller.hasVehicle(skidNo)) return true;
    }
    return false;
  }

  private isLiftStoppersInGraph(config: PaintingLineLiftResolvedConfig): boolean {
    return Boolean(
      config.upstreamStopperId
      && config.downstreamStopperId
      && config.upstreamStopperId !== config.downstreamStopperId
      && this.graph.hasStopper(config.upstreamStopperId)
      && this.graph.hasStopper(config.downstreamStopperId)
      && this.graph.getNodePosition(config.upstreamStopperId)
      && this.graph.getNodePosition(config.downstreamStopperId),
    );
  }

  private syncLiftLinksForTick(): PaintingLineLiftResolvedConfig[] {
    if (!this.liftDeps) return [];
    const sorted = [...this.liftDeps.getLiftConfigs()]
      .filter(config => Boolean(config.upstreamStopperId && config.downstreamStopperId))
      .sort((left, right) => left.entityId.localeCompare(right.entityId));
    const seenUpstream = new Set<string>();
    const candidates: PaintingLineLiftResolvedConfig[] = [];
    for (const config of sorted) {
      if (seenUpstream.has(config.upstreamStopperId)) continue;
      seenUpstream.add(config.upstreamStopperId);
      candidates.push(config);
    }
    const runtimes = [...(PaintingLineTrafficRuntime.sceneRuntimes.get(this.scene) ?? [])]
      .filter(runtime => Boolean(runtime.liftDeps));
    const owned: PaintingLineLiftResolvedConfig[] = [];
    for (const config of candidates) {
      if (!this.isLiftStoppersInGraph(config)) continue;
      const contender = runtimes
        .filter(runtime => runtime.isLiftStoppersInGraph(config))
        .sort((left, right) => left.instanceId - right.instanceId)[0];
      if (!contender || contender === this) owned.push(config);
    }

    const ownerWorldInv = Matrix.Invert(ensureSyncedWorldMatrix(this.ownerRoot));
    const linkConfigs: PaintingLineLiftLinkConfig[] = [];
    for (const config of owned) {
      const upPoint = this.graph.getNodePosition(config.upstreamStopperId)!;
      const downPoint = this.graph.getNodePosition(config.downstreamStopperId)!;
      const modelRoot = this.liftDeps.resolveLiftModelRoot(config.entityId);
      if (modelRoot && !modelRoot.isDisposed() && !this.initialCarriageAxleOwnerY.has(config.entityId)) {
        const currentAxle = this.liftNodeAnimator.readCurrentCarriageAxleOwnerY(modelRoot, this.ownerRoot);
        if (currentAxle !== null && Number.isFinite(currentAxle)) {
          this.initialCarriageAxleOwnerY.set(config.entityId, currentAxle);
        }
      }
      let groundBaseY = Vector3.TransformCoordinates(Vector3.Zero(), ownerWorldInv).y;
      if (modelRoot && !modelRoot.isDisposed()) {
        const rootOriginWorld = Vector3.TransformCoordinates(Vector3.Zero(), ensureSyncedWorldMatrix(modelRoot));
        groundBaseY = Vector3.TransformCoordinates(rootOriginWorld, ownerWorldInv).y;
      }
      linkConfigs.push({
        liftId: config.entityId,
        liftAssetCode: config.liftAssetCode,
        sourceId: config.sourceId,
        staleAfterMs: config.staleAfterMs,
        upstreamStopperId: config.upstreamStopperId,
        downstreamStopperId: config.downstreamStopperId,
        mode: config.mode,
        hoistSpeedMetersPerSecond: config.hoistSpeedMetersPerSecond,
        groundDwellSeconds: config.groundDwellSeconds,
        groundHeightOffsetMeters: config.groundHeightOffsetMeters,
        upPoint,
        downPoint,
        groundBaseY,
        axleAboveGroundMeters: PAINTING_LINE_LIFT_DEFAULT_AXLE_ABOVE_GROUND_METERS,
        initialCarriageAxleY: this.initialCarriageAxleOwnerY.get(config.entityId) ?? null,
      });
    }
    this.controller.setLiftLinks(linkConfigs);

    const ownedIds = new Set(owned.map(config => config.entityId));
    for (const key of [...this.liftStraightTracks.keys()]) {
      if (!ownedIds.has(key)) this.liftStraightTracks.delete(key);
    }
    for (const key of [...this.initialCarriageAxleOwnerY.keys()]) {
      if (!ownedIds.has(key)) this.initialCarriageAxleOwnerY.delete(key);
    }
    return owned;
  }

  private buildLiftAuxiliaryFrames(
    ownedConfigs: readonly PaintingLineLiftResolvedConfig[],
  ): Map<string, PaintingLineLiftAuxTelemetry> {
    const result = new Map<string, PaintingLineLiftAuxTelemetry>();
    const now = Date.now();
    for (const config of ownedConfigs) {
      const snapshot = deviceTelemetryStore.getSnapshot(config.liftAssetCode, 'lift_tz', config.sourceId);
      const fresh = Boolean(snapshot && now - snapshot.receivedAt <= config.staleAfterMs);
      result.set(config.entityId, {
        lowerInPosition: snapshot ? readLiftAuxNumber(snapshot.fields, 'lowerInPosition') : null,
        upperInPosition: snapshot ? readLiftAuxNumber(snapshot.fields, 'upperInPosition') : null,
        carInStart: snapshot ? readLiftAuxNumber(snapshot.fields, 'carInStart') : null,
        carOutStart: snapshot ? readLiftAuxNumber(snapshot.fields, 'carOutStart') : null,
        fresh,
      });
    }
    return result;
  }

  private applyLiftCarriages(): {
    carriageStates: ReturnType<PaintingLineStopperTrafficController['getLiftCarriageStates']>;
    actualAxleOwnerYByLiftId: Map<string, number>;
  } {
    const carriageStates = this.controller.getLiftCarriageStates();
    const activeIds = new Set<string>();
    const actualAxleOwnerYByLiftId = new Map<string, number>();
    if (this.liftDeps) {
      for (const state of carriageStates) {
        const modelRoot = this.liftDeps.resolveLiftModelRoot(state.liftId);
        if (!modelRoot || modelRoot.isDisposed()) continue;
        if (this.liftNodeAnimator.applyTarget(state.liftId, modelRoot, this.ownerRoot, state.axleOwnerY)) {
          activeIds.add(state.liftId);
          const actualOwnerY = this.liftNodeAnimator.readCurrentCarriageAxleOwnerY(modelRoot, this.ownerRoot);
          if (actualOwnerY !== null && Number.isFinite(actualOwnerY)) {
            actualAxleOwnerYByLiftId.set(state.liftId, actualOwnerY);
          }
        }
      }
    }
    this.liftNodeAnimator.removeMissing(activeIds);
    return { carriageStates, actualAxleOwnerYByLiftId };
  }

  private publishLiftDiagnostics(
    ownedConfigs: readonly PaintingLineLiftResolvedConfig[],
    carriageStates: ReturnType<PaintingLineStopperTrafficController['getLiftCarriageStates']>,
    liftAux: ReadonlyMap<string, PaintingLineLiftAuxTelemetry>,
  ): void {
    const nextIds = new Set<string>();
    const now = Date.now();
    for (const config of ownedConfigs) {
      nextIds.add(config.entityId);
      const snapshot = deviceTelemetryStore.getSnapshot(config.liftAssetCode, 'lift_tz', config.sourceId);
      const stale = !snapshot || now - snapshot.receivedAt > config.staleAfterMs;
      const errors = validatePaintingLineLiftStopperFields(config);
      if (config.upstreamStopperId && !this.graph.hasStopper(config.upstreamStopperId)) {
        errors.push(`上游停止器 ${config.upstreamStopperId} 不在当前线体业务图中。`);
      }
      if (config.downstreamStopperId && !this.graph.hasStopper(config.downstreamStopperId)) {
        errors.push(`下游停止器 ${config.downstreamStopperId} 不在当前线体业务图中。`);
      }
      const carriage = carriageStates.find(state => state.liftId === config.entityId);
      const modelRoot = this.liftDeps?.resolveLiftModelRoot(config.entityId) ?? null;
      if (modelRoot && !findPaintingLineLiftNodes(modelRoot).carriage) {
        errors.push('提升机模型缺少载货台节点（Axis1_Lift_Carriage）。');
      }
      const statusText = carriage ? `${carriage.statusText}${carriage.activeSkidNo ? `（小车 ${carriage.activeSkidNo}）` : ''}` : '待机';
      const aux = liftAux.get(config.entityId);
      const auxSummary = `辅助参考：下到位 ${aux?.lowerInPosition ?? '—'} / 上到位 ${aux?.upperInPosition ?? '—'} / 进车 ${aux?.carInStart ?? '—'} / 出车 ${aux?.carOutStart ?? '—'}`;
      telemetryRuntimeDiagnosticsStore.upsert(config.entityId, {
        online: Boolean(snapshot && !stale),
        stale: Boolean(snapshot && stale),
        faulted: snapshot?.faulted ?? false,
        conflict: false,
        lastReceivedAt: snapshot?.receivedAt ?? null,
        sourceId: config.sourceId,
        deviceType: 'lift_tz',
        assetCode: config.liftAssetCode,
        topic: snapshot?.topic ?? '',
        sequence: snapshot?.sequence ?? null,
        sourceTimestamp: snapshot?.sourceTimestamp ?? null,
        errors,
        fields: snapshot?.fields ?? {},
        message: `${statusText} · ${auxSummary}`,
        nodeTargets: [
          PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME,
          PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME,
          PAINTING_LINE_LIFT_DRIVE_AND_CHAINS_NODE_NAME,
        ],
        boneTargets: [],
        animationTargets: [],
      });
    }
    for (const liftId of this.lastDiagnosticLiftIds) {
      if (!nextIds.has(liftId)) telemetryRuntimeDiagnosticsStore.delete(liftId);
    }
    this.lastDiagnosticLiftIds = nextIds;
  }

  private applyLiftVehicle(
    vehicle: PaintingLineTrafficVehicle,
    visual: VehicleVisual,
    ownerVersion: number,
    actualAxleOwnerYByLiftId: ReadonlyMap<string, number>,
  ): void {
    const pose = vehicle.liftPose;
    if (!pose || !visual.root || visual.rig.getStatus().state !== 'ready') return;
    const railBottomY = pose.followCarriageHeight !== false
      ? (actualAxleOwnerYByLiftId.get(pose.liftId) ?? pose.axleY)
      : pose.axleY;
    const wheelCenterY = railBottomY + this.wheelCenterOffsetMeters;
    const last = visual.appliedLiftPose;
    if (last && last.ownerVersion === ownerVersion && visual.appliedRoute === null
      && Math.abs(last.x - pose.centerX) < 1e-6
      && Math.abs(last.z - pose.centerZ) < 1e-6
      && Math.abs(last.y - wheelCenterY) < 1e-6) return;

    if (visual.appliedOwnerVersion !== ownerVersion || !last) {
      const transformError = applyPaintingLineOwnerTransform(this.ownerRoot, visual.root);
      if (transformError) {
        this.errors.set(vehicle.skidNo, transformError);
        return;
      }
    }

    const dirKey = `${pose.dirX.toFixed(5)},${pose.dirZ.toFixed(5)}`;
    let cached = this.liftStraightTracks.get(pose.liftId);
    if (!cached || cached.key !== dirKey) {
      const originX = pose.centerX - pose.dirX * 50;
      const originZ = pose.centerZ - pose.dirZ * 50;
      cached = {
        key: dirKey,
        track: createPaintingLinePolylineTrack([
          { x: originX, y: wheelCenterY, z: originZ },
          { x: originX + pose.dirX * 100, y: wheelCenterY, z: originZ + pose.dirZ * 100 },
        ], false),
        originX,
        originZ,
        dirX: pose.dirX,
        dirZ: pose.dirZ,
      };
      this.liftStraightTracks.set(pose.liftId, cached);
    }

    const measurements = visual.rig.getMeasurements()!;
    const uCenter = (pose.centerX - cached.originX) * cached.dirX + (pose.centerZ - cached.originZ) * cached.dirZ;
    const lead = uCenter - computeRestBaseCenterOffset(measurements);
    const distances = createRestCarrierDistances(lead, measurements);
    visual.rig.apply(cached.track, distances, wheelCenterY);

    ensureSyncedWorldMatrix(visual.root);
    const baseCenter = visual.rig.getBaseCenter();
    const centerMatrix = baseCenter ? ensureSyncedWorldMatrix(baseCenter) : ensureSyncedWorldMatrix(visual.root);
    for (const rNode of visual.rig.getRNodes()) ensureSyncedWorldMatrix(rNode);
    for (const mNode of visual.rig.getMNodes()) ensureSyncedWorldMatrix(mNode);
    const cx = centerMatrix.m[12];
    const cy = centerMatrix.m[13];
    const cz = centerMatrix.m[14];
    const currentScale = Math.hypot(centerMatrix.m[0], centerMatrix.m[1], centerMatrix.m[2]);
    const scaleRatio = Number.isFinite(currentScale) && currentScale > 1e-6 ? currentScale / visual.envelopeBaseScale : 1;
    const r = visual.envelopeRadius * scaleRatio;
    visual.minimumWorld.set(cx - r, cy - r, cz - r);
    visual.maximumWorld.set(cx + r, cy + r, cz + r);
    visual.previous = distances;
    visual.appliedDistance = vehicle.distanceMeters;
    visual.appliedRoute = null;
    visual.appliedOwnerVersion = ownerVersion;
    visual.appliedLiftPose = { x: pose.centerX, z: pose.centerZ, y: wheelCenterY, ownerVersion };
    visual.dirty = true;
    this.appliedVehicleCount += 1;
    this.controller.markPositionInitialized(vehicle);
    this.errors.delete(vehicle.skidNo);
  }

  private syncTelemetry(): void {
    this.telemetryDirty = false;
    this.telemetrySyncCount += 1;
    if (this.fullTelemetrySyncNeeded) {
      this.fullTelemetrySyncNeeded = false;
      this.dirtyStopperSnapshots.clear();
      this.stopperStates.clear();
      this.stopperReceivedAt.clear();
      this.telemetryQueues.clear();
      for (const snapshot of deviceTelemetryStore.getSnapshotsByDeviceType('stopper_tz')) {
        const state = readPaintingLineStopperState(snapshot);
        if (!state) continue;
        if ((this.stopperReceivedAt.get(state.assetCode) ?? -Infinity) > snapshot.receivedAt) continue;
        this.stopperStates.set(state.assetCode, state);
        this.stopperReceivedAt.set(state.assetCode, snapshot.receivedAt);
        this.telemetryQueues.set(state.assetCode, createStopperSnapshotSignature(snapshot.fields));
      }
      this.receivedStopperCount = this.stopperStates.size;
      this.controller.sync([...this.stopperStates.values()]);
      return;
    }
    if (this.dirtyStopperSnapshots.size === 0) return;
    for (const [assetCode, snapshot] of this.dirtyStopperSnapshots) {
      const state = readPaintingLineStopperState(snapshot);
      if (!state) continue;
      if ((this.stopperReceivedAt.get(assetCode) ?? -Infinity) > snapshot.receivedAt) continue;
      this.stopperStates.set(assetCode, state);
      this.stopperReceivedAt.set(assetCode, snapshot.receivedAt);
      this.telemetryQueues.set(assetCode, createStopperSnapshotSignature(snapshot.fields));
    }
    this.dirtyStopperSnapshots.clear();
    this.receivedStopperCount = this.stopperStates.size;
    this.controller.sync([...this.stopperStates.values()]);
  }

  private updateCargoKeywords(): void {
    this.cargoKeywordsLower = normalizePaintingLineCargoKeywords(this.cargoPaint.meshKeywords);
    this.cargoKeywordsKey = JSON.stringify(this.cargoKeywordsLower);
  }

  private targetKeyFor(target: ModelGeneratorModelTarget): string {
    if (!target?.modelAsset) return `${target?.assetId ?? 'default'}`;
    return [
      target.assetId,
      target.modelAsset.sourcePath,
      target.modelAsset.sourceUrl,
      target.modelAsset.assetRevision ?? '',
    ].join('|');
  }

  private createVehicle(vehicle: PaintingLineTrafficVehicle): void {
    if (!this.factory) {
      this.errors.set(vehicle.skidNo, '当前运行时未接入涂装线小车生成模板。');
      return;
    }
    const target = resolvePaintingLineSkidTypeTarget(vehicle.workpieceType, this.skidTypeRules, this.target);
    if (!target) {
      this.errors.set(vehicle.skidNo, '当前运行时未配置涂装线小车模板。');
      return;
    }
    try {
      while (this.pooledVisuals.length > 0) {
        const pooled = this.pooledVisuals.pop()!;
        if (!pooled.root || pooled.root.isDisposed() || pooled.rig.getStatus().state !== 'ready' || !pooled.handle.rebind) {
          this.batchRenderer.releasePooledKey(pooled.key);
          pooled.rig.dispose();
          pooled.handle.dispose();
          continue;
        }
        const previousKey = pooled.key;
        const metadataPatch = pooled.handle.rebind(vehicle.skidNo);
        this.batchRenderer.rebindRootKey(previousKey, vehicle.skidNo, metadataPatch);
        pooled.key = vehicle.skidNo;
        pooled.previous = undefined;
        pooled.appliedDistance = vehicle.distanceMeters;
        pooled.appliedRoute = null;
        pooled.appliedLiftPose = null;
        pooled.appliedOwnerVersion = -1;
        pooled.dirty = true;
        this.visuals.set(vehicle, pooled);
        this.errors.delete(vehicle.skidNo);
        return;
      }
      this.visuals.set(vehicle, {
        key: vehicle.skidNo,
        handle: this.factory(vehicle.skidNo, target),
        rig: new PaintingLineRig(this.scene),
        root: null,
        dirty: true,
        minimumWorld: Vector3.Zero(),
        maximumWorld: Vector3.Zero(),
        dynamicJoints: undefined,
        previous: undefined,
        appliedDistance: vehicle.distanceMeters,
        appliedRoute: null,
        appliedOwnerVersion: -1,
        envelopeRadius: 2.5,
        envelopeBaseScale: 1,
        targetKey: this.targetKeyFor(target),
        modelAssetKey: target.modelAsset?.sourcePath ?? String(target.assetId ?? ''),
        materialVersion: 0,
        materialOverrides: new Map(),
        appliedCargoKey: '',
        appliedLiftPose: null,
      });
      this.errors.delete(vehicle.skidNo);
    } catch (error) {
      this.errors.set(vehicle.skidNo, error instanceof Error ? error.message : `小车 ${vehicle.skidNo} 创建失败。`);
    }
  }

  private disposeVehicle(vehicle: PaintingLineTrafficVehicle): void {
    const visual = this.visuals.get(vehicle);
    if (!visual) return;
    this.visuals.delete(vehicle);
    this.errors.delete(vehicle.skidNo);
    if (
      visual.handle.rebind
      && visual.root
      && !visual.root.isDisposed()
      && visual.rig.getStatus().state === 'ready'
      && this.pooledVisuals.length < this.maxPooledVehicles
    ) {
      visual.previous = undefined;
      visual.appliedRoute = null;
      visual.appliedOwnerVersion = -1;
      visual.dirty = false;
      this.batchRenderer.setKeyPooled(visual.key, true);
      this.pooledVisuals.push(visual);
      return;
    }
    visual.rig.dispose();
    visual.handle.dispose();
  }

  private applyCargoAppearance(vehicle: PaintingLineTrafficVehicle, visual: VehicleVisual): void {
    if (!visual.root || visual.root.isDisposed()) return;
    const hex = resolvePaintingLineCargoColor(vehicle.paintColorValue, this.cargoPaint);
    const signature = `${hex ?? ''}|${this.cargoKeywordsKey}`;
    if (signature === visual.appliedCargoKey) return;
    visual.appliedCargoKey = signature;
    const overrides = visual.materialOverrides;
    overrides.clear();
    if (hex && this.cargoKeywordsLower.length > 0) {
      const meshes = visual.root.getChildMeshes(false);
      for (let index = 0; index < meshes.length; index += 1) {
        const mesh = meshes[index];
        if (mesh.isDisposed() || mesh.getTotalVertices() <= 0) continue;
        const material = mesh.material;
        if (!material || material instanceof MultiMaterial) continue;
        if (!matchesPaintingLineCargoMesh(mesh.name, material.name, this.cargoKeywordsLower)) continue;
        const tinted = this.getTintedMaterial(material, hex, visual.modelAssetKey);
        if (tinted) overrides.set(mesh, tinted);
      }
    }
    visual.materialVersion += 1;
    visual.dirty = true;
  }

  private getTintedMaterial(baseMaterial: Material, hex: string, modelAssetKey: string): Material | null {
    const texture = (baseMaterial as Material & { albedoTexture?: { url?: string | null; name?: string } | null }).albedoTexture;
    const textureKey = texture ? `${texture.url ?? ''}|${texture.name ?? ''}` : '';
    // 生产生成链按车克隆源材质实例（uniqueId 不同）；按模型资产与材质身份缓存，保证同色货物跨车共享批次。
    const key = `${modelAssetKey}|${baseMaterial.getClassName()}|${baseMaterial.name}|${textureKey}|${hex}`;
    const cached = this.tintedMaterials.get(key);
    if (cached) return cached;
    if (this.tintedMaterials.size >= 512) this.pruneUnusedTintedMaterials();
    const cloned = baseMaterial.clone(`${baseMaterial.name}_paint_${hex}`);
    if (!cloned) return null;
    const color = Color3.FromHexString(hex);
    const colorTarget = cloned as Material & { albedoColor?: Color3; diffuseColor?: Color3 };
    colorTarget.albedoColor?.copyFrom(color);
    colorTarget.diffuseColor?.copyFrom(color);
    this.tintedMaterials.set(key, cloned);
    return cloned;
  }

  private pruneUnusedTintedMaterials(): void {
    const inUse = new Set<Material>();
    for (const visual of this.visuals.values()) {
      for (const material of visual.materialOverrides.values()) inUse.add(material);
    }
    for (const [key, material] of this.tintedMaterials) {
      if (this.tintedMaterials.size < 512) break;
      if (inUse.has(material)) continue;
      material.dispose(false, false);
      this.tintedMaterials.delete(key);
    }
  }

  private prepareVehicle(vehicle: PaintingLineTrafficVehicle, visual: VehicleVisual, ownerVersion: number): void {
    const loadError = visual.handle.getError();
    if (loadError) {
      this.errors.set(vehicle.skidNo, `小车 ${vehicle.skidNo}：${loadError}`);
      return;
    }
    const root = visual.handle.getRoot();
    if (!root || root.isDisposed() || visual.root === root) return;
    const declaration = visual.handle.getRigDeclaration();
    if (!declaration) {
      this.errors.set(vehicle.skidNo, `小车 ${vehicle.skidNo} 缺少 paintingLineRig 装配声明。`);
      return;
    }
    visual.rig.detach();
    visual.root = null;
    visual.dynamicJoints = undefined;
    visual.previous = undefined;
    const transformError = applyPaintingLineOwnerTransform(this.ownerRoot, root);
    if (transformError) {
      this.errors.set(vehicle.skidNo, transformError);
      return;
    }
    const attached = visual.rig.attach(root, declaration);
    const measurements = visual.rig.getMeasurements();
    if (attached.state !== 'ready' || !measurements) {
      this.errors.set(vehicle.skidNo, `小车 ${vehicle.skidNo}：${attached.message}`);
      return;
    }
    const initialBounds = root.getHierarchyBoundingVectors(true);
    const baseCenter = visual.rig.getBaseCenter();
    const baseWorld = baseCenter ? ensureSyncedWorldMatrix(baseCenter) : ensureSyncedWorldMatrix(root);
    const cx = baseWorld.m[12];
    const cy = baseWorld.m[13];
    const cz = baseWorld.m[14];
    const dx = Math.max(Math.abs(initialBounds.min.x - cx), Math.abs(initialBounds.max.x - cx));
    const dy = Math.max(Math.abs(initialBounds.min.y - cy), Math.abs(initialBounds.max.y - cy));
    const dz = Math.max(Math.abs(initialBounds.min.z - cz), Math.abs(initialBounds.max.z - cz));
    const measuredRadius = Math.hypot(dx, dy, dz);
    const fallbackRadius = measurements.baseLengthMeters + Math.max(...measurements.pairLengthsMeters) + 1;
    const baseScale = Math.hypot(baseWorld.m[0], baseWorld.m[1], baseWorld.m[2]);
    visual.envelopeBaseScale = Number.isFinite(baseScale) && baseScale > 1e-6 ? baseScale : 1;
    visual.envelopeRadius = (Number.isFinite(measuredRadius) && measuredRadius > 0.1 ? measuredRadius : fallbackRadius) + 0.25;
    visual.minimumWorld.copyFrom(initialBounds.min);
    visual.maximumWorld.copyFrom(initialBounds.max);
    visual.root = root;
    visual.dynamicJoints = visual.rig.getDynamicJoints();
    visual.appliedDistance = vehicle.distanceMeters;
    visual.appliedRoute = null;
    visual.appliedOwnerVersion = ownerVersion;
    visual.dirty = true;
    this.controller.setVehicleEnvelope(
      measurements.pairLengthsMeters,
      measurements.baseLengthMeters,
      measurements.outerLengthMeters,
    );
  }

  private applyVehicle(vehicle: PaintingLineTrafficVehicle, visual: VehicleVisual, ownerVersion: number): void {
    if (!visual.root || visual.rig.getStatus().state !== 'ready') return;
    visual.appliedLiftPose = null;
    if (vehicle.positionInitialized && visual.appliedRoute === vehicle.route
      && visual.appliedDistance === vehicle.distanceMeters && visual.appliedOwnerVersion === ownerVersion) return;
    if (visual.appliedOwnerVersion !== ownerVersion || !vehicle.positionInitialized) {
      const transformError = applyPaintingLineOwnerTransform(this.ownerRoot, visual.root);
      if (transformError) {
        this.errors.set(vehicle.skidNo, transformError);
        return;
      }
    }
    const result = solvePaintingLineCarrier(
      vehicle.route.track,
      vehicle.distanceMeters,
      visual.rig.getMeasurements()!,
      visual.appliedRoute === vehicle.route ? visual.previous : undefined,
    );
    if (!result.ok) {
      this.controller.setVehicleDistance(vehicle, visual.appliedDistance);
      this.errors.set(vehicle.skidNo, `小车 ${vehicle.skidNo}：${result.reason}`);
      return;
    }
    visual.previous = result.solution.distances;
    visual.appliedDistance = vehicle.distanceMeters;
    visual.appliedRoute = vehicle.route;
    visual.appliedOwnerVersion = ownerVersion;
    const wheelCenterY = (vehicle.route.track.heightMeters ?? 0) + this.wheelCenterOffsetMeters;
    visual.rig.apply(vehicle.route.track, result.solution.distances, wheelCenterY);
    // 仅同步 7 个刚体关节矩阵并以保守包围球更新视锥边界，避免每车每帧全树递归 getHierarchyBoundingVectors(true)。
    ensureSyncedWorldMatrix(visual.root);
    const baseCenter = visual.rig.getBaseCenter();
    const centerMatrix = baseCenter ? ensureSyncedWorldMatrix(baseCenter) : ensureSyncedWorldMatrix(visual.root);
    for (const rNode of visual.rig.getRNodes()) ensureSyncedWorldMatrix(rNode);
    for (const mNode of visual.rig.getMNodes()) ensureSyncedWorldMatrix(mNode);
    const cx = centerMatrix.m[12];
    const cy = centerMatrix.m[13];
    const cz = centerMatrix.m[14];
    const currentScale = Math.hypot(centerMatrix.m[0], centerMatrix.m[1], centerMatrix.m[2]);
    const scaleRatio = Number.isFinite(currentScale) && currentScale > 1e-6
      ? currentScale / visual.envelopeBaseScale
      : 1;
    const r = visual.envelopeRadius * scaleRatio;
    visual.minimumWorld.set(cx - r, cy - r, cz - r);
    visual.maximumWorld.set(cx + r, cy + r, cz + r);
    visual.dirty = true;
    this.appliedVehicleCount += 1;
    this.controller.markPositionInitialized(vehicle);
    this.errors.delete(vehicle.skidNo);
  }
}

function readLiftAuxNumber(fields: DeviceTelemetryFields, key: string): number | null {
  const value = fields[key];
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function createStopperSnapshotSignature(fields: DeviceTelemetryFields): string {
  return JSON.stringify([
    fields.occupiedSkidNos ?? null,
    fields.occupiedSkidWorkpieceTypes ?? null,
    fields.occupiedSkidPaintColors ?? null,
  ]);
}

export function transformPaintingLineTrafficDeclaration(
  declaration: PaintingLineMapDeclaration,
  matrix: import('@babylonjs/core/Maths/math.vector.js').Matrix,
): PaintingLineMapDeclaration {
  if (declaration.version !== 2) return declaration;
  return {
    ...declaration,
    segments: declaration.segments.map(segment => {
      const points = decodePaintingLinePath(segment.geometry.path) ?? [];
      const transformed = points.map(point => {
        const value = Vector3.TransformCoordinates(new Vector3(point.x, point.y, point.z), matrix);
        return { x: value.x, y: value.y, z: value.z };
      });
      return {
        ...segment,
        geometry: { ...segment.geometry, path: encodePaintingLinePath(transformed) },
      };
    }),
  };
}
