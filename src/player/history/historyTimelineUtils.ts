import type { HistoryTimeRange, HistoryTimelineEvent } from '../../runtime/history/historyReplayContract';

export type TimelineEventCluster = {
  readonly id: string;
  readonly kind: HistoryTimelineEvent['kind'];
  readonly positionPercent: number;
  readonly items: readonly HistoryTimelineEvent[];
};

export type QuickTimePreset = '15m' | '60m' | '360m' | 'today' | 'yesterday';

export const QUICK_TIME_PRESETS: readonly { key: QuickTimePreset; label: string }[] = [
  { key: '15m', label: '近 15 分钟' },
  { key: '60m', label: '近 1 小时' },
  { key: '360m', label: '近 6 小时' },
  { key: 'today', label: '今日班次' },
  { key: 'yesterday', label: '昨日全天' },
];

/** 按可视窗口占比自动合并相邻过密的同类关键事件，防止长跨度下事件按钮重叠无法点击。 */
export function clusterTimelineEvents(
  events: readonly HistoryTimelineEvent[],
  viewRange: HistoryTimeRange,
  thresholdPercent = 3.2,
): TimelineEventCluster[] {
  const span = viewRange.to - viewRange.from;
  if (span <= 0) return [];
  const visible = events
    .filter((ev) => ev.time >= viewRange.from && ev.time <= viewRange.to)
    .sort((a, b) => a.time - b.time);

  const clusters: { kind: HistoryTimelineEvent['kind']; sumPct: number; items: HistoryTimelineEvent[] }[] = [];
  for (const ev of visible) {
    const pct = ((ev.time - viewRange.from) / span) * 100;
    const prev = clusters[clusters.length - 1];
    if (prev && prev.kind === ev.kind && Math.abs(pct - prev.sumPct / prev.items.length) <= thresholdPercent) {
      prev.items.push(ev);
      prev.sumPct += pct;
    } else {
      clusters.push({ kind: ev.kind, sumPct: pct, items: [ev] });
    }
  }

  return clusters.map((c) => ({
    id: c.items[0].id,
    kind: c.kind,
    positionPercent: c.sumPct / c.items.length,
    items: c.items,
  }));
}

/** 根据缩放倍数与锚点时刻计算局部可视时间窗，严格限制在原范围边界内。 */
export function computeTimelineZoomWindow(
  range: HistoryTimeRange,
  anchorTime: number | null,
  zoom: number,
): HistoryTimeRange {
  const total = range.to - range.from;
  if (total <= 0 || zoom <= 1) return range;
  const clampedZoom = Math.min(8, Math.max(1, zoom));
  const viewSpan = Math.max(10_000, Math.round(total / clampedZoom));
  if (viewSpan >= total) return range;
  const center =
    anchorTime !== null && anchorTime >= range.from && anchorTime <= range.to
      ? anchorTime
      : Math.round((range.from + range.to) / 2);
  let from = Math.round(center - viewSpan / 2);
  let to = from + viewSpan;
  if (from < range.from) {
    from = range.from;
    to = Math.min(range.to, from + viewSpan);
  } else if (to > range.to) {
    to = range.to;
    from = Math.max(range.from, to - viewSpan);
  }
  return { from, to };
}

/** 生成快捷时间范围（以参考终点时间锚定，默认当前时刻）。 */
export function createQuickTimeRange(preset: QuickTimePreset, referenceEndMs = Date.now()): HistoryTimeRange {
  const end = Math.round(referenceEndMs);
  if (preset === '15m') return { from: end - 15 * 60_000, to: end };
  if (preset === '60m') return { from: end - 60 * 60_000, to: end };
  if (preset === '360m') return { from: end - 360 * 60_000, to: end };
  const date = new Date(end);
  const startOfToday = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0).getTime();
  if (preset === 'today') {
    return { from: startOfToday, to: Math.max(startOfToday + 60_000, end) };
  }
  const startOfYesterday = startOfToday - 86_400_000;
  return { from: startOfYesterday, to: startOfToday };
}

/** 解析最终显示时区：用户未指定时自动采用浏览器本地时区，不再硬编码 UTC。 */
export function resolveDisplayTimeZone(configuredTimeZone?: string | null): string {
  const trimmed = configuredTimeZone?.trim();
  if (trimmed) {
    try {
      new Intl.DateTimeFormat('zh-CN', { timeZone: trimmed });
      return trimmed;
    } catch {
      // fall through to browser timezone
    }
  }
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (local) return local;
  } catch {
    // ignore
  }
  return 'Asia/Shanghai';
}
