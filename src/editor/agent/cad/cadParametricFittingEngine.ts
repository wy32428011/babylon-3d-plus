import type {
  ParametricAdjustmentPreviewCardPayload,
  ParametricChangePreviewItem,
} from '../../../../electron/shared/editorAgent.ts';
import type { Entity } from '../../model/Entity.ts';
import { isEntityEffectivelyLocked } from '../../model/entityHierarchy.ts';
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
  findReferenceTemplateForAsset,
  type CadReferenceSceneProfile,
} from './cadReferenceSceneCalibrator.ts';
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
  /** 横梁式/新能源货架单跨净宽（米，对应 `cellWidth`）。 */
  cellWidthMeters?: number;
  /** 横梁式/新能源货架货格净深（米，对应 `cellDepth`）。 */
  cellDepthMeters?: number;
  /** 横梁式/新能源货架背靠背双深开关（对应 `doubleDeepEnabled`）。 */
  doubleDeepEnabled?: boolean;
  /** 横梁式/新能源货架背靠背双深净间隔（米，对应 `deepSlotGap`）。 */
  deepSlotGapMeters?: number;
  /** 多穿货架单货格长度（米，对应 `slotLength`）。 */
  slotLengthMeters?: number;
  /** 多穿货架单货格宽度（米，对应 `slotWidth`）。 */
  slotWidthMeters?: number;
  /** 多穿货架过道宽度（米，对应 `aisleWidth`）。 */
  aisleWidthMeters?: number;
  /** 多穿货架隐藏对侧货架开关（对应 `hideOppositeShelf`）。 */
  hideOppositeShelf?: boolean;
  /** 新能源货架防火板开关（对应 `showFireproofBoard`）。 */
  showFireproofBoard?: boolean;
  /** 双立柱堆垛机导轨有效长度（米，对应 `bodyLength`）。 */
  railLengthMeters?: number;
  /** RGV 轨道长度（米，对应 `trackLength`）。 */
  trackLengthMeters?: number;
  /** RGV 小车长度（米，对应 `carLength`）。 */
  carLengthMeters?: number;
  /** RGV 小车宽度（米，对应 `carWidth`）。 */
  carWidthMeters?: number;
  /** RGV 显示挡条开关（对应 `showGuardStrip`）。 */
  showGuardStrip?: boolean;
  /** 是否为堆垛机上下架交接站台链条机（触发自动关闭 `showPlateA`/`showPlateB` 显示挡板A/B）。 */
  isStackerHandoffStation?: boolean;
  handoffReason?: string | null;
  annotationDimensions?: CadExtractedDimensionsMeters | null;
  /** 可选参考样板学习到的该模型常用参数默认值底板（非轮廓参数如颜色/层高/开关可直接继承）。 */
  referenceParameterDefaults?: ModelParameterValues | null;
  sourceLabel?: string;
}

export interface FittedParameterChangeItem {
  parameterKey: string;
  parameterLabel: string;
  parameterType: 'number' | 'boolean';
  unit: string | null;
  oldValue: number | boolean;
  newValue: number | boolean;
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
  referenceProfile?: CadReferenceSceneProfile | null;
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

function normalizeParamLabelForMatching(label: string | undefined): string {
  return (label ?? '')
    .replace(/[（(][^）)]*[）)]/gu, '')
    .replace(/\s+/gu, '')
    .trim()
    .toLowerCase();
}

/**
 * 按「中文/显式标签优先、英文键名兜底」解析主体几何维度角色，
 * 彻底解决真实模型中 `width(长度)` / `depth(宽度)` 键值与中文长宽语义相反的问题。
 */
function classifyPrimaryDimensionRoleByLabelFirst(
  param: ModelParameterDefinition,
): 'length' | 'width_or_depth' | 'height' | null {
  const cleanLabel = normalizeParamLabelForMatching(param.label);
  const keyLower = param.key.trim().toLowerCase();

  if (cleanLabel) {
    if (
      /^(?:长|长度|主体长度|总长|线长|轨长|轨道长度|跨长|小车长度|有效长度|length|totallength|bodylength|tracklength)$/iu.test(
        cleanLabel,
      ) ||
      (/长度|总长|线长|轨长/u.test(cleanLabel) &&
        !/货格|单格|单跨|站台|货箱|载货台|暂存台|换层|距离|间距/u.test(cleanLabel))
    ) {
      return 'length';
    }
    if (
      /^(?:宽|深|宽度|进深|深度|有效宽|有效宽度|线宽|小车宽度|width|depth)$/iu.test(cleanLabel) ||
      (/宽度|进深|深度|线宽/u.test(cleanLabel) &&
        !/货格|单格|单跨|站台|货箱|载货台|暂存台|载货板|过道|巷道|间距/u.test(cleanLabel))
    ) {
      return 'width_or_depth';
    }
    if (
      /^(?:高|高度|主体高度|总高|提升高度|线体高度|小车高度|height|totalheight|bodyheight)$/iu.test(
        cleanLabel,
      ) ||
      (/高度|总高/u.test(cleanLabel) &&
        !/层高|单格|货格|高度a|高度b|站台|货箱|支撑脚|防火板|底层|轨道高度|logo/u.test(cleanLabel))
    ) {
      return 'height';
    }
  }

  if (
    /(?:^|[_-])(?:body_?length|length|len|total_?length|straight_?length|run_?length|track_?length|car_?length|vehicle_?length)(?:$|[_-])/i.test(
      keyLower,
    )
  ) {
    return 'length';
  }
  if (
    /(?:^|[_-])(?:width|depth|belt_?width|roller_?width|rack_?depth|car_?width|vehicle_?width)(?:$|[_-])/i.test(
      keyLower,
    )
  ) {
    return 'width_or_depth';
  }
  if (
    /(?:^|[_-])(?:body_?height|height|total_?height|lift_?height|car_?height|elevation)(?:$|[_-])/i.test(
      keyLower,
    ) &&
    !/height[ab]|layer_?height|cell_?height|slot_?height|base_?height|track_?height|fireproof/i.test(
      keyLower,
    )
  ) {
    return 'height';
  }
  return null;
}

/**
 * CAD 轮廓 + 文字标注 + 立库专项拓扑 + 参考样板 → 模型参数多级精准推算器：
 * 1. 优先按参数中文标签语义匹配（解决辊道输送线 `width[长度]` / `depth[宽度]` 键值与中文长宽相反问题）；
 * 2. 完整支持横梁式货架、多穿货架（`slotCountLength`/`slotLength`/`slotWidth`/`aisleWidth`）、新能源货架（`columnCount`/`cellWidth`/`cellDepth`/`showFireproofBoard`）、RGV（`trackLength`/`carLength`/`carWidth`/`showGuardStrip`）、围栏（`length`/`height` 护栏薄宽防误改）、提升机（`width`/`depth` 长短边独立配对）、辊筒移载机与双立柱堆垛机等真实设备模板；
 * 3. 对堆垛机上下架交接站台链条机按立库规范默认关闭挡板（`showPlateA`/`showPlateB` = `false`），并严格保护货箱/电机/支腿/暂存台/密度/间距等附属尺寸不被误改。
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

  // 先预检参数全集，识别专用机型组合（如 RGV 同时含 trackLength+carLength、提升机仅含 width+depth、围栏含 gridGap+极薄 width）
  const paramKeysLower = new Set(parameterConfig.parameters.map((p) => p.key.toLowerCase()));
  const hasTrackLengthParam = paramKeysLower.has('tracklength');
  const hasGridGapFenceSignature =
    paramKeysLower.has('gridgap') &&
    paramKeysLower.has('length') &&
    paramKeysLower.has('width');
  const hasAnyLengthRoleParam = parameterConfig.parameters.some(
    (p) => p.type === 'number' && classifyPrimaryDimensionRoleByLabelFirst(p) === 'length',
  );
  const widthAndDepthOnlyPair = !hasAnyLengthRoleParam
    ? parameterConfig.parameters.filter(
        (p): p is ModelNumberParameterDefinition =>
          p.type === 'number' && classifyPrimaryDimensionRoleByLabelFirst(p) === 'width_or_depth',
      )
    : [];
  // 提升机（width + depth 无 length）：默认较大值分配 CAD 长边，较小值分配 CAD 短边
  let dualAxisLongKey: string | null = null;
  let dualAxisShortKey: string | null = null;
  if (widthAndDepthOnlyPair.length === 2) {
    const [pA, pB] = widthAndDepthOnlyPair;
    const defA =
      typeof nextValues[pA.key] === 'number' ? (nextValues[pA.key] as number) : pA.defaultValue;
    const defB =
      typeof nextValues[pB.key] === 'number' ? (nextValues[pB.key] as number) : pB.defaultValue;
    if (defB >= defA) {
      dualAxisLongKey = pB.key;
      dualAxisShortKey = pA.key;
    } else {
      dualAxisLongKey = pA.key;
      dualAxisShortKey = pB.key;
    }
  }

  const refDefaults = target.referenceParameterDefaults ?? null;
  const ann = target.annotationDimensions ?? null;
  const effLengthM =
    target.trackLengthMeters ??
    target.railLengthMeters ??
    ann?.lengthMeters ??
    target.lengthMeters;
  const effDepthM = ann?.widthMeters ?? target.depthMeters;
  const effHeightM = ann?.heightMeters ?? target.heightMeters;
  const slotLengthParamDef = parameterConfig.parameters.find(
    (p): p is ModelNumberParameterDefinition =>
      p.type === 'number' &&
      (p.key.toLowerCase() === 'slotlength' || p.key.toLowerCase() === 'cellwidth'),
  );
  const slotPitchUnitToMeters = slotLengthParamDef
    ? 1 / resolveParameterUnitMultiplierFromMeters(slotLengthParamDef).multiplier
    : 1;
  const toSlotPitchMeters = (raw: unknown): number | undefined => {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
    const meters = raw * slotPitchUnitToMeters;
    return meters > 0.2 ? meters : undefined;
  };
  const refSlotLengthVal =
    toSlotPitchMeters(refDefaults?.slotLength) ?? toSlotPitchMeters(refDefaults?.cellWidth);
  const currentSlotLengthVal = slotLengthParamDef
    ? toSlotPitchMeters(nextValues[slotLengthParamDef.key])
    : undefined;
  const defaultSlotLengthVal = slotLengthParamDef
    ? toSlotPitchMeters(slotLengthParamDef.defaultValue)
    : undefined;
  const effectiveSlotPitchM =
    target.slotLengthMeters ??
    target.cellWidthMeters ??
    currentSlotLengthVal ??
    refSlotLengthVal ??
    defaultSlotLengthVal ??
    1.2;
  const effColumns =
    ann?.columns ??
    target.columns ??
    (effLengthM >= 1.2
      ? Math.max(1, Math.round(effLengthM / Math.max(0.5, effectiveSlotPitchM)))
      : undefined);
  const effLayers = ann?.layers ?? target.layers;

  const lengthBasis =
    target.trackLengthMeters !== undefined
      ? `CAD RGV 轨道长度 ${target.trackLengthMeters.toFixed(2)}m`
      : target.railLengthMeters !== undefined
        ? `CAD堆垛机导轨有效长 ${target.railLengthMeters.toFixed(2)}m`
        : ann?.lengthMeters !== undefined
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

    const keyLower = param.key.trim().toLowerCase();
    const cleanLabel = normalizeParamLabelForMatching(param.label);
    const semanticText = `${param.key} ${param.label}`.toLowerCase();

    // A. Boolean 类型专项立库与真实设备规则
    if (param.type === 'boolean') {
      const oldBool =
        typeof existingVal === 'boolean' ? existingVal : Boolean(param.defaultValue);

      if (
        target.isStackerHandoffStation === true &&
        (/show_?plate_?[ab]|show_?baffle_?[ab]|side_?guard_?[ab]/i.test(param.key) ||
          /显示挡板\s*[ab]|挡板\s*[ab]|两侧挡边/iu.test(param.label))
      ) {
        if (oldBool !== false) {
          nextValues[param.key] = false;
          changes.push({
            parameterKey: param.key,
            parameterLabel: param.label,
            parameterType: 'boolean',
            unit: null,
            oldValue: oldBool,
            newValue: false,
            cadBasisText: target.handoffReason
              ? `堆垛机交接站台规范关闭挡板（${target.handoffReason}）`
              : '堆垛机上下架交接站台按规范默认关闭两侧挡板A/B（生成后请逐台复核）',
          });
        }
        continue;
      }

      if (
        target.doubleDeepEnabled !== undefined &&
        (/double_?deep/i.test(param.key) || /对侧货架|双深/iu.test(param.label)) &&
        !/hide_?opposite|隐藏对侧/iu.test(semanticText)
      ) {
        if (oldBool !== target.doubleDeepEnabled) {
          nextValues[param.key] = target.doubleDeepEnabled;
          changes.push({
            parameterKey: param.key,
            parameterLabel: param.label,
            parameterType: 'boolean',
            unit: null,
            oldValue: oldBool,
            newValue: target.doubleDeepEnabled,
            cadBasisText: target.doubleDeepEnabled
              ? 'CAD 识别为背靠背对称双货位货架排'
              : 'CAD 识别为单排货架',
          });
        }
        continue;
      }

      // 新能源货架：防火板开关（showFireproofBoard）
      if (
        (keyLower === 'showfireproofboard' || /防火板/u.test(cleanLabel)) &&
        (target.showFireproofBoard !== undefined || typeof refDefaults?.[param.key] === 'boolean')
      ) {
        const desired =
          target.showFireproofBoard !== undefined
            ? target.showFireproofBoard
            : (refDefaults![param.key] as boolean);
        if (oldBool !== desired) {
          nextValues[param.key] = desired;
          changes.push({
            parameterKey: param.key,
            parameterLabel: param.label,
            parameterType: 'boolean',
            unit: null,
            oldValue: oldBool,
            newValue: desired,
            cadBasisText:
              target.showFireproofBoard !== undefined
                ? '新能源货架防火板配置按 CAD 要求设置'
                : '继承参考样板新能源货架防火板配置',
          });
        }
        continue;
      }

      // RGV：显示挡条开关（showGuardStrip）
      if (
        (keyLower === 'showguardstrip' || /显示挡条|挡条/u.test(cleanLabel)) &&
        (target.showGuardStrip !== undefined || typeof refDefaults?.[param.key] === 'boolean')
      ) {
        const desired =
          target.showGuardStrip !== undefined
            ? target.showGuardStrip
            : (refDefaults![param.key] as boolean);
        if (oldBool !== desired) {
          nextValues[param.key] = desired;
          changes.push({
            parameterKey: param.key,
            parameterLabel: param.label,
            parameterType: 'boolean',
            unit: null,
            oldValue: oldBool,
            newValue: desired,
            cadBasisText:
              target.showGuardStrip !== undefined
                ? 'RGV 挡条配置按 CAD 要求设置'
                : '继承参考样板 RGV 挡条配置',
          });
        }
        continue;
      }

      // 多穿货架：隐藏对侧货架开关（hideOppositeShelf）
      if (
        (keyLower === 'hideoppositeshelf' || /隐藏对侧货架/u.test(cleanLabel)) &&
        (target.hideOppositeShelf !== undefined || typeof refDefaults?.[param.key] === 'boolean')
      ) {
        const desired =
          target.hideOppositeShelf !== undefined
            ? target.hideOppositeShelf
            : (refDefaults![param.key] as boolean);
        if (oldBool !== desired) {
          nextValues[param.key] = desired;
          changes.push({
            parameterKey: param.key,
            parameterLabel: param.label,
            parameterType: 'boolean',
            unit: null,
            oldValue: oldBool,
            newValue: desired,
            cadBasisText:
              target.hideOppositeShelf !== undefined
                ? '多穿货架单/双侧排布配置'
                : '继承参考样板多穿货架对侧配置',
          });
        }
        continue;
      }

      continue;
    }

    if (param.type !== 'number') continue;

    const oldNum =
      typeof existingVal === 'number' && Number.isFinite(existingVal)
        ? existingVal
        : typeof param.defaultValue === 'number'
          ? param.defaultValue
          : 0;
    const { multiplier, unitLabel } = resolveParameterUnitMultiplierFromMeters(param);

    let candidateRaw: number | null = null;
    let basisText = '';

    // 1. 排除货箱/支腿/电机/密度/速度/偏移/暂存台/换层站台/克隆间距/移载间距/防火板高度/网格间距等非主体尺寸参数
    if (
      /(?:platform|cargo_?box|cargo_?plate|support_?leg|post_?ext|motor_?dist|elevator_?density|roller_?density|beam_?density|beam_?dist|clone_?spacing|transfer_?spacing|transfer_?pos|grid_?gap|buffer_?station|front_?lift|base_?height|track_?pos|track_?height|fireproof_?board_?height|built_?in_?slot_?row_?gap|layer_?change_?platform|font_?size|logo_?height|logo_?rot|fork_?spacing|dual_?work_?spacing|speed|velocity|offset|delay|angle|radius|pitch|spacing|货箱|载货台|载货板|站台|支撑脚|立柱延长|电机距离|电梯密度|滚筒密度|辊筒密度|货梁密度|克隆间距|移栽间距|移栽位置|移载间距|移载位置|网格间距|暂存台|前提升机|底层高度|轨道位置|轨道高度|防火板高度|排间距|横梁距离|字体大小|货叉间距|双工间距|间距|速度|角度|偏移)/iu.test(
        semanticText,
      )
    ) {
      continue;
    }

    // 1b. 双深背靠背间隔（deepSlotGap）
    if (
      /deep_?slot_?gap|对侧货架间隔/iu.test(semanticText) &&
      target.doubleDeepEnabled === true &&
      target.deepSlotGapMeters !== undefined &&
      target.deepSlotGapMeters >= 0
    ) {
      candidateRaw = target.deepSlotGapMeters * multiplier;
      basisText = `CAD 双深背靠背实测间隔 ${target.deepSlotGapMeters.toFixed(2)}m`;
    }
    // 1c. 排除其他普通 gap
    else if (/(?:gap)/iu.test(semanticText)) {
      continue;
    }
    // 2. 多穿货架专项参数（slotLength / slotWidth / slotCountLength / slotCountHeight / aisleWidth）
    else if (keyLower === 'slotlength' || cleanLabel === '货格长度') {
      const slotLen = target.slotLengthMeters ?? target.cellWidthMeters;
      if (slotLen !== undefined && slotLen > 0.1) {
        candidateRaw = slotLen * multiplier;
        basisText = `CAD 多穿货格长度 ${slotLen.toFixed(3)}m`;
      }
    } else if (keyLower === 'slotwidth' || cleanLabel === '货格宽度') {
      const slotWid = target.slotWidthMeters ?? target.cellDepthMeters;
      if (slotWid !== undefined && slotWid > 0.1) {
        candidateRaw = slotWid * multiplier;
        basisText = `CAD 多穿货格宽度 ${slotWid.toFixed(3)}m`;
      }
    } else if (keyLower === 'aislewidth' || cleanLabel === '过道宽度') {
      if (target.aisleWidthMeters !== undefined && target.aisleWidthMeters > 0.2) {
        candidateRaw = target.aisleWidthMeters * multiplier;
        basisText = `CAD 多穿过道宽度 ${target.aisleWidthMeters.toFixed(3)}m`;
      }
    } else if (keyLower === 'slotcountlength' || /长度方向货格个数/u.test(cleanLabel)) {
      if (effColumns !== undefined && effColumns >= 1) {
        candidateRaw = effColumns;
        basisText =
          target.columns !== undefined
            ? `CAD 多穿货架实测 ${effColumns} 列货格`
            : `按 CAD 长度 ${effLengthM.toFixed(2)}m ÷ 货格长 ${effectiveSlotPitchM.toFixed(2)}m 推算 ${effColumns} 个`;
      }
    } else if (keyLower === 'slotcountheight' || /高度方向货格个数/u.test(cleanLabel)) {
      if (effLayers !== undefined && effLayers >= 1) {
        candidateRaw = effLayers;
        basisText = `CAD/规划多穿货架 ${effLayers} 层`;
      }
    }
    // 2b. 横梁式/新能源货架单跨净宽（cellWidth / 列宽）与货格净深（cellDepth / 货格深度）
    else if (
      target.cellWidthMeters !== undefined &&
      target.cellWidthMeters > 0.1 &&
      (/cell_?width|列宽/iu.test(semanticText))
    ) {
      candidateRaw = target.cellWidthMeters * multiplier;
      basisText = `CAD 货架单跨净宽 ${target.cellWidthMeters.toFixed(3)}m`;
    } else if (
      target.cellDepthMeters !== undefined &&
      target.cellDepthMeters > 0.1 &&
      (/cell_?depth|货格深度/iu.test(semanticText))
    ) {
      candidateRaw = target.cellDepthMeters * multiplier;
      basisText = `CAD 货架单排净深 ${target.cellDepthMeters.toFixed(3)}m`;
    }
    // 3. 列数 / 跨数（columnCount / columns）
    else if (
      param.unit === '列' ||
      /(?:^|[_-])(?:columns?|cols?|bays?|col_?count|column_?count)(?:$|[_-])|columnCount|列数|跨数/iu.test(
        `${param.key} ${param.label}`,
      )
    ) {
      if (effColumns !== undefined && effColumns >= 1) {
        candidateRaw = effColumns;
        basisText =
          target.columns !== undefined
            ? `CAD 货架排实测连续 ${effColumns} 跨`
            : ann?.columns !== undefined
              ? `CAD标注 ${effColumns} 列`
              : `按CAD长度 ${effLengthM.toFixed(2)}m 推算 ${effColumns} 列`;
      }
    }
    // 4. 层数（layerCount / layers）
    else if (
      param.unit === '层' ||
      /(?:^|[_-])(?:layers?|levels?|tiers?|layer_?count)(?:$|[_-])|layerCount|层数/iu.test(
        `${param.key} ${param.label}`,
      )
    ) {
      if (effLayers !== undefined && effLayers >= 1) {
        candidateRaw = effLayers;
        basisText =
          ann?.layers !== undefined ? `CAD标注 ${effLayers} 层` : `规划 ${effLayers} 层`;
      }
    }
    // 4b. RGV 专项：轨道长度 `trackLength` 与小车长度 `carLength` / 小车宽度 `carWidth` 严格分流，防止 10m 轨道拉爆小车车身
    else if (keyLower === 'tracklength' || cleanLabel === '轨道长度') {
      const trackLen = target.trackLengthMeters ?? target.railLengthMeters ?? effLengthM;
      if (trackLen > 0.5) {
        candidateRaw = trackLen * multiplier;
        basisText = `CAD RGV 轨道长度 ${trackLen.toFixed(2)}m`;
      }
    } else if (keyLower === 'carlength' || keyLower === 'vehiclelength') {
      if (target.carLengthMeters !== undefined && target.carLengthMeters > 0.2) {
        candidateRaw = target.carLengthMeters * multiplier;
        basisText = `CAD 车体长度 ${target.carLengthMeters.toFixed(2)}m`;
      } else if (!hasTrackLengthParam && effLengthM >= 0.4 && effLengthM <= 4.5) {
        candidateRaw = effLengthM * multiplier;
        basisText = lengthBasis;
      }
    } else if (keyLower === 'carwidth' || keyLower === 'vehiclewidth') {
      const carW = target.carWidthMeters ?? (effDepthM >= 0.35 && effDepthM <= 3.5 ? effDepthM : undefined);
      if (carW !== undefined) {
        candidateRaw = carW * multiplier;
        basisText =
          target.carWidthMeters !== undefined
            ? `CAD 车体宽度 ${carW.toFixed(2)}m`
            : depthBasis;
      }
    }
    // 5. 提升机等仅有 width + depth（无 length 参数）的双轴设备：按长短边精准分配，避免 width 与 depth 被写成同一个值
    else if (dualAxisLongKey && param.key === dualAxisLongKey) {
      if (effLengthM > 0.05) {
        candidateRaw = effLengthM * multiplier;
        basisText = lengthBasis;
      }
    } else if (dualAxisShortKey && param.key === dualAxisShortKey) {
      if (effDepthM > 0.05) {
        candidateRaw = effDepthM * multiplier;
        basisText = depthBasis;
      }
    }
    // 6. 主体长度 / 宽度 / 高度 —— 严格优先依据中文标签（解决辊道输送线 `width[长度]` / `depth[宽度]` 键值与标签相反）
    else {
      const dimRole = classifyPrimaryDimensionRoleByLabelFirst(param);
      if (dimRole === 'length') {
        if (effLengthM > 0.05) {
          candidateRaw = effLengthM * multiplier;
          basisText = lengthBasis;
        }
      } else if (dimRole === 'width_or_depth') {
        // 围栏类薄片模型（含 gridGap 且型材默认宽度或当前宽度 <= 0.35m）只按 CAD 长度拟合 length，保护立柱/网片厚度不被 CAD 外框宽度改写
        if (hasGridGapFenceSignature && (param.defaultValue <= 0.35 || oldNum <= 0.35)) {
          continue;
        }
        const effectiveDepth =
          target.doubleDeepEnabled === true &&
          target.cellDepthMeters !== undefined &&
          /depth|rack|shelf|进深|深度/iu.test(semanticText)
            ? target.cellDepthMeters
            : effDepthM;
        if (effectiveDepth > 0.05) {
          candidateRaw = effectiveDepth * multiplier;
          basisText =
            effectiveDepth === target.cellDepthMeters
              ? `CAD 货架单排净深 ${effectiveDepth.toFixed(3)}m`
              : depthBasis;
        }
      } else if (dimRole === 'height') {
        if (effHeightM !== undefined && effHeightM > 0.05) {
          candidateRaw = effHeightM * multiplier;
          basisText = heightBasis;
        }
      }
    }

    if (candidateRaw === null || !Number.isFinite(candidateRaw)) continue;

    const { value: finalVal, clampedWarning } = clampToParameterConstraints(candidateRaw, param);
    if (clampedWarning) {
      warnings.push(clampedWarning);
    }

    // 阈值判定：避免浮点微小抖动产生无意义修改（米制 >= 1cm 或 毫米制 >= 5mm 或 整数 >= 0.5）
    const isIntCount =
      param.unit === '列' ||
      param.unit === '层' ||
      /^(?:columns?|cols?|bays?|col_?count|column_?count|layers?|levels?|tiers?|layer_?count|slot_?count_?length|slot_?count_?height)$/i.test(
        param.key,
      );
    const minDelta = multiplier >= 100 ? 5 : isIntCount ? 0.5 : 0.01;
    if (Math.abs(finalVal - oldNum) >= minDelta) {
      nextValues[param.key] = finalVal;
      changes.push({
        parameterKey: param.key,
        parameterLabel: param.label,
        parameterType: 'number',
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
    referenceProfile: options.referenceProfile ?? null,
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
    if (!ent || ent.isFolder || isEntityEffectivelyLocked(scene.entities, ent)) continue;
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

    const wm = hit.feature.warehouseMeta;
    const refTpl = findReferenceTemplateForAsset(options.referenceProfile, {
      path: modelAsset.sourcePath,
      sourceUrl: modelAsset.sourceUrl,
      name: ent.name,
      parameterScriptMetadata: modelAsset.parameterScriptMetadata,
    });
    const fitted = fitModelParametersToCadFeature(
      modelAsset.parameterConfig,
      modelAsset.parameterValues,
      {
        lengthMeters: hit.feature.lengthMeters,
        depthMeters: hit.feature.depthMeters,
        columns: wm?.columnCount,
        cellWidthMeters: wm?.cellWidthMeters,
        cellDepthMeters: wm?.cellDepthMeters,
        doubleDeepEnabled: wm?.doubleDeepEnabled,
        deepSlotGapMeters: wm?.deepSlotGapMeters,
        railLengthMeters: wm?.railLengthMeters,
        isStackerHandoffStation: wm?.isStackerHandoffStation,
        handoffReason: wm?.handoffReason,
        annotationDimensions: hit.feature.extractedDimensions,
        referenceParameterDefaults: refTpl?.parameterDefaults ?? null,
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
        parameterType: ch.parameterType,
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
