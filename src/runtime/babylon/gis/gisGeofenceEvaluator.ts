/**
 * GIS 电子围栏纯函数判定引擎（零 Babylon 依赖，跨运行时与单元测试直接复用）。
 *
 * 支持：
 * - 带内洞任意简单多边形（含凹多边形）的 2D 射线法点包含判定与边上容差判定；
 * - 对接场景 GeoJSON 矢量面要素或 LightWallFence 光墙围栏实体的世界 XZ 轮廓；
 * - 按设备追踪进入（enter）/ 越界离开（exit）边沿事件，供告警状态与外部回调联动。
 */

import type { Entity } from '../../../editor/model/Entity';

export type GeofencePoint2D = {
  readonly x: number;
  readonly z: number;
};

export type GeofenceSourceKind = 'geojson' | 'light-wall-fence';

export type GeofencePolygon = {
  readonly id: string;
  readonly name: string;
  readonly source: GeofenceSourceKind;
  readonly outer: readonly GeofencePoint2D[];
  readonly holes?: readonly (readonly GeofencePoint2D[])[];
};

export type GeofenceTransitionKind = 'enter' | 'exit';

export type GeofenceTransitionEvent = {
  readonly deviceKey: string;
  readonly assetCode: string;
  readonly fenceId: string;
  readonly fenceName: string;
  readonly fenceSource: GeofenceSourceKind;
  readonly kind: GeofenceTransitionKind;
  /** 首次上线即位于全部围栏外触发的初始越界告警标记。 */
  readonly initialBreach?: boolean;
  readonly position: GeofencePoint2D;
  readonly timestampMs: number;
};

export type GeofenceEvaluationResult = {
  readonly deviceKey: string;
  readonly assetCode: string;
  readonly insideFenceIds: readonly string[];
  readonly insideFenceNames: readonly string[];
  readonly insideAny: boolean;
  /** 场景存在可用围栏且设备当前位于全部围栏之外时标记越界。 */
  readonly breached: boolean;
  readonly transitions: readonly GeofenceTransitionEvent[];
  readonly evaluatedAtMs: number;
};

export type GeofenceAlarmStatusSnapshot = {
  readonly deviceKey: string;
  readonly assetCode: string;
  readonly breached: boolean;
  readonly insideFenceIds: readonly string[];
  readonly insideFenceNames: readonly string[];
  readonly lastEvent: GeofenceTransitionEvent | null;
  readonly updatedAtMs: number;
};

const EDGE_EPSILON = 1e-6;

function isPointOnSegment2D(
  p: GeofencePoint2D,
  a: GeofencePoint2D,
  b: GeofencePoint2D,
  eps = EDGE_EPSILON,
): boolean {
  const cross = (p.z - a.z) * (b.x - a.x) - (p.x - a.x) * (b.z - a.z);
  const segLen = Math.hypot(b.x - a.x, b.z - a.z);
  if (segLen <= eps) return Math.hypot(p.x - a.x, p.z - a.z) <= eps;
  if (Math.abs(cross) > eps * segLen) return false;
  const dot = (p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z);
  if (dot < -eps * segLen) return false;
  const sqLen = segLen * segLen;
  return dot <= sqLen + eps * segLen;
}

/** 射线法判断 2D 点是否位于闭合多边形环内（含边上点）。 */
export function isPointInRing2D(
  point: GeofencePoint2D,
  ring: readonly GeofencePoint2D[],
): boolean {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.z) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[j];
    const b = ring[i];
    if (isPointOnSegment2D(point, a, b)) return true;
    const intersects = (a.z > point.z) !== (b.z > point.z)
      && point.x < ((b.x - a.x) * (point.z - a.z)) / (b.z - a.z) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 判断 2D 点是否位于带可选内洞的电子围栏多边形内。 */
export function isPointInGeofencePolygon(
  point: GeofencePoint2D,
  polygon: Pick<GeofencePolygon, 'outer' | 'holes'>,
): boolean {
  if (!isPointInRing2D(point, polygon.outer)) return false;
  if (polygon.holes && polygon.holes.length > 0) {
    for (const hole of polygon.holes) {
      if (hole.length >= 3 && isPointInRing2D(point, hole)) {
        return false;
      }
    }
  }
  return true;
}

type Vec3Like = { readonly x: number; readonly y: number; readonly z: number };
type Transform3DLike = {
  readonly position: Vec3Like;
  readonly rotation: Vec3Like;
  readonly scale: Vec3Like;
};

/** 4×4 行主序矩阵相乘（Babylon 行向量右乘约定：v_world = v_local * M_local * M_parent）。 */
function multiplyRowMajorMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let row = 0; row < 4; row += 1) {
    const r = row * 4;
    for (let col = 0; col < 4; col += 1) {
      out[r + col] =
        a[r + 0] * b[0 + col]
        + a[r + 1] * b[4 + col]
        + a[r + 2] * b[8 + col]
        + a[r + 3] * b[12 + col];
    }
  }
  return out;
}

/**
 * 构建单个实体的局部 4×4 行主序 TRS 矩阵（与 Babylon TransformNode 欧拉顺序 Yaw(Y)-Pitch(X)-Roll(Z) 一致）：
 * 行向量右乘顺序：scale -> rotZ -> rotX -> rotY -> translate。
 */
function buildLocalTransformRowMajorMat4(transform: Transform3DLike): number[] {
  const sx = Number.isFinite(transform.scale.x) ? transform.scale.x : 1;
  const sy = Number.isFinite(transform.scale.y) ? transform.scale.y : 1;
  const sz = Number.isFinite(transform.scale.z) ? transform.scale.z : 1;
  const rx = Number.isFinite(transform.rotation.x) ? transform.rotation.x : 0;
  const ry = Number.isFinite(transform.rotation.y) ? transform.rotation.y : 0;
  const rz = Number.isFinite(transform.rotation.z) ? transform.rotation.z : 0;
  const tx = Number.isFinite(transform.position.x) ? transform.position.x : 0;
  const ty = Number.isFinite(transform.position.y) ? transform.position.y : 0;
  const tz = Number.isFinite(transform.position.z) ? transform.position.z : 0;

  // 与 Babylon Quaternion.RotationYawPitchRoll(ry, rx, rz) 生成的左手系旋转矩阵完全一致
  const cx = Math.cos(rx);
  const sinX = Math.sin(rx);
  const cy = Math.cos(ry);
  const sinY = Math.sin(ry);
  const cz = Math.cos(rz);
  const sinZ = Math.sin(rz);

  // R = Rz * Rx * Ry（行向量右乘：先 Z 后 X 再 Y，匹配 Babylon Left-Handed RotationYawPitchRoll）
  const r00 = cz * cy + sinZ * sinX * sinY;
  const r01 = sinZ * cx;
  const r02 = -cz * sinY + sinZ * sinX * cy;

  const r10 = -sinZ * cy + cz * sinX * sinY;
  const r11 = cz * cx;
  const r12 = sinZ * sinY + cz * sinX * cy;

  const r20 = cx * sinY;
  const r21 = -sinX;
  const r22 = cx * cy;

  return [
    sx * r00, sx * r01, sx * r02, 0,
    sy * r10, sy * r11, sy * r12, 0,
    sz * r20, sz * r21, sz * r22, 0,
    tx, ty, tz, 1,
  ];
}

/** 递归组合实体及其全部祖先父节点的 4×4 行主序世界变换矩阵（带循环保护）。 */
export function resolveEntityWorldMatrixRowMajor(
  entities: Readonly<Record<string, Entity | undefined>>,
  entity: Entity,
): { readonly matrix: readonly number[]; readonly effectivelyVisible: boolean } {
  const chain: Entity[] = [];
  const visited = new Set<string>();
  let current: Entity | undefined = entity;
  let effectivelyVisible = true;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.visible === false) effectivelyVisible = false;
    chain.push(current);
    current = current.parentId ? entities[current.parentId] : undefined;
  }

  let world = buildLocalTransformRowMajorMat4(chain[0].components.transform);
  for (let i = 1; i < chain.length; i += 1) {
    world = multiplyRowMajorMat4(world, buildLocalTransformRowMajorMat4(chain[i].components.transform));
  }
  return { matrix: world, effectivelyVisible };
}

/** 将实体局部 XZ 点经 4×4 行主序世界变换矩阵投影到世界 XZ 平面。 */
export function transformLocalXZByWorldMatrix(
  localPoint: GeofencePoint2D,
  worldMatrix: readonly number[],
): GeofencePoint2D {
  const lx = Number.isFinite(localPoint.x) ? localPoint.x : 0;
  const lz = Number.isFinite(localPoint.z) ? localPoint.z : 0;
  return {
    x: lx * worldMatrix[0] + lz * worldMatrix[8] + worldMatrix[12],
    z: lx * worldMatrix[2] + lz * worldMatrix[10] + worldMatrix[14],
  };
}

/** 将实体局部 XZ 点经实体自身 Transform（缩放 → 绕 Y 旋转 → 平移）变换到世界 XZ 平面。 */
export function transformLightWallPointToWorldXZ(
  localPoint: GeofencePoint2D,
  transform: {
    readonly position: { readonly x: number; readonly z: number };
    readonly rotation: { readonly y: number };
    readonly scale: { readonly x: number; readonly z: number };
  },
): GeofencePoint2D {
  const sx = Number.isFinite(transform.scale.x) ? transform.scale.x : 1;
  const sz = Number.isFinite(transform.scale.z) ? transform.scale.z : 1;
  const px = localPoint.x * sx;
  const pz = localPoint.z * sz;
  const yaw = Number.isFinite(transform.rotation.y) ? transform.rotation.y : 0;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  // Babylon 左手系绕 +Y 旋转 yaw：x' = x*cos(y) + z*sin(y), z' = -x*sin(y) + z*cos(y)
  const rx = px * cosY + pz * sinY;
  const rz = -px * sinY + pz * cosY;
  return {
    x: (Number.isFinite(transform.position.x) ? transform.position.x : 0) + rx,
    z: (Number.isFinite(transform.position.z) ? transform.position.z : 0) + rz,
  };
}

/** 从场景文档提取所有可见 LightWallFence 光墙围栏实体的完整世界 XZ 多边形轮廓（支持嵌套父节点）。 */
export function collectLightWallFenceGeofences(document: {
  readonly entityIds: readonly string[];
  readonly entities: Readonly<Record<string, Entity | undefined>>;
}): GeofencePolygon[] {
  const fences: GeofencePolygon[] = [];
  for (const entityId of document.entityIds) {
    const entity = document.entities[entityId];
    if (!entity || entity.visible === false) continue;
    const poi = entity.components.poiEffect;
    if (!poi || poi.effectKind !== 'light-wall-fence') continue;
    const points = poi.lightWall?.points;
    if (!points || points.length < 3) continue;
    const { matrix, effectivelyVisible } = resolveEntityWorldMatrixRowMajor(document.entities, entity);
    if (!effectivelyVisible) continue;
    const outer = points.map((pt) => transformLocalXZByWorldMatrix(pt, matrix));
    fences.push({
      id: `light-wall:${entity.id}`,
      name: entity.name || entity.id,
      source: 'light-wall-fence',
      outer,
    });
  }
  return fences;
}

type TrackedDeviceFenceState = {
  readonly assetCode: string;
  readonly insideFenceIds: Set<string>;
  readonly lastKnownNames: Map<string, { name: string; source: GeofenceSourceKind }>;
  lastEvent: GeofenceTransitionEvent | null;
  breached: boolean;
  updatedAtMs: number;
};

/**
 * 电子围栏边沿事件追踪器：
 * - 首次采样若位于围栏内会触发 `enter`，若位于围栏外则记录初始状态（当存在围栏时标记 `breached = true`）；
 * - 后续采样跨越围栏边界时稳定触发 `enter` / `exit` 边沿事件，避免每帧重复抖动告警。
 */
export class GisGeofenceTracker {
  private readonly devices = new Map<string, TrackedDeviceFenceState>();

  evaluate(
    deviceKey: string,
    assetCode: string,
    point: GeofencePoint2D,
    fences: readonly GeofencePolygon[],
    timestampMs = Date.now(),
  ): GeofenceEvaluationResult {
    const currentInsideIds = new Set<string>();
    const currentInsideNames: string[] = [];
    const fenceById = new Map<string, GeofencePolygon>();

    for (const fence of fences) {
      fenceById.set(fence.id, fence);
      if (isPointInGeofencePolygon(point, fence)) {
        currentInsideIds.add(fence.id);
        currentInsideNames.push(fence.name);
      }
    }

    let state = this.devices.get(deviceKey);
    const transitions: GeofenceTransitionEvent[] = [];

    if (!state) {
      state = {
        assetCode,
        insideFenceIds: new Set<string>(),
        lastKnownNames: new Map(),
        lastEvent: null,
        breached: false,
        updatedAtMs: timestampMs,
      };
      this.devices.set(deviceKey, state);

      for (const fenceId of currentInsideIds) {
        const fence = fenceById.get(fenceId)!;
        const event: GeofenceTransitionEvent = {
          deviceKey,
          assetCode,
          fenceId,
          fenceName: fence.name,
          fenceSource: fence.source,
          kind: 'enter',
          position: { x: point.x, z: point.z },
          timestampMs,
        };
        transitions.push(event);
        state.lastEvent = event;
      }

      // 首次上线即位于全部电子围栏之外时主动产生初始越界事件，保证告警日志、高亮与大屏上报全链路触发
      if (currentInsideIds.size === 0 && fences.length > 0) {
        const primaryFence = fences[0];
        const event: GeofenceTransitionEvent = {
          deviceKey,
          assetCode,
          fenceId: fences.length === 1 ? primaryFence.id : 'all-fences',
          fenceName: fences.length === 1 ? primaryFence.name : `全部围栏（${fences.length}个）`,
          fenceSource: primaryFence.source,
          kind: 'exit',
          initialBreach: true,
          position: { x: point.x, z: point.z },
          timestampMs,
        };
        transitions.push(event);
        state.lastEvent = event;
      }
    } else {
      // 检测离开的围栏（exit）
      for (const prevFenceId of state.insideFenceIds) {
        if (currentInsideIds.has(prevFenceId)) continue;
        const activeFence = fenceById.get(prevFenceId);
        const fallbackMeta = state.lastKnownNames.get(prevFenceId);
        const event: GeofenceTransitionEvent = {
          deviceKey,
          assetCode,
          fenceId: prevFenceId,
          fenceName: activeFence?.name ?? fallbackMeta?.name ?? prevFenceId,
          fenceSource: activeFence?.source ?? fallbackMeta?.source ?? 'geojson',
          kind: 'exit',
          position: { x: point.x, z: point.z },
          timestampMs,
        };
        transitions.push(event);
        state.lastEvent = event;
      }
      // 检测新进入的围栏（enter）
      for (const nextFenceId of currentInsideIds) {
        if (state.insideFenceIds.has(nextFenceId)) continue;
        const fence = fenceById.get(nextFenceId)!;
        const event: GeofenceTransitionEvent = {
          deviceKey,
          assetCode,
          fenceId: nextFenceId,
          fenceName: fence.name,
          fenceSource: fence.source,
          kind: 'enter',
          position: { x: point.x, z: point.z },
          timestampMs,
        };
        transitions.push(event);
        state.lastEvent = event;
      }
    }

    state.insideFenceIds.clear();
    for (const fenceId of currentInsideIds) {
      state.insideFenceIds.add(fenceId);
      const fence = fenceById.get(fenceId);
      if (fence) {
        state.lastKnownNames.set(fenceId, { name: fence.name, source: fence.source });
      }
    }
    const insideAny = currentInsideIds.size > 0;
    const breached = fences.length > 0 && !insideAny;
    state.breached = breached;
    state.updatedAtMs = timestampMs;

    return {
      deviceKey,
      assetCode,
      insideFenceIds: [...currentInsideIds],
      insideFenceNames: currentInsideNames,
      insideAny,
      breached,
      transitions,
      evaluatedAtMs: timestampMs,
    };
  }

  getDeviceStatus(deviceKey: string): GeofenceAlarmStatusSnapshot | null {
    const state = this.devices.get(deviceKey);
    if (!state) return null;
    const insideIds = [...state.insideFenceIds];
    return {
      deviceKey,
      assetCode: state.assetCode,
      breached: state.breached,
      insideFenceIds: insideIds,
      insideFenceNames: insideIds.map((id) => state.lastKnownNames.get(id)?.name ?? id),
      lastEvent: state.lastEvent,
      updatedAtMs: state.updatedAtMs,
    };
  }

  getAllStatuses(): GeofenceAlarmStatusSnapshot[] {
    const list: GeofenceAlarmStatusSnapshot[] = [];
    for (const key of this.devices.keys()) {
      const snapshot = this.getDeviceStatus(key);
      if (snapshot) list.push(snapshot);
    }
    return list;
  }

  clearDevice(deviceKey: string): void {
    this.devices.delete(deviceKey);
  }

  reset(): void {
    this.devices.clear();
  }
}

/** 全局只读电子围栏告警快照存储（零 Babylon 依赖，供运行时写入与 Inspector/外部订阅）。 */
export class GisGeofenceAlarmStore {
  private readonly statuses = new Map<string, GeofenceAlarmStatusSnapshot>();
  private readonly listeners = new Set<() => void>();

  update(result: GeofenceEvaluationResult): void {
    const prev = this.statuses.get(result.deviceKey);
    const lastEvent = result.transitions.length > 0
      ? result.transitions[result.transitions.length - 1]
      : prev?.lastEvent ?? null;
    const changed = !prev
      || prev.breached !== result.breached
      || prev.insideFenceIds.length !== result.insideFenceIds.length
      || prev.insideFenceIds.some((id, idx) => id !== result.insideFenceIds[idx])
      || result.transitions.length > 0;
    this.statuses.set(result.deviceKey, {
      deviceKey: result.deviceKey,
      assetCode: result.assetCode,
      breached: result.breached,
      insideFenceIds: result.insideFenceIds,
      insideFenceNames: result.insideFenceNames,
      lastEvent,
      updatedAtMs: result.evaluatedAtMs,
    });
    if (changed) this.emit();
  }

  getSnapshot(deviceKey: string): GeofenceAlarmStatusSnapshot | null {
    return this.statuses.get(deviceKey) ?? null;
  }

  getAllSnapshots(): GeofenceAlarmStatusSnapshot[] {
    return [...this.statuses.values()];
  }

  delete(deviceKey: string): void {
    if (this.statuses.delete(deviceKey)) this.emit();
  }

  clear(): void {
    if (this.statuses.size === 0) return;
    this.statuses.clear();
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const gisGeofenceAlarmStore = new GisGeofenceAlarmStore();
