import type { Entity } from './Entity';
import type { ModelAssetComponent } from './components';
import type { SceneDocument } from './SceneDocument';
import {
  createDefaultTelemetryBinding,
  isPaintingLineLiftModelSource,
  PAINTING_LINE_LIFT_DEVICE_TYPE,
  type PaintingLineLiftMode,
  type TelemetryBindingComponent,
} from './telemetryBinding';
import { getPaintingLineMapDeclaration } from './paintingLineMap';
import { decodePaintingLinePath, type PaintingLineMapPoint } from '../../../electron/shared/paintingLineMapContract';

export { PAINTING_LINE_LIFT_DEVICE_TYPE } from './telemetryBinding';
export const PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME = 'ZYF_EQ_TZTSJ_Axis1_Lift_Carriage';
export const PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME = 'ZYF_EQ_TZTSJ_Axis2_Counterweight';
export const PAINTING_LINE_LIFT_DRIVE_AND_CHAINS_NODE_NAME = 'ZYF_EQ_TZTSJ_Drive_And_Chains';
export const PAINTING_LINE_LIFT_DEFAULT_HOIST_SPEED = 0.5;
export const PAINTING_LINE_LIFT_DEFAULT_GROUND_DWELL_SECONDS = 8;
export const PAINTING_LINE_LIFT_DEFAULT_STALE_AFTER_MS = 2000;

export type PaintingLineLiftResolvedConfig = {
  entityId: string;
  /** lift_tz MQTT assetCode，缺省取模型资产编号（如 ECB1）。 */
  liftAssetCode: string;
  sourceId: string;
  staleAfterMs: number;
  upstreamStopperId: string;
  downstreamStopperId: string;
  mode: PaintingLineLiftMode;
  hoistSpeedMetersPerSecond: number;
  groundDwellSeconds: number;
  groundHeightOffsetMeters: number;
};

type SceneEntityLookup = Pick<SceneDocument, 'entityIds' | 'entities'>;

export function isPaintingLineLiftModelAsset(modelAsset: ModelAssetComponent | null | undefined): boolean {
  return isPaintingLineLiftModelSource(modelAsset);
}

/** 解析实体当前生效的涂装线提升机配置；未启用或显式绑定其它设备类型时返回 null。显式 lift_tz 绑定缺 U/D 且提供 scene 时按断口自动匹配兜底。 */
export function resolvePaintingLineLiftConfig(
  entity: Entity | undefined,
  scene?: SceneEntityLookup,
): PaintingLineLiftResolvedConfig | null {
  const modelAsset = entity?.components.modelAsset;
  if (!entity || !modelAsset || !isPaintingLineLiftModelAsset(modelAsset)) return null;
  const binding = entity.components.telemetryBinding;
  if (binding && binding.deviceType.trim().toLowerCase() !== PAINTING_LINE_LIFT_DEVICE_TYPE) return null;
  if (binding?.enabled === false) return null;
  const liftAssetCode = (binding?.assetCode?.trim() || modelAsset.assetCode || entity.name || entity.id).trim();
  if (!liftAssetCode) return null;
  let upstreamStopperId = binding?.upstreamStopperId?.trim() ?? '';
  let downstreamStopperId = binding?.downstreamStopperId?.trim() ?? '';
  if (binding && (!upstreamStopperId || !downstreamStopperId) && scene) {
    const matched = findAutoPaintingLineLiftStoppers(scene, entity);
    if (matched) {
      if (!upstreamStopperId) upstreamStopperId = matched.upstreamStopperId;
      if (!downstreamStopperId) downstreamStopperId = matched.downstreamStopperId;
    }
  }
  return {
    entityId: entity.id,
    liftAssetCode,
    sourceId: binding?.sourceId?.trim() || 'default',
    staleAfterMs: binding?.staleAfterMs && binding.staleAfterMs > 0
      ? binding.staleAfterMs
      : PAINTING_LINE_LIFT_DEFAULT_STALE_AFTER_MS,
    upstreamStopperId,
    downstreamStopperId,
    mode: binding?.paintingLineLiftMode ?? 'auto',
    hoistSpeedMetersPerSecond: positiveOr(binding?.liftHoistSpeedMetersPerSecond, PAINTING_LINE_LIFT_DEFAULT_HOIST_SPEED),
    groundDwellSeconds: nonNegativeOr(binding?.liftGroundDwellSeconds, PAINTING_LINE_LIFT_DEFAULT_GROUND_DWELL_SECONDS),
    groundHeightOffsetMeters: finiteOr(binding?.liftGroundHeightOffsetMeters, 0),
  };
}

/** 静态实例合并排除集合：含生效提升机本身，以及引用其为源模型的阵列副本（避免源宿主挂起掩盖独立载货台）。 */
export function collectPaintingLineLiftIndependentEntityIds(scene: SceneEntityLookup): Set<string> {
  const liftSourceIds = new Set<string>();
  for (const entityId of scene.entityIds) {
    if (resolvePaintingLineLiftConfig(scene.entities[entityId]) !== null) liftSourceIds.add(entityId);
  }
  const result = new Set(liftSourceIds);
  if (liftSourceIds.size === 0) return result;
  for (const entityId of scene.entityIds) {
    const sourceEntityId = scene.entities[entityId]?.components.modelArrayInstance?.sourceEntityId;
    if (sourceEntityId && liftSourceIds.has(sourceEntityId)) result.add(entityId);
  }
  return result;
}

export function createPaintingLineLiftDefaultTelemetryBinding(
  scene?: SceneEntityLookup,
  entity?: Entity,
): TelemetryBindingComponent {
  const base = createDefaultTelemetryBinding(PAINTING_LINE_LIFT_DEVICE_TYPE);
  if (scene && entity) {
    const matched = findAutoPaintingLineLiftStoppers(scene, entity);
    if (matched) {
      base.upstreamStopperId = matched.upstreamStopperId;
      base.downstreamStopperId = matched.downstreamStopperId;
    }
  }
  return base;
}

export type PaintingLineStopperCatalogEntry = {
  id: string;
  mapEntityId: string;
  mapEntityName: string;
  incomingCount: number;
  outgoingCount: number;
  /** 世界坐标（由地图实体 Transform 变换控制点）。 */
  position: { x: number; y: number; z: number };
};

const stopperCatalogCache = new WeakMap<object, PaintingLineStopperCatalogEntry[]>();

/** 收集场景中全部 v2 涂装线业务图的 ST 停止器目录（世界坐标）。 */
export function collectPaintingLineStopperCatalog(scene: SceneEntityLookup): PaintingLineStopperCatalogEntry[] {
  const cached = stopperCatalogCache.get(scene);
  if (cached) return cached;
  const result: PaintingLineStopperCatalogEntry[] = [];
  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    if (!entity?.components.modelAsset) continue;
    const declaration = getPaintingLineMapDeclaration(entity.components.modelAsset);
    if (declaration?.version !== 2) continue;
    const decoded = declaration.segments.map(segment => ({
      segment,
      points: decodePaintingLinePath(segment.geometry.path) ?? [],
    })).filter(entry => entry.points.length >= 2);
    const incoming = new Map<string, Array<{ x: number; y: number; z: number }>>();
    const outgoing = new Map<string, Array<{ x: number; y: number; z: number }>>();
    const junctions = new Map<string, Array<{ x: number; y: number; z: number }>>();
    for (const { segment, points } of decoded) {
      if (segment.kind === 'junction') {
        junctions.set(segment.from, points);
        continue;
      }
      const toPoints = incoming.get(segment.to) ?? [];
      toPoints.push(points[points.length - 1]);
      incoming.set(segment.to, toPoints);
      const fromPoints = outgoing.get(segment.from) ?? [];
      fromPoints.push(points[0]);
      outgoing.set(segment.from, fromPoints);
    }
    const nodeIds = new Set<string>([...incoming.keys(), ...outgoing.keys(), ...junctions.keys()]);
    for (const nodeId of nodeIds) {
      if (!/^ST\d+$/.test(nodeId)) continue;
      const controlPosition = resolveLocalControlPosition(
        incoming.get(nodeId) ?? [],
        outgoing.get(nodeId) ?? [],
        junctions.get(nodeId),
      );
      if (!controlPosition) continue;
      result.push({
        id: nodeId,
        mapEntityId: entity.id,
        mapEntityName: entity.name || entity.id,
        incomingCount: (incoming.get(nodeId) ?? []).length,
        outgoingCount: (outgoing.get(nodeId) ?? []).length,
        position: transformPointByEntityTransform(controlPosition, entity.components.transform),
      });
    }
  }
  result.sort((left, right) => left.id.localeCompare(right.id, undefined, { numeric: true })
    || left.mapEntityId.localeCompare(right.mapEntityId));
  stopperCatalogCache.set(scene, result);
  return result;
}

export type PaintingLineLiftStopperMatch = {
  upstreamStopperId: string;
  downstreamStopperId: string;
};

/**
 * 按业务图断口拓扑与空间位置自动匹配提升机上下游停止器：
 * 上游为有进入段无离开段的断口端点（ST 到达侧），下游为无进入段有离开段的断口起点（ST 出发侧），
 * 二者间距须接近载货台跨距且断口中点贴近提升机。
 */
export function findAutoPaintingLineLiftStoppers(
  scene: SceneEntityLookup,
  liftEntity: Entity,
): PaintingLineLiftStopperMatch | null {
  const catalog = collectPaintingLineStopperCatalog(scene);
  if (catalog.length === 0) return null;
  const liftPosition = liftEntity.components.transform.position;
  const entriesByMap = new Map<string, PaintingLineStopperCatalogEntry[]>();
  for (const entry of catalog) {
    const list = entriesByMap.get(entry.mapEntityId) ?? [];
    list.push(entry);
    entriesByMap.set(entry.mapEntityId, list);
  }
  let best: { match: PaintingLineLiftStopperMatch; score: number } | null = null;
  for (const entries of entriesByMap.values()) {
    const deadEnds = entries.filter(entry => entry.incomingCount > 0 && entry.outgoingCount === 0);
    const sources = entries.filter(entry => entry.incomingCount === 0 && entry.outgoingCount > 0);
    for (const up of deadEnds) {
      for (const down of sources) {
        const span = Math.hypot(down.position.x - up.position.x, down.position.z - up.position.z);
        if (span < 1.5 || span > 12) continue;
        const midX = (up.position.x + down.position.x) * 0.5;
        const midZ = (up.position.z + down.position.z) * 0.5;
        const centerDist = Math.hypot(liftPosition.x - midX, liftPosition.z - midZ);
        if (centerDist > 8) continue;
        const dx = (down.position.x - up.position.x) / span;
        const dz = (down.position.z - up.position.z) / span;
        const relX = liftPosition.x - up.position.x;
        const relZ = liftPosition.z - up.position.z;
        const perp = Math.abs(relX * dz - relZ * dx);
        if (perp > 4) continue;
        const score = centerDist + perp * 0.5 + Math.abs(span - 5) * 0.1;
        if (!best || score < best.score) {
          best = { match: { upstreamStopperId: up.id, downstreamStopperId: down.id }, score };
        }
      }
    }
  }
  return best?.match ?? null;
}

/** 校验配置本身字段（图内存在性由运行时产生器按所属业务图另行校验）。 */
export function validatePaintingLineLiftStopperFields(config: Pick<
  PaintingLineLiftResolvedConfig,
  'upstreamStopperId' | 'downstreamStopperId'
>): string[] {
  const errors: string[] = [];
  if (!config.upstreamStopperId) errors.push('请配置上游停止器。');
  else if (!/^ST\d+$/.test(config.upstreamStopperId)) errors.push(`上游停止器编号「${config.upstreamStopperId}」无效（应为 ST 数字编号）。`);
  if (!config.downstreamStopperId) errors.push('请配置下游停止器。');
  else if (!/^ST\d+$/.test(config.downstreamStopperId)) errors.push(`下游停止器编号「${config.downstreamStopperId}」无效（应为 ST 数字编号）。`);
  if (config.upstreamStopperId && config.upstreamStopperId === config.downstreamStopperId) {
    errors.push('上游停止器与下游停止器不能相同。');
  }
  return errors;
}

function pointDistance(left: { x: number; y: number; z: number }, right: { x: number; y: number; z: number }): number {
  return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
}

/** 与 paintingLineBusinessGeometry 控制点口径一致的位置推导（仅纯数学，避免主包拉入几何解析共享块）。 */
function resolveLocalControlPosition(
  incomingPoints: readonly PaintingLineMapPoint[],
  outgoingPoints: readonly PaintingLineMapPoint[],
  junctionPoints: readonly PaintingLineMapPoint[] | undefined,
): { x: number; y: number; z: number } | null {
  if (junctionPoints && junctionPoints.length >= 2) {
    const targets = outgoingPoints.length ? outgoingPoints : incomingPoints;
    const candidates = [junctionPoints[0], junctionPoints[junctionPoints.length - 1]];
    if (!targets.length) return { ...candidates[0] };
    return candidates.reduce((best, point) => {
      const gap = Math.min(...targets.map(target => pointDistance(point, target)));
      const bestGap = Math.min(...targets.map(target => pointDistance(best, target)));
      return gap < bestGap ? point : best;
    });
  }
  if (incomingPoints.length && outgoingPoints.length) {
    if (incomingPoints.length === 1 && outgoingPoints.length === 1) {
      const before = incomingPoints[0];
      const after = outgoingPoints[0];
      return { x: (before.x + after.x) / 2, y: (before.y + after.y) / 2, z: (before.z + after.z) / 2 };
    }
    return { ...(outgoingPoints.length === 1 ? outgoingPoints[0] : incomingPoints[0]) };
  }
  const boundaryPoints = incomingPoints.length ? incomingPoints : outgoingPoints;
  if (!boundaryPoints.length) return null;
  const sum = boundaryPoints.reduce((acc, point) => ({
    x: acc.x + point.x / boundaryPoints.length,
    y: acc.y + point.y / boundaryPoints.length,
    z: acc.z + point.z / boundaryPoints.length,
  }), { x: 0, y: 0, z: 0 });
  return sum;
}

type TransformLike = {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
};

/** 按 Babylon 默认 YXZ 欧拉顺序（先 Z、再 X、后 Y 的局部旋转）变换局部点，避免模型层依赖 Babylon。 */
export function transformPointByEntityTransform(
  point: { x: number; y: number; z: number },
  transform: TransformLike,
): { x: number; y: number; z: number } {
  let x = point.x * transform.scale.x;
  let y = point.y * transform.scale.y;
  let z = point.z * transform.scale.z;

  const cz = Math.cos(transform.rotation.z);
  const sz = Math.sin(transform.rotation.z);
  const zx = x * cz - y * sz;
  const zy = x * sz + y * cz;
  x = zx; y = zy;

  const cx = Math.cos(transform.rotation.x);
  const sx = Math.sin(transform.rotation.x);
  const xy = y * cx - z * sx;
  const xz = y * sx + z * cx;
  y = xy; z = xz;

  const cy = Math.cos(transform.rotation.y);
  const sy = Math.sin(transform.rotation.y);
  const yx = x * cy + z * sy;
  const yz = -x * sy + z * cy;
  x = yx; z = yz;

  return {
    x: x + transform.position.x,
    y: y + transform.position.y,
    z: z + transform.position.z,
  };
}

function positiveOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
