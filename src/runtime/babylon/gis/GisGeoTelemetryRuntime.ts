/**
 * 室外 GPS / 北斗实时遥测驱动、轨迹尾迹与电子围栏告警运行时（按需动态 import() 懒加载）。
 *
 * 职责边界：
 * - 仅处理配置了 `coordinateMode: 'geo-wgs84' | 'geo-gcj02'` 且当前场景 `gis.enabled === true` 的静态与动态设备模型；
 * - 严格等待 `model.assetHandle && model.stackerTelemetryReady` 就绪后才写入位姿，避免污染预览基线；
 * - 完整支持嵌套父节点世界矩阵换算（位置与车头航向自动扣除父级变换）；
 * - 遥测缺失 `heading` 时按相邻采样点位移自动推算平滑车头朝向（带最小移动阈值防静止乱转）；
 * - 可选渲染轻量级 `LinesMesh` 轨迹尾迹（不参与拾取、有限点数、随时关闭/销毁均立即释放）；
 * - 完整打通电子围栏告警闭环：下线/销毁/禁用自动清理状态，越界时联动 3D 红色呼吸高亮与外部回调。
 */

import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { SceneGisConfig } from '../../../../electron/shared/sceneGisContract.ts';
import type { SceneDocument } from '../../../editor/model/SceneDocument';
import {
  isAgvTelemetryDeviceType,
  type TelemetryBindingComponent,
} from '../../../editor/model/telemetryBinding.ts';
import {
  DEFAULT_TELEMETRY_SOURCE_ID,
  deviceTelemetryStore,
  type DeviceTelemetrySnapshot,
} from '../../mqtt/deviceTelemetry.ts';
import { AlarmColorOverrides } from '../AlarmManagerRuntime.ts';
import type { ModelRuntimeEntry } from '../scene-runtime/sceneRuntimeTypes.ts';
import {
  DEFAULT_GEO_HEADING_MIN_MOVE_METERS,
  computeSceneHeadingRadiansFromDisplacement,
  extractGeoTelemetrySample,
  geoHeadingDegreesToModelYawRadians,
  isGeoTelemetryCoordinateMode,
  projectGeoTelemetrySampleToLocal,
  resolveShortestYawRadians,
  sceneHeadingRadiansToModelYaw,
  smoothYawRadians,
  type GeoModelForwardAxis,
} from './gisGeoTelemetryDrive.ts';
import {
  GisGeofenceTracker,
  collectLightWallFenceGeofences,
  gisGeofenceAlarmStore,
  type GeofenceAlarmStatusSnapshot,
  type GeofenceEvaluationResult,
  type GeofencePolygon,
  type GeofenceTransitionEvent,
} from './gisGeofenceEvaluator.ts';

export { gisGeofenceAlarmStore };

export type GeoTelemetryModelView = {
  readonly entityId: string;
  readonly model: ModelRuntimeEntry;
};

export type GisGeoTelemetryHost = {
  getSceneGisConfig(): SceneGisConfig | null;
  getDocument(): SceneDocument | null;
  getGeoJsonGeofencePolygons(): readonly GeofencePolygon[];
  collectModels(): Iterable<GeoTelemetryModelView>;
  pushLog(message: string): void;
  onGeofenceEvent?(event: GeofenceTransitionEvent, result: GeofenceEvaluationResult): void;
};

export type GisGeoTelemetryFrameOptions = {
  readonly replayReadOnly?: boolean;
};

type GeoTrackState = {
  readonly points: Vector3[];
  mesh: LinesMesh | null;
  dirty: boolean;
};

type GeoModelMotionState = {
  entityId: string;
  lastSnapshot: DeviceTelemetrySnapshot;
  lastSampleTimeMs: number;
  startWorldPosition: Vector3;
  targetWorldPosition: Vector3;
  currentWorldPosition: Vector3;
  lastHeadingAnchorPosition: Vector3;
  startWorldYaw: number;
  targetWorldYaw: number | null;
  currentWorldYaw: number;
  elapsedSeconds: number;
  durationSeconds: number;
  track: GeoTrackState | null;
};

const GEO_DEFAULT_SEGMENT_SECONDS = 0.5;
const GEO_MIN_SEGMENT_SECONDS = 1 / 60;
const GEO_MAX_SEGMENT_SECONDS = 5.0;
const GEO_TRACK_MAX_POINTS = 120;
const GEO_TRACK_MIN_APPEND_METERS = 0.25;
const GEO_TRACK_ELEVATION_LIFT_METERS = 0.18;
const GEO_HEADING_SMOOTH_ALPHA = 0.65;
const GEOFENCE_BREACH_HIGHLIGHT_COLOR = '#ef4444';
const GEOFENCE_BREATHING_PERIOD_MS = 1600;
const GEOFENCE_MIN_EMISSIVE_STRENGTH = 0.35;

function readSnapshotTimestampMs(snapshot: DeviceTelemetrySnapshot): number {
  return snapshot.sourceTimestamp !== null && Number.isFinite(snapshot.sourceTimestamp)
    ? snapshot.sourceTimestamp
    : snapshot.receivedAt;
}

/** 解析模型车头朝向轴：实例覆盖 > 模型包声明 > AGV 默认 '+X' / 其他模型默认 '+Z'。 */
export function resolveGeoModelForwardAxis(
  model: Pick<ModelRuntimeEntry, 'resolvedModelAsset' | 'entitySnapshot'>,
  binding: Pick<TelemetryBindingComponent, 'modelForwardAxis' | 'deviceType'>,
): GeoModelForwardAxis {
  const configured = binding.modelForwardAxis
    ?? model.resolvedModelAsset?.dataDrivenConfig?.device.modelForwardAxis
    ?? model.entitySnapshot?.components.modelAsset?.dataDrivenConfig?.device.modelForwardAxis;
  if (configured) return configured;
  return isAgvTelemetryDeviceType(binding.deviceType) ? 'x' : 'z';
}

function resolveSegmentDuration(
  binding: TelemetryBindingComponent,
  previousTimeMs: number,
  nextTimeMs: number,
): number {
  const sampleDeltaSeconds = (nextTimeMs - previousTimeMs) / 1000;
  if (Number.isFinite(sampleDeltaSeconds) && sampleDeltaSeconds > 0 && sampleDeltaSeconds <= GEO_MAX_SEGMENT_SECONDS) {
    return Math.max(GEO_MIN_SEGMENT_SECONDS, sampleDeltaSeconds);
  }
  const expectedSeconds = binding.expectedIntervalMs > 0 ? binding.expectedIntervalMs / 1000 : GEO_DEFAULT_SEGMENT_SECONDS;
  return Math.max(GEO_MIN_SEGMENT_SECONDS, Math.min(GEO_MAX_SEGMENT_SECONDS, expectedSeconds));
}

function resolveSnapshotForBinding(
  model: ModelRuntimeEntry,
  binding: TelemetryBindingComponent,
): DeviceTelemetrySnapshot | null {
  const sourceId = binding.sourceId.trim() || DEFAULT_TELEMETRY_SOURCE_ID;
  const assetCode = (binding.assetCode ?? model.assetCode).trim();
  if (!assetCode) return null;
  const deviceType = binding.deviceType.trim().toLowerCase();
  if (deviceType) {
    const exact = deviceTelemetryStore.getSnapshot(assetCode, deviceType, sourceId);
    if (exact) return exact;
  }
  return deviceTelemetryStore.getSnapshot(assetCode, undefined, sourceId);
}

function getTransformNodeWorldPosition(node: TransformNode): Vector3 {
  if (!node.parent) return node.position.clone();
  node.computeWorldMatrix(true);
  return node.getAbsolutePosition().clone();
}

function getParentWorldYawRadians(parent: TransformNode): number {
  const world = parent.computeWorldMatrix(true);
  const rotation = new Quaternion();
  if (world.decompose(undefined, rotation)) {
    return rotation.toEulerAngles().y;
  }
  return 0;
}

/** 将世界米制位置与世界航向写入节点局部变换（无父节点零开销直写，嵌套父节点自动逆变换）。 */
function applyWorldPoseToModelRoot(
  root: TransformNode,
  worldPosition: Vector3,
  worldYawRadians: number | null,
): void {
  const parent = root.parent as TransformNode | null;
  if (!parent) {
    root.position.copyFrom(worldPosition);
    if (worldYawRadians !== null) {
      root.rotationQuaternion = null;
      root.rotation.y = worldYawRadians;
    }
    return;
  }
  const parentWorld = parent.computeWorldMatrix(true);
  const invParentWorld = new Matrix();
  if (parentWorld.invertToRef(invParentWorld)) {
    Vector3.TransformCoordinatesToRef(worldPosition, invParentWorld, root.position);
  } else {
    root.position.copyFrom(worldPosition);
  }
  if (worldYawRadians !== null) {
    const parentYaw = getParentWorldYawRadians(parent);
    root.rotationQuaternion = null;
    root.rotation.y = worldYawRadians - parentYaw;
  }
}

function readModelWorldYawRadians(root: TransformNode): number {
  const parent = root.parent as TransformNode | null;
  const localYaw = root.rotationQuaternion ? root.rotationQuaternion.toEulerAngles().y : root.rotation.y;
  if (!parent) return localYaw;
  return localYaw + getParentWorldYawRadians(parent);
}

/** 室外 GPS / 北斗遥测驱动运行时。 */
export class GisGeoTelemetryRuntime {
  private readonly states = new Map<ModelRuntimeEntry, GeoModelMotionState>();
  private readonly geofenceTracker = new GisGeofenceTracker();
  private readonly activeEntityKeys = new Set<string>();
  private readonly warnedNoGisAnchor = new Set<string>();
  private readonly breachColorOverrides = new AlarmColorOverrides();
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly host: GisGeoTelemetryHost,
  ) {}

  /** 每帧同步全部启用 GPS 坐标模式的模型位姿、轨迹尾迹与电子围栏状态。 */
  applyFrame(deltaSeconds: number, nowMs = Date.now(), options: GisGeoTelemetryFrameOptions = {}): void {
    if (this.disposed) return;

    const gisConfig = this.host.getSceneGisConfig();
    const currentModels = new Set<ModelRuntimeEntry>();
    const seenGeofenceEntityKeys = new Set<string>();
    const breachedModels: ModelRuntimeEntry[] = [];
    let cachedFences: GeofencePolygon[] | null = null;

    const getAllFences = (): GeofencePolygon[] => {
      if (cachedFences) return cachedFences;
      const doc = this.host.getDocument();
      const lightWalls = doc ? collectLightWallFenceGeofences(doc) : [];
      const geoJsonFences = this.host.getGeoJsonGeofencePolygons();
      cachedFences = [...geoJsonFences, ...lightWalls];
      return cachedFences;
    };

    for (const { entityId, model } of this.host.collectModels()) {
      const binding = model.telemetryBinding;
      if (!binding || binding.enabled === false) continue;
      if (!isGeoTelemetryCoordinateMode(binding.coordinateMode)) continue;
      if (model.root.isDisposed()) continue;

      currentModels.add(model);

      // 静态模型/动态实例在资产与脚本未就绪前绝不改写位姿，防止污染预览编辑基线
      if (!model.assetHandle || !model.stackerTelemetryReady) {
        continue;
      }

      if (!gisConfig?.enabled) {
        if (!this.warnedNoGisAnchor.has(entityId)) {
          this.warnedNoGisAnchor.add(entityId);
          this.host.pushLog(`GPS 遥测设备「${binding.assetCode ?? model.assetCode}」跳过投影：当前场景未启用 GIS 地理锚点。`);
        }
        continue;
      }

      const existingState = this.states.get(model);
      if (existingState && !binding.geoTrackEnabled && existingState.track) {
        this.disposeTrackState(existingState.track);
        existingState.track = null;
      }

      const snapshot = resolveSnapshotForBinding(model, binding);
      if (!snapshot || snapshot.faulted) {
        if (binding.geoGeofenceAlarmEnabled && existingState) {
          seenGeofenceEntityKeys.add(entityId);
          if (this.geofenceTracker.getDeviceStatus(entityId)?.breached) {
            breachedModels.push(model);
          }
        }
        continue;
      }
      if (nowMs - snapshot.receivedAt > binding.staleAfterMs) {
        this.advancePendingInterpolation(model, deltaSeconds);
        if (binding.geoGeofenceAlarmEnabled) {
          seenGeofenceEntityKeys.add(entityId);
          if (this.geofenceTracker.getDeviceStatus(entityId)?.breached) {
            breachedModels.push(model);
          }
        }
        continue;
      }

      const sample = extractGeoTelemetrySample(snapshot.fields, binding.coordinateMode, binding.geoFields);
      if (!sample) continue;

      const forwardAxis = resolveGeoModelForwardAxis(model, binding);
      const currentWorldPos = existingState
        ? existingState.currentWorldPosition
        : getTransformNodeWorldPosition(model.root);
      const localPoint = projectGeoTelemetrySampleToLocal(
        gisConfig.anchor,
        sample,
        currentWorldPos.y,
      );
      const targetWorldPos = new Vector3(localPoint.x, localPoint.y, localPoint.z);

      let state = existingState;
      if (!state) {
        const currentWorldYaw = readModelWorldYawRadians(model.root);
        const initialYaw = sample.headingDegrees !== null
          ? geoHeadingDegreesToModelYawRadians(sample.headingDegrees, gisConfig.anchor.northYawDegrees, forwardAxis)
          : null;
        applyWorldPoseToModelRoot(model.root, targetWorldPos, initialYaw);
        const track = binding.geoTrackEnabled ? this.createTrackState(targetWorldPos) : null;
        state = {
          entityId,
          lastSnapshot: snapshot,
          lastSampleTimeMs: readSnapshotTimestampMs(snapshot),
          startWorldPosition: targetWorldPos.clone(),
          targetWorldPosition: targetWorldPos.clone(),
          currentWorldPosition: targetWorldPos.clone(),
          lastHeadingAnchorPosition: targetWorldPos.clone(),
          startWorldYaw: initialYaw ?? currentWorldYaw,
          targetWorldYaw: initialYaw,
          currentWorldYaw: initialYaw ?? currentWorldYaw,
          elapsedSeconds: GEO_DEFAULT_SEGMENT_SECONDS,
          durationSeconds: GEO_DEFAULT_SEGMENT_SECONDS,
          track,
        };
        this.states.set(model, state);
      } else {
        state.entityId = entityId;
        if (state.lastSnapshot !== snapshot) {
          const sampleTimeMs = readSnapshotTimestampMs(snapshot);
          let nextYaw: number | null = state.targetWorldYaw;
          if (sample.headingDegrees !== null) {
            const explicitYaw = geoHeadingDegreesToModelYawRadians(
              sample.headingDegrees,
              gisConfig.anchor.northYawDegrees,
              forwardAxis,
            );
            nextYaw = resolveShortestYawRadians(explicitYaw, state.targetWorldYaw ?? state.currentWorldYaw);
            state.lastHeadingAnchorPosition.copyFrom(targetWorldPos);
          } else {
            const computedHeadingRad = computeSceneHeadingRadiansFromDisplacement(
              state.lastHeadingAnchorPosition,
              targetWorldPos,
              DEFAULT_GEO_HEADING_MIN_MOVE_METERS,
            );
            if (computedHeadingRad !== null) {
              const rawYaw = sceneHeadingRadiansToModelYaw(computedHeadingRad, forwardAxis);
              const referenceYaw = state.targetWorldYaw ?? state.currentWorldYaw;
              nextYaw = smoothYawRadians(referenceYaw, rawYaw, GEO_HEADING_SMOOTH_ALPHA);
              state.lastHeadingAnchorPosition.copyFrom(targetWorldPos);
            }
          }

          const positionChanged = Vector3.DistanceSquared(targetWorldPos, state.targetWorldPosition) > 1e-10;
          if (positionChanged || nextYaw !== state.targetWorldYaw) {
            state.startWorldPosition.copyFrom(state.currentWorldPosition);
            state.targetWorldPosition.copyFrom(targetWorldPos);
            state.startWorldYaw = state.currentWorldYaw;
            state.targetWorldYaw = nextYaw;
            state.elapsedSeconds = 0;
            state.durationSeconds = resolveSegmentDuration(binding, state.lastSampleTimeMs, sampleTimeMs);
          }
          state.lastSampleTimeMs = sampleTimeMs;
          state.lastSnapshot = snapshot;

          if (binding.geoTrackEnabled) {
            if (!state.track) state.track = this.createTrackState(targetWorldPos);
            else this.appendTrackPoint(state.track, targetWorldPos);
          }
        }
      }

      if (!binding.geoTrackEnabled && state.track) {
        this.disposeTrackState(state.track);
        state.track = null;
      }

      this.advancePendingInterpolation(model, deltaSeconds);

      if (state.track?.dirty) {
        this.rebuildTrackMesh(entityId, state.track);
      }

      if (binding.geoGeofenceAlarmEnabled) {
        seenGeofenceEntityKeys.add(entityId);
        const fences = getAllFences();
        const assetCode = (binding.assetCode ?? model.assetCode).trim() || entityId;
        const evalResult = this.geofenceTracker.evaluate(
          entityId,
          assetCode,
          { x: state.currentWorldPosition.x, z: state.currentWorldPosition.z },
          fences,
          nowMs,
        );
        this.activeEntityKeys.add(entityId);
        gisGeofenceAlarmStore.update(evalResult);
        if (evalResult.breached) {
          breachedModels.push(model);
        }

        for (const transition of evalResult.transitions) {
          if (!options.replayReadOnly) {
            const verb = transition.kind === 'enter'
              ? '进入'
              : transition.initialBreach
                ? '上线即越界（位于外部）'
                : '越界离开';
            this.host.pushLog(
              `[电子围栏] 设备「${transition.assetCode}」${verb}围栏「${transition.fenceName}」`
              + `（X=${transition.position.x.toFixed(1)}m, Z=${transition.position.z.toFixed(1)}m）`,
            );
          }
          this.host.onGeofenceEvent?.(transition, evalResult);
        }
      } else if (this.activeEntityKeys.delete(entityId)) {
        this.geofenceTracker.clearDevice(entityId);
        gisGeofenceAlarmStore.delete(entityId);
      }
    }

    // 清理已下线/已销毁/已禁用 GPS 设备的运动状态、轨迹网格与电子围栏告警记录
    for (const [model, state] of [...this.states.entries()]) {
      if (!currentModels.has(model) || model.root.isDisposed()) {
        if (state.track) this.disposeTrackState(state.track);
        this.states.delete(model);
        if (this.activeEntityKeys.delete(state.entityId)) {
          this.geofenceTracker.clearDevice(state.entityId);
          gisGeofenceAlarmStore.delete(state.entityId);
        }
      }
    }
    for (const entityKey of [...this.activeEntityKeys]) {
      if (!seenGeofenceEntityKeys.has(entityKey)) {
        this.activeEntityKeys.delete(entityKey);
        this.geofenceTracker.clearDevice(entityKey);
        gisGeofenceAlarmStore.delete(entityKey);
      }
    }

    this.syncBreachHighlights(breachedModels, nowMs);
  }

  /** 查询设备当前电子围栏状态。 */
  getGeofenceStatus(entityId: string): GeofenceAlarmStatusSnapshot | null {
    return this.geofenceTracker.getDeviceStatus(entityId);
  }

  /** 清空全部运动插值状态、轨迹网格、3D 越界高亮与围栏告警状态（预览结束 / 历史回放 Seek 前复位）。 */
  reset(): void {
    for (const state of this.states.values()) {
      if (state.track) this.disposeTrackState(state.track);
    }
    this.states.clear();
    this.geofenceTracker.reset();
    this.activeEntityKeys.clear();
    this.warnedNoGisAnchor.clear();
    this.breachColorOverrides.clear();
    gisGeofenceAlarmStore.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reset();
  }

  private syncBreachHighlights(breachedModels: readonly ModelRuntimeEntry[], nowMs: number): void {
    if (breachedModels.length === 0) {
      this.breachColorOverrides.clear();
      return;
    }
    const desired = new Map<AbstractMesh, string>();
    const active = new Set<AbstractMesh>();
    for (const model of breachedModels) {
      if (model.root.isDisposed()) continue;
      for (const mesh of model.meshes) {
        if (!mesh || mesh.isDisposed()) continue;
        desired.set(mesh, GEOFENCE_BREACH_HIGHLIGHT_COLOR);
        active.add(mesh);
      }
    }
    if (desired.size === 0) {
      this.breachColorOverrides.clear();
      return;
    }
    const phase = Number.isFinite(nowMs)
      ? (nowMs % GEOFENCE_BREATHING_PERIOD_MS) / GEOFENCE_BREATHING_PERIOD_MS
      : 0;
    const strength = GEOFENCE_MIN_EMISSIVE_STRENGTH
      + (1 - GEOFENCE_MIN_EMISSIVE_STRENGTH) * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2));
    this.breachColorOverrides.apply(desired, active, strength);
  }

  private advancePendingInterpolation(model: ModelRuntimeEntry, deltaSeconds: number): void {
    const state = this.states.get(model);
    if (!state || state.elapsedSeconds >= state.durationSeconds) return;
    state.elapsedSeconds = Math.min(
      state.durationSeconds,
      state.elapsedSeconds + Math.max(0, deltaSeconds),
    );
    const progress = state.durationSeconds > 0 ? state.elapsedSeconds / state.durationSeconds : 1;
    Vector3.LerpToRef(
      state.startWorldPosition,
      state.targetWorldPosition,
      progress,
      state.currentWorldPosition,
    );
    let nextWorldYaw: number | null = null;
    if (state.targetWorldYaw !== null) {
      state.currentWorldYaw = state.startWorldYaw + (state.targetWorldYaw - state.startWorldYaw) * progress;
      nextWorldYaw = state.currentWorldYaw;
    }
    applyWorldPoseToModelRoot(model.root, state.currentWorldPosition, nextWorldYaw);
  }

  private createTrackState(initialPosition: Vector3): GeoTrackState {
    return {
      points: [new Vector3(initialPosition.x, initialPosition.y + GEO_TRACK_ELEVATION_LIFT_METERS, initialPosition.z)],
      mesh: null,
      dirty: false,
    };
  }

  private appendTrackPoint(track: GeoTrackState, nextPos: Vector3): void {
    const lifted = new Vector3(nextPos.x, nextPos.y + GEO_TRACK_ELEVATION_LIFT_METERS, nextPos.z);
    const last = track.points[track.points.length - 1];
    if (last && Vector3.Distance(last, lifted) < GEO_TRACK_MIN_APPEND_METERS) return;
    track.points.push(lifted);
    if (track.points.length > GEO_TRACK_MAX_POINTS) {
      track.points.splice(0, track.points.length - GEO_TRACK_MAX_POINTS);
    }
    track.dirty = true;
  }

  private rebuildTrackMesh(entityId: string, track: GeoTrackState): void {
    track.dirty = false;
    if (track.points.length < 2) return;
    if (track.mesh && !track.mesh.isDisposed()) {
      track.mesh.dispose(false, true);
    }
    const mesh = MeshBuilder.CreateLines(
      `__gis_geo_track_${entityId}`,
      { points: track.points },
      this.scene,
    );
    mesh.color = new Color3(0.16, 0.85, 0.98);
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.doNotSerialize = true;
    mesh.metadata = { editorOverlay: true, gisGeoTrack: true };
    track.mesh = mesh;
  }

  private disposeTrackState(track: GeoTrackState): void {
    if (track.mesh && !track.mesh.isDisposed()) {
      track.mesh.dispose(false, true);
    }
    track.mesh = null;
    track.points.length = 0;
  }
}
