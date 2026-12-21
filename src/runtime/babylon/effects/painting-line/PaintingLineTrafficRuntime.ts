import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { PaintingLineGeneratorConfig } from '../../../../editor/model/paintingLineGenerator';
import type { ModelGeneratorModelTarget } from '../../../../editor/model/components';
import type { PaintingLineRigDeclaration } from '../../../../editor/model/paintingLineRig';
import {
  decodePaintingLinePath,
  encodePaintingLinePath,
  type PaintingLineMapDeclaration,
} from '../../../../../electron/shared/paintingLineMapContract';
import { deviceTelemetryStore } from '../../../mqtt/deviceTelemetry';
import type { CarrierDistances } from './paintingLineKinematics';
import { solvePaintingLineCarrier } from './paintingLineKinematics';
import { PaintingLineRig } from './PaintingLineRig';
import { PaintingLineCarrierBatchRenderer, type PaintingLineCarrierBatchEntry } from './PaintingLineCarrierBatchRenderer';
import {
  applyPaintingLineOwnerTransform,
  copyMatrixValues,
  ensureSyncedWorldMatrix,
  matrixValuesEqual,
} from './paintingLineRuntimeTransforms';
import {
  PaintingLineStopperTrafficController,
  PaintingLineTrafficGraph,
  readPaintingLineStopperState,
  type PaintingLineStopperState,
  type PaintingLineTrafficVehicle,
} from './paintingLineStopperTraffic';

export type PaintingLineCarrierModelHandle = {
  getRoot(): TransformNode | null;
  getRigDeclaration(): PaintingLineRigDeclaration | null;
  getError(): string | null;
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
};

export type PaintingLineTrafficRuntimeStatus = {
  state: 'waiting' | 'ready' | 'error';
  message: string;
};

export class PaintingLineTrafficRuntime {
  private static readonly sceneRuntimes = new WeakMap<Scene, Set<PaintingLineTrafficRuntime>>();

  private readonly controller: PaintingLineStopperTrafficController;
  private readonly batchRenderer: PaintingLineCarrierBatchRenderer;
  private readonly visuals = new Map<PaintingLineTrafficVehicle, VehicleVisual>();
  private readonly visualList: VehicleVisual[] = [];
  private readonly errors = new Map<string, string>();
  private readonly telemetryQueues = new Map<string, string>();
  private readonly unsubscribeTelemetry: () => void;
  private readonly lastOwnerWorldValues = new Float32Array(16);
  private hasOwnerWorldCache = false;
  private ownerTransformVersion = 0;
  private telemetryDirty = true;
  private telemetrySyncDeadline = 0;
  private appliedVehicleCount = 0;
  private telemetrySyncCount = 0;
  private receivedStopperCount = 0;

  constructor(
    private readonly scene: Scene,
    private readonly ownerRoot: TransformNode,
    declaration: PaintingLineMapDeclaration,
    private readonly factory: PaintingLineCarrierModelFactory | null,
    drive: PaintingLineGeneratorConfig['drive'],
    private readonly target: ModelGeneratorModelTarget,
  ) {
    this.batchRenderer = new PaintingLineCarrierBatchRenderer(scene);
    this.controller = new PaintingLineStopperTrafficController(
      new PaintingLineTrafficGraph(declaration),
      {
        createVehicle: vehicle => this.createVehicle(vehicle),
        disposeVehicle: vehicle => this.disposeVehicle(vehicle),
        isVehicleKnown: skidNo => this.isVehicleKnownInScene(skidNo),
      },
      { speedMetersPerSecond: drive.speedMetersPerSecond, gapMeters: drive.vehicleGapMeters },
    );
    const runtimes = PaintingLineTrafficRuntime.sceneRuntimes.get(scene) ?? new Set<PaintingLineTrafficRuntime>();
    runtimes.add(this);
    PaintingLineTrafficRuntime.sceneRuntimes.set(scene, runtimes);
    this.unsubscribeTelemetry = deviceTelemetryStore.subscribe(snapshot => {
      if (!snapshot) {
        this.telemetryDirty = true;
        this.telemetrySyncDeadline = 0;
        return;
      }
      if (snapshot.deviceType !== 'stopper_tz') return;
      const signature = JSON.stringify(snapshot.fields.occupiedSkidNos);
      if (this.telemetryQueues.get(snapshot.assetCode) === signature) return;
      this.telemetryDirty = true;
      this.telemetrySyncDeadline = 0;
    });
  }

  update(drive: PaintingLineGeneratorConfig['drive']): void {
    this.controller.updateOptions({
      speedMetersPerSecond: drive.speedMetersPerSecond,
      gapMeters: drive.vehicleGapMeters,
    });
  }

  tick(deltaSeconds: number): PaintingLineTrafficRuntimeStatus {
    const now = performance.now();
    if (this.telemetryDirty && now >= this.telemetrySyncDeadline) this.syncTelemetry(now);
    const ownerWorld = ensureSyncedWorldMatrix(this.ownerRoot);
    if (!this.hasOwnerWorldCache || !matrixValuesEqual(ownerWorld.m, this.lastOwnerWorldValues)) {
      copyMatrixValues(ownerWorld.m, this.lastOwnerWorldValues);
      this.hasOwnerWorldCache = true;
      this.ownerTransformVersion += 1;
    }
    const ownerVersion = this.ownerTransformVersion;
    for (const [vehicle, visual] of this.visuals) this.prepareVehicle(vehicle, visual, ownerVersion);
    this.controller.tick(deltaSeconds);
    this.appliedVehicleCount = 0;
    const visualList = this.visualList;
    visualList.length = 0;
    for (const [vehicle, visual] of this.visuals) {
      this.applyVehicle(vehicle, visual, ownerVersion);
      visualList.push(visual);
    }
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
    return {
      state: 'ready',
      message: `停止器 MQTT：${vehicles.length} 辆小车，${moving} 辆行驶中，最小中心间距 ${this.controller.getSpacingMeters().toFixed(2)} m。`,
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

  dispose(): void {
    this.unsubscribeTelemetry();
    this.batchRenderer.dispose();
    this.controller.dispose();
    this.visuals.clear();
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

  private syncTelemetry(now: number): void {
    this.telemetryDirty = false;
    this.telemetrySyncCount += 1;
    this.telemetrySyncDeadline = now + 50;
    const latest = new Map<string, ReturnType<typeof readPaintingLineStopperState>>();
    const receivedAt = new Map<string, number>();
    for (const snapshot of deviceTelemetryStore.getSnapshotsByDeviceType('stopper_tz')) {
      const state = readPaintingLineStopperState(snapshot);
      if (!state) continue;
      if ((receivedAt.get(state.assetCode) ?? -Infinity) > snapshot.receivedAt) continue;
      latest.set(state.assetCode, state);
      receivedAt.set(state.assetCode, snapshot.receivedAt);
    }
    const states = [...latest.values()].filter((state): state is PaintingLineStopperState => state !== null);
    this.telemetryQueues.clear();
    for (const state of states) this.telemetryQueues.set(state.assetCode, JSON.stringify(state.occupiedSkidNos));
    this.receivedStopperCount = states.length;
    this.controller.sync(states);
  }

  private createVehicle(vehicle: PaintingLineTrafficVehicle): void {
    if (!this.factory) {
      this.errors.set(vehicle.skidNo, '当前运行时未接入涂装线小车生成模板。');
      return;
    }
    try {
      this.visuals.set(vehicle, {
        key: vehicle.skidNo,
        handle: this.factory(vehicle.skidNo, this.target),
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
      });
      this.errors.delete(vehicle.skidNo);
    } catch (error) {
      this.errors.set(vehicle.skidNo, error instanceof Error ? error.message : `小车 ${vehicle.skidNo} 创建失败。`);
    }
  }

  private disposeVehicle(vehicle: PaintingLineTrafficVehicle): void {
    const visual = this.visuals.get(vehicle);
    if (!visual) return;
    visual.rig.dispose();
    visual.handle.dispose();
    this.visuals.delete(vehicle);
    this.errors.delete(vehicle.skidNo);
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
    this.controller.setVehicleEnvelope(measurements.pairLengthsMeters, measurements.baseLengthMeters);
  }

  private applyVehicle(vehicle: PaintingLineTrafficVehicle, visual: VehicleVisual, ownerVersion: number): void {
    if (!visual.root || visual.rig.getStatus().state !== 'ready') return;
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
    visual.rig.apply(vehicle.route.track, result.solution.distances, vehicle.route.track.heightMeters ?? 0);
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
