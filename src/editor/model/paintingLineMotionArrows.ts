import { isConveyorArrowEffectKind } from './conveyorArrowEffect.ts';
import {
  isConveyorSurfaceArrowStyle,
  type ConveyorSurfaceArrowStyle,
} from './conveyorSurfaceArrows.ts';

/** 涂装线小车行驶箭头特效配置；复用输送线/堆垛机 10 款 SDF 箭头样式。 */
export type PaintingLineMotionArrowsConfig = {
  enabled: boolean;
  style: ConveyorSurfaceArrowStyle;
  color: string;
  intensity: number;
  opacity: number;
  /** 条带横向宽度（米）。 */
  width: number;
  /** 相对轨道轮轴中心的竖直偏移（米）。 */
  heightOffsetMeters: number;
  arrowLength: number;
  arrowWidth: number;
  spacing: number;
  speed: number;
  /** 0 表示自动覆盖小车前方剩余路径；正值限制前方显示米数。 */
  maxLengthMeters: number;
  breathingEnabled: boolean;
  breathingPeriod: number;
  breathingStrength: number;
};

export function createDefaultPaintingLineMotionArrowsConfig(): PaintingLineMotionArrowsConfig {
  return {
    enabled: true,
    style: 'moving-double-arrow',
    color: '#39d8ff',
    intensity: 1.4,
    opacity: 0.9,
    width: 0.65,
    heightOffsetMeters: 0.75,
    arrowLength: 0.55,
    arrowWidth: 0.52,
    spacing: 1.1,
    speed: 1.2,
    maxLengthMeters: 0,
    breathingEnabled: false,
    breathingPeriod: 1.8,
    breathingStrength: 0.7,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (!match) return fallback;
  const hex = match[1].toLowerCase();
  return hex.length === 3
    ? `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
    : `#${hex}`;
}

export function sanitizePaintingLineMotionArrows(value: unknown): PaintingLineMotionArrowsConfig {
  const defaults = createDefaultPaintingLineMotionArrowsConfig();
  if (!isPlainRecord(value)) return defaults;
  const style = isConveyorSurfaceArrowStyle(value.style) ? value.style : defaults.style;
  const arrowLength = clampFinite(value.arrowLength, defaults.arrowLength, 0.02, 100);
  const minSpacing = isConveyorArrowEffectKind(style) ? 0.04 : arrowLength + 0.02;
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : defaults.enabled,
    style,
    color: normalizeHexColor(value.color, defaults.color),
    intensity: clampFinite(value.intensity, defaults.intensity, 0, 10),
    opacity: clampFinite(value.opacity, defaults.opacity, 0, 1),
    width: clampFinite(value.width, defaults.width, 0.05, 10),
    heightOffsetMeters: clampFinite(value.heightOffsetMeters, defaults.heightOffsetMeters, -10, 10),
    arrowLength,
    arrowWidth: clampFinite(value.arrowWidth, defaults.arrowWidth, 0.02, 100),
    spacing: Math.max(minSpacing, clampFinite(value.spacing, defaults.spacing, 0.04, 10000)),
    speed: clampFinite(value.speed, defaults.speed, 0, 100),
    maxLengthMeters: clampFinite(value.maxLengthMeters, defaults.maxLengthMeters, 0, 1000),
    breathingEnabled:
      typeof value.breathingEnabled === 'boolean'
        ? value.breathingEnabled
        : defaults.breathingEnabled,
    breathingPeriod: clampFinite(value.breathingPeriod, defaults.breathingPeriod, 0.25, 30),
    breathingStrength: clampFinite(value.breathingStrength, defaults.breathingStrength, 0, 1),
  };
}
