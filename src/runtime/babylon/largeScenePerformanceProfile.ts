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
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: '平衡',
    description: '启用不透明画布、运动降分辨率（1.5x）、最大 1.5x DPR、静态环境八叉树与视锥优先加载。',
    opaqueCanvas: true,
    adaptiveResolution: true,
    adaptiveMotionScale: 1.5,
    maxRenderPixelRatio: 1.5,
    enableEnvironmentOctree: true,
    enableOcclusionCulling: false,
    enableViewportPriorityLoading: true,
  }),
  performance: Object.freeze({
    id: 'performance',
    label: '流畅（核显推荐）',
    description: '启用不透明画布、运动降分辨率（1.75x）、最大 1x DPR、静态环境八叉树、硬件遮挡剔除与视锥优先加载。',
    opaqueCanvas: true,
    adaptiveResolution: true,
    adaptiveMotionScale: 1.75,
    maxRenderPixelRatio: 1,
    enableEnvironmentOctree: true,
    enableOcclusionCulling: true,
    enableViewportPriorityLoading: true,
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
