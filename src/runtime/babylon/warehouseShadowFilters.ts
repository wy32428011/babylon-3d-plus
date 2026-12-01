import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core';
import type { SceneLightingConfig } from '../../../electron/shared/sceneLightingConfig.ts';
import type { EntityLightingSettings } from '../../../electron/shared/sceneLightingBakeContract.ts';
import type { LightingRuntimeSource } from './lightingClassificationRuntime.ts';

const MOBILE_EQUIPMENT_EXACT_TYPES = new Set([
  'agv',
  'rgv',
  'rgv_nl',
  'shuttle',
  'forklift',
  'stacker',
  'lift',
  'hclift',
]);

export function isMobileEquipmentDeviceType(deviceType?: string | null): boolean {
  if (!deviceType) return false;
  const normalized = deviceType.trim().toLowerCase();
  return MOBILE_EQUIPMENT_EXACT_TYPES.has(normalized) || normalized.startsWith('agv_');
}

function getSourceWorldSpans(source: LightingRuntimeSource): { spanX: number; spanY: number; spanZ: number } | null {
  const target: AbstractMesh = source.logicalMesh ?? source.mesh;
  if (target.isDisposed?.()) return null;
  const boundingBox = target.getBoundingInfo?.()?.boundingBox;
  if (!boundingBox) return null;
  const min = boundingBox.minimum;
  const max = boundingBox.maximum;
  const matrix = source.getWorldMatrix();
  if (min && max && matrix) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const corner = new Vector3();
    for (let ix = 0; ix < 2; ix++) {
      const cx = ix === 0 ? min.x : max.x;
      for (let iy = 0; iy < 2; iy++) {
        const cy = iy === 0 ? min.y : max.y;
        for (let iz = 0; iz < 2; iz++) {
          const cz = iz === 0 ? min.z : max.z;
          corner.set(cx, cy, cz);
          const world = Vector3.TransformCoordinates(corner, matrix);
          if (world.x < minX) minX = world.x;
          if (world.y < minY) minY = world.y;
          if (world.z < minZ) minZ = world.z;
          if (world.x > maxX) maxX = world.x;
          if (world.y > maxY) maxY = world.y;
          if (world.z > maxZ) maxZ = world.z;
        }
      }
    }
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const spanZ = maxZ - minZ;
    if (Number.isFinite(spanX) && Number.isFinite(spanY) && Number.isFinite(spanZ)) {
      return { spanX, spanY, spanZ };
    }
  }
  const worldHalf: Vector3 | undefined = boundingBox.extendSizeWorld;
  if (!worldHalf) return null;
  const spanX = worldHalf.x * 2;
  const spanY = worldHalf.y * 2;
  const spanZ = worldHalf.z * 2;
  return Number.isFinite(spanX) && Number.isFinite(spanY) && Number.isFinite(spanZ)
    ? { spanX, spanY, spanZ }
    : null;
}

/** 识别 1层/2层/3层大跨度水平楼板、夹层平台或屋顶板，避免多层建筑下层丢失阴影接收或被上层楼板挡黑。 */
export function isHorizontalFloorOrDeckSurface(source: LightingRuntimeSource): boolean {
  const spans = getSourceWorldSpans(source);
  if (!spans) return false;
  const { spanX, spanY, spanZ } = spans;
  return spanX >= 6 && spanZ >= 6 && spanY <= 1.5 && spanY <= Math.min(spanX, spanZ) * 0.2;
}

export function isEnvironmentShadowReceiverSource(source: LightingRuntimeSource): boolean {
  if (source.entry.entityId === '$environment' || source.entry.deviceType === 'environment') return true;
  const metadata = source.mesh.metadata as Record<string, unknown> | null | undefined;
  if (
    metadata?.editorEnvironmentMesh === true
    || metadata?.editorShadowReceiver === true
    || metadata?.editorMeshKind === 'plane'
  ) {
    return true;
  }
  return !isMobileEquipmentDeviceType(source.entry.deviceType)
    && !isGeneratedCargoSource(source)
    && isHorizontalFloorOrDeckSurface(source);
}

/** 识别室内厂房环境外壳、平铺地面及多层建筑的水平楼板/屋顶板，供防屋顶挡光开关排除投影。 */
export function isEnvironmentShellCasterSource(source: LightingRuntimeSource): boolean {
  if (source.entry.entityId === '$environment' || source.entry.deviceType === 'environment') return true;
  const metadata = source.mesh.metadata as Record<string, unknown> | null | undefined;
  if (metadata?.editorEnvironmentMesh === true || metadata?.editorMeshKind === 'plane') return true;
  return !isMobileEquipmentDeviceType(source.entry.deviceType)
    && !isGeneratedCargoSource(source)
    && isHorizontalFloorOrDeckSurface(source);
}

export function isGeneratedCargoSource(source: LightingRuntimeSource): boolean {
  const metadata = source.mesh.metadata as Record<string, unknown> | null | undefined;
  if (metadata?.generatedCargo === true || metadata?.modelGeneratorCargo === true) return true;
  if (source.entry.deviceType?.trim().toLowerCase() === 'cargo') return true;
  if (metadata?.deviceSpawnerSpawned === true) return false;
  const ownerId = source.entry.policyContext?.ownerEntityId;
  return Boolean(
    source.entry.parentDynamic
    && ownerId
    && source.entry.entityId !== ownerId
    && !isMobileEquipmentDeviceType(source.entry.deviceType),
  );
}

function getSourceMaxWorldDimension(source: LightingRuntimeSource): number | null {
  const target: AbstractMesh = source.logicalMesh ?? source.mesh;
  if (target.isDisposed?.()) return null;
  const boundingBox = target.getBoundingInfo?.()?.boundingBox;
  if (!boundingBox) return null;
  const localHalf = boundingBox.extendSize;
  const matrix = source.getWorldMatrix();
  if (localHalf && matrix) {
    const m = matrix.m;
    const sx = Math.hypot(m[0], m[1], m[2]);
    const sy = Math.hypot(m[4], m[5], m[6]);
    const sz = Math.hypot(m[8], m[9], m[10]);
    const maxDim = Math.max(localHalf.x * 2 * sx, localHalf.y * 2 * sy, localHalf.z * 2 * sz);
    return Number.isFinite(maxDim) ? maxDim : null;
  }
  const worldHalf: Vector3 | undefined = boundingBox.extendSizeWorld;
  if (!worldHalf) return null;
  const maxDim = Math.max(worldHalf.x, worldHalf.y, worldHalf.z) * 2;
  return Number.isFinite(maxDim) ? maxDim : null;
}

function readExplicitEntityShadowOverride(
  source: LightingRuntimeSource,
  field: 'castShadows' | 'receiveShadows',
): boolean | undefined {
  const fieldSource = source.entry.fieldSources?.[field];
  if (fieldSource && (fieldSource.kind === 'entity' || fieldSource.kind === 'node-override' || fieldSource.kind === 'rule')) {
    return typeof fieldSource.value === 'boolean' ? fieldSource.value : undefined;
  }
  const entityLighting = source.entry.policyContext?.entityLighting as Partial<EntityLightingSettings> | undefined;
  if (!entityLighting || typeof entityLighting !== 'object') return undefined;
  const nodeKey = source.entry.policyContext?.partKey ?? source.entry.nodeKey;
  const nodeOverride = nodeKey ? entityLighting.nodeOverrides?.[nodeKey] : undefined;
  if (nodeOverride && typeof nodeOverride[field] === 'boolean' && !nodeOverride.inheritPolicy?.includes(field)) {
    return nodeOverride[field];
  }
  if (typeof entityLighting[field] === 'boolean' && !entityLighting.inheritPolicy?.includes(field)) {
    return entityLighting[field];
  }
  return undefined;
}

/**
 * 在全场景自动阴影模式下应用仓储性能分层与实体显式覆盖。
 * 当仓储过滤可选项均未启用时，与原有全自动阴影角色保持完全一致。
 */
export function resolveAutomaticShadowRole(
  source: LightingRuntimeSource,
  shadows: SceneLightingConfig['shadows'],
): { mobility: 'static' | 'dynamic'; castShadows: boolean; receiveShadows: boolean } {
  const mobility = source.automaticShadowMobility ?? 'dynamic';
  let castShadows = true;
  let receiveShadows = shadows.receiverScope === 'ground-only'
    ? isEnvironmentShadowReceiverSource(source)
    : true;

  if (shadows.excludeEnvironmentShellCasters === true && isEnvironmentShellCasterSource(source)) {
    castShadows = false;
  }

  if (shadows.skipGeneratedCargoCasters === true && isGeneratedCargoSource(source)) {
    castShadows = false;
  }

  const smallThreshold = shadows.skipSmallCastersMeters;
  if (
    castShadows
    && typeof smallThreshold === 'number'
    && Number.isFinite(smallThreshold)
    && smallThreshold > 0
    && !isEnvironmentShadowReceiverSource(source)
    && !isMobileEquipmentDeviceType(source.entry.deviceType)
  ) {
    const maxDim = getSourceMaxWorldDimension(source);
    if (maxDim !== null && maxDim > 0 && maxDim < smallThreshold) {
      castShadows = false;
    }
  }

  if (shadows.respectEntityShadowOverrides === true) {
    const explicitCast = readExplicitEntityShadowOverride(source, 'castShadows');
    if (explicitCast !== undefined) castShadows = explicitCast;
    const explicitReceive = readExplicitEntityShadowOverride(source, 'receiveShadows');
    if (explicitReceive !== undefined) receiveShadows = explicitReceive;
  }

  return { mobility, castShadows, receiveShadows };
}
