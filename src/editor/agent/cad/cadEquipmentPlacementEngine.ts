import type {
  CadEnvPlanModelAssetOption,
  CadEquipmentCategory,
  CadEquipmentPlacementCandidateAsset,
  CadEquipmentPlacementGroupSummary,
  CadEquipmentPlacementMode,
  CadEquipmentPlacementPlanCardPayload,
  EditorAgentConfirmationPreviewItem,
  ExecutionResultCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import type { AssetEntry } from '../../assets/AssetDatabase.ts';
import type { Command } from '../../commands/Command.ts';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory.ts';
import { createSceneUndoRecorder } from '../../commands/scenePatch.ts';
import {
  getBuiltInSlotBindingConfig,
  getLayerChangePlatformBindingConfig,
} from '../../model/builtInSlotBinding.ts';
import type { EntityComponents, ModelScriptAsset } from '../../model/components.ts';
import type { Entity } from '../../model/Entity.ts';
import { vector3, type Vector3Data } from '../../model/math.ts';
import type {
  ModelParameterConfig,
  ModelParameterValues,
} from '../../model/modelParameters.ts';
import { createModelEntity, type SceneDocument } from '../../model/SceneDocument.ts';
import {
  createModelLengthUnitInfo,
  DEFAULT_MODEL_LENGTH_UNIT_INFO,
  type ModelSourceLengthUnit,
} from '../../model/sceneUnits.ts';
import {
  applyBuiltInSlotSideEffects,
  applyLayerChangePlatformSideEffects,
} from '../../store/slices/sceneHierarchyOperations.ts';
import type { CadDrawingAnalysis } from './analyzeImportedCad.ts';
import {
  CAD_EQUIPMENT_CATEGORY_LABELS,
  extractCadEquipmentFeatures,
  type CadEquipmentFeatureMeters,
  type CadEquipmentGroup,
} from './cadEquipmentExtractor.ts';
import { fitModelParametersToCadFeature } from './cadParametricFittingEngine.ts';

/** 完整保留 createModelEntity 所需全部孪生元数据的可冻结模型模板。 */
export interface CadFullModelAssetTemplateSpec {
  displayName: string;
  sourcePath: string;
  sourceUrl: string;
  assetRevision?: string;
  deviceType?: string;
  defaultAssetCodePrefix?: string;
  lengthUnit: ModelSourceLengthUnit;
  unitScaleToMeters: number;
  scriptAssets?: ModelScriptAsset[];
  parameterScriptMetadata?: unknown[];
  animationScriptMetadata?: unknown[];
  runtimeCapabilities?: unknown;
  parameterConfig?: ModelParameterConfig;
  parameterValues?: ModelParameterValues;
  dataDrivenConfig?: unknown;
  builtInSlotBindingConfig?: unknown;
  layerChangePlatformBindingConfig?: unknown;
  metaExtensions?: unknown;
}

export type FrozenCadEquipmentPlacementItem =
  | {
      kind: 'model';
      entityId: string;
      name: string;
      groupKey: string;
      category: CadEquipmentCategory;
      sourceLayerName: string;
      assetCode: string;
      position: Vector3Data;
      rotation: Vector3Data;
      scale: Vector3Data;
      modelSpec: CadFullModelAssetTemplateSpec;
    }
  | {
      kind: 'placeholder';
      entityId: string;
      name: string;
      groupKey: string;
      category: CadEquipmentCategory;
      sourceLayerName: string;
      position: Vector3Data;
      rotation: Vector3Data;
      scale: Vector3Data;
      materialColor: string;
    };

export interface FrozenCadEquipmentPlacementPlan {
  schema: 'zending.editor-agent.cad-equipment-placement-plan';
  version: 1;
  planId: string;
  cadEntityId: string;
  drawingName: string;
  rootFolderId: string;
  rootFolderName: string;
  placements: FrozenCadEquipmentPlacementItem[];
  skippedExistingCount: number;
  parametricFittedCount: number;
}

export interface CadEquipmentGroupUserOverride {
  placementMode?: CadEquipmentPlacementMode;
  assetPath?: string | null;
  rotationOffsetDeg?: number;
  autoFitParameters?: boolean;
}

export interface PreviewCadEquipmentPlacementOptions {
  scene: SceneDocument;
  drawing: CadDrawingAnalysis;
  availableLibraryAssets?: readonly AssetEntry[];
  layerFilter?: readonly string[];
  zoneNameFilter?: string | null;
  categoryFilter?: readonly CadEquipmentCategory[];
  elevationOffsetMeters?: number;
  autoFitParameters?: boolean;
  skipExistingWithinMeters?: number;
  groupOverrides?: Readonly<Record<string, CadEquipmentGroupUserOverride>>;
  maxPlacements?: number;
  planId?: string;
}

export interface PreviewCadEquipmentPlacementResult {
  card: CadEquipmentPlacementPlanCardPayload;
  frozenPlan: FrozenCadEquipmentPlacementPlan | null;
}

export interface ApplyCadEquipmentPlacementExecutionResult extends CommandResult {
  command: Command;
  rootFolderId: string;
  createdEntityIds: string[];
  executionCard: ExecutionResultCardPayload;
}

const CATEGORY_KEYWORDS: Readonly<Record<CadEquipmentCategory, readonly RegExp[]>> = {
  stacker: [/srm|stacker|crane|堆垛机|巷道机/iu],
  conveyor: [/conv|roller|chain|belt|transfer|输送|滚筒|链条|皮带|移载|线体/iu],
  rack: [/rack|shelf|shelves|storage|asrs|货架|立库|库位|料架/iu],
  lift: [/lift|elevator|hoist|tztsj|hclift|提升机|升降机|换层/iu],
  shuttle_rgv: [/rgv|shuttle|ems|穿梭车|四向车|有轨车/iu],
  agv_station: [/agv|amr|charg|充电桩|接驳/iu],
  robot_workstation: [/robot|arm|palletizer|kuka|abb|机械臂|机器人|码垛|工作站|控制柜/iu],
  building_shell: [/building|plant|workshop|factory|厂房|车间/iu],
  generic_equipment: [],
};

const CATEGORY_DEFAULT_PREFIX: Readonly<Record<CadEquipmentCategory, string>> = {
  stacker: 'SRM',
  conveyor: 'CV',
  rack: 'RACK',
  lift: 'LIFT',
  shuttle_rgv: 'RGV',
  agv_station: 'AGV',
  robot_workstation: 'ROB',
  building_shell: 'BLDG',
  generic_equipment: 'EQ',
};

const CATEGORY_PLACEHOLDER_COLORS: Readonly<Record<CadEquipmentCategory, string>> = {
  stacker: '#38bdf8',
  conveyor: '#0ea5e9',
  rack: '#f59e0b',
  lift: '#a855f7',
  shuttle_rgv: '#22c55e',
  agv_station: '#06b6d4',
  robot_workstation: '#f97316',
  building_shell: '#64748b',
  generic_equipment: '#94a3b8',
};

const CATEGORY_PLACEHOLDER_HEIGHTS: Readonly<Record<CadEquipmentCategory, number>> = {
  stacker: 8.0,
  conveyor: 0.85,
  rack: 4.8,
  lift: 6.0,
  shuttle_rgv: 1.2,
  agv_station: 1.5,
  robot_workstation: 2.2,
  building_shell: 8.0,
  generic_equipment: 1.8,
};

function roundMeters(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function normalizeAngleRad(angle: number): number {
  let a = Number.isFinite(angle) ? angle : 0;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return roundMeters(a);
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function createFullModelSpecFromAssetEntry(
  asset: AssetEntry,
): CadFullModelAssetTemplateSpec | null {
  if (asset.kind !== 'model' || !asset.path || !asset.sourceUrl) return null;
  let unitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO;
  if (asset.lengthUnit) {
    try {
      unitInfo = createModelLengthUnitInfo(asset.lengthUnit);
    } catch {
      unitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO;
    }
  }
  return {
    displayName: asset.displayName?.trim() || asset.name.replace(/\.(gltf|glb)$/i, '') || '模型',
    sourcePath: asset.path,
    sourceUrl: asset.sourceUrl,
    ...(asset.assetRevision ? { assetRevision: asset.assetRevision } : {}),
    ...(asset.deviceType ? { deviceType: asset.deviceType } : {}),
    ...(asset.defaultAssetCode ? { defaultAssetCodePrefix: asset.defaultAssetCode } : {}),
    lengthUnit: unitInfo.lengthUnit,
    unitScaleToMeters: unitInfo.unitScaleToMeters,
    ...(asset.scriptAssets?.length ? { scriptAssets: asset.scriptAssets } : {}),
    ...(asset.parameterScriptMetadata?.length
      ? { parameterScriptMetadata: asset.parameterScriptMetadata }
      : {}),
    ...(asset.animationScriptMetadata?.length
      ? { animationScriptMetadata: asset.animationScriptMetadata }
      : {}),
    ...(asset.runtimeCapabilities ? { runtimeCapabilities: asset.runtimeCapabilities } : {}),
    ...(asset.parameterConfig ? { parameterConfig: asset.parameterConfig } : {}),
    ...(asset.dataDrivenConfig ? { dataDrivenConfig: asset.dataDrivenConfig } : {}),
    ...(asset.builtInSlotBindingConfig
      ? { builtInSlotBindingConfig: asset.builtInSlotBindingConfig }
      : {}),
    ...(asset.layerChangePlatformBindingConfig
      ? { layerChangePlatformBindingConfig: asset.layerChangePlatformBindingConfig }
      : {}),
    ...(asset.metaExtensions ? { metaExtensions: asset.metaExtensions } : {}),
  };
}

function tokenizeNameForSimilarity(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

/** 为每个 CAD 设备组从项目模型库中按多维语义与参数化能力打分推荐 Top 候选真实 GLB 模型。 */
export function matchModelAssetsForCadGroup(
  group: CadEquipmentGroup,
  availableLibraryAssets: readonly AssetEntry[],
): CadEquipmentPlacementCandidateAsset[] {
  const modelAssets = availableLibraryAssets.filter(
    (a) =>
      a.kind === 'model' &&
      a.libraryKind !== 'environment' &&
      a.availability !== 'deleted' &&
      a.availability !== 'unavailable' &&
      Boolean(a.path && a.sourceUrl),
  );
  if (modelAssets.length === 0) return [];

  const groupTokens = tokenizeNameForSimilarity(
    `${group.blockName ?? ''} ${group.layerName} ${group.displayName}`,
  );
  const categoryPatterns = CATEGORY_KEYWORDS[group.category] ?? [];

  const scored: CadEquipmentPlacementCandidateAsset[] = [];
  for (const asset of modelAssets) {
    const assetName = asset.displayName?.trim() || asset.name.replace(/\.(gltf|glb)$/i, '');
    const assetText =
      `${assetName} ${asset.name} ${asset.deviceType ?? ''} ${asset.defaultAssetCode ?? ''} ${asset.dataDrivenConfig?.device.devType ?? ''}`.toLowerCase();

    let score = 0;
    const reasons: string[] = [];

    // 1. 设备类型 / 语义大类命中
    if (categoryPatterns.some((pat) => pat.test(assetText))) {
      score += 55;
      reasons.push(`匹配设备类型「${group.categoryLabel}」`);
    }

    // 2. 块名 / 图层名关键词交集
    if (groupTokens.length > 0) {
      let tokenHits = 0;
      for (const tok of groupTokens) {
        if (assetText.includes(tok)) tokenHits += 1;
      }
      if (tokenHits > 0) {
        score += Math.min(35, tokenHits * 15);
        reasons.push('块名/图层关键词命中');
      }
    }

    // 3. 参数化能力加分（支持按 CAD 轮廓自适应伸缩）
    const hasParams = Boolean(asset.parameterConfig?.parameters.length);
    if (score > 0 && hasParams) {
      score += 12;
      reasons.push('支持参数化自适应');
    }

    // 4. 具备完整数据驱动能力加分
    if (score > 0 && asset.dataDrivenConfig) {
      score += 6;
      reasons.push('含遥测驱动元数据');
    }

    if (score >= 30) {
      scored.push({
        assetPath: asset.path,
        sourceUrl: asset.sourceUrl,
        displayName: assetName,
        ...(asset.deviceType ? { deviceType: asset.deviceType } : {}),
        hasParameters: hasParams,
        matchScore: Math.min(100, score),
        matchReason: reasons.join(' · ') || '名称相似',
      });
    }
  }

  scored.sort((a, b) => b.matchScore - a.matchScore);
  return scored.slice(0, 5);
}

function resolveForwardAxisOffsetFromSpec(spec: CadFullModelAssetTemplateSpec): number {
  const dd = spec.dataDrivenConfig as { device?: { modelForwardAxis?: string } } | undefined;
  const axis = dd?.device?.modelForwardAxis;
  if (axis === '-x') return Math.PI;
  if (axis === '+z' || axis === 'z') return -Math.PI / 2;
  if (axis === '-z') return Math.PI / 2;
  return 0;
}

function hasExistingNearbyModel(
  scene: SceneDocument,
  centerX: number,
  centerZ: number,
  thresholdMeters: number,
): boolean {
  if (thresholdMeters <= 0) return false;
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || !ent.components.modelAsset) continue;
    const pos = ent.components.transform.position;
    if (Math.hypot(pos.x - centerX, pos.z - centerZ) <= thresholdMeters) {
      return true;
    }
  }
  return false;
}

function allocateUniqueAssetCode(
  preferredCode: string | null,
  prefix: string,
  seqIndex: number,
  occupiedCodes: Set<string>,
): string {
  if (preferredCode) {
    const clean = preferredCode.trim().toUpperCase();
    if (clean && !occupiedCodes.has(clean)) {
      occupiedCodes.add(clean);
      return clean;
    }
  }
  const cleanPrefix = prefix.trim().replace(/[^A-Za-z0-9_-]+/g, '').toUpperCase() || 'EQ';
  let idx = seqIndex;
  while (idx < seqIndex + 10000) {
    const cand = `${cleanPrefix}-${String(idx).padStart(3, '0')}`;
    if (!occupiedCodes.has(cand)) {
      occupiedCodes.add(cand);
      return cand;
    }
    idx += 1;
  }
  return `${cleanPrefix}-${Date.now().toString(36).toUpperCase()}`;
}

function collectExistingAssetCodes(scene: SceneDocument): Set<string> {
  const occupied = new Set<string>();
  for (const id of scene.entityIds) {
    const code = scene.entities[id]?.components.modelAsset?.assetCode?.trim();
    if (code) occupied.add(code.toUpperCase());
  }
  return occupied;
}

function createShortStableHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 8);
}

/**
 * L1 零副作用 CAD 真实模型设备摆放与参数适配方案生成器：
 * - 自动识别图纸中的设备块、闭合轮廓与输送段，关联邻近设备编号与尺寸标注；
 * - 从项目模型库多维智能匹配候选真实 GLB 模型；
 * - 严格兑现用户拍板 A1：未命中真实 GLB 模型的设备组默认设为 `skip`（卡片标记“待指定模型（默认跳过）”，支持下拉指定模型或切换占位体块）；
 * - 命中参数化模型且开启 `autoFitParameters` 时，落地前即自动按 CAD 轮廓与标注尺寸推算精准参数值！
 */
export function previewCadEquipmentPlacementPlan(
  options: PreviewCadEquipmentPlacementOptions,
): PreviewCadEquipmentPlacementResult {
  const { scene, drawing } = options;
  const availableLibraryAssets = options.availableLibraryAssets ?? [];
  const elevationOffsetMeters = roundMeters(
    Number.isFinite(options.elevationOffsetMeters) ? options.elevationOffsetMeters! : 0,
  );
  const defaultAutoFit = options.autoFitParameters !== false;
  const skipExistingWithinMeters = Math.max(
    0,
    Math.min(10, options.skipExistingWithinMeters ?? 0.5),
  );
  const maxPlacements = Math.max(1, Math.min(1000, options.maxPlacements ?? 300));
  const groundY = roundMeters(drawing.groundYMeters + elevationOffsetMeters);

  const extracted = extractCadEquipmentFeatures(drawing, {
    layerFilter: options.layerFilter,
    zoneNameFilter: options.zoneNameFilter ?? null,
    categoryFilter: options.categoryFilter,
    includeConveyorSegments: true,
    maxFeatures: maxPlacements * 2,
  });

  const warnings = [...extracted.warnings];
  const assetByPath = new Map<string, AssetEntry>();
  for (const a of availableLibraryAssets) {
    if (a.kind === 'model' && a.path) {
      assetByPath.set(a.path, a);
    }
  }

  const planId =
    options.planId?.trim() ||
    `cadplace_${createShortStableHash(`${drawing.cadEntityId}:${drawing.drawingName}:${elevationOffsetMeters}`)}`;
  const rootFolderId = `folder_${planId}_root`;
  const rootFolderName = `CAD设备摆放_${drawing.drawingName}${
    Math.abs(elevationOffsetMeters) > 1e-4 ? `_+${elevationOffsetMeters}m` : ''
  }`;

  const occupiedCodes = collectExistingAssetCodes(scene);
  const placements: FrozenCadEquipmentPlacementItem[] = [];
  const groupSummaries: CadEquipmentPlacementGroupSummary[] = [];

  let matchedGroups = 0;
  let unmatchedGroups = 0;
  let totalPlannedModels = 0;
  let totalPlannedPlaceholders = 0;
  let totalSkippedExisting = 0;
  let totalParametricFitted = 0;

  for (const group of extracted.groups) {
    const recommended = matchModelAssetsForCadGroup(group, availableLibraryAssets);
    const override = options.groupOverrides?.[group.groupKey];

    // 确定该设备组的摆放模式与目标模型（严格遵守用户拍板 A1：未匹配默认 skip！）
    let selectedAsset: AssetEntry | null = null;
    if (override?.assetPath) {
      selectedAsset = assetByPath.get(override.assetPath) ?? null;
    } else if (override?.assetPath === undefined && recommended[0]) {
      selectedAsset = assetByPath.get(recommended[0].assetPath) ?? null;
    }

    let placementMode: CadEquipmentPlacementMode;
    if (override?.placementMode) {
      placementMode =
        override.placementMode === 'model_asset' && !selectedAsset
          ? 'skip'
          : override.placementMode;
    } else {
      placementMode = selectedAsset ? 'model_asset' : 'skip';
    }

    const rotationOffsetDeg = Number.isFinite(override?.rotationOffsetDeg)
      ? override!.rotationOffsetDeg!
      : 0;
    const autoFitForGroup = override?.autoFitParameters ?? defaultAutoFit;

    if (selectedAsset) {
      matchedGroups += 1;
    } else {
      unmatchedGroups += 1;
    }

    const modelSpecTemplate =
      placementMode === 'model_asset' && selectedAsset
        ? createFullModelSpecFromAssetEntry(selectedAsset)
        : null;

    // 按空间 X -> Z 排序，保证自动生成的资产编号整齐有序
    const sortedFeatures: CadEquipmentFeatureMeters[] = [...group.features].sort((a, b) =>
      Math.abs(a.center.x - b.center.x) > 0.3
        ? a.center.x - b.center.x
        : a.center.z - b.center.z,
    );

    let plannedForGroup = 0;
    let skippedForGroup = 0;
    const sampleCodesForGroup: string[] = [];
    let firstParamPreview: string | null = null;

    if (placementMode !== 'skip') {
      const codePrefix =
        modelSpecTemplate?.defaultAssetCodePrefix ||
        CATEGORY_DEFAULT_PREFIX[group.category] ||
        'EQ';
      const forwardOffset = modelSpecTemplate
        ? resolveForwardAxisOffsetFromSpec(modelSpecTemplate)
        : 0;
      const userRotOffsetRad = degToRad(rotationOffsetDeg);

      for (const [fIdx, feat] of sortedFeatures.entries()) {
        if (placements.length >= maxPlacements) {
          warnings.push(`单次设备摆放总数达到上限 ${maxPlacements}，已截断超出部分。`);
          break;
        }
        if (
          hasExistingNearbyModel(
            scene,
            feat.center.x,
            feat.center.z,
            skipExistingWithinMeters,
          )
        ) {
          skippedForGroup += 1;
          totalSkippedExisting += 1;
          continue;
        }

        const entityId = `entity_${planId}_${createShortStableHash(`${group.groupKey}:${fIdx}`)}`;
        const finalRotY = normalizeAngleRad(feat.rotationY + forwardOffset + userRotOffsetRad);

        if (placementMode === 'model_asset' && modelSpecTemplate) {
          const assetCode = allocateUniqueAssetCode(
            feat.extractedAssetCode,
            codePrefix,
            fIdx + 1,
            occupiedCodes,
          );
          if (sampleCodesForGroup.length < 5) sampleCodesForGroup.push(assetCode);

          let finalParams = modelSpecTemplate.parameterValues;
          if (autoFitForGroup && modelSpecTemplate.parameterConfig?.parameters.length) {
            const fitted = fitModelParametersToCadFeature(
              modelSpecTemplate.parameterConfig,
              modelSpecTemplate.parameterValues,
              {
                lengthMeters: feat.lengthMeters,
                depthMeters: feat.depthMeters,
                annotationDimensions: feat.extractedDimensions,
                sourceLabel: feat.displayLabel,
              },
            );
            finalParams = fitted.nextValues;
            if (fitted.changes.length > 0) {
              totalParametricFitted += 1;
              if (!firstParamPreview) {
                firstParamPreview = fitted.changes
                  .slice(0, 3)
                  .map((c) => `${c.parameterLabel}→${c.newValue}${c.unit ?? ''}`)
                  .join('，');
              }
            }
          }

          placements.push({
            kind: 'model',
            entityId,
            name: `${modelSpecTemplate.displayName}_${assetCode}`,
            groupKey: group.groupKey,
            category: group.category,
            sourceLayerName: feat.layerName,
            assetCode,
            position: vector3(feat.center.x, groundY, feat.center.z),
            rotation: vector3(0, finalRotY, 0),
            scale: vector3(1, 1, 1),
            modelSpec: {
              ...modelSpecTemplate,
              ...(finalParams ? { parameterValues: finalParams } : {}),
            },
          });
          plannedForGroup += 1;
          totalPlannedModels += 1;
        } else if (placementMode === 'placeholder') {
          const phHeight =
            feat.extractedDimensions?.heightMeters ??
            CATEGORY_PLACEHOLDER_HEIGHTS[group.category] ??
            1.8;
          const phName = feat.extractedAssetCode
            ? `${group.categoryLabel}占位_${feat.extractedAssetCode}`
            : `${group.categoryLabel}占位_${String(fIdx + 1).padStart(2, '0')}`;
          placements.push({
            kind: 'placeholder',
            entityId,
            name: phName,
            groupKey: group.groupKey,
            category: group.category,
            sourceLayerName: feat.layerName,
            position: vector3(feat.center.x, roundMeters(groundY + phHeight / 2), feat.center.z),
            rotation: vector3(0, finalRotY, 0),
            scale: vector3(
              roundMeters(Math.max(0.2, feat.lengthMeters)),
              roundMeters(Math.max(0.2, phHeight)),
              roundMeters(Math.max(0.2, feat.depthMeters)),
            ),
            materialColor: CATEGORY_PLACEHOLDER_COLORS[group.category] ?? '#94a3b8',
          });
          plannedForGroup += 1;
          totalPlannedPlaceholders += 1;
        }
      }
    }

    groupSummaries.push({
      groupKey: group.groupKey,
      displayName: group.displayName,
      category: group.category,
      categoryLabel: group.categoryLabel,
      layerName: group.layerName,
      blockName: group.blockName,
      featureCount: group.features.length,
      plannedCreateCount: plannedForGroup,
      skippedExistingCount: skippedForGroup,
      avgDimensionsMeters: `${group.avgLengthMeters.toFixed(2)}m × ${group.avgDepthMeters.toFixed(2)}m`,
      placementMode,
      selectedAssetPath: selectedAsset?.path ?? null,
      selectedAssetName:
        selectedAsset?.displayName?.trim() || selectedAsset?.name || null,
      rotationOffsetDeg,
      autoFitParameters: autoFitForGroup,
      sampleAssetCodes:
        sampleCodesForGroup.length > 0 ? sampleCodesForGroup : group.sampleAssetCodes,
      ...(firstParamPreview ? { parameterPreviewText: firstParamPreview } : {}),
      recommendedAssets: recommended,
    });
  }

  if (unmatchedGroups > 0) {
    warnings.push(
      `有 ${unmatchedGroups} 类 CAD 设备图块未在项目模型库中找到自动匹配项，已默认标记为「待指定模型（跳过）」；您可以在下方卡片中为它们手动挑选模型或切换为 3D 占位体块后刷新方案。`,
    );
  }
  if (totalSkippedExisting > 0) {
    warnings.push(
      `检测到 ${totalSkippedExisting} 处 CAD 位置 ${skipExistingWithinMeters}m 内已存在模型设备，已自动跳过以防重复叠放。`,
    );
  }

  const frozenPlan: FrozenCadEquipmentPlacementPlan | null =
    placements.length > 0
      ? {
          schema: 'zending.editor-agent.cad-equipment-placement-plan',
          version: 1,
          planId,
          cadEntityId: drawing.cadEntityId,
          drawingName: drawing.drawingName,
          rootFolderId,
          rootFolderName,
          placements,
          skippedExistingCount: totalSkippedExisting,
          parametricFittedCount: totalParametricFitted,
        }
      : null;

  const availableModelAssets: CadEnvPlanModelAssetOption[] = availableLibraryAssets
    .filter(
      (a) =>
        a.kind === 'model' &&
        a.libraryKind !== 'environment' &&
        a.availability !== 'deleted' &&
        a.path &&
        a.sourceUrl,
    )
    .slice(0, 120)
    .map((a) => ({
      assetPath: a.path,
      sourceUrl: a.sourceUrl,
      displayName: a.displayName?.trim() || a.name,
      ...(a.deviceType ? { deviceType: a.deviceType } : {}),
    }));

  const card: CadEquipmentPlacementPlanCardPayload = {
    cardType: 'cad_equipment_placement_plan',
    planId,
    title: `CAD 模型设备摆放与参数适配方案：${drawing.drawingName}`,
    summary:
      placements.length > 0
        ? `从图纸识别出 ${extracted.groups.length} 类设备（共 ${extracted.totalFeatures} 处）：预计摆放 ${totalPlannedModels} 台真实模型${totalPlannedPlaceholders > 0 ? ` + ${totalPlannedPlaceholders} 个 3D 占位块` : ''}${totalParametricFitted > 0 ? `，并自动按 CAD 轮廓拟合 ${totalParametricFitted} 台设备参数` : ''}${unmatchedGroups > 0 ? `（${unmatchedGroups} 类待指定模型默认跳过）` : ''}。`
        : `从图纸识别出 ${extracted.groups.length} 类设备（共 ${extracted.totalFeatures} 处），但当前没有可立即摆放的匹配组（未匹配组已默认跳过）；请在卡片中下拉指定真实模型或切换占位体块后点击刷新。`,
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    sourceUnitName: drawing.unitInfo.sourceUnitName,
    unitScaleToMeters: drawing.unitInfo.unitScaleToMeters,
    elevationOffsetMeters,
    options: {
      autoFitParameters: defaultAutoFit,
      skipExistingWithinMeters,
      ...(options.zoneNameFilter ? { zoneNameFilter: options.zoneNameFilter } : {}),
      ...(options.layerFilter?.length ? { layerFilter: [...options.layerFilter] } : {}),
    },
    counts: {
      totalGroups: extracted.groups.length,
      matchedGroups,
      unmatchedGroups,
      totalPlannedModels,
      totalPlannedPlaceholders,
      totalSkippedExisting,
      totalParametricFitted,
    },
    groups: groupSummaries,
    ...(availableModelAssets.length > 0 ? { availableModelAssets } : {}),
    warnings,
    ...(frozenPlan ? { frozenPlan } : {}),
  };

  return { card, frozenPlan };
}

export function parseFrozenCadEquipmentPlacementPlan(
  raw: unknown,
): FrozenCadEquipmentPlacementPlan {
  const candidate =
    typeof raw === 'object' && raw !== null && 'frozenPlan' in raw
      ? (raw as { frozenPlan: unknown }).frozenPlan
      : typeof raw === 'object' && raw !== null && 'plan' in raw
        ? (raw as { plan: unknown }).plan
        : raw;

  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    (candidate as FrozenCadEquipmentPlacementPlan).schema !==
      'zending.editor-agent.cad-equipment-placement-plan' ||
    !Array.isArray((candidate as FrozenCadEquipmentPlacementPlan).placements)
  ) {
    throw new Error('无效或已损坏的冻结 CAD 设备摆放方案载荷。');
  }
  return candidate as FrozenCadEquipmentPlacementPlan;
}

export function buildCadEquipmentPlacementConfirmationPreviewItems(
  plan: FrozenCadEquipmentPlacementPlan,
): EditorAgentConfirmationPreviewItem[] {
  const modelCount = plan.placements.filter((p) => p.kind === 'model').length;
  const placeholderCount = plan.placements.filter((p) => p.kind === 'placeholder').length;
  return [
    { label: '目标图纸', value: plan.drawingName },
    { label: '归属分组', value: plan.rootFolderName },
    { label: '待摆放真实模型', value: `${modelCount} 台` },
    ...(placeholderCount > 0 ? [{ label: '3D 占位体块', value: `${placeholderCount} 个` }] : []),
    ...(plan.parametricFittedCount > 0
      ? [{ label: '自动适配参数', value: `${plan.parametricFittedCount} 台` }]
      : []),
  ];
}

function allocateNonCollidingEntityId(preferred: string, occupied: Set<string>): string {
  if (!occupied.has(preferred)) {
    occupied.add(preferred);
    return preferred;
  }
  let n = 2;
  while (occupied.has(`${preferred}_${n}`)) n += 1;
  const out = `${preferred}_${n}`;
  occupied.add(out);
  return out;
}

/**
 * 创建可单步 `Ctrl+Z` 撤销 / `Ctrl+Y` 恒定 ID 重做的 CAD 设备摆放 Command：
 * - 严格复用 `createModelEntity()` 完整初始化 `dataDrivenConfig`/`telemetryBinding`/`builtInSlotBindingConfig`/`parameterConfig`；
 * - 写入后立即触发内置货格与换层平台派生副作用，确保摆放设备开箱即完整可用！
 */
export function createApplyCadEquipmentPlacementCommand(
  planInput: FrozenCadEquipmentPlacementPlan,
): Command & { getCreatedEntityIds: () => string[]; getRootFolderId: () => string } {
  const plan = parseFrozenCadEquipmentPlacementPlan(planInput);
  const recorder = createSceneUndoRecorder();
  let frozenRootFolderId = plan.rootFolderId;
  let frozenBuiltEntities: Entity[] | null = null;
  let frozenSideEffectEntityIds: string[] = [];
  let frozenFinalAddedOrder: string[] | null = null;
  let frozenFinalAddedMap: Record<string, Entity> | null = null;

  return {
    label: `CAD 摆放模型设备：${plan.drawingName} (${plan.placements.length}台)`,
    getCreatedEntityIds: () =>
      frozenFinalAddedOrder ? [...frozenFinalAddedOrder] : (frozenBuiltEntities ?? []).map((e) => e.id),
    getRootFolderId: () => frozenRootFolderId,
    execute: (scene: SceneDocument): SceneDocument => {
      if (frozenFinalAddedOrder && frozenFinalAddedMap) {
        const nextEntities: Record<string, Entity> = { ...scene.entities };
        const nextEntityIds = [...scene.entityIds];
        for (const id of frozenFinalAddedOrder) {
          if (!nextEntities[id]) {
            nextEntityIds.push(id);
          }
          nextEntities[id] = structuredClone(frozenFinalAddedMap[id]);
        }
        const nextScene: SceneDocument = {
          ...scene,
          entityIds: nextEntityIds,
          entities: nextEntities,
          selectedEntityId: frozenRootFolderId,
        };
        recorder.capture(scene, nextScene);
        return nextScene;
      }

      if (!frozenBuiltEntities) {
        const occupiedIds = new Set<string>(scene.entityIds);
        frozenRootFolderId = allocateNonCollidingEntityId(plan.rootFolderId, occupiedIds);

        const groupFolderByCategory = new Map<CadEquipmentCategory, Entity>();
        const categoryChildren = new Map<CadEquipmentCategory, string[]>();
        const businessEntities: Entity[] = [];
        const sideEffectEntityIds: string[] = [];

        for (const item of plan.placements) {
          let groupFolder = groupFolderByCategory.get(item.category);
          if (!groupFolder) {
            const gfId = allocateNonCollidingEntityId(
              `folder_${plan.planId}_${item.category}`,
              occupiedIds,
            );
            groupFolder = {
              id: gfId,
              name: CAD_EQUIPMENT_CATEGORY_LABELS[item.category] ?? item.category,
              isFolder: true,
              visible: true,
              locked: false,
              parentId: frozenRootFolderId,
              childrenIds: [],
              components: {
                transform: {
                  position: vector3(0, 0, 0),
                  rotation: vector3(0, 0, 0),
                  scale: vector3(1, 1, 1),
                },
              },
            };
            groupFolderByCategory.set(item.category, groupFolder);
            categoryChildren.set(item.category, []);
          }

          const entityId = allocateNonCollidingEntityId(item.entityId, occupiedIds);
          categoryChildren.get(item.category)!.push(entityId);

          if (item.kind === 'model') {
            const spec = item.modelSpec;
            let unitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO;
            try {
              unitInfo = createModelLengthUnitInfo(spec.lengthUnit);
            } catch {
              // 非法源单位安全回退默认米制
            }
            const baseEntity = createModelEntity(
              spec.sourcePath,
              spec.sourceUrl,
              item.name,
              unitInfo,
              item.position,
              spec.parameterConfig,
              spec.scriptAssets,
              spec.parameterScriptMetadata,
              spec.animationScriptMetadata,
              spec.defaultAssetCodePrefix,
              spec.assetRevision,
              spec.dataDrivenConfig,
              spec.builtInSlotBindingConfig,
              spec.layerChangePlatformBindingConfig,
              spec.runtimeCapabilities,
              spec.deviceType,
              spec.metaExtensions,
            );

            const resolvedParamValues = spec.parameterValues
              ? (JSON.parse(JSON.stringify(spec.parameterValues)) as ModelParameterValues)
              : baseEntity.components.modelAsset?.parameterValues;

            const finalEntity: Entity = {
              ...baseEntity,
              id: entityId,
              name: item.name,
              parentId: groupFolder.id,
              components: {
                ...baseEntity.components,
                transform: {
                  position: { ...item.position },
                  rotation: { ...item.rotation },
                  scale: { ...item.scale },
                },
                modelAsset: {
                  ...baseEntity.components.modelAsset!,
                  assetCode: item.assetCode,
                  ...(resolvedParamValues ? { parameterValues: resolvedParamValues } : {}),
                },
              },
            };
            businessEntities.push(finalEntity);

            if (
              getBuiltInSlotBindingConfig(finalEntity) ||
              getLayerChangePlatformBindingConfig(finalEntity)
            ) {
              sideEffectEntityIds.push(entityId);
            }
          } else {
            const components: EntityComponents = {
              transform: {
                position: { ...item.position },
                rotation: { ...item.rotation },
                scale: { ...item.scale },
              },
              meshRenderer: {
                meshKind: 'cube',
                materialColor: item.materialColor,
              },
            };
            businessEntities.push({
              id: entityId,
              name: item.name,
              isFolder: false,
              visible: true,
              locked: false,
              parentId: groupFolder.id,
              childrenIds: [],
              components,
            });
          }
        }

        const groupFolders: Entity[] = [];
        for (const [cat, folder] of groupFolderByCategory) {
          groupFolders.push({
            ...folder,
            childrenIds: [...(categoryChildren.get(cat) ?? [])],
          });
        }

        const rootFolder: Entity = {
          id: frozenRootFolderId,
          name: plan.rootFolderName,
          isFolder: true,
          visible: true,
          locked: false,
          parentId: null,
          childrenIds: groupFolders.map((f) => f.id),
          components: {
            transform: {
              position: vector3(0, 0, 0),
              rotation: vector3(0, 0, 0),
              scale: vector3(1, 1, 1),
            },
          },
        };

        frozenBuiltEntities = [rootFolder, ...groupFolders, ...businessEntities];
        frozenSideEffectEntityIds = sideEffectEntityIds;
      }

      if (frozenBuiltEntities.length === 0) {
        recorder.capture(scene, scene);
        return scene;
      }

      const nextEntities: Record<string, Entity> = { ...scene.entities };
      const nextEntityIds = [...scene.entityIds];
      for (const ent of frozenBuiltEntities) {
        if (!nextEntities[ent.id]) {
          nextEntityIds.push(ent.id);
        }
        nextEntities[ent.id] = ent;
      }

      let nextScene: SceneDocument = {
        ...scene,
        entityIds: nextEntityIds,
        entities: nextEntities,
        selectedEntityId: frozenRootFolderId,
      };

      for (const targetEntityId of frozenSideEffectEntityIds) {
        const ent = nextScene.entities[targetEntityId];
        if (!ent) continue;
        if (getBuiltInSlotBindingConfig(ent)) {
          nextScene = applyBuiltInSlotSideEffects(nextScene, targetEntityId);
        }
        if (getLayerChangePlatformBindingConfig(ent)) {
          nextScene = applyLayerChangePlatformSideEffects(nextScene, targetEntityId);
        }
      }

      // 冻结首轮含派生货格/换层站台在内的全部新增实体 ID 与完整副本，保证 Ctrl+Y 重做时 ID 100% 恒定
      const preExistingIds = new Set(scene.entityIds);
      const addedOrder: string[] = [];
      const addedMap: Record<string, Entity> = {};
      for (const id of nextScene.entityIds) {
        if (!preExistingIds.has(id) && nextScene.entities[id]) {
          addedOrder.push(id);
          addedMap[id] = structuredClone(nextScene.entities[id]);
        }
      }
      frozenFinalAddedOrder = addedOrder;
      frozenFinalAddedMap = addedMap;

      recorder.capture(scene, nextScene);
      return nextScene;
    },
    undo: (scene: SceneDocument): SceneDocument => recorder.undo(scene),
  };
}

export function applyCadEquipmentPlacementPlan(
  scene: SceneDocument,
  history: CommandHistory,
  planInput: FrozenCadEquipmentPlacementPlan,
  metadata: {
    confirmationId?: string | null;
    toolName?: string;
    executedAt?: string;
  } = {},
): ApplyCadEquipmentPlacementExecutionResult {
  const plan = parseFrozenCadEquipmentPlacementPlan(planInput);
  const command = createApplyCadEquipmentPlacementCommand(plan);
  const result = executeCommand(scene, history, command);
  const createdEntityIds = command.getCreatedEntityIds();
  const rootFolderId = command.getRootFolderId();
  const modelCount = plan.placements.filter((p) => p.kind === 'model').length;
  const placeholderCount = plan.placements.filter((p) => p.kind === 'placeholder').length;

  const executionCard: ExecutionResultCardPayload = {
    cardType: 'execution_result',
    executionId: `exec_${plan.planId}`,
    confirmationId: metadata.confirmationId ?? null,
    toolName: metadata.toolName ?? 'apply_cad_equipment_placement',
    title: `已完成 CAD 模型设备摆放：${plan.drawingName}`,
    ok: createdEntityIds.length > 0,
    summary:
      createdEntityIds.length > 0
        ? `已在分组「${plan.rootFolderName}」下摆放 ${modelCount} 台真实模型设备${placeholderCount > 0 ? `与 ${placeholderCount} 个 3D 占位体块` : ''}${plan.parametricFittedCount > 0 ? `，并同步完成 ${plan.parametricFittedCount} 台设备的 CAD 参数自动拟合` : ''}。`
        : '未创建新设备实体。',
    affectedEntityIds: createdEntityIds,
    metrics: [
      { label: '新建真实模型', value: `${modelCount} 台` },
      ...(placeholderCount > 0 ? [{ label: '新建占位块', value: `${placeholderCount} 个` }] : []),
      ...(plan.parametricFittedCount > 0
        ? [{ label: '参数自适应', value: `${plan.parametricFittedCount} 台` }]
        : []),
    ],
    undoAvailable: createdEntityIds.length > 0,
    undoHint: '可随时按 Ctrl+Z 单步完整撤销本次设备摆放，按 Ctrl+Y 恒定 ID 重做恢复。',
    executedAt: metadata.executedAt ?? new Date().toISOString(),
  };

  return {
    ...result,
    command,
    rootFolderId,
    createdEntityIds,
    executionCard,
  };
}
