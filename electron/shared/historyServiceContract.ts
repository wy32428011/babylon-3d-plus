export type HistoryJson =
  | null
  | boolean
  | number
  | string
  | HistoryJson[]
  | { [key: string]: HistoryJson };
export type HistoryJsonObject = { [key: string]: HistoryJson };

export type HistoryProjectContext = {
  projectId: string;
  projectName: string;
  platformOrigin: string | null;
  latestVersionId: string | null;
};

export type HistoryCapturePhase = 'STOPPED' | 'RUNNING' | 'PAUSED' | 'ERROR';

export type HistoryMqttTopicRule = {
  topic: string;
  qos: 0 | 1 | 2;
  adapterKind: 'epv' | 'json-path';
  sourceId?: string;
};

export type HistoryCaptureConfigView = {
  projectId: string;
  enabled: boolean;
  sourceMode: 'inherit' | 'external-http';
  status: HistoryCapturePhase;
  brokerUri: string | null;
  topics: HistoryMqttTopicRule[];
  inventoryStorageKey: string | null;
  inventoryUrl: string | null;
  credentialConfigured: boolean;
  retentionDays: number;
  deduplicateUnchanged: boolean;
  keyframeIntervalSeconds: number;
  preRollSeconds: number;
  publishedVersionId: string | null;
  earliestMs: number | null;
  capturedThroughMs: number | null;
  storedBytes: number;
  estimatedDailyBytes: number;
  chunkCount: number;
  keyframeCount: number;
  lastError: string | null;
  updatedAt: number | null;
};

export type HistoryProbeResult = {
  mqttOk: boolean;
  mqttLatencyMs: number | null;
  mqttMessage: string;
  inventoryOk: boolean;
  inventoryLatencyMs: number | null;
  inventoryMessage: string;
  checkedAt: number;
};

export type HistoryServiceResult =
  | { success: true; data: unknown }
  | { success: false; code: string; message: string };

/** 精简后的历史控制面动作白名单，全部 POST 到中台 /api/v1/twin-history。 */
export const HISTORY_SERVICE_ACTIONS = {
  getConfig: '/api/v1/twin-history/config/get',
  saveConfig: '/api/v1/twin-history/config/save',
  startCapture: '/api/v1/twin-history/capture/start',
  pauseCapture: '/api/v1/twin-history/capture/pause',
  probeCapture: '/api/v1/twin-history/capture/probe',
} as const;

export type HistoryServiceAction = keyof typeof HISTORY_SERVICE_ACTIONS;
export type HistoryServiceRequest = {
  requestId: string;
  projectId: string;
  action: HistoryServiceAction;
  body: HistoryJsonObject;
};

const MAX_REQUEST_BYTES = 262_144;
const MAX_NODES = 12_000;
const utf8 = new TextEncoder();

function copyJson(value: unknown, depth: number, budget: { nodes: number }): HistoryJson {
  budget.nodes += 1;
  if (budget.nodes > MAX_NODES || depth > 16) throw new Error('历史服务请求超过结构预算。');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('历史服务请求包含非法数值。');
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_REQUEST_BYTES) throw new Error('历史服务请求字段过长。');
    return value;
  }
  if (typeof value !== 'object' || !value) throw new Error('历史服务请求必须是普通 JSON 数据。');
  if (Object.getOwnPropertySymbols(value).length) throw new Error('历史服务请求含不支持的属性。');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Object.values(descriptors).some(
      (item) => !Object.prototype.hasOwnProperty.call(item, 'value'),
    )
  ) {
    throw new Error('历史服务请求不允许访问器。');
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_NODES) {
      throw new Error('历史服务请求数组不合法。');
    }
    return Array.from({ length: value.length }, (_, index) => {
      const item = descriptors[String(index)];
      if (!item) throw new Error('历史服务请求数组不能包含空缺项。');
      return copyJson(item.value, depth + 1, budget);
    });
  }
  if (
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    throw new Error('历史服务请求对象不合法。');
  }
  const result: HistoryJsonObject = Object.create(null) as HistoryJsonObject;
  for (const [key, descriptor] of Object.entries(descriptors)) {
    if (key.length > 256 || ['__proto__', 'constructor', 'prototype'].includes(key)) {
      throw new Error('历史服务请求包含不安全字段。');
    }
    result[key] = copyJson(descriptor.value, depth + 1, budget);
  }
  return result;
}

export function validateHistoryProjectId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[1-9][0-9]{0,18}$/u.test(value) ||
    BigInt(value) > 9_223_372_036_854_775_807n
  ) {
    throw new Error('历史项目 ID 必须是有效的长整型字符串。');
  }
  return value;
}

export function validateHistoryServiceRequest(value: unknown): HistoryServiceRequest {
  const input = copyJson(value, 0, { nodes: 0 });
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('历史服务请求格式不正确。');
  }
  if (
    Object.keys(input).some(
      (key) => !['requestId', 'projectId', 'action', 'body'].includes(key),
    )
  ) {
    throw new Error('历史服务请求包含未知字段。');
  }
  const { requestId, projectId, action, body = {} } = input;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(requestId)) {
    throw new Error('历史请求标识不合法。');
  }
  const normalizedProjectId = validateHistoryProjectId(projectId);
  if (
    typeof action !== 'string' ||
    !Object.prototype.hasOwnProperty.call(HISTORY_SERVICE_ACTIONS, action)
  ) {
    throw new Error('不支持的历史服务动作。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('历史服务参数必须是 JSON 对象。');
  }
  if (utf8.encode(JSON.stringify(input)).byteLength > MAX_REQUEST_BYTES) {
    throw new Error('历史服务请求超过字节预算。');
  }
  return {
    requestId,
    projectId: normalizedProjectId,
    action: action as HistoryServiceAction,
    body,
  };
}

export function historyServiceEndpoint(request: HistoryServiceRequest): {
  path: string;
  body: HistoryJsonObject;
} {
  return {
    path: HISTORY_SERVICE_ACTIONS[request.action],
    body: { ...request.body, projectId: request.projectId, requestId: request.requestId },
  };
}
