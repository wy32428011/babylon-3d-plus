import '@babylonjs/core/Engines/Extensions/engine.multiRender.js';
import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js';
import '@babylonjs/core/PostProcesses/passPostProcess.js';
import '@babylonjs/core/PostProcesses/postProcess.js';
import { Effect } from '@babylonjs/core/Materials/effect.js';
import { CubeTexture } from '@babylonjs/core/Materials/Textures/cubeTexture.js';
import type { SSRRenderingPipeline } from '@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline.js';
import type { AbstractEngine, Camera, Observer, Scene } from '@babylonjs/core';
import type { SceneSsrMode } from '../../../electron/shared/sceneLightingConfig.ts';
import type { LargeScenePerformanceProfileId } from './largeScenePerformanceProfile.ts';

type SsrPipelineConstructor = typeof import('@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline.js').SSRRenderingPipeline;
let cachedSsrPipelineCtor: SsrPipelineConstructor | null = null;
let pendingSsrPipelineCtor: Promise<SsrPipelineConstructor> | null = null;

/** 按需动态懒加载 SSRRenderingPipeline 及 PrePass 组件，避免未启用 SSR 的场景增加首屏包体积。 */
function loadSsrPipelineConstructor(): Promise<SsrPipelineConstructor> {
  if (cachedSsrPipelineCtor) return Promise.resolve(cachedSsrPipelineCtor);
  pendingSsrPipelineCtor ??= Promise.all([
    import('@babylonjs/core/Rendering/prePassRendererSceneComponent.js'),
    import('@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/ssrRenderingPipeline.js'),
  ])
    .then(([, mod]) => {
      cachedSsrPipelineCtor = mod.SSRRenderingPipeline;
      return cachedSsrPipelineCtor;
    })
    .catch((error) => {
      pendingSsrPipelineCtor = null;
      throw error;
    });
  return pendingSsrPipelineCtor;
}

export type SceneSsrState = {
  readonly requested: boolean;
  readonly active: boolean;
  readonly mode: SceneSsrMode;
  readonly reason: 'disabled' | 'loading' | 'active' | 'unsupported-hardware' | 'suspended-by-budget';
};

export type SceneSsrQualityBudget = {
  readonly lowPowerGpu?: boolean;
  readonly performanceTier?: LargeScenePerformanceProfileId;
  /** 当前主画布物理高度（像素）；4K 视口（>=1800）时自动抬升降采样倍率以控制离屏像素预算。 */
  readonly renderHeight?: number;
  /** 允许的离屏最大等效物理高度（像素，默认 1080）。 */
  readonly postProcessMaxHeight?: number;
  /** 闭环保帧调速器触发的后处理降档级别（0=正常，1=降采样，2=临时暂停 SSR 保帧）。 */
  readonly governorDegradeLevel?: 0 | 1 | 2;
};

export type EffectiveSsrProfile = {
  readonly suspended: boolean;
  readonly ssrDownsample: number;
  readonly blurDownsample: number;
  readonly step: number;
  readonly maxSteps: number;
  readonly maxDistance: number;
  readonly thickness: number;
  readonly strength: number;
  readonly reflectionSpecularFalloffExponent: number;
  readonly reflectivityThreshold: number;
  readonly roughnessFactor: number;
  readonly blurDispersionStrength: number;
  readonly selfCollisionNumSkip: number;
  readonly enableSmoothReflections: boolean;
  readonly useFresnel: boolean;
  readonly clipToFrustum: boolean;
  readonly maxSamples: 1 | 2 | 4 | null;
};

const SSR_PIPELINE_NAME = 'sceneAppearanceSsr';

type BaseSsrProfile = Omit<EffectiveSsrProfile, 'suspended' | 'maxSamples'>;

const SSR_PROFILES: Record<Exclude<SceneSsrMode, 'off'>, BaseSsrProfile> = {
  balanced: {
    ssrDownsample: 1,
    blurDownsample: 1,
    step: 2,
    maxSteps: 96,
    maxDistance: 120,
    thickness: 0.45,
    strength: 0.85,
    reflectionSpecularFalloffExponent: 1.2,
    reflectivityThreshold: 0.08,
    roughnessFactor: 0.25,
    blurDispersionStrength: 0.03,
    selfCollisionNumSkip: 2,
    enableSmoothReflections: false,
    useFresnel: false,
    clipToFrustum: true,
  },
  high: {
    ssrDownsample: 0,
    blurDownsample: 1,
    step: 1,
    maxSteps: 160,
    maxDistance: 200,
    thickness: 0.35,
    strength: 1.0,
    reflectionSpecularFalloffExponent: 1.0,
    reflectivityThreshold: 0.05,
    roughnessFactor: 0.2,
    blurDispersionStrength: 0.04,
    selfCollisionNumSkip: 1,
    enableSmoothReflections: true,
    useFresnel: true,
    clipToFrustum: true,
  },
};

function normalizeBudget(budget: SceneSsrQualityBudget | null | undefined): SceneSsrQualityBudget {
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

function sameBudget(left: SceneSsrQualityBudget, right: SceneSsrQualityBudget): boolean {
  return Boolean(left.lowPowerGpu) === Boolean(right.lowPowerGpu)
    && (left.performanceTier ?? 'fidelity') === (right.performanceTier ?? 'fidelity')
    && (left.renderHeight ?? 0) === (right.renderHeight ?? 0)
    && (left.postProcessMaxHeight ?? 0) === (right.postProcessMaxHeight ?? 0)
    && (left.governorDegradeLevel ?? 0) === (right.governorDegradeLevel ?? 0);
}

/**
 * 按场景 SSR 档位、4K 高度预算与可选核显/性能预算解析最终生效的 Babylon 原生 SSR 参数：
 * - fidelity + 非核显 + 非 4K 高度保持完整画质；
 * - 4K 视口（renderHeight >= 1800）自动抬升 ssrDownsample / blurDownsample 至等效 <=1080p 预算；
 * - balanced 档自动降采样与收敛步数以兼顾反射与流畅度；
 * - performance 档、T0 核显或保帧调速器 2 级降载自动临时暂停 SSR 以释放全部光线步进 GPU 开销，切回高档即恢复。
 */
export function resolveEffectiveSsrProfile(
  mode: Exclude<SceneSsrMode, 'off'>,
  budget?: SceneSsrQualityBudget | null,
): EffectiveSsrProfile {
  const base = SSR_PROFILES[mode];
  const lowPower = budget?.lowPowerGpu === true;
  const tier = budget?.performanceTier ?? 'fidelity';
  const degradeLevel = budget?.governorDegradeLevel ?? 0;

  if (lowPower || tier === 'performance' || degradeLevel >= 2) {
    return Object.freeze({
      ...base,
      suspended: true,
      ssrDownsample: 2,
      blurDownsample: 2,
      step: 3,
      maxSteps: 48,
      enableSmoothReflections: false,
      useFresnel: false,
      maxSamples: 1,
    });
  }

  let ssrDownsample = base.ssrDownsample;
  let blurDownsample = base.blurDownsample;
  let step = base.step;
  let maxSteps = base.maxSteps;
  let enableSmoothReflections = base.enableSmoothReflections;
  let useFresnel = base.useFresnel;

  if (tier === 'balanced') {
    ssrDownsample = Math.max(ssrDownsample, 1);
    blurDownsample = Math.max(blurDownsample, 1);
    step = Math.max(step, 2);
    maxSteps = Math.min(maxSteps, 64);
    enableSmoothReflections = false;
    useFresnel = false;
  }

  // 4K 视口自动抬升 SSR 降采样倍率，将像素步进工作量收敛到等效 1080p/900p 预算，立降 ~75% 片段着色压力。
  const renderHeight = typeof budget?.renderHeight === 'number' && Number.isFinite(budget.renderHeight)
    ? budget.renderHeight
    : 0;
  if (renderHeight >= 1800) {
    const targetMaxHeight = budget?.postProcessMaxHeight ?? (tier === 'balanced' ? 900 : 1080);
    const extraDownsample = Math.max(1, Math.min(2, Math.ceil(Math.log2(renderHeight / Math.max(360, targetMaxHeight)))));
    ssrDownsample = Math.min(2, Math.max(ssrDownsample, extraDownsample));
    blurDownsample = Math.min(2, Math.max(blurDownsample, extraDownsample));
    if (tier === 'balanced') {
      maxSteps = Math.min(maxSteps, 56);
    }
  }

  if (degradeLevel >= 1) {
    ssrDownsample = Math.min(2, Math.max(ssrDownsample + 1, 1));
    blurDownsample = Math.min(2, Math.max(blurDownsample + 1, 1));
    step = Math.max(step, 2);
    maxSteps = Math.min(maxSteps, 48);
    enableSmoothReflections = false;
    useFresnel = false;
  }

  return Object.freeze({
    ...base,
    suspended: false,
    ssrDownsample,
    blurDownsample,
    step,
    maxSteps,
    enableSmoothReflections,
    useFresnel,
    maxSamples: 1,
  });
}

type SceneSsrRegistryEntry = {
  budget: SceneSsrQualityBudget;
  runtimes: Set<SceneSsrRuntime>;
};

const sceneSsrRegistry = new WeakMap<Scene, SceneSsrRegistryEntry>();

function getOrCreateSceneSsrEntry(scene: Scene): SceneSsrRegistryEntry {
  let entry = sceneSsrRegistry.get(scene);
  if (!entry) {
    entry = { budget: {}, runtimes: new Set() };
    sceneSsrRegistry.set(scene, entry);
  }
  return entry;
}

/** 协调当前场景全部 SceneSsrRuntime 的核显/性能档自适应预算，不修改场景持久化配置。 */
export function setSceneSsrQualityBudget(
  scene: Scene,
  budget: SceneSsrQualityBudget | null,
): boolean {
  const entry = getOrCreateSceneSsrEntry(scene);
  const normalized = normalizeBudget(budget);
  entry.budget = normalized;
  let recreated = false;
  for (const runtime of entry.runtimes) {
    if (runtime.setQualityBudget(normalized)) recreated = true;
  }
  return recreated;
}

export function getSceneSsrQualityBudget(scene: Scene): Readonly<SceneSsrQualityBudget> {
  const entry = sceneSsrRegistry.get(scene);
  return Object.freeze({ ...(entry?.budget ?? {}) });
}

function isEngineMethodReady(method: unknown): boolean {
  return typeof method === 'function'
    && (method as { __isSideEffectStub?: boolean }).__isSideEffectStub !== true;
}

export function isSsrHardwareSupported(scene: Scene): boolean {
  const engine = scene.getEngine() as AbstractEngine & {
    _features?: { supportSSAO2?: boolean };
    webGLVersion?: number;
  };
  if (typeof engine.webGLVersion === 'number' && engine.webGLVersion < 2) return false;
  const caps = engine.getCaps?.();
  if (caps?.drawBuffersExtension !== true) return false;
  if (caps?.texelFetch !== true) return false;
  if (!isEngineMethodReady(engine.createMultipleRenderTarget)) return false;
  if (!isEngineMethodReady(engine.createRawTexture)) return false;
  if (!isEngineMethodReady(engine.setTextureFromPostProcessOutput)) return false;
  if (!isEngineMethodReady(Effect.prototype.setTextureFromPostProcessOutput)) return false;
  return true;
}

/**
 * 管理数字孪生场景的实时屏幕空间反射（Babylon 原生 SSRRenderingPipeline）：
 * - 仅在显式开启、硬件支持且未被性能预算暂停时挂载，关闭时零额外 RTT 与观察者；
 * - 自动将场景 IBL CubeTexture 绑定为越界反射回退，避免屏幕边缘倒影发黑；
 * - 兼容相机切换、WebGL 上下文恢复与性能档位实时热切。
 */
export class SceneSsrRuntime {
  private readonly scene: Scene;
  private readonly onPipelineRecreated?: () => void;
  private pipeline: SSRRenderingPipeline | null = null;
  private pipelineMode: Exclude<SceneSsrMode, 'off'> | null = null;
  private pipelineProfile: EffectiveSsrProfile | null = null;
  private attachedCamera: Camera | null = null;
  private attachedCameraMode: number | null = null;
  private cameraObserver: Observer<Scene> | null = null;
  private contextObserver: Observer<AbstractEngine> | null = null;
  private requestedMode: SceneSsrMode = 'off';
  private qualityBudget: SceneSsrQualityBudget = {};
  private reason: SceneSsrState['reason'] = 'disabled';
  private loadGeneration = 0;
  private pendingLoadMode: Exclude<SceneSsrMode, 'off'> | null = null;
  private disposed = false;

  constructor(scene: Scene, onPipelineRecreated?: () => void) {
    this.scene = scene;
    this.onPipelineRecreated = onPipelineRecreated;
    const entry = getOrCreateSceneSsrEntry(scene);
    this.qualityBudget = { ...entry.budget };
    entry.runtimes.add(this);
  }

  /** 返回 true 表示本次新建、重建或卸载了 SSR 管线，便于调用方重排下游后处理链。 */
  sync(mode: SceneSsrMode): boolean {
    if (this.disposed) return false;
    this.requestedMode = mode;
    if (mode === 'off') {
      this.loadGeneration += 1;
      this.pendingLoadMode = null;
      const hadPipeline = this.pipeline !== null;
      this.disposePipeline();
      this.reason = 'disabled';
      return hadPipeline;
    }
    if (!isSsrHardwareSupported(this.scene)) {
      this.loadGeneration += 1;
      this.pendingLoadMode = null;
      const hadPipeline = this.pipeline !== null;
      this.disposePipeline();
      this.reason = 'unsupported-hardware';
      return hadPipeline;
    }
    const nextProfile = resolveEffectiveSsrProfile(mode, this.qualityBudget);
    if (nextProfile.suspended) {
      this.loadGeneration += 1;
      this.pendingLoadMode = null;
      const hadPipeline = this.pipeline !== null;
      this.disposePipeline();
      this.reason = 'suspended-by-budget';
      return hadPipeline;
    }
    if (this.pipeline && this.pipelineMode === mode) {
      const rebuildRequired =
        this.pipelineProfile === null
        || this.pipelineProfile.ssrDownsample !== nextProfile.ssrDownsample
        || this.pipelineProfile.blurDownsample !== nextProfile.blurDownsample
        || this.pipelineProfile.useFresnel !== nextProfile.useFresnel
        || (this.pipelineProfile.blurDispersionStrength > 0) !== (nextProfile.blurDispersionStrength > 0)
        || (this.pipelineProfile.reflectivityThreshold > 0) !== (nextProfile.reflectivityThreshold > 0);
      if (!rebuildRequired) {
        this.applyProfileParameters(this.pipeline, nextProfile, false);
        this.pipelineProfile = nextProfile;
        this.syncEnvironmentFallback();
        const cameraChanged = this.syncCamera(false);
        if (cameraChanged) {
          this.moveCameraObserverToEnd();
        }
        this.reason = 'active';
        return cameraChanged;
      }
    }
    this.disposePipeline();
    if (cachedSsrPipelineCtor) {
      this.pendingLoadMode = null;
      this.createPipeline(cachedSsrPipelineCtor, mode, nextProfile);
      return true;
    }
    if (this.pendingLoadMode === mode) {
      this.reason = 'loading';
      return false;
    }
    this.pendingLoadMode = mode;
    this.reason = 'loading';
    const generation = ++this.loadGeneration;
    void loadSsrPipelineConstructor()
      .then((PipelineCtor) => {
        if (this.disposed || generation !== this.loadGeneration || this.requestedMode !== mode) return;
        this.pendingLoadMode = null;
        if (!isSsrHardwareSupported(this.scene)) {
          this.reason = 'unsupported-hardware';
          return;
        }
        const latestProfile = resolveEffectiveSsrProfile(mode, this.qualityBudget);
        if (latestProfile.suspended) {
          this.reason = 'suspended-by-budget';
          return;
        }
        this.disposePipeline();
        this.createPipeline(PipelineCtor, mode, latestProfile);
        this.onPipelineRecreated?.();
      })
      .catch(() => {
        if (this.disposed || generation !== this.loadGeneration) return;
        this.pendingLoadMode = null;
        this.reason = 'unsupported-hardware';
      });
    return false;
  }

  setQualityBudget(budget: SceneSsrQualityBudget | null): boolean {
    if (this.disposed) return false;
    const nextBudget = normalizeBudget(budget);
    if (sameBudget(this.qualityBudget, nextBudget)) return false;
    this.qualityBudget = nextBudget;
    if (this.requestedMode === 'off') return false;
    const changed = this.sync(this.requestedMode);
    if (changed) this.onPipelineRecreated?.();
    return changed;
  }

  getQualityBudget(): Readonly<SceneSsrQualityBudget> {
    return Object.freeze({ ...this.qualityBudget });
  }

  getEffectiveProfile(): EffectiveSsrProfile | null {
    return this.pipelineProfile;
  }

  getState(): SceneSsrState {
    return Object.freeze({
      requested: this.requestedMode !== 'off',
      active: Boolean(this.pipeline),
      mode: this.requestedMode,
      reason: this.reason,
    });
  }

  /**
   * 当上游后处理（如 SSAO2）单独重建时，将已激活的 SSR 重新附着到上游之后，
   * 并把 cameraObserver 移至 onBeforeRenderObservable 尾部，
   * 确保当下与后续切相机均严格维持 SSAO2 -> SSR -> Bloom/Sharpen -> FXAA 顺序。
   * 不触发 onPipelineRecreated 回调，避免与 SceneAppearanceRuntime 互相递归。
   */
  reattachAfterUpstream(): boolean {
    if (this.disposed || !this.pipeline) return false;
    const nextCamera = this.scene.activeCamera;
    const prevMode = this.attachedCameraMode;
    const nextMode = nextCamera?.mode ?? null;
    this.rebindPipelineCamera(this.attachedCamera, nextCamera);
    this.attachedCamera = nextCamera;
    this.attachedCameraMode = nextMode;
    this.moveCameraObserverToEnd();
    this.syncEnvironmentFallback();
    if (nextCamera && (prevMode !== nextMode || nextMode === 1)) {
      this.refreshCameraProjectionDefines();
    }
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadGeneration += 1;
    this.pendingLoadMode = null;
    sceneSsrRegistry.get(this.scene)?.runtimes.delete(this);
    this.disposePipeline();
    this.requestedMode = 'off';
    this.reason = 'disabled';
  }

  private createPipeline(
    PipelineCtor: SsrPipelineConstructor,
    mode: Exclude<SceneSsrMode, 'off'>,
    profile: EffectiveSsrProfile,
  ): void {
    const activeCamera = this.scene.activeCamera;
    const cameras = activeCamera ? [activeCamera] : [];
    const pipeline = new PipelineCtor(
      SSR_PIPELINE_NAME,
      this.scene,
      cameras,
      false,
    );
    // 先暂停自动重建再批量写入会触发 _buildPipeline() 的结构属性，避免初始化阶段连续重建多次。
    pipeline.isEnabled = false;
    this.applyProfileParameters(pipeline, profile, true);
    pipeline.isEnabled = true;
    this.pipeline = pipeline;
    this.pipelineMode = mode;
    this.pipelineProfile = profile;
    this.attachedCamera = activeCamera;
    this.attachedCameraMode = activeCamera?.mode ?? null;
    this.syncEnvironmentFallback();
    if (activeCamera && activeCamera.mode === 1) {
      this.refreshCameraProjectionDefines();
    }
    this.reason = 'active';

    this.cameraObserver = this.scene.onBeforeRenderObservable.add(() => {
      this.syncCamera(true);
      this.syncEnvironmentFallback();
    });
    const engine = this.scene.getEngine();
    this.contextObserver ??= engine.onContextRestoredObservable?.add(() => {
      if (this.disposed || this.requestedMode === 'off') return;
      const modeToRestore = this.requestedMode;
      this.disposePipeline(true);
      if (isSsrHardwareSupported(this.scene)) {
        const restoredProfile = resolveEffectiveSsrProfile(modeToRestore, this.qualityBudget);
        if (restoredProfile.suspended) {
          this.removeContextObserver();
          this.reason = 'suspended-by-budget';
        } else if (cachedSsrPipelineCtor) {
          this.createPipeline(cachedSsrPipelineCtor, modeToRestore, restoredProfile);
          this.onPipelineRecreated?.();
        } else {
          this.removeContextObserver();
        }
      } else {
        this.removeContextObserver();
        this.reason = 'unsupported-hardware';
      }
    }) ?? null;
  }

  private applyProfileParameters(
    pipeline: SSRRenderingPipeline,
    profile: EffectiveSsrProfile,
    applyStructural: boolean,
  ): void {
    if (applyStructural) {
      // ssrDownsample / blurDownsample / useFresnel 在 Babylon setter 中无等值短路且必触发 _buildPipeline()，
      // 仅在结构初始化或确有变化时赋值，防止日常外观同步破坏 SSAO2 -> SSR -> Bloom/FXAA 管线顺序。
      if (pipeline.ssrDownsample !== profile.ssrDownsample) pipeline.ssrDownsample = profile.ssrDownsample;
      if (pipeline.blurDownsample !== profile.blurDownsample) pipeline.blurDownsample = profile.blurDownsample;
      if (pipeline.useFresnel !== profile.useFresnel) pipeline.useFresnel = profile.useFresnel;
      if (pipeline.reflectivityThreshold !== profile.reflectivityThreshold) {
        pipeline.reflectivityThreshold = profile.reflectivityThreshold;
      }
      if (pipeline.blurDispersionStrength !== profile.blurDispersionStrength) {
        pipeline.blurDispersionStrength = profile.blurDispersionStrength;
      }
    } else {
      if (pipeline.reflectivityThreshold !== profile.reflectivityThreshold) {
        pipeline.reflectivityThreshold = profile.reflectivityThreshold;
      }
      if (pipeline.blurDispersionStrength !== profile.blurDispersionStrength) {
        pipeline.blurDispersionStrength = profile.blurDispersionStrength;
      }
    }
    pipeline.step = profile.step;
    pipeline.maxSteps = profile.maxSteps;
    pipeline.maxDistance = profile.maxDistance;
    pipeline.thickness = profile.thickness;
    pipeline.strength = profile.strength;
    pipeline.reflectionSpecularFalloffExponent = profile.reflectionSpecularFalloffExponent;
    pipeline.roughnessFactor = profile.roughnessFactor;
    pipeline.selfCollisionNumSkip = profile.selfCollisionNumSkip;
    pipeline.enableSmoothReflections = profile.enableSmoothReflections;
    pipeline.clipToFrustum = profile.clipToFrustum;
    pipeline.attenuateScreenBorders = true;
    pipeline.attenuateIntersectionDistance = true;
    pipeline.attenuateIntersectionIterations = true;
    const targetSamples = profile.maxSamples ?? 1;
    const engine = this.scene.getEngine();
    const maxCaps = engine.getCaps?.().maxMSAASamples ?? 1;
    const clamped = Math.max(1, Math.min(targetSamples, maxCaps));
    if (pipeline.samples !== clamped) pipeline.samples = clamped;
  }

  private syncEnvironmentFallback(): void {
    if (!this.pipeline) return;
    const env = this.scene.environmentTexture;
    // 同时兼容标准 CubeTexture 与 HDRCubeTexture / EXRCubeTexture / EnvCubeTexture（isCube === true）。
    const fallback = env && env.isCube ? (env as CubeTexture) : null;
    if (this.pipeline.environmentTexture !== fallback) {
      this.pipeline.environmentTexture = fallback;
    }
  }

  private syncCamera(notifyDownstream: boolean): boolean {
    if (!this.pipeline) return false;
    const nextCamera = this.scene.activeCamera;
    const prevMode = this.attachedCameraMode;
    const nextMode = nextCamera?.mode ?? null;
    if (this.attachedCamera === nextCamera && prevMode === nextMode) return false;

    if (this.attachedCamera === nextCamera && prevMode !== nextMode && nextCamera) {
      // 同相机透视/正交模式切换时，直接刷新 SSR shader defines（更新 ORTHOGRAPHIC_CAMERA），
      // 不必拆装相机或破坏既有 SSAO2 -> SSR -> Bloom/FXAA 管线顺序。
      this.attachedCameraMode = nextMode;
      this.refreshCameraProjectionDefines();
      return false;
    }

    this.rebindPipelineCamera(this.attachedCamera, nextCamera);
    this.attachedCamera = nextCamera;
    this.attachedCameraMode = nextMode;
    if (nextCamera && (prevMode !== nextMode || nextMode === 1)) {
      this.refreshCameraProjectionDefines();
    }
    if (notifyDownstream) this.onPipelineRecreated?.();
    return true;
  }

  /** 将 removeCamera + addCamera 合并在单次 _buildPipeline() 内完成，避免双重销毁重建 blur 后处理。 */
  private rebindPipelineCamera(previousCamera: Camera | null, nextCamera: Camera | null): void {
    if (!this.pipeline) return;
    if (!previousCamera && !nextCamera) return;
    const wasEnabled = this.pipeline.isEnabled;
    if (wasEnabled) this.pipeline.isEnabled = false;
    try {
      if (previousCamera) this.pipeline.removeCamera(previousCamera);
      if (nextCamera) this.pipeline.addCamera(nextCamera);
    } finally {
      if (wasEnabled) this.pipeline.isEnabled = true;
    }
  }

  /**
   * Babylon.js 9.12 的 ThinSSRPostProcess.camera 为普通字段，addCamera / 切换正交模式不会重算
   * #define ORTHOGRAPHIC_CAMERA；通过公开 environmentTexture setter 触发 _updateEffectDefines() 刷新。
   */
  private refreshCameraProjectionDefines(): void {
    if (!this.pipeline) return;
    const currentEnv = this.pipeline.environmentTexture;
    this.pipeline.environmentTexture = currentEnv;
  }

  private moveCameraObserverToEnd(): void {
    if (!this.cameraObserver) return;
    this.scene.onBeforeRenderObservable.remove(this.cameraObserver);
    this.cameraObserver = this.scene.onBeforeRenderObservable.add(() => {
      this.syncCamera(true);
      this.syncEnvironmentFallback();
    });
  }

  private removeContextObserver(): void {
    if (!this.contextObserver) return;
    this.scene.getEngine().onContextRestoredObservable?.remove(this.contextObserver);
    this.contextObserver = null;
  }

  private disposePipeline(keepContextObserver = false): void {
    if (this.cameraObserver) {
      this.scene.onBeforeRenderObservable.remove(this.cameraObserver);
      this.cameraObserver = null;
    }
    if (!keepContextObserver) {
      this.removeContextObserver();
    }
    if (this.pipeline) {
      this.pipeline.dispose();
      this.pipeline = null;
      this.scene.prePassRenderer?.markAsDirty();
    }
    this.pipelineMode = null;
    this.pipelineProfile = null;
    this.attachedCamera = null;
    this.attachedCameraMode = null;
  }
}
