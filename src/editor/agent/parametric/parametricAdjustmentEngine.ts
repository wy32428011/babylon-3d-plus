import type {
  EditorAgentToolDefinition,
  ParametricAdjustmentPreviewCardPayload,
  ParametricChangePreviewItem,
  ParametricValueType,
} from '../../../../electron/shared/editorAgent.ts';
import { validateProject } from '../../authoring/expression.ts';
import type {
  AuthoringParameter,
  AuthoringProject,
  ParameterValue,
} from '../../authoring/types';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import {
  getBuiltInSlotBindingConfig,
  getLayerChangePlatformBindingConfig,
} from '../../model/builtInSlotBinding';
import type { Entity } from '../../model/Entity';
import {
  collectFolderRuntimeEntityIds,
  createEntityHierarchyStateMap,
  isEntityEffectivelyLocked,
} from '../../model/entityHierarchy';
import type { Vector3Data } from '../../model/math';
import { cloneModelGeneratorComponent } from '../../model/modelGenerator';
import {
  areModelParameterValuesEqual,
  cloneModelParameterValues,
  restoreModelParameterValues,
  type ModelParameterDefinition,
  type ModelParameterOption,
  type ModelParameterValue,
  type ModelParameterValues,
} from '../../model/modelParameters';
import {
  sanitizePaintingLineGeneratorConfig,
  type PaintingLineGeneratorConfig,
} from '../../model/paintingLineGenerator';
import type { SceneDocument } from '../../model/SceneDocument';
import { isAllowedTextureReference } from '../../model/textureReferences';
import {
  applyBuiltInSlotSideEffects,
  applyLayerChangePlatformSideEffects,
} from '../../store/slices/sceneHierarchyOperations';

import {
  getRegisteredParametricWorkbenchSessionHook,
  registerParametricWorkbenchSessionHook,
  type ParametricWorkbenchSessionHook,
} from '../workbenchSessionBridge';

export const WORKBENCH_TARGET_ENTITY_ID = '__parametric_workbench__';
export {
  getRegisteredParametricWorkbenchSessionHook,
  registerParametricWorkbenchSessionHook,
  type ParametricWorkbenchSessionHook,
};

export type ParametricTargetKind =
  | 'scene_model_entity'
  | 'scene_model_generator'
  | 'scene_painting_line_generator'
  | 'parametric_workbench';

export interface InspectedParameterDescriptor {
  key: string;
  label: string;
  type: ParametricValueType;
  currentValue: unknown;
  defaultValue: unknown;
  unit: string | null;
  min?: number;
  max?: number;
  step?: number;
  options?: ModelParameterOption[];
  allowedExtensions?: string[];
  readOnlyExpression?: string;
  meterUnitNote?: string;
}

export interface InspectedParametricTarget {
  targetKind: ParametricTargetKind;
  entityId: string;
  entityName: string;
  assetCode?: string;
  deviceType?: string;
  locked: boolean;
  sourceLengthUnit?: string;
  parameters: InspectedParameterDescriptor[];
}

export interface InspectParametricTargetsOptions {
  scene: SceneDocument;
  scope?: 'selected' | 'scene' | 'workbench' | 'all';
  selectedEntityIds?: readonly string[];
  entityIds?: readonly string[];
  query?: string;
  workbench?: ParametricWorkbenchSessionHook | null;
}

export interface InspectParametricTargetsResult {
  targets: InspectedParametricTarget[];
  totalTargets: number;
  totalParameters: number;
  hasActiveWorkbench: boolean;
  meterUnitContractNote: string;
}

export interface ParametricAdjustmentRequestItem {
  /** 指定目标实体 ID；若调整活跃工作台可传 `__parametric_workbench__` 或 `'workbench'`。 */
  entityId?: string;
  /** 可选按实体名称、资产编号或批量筛选目标。 */
  entityName?: string;
  assetCode?: string;
  deviceType?: string;
  /** 当未指定 entityId 时，支持 `'selected'`（默认）、`'all_matching'` 或 `'workbench'`。 */
  targetScope?: 'selected' | 'all_matching' | 'workbench';
  /** 参数英文 key 或精确中文显示 label。 */
  parameterKey: string;
  /** 请求的新参数值（支持带长度单位字符串自动换算，如 `"4500mm"` / `"450厘米"` -> `4.5` 米）。 */
  value: unknown;
}

export interface PreviewParametricAdjustmentsOptions {
  scene: SceneDocument;
  requests: readonly ParametricAdjustmentRequestItem[];
  selectedEntityIds?: readonly string[];
  workbench?: ParametricWorkbenchSessionHook | null;
  previewId?: string;
}

export type FrozenParametricMutationItem =
  | {
      kind: 'scene_model_entity';
      entityId: string;
      parameterKey: string;
      oldValue: ModelParameterValue;
      newValue: ModelParameterValue;
    }
  | {
      kind: 'scene_model_generator_default';
      entityId: string;
      parameterKey: string;
      oldValue: ModelParameterValue;
      newValue: ModelParameterValue;
    }
  | {
      kind: 'scene_model_generator_rule';
      entityId: string;
      ruleId: string;
      parameterKey: string;
      oldValue: ModelParameterValue;
      newValue: ModelParameterValue;
    }
  | {
      kind: 'scene_painting_line_field';
      entityId: string;
      fieldKey: PaintingLineQuantifiableFieldKey;
      oldValue: number;
      newValue: number;
    }
  | {
      kind: 'scene_painting_line_default_model';
      entityId: string;
      parameterKey: string;
      oldValue: ModelParameterValue;
      newValue: ModelParameterValue;
    }
  | {
      kind: 'parametric_workbench';
      projectId: string;
      parameterKey: string;
      oldValue: ParameterValue;
      newValue: ParameterValue;
    };

export interface FrozenParametricAdjustmentBatch {
  schema: 'zending.editor-agent.parametric-batch';
  version: 1;
  previewId: string;
  targetSystem: 'scene_entity' | 'parametric_workbench' | 'mixed';
  mutations: FrozenParametricMutationItem[];
}

export interface PreviewParametricAdjustmentsResult {
  card: ParametricAdjustmentPreviewCardPayload;
  frozenBatch: FrozenParametricAdjustmentBatch | null;
}

export interface ApplyParametricAdjustmentsOptions {
  scene: SceneDocument;
  history: CommandHistory;
  frozenBatch: FrozenParametricAdjustmentBatch | unknown;
  workbench?: ParametricWorkbenchSessionHook | null;
}

export interface ApplyParametricAdjustmentsResult extends CommandResult {
  ok: boolean;
  errorMessage: string | null;
  affectedEntityIds: string[];
  appliedChangeCount: number;
  workbenchUpdated: boolean;
}

export const PARAMETRIC_ADJUSTMENT_TOOL_NAMES = {
  inspect: 'inspect_parametric_targets',
  preview: 'preview_parametric_adjustments',
  apply: 'apply_parametric_adjustments',
} as const;

type PaintingLineQuantifiableFieldKey =
  | 'route.heightMeters'
  | 'route.straightLengthMeters'
  | 'route.radiusMeters'
  | 'drive.speedMetersPerSecond'
  | 'drive.vehicleGapMeters'
  | 'drive.initialDistanceMeters';

interface PaintingLineFieldSpec {
  key: PaintingLineQuantifiableFieldKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  read: (config: PaintingLineGeneratorConfig) => number;
  write: (config: PaintingLineGeneratorConfig, value: number) => PaintingLineGeneratorConfig;
}

const PAINTING_LINE_QUANTIFIABLE_SPECS: readonly PaintingLineFieldSpec[] = [
  {
    key: 'route.heightMeters',
    label: '路线高度',
    unit: 'm',
    min: -10000,
    max: 10000,
    step: 0.1,
    defaultValue: 0,
    read: (c) => c.route.heightMeters,
    write: (c, v) => ({ ...c, route: { ...c.route, heightMeters: v } }),
  },
  {
    key: 'route.straightLengthMeters',
    label: '直段长度',
    unit: 'm',
    min: 0.1,
    max: 10000,
    step: 0.1,
    defaultValue: 12,
    read: (c) => c.route.straightLengthMeters,
    write: (c, v) => ({ ...c, route: { ...c.route, straightLengthMeters: v } }),
  },
  {
    key: 'route.radiusMeters',
    label: '弯道半径',
    unit: 'm',
    min: 0.6,
    max: 1000,
    step: 0.1,
    defaultValue: 3,
    read: (c) => c.route.radiusMeters,
    write: (c, v) => ({ ...c, route: { ...c.route, radiusMeters: v } }),
  },
  {
    key: 'drive.speedMetersPerSecond',
    label: '运行速度',
    unit: 'm/s',
    min: 0,
    max: 20,
    step: 0.05,
    defaultValue: 0.6,
    read: (c) => c.drive.speedMetersPerSecond,
    write: (c, v) => ({ ...c, drive: { ...c.drive, speedMetersPerSecond: v } }),
  },
  {
    key: 'drive.vehicleGapMeters',
    label: '小车间距',
    unit: 'm',
    min: 0,
    max: 20,
    step: 0.05,
    defaultValue: 0.5,
    read: (c) => c.drive.vehicleGapMeters,
    write: (c, v) => ({ ...c, drive: { ...c.drive, vehicleGapMeters: v } }),
  },
  {
    key: 'drive.initialDistanceMeters',
    label: '初始行程',
    unit: 'm',
    min: 0,
    max: 1000000,
    step: 0.1,
    defaultValue: 0,
    read: (c) => c.drive.initialDistanceMeters,
    write: (c, v) => ({ ...c, drive: { ...c.drive, initialDistanceMeters: v } }),
  },
];

type CanonicalLengthUnit = 'mm' | 'cm' | 'dm' | 'm' | 'km' | 'in' | 'ft';

const LENGTH_UNIT_ALIASES: Record<string, CanonicalLengthUnit> = {
  mm: 'mm',
  millimeter: 'mm',
  millimeters: 'mm',
  millimetre: 'mm',
  millimetres: 'mm',
  毫米: 'mm',
  cm: 'cm',
  centimeter: 'cm',
  centimeters: 'cm',
  centimetre: 'cm',
  centimetres: 'cm',
  厘米: 'cm',
  公分: 'cm',
  dm: 'dm',
  decimeter: 'dm',
  decimeters: 'dm',
  decimetre: 'dm',
  decimetres: 'dm',
  分米: 'dm',
  m: 'm',
  meter: 'm',
  meters: 'm',
  metre: 'm',
  metres: 'm',
  米: 'm',
  km: 'km',
  kilometer: 'km',
  kilometers: 'km',
  kilometre: 'km',
  kilometres: 'km',
  千米: 'km',
  公里: 'km',
  in: 'in',
  inch: 'in',
  inches: 'in',
  英寸: 'in',
  ft: 'ft',
  foot: 'ft',
  feet: 'ft',
  英尺: 'ft',
};

const HEX_COLOR_6_REGEX = /^#[0-9a-fA-F]{6}$/;
const HEX_COLOR_3_REGEX = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

function createPreviewId(): string {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `param_prev_${Date.now().toString(36)}_${randomPart}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function cleanFloatingNoise(value: number): number {
  if (!Number.isFinite(value)) return value;
  if (Object.is(value, -0)) return 0;
  return Number(value.toPrecision(12));
}

function convertLengthToMeters(numeric: number, unit: CanonicalLengthUnit): number {
  switch (unit) {
    case 'mm':
      return cleanFloatingNoise(numeric / 1000);
    case 'cm':
      return cleanFloatingNoise(numeric / 100);
    case 'dm':
      return cleanFloatingNoise(numeric / 10);
    case 'm':
      return cleanFloatingNoise(numeric);
    case 'km':
      return cleanFloatingNoise(numeric * 1000);
    case 'in':
      return cleanFloatingNoise(numeric * 0.0254);
    case 'ft':
      return cleanFloatingNoise(numeric * 0.3048);
  }
}

function convertMetersToLengthUnit(meters: number, targetUnit: CanonicalLengthUnit): number {
  switch (targetUnit) {
    case 'mm':
      return cleanFloatingNoise(meters * 1000);
    case 'cm':
      return cleanFloatingNoise(meters * 100);
    case 'dm':
      return cleanFloatingNoise(meters * 10);
    case 'm':
      return cleanFloatingNoise(meters);
    case 'km':
      return cleanFloatingNoise(meters / 1000);
    case 'in':
      return cleanFloatingNoise(meters / 0.0254);
    case 'ft':
      return cleanFloatingNoise(meters / 0.3048);
  }
}

function resolveCanonicalLengthUnit(unitText: string | undefined | null): CanonicalLengthUnit | null {
  if (!unitText) return null;
  const normalized = unitText.trim().toLowerCase();
  return LENGTH_UNIT_ALIASES[normalized] ?? null;
}

function parseNumericOrUnitInput(
  raw: unknown,
):
  | { kind: 'plain_number'; value: number }
  | { kind: 'length_with_unit'; value: number; sourceUnit: CanonicalLengthUnit }
  | { kind: 'invalid'; reason: string } {
  if (typeof raw === 'number') {
    return Number.isFinite(raw)
      ? { kind: 'plain_number', value: raw }
      : { kind: 'invalid', reason: '数值必须是有限数字（不能是 NaN 或 Infinity）。' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { kind: 'invalid', reason: '数值输入不能为空字符串。' };
    }
    const plainMatch = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.exec(trimmed);
    if (plainMatch) {
      const parsed = Number(trimmed);
      return Number.isFinite(parsed)
        ? { kind: 'plain_number', value: parsed }
        : { kind: 'invalid', reason: `数值 "${trimmed}" 超出有效范围。` };
    }
    const unitMatch = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-Z\u4e00-\u9fa5]+)$/.exec(
      trimmed,
    );
    if (unitMatch) {
      const numeric = Number(unitMatch[1]);
      if (!Number.isFinite(numeric)) {
        return { kind: 'invalid', reason: `数值 "${unitMatch[1]}" 不是有效有限数字。` };
      }
      const canonical = resolveCanonicalLengthUnit(unitMatch[2]);
      if (!canonical) {
        return {
          kind: 'invalid',
          reason: `无法识别的单位后缀 "${unitMatch[2]}"；长度换算仅支持 mm/毫米、cm/厘米、dm/分米、m/米、km/千米、in/英寸、ft/英尺。`,
        };
      }
      return { kind: 'length_with_unit', value: numeric, sourceUnit: canonical };
    }
  }
  return { kind: 'invalid', reason: '期望输入有限数值或带长度单位的数值（如 4.5、"4500mm"、"450厘米"）。' };
}

function isLikelyLengthDimensionKeyOrLabel(key: string, label: string): boolean {
  const combined = `${key} ${label}`.toLowerCase();
  if (
    /count|num|column|layer|level|bay|row|tier|angle|rot|deg|speed|fps|interval|opacity|alpha|列数|层数|排数|数量|个数|角度|速度|透明/.test(
      combined,
    )
  ) {
    return false;
  }
  return /length|width|height|depth|size|span|gap|offset|radius|diameter|thickness|distance|x|y|z|长|宽|高|深|厚|距|半径|直径|跨度|尺寸|偏移/.test(
    combined,
  );
}

function resolveNumericParameterConversion(
  raw: unknown,
  declaredUnit: string | undefined | null,
  options: {
    key: string;
    label: string;
    internalAlwaysMeters?: boolean;
  },
):
  | {
      ok: true;
      value: number;
      convertedFromUnit: string | null;
      warning?: string;
    }
  | {
      ok: false;
      errorMessage: string;
    } {
  const parsed = parseNumericOrUnitInput(raw);
  if (parsed.kind === 'invalid') {
    return { ok: false, errorMessage: parsed.reason };
  }

  const targetCanonicalUnit = options.internalAlwaysMeters
    ? resolveCanonicalLengthUnit(declaredUnit)
      ? 'm'
      : null
    : resolveCanonicalLengthUnit(declaredUnit);

  if (parsed.kind === 'plain_number') {
    return { ok: true, value: parsed.value, convertedFromUnit: null };
  }

  // 用户显式输入了长度单位（如 "4500mm" 或 "450厘米"）
  const normalizedDeclared = (declaredUnit ?? '').trim().toLowerCase();
  const isExplicitNonLengthUnit =
    normalizedDeclared.length > 0 &&
    targetCanonicalUnit === null &&
    !options.internalAlwaysMeters;

  if (isExplicitNonLengthUnit) {
    return {
      ok: false,
      errorMessage: `参数「${options.label}」单位为 "${declaredUnit}"，不支持从长度单位 "${parsed.sourceUnit}" 换算。`,
    };
  }

  if (
    targetCanonicalUnit === null &&
    !normalizedDeclared &&
    !isLikelyLengthDimensionKeyOrLabel(options.key, options.label)
  ) {
    return {
      ok: false,
      errorMessage: `参数「${options.label}」(${options.key}) 未声明长度单位且非尺寸字段，不能使用长度单位 "${parsed.sourceUnit}" 换算。`,
    };
  }

  const effectiveTargetUnit: CanonicalLengthUnit = targetCanonicalUnit ?? 'm';
  const meters = convertLengthToMeters(parsed.value, parsed.sourceUnit);
  const converted = convertMetersToLengthUnit(meters, effectiveTargetUnit);
  const convertedFromUnit =
    parsed.sourceUnit !== effectiveTargetUnit ? parsed.sourceUnit : null;

  return {
    ok: true,
    value: converted,
    convertedFromUnit,
  };
}

function validateBoundsAndStep(
  value: number,
  label: string,
  min: number | undefined,
  max: number | undefined,
  step: number | undefined,
  unitLabel: string | null,
): { ok: true; warning?: string } | { ok: false; errorMessage: string } {
  const suffix = unitLabel ? ` ${unitLabel}` : '';
  if (min !== undefined && value < min - 1e-9) {
    return {
      ok: false,
      errorMessage: `参数「${label}」的目标值 ${value}${suffix} 小于最小约束 ${min}${suffix}。`,
    };
  }
  if (max !== undefined && value > max + 1e-9) {
    return {
      ok: false,
      errorMessage: `参数「${label}」的目标值 ${value}${suffix} 大于最大约束 ${max}${suffix}。`,
    };
  }

  if (step !== undefined && step > 0) {
    const base = min ?? 0;
    const quotient = (value - base) / step;
    const nearest = Math.round(quotient);
    if (Math.abs(quotient - nearest) > 1e-5) {
      return {
        ok: true,
        warning: `参数「${label}」目标值 ${value}${suffix} 未对齐建议步长 ${step}${suffix}（仍处于有效范围 [${min ?? '-∞'}, ${max ?? '+∞'}] 内）。`,
      };
    }
  }
  return { ok: true };
}

function validateAndCoerceModelParameterValue(
  definition: ModelParameterDefinition,
  rawRequestedValue: unknown,
):
  | {
      ok: true;
      value: ModelParameterValue;
      convertedFromUnit: string | null;
      warning?: string;
    }
  | {
      ok: false;
      errorMessage: string;
    } {
  if (definition.type === 'number') {
    const numeric = resolveNumericParameterConversion(rawRequestedValue, definition.unit, {
      key: definition.key,
      label: definition.label,
    });
    if (!numeric.ok) return numeric;
    const check = validateBoundsAndStep(
      numeric.value,
      definition.label,
      definition.min,
      definition.max,
      definition.step,
      definition.unit ?? null,
    );
    if (!check.ok) return check;
    const clampedClean =
      definition.min !== undefined && Math.abs(numeric.value - definition.min) <= 1e-9
        ? definition.min
        : definition.max !== undefined && Math.abs(numeric.value - definition.max) <= 1e-9
          ? definition.max
          : numeric.value;
    return {
      ok: true,
      value: clampedClean,
      convertedFromUnit: numeric.convertedFromUnit,
      warning: check.warning ?? numeric.warning,
    };
  }

  if (definition.type === 'string') {
    if (typeof rawRequestedValue !== 'string') {
      return {
        ok: false,
        errorMessage: `参数「${definition.label}」要求字符串类型。`,
      };
    }
    return { ok: true, value: rawRequestedValue, convertedFromUnit: null };
  }

  if (definition.type === 'boolean') {
    if (typeof rawRequestedValue === 'boolean') {
      return { ok: true, value: rawRequestedValue, convertedFromUnit: null };
    }
    if (typeof rawRequestedValue === 'string') {
      const normalized = rawRequestedValue.trim().toLowerCase();
      if (normalized === 'true') return { ok: true, value: true, convertedFromUnit: null };
      if (normalized === 'false') return { ok: true, value: false, convertedFromUnit: null };
    }
    return {
      ok: false,
      errorMessage: `参数「${definition.label}」要求布尔值（true 或 false）。`,
    };
  }

  if (definition.type === 'color') {
    if (typeof rawRequestedValue !== 'string') {
      return {
        ok: false,
        errorMessage: `颜色参数「${definition.label}」要求 #RRGGBB 十六进制字符串。`,
      };
    }
    const trimmed = rawRequestedValue.trim();
    if (HEX_COLOR_6_REGEX.test(trimmed)) {
      return { ok: true, value: trimmed.toLowerCase(), convertedFromUnit: null };
    }
    const shortMatch = HEX_COLOR_3_REGEX.exec(trimmed);
    if (shortMatch) {
      const expanded = `#${shortMatch[1]}${shortMatch[1]}${shortMatch[2]}${shortMatch[2]}${shortMatch[3]}${shortMatch[3]}`.toLowerCase();
      return {
        ok: true,
        value: expanded,
        convertedFromUnit: null,
        warning: `颜色参数「${definition.label}」已将简写 ${trimmed} 规范化为 6 位 ${expanded}。`,
      };
    }
    return {
      ok: false,
      errorMessage: `颜色参数「${definition.label}」格式无效（"${trimmed}"），必须为 #RRGGBB（例如 #247bab）。`,
    };
  }

  if (definition.type === 'enum') {
    if (typeof rawRequestedValue !== 'string' && typeof rawRequestedValue !== 'number') {
      return {
        ok: false,
        errorMessage: `枚举参数「${definition.label}」要求传入有效选项值。`,
      };
    }
    const candidate = String(rawRequestedValue).trim();
    const exactByValue = definition.options.find((opt) => opt.value === candidate);
    if (exactByValue) {
      return { ok: true, value: exactByValue.value, convertedFromUnit: null };
    }
    const byLabel = definition.options.filter(
      (opt) => opt.label.trim().toLowerCase() === candidate.toLowerCase(),
    );
    if (byLabel.length === 1) {
      return { ok: true, value: byLabel[0].value, convertedFromUnit: null };
    }
    const allowedText = definition.options
      .map((opt) => (opt.label !== opt.value ? `${opt.value} (${opt.label})` : opt.value))
      .join('、');
    return {
      ok: false,
      errorMessage: `参数「${definition.label}」不支持选项 "${candidate}"；允许选项：${allowedText}。`,
    };
  }

  if (definition.type === 'vector3') {
    let rawX: unknown;
    let rawY: unknown;
    let rawZ: unknown;
    if (Array.isArray(rawRequestedValue) && rawRequestedValue.length === 3) {
      [rawX, rawY, rawZ] = rawRequestedValue;
    } else if (isPlainObject(rawRequestedValue)) {
      rawX = rawRequestedValue.x;
      rawY = rawRequestedValue.y;
      rawZ = rawRequestedValue.z;
    } else {
      return {
        ok: false,
        errorMessage: `三维向量参数「${definition.label}」要求 { x, y, z } 对象或 [x, y, z] 三元数组。`,
      };
    }

    const convertedUnits = new Set<string>();
    const warnings: string[] = [];
    const axes = [
      ['x', rawX],
      ['y', rawY],
      ['z', rawZ],
    ] as const;
    const resolved: Vector3Data = { x: 0, y: 0, z: 0 };

    for (const [axis, axisRaw] of axes) {
      const conv = resolveNumericParameterConversion(axisRaw, definition.unit, {
        key: `${definition.key}.${axis}`,
        label: `${definition.label}.${axis}`,
      });
      if (!conv.ok) return conv;
      const boundCheck = validateBoundsAndStep(
        conv.value,
        `${definition.label}.${axis}`,
        definition.min,
        definition.max,
        definition.step,
        definition.unit ?? null,
      );
      if (!boundCheck.ok) return boundCheck;
      if (conv.convertedFromUnit) convertedUnits.add(conv.convertedFromUnit);
      if (boundCheck.warning) warnings.push(boundCheck.warning);
      resolved[axis] = conv.value;
    }

    return {
      ok: true,
      value: resolved,
      convertedFromUnit: convertedUnits.size > 0 ? [...convertedUnits].join('/') : null,
      ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}),
    };
  }

  // texture
  if (typeof rawRequestedValue !== 'string' || !rawRequestedValue.trim()) {
    return {
      ok: false,
      errorMessage: `纹理参数「${definition.label}」要求非空的贴图引用字符串。`,
    };
  }
  const normalizedPath = rawRequestedValue.trim().replace(/\\/g, '/');
  if (!isAllowedTextureReference(rawRequestedValue.trim(), definition.allowedExtensions)) {
    const extHint = definition.allowedExtensions?.length
      ? `（允许扩展名：${definition.allowedExtensions.join(', ')}）`
      : '（允许扩展名：.png, .jpg, .jpeg, .webp）';
    return {
      ok: false,
      errorMessage: `纹理参数「${definition.label}」引用 "${rawRequestedValue}" 未通过安全贴图校验${extHint}；仅允许内置图片、数据中台图片或模型包内无 ".." 的相对图片路径。`,
    };
  }
  return {
    ok: true,
    value: normalizedPath,
    convertedFromUnit: null,
  };
}

function validateAndCoerceWorkbenchParameterValue(
  parameter: AuthoringParameter,
  rawRequestedValue: unknown,
):
  | {
      ok: true;
      value: ParameterValue;
      convertedFromUnit: string | null;
      warning?: string;
    }
  | {
      ok: false;
      errorMessage: string;
    } {
  if (parameter.expression && parameter.expression.trim()) {
    return {
      ok: false,
      errorMessage: `工作台参数「${parameter.label}」(${parameter.key}) 由派生公式 \`${parameter.expression}\` 自动求值，不能直接覆写数值，请修改其依赖的源参数。`,
    };
  }

  if (parameter.type === 'number') {
    const isLengthDisplayUnit = resolveCanonicalLengthUnit(parameter.unit) !== null;
    // 根据 docs/parametric-authoring-workbench.md：工作台内部数值与表达式尺寸运算统一保存为“米”，角度使用“度”
    const numeric = resolveNumericParameterConversion(rawRequestedValue, parameter.unit, {
      key: parameter.key,
      label: parameter.label,
      internalAlwaysMeters: isLengthDisplayUnit,
    });
    if (!numeric.ok) return numeric;
    const check = validateBoundsAndStep(
      numeric.value,
      parameter.label,
      parameter.min,
      parameter.max,
      parameter.step,
      isLengthDisplayUnit ? 'm' : (parameter.unit ?? null),
    );
    if (!check.ok) return check;
    return {
      ok: true,
      value: numeric.value,
      convertedFromUnit: numeric.convertedFromUnit,
      warning: check.warning ?? numeric.warning,
    };
  }

  if (parameter.type === 'boolean') {
    if (typeof rawRequestedValue === 'boolean') {
      return { ok: true, value: rawRequestedValue, convertedFromUnit: null };
    }
    if (typeof rawRequestedValue === 'string') {
      const lower = rawRequestedValue.trim().toLowerCase();
      if (lower === 'true') return { ok: true, value: true, convertedFromUnit: null };
      if (lower === 'false') return { ok: true, value: false, convertedFromUnit: null };
    }
    return {
      ok: false,
      errorMessage: `工作台参数「${parameter.label}」要求布尔值（true 或 false）。`,
    };
  }

  if (parameter.type === 'color') {
    if (typeof rawRequestedValue !== 'string') {
      return {
        ok: false,
        errorMessage: `工作台颜色参数「${parameter.label}」要求 #RGB 或 #RRGGBB 颜色字符串。`,
      };
    }
    const trimmed = rawRequestedValue.trim();
    if (HEX_COLOR_6_REGEX.test(trimmed) || HEX_COLOR_3_REGEX.test(trimmed)) {
      return { ok: true, value: trimmed.toLowerCase(), convertedFromUnit: null };
    }
    return {
      ok: false,
      errorMessage: `工作台颜色参数「${parameter.label}」格式无效（"${trimmed}"），必须为 #RGB 或 #RRGGBB。`,
    };
  }

  if (typeof rawRequestedValue !== 'string') {
    return {
      ok: false,
      errorMessage: `工作台文本参数「${parameter.label}」要求字符串类型。`,
    };
  }
  return { ok: true, value: rawRequestedValue, convertedFromUnit: null };
}

function buildMeterUnitNote(unit: string | undefined | null, isWorkbench = false): string | undefined {
  const canonical = resolveCanonicalLengthUnit(unit);
  if (isWorkbench && canonical) {
    return '工作台尺寸参数内部统一按米 (m) 存储与求值；支持输入 "4500mm" / "450厘米" 自动换算为米。';
  }
  if (canonical === 'm') {
    return '场景米制参数 (1.0 = 1m)；支持传入带单位字符串（如 "4500mm"、"450厘米"）自动换算为米。';
  }
  if (canonical) {
    return `参数声明单位为 ${unit}；支持从 m/cm/mm 等长度单位自动双向换算。`;
  }
  return undefined;
}

function describeModelParameterDefinitions(
  definitions: readonly ModelParameterDefinition[],
  restoredValues: ModelParameterValues,
  keyPrefix = '',
  labelPrefix = '',
): InspectedParameterDescriptor[] {
  return definitions.map((def) => ({
    key: keyPrefix ? `${keyPrefix}${def.key}` : def.key,
    label: labelPrefix ? `${labelPrefix}${def.label}` : def.label,
    type: def.type,
    currentValue: structuredClone(restoredValues[def.key]),
    defaultValue: structuredClone(def.defaultValue),
    unit: def.unit ?? null,
    ...(def.type === 'number' || def.type === 'vector3'
      ? {
          ...(def.min !== undefined ? { min: def.min } : {}),
          ...(def.max !== undefined ? { max: def.max } : {}),
          ...(def.step !== undefined ? { step: def.step } : {}),
        }
      : {}),
    ...(def.type === 'enum' || (def.type === 'texture' && def.options)
      ? { options: def.options }
      : {}),
    ...(def.type === 'texture' && def.allowedExtensions
      ? { allowedExtensions: def.allowedExtensions }
      : {}),
    ...(buildMeterUnitNote(def.unit) ? { meterUnitNote: buildMeterUnitNote(def.unit) } : {}),
  }));
}

function buildEntityParametricTarget(
  entity: Entity,
  isLocked: boolean,
): InspectedParametricTarget | null {
  const modelAsset = entity.components.modelAsset;
  if (modelAsset?.parameterConfig && modelAsset.parameterConfig.parameters.length > 0) {
    const restored = restoreModelParameterValues(
      modelAsset.parameterConfig,
      modelAsset.parameterValues,
    );
    return {
      targetKind: 'scene_model_entity',
      entityId: entity.id,
      entityName: entity.name,
      assetCode: modelAsset.assetCode,
      deviceType: modelAsset.dataDrivenConfig?.device.devType ?? modelAsset.deviceType,
      locked: isLocked,
      sourceLengthUnit: modelAsset.lengthUnit,
      parameters: describeModelParameterDefinitions(
        modelAsset.parameterConfig.parameters,
        restored,
      ),
    };
  }

  const generator = entity.components.modelGenerator;
  if (generator) {
    const descriptors: InspectedParameterDescriptor[] = [];
    if (
      generator.defaultTarget?.kind === 'model' &&
      generator.defaultTarget.modelAsset.parameterConfig
    ) {
      const cfg = generator.defaultTarget.modelAsset.parameterConfig;
      const vals = restoreModelParameterValues(
        cfg,
        generator.defaultTarget.modelAsset.parameterValues,
      );
      descriptors.push(
        ...describeModelParameterDefinitions(cfg.parameters, vals, 'defaultTarget.', '默认模板 · '),
      );
    }
    for (const rule of generator.rules) {
      if (rule.target?.kind === 'model' && rule.target.modelAsset.parameterConfig) {
        const cfg = rule.target.modelAsset.parameterConfig;
        const vals = restoreModelParameterValues(cfg, rule.target.modelAsset.parameterValues);
        const ruleTitle =
          rule.attributeName && rule.attributeValue
            ? `规则[${rule.attributeName}=${rule.attributeValue}] · `
            : `规则[${rule.id}] · `;
        descriptors.push(
          ...describeModelParameterDefinitions(cfg.parameters, vals, `rule:${rule.id}.`, ruleTitle),
        );
      }
    }
    if (descriptors.length > 0) {
      return {
        targetKind: 'scene_model_generator',
        entityId: entity.id,
        entityName: entity.name,
        locked: isLocked,
        parameters: descriptors,
      };
    }
  }

  const paintingGen = entity.components.paintingLineGenerator;
  if (paintingGen) {
    const descriptors: InspectedParameterDescriptor[] = PAINTING_LINE_QUANTIFIABLE_SPECS.map(
      (spec) => ({
        key: spec.key,
        label: spec.label,
        type: 'number',
        currentValue: spec.read(paintingGen),
        defaultValue: spec.defaultValue,
        unit: spec.unit,
        min: spec.min,
        max: spec.max,
        step: spec.step,
        ...(spec.unit === 'm'
          ? {
              meterUnitNote:
                '场景米制参数 (1.0 = 1m)；支持传入 "4500mm"、"450厘米" 自动换算为米。',
            }
          : {}),
      }),
    );

    if (paintingGen.defaultTarget?.modelAsset.parameterConfig) {
      const cfg = paintingGen.defaultTarget.modelAsset.parameterConfig;
      const vals = restoreModelParameterValues(
        cfg,
        paintingGen.defaultTarget.modelAsset.parameterValues,
      );
      descriptors.push(
        ...describeModelParameterDefinitions(
          cfg.parameters,
          vals,
          'defaultTarget.',
          '小车模板 · ',
        ),
      );
    }

    return {
      targetKind: 'scene_painting_line_generator',
      entityId: entity.id,
      entityName: entity.name,
      locked: isLocked,
      parameters: descriptors,
    };
  }

  return null;
}

function buildWorkbenchParametricTarget(project: AuthoringProject): InspectedParametricTarget {
  return {
    targetKind: 'parametric_workbench',
    entityId: WORKBENCH_TARGET_ENTITY_ID,
    entityName: `参数化工作台：${project.name || '未命名工程'}`,
    locked: false,
    sourceLengthUnit: project.source?.unit ?? 'meter',
    parameters: project.parameters.map((param) => ({
      key: param.key,
      label: param.label,
      type: param.type,
      currentValue: param.value,
      defaultValue: param.defaultValue,
      unit: param.unit ?? null,
      ...(param.min !== undefined ? { min: param.min } : {}),
      ...(param.max !== undefined ? { max: param.max } : {}),
      ...(param.step !== undefined ? { step: param.step } : {}),
      ...(param.expression?.trim() ? { readOnlyExpression: param.expression.trim() } : {}),
      ...(buildMeterUnitNote(param.unit, true)
        ? { meterUnitNote: buildMeterUnitNote(param.unit, true) }
        : {}),
    })),
  };
}

/**
 * L0 检视当前场景（或选中实体）与活跃参数化工作台中的全部可调参数定义、当前值、上下界与米制契约说明。
 */
export function inspectParametricTargets(
  options: InspectParametricTargetsOptions,
): InspectParametricTargetsResult {
  const { scene } = options;
  const scope = options.scope ?? 'all';
  const workbenchHook =
    options.workbench === undefined ? getRegisteredParametricWorkbenchSessionHook() : options.workbench;
  const workbenchProject = workbenchHook?.getProject() ?? null;
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);

  const targets: InspectedParametricTarget[] = [];

  if (scope !== 'workbench') {
    let candidateIds: string[];
    if (options.entityIds && options.entityIds.length > 0) {
      const expanded: string[] = [];
      for (const id of options.entityIds) {
        const entity = scene.entities[id];
        if (!entity) continue;
        if (entity.isFolder) {
          expanded.push(...collectFolderRuntimeEntityIds(scene.entities, id));
        } else {
          expanded.push(id);
        }
      }
      candidateIds = [...new Set(expanded)];
    } else if (scope === 'selected') {
      const selected =
        options.selectedEntityIds && options.selectedEntityIds.length > 0
          ? options.selectedEntityIds
          : scene.selectedEntityId
            ? [scene.selectedEntityId]
            : [];
      const expanded: string[] = [];
      for (const id of selected) {
        const entity = scene.entities[id];
        if (!entity) continue;
        if (entity.isFolder) {
          expanded.push(...collectFolderRuntimeEntityIds(scene.entities, id));
        } else {
          expanded.push(id);
        }
      }
      candidateIds = [...new Set(expanded)];
    } else {
      candidateIds = scene.entityIds;
    }

    for (const id of candidateIds) {
      const entity = scene.entities[id];
      if (!entity || entity.isFolder) continue;
      const isLocked = hierarchyStates.get(id)?.locked === true;
      const target = buildEntityParametricTarget(entity, isLocked);
      if (target) {
        targets.push(target);
      }
    }
  }

  if (
    workbenchProject &&
    (scope === 'workbench' ||
      scope === 'all' ||
      options.entityIds?.includes(WORKBENCH_TARGET_ENTITY_ID))
  ) {
    targets.push(buildWorkbenchParametricTarget(workbenchProject));
  }

  const query = options.query?.trim().toLowerCase() ?? '';
  const filteredTargets = query
    ? targets.filter(
        (target) =>
          target.entityName.toLowerCase().includes(query) ||
          (target.assetCode?.toLowerCase().includes(query) ?? false) ||
          (target.deviceType?.toLowerCase().includes(query) ?? false) ||
          target.parameters.some(
            (p) =>
              p.key.toLowerCase().includes(query) || p.label.toLowerCase().includes(query),
          ),
      )
    : targets;

  const totalParameters = filteredTargets.reduce(
    (sum, item) => sum + item.parameters.length,
    0,
  );

  return {
    targets: filteredTargets,
    totalTargets: filteredTargets.length,
    totalParameters,
    hasActiveWorkbench: Boolean(workbenchProject),
    meterUnitContractNote:
      '本工程严格执行米制场景契约（1.0 = 1m）。对于单位为米（m）或工作台内部尺寸参数，请求中传入 "4500mm"、"450厘米" 等带单位长度值将在 L1 预览中自动精确换算为 4.5 米并校验 [min, max] 边界。',
  };
}

function findModelParameterByKeyOrLabel(
  parameters: readonly ModelParameterDefinition[],
  keyOrLabel: string,
): ModelParameterDefinition | null {
  const trimmed = keyOrLabel.trim();
  const byKey = parameters.find((item) => item.key === trimmed);
  if (byKey) return byKey;
  const byCaseInsensitiveKey = parameters.filter(
    (item) => item.key.toLowerCase() === trimmed.toLowerCase(),
  );
  if (byCaseInsensitiveKey.length === 1) return byCaseInsensitiveKey[0];
  const byLabel = parameters.filter(
    (item) => item.label.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  return byLabel.length === 1 ? byLabel[0] : null;
}

function areValuesIdentical(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (isPlainObject(left) && isPlainObject(right)) {
    const lKeys = Object.keys(left);
    const rKeys = Object.keys(right);
    if (lKeys.length !== rKeys.length) return false;
    return lKeys.every((k) => areValuesIdentical(left[k], right[k]));
  }
  return false;
}

function resolveRequestTargetEntities(
  scene: SceneDocument,
  req: ParametricAdjustmentRequestItem,
  selectedEntityIds: readonly string[],
  workbenchProject: AuthoringProject | null,
): {
  isWorkbench: boolean;
  entities: Entity[];
  notFoundReason?: string;
} {
  const rawEntityId = req.entityId?.trim();
  if (
    req.targetScope === 'workbench' ||
    rawEntityId === WORKBENCH_TARGET_ENTITY_ID ||
    rawEntityId === 'workbench' ||
    (workbenchProject && rawEntityId === workbenchProject.id)
  ) {
    if (!workbenchProject) {
      return {
        isWorkbench: true,
        entities: [],
        notFoundReason: '当前未激活独立参数化工作台（ParametricWorkbench）会话。',
      };
    }
    return { isWorkbench: true, entities: [] };
  }

  if (rawEntityId) {
    const direct = scene.entities[rawEntityId];
    if (!direct) {
      return {
        isWorkbench: false,
        entities: [],
        notFoundReason: `场景中不存在实体 ID "${rawEntityId}"。`,
      };
    }
    if (direct.isFolder) {
      const children = collectFolderRuntimeEntityIds(scene.entities, direct.id)
        .map((id) => scene.entities[id])
        .filter((e): e is Entity => Boolean(e));
      return {
        isWorkbench: false,
        entities: children,
        ...(children.length === 0 ? { notFoundReason: `文件夹「${direct.name}」内没有可调参实体。` } : {}),
      };
    }
    return { isWorkbench: false, entities: [direct] };
  }

  // 按过滤条件匹配（assetCode / entityName / deviceType）
  const hasFilter = Boolean(
    req.assetCode?.trim() || req.entityName?.trim() || req.deviceType?.trim(),
  );
  if (hasFilter) {
    const codeFilter = req.assetCode?.trim().toLowerCase();
    const nameFilter = req.entityName?.trim().toLowerCase();
    const devFilter = req.deviceType?.trim().toLowerCase();
    const matched: Entity[] = [];

    for (const id of scene.entityIds) {
      const entity = scene.entities[id];
      if (!entity || entity.isFolder) continue;
      if (
        !entity.components.modelAsset?.parameterConfig &&
        !entity.components.modelGenerator &&
        !entity.components.paintingLineGenerator
      ) {
        continue;
      }
      if (
        codeFilter &&
        entity.components.modelAsset?.assetCode.toLowerCase() !== codeFilter
      ) {
        continue;
      }
      if (nameFilter && !entity.name.toLowerCase().includes(nameFilter)) {
        continue;
      }
      if (devFilter) {
        const entityDev = (
          entity.components.modelAsset?.dataDrivenConfig?.device.devType ??
          entity.components.modelAsset?.deviceType ??
          ''
        ).toLowerCase();
        if (entityDev !== devFilter) continue;
      }
      matched.push(entity);
    }

    if (matched.length === 0) {
      return {
        isWorkbench: false,
        entities: [],
        notFoundReason: '未找到匹配筛选条件（名称/资产编号/设备类型）的参数化实体。',
      };
    }
    return {
      isWorkbench: false,
      entities: req.targetScope === 'selected' ? [matched[0]] : matched,
    };
  }

  if (req.targetScope === 'all_matching') {
    const allParametric: Entity[] = [];
    for (const id of scene.entityIds) {
      const entity = scene.entities[id];
      if (!entity || entity.isFolder) continue;
      if (
        entity.components.modelAsset?.parameterConfig ||
        entity.components.modelGenerator ||
        entity.components.paintingLineGenerator
      ) {
        allParametric.push(entity);
      }
    }
    return {
      isWorkbench: false,
      entities: allParametric,
      ...(allParametric.length === 0 ? { notFoundReason: '当前场景没有参数化实体。' } : {}),
    };
  }

  // 默认按当前选中实体；若无选中场景实体且工作台活跃，则回退工作台
  const effectiveSelected =
    selectedEntityIds.length > 0
      ? selectedEntityIds
      : scene.selectedEntityId
        ? [scene.selectedEntityId]
        : [];

  const resolvedSelected: Entity[] = [];
  for (const id of effectiveSelected) {
    const entity = scene.entities[id];
    if (!entity) continue;
    if (entity.isFolder) {
      for (const childId of collectFolderRuntimeEntityIds(scene.entities, id)) {
        const child = scene.entities[childId];
        if (child) resolvedSelected.push(child);
      }
    } else {
      resolvedSelected.push(entity);
    }
  }

  if (resolvedSelected.length > 0) {
    return { isWorkbench: false, entities: resolvedSelected };
  }

  if (workbenchProject) {
    return { isWorkbench: true, entities: [] };
  }

  return {
    isWorkbench: false,
    entities: [],
    notFoundReason: '请先在场景中选中一个参数化模型实体，或在请求中指定 entityId / assetCode / entityName。',
  };
}

/**
 * L1 零副作用预览单个或批量模型参数化调整：
 * 严格校验参数类型、min/max/step、枚举项、安全贴图引用、锁定状态与米制单位自动换算（如 "4500mm" / "450厘米" -> 4.5），
 * 生成 `parametric_adjustment_preview` ui_card 及冻结的 L2 载荷。
 */
export function previewParametricAdjustments(
  options: PreviewParametricAdjustmentsOptions,
): PreviewParametricAdjustmentsResult {
  const { scene, requests } = options;
  const previewId = options.previewId ?? createPreviewId();
  const selectedIds = options.selectedEntityIds ?? (scene.selectedEntityId ? [scene.selectedEntityId] : []);
  const workbenchHook =
    options.workbench === undefined ? getRegisteredParametricWorkbenchSessionHook() : options.workbench;
  const workbenchProject = workbenchHook?.getProject() ?? null;
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);

  const changes: ParametricChangePreviewItem[] = [];
  const warnings: string[] = [];
  const mutations: FrozenParametricMutationItem[] = [];

  let sawSceneTarget = false;
  let sawWorkbenchTarget = false;

  if (!Array.isArray(requests) || requests.length === 0) {
    const emptyCard: ParametricAdjustmentPreviewCardPayload = {
      cardType: 'parametric_adjustment_preview',
      previewId,
      title: '模型参数化调整预览',
      summary: '未提供任何参数修改请求项。',
      targetSystem: 'scene_entity',
      valid: false,
      changes: [],
      warnings: ['请提供至少一项要调整的参数与目标值。'],
    };
    return { card: emptyCard, frozenBatch: null };
  }

  // 用于跟踪同一预览批次内对同一工作台工程的累积草稿，便于做整体几何规则校验
  const workbenchDraft: AuthoringProject | null = workbenchProject
    ? structuredClone(workbenchProject)
    : null;
  const workbenchChangeIndices: Array<{ index: number; key: string }> = [];

  for (const req of requests) {
    const resolvedTargets = resolveRequestTargetEntities(
      scene,
      req,
      selectedIds,
      workbenchProject,
    );

    if (resolvedTargets.notFoundReason) {
      if (resolvedTargets.isWorkbench) sawWorkbenchTarget = true;
      else sawSceneTarget = true;

      changes.push({
        entityId: req.entityId ?? 'unknown',
        entityName: req.entityName ?? req.assetCode ?? '未匹配目标',
        parameterKey: req.parameterKey,
        parameterLabel: req.parameterKey,
        parameterType: 'string',
        rawRequestedValue: req.value,
        oldValue: null,
        newValue: req.value,
        valid: false,
        validationMessage: resolvedTargets.notFoundReason,
      });
      continue;
    }

    if (resolvedTargets.isWorkbench && workbenchProject && workbenchDraft) {
      sawWorkbenchTarget = true;
      const trimmedKey = req.parameterKey.trim();
      const paramIndex = workbenchDraft.parameters.findIndex(
        (p) =>
          p.key === trimmedKey ||
          p.key.toLowerCase() === trimmedKey.toLowerCase() ||
          p.label.trim().toLowerCase() === trimmedKey.toLowerCase(),
      );

      if (paramIndex < 0) {
        const available = workbenchDraft.parameters.map((p) => `${p.key}(${p.label})`).join('、');
        changes.push({
          entityId: WORKBENCH_TARGET_ENTITY_ID,
          entityName: `参数化工作台：${workbenchProject.name}`,
          parameterKey: req.parameterKey,
          parameterLabel: req.parameterKey,
          parameterType: 'string',
          rawRequestedValue: req.value,
          oldValue: null,
          newValue: req.value,
          valid: false,
          validationMessage: `工作台工程中不存在参数 "${req.parameterKey}"；可用参数：${available || '无'}。`,
        });
        continue;
      }

      const param = workbenchDraft.parameters[paramIndex];
      const oldValue = param.value;
      const validated = validateAndCoerceWorkbenchParameterValue(param, req.value);

      if (!validated.ok) {
        changes.push({
          entityId: WORKBENCH_TARGET_ENTITY_ID,
          entityName: `参数化工作台：${workbenchProject.name}`,
          parameterKey: param.key,
          parameterLabel: param.label,
          parameterType: param.type,
          unit: param.unit ?? null,
          rawRequestedValue: req.value,
          oldValue,
          newValue: req.value,
          valid: false,
          validationMessage: validated.errorMessage,
        });
        continue;
      }

      if (validated.warning) warnings.push(validated.warning);
      workbenchDraft.parameters[paramIndex] = { ...param, value: validated.value };
      const changeIdx = changes.length;
      workbenchChangeIndices.push({ index: changeIdx, key: param.key });

      changes.push({
        entityId: WORKBENCH_TARGET_ENTITY_ID,
        entityName: `参数化工作台：${workbenchProject.name}`,
        parameterKey: param.key,
        parameterLabel: param.label,
        parameterType: param.type,
        unit: resolveCanonicalLengthUnit(param.unit) ? 'm' : (param.unit ?? null),
        rawRequestedValue: req.value,
        oldValue,
        newValue: validated.value,
        convertedFromUnit: validated.convertedFromUnit,
        valid: true,
        validationMessage: null,
      });

      if (!areValuesIdentical(oldValue, validated.value)) {
        mutations.push({
          kind: 'parametric_workbench',
          projectId: workbenchProject.id,
          parameterKey: param.key,
          oldValue,
          newValue: validated.value,
        });
      }
      continue;
    }

    // 场景实体分支
    sawSceneTarget = true;
    for (const entity of resolvedTargets.entities) {
      const isLocked = hierarchyStates.get(entity.id)?.locked === true;
      if (isLocked) {
        changes.push({
          entityId: entity.id,
          entityName: entity.name,
          parameterKey: req.parameterKey,
          parameterLabel: req.parameterKey,
          parameterType: 'string',
          rawRequestedValue: req.value,
          oldValue: null,
          newValue: req.value,
          valid: false,
          validationMessage: `实体「${entity.name}」（或其父级文件夹）处于锁定状态，请先解锁后再调整参数。`,
        });
        continue;
      }

      // (1) 标准 modelAsset 参数化实体
      const modelAsset = entity.components.modelAsset;
      if (modelAsset?.parameterConfig) {
        const def = findModelParameterByKeyOrLabel(
          modelAsset.parameterConfig.parameters,
          req.parameterKey,
        );
        if (!def) {
          // 在批量模糊筛选模式下，若某实体不含该参数且有多个实体，仅在显式单实体目标时报错
          if (resolvedTargets.entities.length === 1) {
            const available = modelAsset.parameterConfig.parameters
              .map((p) => `${p.key}(${p.label})`)
              .join('、');
            changes.push({
              entityId: entity.id,
              entityName: entity.name,
              parameterKey: req.parameterKey,
              parameterLabel: req.parameterKey,
              parameterType: 'string',
              rawRequestedValue: req.value,
              oldValue: null,
              newValue: req.value,
              valid: false,
              validationMessage: `模型「${entity.name}」不存在参数 "${req.parameterKey}"；可用参数：${available}。`,
            });
          }
          continue;
        }

        const restoredValues = restoreModelParameterValues(
          modelAsset.parameterConfig,
          modelAsset.parameterValues,
        );
        const oldValue = restoredValues[def.key];
        const validated = validateAndCoerceModelParameterValue(def, req.value);

        if (!validated.ok) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: def.key,
            parameterLabel: def.label,
            parameterType: def.type,
            unit: def.unit ?? null,
            rawRequestedValue: req.value,
            oldValue: structuredClone(oldValue),
            newValue: req.value,
            valid: false,
            validationMessage: validated.errorMessage,
          });
          continue;
        }

        if (validated.warning) warnings.push(`${entity.name}: ${validated.warning}`);
        changes.push({
          entityId: entity.id,
          entityName: entity.name,
          parameterKey: def.key,
          parameterLabel: def.label,
          parameterType: def.type,
          unit: def.unit ?? null,
          rawRequestedValue: req.value,
          oldValue: structuredClone(oldValue),
          newValue: structuredClone(validated.value),
          convertedFromUnit: validated.convertedFromUnit,
          valid: true,
          validationMessage: null,
        });

        if (!areValuesIdentical(oldValue, validated.value)) {
          mutations.push({
            kind: 'scene_model_entity',
            entityId: entity.id,
            parameterKey: def.key,
            oldValue: structuredClone(oldValue),
            newValue: structuredClone(validated.value),
          });
        }
        continue;
      }

      // (2) 模型生成器实体（defaultTarget 或 rule:<id>.<paramKey>）
      const generator = entity.components.modelGenerator;
      if (generator) {
        const trimmedKey = req.parameterKey.trim();
        const rulePrefixMatch = /^rule:([^.]+)\.(.+)$/.exec(trimmedKey);
        if (rulePrefixMatch) {
          const [, ruleId, innerKey] = rulePrefixMatch;
          const rule = generator.rules.find((r) => r.id === ruleId);
          const ruleModel =
            rule?.target?.kind === 'model' ? rule.target.modelAsset : null;
          if (!rule || !ruleModel?.parameterConfig) {
            changes.push({
              entityId: entity.id,
              entityName: entity.name,
              parameterKey: trimmedKey,
              parameterLabel: trimmedKey,
              parameterType: 'string',
              rawRequestedValue: req.value,
              oldValue: null,
              newValue: req.value,
              valid: false,
              validationMessage: `模型生成器「${entity.name}」规则 "${ruleId}" 未绑定带参数配置的模型模板。`,
            });
            continue;
          }

          const def = findModelParameterByKeyOrLabel(
            ruleModel.parameterConfig.parameters,
            innerKey,
          );
          if (!def) {
            changes.push({
              entityId: entity.id,
              entityName: entity.name,
              parameterKey: trimmedKey,
              parameterLabel: trimmedKey,
              parameterType: 'string',
              rawRequestedValue: req.value,
              oldValue: null,
              newValue: req.value,
              valid: false,
              validationMessage: `模型生成器规则 "${ruleId}" 模板中不存在参数 "${innerKey}"。`,
            });
            continue;
          }

          const restored = restoreModelParameterValues(
            ruleModel.parameterConfig,
            ruleModel.parameterValues,
          );
          const oldValue = restored[def.key];
          const validated = validateAndCoerceModelParameterValue(def, req.value);
          if (!validated.ok) {
            changes.push({
              entityId: entity.id,
              entityName: entity.name,
              parameterKey: `rule:${ruleId}.${def.key}`,
              parameterLabel: `规则[${ruleId}] · ${def.label}`,
              parameterType: def.type,
              unit: def.unit ?? null,
              rawRequestedValue: req.value,
              oldValue: structuredClone(oldValue),
              newValue: req.value,
              valid: false,
              validationMessage: validated.errorMessage,
            });
            continue;
          }

          if (validated.warning) warnings.push(`${entity.name}: ${validated.warning}`);
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: `rule:${ruleId}.${def.key}`,
            parameterLabel: `规则[${ruleId}] · ${def.label}`,
            parameterType: def.type,
            unit: def.unit ?? null,
            rawRequestedValue: req.value,
            oldValue: structuredClone(oldValue),
            newValue: structuredClone(validated.value),
            convertedFromUnit: validated.convertedFromUnit,
            valid: true,
            validationMessage: null,
          });
          if (!areValuesIdentical(oldValue, validated.value)) {
            mutations.push({
              kind: 'scene_model_generator_rule',
              entityId: entity.id,
              ruleId,
              parameterKey: def.key,
              oldValue: structuredClone(oldValue),
              newValue: structuredClone(validated.value),
            });
          }
          continue;
        }

        // defaultTarget.<key> 或直接 <key>
        const innerDefaultKey = trimmedKey.startsWith('defaultTarget.')
          ? trimmedKey.slice('defaultTarget.'.length)
          : trimmedKey;
        const defaultModel =
          generator.defaultTarget?.kind === 'model'
            ? generator.defaultTarget.modelAsset
            : null;
        if (!defaultModel?.parameterConfig) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: trimmedKey,
            parameterLabel: trimmedKey,
            parameterType: 'string',
            rawRequestedValue: req.value,
            oldValue: null,
            newValue: req.value,
            valid: false,
            validationMessage: `模型生成器「${entity.name}」的默认目标未绑定带参数配置的模型模板。`,
          });
          continue;
        }

        const def = findModelParameterByKeyOrLabel(
          defaultModel.parameterConfig.parameters,
          innerDefaultKey,
        );
        if (!def) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: trimmedKey,
            parameterLabel: trimmedKey,
            parameterType: 'string',
            rawRequestedValue: req.value,
            oldValue: null,
            newValue: req.value,
            valid: false,
            validationMessage: `模型生成器「${entity.name}」默认模板中不存在参数 "${innerDefaultKey}"。`,
          });
          continue;
        }

        const restored = restoreModelParameterValues(
          defaultModel.parameterConfig,
          defaultModel.parameterValues,
        );
        const oldValue = restored[def.key];
        const validated = validateAndCoerceModelParameterValue(def, req.value);
        if (!validated.ok) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: `defaultTarget.${def.key}`,
            parameterLabel: `默认模板 · ${def.label}`,
            parameterType: def.type,
            unit: def.unit ?? null,
            rawRequestedValue: req.value,
            oldValue: structuredClone(oldValue),
            newValue: req.value,
            valid: false,
            validationMessage: validated.errorMessage,
          });
          continue;
        }

        if (validated.warning) warnings.push(`${entity.name}: ${validated.warning}`);
        changes.push({
          entityId: entity.id,
          entityName: entity.name,
          parameterKey: `defaultTarget.${def.key}`,
          parameterLabel: `默认模板 · ${def.label}`,
          parameterType: def.type,
          unit: def.unit ?? null,
          rawRequestedValue: req.value,
          oldValue: structuredClone(oldValue),
          newValue: structuredClone(validated.value),
          convertedFromUnit: validated.convertedFromUnit,
          valid: true,
          validationMessage: null,
        });
        if (!areValuesIdentical(oldValue, validated.value)) {
          mutations.push({
            kind: 'scene_model_generator_default',
            entityId: entity.id,
            parameterKey: def.key,
            oldValue: structuredClone(oldValue),
            newValue: structuredClone(validated.value),
          });
        }
        continue;
      }

      // (3) 涂装线产生器实体（量化路线/速度参数及小车默认模板参数）
      const paintingGen = entity.components.paintingLineGenerator;
      if (paintingGen) {
        const trimmedKey = req.parameterKey.trim();
        if (
          trimmedKey.startsWith('defaultTarget.') &&
          paintingGen.defaultTarget?.modelAsset.parameterConfig
        ) {
          const innerKey = trimmedKey.slice('defaultTarget.'.length);
          const cfg = paintingGen.defaultTarget.modelAsset.parameterConfig;
          const def = findModelParameterByKeyOrLabel(cfg.parameters, innerKey);
          if (!def) {
            changes.push({
              entityId: entity.id,
              entityName: entity.name,
              parameterKey: trimmedKey,
              parameterLabel: trimmedKey,
              parameterType: 'string',
              rawRequestedValue: req.value,
              oldValue: null,
              newValue: req.value,
              valid: false,
              validationMessage: `涂装线产生器小车模板中不存在参数 "${innerKey}"。`,
            });
            continue;
          }
          const restored = restoreModelParameterValues(
            cfg,
            paintingGen.defaultTarget.modelAsset.parameterValues,
          );
          const oldValue = restored[def.key];
          const validated = validateAndCoerceModelParameterValue(def, req.value);
          if (!validated.ok) {
            changes.push({
              entityId: entity.id,
              entityName: entity.name,
              parameterKey: `defaultTarget.${def.key}`,
              parameterLabel: `小车模板 · ${def.label}`,
              parameterType: def.type,
              unit: def.unit ?? null,
              rawRequestedValue: req.value,
              oldValue: structuredClone(oldValue),
              newValue: req.value,
              valid: false,
              validationMessage: validated.errorMessage,
            });
            continue;
          }
          if (validated.warning) warnings.push(`${entity.name}: ${validated.warning}`);
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: `defaultTarget.${def.key}`,
            parameterLabel: `小车模板 · ${def.label}`,
            parameterType: def.type,
            unit: def.unit ?? null,
            rawRequestedValue: req.value,
            oldValue: structuredClone(oldValue),
            newValue: structuredClone(validated.value),
            convertedFromUnit: validated.convertedFromUnit,
            valid: true,
            validationMessage: null,
          });
          if (!areValuesIdentical(oldValue, validated.value)) {
            mutations.push({
              kind: 'scene_painting_line_default_model',
              entityId: entity.id,
              parameterKey: def.key,
              oldValue: structuredClone(oldValue),
              newValue: structuredClone(validated.value),
            });
          }
          continue;
        }

        const spec = PAINTING_LINE_QUANTIFIABLE_SPECS.find(
          (s) =>
            s.key === trimmedKey ||
            s.key.toLowerCase() === trimmedKey.toLowerCase() ||
            s.label.toLowerCase() === trimmedKey.toLowerCase(),
        );
        if (!spec) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: trimmedKey,
            parameterLabel: trimmedKey,
            parameterType: 'number',
            rawRequestedValue: req.value,
            oldValue: null,
            newValue: req.value,
            valid: false,
            validationMessage: `涂装线产生器「${entity.name}」不存在量化参数 "${trimmedKey}"。`,
          });
          continue;
        }

        const oldValue = spec.read(paintingGen);
        const numeric = resolveNumericParameterConversion(req.value, spec.unit, {
          key: spec.key,
          label: spec.label,
        });
        if (!numeric.ok) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: spec.key,
            parameterLabel: spec.label,
            parameterType: 'number',
            unit: spec.unit,
            rawRequestedValue: req.value,
            oldValue,
            newValue: req.value,
            valid: false,
            validationMessage: numeric.errorMessage,
          });
          continue;
        }
        const boundCheck = validateBoundsAndStep(
          numeric.value,
          spec.label,
          spec.min,
          spec.max,
          spec.step,
          spec.unit,
        );
        if (!boundCheck.ok) {
          changes.push({
            entityId: entity.id,
            entityName: entity.name,
            parameterKey: spec.key,
            parameterLabel: spec.label,
            parameterType: 'number',
            unit: spec.unit,
            rawRequestedValue: req.value,
            oldValue,
            newValue: numeric.value,
            convertedFromUnit: numeric.convertedFromUnit,
            valid: false,
            validationMessage: boundCheck.errorMessage,
          });
          continue;
        }

        if (boundCheck.warning) warnings.push(`${entity.name}: ${boundCheck.warning}`);
        changes.push({
          entityId: entity.id,
          entityName: entity.name,
          parameterKey: spec.key,
          parameterLabel: spec.label,
          parameterType: 'number',
          unit: spec.unit,
          rawRequestedValue: req.value,
          oldValue,
          newValue: numeric.value,
          convertedFromUnit: numeric.convertedFromUnit,
          valid: true,
          validationMessage: null,
        });
        if (!areValuesIdentical(oldValue, numeric.value)) {
          mutations.push({
            kind: 'scene_painting_line_field',
            entityId: entity.id,
            fieldKey: spec.key,
            oldValue,
            newValue: numeric.value,
          });
        }
        continue;
      }

      // 既没有 modelAsset.parameterConfig，也不是参数化生成器
      changes.push({
        entityId: entity.id,
        entityName: entity.name,
        parameterKey: req.parameterKey,
        parameterLabel: req.parameterKey,
        parameterType: 'string',
        rawRequestedValue: req.value,
        oldValue: null,
        newValue: req.value,
        valid: false,
        validationMessage: `实体「${entity.name}」不包含可编辑的模型参数化配置（ModelParameterConfig）。`,
      });
    }
  }

  // 若存在工作台草稿变更，执行完整工作台表达式与几何规则（如固定端刚性长度、阵列 1000 实例上限）联合校验！
  if (workbenchProject && workbenchDraft && workbenchChangeIndices.length > 0) {
    const baselineIssues = new Set(
      validateProject(workbenchProject).map((issue) => `${issue.code}:${issue.ruleId ?? ''}:${issue.parameterKey ?? ''}:${issue.message}`),
    );
    const afterIssues = validateProject(workbenchDraft).filter(
      (issue) =>
        issue.severity === 'error' &&
        !baselineIssues.has(`${issue.code}:${issue.ruleId ?? ''}:${issue.parameterKey ?? ''}:${issue.message}`),
    );

    if (afterIssues.length > 0) {
      const errorText = afterIssues.map((i) => i.message).join('；');
      const lastEntry = workbenchChangeIndices[workbenchChangeIndices.length - 1];
      changes[lastEntry.index] = {
        ...changes[lastEntry.index],
        valid: false,
        validationMessage: `违反工作台几何/表达式约束：${errorText}`,
      };
    }
  }

  const allValid = changes.length > 0 && changes.every((item) => item.valid);
  const targetSystem: 'scene_entity' | 'parametric_workbench' | 'mixed' =
    sawSceneTarget && sawWorkbenchTarget
      ? 'mixed'
      : sawWorkbenchTarget
        ? 'parametric_workbench'
        : 'scene_entity';

  const convertedCount = changes.filter((item) => Boolean(item.convertedFromUnit)).length;
  if (convertedCount > 0) {
    warnings.push(
      `已按米制契约对 ${convertedCount} 项带单位输入（如 mm/cm -> m）完成自动精确换算。`,
    );
  }

  const frozenBatch: FrozenParametricAdjustmentBatch | null = allValid
    ? {
        schema: 'zending.editor-agent.parametric-batch',
        version: 1,
        previewId,
        targetSystem,
        mutations,
      }
    : null;

  const invalidCount = changes.filter((item) => !item.valid).length;
  const summary = allValid
    ? mutations.length === 0
      ? `已校验 ${changes.length} 项参数，目标值与当前值一致，无需写入新历史。`
      : `已通过类型、边界与米制校验，共 ${mutations.length} 项参数变更待确认执行（执行后支持 Ctrl+Z 单步原子撤销）。`
    : `参数校验未通过：共 ${changes.length} 项请求中有 ${invalidCount} 项不满足类型、范围或安全约束，未对场景做任何修改。`;

  const card: ParametricAdjustmentPreviewCardPayload = {
    cardType: 'parametric_adjustment_preview',
    previewId,
    title: '模型参数化调整差异预览',
    summary,
    targetSystem,
    valid: allValid,
    changes,
    warnings,
    ...(frozenBatch ? { frozenAdjustments: frozenBatch } : {}),
  };

  return { card, frozenBatch };
}

function isFrozenParametricAdjustmentBatch(
  value: unknown,
): value is FrozenParametricAdjustmentBatch {
  if (!isPlainObject(value)) return false;
  return (
    value.schema === 'zending.editor-agent.parametric-batch' &&
    value.version === 1 &&
    typeof value.previewId === 'string' &&
    Array.isArray(value.mutations)
  );
}

function applySceneMutationsPure(
  scene: SceneDocument,
  sceneMutations: readonly Exclude<
    FrozenParametricMutationItem,
    { kind: 'parametric_workbench' }
  >[],
): SceneDocument {
  if (sceneMutations.length === 0) return scene;

  const entities: Record<string, Entity> = { ...scene.entities };
  let anyChanged = false;
  const hostsNeedingSlotReconcile = new Set<string>();

  for (const mutation of sceneMutations) {
    const entity = entities[mutation.entityId];
    if (!entity || isEntityEffectivelyLocked(entities, entity)) continue;

    if (mutation.kind === 'scene_model_entity') {
      const modelAsset = entity.components.modelAsset;
      if (!modelAsset?.parameterConfig) continue;
      const baseValues = cloneModelParameterValues(
        restoreModelParameterValues(modelAsset.parameterConfig, modelAsset.parameterValues),
      );
      const nextValues: ModelParameterValues = {
        ...baseValues,
        [mutation.parameterKey]: structuredClone(mutation.newValue),
      };
      if (areModelParameterValuesEqual(baseValues, nextValues)) continue;

      entities[entity.id] = {
        ...entity,
        components: {
          ...entity.components,
          modelAsset: {
            ...modelAsset,
            parameterValues: nextValues,
          },
        },
      };
      anyChanged = true;
      if (getBuiltInSlotBindingConfig(entity) || getLayerChangePlatformBindingConfig(entity)) {
        hostsNeedingSlotReconcile.add(entity.id);
      }
      continue;
    }

    if (mutation.kind === 'scene_model_generator_default') {
      const generator = entity.components.modelGenerator;
      if (
        !generator ||
        generator.defaultTarget?.kind !== 'model' ||
        !generator.defaultTarget.modelAsset.parameterConfig
      ) {
        continue;
      }
      const cloned = cloneModelGeneratorComponent(generator);
      if (cloned.defaultTarget?.kind !== 'model' || !cloned.defaultTarget.modelAsset.parameterConfig) {
        continue;
      }
      const currentVals = restoreModelParameterValues(
        cloned.defaultTarget.modelAsset.parameterConfig,
        cloned.defaultTarget.modelAsset.parameterValues,
      );
      const nextVals: ModelParameterValues = {
        ...currentVals,
        [mutation.parameterKey]: structuredClone(mutation.newValue),
      };
      if (areModelParameterValuesEqual(currentVals, nextVals)) continue;
      cloned.defaultTarget.modelAsset.parameterValues = nextVals;
      entities[entity.id] = {
        ...entity,
        components: {
          ...entity.components,
          modelGenerator: cloned,
        },
      };
      anyChanged = true;
      continue;
    }

    if (mutation.kind === 'scene_model_generator_rule') {
      const generator = entity.components.modelGenerator;
      if (!generator) continue;
      const cloned = cloneModelGeneratorComponent(generator);
      const rule = cloned.rules.find((r) => r.id === mutation.ruleId);
      if (
        !rule ||
        rule.target?.kind !== 'model' ||
        !rule.target.modelAsset.parameterConfig
      ) {
        continue;
      }
      const currentVals = restoreModelParameterValues(
        rule.target.modelAsset.parameterConfig,
        rule.target.modelAsset.parameterValues,
      );
      const nextVals: ModelParameterValues = {
        ...currentVals,
        [mutation.parameterKey]: structuredClone(mutation.newValue),
      };
      if (areModelParameterValuesEqual(currentVals, nextVals)) continue;
      rule.target.modelAsset.parameterValues = nextVals;
      entities[entity.id] = {
        ...entity,
        components: {
          ...entity.components,
          modelGenerator: cloned,
        },
      };
      anyChanged = true;
      continue;
    }

    if (mutation.kind === 'scene_painting_line_field') {
      const paintingGen = entity.components.paintingLineGenerator;
      if (!paintingGen) continue;
      const spec = PAINTING_LINE_QUANTIFIABLE_SPECS.find((s) => s.key === mutation.fieldKey);
      if (!spec) continue;
      const nextConfig = sanitizePaintingLineGeneratorConfig(
        spec.write(paintingGen, mutation.newValue),
      );
      entities[entity.id] = {
        ...entity,
        components: {
          ...entity.components,
          paintingLineGenerator: nextConfig,
        },
      };
      anyChanged = true;
      continue;
    }

    if (mutation.kind === 'scene_painting_line_default_model') {
      const paintingGen = entity.components.paintingLineGenerator;
      if (!paintingGen?.defaultTarget?.modelAsset.parameterConfig) continue;
      const clonedTarget = structuredClone(paintingGen.defaultTarget);
      const cfg = clonedTarget.modelAsset.parameterConfig!;
      const currentVals = restoreModelParameterValues(
        cfg,
        clonedTarget.modelAsset.parameterValues,
      );
      const nextVals: ModelParameterValues = {
        ...currentVals,
        [mutation.parameterKey]: structuredClone(mutation.newValue),
      };
      if (areModelParameterValuesEqual(currentVals, nextVals)) continue;
      clonedTarget.modelAsset.parameterValues = nextVals;
      entities[entity.id] = {
        ...entity,
        components: {
          ...entity.components,
          paintingLineGenerator: {
            ...paintingGen,
            defaultTarget: clonedTarget,
          },
        },
      };
      anyChanged = true;
    }
  }

  if (!anyChanged) return scene;

  let nextScene: SceneDocument = {
    ...scene,
    entities,
  };

  // 与 sceneDocumentSlice 保持完全一致：同步对账宿主关联的内置货格与换层站台派生维度及实体增删
  for (const hostId of hostsNeedingSlotReconcile) {
    nextScene = applyBuiltInSlotSideEffects(nextScene, hostId);
    nextScene = applyLayerChangePlatformSideEffects(nextScene, hostId);
  }

  return nextScene;
}

function deriveBuiltInLocatorStableSlotKey(entity: Entity): string | null {
  const binding = entity.components.locator?.builtInBinding;
  if (!binding) return null;
  return `${binding.hostEntityId}:${binding.kind ?? 'slot'}:${binding.rowIndex}`;
}

function remapCreatedBuiltInLocatorsToCachedIds(
  beforeScene: SceneDocument,
  afterScene: SceneDocument,
  cachedIdsBySlotKey: Map<string, string>,
): SceneDocument {
  if (afterScene === beforeScene || afterScene.entities === beforeScene.entities) {
    return afterScene;
  }

  const renameOldToStable = new Map<string, string>();
  for (const id of afterScene.entityIds) {
    if (beforeScene.entities[id]) continue;
    const created = afterScene.entities[id];
    if (!created) continue;
    const slotKey = deriveBuiltInLocatorStableSlotKey(created);
    if (!slotKey) continue;
    const existingStableId = cachedIdsBySlotKey.get(slotKey);
    if (!existingStableId) {
      cachedIdsBySlotKey.set(slotKey, id);
    } else if (existingStableId !== id && !afterScene.entities[existingStableId]) {
      renameOldToStable.set(id, existingStableId);
    }
  }

  if (renameOldToStable.size === 0) return afterScene;

  const remappedEntityIds = afterScene.entityIds.map(
    (id) => renameOldToStable.get(id) ?? id,
  );
  const remappedEntities: Record<string, Entity> = {};

  for (const [id, entity] of Object.entries(afterScene.entities)) {
    const nextId = renameOldToStable.get(id) ?? id;
    const hasRemappedChild = entity.childrenIds.some((childId) =>
      renameOldToStable.has(childId),
    );
    remappedEntities[nextId] =
      nextId !== id || hasRemappedChild
        ? {
            ...entity,
            id: nextId,
            childrenIds: hasRemappedChild
              ? entity.childrenIds.map((childId) => renameOldToStable.get(childId) ?? childId)
              : entity.childrenIds,
          }
        : entity;
  }

  return {
    ...afterScene,
    entityIds: remappedEntityIds,
    entities: remappedEntities,
  };
}

/**
 * 构造参数化批量修改的单条原子 Command。
 * 支持跨多个实体同时更新模型参数、生成器参数及内置货格派生副作用，
 * 并在 Redo 时重放首次生成的确定性新增派生实体 ID（如内置货格/换层站台），保证 Undo / Redo 100% 确定性。
 */
export function createParametricAdjustmentCommand(
  sceneMutations: readonly Exclude<
    FrozenParametricMutationItem,
    { kind: 'parametric_workbench' }
  >[],
  label?: string,
): Command {
  const recorder = createSceneUndoRecorder();
  const frozenMutations = structuredClone(sceneMutations);
  const cachedSlotIdsByKey = new Map<string, string>();

  const affectedCount = new Set(frozenMutations.map((m) => m.entityId)).size;
  const resolvedLabel =
    label ?? `智能体更新模型参数（${affectedCount} 个对象，${frozenMutations.length} 项参数）`;

  return {
    label: resolvedLabel,
    execute: (currentScene) => {
      const rawNextScene = applySceneMutationsPure(currentScene, frozenMutations);
      const nextScene = remapCreatedBuiltInLocatorsToCachedIds(
        currentScene,
        rawNextScene,
        cachedSlotIdsByKey,
      );
      recorder.capture(currentScene, nextScene);
      return nextScene;
    },
    undo: recorder.undo,
  };
}

/**
 * L2 原子执行经用户 confirmToken 二次确认的冻结参数调整批次：
 * 通过 CommandHistory 更新权威源 SceneDocument（及可选活跃参数化工作台），具备完整单步 Undo / Redo 保真度。
 */
export function applyParametricAdjustments(
  options: ApplyParametricAdjustmentsOptions,
): ApplyParametricAdjustmentsResult {
  const { scene, history, frozenBatch } = options;
  if (!isFrozenParametricAdjustmentBatch(frozenBatch)) {
    return {
      ok: false,
      errorMessage: '冻结的参数调整载荷格式无效或已损坏，已拒绝执行。',
      scene,
      history,
      affectedEntityIds: [],
      appliedChangeCount: 0,
      workbenchUpdated: false,
    };
  }

  if (frozenBatch.mutations.length === 0) {
    return {
      ok: true,
      errorMessage: null,
      scene,
      history,
      affectedEntityIds: [],
      appliedChangeCount: 0,
      workbenchUpdated: false,
    };
  }

  const sceneMutations = frozenBatch.mutations.filter(
    (m): m is Exclude<FrozenParametricMutationItem, { kind: 'parametric_workbench' }> =>
      m.kind !== 'parametric_workbench',
  );
  const workbenchMutations = frozenBatch.mutations.filter(
    (m): m is Extract<FrozenParametricMutationItem, { kind: 'parametric_workbench' }> =>
      m.kind === 'parametric_workbench',
  );

  // 执行前二次核验所有目标实体仍存在且未锁定（防确认期间状态变化）
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);
  for (const mutation of sceneMutations) {
    const entity = scene.entities[mutation.entityId];
    if (!entity) {
      return {
        ok: false,
        errorMessage: `目标实体 "${mutation.entityId}" 已被删除，参数批量修改已原子取消。`,
        scene,
        history,
        affectedEntityIds: [],
        appliedChangeCount: 0,
        workbenchUpdated: false,
      };
    }
    if (hierarchyStates.get(mutation.entityId)?.locked === true) {
      return {
        ok: false,
        errorMessage: `目标实体「${entity.name}」已被锁定，参数批量修改已原子取消。`,
        scene,
        history,
        affectedEntityIds: [],
        appliedChangeCount: 0,
        workbenchUpdated: false,
      };
    }
  }

  const workbenchHook =
    options.workbench === undefined ? getRegisteredParametricWorkbenchSessionHook() : options.workbench;
  if (workbenchMutations.length > 0) {
    const currentProject = workbenchHook?.getProject() ?? null;
    if (!workbenchHook || !currentProject) {
      return {
        ok: false,
        errorMessage: '参数化工作台会话已关闭或不可用，参数修改已取消。',
        scene,
        history,
        affectedEntityIds: [],
        appliedChangeCount: 0,
        workbenchUpdated: false,
      };
    }
    if (workbenchMutations.some((m) => m.projectId !== currentProject.id)) {
      return {
        ok: false,
        errorMessage: '参数化工作台当前工程已切换，原确认单与当前工程不匹配，已拒绝覆盖。',
        scene,
        history,
        affectedEntityIds: [],
        appliedChangeCount: 0,
        workbenchUpdated: false,
      };
    }
  }

  let nextScene = scene;
  let nextHistory = history;
  const affectedEntityIdSet = new Set<string>();

  if (sceneMutations.length > 0) {
    const command = createParametricAdjustmentCommand(sceneMutations);
    const executed = executeCommand(scene, history, command);
    nextScene = executed.scene;
    nextHistory = executed.history;
    for (const m of sceneMutations) {
      affectedEntityIdSet.add(m.entityId);
    }
  }

  let workbenchUpdated = false;
  if (workbenchMutations.length > 0 && workbenchHook) {
    workbenchHook.applyProjectMutation((draft) => {
      for (const mutation of workbenchMutations) {
        const param = draft.parameters.find((p) => p.key === mutation.parameterKey);
        if (param && !param.expression?.trim()) {
          param.value = mutation.newValue;
        }
      }
    }, '智能体参数化调整');
    workbenchUpdated = true;
    affectedEntityIdSet.add(WORKBENCH_TARGET_ENTITY_ID);
  }

  return {
    ok: true,
    errorMessage: null,
    scene: nextScene,
    history: nextHistory,
    affectedEntityIds: [...affectedEntityIdSet],
    appliedChangeCount: frozenBatch.mutations.length,
    workbenchUpdated,
  };
}

export const PARAMETRIC_ADJUSTMENT_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: PARAMETRIC_ADJUSTMENT_TOOL_NAMES.inspect,
    title: '检视参数化模型与可调参数',
    description:
      '列出场景内（或当前选中）的参数化模型实体、模型生成器、涂装线产生器及活跃参数化工作台的参数定义、当前值、约束范围与米制契约说明。',
    riskTier: 'L0',
    requiredFeatures: ['agent.parametric'],
    parametersSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['selected', 'scene', 'workbench', 'all'],
        },
        entityIds: {
          type: 'array',
          items: { type: 'string' },
        },
        query: {
          type: 'string',
          description: '可选关键字过滤（匹配实体名称、资产编号、设备类型或参数名称）。',
        },
      },
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
  {
    name: PARAMETRIC_ADJUSTMENT_TOOL_NAMES.preview,
    title: '预览模型参数化调整',
    description:
      '校验单个或批量参数调整请求（支持类型检查、min/max 边界、枚举值、贴图安全路径及 "4500mm"/"450厘米" -> 4.5 米制自动换算），生成零副作用的差异预览卡片。',
    riskTier: 'L1',
    requiredFeatures: ['agent.parametric'],
    parametersSchema: {
      type: 'object',
      properties: {
        requests: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              entityId: { type: 'string' },
              entityName: { type: 'string' },
              assetCode: { type: 'string' },
              deviceType: { type: 'string' },
              targetScope: {
                type: 'string',
                enum: ['selected', 'all_matching', 'workbench'],
              },
              parameterKey: { type: 'string' },
              value: {},
            },
            required: ['parameterKey', 'value'],
            additionalProperties: false,
          },
          minItems: 1,
        },
      },
      required: ['requests'],
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
  {
    name: PARAMETRIC_ADJUSTMENT_TOOL_NAMES.apply,
    title: '应用确认的模型参数化调整',
    description:
      '在用户通过 confirmToken 二次确认后，将冻结的参数调整批次作为单条原子 Command 写入 CommandHistory 更新 SceneDocument，支持 Ctrl+Z / Ctrl+Y 完整撤销重做。',
    riskTier: 'L2',
    requiredFeatures: ['agent.parametric', 'agent.tools.write'],
    parametersSchema: {
      type: 'object',
      properties: {
        frozenBatch: {
          type: 'object',
        },
      },
      required: ['frozenBatch'],
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
];
