import type { Entity } from './Entity';
import type { ModelGeneratorModelTarget } from './components';
import { sanitizeModelGeneratorTarget } from './modelGenerator';
import {
  createDefaultPaintingLineCargoPaintConfig,
  sanitizePaintingLineCargoPaint,
  type PaintingLineCargoPaintConfig,
} from './paintingLineCargoPaint';
import {
  createDefaultPaintingLineMotionArrowsConfig,
  sanitizePaintingLineMotionArrows,
  type PaintingLineMotionArrowsConfig,
} from './paintingLineMotionArrows';
import { getPaintingLineRigDeclaration } from './paintingLineRig';
import { isPaintingLineMapEntity } from './paintingLineMap';
import type { SceneDocument } from './SceneDocument';

export type {
  PaintingLineCargoColorRule,
  PaintingLineCargoPaintConfig,
} from './paintingLineCargoPaint';
export {
  createDefaultPaintingLineMotionArrowsConfig,
  type PaintingLineMotionArrowsConfig,
} from './paintingLineMotionArrows';

export type PaintingLineRouteKind = 'straight' | 's-curve' | 'oval' | 'model';
export type PaintingLineDriveMode = 'demo' | 'external' | 'stopper';
export type PaintingLinePlaybackMode = 'once' | 'loop' | 'ping-pong';

export type PaintingLineSkidTypeRule = {
  id: string;
  /** 匹配 occupiedSkidWorkpieceTypes 的元素（trim 后忽略大小写精确匹配）。 */
  workpieceType: string;
  /** 该类型使用的小车模型模板；null 表示回退共享生成模板。 */
  target: ModelGeneratorModelTarget | null;
};

export const PAINTING_LINE_MAX_SKID_TYPE_RULES = 64;

export type PaintingLineGeneratorConfig = {
  /** 与模型生成器共用的资产模板；当前模拟仍通过 targetEntityId 借用一辆场景小车。 */
  defaultTarget: ModelGeneratorModelTarget | null;
  /** 停止器模式按 occupiedSkidWorkpieceTypes 选择小车模型；未命中时使用 defaultTarget。 */
  skidTypeRules: PaintingLineSkidTypeRule[];
  /** 停止器模式按 occupiedSkidPaintColors 给货物网格着色。 */
  cargoPaint: PaintingLineCargoPaintConfig;
  /** 小车行驶时沿剩余路线显示的流动箭头特效配置。 */
  motionArrows: PaintingLineMotionArrowsConfig;
  targetEntityId: string | null;
  route: {
    kind: PaintingLineRouteKind;
    mapEntityId: string | null;
    trackId: string | null;
    heightMeters: number;
    straightLengthMeters: number;
    radiusMeters: number;
    showPath: boolean;
  };
  drive: {
    mode: PaintingLineDriveMode;
    initialDistanceMeters: number;
    speedMetersPerSecond: number;
    direction: 1 | -1;
    playback: PaintingLinePlaybackMode;
    /** 停止器模式下，基于实测车身外廓总长的最大额外净空上限（空间受限时自动缩小至最小外廓贴合）。 */
    vehicleGapMeters: number;
  };
  rigVersion: 1;
};

const ROUTE_KINDS = new Set<PaintingLineRouteKind>(['straight', 's-curve', 'oval', 'model']);
const PLAYBACK_MODES = new Set<PaintingLinePlaybackMode>(['once', 'loop', 'ping-pong']);

export function createDefaultPaintingLineGeneratorConfig(
  routeKind: PaintingLineRouteKind = 'straight',
): PaintingLineGeneratorConfig {
  return {
    defaultTarget: null,
    skidTypeRules: [],
    cargoPaint: createDefaultPaintingLineCargoPaintConfig(),
    motionArrows: createDefaultPaintingLineMotionArrowsConfig(),
    targetEntityId: null,
    route: {
      kind: routeKind,
      mapEntityId: null,
      trackId: null,
      heightMeters: 0,
      straightLengthMeters: routeKind === 'straight' ? 12 : routeKind === 's-curve' ? 2 : 8,
      radiusMeters: 3,
      showPath: true,
    },
    drive: {
      mode: 'demo',
      initialDistanceMeters: 0,
      speedMetersPerSecond: 0.6,
      direction: 1,
      playback: routeKind === 'oval' ? 'loop' : 'ping-pong',
      vehicleGapMeters: 0.5,
    },
    rigVersion: 1,
  };
}

export function sanitizePaintingLineGeneratorConfig(
  value: PaintingLineGeneratorConfig | undefined,
): PaintingLineGeneratorConfig {
  const kind = value && ROUTE_KINDS.has(value.route?.kind) ? value.route.kind : 'straight';
  const fallback = createDefaultPaintingLineGeneratorConfig(kind);
  const requestedPlayback = value && PLAYBACK_MODES.has(value.drive?.playback)
    ? value.drive.playback
    : fallback.drive.playback;
  const playback = kind === 'oval'
    ? 'loop'
    : kind !== 'model' && requestedPlayback === 'loop' ? 'ping-pong' : requestedPlayback;
  const target = sanitizeModelGeneratorTarget(value?.defaultTarget);
  const defaultTarget = target?.kind === 'model' && isPaintingLineCarrierSource(target.modelAsset)
    ? target
    : null;
  return {
    defaultTarget,
    skidTypeRules: sanitizePaintingLineSkidTypeRules(value?.skidTypeRules),
    cargoPaint: sanitizePaintingLineCargoPaint(value?.cargoPaint),
    motionArrows: sanitizePaintingLineMotionArrows(value?.motionArrows),
    targetEntityId: typeof value?.targetEntityId === 'string' && value.targetEntityId.trim()
      ? value.targetEntityId
      : null,
    route: {
      kind,
      mapEntityId: kind === 'model' && typeof value?.route?.mapEntityId === 'string'
        && value.route.mapEntityId.trim() ? value.route.mapEntityId : null,
      trackId: kind === 'model' && typeof value?.route?.trackId === 'string'
        && value.route.trackId.trim() ? value.route.trackId : null,
      heightMeters: clampFinite(value?.route?.heightMeters, -10000, 10000, fallback.route.heightMeters),
      straightLengthMeters: clampFinite(
        value?.route?.straightLengthMeters,
        0.1,
        10000,
        fallback.route.straightLengthMeters,
      ),
      radiusMeters: clampFinite(value?.route?.radiusMeters, 0.6, 1000, fallback.route.radiusMeters),
      showPath: value?.route?.showPath !== false,
    },
    drive: {
      mode: value?.drive?.mode === 'external' || value?.drive?.mode === 'stopper' ? value.drive.mode : 'demo',
      initialDistanceMeters: clampFinite(value?.drive?.initialDistanceMeters, 0, 1000000, 0),
      speedMetersPerSecond: clampFinite(value?.drive?.speedMetersPerSecond, 0, 20, 0.6),
      direction: value?.drive?.direction === -1 ? -1 : 1,
      playback,
      vehicleGapMeters: clampFinite(value?.drive?.vehicleGapMeters, 0, 20, 0.5),
    },
    rigVersion: 1,
  };
}

export function isPaintingLineCarrierSource(source: {
  metaExtensions?: Record<string, unknown>;
}): boolean {
  return getPaintingLineRigDeclaration(source) !== null;
}

export function sanitizePaintingLineSkidTypeRules(value: unknown): PaintingLineSkidTypeRule[] {
  if (!Array.isArray(value)) return [];
  const rules: PaintingLineSkidTypeRule[] = [];
  const usedIds = new Set<string>();
  for (let index = 0; index < value.length && rules.length < PAINTING_LINE_MAX_SKID_TYPE_RULES; index += 1) {
    const item = value[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const target = sanitizeModelGeneratorTarget(record.target);
    const modelTarget = target?.kind === 'model' && isPaintingLineCarrierSource(target.modelAsset)
      ? target
      : null;
    const rawType = record.workpieceType;
    const workpieceType = typeof rawType === 'string' ? rawType.trim().slice(0, 128)
      : typeof rawType === 'number' && Number.isFinite(rawType) ? String(rawType).slice(0, 128) : '';
    const baseId = typeof record.id === 'string' && record.id.trim()
      ? record.id.trim().slice(0, 64) : `skid_type_rule_${index}`;
    let id = baseId;
    while (usedIds.has(id)) id = `${baseId}_${index}`;
    usedIds.add(id);
    rules.push({ id, workpieceType, target: modelTarget });
  }
  return rules;
}

export function resolvePaintingLineSkidTypeTarget(
  workpieceType: string | null | undefined,
  rules: readonly PaintingLineSkidTypeRule[],
  fallback: ModelGeneratorModelTarget | null,
): ModelGeneratorModelTarget | null {
  const key = workpieceType?.trim().toLowerCase() ?? '';
  if (key) {
    for (const rule of rules) {
      if (!rule.target || rule.workpieceType.trim().toLowerCase() !== key) continue;
      return rule.target;
    }
  }
  return fallback;
}

export function isPaintingLineCarrierEntity(entity: Entity | undefined): boolean {
  return !!entity?.components.modelAsset && isPaintingLineCarrierSource(entity.components.modelAsset);
}

export function findPaintingLineGeneratorOwner(
  scene: SceneDocument,
  targetEntityId: string,
  excludedGeneratorId?: string,
): string | null {
  for (const entityId of scene.entityIds) {
    if (entityId === excludedGeneratorId) continue;
    const component = scene.entities[entityId]?.components.paintingLineGenerator;
    if (component?.targetEntityId === targetEntityId) return entityId;
  }
  return null;
}

export function validatePaintingLineTargetBinding(
  scene: SceneDocument,
  generatorId: string,
  targetEntityId: string | null,
): string | null {
  if (!targetEntityId) return null;
  const target = scene.entities[targetEntityId];
  if (!target) return '被驱动模型已删除，请重新绑定。';
  if (!isPaintingLineCarrierEntity(target)) return '模型包 meta.json 缺少有效的 paintingLineRig 装配声明。';
  if (target.components.modelArray || target.components.modelArrayInstance) {
    return '涂装线小车必须保持独立模型，不能绑定模型阵列或薄实例副本。';
  }
  const owner = findPaintingLineGeneratorOwner(scene, targetEntityId, generatorId);
  return owner ? `该小车已由“${scene.entities[owner]?.name ?? owner}”驱动。` : null;
}

export function validatePaintingLineMapBinding(
  scene: SceneDocument,
  generatorId: string,
  route: PaintingLineGeneratorConfig['route'],
): string | null {
  if (route.kind !== 'model') return null;
  if (!route.mapEntityId) return '请选择已拖入场景的涂装线线体。';
  const map = scene.entities[route.mapEntityId];
  if (!map) return '涂装线线体已删除，请重新选择地图。';
  if (map.id === generatorId) return '涂装线产生器不能将自身作为地图。';
  if (!isPaintingLineMapEntity(map)) return '线体模型包 meta.json 缺少有效的 paintingLineMap 主路线声明。';
  if (map.components.modelArray || map.components.modelArrayInstance) {
    return '涂装线地图必须保持独立线体模型，不能使用模型阵列或薄实例副本。';
  }
  return null;
}

function clampFinite(value: number | undefined, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}
