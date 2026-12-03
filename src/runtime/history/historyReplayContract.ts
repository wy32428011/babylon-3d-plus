export const HISTORY_REPLAY_SETTINGS_VERSION = 1 as const;
export const HISTORY_REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 8] as const;

export type HistoryReplaySpeed = (typeof HISTORY_REPLAY_SPEEDS)[number];
export type HistorySourceMode = 'inherit' | 'external-http';

/** 场景保存的无密钥时光回溯配置；服务端连接凭据统一托管在中台，绝不写入场景或 DIST。 */
export type HistoryReplaySettings = {
  version: typeof HISTORY_REPLAY_SETTINGS_VERSION;
  enabled: boolean;
  sourceMode: HistorySourceMode;
  /** 可选覆盖服务端直连 Broker 地址（如浏览器用 ws://，服务端录制用 tcp://），不含用户名和密码。 */
  serverBrokerOverride: string | null;
  recordPolicy: {
    retentionDays: number;
    deduplicateUnchanged: boolean;
    keyframeIntervalSeconds: number;
    preRollSeconds: number;
  };
  viewerDefaults: {
    speed: HistoryReplaySpeed;
    rangeMinutes: number;
    showEvents: boolean;
    /** 空字符串表示跟随浏览器本地时区（如 Asia/Shanghai）。 */
    timeZone: string;
  };
};

export type HistoryTimeRange = { from: number; to: number };
export type HistoryReplayUiStatus =
  | 'live'
  | 'loading'
  | 'paused'
  | 'playing'
  | 'seeking'
  | 'buffering'
  | 'ended'
  | 'gap'
  | 'error'
  | 'empty'
  | 'returning-live';

export type HistoryTimelineEvent = {
  id: string;
  time: number;
  kind: 'alarm' | 'transfer' | 'stock' | 'lifecycle' | 'other';
  label: string;
  deviceKey?: string | null;
};

export type HistoryCoverageGap = HistoryTimeRange & { reason: string };
export type HistoryVersionBoundary = { time: number; versionLabel: string };

export function createDefaultHistoryReplaySettings(): HistoryReplaySettings {
  return {
    version: HISTORY_REPLAY_SETTINGS_VERSION,
    enabled: false,
    sourceMode: 'inherit',
    serverBrokerOverride: null,
    recordPolicy: {
      retentionDays: 90,
      deduplicateUnchanged: true,
      keyframeIntervalSeconds: 60,
      preRollSeconds: 15,
    },
    viewerDefaults: {
      speed: 1,
      rangeMinutes: 60,
      showEvents: true,
      timeZone: '',
    },
  };
}

export function isHistoryReplaySpeed(value: unknown): value is HistoryReplaySpeed {
  return typeof value === 'number' && (HISTORY_REPLAY_SPEEDS as readonly number[]).includes(value);
}

export function isHistoryTimeRange(value: unknown): value is HistoryTimeRange {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.from === 'number' &&
    typeof value.to === 'number' &&
    Number.isSafeInteger(value.from) &&
    Number.isSafeInteger(value.to) &&
    value.from >= 0 &&
    value.to > value.from &&
    value.to <= 8_640_000_000_000_000
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function readInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  label: string,
): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label}须为 ${min}–${max} 范围内的整数。`);
  }
  return value;
}

function readBoolean(value: unknown, fallback: boolean, label: string): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${label}必须是布尔值。`);
  return value;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function readSafeBrokerOverride(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new Error('服务端 Broker 覆盖地址必须是字符串。');
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 512 || hasControlChar(trimmed)) {
    throw new Error('服务端 Broker 覆盖地址格式无效。');
  }
  if (!/^(?:tcp|ssl|mqtt|mqtts|ws|wss):\/\//iu.test(trimmed)) {
    throw new Error('服务端 Broker 地址须以 tcp://、ssl://、mqtt://、mqtts://、ws:// 或 wss:// 开头。');
  }
  const rest = trimmed.slice(trimmed.indexOf('://') + 3);
  const authority = rest.split(/[/?#]/u, 1)[0];
  if (authority.includes('@')) {
    throw new Error('服务端 Broker 地址不得内嵌用户名或密码，请通过服务端加密凭据配置。');
  }
  return trimmed;
}

function readTimeZone(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new Error('显示时区必须是字符串。');
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length > 64 || hasControlChar(trimmed)) {
    throw new Error('显示时区名称无效。');
  }
  return trimmed;
}

/**
 * 规范化时光回溯设置。
 * 兼容旧版草稿字段（providerKind / requestedPolicy），同时拒绝内嵌凭据或损坏数值。
 */
export function normalizeHistoryReplaySettings(value: unknown): HistoryReplaySettings {
  const defaults = createDefaultHistoryReplaySettings();
  if (value === null || value === undefined) return defaults;
  if (!isPlainRecord(value)) throw new Error('时光回溯设置必须是对象。');
  if (value.version !== undefined && value.version !== HISTORY_REPLAY_SETTINGS_VERSION) {
    throw new Error('不支持的时光回溯设置版本。');
  }

  let sourceMode: HistorySourceMode = defaults.sourceMode;
  if (value.sourceMode !== undefined) {
    if (value.sourceMode !== 'inherit' && value.sourceMode !== 'external-http') {
      throw new Error('不支持的历史数据源模式。');
    }
    sourceMode = value.sourceMode;
  } else if (value.providerKind !== undefined) {
    sourceMode = value.providerKind === 'external-http' ? 'external-http' : 'inherit';
  }

  const rawPolicy = isPlainRecord(value.recordPolicy)
    ? value.recordPolicy
    : isPlainRecord(value.requestedPolicy)
      ? value.requestedPolicy
      : {};
  const rawViewer = isPlainRecord(value.viewerDefaults) ? value.viewerDefaults : {};

  const speed = rawViewer.speed ?? defaults.viewerDefaults.speed;
  if (!isHistoryReplaySpeed(speed)) throw new Error('不支持的回放倍速。');

  return {
    version: HISTORY_REPLAY_SETTINGS_VERSION,
    enabled: readBoolean(value.enabled, defaults.enabled, '回溯启用状态'),
    sourceMode,
    serverBrokerOverride: readSafeBrokerOverride(value.serverBrokerOverride),
    recordPolicy: {
      retentionDays: readInteger(
        rawPolicy.retentionDays,
        defaults.recordPolicy.retentionDays,
        1,
        3650,
        '留存天数',
      ),
      deduplicateUnchanged: readBoolean(
        rawPolicy.deduplicateUnchanged,
        defaults.recordPolicy.deduplicateUnchanged,
        '字段变化去重',
      ),
      keyframeIntervalSeconds: readInteger(
        rawPolicy.keyframeIntervalSeconds,
        defaults.recordPolicy.keyframeIntervalSeconds,
        10,
        3600,
        '关键帧间隔',
      ),
      preRollSeconds: readInteger(
        rawPolicy.preRollSeconds ?? rawPolicy.replayPreRollSeconds,
        defaults.recordPolicy.preRollSeconds,
        0,
        120,
        '预热快进窗口',
      ),
    },
    viewerDefaults: {
      speed,
      rangeMinutes: readInteger(
        rawViewer.rangeMinutes,
        defaults.viewerDefaults.rangeMinutes,
        1,
        525_600,
        '默认回放窗口分钟数',
      ),
      showEvents: readBoolean(
        rawViewer.showEvents,
        defaults.viewerDefaults.showEvents,
        '关键事件显示设置',
      ),
      timeZone: readTimeZone(rawViewer.timeZone),
    },
  };
}
