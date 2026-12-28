import type {
  ParametricAdjustmentPreviewCardPayload,
  ParametricChangePreviewItem,
} from '../../../../electron/shared/editorAgent.ts';
import type { Entity } from '../../model/Entity.ts';
import type {
  ModelNumberParameterDefinition,
  ModelParameterConfig,
  ModelParameterDefinition,
  ModelParameterValues,
} from '../../model/modelParameters.ts';
import type { SceneDocument } from '../../model/SceneDocument.ts';
import type { ModelRuntimeTelemetrySnapshot } from '../diagnostics/modelOptimizationAdvisor.ts';
import type {
  FrozenParametricAdjustmentBatch,
  FrozenParametricMutationItem,
} from '../parametric/parametricAdjustmentEngine.ts';
import type { CadDrawingAnalysis } from './analyzeImportedCad.ts';
import {
  extractCadEquipmentFeatures,
  type CadEquipmentFeatureMeters,
  type CadExtractedDimensionsMeters,
} from './cadEquipmentExtractor.ts';

export interface CadTargetDimensionsForParamFitting {
  lengthMeters: number;
  depthMeters: number;
  heightMeters?: number;
  columns?: number;
  layers?: number;
  annotationDimensions?: CadExtractedDimensionsMeters | null;
  sourceLabel?: string;
}

export interface FittedParameterChangeItem {
  parameterKey: string;
  parameterLabel: string;
  unit: string | null;
  oldValue: number;
  newValue: number;
  cadBasisText: string;
  clampedWarning?: string;
}

export interface FitModelParametersToCadResult {
  nextValues: ModelParameterValues;
  changes: FittedParameterChangeItem[];
  warnings: string[];
}

export interface PreviewFitSceneModelsToCadOptions {
  scene: SceneDocument;
  drawing: CadDrawingAnalysis;
  selectedEntityIds?: readonly string[];
  entityIds?: readonly string[];
  zoneNameFilter?: string | null;
  maxMatchDistanceMeters?: number;
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  previewId?: string;
}

export interface PreviewFitSceneModelsToCadResult {
  card: ParametricAdjustmentPreviewCardPayload;
  frozenBatch: FrozenParametricAdjustmentBatch | null;
}

function roundValue(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function resolveParameterUnitMultiplierFromMeters(param: ModelParameterDefinition): {
  multiplier: number;
  unitLabel: string;
} {
  const unit = (param.unit ?? '').trim().toLowerCase();
  if (unit === 'mm' || unit === '毫米') return { multiplier: 1000, unitLabel: 'mm' };
  if (unit === 'cm' || unit === '厘米') return { multiplier: 100, unitLabel: 'cm' };
  if (unit === 'dm' || unit === '分米') return { multiplier: 10, unitLabel: 'dm' };
  return { multiplier: 1, unitLabel: param.unit?.trim() || 'm' };
}

function clampToParameterConstraints(
  rawValue: number,
  param: ModelNumberParameterDefinition,
): { value: number; clampedWarning?: string } {
  let clamped = rawValue;
  let clampedWarning: string | undefined;

  if (typeof param.min === 'number' && Number.isFinite(param.min) && clamped < param.min) {
    clampedWarning = `参数「${param.label}」由 CAD 推算值 ${roundValue(rawValue)} 小于下限 ${param.min}，已自动钳位至 ${param.min}`;
    clamped = param.min;
  }
  if (typeof param.max === 'number' && Number.isFinite(param.max) && clamped > param.max) {
    clampedWarning = `参数「${param.label}」由 CAD 推算值 ${roundValue(rawValue)} 超过上限 ${param.max}，已自动钳位至 ${param.max}`;
    clamped = param.max;
  }
  if (typeof param.step === 'number' && Number.isFinite(param.step) && param.step > 0) {
    const base = typeof param.min === 'number' && Number.isFinite(param.min) ? param.min : 0;
    clamped = base + Math.round((clamped - base) / param.step) * param.step;
    if (typeof param.min === 'number' && clamped < param.min) clamped = param.min;
    if (typeof param.max === 'number' && clamped > param.max) clamped = param.max;
  }

  return {
    value: roundValue(clamped),
    ...(clampedWarning ? { clampedWarning } : {}),
  };
}

/**
 * CAD 轮廓 + 文字标注 → 模型参数多级精准推算器：
 * 1. 优先采信 CAD 显式文字尺寸/层列标注（如 `L=12500`、`W=1200`、`H=8500`、`6层`、`18列`）；
 * 2. 其次采信 CAD OBB 几何轮廓长边与宽边（米制）；
 * 3. 按参数单位（m/mm/cm/列/层）精确换算并按 `[min, max, step]` 收敛，仅当数值确实有实质变化时记入变更。
 */
export function fitModelParametersToCadFeature(
  parameterConfig: ModelParameterConfig | undefined,
  currentValues: ModelParameterValues | undefined,
  target: CadTargetDimensionsForParamFitting,
): FitModelParametersToCadResult {
  const nextValues: ModelParameterValues = { ...(currentValues ?? {}) };
  if (!parameterConfig?.parameters.length) {
    return { nextValues, changes: [], warnings: [] };
  }

  const ann = target.annotationDimensions ?? null;
  const effLengthM = ann?.lengthMeters ?? target.lengthMeters;
  const effDepthM = ann?.widthMeters ?? target.depthMeters;
  const effHeightM = ann?.heightMeters ?? target.heightMeters;
  const effColumns =
    ann?.columns ??
    target.columns ??
    (effLengthM >= 1.2 ? Math.max(1, Math.round(effLengthM / 1.2)) : undefined);
  const effLayers = ann?.layers ?? target.layers;

  const lengthBasis =
    ann?.lengthMeters !== undefined
      ? `CAD标注 ${ann.sourceAnnotationText ?? `${effLengthM}m`}`
      : `CAD轮廓长 ${effLengthM.toFixed(2)}m`;
  const depthBasis =
    ann?.widthMeters !== undefined
      ? `CAD标注 ${ann.sourceAnnotationText ?? `${effDepthM}m`}`
      : `CAD轮廓宽 ${effDepthM.toFixed(2)}m`;
  const heightBasis =
    ann?.heightMeters !== undefined
      ? `CAD标注高 ${effHeightM}m`
      : effHeightM !== undefined
        ? `规划高度 ${effHeightM.toFixed(2)}m`
        : '';

  const changes: FittedParameterChangeItem[] = [];
  const warnings: string[] = [];

  for (const param of parameterConfig.parameters) {
    const existingVal =
      param.key in nextValues ? nextValues[param.key] : param.defaultValue;
    if (!(param.key in nextValues)) {
      nextValues[param.key] = param.defaultValue;
    }
    if (param.type !== 'number') continue;

    const oldNum =
      typeof existingVal === 'number' && Number.isFinite(existingVal)
        ? existingVal
        : typeof param.defaultValue === 'number'
          ? param.defaultValue
          : 0;
    const semanticText = `${param.key} ${param.label}`.toLowerCase();
    const { multiplier, unitLabel } = resolveParameterUnitMultiplierFromMeters(param);

    let candidateRaw: number | null = null;
    let basisText = '';

    // 1. 排除间距/速度/偏移类非主体尺寸参数，避免误改
    if (/(?:gap|speed|velocity|offset|delay|angle|radius|pitch|spacing|间距|速度|角度|偏移)/iu.test(semanticText)) {
      continue;
    }

    // 2. 列数 / 跨数
    if (
      param.unit === '列' ||
      /(?:^|[_-])(?:columns?|cols?|bays?|col_?count)(?:$|[_-])|列数|跨数/iu.test(semanticText)
    ) {
      if (effColumns !== undefined && effColumns >= 1) {
        candidateRaw = effColumns;
        basisText =
          ann?.columns !== undefined
            ? `CAD标注 ${effColumns} 列`
            : `按CAD长度 ${effLengthM.toFixed(2)}m 推算 ${effColumns} 列`;
      }
    }
    // 3. 层数
    else if (
      param.unit === '层' ||
      /(?:^|[_-])(?:layers?|levels?|tiers?|layer_?count)(?:$|[_-])|层数/iu.test(semanticText)
    ) {
      if (effLayers !== undefined && effLayers >= 1) {
        candidateRaw = effLayers;
        basisText =
          ann?.layers !== undefined ? `CAD标注 ${effLayers} 层` : `规划 ${effLayers} 层`;
      }
    }
    // 4. 总长 / 线长 / 轨长
    else if (
      /(?:length|len|total_?length|straight_?length|run_?length|长度|总长|线长|轨长|跨长)/iu.test(
        semanticText,
      ) &&
      !/(?:cell|single|unit|bay|单格|单跨)/iu.test(semanticText)
    ) {
      if (effLengthM > 0.05) {
        candidateRaw = effLengthM * multiplier;
        basisText = lengthBasis;
      }
    }
    // 5. 宽度 / 进深 / 有效宽
    else if (
      /(?:width|depth|belt_?width|roller_?width|rack_?depth|宽度|进深|深度|有效宽|线宽)/iu.test(
        semanticText,
      ) &&
      !/(?:cell|single|aisle|单格|巷道)/iu.test(semanticText)
    ) {
      if (effDepthM > 0.05) {
        candidateRaw = effDepthM * multiplier;
        basisText = depthBasis;
      }
    }
    // 6. 总高 / 提升高度 / 线体高度（仅在 CAD 显式给出高度标注或显式传入 target.heightMeters 时调整）
    else if (
      /(?:height|total_?height|lift_?height|elevation|高度|总高|提升高度|线体高度)/iu.test(
        semanticText,
      ) &&
      !/(?:layer_?height|cell_?height|层高|单格高)/iu.test(semanticText)
    ) {
      if (effHeightM !== undefined && effHeightM > 0.05) {
        candidateRaw = effHeightM * multiplier;
        basisText = heightBasis;
      }
    }

    if (candidateRaw === null || !Number.isFinite(candidateRaw)) continue;

    const { value: finalVal, clampedWarning } = clampToParameterConstraints(candidateRaw, param);
    if (clampedWarning) {
      warnings.push(clampedWarning);
    }

    // 阈值判定：避免浮点微小抖动产生无意义修改（米制 >= 1cm 或 毫米制 >= 10mm 或 整数 >= 1）
    const minDelta = multiplier >= 100 ? 5 : param.unit === '列' || param.unit === '层' ? 0.5 : 0.01;
    if (Math.abs(finalVal - oldNum) >= minDelta) {
      nextValues[param.key] = finalVal;
      changes.push({
        parameterKey: param.key,
        parameterLabel: param.label,
        unit: unitLabel,
        oldValue: roundValue(oldNum),
        newValue: finalVal,
        cadBasisText: target.sourceLabel ? `${target.sourceLabel} · ${basisText}` : basisText,
        ...(clampedWarning ? { clampedWarning } : {}),
      });
    }
  }

  return { nextValues, changes, warnings };
}

function getEntityCenterXZ(
  entity: Entity,
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): { x: number; z: number } {
  const wb = runtimeTelemetry?.entities?.[entity.id]?.worldBounds;
  if (wb) {
    return { x: wb.center.x, z: wb.center.z };
  }
  return {
    x: entity.components.transform.position.x,
    z: entity.components.transform.position.z,
  };
}

function findBestCadFeatureForEntity(
  entity: Entity,
  features: readonly CadEquipmentFeatureMeters[],
  maxDistanceMeters: number,
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): { feature: CadEquipmentFeatureMeters; distanceMeters: number } | null {
  const center = getEntityCenterXZ(entity, runtimeTelemetry);
  const entityText =
    `${entity.name} ${entity.components.modelAsset?.deviceType ?? ''} ${entity.components.modelAsset?.assetCode ?? ''}`.toLowerCase();

  let best: { feature: CadEquipmentFeatureMeters; distanceMeters: number; score: number } | null =
    null;

  for (const feat of features) {
    const dist = Math.hypot(feat.center.x - center.x, feat.center.z - center.z);
    if (dist > maxDistanceMeters) continue;
    // 同语义类别加权降低等效距离，防止不同类型紧邻设备交叉误匹配
    const categoryBonus =
      (feat.category === 'rack' && /rack|货架|立库/u.test(entityText)) ||
      (feat.category === 'conveyor' && /conv|输送|滚筒|链条/u.test(entityText)) ||
      (feat.category === 'stacker' && /srm|stacker|堆垛机/u.test(entityText)) ||
      (feat.category === 'lift' && /lift|提升机|换层/u.test(entityText))
        ? 0.5
        : 1.0;
    const score = dist * categoryBonus;
    if (!best || score < best.score) {
      best = { feature: feat, distanceMeters: roundValue(dist), score };
    }
  }

  return best ? { feature: best.feature, distanceMeters: best.distanceMeters } : null;
}

/**
 * L1 零副作用预检：把场景中已有参数化模型实体与底下的 CAD 图纸轮廓/标注尺寸对比，
 * 生成可直接由 `applyParametricAdjustments` 原子执行（支持内置货格与换层平台副作用及 Ctrl+Z 撤销）的参数拟合方案。
 */
export function previewFitSceneModelsToCad(
  options: PreviewFitSceneModelsToCadOptions,
): PreviewFitSceneModelsToCadResult {
  const { scene, drawing } = options;
  const maxDistanceMeters = Math.max(0.5, Math.min(50, options.maxMatchDistanceMeters ?? 6));
  const extracted = extractCadEquipmentFeatures(drawing, {
    zoneNameFilter: options.zoneNameFilter ?? null,
    includeConveyorSegments: true,
  });

  const explicitIds = options.entityIds?.length
    ? new Set(options.entityIds)
    : options.selectedEntityIds?.length
      ? new Set(options.selectedEntityIds)
      : null;

  const candidateEntities: Entity[] = [];
  for (const id of scene.entityIds) {
    if (explicitIds && !explicitIds.has(id)) continue;
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || ent.locked) continue;
    if (!ent.components.modelAsset?.parameterConfig?.parameters.length) continue;

    // 若指定了 CAD 分区过滤，仅保留落在该 CAD 分区包络内的实体
    if (options.zoneNameFilter?.trim()) {
      const needle = options.zoneNameFilter.trim().toLowerCase();
      const matchedZones = drawing.zones.filter((z) => z.name.toLowerCase().includes(needle));
      if (matchedZones.length > 0) {
        const pt = getEntityCenterXZ(ent, options.runtimeTelemetry);
        const inside = matchedZones.some(
          (z) =>
            Math.abs(pt.x - z.center.x) <= z.widthMeters / 2 + 1 &&
            Math.abs(pt.z - z.center.z) <= z.depthMeters / 2 + 1,
        );
        if (!inside) continue;
      }
    }

    candidateEntities.push(ent);
  }

  const changes: ParametricChangePreviewItem[] = [];
  const mutations: FrozenParametricMutationItem[] = [];
  const warnings = [...extracted.warnings];
  let matchedEntities = 0;
  let alreadyAlignedEntities = 0;

  for (const ent of candidateEntities) {
    const modelAsset = ent.components.modelAsset!;
    const hit = findBestCadFeatureForEntity(
      ent,
      extracted.features,
      maxDistanceMeters,
      options.runtimeTelemetry,
    );
    if (!hit) continue;
    matchedEntities += 1;

    const fitted = fitModelParametersToCadFeature(
      modelAsset.parameterConfig,
      modelAsset.parameterValues,
      {
        lengthMeters: hit.feature.lengthMeters,
        depthMeters: hit.feature.depthMeters,
        annotationDimensions: hit.feature.extractedDimensions,
        sourceLabel: `${hit.feature.displayLabel} (距 ${hit.distanceMeters.toFixed(2)}m)`,
      },
    );

    for (const w of fitted.warnings) {
      if (!warnings.includes(w)) warnings.push(w);
    }

    if (fitted.changes.length === 0) {
      alreadyAlignedEntities += 1;
      continue;
    }

    for (const ch of fitted.changes) {
      changes.push({
        entityId: ent.id,
        entityName: ent.name,
        parameterKey: ch.parameterKey,
        parameterLabel: ch.parameterLabel,
        parameterType: 'number',
        unit: ch.unit,
        oldValue: ch.oldValue,
        newValue: ch.newValue,
        cadBasisText: ch.cadBasisText,
        valid: true,
        ...(ch.clampedWarning ? { validationMessage: ch.clampedWarning } : {}),
      });
      mutations.push({
        kind: 'scene_model_entity',
        entityId: ent.id,
        parameterKey: ch.parameterKey,
        oldValue: ch.oldValue,
        newValue: ch.newValue,
      });
    }
  }

  const previewId = options.previewId?.trim() || `cad_pfit_${Date.now().toString(36)}`;
  const frozenBatch: FrozenParametricAdjustmentBatch | null =
    mutations.length > 0
      ? {
          schema: 'zending.editor-agent.parametric-batch',
          version: 1,
          previewId,
          targetSystem: 'scene_entity',
          mutations,
        }
      : null;

  if (candidateEntities.length === 0) {
    warnings.push(
      '当前范围内未找到带有 parameterConfig 的参数化模型实体；请先选中需要调参的设备模型，或通过「按 CAD 摆放模型设备」导入参数化模型。',
    );
  } else if (matchedEntities === 0) {
    warnings.push(
      `已检查 ${candidateEntities.length} 个参数化模型，但在 ${maxDistanceMeters}m 搜索半径内未匹配到对应的 CAD 设备轮廓；建议先执行「模型对齐 CAD 图纸」后再拟合参数。`,
    );
  }

  const card: ParametricAdjustmentPreviewCardPayload = {
    cardType: 'parametric_adjustment_preview',
    previewId,
    title: `按 CAD 图纸拟合设备参数：${drawing.drawingName}`,
    summary:
      mutations.length > 0
        ? `已比对 ${matchedEntities} 台模型与 CAD 轮廓/标注尺寸，发现 ${mutations.length} 项尺寸参数需调准（另 ${alreadyAlignedEntities} 台已贴合图纸无需改动）。确认后将同步更新内置货格/换层平台并支持 Ctrl+Z 撤销。`
        : matchedEntities > 0
          ? `已比对 ${matchedEntities} 台模型与 CAD 图纸，全部参数尺寸均已在公差内与图纸贴合，无需修改。`
          : `未生成可写入的参数拟合变更，请先检查选区模型或先完成模型与 CAD 对齐。`,
    targetSystem: 'scene_entity',
    valid: mutations.length > 0,
    changes,
    warnings,
    ...(frozenBatch ? { frozenAdjustments: frozenBatch } : {}),
  };

  return { card, frozenBatch };
}
