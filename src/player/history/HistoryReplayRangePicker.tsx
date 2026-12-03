import { memo, useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { HistoryTimeRange } from '../../runtime/history/historyReplayContract';
import {
  createQuickTimeRange,
  QUICK_TIME_PRESETS,
  type QuickTimePreset,
} from './historyTimelineUtils';

function isTime(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function formatInputValue(time: number, formatter: Intl.DateTimeFormat): string {
  if (!isTime(time)) return '';
  const values: Record<string, string> = {};
  for (const part of formatter.formatToParts(time)) values[part.type] = part.value;
  return `${values.year.padStart(4, '0')}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}`;
}

function parseWallClock(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/u.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '00'] = match;
  const parts = [year, month, day, hour, minute, second].map(Number);
  const date = new Date(0);
  date.setUTCFullYear(parts[0], parts[1] - 1, parts[2]);
  date.setUTCHours(parts[3], parts[4], parts[5], 0);
  if (
    date.getUTCFullYear() !== parts[0] ||
    date.getUTCMonth() !== parts[1] - 1 ||
    date.getUTCDate() !== parts[2] ||
    date.getUTCHours() !== parts[3] ||
    date.getUTCMinutes() !== parts[4] ||
    date.getUTCSeconds() !== parts[5]
  ) {
    return null;
  }
  return date.getTime();
}

function parseInputInTimeZone(
  value: string,
  formatter: Intl.DateTimeFormat,
  original: number,
): number {
  const wall = parseWallClock(value);
  if (wall === null) throw new Error('请输入有效的日期和时间。');
  const canonical = value.length === 16 ? `${value}:00` : value;
  if (isTime(original) && formatInputValue(original, formatter) === canonical) return original;
  const offsets = new Set<number>();
  for (let hours = -48; hours <= 48; hours += 6) {
    const probe = wall + hours * 3_600_000;
    if (!isTime(probe)) continue;
    const projected = parseWallClock(formatInputValue(probe, formatter));
    if (projected !== null) offsets.add(projected - probe);
  }
  const matches = [...offsets]
    .map((offset) => wall - offset)
    .filter((candidate) => isTime(candidate) && formatInputValue(candidate, formatter) === canonical);
  if (matches.length === 0) throw new Error('该时区不存在此时刻或超出有效范围。');
  if (matches.length > 1) throw new Error('该时刻处于夏令时重叠区间，请选择其他边界。');
  return matches[0];
}

export type HistoryReplayRangePickerProps = {
  range: HistoryTimeRange;
  timeZone: string;
  formatter: Intl.DateTimeFormat;
  referenceEndMs?: number | null;
  disabled: boolean;
  onApply: (range: HistoryTimeRange) => void;
  onCancel: () => void;
};

/** 向上弹出的快捷时间范围选择器：5 个常用胶囊一键切换 + 自定义精确起止时间。 */
export const HistoryReplayRangePicker = memo(function HistoryReplayRangePicker({
  range,
  timeZone,
  formatter,
  referenceEndMs,
  disabled,
  onApply,
  onCancel,
}: HistoryReplayRangePickerProps) {
  const id = useId();
  const [fromText, setFromText] = useState(() =>
    range.to > range.from ? formatInputValue(range.from, formatter) : '',
  );
  const [toText, setToText] = useState(() =>
    range.to > range.from ? formatInputValue(range.to, formatter) : '',
  );
  const [activePreset, setActivePreset] = useState<QuickTimePreset | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectPreset = (preset: QuickTimePreset) => {
    const anchor = referenceEndMs && referenceEndMs > 0 ? referenceEndMs : Date.now();
    const next = createQuickTimeRange(preset, anchor);
    setActivePreset(preset);
    setFromText(formatInputValue(next.from, formatter));
    setToText(formatInputValue(next.to, formatter));
    setError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) return;
    try {
      const next: HistoryTimeRange = {
        from: parseInputInTimeZone(fromText, formatter, range.from),
        to: parseInputInTimeZone(toText, formatter, range.to),
      };
      if (next.to <= next.from) throw new Error('结束时间必须晚于开始时间。');
      setError(null);
      onApply(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '时间范围无效。');
    }
  };

  return (
    <form
      className="history-replay-popover history-replay-range-popover"
      aria-label="选择回放时间范围"
      onSubmit={handleSubmit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="history-replay-range-head">
        <strong>选择回放时间范围</strong>
        <span>{timeZone}</span>
      </div>
      <div className="history-replay-quick-pills" role="group" aria-label="快捷时间范围">
        {QUICK_TIME_PRESETS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`history-replay-quick-pill${activePreset === item.key ? ' active' : ''}`}
            disabled={disabled}
            onClick={() => selectPreset(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="history-replay-range-fields">
        <label htmlFor={`${id}-from`}>
          开始时间
          <input
            autoFocus
            id={`${id}-from`}
            type="datetime-local"
            step="1"
            required
            value={fromText}
            disabled={disabled}
            onChange={(event) => {
              setFromText(event.target.value);
              setActivePreset(null);
              setError(null);
            }}
          />
        </label>
        <label htmlFor={`${id}-to`}>
          结束时间
          <input
            id={`${id}-to`}
            type="datetime-local"
            step="1"
            required
            value={toText}
            disabled={disabled}
            onChange={(event) => {
              setToText(event.target.value);
              setActivePreset(null);
              setError(null);
            }}
          />
        </label>
      </div>
      {error ? (
        <p className="history-replay-field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="history-replay-range-actions">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button className="history-replay-primary" type="submit" disabled={disabled}>
          应用范围
        </button>
      </div>
    </form>
  );
});
