import type {
  CadEquipmentCategory,
  CadRegionModelChoiceMode,
  CadRegionModelChoiceSubmission,
} from '../../../electron/shared/editorAgent.ts';
import type { AssetEntry } from '../assets/AssetDatabase.ts';
import {
  CAD_EQUIPMENT_CATEGORY_LABELS,
  type CadEquipmentGroup,
} from './cad/cadEquipmentExtractor.ts';
import {
  inferAssetEquipmentCategory,
  matchModelAssetsForCadGroup,
} from './cad/cadEquipmentPlacementEngine.ts';
import type { CadReferenceSceneProfile } from './cad/cadReferenceSceneCalibrator.ts';
import { resolveOfficialModelName } from './managedAssetPath.ts';
import {
  formatCadSelectionRegionText,
  type CadRegionPlacementTriggerEvent,
} from './cadRegionSelectionState.ts';

export interface CadRegionModelCatalogItem {
  assetPath: string;
  sourceUrl: string;
  displayName: string;
  deviceType?: string;
  category: CadEquipmentCategory;
  categoryLabel: string;
  thumbnailUrl?: string;
  hasParameters: boolean;
  sourceKind: 'library' | 'scene';
  cadMatchScore: number;
  cadMatchReason: string | null;
  isCadRecommended: boolean;
}

export interface CadRegionQuickScanSummary {
  totalFeatures: number;
  totalGroups: number;
  groups: Array<{
    groupKey: string;
    displayName: string;
    category: CadEquipmentCategory;
    categoryLabel: string;
    featureCount: number;
    topRecommendedName: string | null;
    topRecommendedScore: number;
  }>;
  recommendedAssetPaths: string[];
}

export type CadRegionModelCategoryFilterKey = 'all' | 'recommended' | CadEquipmentCategory;

export const CAD_REGION_PICKER_CATEGORIES: ReadonlyArray<{
  category: CadEquipmentCategory;
  shortLabel: string;
  label: string;
}> = [
  { category: 'rack', shortLabel: '货架', label: CAD_EQUIPMENT_CATEGORY_LABELS.rack },
  { category: 'conveyor', shortLabel: '输送机', label: CAD_EQUIPMENT_CATEGORY_LABELS.conveyor },
  { category: 'stacker', shortLabel: '堆垛机', label: CAD_EQUIPMENT_CATEGORY_LABELS.stacker },
  { category: 'lift', shortLabel: '提升机', label: CAD_EQUIPMENT_CATEGORY_LABELS.lift },
  { category: 'shuttle_rgv', shortLabel: '穿梭车/RGV', label: CAD_EQUIPMENT_CATEGORY_LABELS.shuttle_rgv },
  { category: 'agv_station', shortLabel: 'AGV站点', label: CAD_EQUIPMENT_CATEGORY_LABELS.agv_station },
  {
    category: 'robot_workstation',
    shortLabel: '机械臂/工作站',
    label: CAD_EQUIPMENT_CATEGORY_LABELS.robot_workstation,
  },
  {
    category: 'generic_equipment',
    shortLabel: '通用设备',
    label: CAD_EQUIPMENT_CATEGORY_LABELS.generic_equipment,
  },
];

/**
 * 结合项目模型库 + 场景已有模型与当前框选区的 CAD 特征预扫描结果，构建有序模型目录：
 * - 命中当前框选区 CAD 推荐的模型自动置顶并按匹配度降序展示；
 * - 其余模型按是否参数化与中文名称顺序排列，便于快速定位。
 */
export function buildCadRegionModelCatalog(params: {
  assets: readonly AssetEntry[];
  cadGroups?: readonly CadEquipmentGroup[];
  referenceProfile?: CadReferenceSceneProfile | null;
}): {
  items: CadRegionModelCatalogItem[];
  scanSummary: CadRegionQuickScanSummary;
} {
  const { assets, cadGroups = [], referenceProfile = null } = params;
  const bestMatchByPath = new Map<string, { score: number; reason: string }>();
  const scanGroups: CadRegionQuickScanSummary['groups'] = [];
  const recommendedPathSet = new Set<string>();
  let totalFeatures = 0;

  for (const grp of cadGroups) {
    totalFeatures += grp.features.length;
    const matched = matchModelAssetsForCadGroup(grp, assets, undefined, referenceProfile);
    const top = matched[0] ?? null;
    scanGroups.push({
      groupKey: grp.groupKey,
      displayName: grp.displayName,
      category: grp.category,
      categoryLabel: grp.categoryLabel,
      featureCount: grp.features.length,
      topRecommendedName: top?.displayName ?? null,
      topRecommendedScore: top?.matchScore ?? 0,
    });
    for (const [idx, cand] of matched.entries()) {
      const key = cand.assetPath.trim().toLowerCase();
      if (idx < 3) {
        recommendedPathSet.add(key);
      }
      const prev = bestMatchByPath.get(key);
      if (!prev || cand.matchScore > prev.score) {
        bestMatchByPath.set(key, { score: cand.matchScore, reason: cand.matchReason });
      }
    }
  }

  const items: CadRegionModelCatalogItem[] = assets.map((asset) => {
    const key = asset.path.trim().toLowerCase();
    const category = inferAssetEquipmentCategory(asset);
    const matchInfo = bestMatchByPath.get(key) ?? null;
    const displayName = resolveOfficialModelName({
      sourcePath: asset.path,
      sourceUrl: asset.sourceUrl,
      displayName: asset.displayName,
      entityName: asset.name,
      parameterScriptMetadata: asset.parameterScriptMetadata,
      fallbackName: asset.path.split(/[\\/]/).pop() || '未命名模型',
    });
    return {
      assetPath: asset.path,
      sourceUrl: asset.sourceUrl,
      displayName,
      ...(asset.deviceType ? { deviceType: asset.deviceType } : {}),
      category,
      categoryLabel: CAD_EQUIPMENT_CATEGORY_LABELS[category],
      ...(asset.thumbnailUrl ? { thumbnailUrl: asset.thumbnailUrl } : {}),
      hasParameters: Boolean(asset.parameterConfig?.parameters.length),
      sourceKind: asset.id.startsWith('scene_asset_') ? 'scene' : 'library',
      cadMatchScore: matchInfo?.score ?? 0,
      cadMatchReason: matchInfo?.reason ?? null,
      isCadRecommended: recommendedPathSet.has(key),
    };
  });

  items.sort((a, b) => {
    if (a.isCadRecommended !== b.isCadRecommended) {
      return a.isCadRecommended ? -1 : 1;
    }
    if (a.cadMatchScore !== b.cadMatchScore) {
      return b.cadMatchScore - a.cadMatchScore;
    }
    if (a.hasParameters !== b.hasParameters) {
      return a.hasParameters ? -1 : 1;
    }
    return a.displayName.localeCompare(b.displayName, 'zh-CN');
  });

  return {
    items,
    scanSummary: {
      totalFeatures,
      totalGroups: cadGroups.length,
      groups: scanGroups,
      recommendedAssetPaths: items.filter((i) => i.isCadRecommended).map((i) => i.assetPath),
    },
  };
}

/** 按关键词与类别筛选模型目录（纯函数，大小写不敏感）。 */
export function filterCadRegionModelCatalog(
  items: readonly CadRegionModelCatalogItem[],
  filter: {
    query?: string;
    categoryFilter?: CadRegionModelCategoryFilterKey;
  },
): CadRegionModelCatalogItem[] {
  const needle = (filter.query ?? '').trim().toLowerCase();
  const cat = filter.categoryFilter ?? 'all';
  return items.filter((item) => {
    if (cat === 'recommended' && !item.isCadRecommended) return false;
    if (cat !== 'all' && cat !== 'recommended' && item.category !== cat) return false;
    if (!needle) return true;
    const hay =
      `${item.displayName} ${item.deviceType ?? ''} ${item.categoryLabel} ${item.assetPath} ${item.cadMatchReason ?? ''}`.toLowerCase();
    return hay.includes(needle);
  });
}

export interface CadRegionPlacementDispatchPlan {
  dispatchKind: 'workflow' | 'chat';
  promptLabel: string;
  workflowParams: Record<string, unknown>;
}

export interface CadRegionModelChoiceSubmitValidationInput {
  busy: boolean;
  loading: boolean;
  mode: CadRegionModelChoiceMode;
  selectedAssetPath: string | null | undefined;
  scanTotalFeatures: number;
  customInstruction?: string | null;
  dispatchAsChat?: boolean;
}

export interface CadRegionModelChoiceSubmitGuard {
  hasCustomNote: boolean;
  isEmptyAutoRegion: boolean;
  canSubmitDirect: boolean;
  canSubmitChat: boolean;
  canSubmit: boolean;
}

/**
 * 统一评估 CAD 框选模型选择弹窗的提交前置校验（按钮禁用态、表单回车提交与卡片双击共用单一真相来源）：
 * - `busy` 或 `loading` 期间禁止一切提交（含按补充要求对话与键盘回车）；
 * - `auto_recommend` 空白框选区且无补充要求时禁止直接派发 0 项工作流请求；
 * - `specific_model` 未选中任何模型时禁止直接派发工作流请求；
 * - 加载完成后输入非空补充要求时，允许经 `dispatchAsChat: true` 发送智能体对话处理。
 */
export function evaluateCadRegionModelChoiceSubmitGuard(
  input: CadRegionModelChoiceSubmitValidationInput,
): CadRegionModelChoiceSubmitGuard {
  const hasCustomNote = Boolean(input.customInstruction?.trim());
  const isEmptyAutoRegion =
    !input.loading && input.mode === 'auto_recommend' && input.scanTotalFeatures <= 0;
  const hasSelectedAsset = Boolean(input.selectedAssetPath?.trim());
  const canSubmitDirect =
    !input.busy &&
    !input.loading &&
    !isEmptyAutoRegion &&
    (input.mode !== 'specific_model' || hasSelectedAsset);
  const canSubmitChat = !input.busy && !input.loading && hasCustomNote;
  const dispatchAsChat = Boolean(input.dispatchAsChat);
  return {
    hasCustomNote,
    isEmptyAutoRegion,
    canSubmitDirect,
    canSubmitChat,
    canSubmit: dispatchAsChat ? canSubmitChat : canSubmitDirect,
  };
}

/**
 * 将用户在框选完成询问弹窗中提交的模型选择转换为精确的智能体工作流或对话派发载荷。
 */
export function buildCadRegionPlacementDispatch(params: {
  event: CadRegionPlacementTriggerEvent;
  choice: CadRegionModelChoiceSubmission;
}): CadRegionPlacementDispatchPlan {
  const { event, choice } = params;
  const regionText = formatCadSelectionRegionText(event.regionBounds);
  const autoFitParameters = choice.autoFitParameters !== false;
  const rotationOffsetDeg = Number.isFinite(choice.rotationOffsetDeg)
    ? choice.rotationOffsetDeg!
    : 0;
  const customNote = choice.customInstruction?.trim() || '';
  const selectedName = choice.preferredAssetName?.trim() || '';
  const selectedPath = choice.preferredAssetPath?.trim() || '';
  const categoryFilter = (choice.categoryFilter ?? []).filter(Boolean);

  const baseWorkflowParams: Record<string, unknown> = {
    regionBounds: event.regionBounds,
    ...(event.cadEntityId ? { cadEntityId: event.cadEntityId } : {}),
    autoFitParameters,
    ...(rotationOffsetDeg !== 0 ? { preferredRotationOffsetDeg: rotationOffsetDeg } : {}),
  };

  if (choice.dispatchAsChat && customNote) {
    const modelHint =
      choice.mode === 'specific_model' && selectedPath
        ? `优先使用模型「${selectedName || selectedPath}」（路径：\`${selectedPath}\`）`
        : choice.mode === 'placeholder'
          ? '优先使用 3D 占位体块'
          : categoryFilter.length > 0
            ? `限定设备类别：${categoryFilter.map((c) => CAD_EQUIPMENT_CATEGORY_LABELS[c]).join('、')}`
            : '结合项目模型库自动推荐模型';
    const extraOptions: string[] = [];
    if (choice.mode !== 'placeholder' && !autoFitParameters) {
      extraOptions.push('不自动拟合模型参数');
    }
    if (choice.mode !== 'auto_recommend' && rotationOffsetDeg !== 0) {
      extraOptions.push(
        `朝向偏置 ${rotationOffsetDeg > 0 ? `+${rotationOffsetDeg}` : rotationOffsetDeg}°`,
      );
    }
    const extraHint = extraOptions.length > 0 ? `，${extraOptions.join('，')}` : '';
    return {
      dispatchKind: 'chat',
      promptLabel: `请在已框选的 CAD 区域（${regionText}）内摆放模型，${modelHint}${extraHint}。我的具体要求：${customNote}`,
      workflowParams: {
        ...baseWorkflowParams,
        ...(choice.mode === 'specific_model' && selectedPath
          ? {
              preferredPlacementMode: 'model_asset',
              preferredAssetPath: selectedPath,
              ...(selectedName ? { preferredAssetName: selectedName } : {}),
            }
          : choice.mode === 'placeholder'
            ? { preferredPlacementMode: 'placeholder' }
            : categoryFilter.length > 0
              ? { categoryFilter }
              : {}),
      },
    };
  }

  if (choice.mode === 'specific_model' && selectedPath) {
    const rotHint = rotationOffsetDeg !== 0 ? `，朝向偏置 ${rotationOffsetDeg > 0 ? `+${rotationOffsetDeg}` : rotationOffsetDeg}°` : '';
    return {
      dispatchKind: 'workflow',
      promptLabel: `请在已框选的 CAD 区域（${regionText}）内放入指定模型「${selectedName || selectedPath}」${autoFitParameters ? '并按 CAD 自动适配参数' : ''}${rotHint}。`,
      workflowParams: {
        ...baseWorkflowParams,
        preferredPlacementMode: 'model_asset',
        preferredAssetPath: selectedPath,
        ...(selectedName ? { preferredAssetName: selectedName } : {}),
      },
    };
  }

  if (choice.mode === 'placeholder') {
    const rotHint = rotationOffsetDeg !== 0 ? `（朝向偏置 ${rotationOffsetDeg > 0 ? `+${rotationOffsetDeg}` : rotationOffsetDeg}°）` : '';
    return {
      dispatchKind: 'workflow',
      promptLabel: `请在已框选的 CAD 区域（${regionText}）内生成带 CAD 尺寸的 3D 占位体块摆放方案${rotHint}。`,
      workflowParams: {
        ...baseWorkflowParams,
        preferredPlacementMode: 'placeholder',
      },
    };
  }

  const categoryText =
    categoryFilter.length > 0
      ? `（仅筛选：${categoryFilter.map((c) => CAD_EQUIPMENT_CATEGORY_LABELS[c]).join('、')}）`
      : '';
  return {
    dispatchKind: 'workflow',
    promptLabel: `请在已框选的 CAD 区域（${regionText}）内识别设备${categoryText}，自动匹配项目模型库并生成${autoFitParameters ? '带参数自适应的' : ''}模型摆放方案。`,
    workflowParams: {
      ...baseWorkflowParams,
      ...(categoryFilter.length > 0 ? { categoryFilter } : {}),
    },
  };
}
