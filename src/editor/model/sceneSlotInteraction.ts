export const SLOT_HIGHLIGHT_OCCLUSION_MODES = ['occluded', 'xray', 'always-on-top'] as const;
export type SlotHighlightOcclusionMode = (typeof SLOT_HIGHLIGHT_OCCLUSION_MODES)[number];

export const SLOT_FOCUS_ANGLE_MODES = ['front-normal', 'preserve', 'fixed-isometric'] as const;
export type SlotFocusAngleMode = (typeof SLOT_FOCUS_ANGLE_MODES)[number];

export const SLOT_INTERACTION_PRESET_IDS = [
  'tech-cyan',
  'amber-alert',
  'emerald',
  'legacy',
  'custom',
] as const;
export type SlotInteractionPresetId = (typeof SLOT_INTERACTION_PRESET_IDS)[number];
export type SlotInteractionBuiltInPresetId = Exclude<SlotInteractionPresetId, 'custom'>;

export type SlotHighlightStyleSettings = {
  occlusionMode: SlotHighlightOcclusionMode;
  occludedOpacity: number;
  edgeColor: string;
  edgeOpacity: number;
  edgeThicknessMeters: number;
  fillColor: string;
  fillOpacity: number;
  sizeScale: number;
  glowEnabled: boolean;
  glowColor: string;
  glowIntensity: number;
  glowSpreadMeters: number;
  pulseEnabled: boolean;
  pulseSpeed: number;
};

export type SlotFocusSettings = {
  angleMode: SlotFocusAngleMode;
  pitchDegrees: number;
  radiusScale: number;
  minRadiusMeters: number;
  maxRadiusMeters: number;
  durationMs: number;
  applyToExternalSearch: boolean;
};

export type SceneSlotInteractionSettings = {
  version: 1;
  preset: SlotInteractionPresetId;
  highlight: SlotHighlightStyleSettings;
  focus: SlotFocusSettings;
};

export type SlotInteractionPreset = {
  readonly id: SlotInteractionBuiltInPresetId;
  readonly label: string;
  readonly description: string;
  readonly settings: Readonly<SceneSlotInteractionSettings>;
};

export const SLOT_INTERACTION_RANGES = {
  occludedOpacity: { min: 0.05, max: 1.0 },
  edgeOpacity: { min: 0.1, max: 1.0 },
  edgeThicknessMeters: { min: 0.002, max: 0.05 },
  fillOpacity: { min: 0, max: 0.8 },
  sizeScale: { min: 0.98, max: 1.15 },
  glowIntensity: { min: 0, max: 3.0 },
  glowSpreadMeters: { min: 0.004, max: 0.15 },
  pulseSpeed: { min: 0.2, max: 5.0 },
  pitchDegrees: { min: 5, max: 85 },
  radiusScale: { min: 0.6, max: 5.0 },
  minRadiusMeters: { min: 0.3, max: 20 },
  maxRadiusMeters: { min: 0, max: 100 },
  durationMs: { min: 0, max: 3000 },
} as const;

export const DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS: Readonly<SlotHighlightStyleSettings> =
  Object.freeze({
    occlusionMode: 'occluded',
    occludedOpacity: 0.25,
    edgeColor: '#00e5ff',
    edgeOpacity: 0.95,
    edgeThicknessMeters: 0.008,
    fillColor: '#00b8ff',
    fillOpacity: 0.12,
    sizeScale: 1.015,
    glowEnabled: true,
    glowColor: '#00e5ff',
    glowIntensity: 0.85,
    glowSpreadMeters: 0.024,
    pulseEnabled: false,
    pulseSpeed: 1.2,
  });

export const DEFAULT_SLOT_FOCUS_SETTINGS: Readonly<SlotFocusSettings> = Object.freeze({
  angleMode: 'front-normal',
  pitchDegrees: 22,
  radiusScale: 1.35,
  minRadiusMeters: 1.2,
  maxRadiusMeters: 6.0,
  durationMs: 600,
  applyToExternalSearch: true,
});

export const DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS: Readonly<SceneSlotInteractionSettings> =
  Object.freeze({
    version: 1,
    preset: 'tech-cyan',
    highlight: DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS,
    focus: DEFAULT_SLOT_FOCUS_SETTINGS,
  });

function freezePreset(
  id: SlotInteractionBuiltInPresetId,
  label: string,
  description: string,
  highlight: SlotHighlightStyleSettings,
  focus: SlotFocusSettings,
): Readonly<SlotInteractionPreset> {
  return Object.freeze({
    id,
    label,
    description,
    settings: Object.freeze({
      version: 1 as const,
      preset: id,
      highlight: Object.freeze({ ...highlight }),
      focus: Object.freeze({ ...focus }),
    }),
  });
}

export const SLOT_INTERACTION_PRESETS: Readonly<
  Record<SlotInteractionBuiltInPresetId, Readonly<SlotInteractionPreset>>
> = Object.freeze({
  'tech-cyan': freezePreset(
    'tech-cyan',
    '科技青蓝（默认）',
    '真实遮挡、细青蓝线框、柔和外光晕与正面智能聚焦',
    { ...DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS },
    { ...DEFAULT_SLOT_FOCUS_SETTINGS },
  ),
  'amber-alert': freezePreset(
    'amber-alert',
    '琥珀警示',
    '高辨识度琥珀边线与脉冲光晕，适合异常/重点货位',
    {
      ...DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS,
      occlusionMode: 'occluded',
      edgeColor: '#ffaa00',
      edgeOpacity: 0.95,
      edgeThicknessMeters: 0.009,
      fillColor: '#ff7a00',
      fillOpacity: 0.14,
      sizeScale: 1.015,
      glowEnabled: true,
      glowColor: '#ff9500',
      glowIntensity: 0.95,
      glowSpreadMeters: 0.026,
      pulseEnabled: true,
      pulseSpeed: 1.2,
    },
    { ...DEFAULT_SLOT_FOCUS_SETTINGS },
  ),
  emerald: freezePreset(
    'emerald',
    '翡翠透视',
    'X-Ray 半透明遮挡透视与翡翠光晕，深层货位也清晰可见',
    {
      ...DEFAULT_SLOT_HIGHLIGHT_STYLE_SETTINGS,
      occlusionMode: 'xray',
      occludedOpacity: 0.28,
      edgeColor: '#10e898',
      edgeOpacity: 0.95,
      edgeThicknessMeters: 0.008,
      fillColor: '#00c47a',
      fillOpacity: 0.12,
      sizeScale: 1.015,
      glowEnabled: true,
      glowColor: '#22f5a6',
      glowIntensity: 0.8,
      glowSpreadMeters: 0.024,
      pulseEnabled: false,
      pulseSpeed: 1.2,
    },
    { ...DEFAULT_SLOT_FOCUS_SETTINGS },
  ),
  legacy: freezePreset(
    'legacy',
    '经典兼容（原版）',
    '还原旧版穿透最上层、30mm 橙色粗线框、无光晕与原聚焦方式',
    {
      occlusionMode: 'always-on-top',
      occludedOpacity: 0.25,
      edgeColor: '#f0a500',
      edgeOpacity: 1.0,
      edgeThicknessMeters: 0.03,
      fillColor: '#f0a500',
      fillOpacity: 0.22,
      sizeScale: 1.04,
      glowEnabled: false,
      glowColor: '#f0a500',
      glowIntensity: 0.85,
      glowSpreadMeters: 0.024,
      pulseEnabled: false,
      pulseSpeed: 1.2,
    },
    {
      angleMode: 'preserve',
      pitchDegrees: 22,
      radiusScale: 1.4,
      minRadiusMeters: 2.5,
      maxRadiusMeters: 0,
      durationMs: 600,
      applyToExternalSearch: false,
    },
  ),
});

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function sanitizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function sanitizeOcclusionMode(
  value: unknown,
  fallback: SlotHighlightOcclusionMode,
): SlotHighlightOcclusionMode {
  return typeof value === 'string'
    && (SLOT_HIGHLIGHT_OCCLUSION_MODES as readonly string[]).includes(value)
    ? (value as SlotHighlightOcclusionMode)
    : fallback;
}

function sanitizeFocusAngleMode(
  value: unknown,
  fallback: SlotFocusAngleMode,
): SlotFocusAngleMode {
  return typeof value === 'string'
    && (SLOT_FOCUS_ANGLE_MODES as readonly string[]).includes(value)
    ? (value as SlotFocusAngleMode)
    : fallback;
}

function sanitizePresetId(value: unknown): SlotInteractionPresetId | null {
  return typeof value === 'string'
    && (SLOT_INTERACTION_PRESET_IDS as readonly string[]).includes(value)
    ? (value as SlotInteractionPresetId)
    : null;
}

/** 深拷贝场景虚拟货格交互配置；输入为 undefined 时原样返回 undefined。 */
export function cloneSceneSlotInteractionSettings(
  settings?: SceneSlotInteractionSettings,
): SceneSlotInteractionSettings | undefined {
  if (!settings) return undefined;
  return {
    version: 1,
    preset: settings.preset,
    highlight: { ...settings.highlight },
    focus: { ...settings.focus },
  };
}

/** 按预设标识生成一份独立的完整配置副本。 */
export function applySlotInteractionPreset(
  presetId: SlotInteractionBuiltInPresetId,
): SceneSlotInteractionSettings {
  const preset = SLOT_INTERACTION_PRESETS[presetId] ?? SLOT_INTERACTION_PRESETS['tech-cyan'];
  return cloneSceneSlotInteractionSettings(preset.settings)!;
}

/**
 * 归一化并校验场景级虚拟货格高亮与聚焦配置。
 * 缺省或无效输入返回 undefined，避免加载旧场景时补写该字段导致无意义的脏变更。
 */
export function normalizeSceneSlotInteractionSettings(
  raw: unknown,
): SceneSlotInteractionSettings | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (!isPlainRecord(raw)) return undefined;
  if (raw.version !== undefined && raw.version !== 1) return undefined;

  const presetId = sanitizePresetId(raw.preset);
  const rawHighlight = isPlainRecord(raw.highlight) ? raw.highlight : null;
  const rawFocus = isPlainRecord(raw.focus) ? raw.focus : null;
  if (raw.version !== 1 && presetId === null && rawHighlight === null && rawFocus === null) {
    return undefined;
  }

  const base =
    presetId && presetId !== 'custom'
      ? SLOT_INTERACTION_PRESETS[presetId].settings
      : DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS;
  const baseHighlight = base.highlight;
  const baseFocus = base.focus;
  const h = rawHighlight ?? {};
  const f = rawFocus ?? {};

  const highlight: SlotHighlightStyleSettings = {
    occlusionMode: sanitizeOcclusionMode(h.occlusionMode, baseHighlight.occlusionMode),
    occludedOpacity: clampFinite(
      h.occludedOpacity,
      SLOT_INTERACTION_RANGES.occludedOpacity.min,
      SLOT_INTERACTION_RANGES.occludedOpacity.max,
      baseHighlight.occludedOpacity,
    ),
    edgeColor: sanitizeHexColor(h.edgeColor, baseHighlight.edgeColor),
    edgeOpacity: clampFinite(
      h.edgeOpacity,
      SLOT_INTERACTION_RANGES.edgeOpacity.min,
      SLOT_INTERACTION_RANGES.edgeOpacity.max,
      baseHighlight.edgeOpacity,
    ),
    edgeThicknessMeters: clampFinite(
      h.edgeThicknessMeters,
      SLOT_INTERACTION_RANGES.edgeThicknessMeters.min,
      SLOT_INTERACTION_RANGES.edgeThicknessMeters.max,
      baseHighlight.edgeThicknessMeters,
    ),
    fillColor: sanitizeHexColor(h.fillColor, baseHighlight.fillColor),
    fillOpacity: clampFinite(
      h.fillOpacity,
      SLOT_INTERACTION_RANGES.fillOpacity.min,
      SLOT_INTERACTION_RANGES.fillOpacity.max,
      baseHighlight.fillOpacity,
    ),
    sizeScale: clampFinite(
      h.sizeScale,
      SLOT_INTERACTION_RANGES.sizeScale.min,
      SLOT_INTERACTION_RANGES.sizeScale.max,
      baseHighlight.sizeScale,
    ),
    glowEnabled: typeof h.glowEnabled === 'boolean' ? h.glowEnabled : baseHighlight.glowEnabled,
    glowColor: sanitizeHexColor(h.glowColor, baseHighlight.glowColor),
    glowIntensity: clampFinite(
      h.glowIntensity,
      SLOT_INTERACTION_RANGES.glowIntensity.min,
      SLOT_INTERACTION_RANGES.glowIntensity.max,
      baseHighlight.glowIntensity,
    ),
    glowSpreadMeters: clampFinite(
      h.glowSpreadMeters,
      SLOT_INTERACTION_RANGES.glowSpreadMeters.min,
      SLOT_INTERACTION_RANGES.glowSpreadMeters.max,
      baseHighlight.glowSpreadMeters,
    ),
    pulseEnabled: typeof h.pulseEnabled === 'boolean' ? h.pulseEnabled : baseHighlight.pulseEnabled,
    pulseSpeed: clampFinite(
      h.pulseSpeed,
      SLOT_INTERACTION_RANGES.pulseSpeed.min,
      SLOT_INTERACTION_RANGES.pulseSpeed.max,
      baseHighlight.pulseSpeed,
    ),
  };

  const minRadiusMeters = clampFinite(
    f.minRadiusMeters,
    SLOT_INTERACTION_RANGES.minRadiusMeters.min,
    SLOT_INTERACTION_RANGES.minRadiusMeters.max,
    baseFocus.minRadiusMeters,
  );
  const rawMaxRadiusMeters = clampFinite(
    f.maxRadiusMeters,
    SLOT_INTERACTION_RANGES.maxRadiusMeters.min,
    SLOT_INTERACTION_RANGES.maxRadiusMeters.max,
    baseFocus.maxRadiusMeters,
  );
  const maxRadiusMeters =
    rawMaxRadiusMeters === 0 ? 0 : Math.max(minRadiusMeters, rawMaxRadiusMeters);

  const focus: SlotFocusSettings = {
    angleMode: sanitizeFocusAngleMode(f.angleMode, baseFocus.angleMode),
    pitchDegrees: clampFinite(
      f.pitchDegrees,
      SLOT_INTERACTION_RANGES.pitchDegrees.min,
      SLOT_INTERACTION_RANGES.pitchDegrees.max,
      baseFocus.pitchDegrees,
    ),
    radiusScale: clampFinite(
      f.radiusScale,
      SLOT_INTERACTION_RANGES.radiusScale.min,
      SLOT_INTERACTION_RANGES.radiusScale.max,
      baseFocus.radiusScale,
    ),
    minRadiusMeters,
    maxRadiusMeters,
    durationMs: Math.round(
      clampFinite(
        f.durationMs,
        SLOT_INTERACTION_RANGES.durationMs.min,
        SLOT_INTERACTION_RANGES.durationMs.max,
        baseFocus.durationMs,
      ),
    ),
    applyToExternalSearch:
      typeof f.applyToExternalSearch === 'boolean'
        ? f.applyToExternalSearch
        : baseFocus.applyToExternalSearch,
  };

  return {
    version: 1,
    preset: presetId ?? 'custom',
    highlight,
    focus,
  };
}

/** 解析运行时生效的完整虚拟货格配置；旧场景未配置时自动应用新版默认体验且返回独立副本。 */
export function resolveSceneSlotInteractionSettings(
  settings?: SceneSlotInteractionSettings,
): SceneSlotInteractionSettings {
  return (
    normalizeSceneSlotInteractionSettings(settings)
    ?? cloneSceneSlotInteractionSettings(DEFAULT_SCENE_SLOT_INTERACTION_SETTINGS)!
  );
}
