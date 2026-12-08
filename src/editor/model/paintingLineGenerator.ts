import type { Entity } from './Entity';
import type { ModelGeneratorModelTarget } from './components';
import { sanitizeModelGeneratorTarget } from './modelGenerator';
import { getPaintingLineRigDeclaration } from './paintingLineRig';
import type { SceneDocument } from './SceneDocument';

export type PaintingLineRouteKind = 'straight' | 's-curve' | 'oval';
export type PaintingLineDriveMode = 'demo' | 'external';
export type PaintingLinePlaybackMode = 'once' | 'loop' | 'ping-pong';

export type PaintingLineGeneratorConfig = {
  /** 与模型生成器共用的资产模板；当前模拟仍通过 targetEntityId 借用一辆场景小车。 */
  defaultTarget: ModelGeneratorModelTarget | null;
  targetEntityId: string | null;
  route: {
    kind: PaintingLineRouteKind;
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
  };
  rigVersion: 1;
};

const ROUTE_KINDS = new Set<PaintingLineRouteKind>(['straight', 's-curve', 'oval']);
const PLAYBACK_MODES = new Set<PaintingLinePlaybackMode>(['once', 'loop', 'ping-pong']);

export function createDefaultPaintingLineGeneratorConfig(
  routeKind: PaintingLineRouteKind = 'straight',
): PaintingLineGeneratorConfig {
  return {
    defaultTarget: null,
    targetEntityId: null,
    route: {
      kind: routeKind,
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
    : requestedPlayback === 'loop' ? 'ping-pong' : requestedPlayback;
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
      mode: value?.drive?.mode === 'external' ? 'external' : 'demo',
      initialDistanceMeters: clampFinite(value?.drive?.initialDistanceMeters, 0, 1000000, 0),
      speedMetersPerSecond: clampFinite(value?.drive?.speedMetersPerSecond, 0, 20, 0.6),
      direction: value?.drive?.direction === -1 ? -1 : 1,
      playback,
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

function clampFinite(value: number | undefined, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}
