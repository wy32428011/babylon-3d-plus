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
import { applyPaintingLineOwnerTransform } from './paintingLineRuntimeTransforms';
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
  appliedOwnerSignature: string;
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
  private readonly errors = new Map<string, string>();
  private readonly telemetryQueues = new Map<string, string>();
  private readonly unsubscribeTelemetry: () => void;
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
    this.ownerRoot.computeWorldMatrix(true);
    const ownerSignature = this.ownerRoot.getWorldMatrix().asArray().join(',');
    for (const [vehicle, visual] of this.visuals) this.prepareVehicle(vehicle, visual, ownerSignature);
    this.controller.tick(deltaSeconds);
    this.appliedVehicleCount = 0;
    for (const [vehicle, visual] of this.visuals) this.applyVehicle(vehicle, visual, ownerSignature);
    this.batchRenderer.sync([...this.visuals.values()]);
    if (this.errors.size > 0) {
      return { state: 'error', message: [...this.errors.values()][0] };
    }
    if (this.receivedStopperCount === 0) {
      return { state: 'waiting', message: '等待 stopper_tz 停止器 MQTT 数据。' };
    }
    const moving = this.controller.getVehicles().filter(vehicle => vehicle.state === 'moving').length;
    return {
      state: 'ready',
      message: `停止器 MQTT：${this.controller.getVehicles().length} 辆小车，${moving} 辆行驶中，最小中心间距 ${this.controller.getSpacingMeters().toFixed(2)} m。`,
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
        previous: undefined,
        appliedDistance: vehicle.distanceMeters,
        appliedRoute: null,
        appliedOwnerSignature: '',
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

  private prepareVehicle(vehicle: PaintingLineTrafficVehicle, visual: VehicleVisual, ownerSignature: string): void {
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
    visual.root = root;
    visual.appliedDistance = vehicle.distanceMeters;
    visual.appliedRoute = null;
    visual.appliedOwnerSignature = ownerSignature;
    visual.dirty = true;
    this.controller.setVehicleEnvelope(measurements.pairLengthsMeters, measurements.baseLengthMeters);
  }

  private applyVehicle(vehicle: PaintingLineTrafficVehicle, visual: VehicleVisual, ownerSignature: string): void {
    if (!visual.root || visual.rig.getStatus().state !== 'ready') return;
    if (vehicle.positionInitialized && visual.appliedRoute === vehicle.route
      && visual.appliedDistance === vehicle.distanceMeters && visual.appliedOwnerSignature === ownerSignature) return;
    const transformError = applyPaintingLineOwnerTransform(this.ownerRoot, visual.root);
    if (transformError) {
      this.errors.set(vehicle.skidNo, transformError);
      return;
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
    visual.appliedOwnerSignature = ownerSignature;
    visual.rig.apply(vehicle.route.track, result.solution.distances, vehicle.route.track.heightMeters ?? 0);
    const bounds = visual.root.getHierarchyBoundingVectors(true);
    visual.minimumWorld.copyFrom(bounds.min);
    visual.maximumWorld.copyFrom(bounds.max);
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
