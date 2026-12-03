import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { HistoryReplaySpeed, HistoryTimeRange } from '../../runtime/history/historyReplayContract';
import { HistoryReplayControls } from './HistoryReplayControls';
import type { HistoryReplayController, HistoryReplaySnapshot } from './HistoryReplayController';
import { resolveDisplayTimeZone } from './historyTimelineUtils';

const NO_RANGE: HistoryTimeRange = { from: 0, to: 0 };
const EMPTY_SNAPSHOT: HistoryReplaySnapshot = {
  status: 'error',
  range: null,
  currentTime: null,
  pendingTime: null,
  blockedTime: null,
  bufferedRange: null,
  speed: 1,
  sourceName: '本平台持续录制',
  sourceQuality: null,
  versionLabel: null,
  queryableThrough: null,
  gaps: [],
  versionBoundaries: [],
  events: [],
  eventsKnown: false,
  error: null,
  nextAvailableTime: null,
  canSeek: false,
  canAdvance: false,
};

const noopSubscribe = () => () => {};
const getEmptySnapshot = () => EMPTY_SNAPSHOT;

export type HistoryReplayPanelProps = {
  controller: HistoryReplayController | null;
  configuredTimeZone?: string;
  showEvents?: boolean;
  avoidRightPanel?: boolean;
  unavailableReason?: string | null;
  onUnavailableRetry?: () => void;
};

/** Web Viewer 时光回溯面板容器：纯订阅 HistoryReplayController 状态，不做任何独立网络轮询。 */
export function HistoryReplayPanel({
  controller,
  configuredTimeZone,
  showEvents = true,
  avoidRightPanel = false,
  unavailableReason,
  onUnavailableRetry,
}: HistoryReplayPanelProps) {
  const snapshot = useSyncExternalStore(
    controller?.subscribe ?? noopSubscribe,
    controller?.getSnapshot ?? getEmptySnapshot,
    getEmptySnapshot,
  );

  const timeZone = useMemo(() => resolveDisplayTimeZone(configuredTimeZone), [configuredTimeZone]);

  const handlePlayPause = useCallback(() => {
    controller?.togglePlayPause();
  }, [controller]);

  const handleScrubStart = useCallback(() => {
    controller?.onScrubStart();
  }, [controller]);

  const handleScrubCancel = useCallback(() => {
    controller?.onScrubCancel();
  }, [controller]);

  const handleSeek = useCallback(
    (time: number) => {
      void controller?.seek(time);
    },
    [controller],
  );

  const handleSpeedChange = useCallback(
    (speed: HistoryReplaySpeed) => {
      controller?.setSpeed(speed);
    },
    [controller],
  );

  const handleRangeChange = useCallback(
    (range: HistoryTimeRange) => {
      void controller?.openRange(range, range.from);
    },
    [controller],
  );

  const handleReturnLive = useCallback(() => {
    void controller?.returnLive();
  }, [controller]);

  const handleRetry = useCallback(() => {
    if (!controller) {
      onUnavailableRetry?.();
      return;
    }
    controller.retry();
  }, [controller, onUnavailableRetry]);

  return (
    <HistoryReplayControls
      range={snapshot.range ?? NO_RANGE}
      currentTime={snapshot.currentTime}
      pendingTime={snapshot.pendingTime}
      bufferedRange={snapshot.bufferedRange}
      status={controller ? snapshot.status : 'error'}
      speed={snapshot.speed}
      sourceName={snapshot.sourceName}
      versionLabel={snapshot.versionLabel}
      sourceQuality={snapshot.sourceQuality}
      queryableThrough={snapshot.queryableThrough}
      timeZone={timeZone}
      events={snapshot.events}
      eventsKnown={snapshot.eventsKnown}
      showEvents={showEvents}
      gaps={snapshot.gaps}
      versionBoundaries={snapshot.versionBoundaries}
      errorMessage={snapshot.error}
      disabledReason={controller ? null : unavailableReason ?? '时光回溯服务尚未就绪。'}
      showRetry={Boolean(!controller && onUnavailableRetry)}
      retryWhenDisabled={Boolean(!controller && onUnavailableRetry)}
      canReturnLive={Boolean(controller && snapshot.status !== 'live')}
      canAdvance={snapshot.canAdvance}
      canSeekHistory={snapshot.canSeek}
      liveMode={snapshot.status === 'live'}
      nextAvailableTime={snapshot.nextAvailableTime}
      avoidRightPanel={avoidRightPanel}
      onPlayPause={handlePlayPause}
      onScrubStart={handleScrubStart}
      onScrubCancel={handleScrubCancel}
      onSeek={handleSeek}
      onSpeedChange={handleSpeedChange}
      onRangeChange={handleRangeChange}
      onReturnLive={handleReturnLive}
      onRetry={handleRetry}
    />
  );
}
