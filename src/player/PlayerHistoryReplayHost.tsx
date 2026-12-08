import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import type { SceneRuntime } from '../runtime/babylon/SceneRuntime';
import type { HistoryReplaySettings } from '../runtime/history/historyReplayContract';
import type { TelemetryAdapterConfig } from '../runtime/mqtt/deviceTelemetry';
import type { HistoryReplayController } from './history/HistoryReplayController';
import { getErrorMessage, resolveInitialHistoryRange } from './playerBootstrapHelpers';
import type { PlayerPhase } from './playerBootstrapHelpers';

const LazyHistoryReplayPanel = lazy(() =>
  import('./history/HistoryReplayPanel').then((mod) => ({ default: mod.HistoryReplayPanel })),
);

export type PlayerTwinHistoryConfig = {
  settings: HistoryReplaySettings;
  projectId: string;
  apiBaseUrl: string | null;
  mqttAdapter: TelemetryAdapterConfig;
};

type PlayerHistoryReplayHostProps = {
  phase: PlayerPhase;
  initialLoadCompleted: boolean;
  isHistoryUrlMode: boolean;
  config: PlayerTwinHistoryConfig | null;
  openingEnabled: boolean;
  avoidRightPanel: boolean;
  runtimeRef: RefObject<SceneRuntime | null>;
  disposeHandleRef: MutableRefObject<(() => void) | null>;
  onBeforeOpen: () => void;
  onRuntimeError: (message: string) => void;
};

/** 独立承载时光回溯的懒加载生命周期与浮层面板，隔离回溯状态不污染 PlayerApp 顶层重渲染。 */
export const PlayerHistoryReplayHost = memo(function PlayerHistoryReplayHost({
  phase,
  initialLoadCompleted,
  isHistoryUrlMode,
  config,
  openingEnabled,
  avoidRightPanel,
  runtimeRef,
  disposeHandleRef,
  onBeforeOpen,
  onRuntimeError,
}: PlayerHistoryReplayHostProps) {
  const controllerRef = useRef<HistoryReplayController | null>(null);
  const [controller, setController] = useState<HistoryReplayController | null>(null);
  const autoOpenedRef = useRef(false);
  const openSeqRef = useRef(0);
  const openingRef = useRef(false);

  const disposeHistorySession = useCallback((): void => {
    openSeqRef.current += 1;
    openingRef.current = false;
    controllerRef.current?.dispose();
    controllerRef.current = null;
    setController(null);
  }, []);

  useEffect(() => {
    disposeHandleRef.current = disposeHistorySession;
    return () => {
      if (disposeHandleRef.current === disposeHistorySession) disposeHandleRef.current = null;
      disposeHistorySession();
    };
  }, [disposeHandleRef, disposeHistorySession]);

  const openReplay = useCallback((): void => {
    const runtime = runtimeRef.current;
    if (!runtime || !config || controllerRef.current || openingRef.current) return;
    onBeforeOpen();

    const openSeq = ++openSeqRef.current;
    openingRef.current = true;
    void Promise.all([
      import('./history/historyReadClient'),
      import('./history/HistoryReplayController'),
      import('./history/HistoryReplayPanel'),
    ])
      .then(([{ TwinHistoryReadApi }, { HistoryReplayController }]) => {
        if (openSeqRef.current !== openSeq || runtimeRef.current !== runtime || controllerRef.current) return;
        openingRef.current = false;
        const nextController = new HistoryReplayController({
          api: new TwinHistoryReadApi({ apiBaseUrl: config.apiBaseUrl }),
          host: runtime,
          projectId: config.projectId,
          preRollSeconds: config.settings.recordPolicy.preRollSeconds,
          initialSpeed: config.settings.viewerDefaults.speed,
          mqttAdapter: config.mqttAdapter,
          onExitLive: () => {
            if (controllerRef.current === nextController) {
              nextController.dispose();
              controllerRef.current = null;
              setController(null);
            }
          },
        });
        controllerRef.current = nextController;
        setController(nextController);
        void nextController.openRange(
          resolveInitialHistoryRange(window.location.search, config.settings.viewerDefaults.rangeMinutes),
        );
      })
      .catch((error) => {
        if (openSeqRef.current !== openSeq) return;
        openingRef.current = false;
        onRuntimeError(`加载时光回溯模块失败：${getErrorMessage(error)}`);
      });
  }, [config, onBeforeOpen, onRuntimeError, runtimeRef]);

  const toggleReplay = useCallback((): void => {
    if (openingRef.current) {
      openSeqRef.current += 1;
      openingRef.current = false;
      return;
    }
    const active = controllerRef.current;
    if (active) {
      void active.returnLive();
      return;
    }
    openReplay();
  }, [openReplay]);

  useEffect(() => {
    if (!isHistoryUrlMode || phase !== 'ready' || !initialLoadCompleted || !config || autoOpenedRef.current) {
      return;
    }
    autoOpenedRef.current = true;
    openReplay();
  }, [config, initialLoadCompleted, isHistoryUrlMode, openReplay, phase]);

  if (phase !== 'ready' || !config) return null;

  return (
    <>
      {initialLoadCompleted ? (
        <button
          type="button"
          className={`player-history-entry-btn${controller ? ' is-active' : ''}`}
          data-has-opening={openingEnabled}
          aria-pressed={Boolean(controller)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            toggleReplay();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M3 11a9 9 0 1 1 3 7M3 5v6h6M12 7v6l4 2" />
          </svg>
          <span>{controller ? '退出回溯' : '时光回溯'}</span>
        </button>
      ) : null}
      {controller ? (
        <Suspense fallback={null}>
          <LazyHistoryReplayPanel
            controller={controller}
            configuredTimeZone={config.settings.viewerDefaults.timeZone}
            showEvents={config.settings.viewerDefaults.showEvents}
            avoidRightPanel={avoidRightPanel}
          />
        </Suspense>
      ) : null}
    </>
  );
});
