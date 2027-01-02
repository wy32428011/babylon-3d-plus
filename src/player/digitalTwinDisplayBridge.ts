import { resolvePixelBudgetScalingLevel } from '../runtime/babylon/largeScenePerformanceProfile.ts';

export const DIGITAL_TWIN_DISPLAY_CHANNEL = 'zending.digital-twin.display' as const;
export const DIGITAL_TWIN_DISPLAY_VERSION = 1 as const;
export const MAX_DIGITAL_TWIN_RENDER_PIXEL_RATIO = 2;
export const MIN_DIGITAL_TWIN_RENDER_PIXEL_RATIO = 0.25;

export type DigitalTwinHostRenderPixelRatioState = {
  channel: typeof DIGITAL_TWIN_DISPLAY_CHANNEL;
  version: typeof DIGITAL_TWIN_DISPLAY_VERSION;
  type: 'host.renderPixelRatioChanged';
  payload: { renderPixelRatio: number };
};

type DigitalTwinViewerRenderSizeTarget = {
  engine: {
    getHardwareScalingLevel: () => number;
    setHardwareScalingLevel: (value: number) => void;
  };
  resize: () => void;
  /** 共享视口协调基础DPR与临时画质策略；旧目标继续使用原engine路径。 */
  setBaseHardwareScalingLevel?: (value: number) => void;
};

type DigitalTwinViewerRenderResolution = {
  devicePixelRatio?: number;
  hostRenderPixelRatio?: number;
  cssWidth?: number;
  cssHeight?: number;
  maxRenderPixelRatio?: number;
  maxBackbufferPixels?: number;
};

const HARDWARE_SCALING_LEVEL_EPSILON = 0.001;

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const actualKeys = Object.keys(value);
  return actualKeys.length === keys.length && actualKeys.every((key) => keys.includes(key));
};

const normalizeRenderPixelRatio = (value: unknown): number | null => {
  const ratio = Number(value);
  if (!Number.isFinite(ratio)
    || ratio < MIN_DIGITAL_TWIN_RENDER_PIXEL_RATIO
    || ratio > MAX_DIGITAL_TWIN_RENDER_PIXEL_RATIO) return null;
  return ratio;
};

/** 只接受父窗口发送的有界渲染像素比，来源窗口由调用方校验。 */
export function parseDigitalTwinHostRenderPixelRatioState(
  value: unknown,
): { renderPixelRatio: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  if (!hasExactKeys(message, ['channel', 'version', 'type', 'payload'])
    || message.channel !== DIGITAL_TWIN_DISPLAY_CHANNEL
    || message.version !== DIGITAL_TWIN_DISPLAY_VERSION
    || message.type !== 'host.renderPixelRatioChanged'
    || !message.payload
    || typeof message.payload !== 'object'
    || Array.isArray(message.payload)) return null;
  const payload = message.payload as Record<string, unknown>;
  if (!hasExactKeys(payload, ['renderPixelRatio'])) return null;
  const renderPixelRatio = normalizeRenderPixelRatio(payload.renderPixelRatio);
  return renderPixelRatio === null ? null : { renderPixelRatio };
}

/** Babylon hardware scaling level 是目标渲染像素比的倒数，支持可选 4K 像素预算封顶。 */
export function getDigitalTwinViewerHardwareScalingLevel(
  resolution: DigitalTwinViewerRenderResolution,
): number {
  const hostRenderPixelRatio = normalizeRenderPixelRatio(resolution.hostRenderPixelRatio);
  const maxDpr = typeof resolution.maxRenderPixelRatio === 'number'
    && Number.isFinite(resolution.maxRenderPixelRatio)
    && resolution.maxRenderPixelRatio >= 1
    ? Math.min(resolution.maxRenderPixelRatio, MAX_DIGITAL_TWIN_RENDER_PIXEL_RATIO)
    : MAX_DIGITAL_TWIN_RENDER_PIXEL_RATIO;
  const devicePixelRatio = Number(resolution.devicePixelRatio);
  const effectiveRatio = hostRenderPixelRatio ?? (
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? Math.min(Math.max(devicePixelRatio, MIN_DIGITAL_TWIN_RENDER_PIXEL_RATIO), maxDpr)
      : 1
  );
  const clampedRatio = Math.min(effectiveRatio, maxDpr);
  const maxPixels = typeof resolution.maxBackbufferPixels === 'number'
    && Number.isFinite(resolution.maxBackbufferPixels)
    && resolution.maxBackbufferPixels > 0
    ? resolution.maxBackbufferPixels
    : 0;
  if (
    maxPixels > 0
    && typeof resolution.cssWidth === 'number'
    && typeof resolution.cssHeight === 'number'
    && Number.isFinite(resolution.cssWidth)
    && Number.isFinite(resolution.cssHeight)
    && resolution.cssWidth > 0
    && resolution.cssHeight > 0
  ) {
    if (clampedRatio < 1) {
      const rawPixels = Math.max(1, resolution.cssWidth * clampedRatio) * Math.max(1, resolution.cssHeight * clampedRatio);
      const budgetScale = rawPixels > maxPixels ? Math.sqrt(rawPixels / maxPixels) : 1;
      return budgetScale / clampedRatio;
    }
    return resolvePixelBudgetScalingLevel(
      resolution.cssWidth,
      resolution.cssHeight,
      clampedRatio,
      { maxRenderPixelRatio: maxDpr, maxBackbufferPixels: maxPixels },
    );
  }
  return 1 / clampedRatio;
}

/** 同步发布 Viewer 的 WebGL 缓冲尺寸；独立打开和嵌入大屏共用该入口。 */
export function syncDigitalTwinViewerRenderSize(
  target: DigitalTwinViewerRenderSizeTarget,
  resolution: DigitalTwinViewerRenderResolution,
): void {
  const hardwareScalingLevel = getDigitalTwinViewerHardwareScalingLevel(resolution);
  if (target.setBaseHardwareScalingLevel) target.setBaseHardwareScalingLevel(hardwareScalingLevel);
  else if (Math.abs(target.engine.getHardwareScalingLevel() - hardwareScalingLevel) > HARDWARE_SCALING_LEVEL_EPSILON) {
    target.engine.setHardwareScalingLevel(hardwareScalingLevel);
  }
  target.resize();
}
