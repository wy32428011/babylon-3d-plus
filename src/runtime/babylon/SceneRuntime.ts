import './babylonSideEffects.js';
import './babylonGltfLoader.js';
import { setSparseMatrixUploadsEnabled } from './thinInstanceSparseUpdates';
import {
  getGpuCapabilityProfile as readGpuCapabilityProfile,
  type GpuCapabilityProfile,
} from './gpuCapabilityProfile';
import { SceneDocumentController } from './scene-runtime/SceneDocumentController';
import { ModelAssetRuntimeController } from './scene-runtime/ModelAssetRuntimeController';
import { ModelParameterBindingController } from './scene-runtime/ModelParameterBindingController';
import { ModelArrayRuntimeController } from './scene-runtime/ModelArrayRuntimeController';
import { ParameterVariantHostPool } from './scene-runtime/ParameterVariantHostPool';
import { EnvironmentAndSkyboxController } from './scene-runtime/EnvironmentAndSkyboxController';
import { ScenePickingAndSelectionController } from './scene-runtime/ScenePickingAndSelectionController';
import { SceneTransformPreviewController } from './scene-runtime/SceneTransformPreviewController';
import { SceneWorldBoundsController } from './scene-runtime/SceneWorldBoundsController';
import { ScenePoiAndEffectsController } from './scene-runtime/ScenePoiAndEffectsController';
import { GeneratedModelOutputController } from './scene-runtime/GeneratedModelOutputController';
import { SceneTelemetryController } from './scene-runtime/SceneTelemetryController';
import { SceneLocatorFetchController } from './scene-runtime/SceneLocatorFetchController';
import { SceneLocatorController } from './scene-runtime/SceneLocatorController';
import { SceneCadReferenceController } from './scene-runtime/SceneCadReferenceController';
import { ScenePatrolAndRoamController } from './scene-runtime/ScenePatrolAndRoamController';
import { SceneTriangleAndReadinessController } from './scene-runtime/SceneTriangleAndReadinessController';
import { SceneMeshPresentationController } from './scene-runtime/SceneMeshPresentationController';
import type { SceneRuntimeContext } from './scene-runtime/SceneRuntimeContext';
import { runSceneRuntimeCleanup } from './scene-runtime/sceneRuntimeCleanup';
import { type SceneLightingBakeSnapshot, type LightingClassificationEntry } from '../../../electron/shared/sceneLightingBakeContract';
import type { SceneModelStatisticsSnapshot } from '../../editor/model/sceneModelStatistics';
import { type SceneModelEntranceSettings } from '../../editor/model/sceneModelEntrance';
import { type SceneSlotInteractionSettings } from '../../editor/model/sceneSlotInteraction';
import type { BabylonFocusOptions } from './createEngine';
import { createStackerFocusView } from './stackerFocusBounds';
import { type AlarmActivation } from './AlarmManagerRuntime';
import type { GeneratedUnitClickHit } from '../../editor/model/clickEventBinding';
import {
  configureLocalBabylonDecoders,
  scheduleLocalBabylonDecoderWarmup,
} from './localDecoderConfiguration';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { TransformComponent } from '../../editor/model/components';
import type { Vector3Data } from '../../editor/model/math';
import { type GroupSpatialInfoResult } from '../../editor/model/groupSpatialInfo';
import type { FetchContainerRecord } from './LocatorFetchRuntime';
import type { RuntimeClock } from '../clock/RuntimeClock';
import { type FetchConfig, type SceneDocument, type SceneEnvironmentSettings } from '../../editor/model/SceneDocument';
import { collectAlarmIndependentEntityIds } from '../../editor/model/alarmManager';
import { collectDigitalTwinEffectTargetIds } from '../../editor/model/digitalTwinEffect';
import { type AutoPatrolMarkerPick } from './EditorAutoPatrolRuntime';
import { type SceneEnvironmentApplyOptions } from './SceneEnvironmentRuntime';
import type { EnvironmentApplyResult, EnvironmentRuntimeSnapshot, EnvironmentWorldBounds } from '../../editor/model/environmentRuntime';
import { type ModelMeasurementResult } from './modelMeasurement';
import type { PublishedAssetCache } from '../assets/publishedAssetCache';
import type { DataPlatformScreenOverlayItem, LocatorRuntimeEntry, SceneRuntimeSyncOptions, SceneRuntimeModelLoadProgress, SceneRuntimePerformanceMetrics } from './scene-runtime/sceneRuntimeTypes';
export type { DataPlatformScreenOverlayItem, ModelRuntimeEntry, GeneratedOutputOwnerRuntimeEntry, ModelGeneratorRuntimeEntry, LocatorRuntimeEntry, SceneRuntimeModelArrayIdentityMode, SceneRuntimeSyncOptions, SceneRuntimeModelLoadProgress, SceneRuntimePerformanceMetrics } from './scene-runtime/sceneRuntimeTypes';

import type { ProjectOpenTraceRecorder, ProjectOpenSpanOutcome, ProjectOpenTraceCode } from '../../../electron/shared/projectOpenTrace.ts';
import {
  getDetachedMaterialCloneMetrics,
} from './cloneDetachedModelMaterial';
import {
  getScriptStartMaterialDirtyGuardMetrics,
  isSceneScriptStartMaterialDirtyGuardEnabled,
  setSceneScriptStartMaterialDirtyGuardEnabled,
} from './ExternalModelScriptRuntime';
import type {
  ClusteredLightingController,
  ClusteredLightingMetrics,
} from './ClusteredLightingController';
import type {
  FrameGraphCompatibilityReport,
  SceneFrameGraphController,
  SceneFrameGraphMetrics,
} from './SceneFrameGraphController';
import type {
  WebGpuSnapshotRenderingController,
  WebGpuSnapshotRenderingMetrics,
} from './WebGpuSnapshotRenderingController';
import type { WebGpuSnapshotRenderingMode } from './viewportBackend';
import type {
  StaticDeviceDataTextureBatchController,
  StaticDeviceDtxMetrics,
} from './StaticDeviceDataTextureBatchController';
import {
  VramBudgetLedger,
  type VramBudgetSnapshot,
} from '../assets/vramBudgetLedger';
import type { AssetContainerVramBreakdown } from '../assets/vramBudgetEstimator';
import type {
  EnvironmentCacheEvictOptions,
  EnvironmentCacheEvictionResult,
} from './environmentAssetContainerCache';
import type { GpuProcessMemoryMetrics } from '../../../electron/ipc/gpuProcessMemoryIpc';
import type { SceneMaterialsWarmupOptions, SceneMaterialsWarmupResult } from './SceneShaderWarmup';
import { resolveLowPowerGpuFromProfile, type SceneSsaoQualityBudget } from './SceneSsaoRuntime';
import type { SceneSsrQualityBudget } from './SceneSsrRuntime';
import {
  readRequestedStaticDtxBatch,
  resolveEffectivePerformancePresetForGpu,
  type LargeScenePerformanceProfileId,
} from './largeScenePerformanceProfile';
import type {
  SceneP2OptimizationMetrics,
  SceneP2OptimizationsBridge,
} from './sceneP2OptimizationsBridge';
import type { SceneGisConfig } from '../../editor/model/sceneGis';
import type {
  GisLayerWorldBounds,
  PickedGeoCoordinateResult,
  SceneGisRuntime,
  SceneGisRuntimeMetrics,
} from './gis/SceneGisRuntime';
import type { GisVectorPickedFeature } from './gis/GisVectorLayerRuntime';
import type {
  GeofenceEvaluationResult,
  GeofenceTransitionEvent,
} from './gis/gisGeofenceEvaluator';

configureLocalBabylonDecoders();

const EMPTY_P2_METRICS: Readonly<SceneP2OptimizationMetrics> = Object.freeze({
  loaded: false,
  spatialGridPvs: null,
  chunkStreaming: null,
  motionMatrixWorker: null,
  externalTileset3D: null,
  optionalDistanceLod: null,
});

/** 各领域相互借用资源；门面协调构造与释放阶段，不维护子控制器的内部清理清单。 */
export class SceneRuntime {
  private readonly lifecycleContext: SceneRuntimeContext;
  private preparationClassificationGate: (() => boolean) | null = null;
  private preparationClassificationEnabled = false;
  private preparationClassificationReleased = false;
  private preparationClassificationSession: string | null = null;
  private scriptStartMaterialDirtyGuardOverride: boolean | null = null;
  private cancelDecoderWarmup: (() => void) | null = null;
  private readonly document: SceneDocumentController;
  private readonly assets: ModelAssetRuntimeController;
  private readonly parameters: ModelParameterBindingController;
  private readonly arrays: ModelArrayRuntimeController;
  private readonly variants: ParameterVariantHostPool;
  private readonly environment: EnvironmentAndSkyboxController;
  private readonly selection: ScenePickingAndSelectionController;
  private readonly transforms: SceneTransformPreviewController;
  private readonly bounds: SceneWorldBoundsController;
  private readonly effects: ScenePoiAndEffectsController;
  private readonly outputs: GeneratedModelOutputController;
  private readonly telemetry: SceneTelemetryController;
  private readonly fetch: SceneLocatorFetchController;
  private readonly locators: SceneLocatorController;
  private readonly cad: SceneCadReferenceController;
  private readonly patrol: ScenePatrolAndRoamController;
  private readonly readiness: SceneTriangleAndReadinessController;
  private readonly presentation: SceneMeshPresentationController;
  private webGpuSnapshotMode: WebGpuSnapshotRenderingMode = 'off';
  private webGpuSnapshotController: WebGpuSnapshotRenderingController | null = null;
  private webGpuSnapshotLoadPromise: Promise<WebGpuSnapshotRenderingController | null> | null = null;
  private clusteredLightingEnabled = false;
  private clusteredLightingController: ClusteredLightingController | null = null;
  private clusteredLightingLoadPromise: Promise<ClusteredLightingController | null> | null = null;
  private frameGraphController: SceneFrameGraphController | null = null;
  private frameGraphLoadPromise: Promise<SceneFrameGraphController | null> | null = null;
  private staticDeviceDtxEnabled = false;
  private activePerformanceProfile: LargeScenePerformanceProfileId = 'fidelity';
  private activeLowPowerGpuOverride: boolean | undefined = undefined;
  private activePerformanceExplicitUrlOverride = false;
  private viewportRenderHeight = 0;
  private governorPostProcessDegradeLevel: 0 | 1 | 2 = 0;
  private spatialGridPvsEnabled = false;
  private staticDeviceDtxController: StaticDeviceDataTextureBatchController | null = null;
  private staticDeviceDtxLoadPromise: Promise<StaticDeviceDataTextureBatchController | null> | null = null;
  private readonly staticDeviceDtxEntityRefs = new Map<string, unknown>();
  private readonly vramBudgetLedger: VramBudgetLedger;
  private sceneVramEstimator: ((scene: Scene) => AssetContainerVramBreakdown) | null = null;
  private sceneVramEstimatorLoading = false;
  /** P2 按需优化桥接实例及加载中 Promise（短命名压缩首屏体积）。 */
  private p2?: SceneP2OptimizationsBridge | null;
  private p2p?: Promise<SceneP2OptimizationsBridge | null> | null;
  /** GIS 运行时（严格按需动态 import，旧场景 0 实例、0 首屏字节）。 */
  private gisRuntime: SceneGisRuntime | null = null;
  private gisRuntimeLoadPromise: Promise<SceneGisRuntime | null> | null = null;
  private desiredGisConfig: SceneGisConfig | null = null;
  private gisPlatformBaseUrl = '';
  /** 可选电子围栏进入/越界回调，供编辑器与发布 Viewer 联动告警或大屏通知。 */
  public onGeofenceEvent: ((event: GeofenceTransitionEvent, result: GeofenceEvaluationResult) => void) | null = null;
  /** 可选 GIS 3D Tiles/矢量包围球变化回调，供视口大视距相机控制器实时同步外延。 */
  public onGisBoundsChanged: ((extentMeters: number) => void) | null = null;
  /** 可选 GeoJSON 可拾取矢量要素命中/清空回调，供只读属性浮卡展示。 */
  public onGisVectorFeaturePicked: ((feature: GisVectorPickedFeature | null) => void) | null = null;
  /** 可选 GPU 能力画像探测完成回调，供发布 Viewer 在实测出 T0 核显时闭环收紧预算。 */
  public onGpuCapabilityProfileReady: ((profile: GpuCapabilityProfile) => void) | null = null;

  constructor(
    private readonly scene: Scene,
    pushLog: (message: string) => void = () => undefined,
    onModelMeasurementChanged: (entityId: string) => void = () => undefined,
    onEnvironmentSnapshot: (snapshot: EnvironmentRuntimeSnapshot) => void = () => undefined,
    onModelLoadProgress?: (progress: SceneRuntimeModelLoadProgress) => void,
    getResourceLoadDiagnostics?: () => ReturnType<PublishedAssetCache['getLoadDiagnostics']> | null,
  ) {
    const owner = () => this;
    const context: SceneRuntimeContext = { scene, pushLog, onModelMeasurementChanged, onModelLoadProgress, getResourceLoadDiagnostics,
      callbackReceiver: owner(),
      canDeferPreparationClassification: () => this.preparationClassificationEnabled
        && !this.preparationClassificationReleased && this.preparationClassificationGate?.() === true,
      isScenePreparing: () => !this.preparationClassificationReleased && this.preparationClassificationGate?.() === true,
      notifyEnvironmentSnapshot: snapshot => onEnvironmentSnapshot(snapshot),
      get onModelStatisticsChanged() { return owner().onModelStatisticsChanged; },
      set onModelStatisticsChanged(callback) { owner().onModelStatisticsChanged = callback; },
      get onAlarmActivated() { return owner().onAlarmActivated; },
      set onAlarmActivated(callback) { owner().onAlarmActivated = callback; },
    };
    this.lifecycleContext = context;
    this.document = new SceneDocumentController(context, {
      get telemetry() { return owner().telemetry; },
      get transforms() { return owner().transforms; },
      get arrays() { return owner().arrays; },
      get selection() { return owner().selection; },
      get readiness() { return owner().readiness; },
      get environment() { return owner().environment; },
      get effects() { return owner().effects; },
      get outputs() { return owner().outputs; },
      get patrol() { return owner().patrol; },
      get presentation() { return owner().presentation; },
      get locators() { return owner().locators; },
      get cad() { return owner().cad; },
      get assets() { return owner().assets; },
      syncGis: (config) => owner().syncSceneGis(config),
    });
    this.assets = new ModelAssetRuntimeController(context, {
      get selection() { return owner().selection; },
      get arrays() { return owner().arrays; },
      get transforms() { return owner().transforms; },
      get presentation() { return owner().presentation; },
      get document() { return owner().document; },
      get locators() { return owner().locators; },
      get telemetry() { return owner().telemetry; },
      get parameters() { return owner().parameters; },
      get readiness() { return owner().readiness; },
      get variants() { return owner().variants; },
      get outputs() { return owner().outputs; },
      get environment() { return owner().environment; }
    });
    this.parameters = new ModelParameterBindingController(context, {
      get presentation() { return owner().presentation; },
      get document() { return owner().document; }
    });
    this.arrays = new ModelArrayRuntimeController(context, {
      get assets() { return owner().assets; },
      get variants() { return owner().variants; },
      get presentation() { return owner().presentation; },
      get readiness() { return owner().readiness; },
      get selection() { return owner().selection; },
      get telemetry() { return owner().telemetry; },
      get bounds() { return owner().bounds; },
      get document() { return owner().document; },
      get transforms() { return owner().transforms; }
    });
    this.variants = new ParameterVariantHostPool(context, {
      get assets() { return owner().assets; },
      get presentation() { return owner().presentation; },
      get arrays() { return owner().arrays; },
      get parameters() { return owner().parameters; },
      get readiness() { return owner().readiness; },
      get locators() { return owner().locators; },
      get selection() { return owner().selection; }
    });
    this.environment = new EnvironmentAndSkyboxController(context, {
      get selection() { return owner().selection; },
      get document() { return owner().document; },
      get readiness() { return owner().readiness; },
      get outputs() { return owner().outputs; },
      get effects() { return owner().effects; },
      get presentation() { return owner().presentation; },
      get assets() { return owner().assets; },
      get telemetry() { return owner().telemetry; },
      get variants() { return owner().variants; },
      get arrays() { return owner().arrays; },
      get fetch() { return owner().fetch; }
    });
    this.selection = new ScenePickingAndSelectionController(context, {
      get document() { return owner().document; },
      get patrol() { return owner().patrol; },
      get presentation() { return owner().presentation; },
      get locators() { return owner().locators; },
      get arrays() { return owner().arrays; },
      get assets() { return owner().assets; },
      get outputs() { return owner().outputs; },
      get effects() { return owner().effects; },
      get environment() { return owner().environment; },
      get telemetry() { return owner().telemetry; }
    });
    this.transforms = new SceneTransformPreviewController(context, {
      get document() { return owner().document; },
      get arrays() { return owner().arrays; },
      get assets() { return owner().assets; },
      get presentation() { return owner().presentation; },
      get environment() { return owner().environment; },
      get locators() { return owner().locators; },
      get cad() { return owner().cad; },
      get outputs() { return owner().outputs; },
      get effects() { return owner().effects; },
      get patrol() { return owner().patrol; },
      get bounds() { return owner().bounds; },
      get telemetry() { return owner().telemetry; }
    });
    this.bounds = new SceneWorldBoundsController(context, {
      get assets() { return owner().assets; },
      get arrays() { return owner().arrays; },
      get document() { return owner().document; },
      get locators() { return owner().locators; },
      get outputs() { return owner().outputs; },
      get cad() { return owner().cad; },
      get presentation() { return owner().presentation; },
      get environment() { return owner().environment; },
      get effects() { return owner().effects; },
      get patrol() { return owner().patrol; },
      get variants() { return owner().variants; }
    });
    this.effects = new ScenePoiAndEffectsController(context, {
      get telemetry() { return owner().telemetry; },
      get outputs() { return owner().outputs; },
      get fetch() { return owner().fetch; },
      get environment() { return owner().environment; },
      get document() { return owner().document; },
      get assets() { return owner().assets; },
      get presentation() { return owner().presentation; },
      get variants() { return owner().variants; },
      get readiness() { return owner().readiness; },
      get bounds() { return owner().bounds; },
      get locators() { return owner().locators; },
      get cad() { return owner().cad; }
    });
    this.outputs = new GeneratedModelOutputController(context, {
      get telemetry() { return owner().telemetry; },
      get presentation() { return owner().presentation; },
      get readiness() { return owner().readiness; },
      get parameters() { return owner().parameters; },
      get assets() { return owner().assets; },
      get selection() { return owner().selection; },
      get document() { return owner().document; },
      get environment() { return owner().environment; }
    });
    this.telemetry = new SceneTelemetryController(context, {
      get arrays() { return owner().arrays; },
      get assets() { return owner().assets; },
      get variants() { return owner().variants; },
      get outputs() { return owner().outputs; },
      get locators() { return owner().locators; },
      get fetch() { return owner().fetch; },
      get bounds() { return owner().bounds; },
      get transforms() { return owner().transforms; },
      get presentation() { return owner().presentation; },
      get patrol() { return owner().patrol; },
      get effects() { return owner().effects; },
      get document() { return owner().document; },
      get selection() { return owner().selection; },
      get environment() { return owner().environment; },
      get readiness() { return owner().readiness; },
      gis: {
        getSceneGisConfig: () => owner().desiredGisConfig ?? owner().document.shadowDocument?.sceneSettings.gis ?? null,
        getGeoJsonGeofencePolygons: () => owner().gisRuntime?.getGeofencePolygons() ?? [],
        onGeofenceEvent: (event, result) => owner().onGeofenceEvent?.(event, result),
      },
    });
    this.fetch = new SceneLocatorFetchController(context, {
      get assets() { return owner().assets; },
      get outputs() { return owner().outputs; },
      get presentation() { return owner().presentation; },
      get document() { return owner().document; },
      get locators() { return owner().locators; },
      get telemetry() { return owner().telemetry; },
      get readiness() { return owner().readiness; }
    });
    this.locators = new SceneLocatorController(context, {
      get outputs() { return owner().outputs; },
      get assets() { return owner().assets; },
      get presentation() { return owner().presentation; },
      get arrays() { return owner().arrays; },
      get document() { return owner().document; },
      get variants() { return owner().variants; },
      get selection() { return owner().selection; },
      get bounds() { return owner().bounds; },
      get fetch() { return owner().fetch; },
      get readiness() { return owner().readiness; },
      get transforms() { return owner().transforms; },
      get telemetry() { return owner().telemetry; }
    });
    this.cad = new SceneCadReferenceController(context, {
      get presentation() { return owner().presentation; },
      get assets() { return owner().assets; },
      get transforms() { return owner().transforms; },
      get document() { return owner().document; }
    });
    this.patrol = new ScenePatrolAndRoamController(context, {
      get effects() { return owner().effects; },
      get document() { return owner().document; }
    });
    this.readiness = new SceneTriangleAndReadinessController(context, {
      get document() { return owner().document; },
      get bounds() { return owner().bounds; },
      get presentation() { return owner().presentation; },
      get assets() { return owner().assets; },
      get variants() { return owner().variants; },
      get arrays() { return owner().arrays; },
      get outputs() { return owner().outputs; },
      get fetch() { return owner().fetch; },
      get environment() { return owner().environment; },
      get selection() { return owner().selection; },
      get effects() { return owner().effects; },
      get transforms() { return owner().transforms; },
      get telemetry() { return owner().telemetry; },
      getGisMetrics: () => owner().getGisRuntimeMetrics(),
      onGpuCapabilityProfileReady: (profile) => owner().onGpuCapabilityProfileReady?.(profile),
    });
    this.presentation = new SceneMeshPresentationController(context, {
      get document() { return owner().document; },
      get effects() { return owner().effects; },
      get transforms() { return owner().transforms; },
      get environment() { return owner().environment; },
      get arrays() { return owner().arrays; },
      get variants() { return owner().variants; },
      get assets() { return owner().assets; },
      get bounds() { return owner().bounds; }
    });
    this.effects.initializeModelEntranceRuntime();
    this.selection.initializeModelSelectionOutlineLayer();
    this.effects.initializePoiEffectRuntime();
    this.environment.initializeShadowRuntime();
    this.environment.initializeAppearanceRuntime();
    this.environment.initializeLightRigRuntime();
    this.presentation.initializeLightMarkerRuntime();
    this.patrol.initializeAutoPatrolMarkerRuntime();
    this.patrol.initializeManualRoamSpawnRuntime();
    this.effects.initializeClickEventBindingRuntime();
    this.effects.initializeAlarmRuntime();
    this.environment.initializeSkyboxRuntime();
    this.environment.initializeEnvironmentRuntime();
    this.telemetry.initializeSpecializedTelemetryRuntime();
    this.telemetry.initializeRobotJointDebugSystem();
    this.telemetry.initializeConveyorSurfaceArrowSystem();
    this.telemetry.initializeStackerMotionArrowSystem();
    this.telemetry.initializeRgvMotionArrowSystem();
    this.telemetry.initializeLiftMotionArrowSystem();
    this.outputs.initializeDeviceSpawnerRuntime();
    this.transforms.initializeGroupTransformPreviewObserver();
    this.arrays.initializeModelArrayVariantRenderSuppressionObserver();
    this.arrays.initializeModelArrayVariantRenderRestoreObserver();
    this.telemetry.initializeTelemetryObserver();
    this.readiness.initializeModelStatisticsMeshAddedObserver();
    this.readiness.initializeModelStatisticsMeshRemovedObserver();
    this.telemetry.moveEffectFrameObserverToEnd();
    this.telemetry.initializeMotionStaticBatchRuntime();
    this.environment.initializeLightingRuntime();
    this.telemetry.captureControlledSceneObservers();
    this.vramBudgetLedger = new VramBudgetLedger();
    this.environment.environmentAssetCache.attachVramBudgetLedger(this.vramBudgetLedger);
    const engine = scene.getEngine?.();
    const isHeadlessNullEngine = !engine
      || engine.constructor?.name === 'NullEngine'
      || (typeof engine.getRenderingCanvas === 'function' && engine.getRenderingCanvas() === null);
    if (!isHeadlessNullEngine) {
      this.cancelDecoderWarmup = scheduleLocalBabylonDecoderWarmup({ includeMeshopt: true });
    }
  }

  isAlarmActive(managerId: string, targetId: string): boolean { return this.effects.isAlarmActive(managerId, targetId); }

  setMotionStaticBatchingEnabled(enabled: boolean): void { return this.telemetry.setMotionStaticBatchingEnabled(enabled); }

  setMotionCrossGeometryBatchingEnabled(enabled: boolean): void { return this.telemetry.setMotionCrossGeometryBatchingEnabled(enabled); }

  beginSceneSession(sessionId: string, recorder?: ProjectOpenTraceRecorder | null): void {
    if (this.document.disposed) return;
    if (sessionId !== this.preparationClassificationSession) {
      this.preparationClassificationSession = sessionId;
      this.preparationClassificationReleased = false;
      this.syncPreparationMaterialDirtyGuard?.();
    }
    if (this.readiness.loadDiagnostics.captureTrace()?.recorder !== recorder) this.environment.endProjectOpenSkyboxTrace('stale', 'scene-stale');
    this.readiness.loadDiagnostics.beginProjectOpenTrace(recorder, sessionId);
    this.telemetry.beginSceneSession(sessionId);
  }

  markProjectOpenAssetsSettled(): void { this.readiness.loadDiagnostics.markProjectOpenAssetsSettled(); }

  getProjectOpenModelAcquisitionFailures(sceneSessionId: string): number | null {
    return this.readiness.loadDiagnostics.getProjectOpenModelAcquisitionFailures(sceneSessionId);
  }

  completeProjectOpenRuntime(outcome: ProjectOpenSpanOutcome = 'ok', code?: ProjectOpenTraceCode): void {
    this.environment.endProjectOpenSkyboxTrace(outcome, code);
    this.readiness.loadDiagnostics.completeProjectOpenRuntime(outcome, code);
  }

  getMotionStaticBatchDiagnostics() { return this.telemetry.getMotionStaticBatchDiagnostics(); }

  registerHostSceneObservers(): void { return this.telemetry.registerHostSceneObservers(); }

  withControlledSceneObservers<T>(initialize: () => T): T { return this.telemetry.withControlledSceneObservers(initialize); }

  handleFetchDriveEvent(fetchConfig: FetchConfig): Promise<void> { return this.fetch.handleFetchDriveEvent(fetchConfig); }

  handleFetchRowSync(rowNumber: number): void { return this.fetch.handleFetchRowSync(rowNumber); }

  setOpeningCameraOwned(owned: boolean): void { return this.effects.setOpeningCameraOwned(owned); }

  prepareModelEntrance(settings: SceneModelEntranceSettings, signal?: AbortSignal): Promise<void> { return this.effects.prepareModelEntrance(settings, signal); }

  startModelEntrance(): void { return this.effects.startModelEntrance(); }

  cancelModelEntrance(): void { return this.effects.cancelModelEntrance(); }

  setModelEntranceVisible(visible: boolean): void { return this.effects.setModelEntranceVisible(visible); }

  isModelEntranceReady(): boolean { return this.effects.isModelEntranceReady(); }

  getModelEntranceSnapshot() { return this.effects.getModelEntranceSnapshot(); }

  async waitForInitialRenderReady(
    signal?: AbortSignal,
    options?: { deferCargoPreload?: boolean; deferGpuCapabilityProbe?: boolean },
  ): Promise<void> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('首帧准备已取消。', 'AbortError'));
    this.preparationClassificationReleased = true;
    this.syncPreparationMaterialDirtyGuard();
    this.environment.lightingRuntime?.finishPreparationClassification();
    return this.readiness.waitForInitialRenderReady(signal, options);
  }

  setDeferCargoPreloadInInitialLoad(enabled: boolean): void {
    this.readiness.setDeferCargoPreloadInInitialLoad(enabled);
  }

  setAssetLoadConcurrency(concurrency: number): void {
    this.assets.setAssetLoadConcurrency(concurrency);
  }

  private syncPreparationMaterialDirtyGuard(): void {
    if (this.scriptStartMaterialDirtyGuardOverride !== null) {
      setSceneScriptStartMaterialDirtyGuardEnabled(
        this.scene,
        this.scriptStartMaterialDirtyGuardOverride,
      );
      return;
    }
    const shouldActivate =
      this.preparationClassificationEnabled
      && !this.preparationClassificationReleased
      && this.preparationClassificationGate !== null;
    setSceneScriptStartMaterialDirtyGuardEnabled(this.scene, shouldActivate ? true : null);
  }

  setPreparationClassificationGate(gate: () => boolean): void {
    this.preparationClassificationGate = gate;
    this.syncPreparationMaterialDirtyGuard();
  }

  setPreparationClassificationEnabled(enabled: boolean): void {
    this.preparationClassificationEnabled = enabled;
    this.syncPreparationMaterialDirtyGuard();
  }

  getPreparationClassificationMetrics() { return { enabled: this.preparationClassificationEnabled,
    released: this.preparationClassificationReleased, deferredFrames: this.environment.lightingRuntime?.getPreparationDeferredFrames() ?? 0 }; }

  setScriptStartMaterialDirtyGuardEnabled(enabled: boolean): void {
    this.scriptStartMaterialDirtyGuardOverride = Boolean(enabled);
    this.syncPreparationMaterialDirtyGuard();
  }

  isScriptStartMaterialDirtyGuardEnabled(): boolean {
    return isSceneScriptStartMaterialDirtyGuardEnabled(this.scene);
  }

  setEnvironmentSelectionOctreeEnabled(enabled: boolean): void {
    this.environment.environmentRuntime?.setSelectionOctreeEnabled(enabled);
  }

  setOcclusionCullingEnabled(enabled: boolean): void {
    this.environment.environmentRuntime?.setOcclusionCullingEnabled(enabled);
  }

  setViewportPriorityLoadingEnabled(enabled: boolean): void {
    this.assets.setViewportPriorityLoadingEnabled(enabled);
  }

  private isWebGpuSnapshotSupported(): boolean {
    const engine = this.scene.getEngine?.() as {
      isWebGPU?: boolean;
      snapshotRenderingReset?: unknown;
    } | null | undefined;
    return Boolean(engine?.isWebGPU && typeof engine.snapshotRenderingReset === 'function');
  }

  private getWebGpuSnapshotMetrics(): Readonly<WebGpuSnapshotRenderingMetrics> {
    if (this.webGpuSnapshotController) {
      return this.webGpuSnapshotController.getMetrics();
    }
    return {
      mode: this.webGpuSnapshotMode,
      active: false,
      supported: this.isWebGpuSnapshotSupported(),
      resetCount: 0,
      lastResetReason: null,
    };
  }

  setWebGpuSnapshotRenderingMode(mode: WebGpuSnapshotRenderingMode): boolean {
    if (this.document.disposed) return false;
    this.webGpuSnapshotMode = mode;
    if (mode === 'off') {
      if (!this.webGpuSnapshotController) return false;
      return this.webGpuSnapshotController.setMode('off');
    }
    if (!this.isWebGpuSnapshotSupported()) return false;
    if (this.webGpuSnapshotController) {
      return this.webGpuSnapshotController.setMode(mode);
    }
    if (!this.webGpuSnapshotLoadPromise) {
      this.webGpuSnapshotLoadPromise = import('./WebGpuSnapshotRenderingController')
        .then(({ WebGpuSnapshotRenderingController: Controller }) => {
          if (this.document.disposed) return null;
          if (!this.webGpuSnapshotController) {
            this.webGpuSnapshotController = new Controller(this.scene);
          }
          this.webGpuSnapshotController.setMode(this.webGpuSnapshotMode);
          return this.webGpuSnapshotController;
        })
        .catch(() => {
          this.webGpuSnapshotLoadPromise = null;
          return null;
        });
    }
    return true;
  }

  invalidateWebGpuSnapshot(reason?: string): void {
    this.webGpuSnapshotController?.invalidateSnapshot(reason);
  }

  private ensureClusteredLightingController(): Promise<ClusteredLightingController | null> {
    if (this.document.disposed) return Promise.resolve(null);
    if (this.clusteredLightingController) return Promise.resolve(this.clusteredLightingController);
    if (!this.clusteredLightingLoadPromise) {
      this.clusteredLightingLoadPromise = import('./ClusteredLightingController')
        .then(({ ClusteredLightingController: Controller }) => {
          if (this.document.disposed) return null;
          if (!this.clusteredLightingController) {
            this.clusteredLightingController = new Controller(this.scene);
          }
          return this.clusteredLightingController;
        })
        .catch((error) => {
          this.clusteredLightingLoadPromise = null;
          throw error;
        });
    }
    return this.clusteredLightingLoadPromise;
  }

  private getClusteredLightingMetrics(): ClusteredLightingMetrics {
    if (this.clusteredLightingController) {
      return this.clusteredLightingController.getMetrics();
    }
    return {
      enabled: this.clusteredLightingEnabled,
      active: false,
      supported: null,
      clusteredLightCount: 0,
      candidateLightCount: 0,
      minLightThreshold: 8,
    };
  }

  async setClusteredLightingEnabled(enabled: boolean): Promise<boolean> {
    const nextEnabled = Boolean(enabled);
    this.clusteredLightingEnabled = nextEnabled;
    if (!nextEnabled) {
      if (!this.clusteredLightingController) return false;
      return this.clusteredLightingController.setEnabled(false);
    }
    const controller = await this.ensureClusteredLightingController();
    if (!controller || this.document.disposed) return false;
    return controller.setEnabled(this.clusteredLightingEnabled);
  }

  async syncClusteredLighting(): Promise<boolean> {
    if (!this.clusteredLightingController) return false;
    return this.clusteredLightingController.sync();
  }

  setHybridGpuPickingEnabled(enabled: boolean): void {
    this.selection.setHybridGpuPickingEnabled(enabled);
  }

  pickEntityIdAtCanvasPointAsync(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
    mode: 'editable' | 'runtime-model' = 'editable',
  ): Promise<string | null> {
    return this.selection.pickEntityIdAtCanvasPointAsync(clientX, clientY, canvas, mode);
  }

  /** 混合异步精确拾取：GPU 命中后仅对命中的单网格走 MeshBvh 局部求交，返回精确落点。 */
  pickDetailedAtCanvasPointAsync(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
    mode: 'editable' | 'runtime-model' = 'editable',
  ) {
    return this.selection.pickDetailedAtCanvasPointAsync(clientX, clientY, canvas, mode);
  }

  /** 开关静态高模 CPU 拾取 MeshBvh 加速（默认关闭，不写 .scene.json）。 */
  setMeshBvhPickingEnabled(enabled: boolean, options?: { minTriangles?: number }): void {
    this.selection.setMeshBvhPickingEnabled(enabled, options);
  }

  isMeshBvhPickingEnabled(): boolean {
    return this.selection.isMeshBvhPickingEnabled();
  }

  prewarmMeshBvhAsync(
    meshes?: readonly AbstractMesh[],
    signal?: AbortSignal,
  ): Promise<{ built: number; skipped: number }> {
    return this.selection.prewarmMeshBvhAsync(meshes, signal);
  }

  getMeshBvhPickingMetrics() {
    return this.selection.getMeshBvhPickingMetrics();
  }

  private ensureFrameGraphController(): Promise<SceneFrameGraphController | null> {
    if (this.document.disposed) return Promise.resolve(null);
    if (this.frameGraphController) return Promise.resolve(this.frameGraphController);
    if (!this.frameGraphLoadPromise) {
      this.frameGraphLoadPromise = import('./SceneFrameGraphController')
        .then(({ SceneFrameGraphController: Controller }) => {
          if (this.document.disposed) return null;
          if (!this.frameGraphController) {
            this.frameGraphController = new Controller(this.scene);
          }
          return this.frameGraphController;
        })
        .catch((error) => {
          this.frameGraphLoadPromise = null;
          throw error;
        });
    }
    return this.frameGraphLoadPromise;
  }

  private getFrameGraphMetrics(): SceneFrameGraphMetrics {
    if (this.frameGraphController) {
      return this.frameGraphController.getMetrics();
    }
    return {
      enabled: false,
      active: false,
      taskCount: 0,
      lastReasons: [],
    };
  }

  evaluateFrameGraphCompatibility(): FrameGraphCompatibilityReport {
    if (this.frameGraphController) {
      return this.frameGraphController.evaluateCompatibility();
    }
    return {
      compatible: false,
      reasons: ['实验性 FrameGraph 管线尚未激活加载。'],
    };
  }

  async setExperimentalFrameGraphEnabled(
    enabled: boolean,
    options?: { force?: boolean },
  ): Promise<{ active: boolean; reasons: string[] }> {
    if (!enabled) {
      this.frameGraphController?.disable();
      return { active: false, reasons: [] };
    }
    const controller = await this.ensureFrameGraphController();
    if (!controller || this.document.disposed) {
      return { active: false, reasons: ['场景或控制器已释放。'] };
    }
    return controller.activate(options);
  }

  getLargeSceneOptimizationMetrics() {
    return {
      environmentOctree: this.environment.environmentRuntime?.getSelectionOctreeMetrics() ?? null,
      occlusionCulling: this.environment.environmentRuntime?.getOcclusionCullingMetrics() ?? null,
      viewportPriorityLoadingEnabled: this.assets.isViewportPriorityLoadingEnabled(),
      assetLoadScheduler: {
        pending: this.assets.assetLoadScheduler.getPendingCount(),
        active: this.assets.assetLoadScheduler.getActiveCount(),
      },
      scriptStartMaterialDirtyGuard: getScriptStartMaterialDirtyGuardMetrics(this.scene),
      webGpuSnapshotRendering: this.getWebGpuSnapshotMetrics(),
      clusteredLighting: this.getClusteredLightingMetrics(),
      hybridGpuPicking: this.selection.getHybridGpuPickingMetrics(),
      meshBvhPicking: this.selection.getMeshBvhPickingMetrics(),
      frameGraph: this.getFrameGraphMetrics(),
      staticDeviceDtx: this.getStaticDeviceDtxBatchMetrics(),
      materialFragmentation: this.assets.sharedModelAssetCache.getMaterialFragmentationDiagnostics(),
      shaderWarmup: this.assets.shaderWarmup.getMetrics(),
      dynamicShadowRefreshInterval: this.environment.getDynamicShadowRefreshInterval(),
      ssaoQualityBudget: this.environment.getSsaoQualityBudget(),
      ssrQualityBudget: this.environment.getSsrQualityBudget(),
      ssrState: this.environment.getSsrState(),
      materialAnisotropyLevel: this.assets.getMaterialAnisotropyLevel(),
      performanceProfile: this.activePerformanceProfile,
      generatedCargoLightingFastPath: this.environment.getGeneratedCargoLightingFastPathMetrics(),
      vramBudget: this.vramBudgetLedger.getSnapshot(),
      environmentCache: this.environment.environmentAssetCache.getMetrics(),
    };
  }

  /** 按需懒加载静态设备 DTX 合批控制器（默认不打入首屏主包）。 */
  ensureStaticDeviceDtxBatchController(): Promise<StaticDeviceDataTextureBatchController | null> {
    if (this.document.disposed) return Promise.resolve(null);
    if (this.staticDeviceDtxController) return Promise.resolve(this.staticDeviceDtxController);
    if (!this.staticDeviceDtxLoadPromise) {
      this.staticDeviceDtxLoadPromise = import('./StaticDeviceDataTextureBatchController')
        .then(({ StaticDeviceDataTextureBatchController: Controller }) => {
          if (this.document.disposed) return null;
          if (!this.staticDeviceDtxController) {
            const controller = new Controller(this.scene, { enabled: this.staticDeviceDtxEnabled });
            this.staticDeviceDtxController = controller;
            this.selection.setStaticBatchPickResolver((mesh, faceId) =>
              controller.pickEntityByHit(mesh, faceId),
            );
          } else {
            this.staticDeviceDtxController.setEnabled(this.staticDeviceDtxEnabled);
          }
          return this.staticDeviceDtxController;
        })
        .catch((error) => {
          this.staticDeviceDtxLoadPromise = null;
          throw error;
        });
    }
    return this.staticDeviceDtxLoadPromise;
  }

  /** 控制独立事件驱动的静态设备 DTX 合批（默认关闭，不写 .scene.json；启用时按需懒加载）。 */
  setStaticDeviceDtxBatchingEnabled(enabled: boolean): void {
    const nextEnabled = Boolean(enabled);
    this.staticDeviceDtxEnabled = nextEnabled;
    if (this.staticDeviceDtxController) {
      this.staticDeviceDtxController.setEnabled(nextEnabled);
      return;
    }
    if (nextEnabled && !this.document.disposed) {
      void this.ensureStaticDeviceDtxBatchController().catch(() => undefined);
    }
  }

  isStaticDeviceDtxBatchingEnabled(): boolean {
    return this.staticDeviceDtxController
      ? this.staticDeviceDtxController.isEnabled()
      : this.staticDeviceDtxEnabled;
  }

  getStaticDeviceDtxBatchMetrics(): StaticDeviceDtxMetrics {
    if (this.staticDeviceDtxController) {
      return this.staticDeviceDtxController.getMetrics();
    }
    return {
      enabled: this.staticDeviceDtxEnabled,
      dirty: false,
      registeredDeviceCount: 0,
      managedDeviceCount: 0,
      batchCount: 0,
      batchDrawCallCount: 0,
      mergedMeshCount: 0,
      totalMergedVertices: 0,
      totalMergedTriangles: 0,
      lutUpdateCount: 0,
      lutSlotWriteCount: 0,
      fallbackCount: 0,
      fallbackReasons: {},
      registeredFrameObserverCount: 0,
    };
  }

  getStaticDeviceDtxBatchController(): StaticDeviceDataTextureBatchController | null {
    return this.staticDeviceDtxController;
  }

  /** 只读材质碎片化与共享命中诊断。 */
  getMaterialFragmentationDiagnostics() {
    return this.assets.sharedModelAssetCache.getMaterialFragmentationDiagnostics();
  }

  /** 返回当前场景的 VRAM 预算估算账本快照（只读）。 */
  getVramBudgetSnapshot(): VramBudgetSnapshot {
    return this.vramBudgetLedger.getSnapshot();
  }

  /** 调整当前场景的 VRAM 预算软/硬上限；若当前已超限将触发空闲缓存回收。 */
  setVramBudgetLimits(limits: { softLimitBytes?: number; hardLimitBytes?: number }): void {
    this.vramBudgetLedger.setLimits(limits);
  }

  /**
   * 扫描当前 Babylon Scene 活跃几何与纹理并同步到 VRAM 账本（扣除活跃环境源重叠部分防重复记账）。
   * 完整估算器按需懒加载；首次调用尚未就绪时使用轻量几何/纹理维度回退并后台预热完整估算器。
   */
  syncVramBudgetFromScene(): VramBudgetSnapshot {
    let geometryBytes = 0;
    let textureBytes = 0;
    if (this.sceneVramEstimator) {
      const breakdown = this.sceneVramEstimator(this.scene);
      geometryBytes = breakdown.geometryBytes;
      textureBytes = breakdown.textureBytes;
    } else {
      for (const mesh of this.scene.meshes) {
        const verts = mesh.getTotalVertices();
        if (verts > 0) geometryBytes += verts * 32 + mesh.getTotalIndices() * (verts > 65535 ? 4 : 2);
      }
      for (const tex of this.scene.textures) {
        const size = tex.getSize?.();
        if (size && size.width > 0 && size.height > 0) textureBytes += Math.ceil(size.width * size.height * 4 * 1.333);
      }
      if (!this.sceneVramEstimatorLoading && !this.document.disposed) {
        this.sceneVramEstimatorLoading = true;
        void import('../assets/vramBudgetEstimator')
          .then(({ estimateSceneActiveVramBreakdown }) => {
            if (!this.document.disposed) this.sceneVramEstimator = estimateSceneActiveVramBreakdown;
          })
          .catch(() => {
            this.sceneVramEstimatorLoading = false;
          });
      }
    }
    const envMetrics = this.environment.environmentAssetCache.getMetrics();
    const nonEnvGeometryBytes = Math.max(0, geometryBytes - envMetrics.activeGeometryBytes);
    const nonEnvTextureBytes = Math.max(0, textureBytes - envMetrics.activeTextureBytes);
    if (nonEnvGeometryBytes > 0) {
      this.vramBudgetLedger.record({
        resourceKey: 'scene:active-geometry',
        category: 'geometry',
        label: 'scene-active-geometry',
        bytes: nonEnvGeometryBytes,
        referenceCount: 1,
      });
    } else {
      this.vramBudgetLedger.remove('scene:active-geometry');
    }
    if (nonEnvTextureBytes > 0) {
      this.vramBudgetLedger.record({
        resourceKey: 'scene:active-textures',
        category: 'texture',
        label: 'scene-active-textures',
        bytes: nonEnvTextureBytes,
        referenceCount: 1,
      });
    } else {
      this.vramBudgetLedger.remove('scene:active-textures');
    }
    return this.vramBudgetLedger.getSnapshot();
  }

  /** 主动按 LRU 淘汰空闲（referenceCount === 0）环境源容器。 */
  evictIdleEnvironmentCache(options?: EnvironmentCacheEvictOptions): EnvironmentCacheEvictionResult {
    return this.environment.environmentAssetCache.evictIdleToBudget(options);
  }

  /** 按需动态加载 P2 大场景优化桥接器（不打入 Viewer 首屏包，默认关闭）。 */
  ensureP2Optimizations(): Promise<SceneP2OptimizationsBridge | null> {
    return this.document.disposed
      ? Promise.resolve(null)
      : (this.p2p ??= import('./sceneP2OptimizationsBridge')
          .then((m) => (
            this.document.disposed
              ? null
              : (this.p2 = new m.default(this.scene, this.vramBudgetLedger))
          ))
          .catch((e) => {
            this.p2p = null;
            throw e;
          }));
  }

  /** 只读 P2 优化指标；桥接未加载时返回零分配冻结空态。 */
  getP2OptimizationMetrics(): Readonly<SceneP2OptimizationMetrics> {
    return this.p2 ? this.p2.getMetrics() : EMPTY_P2_METRICS;
  }

  /** 通过 Electron 受控 IPC 查询 GPU 进程内存指标；非 Electron（如 Web Viewer）环境下优雅返回 null。 */
  async getGpuProcessMemoryMetrics(): Promise<GpuProcessMemoryMetrics | null> {
    const reader = typeof window !== 'undefined' ? window.editorApi?.getGpuProcessMemoryMetrics : undefined;
    if (typeof reader !== 'function') return null;
    try {
      return await reader();
    } catch {
      return null;
    }
  }

  beginTelemetryPreview(): void { return this.telemetry.beginTelemetryPreview(); }

  endTelemetryPreview(): void { return this.telemetry.endTelemetryPreview(); }

  get runtimeClock(): RuntimeClock { return this.telemetry.runtimeClock; }

  enterHistoryReplay(initialTimeMs: number, onFrameTick: (realDeltaSeconds: number) => void): void {
    this.fetch.setReplayMode(true);
    this.telemetry.enterHistoryReplay(initialTimeMs, onFrameTick);
  }

  async prepareHistoryReplay(): Promise<void> {
    await this.telemetry.prepareHistoryReplay();
  }

  async exitHistoryReplay(): Promise<void> {
    this.telemetry.exitHistoryReplay();
    await this.fetch.resumeLiveFetch();
  }

  resetHistoryReplayState(): void {
    this.telemetry.resetHistoryReplayState();
  }

  stepHistoryReplayFrame(deltaSeconds: number, nowMs: number): void {
    this.telemetry.stepHistoryReplayFrame(deltaSeconds, nowMs);
  }

  applyHistoricalInventorySnapshot(records: readonly FetchContainerRecord[]): void {
    this.fetch.applyHistoricalInventorySnapshot(records);
  }

  disableEditorLightMarkers(): void { return this.presentation.disableEditorLightMarkers(); }

  disableEditorAutoPatrolMarkers(): void { return this.patrol.disableEditorAutoPatrolMarkers(); }

  disableEditorManualRoamSpawnMarkers(): void { return this.patrol.disableEditorManualRoamSpawnMarkers(); }

  disableEditorClickEventBindingMarkers(): void { return this.patrol.disableEditorClickEventBindingMarkers(); }

  setAutoPatrolSelection(routeId: string | null, waypointId: string | null): void { return this.patrol.setAutoPatrolSelection(routeId, waypointId); }

  setAutoPatrolPlaybackTarget(routeId: string | null, waypointIndex: number | null): void { return this.patrol.setAutoPatrolPlaybackTarget(routeId, waypointIndex); }

  getAutoPatrolWaypointGizmoTarget(entityId: string, waypointId: string): TransformNode | null { return this.patrol.getAutoPatrolWaypointGizmoTarget(entityId, waypointId); }

  previewAutoPatrolWaypointTransform(entityId: string, waypointId: string, transform: TransformComponent): void { return this.patrol.previewAutoPatrolWaypointTransform(entityId, waypointId, transform); }

  getGizmoTargetByEntityId(entityId: string | null): AbstractMesh | TransformNode | null { return this.transforms.getGizmoTargetByEntityId(entityId); }

  getEntityGroupSpatialInfo(entityIds: readonly string[]): GroupSpatialInfoResult { return this.transforms.getEntityGroupSpatialInfo(entityIds); }

  getFolderGroupGizmoTarget(
    groupId: string,
    entityIds: readonly string[],
    tool: 'translate' | 'rotate' = 'translate',
    compositionPivot?: Vector3Data,
  ): TransformNode | null { return this.transforms.getFolderGroupGizmoTarget(groupId, entityIds, tool, compositionPivot); }

  isEntityGroupTransformReady(
    entityIds: readonly string[],
    tool: 'translate' | 'rotate',
  ): boolean { return this.transforms.isEntityGroupTransformReady(entityIds, tool); }

  clearFolderGroupGizmoTarget(): void { return this.transforms.clearFolderGroupGizmoTarget(); }

  beginFolderGroupTranslation(
    entityIds: readonly string[],
    beforePositions: Readonly<Record<string, Vector3Data>>,
  ): boolean { return this.transforms.beginFolderGroupTranslation(entityIds, beforePositions); }

  updateFolderGroupTranslation(delta: Vector3Data): boolean { return this.transforms.updateFolderGroupTranslation(delta); }

  cancelFolderGroupTranslation(): void { return this.transforms.cancelFolderGroupTranslation(); }

  finishFolderGroupTranslation(): void { return this.transforms.finishFolderGroupTranslation(); }

  beginFolderGroupRotation(
    entityIds: readonly string[],
    beforeTransforms: Readonly<Record<string, TransformComponent>>,
  ): boolean { return this.transforms.beginFolderGroupRotation(entityIds, beforeTransforms); }

  updateFolderGroupRotation(deltaMatrix: readonly number[]): boolean { return this.transforms.updateFolderGroupRotation(deltaMatrix); }

  getFolderGroupRotationTransforms(): Record<string, TransformComponent> | null { return this.transforms.getFolderGroupRotationTransforms(); }

  cancelFolderGroupRotation(): void { return this.transforms.cancelFolderGroupRotation(); }

  finishFolderGroupRotation(): void { return this.transforms.finishFolderGroupRotation(); }

  pickAutoPatrolAtCanvasPoint(clientX: number, clientY: number, canvas: HTMLCanvasElement): AutoPatrolMarkerPick | null { return this.selection.pickAutoPatrolAtCanvasPoint(clientX, clientY, canvas); }

  pickEntityIdAtCanvasPoint(clientX: number, clientY: number, canvas: HTMLCanvasElement): string | null { return this.selection.pickEntityIdAtCanvasPoint(clientX, clientY, canvas); }

  pickRuntimeModelEntityIdAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): string | null { return this.selection.pickRuntimeModelEntityIdAtCanvasPoint(clientX, clientY, canvas); }

  pickRuntimeModelHitAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): { entityId: string; distance: number; precise: boolean } | null { return this.selection.pickRuntimeModelHitAtCanvasPoint(clientX, clientY, canvas); }

  pickGeneratedUnitClickTargetAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): { hit: GeneratedUnitClickHit; distance: number } | null { return this.selection.pickGeneratedUnitClickTargetAtCanvasPoint(clientX, clientY, canvas); }

  pickChartMarkerAtCanvasPoint(clientX: number, clientY: number, canvas: HTMLCanvasElement): string | null { return this.selection.pickChartMarkerAtCanvasPoint(clientX, clientY, canvas); }

  pickChartMarkerClickAtCanvasPoint(clientX: number, clientY: number, canvas: HTMLCanvasElement): { entityId: string; allowSceneSwitch: boolean } | null { return this.selection.pickChartMarkerClickAtCanvasPoint(clientX, clientY, canvas); }

  pickBuiltInSlotCellAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): { locatorEntityId: string; hostEntityId: string; row: number; column: number; layer: number; distance: number } | null { return this.selection.pickBuiltInSlotCellAtCanvasPoint(clientX, clientY, canvas); }

  getHorizontalPlanePointAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
    planeY = 0,
    options?: { clampToCanvas?: boolean },
  ): Vector3Data | null {
    return this.selection.getHorizontalPlanePointAtCanvasPoint(clientX, clientY, canvas, planeY, options);
  }

  getGroundPointAtCanvasPoint(clientX: number, clientY: number, canvas: HTMLCanvasElement): Vector3Data | null { return this.selection.getGroundPointAtCanvasPoint(clientX, clientY, canvas); }

  getModelMeasurement(entityId: string): ModelMeasurementResult { return this.bounds.getModelMeasurement(entityId); }

  setTrajectoryVisible(visible: boolean): void { return this.presentation.setTrajectoryVisible(visible); }

  getEntityArrayGeometry(entityId: string, worldDirection: Vector3Data): {
    direction: Vector3Data;
    spanMeters: number;
  } | null { return this.transforms.getEntityArrayGeometry(entityId, worldDirection); }

  updateEntityArrayPreview(
    entityId: string,
    worldDirection: Vector3Data,
    copyCount: number,
    spacingMeters: number,
  ): boolean { return this.transforms.updateEntityArrayPreview(entityId, worldDirection, copyCount, spacingMeters); }

  clearEntityArrayPreview(): void { return this.transforms.clearEntityArrayPreview(); }

  getEntitiesWorldBounds(entityIds: string[]): {
    center: Vector3Data;
    sizeMeters: Vector3Data;
    radiusMeters: number;
    geometryReady: boolean;
    requestedEntityCount: number;
    resolvedEntityCount: number;
    geometryReadyEntityCount: number;
    missingEntityCount: number;
    notReadyEntityCount: number;
    missingEntityIds: string[];
    notReadyEntityIds: string[];
  } | null { return this.bounds.getEntitiesWorldBounds(entityIds); }

  getEntitiesFocusBounds(entityIds: string[]): (NonNullable<ReturnType<SceneRuntime['getEntitiesWorldBounds']>> & {
    focusView?: ReturnType<typeof createStackerFocusView>;
  }) | null { return this.bounds.getEntitiesFocusBounds(entityIds); }

  getLocatorCellWorldBounds(entityId: string, coordinate: { row: number; column: number; layer: number }): {
    center: Vector3Data;
    sizeMeters: Vector3Data;
    radiusMeters: number;
    geometryReady: boolean;
    requestedEntityCount: number;
    resolvedEntityCount: number;
    geometryReadyEntityCount: number;
    missingEntityCount: number;
    notReadyEntityCount: number;
    missingEntityIds: string[];
    notReadyEntityIds: string[];
    isSlotCell: true;
    slotFrontAxisXZ?: { x: number; z: number };
  } | null { return this.bounds.getLocatorCellWorldBounds(entityId, coordinate); }

  /** 主动更新运行时虚拟货格交互样式配置（同步刷新已激活的 local/external 货格高亮 overlay）。 */
  setSlotInteractionSettings(settings?: SceneSlotInteractionSettings): void {
    this.locators.setSlotInteractionSettings(settings);
  }

  /** 读取当前场景生效的虚拟货格高亮与聚焦配置（优先反映最新实时调参，缺省按默认值解析）。 */
  getSlotInteractionSettings(): SceneSlotInteractionSettings {
    return this.locators.getSlotInteractionSettings();
  }

  /** 为点击单元或外部搜索构造统一的货格聚焦选项，确保编辑器预览与发布 Viewer 行为一致。 */
  getSlotFocusTransitionOptions(mode: 'click' | 'external-search' = 'click'): BabylonFocusOptions | undefined {
    const focus = this.getSlotInteractionSettings().focus;
    if (mode === 'external-search') {
      return focus.applyToExternalSearch ? { slotFocus: focus } : undefined;
    }
    return {
      animate: focus.durationMs > 0,
      durationMs: focus.durationMs,
      slotFocus: focus,
    };
  }

  setLocalHighlightEntityIds(entityIds: readonly string[]): void {
    this.onGisVectorFeaturePicked?.(null);
    this.selection.setLocalHighlightEntityIds(entityIds);
    this.syncStaticDeviceDtxSelectionState();
  }

  setClickHighlightTrackExclusion(entityIds: readonly string[]): void { return this.selection.setClickHighlightTrackExclusion(entityIds); }

  clearLocalHighlight(): void {
    this.onGisVectorFeaturePicked?.(null);
    this.selection.clearLocalHighlight();
    this.syncStaticDeviceDtxSelectionState();
  }

  setExternalHighlightEntityIds(entityIds: readonly string[]): void {
    this.selection.setExternalHighlightEntityIds(entityIds);
    this.syncStaticDeviceDtxSelectionState();
  }

  clearExternalHighlight(): void {
    this.selection.clearExternalHighlight();
    this.syncStaticDeviceDtxSelectionState();
  }

  setLocalSlotHighlight(
    entityId: string,
    coordinate: { row: number; column: number; layer: number } | null,
  ): void { return this.selection.setLocalSlotHighlight(entityId, coordinate); }

  setExternalSlotHighlight(
    entityId: string,
    coordinate: { row: number; column: number; layer: number } | null,
  ): void { return this.selection.setExternalSlotHighlight(entityId, coordinate); }

  beginSingleTransformPreview(entityId: string, before: TransformComponent, translationOnly = false): boolean {
    this.releaseEntityFromStaticAccelerators(entityId);
    return this.document.beginSingleTransformPreview(entityId, before, translationOnly);
  }

  updateSingleTransformPreview(entityId: string, after: TransformComponent): void { return this.document.updateSingleTransformPreview(entityId, after); }

  endSingleTransformPreview(): void { return this.document.endSingleTransformPreview(); }

  sync(
    document: SceneDocument,
    hierarchySelectionIds?: readonly string[],
    options: SceneRuntimeSyncOptions = {},
  ): void {
    this.document.sync(document, hierarchySelectionIds, options);
    this.reconcileStaticAcceleratorsAfterDocumentSync(document);
  }

  syncModelParameters(
    document: SceneDocument,
    entityId: string,
    hierarchySelectionIds?: readonly string[],
    options?: SceneRuntimeSyncOptions,
  ): void {
    this.releaseEntityFromStaticAccelerators(entityId);
    this.document.syncModelParameters(document, entityId, hierarchySelectionIds, options);
    this.syncStaticDeviceDtxSelectionState();
  }

  /** 局部同步一组实体；返回 false 表示条件不满足且未修改运行时，调用方须改用 sync()。 */
  syncEntitiesLocally(
    document: SceneDocument,
    entityIds: readonly string[],
    hierarchySelectionIds?: readonly string[],
    options?: SceneRuntimeSyncOptions,
  ): boolean {
    for (const entityId of entityIds) {
      this.releaseEntityFromStaticAccelerators(entityId);
    }
    const applied = this.document.syncEntitiesLocally(document, entityIds, hierarchySelectionIds, options);
    if (applied) {
      this.syncStaticDeviceDtxSelectionState();
    }
    return applied;
  }

  syncSelection(document: SceneDocument, hierarchySelectionIds?: readonly string[]): void {
    this.document.syncSelection(document, hierarchySelectionIds);
    this.syncStaticDeviceDtxSelectionState();
  }

  getDataPlatformScreenOverlayItems(): DataPlatformScreenOverlayItem[] { return this.effects.getDataPlatformScreenOverlayItems(); }

  getDeviceFloatingBoardScreenItems() {
    return this.effects.getDeviceFloatingBoardScreenItems();
  }

  setDeviceFloatingBoardOverlayManagedKeys(keys: ReadonlySet<string>): void {
    this.effects.setDeviceFloatingBoardOverlayManagedKeys(keys);
  }

  resolvePickedDeviceFloatingBoard(mesh: AbstractMesh | null | undefined, thinInstanceIndex: number) {
    return this.effects.resolvePickedDeviceFloatingBoard(mesh, thinInstanceIndex);
  }

  public getModelStatistics(): SceneModelStatisticsSnapshot { return this.readiness.getModelStatistics(); }

  getPerformanceMetrics(): SceneRuntimePerformanceMetrics { return this.readiness.getPerformanceMetrics(); }

  /** 获取 GIS 运行时实时诊断快照（未启用 GIS 时返回 null）。 */
  getGisRuntimeMetrics(): SceneGisRuntimeMetrics | null {
    return this.gisRuntime ? this.gisRuntime.getMetrics() : null;
  }

  /** 设置桌面预览态使用的数据中台服务基址（用于中台站内相对路径 GIS 图层预览，不写入场景文件）。 */
  setGisPlatformBaseUrl(baseUrl?: string | null): void {
    const normalized = typeof baseUrl === 'string' ? baseUrl.trim() : '';
    if (normalized === this.gisPlatformBaseUrl) return;
    this.gisPlatformBaseUrl = normalized;
    this.gisRuntime?.setPlatformBaseUrl(normalized);
  }

  /** 返回当前所有已加载可见 3D Tiles 与 GeoJSON 矢量层的最大世界外延半径（米）。 */
  getGisDynamicWorldExtentMeters(): number {
    return this.gisRuntime ? this.gisRuntime.getDynamicWorldExtentMeters() : 0;
  }

  /** 获取单个 3D Tiles 或 GeoJSON 图层的世界包围球，供面板一键聚焦使用。 */
  getGisLayerWorldBounds(kind: 'tileset' | 'vector', layerId: string): GisLayerWorldBounds | null {
    return this.gisRuntime ? this.gisRuntime.getLayerWorldBounds(kind, layerId) : null;
  }

  /** 返回当前可见 GeoJSON 图层的多边形电子围栏列表（供 GPS 试跑器/告警系统复用）。 */
  getGeoJsonGeofencePolygons() {
    return this.gisRuntime ? this.gisRuntime.getGeofencePolygons() : [];
  }

  /** 清空底图失败瓦片冷却并立即重试。 */
  retryGisBasemapFailedTiles(): void {
    this.gisRuntime?.retryBasemapFailedTiles();
  }

  /** 刷新底图缓存并重新加载。 */
  refreshGisBasemap(): void {
    this.gisRuntime?.refreshBasemap();
  }

  /** 重试指定 3D Tiles 图层。 */
  retryGisTilesetLayer(layerId: string): boolean {
    return this.gisRuntime ? this.gisRuntime.retryTilesetLayer(layerId) : false;
  }

  /** 重试指定 GeoJSON 矢量图层。 */
  retryGisVectorLayer(layerId: string): boolean {
    return this.gisRuntime ? this.gisRuntime.retryVectorLayer(layerId) : false;
  }

  /** 按设备键获取电子围栏告警设备的世界聚焦包围球（同时覆盖静态模型与动态产生器实例）。 */
  getGeofenceDeviceFocusBounds(deviceKey: string): { center: Vector3Data; radiusMeters: number } | null {
    if (deviceKey.startsWith('spawned:')) {
      const spawnedKey = deviceKey.slice('spawned:'.length);
      const model = this.outputs.spawnedDeviceModels.get(spawnedKey);
      if (model && !model.root.isDisposed()) {
        const bounds = this.bounds.getModelWorldBounds(model);
        if (bounds) {
          const cx = (bounds.minimum.x + bounds.maximum.x) * 0.5;
          const cy = (bounds.minimum.y + bounds.maximum.y) * 0.5;
          const cz = (bounds.minimum.z + bounds.maximum.z) * 0.5;
          const r = Math.max(
            3,
            Math.hypot(bounds.maximum.x - cx, bounds.maximum.y - cy, bounds.maximum.z - cz),
          );
          return { center: { x: cx, y: cy, z: cz }, radiusMeters: r };
        }
        model.root.computeWorldMatrix(true);
        const pos = model.root.getAbsolutePosition();
        return { center: { x: pos.x, y: pos.y, z: pos.z }, radiusMeters: 12 };
      }
      return null;
    }
    const entityBounds = this.bounds.getEntitiesFocusBounds([deviceKey]);
    if (entityBounds) {
      return {
        center: { ...entityBounds.center },
        radiusMeters: Math.max(3, entityBounds.radiusMeters),
      };
    }
    const staticModel = this.assets.models.get(deviceKey);
    if (staticModel && !staticModel.root.isDisposed()) {
      staticModel.root.computeWorldMatrix(true);
      const pos = staticModel.root.getAbsolutePosition();
      return { center: { x: pos.x, y: pos.y, z: pos.z }, radiusMeters: 12 };
    }
    return null;
  }

  /** 根据画布坐标拾取启用了 `pickable` 的 GeoJSON 矢量要素只读属性。 */
  pickGisVectorFeatureAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): GisVectorPickedFeature | null {
    if (!this.gisRuntime || !this.desiredGisConfig?.enabled) return null;
    const point = this.selection.getCanvasPickPoint(clientX, clientY, canvas);
    if (!point) return null;
    try {
      const pickInfo = this.scene.pick(
        point.x,
        point.y,
        (mesh) => Boolean(
          mesh
          && mesh.isEnabled()
          && mesh.isVisible
          && mesh.isPickable
          && (mesh.metadata as { gisVectorFeature?: boolean } | null)?.gisVectorFeature === true,
        ),
      );
      if (!pickInfo?.hit || !pickInfo.pickedMesh || !pickInfo.pickedPoint) return null;
      return this.gisRuntime.resolvePickedVectorFeature(
        pickInfo.pickedMesh,
        {
          x: pickInfo.pickedPoint.x,
          y: pickInfo.pickedPoint.y,
          z: pickInfo.pickedPoint.z,
        },
        pickInfo.thinInstanceIndex ?? -1,
      );
    } catch {
      return null;
    }
  }

  /** 尝试拾取启用了 `pickable` 的 GeoJSON 矢量要素并通知 `onGisVectorFeaturePicked`；命中返回 true。 */
  tryPickGisVectorFeatureAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): boolean {
    if (!this.gisRuntime || !this.desiredGisConfig?.enabled) return false;
    const feature = this.pickGisVectorFeatureAtCanvasPoint(clientX, clientY, canvas);
    this.onGisVectorFeaturePicked?.(feature);
    return feature !== null;
  }

  /** 根据画布客户端坐标反算场景内点击点的真实经纬度（WGS-84 与 GCJ-02）与海拔。 */
  pickGeoCoordinateAtCanvasPoint(
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
  ): PickedGeoCoordinateResult | null {
    if (!this.gisRuntime || !this.desiredGisConfig?.enabled) return null;
    const point = this.selection.getCanvasPickPoint(clientX, clientY, canvas);
    if (!point) return null;
    let worldPoint: Vector3Data | null = null;
    try {
      const pickInfo = this.scene.pick(
        point.x,
        point.y,
        (mesh) => Boolean(mesh && mesh.isEnabled() && mesh.isVisible && mesh.isPickable),
      );
      if (pickInfo?.hit && pickInfo.pickedPoint) {
        worldPoint = {
          x: pickInfo.pickedPoint.x,
          y: pickInfo.pickedPoint.y,
          z: pickInfo.pickedPoint.z,
        };
      }
    } catch { /* 回退地面平面求交 */ }
    if (!worldPoint) {
      const planeY = this.desiredGisConfig.basemap.visible
        ? this.desiredGisConfig.basemap.elevationOffsetMeters
        : 0;
      worldPoint = this.selection.getHorizontalPlanePointAtCanvasPoint(clientX, clientY, canvas, planeY);
    }
    if (!worldPoint) return null;
    return this.gisRuntime.resolveGeoCoordinateForLocalPoint(worldPoint);
  }

  /** 按需懒加载/同步/释放 GIS 运行时；关闭或切回无 GIS 旧场景时立即释放显存。 */
  private syncSceneGis(config?: SceneGisConfig): void {
    if (this.document.disposed) return;
    if (!config || !config.enabled) {
      this.desiredGisConfig = null;
      this.gisRuntimeLoadPromise = null;
      if (this.gisRuntime) {
        try {
          this.gisRuntime.dispose();
        } finally {
          this.gisRuntime = null;
        }
      }
      return;
    }

    this.desiredGisConfig = config;
    if (this.gisRuntime) {
      this.gisRuntime.sync(config);
      return;
    }

    if (!this.gisRuntimeLoadPromise) {
      const pending = import('./gis/SceneGisRuntime')
        .then(({ SceneGisRuntime: RuntimeCtor }) => {
          if (this.document.disposed || this.scene.isDisposed || this.gisRuntimeLoadPromise !== pending) {
            return null;
          }
          if (!this.desiredGisConfig?.enabled) {
            return null;
          }
          const instance = new RuntimeCtor(this.scene, {
            vramLedger: this.vramBudgetLedger,
            platformBaseUrl: this.gisPlatformBaseUrl || undefined,
            onBoundsChanged: (extentMeters) => this.onGisBoundsChanged?.(extentMeters),
          });
          this.gisRuntime = instance;
          instance.sync(this.desiredGisConfig);
          this.onGisBoundsChanged?.(instance.getDynamicWorldExtentMeters());
          return instance;
        })
        .catch((error: unknown) => {
          this.lifecycleContext.pushLog(
            `GIS 运行时按需加载失败：${error instanceof Error ? error.message : String(error)}`,
          );
          return null;
        })
        .finally(() => {
          if (this.gisRuntimeLoadPromise === pending) {
            this.gisRuntimeLoadPromise = null;
          }
        });
      this.gisRuntimeLoadPromise = pending;
    }
  }

  /** 只读已完成的准备诊断；打开管理器不会启动离屏检测或分类。 */
  getGpuCapabilityProfile() { return readGpuCapabilityProfile(this.scene.getEngine()); }

  getShaderWarmupMetrics() { return this.assets.shaderWarmup.getMetrics(); }

  getDetachedMaterialCloneMetrics() { return getDetachedMaterialCloneMetrics(this.scene); }

  /** 准备阶段shader预热内部A/B入口；不写入场景或修改任何画质默认值。 */
  setPreparationShaderWarmupEnabled(enabled: boolean): void { this.assets.shaderWarmup.setEnabled(enabled); }

  /** 显式开关场景级全变体异步着色器预热（默认关闭，不写 .scene.json）。 */
  setSceneVariantWarmupEnabled(enabled: boolean): void {
    this.assets.setSceneVariantWarmupEnabled(enabled);
  }

  isSceneVariantWarmupEnabled(): boolean {
    return this.assets.isSceneVariantWarmupEnabled();
  }

  scheduleSceneVariantWarmup(
    options?: SceneMaterialsWarmupOptions,
  ): Promise<SceneMaterialsWarmupResult> {
    return this.assets.scheduleSceneVariantWarmup(options);
  }

  /** 配置当前场景原生动态阴影刷新分频（默认 1 为每帧，不写 .scene.json）。 */
  setDynamicShadowRefreshInterval(frames: number): void {
    this.environment.setDynamicShadowRefreshInterval(frames);
  }

  getDynamicShadowRefreshInterval(): number {
    return this.environment.getDynamicShadowRefreshInterval();
  }

  forceDynamicShadowRefresh(): void {
    this.environment.forceDynamicShadowRefresh();
  }

  /** 配置当前场景 SSAO2 核显/性能档自适应预算（默认关闭，不写 .scene.json）。 */
  setSsaoQualityBudget(budget: SceneSsaoQualityBudget | null): boolean {
    return this.environment.setSsaoQualityBudget(budget);
  }

  getSsaoQualityBudget(): Readonly<SceneSsaoQualityBudget> {
    return this.environment.getSsaoQualityBudget();
  }

  /** 配置当前场景 SSR 核显/性能档自适应预算（默认关闭，不写 .scene.json）。 */
  setSsrQualityBudget(budget: SceneSsrQualityBudget | null): boolean {
    return this.environment.setSsrQualityBudget(budget);
  }

  getSsrQualityBudget(): Readonly<SceneSsrQualityBudget> {
    return this.environment.getSsrQualityBudget();
  }

  /** 调整场景内环境与独占业务模型材质贴图的各向异性过滤上限（默认 16，不写 .scene.json）。 */
  setMaterialAnisotropyLevel(level: number): void {
    this.environment.setEnvironmentMaterialAnisotropyLevel(level);
    this.assets.setMaterialAnisotropyLevel(level);
  }

  /** 同步当前视口物理绘图高度（像素），在 4K 视口下自动触发 SSAO2/SSR 离屏高度封顶。 */
  setViewportRenderHeight(renderHeight: number): void {
    if (this.document.disposed) return;
    const normalized = Number.isFinite(renderHeight) && renderHeight > 0 ? Math.round(renderHeight) : 0;
    if (this.viewportRenderHeight === normalized) return;
    this.viewportRenderHeight = normalized;
    this.refreshPostProcessQualityBudgets();
  }

  /** 由 FrameRateGovernor 在 4K 重载/充裕时联动下调或恢复 SSAO2/SSR 后处理降档等级。 */
  setGovernorPostProcessDegradeLevel(level: 0 | 1 | 2): void {
    if (this.document.disposed) return;
    const normalized: 0 | 1 | 2 = level === 2 ? 2 : level === 1 ? 1 : 0;
    if (this.governorPostProcessDegradeLevel === normalized) return;
    this.governorPostProcessDegradeLevel = normalized;
    this.refreshPostProcessQualityBudgets();
  }

  getGovernorPostProcessDegradeLevel(): 0 | 1 | 2 {
    return this.governorPostProcessDegradeLevel;
  }

  private resolveEffectiveLowPowerGpu(
    override: boolean | undefined,
    explicitUrlOverride: boolean,
  ): boolean {
    if (explicitUrlOverride) return false;
    return override ?? resolveLowPowerGpuFromProfile(this.getGpuCapabilityProfile());
  }

  private refreshPostProcessQualityBudgets(): void {
    const lowPowerGpu = this.resolveEffectiveLowPowerGpu(
      this.activeLowPowerGpuOverride,
      this.activePerformanceExplicitUrlOverride,
    );
    const preset = resolveEffectivePerformancePresetForGpu(
      this.activePerformanceProfile,
      lowPowerGpu,
      this.activePerformanceExplicitUrlOverride,
    );
    const height = this.viewportRenderHeight;
    const degradeLevel = this.governorPostProcessDegradeLevel;
    const needsHeightBudget = height > 0 && (height >= 1440 || height > preset.postProcessMaxHeight);
    const needsBudget =
      preset.id !== 'fidelity'
      || lowPowerGpu
      || height >= 1800
      || degradeLevel > 0;
    const qualityBudget = !needsBudget
      ? null
      : {
          ...(preset.id !== 'fidelity' ? { performanceTier: preset.id } : {}),
          ...(lowPowerGpu ? { lowPowerGpu: true } : {}),
          ...(needsHeightBudget ? { renderHeight: height, postProcessMaxHeight: preset.postProcessMaxHeight } : {}),
          ...(degradeLevel > 0 ? { governorDegradeLevel: degradeLevel } : {}),
        };
    this.setSsaoQualityBudget(qualityBudget);
    this.setSsrQualityBudget(qualityBudget);
    this.environment.setAppearancePerformanceTier(preset.id, lowPowerGpu);
  }

  /**
   * 扫描当前场景中满足安全准入条件（纯静态、无脚本、无遥测驱动、无动画、非阵列、非告警/特效绑定目标、不透明）的设备并登记到
   * StaticDeviceDataTextureBatchController，同步高亮与显隐至 LUT；不修改 SceneDocument，动态设备原样保留。
   */
  async syncStaticDeviceDtxCandidates(): Promise<number> {
    if (this.document.disposed || !this.staticDeviceDtxEnabled) return 0;
    const controller = await this.ensureStaticDeviceDtxBatchController();
    if (!controller || this.document.disposed || !this.staticDeviceDtxEnabled) return 0;
    const shadowDoc = this.document.shadowDocument;
    const alarmIndependentIds = shadowDoc ? collectAlarmIndependentEntityIds(shadowDoc) : null;
    const effectTargetIds = shadowDoc ? collectDigitalTwinEffectTargetIds(shadowDoc) : null;
    const selectedIds = this.getActiveHighlightedEntityIds();
    const entries: import('./StaticDeviceDataTextureBatchController').StaticDeviceBatchEntry[] = [];
    const nextEntityRefs = new Map<string, unknown>();
    for (const [entityId, model] of this.assets.models.entries()) {
      if (model.telemetryProxySource || model.modelArrayBatch || model.paintingLineStaticBatch) continue;
      if (!model.meshes.length || !model.measurementReady) continue;
      if (alarmIndependentIds?.has(entityId) || effectTargetIds?.has(entityId)) continue;
      const snapshot = model.entitySnapshot;
      if (snapshot?.components.modelArrayInstance) continue;
      const modelAsset = snapshot?.components.modelAsset ?? model.resolvedModelAsset;
      const hasScripts = Boolean(
        model.externalScriptRuntime
        || modelAsset?.scriptAssets?.length
        || modelAsset?.parameterScriptMetadata?.length
        || modelAsset?.animationScriptMetadata?.length,
      );
      const hasMotionOrTelemetry = Boolean(
        model.telemetryBinding
        || model.stackerCapable
        || model.conveyorCapable
        || model.rgvCapable
        || model.liftCapable
        || model.agvMapPlacement
        || snapshot?.components.telemetryBinding
        || snapshot?.components.modelGenerator
        || snapshot?.components.deviceSpawner
        || snapshot?.components.paintingLineGenerator,
      );
      const hasAnimations = Boolean(model.assetHandle?.animationGroups?.length);
      entries.push({
        entityId,
        meshes: model.meshes,
        visible: this.document.isEntityVisible(entityId),
        pickable: this.document.isEntityScenePickable(entityId),
        selected: selectedIds.has(entityId),
        hasMotion: hasMotionOrTelemetry,
        isDynamic: hasMotionOrTelemetry,
        hasUnknownScript: hasScripts,
        hasAnimations,
      });
      nextEntityRefs.set(entityId, shadowDoc?.entities[entityId] ?? snapshot ?? null);
    }
    this.staticDeviceDtxEntityRefs.clear();
    if (entries.length < 2) {
      controller.clearRegisteredDevices();
      return 0;
    }
    controller.clearRegisteredDevices();
    const count = controller.registerStaticDevices(entries, { rebuildNow: true });
    for (const [id, ref] of nextEntityRefs.entries()) {
      if (controller.hasManagedDevice(id)) {
        this.staticDeviceDtxEntityRefs.set(id, ref);
      }
    }
    return count;
  }

  /** 将正在编辑（拖拽、改参数、变更组件）的实体立即安全移出 DTX 静态合批与静态 PVS，恢复源网格可编辑与正确剔除。 */
  private releaseEntityFromStaticAccelerators(entityId: string): void {
    const dtx = this.staticDeviceDtxController;
    if (dtx && dtx.hasManagedDevice(entityId)) {
      dtx.unregisterDevice(entityId);
      this.staticDeviceDtxEntityRefs.delete(entityId);
    }
    const pvs = this.p2?.getSpatialGridPvs();
    if (pvs && pvs.isEnabled()) {
      const model = this.assets.models.get(entityId);
      if (model) {
        let unregistered = false;
        for (const mesh of model.meshes) {
          if (pvs.unregisterMesh(mesh)) unregistered = true;
        }
        if (unregistered) pvs.rebuildIndex();
      }
    }
  }

  /** 文档同步后校正已托管静态设备的删改、显隐与高亮，并避免编辑态变换实体被过期静态载体或旧 PVS 格子卡住。 */
  private reconcileStaticAcceleratorsAfterDocumentSync(document: SceneDocument): void {
    const dtx = this.staticDeviceDtxController;
    let pvsNeedsRebuild = false;
    const pvs = this.p2?.getSpatialGridPvs();
    const pvsActive = Boolean(pvs?.isEnabled());

    if (dtx && dtx.isEnabled() && this.staticDeviceDtxEntityRefs.size > 0) {
      const alarmIndependentIds = collectAlarmIndependentEntityIds(document);
      const effectTargetIds = collectDigitalTwinEffectTargetIds(document);
      dtx.batchStateUpdates(() => {
        for (const [entityId, prevRef] of [...this.staticDeviceDtxEntityRefs.entries()]) {
          const nextEntity = document.entities[entityId];
          const model = this.assets.models.get(entityId);
          if (
            !nextEntity
            || !model
            || alarmIndependentIds.has(entityId)
            || effectTargetIds.has(entityId)
            || nextEntity.components.telemetryBinding
            || nextEntity.components.modelArrayInstance
          ) {
            dtx.unregisterDevice(entityId);
            this.staticDeviceDtxEntityRefs.delete(entityId);
            if (pvsActive && model) {
              for (const mesh of model.meshes) {
                if (pvs!.unregisterMesh(mesh)) pvsNeedsRebuild = true;
              }
            }
            continue;
          }
          if (prevRef && prevRef !== nextEntity) {
            const prev = prevRef as SceneDocument['entities'][string];
            const onlyVisibilityChanged =
              prev.components === nextEntity.components
              && prev.parentId === nextEntity.parentId
              && prev.visible !== nextEntity.visible;
            if (onlyVisibilityChanged) {
              dtx.setEntityVisible(entityId, this.document.isEntityVisible(entityId));
              dtx.setEntityPickable(entityId, this.document.isEntityScenePickable(entityId));
              this.staticDeviceDtxEntityRefs.set(entityId, nextEntity);
            } else {
              // Transform / 模型 / 参数变更：立即解除托管恢复最新源网格，杜绝原地残留幽灵网格。
              dtx.unregisterDevice(entityId);
              this.staticDeviceDtxEntityRefs.delete(entityId);
              if (pvsActive) {
                for (const mesh of model.meshes) {
                  if (pvs!.unregisterMesh(mesh)) pvsNeedsRebuild = true;
                }
              }
            }
          }
        }
      });
    }
    if (pvsActive && pvsNeedsRebuild) {
      pvs!.rebuildIndex();
    }
    this.syncStaticDeviceDtxSelectionState();
  }

  /** 将选中/外部高亮态同步到已托管的静态设备 DTX LUT 槽位，实现零拆批高亮。 */
  private syncStaticDeviceDtxSelectionState(): void {
    const controller = this.staticDeviceDtxController;
    if (!controller || !controller.isEnabled()) return;
    const selectedIds = this.getActiveHighlightedEntityIds();
    controller.batchStateUpdates(() => {
      for (const entityId of this.assets.models.keys()) {
        if (!controller.hasManagedDevice(entityId)) continue;
        controller.setEntitySelected(entityId, selectedIds.has(entityId));
      }
    });
  }

  private getActiveHighlightedEntityIds(): Set<string> {
    const merged = new Set<string>(this.selection.selectedEntityIds);
    for (const id of this.selection.localHighlightedEntityIds) merged.add(id);
    for (const id of this.selection.externalHighlightedEntityIds) merged.add(id);
    return merged;
  }

  /**
   * 仅当当前档位启用空间网格加速且场景静态网格数量超过阈值（默认 500 或环境切块完成）时，
   * 按需动态加载并激活 2D 空间网格与 PVS 快速视锥筛选；停用时 100% 恢复原候选集提供者。
   */
  async syncSpatialGridPvsIfEligible(minStaticMeshes = 500): Promise<boolean> {
    if (this.document.disposed) return false;
    if (!this.spatialGridPvsEnabled) {
      this.p2?.getSpatialGridPvs()?.setEnabled(false);
      return false;
    }
    const envMeshes = this.environment.environmentRuntime?.getLightingSurfaces().map(surface => surface.mesh) ?? [];
    const totalMeshes = this.scene.meshes.length;
    if (totalMeshes < minStaticMeshes && envMeshes.length < 32) {
      return false;
    }
    const p2 = await this.ensureP2Optimizations();
    if (!p2 || this.document.disposed || !this.spatialGridPvsEnabled) return false;
    const controller = await p2.ensureSpatialGridPvs({ cellSizeMeters: 24, trackUntrackedSceneMeshes: true });
    if (!controller || this.document.disposed || !this.spatialGridPvsEnabled) return false;
    for (const mesh of envMeshes) {
      if (!mesh.isDisposed()) controller.registerStaticMesh(mesh);
    }
    for (const model of this.assets.models.values()) {
      const isDynamic = Boolean(
        model.telemetryBinding
        || model.stackerCapable
        || model.conveyorCapable
        || model.rgvCapable
        || model.liftCapable
        || model.externalScriptRuntime,
      );
      for (const mesh of model.meshes) {
        if (mesh.isDisposed()) continue;
        if (isDynamic) controller.registerDynamicMesh(mesh);
        else controller.registerStaticMesh(mesh);
      }
    }
    controller.rebuildIndex();
    controller.setEnabled(true);
    return true;
  }

  /**
   * 一站式应用大场景会话性能档位（高保真 / 平衡 / 流畅）：
   * 协调八叉树、硬件遮挡剔除、视锥优先加载、动态阴影分频、SSAO2/SSR 4K 高度预算、Bloom 缩放与分级 MSAA、
   * 贴图各向异性上限、BVH/GPU 拾取、静态设备 DTX 合批、2D 空间网格 PVS 及多灯分簇光照；不修改持久化 .scene.json。
   */
  applyLargeScenePerformanceProfile(
    profileId: LargeScenePerformanceProfileId,
    options?: { lowPowerGpu?: boolean; renderHeight?: number; explicitUrlOverride?: boolean },
  ): void {
    if (this.document.disposed) return;
    const explicitUrlOverride = options?.explicitUrlOverride === true;
    const effectiveLowPowerGpu = this.resolveEffectiveLowPowerGpu(
      options?.lowPowerGpu,
      explicitUrlOverride,
    );
    const preset = resolveEffectivePerformancePresetForGpu(
      profileId,
      effectiveLowPowerGpu,
      explicitUrlOverride,
    );
    this.activePerformanceProfile = preset.id;
    this.activeLowPowerGpuOverride = options?.lowPowerGpu;
    this.activePerformanceExplicitUrlOverride = explicitUrlOverride;
    if (typeof options?.renderHeight === 'number' && Number.isFinite(options.renderHeight) && options.renderHeight > 0) {
      this.viewportRenderHeight = Math.round(options.renderHeight);
    }
    this.governorPostProcessDegradeLevel = 0;

    this.setEnvironmentSelectionOctreeEnabled(preset.enableEnvironmentOctree);
    this.setOcclusionCullingEnabled(preset.enableOcclusionCulling);
    this.setViewportPriorityLoadingEnabled(preset.enableViewportPriorityLoading);
    this.setDynamicShadowRefreshInterval(preset.dynamicShadowRefreshInterval);
    this.refreshPostProcessQualityBudgets();
    this.setMaterialAnisotropyLevel(preset.maxAnisotropyLevel);
    this.setMeshBvhPickingEnabled(preset.enableMeshBvhPicking);
    this.setHybridGpuPickingEnabled(preset.enableHybridGpuPicking);
    void this.setClusteredLightingEnabled(preset.enableClusteredLighting).catch(() => undefined);

    const dtxOverride = readRequestedStaticDtxBatch();
    const shouldEnableDtx = dtxOverride ?? preset.enableStaticDeviceDtxBatch;
    this.setStaticDeviceDtxBatchingEnabled(shouldEnableDtx);
    if (shouldEnableDtx) {
      void this.syncStaticDeviceDtxCandidates().catch(() => undefined);
    }

    this.spatialGridPvsEnabled = preset.enableSpatialGridPvs;
    if (preset.enableSpatialGridPvs) {
      void this.syncSpatialGridPvsIfEligible().catch(() => undefined);
    } else {
      this.p2?.getSpatialGridPvs()?.setEnabled(false);
    }
  }

  getActiveLargeScenePerformanceProfile(): LargeScenePerformanceProfileId {
    return this.activePerformanceProfile;
  }

  getGeneratedCargoLightingFastPathMetrics() {
    return this.environment.getGeneratedCargoLightingFastPathMetrics();
  }

  /** 只影响本 Scene 的有界矩阵上传实验；不写场景文件，缺省关闭。 */
  setSparseMatrixUploadsEnabled(enabled: boolean): void { setSparseMatrixUploadsEnabled(this.scene, enabled); }

  /** 同构建 A/B：应在打开场景前设置，不原地切换已创建实例的共享资源所有权。 */
  setReadonlyGeometrySharingEnabled(enabled: boolean): void {
    this.assets.sharedModelAssetCache.setReadonlyGeometrySharingEnabled(enabled);
  }

  setSkyboxEnvironmentResolver(resolver: import('./SceneSkyboxRuntime').SkyboxEnvironmentResolver,
    onPrepared?: import('./SceneSkyboxRuntime').SkyboxEnvironmentPrepared,
    onReadiness?: (state: import('./SceneSkyboxRuntime').SkyboxReadiness) => void): void {
    this.environment.skyboxRuntime.setEnvironmentResolver(resolver, onPrepared, onReadiness);
  }

  syncSkybox(document: SceneDocument): void { return this.environment.syncSkybox(document); }

  syncEnvironment(environment: SceneEnvironmentSettings | null): void { return this.environment.syncEnvironment(environment); }

  syncDefaultCargoGenerator(defaultCargoGeneratorId: string | null): void { return this.environment.syncDefaultCargoGenerator(defaultCargoGeneratorId); }

  syncAppearance(document: SceneDocument): void { return this.environment.syncAppearance(document); }

  syncLighting(document: SceneDocument): void { return this.environment.syncLighting(document); }

  preflightLightingBake(document: SceneDocument, signal?: AbortSignal) { return this.environment.preflightLightingBake(document, signal); }

  setLightingDraftPreview(preview: import('../../editor/store/lightingManagementState').LightingDraftPreview | null) { return this.environment.setLightingDraftPreview(preview); }

  peekLightingClassificationForEntities(entityIds: readonly string[]) { return this.environment.peekLightingClassificationForEntities(entityIds); }

  getLightingClassification(): LightingClassificationEntry[] { return this.environment.getLightingClassification(); }

  setLightingPreview(debugVisible: boolean, beforeBake: boolean): void { return this.environment.setLightingPreview(debugVisible, beforeBake); }

  focusLightingNode(entityId: string, nodeKey: string): void { return this.environment.focusLightingNode(entityId, nodeKey); }

  getLightingBakeRuntimeError(): string | null { return this.environment.getLightingBakeRuntimeError(); }

  getLightingRuntimeDiagnostic() { return this.environment.getLightingRuntimeDiagnostic(); }

  getHybridLightingMetrics() { return this.environment.getHybridLightingMetrics(); }

  setLightingOptimizationOptions(options: Partial<import('./lightingOptimizationSettings.ts').LightingOptimizationOptions>): void {
    this.environment.setLightingOptimizationOptions(options);
  }

  getLightingOptimizationMetrics() { return this.environment.getLightingOptimizationMetrics(); }

  waitForLightingReady(): Promise<void> { return this.environment.waitForLightingReady(); }

  bakeLighting(document: SceneDocument, signal?: AbortSignal, progress?: (message: string, fraction?: number, phase?: string) => void): Promise<SceneLightingBakeSnapshot> { return this.environment.bakeLighting(document, signal, progress); }

  applyEnvironment(
    environment: SceneEnvironmentSettings,
    options: SceneEnvironmentApplyOptions,
  ): Promise<EnvironmentApplyResult> { return this.environment.applyEnvironment(environment, options); }

  getEnvironmentGizmoTarget(): TransformNode | null { return this.environment.getEnvironmentGizmoTarget(); }

  getEnvironmentWorldBounds(): EnvironmentWorldBounds | null { return this.environment.getEnvironmentWorldBounds(); }

  getOpeningEnvironmentSnapshot() { return this.environment.getOpeningEnvironmentSnapshot(); }

  setEnvironmentAdjustmentActive(active: boolean): void { return this.environment.setEnvironmentAdjustmentActive(active); }

  findLayerChangePlatformLocator(assetCode: string, aisleCode: string): LocatorRuntimeEntry | null { return this.locators.findLayerChangePlatformLocator(assetCode, aisleCode); }

  isModelReady(entityId: string): boolean { return this.readiness.isModelReady(entityId); }

  getSkyboxReadiness(): { phase: 'idle' | 'loading' | 'ready' | 'error'; message: string | null; sourceUrl: string | null } { return this.readiness.getSkyboxReadiness(); }

  retrySkyboxLoading(): void { return this.readiness.retrySkyboxLoading(); }

  retryFailedSceneResources(document: SceneDocument, hierarchySelectionIds?: readonly string[]): number { return this.readiness.retryFailedSceneResources(document, hierarchySelectionIds); }

  getInitialLoadSnapshot() { return this.readiness.getInitialLoadSnapshot(); }

  getModelReadinessError(entityId: string): string | null { return this.readiness.getModelReadinessError(entityId); }

  setTelemetryPerformanceTimingEnabled(enabled: boolean): void { return this.telemetry.setTelemetryPerformanceTimingEnabled(enabled); }

  getTelemetryPerformanceMetrics() { return this.telemetry.getTelemetryPerformanceMetrics(); }

  public onModelStatisticsChanged?: (snapshot: SceneModelStatisticsSnapshot) => void;
  onAlarmActivated?: (event: AlarmActivation) => void;



  dispose(): void {
    if (!this.document.beginDisposal()) return;
    this.cancelDecoderWarmup?.();
    this.cancelDecoderWarmup = null;
    this.onGpuCapabilityProfileReady = null;
    setSceneScriptStartMaterialDirtyGuardEnabled(this.scene, null);
    const cleanup = (resource: string, action: () => void) => runSceneRuntimeCleanup(this.lifecycleContext, resource, action);
    cleanup('场景打开记录', () => this.completeProjectOpenRuntime('cancelled', 'aborted'));

    // 先封闭新工作和异步回写；预览与本帧抑制必须在模型仍然存活时归还。
    cleanup('停止统计通知', () => this.readiness.stopUpdates());
    cleanup('停止遥测帧', () => this.telemetry.stopUpdates());
    cleanup('停止生成产物', () => this.outputs.stopUpdates());
    cleanup('停止模型入场', () => this.effects.stopUpdates());
    cleanup('停止模型加载', () => this.assets.stopUpdates());
    cleanup('停止阵列更新', () => this.arrays.stopUpdates());
    cleanup('停止 CAD 加载', () => this.cad.stopUpdates());
    cleanup('停止环境任务', () => this.environment.stopUpdates());
    cleanup('遥测预览复位', () => this.telemetry.endTelemetryPreview());
    cleanup('实验性 FrameGraph 管线', () => {
      this.frameGraphLoadPromise = null;
      this.frameGraphController?.dispose();
      this.frameGraphController = null;
    });
    cleanup('解绑静态设备 DTX 拾取解析器', () => this.selection.setStaticBatchPickResolver(null));
    cleanup('静态设备 DTX 合批', () => {
      this.staticDeviceDtxEnabled = false;
      this.staticDeviceDtxLoadPromise = null;
      this.staticDeviceDtxEntityRefs.clear();
      this.staticDeviceDtxController?.dispose();
      this.staticDeviceDtxController = null;
    });
    cleanup('WebGPU 快照渲染', () => {
      this.webGpuSnapshotMode = 'off';
      this.webGpuSnapshotLoadPromise = null;
      this.webGpuSnapshotController?.dispose();
      this.webGpuSnapshotController = null;
    });
    cleanup('多光源聚类容器', () => {
      this.clusteredLightingEnabled = false;
      this.clusteredLightingLoadPromise = null;
      this.clusteredLightingController?.dispose();
      this.clusteredLightingController = null;
    });
    cleanup('Fetch 运行时', () => this.fetch.dispose());
    cleanup('就绪统计', () => this.readiness.dispose());
    cleanup('货格高亮', () => this.selection.clearSlotHighlights());
    cleanup('变换预览', () => this.transforms.dispose());

    // GI 派生资源先归还，效果与选择能力仍供业务模型释放时解绑。
    cleanup('环境与 GI', () => this.environment.disposeEnvironment());
    cleanup('基础网格', () => this.presentation.disposeMeshes());
    cleanup('定位器', () => this.locators.dispose());
    cleanup('CAD 参考图', () => this.cad.dispose());
    cleanup('输送线轨迹', () => this.presentation.disposeTrajectories());
    cleanup('模型实例', () => this.assets.disposeModels());
    cleanup('参数变体', () => this.variants.dispose());
    cleanup('阵列代理及索引', () => this.arrays.dispose());
    cleanup('生成产物', () => this.outputs.dispose());
    cleanup('POI 效果', () => this.effects.disposeEffects());
    cleanup('遥测资源', () => this.telemetry.dispose());
    cleanup('实体灯光', () => this.presentation.dispose());
    cleanup('巡检与漫游标记', () => this.patrol.dispose());
    cleanup('点击、告警与大屏', () => this.effects.dispose());

    // 所有共享资源消费者退出后才释放缓存与选择层，文档引用最后清空。
    cleanup('阴影与天空', () => this.environment.dispose());
    cleanup('共享模型资产', () => this.assets.dispose());
    cleanup('P2', () => {
      this.p2?.dispose();
      this.p2 = this.p2p = null;
    });
    cleanup('GIS 运行时', () => {
      this.desiredGisConfig = null;
      this.gisRuntimeLoadPromise = null;
      this.gisRuntime?.dispose();
      this.gisRuntime = null;
    });
    cleanup('VRAM 预算账本', () => {
      this.environment.environmentAssetCache.attachVramBudgetLedger(null);
      this.vramBudgetLedger.dispose();
    });
    cleanup('选择状态', () => this.selection.dispose());
    cleanup('场景文档', () => this.document.dispose());
    this.preparationClassificationGate = null;
    this.preparationClassificationSession = null;
  }
}
