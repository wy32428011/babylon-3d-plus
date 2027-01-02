import { refreshSceneLightingMaterialDrawCaches } from './refreshDetachedInstanceSourceMaterials.ts';
import { SceneSsaoRuntime } from './SceneSsaoRuntime.ts';
import { ColorCurves } from '@babylonjs/core/Materials/colorCurves.js';
import { ImageProcessingConfiguration } from '@babylonjs/core/Materials/imageProcessingConfiguration.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { FxaaPostProcess } from '@babylonjs/core/PostProcesses/fxaaPostProcess.js';
import { DefaultRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline.js';
import type { AbstractEngine, Camera, Observer, Scene } from '@babylonjs/core';
import type { SceneAppearanceConfig, SceneSsrMode } from '../../../electron/shared/sceneLightingConfig.ts';
import type { LargeScenePerformanceProfileId } from './largeScenePerformanceProfile.ts';

export type SceneSsrCollaborator = {
  sync(mode: SceneSsrMode): boolean;
  reattachAfterUpstream?(): boolean;
  getState(): { readonly active: boolean; readonly requested: boolean; readonly mode: SceneSsrMode; readonly reason: string };
  dispose(): void;
};

const DEFAULT_BLOOM_THRESHOLD = 0.95;

/** 将配置中的色调映射枚举安全映射为 Babylon 原生常量，兼容仅含 ACES 模拟常量的轻量单测环境。 */
export function resolveBabylonToneMappingType(type: SceneAppearanceConfig['toneMappingType']): number {
  const cfg = ImageProcessingConfiguration as unknown as Record<string, number | undefined>;
  if (type === 'pbr-neutral') return cfg.TONEMAPPING_KHR_PBR_NEUTRAL ?? 2;
  if (type === 'standard') return cfg.TONEMAPPING_STANDARD ?? 0;
  return cfg.TONEMAPPING_ACES ?? 1;
}

/** 按大场景性能档位选择 Bloom 离屏缩放比例；默认 fidelity 沿用 Babylon 0.5 标准分辨率。 */
export function resolveBloomScaleForTier(tier: LargeScenePerformanceProfileId): number {
  if (tier === 'performance') return 0.25;
  if (tier === 'balanced') return 0.35;
  return 0.5;
}

/** 只请求硬件可支持的档位；未知能力保持原1采样，不能把配置值冒充已分配的物理RTT。 */
export function resolveBloomMsaaSamples(enabled: boolean, supportMSAA: boolean, maxSamples: number): 1 | 2 | 4 {
  if (!enabled || !supportMSAA || !Number.isFinite(maxSamples)) return 1;
  return maxSamples >= 4 ? 4 : maxSamples >= 2 ? 2 : 1;
}

/**
 * 结合性能档位与核显状态计算 DefaultRenderingPipeline 实际 MSAA 采样数：
 * - 独显 fidelity 档允许最高 4x MSAA 消除 4K 细密货架/钢构闪烁；
 * - 独显 balanced 档封顶 2x MSAA 兼顾抗锯齿与 4K 帧率；
 * - 核显（T0）或 performance 档自动收敛至 1x + FXAA 保帧，释放多采样带宽压力。
 */
export function resolveTieredPipelineMsaaSamples(
  enabled: boolean,
  supportMSAA: boolean,
  maxSamples: number,
  performanceTier: LargeScenePerformanceProfileId,
  lowPowerGpu: boolean,
): 1 | 2 | 4 {
  const hardwareTarget = resolveBloomMsaaSamples(enabled, supportMSAA, maxSamples);
  if (hardwareTarget <= 1) return 1;
  if (lowPowerGpu || performanceTier === 'performance') return 1;
  if (performanceTier === 'balanced') return Math.min(hardwareTarget, 2) as 1 | 2;
  return hardwareTarget;
}

/** 外观只调整显示与后处理，不创建光源，也不改写物理照明。 */
export class SceneAppearanceRuntime {
  private pipeline: DefaultRenderingPipeline | null = null;
  private pipelineCamera: Camera | null = null;
  private cameraObserver: Observer<Scene> | null = null;
  private ssaoFxaa: FxaaPostProcess | null = null;
  private ssaoFxaaCamera: Camera | null = null;
  private ssaoFxaaCameraObserver: Observer<Scene> | null = null;
  private baseline: ReturnType<SceneAppearanceRuntime['capture']> | null = null;
  private bloomMsaaOwnedSamples: number | null = null;
  private bloomMsaaContextObserver: Observer<AbstractEngine> | null = null;
  private bloomMsaaRequested = false;
  private bloomMsaaReason: 'inactive' | 'disabled' | 'configured' | 'unsupported-hardware' = 'inactive';
  private performanceTier: LargeScenePerformanceProfileId = 'fidelity';
  private lowPowerGpu = false;
  private ssrRuntime: SceneSsrCollaborator | null = null;
  private readonly ssaoRuntime: SceneSsaoRuntime;
  constructor(private readonly scene: Scene, ssrRuntime: SceneSsrCollaborator | null = null) {
    this.ssrRuntime = ssrRuntime;
    this.ssaoRuntime = new SceneSsaoRuntime(scene, () => this.handleSsaoPipelineRecreated());
  }

  /** 由宿主注入可选 SSR 协作运行时，确保始终保持 SSAO2 -> SSR -> Bloom/Sharpen -> FXAA 顺序。 */
  attachSsrRuntime(ssrRuntime: SceneSsrCollaborator | null): void {
    this.ssrRuntime = ssrRuntime;
  }

  /** 按会话性能档调整 Bloom 缩放比例与 MSAA 上限，不写入场景文件。 */
  setPerformanceTier(tier: LargeScenePerformanceProfileId, lowPowerGpu?: boolean): void {
    const nextLowPower = lowPowerGpu ?? this.lowPowerGpu;
    if (this.performanceTier === tier && this.lowPowerGpu === nextLowPower) return;
    this.performanceTier = tier;
    this.lowPowerGpu = nextLowPower;
    if (this.pipeline && 'bloomScale' in this.pipeline) {
      this.pipeline.bloomScale = resolveBloomScaleForTier(tier);
    }
    if (this.pipeline && this.bloomMsaaRequested) {
      this.syncBloomMsaa(true);
    }
  }

  getPerformanceTier(): LargeScenePerformanceProfileId {
    return this.performanceTier;
  }

  private capture() {
    const image = this.scene.imageProcessingConfiguration;
    return {
      background: this.scene.clearColor.clone(),
      applyByPostProcess: image.applyByPostProcess,
      exposure: image.exposure,
      contrast: image.contrast,
      toneMappingEnabled: image.toneMappingEnabled,
      toneMappingType: image.toneMappingType,
      hasDithering: 'ditheringEnabled' in image,
      ditheringEnabled: image.ditheringEnabled,
      hasVignette: 'vignetteEnabled' in image,
      vignetteEnabled: image.vignetteEnabled,
      vignetteWeight: image.vignetteWeight,
      hasColorCurves: 'colorCurvesEnabled' in image,
      colorCurvesEnabled: image.colorCurvesEnabled,
      colorCurves: image.colorCurves,
      colorCurvesGlobalSaturation: image.colorCurves?.globalSaturation ?? 0,
    };
  }

  sync(appearance: SceneAppearanceConfig): void {
    const previousImage = this.imageSignature();
    this.baseline ??= this.capture();
    const color = Color3.FromHexString(appearance.backgroundColor);
    this.scene.clearColor.set(color.r, color.g, color.b, 1);
    const image = this.scene.imageProcessingConfiguration;
    image.exposure = appearance.exposure; image.contrast = appearance.contrast;
    image.toneMappingEnabled = appearance.toneMappingEnabled;
    image.toneMappingType = resolveBabylonToneMappingType(appearance.toneMappingType);
    const ditheringRequested = appearance.ditheringEnabled === true;
    if (ditheringRequested || this.baseline.hasDithering || 'ditheringEnabled' in image) {
      image.ditheringEnabled = ditheringRequested;
    }
    const vignetteWeight = typeof appearance.vignetteWeight === 'number' && Number.isFinite(appearance.vignetteWeight) && appearance.vignetteWeight > 0
      ? appearance.vignetteWeight : 0;
    if (vignetteWeight > 0 || this.baseline.hasVignette || 'vignetteEnabled' in image) {
      image.vignetteEnabled = vignetteWeight > 0;
      if (vignetteWeight > 0) {
        image.vignetteWeight = vignetteWeight;
      } else if (this.baseline.hasVignette) {
        image.vignetteWeight = this.baseline.vignetteWeight;
      }
    }
    const saturation = typeof appearance.saturation === 'number' && Number.isFinite(appearance.saturation) && Math.abs(appearance.saturation) > 0.001
      ? appearance.saturation : 0;
    if (saturation !== 0) {
      if (typeof ColorCurves === 'function') {
        const curves = image.colorCurves ?? new ColorCurves();
        curves.globalSaturation = saturation;
        image.colorCurves = curves;
        image.colorCurvesEnabled = true;
      }
    } else if (this.baseline.hasColorCurves || 'colorCurvesEnabled' in image) {
      image.colorCurvesEnabled = false;
      if (image.colorCurves) image.colorCurves.globalSaturation = 0;
    }

    const ssaoRecreated = this.ssaoRuntime.sync(appearance.ssaoMode ?? 'off');
    const ssrRecreated = this.ssrRuntime?.sync(appearance.ssrMode ?? 'off') ?? false;
    const ssrReattached = ssaoRecreated && !ssrRecreated
      ? (this.ssrRuntime?.reattachAfterUpstream?.() ?? false)
      : false;
    const upstreamRecreated = ssaoRecreated || ssrRecreated || ssrReattached;
    const sharpenAmount = typeof appearance.sharpenAmount === 'number' && Number.isFinite(appearance.sharpenAmount) && appearance.sharpenAmount > 0
      ? Math.min(1, appearance.sharpenAmount) : 0;
    const needsPipeline = appearance.bloomEnabled || sharpenAmount > 0;

    if (needsPipeline) {
      this.disposeSsaoFxaa();
      if (!this.pipeline) {
        // 材质阶段已处理曝光和色调，泛光/锐化读取最终颜色，避免重复变换。
        // 默认阈值 0.95 避免明亮背景与浅色地坪被误提取造成大面积纯白过曝，仅保留真实高亮泛光。
        this.pipeline = new DefaultRenderingPipeline('sceneAppearanceBloom', false, this.scene, []);
        this.pipeline.bloomKernel = 32; this.pipeline.fxaaEnabled = true;
        this.cameraObserver = this.scene.onBeforeRenderObservable.add(() => this.syncCamera());
      } else if (upstreamRecreated) {
        // 上游 SSAO2/SSR 重建后重挂主后期管线并把相机观察者移至尾部，确保保持 SSAO2 -> SSR -> Bloom/Sharpen -> FXAA 顺序。
        this.reattachBloomAfterSsao();
      }
      this.pipeline.bloomEnabled = appearance.bloomEnabled;
      this.pipeline.bloomThreshold = appearance.bloomThreshold ?? DEFAULT_BLOOM_THRESHOLD;
      this.pipeline.bloomWeight = appearance.bloomWeight;
      if ('bloomScale' in this.pipeline) {
        this.pipeline.bloomScale = resolveBloomScaleForTier(this.performanceTier);
      }
      if ('sharpenEnabled' in this.pipeline) {
        this.pipeline.sharpenEnabled = sharpenAmount > 0;
        if (sharpenAmount > 0 && this.pipeline.sharpen) {
          this.pipeline.sharpen.edgeAmount = sharpenAmount;
          this.pipeline.sharpen.colorAmount = 1;
        }
      }
      this.syncCamera();
      this.syncBloomMsaa((appearance.bloomEnabled || sharpenAmount > 0) && appearance.bloomMsaaEnabled === true);
    } else {
      this.disposePipeline();
      this.syncSsaoFxaa(upstreamRecreated);
    }
    if (previousImage !== this.imageSignature()) refreshSceneLightingMaterialDrawCaches(this.scene);
  }

  /** 只作用于本模块拥有的Bloom管线，不改模型特效的GlowLayer或Engine默认帧缓冲。 */
  private syncBloomMsaa(enabled: boolean): void {
    if (!this.pipeline) return;
    this.bloomMsaaRequested = enabled;
    if (!enabled) {
      if (this.bloomMsaaOwnedSamples !== null && this.pipeline.samples === this.bloomMsaaOwnedSamples) this.pipeline.samples = 1;
      // 释放 Bloom 对上游 SSAO2 MSAA 的覆盖，让仍激活的 SSAO2 保持自身默认硬件 MSAA。
      this.ssaoRuntime.setTextureSamples(null);
      this.bloomMsaaContextObserver?.remove(); this.bloomMsaaContextObserver = null;
      this.bloomMsaaOwnedSamples = null; this.bloomMsaaReason = 'disabled';
      return;
    }
    const engine = this.scene.getEngine();
    this.bloomMsaaContextObserver ??= engine.onContextRestoredObservable.add(() => {
      if (this.pipeline && this.bloomMsaaRequested) this.syncBloomMsaa(true);
    });
    const samples = resolveTieredPipelineMsaaSamples(
      true,
      engine._features.supportMSAA === true,
      engine.getCaps().maxMSAASamples,
      this.performanceTier,
      this.lowPowerGpu,
    );
    if (this.pipeline.samples !== samples) this.pipeline.samples = samples;
    this.ssaoRuntime.setTextureSamples(samples);
    this.bloomMsaaOwnedSamples = samples;
    this.bloomMsaaReason = samples > 1 ? 'configured' : 'unsupported-hardware';
  }

  /**
   * 仅在 SSAO2 激活且未开启 Bloom 时在后处理链末端挂载轻量 FXAA：
   * - 无后处理（SSAO 关且 Bloom 关）时零额外 RTT，直接走 WebGL 原生帧缓冲硬件 MSAA；
   * - Bloom 开启时由 DefaultRenderingPipeline 自带 fxaaEnabled=true 承接，不重复执行 FXAA。
   */
  private hasActiveUpstreamPostProcess(): boolean {
    return this.ssaoRuntime.getState().active || this.ssrRuntime?.getState().active === true;
  }

  private syncSsaoFxaa(forceRecreate: boolean): void {
    if (!this.hasActiveUpstreamPostProcess()) {
      this.disposeSsaoFxaa();
      return;
    }
    if (forceRecreate) this.disposeSsaoFxaa();
    const activeCamera = this.scene.activeCamera;
    if (this.ssaoFxaa && this.ssaoFxaaCamera === activeCamera) return;
    this.disposeSsaoFxaa();
    this.ssaoFxaaCamera = activeCamera;
    if (activeCamera) {
      this.ssaoFxaa = new FxaaPostProcess(
        'sceneAppearanceSsaoFxaa',
        1.0,
        activeCamera,
        undefined,
        this.scene.getEngine(),
        false,
      );
    }
    this.ssaoFxaaCameraObserver = this.scene.onBeforeRenderObservable.add(() => this.syncSsaoFxaaCamera());
  }

  private syncSsaoFxaaCamera(): void {
    if (!this.hasActiveUpstreamPostProcess() || this.pipeline) {
      this.disposeSsaoFxaa();
      return;
    }
    const activeCamera = this.scene.activeCamera;
    if (this.ssaoFxaaCamera === activeCamera && (activeCamera ? Boolean(this.ssaoFxaa) : !this.ssaoFxaa)) return;
    if (this.ssaoFxaa) {
      this.ssaoFxaa.dispose(this.ssaoFxaaCamera ?? undefined);
      this.ssaoFxaa = null;
    }
    this.ssaoFxaaCamera = activeCamera;
    if (activeCamera) {
      this.ssaoFxaa = new FxaaPostProcess(
        'sceneAppearanceSsaoFxaa',
        1.0,
        activeCamera,
        undefined,
        this.scene.getEngine(),
        false,
      );
    }
  }

  private reattachBloomAfterSsao(): void {
    if (!this.pipeline) return;
    const nextCamera = this.scene.activeCamera;
    if (this.pipelineCamera) {
      this.pipeline.removeCamera(this.pipelineCamera);
    }
    this.pipelineCamera = nextCamera;
    if (nextCamera) {
      this.pipeline.addCamera(nextCamera);
    }
    if (this.cameraObserver) {
      this.scene.onBeforeRenderObservable.remove(this.cameraObserver);
      this.cameraObserver = this.scene.onBeforeRenderObservable.add(() => this.syncCamera());
    }
  }

  private handleSsaoPipelineRecreated(): void {
    this.ssrRuntime?.reattachAfterUpstream?.();
    this.handleUpstreamPipelineRecreated();
  }

  handleUpstreamPipelineRecreated(): void {
    // 若 SSR 因懒加载完成或预算变更抢先附着到了新 activeCamera，先迁移 SSAO2 再把 SSR 排回 SSAO2 之后。
    if (this.ssaoRuntime.syncActiveCamera()) {
      this.ssrRuntime?.reattachAfterUpstream?.();
    }
    if (this.pipeline) {
      this.reattachBloomAfterSsao();
      return;
    }
    this.syncSsaoFxaa(true);
  }

  private disposeSsaoFxaa(): void {
    if (this.ssaoFxaaCameraObserver) {
      this.scene.onBeforeRenderObservable.remove(this.ssaoFxaaCameraObserver);
      this.ssaoFxaaCameraObserver = null;
    }
    if (this.ssaoFxaa) {
      this.ssaoFxaa.dispose(this.ssaoFxaaCamera ?? undefined);
      this.ssaoFxaa = null;
    }
    this.ssaoFxaaCamera = null;
  }

  /** configuredSamples是SDK管线配置；物理多采样RTT仍由实际渲染验收确认。 */
  getBloomMsaaState() {
    return Object.freeze({ requested: this.bloomMsaaRequested, configuredSamples: this.pipeline?.samples ?? 1,
      active: Boolean(this.pipeline), reason: this.bloomMsaaReason });
  }

  getSsaoState() {
    return this.ssaoRuntime.getState();
  }

  getSsrState() {
    return this.ssrRuntime?.getState() ?? Object.freeze({
      requested: false,
      active: false,
      mode: 'off' as const,
      reason: 'disabled',
    });
  }

  getSsaoTextureSamples(): number {
    return this.ssaoRuntime.getConfiguredTextureSamples();
  }

  getSsaoFxaaState() {
    return Object.freeze({ active: Boolean(this.ssaoFxaa) });
  }

  private imageSignature(): string {
    const image = this.scene.imageProcessingConfiguration;
    return JSON.stringify([
      image.exposure,
      image.contrast,
      image.toneMappingEnabled,
      image.toneMappingType,
      image.applyByPostProcess,
      Boolean(image.ditheringEnabled),
      Boolean(image.vignetteEnabled),
      image.vignetteEnabled ? image.vignetteWeight : 0,
      Boolean(image.colorCurvesEnabled),
      image.colorCurvesEnabled ? (image.colorCurves?.globalSaturation ?? 0) : 0,
    ]);
  }

  private syncCamera(): void {
    if (!this.pipeline || this.pipelineCamera === this.scene.activeCamera) return;
    if (this.pipelineCamera) this.pipeline.removeCamera(this.pipelineCamera);
    this.pipelineCamera = this.scene.activeCamera;
    if (this.pipelineCamera) this.pipeline.addCamera(this.pipelineCamera);
  }

  private disposePipeline(): void {
    this.bloomMsaaContextObserver?.remove(); this.bloomMsaaContextObserver = null;
    if (this.cameraObserver) this.scene.onBeforeRenderObservable.remove(this.cameraObserver);
    this.cameraObserver = null;
    if (this.pipeline) {
      this.pipeline.dispose();
      this.scene.imageProcessingConfiguration.applyByPostProcess = this.baseline?.applyByPostProcess ?? false;
    }
    this.ssaoRuntime.setTextureSamples(null);
    this.pipeline = null; this.pipelineCamera = null;
    this.bloomMsaaOwnedSamples = null; this.bloomMsaaRequested = false; this.bloomMsaaReason = 'inactive';
  }

  dispose(): void {
    const previousImage = this.imageSignature();
    this.disposeSsaoFxaa();
    this.ssrRuntime?.dispose();
    this.ssaoRuntime.dispose();
    this.disposePipeline();
    const baseline = this.baseline;
    if (!baseline) return;
    this.scene.clearColor.copyFrom(baseline.background);
    const image = this.scene.imageProcessingConfiguration;
    image.exposure = baseline.exposure; image.contrast = baseline.contrast;
    image.toneMappingEnabled = baseline.toneMappingEnabled; image.toneMappingType = baseline.toneMappingType;
    if (baseline.hasDithering) image.ditheringEnabled = baseline.ditheringEnabled;
    if (baseline.hasVignette) {
      image.vignetteEnabled = baseline.vignetteEnabled;
      image.vignetteWeight = baseline.vignetteWeight;
    }
    if (baseline.hasColorCurves) {
      image.colorCurvesEnabled = baseline.colorCurvesEnabled;
      image.colorCurves = baseline.colorCurves;
      if (baseline.colorCurves) {
        baseline.colorCurves.globalSaturation = baseline.colorCurvesGlobalSaturation;
      }
    }
    this.baseline = null;
    if (previousImage !== this.imageSignature()) refreshSceneLightingMaterialDrawCaches(this.scene);
  }
}
