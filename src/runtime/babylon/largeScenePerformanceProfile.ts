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
};

export const LARGE_SCENE_PERFORMANCE_PRESETS: Readonly<
  Record<LargeScenePerformanceProfileId, LargeScenePerformancePreset>
> = Object.freeze({
  fidelity: Object.freeze({
    id: 'fidelity',
    label: '高保真（默认）',
    description: '保持原透明画布、最大 2x DPR，不启用动态降分辨率与静态环境八叉树。',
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
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: '平衡',
    description: '启用不透明画布、45 FPS 智能保帧、阴影隔帧刷新、SSAO/SSR 预算收敛、静态环境八叉树、BVH 拾取与分簇光照。',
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
  }),
  performance: Object.freeze({
    id: 'performance',
    label: '流畅（核显推荐）',
    description: '启用不透明画布、60 FPS 智能保帧、阴影 1/3 分频、SSAO 降载/SSR 暂停、1x DPR、八叉树、遮挡剔除与混合拾取。',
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
  }),
});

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
