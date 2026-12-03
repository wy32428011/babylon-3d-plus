import { memo, useCallback, useId, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, SyntheticEvent } from 'react';
import { HISTORY_REPLAY_SPEEDS } from '../../runtime/history/historyReplayContract';
import type {
  HistoryCoverageGap,
  HistoryReplaySpeed,
  HistoryReplayUiStatus,
  HistoryTimeRange,
  HistoryTimelineEvent,
  HistoryVersionBoundary,
} from '../../runtime/history/historyReplayContract';
import { HistoryReplayModeBanner } from './HistoryReplayModeBanner';
import { HistoryReplayRangePicker } from './HistoryReplayRangePicker';
import { HistoryReplayTimeline } from './HistoryReplayTimeline';
import './historyReplayControls.css';

export type HistoryReplayControlsProps = {
  range: HistoryTimeRange;
  currentTime: number | null;
  pendingTime?: number | null;
  bufferedRange?: HistoryTimeRange | null;
  status: HistoryReplayUiStatus;
  speed: HistoryReplaySpeed;
  sourceName: string;
  versionLabel: string | null;
  timeZone: string;
  events: readonly HistoryTimelineEvent[];
  eventsKnown?: boolean;
  showEvents?: boolean;
  gaps: readonly HistoryCoverageGap[];
  versionBoundaries: readonly HistoryVersionBoundary[];
  sourceQuality?: string | null;
  queryableThrough?: number | null;
  errorMessage?: string | null;
  showRetry?: boolean;
  retryWhenDisabled?: boolean;
  disabledReason?: string | null;
  canReturnLive?: boolean;
  canAdvance?: boolean;
  canSeekHistory?: boolean;
  liveMode?: boolean;
  awaitingRange?: boolean;
  nextAvailableTime?: number | null;
  /** 右侧存在漫游或巡检浮窗时向左平滑避让，避免叠压。 */
  avoidRightPanel?: boolean;
  onPlayPause: () => void;
  onScrubStart: () => void;
  onScrubCancel: () => void;
  onSeek: (time: number) => void;
  onSpeedChange: (speed: HistoryReplaySpeed) => void;
  onRangeChange: (range: HistoryTimeRange) => void;
  onReturnLive: () => void;
  onRetry: () => void;
  className?: string;
  style?: CSSProperties;
};

const EMPTY_EVENTS: readonly HistoryTimelineEvent[] = [];

const STATUS_LABELS: Record<HistoryReplayUiStatus, string> = {
  live: '实时模式',
  loading: '加载中',
  paused: '已暂停',
  playing: '播放中',
  seeking: '定位中',
  buffering: '缓冲中',
  ended: '已结束',
  gap: '数据缺口',
  error: '加载失败',
  empty: '无历史数据',
  'returning-live': '返回实时中',
};

function isTime(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  );
}

function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  const h = String(Math.floor(seconds / 3_600)).padStart(2, '0');
  const m = String(Math.floor((seconds % 3_600) / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function formatDateParts(time: number, formatter: Intl.DateTimeFormat): string {
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(time)) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatShortRange(range: HistoryTimeRange, formatter: Intl.DateTimeFormat): string {
  const pFrom: Record<string, string> = {};
  const pTo: Record<string, string> = {};
  for (const part of formatter.formatToParts(range.from)) pFrom[part.type] = part.value;
  for (const part of formatter.formatToParts(range.to)) pTo[part.type] = part.value;
  const sameDay = pFrom.year === pTo.year && pFrom.month === pTo.month && pFrom.day === pTo.day;
  const fromStr = `${pFrom.month}-${pFrom.day} ${pFrom.hour}:${pFrom.minute}`;
  const toStr = sameDay ? `${pTo.hour}:${pTo.minute}` : `${pTo.month}-${pTo.day} ${pTo.hour}:${pTo.minute}`;
  return `${fromStr} — ${toStr}`;
}

function stopSceneEvent(event: SyntheticEvent): void {
  event.stopPropagation();
}

type IconName = 'history' | 'play' | 'pause' | 'calendar' | 'chevron' | 'live';
const ICON_PATHS: Record<IconName, string> = {
  history: 'M3 11a9 9 0 1 1 3 7M3 5v6h6M12 7v6l4 2',
  play: 'm8 5 11 7-11 7Z',
  pause: 'M8 5v14M16 5v14',
  calendar: 'M4 5h16v16H4ZM8 3v4M16 3v4M4 10h16',
  chevron: 'm7 10 5 5 5-5',
  live: 'M7.7 7.7a6 6 0 0 0 0 8.6M16.3 7.7a6 6 0 0 1 0 8.6M12 11v2',
};

function ReplayIcon({ name }: { name: IconName }) {
  return (
    <svg className="history-replay-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ICON_PATHS[name]} fill={name === 'play' ? 'currentColor' : 'none'} />
    </svg>
  );
}

type ActivePopover = 'range' | 'speed' | 'legend' | null;

/** 重构版紧凑悬浮播放面板（展开 ~176px / 收起 48px 胶囊 / 顶部 32px 只读防误判轻标）。 */
export const HistoryReplayControls = memo(function HistoryReplayControls({
  range,
  currentTime,
  pendingTime = null,
  bufferedRange = null,
  status,
  speed,
  sourceName,
  versionLabel,
  timeZone,
  events,
  eventsKnown = true,
  showEvents = true,
  gaps,
  versionBoundaries,
  sourceQuality,
  queryableThrough,
  errorMessage,
  showRetry = false,
  retryWhenDisabled = false,
  disabledReason,
  canReturnLive = true,
  canAdvance = true,
  canSeekHistory = true,
  liveMode = false,
  awaitingRange = false,
  nextAvailableTime,
  avoidRightPanel = false,
  onPlayPause,
  onScrubStart,
  onScrubCancel,
  onSeek,
  onSpeedChange,
  onRangeChange,
  onReturnLive,
  onRetry,
  className,
  style,
}: HistoryReplayControlsProps) {
  const id = useId();
  const rangeButtonRef = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [scrubbing, setScrubbing] = useState(false);

  const validRange = isTime(range.from) && isTime(range.to) && range.to > range.from;
  const formats = useMemo(() => {
    try {
      const common: Intl.DateTimeFormatOptions = {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      };
      return {
        full: new Intl.DateTimeFormat('zh-CN', common),
        clock: new Intl.DateTimeFormat('zh-CN', {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }),
        input: new Intl.DateTimeFormat('en-CA-u-ca-iso8601-nu-latn', common),
      };
    } catch {
      return null;
    }
  }, [timeZone]);

  const invalidReason =
    disabledReason || (!formats ? `无法识别显示时区 ${timeZone || '（未提供）'}。` : null);
  const returningLive = status === 'returning-live';
  const isPlaying = status === 'playing' || (status === 'buffering' && !liveMode);
  const statusLabel = awaitingRange ? '待选范围' : STATUS_LABELS[status];
  const canChangeRange = !invalidReason && !returningLive;
  const canSeek =
    canSeekHistory &&
    validRange &&
    !invalidReason &&
    !['live', 'loading', 'empty', 'returning-live'].includes(status);
  const canPlay =
    canAdvance &&
    validRange &&
    isTime(currentTime) &&
    !invalidReason &&
    !scrubbing &&
    ['paused', 'playing', 'buffering', 'ended'].includes(status);

  const navigationTime = isTime(pendingTime)
    ? pendingTime
    : isTime(currentTime)
      ? currentTime
      : range.from;
  const displayEvents = showEvents ? events : EMPTY_EVENTS;
  const sortedEvents = useMemo(
    () =>
      displayEvents
        .filter((ev) => isTime(ev.time) && ev.time >= range.from && ev.time <= range.to)
        .sort((a, b) => a.time - b.time),
    [displayEvents, range.from, range.to],
  );

  let previousEvent: HistoryTimelineEvent | undefined;
  let nextEvent: HistoryTimelineEvent | undefined;
  for (const ev of sortedEvents) {
    if (ev.time < navigationTime) previousEvent = ev;
    else if (ev.time > navigationTime) {
      nextEvent = ev;
      break;
    }
  }

  const nextIsAvailable =
    isTime(nextAvailableTime) &&
    nextAvailableTime >= range.from &&
    nextAvailableTime <= range.to &&
    !gaps.some((gap) => nextAvailableTime >= gap.from && nextAvailableTime < gap.to);

  const timeText = isTime(currentTime) && formats ? formats.clock.format(currentTime) : '--:--:--';
  const dateText =
    isTime(currentTime) && formats ? formatDateParts(currentTime, formats.input) : '等待定位';
  const shortRangeText =
    validRange && formats ? formatShortRange(range, formats.input) : '选择时间范围';
  const playLabel = isPlaying ? '暂停' : status === 'ended' ? '重播' : '播放';

  const statusTone: 'playing' | 'warning' | 'error' | 'default' =
    status === 'playing'
      ? 'playing'
      : status === 'error' || Boolean(invalidReason)
        ? 'error'
        : status === 'gap' || status === 'buffering' || status === 'empty'
          ? 'warning'
          : 'default';

  // 常态（播放/暂停）不显示状态提示条，避免占用多余高度
  const inlineBanner =
    invalidReason ||
    errorMessage ||
    (awaitingRange ? '请选择回放时间范围。' : null) ||
    (status === 'loading'
      ? '正在加载历史范围与初始状态…'
      : status === 'seeking'
        ? '正在通过关键帧快速还原目标时刻…'
        : status === 'buffering'
          ? '正在预取后续历史事件流…'
          : status === 'gap'
            ? '目标处于数据缺口，已停在最后有效画面，不自动跨越。'
            : status === 'empty'
              ? '当前所选时间范围内暂无可回放历史，请切换范围。'
              : status === 'ended'
                ? '已播放至所选范围末尾，仍保持历史只读模式。'
                : status === 'returning-live'
                  ? '正在恢复实时遥测与最新库存…'
                  : null);

  const handleScrubStart = useCallback(() => {
    setScrubbing(true);
    setActivePopover(null);
    onScrubStart();
  }, [onScrubStart]);

  const handleScrubCancel = useCallback(() => {
    setScrubbing(false);
    onScrubCancel();
  }, [onScrubCancel]);

  const handleSeek = useCallback(
    (time: number) => {
      setScrubbing(false);
      onSeek(time);
    },
    [onSeek],
  );

  const handleStep = useCallback(
    (deltaMs: number) => {
      if (!canSeek || !validRange) return;
      const target = Math.max(range.from, Math.min(range.to, navigationTime + deltaMs));
      handleSeek(target);
    },
    [canSeek, validRange, range.from, range.to, navigationTime, handleSeek],
  );

  const closeRangePopover = useCallback(() => {
    setActivePopover(null);
    rangeButtonRef.current?.focus({ preventScroll: true });
  }, []);

  const applyRange = useCallback(
    (next: HistoryTimeRange) => {
      setActivePopover(null);
      onRangeChange(next);
      rangeButtonRef.current?.focus({ preventScroll: true });
    },
    [onRangeChange],
  );

  const handleDockKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      event.stopPropagation();
      const target = event.target as HTMLElement | null;
      if (target && target.closest('input, textarea, select, [role="slider"]')) return;
      if (event.key === 'Escape') {
        if (activePopover) {
          event.preventDefault();
          setActivePopover(null);
        }
        return;
      }
      if (event.key === ' ' && canPlay) {
        event.preventDefault();
        onPlayPause();
      } else if (event.key === 'ArrowLeft' && canSeek) {
        event.preventDefault();
        handleStep(event.shiftKey ? -1_000 : -10_000);
      } else if (event.key === 'ArrowRight' && canSeek) {
        event.preventDefault();
        handleStep(event.shiftKey ? 1_000 : 10_000);
      } else if (event.key === '[' && canSeek && previousEvent) {
        event.preventDefault();
        handleSeek(previousEvent.time);
      } else if (event.key === ']' && canSeek && nextEvent) {
        event.preventDefault();
        handleSeek(nextEvent.time);
      }
    },
    [activePopover, canPlay, canSeek, onPlayPause, handleStep, previousEvent, nextEvent, handleSeek],
  );

  const elapsedMs =
    validRange && isTime(currentTime)
      ? Math.max(0, Math.min(range.to - range.from, currentTime - range.from))
      : 0;
  const totalMs = validRange ? range.to - range.from : 0;

  return (
    <>
      {!liveMode ? (
        <HistoryReplayModeBanner
          currentTime={currentTime}
          timeZone={timeZone}
          speed={speed}
          collapsed={collapsed}
          returningLive={returningLive}
          onExpand={() => setCollapsed(false)}
          onReturnLive={onReturnLive}
        />
      ) : null}

      <section
        className={`history-replay-controls${className ? ` ${className}` : ''}`}
        style={style}
        data-collapsed={collapsed}
        data-avoid-right={avoidRightPanel}
        data-status={status}
        aria-label="时光回溯播放器"
        tabIndex={-1}
        onPointerDown={stopSceneEvent}
        onPointerUp={stopSceneEvent}
        onPointerMove={stopSceneEvent}
        onPointerCancel={stopSceneEvent}
        onMouseDown={stopSceneEvent}
        onMouseUp={stopSceneEvent}
        onMouseMove={stopSceneEvent}
        onTouchStart={stopSceneEvent}
        onTouchMove={stopSceneEvent}
        onTouchEnd={stopSceneEvent}
        onTouchCancel={stopSceneEvent}
        onClick={stopSceneEvent}
        onDoubleClick={stopSceneEvent}
        onContextMenu={stopSceneEvent}
        onWheel={stopSceneEvent}
        onKeyDown={handleDockKeyDown}
        onKeyUp={stopSceneEvent}
      >
        {collapsed ? (
          <div className="history-replay-mini">
            <span className="history-replay-brand">
              <ReplayIcon name="history" />
            </span>
            <time className="history-replay-mini-time">{timeText}</time>
            <span className="history-replay-state" data-tone={statusTone} role="status">
              {statusLabel}
            </span>
            <button
              type="button"
              className="history-replay-mini-btn is-play"
              disabled={!canPlay}
              onClick={onPlayPause}
              aria-label={playLabel}
            >
              <ReplayIcon name={isPlaying ? 'pause' : 'play'} />
              {playLabel}
            </button>
            <button
              type="button"
              className="history-replay-mini-btn is-live"
              disabled={returningLive || status === 'live' || !canReturnLive}
              onClick={onReturnLive}
            >
              {returningLive ? '返回中…' : '返回实时'}
            </button>
            <button
              type="button"
              className="history-replay-ghost-btn"
              aria-expanded={false}
              onClick={() => setCollapsed(false)}
            >
              展开
              <ReplayIcon name="chevron" />
            </button>
          </div>
        ) : (
          <div id={`${id}-body`} className="history-replay-expanded">
            <header className="history-replay-top">
              <span className="history-replay-brand">
                <ReplayIcon name="history" />
                时光回溯
              </span>
              <span className="history-replay-divider" aria-hidden="true" />
              <time
                className="history-replay-clock"
                dateTime={isTime(currentTime) ? new Date(currentTime).toISOString() : undefined}
              >
                {timeText}
              </time>
              <span className="history-replay-date">
                {dateText}
                <span>{timeZone || '本地时区'}</span>
              </span>
              <span className="history-replay-state" data-tone={statusTone} role="status">
                {statusLabel}
              </span>

              <div className="history-replay-top-right">
                <div className="history-replay-popover-wrap">
                  <button
                    ref={rangeButtonRef}
                    type="button"
                    className="history-replay-range-trigger"
                    aria-expanded={activePopover === 'range'}
                    disabled={!canChangeRange}
                    onClick={() =>
                      setActivePopover((prev) => (prev === 'range' ? null : 'range'))
                    }
                  >
                    <ReplayIcon name="calendar" />
                    <span>{shortRangeText}</span>
                    <ReplayIcon name="chevron" />
                  </button>
                  {activePopover === 'range' && formats ? (
                    <HistoryReplayRangePicker
                      key={`${range.from}:${range.to}:${timeZone}`}
                      range={range}
                      timeZone={timeZone}
                      formatter={formats.input}
                      referenceEndMs={queryableThrough}
                      disabled={!canChangeRange}
                      onApply={applyRange}
                      onCancel={closeRangePopover}
                    />
                  ) : null}
                </div>

                <span
                  className="history-replay-meta-badge"
                  title={`${sourceName}${sourceQuality ? ` · ${sourceQuality}` : ''}`}
                >
                  {versionLabel ? <strong>{versionLabel}</strong> : null}
                  <span>{sourceName || '本平台持续录制'}</span>
                </span>

                <button
                  type="button"
                  className="history-replay-ghost-btn"
                  aria-expanded={true}
                  onClick={() => {
                    setCollapsed(true);
                    setActivePopover(null);
                  }}
                >
                  收起
                  <ReplayIcon name="chevron" />
                </button>
              </div>
            </header>

            {inlineBanner ? (
              <div
                className="history-replay-inline-banner"
                data-error={Boolean(errorMessage || invalidReason || status === 'error')}
                role={errorMessage || invalidReason || status === 'error' ? 'alert' : 'status'}
              >
                <span>{inlineBanner}</span>
                {status === 'gap' && nextIsAvailable && canSeek ? (
                  <button type="button" onClick={() => handleSeek(nextAvailableTime)}>
                    跳至下一可用时刻
                  </button>
                ) : null}
                {(status === 'error' || showRetry) && (!invalidReason || retryWhenDisabled) ? (
                  <button type="button" onClick={onRetry}>
                    重试
                  </button>
                ) : null}
                {(status === 'empty' ||
                  status === 'error' ||
                  (status === 'gap' && !nextIsAvailable)) &&
                canChangeRange ? (
                  <button type="button" onClick={() => setActivePopover('range')}>
                    调整范围
                  </button>
                ) : null}
              </div>
            ) : null}

            <HistoryReplayTimeline
              range={range}
              currentTime={currentTime}
              pendingTime={pendingTime}
              bufferedRange={bufferedRange}
              timeZone={timeZone}
              events={displayEvents}
              eventsKnown={eventsKnown}
              gaps={gaps}
              versionBoundaries={versionBoundaries}
              disabled={!canSeek}
              onScrubStart={handleScrubStart}
              onScrubCancel={handleScrubCancel}
              onSeek={handleSeek}
            />

            <footer className="history-replay-transport">
              <button
                type="button"
                className="history-replay-t-btn"
                disabled={!canSeek}
                title="后退 10 秒（按住 Shift 点击后退 1 秒）"
                onClick={(event) => handleStep(event.shiftKey ? -1_000 : -10_000)}
              >
                ↺ 10s
              </button>

              <button
                type="button"
                className="history-replay-t-btn history-replay-primary history-replay-play"
                disabled={!canPlay}
                onClick={onPlayPause}
                aria-label={playLabel}
              >
                <ReplayIcon name={isPlaying ? 'pause' : 'play'} />
                {playLabel}
              </button>

              <button
                type="button"
                className="history-replay-t-btn"
                disabled={!canSeek}
                title="前进 10 秒（按住 Shift 点击前进 1 秒）"
                onClick={(event) => handleStep(event.shiftKey ? 1_000 : 10_000)}
              >
                10s ↻
              </button>

              <div className="history-replay-popover-wrap">
                <button
                  type="button"
                  className="history-replay-t-btn"
                  aria-expanded={activePopover === 'speed'}
                  disabled={Boolean(invalidReason) || returningLive}
                  onClick={() =>
                    setActivePopover((prev) => (prev === 'speed' ? null : 'speed'))
                  }
                >
                  {speed}× ▾
                </button>
                {activePopover === 'speed' ? (
                  <div
                    className="history-replay-popover history-replay-speed-popover"
                    role="menu"
                    aria-label="选择回放倍速"
                  >
                    {HISTORY_REPLAY_SPEEDS.map((option) => (
                      <button
                        key={option}
                        type="button"
                        role="menuitemradio"
                        aria-checked={option === speed}
                        className={`history-replay-speed-opt${option === speed ? ' active' : ''}`}
                        onClick={() => {
                          onSpeedChange(option);
                          setActivePopover(null);
                        }}
                      >
                        <span>{option}×</span>
                        {option === speed ? <span aria-hidden="true">✓</span> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>

              <span className="history-replay-elapsed">
                <b>{formatDuration(elapsedMs)}</b> / {formatDuration(totalMs)}
              </span>

              <button
                type="button"
                className="history-replay-t-btn history-replay-event-nav"
                disabled={!canSeek || !previousEvent}
                title={previousEvent ? `上一事件：${previousEvent.label}（快捷键 [）` : '此前无关键事件'}
                onClick={() => previousEvent && handleSeek(previousEvent.time)}
              >
                ‹ 上一事件
              </button>

              <button
                type="button"
                className="history-replay-t-btn history-replay-event-nav"
                disabled={!canSeek || !nextEvent}
                title={nextEvent ? `下一事件：${nextEvent.label}（快捷键 ]）` : '此后无关键事件'}
                onClick={() => nextEvent && handleSeek(nextEvent.time)}
              >
                下一事件 ›
              </button>

              <div className="history-replay-popover-wrap">
                <button
                  type="button"
                  className="history-replay-t-btn history-replay-legend-trigger"
                  aria-expanded={activePopover === 'legend'}
                  onClick={() =>
                    setActivePopover((prev) => (prev === 'legend' ? null : 'legend'))
                  }
                >
                  ? 图例
                </button>
                {activePopover === 'legend' ? (
                  <div
                    className="history-replay-popover history-replay-legend-popover"
                    role="dialog"
                    aria-label="时间轴图例与快捷键"
                  >
                    <div className="history-replay-legend-row">
                      <span className="history-replay-swatch-buf" />
                      <span>已预取缓冲区间（60 FPS 流畅播放）</span>
                    </div>
                    <div className="history-replay-legend-row">
                      <span className="history-replay-swatch-gap" />
                      <span>数据缺口（录制暂停/断线，不自动跨越）</span>
                    </div>
                    <div className="history-replay-legend-row">
                      <span className="history-replay-swatch-ver" />
                      <span>发布版本切换边界</span>
                    </div>
                    <div className="history-replay-legend-row">
                      <span className="history-replay-alarm-sym">△</span>
                      <span>告警 · ◇ 交接 · ○ 库存 · □ 生命周期</span>
                    </div>
                    <div className="history-replay-legend-kbd">
                      快捷键：Space 播放/暂停 · ←/→ ±10s（Shift ±1s） · [ / ] 跳事件
                    </div>
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                className="history-replay-t-btn history-replay-return"
                disabled={returningLive || status === 'live' || !canReturnLive}
                onClick={onReturnLive}
              >
                <ReplayIcon name="live" />
                {returningLive ? '返回实时中…' : '返回实时'}
              </button>
            </footer>
          </div>
        )}
      </section>
    </>
  );
});
