import type { LightingDraftPreview } from '../../../editor/store/lightingManagementState';
import type { LightingBakePreflight } from '../../../../electron/shared/sceneLightingBakePreflight';
import { SceneLightingRuntime, type GeneratedCargoDeltaResult } from '../SceneLightingRuntime';
import { readLightingOptimizationOptions, type LightingOptimizationOptions } from '../lightingOptimizationSettings.ts';
import {
  appendGeneratedLightingSources,
  collectLightingRuntimeSources,
  type LightingBatchOwner,
  type LightingRuntimeSource,
  type LightingSourceOwner,
} from '../lightingClassificationRuntime';
import {
  forceSceneShadowRefreshNextFrame,
  getSceneDynamicShadowRefreshInterval,
  setSceneDynamicShadowRefreshInterval,
} from '../HybridShadowCache';
import {
  getSceneSsaoQualityBudget,
  setSceneSsaoQualityBudget,
  type SceneSsaoQualityBudget,
} from '../SceneSsaoRuntime';
import {
  SceneSsrRuntime,
  getSceneSsrQualityBudget,
  setSceneSsrQualityBudget,
  type SceneSsrQualityBudget,
} from '../SceneSsrRuntime';
import type { LargeScenePerformanceProfileId } from '../largeScenePerformanceProfile';
import { getSceneLightingBakeSignature, lightingContentHash, type SceneLightingBakeSnapshot, type LightingClassificationEntry } from '../../../../electron/shared/sceneLightingBakeContract';
import { SceneAppearanceRuntime } from '../SceneAppearanceRuntime';
import { SceneLightRigRuntime } from '../SceneLightRigRuntime';
import { getSceneLightingConfig, getSceneAppearanceConfig } from '../../../../electron/shared/sceneLightingConfig.ts';
import { ENVIRONMENT_EFFECT_TARGET_ID } from '../../../editor/model/environmentBuildingEffect';
import { AssetContainer } from '@babylonjs/core/assetContainer.js';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { ISceneLoaderProgressEvent, Nullable, Observer, Scene } from '@babylonjs/core';
import type { Entity } from '../../../editor/model/Entity';
import { createSceneSkyboxSettingsFromEntity, getSceneSkyboxEntity, getSceneSkyboxSettings, type SceneDocument, type SceneEnvironmentSettings } from '../../../editor/model/SceneDocument';
import { SceneSkyboxRuntime } from '../SceneSkyboxRuntime';
import { SceneShadowRuntime } from '../SceneShadowRuntime';
import { SceneTransmissionRuntime } from '../SceneTransmissionRuntime';
import { isPaintingLineCarrierSourceMeshSuppressed } from '../effects/painting-line/paintingLineBatchSuppression';
import { MobileBlobShadowRuntime } from '../MobileBlobShadowRuntime';
import { getShadowDepthPercent } from '../../../../electron/shared/warehouseLightingPresets';
import { SceneEnvironmentRuntime, type SceneEnvironmentApplyOptions } from '../SceneEnvironmentRuntime';
import { waitForSceneRenderReady } from '../sceneRenderReadiness';
import type { EnvironmentApplyResult, EnvironmentWorldBounds } from '../../../editor/model/environmentRuntime';
import { AssetLoadScheduler } from '../AssetLoadScheduler';
import { EnvironmentAssetContainerCache } from '../environmentAssetContainerCache';
import { EntityArrayThinInstanceBatch } from '../EntityArrayThinInstanceBatch';
import type { SceneRuntimeContext } from './SceneRuntimeContext';
import { runSceneRuntimeCleanup } from './sceneRuntimeCleanup';
import type { ScenePickingAndSelectionController } from './ScenePickingAndSelectionController';
import type { SceneDocumentController } from './SceneDocumentController';
import type { SceneTriangleAndReadinessController } from './SceneTriangleAndReadinessController';
import type { GeneratedModelOutputController } from './GeneratedModelOutputController';
import type { ScenePoiAndEffectsController } from './ScenePoiAndEffectsController';
import type { SceneMeshPresentationController } from './SceneMeshPresentationController';
import type { ModelAssetRuntimeController } from './ModelAssetRuntimeController';
import type { SceneTelemetryController } from './SceneTelemetryController';
import type { ParameterVariantHostPool } from './ParameterVariantHostPool';
import type { ModelArrayRuntimeController } from './ModelArrayRuntimeController';
import type { SceneLocatorFetchController } from './SceneLocatorFetchController';
import {
  type GeneratedOutputOwnerRuntimeEntry,
  type ModelRuntimeEntry,
  readRuntimeTimestampMs,
} from './sceneRuntimeTypes';
import type { SceneLoadTraceScope } from '../SceneLoadDiagnostics.ts';
import type { ProjectOpenSpanToken, ProjectOpenSpanOutcome, ProjectOpenTraceCode } from '../../../../electron/shared/projectOpenTrace.ts';

/** 此领域仅能访问明确列出的协作能力，资源与缓存由所属 Controller 持有。 */
type Dependencies = {
  readonly selection: Pick<ScenePickingAndSelectionController, 'resolveSelectedEntityIds' | 'readEntityIdFromMesh' | 'rebuildModelSelectionOutline'>;
  readonly document: Pick<SceneDocumentController, 'isEntityVisible' | 'isEntityScenePickable' | 'shadowDocument'>;
  readonly readiness: Pick<SceneTriangleAndReadinessController, 'modelStatisticsEnvironmentSourceUrl' | 'invalidateModelStatistics' | 'activeModelLoadProgress' | 'beginModelLoadProgressUnit' | 'loadDiagnostics' | 'updateModelLoadProgressUnit' | 'settleModelLoadProgressUnit' | 'notifyModelLoadProgressChanged'>;
  readonly outputs: Pick<GeneratedModelOutputController, 'defaultCargoGeneratorId' | 'spawnedDeviceModels' | 'generatedOutputOwners'>;
  readonly effects: Pick<ScenePoiAndEffectsController, 'poiEffectRuntime' | 'modelEntranceIncludesEnvironment' | 'modelEntranceRuntime' | 'cancelModelEntrance'>;
  readonly presentation: Pick<SceneMeshPresentationController, 'lights' | 'meshes'>;
  readonly assets: Pick<ModelAssetRuntimeController, 'models'>;
  readonly telemetry: Pick<SceneTelemetryController, 'motionStaticBatchRuntime' | 'specializedTelemetryRuntime'>;
  readonly variants: Pick<ParameterVariantHostPool, 'modelArrayParameterVariants'>;
  readonly arrays: Pick<ModelArrayRuntimeController, 'modelArrayBatchByMeshUniqueId'>;
  readonly fetch: Pick<SceneLocatorFetchController, 'locatorFetchRuntimes'>;
};


type CargoOwnerBaselineEntry = {
  owner: GeneratedOutputOwnerRuntimeEntry;
  output: GeneratedOutputOwnerRuntimeEntry['output'];
  activeTargetSignature: string | null;
  sources: LightingRuntimeSource[];
  meshes: Set<AbstractMesh>;
};

type LightingFastPathBaseline = {
  lastEmittedSources: readonly LightingRuntimeSource[];
  nonCargoTokens: unknown[];
  baseNonCargoSources: LightingRuntimeSource[];
  cargoOwners: Map<string, CargoOwnerBaselineEntry>;
  cargoMeshes: Set<AbstractMesh>;
  nonCargoTailMesh: AbstractMesh | null;
  nonCargoTailIndex: number;
};

function resolveCargoOwnerKey(entityId: string, owners: ReadonlyMap<string, unknown>): string | null {
  if (owners.has(entityId)) return entityId;
  const compIndex = entityId.indexOf('/composition:');
  if (compIndex > 0) {
    const prefixKey = entityId.slice(0, compIndex);
    if (owners.has(prefixKey)) return prefixKey;
  }
  return null;
}

function isControlledGeneratedCargoOwner(owner: GeneratedOutputOwnerRuntimeEntry): boolean {
  return owner.metadata?.carrier !== true
    && (owner.metadata?.generatedCargo === true || owner.metadata?.modelGeneratorCargo === true);
}

function isIgnorableMeshLifecycleEvent(mesh: AbstractMesh): boolean {
  const m = mesh.metadata as Record<string, unknown> | null | undefined;
  return Boolean(
    m?.lightingDerived === true
    || m?.digitalTwinEffectProxy === true
    || m?.paintingLineCarrierBatch === true
    || m?.editorLightMarker === true
    || m?.editorOverlay === true
    || m?.editorAutoPatrolMarker === true
    || isPaintingLineCarrierSourceMeshSuppressed(mesh),
  );
}

function isGeneratedCargoMeshMetadata(mesh: AbstractMesh): boolean {
  const m = mesh.metadata as Record<string, unknown> | null | undefined;
  return m?.generatedCargo === true || m?.modelGeneratorCargo === true;
}

function collectModelMeshes(model: ModelRuntimeEntry, target: Set<AbstractMesh>): void {
  for (const mesh of model.meshes) if (!mesh.isDisposed()) target.add(mesh);
  for (const mesh of model.contentRoot.getChildMeshes(false)) if (!mesh.isDisposed()) target.add(mesh);
}

function collectOwnerActiveMeshes(owner: GeneratedOutputOwnerRuntimeEntry, target: Set<AbstractMesh>): void {
  const output = owner.output;
  if (!output) return;
  if (output.kind === 'mesh') {
    if (!output.mesh.isDisposed()) target.add(output.mesh);
    return;
  }
  if (output.kind === 'model') {
    collectModelMeshes(output.model, target);
    return;
  }
  for (const member of output.members) {
    if (member.mesh && !member.mesh.isDisposed()) target.add(member.mesh);
    if (member.model) collectModelMeshes(member.model, target);
    if (member.arrayBatch) {
      for (const mesh of member.arrayBatch.meshes) if (!mesh.isDisposed()) target.add(mesh);
    }
  }
}

/** EnvironmentAndSkyboxController 的资源、状态及取消/释放操作在同一领域内维护。 */
export class EnvironmentAndSkyboxController {
  constructor(private readonly context: SceneRuntimeContext, private readonly dependencies: Dependencies) {}

  public readonly environmentLoadScheduler = new AssetLoadScheduler(1);
  public readonly environmentAssetCache = new EnvironmentAssetContainerCache();
  public appearanceRuntime!: SceneAppearanceRuntime;
  public lightRigRuntime!: SceneLightRigRuntime;
  public appearanceSignature = '';
  public skyboxLightingSignature = '';
  public allowDayNightCycle: boolean | null = null;
  public shadowRuntime!: SceneShadowRuntime;
  public transmissionRuntime!: SceneTransmissionRuntime;
  public mobileBlobShadowRuntime!: MobileBlobShadowRuntime;
  public lightingRuntime!: SceneLightingRuntime;
  /** 内部完整分类A/B诊断；不写入场景，不改变失效或业务输入。 */
  public lightingContextAssemblyMode: 'direct' | 'legacy' = 'direct';
  public lightingBakeRunning = false;
  public skyboxRuntime!: SceneSkyboxRuntime;
  public environmentRuntime!: SceneEnvironmentRuntime;
  /** 环境容器必须等加入场景并完成首帧渲染后，才能结算对应的统一进度单元。 */
  public readonly environmentLoadProgressUnits = new WeakMap<AssetContainer, number>();
  private readonly environmentTraceScopes = new WeakMap<AbortSignal, SceneLoadTraceScope | null>();
  private skyboxTrace: { token: ProjectOpenSpanToken; sourceUrl: string | null; scope: SceneLoadTraceScope | null } | null = null;
  private skyboxOperationScope: SceneLoadTraceScope | null = null;
  private readonly lifetime = new AbortController();
  private updatesStopped = false;
  private environmentDisposed = false;
  private disposed = false;
  private readonly lightingOptimizationOptions = readLightingOptimizationOptions();
  private lightingFastPathBaseline: LightingFastPathBaseline | null = null;
  private readonly pendingLightingAddedMeshes = new Set<AbstractMesh>();
  private readonly pendingLightingRemovedMeshes = new Set<AbstractMesh>();
  private lightingMeshAddedObserver: Nullable<Observer<AbstractMesh>> = null;
  private lightingMeshRemovedObserver: Nullable<Observer<AbstractMesh>> = null;

  stopUpdates(): void {
    if (this.updatesStopped) return;
    this.updatesStopped = true;
    this.draftPreviewGeneration += 1;
    this.lifetime.abort();
    this.detachLightingFastPathObservers();
    runSceneRuntimeCleanup(this.context, '环境加载队列', () => this.environmentLoadScheduler.dispose());
    runSceneRuntimeCleanup(this.context, '天空加载记录', () => this.endProjectOpenSkyboxTrace('cancelled', 'aborted'));
  }

  private detachLightingFastPathObservers(): void {
    if (this.lightingMeshAddedObserver) {
      this.context.scene.onNewMeshAddedObservable?.remove(this.lightingMeshAddedObserver);
      this.lightingMeshAddedObserver = null;
    }
    if (this.lightingMeshRemovedObserver) {
      this.context.scene.onMeshRemovedObservable?.remove(this.lightingMeshRemovedObserver);
      this.lightingMeshRemovedObserver = null;
    }
    this.pendingLightingAddedMeshes.clear();
    this.pendingLightingRemovedMeshes.clear();
    this.lightingFastPathBaseline = null;
  }

  /** GI 派生资源先于业务模型归还；阴影与天空仍供灯光及材质清理使用，留到最终阶段。 */
  disposeEnvironment(): void {
    if (this.environmentDisposed) return;
    this.environmentDisposed = true;
    this.stopUpdates();
    runSceneRuntimeCleanup(this.context, '场景外观', () => this.appearanceRuntime.dispose());
    runSceneRuntimeCleanup(this.context, '场景光源组', () => this.lightRigRuntime.dispose());
    runSceneRuntimeCleanup(this.context, '光照烘焙运行时', () => this.lightingRuntime.dispose());
    runSceneRuntimeCleanup(this.context, '环境运行时', () => this.environmentRuntime.dispose());
    runSceneRuntimeCleanup(this.context, '环境资产缓存', () => this.environmentAssetCache.dispose());
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeEnvironment();
    runSceneRuntimeCleanup(this.context, '移动底盘软影', () => this.mobileBlobShadowRuntime?.dispose());
    runSceneRuntimeCleanup(this.context, '折射通道视锥门控', () => this.transmissionRuntime?.dispose());
    runSceneRuntimeCleanup(this.context, '场景阴影', () => this.shadowRuntime.dispose());
    runSceneRuntimeCleanup(this.context, '场景天空', () => this.skyboxRuntime.dispose());
    this.appearanceSignature = this.skyboxLightingSignature = '';
    this.allowDayNightCycle = null;
    this.skyboxTrace = this.skyboxOperationScope = null;
  }

  /** 同步球形天空盒实体；没有实体时兼容旧 sceneSettings.skybox。 */
  syncSkybox(document: SceneDocument): void {
    const entity = getSceneSkyboxEntity(document);
    if (entity?.components.skybox) {
      this.syncSkyboxEntity(entity, this.dependencies.selection.resolveSelectedEntityIds(document).has(entity.id));
      return;
    }

    const skybox = getSceneSkyboxSettings(document);
    if (!skybox) {
      this.syncSkyboxTarget(null);
      return;
    }
    this.syncSkyboxTarget({
      entityId: null,
      skybox,
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: skybox.rotationDegrees * Math.PI / 180, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      visible: true,
      pickable: false,
      selected: false,
    });
  }

  /** 将天空盒实体的 Transform、层级显隐、锁定与选中态同步到球体运行时。 */
  public syncSkyboxEntity(entity: Entity, selected: boolean): void {
    const skybox = createSceneSkyboxSettingsFromEntity(entity);
    if (!skybox) {
      this.syncSkyboxTarget(null);
      return;
    }
    this.syncSkyboxTarget({
      entityId: entity.id,
      skybox,
      transform: entity.components.transform,
      visible: this.dependencies.document.isEntityVisible(entity.id),
      pickable: this.dependencies.document.isEntityScenePickable(entity.id),
      selected,
    });
  }

  /** 同步场景级环境底座模型；环境不写入实体索引，也不能被场景点击选中。 */
  syncEnvironment(environment: SceneEnvironmentSettings | null): void {
    if (this.updatesStopped) return;
    this.dependencies.readiness.modelStatisticsEnvironmentSourceUrl = environment?.activeVariantUrl ?? null;
    this.environmentRuntime.sync(environment);
    this.dependencies.readiness.invalidateModelStatistics();
  }

  /** 单独同步场景级默认模型生成器：该设置只改 sceneSettings，不触发实体全量同步，须由编辑器显式推送。 */
  syncDefaultCargoGenerator(defaultCargoGeneratorId: string | null): void {
    if (this.updatesStopped) return;
    this.dependencies.outputs.defaultCargoGeneratorId = defaultCargoGeneratorId ?? null;
  }

  /** 纯外观独立于光照签名；改变曝光、雾、光晕不重建灯光。 */
  syncAppearance(document: SceneDocument): void {
    if (this.updatesStopped) return;
    const appearance = getSceneAppearanceConfig(document), signature = JSON.stringify(appearance);
    if (signature === this.appearanceSignature) return;
    this.appearanceSignature = signature;
    this.appearanceRuntime.sync(appearance);
    this.dependencies.effects.poiEffectRuntime.setAppearance(appearance);
    this.syncSkyboxLighting(document);
  }

  public syncSkyboxLighting(document: SceneDocument): void {
    if (this.updatesStopped) return;
    const appearance = getSceneAppearanceConfig(document), lighting = getSceneLightingConfig(document);
    const signature = JSON.stringify([appearance.skyboxVisible, lighting.environmentIntensity, lighting.environment]);
    if (signature === this.skyboxLightingSignature) return;
    this.skyboxLightingSignature = signature;
    this.skyboxRuntime.setLightingOverrides({ visible: appearance.skyboxVisible, intensity: lighting.environmentIntensity,
      source: lighting.environment?.source ?? 'scene', rotationDegrees: lighting.environment?.rotationDegrees ?? 0,
      ...(lighting.environment?.preset ? { preset: lighting.environment.preset } : {}) });
  }

  /** 统一光照是唯一参数来源；旧扁平字段仅在阴影算法边界临时派生。 */
  syncLighting(document: SceneDocument): void {
    if (this.updatesStopped) return;
    this.dependencies.document.shadowDocument = document;
    void this.syncLightingPresentation(document).then(() => {
      if (this.updatesStopped) return;
      if (this.environmentRuntime.getLightingSurfaces().length > 0) {
        this.lightingRuntime.markDirty('environment-lighting-sync');
      }
    }).catch(error => {
      Reflect.apply(this.context.pushLog, this.context.callbackReceiver, ['环境光照显示失败：' + (error instanceof Error ? error.message : String(error))]);
    });
    this.lightingRuntime.sync(document);
  }

  private syncLightingPresentation(document: SceneDocument): Promise<void> {
    const lighting = getSceneLightingConfig(document);
    this.lightRigRuntime.sync(lighting);
    if (this.allowDayNightCycle !== lighting.allowDayNightCycle) {
      this.allowDayNightCycle = lighting.allowDayNightCycle;
      this.dependencies.effects.poiEffectRuntime.setGlobalLightingControl(lighting.allowDayNightCycle);
    }
    this.shadowRuntime.setManagedLight(this.lightRigRuntime.mainLight);
    for (const [id, light] of this.dependencies.presentation.lights) {
      this.lightRigRuntime.syncEntityLight(id, light, this.dependencies.document.isEntityVisible(id));
      this.shadowRuntime.syncLight(id, light);
    }
    this.syncSkyboxLighting(document);
    this.shadowRuntime.applySettings({ ...lighting.shadows, mode: 'hybrid', catcherEnabled: false,
      sunAzimuthDegrees: lighting.main.azimuthDegrees, sunElevationDegrees: lighting.main.elevationDegrees,
      sunIntensity: lighting.main.intensity, fillIntensity: lighting.fill.intensity, iblIntensityMax: lighting.environmentIntensity });
    const blobOpacityScale = 0.45 + 0.55 * (getShadowDepthPercent(lighting.shadows) / 100);
    this.mobileBlobShadowRuntime?.sync(
      lighting.shadows.mobileBlobShadows === true,
      () => [
        ...this.dependencies.assets.models.values(),
        ...this.dependencies.outputs.spawnedDeviceModels.values(),
      ],
      { color: lighting.shadows.color, opacityScale: blobOpacityScale },
    );
    return this.environmentRuntime.syncLighting(lighting.shadows);
  }

  peekLightingClassificationForEntities(entityIds: readonly string[]) { return this.lightingRuntime.peekClassificationForEntities(entityIds); }

  getLightingClassification(): LightingClassificationEntry[] { return this.lightingRuntime.getClassification(); }
  setLightingPreview(debugVisible: boolean, beforeBake: boolean): void { this.lightingRuntime.setPreview(debugVisible, beforeBake); }
  focusLightingNode(entityId: string, nodeKey: string): void { this.lightingRuntime.focusNode(entityId, nodeKey); }
  getLightingBakeRuntimeError(): string | null {
    const error = this.lightingRuntime.getError();
    if (error) return error;
    const errors = this.shadowRuntime.getValidationErrors();
    return errors?.length ? errors.join('；') : null;
  }
  getLightingRuntimeDiagnostic() { return this.lightingRuntime.getDiagnostic(); }
  getHybridLightingMetrics() { return this.shadowRuntime.getHybridMetrics(); }
  /** 配置当前场景原生动态阴影刷新分频（默认 1 为每帧，2/3 可按原生 refreshRate 降载）。 */
  setDynamicShadowRefreshInterval(frames: number): void {
    setSceneDynamicShadowRefreshInterval(this.context.scene, frames);
  }
  getDynamicShadowRefreshInterval(): number {
    return getSceneDynamicShadowRefreshInterval(this.context.scene);
  }
  forceDynamicShadowRefresh(): void {
    forceSceneShadowRefreshNextFrame(this.context.scene);
  }
  /** 配置当前场景 SSAO2 核显/性能档自适应预算（默认关闭，不改旧场景配置）。 */
  setSsaoQualityBudget(budget: SceneSsaoQualityBudget | null): boolean {
    return setSceneSsaoQualityBudget(this.context.scene, budget);
  }
  getSsaoQualityBudget(): Readonly<SceneSsaoQualityBudget> {
    return getSceneSsaoQualityBudget(this.context.scene);
  }
  /** 配置当前场景 SSR 屏幕空间反射的核显/性能档自适应预算（默认关闭，不改旧场景配置）。 */
  setSsrQualityBudget(budget: SceneSsrQualityBudget | null): boolean {
    return setSceneSsrQualityBudget(this.context.scene, budget);
  }
  getSsrQualityBudget(): Readonly<SceneSsrQualityBudget> {
    return getSceneSsrQualityBudget(this.context.scene);
  }
  getSsrState() {
    return this.appearanceRuntime?.getSsrState() ?? null;
  }
  setAppearancePerformanceTier(tier: LargeScenePerformanceProfileId, lowPowerGpu?: boolean): void {
    this.appearanceRuntime?.setPerformanceTier(tier, lowPowerGpu);
  }
  setEnvironmentMaterialAnisotropyLevel(level: number): void {
    this.environmentRuntime?.setMaterialAnisotropyLevel(level);
  }
  getGeneratedCargoLightingFastPathMetrics() {
    return this.lightingRuntime.getGeneratedCargoFastPathMetrics();
  }
  setLightingOptimizationOptions(options: Partial<LightingOptimizationOptions>): void {
    if (options.shadowCache !== undefined && options.shadowCache !== 'global' && options.shadowCache !== 'local') throw new Error('无效的阴影缓存策略。');
    if (options.environmentBatching !== undefined && typeof options.environmentBatching !== 'boolean') throw new Error('无效的环境 GI 合批开关。');
    if (options.environmentBatching !== undefined) {
      this.lightingRuntime.setEnvironmentBatchingEnabled(options.environmentBatching);
      this.lightingOptimizationOptions.environmentBatching = options.environmentBatching;
    }
    if (options.shadowCache !== undefined) {
      this.shadowRuntime.setCacheInvalidationMode(options.shadowCache);
      this.lightingOptimizationOptions.shadowCache = options.shadowCache;
    }
  }
  getLightingOptimizationMetrics() {
    // options 保留调用者请求值；有效阴影策略单列，避免把旧 local 偏好显示成逐面 GPU 缓存。
    return { options: { ...this.lightingOptimizationOptions },
      effectiveShadowCache: { backend: 'babylon-native' as const, scope: 'whole-map' as const, invalidationMode: 'global' as const, localInvalidationApplied: false as const },
      environment: this.lightingRuntime.getEnvironmentBatchMetrics(),
      shadows: this.shadowRuntime.getHybridMetrics() };
  }
  waitForLightingReady(): Promise<void> { return this.lightingRuntime.whenReady(); }

  private draftPreviewGeneration = 0;

  async setLightingDraftPreview(preview: LightingDraftPreview | null): Promise<void> {
    if (this.updatesStopped) throw new DOMException('场景光照预览已取消。', 'AbortError');
    const document = this.dependencies.document.shadowDocument;
    if (!document) return;
    if (preview && this.dependencies.effects.poiEffectRuntime.isDayNightCycleActive()) throw new Error('昼夜周期正在改变照明，请先暂停周期，再临时预览草稿。');
    const generation = ++this.draftPreviewGeneration;
    try {
      this.lightingRuntime.setTemporaryLightingPreview(preview ? preview.suppressIndirect : true, preview?.suppressIndirect ?? true);
      const source = preview ? { ...document, sceneSettings: { ...document.sceneSettings,
        lighting: { ...preview.lighting, allowDayNightCycle: document.sceneSettings.lighting.allowDayNightCycle },
        appearance: preview.appearance } } : document;
      this.appearanceSignature = ''; this.skyboxLightingSignature = '';
      const synchronization = this.syncLightingPresentation(source);
      this.syncAppearance(source);
      await synchronization;
      if (this.updatesStopped) throw new DOMException('场景光照预览已取消。', 'AbortError');
      // 资源来源切换是异步的；原环境真正就绪后才重新启用原 GI。
      if (!preview) {
        const started = Date.now();
        while (generation === this.draftPreviewGeneration && this.skyboxRuntime.getReadiness().phase === 'loading') {
          if (Date.now() - started > 30_000) throw new Error('恢复原环境照明超时，请检查环境资源。');
          await new Promise(resolve => setTimeout(resolve, 16));
        }
        const readiness = this.skyboxRuntime.getReadiness();
        if (generation === this.draftPreviewGeneration && readiness.phase === 'error') throw new Error(readiness.message ?? '原环境照明恢复失败。');
      }
    } finally {
      // 同步抛错、异步失败和超时都必须归还正常验证，不能永久跳过 GI 失效。
      if (!preview && generation === this.draftPreviewGeneration) this.lightingRuntime.setTemporaryLightingPreview(false, false);
    }
  }

  private assertSkyboxReadyForBake(): void {
    const state = this.skyboxRuntime.getReadiness();
    if (state.phase === 'loading') throw new Error('天空 ENV 尚未完成准备，请等待资源就绪后再烘焙。');
    if (state.phase === 'error') throw new Error(`天空资源未就绪：${state.message ?? '请重新准备 ENV。'}`);
  }

  async preflightLightingBake(document: SceneDocument, signal?: AbortSignal): Promise<LightingBakePreflight> {
    signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    this.assertSkyboxReadyForBake();
    if (this.lightingBakeRunning) throw new Error('请等待当前烘焙任务结束，再检查预算。');
    if (this.dependencies.readiness.activeModelLoadProgress.size || this.environmentRuntime.getSnapshot().phase === 'loading'
      || [...this.dependencies.assets.models.values()].some(model => model.externalScriptStarting || model.cancelLoad)) throw new Error('请等待全部模型与参数几何生成完成后再检查预算。');
    const api = typeof window !== 'undefined' ? window.editorApi : undefined;
    if (!api?.lightingBakeResourceBudget) throw new Error('轻量烘焙检查需要更新后的桌面编辑器。');
    this.lightingBakeRunning = true;
    this.releasePaintingLineStaticBatchesForLightingBake();
    try {
      const { awaitLightingTaskStep } = await import('../lightingBakeTask.ts');
      await awaitLightingTaskStep(this.lightingRuntime.whenReady(), signal);
      this.lightingRuntime.markDirty('bake-preflight');
      const budget = await awaitLightingTaskStep(api.lightingBakeResourceBudget(), signal);
      return await this.lightingRuntime.inspectBakeAdmission(budget, signal);
    } finally { this.lightingBakeRunning = false; }
  }

  /** 后台任务只读取稳定快照；结果仍匹配当前场景后才应用，文档提交由编辑器事务负责。 */
  async bakeLighting(document: SceneDocument, signal?: AbortSignal, progress?: (message: string, fraction?: number, phase?: string) => void): Promise<SceneLightingBakeSnapshot> {
    signal = signal ? AbortSignal.any([signal, this.lifetime.signal]) : this.lifetime.signal;
    signal.throwIfAborted();
    this.assertSkyboxReadyForBake();
    if (this.lightingBakeRunning) throw new Error('已有光照烘焙正在进行。');
    if (this.dependencies.effects.poiEffectRuntime.isDayNightCycleActive()) throw new Error('昼夜周期正在改变照明，请先停用昼夜组件或关闭允许昼夜周期，再烘焙间接光。');
    if (this.dependencies.readiness.activeModelLoadProgress.size || this.environmentRuntime.getSnapshot().phase === 'loading'
      || [...this.dependencies.assets.models.values()].some(model => model.externalScriptStarting || model.cancelLoad)) {
      throw new Error('请等待全部模型与参数几何生成完成后再烘焙。');
    }
    const api = typeof window !== 'undefined' ? window.editorApi : undefined;
    if (!api?.lightingBakeStream || !api.lightingBakeResourceBudget) throw new Error('有界烘焙需要更新后的桌面编辑器；Viewer 仅使用已生成资源。');
    const jobId = crypto.randomUUID();
    const signature = getSceneLightingBakeSignature(document);
    const check = () => {
      signal?.throwIfAborted();
      if (getSceneLightingBakeSignature(this.dependencies.document.shadowDocument ?? document) !== signature) throw new Error('烘焙期间静态场景已变化，候选结果未提交。');
    };
    let unsubscribe: (() => void) | null = api.onLightingBakeProgress(event => {
      if (!this.updatesStopped && !signal?.aborted && event.jobId === jobId) progress?.(event.message, event.progress, event.phase);
    });
    const releaseProgress = () => { const release = unsubscribe; unsubscribe = null; release?.(); };
    const cancel = () => {
      runSceneRuntimeCleanup(this.context, '烘焙进度订阅', releaseProgress);
      void api.cancelLightingBake(jobId).catch(error => Reflect.apply(this.context.pushLog, this.context.callbackReceiver, ['取消后台烘焙失败：' + String(error)]));
    };
    signal?.addEventListener('abort', cancel, { once: true });
    this.lightingBakeRunning = true;
    this.releasePaintingLineStaticBatchesForLightingBake();
    let applied = false, uploadStarted = false, uploadFinished = false;
    try {
      check();
      const [
        { awaitLightingTaskStep },
        { assertLightingBakePreflight },
        { captureLightingEnvironment },
        { createLightingCaptureStream },
        { captureLightingInputWithMetrics },
      ] = await Promise.all([
        import('../lightingBakeTask.ts'),
        import('../../../../electron/shared/sceneLightingBakePreflight.ts'),
        import('../lightingRuntimeCapture.ts'),
        import('../lightingBakeStream.ts'),
        import('../lightingCaptureMetrics.ts'),
      ]);
      check();
      await awaitLightingTaskStep(this.environmentRuntime.syncLighting(getSceneLightingConfig(document).shadows), signal);
      this.lightingRuntime.sync(document);
      await awaitLightingTaskStep(this.lightingRuntime.whenReady(), signal);
      this.dependencies.telemetry.motionStaticBatchRuntime.setSuspended(true);
      this.lightingRuntime.markDirty('bake-capture');
      const budget = await awaitLightingTaskStep(api.lightingBakeResourceBudget(), signal); check();
      const admission = await this.lightingRuntime.inspectBakeAdmission(budget, signal);
      assertLightingBakePreflight(admission); check();
      const header = { version: 1 as const, jobId, signature, sceneName: document.name,
        settings: getSceneLightingConfig(document).bake, ...captureLightingEnvironment(this.context.scene, document) };
      const begun = await api.lightingBakeStream({ kind: 'begin', header, preflight: admission });
      uploadStarted = true; check();
      if (!begun.budget) throw new Error('烘焙任务没有返回资源预算。');
      const stream = createLightingCaptureStream(header, begun.budget, command => api.lightingBakeStream(command), signal);
      const captured = await captureLightingInputWithMetrics(sample => this.lightingRuntime.captureBakeInput(jobId, signal, message => {
        sample(); progress?.(message, 0, 'preparing');
      }, stream), signal);
      const input = { ...captured.value, captureMetrics: captured.metrics };
      check();
      if (lightingContentHash([header.lights, header.environment]) !== lightingContentHash([input.lights, input.environment])) throw new Error('捕获期间实际光照已变化，候选未提交。');
      const reply = await awaitLightingTaskStep(api.lightingBakeStream({ kind: 'finish', jobId, signature,
        geometrySignature: input.geometrySignature!, captureMetrics: captured.metrics }), signal);
      uploadFinished = true;
      const result = reply.result;
      if (!result) throw new Error('烘焙任务没有返回有效结果。');
      check();
      progress?.('光照已生成，正在应用材质并等待画面就绪…', 0.98, 'applying');
      await this.lightingRuntime.applySnapshot(result, signal, async () => {
        await waitForSceneRenderReady(this.context.scene, signal);
        check();
        const validationErrors = this.shadowRuntime.getHybridMetrics().validationErrors;
        if (validationErrors?.length) throw new Error(validationErrors.join('；'));
      });
      applied = true;
      return result;
    } catch (error) {
      if (uploadStarted && !uploadFinished) {
        try { await api.lightingBakeStream({ kind: 'abort', jobId, ...(signal?.aborted ? {} : { error: error instanceof Error ? error.message : String(error) }) }); }
        catch (cleanupError) { Reflect.apply(this.context.pushLog, this.context.callbackReceiver, ['烘焙捕获清理失败：' + String(cleanupError)]); }
      }
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
      runSceneRuntimeCleanup(this.context, '烘焙进度订阅', releaseProgress);
      this.lightingBakeRunning = false;
      if (!applied && !this.updatesStopped) this.lightingRuntime.sync(this.dependencies.document.shadowDocument ?? document);
    }
  }

  /** 事务式加载候选环境；成功前保留当前有效环境。 */
  applyEnvironment(
    environment: SceneEnvironmentSettings,
    options: SceneEnvironmentApplyOptions,
  ): Promise<EnvironmentApplyResult> {
    if (this.updatesStopped) return Promise.reject(new DOMException('环境事务已取消。', 'AbortError'));
    this.dependencies.readiness.modelStatisticsEnvironmentSourceUrl = environment.activeVariantUrl;
    this.dependencies.readiness.invalidateModelStatistics();
    return this.environmentRuntime.apply(environment, options);
  }

  /** 返回环境根节点供临时 Gizmo 调整；旧版摆放环境不开放该入口。 */
  getEnvironmentGizmoTarget(): TransformNode | null {
    return this.environmentRuntime.getGizmoTarget();
  }

  /** 返回当前环境的世界包围盒，供聚焦与 Inspector 摘要使用。 */
  getEnvironmentWorldBounds(): EnvironmentWorldBounds | null {
    return this.environmentRuntime.getWorldBounds();
  }

  getOpeningEnvironmentSnapshot() {
    return this.environmentRuntime.getOpeningEnvironmentSnapshot();
  }

  /** 切换环境调整态的静态矩阵冻结与辅助包围框。 */
  setEnvironmentAdjustmentActive(active: boolean): void {
    this.environmentRuntime.setAdjustmentActive(active);
  }

  /**
   * 环境 GLB 使用独立并发窗口和会话级源缓存。
   * 避免 20 MB 厂区底座与设备模型抢同一条 4 路队列，同场景再次打开时不再重复 Draco/PNG 解析。
   */
  public async loadEnvironmentAssetContainer(
    rootUrl: string,
    fileName: string,
    loadSignal?: AbortSignal,
    onProgress?: (event: ISceneLoaderProgressEvent) => void,
  ): Promise<AssetContainer> {
    const originalLoadSignal = loadSignal;
    loadSignal = loadSignal ? AbortSignal.any([loadSignal, this.lifetime.signal]) : this.lifetime.signal;
    loadSignal.throwIfAborted();
    const traceScope = this.dependencies.readiness.loadDiagnostics.captureTrace();
    if (originalLoadSignal) this.environmentTraceScopes.set(originalLoadSignal, traceScope);
    const trace = this.dependencies.readiness.loadDiagnostics.createAssetTrace(traceScope);
    const loadSequence = this.dependencies.readiness.beginModelLoadProgressUnit(fileName);
    const queuedAt = readRuntimeTimestampMs();
    const diagnosticContext = { resource: fileName, resourceOrdinal: trace?.resourceOrdinal };
    const queueToken = this.dependencies.readiness.loadDiagnostics.beginTraceTask('environmentQueue', diagnosticContext, traceScope);
    try {
      const container = await this.environmentLoadScheduler.run(
        () => {
          queueToken?.end();
          this.dependencies.readiness.loadDiagnostics.record('environmentQueue', readRuntimeTimestampMs() - queuedAt);
          return this.environmentAssetCache.acquireWorkingContainer({
          cacheKey: `${rootUrl}${fileName}`,
          scene: this.context.scene,
          loadSource: () => this.dependencies.readiness.loadDiagnostics.measureAsync('environmentReadDecode', () => SceneLoader.LoadAssetContainerAsync(rootUrl, fileName, this.context.scene, (event) => {
            if (this.updatesStopped || loadSignal?.aborted) return;
            this.dependencies.readiness.updateModelLoadProgressUnit(loadSequence, event);
            onProgress?.(event);
          }), diagnosticContext, traceScope),
          onClone: (ms, failed) => this.dependencies.readiness.loadDiagnostics.record('environmentClone', ms, failed, fileName),
          trace,
        });
        },
        loadSignal,
      );
      if (this.updatesStopped || loadSignal.aborted) {
        container.dispose();
        throw new DOMException('环境加载已取消。', 'AbortError');
      }
      this.environmentLoadProgressUnits.set(container, loadSequence);
      return container;
    } catch (error) {
      queueToken?.end(error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'error',
        error instanceof Error && error.name === 'AbortError' ? 'aborted' : 'operation-failed');
      this.dependencies.readiness.settleModelLoadProgressUnit(loadSequence);
      throw error;
    }
  }

  /** 等待环境材质/纹理就绪，并确认环境已实际进入一帧场景渲染。 */
  public waitForEnvironmentRenderReady(loadSignal?: AbortSignal): Promise<void> {
    const scope = loadSignal && this.environmentTraceScopes.has(loadSignal)
      ? this.environmentTraceScopes.get(loadSignal)! : this.dependencies.readiness.loadDiagnostics.captureTrace();
    loadSignal = loadSignal ? AbortSignal.any([loadSignal, this.lifetime.signal]) : this.lifetime.signal;
    return this.dependencies.readiness.loadDiagnostics.measureAsync('environmentRenderReady', () => waitForSceneRenderReady(this.context.scene, loadSignal), undefined, scope);
  }

  /** 成功、失败或取消都只结算一次环境加载单元。 */
  public settleEnvironmentAssetContainerLoad(container: AssetContainer): void {
    const loadSequence = this.environmentLoadProgressUnits.get(container);
    if (loadSequence === undefined) return;
    this.environmentLoadProgressUnits.delete(container);
    this.dependencies.readiness.settleModelLoadProgressUnit(loadSequence);
  }
  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeShadowRuntime(): void {
    this.shadowRuntime = new SceneShadowRuntime(this.context.scene);
    this.shadowRuntime.setCacheInvalidationMode(this.lightingOptimizationOptions.shadowCache);
    this.transmissionRuntime = new SceneTransmissionRuntime(this.context.scene);
    this.mobileBlobShadowRuntime = new MobileBlobShadowRuntime(this.context.scene);
  }

  /** 离线光照烘焙前还原被静态合批接管的涂装线源网格，保证烘焙节点键与 UV 绑定完整。 */
  private releasePaintingLineStaticBatchesForLightingBake(): void {
    let released = false;
    for (const model of this.dependencies.assets.models.values()) {
      if (!model.paintingLineStaticBatch) continue;
      model.paintingLineStaticBatch.dispose();
      model.paintingLineStaticBatch = null;
      model.meshes = [...new Set(model.contentRoot.getChildMeshes(false))]
        .filter((mesh) => !mesh.isDisposed() && !mesh.metadata?.lightingDerived && !mesh.metadata?.digitalTwinEffectProxy);
      released = true;
    }
    if (released) {
      this.dependencies.readiness.invalidateModelStatistics();
      this.lightingRuntime?.markDirty('painting-line-static-batch-released-for-bake');
    }
  }

  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeAppearanceRuntime(): void {
    this.appearanceRuntime = new SceneAppearanceRuntime(this.context.scene);
    const ssrRuntime = new SceneSsrRuntime(
      this.context.scene,
      () => this.appearanceRuntime.handleUpstreamPipelineRecreated(),
    );
    this.appearanceRuntime.attachSsrRuntime(ssrRuntime);
  }

  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeLightRigRuntime(): void {
    this.lightRigRuntime = new SceneLightRigRuntime(this.context.scene);
  }

  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeSkyboxRuntime(): void {
    this.skyboxRuntime = new SceneSkyboxRuntime(this.context.scene, this.context.pushLog, state => {
      if (this.updatesStopped) return;
      this.observeSkyboxTrace(state);
      this.dependencies.readiness.notifyModelLoadProgressChanged();
    });
  }

  private syncSkyboxTarget(target: Parameters<SceneSkyboxRuntime['sync']>[0]): void {
    if (this.updatesStopped) return;
    this.skyboxOperationScope = this.dependencies.readiness.loadDiagnostics.captureTrace();
    this.skyboxRuntime.sync(target);
    // 同源在途复用会直接return，不产生readiness事件；本次消费者仍有真实等待边界。
    this.observeSkyboxTrace(this.skyboxRuntime.getReadiness());
  }

  endProjectOpenSkyboxTrace(outcome: ProjectOpenSpanOutcome, code?: ProjectOpenTraceCode): void {
    this.skyboxOperationScope = null;
    if (outcome === 'ok') return;
    this.skyboxTrace?.token.end(outcome, code); this.skyboxTrace = null;
  }

  private observeSkyboxTrace(state: ReturnType<SceneSkyboxRuntime['getReadiness']>): void {
    const scope = this.skyboxOperationScope;
    if (state.phase === 'loading') {
      if (this.skyboxTrace && (this.skyboxTrace.sourceUrl !== state.sourceUrl || (scope !== null && this.skyboxTrace.scope !== scope))) {
        this.skyboxTrace.token.end('stale', 'scene-stale'); this.skyboxTrace = null;
      }
      if (!this.skyboxTrace) {
        const token = this.dependencies.readiness.loadDiagnostics.beginTraceTask('skyboxReady', undefined, scope);
        if (token) this.skyboxTrace = { token, sourceUrl: state.sourceUrl, scope };
      }
    } else if (this.skyboxTrace) {
      this.skyboxTrace.token.end(state.phase === 'error' ? 'error' : state.phase === 'idle' ? 'skipped' : 'ok',
        state.phase === 'error' ? 'operation-failed' : state.phase === 'idle' ? 'not-applicable' : undefined);
      this.skyboxTrace = null;
    }
  }

  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeEnvironmentRuntime(): void {
    this.environmentRuntime = new SceneEnvironmentRuntime(this.context.scene, {
      withBuildingEffectMutation: mutate => {
        // 环境切换材质、阴影或透明度前释放入场覆盖，避免保留旧外观或旧材质引用。
        if (this.dependencies.effects.modelEntranceIncludesEnvironment && this.dependencies.effects.modelEntranceRuntime.isActive) this.dependencies.effects.cancelModelEntrance();
        this.dependencies.effects.poiEffectRuntime.withTargetMutation(ENVIRONMENT_EFFECT_TARGET_ID, mutate);
      },
      // 环境底座模型与场景模型并行加载，作为独立进度单元合并进同一份加载快照。
      loadAssetContainer: (rootUrl, fileName, signal) => {
        return this.loadEnvironmentAssetContainer(rootUrl, fileName, signal);
      },
      waitForRenderReady: (signal) => this.waitForEnvironmentRenderReady(signal),
      onAssetContainerSettled: (container) => this.settleEnvironmentAssetContainerLoad(container),
      onSnapshot: snapshot => {
        if (this.updatesStopped) return;
        this.context.notifyEnvironmentSnapshot(snapshot);
        this.dependencies.readiness.invalidateModelStatistics();
        this.lightingRuntime?.markDirty('environment-snapshot');
      },
      pushLog: this.context.pushLog,
    });
  }

  private async waitForSkyboxEnvironmentReady(signal: AbortSignal, timeoutMs = 15_000): Promise<void> {
    signal.throwIfAborted();
    if (this.skyboxRuntime.getReadiness().phase !== 'loading') return;
    const deadline = Date.now() + timeoutMs;
    while (!this.updatesStopped && this.skyboxRuntime.getReadiness().phase === 'loading') {
      signal.throwIfAborted();
      if (Date.now() >= deadline) return;
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        }, 16);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    signal.throwIfAborted();
  }

  /** 统一捕获或原地校验全部非生成货物来源快照（双模式共用单份字段序列，消除重复样板并保持零临时对象比对）。 */
  private syncNonCargoTokens(
    document: SceneDocument,
    envSurfaces: readonly { key: string; mesh: AbstractMesh }[],
    envSource: { sourceUrl: string; sourcePath?: string; assetRevision?: string | null } | null,
    expected: readonly unknown[] | null,
  ): unknown[] | boolean {
    const out: unknown[] | null = expected ? null : [];
    let cursor = 0;
    const step = (v: unknown): boolean => {
      if (out) { out.push(v); return true; }
      return cursor < expected!.length && expected![cursor++] === v;
    };
    const deps = this.dependencies;
    if (!(
      step(document)
      && step(envSurfaces)
      && step(envSurfaces.length)
      && step(envSource?.sourceUrl ?? null)
      && step(envSource?.sourcePath ?? null)
      && step(envSource?.assetRevision ?? null)
      && step(deps.assets.models.size)
    )) return false;
    for (const [id, m] of deps.assets.models) {
      if (!(step(id) && step(m) && step(m.loadToken) && step(m.meshes) && step(m.meshes.length) && step(m.modelArrayBatch))) return false;
    }
    if (!step(deps.variants.modelArrayParameterVariants.size)) return false;
    for (const [key, v] of deps.variants.modelArrayParameterVariants) {
      if (!(step(key) && step(v.representativeEntityId) && step(v.model) && step(v.model.meshes))) return false;
    }
    if (!step(deps.outputs.spawnedDeviceModels.size)) return false;
    for (const [id, m] of deps.outputs.spawnedDeviceModels) {
      if (!(step(id) && step(m) && step(m.loadToken) && step(m.meshes))) return false;
    }
    if (!step(deps.presentation.meshes.size)) return false;
    for (const [id, mesh] of deps.presentation.meshes) {
      if (!(step(id) && step(mesh))) return false;
    }
    const uniqueBatches = new Set(deps.arrays.modelArrayBatchByMeshUniqueId.values());
    if (!step(uniqueBatches.size)) return false;
    for (const batch of uniqueBatches) {
      if (!(step(batch) && step(batch.getLightingInstances().length))) return false;
    }
    if (!step(deps.fetch.locatorFetchRuntimes.size)) return false;
    for (const [id, runtime] of deps.fetch.locatorFetchRuntimes) {
      const active = runtime.getActiveBatchMeshes();
      if (!(step(id) && step(active.length))) return false;
      for (let i = 0; i < active.length; i += 1) if (!step(active[i])) return false;
    }
    for (const [key, owner] of deps.outputs.generatedOutputOwners) {
      if (isControlledGeneratedCargoOwner(owner)) continue;
      if (!(step(key) && step(owner) && step(owner.output) && step(owner.activeTargetSignature))) return false;
    }
    return out ?? cursor === expected!.length;
  }

  private captureLightingFastPathBaseline(
    document: SceneDocument,
    sources: readonly LightingRuntimeSource[],
    environmentSurfaces: readonly { key: string; mesh: AbstractMesh }[],
    environmentSource: { sourceUrl: string; sourcePath?: string; assetRevision?: string | null } | null,
  ): void {
    this.pendingLightingAddedMeshes.clear();
    this.pendingLightingRemovedMeshes.clear();
    const nonCargoTokens = this.syncNonCargoTokens(document, environmentSurfaces, environmentSource, null) as unknown[];

    const cargoOwners = new Map<string, CargoOwnerBaselineEntry>();
    const cargoMeshes = new Set<AbstractMesh>();
    for (const [key, owner] of this.dependencies.outputs.generatedOutputOwners) {
      if (!isControlledGeneratedCargoOwner(owner)) continue;
      const meshes = new Set<AbstractMesh>();
      collectOwnerActiveMeshes(owner, meshes);
      for (const mesh of meshes) cargoMeshes.add(mesh);
      cargoOwners.set(key, {
        owner,
        output: owner.output,
        activeTargetSignature: owner.activeTargetSignature,
        sources: [],
        meshes,
      });
    }

    const baseNonCargoSources: LightingRuntimeSource[] = [];
    for (let index = 0; index < sources.length; index += 1) {
      const source = sources[index];
      const ownerKey = resolveCargoOwnerKey(source.entry.entityId, cargoOwners);
      if (ownerKey !== null) {
        const entry = cargoOwners.get(ownerKey)!;
        entry.sources.push(source);
        entry.meshes.add(source.mesh);
        cargoMeshes.add(source.mesh);
      } else {
        baseNonCargoSources.push(source);
      }
    }

    const sceneMeshes = this.context.scene.meshes;
    let nonCargoTailMesh: AbstractMesh | null = null;
    let nonCargoTailIndex = -1;
    for (let index = sceneMeshes.length - 1; index >= 0; index -= 1) {
      const mesh = sceneMeshes[index];
      if (!mesh || mesh.isDisposed() || cargoMeshes.has(mesh) || isGeneratedCargoMeshMetadata(mesh) || isIgnorableMeshLifecycleEvent(mesh)) {
        continue;
      }
      nonCargoTailMesh = mesh;
      nonCargoTailIndex = index;
      break;
    }

    this.lightingFastPathBaseline = {
      lastEmittedSources: sources,
      nonCargoTokens,
      baseNonCargoSources,
      cargoOwners,
      cargoMeshes,
      nonCargoTailMesh,
      nonCargoTailIndex,
    };
  }

  /**
   * 受控生成货物轻量增量收集：
   * 仅当全部结构变更被证明局限于受控动态生成货物实例集合时复用静态/环境基线快照，
   * 跳过 4 万+ 静态与环境网格全量重扫；任何未知变更一律返回 null 安全回退完整收集。
   */
  private tryCollectGeneratedCargoDelta(
    previousSources: readonly LightingRuntimeSource[],
  ): GeneratedCargoDeltaResult | null {
    const baseline = this.lightingFastPathBaseline;
    const document = this.dependencies.document.shadowDocument;
    if (!baseline || !document || baseline.lastEmittedSources !== previousSources) return null;
    const envSurfaces = this.environmentRuntime.getLightingSurfaces();
    const envSource = this.environmentRuntime.getLightingSourceReference();
    if (this.syncNonCargoTokens(document, envSurfaces, envSource, baseline.nonCargoTokens) !== true) return null;

    const currentCargoOwners = new Map<string, GeneratedOutputOwnerRuntimeEntry>();
    const currentCargoMeshToOwnerKey = new Map<AbstractMesh, string>();
    const currentOwnerMeshes = new Map<string, Set<AbstractMesh>>();
    for (const [key, owner] of this.dependencies.outputs.generatedOutputOwners) {
      if (!isControlledGeneratedCargoOwner(owner)) continue;
      currentCargoOwners.set(key, owner);
      const meshes = new Set<AbstractMesh>();
      collectOwnerActiveMeshes(owner, meshes);
      currentOwnerMeshes.set(key, meshes);
      for (const mesh of meshes) currentCargoMeshToOwnerKey.set(mesh, key);
    }

    const dirtyCargoOwnerKeys = new Set<string>();
    const acceptAddedMesh = (mesh: AbstractMesh | null | undefined): boolean => {
      if (!mesh || mesh.isDisposed() || isIgnorableMeshLifecycleEvent(mesh)) return true;
      const ownerKey = currentCargoMeshToOwnerKey.get(mesh);
      if (ownerKey !== undefined) {
        if (!baseline.cargoMeshes.has(mesh)) dirtyCargoOwnerKeys.add(ownerKey);
        return true;
      }
      return isGeneratedCargoMeshMetadata(mesh);
    };
    for (const mesh of this.pendingLightingAddedMeshes) if (!acceptAddedMesh(mesh)) return null;
    for (const mesh of this.pendingLightingRemovedMeshes) {
      if (!isIgnorableMeshLifecycleEvent(mesh) && !baseline.cargoMeshes.has(mesh) && !isGeneratedCargoMeshMetadata(mesh)) {
        return null;
      }
    }

    // Babylon 9.12 onNewMeshAddedObservable 为异步派发；经尾部非货物锚点 O(1) 定位核查同步 push 尾部网格。
    const sceneMeshes = this.context.scene.meshes;
    let nextAnchorIndex = -1;
    if (baseline.nonCargoTailMesh) {
      if (baseline.nonCargoTailMesh.isDisposed()) return null;
      const maxShift = Math.min(baseline.nonCargoTailIndex, this.pendingLightingRemovedMeshes.size);
      for (let offset = 0; offset <= maxShift; offset += 1) {
        const idx = baseline.nonCargoTailIndex - offset;
        if (idx >= 0 && idx < sceneMeshes.length && sceneMeshes[idx] === baseline.nonCargoTailMesh) {
          nextAnchorIndex = idx;
          break;
        }
      }
      if (nextAnchorIndex < 0) return null;
    }
    const tailStart = nextAnchorIndex + 1;
    if (sceneMeshes.length - tailStart > 512) return null;
    for (let i = tailStart; i < sceneMeshes.length; i += 1) if (!acceptAddedMesh(sceneMeshes[i])) return null;

    const removed: LightingRuntimeSource[] = [];
    const changedOwners: Array<[string, GeneratedOutputOwnerRuntimeEntry]> = [];
    const nextCargoOwners = new Map<string, CargoOwnerBaselineEntry>();
    const nextCargoMeshes = new Set<AbstractMesh>();

    for (const [key, prev] of baseline.cargoOwners) {
      if (!currentCargoOwners.has(key)) removed.push(...prev.sources);
    }
    for (const [key, owner] of currentCargoOwners) {
      const prev = baseline.cargoOwners.get(key);
      const latestMeshes = currentOwnerMeshes.get(key)!;
      let unchanged = Boolean(
        prev
        && prev.owner === owner
        && prev.output === owner.output
        && prev.activeTargetSignature === owner.activeTargetSignature
        && !dirtyCargoOwnerKeys.has(key)
        && prev.meshes.size === latestMeshes.size,
      );
      if (unchanged && prev) {
        for (const mesh of latestMeshes) {
          if (!prev.meshes.has(mesh)) { unchanged = false; break; }
        }
      }
      if (unchanged && prev) {
        nextCargoOwners.set(key, prev);
        for (const mesh of prev.meshes) nextCargoMeshes.add(mesh);
      } else {
        if (prev) removed.push(...prev.sources);
        changedOwners.push([key, owner]);
      }
    }

    const added: LightingRuntimeSource[] = [];
    if (changedOwners.length > 0) {
      const models: Array<[string, ModelRuntimeEntry]> = [];
      const primitiveMeshes = new Map<string, AbstractMesh>();
      const batches = new Set<EntityArrayThinInstanceBatch>();
      const sourceOwners = new Map<string, LightingSourceOwner>();
      const batchOwners = new Map<EntityArrayThinInstanceBatch, LightingBatchOwner>();
      appendGeneratedLightingSources(document, changedOwners, { models, primitiveMeshes, batches, sourceOwners, batchOwners });

      // 局部 scopedScene 避免对真实 scene.meshes 做 4 万+ 全表扫描及清空真实 scene 的环境缓存。
      const scopedMeshes: AbstractMesh[] = [];
      for (const [key] of changedOwners) {
        for (const mesh of currentOwnerMeshes.get(key) ?? []) {
          if (!mesh.isDisposed() && sceneMeshes.lastIndexOf(mesh) >= 0) scopedMeshes.push(mesh);
        }
      }
      const collected = collectLightingRuntimeSources({
        scene: { meshes: scopedMeshes } as unknown as Scene,
        document,
        models,
        primitiveMeshes,
        environment: [],
        environmentSource: null,
        batches,
        sourceOwners,
        batchOwners,
        resolveBatchSource: (batch, id, source) =>
          this.dependencies.telemetry.motionStaticBatchRuntime.getSourceMeshForEntity(batch, id) ?? source,
        isModelMeshRenderSuppressed: mesh =>
          this.dependencies.telemetry.motionStaticBatchRuntime.isSuspended(mesh)
          || isPaintingLineCarrierSourceMeshSuppressed(mesh),
        getMotionTargets: model => this.dependencies.telemetry.specializedTelemetryRuntime.getLightingMotionNodes(model),
        readEntityId: () => null,
      }, { contextAssembly: this.lightingContextAssemblyMode });

      const sourcesByOwner = new Map<string, LightingRuntimeSource[]>(changedOwners.map(([key]) => [key, []]));
      for (const source of collected) {
        added.push(source);
        const ownerKey = resolveCargoOwnerKey(source.entry.entityId, sourcesByOwner);
        if (ownerKey !== null) sourcesByOwner.get(ownerKey)!.push(source);
      }
      for (const [key, owner] of changedOwners) {
        const ownerMeshes = currentOwnerMeshes.get(key) ?? new Set<AbstractMesh>();
        const ownerSources = sourcesByOwner.get(key) ?? [];
        for (const source of ownerSources) ownerMeshes.add(source.mesh);
        for (const mesh of ownerMeshes) nextCargoMeshes.add(mesh);
        nextCargoOwners.set(key, {
          owner,
          output: owner.output,
          activeTargetSignature: owner.activeTargetSignature,
          sources: ownerSources,
          meshes: ownerMeshes,
        });
      }
    }

    this.pendingLightingAddedMeshes.clear();
    this.pendingLightingRemovedMeshes.clear();

    const nextSources = added.length === 0 && removed.length === 0
      ? (baseline.lastEmittedSources as LightingRuntimeSource[])
      : (() => {
        const merged = baseline.baseNonCargoSources.slice();
        for (const entry of nextCargoOwners.values()) merged.push(...entry.sources);
        return merged;
      })();

    baseline.cargoOwners = nextCargoOwners;
    baseline.cargoMeshes = nextCargoMeshes;
    baseline.lastEmittedSources = nextSources;
    baseline.nonCargoTailIndex = nextAnchorIndex;

    return {
      sources: nextSources,
      added,
      removed,
      allDynamicGeneratedCargo:
        removed.every(s => s.entry.mobility === 'dynamic')
        && added.every(s => s.entry.mobility === 'dynamic'),
    };
  }

  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeLightingRuntime(): void {
    this.detachLightingFastPathObservers();
    this.lightingMeshAddedObserver = this.context.scene.onNewMeshAddedObservable?.add(mesh => {
      if (this.updatesStopped || this.disposed) return;
      this.pendingLightingRemovedMeshes.delete(mesh);
      this.pendingLightingAddedMeshes.add(mesh);
    }) ?? null;
    this.lightingMeshRemovedObserver = this.context.scene.onMeshRemovedObservable?.add(mesh => {
      if (this.updatesStopped || this.disposed) return;
      if (!this.pendingLightingAddedMeshes.delete(mesh)) {
        this.pendingLightingRemovedMeshes.add(mesh);
      }
    }) ?? null;
    this.lightingRuntime = new SceneLightingRuntime(this.context.scene, {
      environmentBatching: this.lightingOptimizationOptions.environmentBatching,
      waitForEnvironmentReady: signal => this.waitForSkyboxEnvironmentReady(signal),
      canDeferPreparationClassification: () => this.context.canDeferPreparationClassification?.() === true
        && this.dependencies.readiness.loadDiagnostics.hasPendingAssetWork(),
      tryCollectGeneratedCargoDelta: previousSources => this.tryCollectGeneratedCargoDelta(previousSources),
      getSources: () => {
        const document = this.dependencies.document.shadowDocument;
        if (!document) {
          this.lightingFastPathBaseline = null;
          return [];
        }
        let token: ProjectOpenSpanToken | null = null;
        try {
          const diagnostics = this.dependencies.readiness.loadDiagnostics;
          const scope = diagnostics.captureTrace();
          if (scope?.recorder.context.detail === 'assets') {
            token = diagnostics.beginTraceTask('lightingClassificationSources', undefined, scope);
          }
        } catch { /* 诊断失败时继续分类取源。 */ }
        let failed = true;
        try {
          const models: Array<[string, ModelRuntimeEntry]> = [...this.dependencies.assets.models];
          for (const variant of this.dependencies.variants.modelArrayParameterVariants.values()) models.push([variant.representativeEntityId, variant.model]);
          for (const entry of this.dependencies.outputs.spawnedDeviceModels) models.push(entry);
          const primitiveMeshes = new Map<string, AbstractMesh>(this.dependencies.presentation.meshes);
          const batches = new Set(this.dependencies.arrays.modelArrayBatchByMeshUniqueId.values());
          const sourceOwners = new Map<string, LightingSourceOwner>();
          const batchOwners = new Map<EntityArrayThinInstanceBatch, LightingBatchOwner>();
          appendGeneratedLightingSources(document, this.dependencies.outputs.generatedOutputOwners, { models, primitiveMeshes, batches, sourceOwners, batchOwners });
          for (const [locatorEntityId, fetchRuntime] of this.dependencies.fetch.locatorFetchRuntimes) {
            const ownerEntityId = document.entities[locatorEntityId] ? locatorEntityId : undefined;
            const ownership: LightingSourceOwner = {
              ...(ownerEntityId ? { ownerEntityId } : {}),
              deviceType: 'cargo',
              parentDynamic: false,
            };
            for (const mesh of fetchRuntime.getActiveBatchMeshes()) {
              const key = `fetch:${locatorEntityId}:${mesh.uniqueId}`;
              primitiveMeshes.set(key, mesh);
              sourceOwners.set(key, ownership);
            }
          }
          const environmentSurfaces = this.environmentRuntime.getLightingSurfaces();
          const environmentSource = this.environmentRuntime.getLightingSourceReference();
          const sources = collectLightingRuntimeSources({ scene: this.context.scene, document, models, primitiveMeshes,
            environment: environmentSurfaces, environmentSource,
            batches, sourceOwners, batchOwners,
            resolveBatchSource: (batch, id, source) => this.dependencies.telemetry.motionStaticBatchRuntime.getSourceMeshForEntity(batch, id) ?? source,
            isModelMeshRenderSuppressed: mesh => (
              this.dependencies.telemetry.motionStaticBatchRuntime.isSuspended(mesh)
              || isPaintingLineCarrierSourceMeshSuppressed(mesh)
            ),
            getMotionTargets: model => this.dependencies.telemetry.specializedTelemetryRuntime.getLightingMotionNodes(model),
            readEntityId: mesh => this.dependencies.selection.readEntityIdFromMesh(mesh),
          }, { contextAssembly: this.lightingContextAssemblyMode });
          this.captureLightingFastPathBaseline(document, sources, environmentSurfaces, environmentSource);
          failed = false;
          return sources;
        } finally {
          try { token?.end(failed ? 'error' : 'ok', failed ? 'operation-failed' : undefined); }
          catch { /* 保留分类取源的原始结果或异常。 */ }
        }
      },
      setShadowRoles: (roles, settings) => this.shadowRuntime.setHybridMeshRoles(roles, settings),
      onBindingsChanged: () => this.dependencies.selection.rebuildModelSelectionOutline(),
      pushLog: this.context.pushLog,
    });
  }

}
