import type { GpuCapabilityProfile } from './gpuCapabilityProfile';

export type LargeScenePerformanceProfileId = 'fidelity' | 'balanced' | 'performance';

export type LargeScenePerformancePreset = {
  readonly id: LargeScenePerformanceProfileId;
  readonly label: string;
  readonly description: string;
  readonly opaqueCanvas: boolean;
  readonly adaptiveResolution: boolean;
  readonly adaptiveMotionScale: number;
  readonly maxRenderPixelRatio: number;
  readonly enableEnvironmentOctree: boolean;
  readonly enableOcclusionCulling: boolean;
  readonly enableViewportPriorityLoading: boolean;
  /** 原生动态阴影刷新分频（1=逐帧，2=隔帧，3=每3帧）。 */
  readonly dynamicShadowRefreshInterval: number;
  /** 是否启用高模静态网格 BVH 拾取加速。 */
  readonly enableMeshBvhPicking: boolean;
  /** 是否启用混合 GPU 拾取加速。 */
  readonly enableHybridGpuPicking: boolean;
  /** 是否启用多灯分簇光照优化（>=8 局部灯自动接管）。 */
  readonly enableClusteredLighting: boolean;
  /** 材质表面贴图目标各向异性过滤上限。 */
  readonly maxAnisotropyLevel: number;
  /** 闭环 FPS 目标调速器目标帧率（null 表示高保真档默认关闭）。 */
  readonly fpsGovernorTargetFps: number | null;
  /** 闭环 FPS 调速器允许相对基线缩放的最大倍率。 */
  readonly fpsGovernorMaxScale: number;
  /** 泛光离屏管线缩放比例。 */
  readonly bloomScale: number;
  /** 主画布物理像素上限（防止 4K+DPR 隐形超采到 5K/8K；0 表示不封顶）。 */
  readonly maxBackbufferPixels: number;
  /** SSAO2 / SSR 离屏后处理最大物理高度封顶（像素，避免 4K 后处理像素爆炸）。 */
  readonly postProcessMaxHeight: number;
  /** 是否在场景就绪后启用纯静态设备 DTX 零拆批合批。 */
  readonly enableStaticDeviceDtxBatch: boolean;
  /** 是否在大场景下按需启用 2D 空间网格与 PVS 可见性加速。 */
  readonly enableSpatialGridPvs: boolean;
};

export const LARGE_SCENE_PERFORMANCE_PRESETS: Readonly<
  Record<LargeScenePerformanceProfileId, LargeScenePerformancePreset>
> = Object.freeze({
  fidelity: Object.freeze({
    id: 'fidelity',
    label: '高保真（原画质）',
    description: '保持原透明画布、最大 2x DPR（4K 像素封顶防 8K 超采），不启用动态降分辨率与静态环境八叉树。',
    opaqueCanvas: false,
    adaptiveResolution: false,
    adaptiveMotionScale: 1.5,
    maxRenderPixelRatio: 2,
    enableEnvironmentOctree: false,
    enableOcclusionCulling: false,
    enableViewportPriorityLoading: false,
    dynamicShadowRefreshInterval: 1,
    enableMeshBvhPicking: false,
    enableHybridGpuPicking: false,
    enableClusteredLighting: false,
    maxAnisotropyLevel: 16,
    fpsGovernorTargetFps: null,
    fpsGovernorMaxScale: 1,
    bloomScale: 0.5,
    maxBackbufferPixels: 3840 * 2160,
    postProcessMaxHeight: 1080,
    enableStaticDeviceDtxBatch: false,
    enableSpatialGridPvs: false,
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: '平衡（4K 推荐）',
    description: '启用 4K 像素预算封顶（1440p 等效）、不透明画布、智能保帧、SSAO/SSR 高度封顶、静态设备 DTX 合批与空间网格加速。',
    opaqueCanvas: true,
    adaptiveResolution: true,
    adaptiveMotionScale: 1.5,
    maxRenderPixelRatio: 1.5,
    enableEnvironmentOctree: true,
    enableOcclusionCulling: false,
    enableViewportPriorityLoading: true,
    dynamicShadowRefreshInterval: 2,
    enableMeshBvhPicking: true,
    enableHybridGpuPicking: false,
    enableClusteredLighting: true,
    maxAnisotropyLevel: 8,
    fpsGovernorTargetFps: 45,
    fpsGovernorMaxScale: 1.5,
    bloomScale: 0.35,
    maxBackbufferPixels: 2560 * 1440,
    postProcessMaxHeight: 900,
    enableStaticDeviceDtxBatch: true,
    enableSpatialGridPvs: true,
  }),
  performance: Object.freeze({
    id: 'performance',
    label: '流畅（核显推荐）',
    description: '启用 4K 像素预算封顶（1080p 等效）、不透明画布、智能保帧、阴影 1/3 分频、SSAO 降载/SSR 暂停、静态设备 DTX 合批与空间网格加速。',
    opaqueCanvas: true,
    adaptiveResolution: true,
    adaptiveMotionScale: 1.75,
    maxRenderPixelRatio: 1,
    enableEnvironmentOctree: true,
    enableOcclusionCulling: true,
    enableViewportPriorityLoading: true,
    dynamicShadowRefreshInterval: 3,
    enableMeshBvhPicking: true,
    enableHybridGpuPicking: true,
    enableClusteredLighting: true,
    maxAnisotropyLevel: 4,
    fpsGovernorTargetFps: 60,
    fpsGovernorMaxScale: 1.85,
    bloomScale: 0.25,
    maxBackbufferPixels: 1920 * 1080,
    postProcessMaxHeight: 720,
    enableStaticDeviceDtxBatch: true,
    enableSpatialGridPvs: true,
  }),
});

/** T0 低功耗核显（如 Intel UHD 630）在默认平衡档下自动收紧的 4K 稳帧预算（瞄准 25–30+ FPS）。 */
const LOW_POWER_GPU_BALANCED_PRESET: LargeScenePerformancePreset = Object.freeze({
  ...LARGE_SCENE_PERFORMANCE_PRESETS.balanced,
  maxBackbufferPixels: 1920 * 1080,
  maxRenderPixelRatio: 1,
  fpsGovernorTargetFps: 30,
  fpsGovernorMaxScale: 1.85,
  enableOcclusionCulling: true,
  dynamicShadowRefreshInterval: 3,
  postProcessMaxHeight: 720,
});

const KNOWN_DISCRETE_GPU_RENDERER_PATTERN =
  /nvidia.*(?:geforce|quadro|rtx|gtx|tesla|titan)|(?:amd|ati).*radeon.*(?:\brx\b|\bpro\b|\br9\b|\br7\b|\bvega\s*(?:56|64)\b)|intel.*arc(?:\(tm\))?\s*(?:pro\s*)?[ab]\d{2,3}/i;
const KNOWN_INTEGRATED_LOW_POWER_GPU_RENDERER_PATTERN =
  /intel\b.*(?:uhd|hd\s*graphics|iris|graphics\b|gma\b)|(?:amd|ati)\b.*radeon(?:\(tm\))?\s*(?:graphics\b|vega\s*[3-9]\b|vega\s*1[01]\b|[678]\d{2}m\b)/i;

/** 判断输入是否为受支持的大场景性能档位 ID。 */
export function isLargeScenePerformanceProfileId(
  value: unknown,
): value is LargeScenePerformanceProfileId {
  return value === 'fidelity' || value === 'balanced' || value === 'performance';
}

/** 获取对应档位的只读预设配置，缺省或非法输入回退到 fidelity。 */
export function resolveLargeScenePerformancePreset(
  id?: LargeScenePerformanceProfileId | null,
): LargeScenePerformancePreset {
  if (id && isLargeScenePerformanceProfileId(id)) return LARGE_SCENE_PERFORMANCE_PRESETS[id];
  return LARGE_SCENE_PERFORMANCE_PRESETS.fidelity;
}

/**
 * 结合 GPU 低功耗分级与 URL 显式覆盖解析最终生效的 4K 性能预设：
 * - 当默认档位为 `balanced`（未通过 URL `?perfProfile=...` 显式覆写）且检测到 T0 低功耗核显（如 Intel UHD 630）时，
 *   自动收紧像素预算至 1080p、1x DPR、30 FPS 目标保帧、1.85x 缩放上限、遮挡剔除、1/3 阴影分频与 720p 后处理高度封顶；
 * - 独立显卡（T1/T2）、显式 URL 覆写、`fidelity` 或 `performance` 档均 100% 保持原预设不变。
 */
export function resolveEffectivePerformancePresetForGpu(
  profileId: LargeScenePerformanceProfileId,
  lowPowerGpu: boolean,
  explicitUrlOverride: boolean | LargeScenePerformanceProfileId | null = false,
): LargeScenePerformancePreset {
  const base = resolveLargeScenePerformancePreset(profileId);
  if (base.id === 'balanced' && lowPowerGpu && !explicitUrlOverride) {
    return LOW_POWER_GPU_BALANCED_PRESET;
  }
  return base;
}

/** 判断 WebGL renderer 字符串是否明确为核显/低功耗集成显卡（排除独显及未知设备）。 */
export function isKnownLowPowerGpuRenderer(renderer: string | null | undefined): boolean {
  if (typeof renderer !== 'string') return false;
  const trimmed = renderer.trim();
  if (!trimmed) return false;
  if (KNOWN_DISCRETE_GPU_RENDERER_PATTERN.test(trimmed)) return false;
  return KNOWN_INTEGRATED_LOW_POWER_GPU_RENDERER_PATTERN.test(trimmed);
}

/**
 * 启动期综合判定是否为低功耗核显：
 * - 若已有已测量的 GPU 能力画像（status === 'measured'），严格以画像分级为准（T0 为 true）；
 * - 否则在首帧尚未完成离屏探针前，回退识别明确核显型号（如 Intel UHD 630），独显或未知设备保守返回 false。
 */
export function resolveLowPowerGpuForStartup(
  profile: Pick<GpuCapabilityProfile, 'status' | 'tier'> | null | undefined,
  glRenderer?: string | null,
): boolean {
  if (profile?.status === 'measured') {
    return profile.tier === 'T0';
  }
  return isKnownLowPowerGpuRenderer(glRenderer);
}

/** 从 URL 查询参数读取 ?perfProfile=fidelity|balanced|performance。 */
export function readRequestedPerformanceProfile(
  search = globalThis.location?.search ?? '',
): LargeScenePerformanceProfileId | null {
  const value = new URLSearchParams(search).get('perfProfile');
  return isLargeScenePerformanceProfileId(value) ? value : null;
}

/** 根据已测量的 GPU 能力档位给出推荐：T0 核显推荐流畅档，其余不主动弹窗建议。 */
export function recommendPerformanceProfileForGpu(
  profile: Pick<GpuCapabilityProfile, 'status' | 'tier'> | null | undefined,
): LargeScenePerformanceProfileId | null {
  if (profile?.status === 'measured' && profile.tier === 'T0') return 'performance';
  return null;
}

/**
 * 结合画布 CSS 尺寸、devicePixelRatio 与性能档位像素预算计算基础 hardwareScalingLevel（像素比倒数）：
 * - 1080p / 2K 屏未超预算时与原有 DPR 逻辑严格一致（1 / clampedDpr）；
 * - 4K / 5K 屏及高系统缩放下按 maxBackbufferPixels 自动封顶，杜绝隐形 5K/8K 渲染爆显存与核显腰斩；
 * - cssWidth / cssHeight 无效或 <=0 时保守退化为 1 / clampedDpr。
 */
export function resolvePixelBudgetScalingLevel(
  cssWidth: number | undefined,
  cssHeight: number | undefined,
  devicePixelRatio: number | undefined,
  preset: Pick<LargeScenePerformancePreset, 'maxRenderPixelRatio'> & { maxBackbufferPixels?: number },
): number {
  const safeMaxDpr = Number.isFinite(preset.maxRenderPixelRatio) && preset.maxRenderPixelRatio >= 1
    ? preset.maxRenderPixelRatio
    : 2;
  const clampedDpr = typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? Math.min(Math.max(devicePixelRatio, 1), safeMaxDpr)
    : 1;
  const maxPixels = typeof preset.maxBackbufferPixels === 'number'
    && Number.isFinite(preset.maxBackbufferPixels)
    && preset.maxBackbufferPixels > 0
    ? preset.maxBackbufferPixels
    : 0;
  if (
    maxPixels <= 0
    || typeof cssWidth !== 'number'
    || typeof cssHeight !== 'number'
    || !Number.isFinite(cssWidth)
    || !Number.isFinite(cssHeight)
    || cssWidth <= 0
    || cssHeight <= 0
  ) {
    return 1 / clampedDpr;
  }
  const rawPixels = Math.max(1, cssWidth * clampedDpr) * Math.max(1, cssHeight * clampedDpr);
  const budgetScale = rawPixels > maxPixels ? Math.sqrt(rawPixels / maxPixels) : 1;
  return budgetScale / clampedDpr;
}

export type EffectiveBackbufferSummary = {
  readonly width: number;
  readonly height: number;
  readonly pixelCount: number;
  readonly cappedByBudget: boolean;
  readonly label: string;
};

/** 供性能 HUD 格式化当前实际物理绘图缓冲尺寸及是否处于 4K 像素预算封顶状态。 */
export function describeEffectiveBackbuffer(
  renderWidth: number,
  renderHeight: number,
  cssWidth: number | undefined,
  cssHeight: number | undefined,
  devicePixelRatio: number | undefined,
  preset: Pick<LargeScenePerformancePreset, 'maxRenderPixelRatio' | 'maxBackbufferPixels'>,
): EffectiveBackbufferSummary {
  const width = Number.isFinite(renderWidth) && renderWidth > 0 ? Math.round(renderWidth) : 0;
  const height = Number.isFinite(renderHeight) && renderHeight > 0 ? Math.round(renderHeight) : 0;
  const pixelCount = width * height;
  const safeDpr = typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
    ? Math.min(Math.max(devicePixelRatio, 1), preset.maxRenderPixelRatio)
    : 1;
  const rawPixels = typeof cssWidth === 'number' && typeof cssHeight === 'number' && cssWidth > 0 && cssHeight > 0
    ? cssWidth * safeDpr * cssHeight * safeDpr
    : pixelCount;
  const cappedByBudget = preset.maxBackbufferPixels > 0 && rawPixels > preset.maxBackbufferPixels * 1.02;
  const label = width > 0 && height > 0
    ? `${width}×${height}${cappedByBudget ? ' (4K预算封顶)' : ''}`
    : 'N/A';
  return Object.freeze({ width, height, pixelCount, cappedByBudget, label });
}

/** 从 URL 查询参数读取 ?staticDtxBatch=1|0 显式覆写（缺省返回 null 跟随性能档位）。 */
export function readRequestedStaticDtxBatch(
  search = globalThis.location?.search ?? '',
): boolean | null {
  const value = new URLSearchParams(search).get('staticDtxBatch');
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return null;
}
