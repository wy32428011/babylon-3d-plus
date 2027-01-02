import '@babylonjs/core/Engines/Extensions/engine.multiRender.js';
import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js';
import '@babylonjs/core/PostProcesses/passPostProcess.js';
import '@babylonjs/core/PostProcesses/postProcess.js';
import { Effect } from '@babylonjs/core/Materials/effect.js';
import { SSAO2RenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssao2RenderingPipeline.js';
import type { AbstractEngine, Camera, Observer, Scene } from '@babylonjs/core';
import type { SceneSsaoMode } from '../../../electron/shared/sceneLightingConfig.ts';
import type { GpuCapabilityProfile } from './gpuCapabilityProfile.ts';
import type { LargeScenePerformanceProfileId } from './largeScenePerformanceProfile.ts';

export type SceneSsaoState = {
  readonly requested: boolean;
  readonly active: boolean;
  readonly mode: SceneSsaoMode;
  readonly reason: 'disabled' | 'active' | 'unsupported-hardware';
};

export type SceneSsaoQualityBudget = {
  readonly lowPowerGpu?: boolean;
  readonly performanceTier?: LargeScenePerformanceProfileId;
  /** 当前主画布物理高度（像素）；4K 视口（>=1800）时自动钳制离屏采样高度避免像素爆炸。 */
  readonly renderHeight?: number;
  /** 允许的离屏最大等效物理高度（像素，默认 1080）。 */
  readonly postProcessMaxHeight?: number;
  /** 闭环保帧调速器触发的后处理降档级别（0=正常，1=轻度降载，2=深度降载）。 */
  readonly governorDegradeLevel?: 0 | 1 | 2;
};

export type EffectiveSsaoProfile = {
  readonly ssaoRatio: number;
  readonly blurRatio: number;
  readonly samples: number;
  readonly radius: number;
  readonly totalStrength: number;
  readonly maxZ: number;
  readonly minZAspect: number;
  readonly epsilon: number;
  readonly base: number;
  readonly expensiveBlur: boolean;
  readonly bilateralSamples: number;
  readonly bilateralSoften: number;
  readonly bilateralTolerance: number;
  /** 性能预算强制封顶的 MSAA 采样数（null 表示遵循默认硬件能力与外部覆盖）。 */
  readonly maxTextureSamples: 1 | 2 | 4 | null;
};

const SSAO_PIPELINE_NAME = 'sceneAppearanceSsao2';

/** 只在硬件能力范围内选择 SSAO2 离屏 MSAA 档位（4/2/1）；未显式指定时默认启用硬件最高 4x。 */
export function resolveSsaoTextureSamples(
  requested: number | null,
  supportMSAA: boolean,
  maxSamples: number,
): 1 | 2 | 4 {
  if (!supportMSAA || !Number.isFinite(maxSamples)) return 1;
  const hardwareMax: 1 | 2 | 4 = maxSamples >= 4 ? 4 : maxSamples >= 2 ? 2 : 1;
  if (requested === null) return hardwareMax;
  if (!Number.isFinite(requested) || requested <= 1) return 1;
  const desired: 1 | 2 | 4 = requested >= 4 ? 4 : requested >= 2 ? 2 : 1;
  return Math.min(hardwareMax, desired) as 1 | 2 | 4;
}

/** 从已测量的 GPU 能力画像安全推断是否为核显/低功耗显卡；未测量时保守返回 false，不改变默认画质。 */
export function resolveLowPowerGpuFromProfile(
  profile: Pick<GpuCapabilityProfile, 'status' | 'tier'> | null | undefined,
): boolean {
  return profile?.status === 'measured' && profile.tier === 'T0';
}

type SsaoProfile = {
  ssaoRatio: number;
  blurRatio: number;
  samples: number;
  radius: number;
  totalStrength: number;
  maxZ: number;
  minZAspect: number;
  epsilon: number;
  base: number;
  expensiveBlur: boolean;
  bilateralSamples: number;
  bilateralSoften: number;
  bilateralTolerance: number;
};

const SSAO_PROFILES: Record<Exclude<SceneSsaoMode, 'off'>, SsaoProfile> = {
  balanced: {
    ssaoRatio: 0.5,
    blurRatio: 0.5,
    samples: 16,
    radius: 1.1,
    totalStrength: 0.85,
    maxZ: 150,
    minZAspect: 0.2,
    epsilon: 0.02,
    base: 0.05,
    expensiveBlur: true,
    bilateralSamples: 12,
    bilateralSoften: 0.8,
    bilateralTolerance: 0.8,
  },
  high: {
    ssaoRatio: 0.75,
    blurRatio: 0.75,
    samples: 24,
    radius: 1.25,
    totalStrength: 0.95,
    maxZ: 200,
    minZAspect: 0.2,
    epsilon: 0.015,
    base: 0.03,
    expensiveBlur: true,
    bilateralSamples: 16,
    bilateralSoften: 0.85,
    bilateralTolerance: 0.85,
  },
};

function normalizeQualityBudget(budget: SceneSsaoQualityBudget | null | undefined): SceneSsaoQualityBudget {
  if (!budget) return {};
  const lowPowerGpu = budget.lowPowerGpu === true;
  const performanceTier =
    budget.performanceTier === 'performance'
    || budget.performanceTier === 'balanced'
    || budget.performanceTier === 'fidelity'
      ? budget.performanceTier
      : undefined;
  const renderHeight =
    typeof budget.renderHeight === 'number' && Number.isFinite(budget.renderHeight) && budget.renderHeight > 0
      ? Math.round(budget.renderHeight)
      : undefined;
  const postProcessMaxHeight =
    typeof budget.postProcessMaxHeight === 'number'
    && Number.isFinite(budget.postProcessMaxHeight)
    && budget.postProcessMaxHeight >= 360
      ? Math.round(budget.postProcessMaxHeight)
      : undefined;
  const governorDegradeLevel =
    budget.governorDegradeLevel === 1 || budget.governorDegradeLevel === 2
      ? budget.governorDegradeLevel
      : undefined;
  return {
    ...(lowPowerGpu ? { lowPowerGpu: true } : {}),
    ...(performanceTier ? { performanceTier } : {}),
    ...(renderHeight !== undefined ? { renderHeight } : {}),
    ...(postProcessMaxHeight !== undefined ? { postProcessMaxHeight } : {}),
    ...(governorDegradeLevel !== undefined ? { governorDegradeLevel } : {}),
  };
}

function sameQualityBudget(left: SceneSsaoQualityBudget, right: SceneSsaoQualityBudget): boolean {
  return Boolean(left.lowPowerGpu) === Boolean(right.lowPowerGpu)
    && (left.performanceTier ?? 'fidelity') === (right.performanceTier ?? 'fidelity')
    && (left.renderHeight ?? 0) === (right.renderHeight ?? 0)
    && (left.postProcessMaxHeight ?? 0) === (right.postProcessMaxHeight ?? 0)
    && (left.governorDegradeLevel ?? 0) === (right.governorDegradeLevel ?? 0);
}

/**
 * 按场景 SSAO 档位、当前物理高度（4K 像素封顶）与可选核显/性能预算计算最终生效的原生 SSAO2 参数。
 * 默认（无预算覆盖或 fidelity + 非核显 + 非 4K 高度）100% 保持原配置不变。
 */
export function resolveEffectiveSsaoProfile(
  mode: Exclude<SceneSsaoMode, 'off'>,
  budget?: SceneSsaoQualityBudget | null,
): EffectiveSsaoProfile {
  const base = SSAO_PROFILES[mode];
  const lowPower = budget?.lowPowerGpu === true;
  const tier = budget?.performanceTier ?? 'fidelity';
  const degradeLevel = budget?.governorDegradeLevel ?? 0;

  let ssaoRatio = base.ssaoRatio;
  let blurRatio = base.blurRatio;
  let samples = base.samples;
  let expensiveBlur = base.expensiveBlur;
  let bilateralSamples = base.bilateralSamples;
  let maxTextureSamples: 1 | 2 | 4 | null = null;

  if (lowPower || tier === 'performance') {
    ssaoRatio = mode === 'high' ? 0.45 : 0.35;
    blurRatio = mode === 'high' ? 0.5 : 0.35;
    samples = mode === 'high' ? 12 : 8;
    expensiveBlur = false;
    bilateralSamples = 8;
    maxTextureSamples = 1;
  } else if (tier === 'balanced') {
    ssaoRatio = Math.min(base.ssaoRatio, 0.5);
    blurRatio = Math.min(base.blurRatio, 0.5);
    samples = mode === 'high' ? 16 : 12;
    expensiveBlur = false;
    bilateralSamples = 10;
    maxTextureSamples = 2;
  }

  // 物理高度封顶：SSAO 经过双边模糊，将离屏高度钳制在等效 1080p/900p/720p 内可大幅削减像素着色开销且画质几乎无损。
  // 当 4K 屏已被像素预算收紧至 1080p 且核显/流畅档要求 postProcessMaxHeight=720 时同样生效；1080p fidelity（1080）保持零变化。
  const renderHeight = typeof budget?.renderHeight === 'number' && Number.isFinite(budget.renderHeight)
    ? budget.renderHeight
    : 0;
  const targetMaxHeight = budget?.postProcessMaxHeight
    ?? (tier === 'performance' ? 720 : tier === 'balanced' ? 900 : 1080);
  const shouldCapByHeight =
    renderHeight >= 1800
    || (renderHeight > 0 && budget?.postProcessMaxHeight !== undefined && targetMaxHeight < renderHeight)
    || (renderHeight >= 1440 && targetMaxHeight < renderHeight);
  if (shouldCapByHeight) {
    const maxSsaoRatioForHeight = Math.max(0.25, Math.min(1, Math.round(((targetMaxHeight * ssaoRatio) / renderHeight) * 100) / 100));
    const maxBlurRatioForHeight = Math.max(0.25, Math.min(1, Math.round(((targetMaxHeight * blurRatio) / renderHeight) * 100) / 100));
    ssaoRatio = Math.min(ssaoRatio, maxSsaoRatioForHeight);
    blurRatio = Math.min(blurRatio, maxBlurRatioForHeight);
  }

  // 闭环保帧调速器触发后处理降档时平滑收紧采样率与核点数，帧率充裕后自动恢复。
  if (degradeLevel >= 1) {
    ssaoRatio = Math.max(0.25, Math.round(Math.min(ssaoRatio, 0.35) * 100) / 100);
    blurRatio = Math.max(0.25, Math.round(Math.min(blurRatio, 0.4) * 100) / 100);
    samples = Math.min(samples, 10);
    expensiveBlur = false;
    bilateralSamples = Math.min(bilateralSamples, 8);
    maxTextureSamples = maxTextureSamples === null ? 2 : (Math.min(maxTextureSamples, 2) as 1 | 2);
  }
  if (degradeLevel >= 2) {
    ssaoRatio = Math.max(0.25, Math.round(Math.min(ssaoRatio, 0.25) * 100) / 100);
    blurRatio = Math.max(0.25, Math.round(Math.min(blurRatio, 0.3) * 100) / 100);
    samples = Math.min(samples, 8);
    bilateralSamples = Math.min(bilateralSamples, 6);
    maxTextureSamples = 1;
  }

  return Object.freeze({
    ...base,
    ssaoRatio,
    blurRatio,
    samples,
    expensiveBlur,
    bilateralSamples,
    maxTextureSamples,
  });
}

type SceneSsaoRegistryEntry = {
  budget: SceneSsaoQualityBudget;
  runtimes: Set<SceneSsaoRuntime>;
};

const sceneSsaoRegistry = new WeakMap<Scene, SceneSsaoRegistryEntry>();

function getOrCreateSceneSsaoEntry(scene: Scene): SceneSsaoRegistryEntry {
  let entry = sceneSsaoRegistry.get(scene);
  if (!entry) {
    entry = { budget: {}, runtimes: new Set() };
    sceneSsaoRegistry.set(scene, entry);
  }
  return entry;
}

/** 协调当前场景中所有 SceneSsaoRuntime 的核显/性能档轻量预算，不修改场景持久化配置。 */
export function setSceneSsaoQualityBudget(
  scene: Scene,
  budget: SceneSsaoQualityBudget | null,
): boolean {
  const entry = getOrCreateSceneSsaoEntry(scene);
  const normalized = normalizeQualityBudget(budget);
  entry.budget = normalized;
  let recreated = false;
  for (const runtime of entry.runtimes) {
    if (runtime.setQualityBudget(normalized)) recreated = true;
  }
  return recreated;
}

export function getSceneSsaoQualityBudget(scene: Scene): Readonly<SceneSsaoQualityBudget> {
  const entry = sceneSsaoRegistry.get(scene);
  return Object.freeze({ ...(entry?.budget ?? {}) });
}

function isEngineMethodReady(method: unknown): boolean {
  return typeof method === 'function'
    && (method as { __isSideEffectStub?: boolean }).__isSideEffectStub !== true;
}

function isSsaoHardwareSupported(scene: Scene): boolean {
  const engine = scene.getEngine() as AbstractEngine & {
    _features?: { supportSSAO2?: boolean };
    webGLVersion?: number;
  };
  if (engine._features?.supportSSAO2 !== true) return false;
  if (typeof engine.webGLVersion === 'number' && engine.webGLVersion < 2) return false;
  if (engine.getCaps?.().drawBuffersExtension !== true) return false;
  if (!isEngineMethodReady(engine.createMultipleRenderTarget)) return false;
  if (!isEngineMethodReady(engine.createRawTexture)) return false;
  if (!isEngineMethodReady(engine.setTextureFromPostProcessOutput)) return false;
  if (!isEngineMethodReady(Effect.prototype.setTextureFromPostProcessOutput)) return false;
  return SSAO2RenderingPipeline.IsSupported;
}

/**
 * 管理仓储与数字孪生场景的实时屏幕空间接触暗影（SSAO2）。
 * 仅在显式开启且硬件支持时注册管线与相机监听，关闭时彻底卸载，不额外创建光源。
 */
export class SceneSsaoRuntime {
  private readonly scene: Scene;
  private readonly onPipelineRecreated?: () => void;
  private pipeline: SSAO2RenderingPipeline | null = null;
  private pipelineMode: Exclude<SceneSsaoMode, 'off'> | null = null;
  private pipelineProfile: EffectiveSsaoProfile | null = null;
  private attachedCamera: Camera | null = null;
  private cameraObserver: Observer<Scene> | null = null;
  private contextObserver: Observer<AbstractEngine> | null = null;
  private requestedMode: SceneSsaoMode = 'off';
  private overrideTextureSamples: number | null = null;
  private qualityBudget: SceneSsaoQualityBudget = {};
  private reason: SceneSsaoState['reason'] = 'disabled';
  private disposed = false;

  constructor(scene: Scene, onPipelineRecreated?: () => void) {
    this.scene = scene;
    this.onPipelineRecreated = onPipelineRecreated;
    const entry = getOrCreateSceneSsaoEntry(scene);
    this.qualityBudget = { ...entry.budget };
    entry.runtimes.add(this);
  }

  /** 返回 true 表示本次新建或重建了 SSAO2 管线，便于调用方重排后续 Bloom/FXAA 管线顺序。 */
  sync(mode: SceneSsaoMode): boolean {
    if (this.disposed) return false;
    this.requestedMode = mode;
    if (mode === 'off') {
      this.disposePipeline();
      this.reason = 'disabled';
      return false;
    }
    if (!isSsaoHardwareSupported(this.scene)) {
      this.disposePipeline();
      this.reason = 'unsupported-hardware';
      return false;
    }
    const nextProfile = resolveEffectiveSsaoProfile(mode, this.qualityBudget);
    if (this.pipeline && this.pipelineMode === mode) {
      const ratioChanged =
        this.pipelineProfile === null
        || this.pipelineProfile.ssaoRatio !== nextProfile.ssaoRatio
        || this.pipelineProfile.blurRatio !== nextProfile.blurRatio;
      if (!ratioChanged) {
        this.applyProfileParameters(this.pipeline, nextProfile);
        this.pipelineProfile = nextProfile;
        const cameraChanged = this.syncActiveCamera();
        this.syncPipelineTextureSamples();
        this.reason = 'active';
        return cameraChanged;
      }
    }
    this.disposePipeline();
    this.createPipeline(mode, nextProfile);
    return true;
  }

  /**
   * 配置核显/性能档自适应预算（默认关闭，保留独显与旧场景完整画质）。
   * 处于核显或 performance 档时关闭 4x MSAA、停用 expensiveBlur 并安全收敛 ssaoRatio/blurRatio；
   * 切回 fidelity / 非核显时完整恢复原配置，并在 ratio 变化时自动重建管线通知下游重排。
   */
  setQualityBudget(budget: SceneSsaoQualityBudget | null): boolean {
    if (this.disposed) return false;
    const nextBudget = normalizeQualityBudget(budget);
    if (sameQualityBudget(this.qualityBudget, nextBudget)) return false;
    this.qualityBudget = nextBudget;
    if (this.requestedMode === 'off' || !this.pipeline) {
      return false;
    }
    const recreated = this.sync(this.requestedMode);
    if (recreated) {
      this.onPipelineRecreated?.();
    }
    return recreated;
  }

  getQualityBudget(): Readonly<SceneSsaoQualityBudget> {
    return Object.freeze({ ...this.qualityBudget });
  }

  /** 返回当前档位在性能预算下计算出的实际生效配置（关闭状态返回 null）。 */
  getEffectiveProfile(): Readonly<EffectiveSsaoProfile> | null {
    if (this.requestedMode === 'off') return null;
    return this.pipelineProfile ?? resolveEffectiveSsaoProfile(this.requestedMode, this.qualityBudget);
  }

  /**
   * 协调 SSAO2 离屏目标的抗锯齿 MSAA 采样数（textureSamples），绝不修改 AO 核采样点数（samples）。
   * 传 null 清除外部覆盖，恢复 SSAO2 默认按硬件能力启用的最高 4x MSAA（或性能预算封顶值）。
   */
  setTextureSamples(samples: number | null): void {
    if (samples === null) {
      this.overrideTextureSamples = null;
    } else {
      this.overrideTextureSamples = Number.isFinite(samples) && samples > 1 ? Math.round(samples) : 1;
    }
    this.syncPipelineTextureSamples();
  }

  /** 兼容旧调用入口，委托到 textureSamples 而不再误改 AO 核采样点数 samples。 */
  setSamples(samples: number | null): void {
    this.setTextureSamples(samples);
  }

  getConfiguredTextureSamples(): number {
    return this.pipeline?.textureSamples ?? 1;
  }

  getState(): SceneSsaoState {
    return Object.freeze({
      requested: this.requestedMode !== 'off',
      active: Boolean(this.pipeline),
      mode: this.requestedMode,
      reason: this.reason,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    sceneSsaoRegistry.get(this.scene)?.runtimes.delete(this);
    this.requestedMode = 'off';
    this.overrideTextureSamples = null;
    this.qualityBudget = {};
    this.reason = 'disabled';
    this.disposePipeline();
  }

  private resolveTargetTextureSamples(): 1 | 2 | 4 {
    const engine = this.scene.getEngine() as AbstractEngine & {
      _features?: { supportMSAA?: boolean };
    };
    const supportMSAA = engine._features?.supportMSAA === true;
    const maxSamples = engine.getCaps?.().maxMSAASamples ?? 1;
    const baseSamples = resolveSsaoTextureSamples(this.overrideTextureSamples, supportMSAA, maxSamples);
    const budgetCap = this.pipelineProfile?.maxTextureSamples ?? null;
    if (budgetCap !== null) {
      return Math.min(baseSamples, budgetCap) as 1 | 2 | 4;
    }
    return baseSamples;
  }

  private syncPipelineTextureSamples(): void {
    if (!this.pipeline) return;
    const target = this.resolveTargetTextureSamples();
    if (this.pipeline.textureSamples !== target) {
      this.pipeline.textureSamples = target;
    }
    // PrePassRenderer 可能在相机首次挂载后才懒创建，此时显式同步其 MSAA 采样数防止停留在 1。
    const prePass = this.scene.prePassRenderer;
    if (prePass && prePass.samples !== target) {
      prePass.samples = target;
    }
  }

  private applyProfileParameters(
    pipeline: SSAO2RenderingPipeline,
    profile: EffectiveSsaoProfile,
  ): void {
    pipeline.samples = profile.samples;
    pipeline.radius = profile.radius;
    pipeline.totalStrength = profile.totalStrength;
    pipeline.maxZ = profile.maxZ;
    pipeline.minZAspect = profile.minZAspect;
    pipeline.epsilon = profile.epsilon;
    pipeline.base = profile.base;
    pipeline.expensiveBlur = profile.expensiveBlur;
    pipeline.bilateralSamples = profile.bilateralSamples;
    pipeline.bilateralSoften = profile.bilateralSoften;
    pipeline.bilateralTolerance = profile.bilateralTolerance;
  }

  private createPipeline(
    mode: Exclude<SceneSsaoMode, 'off'>,
    profile: EffectiveSsaoProfile = resolveEffectiveSsaoProfile(mode, this.qualityBudget),
  ): void {
    const activeCamera = this.scene.activeCamera;
    const cameras = activeCamera ? [activeCamera] : [];
    const pipeline = new SSAO2RenderingPipeline(
      SSAO_PIPELINE_NAME,
      this.scene,
      { ssaoRatio: profile.ssaoRatio, blurRatio: profile.blurRatio },
      cameras,
    );
    this.applyProfileParameters(pipeline, profile);

    this.pipeline = pipeline;
    this.pipelineMode = mode;
    this.pipelineProfile = profile;
    this.attachedCamera = activeCamera;
    this.reason = 'active';
    this.syncPipelineTextureSamples();

    this.cameraObserver = this.scene.onBeforeRenderObservable.add(() => {
      const targetCamera = this.scene.activeCamera;
      const hadForeignPostProcesses = Boolean(
        targetCamera
        && this.attachedCamera !== targetCamera
        && Array.isArray((targetCamera as Camera & { _postProcesses?: unknown[] })._postProcesses)
        && (targetCamera as Camera & { _postProcesses?: unknown[] })._postProcesses!.some(Boolean),
      );
      const cameraChanged = this.syncActiveCamera();
      if (cameraChanged && hadForeignPostProcesses) {
        this.onPipelineRecreated?.();
      }
    });
    const engine = this.scene.getEngine();
    this.contextObserver ??= engine.onContextRestoredObservable.add(() => {
      if (this.disposed || this.requestedMode === 'off') return;
      const targetMode = this.requestedMode;
      this.disposePipeline(true);
      if (isSsaoHardwareSupported(this.scene)) {
        this.createPipeline(targetMode, resolveEffectiveSsaoProfile(targetMode, this.qualityBudget));
      } else {
        this.removeContextObserver();
        this.reason = 'unsupported-hardware';
      }
      this.onPipelineRecreated?.();
    });
  }

  /** 立即将活跃 SSAO2 管线同步到当前 activeCamera；返回 true 表示发生了实际相机迁移。 */
  syncActiveCamera(): boolean {
    if (!this.pipeline) return false;
    const nextCamera = this.scene.activeCamera;
    if (this.attachedCamera === nextCamera) {
      this.syncPipelineTextureSamples();
      return false;
    }
    const manager = this.scene.postProcessRenderPipelineManager;
    if (this.attachedCamera) {
      manager.detachCamerasFromRenderPipeline(SSAO_PIPELINE_NAME, this.attachedCamera);
    }
    this.attachedCamera = nextCamera;
    if (nextCamera) {
      manager.attachCamerasToRenderPipeline(SSAO_PIPELINE_NAME, nextCamera);
    }
    this.syncPipelineTextureSamples();
    return true;
  }

  private removeContextObserver(): void {
    if (!this.contextObserver) return;
    this.scene.getEngine().onContextRestoredObservable.remove(this.contextObserver);
    this.contextObserver = null;
  }

  private disposePipeline(keepContextObserver = false): void {
    if (!keepContextObserver) {
      this.removeContextObserver();
    }
    if (this.cameraObserver) {
      this.cameraObserver.remove();
      this.cameraObserver = null;
    }
    if (this.pipeline) {
      this.pipeline.dispose();
      this.pipeline = null;
      this.scene.prePassRenderer?.markAsDirty();
    }
    this.pipelineMode = null;
    this.pipelineProfile = null;
    this.attachedCamera = null;
  }
}
