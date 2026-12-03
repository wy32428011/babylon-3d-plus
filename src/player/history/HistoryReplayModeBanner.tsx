import { memo, useMemo } from 'react';
import type { HistoryReplaySpeed } from '../../runtime/history/historyReplayContract';

export type HistoryReplayModeBannerProps = {
  currentTime: number | null;
  timeZone: string;
  speed: HistoryReplaySpeed;
  collapsed: boolean;
  returningLive: boolean;
  onExpand: () => void;
  onReturnLive: () => void;
};

/** 历史回放态顶部 32px 只读防误判轻标：无论底部面板展开还是收起，均明确提醒当前非实时画面。 */
export const HistoryReplayModeBanner = memo(function HistoryReplayModeBanner({
  currentTime,
  timeZone,
  speed,
  collapsed,
  returningLive,
  onExpand,
  onReturnLive,
}: HistoryReplayModeBannerProps) {
  const formatter = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      return null;
    }
  }, [timeZone]);

  const timeText = currentTime !== null && formatter ? formatter.format(currentTime).replace(/\//gu, '-') : '等待加载历史';

  return (
    <div
      className="history-replay-mode-banner"
      role="status"
      aria-label="当前处于历史回放只读模式"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <span className="history-replay-mode-pill">
        <i className="history-replay-mode-dot" aria-hidden="true" />
        历史回放 · 只读
      </span>
      <time className="history-replay-mode-time">{timeText}</time>
      <span className="history-replay-mode-tz">{timeZone}</span>
      <span className="history-replay-mode-speed">{speed}×</span>
      {collapsed ? (
        <>
          <button type="button" className="history-replay-mode-action" onClick={onExpand}>
            展开面板
          </button>
          <button
            type="button"
            className="history-replay-mode-action"
            disabled={returningLive}
            onClick={onReturnLive}
          >
            {returningLive ? '返回中…' : '返回实时'}
          </button>
        </>
      ) : null}
    </div>
  );
});
