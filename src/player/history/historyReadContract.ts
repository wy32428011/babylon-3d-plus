import type {
  HistoryCoverageGap,
  HistoryTimeRange,
  HistoryTimelineEvent,
  HistoryVersionBoundary,
} from '../../runtime/history/historyReplayContract';

/** Web Viewer 只读查询契约（全部时间为 UTC 毫秒，业务 ID 一律字符串）。 */
export type HistoryCoverageRequest = {
  projectId: string;
  from: number;
  to: number;
};

export type HistoryCoverageResponse = {
  projectId: string;
  range: HistoryTimeRange;
  sourceName: string;
  sourceQuality: string;
  earliestMs: number | null;
  queryableThrough: number;
  publishedVersionId: string | null;
  gaps: HistoryCoverageGap[];
  versionBoundaries: HistoryVersionBoundary[];
  events: HistoryTimelineEvent[];
};

export type HistoryMqttEventRecord = {
  kind: 'mqtt';
  at: number;
  seq: string;
  topic: string;
  payload: string;
  sourceId?: string;
};

export type HistoryInventoryEventRecord = {
  kind: 'inventory';
  at: number;
  seq: string;
  records: Record<string, unknown>[];
};

export type HistoryStreamEvent = HistoryMqttEventRecord | HistoryInventoryEventRecord;

export type HistoryKeyframeRequest = {
  projectId: string;
  at: number;
};

export type HistoryKeyframeResponse = {
  projectId: string;
  requestedAt: number;
  keyframeAt: number | null;
  publishedVersionId: string | null;
  /** 时刻 keyframeAt 前每台设备的最后一条 MQTT 原始消息，用于瞬间还原静态设备状态。 */
  deviceFrames: HistoryMqttEventRecord[];
  /** 时刻 keyframeAt 对应的完整库存记录数组。 */
  inventoryRecords: Record<string, unknown>[] | null;
};

export type HistoryEventsStreamRequest = {
  projectId: string;
  from: number;
  to: number;
  cursor: string | null;
  limit?: number;
};

export type HistoryEventsStreamResponse = {
  projectId: string;
  from: number;
  to: number;
  nextCursor: string | null;
  hasMore: boolean;
  items: HistoryStreamEvent[];
};

export interface HistoryReadApi {
  coverage(request: HistoryCoverageRequest, signal: AbortSignal): Promise<HistoryCoverageResponse>;
  keyframe(request: HistoryKeyframeRequest, signal: AbortSignal): Promise<HistoryKeyframeResponse>;
  streamEvents(
    request: HistoryEventsStreamRequest,
    signal: AbortSignal,
  ): Promise<HistoryEventsStreamResponse>;
}
