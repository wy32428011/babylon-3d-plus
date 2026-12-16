import type { Entity } from './Entity';
import type { ModelGeneratorModelTarget } from './components';
import { sanitizeModelGeneratorTarget } from './modelGenerator';
import { getPaintingLineRigDeclaration } from './paintingLineRig';
import { isPaintingLineMapEntity } from './paintingLineMap';
import type { SceneDocument } from './SceneDocument';

export type PaintingLineRouteKind = 'straight' | 's-curve' | 'oval' | 'model';
export type PaintingLineDriveMode = 'demo' | 'external' | 'stopper';
export type PaintingLinePlaybackMode = 'once' | 'loop' | 'ping-pong';

export type PaintingLineGeneratorConfig = {
  /** 与模型生成器共用的资产模板；当前模拟仍通过 targetEntityId 借用一辆场景小车。 */
  defaultTarget: ModelGeneratorModelTarget | null;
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
    /** 停止器模式下，相邻小车实测前后轮组外廓之间的额外间距。 */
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
