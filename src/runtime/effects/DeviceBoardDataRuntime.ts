import type {
  DeviceFloatingBoardComponent,
  DeviceFloatingBoardRowFormat,
} from '../../editor/model/deviceFloatingBoard';
import { readDeviceFloatingBoardField } from '../../editor/model/deviceFloatingBoardMatching';
import {
  deviceTelemetryStore,
  parseDeviceTelemetryMessage,
  type DeviceTelemetryStore,
} from '../mqtt/deviceTelemetry';
import {
  EFFECT_DATA_MAX_BATCH_ITEMS,
  type EffectDataRequest,
} from '../../../electron/shared/effectDataContract';
import {
  executeEffectDataTransport,
  getEffectDataTransportRevision,
  type EffectDataTransport,
} from './EffectDataRuntime';

export type DeviceBoardTargetInput = {
  targetId: string;
  assetCode: string;
  deviceNo?: string;
  deviceType: string;
  sourceId?: string;
  inFrustum: boolean;
  distanceMeters: number;
};

export type DeviceBoardResolvedRow = {
  id: string;
  label: string;
  valueText: string;
  rawValue: unknown;
  unit: string;
  format: DeviceFloatingBoardRowFormat;
};

export type DeviceBoardResolvedData = {
  status: 'online' | 'stale' | 'waiting' | 'error' | 'static';
  title: string;
  fields: Record<string, unknown>;
  rows: DeviceBoardResolvedRow[];
  updatedAt: number | null;
  message: string;
  /** 仅包含影响画面渲染的内容摘要，未变化时渲染层跳过 Canvas 重绘。 */
  fingerprint: string;
};

type CachedHttpDeviceRecord = {
  fields: Record<string, unknown>;
  receivedAt: number;
  sourceTimestamp: number | null;
  status: 'online' | 'missing' | 'error';
  message: string;
};

type SingleQueueItem = {
  ruleId: string;
  key: string;
  target: DeviceBoardTargetInput;
  request: EffectDataRequest;
  nextAt: number;
  inFlight: boolean;
  queued: boolean;
  controller: AbortController | null;
};

type RuleState = {
  ruleId: string;
  config: DeviceFloatingBoardComponent;
  signature: string;
  targets: DeviceBoardTargetInput[];
  cache: Map<string, CachedHttpDeviceRecord>;
  nextBatchAt: number;
  batchInFlight: boolean;
  batchController: AbortController | null;
  lastError: string;
  singleItems: Map<string, SingleQueueItem>;
};

export type DeviceBoardDataRuntimeOptions = {
  telemetryStore?: Pick<DeviceTelemetryStore, 'getSnapshot'>;
  transport?: EffectDataTransport;
  clock?: () => number;
  maxSingleConcurrent?: number;
};

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_CONCURRENT = 4;
const OFF_SCREEN_POLL_MULTIPLIER = 3;
const OFF_SCREEN_MAX_POLL_MS = 30_000;
let boardRequestSeq = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseBoundedJson(value: unknown, label: string): unknown {
  if (typeof value !== 'string' || value.length > MAX_RESPONSE_BYTES) {
    throw new Error(`${label}不是有效的有界 JSON 文本。`);
  }
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label}不是有效 JSON。`);
  }
}

function resolveEffectiveDeviceNo(target: Pick<DeviceBoardTargetInput, 'assetCode' | 'deviceNo'>): string {
  return (target.deviceNo?.trim() || target.assetCode.trim());
}

function resolveLookupKeys(target: Pick<DeviceBoardTargetInput, 'assetCode' | 'deviceNo'>): string[] {
  const keys: string[] = [];
  const assetCode = target.assetCode.trim();
  const deviceNo = target.deviceNo?.trim() || '';
  if (assetCode) keys.push(assetCode);
  if (deviceNo && deviceNo !== assetCode) keys.push(deviceNo);
  return keys;
}

function formatScalarValue(value: unknown): string {
  if (value === null || value === undefined) return '--';
  if (typeof value === 'string') return value.trim() ? value.trim().slice(0, 128) : '--';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '--';
    return Number.isInteger(value) ? String(value) : Number(value.toFixed(2)).toString();
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  return '--';
}

function resolveHttpMode(config: DeviceFloatingBoardComponent): 'none' | 'data-source' | 'mqtt-latest' {
  if (config.dataMode === 'mqtt') return 'none';
  if (config.dataMode === 'data-source') return config.dataSourceId ? 'data-source' : 'none';
  if (config.dataMode === 'mqtt-latest') return config.namespace ? 'mqtt-latest' : 'none';
  // hybrid 优先托管数据源（若配置），其次 mqtt-latest（若配置存储空间），均未配则仅走实时 MQTT
  if (config.dataSourceId) return 'data-source';
  if (config.namespace) return 'mqtt-latest';
  return 'none';
}

function extractRecordIdentity(entry: Record<string, unknown>): string[] {
  const candidates: string[] = [];
  for (const key of ['assetCode', 'deviceNo', 'deviceCode', 'code', 'id']) {
    const raw = entry[key];
    if (typeof raw === 'string' && raw.trim()) candidates.push(raw.trim());
    else if (typeof raw === 'number' && Number.isFinite(raw)) candidates.push(String(raw));
  }
  const nestedDevice = isRecord(entry.device) ? entry.device : null;
  if (nestedDevice) {
    for (const key of ['deviceNo', 'assetCode']) {
      const raw = nestedDevice[key];
      if (typeof raw === 'string' && raw.trim()) candidates.push(raw.trim());
    }
  }
  return [...new Set(candidates)];
}

function parseMqttLatestPayload(
  deviceType: string,
  deviceNo: string,
  payloadJson: unknown,
  lastSuccessAt: unknown,
): { fields: Record<string, unknown>; sourceTimestamp: number | null } {
  const data = parseBoundedJson(payloadJson, '最新遥测 payloadJson');
  const payload = isRecord(data) ? data : null;
  const parsed = payload && Array.isArray(payload.data)
    ? parseDeviceTelemetryMessage(
        `dt/factory/logistics/${deviceType}/${deviceNo}/twindatadriven/joint`,
        payloadJson as string,
        { kind: 'epv', sourceId: 'http-latest' },
      )
    : null;
  const persistedAt = typeof lastSuccessAt === 'string' ? Date.parse(lastSuccessAt) : NaN;
  return {
    fields: parsed?.fields ?? payload ?? {},
    sourceTimestamp: parsed?.sourceTimestamp ?? (Number.isFinite(persistedAt) ? persistedAt : null),
  };
}

/** 解析中台批量取数响应，统一映射为「设备编号/资产编号 → 字段集」。 */
export function parseDeviceBoardBatchResponse(
  raw: unknown,
  request: EffectDataRequest,
  now: number,
): Map<string, CachedHttpDeviceRecord> {
  const envelope = isRecord(raw) ? raw : null;
  if (!envelope || envelope.success !== true) {
    const code = typeof envelope?.code === 'string' && /^[A-Z0-9_]{1,100}$/.test(envelope.code)
      ? envelope.code
      : 'DEVICE_BOARD_FETCH_FAILED';
    throw new Error(`${code}：设备面板批量取数失败，请检查数据源、设备类型或存储空间配置。`);
  }
  const data = isRecord(envelope.data) ? envelope.data : null;
  if (!data) throw new Error('设备面板批量取数响应缺少 data。');

  const records = new Map<string, CachedHttpDeviceRecord>();
  if (request.mode === 'mqtt-latest-batch') {
    const items = Array.isArray(data.items) ? data.items : [];
    for (const item of items) {
      if (!isRecord(item) || !isRecord(item.device)) continue;
      const device = item.device;
      const deviceNo = typeof device.deviceNo === 'string' ? device.deviceNo.trim() : '';
      const deviceType = typeof device.deviceType === 'string' ? device.deviceType.trim() : (request.deviceType ?? '');
      if (!deviceNo) continue;
      const parsed = parseMqttLatestPayload(deviceType, deviceNo, item.payloadJson, device.lastSuccessAt);
      records.set(deviceNo, {
        fields: parsed.fields,
        receivedAt: now,
        sourceTimestamp: parsed.sourceTimestamp,
        status: 'online',
        message: '已同步中台最新数据',
      });
    }
    const missing = Array.isArray(data.missingDeviceNos) ? data.missingDeviceNos : [];
    for (const missingNo of missing) {
      if (typeof missingNo === 'string' && missingNo.trim() && !records.has(missingNo.trim())) {
        records.set(missingNo.trim(), {
          fields: {},
          receivedAt: now,
          sourceTimestamp: null,
          status: 'missing',
          message: '中台暂无该设备最新值',
        });
      }
    }
    return records;
  }

  // data-source-batch
  if (typeof data.statusCode !== 'number' || data.statusCode < 200 || data.statusCode >= 300) {
    throw new Error(`中台托管数据源返回 HTTP ${typeof data.statusCode === 'number' ? data.statusCode : '未知'}。`);
  }
  const parsedBody = parseBoundedJson(data.responseBody, '托管数据源批量响应');
  const extractList = (container: unknown): unknown[] | null => {
    if (Array.isArray(container)) return container;
    if (!isRecord(container)) return null;
    for (const key of ['items', 'records', 'rows', 'list', 'result']) {
      if (Array.isArray(container[key])) return container[key] as unknown[];
    }
    if (isRecord(container.data)) return extractList(container.data);
    return null;
  };
  const list = extractList(parsedBody);
  if (list) {
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      const ids = extractRecordIdentity(entry);
      const entryFields = isRecord(entry.fields) ? { ...entry, ...entry.fields } : entry;
      const record: CachedHttpDeviceRecord = {
        fields: entryFields,
        receivedAt: now,
        sourceTimestamp: null,
        status: 'online',
        message: '已同步中台数据源',
      };
      for (const id of ids) records.set(id, record);
    }
    return records;
  }

  // 兼容字典结构：{ byAssetCode: { 'AGV-01': {...} } } 或顶层 { 'AGV-01': {...} }
  if (isRecord(parsedBody)) {
    const mapRoot = isRecord(parsedBody.byAssetCode)
      ? parsedBody.byAssetCode
      : isRecord(parsedBody.byDeviceNo)
        ? parsedBody.byDeviceNo
        : isRecord(parsedBody.data)
          ? parsedBody.data
          : parsedBody;
    for (const [key, value] of Object.entries(mapRoot)) {
      if (!key.trim() || !isRecord(value)) continue;
      records.set(key.trim(), {
        fields: value,
        receivedAt: now,
        sourceTimestamp: null,
        status: 'online',
        message: '已同步中台数据源',
      });
    }
  }
  return records;
}

function parseSingleHttpResponse(
  raw: unknown,
  request: EffectDataRequest,
  now: number,
): CachedHttpDeviceRecord {
  const envelope = isRecord(raw) ? raw : null;
  if (!envelope || envelope.success !== true) {
    const code = typeof envelope?.code === 'string' ? envelope.code : 'DEVICE_BOARD_FETCH_FAILED';
    if (code === 'DATA_FLOW_MQTT_DATA_NOT_FOUND') {
      return { fields: {}, receivedAt: now, sourceTimestamp: null, status: 'missing', message: '中台暂无该设备最新值' };
    }
    throw new Error(`${code}：单设备取数失败`);
  }
  const body = isRecord(envelope.data) ? envelope.data : null;
  if (!body) throw new Error('单设备取数响应缺少 data。');
  if (request.mode === 'data-source') {
    if (typeof body.statusCode !== 'number' || body.statusCode < 200 || body.statusCode >= 300) {
      throw new Error(`托管数据源返回 HTTP ${typeof body.statusCode === 'number' ? body.statusCode : '未知'}。`);
    }
    const parsed = parseBoundedJson(body.responseBody, '托管数据源响应');
    const fields = isRecord(parsed)
      ? (isRecord(parsed.data) ? { ...parsed, ...parsed.data } : parsed)
      : {};
    return { fields, receivedAt: now, sourceTimestamp: null, status: 'online', message: '已同步中台数据源' };
  }
  const device = isRecord(body.device) ? body.device : null;
  const parsed = parseMqttLatestPayload(
    request.deviceType ?? '',
    request.assetCode ?? '',
    body.payloadJson,
    device?.lastSuccessAt,
  );
  return {
    fields: parsed.fields,
    receivedAt: now,
    sourceTimestamp: parsed.sourceTimestamp,
    status: 'online',
    message: '已同步中台最新数据',
  };
}

/**
 * 设备跟随立标数据同步调度器：
 * - 按设备类型规则聚合在线且可见的设备编号，单次批量请求中台；
 * - 兼容单设备错峰队列与实时 MQTT 内存数据融合；
 * - 生成渲染指纹 fingerprint，数据未变时渲染层零重绘。
 */
export class DeviceBoardDataRuntime {
  private readonly options: DeviceBoardDataRuntimeOptions;
  private readonly rules = new Map<string, RuleState>();
  private readonly singleQueue: SingleQueueItem[] = [];
  private singleRunning = 0;
  private disposed = false;

  constructor(options: DeviceBoardDataRuntimeOptions = {}) {
    this.options = options;
  }

  private now(): number {
    return (this.options.clock ?? Date.now)();
  }

  syncRule(
    ruleId: string,
    config: DeviceFloatingBoardComponent,
    targets: readonly DeviceBoardTargetInput[],
  ): void {
    if (this.disposed) return;
    const signature = JSON.stringify([
      getEffectDataTransportRevision(),
      config.enabled,
      config.deviceType,
      config.dataMode,
      config.dataSourceId,
      config.namespace,
      config.pollIntervalMs,
      config.timeoutMs,
      config.idParamKind,
      config.batchMode,
      config.batchParamName,
    ]);
    let state = this.rules.get(ruleId);
    if (!state) {
      state = {
        ruleId,
        config,
        signature,
        targets: [...targets],
        cache: new Map(),
        nextBatchAt: 0,
        batchInFlight: false,
        batchController: null,
        lastError: '',
        singleItems: new Map(),
      };
      this.rules.set(ruleId, state);
      return;
    }
    state.config = config;
    state.targets = [...targets];
    if (state.signature !== signature) {
      state.signature = signature;
      state.batchController?.abort();
      state.batchController = null;
      state.batchInFlight = false;
      state.nextBatchAt = 0;
      state.lastError = '';
      state.cache.clear();
      this.clearRuleSingleItems(state);
    } else {
      // 清理已下线设备的单设备队列项与过期缓存，避免动态 AGV 反复上下线累积内存
      const activeKeys = new Set<string>();
      for (const target of targets) {
        for (const key of resolveLookupKeys(target)) activeKeys.add(key);
      }
      for (const key of [...state.cache.keys()]) {
        if (!activeKeys.has(key)) state.cache.delete(key);
      }
      for (const [key, item] of [...state.singleItems.entries()]) {
        if (!activeKeys.has(key)) {
          item.controller?.abort();
          item.queued = false;
          state.singleItems.delete(key);
        }
      }
    }
  }

  disposeRule(ruleId: string): void {
    const state = this.rules.get(ruleId);
    if (!state) return;
    state.batchController?.abort();
    state.batchController = null;
    state.batchInFlight = false;
    this.clearRuleSingleItems(state);
    state.cache.clear();
    this.rules.delete(ruleId);
  }

  disposeMissingRules(activeRuleIds: ReadonlySet<string>): void {
    for (const ruleId of [...this.rules.keys()]) {
      if (!activeRuleIds.has(ruleId)) this.disposeRule(ruleId);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const ruleId of [...this.rules.keys()]) this.disposeRule(ruleId);
    this.singleQueue.length = 0;
  }

  /** 推进定时同步；仅对活跃规则且存在有效目标时触发网络请求，防重入不雪崩。 */
  tick(active: boolean, now = this.now()): void {
    if (this.disposed || !active) return;
    for (const state of this.rules.values()) {
      if (!state.config.enabled || state.targets.length === 0) continue;
      const httpMode = resolveHttpMode(state.config);
      if (httpMode === 'none') continue;
      if (state.config.batchMode === 'batch') {
        this.tickBatchRule(state, httpMode, now);
      } else {
        this.tickSingleRule(state, httpMode, now);
      }
    }
  }

  /** 读取单台设备融合后的展示模型与内容指纹。 */
  readDevice(
    ruleId: string,
    target: Pick<DeviceBoardTargetInput, 'assetCode' | 'deviceNo' | 'deviceType' | 'sourceId'>,
    now = this.now(),
  ): DeviceBoardResolvedData {
    const state = this.rules.get(ruleId);
    if (!state) {
      const fallbackTitle = target.assetCode || target.deviceNo || '--';
      return {
        status: 'waiting',
        title: fallbackTitle,
        fields: {},
        rows: [],
        updatedAt: null,
        message: '规则未就绪',
        fingerprint: `waiting:${fallbackTitle}`,
      };
    }

    const config = state.config;
    const effectiveDeviceNo = resolveEffectiveDeviceNo(target);
    const baseMeta: Record<string, unknown> = {
      assetCode: target.assetCode,
      deviceNo: effectiveDeviceNo,
      deviceType: target.deviceType,
    };

    const readsMqtt = config.dataMode === 'mqtt' || config.dataMode === 'hybrid';
    const mqttSnapshot = readsMqtt
      ? (this.options.telemetryStore ?? deviceTelemetryStore).getSnapshot(
          target.assetCode,
          target.deviceType,
          config.sourceId || target.sourceId || undefined,
        )
      : null;

    let httpRecord: CachedHttpDeviceRecord | undefined;
    for (const key of resolveLookupKeys(target)) {
      const found = state.cache.get(key);
      if (found) {
        httpRecord = found;
        break;
      }
    }

    const mqttReceivedAt = mqttSnapshot?.receivedAt ?? null;
    const httpReceivedAt = httpRecord && httpRecord.status === 'online' ? httpRecord.receivedAt : null;
    const mqttFields = mqttSnapshot?.fields ?? {};
    const httpFields = httpRecord?.status === 'online' ? httpRecord.fields : {};

    // 新鲜数据优先覆盖旧数据，同时保留两源互补字段
    const mergedFields: Record<string, unknown> = (mqttReceivedAt ?? -1) >= (httpReceivedAt ?? -1)
      ? { ...baseMeta, ...httpFields, ...mqttFields }
      : { ...baseMeta, ...mqttFields, ...httpFields };

    const updatedAt = mqttReceivedAt !== null && httpReceivedAt !== null
      ? Math.max(mqttReceivedAt, httpReceivedAt)
      : mqttReceivedAt ?? httpReceivedAt;

    let status: DeviceBoardResolvedData['status'];
    let message: string;
    if (updatedAt !== null) {
      const isStale = now - updatedAt > config.staleAfterMs;
      status = isStale ? 'stale' : 'online';
      message = isStale ? '数据已过期' : '数据已同步';
    } else if (httpRecord?.status === 'error' || state.lastError) {
      status = 'error';
      message = httpRecord?.message || state.lastError;
    } else if (httpRecord?.status === 'missing') {
      status = 'waiting';
      message = httpRecord.message;
    } else if (config.dataMode !== 'mqtt' && resolveHttpMode(config) === 'none') {
      status = 'static';
      message = '未配置中台数据源';
    } else {
      status = 'waiting';
      message = '等待数据同步';
    }

    const rawTitle = config.titleField
      ? readDeviceFloatingBoardField(mergedFields, config.titleField)
      : undefined;
    const title = formatScalarValue(rawTitle) !== '--'
      ? formatScalarValue(rawTitle)
      : (target.assetCode || effectiveDeviceNo || '--');

    const rows: DeviceBoardResolvedRow[] = config.rows.map((row) => {
      const rawValue = row.field ? readDeviceFloatingBoardField(mergedFields, row.field) : undefined;
      const valueText = formatScalarValue(rawValue);
      return {
        id: row.id,
        label: row.label,
        valueText,
        rawValue,
        unit: row.unit,
        format: row.format,
      };
    });

    const fingerprint = [
      status,
      title,
      config.backgroundColor,
      config.appearanceColor,
      ...rows.map((row) => `${row.id}:${row.label}=${row.valueText}${row.unit}:${row.format}`),
    ].join('|');

    return { status, title, fields: mergedFields, rows, updatedAt, message, fingerprint };
  }

  private tickBatchRule(
    state: RuleState,
    httpMode: 'data-source' | 'mqtt-latest',
    now: number,
  ): void {
    if (state.batchInFlight || now < state.nextBatchAt) return;
    const prioritized = [...state.targets]
      .filter((target) => Boolean(target.assetCode.trim() || target.deviceNo?.trim()))
      .sort((a, b) => {
        if (a.inFrustum !== b.inFrustum) return a.inFrustum ? -1 : 1;
        return a.distanceMeters - b.distanceMeters;
      });
    // 若全部在视野外，则仅当超出降频周期才刷新，避免后台无效请求
    const hasVisible = prioritized.some((item) => item.inFrustum);
    if (!hasVisible && state.nextBatchAt > 0 && now < state.nextBatchAt) return;
    const batchTargets = (hasVisible ? prioritized.filter((item) => item.inFrustum) : prioritized)
      .slice(0, EFFECT_DATA_MAX_BATCH_ITEMS);
    if (!batchTargets.length) return;

    const assetCodes = [...new Set(batchTargets.map((item) => item.assetCode.trim()).filter(Boolean))];
    const deviceNos = [...new Set(batchTargets.map((item) => resolveEffectiveDeviceNo(item)).filter(Boolean))];
    const effectiveDeviceType = (
      state.config.deviceType
      || batchTargets.find((item) => item.deviceType.trim())?.deviceType
      || ''
    ).trim();
    const requestId = `board_batch_${Date.now()}_${++boardRequestSeq}`;
    const request: EffectDataRequest = httpMode === 'mqtt-latest'
      ? {
          requestId,
          mode: 'mqtt-latest-batch',
          namespace: state.config.namespace,
          deviceType: effectiveDeviceType,
          deviceNos,
          timeoutMs: state.config.timeoutMs,
        }
      : {
          requestId,
          mode: 'data-source-batch',
          dataSourceId: state.config.dataSourceId,
          ...(effectiveDeviceType ? { deviceType: effectiveDeviceType } : {}),
          idParamKind: state.config.idParamKind,
          batchParamName: state.config.batchParamName,
          ...(assetCodes.length ? { assetCodes } : {}),
          ...(deviceNos.length ? { deviceNos } : {}),
          compactFlowResponse: true,
          timeoutMs: state.config.timeoutMs,
        };

    const controller = new AbortController();
    state.batchInFlight = true;
    state.batchController = controller;
    const timeout = setTimeout(
      () => controller.abort(new Error('设备跟随立标批量取数超时。')),
      request.timeoutMs,
    );
    const pollDelay = hasVisible
      ? state.config.pollIntervalMs
      : Math.min(OFF_SCREEN_MAX_POLL_MS, state.config.pollIntervalMs * OFF_SCREEN_POLL_MULTIPLIER);

    void (async () => {
      try {
        const aborted = new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () => reject(controller.signal.reason ?? new Error('请求已取消。')),
            { once: true },
          );
        });
        const raw = await Promise.race([
          executeEffectDataTransport(request, controller.signal, this.options.transport),
          aborted,
        ]);
        if (controller.signal.aborted || this.disposed || this.rules.get(state.ruleId) !== state) return;
        const parsed = parseDeviceBoardBatchResponse(raw, request, this.now());
        for (const [key, record] of parsed) {
          state.cache.set(key, record);
        }
        state.lastError = '';
      } catch (error) {
        if (this.disposed || this.rules.get(state.ruleId) !== state) return;
        if (!controller.signal.aborted || String(error).includes('超时')) {
          state.lastError = error instanceof Error ? error.message.slice(0, 300) : '批量同步失败';
        }
      } finally {
        clearTimeout(timeout);
        if (state.batchController === controller) {
          state.batchController = null;
          state.batchInFlight = false;
          state.nextBatchAt = this.now() + pollDelay;
        }
      }
    })();
  }

  private tickSingleRule(
    state: RuleState,
    httpMode: 'data-source' | 'mqtt-latest',
    now: number,
  ): void {
    const prioritized = [...state.targets]
      .filter((target) => Boolean(target.assetCode.trim() || target.deviceNo?.trim()))
      .sort((a, b) => {
        if (a.inFrustum !== b.inFrustum) return a.inFrustum ? -1 : 1;
        return a.distanceMeters - b.distanceMeters;
      });
    for (const target of prioritized) {
      const key = resolveEffectiveDeviceNo(target);
      if (!key) continue;
      let item = state.singleItems.get(key);
      const request: EffectDataRequest = httpMode === 'mqtt-latest'
        ? {
            requestId: 'pending',
            mode: 'mqtt-latest',
            namespace: state.config.namespace,
            deviceType: target.deviceType || state.config.deviceType,
            assetCode: key,
            timeoutMs: state.config.timeoutMs,
          }
        : {
            requestId: 'pending',
            mode: 'data-source',
            dataSourceId: state.config.dataSourceId,
            assetCode: target.assetCode.trim(),
            deviceNo: key,
            deviceType: target.deviceType || state.config.deviceType,
            idParamKind: state.config.idParamKind,
            compactFlowResponse: true,
            timeoutMs: state.config.timeoutMs,
          };
      if (!item) {
        item = {
          ruleId: state.ruleId,
          key,
          target,
          request,
          nextAt: 0,
          inFlight: false,
          queued: false,
          controller: null,
        };
        state.singleItems.set(key, item);
      } else {
        item.target = target;
        item.request = request;
      }
      if (!item.inFlight && !item.queued && now >= item.nextAt) {
        item.queued = true;
        this.singleQueue.push(item);
      }
    }
    this.pumpSingleQueue();
  }

  private pumpSingleQueue(): void {
    const limit = Math.max(1, Math.min(8, this.options.maxSingleConcurrent ?? DEFAULT_MAX_SINGLE_CONCURRENT));
    while (!this.disposed && this.singleRunning < limit && this.singleQueue.length > 0) {
      // 始终优先出队视野内且离相机更近的设备
      this.singleQueue.sort((a, b) => {
        if (a.target.inFrustum !== b.target.inFrustum) return a.target.inFrustum ? -1 : 1;
        return a.target.distanceMeters - b.target.distanceMeters;
      });
      const item = this.singleQueue.shift()!;
      item.queued = false;
      const state = this.rules.get(item.ruleId);
      if (!state || state.singleItems.get(item.key) !== item) continue;
      this.singleRunning += 1;
      void this.executeSingleItem(state, item).finally(() => {
        this.singleRunning -= 1;
        this.pumpSingleQueue();
      });
    }
  }

  private async executeSingleItem(state: RuleState, item: SingleQueueItem): Promise<void> {
    const controller = new AbortController();
    item.inFlight = true;
    item.controller = controller;
    const request: EffectDataRequest = {
      ...item.request,
      requestId: `board_single_${Date.now()}_${++boardRequestSeq}`,
    };
    const timeout = setTimeout(
      () => controller.abort(new Error('设备跟随立标取数超时。')),
      request.timeoutMs,
    );
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(controller.signal.reason ?? new Error('请求已取消。')),
          { once: true },
        );
      });
      const raw = await Promise.race([
        executeEffectDataTransport(request, controller.signal, this.options.transport),
        aborted,
      ]);
      if (controller.signal.aborted || this.disposed || this.rules.get(state.ruleId) !== state) return;
      const parsed = parseSingleHttpResponse(raw, request, this.now());
      for (const lookupKey of resolveLookupKeys(item.target)) {
        state.cache.set(lookupKey, parsed);
      }
    } catch (error) {
      if (this.disposed || this.rules.get(state.ruleId) !== state) return;
      if (!controller.signal.aborted || String(error).includes('超时')) {
        const message = error instanceof Error ? error.message.slice(0, 300) : '取数失败';
        for (const lookupKey of resolveLookupKeys(item.target)) {
          const existing = state.cache.get(lookupKey);
          state.cache.set(lookupKey, {
            fields: existing?.fields ?? {},
            receivedAt: existing?.receivedAt ?? this.now(),
            sourceTimestamp: existing?.sourceTimestamp ?? null,
            status: existing?.status === 'online' ? 'online' : 'error',
            message,
          });
        }
      }
    } finally {
      clearTimeout(timeout);
      item.inFlight = false;
      item.controller = null;
      const interval = item.target.inFrustum
        ? state.config.pollIntervalMs
        : Math.min(OFF_SCREEN_MAX_POLL_MS, state.config.pollIntervalMs * OFF_SCREEN_POLL_MULTIPLIER);
      item.nextAt = this.now() + interval;
    }
  }

  private clearRuleSingleItems(state: RuleState): void {
    for (const item of state.singleItems.values()) {
      item.controller?.abort();
      item.queued = false;
    }
    state.singleItems.clear();
    for (let i = this.singleQueue.length - 1; i >= 0; i -= 1) {
      if (this.singleQueue[i].ruleId === state.ruleId) {
        this.singleQueue.splice(i, 1);
      }
    }
  }
}
