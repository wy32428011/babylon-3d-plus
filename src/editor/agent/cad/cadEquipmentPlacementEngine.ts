import type {
  CadEnvPlanModelAssetOption,
  CadEquipmentCategory,
  CadEquipmentPlacementCandidateAsset,
  CadEquipmentPlacementGroupSummary,
  CadEquipmentPlacementMode,
  CadEquipmentPlacementPlanCardPayload,
  CadEquipmentPlacementRegionSummary,
  CadPlacementHighlightRegionPayload,
  CadPlacementHighlightSpot,
  CadPlacementRecommendationConfidence,
  CadSelectionRegionBoundsMeters,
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
import {
  inspectManagedAssetReference,
  isProjectManagedAssetPath,
  resolveOfficialModelName,
  type ManagedAssetPathOptions,
} from '../managedAssetPath.ts';
import type { CadDrawingAnalysis } from './analyzeImportedCad.ts';
import {
  CAD_EQUIPMENT_CATEGORY_LABELS,
  extractCadEquipmentFeatures,
  type CadEquipmentFeatureMeters,
  type CadEquipmentGroup,
} from './cadEquipmentExtractor.ts';
import { fitModelParametersToCadFeature } from './cadParametricFittingEngine.ts';
import {
  findReferenceTemplateForAsset,
  type CadReferenceSceneModelTemplate,
  type CadReferenceSceneProfile,
} from './cadReferenceSceneCalibrator.ts';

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
  regionBounds?: CadSelectionRegionBoundsMeters | null;
  preferredAssetName?: string | null;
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
  /** 可选当前打开工程本机根目录，用于模型选型时识别跨项目/项目外绝对路径。 */
  projectRoot?: string | null;
  layerFilter?: readonly string[];
  zoneNameFilter?: string | null;
  categoryFilter?: readonly CadEquipmentCategory[];
  regionBounds?: CadSelectionRegionBoundsMeters | null;
  /** 用户在框选后明确指定放入该区域的具体模型路径（优先于自动推荐，低于单组 groupOverrides）。 */
  preferredAssetPath?: string | null;
  /** 用户在框选后明确指定的默认摆放模式（如指定真实模型或统一使用 3D 占位体块）。 */
  preferredPlacementMode?: CadEquipmentPlacementMode | null;
  /** 用户在框选后指定的默认绕 Y 轴朝向偏置角度（度），低于单组 groupOverrides.rotationOffsetDeg。 */
  preferredRotationOffsetDeg?: number;
  /** 可选参考样板场景校准档案（用于选模加权、落地标高 Y、非单位缩放如 0.01、朝向习惯与参数默认值底板）。 */
  referenceProfile?: CadReferenceSceneProfile | null;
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
  stacker: [/srm|stacker|crane|ddj|miniload|堆垛机|巷道机|自换层/iu],
  conveyor: [/conv|roller|chain|belt|transfer|ssx|ssj|gtsx|ltsx|pdsx|yzj|输送|辊道|滚筒|辊筒|链条|皮带|移载|顶升|线体/iu],
  rack: [/rack|shelf|shelves|storage|asrs|hj|lkhj|gwhj|货架|立库|库位|料架|多穿货架|新能源货架/iu],
  lift: [/lift|elevator|hoist|tztsj|hclift|tsj|sjj|hcpt|提升机|升降机|升降台|换层/iu],
  shuttle_rgv: [/rgv|shuttle|ems|csc|sxc|zmc|穿梭车|多穿小车|四向车|子母车|有轨车/iu],
  agv_station: [/agv|amr|charg|cdz|agvz|充电桩|充电站|接驳/iu],
  robot_workstation: [
    /robot|arm|palletizer|depalletizer|wrapper|kuka|abb|fanuc|jxb|jqr|mdj|cpj|cmj|gzt|kzg|工位一体机|一体机|触摸屏|机械臂|机器人|码垛|拆垛|拆盘|缠膜|工作站|工作台|作业台|拣选|包装|控制柜|电控柜|配电柜|电柜/iu,
  ],
  building_shell: [/building|plant|workshop|factory|fence|厂房|车间|围栏|护栏|框架/iu],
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
    displayName: resolveOfficialModelName({
      sourcePath: asset.path,
      sourceUrl: asset.sourceUrl,
      displayName: asset.displayName,
      entityName: asset.name,
      parameterScriptMetadata: asset.parameterScriptMetadata,
      fallbackName: '模型',
    }),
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
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, ' ')
    .trim();
  if (!normalized) return [];
  const rawTokens = normalized.split(/\s+/).filter((tok) => tok.length >= 2);
  const tokens = new Set<string>(rawTokens);
  for (const tok of rawTokens) {
    const cjkRuns = tok.match(/[\u4e00-\u9fa5]{3,}/gu);
    if (!cjkRuns) continue;
    for (const run of cjkRuns) {
      for (let i = 0; i <= run.length - 2; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return [...tokens];
}

function estimateAssetTypicalDimensionsMeters(asset: AssetEntry): {
  minLen?: number;
  maxLen?: number;
  defaultLen?: number;
  defaultDepth?: number;
} {
  let minLen: number | undefined;
  let maxLen: number | undefined;
  let defaultLen: number | undefined;
  let defaultDepth: number | undefined;

  if (asset.parameterConfig?.parameters.length) {
    for (const p of asset.parameterConfig.parameters) {
      if (p.type !== 'number') continue;
      const keyLower = p.key.trim().toLowerCase();
      const labelClean = (p.label ?? '').replace(/[（(][^）)]*[）)]/gu, '').trim().toLowerCase();
      // 跳过站台/货箱/货格/暂存台等附属子件尺寸，防止覆盖整机总长
      if (
        /platform|cargo|slot|cell|buffer|leg|post|motor|density|spacing|gap|font|logo|fireproof/i.test(
          keyLower,
        ) ||
        /站台|货箱|货格|单格|暂存台|支撑脚|间距|密度/u.test(labelClean)
      ) {
        continue;
      }
      const unit = (p.unit ?? '').trim().toLowerCase();
      const scale =
        unit === 'mm' || unit === '毫米'
          ? 0.001
          : unit === 'cm' || unit === '厘米'
            ? 0.01
            : unit === 'dm' || unit === '分米'
              ? 0.1
              : 1;
      // 中文标签优先（修复 width[长度] / depth[宽度]）
      const isLenByLabel = /^(?:长度|主体长度|总长|线长|轨道长度|轨长|小车长度)$/u.test(labelClean);
      const isDepthByLabel = /^(?:宽度|深度|进深|小车宽度|有效宽)$/u.test(labelClean);
      if (
        isLenByLabel ||
        (!isDepthByLabel && !labelClean && /len|length|span/i.test(keyLower))
      ) {
        defaultLen = p.defaultValue * scale;
        if (typeof p.min === 'number') minLen = p.min * scale;
        if (typeof p.max === 'number') maxLen = p.max * scale;
      } else if (
        isDepthByLabel ||
        (!isLenByLabel && !labelClean && /width|depth/i.test(keyLower))
      ) {
        defaultDepth = p.defaultValue * scale;
      }
    }
  }

  if (defaultLen === undefined && asset.sourceModelDensity?.findings?.length) {
    let maxX = 0;
    let maxZ = 0;
    for (const f of asset.sourceModelDensity.findings) {
      if (Array.isArray(f.sizeMeters) && f.sizeMeters.length >= 3) {
        maxX = Math.max(maxX, f.sizeMeters[0] || 0);
        maxZ = Math.max(maxZ, f.sizeMeters[2] || 0);
      }
    }
    if (maxX > 0.1 || maxZ > 0.1) {
      defaultLen = Math.max(maxX, maxZ);
      defaultDepth = Math.min(maxX, maxZ);
    }
  }

  return { minLen, maxLen, defaultLen, defaultDepth };
}

/** 从当前场景已有真实模型实体提取兜底候选资产，优先从受控路径目录解析官方中文模型名，避免被实例改名（如 `1178`、`1排`）误导。 */
export function collectSceneFallbackModelAssets(scene: SceneDocument): AssetEntry[] {
  const byPath = new Map<string, AssetEntry>();
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const ma = ent?.components.modelAsset;
    if (!ent || ent.isFolder || !ma?.sourcePath || !ma.sourceUrl) continue;
    const normKey = ma.sourcePath.trim().toLowerCase();
    if (byPath.has(normKey)) continue;
    const officialName = resolveOfficialModelName({
      sourcePath: ma.sourcePath,
      sourceUrl: ma.sourceUrl,
      entityName: ent.name,
      parameterScriptMetadata: ma.parameterScriptMetadata,
      fallbackName: '场景模型',
    });
    byPath.set(normKey, {
      id: `scene_asset_${id}`,
      name: officialName,
      displayName: officialName,
      path: ma.sourcePath,
      sourceUrl: ma.sourceUrl,
      kind: 'model',
      libraryKind: 'model',
      ...(ma.assetRevision ? { assetRevision: ma.assetRevision } : {}),
      ...(ma.deviceType ? { deviceType: ma.deviceType } : {}),
      lengthUnit: ma.lengthUnit ?? 'meter',
      unitScaleToMeters: ma.unitScaleToMeters ?? 1,
      ...(ma.scriptAssets?.length ? { scriptAssets: ma.scriptAssets } : {}),
      ...(ma.parameterScriptMetadata?.length
        ? { parameterScriptMetadata: ma.parameterScriptMetadata }
        : {}),
      ...(ma.animationScriptMetadata?.length
        ? { animationScriptMetadata: ma.animationScriptMetadata }
        : {}),
      ...(ma.parameterConfig ? { parameterConfig: ma.parameterConfig } : {}),
      ...(ma.dataDrivenConfig ? { dataDrivenConfig: ma.dataDrivenConfig } : {}),
      ...(ma.builtInSlotBindingConfig
        ? { builtInSlotBindingConfig: ma.builtInSlotBindingConfig }
        : {}),
      ...(ma.layerChangePlatformBindingConfig
        ? { layerChangePlatformBindingConfig: ma.layerChangePlatformBindingConfig }
        : {}),
      ...(ma.runtimeCapabilities ? { runtimeCapabilities: ma.runtimeCapabilities } : {}),
      ...(ma.metaExtensions ? { metaExtensions: ma.metaExtensions } : {}),
    });
  }
  return [...byPath.values()];
}

function mergeUniqueCandidateAssets(
  libraryAssets: readonly AssetEntry[],
  scene: SceneDocument,
): AssetEntry[] {
  const merged = new Map<string, AssetEntry>();
  for (const a of libraryAssets) {
    if (
      a.kind !== 'model' ||
      a.libraryKind === 'environment' ||
      a.availability === 'deleted' ||
      a.availability === 'unavailable' ||
      !a.path ||
      !a.sourceUrl
    ) {
      continue;
    }
    merged.set(a.path.trim().toLowerCase(), a);
  }
  for (const fallback of collectSceneFallbackModelAssets(scene)) {
    const key = fallback.path.trim().toLowerCase();
    if (!merged.has(key)) {
      merged.set(key, fallback);
    }
  }
  return [...merged.values()];
}

/** 汇总项目模型库与当前场景已有模型模板的唯一可用真实模型列表（与摆放引擎候选池完全一致）。 */
export function collectAvailablePlacementModelAssets(
  libraryAssets: readonly AssetEntry[],
  scene: SceneDocument,
): AssetEntry[] {
  return mergeUniqueCandidateAssets(libraryAssets, scene);
}

/** 根据模型资产的 deviceType、数据驱动类型、显示名称与路径推断所属 CAD 设备大类。 */
export function inferAssetEquipmentCategory(asset: AssetEntry): CadEquipmentCategory {
  const officialName = resolveOfficialModelName({
    sourcePath: asset.path,
    sourceUrl: asset.sourceUrl,
    displayName: asset.displayName,
    entityName: asset.name,
    parameterScriptMetadata: asset.parameterScriptMetadata,
    fallbackName: '',
  });
  const rawText = [
    officialName,
    asset.deviceType ?? '',
    asset.dataDrivenConfig?.device.devType ?? '',
    asset.displayName ?? '',
    asset.name ?? '',
    asset.packagePath ?? '',
    asset.defaultAssetCode ?? '',
  ]
    .join(' ')
    .toLowerCase();

  const orderedCategories: readonly CadEquipmentCategory[] = [
    'stacker',
    'lift',
    'shuttle_rgv',
    'agv_station',
    'robot_workstation',
    'rack',
    'conveyor',
    'building_shell',
  ];
  for (const cat of orderedCategories) {
    const pats = CATEGORY_KEYWORDS[cat];
    if (pats.some((pat) => pat.test(rawText))) {
      return cat;
    }
  }
  return 'generic_equipment';
}

function isProjectManagedModelPath(
  rawPath: string | undefined,
  options?: ManagedAssetPathOptions,
  rawSourceUrl?: string | undefined,
): boolean {
  if (!isProjectManagedAssetPath(rawPath, options)) {
    return false;
  }
  if (rawSourceUrl !== undefined) {
    return inspectManagedAssetReference(rawPath, rawSourceUrl, options).status === 'managed';
  }
  return true;
}

/**
 * 为每个 CAD 设备组从可用模型库中按「官方模型名/设备类别 + 块名/图层/区域双字词语义 + 几何尺寸/长宽比 + 参数化与修订完整度」
 * 多维智能打分，始终输出 Top-5 推荐候选模型（保证非空模型库下一定能自动选出推荐模型，且优先项目受控目录与较新修订）。
 */
export function matchModelAssetsForCadGroup(
  group: CadEquipmentGroup,
  availableLibraryAssets: readonly AssetEntry[],
  pathOptions?: ManagedAssetPathOptions,
  referenceProfile?: CadReferenceSceneProfile | null,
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

  const groupContextText = [
    group.blockName ?? '',
    ...(group.innerLayerNames ?? []),
    group.layerName,
    group.displayName,
    group.officialModelName ?? '',
    group.regionName ?? '',
    ...group.zoneNames,
    ...group.sampleAssetCodes,
  ].join(' ');
  const groupTokens = tokenizeNameForSimilarity(groupContextText);
  const categoryPatterns = CATEGORY_KEYWORDS[group.category] ?? [];
  const cadLen = Math.max(0.2, group.avgLengthMeters);
  const cadDepth = Math.max(0.2, group.avgDepthMeters);
  const cadAspect = cadLen / cadDepth;
  const officialNeedle = group.officialModelName?.trim().toLowerCase() ?? null;

  const scored: Array<{
    item: CadEquipmentPlacementCandidateAsset;
    rawScore: number;
    isManagedPath: boolean;
    revisionKey: string;
  }> = [];
  for (const asset of modelAssets) {
    const assetName = resolveOfficialModelName({
      sourcePath: asset.path,
      sourceUrl: asset.sourceUrl,
      displayName: asset.displayName,
      entityName: asset.name,
      parameterScriptMetadata: asset.parameterScriptMetadata,
      fallbackName: asset.name.replace(/\.(gltf|glb)$/i, ''),
    });
    const assetText =
      `${assetName} ${asset.displayName ?? ''} ${asset.name} ${asset.packagePath ?? ''} ${asset.deviceType ?? ''} ${asset.defaultAssetCode ?? ''} ${asset.dataDrivenConfig?.device.devType ?? ''}`.toLowerCase();

    let score = 10;
    const reasons: string[] = [];

    // 0. 官方标准模型名精准命中（横梁式货架 / 双立柱堆垛机 / 链条机_链条 / 工位一体机 / 电柜 / 多穿货架 等）
    if (officialNeedle && assetName.toLowerCase().includes(officialNeedle)) {
      score += 40;
      reasons.push(`命中官方模型名「${group.officialModelName}」`);
    }

    // 0b. 参考样板场景常用模型优先校准加分
    const refTpl = findReferenceTemplateForAsset(referenceProfile, asset);
    if (refTpl) {
      if (officialNeedle && refTpl.officialName.toLowerCase().includes(officialNeedle)) {
        score += 24;
        reasons.push(`参考样板常用「${refTpl.officialName}」(×${refTpl.instanceCount})`);
      } else if (refTpl.category === group.category) {
        score += Math.min(18, 8 + Math.round(Math.log2(refTpl.instanceCount + 1) * 3));
        reasons.push(`参考样板同款「${refTpl.officialName}」(×${refTpl.instanceCount})`);
      }
    }

    // 1. 明确设备类型 / 语义大类命中
    if (categoryPatterns.length > 0 && categoryPatterns.some((pat) => pat.test(assetText))) {
      score += 55;
      reasons.push(`匹配类型「${group.categoryLabel}」`);
    } else if (group.category === 'generic_equipment') {
      for (const [catKey, pats] of Object.entries(CATEGORY_KEYWORDS)) {
        if (catKey === 'generic_equipment' || catKey === 'building_shell') continue;
        if (
          pats.some((p) => p.test(groupContextText)) &&
          pats.some((p) => p.test(assetText))
        ) {
          score += 32;
          reasons.push(`契合区域语义「${group.regionName || '上下文'}」`);
          break;
        }
      }
    }

    // 2. 块名 / 图层名 / 区域名双字词与词根交集
    if (groupTokens.length > 0) {
      let tokenHits = 0;
      for (const tok of groupTokens) {
        if (tok.length >= 2 && assetText.includes(tok)) tokenHits += 1;
      }
      if (tokenHits > 0) {
        score += Math.min(32, tokenHits * 10);
        reasons.push('名称/区域词根吻合');
      }
    }

    // 3. 物理几何尺寸与长宽比契合度打分
    const dims = estimateAssetTypicalDimensionsMeters(asset);
    if (
      dims.minLen !== undefined &&
      dims.maxLen !== undefined &&
      cadLen >= dims.minLen * 0.85 &&
      cadLen <= dims.maxLen * 1.15
    ) {
      score += 16;
      reasons.push(`尺寸(${cadLen.toFixed(1)}m)在参数范围内`);
    } else if (dims.defaultLen !== undefined && dims.defaultLen > 0.1) {
      const ratio = Math.max(cadLen, dims.defaultLen) / Math.max(0.1, Math.min(cadLen, dims.defaultLen));
      if (ratio <= 1.45) {
        score += 18;
        reasons.push(`外廓尺寸高度接近(${cadLen.toFixed(1)}m)`);
      } else if (ratio <= 2.2) {
        score += 9;
        reasons.push('尺寸量级相近');
      }
    }

    const isLinearAsset = /conv|输送|滚筒|链条|皮带|线体|rack|shelf|货架|立库/iu.test(assetText);
    if (cadAspect >= 2.6 && isLinearAsset) {
      score += 12;
      if (reasons.length === 0) reasons.push(`细长轮廓(${cadLen.toFixed(1)}×${cadDepth.toFixed(1)}m)契合线体/货架`);
    } else if (cadAspect < 2.6 && !isLinearAsset) {
      score += 12;
      if (reasons.length === 0) reasons.push(`紧凑轮廓(${cadLen.toFixed(1)}×${cadDepth.toFixed(1)}m)契合单机设备`);
    }

    // 4. 参数化自适应、修订标识与项目受控路径完整度加分/降权（避免优先选中临时外部路径导致发布失败）
    const hasParams = Boolean(asset.parameterConfig?.parameters.length);
    if (hasParams) {
      score += 8;
      if (score >= 45) reasons.push('支持按 CAD 自动调参');
    }
    if (asset.dataDrivenConfig) {
      score += 4;
    }
    if (asset.assetRevision?.trim()) {
      score += 3;
    }
    const managedPath = isProjectManagedModelPath(asset.path, pathOptions, asset.sourceUrl);
    if (!managedPath) {
      score -= 14;
      reasons.push('非项目受控目录（发布前需导入模型库）');
    }

    scored.push({
      rawScore: score,
      isManagedPath: managedPath,
      revisionKey: asset.assetRevision?.trim() ?? '',
      item: {
        assetPath: asset.path,
        sourceUrl: asset.sourceUrl,
        displayName: assetName,
        ...(asset.deviceType ? { deviceType: asset.deviceType } : {}),
        ...(asset.thumbnailUrl ? { thumbnailUrl: asset.thumbnailUrl } : {}),
        hasParameters: hasParams,
        matchScore: Math.max(1, Math.min(100, score)),
        matchReason: reasons.slice(0, 2).join(' · ') || '形态近似候选',
      },
    });
  }

  // 按未截断 rawScore 排序（确保项目受控路径与官方名优势不被 100 分展示上限抹平），并按自然数顺序比较修订版本（rev-10 > rev-2）
  scored.sort(
    (a, b) =>
      b.rawScore - a.rawScore ||
      Number(b.isManagedPath) - Number(a.isManagedPath) ||
      b.revisionKey.localeCompare(a.revisionKey, undefined, {
        numeric: true,
        sensitivity: 'base',
      }),
  );
  return scored.slice(0, 5).map((entry) => entry.item);
}

interface ResolvedModelForwardAxisSpec {
  localAxis: '+x' | '-x' | '+z' | '-z';
  /** Babylon 左手系绕 +Y 轴把模型局部前进轴对齐到 CAD 主轴 (cos θ, -sin θ) 所需叠加的偏航角。 */
  offsetRad: number;
  originMode: 'center' | 'start_end';
}

function hasStandardStartEndStackerSpecSignature(spec: CadFullModelAssetTemplateSpec): boolean {
  const dd = spec.dataDrivenConfig as
    | { specializedMotion?: { travel?: unknown } }
    | undefined;
  if (
    /EQ_双立柱单工堆垛机|EQ_双立柱堆垛机/iu.test(`${spec.sourcePath} ${spec.sourceUrl}`) ||
    Boolean(dd?.specializedMotion?.travel)
  ) {
    return true;
  }
  if (Array.isArray(spec.parameterScriptMetadata)) {
    for (const item of spec.parameterScriptMetadata) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const scriptName = String(rec.scriptFilename ?? '');
      const modelFile = String(rec.modelFilename ?? '');
      const values = rec.values as Record<string, { value?: unknown } | unknown> | undefined;
      const modelKeyRaw = values?.modelKey;
      const modelKey =
        typeof modelKeyRaw === 'string'
          ? modelKeyRaw
          : modelKeyRaw && typeof modelKeyRaw === 'object'
            ? String((modelKeyRaw as { value?: unknown }).value ?? '')
            : '';
      if (
        /EQ_双立柱单工堆垛机/iu.test(modelFile) ||
        /^newstacker$/i.test(modelKey) ||
        /^stacker\.model\.ts$/i.test(scriptName)
      ) {
        return true;
      }
    }
  }
  return false;
}

function resolveForwardAxisSpecFromTemplate(
  spec: CadFullModelAssetTemplateSpec,
  refTpl?: CadReferenceSceneModelTemplate | null,
): ResolvedModelForwardAxisSpec {
  const dd = spec.dataDrivenConfig as
    | { device?: { modelForwardAxis?: string }; specializedMotion?: { travel?: unknown } }
    | undefined;
  const hasStartEndSig = hasStandardStartEndStackerSpecSignature(spec);
  const axis = dd?.device?.modelForwardAxis;
  // Babylon 左手系 R_y(ψ): local +X -> (cos ψ, -sin ψ), local +Z -> (sin ψ, cos ψ)
  // 当 CAD 长轴方向由 feat.rotationY = θ 给定为 (cos θ, -sin θ) 时：
  // - local +Z 对齐 (cos θ, -sin θ) 需 sin(ψ)=cos(θ), cos(ψ)=-sin(θ) => ψ = θ + π/2
  // - local -Z 对齐 (cos θ, -sin θ) 需 -sin(ψ)=cos(θ), -cos(ψ)=-sin(θ) => ψ = θ - π/2
  if (axis === '-x') {
    return { localAxis: '-x', offsetRad: Math.PI, originMode: 'center' };
  }
  if (axis === '+z' || axis === 'z') {
    return {
      localAxis: '+z',
      offsetRad: Math.PI / 2,
      originMode: hasStartEndSig ? 'start_end' : (refTpl?.railOriginMode ?? 'center'),
    };
  }
  if (axis === '-z') {
    return { localAxis: '-z', offsetRad: -Math.PI / 2, originMode: 'center' };
  }
  if (axis === '+x' || axis === 'x') {
    return { localAxis: '+x', offsetRad: 0, originMode: 'center' };
  }
  if (hasStartEndSig) {
    return { localAxis: '+z', offsetRad: Math.PI / 2, originMode: 'start_end' };
  }
  if (refTpl?.inferredForwardAxis === '-x') {
    return { localAxis: '-x', offsetRad: Math.PI, originMode: refTpl.railOriginMode ?? 'center' };
  }
  if (refTpl?.inferredForwardAxis === '+z') {
    return {
      localAxis: '+z',
      offsetRad: Math.PI / 2,
      originMode: refTpl.railOriginMode ?? 'start_end',
    };
  }
  if (refTpl?.inferredForwardAxis === '-z') {
    return { localAxis: '-z', offsetRad: -Math.PI / 2, originMode: refTpl.railOriginMode ?? 'center' };
  }
  return { localAxis: '+x', offsetRad: 0, originMode: 'center' };
}

function computeWorldForwardVectorXZ(
  localAxis: '+x' | '-x' | '+z' | '-z',
  yawRad: number,
): { x: number; z: number } {
  const lx = localAxis === '+x' ? 1 : localAxis === '-x' ? -1 : 0;
  const lz = localAxis === '+z' ? 1 : localAxis === '-z' ? -1 : 0;
  const cos = Math.cos(yawRad);
  const sin = Math.sin(yawRad);
  return {
    x: lx * cos + lz * sin,
    z: -lx * sin + lz * cos,
  };
}

function resolveEffectiveRailLengthMetersFromSpec(
  spec: CadFullModelAssetTemplateSpec,
  finalParams: ModelParameterValues | undefined,
  fallbackLengthMeters: number,
): number {
  const bodyLenParam = spec.parameterConfig?.parameters.find((p) => p.key === 'bodyLength');
  if (bodyLenParam) {
    const unit = (bodyLenParam.unit ?? '').trim().toLowerCase();
    const scale =
      unit === 'mm' || unit === '毫米'
        ? 0.001
        : unit === 'cm' || unit === '厘米'
          ? 0.01
          : unit === 'dm' || unit === '分米'
            ? 0.1
            : 1;
    const raw = finalParams?.bodyLength;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw * scale;
    }
  }
  return Math.max(0.5, fallbackLengthMeters);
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

function buildHighlightPayloadFromFeatures(params: {
  highlightKey: string;
  regionTitle: string;
  accentColor: string;
  groundY: number;
  features: readonly CadEquipmentFeatureMeters[];
}): CadPlacementHighlightRegionPayload {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  const spots: CadPlacementHighlightSpot[] = [];

  for (const f of params.features) {
    const cos = Math.abs(Math.cos(f.rotationY));
    const sin = Math.abs(Math.sin(f.rotationY));
    const halfSpanX = (f.lengthMeters * cos + f.depthMeters * sin) / 2;
    const halfSpanZ = (f.lengthMeters * sin + f.depthMeters * cos) / 2;
    minX = Math.min(minX, f.center.x - halfSpanX);
    maxX = Math.max(maxX, f.center.x + halfSpanX);
    minZ = Math.min(minZ, f.center.z - halfSpanZ);
    maxZ = Math.max(maxZ, f.center.z + halfSpanZ);
    if (spots.length < 240) {
      spots.push({
        centerX: roundMeters(f.center.x),
        centerZ: roundMeters(f.center.z),
        lengthMeters: roundMeters(Math.max(0.25, f.lengthMeters)),
        depthMeters: roundMeters(Math.max(0.25, f.depthMeters)),
        rotationY: roundMeters(f.rotationY),
        ...(f.extractedAssetCode ? { label: f.extractedAssetCode } : {}),
      });
    }
  }

  if (!Number.isFinite(minX)) {
    minX = -1;
    maxX = 1;
    minZ = -1;
    maxZ = 1;
  }

  return {
    highlightKey: params.highlightKey,
    regionTitle: params.regionTitle,
    accentColor: params.accentColor,
    groundYMeters: params.groundY,
    bounds: {
      minX: roundMeters(minX),
      maxX: roundMeters(maxX),
      minZ: roundMeters(minZ),
      maxZ: roundMeters(maxZ),
      centerX: roundMeters((minX + maxX) / 2),
      centerZ: roundMeters((minZ + maxZ) / 2),
      widthMeters: roundMeters(Math.max(0.5, maxX - minX)),
      depthMeters: roundMeters(Math.max(0.5, maxZ - minZ)),
    },
    spots,
  };
}

function formatBoundsRangeText(bounds: {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}): string {
  return `X: ${bounds.minX.toFixed(1)}~${bounds.maxX.toFixed(1)}m, Z: ${bounds.minZ.toFixed(1)}~${bounds.maxZ.toFixed(1)}m`;
}

function normalizePlacementRegionBounds(
  raw: CadSelectionRegionBoundsMeters | null | undefined,
  drawing: CadDrawingAnalysis,
  groundY: number,
): CadSelectionRegionBoundsMeters | null {
  if (!raw || typeof raw !== 'object') return null;
  if (
    !Number.isFinite(raw.minX) ||
    !Number.isFinite(raw.maxX) ||
    !Number.isFinite(raw.minZ) ||
    !Number.isFinite(raw.maxZ)
  ) {
    return null;
  }
  const minX = roundMeters(Math.min(raw.minX, raw.maxX));
  const maxX = roundMeters(Math.max(raw.minX, raw.maxX));
  const minZ = roundMeters(Math.min(raw.minZ, raw.maxZ));
  const maxZ = roundMeters(Math.max(raw.minZ, raw.maxZ));
  const widthMeters = roundMeters(maxX - minX);
  const depthMeters = roundMeters(maxZ - minZ);
  if (widthMeters < 0.05 || depthMeters < 0.05) return null;
  return {
    cadEntityId: raw.cadEntityId ?? drawing.cadEntityId,
    drawingName: raw.drawingName ?? drawing.drawingName,
    minX,
    maxX,
    minZ,
    maxZ,
    groundYMeters: Number.isFinite(raw.groundYMeters) ? roundMeters(raw.groundYMeters) : groundY,
    widthMeters,
    depthMeters,
    centerX: roundMeters((minX + maxX) / 2),
    centerZ: roundMeters((minZ + maxZ) / 2),
    label: raw.label?.trim() || '框选区域',
  };
}

/**
 * L1 零副作用 CAD 真实模型设备摆放与参数适配方案生成器：
 * - 自动识别图纸（或用户框选的局部 CAD 区域）中的设备块、闭合轮廓与输送段，划分明确空间区域并关联邻近编号与尺寸标注；
 * - 合并项目模型库 + 本地工程资产 + 当前场景已有模型模板，为每个设备组自动选出最佳推荐模型（支持在卡片中手动替换并同步高亮核对）；
 * - 命中参数化模型且开启 `autoFitParameters` 时，落地前即自动按 CAD 轮廓与标注尺寸推算精准参数值！
 */
export function previewCadEquipmentPlacementPlan(
  options: PreviewCadEquipmentPlacementOptions,
): PreviewCadEquipmentPlacementResult {
  const { scene, drawing } = options;
  const referenceProfile = options.referenceProfile ?? null;
  const candidatePool = mergeUniqueCandidateAssets(
    options.availableLibraryAssets ?? [],
    scene,
  );
  const hasExplicitElevation =
    typeof options.elevationOffsetMeters === 'number' &&
    Number.isFinite(options.elevationOffsetMeters);
  const elevationOffsetMeters = roundMeters(
    hasExplicitElevation ? options.elevationOffsetMeters! : 0,
  );
  const defaultAutoFit = options.autoFitParameters !== false;
  const skipExistingWithinMeters = Math.max(
    0,
    Math.min(10, options.skipExistingWithinMeters ?? 0.5),
  );
  const maxPlacements = Math.max(1, Math.min(1000, options.maxPlacements ?? 300));
  const useReferenceGroundY =
    Boolean(referenceProfile) &&
    Math.abs(drawing.groundYMeters) < 1e-3 &&
    Math.abs(referenceProfile!.dominantGroundYMeters) >= 0.01;
  const baseGroundY = useReferenceGroundY
    ? referenceProfile!.dominantGroundYMeters
    : drawing.groundYMeters;
  const groundY = roundMeters(baseGroundY + elevationOffsetMeters);
  const normalizedRegionBounds = normalizePlacementRegionBounds(
    options.regionBounds,
    drawing,
    groundY,
  );

  const extracted = extractCadEquipmentFeatures(drawing, {
    layerFilter: options.layerFilter,
    zoneNameFilter: options.zoneNameFilter ?? null,
    categoryFilter: options.categoryFilter,
    regionBounds: normalizedRegionBounds,
    includeConveyorSegments: true,
    maxFeatures: maxPlacements * 2,
    referenceProfile,
  });

  const warnings = [...extracted.warnings];
  const assetByPath = new Map<string, AssetEntry>();
  for (const a of candidatePool) {
    assetByPath.set(a.path, a);
    assetByPath.set(a.path.trim().toLowerCase(), a);
  }

  const trimmedPreferredAssetPath =
    typeof options.preferredAssetPath === 'string' && options.preferredAssetPath.trim()
      ? options.preferredAssetPath.trim()
      : null;
  const preferredAsset = trimmedPreferredAssetPath
    ? (assetByPath.get(trimmedPreferredAssetPath) ??
      assetByPath.get(trimmedPreferredAssetPath.toLowerCase()) ??
      null)
    : null;
  if (trimmedPreferredAssetPath && !preferredAsset) {
    warnings.push(
      `您指定的模型（${trimmedPreferredAssetPath}）当前不在可用模型库中，已自动回退为按 CAD 特征智能推荐模型。`,
    );
  }
  const preferredPlacementMode: CadEquipmentPlacementMode | null =
    options.preferredPlacementMode === 'model_asset' ||
    options.preferredPlacementMode === 'placeholder' ||
    options.preferredPlacementMode === 'skip'
      ? options.preferredPlacementMode
      : preferredAsset
        ? 'model_asset'
        : null;
  const preferredRotationOffsetDeg = Number.isFinite(options.preferredRotationOffsetDeg)
    ? options.preferredRotationOffsetDeg!
    : 0;
  const preferredAssetDisplayName =
    preferredAsset?.displayName?.trim() || preferredAsset?.name || null;

  const effectiveGroups: CadEquipmentGroup[] = [...extracted.groups];
  let effectiveTotalFeatures = extracted.totalFeatures;
  let usedUserRegionCenterFallback = false;

  const syntheticGroupKey = normalizedRegionBounds
    ? `user_region::${createShortStableHash(
        `${normalizedRegionBounds.minX.toFixed(2)},${normalizedRegionBounds.maxX.toFixed(2)},${normalizedRegionBounds.minZ.toFixed(2)},${normalizedRegionBounds.maxZ.toFixed(2)}`,
      )}`
    : null;
  const syntheticOverride = syntheticGroupKey
    ? options.groupOverrides?.[syntheticGroupKey]
    : undefined;
  const syntheticOverrideAsset = syntheticOverride?.assetPath
    ? (assetByPath.get(syntheticOverride.assetPath) ??
      assetByPath.get(syntheticOverride.assetPath.trim().toLowerCase()) ??
      null)
    : null;

  // 若用户在空白/无标准 CAD 设备块的框选区明确选择了具体模型或 3D 占位体块（或在卡片中原地修改了已生成的空白区合成组），
  // 自动在框选区中心生成/保留放置点位，避免“选好模型却 0 项可摆”或卡片编辑后合成组消失
  if (
    effectiveGroups.length === 0 &&
    normalizedRegionBounds &&
    ((preferredPlacementMode === 'model_asset' && preferredAsset !== null) ||
      preferredPlacementMode === 'placeholder' ||
      Boolean(syntheticOverride))
  ) {
    const categoryAsset = syntheticOverrideAsset ?? preferredAsset;
    const fallbackCategory: CadEquipmentCategory = categoryAsset
      ? inferAssetEquipmentCategory(categoryAsset)
      : options.categoryFilter?.[0] ?? 'generic_equipment';
    const fallbackCategoryLabel = CAD_EQUIPMENT_CATEGORY_LABELS[fallbackCategory];
    const major = roundMeters(
      Math.max(0.25, normalizedRegionBounds.widthMeters, normalizedRegionBounds.depthMeters),
    );
    const minor = roundMeters(
      Math.max(0.25, Math.min(normalizedRegionBounds.widthMeters, normalizedRegionBounds.depthMeters)),
    );
    const alignAlongZ = normalizedRegionBounds.depthMeters > normalizedRegionBounds.widthMeters;
    const regionLabelName = normalizedRegionBounds.label?.trim() || '框选区域';
    const resolvedSyntheticKey = syntheticGroupKey!;
    const syntheticFeature: CadEquipmentFeatureMeters = {
      featureId: 'cad_eq_user_region_1',
      groupKey: resolvedSyntheticKey,
      category: fallbackCategory,
      categoryLabel: fallbackCategoryLabel,
      sourceKind: 'polyline_footprint',
      layerName: 'USER_SELECTION',
      blockName: null,
      displayLabel: `${regionLabelName}指定放置 (${normalizedRegionBounds.widthMeters.toFixed(1)}×${normalizedRegionBounds.depthMeters.toFixed(1)}m)`,
      center: {
        x: normalizedRegionBounds.centerX,
        z: normalizedRegionBounds.centerZ,
      },
      groundYMeters: groundY,
      lengthMeters: major,
      depthMeters: minor,
      rotationY: alignAlongZ ? roundMeters(Math.PI / 2) : 0,
      extractedAssetCode: null,
      extractedDimensions: null,
      nearbyAnnotations: [],
      zoneName: null,
      regionName: regionLabelName,
      regionSource: 'user_selection',
    };
    effectiveGroups.push({
      groupKey: resolvedSyntheticKey,
      category: fallbackCategory,
      categoryLabel: fallbackCategoryLabel,
      layerName: 'USER_SELECTION',
      blockName: null,
      displayName: `${regionLabelName}指定放置 (${normalizedRegionBounds.widthMeters.toFixed(1)}×${normalizedRegionBounds.depthMeters.toFixed(1)}m)`,
      sourceKind: 'polyline_footprint',
      avgLengthMeters: major,
      avgDepthMeters: minor,
      sampleAssetCodes: [],
      zoneNames: [],
      regionName: regionLabelName,
      regionSource: 'user_selection',
      features: [syntheticFeature],
    });
    effectiveTotalFeatures = 1;
    usedUserRegionCenterFallback = true;
    warnings.length = 0;
  }

  const regionHashPart = normalizedRegionBounds
    ? `:rect:${normalizedRegionBounds.minX.toFixed(2)},${normalizedRegionBounds.maxX.toFixed(2)},${normalizedRegionBounds.minZ.toFixed(2)},${normalizedRegionBounds.maxZ.toFixed(2)}`
    : '';
  const filterHashPart = `${options.zoneNameFilter ? `:z:${options.zoneNameFilter}` : ''}${
    options.layerFilter?.length ? `:l:${options.layerFilter.join(',')}` : ''
  }${options.categoryFilter?.length ? `:c:${options.categoryFilter.join(',')}` : ''}${
    preferredAsset ? `:pa:${preferredAsset.path.toLowerCase()}` : ''
  }${
    preferredPlacementMode && !preferredAsset ? `:pm:${preferredPlacementMode}` : ''
  }${preferredRotationOffsetDeg !== 0 ? `:pr:${preferredRotationOffsetDeg}` : ''}`;
  const planId =
    options.planId?.trim() ||
    `cadplace_${createShortStableHash(`${drawing.cadEntityId}:${drawing.drawingName}:${elevationOffsetMeters}${regionHashPart}${filterHashPart}`)}`;
  const rootFolderId = `folder_${planId}_root`;
  const regionFolderSuffix = normalizedRegionBounds
    ? `_框选区(${normalizedRegionBounds.widthMeters.toFixed(1)}×${normalizedRegionBounds.depthMeters.toFixed(1)}m)`
    : '';
  const rootFolderName = `CAD设备摆放_${drawing.drawingName}${regionFolderSuffix}${
    Math.abs(elevationOffsetMeters) > 1e-4 ? `_+${elevationOffsetMeters}m` : ''
  }`;

  const occupiedCodes = collectExistingAssetCodes(scene);
  const preExistingCodeEntityMap = new Map<string, Entity>();
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const code = ent?.components.modelAsset?.assetCode?.trim().toUpperCase();
    if (ent && !ent.isFolder && code && !preExistingCodeEntityMap.has(code)) {
      preExistingCodeEntityMap.set(code, ent);
    }
  }
  const shiftedCodeNotices: string[] = [];
  let unclosedHandoffDueToNoAutoFit = 0;
  const placements: FrozenCadEquipmentPlacementItem[] = [];
  const groupSummaries: CadEquipmentPlacementGroupSummary[] = [];

  let matchedGroups = 0;
  let unmatchedGroups = 0;
  let totalPlannedModels = 0;
  let totalPlannedPlaceholders = 0;
  let totalSkippedExisting = 0;
  let totalParametricFitted = 0;
  let totalAutoClosedBaffles = 0;
  let totalReferenceCalibrated = 0;

  let lowConfidenceAutoGroups = 0;
  let usedPreferredAssetCount = 0;
  let usedPreferredPlaceholderCount = 0;
  let usedManualOverrideCount = 0;

  const pathOptions: ManagedAssetPathOptions | undefined = options.projectRoot
    ? { projectRoot: options.projectRoot }
    : undefined;

  for (const group of effectiveGroups) {
    const recommended = matchModelAssetsForCadGroup(
      group,
      candidatePool,
      pathOptions,
      referenceProfile,
    );
    const override = options.groupOverrides?.[group.groupKey];

    let selectedAsset: AssetEntry | null = null;
    let isManualSelection = false;
    let selectedByPreferredModel = false;
    if (override?.assetPath) {
      selectedAsset =
        assetByPath.get(override.assetPath) ??
        assetByPath.get(override.assetPath.trim().toLowerCase()) ??
        null;
      isManualSelection = Boolean(selectedAsset);
    } else if (override?.assetPath === undefined) {
      if (preferredPlacementMode === 'model_asset' && preferredAsset) {
        selectedAsset = preferredAsset;
        isManualSelection = true;
        selectedByPreferredModel = true;
      } else if (preferredPlacementMode !== 'placeholder' && preferredPlacementMode !== 'skip' && recommended[0]) {
        selectedAsset =
          assetByPath.get(recommended[0].assetPath) ??
          assetByPath.get(recommended[0].assetPath.trim().toLowerCase()) ??
          null;
      }
    }

    let placementMode: CadEquipmentPlacementMode;
    let selectedByPreferredPlaceholder = false;
    if (override?.placementMode) {
      placementMode =
        override.placementMode === 'model_asset' && !selectedAsset
          ? 'skip'
          : override.placementMode;
      usedManualOverrideCount += 1;
    } else if (preferredPlacementMode === 'placeholder') {
      placementMode = 'placeholder';
      selectedByPreferredPlaceholder = true;
      usedPreferredPlaceholderCount += 1;
    } else if (preferredPlacementMode === 'skip') {
      placementMode = 'skip';
    } else {
      placementMode = selectedAsset ? 'model_asset' : 'skip';
    }

    let recommendationConfidence: CadPlacementRecommendationConfidence = 'none';
    let recommendationReason: string | null = null;
    if (placementMode === 'model_asset' && selectedAsset) {
      if (selectedByPreferredModel) {
        usedPreferredAssetCount += 1;
        recommendationConfidence = 'manual';
        recommendationReason = usedUserRegionCenterFallback
          ? '已按用户框选后指定模型在选区中心定位'
          : '已按用户框选后指定模型绑定';
      } else if (isManualSelection && override?.assetPath !== recommended[0]?.assetPath) {
        recommendationConfidence = 'manual';
        recommendationReason = '已由用户手动替换指定';
      } else if (recommended[0]) {
        recommendationReason = recommended[0].matchReason;
        if (recommended[0].matchScore >= 60) {
          recommendationConfidence = 'high';
        } else if (recommended[0].matchScore >= 35) {
          recommendationConfidence = 'medium';
        } else {
          recommendationConfidence = 'low';
          lowConfidenceAutoGroups += 1;
        }
      } else {
        recommendationConfidence = 'manual';
      }
    } else if (placementMode === 'placeholder' && selectedByPreferredPlaceholder) {
      recommendationReason = usedUserRegionCenterFallback
        ? '已按用户选择的 3D 占位体块在选区中心定位'
        : '已按用户选择统一使用 3D 占位体块';
    }

    const rotationOffsetDeg = Number.isFinite(override?.rotationOffsetDeg)
      ? override!.rotationOffsetDeg!
      : preferredRotationOffsetDeg;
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
    const matchedReferenceTemplate =
      placementMode === 'model_asset' && selectedAsset
        ? findReferenceTemplateForAsset(referenceProfile, selectedAsset)
        : null;

    // 按空间 X -> Z 排序，保证自动生成的资产编号整齐有序
    const sortedFeatures: CadEquipmentFeatureMeters[] = [...group.features].sort((a, b) =>
      Math.abs(a.center.x - b.center.x) > 0.3
        ? a.center.x - b.center.x
        : a.center.z - b.center.z,
    );

    let plannedForGroup = 0;
    let skippedForGroup = 0;
    let groupAutoDisabledBaffles = false;
    const sampleCodesForGroup: string[] = [];
    let firstParamPreview: string | null = null;

    if (placementMode !== 'skip') {
      const codePrefix =
        modelSpecTemplate?.defaultAssetCodePrefix ||
        CATEGORY_DEFAULT_PREFIX[group.category] ||
        'EQ';
      const forwardSpec = modelSpecTemplate
        ? resolveForwardAxisSpecFromTemplate(modelSpecTemplate, matchedReferenceTemplate)
        : { localAxis: '+x' as const, offsetRad: 0, originMode: 'center' as const };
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
        const useRefAnchorYaw =
          placementMode === 'model_asset' &&
          feat.sourceKind === 'annotation_anchor' &&
          Math.abs(feat.rotationY) < 1e-4 &&
          Boolean(matchedReferenceTemplate?.dominantYawDeg.length);
        const finalRotY = useRefAnchorYaw
          ? normalizeAngleRad(degToRad(matchedReferenceTemplate!.dominantYawDeg[0]) + userRotOffsetRad)
          : normalizeAngleRad(feat.rotationY + forwardSpec.offsetRad + userRotOffsetRad);

        if (placementMode === 'model_asset' && modelSpecTemplate) {
          if (feat.extractedAssetCode) {
            const existingSameCode = preExistingCodeEntityMap.get(
              feat.extractedAssetCode.trim().toUpperCase(),
            );
            if (existingSameCode) {
              const dist = Math.hypot(
                existingSameCode.components.transform.position.x - feat.center.x,
                existingSameCode.components.transform.position.z - feat.center.z,
              );
              if (shiftedCodeNotices.length < 4) {
                shiftedCodeNotices.push(
                  `编号「${feat.extractedAssetCode}」在场景中已存在（「${existingSameCode.name}」，距当前 CAD 点 ${dist.toFixed(2)}m）`,
                );
              }
            }
          }
          const assetCode = allocateUniqueAssetCode(
            feat.extractedAssetCode,
            codePrefix,
            fIdx + 1,
            occupiedCodes,
          );
          if (sampleCodesForGroup.length < 5) sampleCodesForGroup.push(assetCode);

          let finalParams: ModelParameterValues | undefined = modelSpecTemplate.parameterValues
            ? { ...modelSpecTemplate.parameterValues }
            : undefined;
          let appliedRefCalibration = useRefAnchorYaw;
          if (
            matchedReferenceTemplate &&
            Object.keys(matchedReferenceTemplate.parameterDefaults).length > 0 &&
            modelSpecTemplate.parameterConfig?.parameters.length
          ) {
            const validKeys = new Set(
              modelSpecTemplate.parameterConfig.parameters.map((p) => p.key),
            );
            const seeded: ModelParameterValues = { ...(finalParams ?? {}) };
            for (const [k, v] of Object.entries(matchedReferenceTemplate.parameterDefaults)) {
              if (validKeys.has(k)) {
                seeded[k] = v;
                appliedRefCalibration = true;
              }
            }
            finalParams = seeded;
          }
          if (!autoFitForGroup && feat.warehouseMeta?.isStackerHandoffStation) {
            unclosedHandoffDueToNoAutoFit += 1;
          }
          if (autoFitForGroup && modelSpecTemplate.parameterConfig?.parameters.length) {
            const wm = feat.warehouseMeta;
            const fitted = fitModelParametersToCadFeature(
              modelSpecTemplate.parameterConfig,
              finalParams,
              {
                lengthMeters: feat.lengthMeters,
                depthMeters: feat.depthMeters,
                columns: wm?.columnCount,
                cellWidthMeters: wm?.cellWidthMeters,
                cellDepthMeters: wm?.cellDepthMeters,
                doubleDeepEnabled: wm?.doubleDeepEnabled,
                deepSlotGapMeters: wm?.deepSlotGapMeters,
                railLengthMeters: wm?.railLengthMeters,
                isStackerHandoffStation: wm?.isStackerHandoffStation,
                handoffReason: wm?.handoffReason,
                annotationDimensions: feat.extractedDimensions,
                referenceParameterDefaults: matchedReferenceTemplate?.parameterDefaults ?? null,
                sourceLabel: feat.displayLabel,
              },
            );
            finalParams = fitted.nextValues;
            if (fitted.changes.length > 0) {
              totalParametricFitted += 1;
              const disabledBaffle = fitted.changes.some(
                (c) =>
                  c.parameterType === 'boolean' &&
                  c.newValue === false &&
                  (/show_?plate_?[ab]|show_?baffle_?[ab]/i.test(c.parameterKey) ||
                    /显示挡板\s*[ab]/iu.test(c.parameterLabel)),
              );
              if (disabledBaffle) {
                totalAutoClosedBaffles += 1;
                groupAutoDisabledBaffles = true;
              }
              if (!firstParamPreview) {
                firstParamPreview = fitted.changes
                  .slice(0, 4)
                  .map((c) =>
                    c.parameterType === 'boolean'
                      ? `${c.parameterLabel}→${c.newValue ? '开' : '关'}`
                      : `${c.parameterLabel}→${c.newValue}${c.unit ?? ''}`,
                  )
                  .join('，');
              }
            }
          }

          const placementScale = matchedReferenceTemplate?.hasNonUnitScale
            ? vector3(
                matchedReferenceTemplate.typicalScale.x,
                matchedReferenceTemplate.typicalScale.y,
                matchedReferenceTemplate.typicalScale.z,
              )
            : vector3(1, 1, 1);
          const placementGroundY =
            useReferenceGroundY && matchedReferenceTemplate
              ? roundMeters(matchedReferenceTemplate.typicalGroundYMeters + elevationOffsetMeters)
              : groundY;
          if (
            matchedReferenceTemplate?.hasNonUnitScale ||
            (useReferenceGroundY && matchedReferenceTemplate) ||
            appliedRefCalibration
          ) {
            totalReferenceCalibrated += 1;
          }

          // 端头基准堆垛机（原点在局部 z=0 起点、轨道沿局部 +Z 延伸 [0, +bodyLength]）：
          // 必须将实体原点补偿至轨道起点端头（center - forwardDir * L / 2），避免轨道偏出半条巷道
          let placementX = feat.center.x;
          let placementZ = feat.center.z;
          if (forwardSpec.originMode === 'start_end') {
            const effectiveRailLen = resolveEffectiveRailLengthMetersFromSpec(
              modelSpecTemplate,
              finalParams,
              feat.warehouseMeta?.railLengthMeters ?? feat.lengthMeters,
            );
            const fwd = computeWorldForwardVectorXZ(forwardSpec.localAxis, finalRotY);
            placementX = roundMeters(feat.center.x - fwd.x * (effectiveRailLen / 2));
            placementZ = roundMeters(feat.center.z - fwd.z * (effectiveRailLen / 2));
          }

          placements.push({
            kind: 'model',
            entityId,
            name: `${modelSpecTemplate.displayName}_${assetCode}`,
            groupKey: group.groupKey,
            category: group.category,
            sourceLayerName: feat.layerName,
            assetCode,
            position: vector3(placementX, placementGroundY, placementZ),
            rotation: vector3(0, finalRotY, 0),
            scale: placementScale,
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

    const regionId = `reg_${createShortStableHash(group.regionName)}`;
    const groupHighlight = buildHighlightPayloadFromFeatures({
      highlightKey: `group:${planId}:${group.groupKey}`,
      regionTitle: `${group.regionName} · ${group.displayName}`,
      accentColor: CATEGORY_PLACEHOLDER_COLORS[group.category] ?? '#38bdf8',
      groundY,
      features: group.features,
    });
    const regionLabel = `${group.regionName} [${formatBoundsRangeText(groupHighlight.bounds)}]`;

    groupSummaries.push({
      groupKey: group.groupKey,
      displayName: group.displayName,
      category: group.category,
      categoryLabel: group.categoryLabel,
      layerName: group.layerName,
      blockName: group.blockName,
      regionId,
      regionLabel,
      featureCount: group.features.length,
      plannedCreateCount: plannedForGroup,
      skippedExistingCount: skippedForGroup,
      avgDimensionsMeters: `${group.avgLengthMeters.toFixed(2)}m × ${group.avgDepthMeters.toFixed(2)}m`,
      placementMode,
      selectedAssetPath: selectedAsset?.path ?? null,
      selectedAssetName:
        selectedAsset?.displayName?.trim() || selectedAsset?.name || null,
      ...(selectedAsset?.assetRevision ? { selectedAssetRevision: selectedAsset.assetRevision } : {}),
      ...(group.officialModelName ? { officialModelName: group.officialModelName } : {}),
      recommendationConfidence,
      recommendationReason,
      rotationOffsetDeg,
      autoFitParameters: autoFitForGroup,
      ...(group.handoffStationCount ? { handoffStationCount: group.handoffStationCount } : {}),
      ...(groupAutoDisabledBaffles ? { autoDisabledBaffles: true } : {}),
      sampleAssetCodes:
        sampleCodesForGroup.length > 0 ? sampleCodesForGroup : group.sampleAssetCodes,
      ...(firstParamPreview ? { parameterPreviewText: firstParamPreview } : {}),
      recommendedAssets: recommended,
      highlightPayload: groupHighlight,
    });
  }

  const regionBucketMap = new Map<
    string,
    {
      regionId: string;
      regionName: string;
      regionSource: 'cad_zone' | 'cad_annotation' | 'spatial_quadrant' | 'user_selection';
      groupKeys: string[];
      features: CadEquipmentFeatureMeters[];
    }
  >();
  for (const grp of effectiveGroups) {
    const regionId = `reg_${createShortStableHash(grp.regionName)}`;
    const existing = regionBucketMap.get(regionId);
    if (existing) {
      existing.groupKeys.push(grp.groupKey);
      existing.features.push(...grp.features);
      if (grp.regionSource === 'cad_zone') existing.regionSource = 'cad_zone';
    } else {
      regionBucketMap.set(regionId, {
        regionId,
        regionName: grp.regionName,
        regionSource: grp.regionSource,
        groupKeys: [grp.groupKey],
        features: [...grp.features],
      });
    }
  }

  const regions: CadEquipmentPlacementRegionSummary[] = [...regionBucketMap.values()]
    .sort((a, b) => b.features.length - a.features.length)
    .map((bucket) => {
      const highlightPayload = buildHighlightPayloadFromFeatures({
        highlightKey: `region:${planId}:${bucket.regionId}`,
        regionTitle: bucket.regionName,
        accentColor: '#38bdf8',
        groundY,
        features: bucket.features,
      });
      return {
        regionId: bucket.regionId,
        regionName: bucket.regionName,
        regionSource: bucket.regionSource,
        boundsText: formatBoundsRangeText(highlightPayload.bounds),
        groupCount: bucket.groupKeys.length,
        featureCount: bucket.features.length,
        groupKeys: bucket.groupKeys,
        highlightPayload,
      };
    });

  if (usedUserRegionCenterFallback && normalizedRegionBounds) {
    const primaryGroup = groupSummaries[0];
    if (placements.length > 0) {
      const actualChoiceLabel =
        primaryGroup?.placementMode === 'placeholder'
          ? '3D 占位体块'
          : (primaryGroup?.selectedAssetName ?? preferredAssetDisplayName ?? '指定模型');
      warnings.push(
        `框选区域内未检出标准 CAD 设备块或闭合轮廓，已按「${actualChoiceLabel}」在框选区域中心 (${normalizedRegionBounds.centerX.toFixed(1)}m, ${normalizedRegionBounds.centerZ.toFixed(1)}m) 定位生成放置方案；您可在下方调整朝向、替换模型或调参后确认写入场景。`,
      );
    } else if (totalSkippedExisting > 0) {
      warnings.push(
        `框选区域内未检出标准 CAD 设备块，且选区中心 (${normalizedRegionBounds.centerX.toFixed(1)}m, ${normalizedRegionBounds.centerZ.toFixed(1)}m) 附近 ${skipExistingWithinMeters}m 内已存在其他模型设备，已自动跳过以防重复叠放。`,
      );
    } else {
      warnings.push(
        `框选区域中心点位当前已设为暂不摆放（跳过）；您可在下方下拉重新选择真实模型或 3D 占位体块。`,
      );
    }
  }

  if (candidatePool.length === 0 && effectiveGroups.length > 0 && preferredPlacementMode !== 'placeholder') {
    warnings.push(
      '当前项目模型库为空（0 个可用 GLB 模型），未能自动绑定真实模型；请先打开包含模型库的项目或导入模型包，也可在下方切换为 3D 占位体块。',
    );
  } else if (lowConfidenceAutoGroups > 0) {
    warnings.push(
      `有 ${lowConfidenceAutoGroups} 组设备图层命名较笼统，已按外廓尺寸与区域语义自动预选近似推荐模型（标有橙色提示）；建议点击对应组的「在场景高亮定位」查看图纸实际区域后按需手动替换。`,
    );
  }
  if (totalSkippedExisting > 0 && !usedUserRegionCenterFallback) {
    warnings.push(
      `检测到 ${totalSkippedExisting} 处 CAD 位置 ${skipExistingWithinMeters}m 内已存在模型设备，已自动跳过以防重复叠放。`,
    );
  }
  if (shiftedCodeNotices.length > 0) {
    warnings.push(
      `【续改重号提醒】${shiftedCodeNotices.join('；')}。若属于已人工移位或改名的已有实例，请在执行前跳过对应组或人工核对，避免重复摆放（当前已自动为其分配不冲突的新编码）。`,
    );
  }
  if (referenceProfile && totalReferenceCalibrated > 0) {
    warnings.push(
      `已按参考样板「${referenceProfile.sceneName}」校准 ${totalReferenceCalibrated} 台设备的默认参数、缩放比例${useReferenceGroundY ? `与落地标高 Y≈${referenceProfile.dominantGroundYMeters.toFixed(3)}m` : ''}。`,
    );
  }
  if (unclosedHandoffDueToNoAutoFit > 0) {
    warnings.push(
      `【交接站台挡板警示】已关闭自动参数拟合，有 ${unclosedHandoffDueToNoAutoFit} 台堆垛机交接站台链条机未自动关闭「显示挡板A/B」(showPlateA/showPlateB)；落位后请务必手工关闭或调用 preview_fix_handoff_baffles。`,
    );
  }

  const effectivePreferredAssetPath =
    usedPreferredAssetCount > 0 && preferredAsset ? preferredAsset.path : null;
  const effectivePreferredAssetName =
    usedPreferredAssetCount > 0 && preferredAssetDisplayName ? preferredAssetDisplayName : null;
  const effectivePreferredPlacementMode: CadEquipmentPlacementMode | null =
    usedPreferredAssetCount > 0
      ? 'model_asset'
      : usedPreferredPlaceholderCount > 0
        ? 'placeholder'
        : preferredPlacementMode === 'skip' && usedManualOverrideCount === 0
          ? 'skip'
          : null;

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
          ...(normalizedRegionBounds ? { regionBounds: normalizedRegionBounds } : {}),
          ...(effectivePreferredAssetName
            ? { preferredAssetName: effectivePreferredAssetName }
            : {}),
          placements,
          skippedExistingCount: totalSkippedExisting,
          parametricFittedCount: totalParametricFitted,
        }
      : null;

  const availableModelAssets: CadEnvPlanModelAssetOption[] = candidatePool
    .slice(0, 200)
    .map((a) => ({
      assetPath: a.path,
      sourceUrl: a.sourceUrl,
      displayName: a.displayName?.trim() || a.name,
      ...(a.deviceType ? { deviceType: a.deviceType } : {}),
      ...(a.thumbnailUrl ? { thumbnailUrl: a.thumbnailUrl } : {}),
      hasParameters: Boolean(a.parameterConfig?.parameters.length),
    }));

  const scopePrefixText = normalizedRegionBounds
    ? `已在框选 CAD 区域（${normalizedRegionBounds.widthMeters.toFixed(1)}m × ${normalizedRegionBounds.depthMeters.toFixed(1)}m，${formatBoundsRangeText(normalizedRegionBounds)}）内`
    : `已在 ${regions.length} 个空间区域`;
  const userChoiceText =
    effectivePreferredAssetName && effectivePreferredPlacementMode === 'model_asset'
      ? `按您选择的「${effectivePreferredAssetName}」`
      : effectivePreferredPlacementMode === 'placeholder'
        ? '按您选择的 3D 占位体块模式'
        : usedManualOverrideCount > 0
          ? '按当前手动配置'
          : '自动选出并';

  const card: CadEquipmentPlacementPlanCardPayload = {
    cardType: 'cad_equipment_placement_plan',
    planId,
    title: normalizedRegionBounds
      ? `CAD 框选区域模型设备摆放方案：${drawing.drawingName}（${normalizedRegionBounds.widthMeters.toFixed(1)}×${normalizedRegionBounds.depthMeters.toFixed(1)}m）`
      : `CAD 模型设备摆放与参数适配方案：${drawing.drawingName}`,
    summary:
      placements.length > 0
        ? `${scopePrefixText}${usedUserRegionCenterFallback ? '定位到选区中心，' : `识别出 ${effectiveGroups.length} 类设备（共 ${effectiveTotalFeatures} 处），`}${userChoiceText}预计摆放 ${totalPlannedModels} 台真实模型${totalPlannedPlaceholders > 0 ? ` + ${totalPlannedPlaceholders} 个 3D 占位块` : ''}${totalParametricFitted > 0 ? `（含 ${totalParametricFitted} 台自动按 CAD 拟合参数）` : ''}。点击下方区域可在 3D 场景高亮定位并随时手动替换模型。`
        : `${scopePrefixText}${usedUserRegionCenterFallback ? '定位到选区中心，' : `识别出 ${effectiveGroups.length} 类设备（共 ${effectiveTotalFeatures} 处），`}当前暂无待创建项；可在下方下拉挑选模型、切换 3D 占位体块或调整框选范围。`,
    cadEntityId: drawing.cadEntityId,
    drawingName: drawing.drawingName,
    sourceUnitName: drawing.unitInfo.sourceUnitName,
    unitScaleToMeters: drawing.unitInfo.unitScaleToMeters,
    elevationOffsetMeters,
    ...(referenceProfile
      ? {
          referenceSceneName: referenceProfile.sceneName,
          referenceSceneCalibratedCount: totalReferenceCalibrated,
        }
      : {}),
    options: {
      autoFitParameters: defaultAutoFit,
      skipExistingWithinMeters,
      ...(options.zoneNameFilter ? { zoneNameFilter: options.zoneNameFilter } : {}),
      ...(options.layerFilter?.length ? { layerFilter: [...options.layerFilter] } : {}),
      ...(options.categoryFilter?.length ? { categoryFilter: [...options.categoryFilter] } : {}),
      ...(normalizedRegionBounds ? { regionBounds: normalizedRegionBounds } : {}),
      ...(effectivePreferredAssetPath ? { preferredAssetPath: effectivePreferredAssetPath } : {}),
      ...(effectivePreferredAssetName ? { preferredAssetName: effectivePreferredAssetName } : {}),
      ...(effectivePreferredPlacementMode
        ? { preferredPlacementMode: effectivePreferredPlacementMode }
        : {}),
      ...(preferredRotationOffsetDeg !== 0
        ? { preferredRotationOffsetDeg }
        : {}),
    },
    counts: {
      totalGroups: effectiveGroups.length,
      matchedGroups,
      unmatchedGroups,
      totalPlannedModels,
      totalPlannedPlaceholders,
      totalSkippedExisting,
      totalParametricFitted,
    },
    ...(extracted.warehouseSummary
      ? {
          warehouseSummary: {
            ...extracted.warehouseSummary,
            autoClosedBaffleCount: totalAutoClosedBaffles,
          },
        }
      : {}),
    ...(extracted.unresolved?.length ? { unresolvedEvidence: extracted.unresolved } : {}),
    regions,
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
    ...(plan.regionBounds
      ? [
          {
            label: '框选范围',
            value: `${plan.regionBounds.widthMeters.toFixed(1)}m × ${plan.regionBounds.depthMeters.toFixed(1)}m (${formatBoundsRangeText(plan.regionBounds)})`,
          },
        ]
      : []),
    ...(plan.preferredAssetName
      ? [{ label: '指定模型', value: plan.preferredAssetName }]
      : []),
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
