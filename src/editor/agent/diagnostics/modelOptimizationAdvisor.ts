import type {
  EditorAgentFeatureCode,
  EditorAgentToolDefinition,
  ModelOptimizationReportCardPayload,
  OptimizationFindingItem,
  OptimizationSafeActionDescriptor,
  OptimizationSeverity,
} from '../../../../electron/shared/editorAgent.ts';
import type { SourceModelDensity } from '../../../../electron/shared/modelDensityTypes.ts';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import { collectAlarmIndependentEntityIds } from '../../model/alarmManager';
import type { Entity } from '../../model/Entity';
import type { ModelAssetComponent, TransformComponent } from '../../model/components';
import { collectDigitalTwinEffectTargetIds } from '../../model/digitalTwinEffect';
import {
  createEditModeModelThinInstancePlan,
  createPersistedModelThinInstanceScene,
  resolveEditModeModelThinInstanceReason,
} from '../../model/editModeModelThinInstances';
import {
  collectFolderRuntimeEntityIds,
  createEntityHierarchyStateMap,
} from '../../model/entityHierarchy';
import type { Vector3Data } from '../../model/math';
import { collectPaintingLineLiftIndependentEntityIds } from '../../model/paintingLineLift';
import { createFolderEntity, type SceneDocument } from '../../model/SceneDocument';
import {
  createModelLengthUnitInfo,
  type ModelSourceLengthUnit,
} from '../../model/sceneUnits';
import { hasModelDataDrivenMotionKey } from '../../model/telemetryBinding';

export interface ModelTextureTelemetryItem {
  name?: string;
  url?: string;
  width: number;
  height: number;
  format?: string;
  isKtx2?: boolean;
  estimatedBytes?: number;
}

export interface ModelEntityRuntimeTelemetry {
  vertexCount?: number;
  triangleCount?: number;
  subMeshCount?: number;
  materialCount?: number;
  duplicateMaterialCount?: number;
  textures?: readonly ModelTextureTelemetryItem[];
  worldBounds?: {
    min: Vector3Data;
    max: Vector3Data;
    size: Vector3Data;
    center: Vector3Data;
  };
  pivotOffsetMeters?: number;
  sourceDensity?: SourceModelDensity;
}

export interface ModelRuntimeTelemetrySnapshot {
  entities?: Readonly<Record<string, ModelEntityRuntimeTelemetry>>;
  modelCache?: {
    readonlyGeometrySharingEnabled?: boolean;
    sharedGeometryCloneCount?: number;
    sharedMaterialCloneCount?: number;
    capabilityFallbackCount?: number;
  };
}

export interface AuditModelOptimizationOptions {
  scene: SceneDocument;
  scope?: 'selected' | 'scene';
  selectedEntityIds?: readonly string[];
  entityIds?: readonly string[];
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  reportId?: string;
}

export type ModelOptimizationSafeActionKind =
  | 'normalize_thin_instances'
  | 'normalize_unit_scale'
  | 'group_duplicate_models'
  | 'clean_redundant_array_markers';

export interface ModelOptimizationActionRequest {
  actionKind: ModelOptimizationSafeActionKind;
  targetEntityIds?: readonly string[];
  folderName?: string;
}

export interface ModelOptimizationActionChangeItem {
  entityId: string;
  entityName: string;
  detail: string;
}

export interface ModelOptimizationActionPreview {
  valid: boolean;
  actionKind: ModelOptimizationSafeActionKind;
  title: string;
  summary: string;
  affectedEntityIds: string[];
  estimatedDrawCallReduction: number;
  changes: ModelOptimizationActionChangeItem[];
  warnings: string[];
  frozenRequest: ModelOptimizationActionRequest;
}

export interface ModelOptimizationAuditResult {
  card: ModelOptimizationReportCardPayload;
  auditedEntityIds: string[];
}

export const MODEL_OPTIMIZATION_TOOL_NAMES = {
  diagnose: 'diagnose_model_optimization',
  previewAction: 'preview_model_optimization_action',
  applyAction: 'apply_model_optimization_action',
} as const;

const SEVERITY_ORDER: Record<OptimizationSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
  info: 3,
};

const SMALL_HIGH_POLY_MAX_SIZE_METERS = 0.5;
const SMALL_HIGH_POLY_TRIANGLE_LIMIT = 20_000;
const DENSE_TRIANGLES_PER_SQM_LIMIT = 200_000;
const HIGH_TRIANGLE_THRESHOLD = 100_000;
const MEDIUM_TRIANGLE_THRESHOLD = 30_000;
const HIGH_SUBMESH_THRESHOLD = 48;
const MEDIUM_SUBMESH_THRESHOLD = 16;
const HIGH_MATERIAL_THRESHOLD = 24;
const MEDIUM_MATERIAL_THRESHOLD = 10;
const HIGH_TEXTURE_DIMENSION = 4096;
const MEDIUM_TEXTURE_DIMENSION = 2048;
const FAR_ORIGIN_WARNING_METERS = 10_000;

interface UnitScaleEquivalence {
  entityId: string;
  entityName: string;
  fromUnit: ModelSourceLengthUnit;
  toUnit: ModelSourceLengthUnit;
  toUnitScaleToMeters: number;
  previousScale: Vector3Data;
}

function createReportId(prefix: string): string {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${randomPart}`;
}

function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function extractResourceKey(modelAsset: ModelAssetComponent): string {
  if (modelAsset.dataPlatformModel) {
    const identity = modelAsset.dataPlatformModel;
    return `dp:${identity.kind}:${identity.resourceId}:${identity.modelPath.toLowerCase()}`;
  }
  const raw = (modelAsset.sourceUrl || modelAsset.sourcePath || '').trim();
  return raw.replace(/\\/g, '/').split(/[?#]/, 1)[0].toLowerCase();
}

function extractModelLabel(modelAsset: ModelAssetComponent, fallbackName: string): string {
  const raw = (modelAsset.sourcePath || modelAsset.sourceUrl || '').trim();
  if (!raw) return fallbackName;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // 非法百分号编码保持原文本提取文件名。
  }
  const normalized = decoded.replace(/\\/g, '/').split(/[?#]/, 1)[0];
  const fileName = normalized.slice(normalized.lastIndexOf('/') + 1);
  return fileName || fallbackName;
}

function collectBuiltInSlotHostEntityIds(scene: SceneDocument): Set<string> {
  const hostIds = new Set<string>();
  for (const entityId of scene.entityIds) {
    const hostId = scene.entities[entityId]?.components.locator?.builtInBinding?.hostEntityId;
    if (hostId) hostIds.add(hostId);
  }
  return hostIds;
}

function resolveAuditedModelEntities(
  options: AuditModelOptimizationOptions,
): { scope: 'selected' | 'scene'; entities: Entity[] } {
  const { scene } = options;
  if (options.entityIds && options.entityIds.length > 0) {
    const seen = new Set<string>();
    const list: Entity[] = [];
    for (const rawId of options.entityIds) {
      const entity = scene.entities[rawId];
      if (!entity || seen.has(entity.id)) continue;
      if (entity.isFolder) {
        for (const childId of collectFolderRuntimeEntityIds(scene.entities, entity.id)) {
          const child = scene.entities[childId];
          if (child?.components.modelAsset && !seen.has(child.id)) {
            seen.add(child.id);
            list.push(child);
          }
        }
      } else if (entity.components.modelAsset) {
        seen.add(entity.id);
        list.push(entity);
      }
    }
    return { scope: options.scope ?? 'selected', entities: list };
  }

  const explicitSelected =
    options.selectedEntityIds && options.selectedEntityIds.length > 0
      ? options.selectedEntityIds
      : scene.selectedEntityId
        ? [scene.selectedEntityId]
        : [];

  if (options.scope === 'selected') {
    const seen = new Set<string>();
    const list: Entity[] = [];
    for (const selectedId of explicitSelected) {
      const entity = scene.entities[selectedId];
      if (!entity) continue;
      if (entity.isFolder) {
        for (const childId of collectFolderRuntimeEntityIds(scene.entities, entity.id)) {
          const child = scene.entities[childId];
          if (child?.components.modelAsset && !seen.has(child.id)) {
            seen.add(child.id);
            list.push(child);
          }
        }
      } else if (entity.components.modelAsset && !seen.has(entity.id)) {
        seen.add(entity.id);
        list.push(entity);
      }
    }
    return { scope: 'selected', entities: list };
  }

  const allModels: Entity[] = [];
  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    if (entity?.components.modelAsset) {
      allModels.push(entity);
    }
  }
  return { scope: 'scene', entities: allModels };
}

function isTextureCompressedKtx2(tex: ModelTextureTelemetryItem): boolean {
  if (tex.isKtx2 === true) return true;
  const format = (tex.format ?? '').toLowerCase();
  if (format.includes('ktx2') || format.includes('basisu') || format.includes('astc') || format.includes('bc7')) {
    return true;
  }
  const url = (tex.url ?? tex.name ?? '').toLowerCase().split(/[?#]/, 1)[0];
  return url.endsWith('.ktx2');
}

function estimateUncompressedTextureVramBytes(tex: ModelTextureTelemetryItem): number {
  if (typeof tex.estimatedBytes === 'number' && Number.isFinite(tex.estimatedBytes) && tex.estimatedBytes > 0) {
    return tex.estimatedBytes;
  }
  const pixels = Math.max(0, tex.width) * Math.max(0, tex.height);
  // RGBA8 4 bytes/pixel * 1.333 mipmap 链估算（仅按纹理尺寸作资源形状估算，不冒充驱动实测显存）。
  return Math.round(pixels * 4 * (4 / 3));
}

function detectEquivalenceUnitScaleFix(
  entity: Entity,
  isLockedInHierarchy: boolean,
): UnitScaleEquivalence | null {
  if (isLockedInHierarchy) return null;
  const modelAsset = entity.components.modelAsset;
  if (!modelAsset) return null;
  const { x, y, z } = entity.components.transform.scale;
  if (![x, y, z].every((n) => Number.isFinite(n) && n > 0)) return null;

  const nearlyEqual = (value: number, target: number, eps: number): boolean =>
    Math.abs(value - target) <= eps;

  if (
    modelAsset.lengthUnit === 'meter' &&
    nearlyEqual(x, 0.001, 1e-6) &&
    nearlyEqual(y, 0.001, 1e-6) &&
    nearlyEqual(z, 0.001, 1e-6)
  ) {
    const info = createModelLengthUnitInfo('millimeter');
    return {
      entityId: entity.id,
      entityName: entity.name,
      fromUnit: 'meter',
      toUnit: info.lengthUnit,
      toUnitScaleToMeters: info.unitScaleToMeters,
      previousScale: { x, y, z },
    };
  }

  if (
    modelAsset.lengthUnit === 'meter' &&
    nearlyEqual(x, 0.01, 1e-5) &&
    nearlyEqual(y, 0.01, 1e-5) &&
    nearlyEqual(z, 0.01, 1e-5)
  ) {
    const info = createModelLengthUnitInfo('centimeter');
    return {
      entityId: entity.id,
      entityName: entity.name,
      fromUnit: 'meter',
      toUnit: info.lengthUnit,
      toUnitScaleToMeters: info.unitScaleToMeters,
      previousScale: { x, y, z },
    };
  }

  if (
    modelAsset.lengthUnit === 'millimeter' &&
    nearlyEqual(x, 1000, 1e-3) &&
    nearlyEqual(y, 1000, 1e-3) &&
    nearlyEqual(z, 1000, 1e-3)
  ) {
    const info = createModelLengthUnitInfo('meter');
    return {
      entityId: entity.id,
      entityName: entity.name,
      fromUnit: 'millimeter',
      toUnit: info.lengthUnit,
      toUnitScaleToMeters: info.unitScaleToMeters,
      previousScale: { x, y, z },
    };
  }

  if (
    modelAsset.lengthUnit === 'centimeter' &&
    nearlyEqual(x, 100, 1e-3) &&
    nearlyEqual(y, 100, 1e-3) &&
    nearlyEqual(z, 100, 1e-3)
  ) {
    const info = createModelLengthUnitInfo('meter');
    return {
      entityId: entity.id,
      entityName: entity.name,
      fromUnit: 'centimeter',
      toUnit: info.lengthUnit,
      toUnitScaleToMeters: info.unitScaleToMeters,
      previousScale: { x, y, z },
    };
  }

  return null;
}

/**
 * L0 模型优化方案诊断顾问：
 * 结合 SceneDocument 权威模型组件、editModeModelThinInstances 真实合批规则与可选运行时几何/材质/纹理遥测快照，
 * 输出按严重级别排序的结构化发现、编辑器内安全动作（L1/L2 可撤销）及资产/DIST 管线建议。
 * 严格遵守红线：绝不编造任何虚假“健康分”！
 */
export function auditModelOptimization(
  options: AuditModelOptimizationOptions,
): ModelOptimizationAuditResult {
  const { scene, runtimeTelemetry } = options;
  const { scope, entities } = resolveAuditedModelEntities(options);
  const auditedSet = new Set(entities.map((entity) => entity.id));
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);

  const findings: OptimizationFindingItem[] = [];
  const inEditorActions: OptimizationSafeActionDescriptor[] = [];
  const pipelineRecommendationSet = new Set<string>();

  let hasVertexTelemetry = false;
  let totalVertices = 0;
  let hasTriangleTelemetry = false;
  let totalTriangles = 0;
  let hasSubMeshTelemetry = false;
  let totalSubMeshes = 0;
  let hasMaterialTelemetry = false;
  let totalMaterials = 0;

  const uniqueTextures = new Map<string, ModelTextureTelemetryItem>();
  const uncompressedOversizedEntities: string[] = [];
  let estimatedVramReductionBytes = 0;
  let estimatedSubMeshDrawCallSavings = 0;

  let unitScaleAnomalies = 0;
  const equivalenceFixes: UnitScaleEquivalence[] = [];

  for (const entity of entities) {
    const modelAsset = entity.components.modelAsset!;
    const telemetry = runtimeTelemetry?.entities?.[entity.id];
    const isLocked = hierarchyStates.get(entity.id)?.locked === true;

    // 1. 几何面数与小体积超高密度检查
    const triCount =
      telemetry?.triangleCount ??
      (telemetry?.sourceDensity?.triangles !== null ? telemetry?.sourceDensity?.triangles : undefined);
    const vertCount = telemetry?.vertexCount;

    if (typeof vertCount === 'number' && Number.isFinite(vertCount)) {
      hasVertexTelemetry = true;
      totalVertices += vertCount;
    }
    if (typeof triCount === 'number' && Number.isFinite(triCount)) {
      hasTriangleTelemetry = true;
      totalTriangles += triCount;
    }

    const boundsSize = telemetry?.worldBounds?.size;
    const maxBoundEdge = boundsSize
      ? Math.max(boundsSize.x, boundsSize.y, boundsSize.z)
      : undefined;
    const surfaceArea = boundsSize
      ? 2 * (boundsSize.x * boundsSize.y + boundsSize.y * boundsSize.z + boundsSize.z * boundsSize.x)
      : undefined;
    const triDensity =
      typeof triCount === 'number' && surfaceArea && surfaceArea > 1e-6
        ? triCount / surfaceArea
        : undefined;

    const isSmallHighPoly =
      (typeof triCount === 'number' &&
        maxBoundEdge !== undefined &&
        maxBoundEdge <= SMALL_HIGH_POLY_MAX_SIZE_METERS &&
        triCount > SMALL_HIGH_POLY_TRIANGLE_LIMIT) ||
      (triDensity !== undefined && triDensity > DENSE_TRIANGLES_PER_SQM_LIMIT) ||
      (telemetry?.sourceDensity?.findings.length ?? 0) > 0;

    if (isSmallHighPoly || (typeof triCount === 'number' && triCount >= MEDIUM_TRIANGLE_THRESHOLD)) {
      const severity: OptimizationSeverity =
        isSmallHighPoly || (triCount ?? 0) >= HIGH_TRIANGLE_THRESHOLD ? 'high' : 'medium';
      const sizeText = boundsSize
        ? `，世界包围盒 ${roundTo(boundsSize.x)}×${roundTo(boundsSize.y)}×${roundTo(boundsSize.z)} m`
        : '';
      const densityText =
        triDensity !== undefined ? `（面密度约 ${Math.round(triDensity).toLocaleString()} 面/m²）` : '';
      findings.push({
        id: `poly_density_${entity.id}`,
        severity,
        category: '几何面数与顶点密度',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: isSmallHighPoly
          ? `模型在小体积范围内承载了极高三角面密度${sizeText}${densityText}，易造成光栅化微三角过载。`
          : `单模型三角面数较高${sizeText}，多实例叠加时将显著推高顶点处理与内存驻留。`,
        metricText: `${(triCount ?? 0).toLocaleString()} 三角面${typeof vertCount === 'number' ? ` / ${vertCount.toLocaleString()} 顶点` : ''}`,
        recommendation:
          '在 DCC 工具中清理内部不可见螺栓/倒角细件并烘焙法线贴图，导出 GLB 时启用 Meshopt (EXT_meshopt_compression) 或 Draco 几何压缩。',
        actionKind: 'asset_pipeline',
      });
      pipelineRecommendationSet.add(
        '高密度 GLB 资产建议在离线管线运行 `npm run report:model-density` 定位小体积高面网格，做减面烘焙并使用 Meshopt/Draco 压缩。',
      );
    }

    // 2. SubMesh 与材质拆分检查
    if (typeof telemetry?.subMeshCount === 'number' && Number.isFinite(telemetry.subMeshCount)) {
      hasSubMeshTelemetry = true;
      totalSubMeshes += telemetry.subMeshCount;
    }
    if (typeof telemetry?.materialCount === 'number' && Number.isFinite(telemetry.materialCount)) {
      hasMaterialTelemetry = true;
      totalMaterials += telemetry.materialCount;
    }

    const subMeshes = telemetry?.subMeshCount ?? 0;
    const materials = telemetry?.materialCount ?? 0;
    const duplicateMats = telemetry?.duplicateMaterialCount ?? 0;
    if (
      subMeshes >= MEDIUM_SUBMESH_THRESHOLD ||
      materials >= MEDIUM_MATERIAL_THRESHOLD ||
      duplicateMats >= 2
    ) {
      const severity: OptimizationSeverity =
        subMeshes >= HIGH_SUBMESH_THRESHOLD || materials >= HIGH_MATERIAL_THRESHOLD
          ? 'high'
          : 'medium';
      const savings = Math.max(1, subMeshes - Math.max(1, Math.min(materials || 1, 4)));
      estimatedSubMeshDrawCallSavings += savings;
      const hasExternalScripts = (modelAsset.scriptAssets?.length ?? 0) > 0;

      findings.push({
        id: `submesh_material_${entity.id}`,
        severity,
        category: '子网格与材质拆分',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: `单模型包含 ${subMeshes || '多个'} 个 SubMesh 与 ${materials || '多个'} 个独立材质${duplicateMats > 0 ? `（含 ${duplicateMats} 个属性重复材质）` : ''}，导致单实例需要多次 Draw Call 提交。`,
        metricText: `${subMeshes} SubMeshes / ${materials} Materials${duplicateMats > 0 ? ` / ${duplicateMats} 重复材质` : ''}`,
        recommendation: hasExternalScripts
          ? '合并静态同材质部件；若模型脚本需在初始化时克隆材质，请使用 `zending-3d-runtime` 的 `cloneDetachedModelMaterial` 避免反复扫描全场 SubMesh。'
          : '在建模阶段合并同材质静态网格与纹理图集；无脚本且无动画的纯静态模型包可核验声明 `runtimeCapabilities.materials = "shared-readonly"`。',
        actionKind: 'asset_pipeline',
      });
      if (hasExternalScripts) {
        pipelineRecommendationSet.add(
          '带外置脚本且在 `onStart` 克隆 PBR/StandardMaterial 的模型，推荐使用 `cloneDetachedModelMaterial(material, material.clone, name)` 消除材质初始化期间的重复 SubMesh dirty 扫描。',
        );
      } else {
        pipelineRecommendationSet.add(
          '无外置脚本与动画的静态模型可在 DCC 合并同材质网格，或在源包与 glTF extras 同步核验声明只读材质/几何能力。',
        );
      }
    }

    // 3. 纹理压缩与分辨率检查 (PNG/JPG vs KTX2)
    if (telemetry?.textures && telemetry.textures.length > 0) {
      let entityOversizedCount = 0;
      let entityVramSaveBytes = 0;
      let maxTexSide = 0;
      for (let i = 0; i < telemetry.textures.length; i += 1) {
        const tex = telemetry.textures[i];
        const texKey = `${entity.id}:${tex.url ?? tex.name ?? i}:${tex.width}x${tex.height}`;
        uniqueTextures.set(texKey, tex);

        const maxSide = Math.max(tex.width, tex.height);
        if (!isTextureCompressedKtx2(tex) && maxSide >= MEDIUM_TEXTURE_DIMENSION) {
          entityOversizedCount += 1;
          maxTexSide = Math.max(maxTexSide, maxSide);
          const rawBytes = estimateUncompressedTextureVramBytes(tex);
          // KTX2 BasisU GPU 压缩格式（BC7/ASTC/ETC2）相比未压缩 RGBA8 + Mip 约节省 75% 驻留字节。
          entityVramSaveBytes += Math.round(rawBytes * 0.75);
        }
      }

      if (entityOversizedCount > 0) {
        uncompressedOversizedEntities.push(entity.id);
        estimatedVramReductionBytes += entityVramSaveBytes;
        const severity: OptimizationSeverity =
          maxTexSide >= HIGH_TEXTURE_DIMENSION ? 'high' : 'medium';
        findings.push({
          id: `texture_ktx2_${entity.id}`,
          severity,
          category: '纹理分辨率与 KTX2 压缩',
          targetEntityIds: [entity.id],
          targetLabel: `${entity.name} (${modelAsset.assetCode})`,
          detail: `检测到 ${entityOversizedCount} 张未采用 KTX2 硬件压缩的大尺寸贴图（最大边长 ${maxTexSide}px），解码后将以完整 RGBA8 驻留 GPU 显存。`,
          metricText: `${entityOversizedCount} 张非 KTX2 大图（预计可省 ~${roundTo(entityVramSaveBytes / (1024 * 1024), 2)} MiB）`,
          recommendation:
            '使用 `KHR_texture_basisu` (KTX2) 离线转码（法线/金属粗糙度用 UASTC，漫反射可用 ETC1S/UASTC），并将次要部件贴图上限控制在 1024–2048px。',
          actionKind: 'asset_pipeline',
        });
        pipelineRecommendationSet.add(
          '对 >=2048px 的 PNG/JPEG 材质贴图使用 KTX2 (`KHR_texture_basisu`) 管线预压缩，利用项目内置本地 KTX2 Worker 池解码并减少约 75% 纹理显存占用。',
        );
      }
    }

    // 4. 单位错配、负缩放镜像与非均匀拉伸畸变检查
    const scale = entity.components.transform.scale;
    const absX = Math.abs(scale.x);
    const absY = Math.abs(scale.y);
    const absZ = Math.abs(scale.z);
    const maxAbs = Math.max(absX, absY, absZ);
    const minAbs = Math.min(absX, absY, absZ);
    const hasNegativeOrZeroScale = scale.x <= 0 || scale.y <= 0 || scale.z <= 0;
    const isExtremeUnitMismatch = maxAbs >= 100 || (minAbs > 0 && minAbs <= 0.01);
    const nonUniformRatio = minAbs > 1e-9 ? maxAbs / minAbs : Infinity;
    const isParametricDistorted =
      Boolean(modelAsset.parameterConfig) && nonUniformRatio >= 2 && !isExtremeUnitMismatch;
    const isSevereNonUniform = nonUniformRatio >= 5 && !isExtremeUnitMismatch;

    if (hasNegativeOrZeroScale) {
      unitScaleAnomalies += 1;
      findings.push({
        id: `scale_negative_${entity.id}`,
        severity: 'high',
        category: '模型单位与缩放异常',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: `实体存在非正/负向镜像缩放 (${roundTo(scale.x, 4)}, ${roundTo(scale.y, 4)}, ${roundTo(scale.z, 4)})，会导致三角面绕序与法线翻转，影响阴影及 Cycles 光照展开。`,
        metricText: `scale = (${roundTo(scale.x, 3)}, ${roundTo(scale.y, 3)}, ${roundTo(scale.z, 3)})`,
        recommendation:
          '避免使用负数 Transform.scale 做镜像摆放；如需对称件请在建模软件应用变换并修正法线朝向，或通过旋转摆放。',
        actionKind: 'asset_pipeline',
      });
    } else if (isExtremeUnitMismatch) {
      unitScaleAnomalies += 1;
      const fix = detectEquivalenceUnitScaleFix(entity, isLocked);
      if (fix) {
        equivalenceFixes.push(fix);
      }
      findings.push({
        id: `scale_unit_mismatch_${entity.id}`,
        severity: 'high',
        category: '模型单位与缩放异常',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: `源单位声明为 ${modelAsset.lengthUnit} (换算系数 ${modelAsset.unitScaleToMeters})，但实体 Transform.scale 为 (${scale.x}, ${scale.y}, ${scale.z})，存在典型的毫米/厘米与米制错配。`,
        metricText: `lengthUnit=${modelAsset.lengthUnit}, scale=(${scale.x}, ${scale.y}, ${scale.z})`,
        recommendation: fix
          ? `可执行编辑器内安全归一动作：将源单位修正为 ${fix.toUnit} (${fix.toUnitScaleToMeters}) 并将 Transform.scale 归为 (1, 1, 1)，世界米制尺寸保持完全不变。`
          : '核对 GLB 建模导出单位（本编辑器场景严格采用 1.0 = 1 米），避免使用 <=0.01 或 >=100 的极端 Transform 缩放补偿。',
        actionKind: fix ? 'in_editor_safe' : 'asset_pipeline',
      });
    } else if (isParametricDistorted || isSevereNonUniform) {
      unitScaleAnomalies += 1;
      findings.push({
        id: `scale_non_uniform_${entity.id}`,
        severity: 'medium',
        category: '模型单位与缩放异常',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: isParametricDistorted
          ? `该参数化模型被施加了非均匀 Transform.scale（轴向比 ${roundTo(nonUniformRatio, 2)}:1），会导致立柱、滚筒或导轨截面产生几何拉伸变形。`
          : `实体存在较大非均匀缩放（轴向比 ${roundTo(nonUniformRatio, 2)}:1），可能引起法线矩阵非正交与纹理平铺拉伸。`,
        metricText: `scale = (${roundTo(scale.x, 3)}, ${roundTo(scale.y, 3)}, ${roundTo(scale.z, 3)})`,
        recommendation: isParametricDistorted
          ? '请将 Transform.scale 恢复为 (1, 1, 1)，改用「模型参数化调整」精确修改米制长/宽/高参数。'
          : '优先在模型包或参数化工作台中使用分段伸缩规则（stretch）调整尺寸，减少非均匀整体缩放。',
        actionKind: 'asset_pipeline',
      });
    }

    // 5. 轴心偏移 (Pivot / Bounds Offset) 与超大坐标检查
    const pos = entity.components.transform.position;
    const originDistance = Math.hypot(pos.x, pos.y, pos.z);
    const boundsDiagonal = boundsSize
      ? Math.hypot(boundsSize.x, boundsSize.y, boundsSize.z)
      : 0;
    const computedPivotOffset =
      typeof telemetry?.pivotOffsetMeters === 'number'
        ? telemetry.pivotOffsetMeters
        : telemetry?.worldBounds
          ? Math.hypot(
              telemetry.worldBounds.center.x - pos.x,
              telemetry.worldBounds.center.y - pos.y,
              telemetry.worldBounds.center.z - pos.z,
            )
          : 0;

    if (computedPivotOffset > Math.max(5, boundsDiagonal * 1.5)) {
      findings.push({
        id: `pivot_offset_${entity.id}`,
        severity: 'medium',
        category: '轴心与包围盒偏移',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: `模型几何包围盒中心与实体坐标轴心偏移达 ${roundTo(computedPivotOffset, 2)} m，会影响 Gizmo 旋转中心、视锥裁剪与移动设备底盘软影贴合。`,
        metricText: `轴心偏移 ${roundTo(computedPivotOffset, 2)} m`,
        recommendation:
          '在 DCC 工具中将模型原点归零到几何底面中心（动态设备保持底面贴近局部 Y = 0）后重新导出 GLB。',
        actionKind: 'asset_pipeline',
      });
    }

    if (originDistance > FAR_ORIGIN_WARNING_METERS) {
      findings.push({
        id: `far_origin_${entity.id}`,
        severity: 'medium',
        category: '大坐标精度风险',
        targetEntityIds: [entity.id],
        targetLabel: `${entity.name} (${modelAsset.assetCode})`,
        detail: `实体位于距世界原点 ${roundTo(originDistance, 1)} m 处（超过 ${FAR_ORIGIN_WARNING_METERS} m），GPU Float32 顶点矩阵运算易出现画面抖动与阴影带纹。`,
        metricText: `距原点 ${roundTo(originDistance, 1)} m`,
        recommendation:
          '将厂区/园区整体布局居中平移至世界原点 (0, 0, 0) 附近，与 CAD 导入稳健居中原点对齐。',
        actionKind: 'asset_pipeline',
      });
    }
  }

  // 6. 重复 modelAsset 摆放与 ThinInstance 合批资格精确审计（对齐 editModeModelThinInstances.ts）
  const groupsByResource = new Map<string, Entity[]>();
  for (const entity of entities) {
    const modelAsset = entity.components.modelAsset!;
    const key = extractResourceKey(modelAsset);
    const list = groupsByResource.get(key) ?? [];
    list.push(entity);
    groupsByResource.set(key, list);
  }

  const thinPlan = createEditModeModelThinInstancePlan(scene);
  const slotHostIds = collectBuiltInSlotHostEntityIds(scene);
  const alarmIds = collectAlarmIndependentEntityIds(scene);
  const effectTargetIds = collectDigitalTwinEffectTargetIds(scene);
  const liftIndependentIds = collectPaintingLineLiftIndependentEntityIds(scene);

  let duplicateAssetGroups = 0;
  const thinInstanceCandidateIds: string[] = [];
  const staleArrayMarkerIds: string[] = [];
  const rootScatterEntitiesToGroup: Entity[] = [];
  let thinInstanceDrawCallSavings = 0;

  for (const group of groupsByResource.values()) {
    if (group.length >= 2) {
      duplicateAssetGroups += 1;
    }

    const groupThinCandidates: Entity[] = [];
    const groupBlockedReasons = new Set<string>();
    let groupAlreadyThinCount = 0;
    let groupHasUnverifiedScript = false;
    let groupHasReadonlyGeometry = false;

    for (const entity of group) {
      if (!auditedSet.has(entity.id)) continue;
      const modelAsset = entity.components.modelAsset!;
      const currentInstanceSource = entity.components.modelArrayInstance?.sourceEntityId ?? null;
      const plannedInstanceSource =
        thinPlan.entities[entity.id]?.components.modelArrayInstance?.sourceEntityId ?? null;

      if (plannedInstanceSource) {
        if (currentInstanceSource !== plannedInstanceSource) {
          groupThinCandidates.push(entity);
          thinInstanceCandidateIds.push(entity.id);
          const subMeshFactor = runtimeTelemetry?.entities?.[entity.id]?.subMeshCount ?? 1;
          thinInstanceDrawCallSavings += Math.max(1, subMeshFactor);
        } else {
          groupAlreadyThinCount += 1;
        }
      } else {
        if (currentInstanceSource !== null || entity.components.modelArray) {
          staleArrayMarkerIds.push(entity.id);
        }
        if (group.length >= 2) {
          if (hasModelDataDrivenMotionKey(modelAsset.dataDrivenConfig)) {
            groupBlockedReasons.add('声明了 dataDriven.motion 动态机构驱动');
          }
          const thinReason = resolveEditModeModelThinInstanceReason(modelAsset);
          if (thinReason === null && (modelAsset.scriptAssets?.length ?? 0) > 0) {
            groupBlockedReasons.add('挂载了未纳入编辑态静态合批白名单的外置 .ts 脚本');
            groupHasUnverifiedScript = true;
          }
          if (modelAsset.runtimeCapabilities?.geometry === 'shared-readonly') {
            groupHasReadonlyGeometry = true;
          }
          if (entity.childrenIds.length > 0) {
            groupBlockedReasons.add('节点挂载了子层级实体');
          }
          if (slotHostIds.has(entity.id)) {
            groupBlockedReasons.add('作为内置货格绑定宿主');
          }
          if (alarmIds.has(entity.id)) {
            groupBlockedReasons.add('被报警管理器引用为独立外观目标');
          }
          if (effectTargetIds.has(entity.id)) {
            groupBlockedReasons.add('被数字孪生特效绑定为独立目标');
          }
          if (liftIndependentIds.has(entity.id)) {
            groupBlockedReasons.add('属于涂装线提升机独立驱动实例');
          }
        }
      }
    }

    const sampleModel = group[0].components.modelAsset!;
    const assetLabel = extractModelLabel(sampleModel, group[0].name);

    if (groupThinCandidates.length > 0) {
      findings.push({
        id: `thin_candidates_${group[0].id}`,
        severity: groupThinCandidates.length >= 8 ? 'high' : 'medium',
        category: '重复模型 ThinInstance 合批',
        targetEntityIds: groupThinCandidates.map((item) => item.id),
        targetLabel: `${assetLabel}（共 ${group.length} 个实例）`,
        detail: `检测到 ${groupThinCandidates.length} 个满足编辑态合批规则（无外置脚本或已认证参数化脚本）的重复模型尚未写入归一化的 modelArrayInstance 合批关系。`,
        metricText: `${groupThinCandidates.length} 个可合批副本`,
        recommendation:
          '可执行编辑器内安全合批归一动作（写入持久化的 modelArrayInstance 直接渲染源引用，保留各实体名称、资产编号、Transform 与单步撤销能力）。',
        actionKind: 'in_editor_safe',
      });
    } else if (group.length >= 2 && groupAlreadyThinCount === 0 && groupBlockedReasons.size > 0) {
      const reasonsText = [...groupBlockedReasons].join('、');
      findings.push({
        id: `thin_ineligible_${group[0].id}`,
        severity: group.length >= 10 && !groupHasReadonlyGeometry ? 'medium' : 'info',
        category: '重复模型实例化与几何共享边界',
        targetEntityIds: group.map((item) => item.id),
        targetLabel: `${assetLabel}（共 ${group.length} 个实例）`,
        detail: `该组重复模型因「${reasonsText}」按引擎隔离契约保持独立节点，不进入自动 ThinInstance 合批${groupHasReadonlyGeometry ? '（当前已声明 shared-readonly 只读几何共享）' : ''}。`,
        metricText: `${group.length} 个独立实例`,
        recommendation:
          groupHasUnverifiedScript && !groupHasReadonlyGeometry
            ? '若确认外置脚本在全生命周期绝不改写顶点缓冲，可通过 `npm run declare:model-readonly -- --scene "<场景>" --entity "<实体ID>" --output "<新包目录>" --acknowledge-readonly-geometry` 生成只读 Geometry 共享候选包（禁止仅改 scene 字段）。'
            : '保持独立运行时实例以保护运动遥测、内置货格与特效材质隔离。',
        actionKind: 'asset_pipeline',
      });
      if (groupHasUnverifiedScript && !groupHasReadonlyGeometry) {
        pipelineRecommendationSet.add(
          '对重复摆放且带外置脚本、但不改写顶点数据的模型，可使用 `npm run declare:model-readonly` 生成经过双端（meta.json + glTF extras）SHA-256 校验的 `geometry: "shared-readonly"` 候选包以降低克隆内存。',
        );
      }
    }

    const ungroupedUnlockedRoots = group.filter(
      (item) =>
        item.parentId === null &&
        !item.composition &&
        hierarchyStates.get(item.id)?.locked !== true,
    );
    if (ungroupedUnlockedRoots.length >= 4) {
      rootScatterEntitiesToGroup.push(...ungroupedUnlockedRoots);
    }
  }

  if (staleArrayMarkerIds.length > 0) {
    findings.push({
      id: 'stale_array_markers',
      severity: 'medium',
      category: '失效阵列/合批引用清理',
      targetEntityIds: staleArrayMarkerIds,
      targetLabel: `${staleArrayMarkerIds.length} 个模型实体`,
      detail:
        '部分实体残留了失效的 modelArrayInstance（例如引用源已删除或源/实例已声明 motion 动态驱动），应在文档中清理回独立模型状态。',
      metricText: `${staleArrayMarkerIds.length} 个失效标记`,
      recommendation: '执行编辑器内「清理失效合批标记」动作，恢复规范独立实体声明。',
      actionKind: 'in_editor_safe',
    });
  }

  if (rootScatterEntitiesToGroup.length >= 4) {
    findings.push({
      id: 'ungrouped_duplicate_roots',
      severity: 'low',
      category: '层级组织与分组治理',
      targetEntityIds: rootScatterEntitiesToGroup.map((item) => item.id),
      targetLabel: `${rootScatterEntitiesToGroup.length} 个顶层重复模型`,
      detail:
        '多个同类重复模型直接散落在 Hierarchy 根层级，不利于按场景分组建立统一的光照动静分类规则与批量显隐管理。',
      metricText: `${rootScatterEntitiesToGroup.length} 个顶层未归组实例`,
      recommendation: '可执行编辑器内「同类重复模型自动归组」动作，收纳至新建文件夹。',
      actionKind: 'in_editor_safe',
    });
  }

  // 构建 L2 可确认的编辑器内安全动作描述符
  const writeFeatures: EditorAgentFeatureCode[] = ['agent.optimize', 'agent.tools.write'];

  if (thinInstanceCandidateIds.length > 0) {
    inEditorActions.push({
      actionId: 'action_normalize_thin_instances',
      title: '归一重复模型 ThinInstance 合批关系',
      summary: `为 ${thinInstanceCandidateIds.length} 个符合合批规则的重复模型建立持久化的 modelArrayInstance 源关联（支持 Ctrl+Z 单步撤销）。`,
      toolName: MODEL_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'normalize_thin_instances',
        targetEntityIds: thinInstanceCandidateIds,
      },
      targetCount: thinInstanceCandidateIds.length,
    });
  }

  if (equivalenceFixes.length > 0) {
    const fixIds = equivalenceFixes.map((item) => item.entityId);
    inEditorActions.push({
      actionId: 'action_normalize_unit_scale',
      title: '等价归一毫米/厘米错配缩放为标准米制',
      summary: `修正 ${fixIds.length} 个未锁定模型的源单位声明并将 Transform.scale 恢复为 (1, 1, 1)，世界米制尺寸保持 100% 不变（支持 Ctrl+Z 单步撤销）。`,
      toolName: MODEL_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'normalize_unit_scale',
        targetEntityIds: fixIds,
      },
      targetCount: fixIds.length,
    });
  }

  if (staleArrayMarkerIds.length > 0) {
    inEditorActions.push({
      actionId: 'action_clean_redundant_array_markers',
      title: '清理失效或冲突的合批实例标记',
      summary: `移除 ${staleArrayMarkerIds.length} 个实体的失效 modelArrayInstance / modelArray 残留引用（支持 Ctrl+Z 单步撤销）。`,
      toolName: MODEL_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'clean_redundant_array_markers',
        targetEntityIds: staleArrayMarkerIds,
      },
      targetCount: staleArrayMarkerIds.length,
    });
  }

  if (rootScatterEntitiesToGroup.length >= 4) {
    const groupIds = rootScatterEntitiesToGroup.map((item) => item.id);
    inEditorActions.push({
      actionId: 'action_group_duplicate_models',
      title: '归组顶层散落的同类重复模型',
      summary: `将 ${groupIds.length} 个顶层散落的重复模型收纳进新建分类文件夹，便于层级管理与分组光照规则配置（支持 Ctrl+Z 单步撤销）。`,
      toolName: MODEL_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'group_duplicate_models',
        targetEntityIds: groupIds,
        folderName: '重复模型归组',
      },
      targetCount: groupIds.length,
    });
  }

  if (runtimeTelemetry?.modelCache && (runtimeTelemetry.modelCache.capabilityFallbackCount ?? 0) > 0) {
    pipelineRecommendationSet.add(
      `运行时检测到 ${runtimeTelemetry.modelCache.capabilityFallbackCount} 次只读几何/材质能力准入回退（capabilityFallbackCount），请核对模型包 meta.json 与 glTF extras 的 configurationSha256 及脚本哈希是否同步更新。`,
    );
  }

  if (pipelineRecommendationSet.size === 0) {
    pipelineRecommendationSet.add(
      '保持场景米制契约（1.0 = 1m）；发布 DIST 包前对大尺寸贴图优先采用 KTX2，对无脚本静态高复用资产保持合批友好拓扑。',
    );
  }

  findings.sort((left, right) => {
    const diff = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    return diff !== 0 ? diff : left.id.localeCompare(right.id);
  });

  const totalEstimatedDrawCallReduction =
    thinInstanceDrawCallSavings + estimatedSubMeshDrawCallSavings;
  const estimatedVramReductionMb =
    estimatedVramReductionBytes > 0
      ? roundTo(estimatedVramReductionBytes / (1024 * 1024), 2)
      : undefined;

  const highCount = findings.filter((item) => item.severity === 'high').length;
  const mediumCount = findings.filter((item) => item.severity === 'medium').length;

  const summary =
    entities.length === 0
      ? scope === 'selected'
        ? '当前未选中包含 modelAsset 的模型实体；请先选中目标模型或切换为全场景模型审计。'
        : '当前场景暂无导入的 modelAsset 模型实体。'
      : findings.length === 0
        ? `已审计 ${entities.length} 个模型实例，未检出明显几何、材质、纹理、合批或单位缩放异常。`
        : `已审计 ${entities.length} 个模型实例，检出 ${findings.length} 项优化发现（高优 ${highCount} 项、中优 ${mediumCount} 项），提供 ${inEditorActions.length} 项编辑器内安全可撤销优化动作。`;

  const card: ModelOptimizationReportCardPayload = {
    cardType: 'model_optimization_report',
    reportId: options.reportId ?? createReportId('model_opt'),
    title: scope === 'selected' ? '选中模型优化方案诊断报告' : '全场景模型资产优化方案诊断报告',
    summary,
    scope,
    auditedModelCount: entities.length,
    metrics: {
      ...(hasVertexTelemetry ? { totalVertices } : {}),
      ...(hasTriangleTelemetry ? { totalTriangles } : {}),
      ...(hasSubMeshTelemetry ? { totalSubMeshes } : {}),
      ...(hasMaterialTelemetry ? { totalMaterials } : {}),
      ...(uniqueTextures.size > 0 ? { totalTextures: uniqueTextures.size } : {}),
      duplicateAssetGroups,
      thinInstanceCandidates: thinInstanceCandidateIds.length,
      unitScaleAnomalies,
      ...(totalEstimatedDrawCallReduction > 0
        ? { estimatedDrawCallReduction: totalEstimatedDrawCallReduction }
        : {}),
      ...(estimatedVramReductionMb !== undefined ? { estimatedVramReductionMb } : {}),
    },
    findings,
    inEditorActions,
    pipelineRecommendations: [...pipelineRecommendationSet],
  };

  return {
    card,
    auditedEntityIds: entities.map((entity) => entity.id),
  };
}

function computeModelOptimizationSceneMutation(
  scene: SceneDocument,
  request: ModelOptimizationActionRequest,
  deterministicFolderId?: string,
): {
  nextScene: SceneDocument;
  changes: ModelOptimizationActionChangeItem[];
  warnings: string[];
  estimatedDrawCallReduction: number;
  title: string;
  resolvedFolderId?: string;
} {
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);
  const targetSet =
    request.targetEntityIds && request.targetEntityIds.length > 0
      ? new Set(request.targetEntityIds)
      : null;

  const changes: ModelOptimizationActionChangeItem[] = [];
  const warnings: string[] = [];

  if (request.actionKind === 'normalize_thin_instances') {
    const persisted = createPersistedModelThinInstanceScene(scene);
    const entities: Record<string, Entity> = { ...scene.entities };
    let changed = false;

    for (const entityId of scene.entityIds) {
      if (targetSet && !targetSet.has(entityId)) continue;
      const before = scene.entities[entityId];
      const after = persisted.entities[entityId];
      if (!before || !after || before === after) continue;
      const beforeSource = before.components.modelArrayInstance?.sourceEntityId ?? null;
      const afterSource = after.components.modelArrayInstance?.sourceEntityId ?? null;
      if (afterSource && beforeSource !== afterSource) {
        entities[entityId] = after;
        changed = true;
        changes.push({
          entityId,
          entityName: before.name,
          detail: `绑定合批渲染源 -> ${scene.entities[afterSource]?.name ?? afterSource}`,
        });
      }
    }

    return {
      nextScene: changed ? { ...scene, entities } : scene,
      changes,
      warnings,
      estimatedDrawCallReduction: changes.length,
      title: '归一重复模型 ThinInstance 合批关系',
    };
  }

  if (request.actionKind === 'clean_redundant_array_markers') {
    const thinPlan = createEditModeModelThinInstancePlan(scene);
    const entities: Record<string, Entity> = { ...scene.entities };
    let changed = false;

    for (const entityId of scene.entityIds) {
      if (targetSet && !targetSet.has(entityId)) continue;
      const before = scene.entities[entityId];
      if (!before) continue;
      if (hierarchyStates.get(entityId)?.locked === true) {
        warnings.push(`跳过已锁定实体：${before.name}`);
        continue;
      }
      const plannedSource =
        thinPlan.entities[entityId]?.components.modelArrayInstance?.sourceEntityId ?? null;
      const hasStaleInstance =
        Boolean(before.components.modelArrayInstance) && plannedSource === null;
      const hasLegacyArray = Boolean(before.components.modelArray);

      if (hasStaleInstance || hasLegacyArray) {
        const nextComponents = { ...before.components };
        delete nextComponents.modelArrayInstance;
        delete nextComponents.modelArray;
        entities[entityId] = {
          ...before,
          components: nextComponents,
        };
        changed = true;
        changes.push({
          entityId,
          entityName: before.name,
          detail: '已移除失效的 modelArrayInstance / modelArray 标记，恢复独立渲染声明',
        });
      }
    }

    return {
      nextScene: changed ? { ...scene, entities } : scene,
      changes,
      warnings,
      estimatedDrawCallReduction: 0,
      title: '清理失效合批实例标记',
    };
  }

  if (request.actionKind === 'normalize_unit_scale') {
    const entities: Record<string, Entity> = { ...scene.entities };
    let changed = false;

    for (const entityId of scene.entityIds) {
      if (targetSet && !targetSet.has(entityId)) continue;
      const entity = scene.entities[entityId];
      if (!entity?.components.modelAsset) continue;
      const isLocked = hierarchyStates.get(entityId)?.locked === true;
      if (isLocked) {
        warnings.push(`跳过已锁定实体：${entity.name}`);
        continue;
      }
      const fix = detectEquivalenceUnitScaleFix(entity, false);
      if (!fix) continue;

      const nextTransform: TransformComponent = {
        position: { ...entity.components.transform.position },
        rotation: { ...entity.components.transform.rotation },
        scale: { x: 1, y: 1, z: 1 },
      };
      entities[entityId] = {
        ...entity,
        components: {
          ...entity.components,
          transform: nextTransform,
          modelAsset: {
            ...entity.components.modelAsset,
            lengthUnit: fix.toUnit,
            unitScaleToMeters: fix.toUnitScaleToMeters,
          },
        },
      };
      changed = true;
      changes.push({
        entityId,
        entityName: entity.name,
        detail: `lengthUnit: ${fix.fromUnit} -> ${fix.toUnit} (${fix.toUnitScaleToMeters}), scale: (${fix.previousScale.x}, ${fix.previousScale.y}, ${fix.previousScale.z}) -> (1, 1, 1)`,
      });
    }

    return {
      nextScene: changed ? { ...scene, entities } : scene,
      changes,
      warnings,
      estimatedDrawCallReduction: 0,
      title: '等价归一模型源单位与米制缩放',
    };
  }

  // group_duplicate_models
  const candidates: Entity[] = [];
  for (const entityId of scene.entityIds) {
    if (targetSet && !targetSet.has(entityId)) continue;
    const entity = scene.entities[entityId];
    if (!entity?.components.modelAsset || entity.isFolder) continue;
    if (entity.parentId !== null || entity.composition) continue;
    if (hierarchyStates.get(entityId)?.locked === true) {
      warnings.push(`跳过已锁定实体：${entity.name}`);
      continue;
    }
    candidates.push(entity);
  }

  if (candidates.length === 0) {
    return {
      nextScene: scene,
      changes,
      warnings,
      estimatedDrawCallReduction: 0,
      title: '归组顶层重复模型',
    };
  }

  const folderTemplate = createFolderEntity(request.folderName?.trim() || '重复模型归组');
  const folder: Entity = {
    ...folderTemplate,
    id: deterministicFolderId ?? folderTemplate.id,
    childrenIds: candidates.map((item) => item.id),
  };

  const entities: Record<string, Entity> = {
    ...scene.entities,
    [folder.id]: folder,
  };
  for (const item of candidates) {
    entities[item.id] = {
      ...item,
      parentId: folder.id,
    };
    changes.push({
      entityId: item.id,
      entityName: item.name,
      detail: `移入新建分组文件夹「${folder.name}」`,
    });
  }

  return {
    nextScene: {
      ...scene,
      entityIds: [...scene.entityIds, folder.id],
      entities,
    },
    changes,
    warnings,
    estimatedDrawCallReduction: 0,
    title: `归组顶层重复模型至「${folder.name}」`,
    resolvedFolderId: folder.id,
  };
}

/**
 * L1 预览编辑器内模型优化安全动作（零副作用，不修改输入 SceneDocument）。
 */
export function previewModelOptimizationAction(
  scene: SceneDocument,
  request: ModelOptimizationActionRequest,
): ModelOptimizationActionPreview {
  const result = computeModelOptimizationSceneMutation(scene, request);
  const valid = result.changes.length > 0;
  const affectedEntityIds = result.changes.map((item) => item.entityId);
  const frozenRequest: ModelOptimizationActionRequest = {
    actionKind: request.actionKind,
    ...(affectedEntityIds.length > 0 ? { targetEntityIds: affectedEntityIds } : {}),
    ...(request.folderName ? { folderName: request.folderName } : {}),
  };

  return {
    valid,
    actionKind: request.actionKind,
    title: result.title,
    summary: valid
      ? `预计更新 ${result.changes.length} 个模型实体${result.estimatedDrawCallReduction > 0 ? `，预计减少约 ${result.estimatedDrawCallReduction} 次独立绘制提交` : ''}。`
      : '当前场景中没有需要执行该优化动作的有效未锁定目标。',
    affectedEntityIds,
    estimatedDrawCallReduction: result.estimatedDrawCallReduction,
    changes: result.changes,
    warnings: result.warnings,
    frozenRequest,
  };
}

/**
 * 构造单步可撤销/重做的模型优化 Command（供 CommandHistory 执行，Redo 保持稳定实体 ID）。
 */
export function createModelOptimizationCommand(
  request: ModelOptimizationActionRequest,
): Command {
  const recorder = createSceneUndoRecorder();
  let cachedFolderId: string | undefined;

  const labelMap: Record<ModelOptimizationSafeActionKind, string> = {
    normalize_thin_instances: '智能体优化：归一重复模型合批',
    normalize_unit_scale: '智能体优化：归一模型米制单位与缩放',
    group_duplicate_models: '智能体优化：归组顶层重复模型',
    clean_redundant_array_markers: '智能体优化：清理失效合批标记',
  };

  return {
    label: labelMap[request.actionKind],
    execute: (currentScene) => {
      const result = computeModelOptimizationSceneMutation(
        currentScene,
        request,
        cachedFolderId,
      );
      if (result.resolvedFolderId) {
        cachedFolderId = result.resolvedFolderId;
      }
      recorder.capture(currentScene, result.nextScene);
      return result.nextScene;
    },
    undo: recorder.undo,
  };
}

/**
 * L2 执行经用户 confirmToken 确认的模型优化安全动作，权威写入 SceneDocument 与 CommandHistory。
 */
export function applyModelOptimizationAction(
  scene: SceneDocument,
  history: CommandHistory,
  request: ModelOptimizationActionRequest,
): CommandResult & { preview: ModelOptimizationActionPreview } {
  const preview = previewModelOptimizationAction(scene, request);
  if (!preview.valid) {
    return { scene, history, preview };
  }
  const command = createModelOptimizationCommand(preview.frozenRequest);
  const executed = executeCommand(scene, history, command);
  return {
    ...executed,
    preview,
  };
}

export const MODEL_OPTIMIZATION_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: MODEL_OPTIMIZATION_TOOL_NAMES.diagnose,
    title: '模型优化方案诊断',
    description:
      '审计选中模型或全场景 modelAsset 的面数/顶点密度、SubMesh/材质拆分、非 KTX2 大纹理、ThinInstance 合批资格（基于 editModeModelThinInstances 规则）、米制单位缩放异常与轴心偏移，输出结构化优化方案卡片。',
    riskTier: 'L0',
    requiredFeatures: ['agent.optimize'],
    parametersSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['selected', 'scene'],
          description: '审计范围：selected 为当前选中模型，scene 为全场景模型。',
        },
        entityIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选指定要审计的实体 ID 列表。',
        },
      },
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
  {
    name: MODEL_OPTIMIZATION_TOOL_NAMES.previewAction,
    title: '预览模型优化安全动作',
    description:
      '零副作用预览编辑器内模型安全优化动作（归一 ThinInstance 合批、等价归一米制缩放、清理失效合批标记、归组散落重复模型）。',
    riskTier: 'L1',
    requiredFeatures: ['agent.optimize'],
    parametersSchema: {
      type: 'object',
      properties: {
        actionKind: {
          type: 'string',
          enum: [
            'normalize_thin_instances',
            'normalize_unit_scale',
            'group_duplicate_models',
            'clean_redundant_array_markers',
          ],
        },
        targetEntityIds: {
          type: 'array',
          items: { type: 'string' },
        },
        folderName: {
          type: 'string',
        },
      },
      required: ['actionKind'],
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
  {
    name: MODEL_OPTIMIZATION_TOOL_NAMES.applyAction,
    title: '应用模型优化安全动作',
    description:
      '在用户二次确认后，通过 CommandHistory 原子应用编辑器内模型优化动作，支持 Ctrl+Z 单步撤销。',
    riskTier: 'L2',
    requiredFeatures: ['agent.optimize', 'agent.tools.write'],
    parametersSchema: {
      type: 'object',
      properties: {
        actionKind: {
          type: 'string',
          enum: [
            'normalize_thin_instances',
            'normalize_unit_scale',
            'group_duplicate_models',
            'clean_redundant_array_markers',
          ],
        },
        targetEntityIds: {
          type: 'array',
          items: { type: 'string' },
        },
        folderName: {
          type: 'string',
        },
      },
      required: ['actionKind'],
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
];
