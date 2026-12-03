import { memo, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent, SyntheticEvent, WheelEvent } from 'react';
import type {
  HistoryCoverageGap,
  HistoryTimeRange,
  HistoryTimelineEvent,
  HistoryVersionBoundary,
} from '../../runtime/history/historyReplayContract';
import {
  clusterTimelineEvents,
  computeTimelineZoomWindow,
  type TimelineEventCluster,
} from './historyTimelineUtils';

export type HistoryReplayTimelineProps = {
  range: HistoryTimeRange;
  /** 最后成功呈现的事实时间，不随拖动预览改变。时间单位均为 UTC 毫秒。 */
  currentTime: number | null;
  pendingTime?: number | null;
  bufferedRange?: HistoryTimeRange | null;
  timeZone: string;
  events: readonly HistoryTimelineEvent[];
  /** 未加载或查询失败时不能将空数组解释为没有事件。 */
  eventsKnown?: boolean;
  gaps: readonly HistoryCoverageGap[];
  versionBoundaries: readonly HistoryVersionBoundary[];
  disabled?: boolean;
  onScrubStart: () => void;
  onScrubCancel: () => void;
  onSeek: (time: number) => void;
};

const EVENT_SYMBOLS: Record<HistoryTimelineEvent['kind'], { symbol: string; label: string }> = {
  alarm: { symbol: '△', label: '告警' },
  transfer: { symbol: '◇', label: '货物交接' },
  stock: { symbol: '○', label: '库存变更' },
  lifecycle: { symbol: '□', label: '生命周期' },
  other: { symbol: '·', label: '其他事件' },
};
const SEEK_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
]);
const TICK_FRACTIONS = [0, 0.25, 0.5, 0.75, 1] as const;
const ZOOM_LEVELS = [1, 2, 4] as const;
type ZoomLevel = (typeof ZOOM_LEVELS)[number];

function isTime(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  );
}

function position(time: number, range: HistoryTimeRange): number {
  const span = range.to - range.from;
  if (span <= 0) return 0;
  return Math.max(0, Math.min(100, ((time - range.from) / span) * 100));
}

function gapAt(time: number, gaps: readonly HistoryCoverageGap[]): HistoryCoverageGap | undefined {
  return gaps.find((gap) => time >= gap.from && time < gap.to);
}

function stopSceneEvent(event: SyntheticEvent): void {
  event.stopPropagation();
}

type ScrubSession = {
  kind: 'pointer' | 'keyboard';
  pointerId?: number;
  element: HTMLDivElement;
  target: number;
  keys: Set<string>;
};

/** 升级版三层可视化时间轴：缓冲条、上方版本徽章、缺口斜纹、簇聚合气泡与 1×/2×/4× 局部缩放。 */
export const HistoryReplayTimeline = memo(function HistoryReplayTimeline({
  range,
  currentTime,
  pendingTime = null,
  bufferedRange = null,
  timeZone,
  events,
  eventsKnown = true,
  gaps,
  versionBoundaries,
  disabled = false,
  onScrubStart,
  onScrubCancel,
  onSeek,
}: HistoryReplayTimelineProps) {
  const hintId = useId();
  const session = useRef<ScrubSession | null>(null);
  const [draftTime, setDraftTime] = useState<number | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [zoom, setZoom] = useState<ZoomLevel>(1);
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);

  const validRange = isTime(range.from) && isTime(range.to) && range.to > range.from;
  const formats = useMemo(() => {
    try {
      return {
        full: new Intl.DateTimeFormat('zh-CN', {
          timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }),
        tick: new Intl.DateTimeFormat('zh-CN', {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }),
        dateTick: new Intl.DateTimeFormat('zh-CN', {
          timeZone,
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }),
      };
    } catch {
      return null;
    }
  }, [timeZone]);

  const unavailable = disabled || !validRange || !formats;
  const viewRange = useMemo(
    () =>
      validRange
        ? computeTimelineZoomWindow(range, draftTime ?? (isTime(currentTime) ? currentTime : null), zoom)
        : range,
    [range, validRange, draftTime, currentTime, zoom],
  );

  const visibleGaps = useMemo(
    () =>
      gaps.filter(
        (gap) =>
          isTime(gap.from) &&
          isTime(gap.to) &&
          gap.to > gap.from &&
          gap.to > viewRange.from &&
          gap.from < viewRange.to,
      ),
    [gaps, viewRange.from, viewRange.to],
  );

  const visibleBoundaries = useMemo(
    () =>
      versionBoundaries.filter(
        (boundary) =>
          isTime(boundary.time) &&
          boundary.time >= viewRange.from &&
          boundary.time <= viewRange.to,
      ),
    [versionBoundaries, viewRange.from, viewRange.to],
  );

  const clusters = useMemo(
    () => (validRange && eventsKnown ? clusterTimelineEvents(events, viewRange, 3.2) : []),
    [events, eventsKnown, validRange, viewRange],
  );

  const activeCluster: TimelineEventCluster | null = useMemo(
    () => (openClusterId ? clusters.find((item) => item.id === openClusterId && item.items.length > 1) ?? null : null),
    [clusters, openClusterId],
  );

  const spanMs = validRange ? viewRange.to - viewRange.from : 0;
  const ticks = useMemo(() => {
    if (!validRange || !formats) return [];
    const showDate = spanMs >= 24 * 3_600_000;
    return TICK_FRACTIONS.map((fraction) => {
      const time = Math.round(viewRange.from + spanMs * fraction);
      const text = showDate
        ? formats.dateTick.format(time).replace(/\//gu, '-')
        : formats.tick.format(time);
      return { fraction, time, text };
    });
  }, [validRange, formats, viewRange.from, spanMs]);

  const format = (time: number) => formats?.full.format(time).replace(/\//gu, '-') ?? '时区不可用';
  const factInView =
    validRange && isTime(currentTime) && currentTime >= viewRange.from && currentTime <= viewRange.to;
  const playedWidthPct = validRange && isTime(currentTime) ? position(currentTime, viewRange) : 0;

  const bufferedStyle = useMemo(() => {
    if (!validRange || !bufferedRange || bufferedRange.to <= bufferedRange.from) return null;
    if (bufferedRange.to <= viewRange.from || bufferedRange.from >= viewRange.to) return null;
    const left = position(Math.max(viewRange.from, bufferedRange.from), viewRange);
    const right = position(Math.min(viewRange.to, bufferedRange.to), viewRange);
    if (right <= left) return null;
    return { left: `${left}%`, width: `${right - left}%` };
  }, [validRange, bufferedRange, viewRange]);

  const targetTime = draftTime ?? (isTime(pendingTime) ? pendingTime : null);
  const targetGap = targetTime === null ? undefined : gapAt(targetTime, visibleGaps);
  const hoverGap = hoverTime === null ? undefined : gapAt(hoverTime, visibleGaps);
  const sliderTime = validRange
    ? Math.max(
        viewRange.from,
        Math.min(viewRange.to, targetTime ?? (isTime(currentTime) ? currentTime : viewRange.from)),
      )
    : 0;
  const factText = isTime(currentTime) ? `当前已呈现 ${format(currentTime)}` : '尚未呈现历史画面';

  function releaseSession(): ScrubSession | null {
    const previous = session.current;
    session.current = null;
    if (
      previous?.pointerId !== undefined &&
      previous.element.hasPointerCapture(previous.pointerId)
    ) {
      previous.element.releasePointerCapture(previous.pointerId);
    }
    return previous;
  }

  function cancelScrub(): void {
    const previous = releaseSession();
    setDraftTime(null);
    setHoverTime(null);
    if (previous) onScrubCancel();
  }

  const cancelForLifecycle = useEffectEvent(cancelScrub);
  useEffect(() => {
    setZoom(1);
    setOpenClusterId(null);
    return () => cancelForLifecycle();
  }, [range.from, range.to, timeZone, unavailable]);

  function pointerTime(event: PointerEvent<HTMLDivElement>): number {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio =
      rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0;
    return Math.round(viewRange.from + ratio * (viewRange.to - viewRange.from));
  }

  function commitScrub(time: number): void {
    if (!releaseSession()) return;
    setDraftTime(null);
    setHoverTime(null);
    setOpenClusterId(null);
    onSeek(time);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
    event.stopPropagation();
    setOpenClusterId(null);
    if (unavailable || event.button !== 0 || !event.isPrimary || session.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const target = pointerTime(event);
    session.current = {
      kind: 'pointer',
      pointerId: event.pointerId,
      element: event.currentTarget,
      target,
      keys: new Set(),
    };
    setDraftTime(target);
    setHoverTime(null);
    onScrubStart();
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    event.stopPropagation();
    if (!validRange || !formats) return;
    const active = session.current;
    if (active?.kind === 'pointer' && active.pointerId === event.pointerId) {
      active.target = pointerTime(event);
      setDraftTime(active.target);
    } else if (!active && event.pointerType !== 'touch') {
      setHoverTime(pointerTime(event));
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpenClusterId(null);
      cancelScrub();
      return;
    }
    if (event.key === 'Enter' && session.current?.kind === 'keyboard') {
      event.preventDefault();
      commitScrub(session.current.target);
      return;
    }
    if (unavailable || !SEEK_KEYS.has(event.key) || session.current?.kind === 'pointer') return;
    event.preventDefault();
    if (!session.current) {
      session.current = {
        kind: 'keyboard',
        element: event.currentTarget,
        target: sliderTime,
        keys: new Set(),
      };
      onScrubStart();
    }
    const active = session.current;
    const step = event.shiftKey ? 10_000 : 1_000;
    const delta =
      event.key === 'PageUp'
        ? 60_000
        : event.key === 'PageDown'
          ? -60_000
          : event.key === 'ArrowRight' || event.key === 'ArrowUp'
            ? step
            : -step;
    const next =
      event.key === 'Home'
        ? viewRange.from
        : event.key === 'End'
          ? viewRange.to
          : active.target + delta;
    active.target = Math.max(range.from, Math.min(range.to, next));
    active.keys.add(event.key);
    setDraftTime(active.target);
  }

  function stepZoom(direction: -1 | 1): void {
    const idx = ZOOM_LEVELS.indexOf(zoom);
    const nextIdx = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, idx + direction));
    setZoom(ZOOM_LEVELS[nextIdx]);
    setOpenClusterId(null);
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>): void {
    event.stopPropagation();
    if (!validRange || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    stepZoom(event.deltaY < 0 ? 1 : -1);
  }

  const zoomIndex = ZOOM_LEVELS.indexOf(zoom);

  return (
    <div
      className="history-replay-timeline"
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
      onWheel={handleWheel}
      onKeyDown={stopSceneEvent}
      onKeyUp={stopSceneEvent}
    >
      <div className="history-replay-timeline-box">
        <div className="history-replay-timeline-main">
          {validRange && formats ? (
            <>
              {visibleGaps.map((gap, index) => {
                const left = position(Math.max(viewRange.from, gap.from), viewRange);
                const right = position(Math.min(viewRange.to, gap.to), viewRange);
                return (
                  <span
                    key={`${gap.from}:${gap.to}:${index}`}
                    className="history-replay-gap"
                    role="img"
                    aria-label={`数据缺口：${format(gap.from)} 至 ${format(gap.to)}，${gap.reason}`}
                    title={`数据缺口：${gap.reason}`}
                    style={{ left: `${left}%`, width: `${Math.max(0.4, right - left)}%` }}
                  />
                );
              })}
              {visibleBoundaries.map((boundary, index) => (
                <span
                  key={`${boundary.time}:${index}`}
                  className="history-replay-version-mark"
                  role="img"
                  aria-label={`版本边界：${format(boundary.time)}，${boundary.versionLabel}`}
                  title={`${format(boundary.time)} · ${boundary.versionLabel}`}
                  style={{ left: `${position(boundary.time, viewRange)}%` }}
                >
                  <span>{boundary.versionLabel}</span>
                </span>
              ))}
            </>
          ) : null}

          <div
            className="history-replay-track"
            role="slider"
            tabIndex={unavailable ? -1 : 0}
            aria-label="历史回放定位时间"
            aria-orientation="horizontal"
            aria-disabled={Boolean(unavailable)}
            aria-valuemin={0}
            aria-valuemax={validRange ? 10_000 : 0}
            aria-valuenow={validRange ? Math.round(position(sliderTime, viewRange) * 100) : 0}
            aria-valuetext={`${factText}${targetTime !== null ? `；目标 ${format(targetTime)}` : ''}`}
            aria-describedby={hintId}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setHoverTime(null)}
            onPointerUp={(event) => {
              event.stopPropagation();
              if (session.current?.kind === 'pointer' && session.current.pointerId === event.pointerId) {
                commitScrub(pointerTime(event));
              }
            }}
            onPointerCancel={(event) => {
              if (session.current?.pointerId === event.pointerId) cancelScrub();
            }}
            onLostPointerCapture={(event) => {
              if (session.current?.pointerId === event.pointerId) cancelScrub();
            }}
            onKeyDown={handleKeyDown}
            onKeyUp={(event) => {
              event.stopPropagation();
              const active = session.current;
              if (active?.kind !== 'keyboard' || !active.keys.delete(event.key)) return;
              event.preventDefault();
              if (active.keys.size === 0) commitScrub(active.target);
            }}
            onBlur={cancelScrub}
          >
            <span className="history-replay-rail" aria-hidden="true">
              {bufferedStyle ? (
                <span className="history-replay-rail-buffered" style={bufferedStyle} />
              ) : null}
              <span className="history-replay-rail-played" style={{ width: `${playedWidthPct}%` }} />
            </span>

            {factInView ? (
              <span
                className="history-replay-fact-cursor"
                aria-hidden="true"
                style={{ left: `${position(currentTime, viewRange)}%` }}
              />
            ) : null}

            {targetTime !== null &&
            validRange &&
            targetTime >= viewRange.from &&
            targetTime <= viewRange.to ? (
              <span
                className={`history-replay-target-cursor${draftTime === null ? ' is-seeking' : ''}`}
                aria-hidden="true"
                style={{ left: `${position(targetTime, viewRange)}%` }}
              />
            ) : null}

            {hoverTime !== null && validRange && draftTime === null ? (
              <span
                className="history-replay-hover"
                aria-hidden="true"
                style={{ left: `${Math.max(10, Math.min(90, position(hoverTime, viewRange)))}%` }}
              >
                {format(hoverTime)}
                {hoverGap ? <b>缺口：{hoverGap.reason}</b> : null}
              </span>
            ) : null}
          </div>

          <span id={hintId} className="history-replay-sr-only">
            {targetGap
              ? `目标位于数据缺口：${targetGap.reason}`
              : '拖动时间轴定位，Ctrl+滚轮缩放，方向键按秒微调'}
          </span>

          {ticks.length > 0 ? (
            <div className="history-replay-ticks" aria-hidden="true">
              {ticks.map((tick) => (
                <span key={tick.fraction} style={{ left: `${tick.fraction * 100}%` }}>
                  {tick.text}
                </span>
              ))}
            </div>
          ) : null}

          {validRange && formats && clusters.length > 0 ? (
            <div className="history-replay-event-marks" aria-label="关键事件定位">
              {clusters.map((cluster) => {
                const meta = EVENT_SYMBOLS[cluster.kind];
                const isMulti = cluster.items.length > 1;
                const first = cluster.items[0];
                const title = isMulti
                  ? `${cluster.items.length} 条${meta.label}事件（点击展开定位）`
                  : `${meta.label}：${first.label} · ${format(first.time)}`;
                return (
                  <button
                    key={cluster.id}
                    type="button"
                    className={`history-replay-event-mark${cluster.kind === 'alarm' ? ' is-alarm' : ''}${isMulti ? ' is-cluster' : ''}`}
                    data-kind={cluster.kind}
                    style={{ left: `${cluster.positionPercent}%` }}
                    title={title}
                    aria-label={title}
                    aria-expanded={isMulti ? openClusterId === cluster.id : undefined}
                    disabled={unavailable}
                    onClick={() => {
                      if (isMulti) {
                        setOpenClusterId((prev) => (prev === cluster.id ? null : cluster.id));
                      } else {
                        setOpenClusterId(null);
                        onSeek(first.time);
                      }
                    }}
                  >
                    <span aria-hidden="true">{meta.symbol}</span>
                    {isMulti ? <span>{cluster.items.length}</span> : null}
                  </button>
                );
              })}
            </div>
          ) : null}

          {activeCluster && formats ? (
            <div
              className="history-replay-cluster-popover"
              role="dialog"
              aria-label="事件簇列表"
              style={{ left: `${Math.max(18, Math.min(82, activeCluster.positionPercent))}%` }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenClusterId(null);
                }
              }}
            >
              <div className="history-replay-cluster-head">
                <span>
                  {EVENT_SYMBOLS[activeCluster.kind].symbol} {EVENT_SYMBOLS[activeCluster.kind].label}
                  （{activeCluster.items.length} 条）
                </span>
                <button
                  type="button"
                  className="history-replay-cluster-close"
                  aria-label="关闭事件簇列表"
                  onClick={() => setOpenClusterId(null)}
                >
                  ×
                </button>
              </div>
              <div className="history-replay-cluster-list">
                {activeCluster.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="history-replay-cluster-item"
                    disabled={unavailable}
                    onClick={() => {
                      setOpenClusterId(null);
                      onSeek(item.time);
                    }}
                  >
                    <time>{formats.tick.format(item.time)}</time>
                    <span>{item.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        <div className="history-replay-zoom-group" role="group" aria-label="时间轴局部缩放">
          <button
            type="button"
            disabled={unavailable || zoomIndex <= 0}
            title="缩小时间窗"
            aria-label="缩小时间窗"
            onClick={() => stepZoom(-1)}
          >
            −
          </button>
          <span className="history-replay-zoom-val" aria-live="polite">
            {zoom}×
          </span>
          <button
            type="button"
            disabled={unavailable || zoomIndex >= ZOOM_LEVELS.length - 1}
            title="放大时间窗（支持 Ctrl+滚轮）"
            aria-label="放大时间窗"
            onClick={() => stepZoom(1)}
          >
            +
          </button>
        </div>
      </div>
    </div>
  );
});
