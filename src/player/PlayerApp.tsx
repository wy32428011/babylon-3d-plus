import { RuntimeFollowControls } from '../shared/ui/RuntimeFollowControls';
import { resolvePackageOpeningSettings } from '../editor/model/sceneOpeningAnimation';
import type { OpeningSnapshot } from '../runtime/opening/GeographicOpeningRuntime';
import { createSceneOpeningPlayback } from '../shared/opening/createSceneOpeningPlayback';
import { SceneModelEntrancePlayback } from '../shared/opening/SceneModelEntrancePlayback';
import { normalizeSceneModelEntranceSettings } from '../editor/model/sceneModelEntrance';
import type { OpeningPlaybackCoordinator } from '../shared/opening/OpeningPlaybackCoordinator';
import { OpeningAnimationOverlay } from '../shared/ui/OpeningAnimationOverlay';
import { OpeningReplayButton } from './OpeningReplayButton';
import { GeographicOpeningBridge } from './geographicOpeningBridge';
import { configureEffectDataTransport } from '../runtime/effects/EffectDataRuntime';
import type { AlarmActivation } from '../runtime/babylon/AlarmManagerRuntime';
import { executeChartMarkerClick } from '../runtime/babylon/chartMarkerClick';
import { openChartMarkerSceneInNewWindow } from '../runtime/babylon/chartMarkerNavigation';
import { CHART_MARKER_REFRESH_EVENT } from '../shared/chartMarkerEmbed';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { deserializeScene } from '../editor/project/SceneSerializer';
import { clearDeploymentAssetManifest, installDeploymentAssetManifest } from '../runtime/assets/editorAssetUrl';
import { fetchRuntimeAsset } from '../runtime/assets/runtimeAssetFetch';
import { clearCompositionCache } from '../runtime/babylon/composition/compositionCargoCache';
import type { PublishedReleaseCacheState } from './publishedReleasePrefetch';
import { PublishedCacheStatus } from './PublishedCacheStatus';
import { getPublishedAssetLoadDiagnostics, installPublishedViewerCache } from './publishedBabylonCache';
import { createBabylonViewportAsync, isSoftwareWebGLFallbackAllowed, type BabylonViewport, type BabylonViewportRuntimeStatus } from '../runtime/babylon/createEngine';
import { resolveViewportBackend } from '../runtime/babylon/viewportBackend';
import { useViewportCanvas } from '../runtime/babylon/useViewportCanvas';
import { applySavedSceneCameraView } from '../runtime/babylon/sceneCameraView';
import { DIGITAL_TWIN_CAMERA_CONTROL_STANDARD } from '../runtime/babylon/cameraControlStandard';
import { SceneRuntime, type SceneRuntimeModelLoadProgress } from '../runtime/babylon/SceneRuntime';
import { ScenePerformanceMonitor } from '../runtime/babylon/ScenePerformanceMonitor';
import { DataPlatformScreenOverlay } from '../runtime/babylon/DataPlatformScreenOverlay';
import { DataPlatformViewportScreenOverlay } from '../runtime/babylon/DataPlatformViewportScreenOverlay';
import type { DataPlatformScreenOverlayItem } from '../runtime/babylon/SceneRuntime';
import { findDigitalTwinAsset, buildDigitalTwinAssetIndex, type DigitalTwinAssetIndex } from '../shared/digitalTwinAssetCodes';
import { buildDigitalTwinSlotIndex, type DigitalTwinSlotCoordinate } from '../shared/digitalTwinSlotCodes';
import { bindSceneModelSelectionPointer } from '../shared/sceneModelSelectionPointer';
import { readUtf8ResponseText } from '../shared/text/strictUtf8';
import {
  AutoPatrolPlaybackController,
  collectAutoPatrolPlaybackRoutes,
  findAutoStartPatrolRoute,
  findFirstPlayablePatrolRoute,
  type AutoPatrolPlaybackRoute,
  type AutoPatrolPlaybackSnapshot,
} from '../runtime/babylon/AutoPatrolPlaybackController';
import { AutoPatrolRuntimeIntegration } from '../runtime/patrol/AutoPatrolRuntimeIntegration';
import {
  createSceneCameraPoseFromReplayCamera,
  type AutoPatrolInspectionReplayCamera,
} from '../runtime/patrol/AutoPatrolInspectionReplayController';
import type { AutoPatrolInspectionRecordStore } from '../runtime/patrol/AutoPatrolInspectionRecordStore';
import { mqttRuntimeStatusStore } from '../runtime/mqtt/mqttRuntimeStatus';
import { MqttStackerTelemetryClient } from '../runtime/mqtt/MqttStackerTelemetryClient';
import {
  parseDeploymentAssetManifest,
  parseDigitalTwinAllowedParentOrigins,
  parseDigitalTwinProjectRuntimeConfig,
  parsePlayerRuntimeConfig,
  resolveEffectDataServiceBaseUrl,
  type DigitalTwinProjectRuntimeConfig,
  type PlayerRuntimeConfig,
} from './runtimeConfig';
import { DigitalTwinInteractionController, resolveViewerInspectionTarget } from './DigitalTwinInteractionController';
import { isDigitalTwinInspectionBinding } from './digitalTwinInteractionProtocol';
import { inspectionConfigurationMatches } from '../editor/model/inspectionBinding';
import { createViewerModelClickHandler } from './viewerModelClick';
import type { DataPlatformScreenCommand } from '../runtime/babylon/dataPlatformScreenBridge';
import type { DataPlatformViewportScreenComponent } from '../editor/model/dataPlatformScreen';
import type { SceneDocument } from '../editor/model/SceneDocument';
import { hasManualRoamSpawnEntity, resolveManualRoamSpawnPose, resolveManualRoamAvatarSource } from '../editor/model/manualRoamSpawn';
import {
  CLICK_EVENT_FOCUS_DURATION_MS,
  CLICK_EVENT_FOCUS_RADIUS_SCALE,
  type ClickEventBindingPickedCell,
} from '../editor/model/clickEventBinding';
import {
  bindStatusOverlayPointerChordToggle,
  formatPlayerStatusFps,
  PLAYER_STATUS_FPS_SAMPLE_INTERVAL_MS,
  resolveInitialPlayerStatusOverlayVisibility,
  resolvePlayerFloatingControlToggle,
  shouldShowPlayerFloatingControl,
  shouldShowPlayerStatusOverlay,
  type PlayerFloatingControl,
} from './statusOverlayControls';
import { resolvePlayerLightingRuntimeStatus, updatePlayerRuntimeMessage } from './playerLightingRuntimeStatus';
import {
  AutoPatrolControls,
  type AutoPatrolControlAction,
  type AutoPatrolControlPayload,
} from '../shared/ui/AutoPatrolControls';
import { ManualRoamControls } from '../shared/ui/ManualRoamControls';
import { useAutoPatrolInspectionHistory } from '../shared/ui/useAutoPatrolInspectionHistory';
import { SceneLoadingMask } from '../shared/ui/SceneLoadingMask';
import { useDigitalTwinFullscreen } from './useDigitalTwinFullscreen';
import {
  parseDigitalTwinHostRenderPixelRatioState,
  syncDigitalTwinViewerRenderSize,
} from './digitalTwinDisplayBridge';
import {
  createInitialManualRoamSnapshot,
  ManualRoamRuntime,
  type ManualRoamSnapshot,
  type ManualRoamTouchAction,
} from '../runtime/roam/ManualRoamRuntime';
import type {
  ManualRoamConfig,
  ManualRoamLocomotionMode,
  ManualRoamViewMode,
} from '../runtime/roam/manualRoamCore';
import { createDefaultManualRoamCollisionBoundsResolver } from '../runtime/roam/manualRoamCollisionBounds';
import { computePlayerLoadingProgress } from './playerLoadingProgress';
import { PlayerInitialLoadMonitor } from './playerInitialLoadMonitor';
import { DeferredAutoPatrolStartGate } from './deferredAutoPatrolStartGate';
import { PlayerInitialLoadGate } from './playerInitialLoadState';
import { restorePlayerGlobalOverview } from './playerGlobalOverview';
import {
  isPlayerPerformanceEnabled,
  startPlayerPerformanceSession,
  type PlayerPerformanceSession,
  type PlayerPerformanceSample,
} from './playerPerformanceDiagnostics';
import { resolvePublishedFetchConfig, startPublishedFetchDrive } from './publishedFetchDrive';
import {
  normalizeHistoryReplaySettings,
  type HistoryReplaySettings,
  type HistoryTimeRange,
} from '../runtime/history/historyReplayContract';
import type { TelemetryAdapterConfig } from '../runtime/mqtt/deviceTelemetry';
import type { HistoryReplayController } from './history/HistoryReplayController';
import './player.css';

const LazyHistoryReplayPanel = lazy(() =>
  import('./history/HistoryReplayPanel').then((mod) => ({ default: mod.HistoryReplayPanel })),
);

type PlayerPhase = 'loading' | 'ready' | 'blocked';

const IDLE_AUTO_PATROL_SNAPSHOT: AutoPatrolPlaybackSnapshot = {
  phase: 'idle',
  routeId: null,
  routeName: null,
  currentWaypointIndex: null,
  waypointCount: 0,
  pausedByManualInput: false,
  canReturnToStart: false,
  playbackRate: 1,
  viewMode: 'orbit',
  automaticViewMode: 'orbit',
  manualCameraOverride: false,
  taskId: null,
  eventCount: 0,
  lastEvent: null,
};

/** 将未知异常转换成状态层可展示消息。 */
function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 入口配置始终读取网络；只有已确认发布版本的静态文件允许持久缓存。 */
async function fetchJson(url: URL, signal: AbortSignal): Promise<unknown> {
  const response = await fetchRuntimeAsset(url.href, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`读取 ${url.pathname} 失败：HTTP ${response.status}。`);
  return JSON.parse(await readUtf8ResponseText(response, `文件 ${url.pathname}`)) as unknown;
}

/** 数字孪生部署每次启动都从数据中台读取项目级配置，因此回滚版本不会回滚运行配置。 */
async function fetchDigitalTwinRuntimeConfig(
  config: PlayerRuntimeConfig,
  signal: AbortSignal,
): Promise<DigitalTwinProjectRuntimeConfig | null> {
  if (!config.digitalTwin) return null;
  const endpoint = new URL(config.digitalTwin.runtimeConfigEndpoint, document.baseURI);
  const response = await fetch(endpoint, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ projectId: config.digitalTwin.projectId }),
    signal,
  });
  if (!response.ok) throw new Error(`读取项目运行配置失败：HTTP ${response.status}。`);
  const runtimeConfig = parseDigitalTwinProjectRuntimeConfig(JSON.parse(
    await readUtf8ResponseText(response, '项目运行配置响应'),
  ) as unknown);
  if (runtimeConfig.projectId !== config.digitalTwin.projectId) throw new Error('项目运行配置与部署项目不匹配。');
  return runtimeConfig;
}

function applyDigitalTwinRuntimeConfig(
  config: PlayerRuntimeConfig,
  runtimeConfig: DigitalTwinProjectRuntimeConfig | null,
): PlayerRuntimeConfig {
  if (!runtimeConfig) return config;
  if (!runtimeConfig.runtimeEnabled) throw new Error('该数字孪生项目当前已在数据中台停用。');
  // 中台未配置地址时沿用已校验的发布包地址，避免空值覆盖导致 MQTT 被禁用。
  const address = runtimeConfig.mqttBrokerUrl ?? config.mqtt.address;
  return {
    ...config,
    mqtt: {
      ...config.mqtt,
      address,
      enabled: config.mqtt.enabled && Boolean(address) && config.mqtt.subscriptions.length > 0,
    },
  };
}
/** 按已确认的发布版本读取场景，保留 SceneSerializer 的统一校验入口。 */
async function fetchText(url: URL, signal: AbortSignal): Promise<string> {
  const response = await fetchRuntimeAsset(url.href, { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`读取 ${url.pathname} 失败：HTTP ${response.status}。`);
  return readUtf8ResponseText(response, `文件 ${url.pathname}`);
}

/** 解析 URL 参数中的起止时间（毫秒时间戳），否则按默认回溯跨度构建范围。 */
function resolveInitialHistoryRange(search: string, defaultRangeMinutes: number): HistoryTimeRange {
  const params = new URLSearchParams(search);
  const rawFrom = Number(params.get('from'));
  const rawTo = Number(params.get('to'));
  if (
    Number.isSafeInteger(rawFrom) &&
    Number.isSafeInteger(rawTo) &&
    rawFrom > 0 &&
    rawTo > rawFrom
  ) {
    return { from: rawFrom, to: rawTo };
  }
  const to = Date.now();
  const spanMs = Math.max(5, Math.min(43_200, defaultRangeMinutes || 60)) * 60_000;
  return { from: to - spanMs, to };
}

/** 把 #RRGGBB 同步到 Babylon 清屏色。 */
function applySceneBackground(viewport: BabylonViewport, color: string): void {
  viewport.scene.clearColor.set(
    Number.parseInt(color.slice(1, 3), 16) / 255,
    Number.parseInt(color.slice(3, 5), 16) / 255,
    Number.parseInt(color.slice(5, 7), 16) / 255,
    1,
  );
}

/** 独立 Web Viewer 根组件，负责配置、资源、场景、遥测和完整释放生命周期。 */
export function PlayerApp() {
  const playerRootRef = useRef<HTMLElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { revision: canvasRevision, attachCanvas, replaceCanvas } = useViewportCanvas(canvasRef);
  const sceneFullscreen = useDigitalTwinFullscreen(playerRootRef);
  const viewportRef = useRef<BabylonViewport | null>(null);
  const chartMarkerClickRef = useRef<((entityId: string, allowSceneSwitch: boolean) => boolean) | null>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const performanceSessionRef = useRef<PlayerPerformanceSession | null>(null);
  const autoPatrolPlaybackRef = useRef<AutoPatrolPlaybackController | null>(null);
  const autoPatrolStartGateRef = useRef<DeferredAutoPatrolStartGate | null>(null);
  const manualRoamRef = useRef<ManualRoamRuntime | null>(null);
  const dataPlatformScreenContextRef = useRef<{
    sceneDocument: SceneDocument;
    assetIndex: DigitalTwinAssetIndex;
  } | null>(null);
  const [phase, setPhase] = useState<PlayerPhase>('loading');
  const [viewerSelectedEntityIds, setViewerSelectedEntityIds] = useState<string[]>([]);
  const [viewportScreen, setViewportScreen] = useState<DataPlatformViewportScreenComponent | null>(null);
  const [autoPatrolRoutes, setAutoPatrolRoutes] = useState<AutoPatrolPlaybackRoute[]>([]);
  const [autoPatrolSnapshot, setAutoPatrolSnapshot] = useState<AutoPatrolPlaybackSnapshot>(IDLE_AUTO_PATROL_SNAPSHOT);
  const [autoPatrolRecordStore, setAutoPatrolRecordStore] = useState<AutoPatrolInspectionRecordStore | null>(null);
  const [manualRoamSnapshot, setManualRoamSnapshot] = useState<ManualRoamSnapshot>(createInitialManualRoamSnapshot);
  /** 发布场景是否包含手动漫游 POI；无出生点时不渲染漫游面板、不创建漫游运行时。 */
  const [hasManualRoamSpawn, setHasManualRoamSpawn] = useState(false);
  const [message, setMessage] = useState('场景加载中...');
  const [isHistoryUrlMode] = useState(() =>
    new URL(window.location.href).searchParams.getAll('mode').includes('history'),
  );
  const [twinHistoryConfig, setTwinHistoryConfig] = useState<{
    settings: HistoryReplaySettings;
    projectId: string;
    apiBaseUrl: string | null;
    mqttAdapter: TelemetryAdapterConfig;
  } | null>(null);
  const twinHistoryControllerRef = useRef<HistoryReplayController | null>(null);
  const [twinHistoryController, setTwinHistoryController] = useState<HistoryReplayController | null>(null);
  const twinHistoryAutoOpenedRef = useRef(false);
  const twinHistoryOpenSeqRef = useRef(0);
  const twinHistoryOpeningRef = useRef(false);
  const [runtimeMessage, setRuntimeMessage] = useState<string | null>(null);
  const [lightingRuntimeStatus, setLightingRuntimeStatus] = useState<string | null>(null);
  const [chartMarkerError, setChartMarkerError] = useState('');
  const [chartMarkerFallbackUrl, setChartMarkerFallbackUrl] = useState('');
  const [viewportRuntimeIssue, setViewportRuntimeIssue] = useState(false);
  const [environmentRuntimeIssue, setEnvironmentRuntimeIssue] = useState(false);
  const [statusOverlayVisible, setStatusOverlayVisible] = useState(false);
  const [dismissedStatusIssue, setDismissedStatusIssue] = useState<string | null>(null);
  const openedDigitalTwinFloatingControlRef = useRef<PlayerFloatingControl | null>(null);
  const [openedDigitalTwinFloatingControl, setOpenedDigitalTwinFloatingControl] = useState<PlayerFloatingControl | null>(null);
  const [playerFps, setPlayerFps] = useState<number | null>(null);
  const [performanceEnabled, setPerformanceEnabled] = useState(() => isPlayerPerformanceEnabled(window.location.search));
  const [performanceSnapshot, setPerformanceSnapshot] = useState<PlayerPerformanceSample | null>(null);
  const [performanceMessage, setPerformanceMessage] = useState('');
  const [manualPerformanceReport, setManualPerformanceReport] = useState('');
  const [config, setConfig] = useState<PlayerRuntimeConfig | null>(null);
  const [startupPercent, setStartupPercent] = useState(6);
  const [modelLoadProgress, setModelLoadProgress] = useState<SceneRuntimeModelLoadProgress | null>(null);
  /** 首次场景加载全部结算后置位：后续按需加载（如 MQTT 货物模板）不再重新弹出全屏蒙版。 */
  const [initialLoadCompleted, setInitialLoadCompleted] = useState(false);
  const [entrancePreparation, setEntrancePreparation] = useState<ReturnType<SceneRuntime['getModelEntranceSnapshot']> | null>(null);
  const [openingActive, setOpeningActive] = useState(false);
  const openingActiveRef = useRef(false);
  openingActiveRef.current = openingActive;
  const [openingSnapshot, setOpeningSnapshot] = useState<OpeningSnapshot | null>(null);
  const [openingSettings, setOpeningSettings] = useState(() => resolvePackageOpeningSettings(undefined));
  const openingPlaybackRef = useRef<OpeningPlaybackCoordinator | null>(null);
  const replayOpeningRef = useRef<() => void>(() => {});
  const cancelOpeningForCommandRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!openingActive) return;
    const handle = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (openingSettings.allowSkip) openingPlaybackRef.current?.skip();
    };
    window.addEventListener('keydown', handle, true);
    return () => window.removeEventListener('keydown', handle, true);
  }, [openingActive, openingSettings.allowSkip]);
  const [initialLoadNotice, setInitialLoadNotice] = useState('');
  const [releaseCacheState, setReleaseCacheState] = useState<PublishedReleaseCacheState | null>(null);
  const initialLoadMonitorRef = useRef<(() => void) | null>(null);
  /** 首次场景加载是否仍在途：驱动超时兜底与蒙版显示。 */
  const initialLoadingInProgress = phase !== 'blocked' && !initialLoadCompleted;

  useEffect(() => {
    if (!initialLoadingInProgress) return undefined;
    const timer = window.setInterval(() => {
      initialLoadMonitorRef.current?.();
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [initialLoadingInProgress]);
  const mqttStatus = useSyncExternalStore(
    mqttRuntimeStatusStore.subscribe,
    mqttRuntimeStatusStore.getSnapshot,
    mqttRuntimeStatusStore.getSnapshot,
  );
  const applyHistoryReplayCamera = useCallback((camera: AutoPatrolInspectionReplayCamera): void => {
    viewportRef.current?.applyCameraPose(createSceneCameraPoseFromReplayCamera(camera), { animate: false });
  }, []);
  const updateOpenedDigitalTwinFloatingControl = useCallback((control: PlayerFloatingControl | null): void => {
    openedDigitalTwinFloatingControlRef.current = control;
    setOpenedDigitalTwinFloatingControl(control);
  }, []);
  const beginHistoryReplay = useCallback((): void => {
    autoPatrolStartGateRef.current?.cancelPending();
    manualRoamRef.current?.setEnabled(false);
    autoPatrolPlaybackRef.current?.stop();
    viewportRef.current?.cancelCameraTransition('manual-input');
  }, []);
  const handleDataPlatformScreenCommand = useCallback((
    _item: DataPlatformScreenOverlayItem | null,
    command: DataPlatformScreenCommand,
  ): void => {
    const runtime = runtimeRef.current;
    const context = dataPlatformScreenContextRef.current;
    if (!runtime || !context) return;
    if (command.type === 'screen.clearSelection') {
      runtime.clearExternalHighlight();
      return;
    }

    const entityId = command.payload.entityId
      ?? (command.payload.assetCode
        ? (() => {
          const lookup = findDigitalTwinAsset(context.assetIndex, command.payload.assetCode);
          return lookup.status === 'found' ? lookup.entityId : null;
        })()
        : null);
    if (!entityId || !context.sceneDocument.entities[entityId]) {
      setRuntimeMessage('大屏联动目标不存在或资产编号不唯一。');
      return;
    }

    runtime.setExternalHighlightEntityIds([entityId]);
    if (command.type !== 'screen.focusEntity') return;
    cancelOpeningForCommandRef.current();
    const bounds = runtime.getEntitiesFocusBounds([entityId]);
    const viewport = viewportRef.current;
    if (!bounds || !viewport) {
      setRuntimeMessage('大屏联动目标的三维几何尚未就绪。');
      return;
    }
    viewport.focusOnBounds(bounds, { animate: true, durationMs: CLICK_EVENT_FOCUS_DURATION_MS });
  }, []);
  const handleViewportDataPlatformScreenCommand = useCallback((command: DataPlatformScreenCommand): void => {
    handleDataPlatformScreenCommand(null, command);
  }, [handleDataPlatformScreenCommand]);
  const {
    history: autoPatrolHistory,
    handleHistoryAction,
    pauseReplay: pauseHistoryReplay,
  } = useAutoPatrolInspectionHistory({
    recordStore: autoPatrolRecordStore,
    applyCamera: applyHistoryReplayCamera,
    onReplayStart: beginHistoryReplay,
    onError: setRuntimeMessage,
  });

  useEffect(() => {
    const initialCanvas = canvasRef.current;
    if (!initialCanvas) return;
    let canvas: HTMLCanvasElement = initialCanvas;

    const abortController = new AbortController();
    let disposed = false;
    let publishedCache: Awaited<ReturnType<typeof installPublishedViewerCache>> = null;
    let viewport: BabylonViewport | null = null;
    let runtime: SceneRuntime | null = null;
    let autoPatrolPlayback: AutoPatrolPlaybackController | null = null;
    let autoPatrolIntegration: AutoPatrolRuntimeIntegration | null = null;
    let manualRoam: ManualRoamRuntime | null = null;
    let interactionController: DigitalTwinInteractionController | null = null;
    let openingBridge: GeographicOpeningBridge | null = null;
    let sceneOpeningSettings = resolvePackageOpeningSettings(undefined);
    let sceneModelEntranceSettings = normalizeSceneModelEntranceSettings(undefined);
    let modelEntrancePlayback: SceneModelEntrancePlayback | null = null;
    const prepareModelEntrance = (signal?: AbortSignal): Promise<void> => {
      if (modelEntrancePlayback && !modelEntrancePlayback.isDisposed) return modelEntrancePlayback.ready;
      if (disposed || !runtime || !viewport || !sceneModelEntranceSettings.enabled) return Promise.resolve();
      modelEntrancePlayback = new SceneModelEntrancePlayback({ runtime, container: canvas.parentElement!, settings: sceneModelEntranceSettings,
        signal,
        isReady: () => runtime?.isModelEntranceReady() ?? false,
        // 没有可见性能力的旧宿主沿用容器可见性；支持能力的宿主明确隐藏时暂停。
        isHostVisible: () => !openingBridge?.hasHostVisibilitySupport() || openingBridge.isHostVisible(),
        subscribeToHostVisibility: listener => openingBridge?.subscribeVisibility(listener) ?? (() => {}),
        onError: error => console.warn('[模型入场] 已恢复正常模型。', error),
      });
      return modelEntrancePlayback.ready;
    };
    let openingSuppressed = false;
    let openingFinished = false;
    let openingPlaybackRunning = false;
    let openingPlaybackGeneration = 0;
    setOpeningActive(false);
    setOpeningSnapshot(null);
    const cancelOpeningForCommand = (): void => {
      if (openingFinished || openingSuppressed || !sceneOpeningSettings.enabled) return;
      openingSuppressed = true;
      openingPlaybackRef.current?.cancel();
      openingBridge?.setPhase('skipped');
      setOpeningActive(false);
    };
    cancelOpeningForCommandRef.current = cancelOpeningForCommand;
    // 宿主握手可能晚于首条遥测；仅保留最新主题，在 ready 后确认报警仍有效再发送。
    let pendingAlarmTheme: AlarmActivation | null = null;
    const flushAlarmTheme = (): void => {
      const pending = pendingAlarmTheme;
      if (!pending?.theme || disposed) return;
      if (!runtime?.isAlarmActive(pending.managerId, pending.targetId)) { pendingAlarmTheme = null; return; }
      if (interactionController?.showScreen(pending.theme)) { pendingAlarmTheme = null; setChartMarkerError(''); }
    };
    const autoPatrolStartGate = new DeferredAutoPatrolStartGate();
    autoPatrolStartGateRef.current = autoPatrolStartGate;
    const startOpening = (replay = false): void => {
      if (disposed || !viewport || !runtime || openingPlaybackRunning) return;
      if (!sceneOpeningSettings.enabled || (!replay && openingSuppressed)) {
        openingFinished = true;
        if (!replay) modelEntrancePlayback?.start();
        return;
      }
      // 协调器是单次对象；每轮新建并隔离迟到回调，不重载三维与数据订阅。
      const generation = ++openingPlaybackGeneration;
      const replayTrigger = replay && document.activeElement instanceof HTMLElement ? document.activeElement : null;
      openingPlaybackRef.current?.dispose();
      openingPlaybackRunning = true;
      openingSuppressed = false;
      openingFinished = false;
      setOpeningSnapshot(null);
      openingBridge?.setPhase('waiting');
      const isCurrentPlayback = () => !disposed && generation === openingPlaybackGeneration;
      const playback = createSceneOpeningPlayback({
        container: canvas.parentElement!, settings: sceneOpeningSettings,
        getEnvironmentSnapshot: () => {
          if (!runtime) throw new Error('场景运行时尚未就绪，无法读取环境模型。');
          return runtime.getOpeningEnvironmentSnapshot();
        },
        waitUntilVisible: async signal => {
          const visible = await (openingBridge?.waitForHostVisible(signal) ?? Promise.resolve(true));
          if (!visible && !signal.aborted && !disposed) {
            console.warn('[Viewer opening] 未收到宿主开场可见确认，已跳过开场。请确认大屏前端已同步更新。');
          }
          return visible;
        },
        isHostVisible: () => openingBridge?.isHostVisible() ?? true,
        subscribeToHostVisibility: listener => openingBridge?.subscribeVisibility(listener) ?? (() => {}),
        onActiveChange: active => { if (isCurrentPlayback()) setOpeningActive(active); },
        onProgress: snapshot => {
          if (!isCurrentPlayback()) return;
          setOpeningSnapshot(snapshot);
          // 完成帧紧接着进入 onTerminal，不能把 handoff 再误报成一次 playing。
          if (snapshot.phase !== 'complete') openingBridge?.setPhase(snapshot.phase === 'handoff' ? 'handoff' : 'playing');
        },
        onTerminal: result => {
          if (!isCurrentPlayback()) return;
          openingPlaybackRunning = false;
          openingFinished = true;
          if (sceneOpeningSettings.enabled) console.info('[Viewer opening] 开场结束', { result, template: sceneOpeningSettings.template });
          setOpeningActive(false);
          setOpeningSnapshot(null);
          openingBridge?.setPhase(result === 'cancelled' ? 'skipped' : result);
          // 展示层会暂时隐藏入口；恢复布局后再归还键盘焦点，避免落到页面根节点。
          if (replayTrigger) requestAnimationFrame(() => {
            if (isCurrentPlayback() && replayTrigger.isConnected && document.activeElement === document.body) {
              replayTrigger.focus({ preventScroll: true });
            }
          });
          // 模型入场只属于首次加载；返回开场结束仅显露持续运行的场景。
          if (!replay) modelEntrancePlayback?.start();
        },
        onError: error => { if (isCurrentPlayback()) console.warn('[开场动画] 开场未完成，三维场景继续运行。', error); },
      });
      openingPlaybackRef.current = playback;
      void playback.start();
    };
    setInitialLoadCompleted(false);
    setEntrancePreparation(null);
    setInitialLoadNotice('');
    setModelLoadProgress(null);
    let initialLoadCompletedForSession = false;
    replayOpeningRef.current = () => {
      if (initialLoadCompletedForSession) startOpening(true);
    };
    let initialLoadFailed = false;
    let startupStage = '读取发布配置';
    const loadMonitor = new PlayerInitialLoadMonitor();
    const initialLoadGate = new PlayerInitialLoadGate(() => {
      initialLoadCompletedForSession = true;
      setInitialLoadNotice('');
      setInitialLoadCompleted(true);
      if (runtime) console.info('[Viewer loading] 场景首帧诊断', runtime.getPerformanceMetrics().loading);
      if (initialLoadMonitorRef.current === checkInitialLoad) initialLoadMonitorRef.current = null;
      interactionController?.markInitialLoadComplete();
      autoPatrolStartGate.markReady();
      publishedCache?.prefetch();
    }, {
      // 开场与资源加载分别结算；开场只等待首帧，不接管业务相机或巡检。
      onSettled: () => startOpening(),
      verifyReady: async signal => {
        if (!viewport || !runtime) throw new Error('场景视图尚未创建。');
        const before = runtime.getInitialLoadSnapshot().error;
        if (before) throw new Error(before);
        const ready = prepareModelEntrance(signal);
        const samplePreparation = () => { if (!disposed) setEntrancePreparation(runtime?.getModelEntranceSnapshot() ?? null); };
        samplePreparation();
        const preparationTimer = window.setInterval(samplePreparation, 100);
        try { await ready; } finally { window.clearInterval(preparationTimer); samplePreparation(); }
        signal.throwIfAborted();
        await runtime.waitForInitialRenderReady(signal);
        const after = runtime.getInitialLoadSnapshot().error;
        if (after) throw new Error(after);
      },
      onError: error => {
        blockInitialLoad(`场景首帧验证失败：${getErrorMessage(error)}`);
      },
    });
    const blockInitialLoad = (detail: string) => {
      if (disposed || initialLoadFailed || initialLoadCompletedForSession) return;
      initialLoadFailed = true;
      openingBridge?.setPhase('failed');
      setOpeningActive(false);
      if (!runtime) abortController.abort();
      initialLoadGate.dispose();
      modelEntrancePlayback?.dispose();
      autoPatrolStartGate.dispose();
      setInitialLoadNotice('');
      setPhase('blocked');
      setMessage(detail);
    };
    const checkInitialLoad = () => {
      if (disposed || initialLoadFailed || initialLoadCompletedForSession) return;
      const snapshot = runtime?.getInitialLoadSnapshot() ?? {
        startupStage, error: null,
        progress: { loading: true, percent: 0, completedCount: 0, totalCount: 0, currentFile: null, filePercent: null },
        skybox: { stage: null, receivedBytes: 0, totalBytes: null },
      };
      if (snapshot.error) { blockInitialLoad(snapshot.error); return; }
      const health = loadMonitor.sample(snapshot, performance.now());
      if (health.kind === 'stalled') {
        blockInitialLoad('场景加载连续 5 分钟没有资源或阶段进展：' + health.detail + '。请检查资源连接后重试。');
        return;
      }
      setInitialLoadNotice((health.kind === 'slow' ? '加载较慢，仍在继续：' : '') + health.detail);
    };
    initialLoadMonitorRef.current = checkInitialLoad;
    checkInitialLoad();
    let unsubscribeAutoPatrolSnapshot: (() => void) | null = null;
    let unsubscribeManualRoamSnapshot: (() => void) | null = null;
    let removeAutoPatrolManualInputListeners: (() => void) | null = null;
    let removeModelSelectionListeners: (() => void) | null = null;
    let mqttClient: MqttStackerTelemetryClient | null = null;
    let resize: (() => void) | null = null;
    let canvasResizeObserver: ResizeObserver | null = null;
    let localHighlightedEntityIds: string[] = [];
    let hostRenderPixelRatio: number | undefined;

    resize = () => {
      if (!viewport) return;
      syncDigitalTwinViewerRenderSize(viewport, {
        devicePixelRatio: window.devicePixelRatio || 1,
        hostRenderPixelRatio,
      });
    };
    const handleHostDisplayMessage = (event: MessageEvent<unknown>): void => {
      if (window.parent === window || event.source !== window.parent) return;
      const state = parseDigitalTwinHostRenderPixelRatioState(event.data);
      if (!state) return;
      hostRenderPixelRatio = state.renderPixelRatio;
      resize?.();
    };
    window.addEventListener('message', handleHostDisplayMessage);

    /** 处理 WebGL 丢失和渲染异常，恢复事件只清除对应运行时阻断。 */
    const handleRuntimeStatus = (status: BabylonViewportRuntimeStatus): void => {
      if (disposed) return;
      const recovered = status.type === 'context-restored' || status.type === 'render-recovered';
      setViewportRuntimeIssue(!recovered);
      if (!recovered && openingActiveRef.current) openingPlaybackRef.current?.fail(new Error(status.message));
      setRuntimeMessage(recovered ? null : status.message);
      if (status.type === 'context-restored') resize?.();
    };

    /** 按部署契约顺序启动 Viewer，manifest 必须先于场景反序列化安装。 */
    const start = async (): Promise<void> => {
      try {
        const runtimeConfigUrl = new URL('./runtime-config.json', document.baseURI);
        const baseConfig = parsePlayerRuntimeConfig(await fetchJson(runtimeConfigUrl, abortController.signal));
        // 保留原发布缓存读取与一致性保护，再读取静态文档声明，不执行场景运行时代码。
        publishedCache = await installPublishedViewerCache(baseConfig, new URL('./', document.baseURI).href, abortController.signal,
          state => { if (!disposed) setReleaseCacheState(state); });
        if (disposed || initialLoadFailed) { publishedCache?.dispose(); publishedCache = null; return; }
        startupStage = '读取场景文件';
        const sceneContent = await fetchText(new URL(baseConfig.paths.scene, document.baseURI), abortController.signal);
        startupStage = '读取项目运行配置';
        const projectRuntimeConfig = await fetchDigitalTwinRuntimeConfig(baseConfig, abortController.signal);
        const parsedConfig = applyDigitalTwinRuntimeConfig(baseConfig, projectRuntimeConfig);
        if (disposed || initialLoadFailed) return;
        openingBridge = new GeographicOpeningBridge({
          enabled: true, embedded: window.parent !== window, parentWindow: window.parent,
          viewerOrigin: window.location.origin,
          allowedParentOrigins: projectRuntimeConfig ? parseDigitalTwinAllowedParentOrigins(projectRuntimeConfig.config) : [],
          subscribeToMessages: listener => {
            const handle = (event: MessageEvent<unknown>) => listener({ data: event.data, origin: event.origin, source: event.source });
            window.addEventListener('message', handle);
            return () => window.removeEventListener('message', handle);
          },
          postToParent: (message, origin) => window.parent.postMessage(message, origin),
        });
        interactionController = new DigitalTwinInteractionController({
          parentWindow: window.parent,
          viewerOrigin: window.location.origin,
          projectId: parsedConfig.digitalTwin?.projectId,
          onReady: flushAlarmTheme,
          subscribeToMessages: (listener) => {
            const handleMessage = (event: MessageEvent<unknown>) => listener({
              data: event.data,
              origin: event.origin,
              source: event.source,
            });
            window.addEventListener('message', handleMessage);
            return () => window.removeEventListener('message', handleMessage);
          },
          postToParent: (message, targetOrigin) => window.parent.postMessage(message, targetOrigin),
          now: () => typeof performance === 'undefined' ? Date.now() : performance.now(),
        });
        interactionController.setAllowedParentOrigins(
          projectRuntimeConfig ? parseDigitalTwinAllowedParentOrigins(projectRuntimeConfig.config) : [],
        );
        interactionController.markInitialLoadStarted();
        document.title = parsedConfig.page.title;
        setConfig(parsedConfig);
        setDismissedStatusIssue(null);
        setStatusOverlayVisible(resolveInitialPlayerStatusOverlayVisibility(
          parsedConfig.viewer.showStatusOverlay,
          Boolean(parsedConfig.digitalTwin),
        ));
        setMessage(parsedConfig.page.loadingText);
        setStartupPercent(14);

        const assetBaseUrl = new URL(parsedConfig.paths.assetBase, document.baseURI);
        const manifestUrl = new URL(parsedConfig.paths.assetManifest, document.baseURI);
        startupStage = '读取资源清单';
        const manifestMappings = parseDeploymentAssetManifest(publishedCache?.assetManifest ?? await fetchJson(manifestUrl, abortController.signal), assetBaseUrl);
        if (disposed || initialLoadFailed) return;
        installDeploymentAssetManifest(manifestMappings);
        setStartupPercent(20);

        startupStage = '读取场景文档';
        const sceneDocument = deserializeScene(sceneContent);
        const resolvedApiBaseUrl = resolveEffectDataServiceBaseUrl(parsedConfig, projectRuntimeConfig, document.baseURI);
        configureEffectDataTransport({
          apiBaseUrl: resolvedApiBaseUrl,
        });
        const historySettings = normalizeHistoryReplaySettings(sceneDocument.sceneSettings.historyReplay);
        if (historySettings.enabled || isHistoryUrlMode) {
          const urlProjectId = new URL(window.location.href).searchParams.get('projectId')?.trim();
          setTwinHistoryConfig({
            settings: historySettings,
            projectId: parsedConfig.digitalTwin?.projectId || urlProjectId || sceneDocument.id,
            apiBaseUrl: resolvedApiBaseUrl,
            mqttAdapter: parsedConfig.mqtt.subscriptions[0]?.adapter ?? { kind: 'epv' },
          });
        } else {
          setTwinHistoryConfig(null);
        }
        sceneOpeningSettings = resolvePackageOpeningSettings(sceneDocument.sceneSettings.openingAnimation);
        sceneModelEntranceSettings = normalizeSceneModelEntranceSettings(sceneDocument.sceneSettings.modelEntrance);
        setOpeningSettings(sceneOpeningSettings);
        setOpeningActive(sceneOpeningSettings.enabled && !openingSuppressed);
        openingBridge.setPhase(sceneOpeningSettings.enabled && !openingSuppressed ? 'waiting' : 'disabled');
        await publishedCache?.verifyDocuments();
        if (disposed || initialLoadFailed) return;
        setViewportScreen(sceneDocument.sceneSettings.viewportScreen);
        const digitalTwinAssetIndex = buildDigitalTwinAssetIndex(sceneDocument);
        const digitalTwinSlotIndex = buildDigitalTwinSlotIndex(sceneDocument);
        dataPlatformScreenContextRef.current = { sceneDocument, assetIndex: digitalTwinAssetIndex };
        if (parsedConfig.digitalTwin) {
          sceneDocument.fetchConfig = resolvePublishedFetchConfig(sceneDocument.fetchConfig, projectRuntimeConfig);
        }
        if (projectRuntimeConfig) {
          (globalThis as typeof globalThis & { __ZENDING_DIGITAL_TWIN_CONFIG__?: Record<string, unknown> })
            .__ZENDING_DIGITAL_TWIN_CONFIG__ = projectRuntimeConfig.config;
        }
        if (disposed || initialLoadFailed) return;
        setStartupPercent(30);

        viewport = await createBabylonViewportAsync(canvas, handleRuntimeStatus, {
          backendDecision: resolveViewportBackend(sceneDocument),
          signal: abortController.signal,
          replaceCanvas,
          onLog: logMessage => {
            console.info(`[Viewer] ${logMessage}`);
            if (!disposed) setRuntimeMessage(previous => updatePlayerRuntimeMessage(previous, logMessage));
          },
          depthPrecisionCompensation: true,
          showGrid: parsedConfig.viewer.showGrid,
          allowCameraControl: parsedConfig.viewer.allowCameraControl,
          opaqueCanvas: parsedConfig.viewer.opaqueCanvas,
          adaptiveResolution: parsedConfig.viewer.adaptiveResolution,
          requireHardwareAcceleration: !isSoftwareWebGLFallbackAllowed(),
          keepRenderingInBackground: true,
          initialSensitivity: sceneDocument.sceneSettings.sensitivity,
        });
        if (disposed || abortController.signal.aborted || initialLoadFailed) {
          viewport.dispose(); viewport = null; return;
        }
        canvas = viewport.canvas;
        viewportRef.current = viewport;
        publishedCache?.attach(viewport.scene);
        applySceneBackground(viewport, parsedConfig.page.backgroundColor);
        viewport.setViewDistance(sceneDocument.sceneSettings.camera.viewDistance);
        viewport.setSensitivity(sceneDocument.sceneSettings.sensitivity);
        applySavedSceneCameraView(viewport, sceneDocument.sceneSettings.camera, {
          animate: false,
          lockStandardOrientation: false,
        });
        resize();

        runtime = new SceneRuntime(
          viewport.scene,
          (logMessage) => {
            console.info(`[Viewer] ${logMessage}`);
            if (!disposed) setRuntimeMessage(previous => updatePlayerRuntimeMessage(previous, logMessage));
          },
          undefined,
          (snapshot) => {
            if (disposed || initialLoadFailed) return;
            if (snapshot.phase === 'loading') {
              setEnvironmentRuntimeIssue(false);
              setRuntimeMessage(snapshot.message || '环境模型正在加载...');
            } else if (snapshot.phase === 'error') {
              setEnvironmentRuntimeIssue(true);
              setRuntimeMessage(`环境模型加载失败：${snapshot.message || '未知错误'}`);
              blockInitialLoad(`环境模型加载失败：${snapshot.message || '未知错误'}`);
            } else if (snapshot.phase === 'ready') {
              setEnvironmentRuntimeIssue(false);
              setRuntimeMessage(null);
            }
          },
          (progress) => {
            if (disposed || initialLoadFailed) return;
            const skybox = runtime?.getSkyboxReadiness();
            if (skybox?.phase === 'error') {
              const detail = `天空盒加载失败：${skybox.message || '资源未就绪'}`;
              blockInitialLoad(detail);
              setModelLoadProgress(progress);
              return;
            }
            initialLoadGate.update(progress);
            setModelLoadProgress(progress);
          },
          getPublishedAssetLoadDiagnostics,
        );
        runtimeRef.current = runtime;
        runtime.disableEditorLightMarkers();
        runtime.disableEditorAutoPatrolMarkers();
        runtime.disableEditorManualRoamSpawnMarkers();
        runtime.disableEditorClickEventBindingMarkers();
        initialLoadGate.startTracking();
        runtime.sync(sceneDocument);
        setStartupPercent(36);
        const environment = sceneDocument.sceneSettings.environment;
        if (environment) {
          void runtime.applyEnvironment(environment, { requestId: null, autoAlign: false }).catch((error) => {
            if (disposed || initialLoadFailed) return;
            setEnvironmentRuntimeIssue(true);
            setRuntimeMessage(`环境模型加载失败：${getErrorMessage(error)}`);
            blockInitialLoad(`环境模型加载失败：${getErrorMessage(error)}`);
          });
        } else {
          runtime.syncEnvironment(null);
        }
        if (disposed || initialLoadFailed) return;
        setStartupPercent(50);
        checkInitialLoad();
        runtime.beginTelemetryPreview();
        if (parsedConfig.digitalTwin) {
          void startPublishedFetchDrive(runtime, sceneDocument.fetchConfig, abortController.signal);
        }

        const patrolRoutes = collectAutoPatrolPlaybackRoutes(sceneDocument);
        const autoPatrolScopeId = parsedConfig.digitalTwin?.projectId
          ? `${parsedConfig.digitalTwin.projectId}:${sceneDocument.id}`
          : sceneDocument.id;
        autoPatrolIntegration = new AutoPatrolRuntimeIntegration({
          engine: viewport.engine,
          scopeId: autoPatrolScopeId,
          getCamera: () => viewport?.camera ?? null,
          getInspectionContext: () => {
            const snapshot = autoPatrolPlayback?.getSnapshot();
            return {
              taskId: snapshot?.taskId ?? null,
              routeId: snapshot?.routeId ?? null,
              routeName: snapshot?.routeName ?? null,
            };
          },
          setHighlightedEntityIds: (entityIds) => runtime?.setLocalHighlightEntityIds(
            entityIds.length > 0 ? entityIds : localHighlightedEntityIds,
          ),
          onError: (errorMessage, error) => {
            console.error(errorMessage, error);
            setRuntimeMessage(errorMessage);
          },
        });
        setAutoPatrolRecordStore(autoPatrolIntegration.recordStore);
        autoPatrolPlayback = new AutoPatrolPlaybackController({
          readPose: () => viewport!.getCameraPose(),
          writePose: (pose) => viewport!.applyCameraPose(pose, { animate: false }),
          now: () => typeof performance === 'undefined' ? Date.now() : performance.now(),
          wallNow: Date.now,
          subscribeFrame: (callback) => {
            const observer = viewport!.scene.onBeforeRenderObservable.add(callback);
            return () => viewport?.scene.onBeforeRenderObservable.remove(observer);
          },
          captureScreenshot: autoPatrolIntegration.captureScreenshot,
          onInspectionEvent: autoPatrolIntegration.onInspectionEvent,
          onInspectionScreenshot: autoPatrolIntegration.onInspectionScreenshot,
          onInspectionStart: autoPatrolIntegration.onInspectionStart,
          onInspectionTrajectory: autoPatrolIntegration.onInspectionTrajectory,
          onInspectionRecord: autoPatrolIntegration.onInspectionRecord,
        });
        autoPatrolPlayback.setRoutes(patrolRoutes);
        unsubscribeAutoPatrolSnapshot = autoPatrolPlayback.subscribe(() => {
          if (!disposed && autoPatrolPlayback) setAutoPatrolSnapshot(autoPatrolPlayback.getSnapshot());
        });
        autoPatrolPlaybackRef.current = autoPatrolPlayback;
        setAutoPatrolRoutes(patrolRoutes);

        const notifyManualInput = (): void => {
          cancelOpeningForCommand();
          pauseHistoryReplay();
          interactionController?.notifyManualCameraInput();
          viewport?.cancelCameraTransition('manual-input');
          autoPatrolPlayback?.notifyManualInput();
          autoPatrolPlayback?.notifyCameraChangedWhilePaused();
        };
        const sceneHasManualRoamSpawn = hasManualRoamSpawnEntity(sceneDocument);
        if (!disposed) setHasManualRoamSpawn(sceneHasManualRoamSpawn);
        // 没有手动漫游 POI 时不创建运行时，避免加载人物并对外暴露 startManualRoam。
        if (parsedConfig.viewer.allowCameraControl && sceneHasManualRoamSpawn) {
          manualRoam = new ManualRoamRuntime({
            scene: viewport.scene,
            engine: viewport.engine,
            camera: viewport.camera,
            canvas,
            avatarUrl: resolveManualRoamAvatarSource(sceneDocument),
            resolveSpawnPose: () => resolveManualRoamSpawnPose(sceneDocument),
            resolveCollisionBounds: createDefaultManualRoamCollisionBoundsResolver({
              getSceneDocument: () => sceneDocument,
              getRuntime: () => runtime,
              getMeshes: () => viewport!.scene.meshes,
            }),
            setOrbitControlsEnabled: viewport.setCameraControlsEnabled,
            onActivated: () => {
              pauseHistoryReplay();
              viewport?.cancelCameraTransition('manual-input');
              autoPatrolPlayback?.stop();
              interactionController?.notifyManualCameraInput();
            },
            onManualInput: notifyManualInput,
            onLog: (logMessage) => console.info(`[Viewer Roam] ${logMessage}`),
          });
          unsubscribeManualRoamSnapshot = manualRoam.subscribe(() => {
            if (!disposed && manualRoam) setManualRoamSnapshot(manualRoam.getSnapshot());
          });
          manualRoamRef.current = manualRoam;
          setManualRoamSnapshot(manualRoam.getSnapshot());
        }
        const clearViewerSelection = (): void => {
          interactionController?.notifyDeviceContext(null);
          localHighlightedEntityIds = [];
          setViewerSelectedEntityIds([]);
          runtime?.setClickHighlightTrackExclusion([]);
          runtime?.clearLocalHighlight();
          runtime?.clearExternalHighlight();
        };
        const getClickTargetBounds = (entityId: string, cell?: DigitalTwinSlotCoordinate) => (
          cell
            ? runtime!.getLocatorCellWorldBounds(entityId, cell)
            : runtime!.getEntitiesFocusBounds([entityId])
        );
        const prepareClickCamera = (): void => {
          cancelOpeningForCommand();
          autoPatrolPlayback?.stop();
          manualRoam?.setEnabled(false);
        };
        const handleModelClick = createViewerModelClickHandler(sceneDocument, {
          beginSelection: () => {
            viewport?.cancelCameraTransition('replaced');
            interactionController?.beginSelection();
          },
          updateSelection: (entityIds) => {
            const nextEntityIds = [...entityIds];
            localHighlightedEntityIds = nextEntityIds;
            setViewerSelectedEntityIds(nextEntityIds);
            runtime!.setLocalHighlightEntityIds(nextEntityIds);
          },
          setHighlightExcludeTrack: (entityIds) => runtime!.setClickHighlightTrackExclusion(entityIds),
          setSlotHighlight: (entityId, cell) => runtime!.setLocalSlotHighlight(entityId, cell),
          focusTarget: (entityId, cell) => {
            prepareClickCamera();
            const bounds = getClickTargetBounds(entityId, cell);
            if (bounds && viewport) {
              viewport.focusOnBounds(bounds, {
                animate: true,
                durationMs: CLICK_EVENT_FOCUS_DURATION_MS,
                ...(cell ? { useModelFocusAngle: false, radiusScale: CLICK_EVENT_FOCUS_RADIUS_SCALE } : {}),
              });
            }
          },
          followTarget: (entityId, cell) => {
            prepareClickCamera();
            viewport?.followOnBounds(() => getClickTargetBounds(entityId, cell), {
              animate: true,
              durationMs: CLICK_EVENT_FOCUS_DURATION_MS,
              ...(cell ? { useModelFocusAngle: false, radiusScale: CLICK_EVENT_FOCUS_RADIUS_SCALE } : {}),
            });
          },
          triggerManualEvents: (entityId) => { autoPatrolPlayback?.triggerManualEventsForTarget(entityId); },
          emitAssetClicked: (payload) => interactionController?.notifyAssetClicked(payload),
          emitDeviceContext: (context) => interactionController?.notifyDeviceContext(context),
          emitInspectionDeviceSelected: (entityId, generated) => {
            const model = generated ? undefined : sceneDocument.entities[entityId]?.components.modelAsset;
            const assetCode = model?.assetCode?.trim();
            if (assetCode && model?.inspection && isDigitalTwinInspectionBinding(model.inspection)
              && inspectionConfigurationMatches(model.inspection, model.parameterValues)) {
              interactionController?.notifyInspectionDeviceSelected({ entityId, assetCode, device: model.inspection.device });
            }
          },
          openInspectionDetail: (entityId, generated) => {
            // 生成器运行实例没有单独的持久化设备绑定，不能借用模板身份。
            const model = generated ? undefined : sceneDocument.entities[entityId]?.components.modelAsset;
            const result = resolveViewerInspectionTarget(entityId, model);
            if ('error' in result) {
              setChartMarkerError(result.error);
              return;
            }
            if (!interactionController?.openInspection(result.target)) {
              setChartMarkerError('设备详情未打开：中台尚未连接或不支持设备详情。');
              return;
            }
            setChartMarkerError('');
          },
          showScreen: (screen) => {
            if (interactionController?.showScreen(screen, true)) {
              setChartMarkerError('');
            } else {
              setChartMarkerError('大屏展示未发送：请从同项目的数据中台大屏中打开当前数字孪生。');
            }
          },
        });
        runtime.onAlarmActivated = event => {
          if (disposed || !runtime) return;
          if (event.focusCamera) {
            const bounds = runtime.getEntitiesFocusBounds([event.targetId]);
            if (bounds && viewport) { manualRoam?.setEnabled(false); notifyManualInput(); viewport.focusOnBounds(bounds, { animate: true, durationMs: CLICK_EVENT_FOCUS_DURATION_MS }); }
          }
          if (event.theme) {
            pendingAlarmTheme = event;
            flushAlarmTheme();
            if (pendingAlarmTheme) setChartMarkerError('告警主题等待连接：请在同项目的数据中台大屏中打开数字孪生。');
          }
        };
        chartMarkerClickRef.current = (markerId, allowSceneSwitch) => {
          if (disposed || !runtime) return false;
          pauseHistoryReplay();
          setChartMarkerError('');
          setChartMarkerFallbackUrl('');
          return executeChartMarkerClick(sceneDocument, markerId, {
            focusEntity: (targetId) => {
              const bounds = runtime!.getEntitiesFocusBounds([targetId]);
              if (!bounds || !viewport) return false;
              manualRoam?.setEnabled(false);
              notifyManualInput();
              viewport.focusOnBounds(bounds, { animate: true, durationMs: CLICK_EVENT_FOCUS_DURATION_MS });
              return true;
            },
            selectEntity: (targetId) => {
              interactionController?.beginSelection();
              localHighlightedEntityIds = [targetId];
              setViewerSelectedEntityIds([targetId]);
              runtime!.setLocalSlotHighlight('', null);
              runtime!.setClickHighlightTrackExclusion([]);
              runtime!.setLocalHighlightEntityIds([targetId]);
            },
            refreshMarker: (entityId) => window.dispatchEvent(new CustomEvent(CHART_MARKER_REFRESH_EVENT, { detail: entityId })),
            showTheme: (screen) => {
              if (!interactionController?.showScreen(screen)) {
                setChartMarkerError('主题展示未发送：请从数据中台大屏中打开当前数字孪生，并确认主题与当前项目一致。');
              }
            },
            allowSceneSwitch,
            navigateScene: (url, target) => {
              if (target === 'new-window') {
                const opened = openChartMarkerSceneInNewWindow(url);
                if (!opened) setChartMarkerFallbackUrl(url);
                return opened;
              }
              if (window.parent === window) {
                try { window.location.assign(url); return true; } catch { setChartMarkerFallbackUrl(url); return false; }
              }
              const accepted = interactionController?.navigateScene(url, (message) => {
                setChartMarkerFallbackUrl(url);
                setChartMarkerError(message);
              }) ?? false;
              if (!accepted) setChartMarkerFallbackUrl(url);
              return accepted;
            },
            reportError: setChartMarkerError,
          });
        };
        removeModelSelectionListeners = bindSceneModelSelectionPointer(canvas, {
          clickTolerancePx: DIGITAL_TWIN_CAMERA_CONTROL_STANDARD.selection.clickTolerancePx,
          onSelectionClick: ({ clientX, clientY }) => {
            if (disposed || !runtime) return;
            pauseHistoryReplay();
            const markerHit = runtime.pickChartMarkerClickAtCanvasPoint(clientX, clientY, canvas);
            if (markerHit && chartMarkerClickRef.current?.(markerHit.entityId, markerHit.allowSceneSwitch)) return;
            const modelHit = runtime.pickRuntimeModelHitAtCanvasPoint(clientX, clientY, canvas);
            // 货格反解对所有内置货格填充体做射线检测取最近命中，避免透过前排货架空格穿透到另一排。
            const cellHit = runtime.pickBuiltInSlotCellAtCanvasPoint(clientX, clientY, canvas);
            let entityId = modelHit?.entityId ?? null;
            let pickedCell: ClickEventBindingPickedCell | null = null;
            if (cellHit && (!modelHit || !modelHit.precise || modelHit.entityId === cellHit.hostEntityId || cellHit.distance < modelHit.distance)) {
              entityId = cellHit.hostEntityId;
              pickedCell = { locatorEntityId: cellHit.locatorEntityId, row: cellHit.row, column: cellHit.column, layer: cellHit.layer };
            }
            // 生成器产物（货箱/动态设备实例）按真实几何命中优先；常规命中只是包围盒兜底时按距离比较。
            const generatedHit = runtime.pickGeneratedUnitClickTargetAtCanvasPoint(clientX, clientY, canvas);
            const generatedUnit = generatedHit && (!modelHit || !modelHit.precise || generatedHit.distance < modelHit.distance)
              ? generatedHit.hit
              : null;
            handleModelClick(entityId, pickedCell, {
              generatedUnit,
              focus: !manualRoam?.getSnapshot().enabled,
            });
          },
          onDragStarted: () => {
            if (parsedConfig.viewer.allowCameraControl) notifyManualInput();
          },
        });

        if (parsedConfig.viewer.allowCameraControl) {
          const handlePointerMove = (event: globalThis.PointerEvent): void => {
            const secondaryOrAdditionalPointerDrag = event.buttons !== 0
              && ((event.buttons & 1) === 0 || !event.isPrimary);
            if (secondaryOrAdditionalPointerDrag) notifyManualInput();
          };
          const handleWheel = (): void => notifyManualInput();
          const handleKeyDown = (event: KeyboardEvent): void => {
            if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyC'].includes(event.code)) return;
            const target = event.target;
            const interactiveControlFocused = target instanceof HTMLElement
              && Boolean(target.closest('input, textarea, select, button, a, [role="button"], [contenteditable="true"]'));
            if (interactiveControlFocused) return;
            notifyManualInput();
          };
          canvas.addEventListener('pointermove', handlePointerMove);
          canvas.addEventListener('wheel', handleWheel, { passive: true });
          window.addEventListener('keydown', handleKeyDown, true);
          removeAutoPatrolManualInputListeners = () => {
            canvas.removeEventListener('pointermove', handlePointerMove);
            canvas.removeEventListener('wheel', handleWheel);
            window.removeEventListener('keydown', handleKeyDown, true);
          };
        }

        const autoStartRoute = findAutoStartPatrolRoute(patrolRoutes);
        if (autoStartRoute && !isHistoryUrlMode) {
          autoPatrolStartGate.request(() => {
            if (disposed || !autoPatrolPlayback) return;
            const result = autoPatrolPlayback.start(autoStartRoute.entityId);
            if (!result.ok) setRuntimeMessage(result.error);
          });
        }

        const preferredPatrolRoute = patrolRoutes.find((route) => (
          route.component.isDefault
          && route.component.enabled
          && route.component.waypoints.length >= 2
        )) ?? findFirstPlayablePatrolRoute(patrolRoutes);
        const manualRoamRuntime = manualRoam;

        interactionController.markViewerReady({
          hardwareGpuVerified: true,
          assetIndex: digitalTwinAssetIndex,
          slotIndex: digitalTwinSlotIndex,
          getFocusBounds: (entityId, slot) => slot
            ? runtime!.getLocatorCellWorldBounds(entityId, slot)
            : runtime!.getEntitiesFocusBounds([entityId]),
          focusOnBounds: (bounds, options) => {
            cancelOpeningForCommand();
            manualRoam?.setEnabled(false);
            viewport!.focusOnBounds(bounds, options);
          },
          triggerTargetClick: (entityId, slot) => {
            pauseHistoryReplay();
            handleModelClick(entityId, slot ? { locatorEntityId: entityId, ...slot } : null, { focus: false, fromFocusCommand: true });
          },
          resolveInspectionTarget: (entityId, assetCode) => {
            const result = resolveViewerInspectionTarget(entityId, sceneDocument.entities[entityId]?.components.modelAsset, assetCode);
            return 'error' in result ? result : result.target;
          },
          cancelCameraTransition: (reason) => viewport!.cancelCameraTransition(reason),
          setExternalHighlightEntityIds: (entityIds) => runtime!.setExternalHighlightEntityIds(entityIds),
          setExternalSlotHighlight: (entityId, coordinate) => runtime!.setExternalSlotHighlight(entityId, coordinate),
          clearExternalHighlight: () => runtime!.clearExternalHighlight(),
          getPatrolPhase: () => autoPatrolPlayback!.getSnapshot().phase,
          pausePatrol: () => { autoPatrolPlayback!.pause(false); },
          notifyCameraChangedWhilePaused: () => autoPatrolPlayback!.notifyCameraChangedWhilePaused(),
          clearSelection: clearViewerSelection,
          getRegionViews: () => sceneDocument.sceneSettings.regionViews.map(({ id, name }) => ({ id, name })),
          applyRegionView: (viewId, options) => {
            const view = sceneDocument.sceneSettings.regionViews.find(item => item.id === viewId);
            if (!view) throw new Error('区域视角不存在');
            cancelOpeningForCommand();
            autoPatrolStartGate.cancelPending();
            pauseHistoryReplay();
            autoPatrolPlayback?.stop();
            manualRoamRuntime?.setEnabled(false);
            updateOpenedDigitalTwinFloatingControl(null);
            viewport!.cancelCameraTransition('replaced');
            viewport!.applyCameraView({ ...view.camera, viewDistance: sceneDocument.sceneSettings.camera.viewDistance }, {
              ...options, lockStandardOrientation: false,
            });
          },
          globalOverview: () => restorePlayerGlobalOverview({
            cancelPendingAutoPatrol: () => { cancelOpeningForCommand(); autoPatrolStartGate.cancelPending(); },
            stopHistoryReplay: pauseHistoryReplay,
            stopAutoPatrol: () => autoPatrolPlayback?.stop(),
            disableManualRoam: () => manualRoamRuntime?.setEnabled(false),
            closeFloatingControls: () => updateOpenedDigitalTwinFloatingControl(null),
            cancelCameraTransition: () => { viewport?.cancelCameraTransition('replaced'); },
            clearSelection: () => {
              clearViewerSelection();
              setChartMarkerError('');
            },
            resetStatusOverlay: () => {
              setDismissedStatusIssue(null);
              setStatusOverlayVisible(resolveInitialPlayerStatusOverlayVisibility(
                parsedConfig.viewer.showStatusOverlay,
                Boolean(parsedConfig.digitalTwin),
              ));
            },
            restoreInitialCamera: () => applySavedSceneCameraView(viewport!, sceneDocument.sceneSettings.camera, {
              animate: true,
              lockStandardOrientation: false,
            }),
          }),
          ...(preferredPatrolRoute ? {
            startAutoPatrol: () => {
              cancelOpeningForCommand();
              const nextControl = resolvePlayerFloatingControlToggle(
                openedDigitalTwinFloatingControlRef.current,
                'auto-patrol',
              );
              if (nextControl === null) {
                autoPatrolStartGate.cancelPending();
                autoPatrolPlayback?.stop();
                updateOpenedDigitalTwinFloatingControl(null);
                return;
              }

              updateOpenedDigitalTwinFloatingControl('auto-patrol');
              manualRoamRuntime?.setEnabled(false);
              let startError: string | null = null;
              autoPatrolStartGate.request(() => {
                if (
                  disposed
                  || !autoPatrolPlayback
                  || openedDigitalTwinFloatingControlRef.current !== 'auto-patrol'
                ) return;
                const patrolController = autoPatrolPlayback;
                const result = patrolController.getSnapshot().phase === 'paused'
                  ? patrolController.resume()
                  : patrolController.start(preferredPatrolRoute.entityId);
                if (!result.ok) {
                  startError = result.error;
                  updateOpenedDigitalTwinFloatingControl(null);
                  setRuntimeMessage(result.error);
                }
              });
              if (startError) throw new Error(startError);
            },
          } : {}),
          ...(manualRoamRuntime ? {
            startManualRoam: () => {
              cancelOpeningForCommand();
              const nextControl = resolvePlayerFloatingControlToggle(
                openedDigitalTwinFloatingControlRef.current,
                'manual-roam',
              );
              if (nextControl === null) {
                manualRoamRuntime.setEnabled(false);
                updateOpenedDigitalTwinFloatingControl(null);
                return;
              }

              autoPatrolStartGate.cancelPending();
              autoPatrolPlayback?.stop();
              manualRoamRuntime.setEnabled(true);
              updateOpenedDigitalTwinFloatingControl('manual-roam');
            },
          } : {}),
        });

        mqttClient = new MqttStackerTelemetryClient((logMessage) => console.info(`[Viewer MQTT] ${logMessage}`));
        mqttClient.updateConfig(parsedConfig.mqtt);
        if (typeof ResizeObserver !== 'undefined') {
          canvasResizeObserver = new ResizeObserver(resize);
          canvasResizeObserver.observe(canvas);
        }
        window.addEventListener('resize', resize);
        resize();
        requestAnimationFrame(() => {
          if (!disposed) resize?.();
        });
        runtime.registerHostSceneObservers();
        const skyboxReadiness = runtime.getSkyboxReadiness();
        if (skyboxReadiness.phase === 'error') throw new Error(`天空盒加载失败：${skyboxReadiness.message}`);
        if (!initialLoadFailed) setPhase('ready');
      } catch (error) {
        if (disposed || abortController.signal.aborted) return;
        console.error('Web Viewer 启动失败。', error);
        modelEntrancePlayback?.dispose();
        setPhase('blocked');
        setMessage(`Web Viewer 启动失败：${getErrorMessage(error)}`);
        openingPlaybackRef.current?.dispose();
        openingPlaybackRef.current = null;
        openingBridge?.setPhase('failed');
        openingBridge?.dispose();
        setOpeningActive(false);
        interactionController?.dispose();
        interactionController = null;
        initialLoadGate.dispose();
        autoPatrolStartGate.dispose();
        if (autoPatrolStartGateRef.current === autoPatrolStartGate) {
          autoPatrolStartGateRef.current = null;
        }
        if (initialLoadMonitorRef.current === checkInitialLoad) {
          initialLoadMonitorRef.current = null;
        }
        twinHistoryOpenSeqRef.current += 1;
        twinHistoryOpeningRef.current = false;
        twinHistoryControllerRef.current?.dispose();
      twinHistoryControllerRef.current = null;
      setTwinHistoryController(null);
      mqttClient?.dispose();
        unsubscribeManualRoamSnapshot?.();
        manualRoam?.dispose();
        manualRoamRef.current = null;
        removeModelSelectionListeners?.();
        removeAutoPatrolManualInputListeners?.();
        unsubscribeAutoPatrolSnapshot?.();
        autoPatrolPlayback?.dispose();
        autoPatrolIntegration?.dispose();
        setAutoPatrolRecordStore(null);
        autoPatrolPlaybackRef.current = null;
        dataPlatformScreenContextRef.current = null;
        chartMarkerClickRef.current = null;
        setViewportScreen(null);
        runtimeRef.current = null;
        viewportRef.current = null;
        canvasResizeObserver?.disconnect();
        canvasResizeObserver = null;
        if (resize) window.removeEventListener('resize', resize);
        window.removeEventListener('message', handleHostDisplayMessage);
        performanceSessionRef.current?.dispose();
        performanceSessionRef.current = null;
        runtime?.setTelemetryPerformanceTimingEnabled(false);
        runtime?.dispose();
        viewport?.dispose();
        clearDeploymentAssetManifest();
        clearCompositionCache();
        publishedCache?.dispose();
      configureEffectDataTransport(null);
      }
    };

    void start();
    return () => {
      disposed = true;
      abortController.abort();
      modelEntrancePlayback?.dispose();
      openingPlaybackRef.current?.dispose();
      openingPlaybackRef.current = null;
      openingBridge?.dispose();
      cancelOpeningForCommandRef.current = () => {};
      replayOpeningRef.current = () => {};
      canvasResizeObserver?.disconnect();
      canvasResizeObserver = null;
      if (resize) window.removeEventListener('resize', resize);
      window.removeEventListener('message', handleHostDisplayMessage);
      interactionController?.dispose();
      interactionController = null;
      initialLoadGate.dispose();
      autoPatrolStartGate.dispose();
      if (autoPatrolStartGateRef.current === autoPatrolStartGate) {
        autoPatrolStartGateRef.current = null;
      }
      if (initialLoadMonitorRef.current === checkInitialLoad) {
        initialLoadMonitorRef.current = null;
      }
      twinHistoryOpenSeqRef.current += 1;
      twinHistoryOpeningRef.current = false;
      twinHistoryControllerRef.current?.dispose();
      twinHistoryControllerRef.current = null;
      setTwinHistoryController(null);
      mqttClient?.dispose();
      unsubscribeManualRoamSnapshot?.();
      manualRoam?.dispose();
      manualRoamRef.current = null;
      removeModelSelectionListeners?.();
      removeAutoPatrolManualInputListeners?.();
      unsubscribeAutoPatrolSnapshot?.();
      autoPatrolPlayback?.dispose();
      autoPatrolIntegration?.dispose();
      setAutoPatrolRecordStore(null);
      autoPatrolPlaybackRef.current = null;
      dataPlatformScreenContextRef.current = null;
      chartMarkerClickRef.current = null;
      setViewportScreen(null);
      runtimeRef.current = null;
      viewportRef.current = null;
      performanceSessionRef.current?.dispose();
      performanceSessionRef.current = null;
      runtime?.setTelemetryPerformanceTimingEnabled(false);
      runtime?.dispose();
      viewport?.dispose();
      clearDeploymentAssetManifest();
      clearCompositionCache();
      publishedCache?.dispose();
    };
  }, [isHistoryUrlMode, pauseHistoryReplay, updateOpenedDigitalTwinFloatingControl, replaceCanvas]);

  const isDigitalTwin = Boolean(config?.digitalTwin);
  function handleAutoPatrolAction(
    action: AutoPatrolControlAction,
    routeId: string | null,
    payload?: AutoPatrolControlPayload,
  ): void {
    pauseHistoryReplay();
    const controller = autoPatrolPlaybackRef.current;
    if (!controller) return;
    let result: { ok: true } | { ok: false; error: string } | null = null;
    if (action === 'resume' || action === 'set-view') {
      manualRoamRef.current?.setEnabled(false);
    }
    switch (action) {
      case 'start': {
        const startGate = autoPatrolStartGateRef.current;
        if (!routeId) {
          result = { ok: false, error: '未选择巡检路线。' };
          break;
        }
        if (!startGate) {
          result = { ok: false, error: '场景加载状态尚未就绪。' };
          break;
        }
        startGate.request(() => {
          manualRoamRef.current?.setEnabled(false);
          const startResult = controller.start(routeId);
          if (!startResult.ok) setRuntimeMessage(startResult.error);
        });
        result = { ok: true };
        break;
      }
      case 'pause':
        autoPatrolStartGateRef.current?.cancelPending();
        result = controller.pause(false);
        break;
      case 'resume':
        result = controller.resume();
        break;
      case 'skip':
        result = controller.skipCurrentWaypoint();
        break;
      case 'stop':
        autoPatrolStartGateRef.current?.cancelPending();
        controller.stop();
        break;
      case 'emergency-stop':
        autoPatrolStartGateRef.current?.cancelPending();
        controller.emergencyStop();
        break;
      case 'return':
        autoPatrolStartGateRef.current?.cancelPending();
        result = controller.returnToStart();
        break;
      case 'set-rate':
        result = controller.setPlaybackRate(typeof payload === 'number' ? payload : Number.NaN);
        break;
      case 'set-view':
        result = payload === 'first-person' || payload === 'third-person' || payload === 'orbit'
          ? controller.setManualViewMode(payload)
          : { ok: false, error: '巡检视角参数无效。' };
        break;
      case 'resume-auto-view':
        result = controller.resumeAutomaticView();
        break;
      case 'trigger-event':
        result = typeof payload === 'string'
          ? controller.triggerManualEvent(payload)
          : { ok: false, error: '手动巡检事件参数无效。' };
        break;
    }
    if (result && !result.ok) setRuntimeMessage(result.error);
  }

  /** 启用或关闭 Viewer 手动漫游；场景没有出生点 POI 时拒绝启用。 */
  function handleManualRoamEnabled(enabled: boolean): void {
    if (enabled && !hasManualRoamSpawn) return;
    if (enabled) {
      autoPatrolStartGateRef.current?.cancelPending();
      pauseHistoryReplay();
    }
    manualRoamRef.current?.setEnabled(enabled);
  }

  function handleManualRoamViewMode(viewMode: ManualRoamViewMode): void {
    manualRoamRef.current?.setViewMode(viewMode);
  }

  function handleManualRoamLocomotionMode(mode: ManualRoamLocomotionMode): void {
    manualRoamRef.current?.setLocomotionMode(mode);
  }

  function handleManualRoamConfig(patch: Partial<ManualRoamConfig>): void {
    manualRoamRef.current?.updateConfig(patch);
  }

  function handleManualRoamTouchAction(action: ManualRoamTouchAction, pressed: boolean): void {
    manualRoamRef.current?.setTouchAction(action, pressed);
  }

  const backgroundColor = config?.page.backgroundColor ?? '#141414';
  const manualRoamControlsVisible = shouldShowPlayerFloatingControl(
    isDigitalTwin,
    openedDigitalTwinFloatingControl,
    'manual-roam',
  );
  const autoPatrolControlsVisible = shouldShowPlayerFloatingControl(
    isDigitalTwin,
    openedDigitalTwinFloatingControl,
    'auto-patrol',
  );
  const runtimeIssueKey = viewportRuntimeIssue || environmentRuntimeIssue || mqttStatus.lastError || lightingRuntimeStatus
    ? JSON.stringify([viewportRuntimeIssue, environmentRuntimeIssue, mqttStatus.lastError, lightingRuntimeStatus])
    : null;
  const showOverlay = shouldShowPlayerStatusOverlay(
    phase,
    statusOverlayVisible,
    runtimeIssueKey !== null && runtimeIssueKey !== dismissedStatusIssue,
  );
  const statusOverlayControlRef = useRef({ showOverlay, runtimeIssueKey });
  statusOverlayControlRef.current = { showOverlay, runtimeIssueKey };

  useEffect(() => {
    setDismissedStatusIssue((dismissed) => dismissed === runtimeIssueKey ? dismissed : null);
  }, [runtimeIssueKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || phase !== 'ready' || !isDigitalTwin) return;

    return bindStatusOverlayPointerChordToggle(canvas, window, () => {
      // 以实际显示状态切换，允许关闭当前异常提示；新的异常仍会自动显示。
      const current = statusOverlayControlRef.current;
      setStatusOverlayVisible(!current.showOverlay);
      setDismissedStatusIssue(current.showOverlay ? current.runtimeIssueKey : null);
    });
  }, [isDigitalTwin, phase]);

  useEffect(() => {
    const sampleLightingStatus = (): void => {
      setLightingRuntimeStatus(resolvePlayerLightingRuntimeStatus(
        initialLoadCompleted,
        runtimeRef.current?.getLightingBakeRuntimeError() ?? null,
      ));
    };
    sampleLightingStatus();
    if (!initialLoadCompleted || phase !== 'ready') return undefined;
    // 当前诊断独立于历史日志和状态栏显隐，静态真实失配仍会主动显示。
    const timer = window.setInterval(sampleLightingStatus, 250);
    return () => window.clearInterval(timer);
  }, [initialLoadCompleted, phase]);

  useEffect(() => {
    if (phase !== 'ready' || !showOverlay) {
      setPlayerFps(null);
      return undefined;
    }

    const sampleFps = (): void => {
      setPlayerFps(viewportRef.current?.engine.getFps() ?? null);
    };
    sampleFps();
    const timer = window.setInterval(sampleFps, PLAYER_STATUS_FPS_SAMPLE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [phase, showOverlay]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const runtime = runtimeRef.current;
    if (!performanceEnabled || phase !== 'ready' || !viewport || !runtime) return undefined;
    let session: PlayerPerformanceSession | null = null;
    try {
      runtime.setTelemetryPerformanceTimingEnabled(true);
      session = runtime.withControlledSceneObservers(() => startPlayerPerformanceSession(true, () => new ScenePerformanceMonitor(viewport.engine, viewport.scene, {
        withControlledSceneObservers: initialize => runtime.withControlledSceneObservers(initialize),
        getRuntimeMetrics: () => runtime.getPerformanceMetrics(),
        getEditThinInstancePlanMetrics: () => ({
          planCount: 0, lastDurationMs: 0, maxDurationMs: 0,
          entityCount: 0, groupCount: 0, thinInstanceEntityCount: 0,
        }),
        collectDetailedGpuWorkloads: false,
        captureFrameTimings: true,
        captureGpuFrameTime: true,
      }), setPerformanceSnapshot, Date.now, () => runtime.getTelemetryPerformanceMetrics()));
      performanceSessionRef.current = session;
    } catch (error) {
      runtime.setTelemetryPerformanceTimingEnabled(false);
      console.warn('Viewer 性能诊断初始化失败。', error);
      setPerformanceMessage('性能采样未能启动，请查看浏览器控制台。');
    }
    return () => {
      session?.dispose();
      runtime.setTelemetryPerformanceTimingEnabled(false);
      if (performanceSessionRef.current === session) performanceSessionRef.current = null;
    };
  }, [performanceEnabled, phase]);

  async function copyPerformanceReport(): Promise<void> {
    const session = performanceSessionRef.current;
    if (!session) return;
    const report = session.createReport();
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(report);
      if (performanceSessionRef.current !== session) return;
      setManualPerformanceReport('');
      setPerformanceMessage('最近一分钟的性能报告已复制。');
    } catch {
      if (performanceSessionRef.current !== session) return;
      setManualPerformanceReport(report);
      setPerformanceMessage('浏览器未允许自动复制，请选中下方报告手动复制。');
    }
  }

  // 首次场景加载：启动阶段里程碑 + 模型/环境资源单元进度共同驱动全屏蒙版。
  const loadingMask = computePlayerLoadingProgress({
    phase,
    startupPercent,
    modelLoadProgress,
    initialLoadCompleted,
    message,
    entrancePreparation,
  });

  useEffect(() => {
    /** 独立 Viewer 切换场景全屏；内嵌 Viewer 交由宿主把完整大屏作为一个整体全屏。 */
    function handleWindowKeyDown(event: KeyboardEvent): void {
      if (event.key.toLowerCase() !== 'f11') return;
      event.preventDefault();
      void sceneFullscreen.toggle();
    }

    window.addEventListener('keydown', handleWindowKeyDown, true);
    return () => window.removeEventListener('keydown', handleWindowKeyDown, true);
  }, [sceneFullscreen]);

  const openTwinHistoryReplay = useCallback(() => {
    const runtime = runtimeRef.current;
    if (!runtime || !twinHistoryConfig || twinHistoryControllerRef.current || twinHistoryOpeningRef.current) {
      return;
    }
    cancelOpeningForCommandRef.current();
    autoPatrolStartGateRef.current?.cancelPending();
    autoPatrolPlaybackRef.current?.stop();
    pauseHistoryReplay();

    const openSeq = ++twinHistoryOpenSeqRef.current;
    twinHistoryOpeningRef.current = true;
    void Promise.all([
      import('./history/historyReadClient'),
      import('./history/HistoryReplayController'),
      import('./history/HistoryReplayPanel'),
    ])
      .then(([{ TwinHistoryReadApi }, { HistoryReplayController }]) => {
        if (
          twinHistoryOpenSeqRef.current !== openSeq ||
          runtimeRef.current !== runtime ||
          twinHistoryControllerRef.current
        ) {
          return;
        }
        twinHistoryOpeningRef.current = false;
        const controller = new HistoryReplayController({
          api: new TwinHistoryReadApi({ apiBaseUrl: twinHistoryConfig.apiBaseUrl }),
          host: runtime,
          projectId: twinHistoryConfig.projectId,
          preRollSeconds: twinHistoryConfig.settings.recordPolicy.preRollSeconds,
          initialSpeed: twinHistoryConfig.settings.viewerDefaults.speed,
          mqttAdapter: twinHistoryConfig.mqttAdapter,
          onExitLive: () => {
            if (twinHistoryControllerRef.current === controller) {
              controller.dispose();
              twinHistoryControllerRef.current = null;
              setTwinHistoryController(null);
            }
          },
        });
        twinHistoryControllerRef.current = controller;
        setTwinHistoryController(controller);
        const initialRange = resolveInitialHistoryRange(
          window.location.search,
          twinHistoryConfig.settings.viewerDefaults.rangeMinutes,
        );
        void controller.openRange(initialRange);
      })
      .catch((error) => {
        if (twinHistoryOpenSeqRef.current !== openSeq) return;
        twinHistoryOpeningRef.current = false;
        setRuntimeMessage(`加载时光回溯模块失败：${getErrorMessage(error)}`);
      });
  }, [pauseHistoryReplay, twinHistoryConfig]);

  const toggleTwinHistoryReplay = useCallback(() => {
    if (twinHistoryOpeningRef.current) {
      twinHistoryOpenSeqRef.current += 1;
      twinHistoryOpeningRef.current = false;
      return;
    }
    const active = twinHistoryControllerRef.current;
    if (active) {
      void active.returnLive();
      return;
    }
    openTwinHistoryReplay();
  }, [openTwinHistoryReplay]);

  useEffect(() => {
    if (
      !isHistoryUrlMode ||
      phase !== 'ready' ||
      !initialLoadCompleted ||
      !twinHistoryConfig ||
      twinHistoryAutoOpenedRef.current
    ) {
      return;
    }
    twinHistoryAutoOpenedRef.current = true;
    openTwinHistoryReplay();
  }, [isHistoryUrlMode, phase, initialLoadCompleted, twinHistoryConfig, openTwinHistoryReplay]);

  const hasRightFloatingPanel = Boolean(
    phase === 'ready' &&
      ((manualRoamControlsVisible && config?.viewer.allowCameraControl && hasManualRoamSpawn) ||
        (autoPatrolControlsVisible &&
          (autoPatrolRoutes.length > 0 || Boolean(autoPatrolHistory?.records.length)) &&
          !manualRoamSnapshot.enabled)),
  );

  return (
    <main className={`player-root${isDigitalTwin ? ' is-digital-twin' : ''}${openingActive ? ' opening-presentation-active' : ''}`} ref={playerRootRef} style={{ backgroundColor }}>
      <canvas key={canvasRevision} aria-label="Babylon 3D 场景" className="player-canvas" ref={attachCanvas} />
      {phase === 'ready' && initialLoadCompleted && twinHistoryConfig ? (
        <button
          type="button"
          className={`player-history-entry-btn${twinHistoryController ? ' is-active' : ''}`}
          data-has-opening={openingSettings.enabled}
          aria-pressed={Boolean(twinHistoryController)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            toggleTwinHistoryReplay();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M3 11a9 9 0 1 1 3 7M3 5v6h6M12 7v6l4 2" />
          </svg>
          <span>{twinHistoryController ? '退出回溯' : '时光回溯'}</span>
        </button>
      ) : null}
      {phase === 'ready' && twinHistoryController && twinHistoryConfig ? (
        <Suspense fallback={null}>
          <LazyHistoryReplayPanel
            controller={twinHistoryController}
            configuredTimeZone={twinHistoryConfig.settings.viewerDefaults.timeZone}
            showEvents={twinHistoryConfig.settings.viewerDefaults.showEvents}
            avoidRightPanel={hasRightFloatingPanel}
          />
        </Suspense>
      ) : null}
      {phase === 'ready' && initialLoadCompleted && openingSettings.enabled ? <OpeningReplayButton onReplay={() => replayOpeningRef.current()} /> : null}
      {openingActive && initialLoadCompleted ? <OpeningAnimationOverlay settings={openingSettings} snapshot={openingSnapshot} onSkip={() => openingPlaybackRef.current?.skip()} /> : null}
      {phase === 'ready' && viewportRef.current && runtimeRef.current ? (
        <DataPlatformScreenOverlay
          canvas={canvasRef.current}
          runtime={runtimeRef.current}
          onCommand={handleDataPlatformScreenCommand}
          selectedEntityIds={viewerSelectedEntityIds}
          scene={viewportRef.current.scene}
        />
      ) : null}
      {phase === 'ready' ? (
        <DataPlatformViewportScreenOverlay
          interactive
          onCommand={handleViewportDataPlatformScreenCommand}
          screen={viewportScreen}
          selectedEntityIds={viewerSelectedEntityIds}
        />
      ) : null}
      {phase === 'ready' ? <RuntimeFollowControls /> : null}
      {phase === 'ready' && manualRoamControlsVisible && config?.viewer.allowCameraControl && hasManualRoamSpawn ? (
        <ManualRoamControls
          snapshot={manualRoamSnapshot}
          onConfigChange={handleManualRoamConfig}
          onDebugCollidersChange={(visible) => manualRoamRef.current?.setDebugColliders(visible)}
          onEnabledChange={handleManualRoamEnabled}
          onLocomotionModeChange={handleManualRoamLocomotionMode}
          onPointerLock={() => manualRoamRef.current?.requestPointerLock()}
          onReset={() => manualRoamRef.current?.reset()}
          onTouchAction={handleManualRoamTouchAction}
          onViewModeChange={handleManualRoamViewMode}
          onVirtualMove={(right, forward) => manualRoamRef.current?.setVirtualMovement(right, forward)}
        />
      ) : null}
      {phase === 'ready'
      && autoPatrolControlsVisible
      && (autoPatrolRoutes.length > 0 || Boolean(autoPatrolHistory?.records.length))
      && !manualRoamSnapshot.enabled ? (
        <AutoPatrolControls
          routes={autoPatrolRoutes}
          snapshot={autoPatrolSnapshot}
          onAction={handleAutoPatrolAction}
          history={autoPatrolHistory}
          onHistoryAction={handleHistoryAction}
        />
      ) : null}
      {loadingMask.visible ? (
        <SceneLoadingMask
          detail={[loadingMask.detail, initialLoadNotice].filter(Boolean).join(' · ')}
          action={initialLoadNotice.startsWith('加载较慢') ? <button type="button" onClick={() => window.location.reload()}>重新加载场景</button> : undefined}
          label={loadingMask.label}
          percent={loadingMask.percent}
        />
      ) : null}
      {initialLoadCompleted && releaseCacheState ? <PublishedCacheStatus state={releaseCacheState} /> : null}
      {performanceEnabled && phase === 'ready' ? (
        <section className="player-performance" aria-label="场景性能诊断">
          <div className="player-performance-heading">
            <strong>性能诊断 · 每秒采样</strong>
            <button type="button" onClick={() => setPerformanceEnabled(false)} aria-label="停止性能采样">关闭</button>
          </div>
          {performanceSnapshot ? (
            <>
              <p>FPS {formatPlayerStatusFps(performanceSnapshot.fps)} · CPU 帧 {performanceSnapshot.frameTimeMs?.toFixed(2) ?? '不可用'} ms</p>
              <p>绘制 {performanceSnapshot.renderTimeMs?.toFixed(2) ?? '不可用'} ms · GPU {performanceSnapshot.gpuFrameTimeMs === null ? '不可用' : `${performanceSnapshot.gpuFrameTimeMs.toFixed(2)} ms`}</p>
              <p>活动网格评估 {performanceSnapshot.activeMeshesEvaluationMs?.toFixed(2) ?? '不可用'} ms</p>
              {performanceSnapshot.renderPasses ? (
                <>
                  <p>阴影 Draw Call {performanceSnapshot.renderPasses.shadowDrawCallsPerFrame ?? '不可用'} · 其他 Draw Call {performanceSnapshot.renderPasses.otherDrawCallsPerFrame ?? '不可用'}</p>
                  <p>CPU（包含式，不相加）：Render Targets {performanceSnapshot.renderPasses.cpuMs.renderTargets?.toFixed(2) ?? '不可用'} ms · Draw {performanceSnapshot.renderPasses.cpuMs.draw?.toFixed(2) ?? '不可用'} ms</p>
                </>
              ) : null}
              <p>Draw Call {performanceSnapshot.drawCalls ?? '不可用'} · Mesh {performanceSnapshot.activeMeshes}/{performanceSnapshot.totalMeshes}</p>
              <p>长任务 {performanceSnapshot.longTaskCount} 次 / {performanceSnapshot.longTaskDurationMs.toFixed(1)} ms</p>
              {performanceSnapshot.telemetry ? (
                <p>遥测帧 {performanceSnapshot.telemetry.lastFrameTimeMs?.toFixed(2) ?? '--'} ms · 本次峰值 {performanceSnapshot.telemetry.maxFrameTimeMs?.toFixed(2) ?? '--'} ms</p>
              ) : null}
              <button type="button" onClick={() => void copyPerformanceReport()}>复制最近一分钟报告</button>
            </>
          ) : <p>等待采样…</p>}
          {performanceMessage ? <p role="status">{performanceMessage}</p> : null}
          {manualPerformanceReport ? (
            <textarea
              aria-label="可手动复制的性能报告"
              readOnly
              value={manualPerformanceReport}
              onFocus={(event) => event.currentTarget.select()}
            />
          ) : null}
        </section>
      ) : null}
      {chartMarkerError ? (
        <section className="player-status" role="alert" style={{ pointerEvents: 'auto' }}>
          <strong>点击事件未完成</strong>
          <p>{chartMarkerError}</p>
          {chartMarkerFallbackUrl ? <p><a href={chartMarkerFallbackUrl} target="_blank" rel="noopener noreferrer">在新窗口打开场景</a></p> : null}
          <button type="button" onClick={() => { setChartMarkerError(''); setChartMarkerFallbackUrl(''); }}>关闭提示</button>
        </section>
      ) : showOverlay ? (
        <section className={`player-status player-status-${phase}`} role={phase === 'blocked' ? 'alert' : 'status'}>
          <strong>{phase === 'loading' ? message : phase === 'blocked' ? '场景已阻断' : '场景运行中'}</strong>
          {phase === 'blocked' ? <><p>{message}</p><button type="button" style={{ pointerEvents: 'auto' }} onClick={() => window.location.reload()}>重新加载场景</button></> : null}
          {phase === 'ready' ? <p aria-hidden="true">FPS：{formatPlayerStatusFps(playerFps)}</p> : null}
          {phase !== 'blocked' ? <p>MQTT：{mqttStatus.state}{mqttStatus.lastError ? `（${mqttStatus.lastError}）` : ''}</p> : null}
          {runtimeMessage ? <p>{runtimeMessage}</p> : null}
          {lightingRuntimeStatus ? <p>{lightingRuntimeStatus}</p> : null}
        </section>
      ) : null}
    </main>
  );
}
