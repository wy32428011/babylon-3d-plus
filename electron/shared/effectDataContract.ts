import { containsAsciiControlCharactersOr } from './asciiControlCharacters.ts';
/** 特效与设备跟随立标仅可读取已登记数据源或最新遥测，场景不能提供 URL、请求头或凭据。 */
export type EffectDataIdParamKind = 'both' | 'assetCode' | 'deviceNo';

export type EffectDataRequest = {
  requestId: string;
  mode: 'data-source' | 'mqtt-latest' | 'data-source-batch' | 'mqtt-latest-batch';
  assetCode?: string;
  deviceNo?: string;
  assetCodes?: string[];
  deviceNos?: string[];
  dataSourceId?: string;
  namespace?: string;
  deviceType?: string;
  idParamKind?: EffectDataIdParamKind;
  batchParamName?: string;
  compactFlowResponse?: boolean;
  timeoutMs: number;
};

export const EFFECT_DATA_MAX_BATCH_ITEMS = 100;
const BATCH_PARAM_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

function text(value: unknown, max: number, label: string, required = true): string {
  if (typeof value !== 'string' || value.length > max || containsAsciiControlCharactersOr(value, "\u007f") || (required && !value.trim())) {
    throw new Error(`${label}必须是${required ? '非空' : ''}字符串，最多 ${max} 个字符。`);
  }
  return value.trim();
}

function textList(value: unknown, maxItems: number, maxLength: number, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxItems) {
    throw new Error(`${label}必须包含 1～${maxItems} 项。`);
  }
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of value) {
    const normalized = text(entry, maxLength, label, true);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      items.push(normalized);
    }
  }
  if (!items.length || items.length > maxItems) {
    throw new Error(`${label}必须包含 1～${maxItems} 项。`);
  }
  return items;
}

export function validateEffectDataRequest(value: unknown): EffectDataRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('特效取数请求无效。');
  const object = value as Record<string, unknown>;
  const allowed = [
    'requestId', 'mode', 'assetCode', 'deviceNo', 'assetCodes', 'deviceNos',
    'dataSourceId', 'namespace', 'deviceType', 'idParamKind', 'batchParamName',
    'compactFlowResponse', 'timeoutMs',
  ];
  if (Object.keys(object).some(key => !allowed.includes(key))) throw new Error('特效取数请求包含未允许的字段。');
  const requestId = text(object.requestId, 128, '请求标识');
  if (!/^[A-Za-z0-9_-]+$/.test(requestId)) throw new Error('请求标识格式无效。');
  if (
    object.mode !== 'data-source'
    && object.mode !== 'mqtt-latest'
    && object.mode !== 'data-source-batch'
    && object.mode !== 'mqtt-latest-batch'
  ) {
    throw new Error('特效数据源类型无效。');
  }
  const timeoutMs = object.timeoutMs;
  if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new Error('特效取数超时必须为 100～30000 毫秒。');
  if (object.compactFlowResponse !== undefined && typeof object.compactFlowResponse !== 'boolean') {
    throw new Error('轻量响应开关必须为布尔值。');
  }
  let idParamKind: EffectDataIdParamKind | undefined;
  if (object.idParamKind !== undefined) {
    if (object.idParamKind !== 'both' && object.idParamKind !== 'assetCode' && object.idParamKind !== 'deviceNo') {
      throw new Error('设备编号传参方式无效。');
    }
    idParamKind = object.idParamKind;
  }

  if (object.mode === 'data-source') {
    const assetCode = text(object.assetCode, 128, '资产编号', false);
    const dataSourceId = text(object.dataSourceId, 64, '数据源 ID');
    if (!/^[1-9]\d{0,63}$/.test(dataSourceId)) throw new Error('数据源 ID 必须为正整数字符串。');
    const deviceNo = object.deviceNo === undefined ? undefined : text(object.deviceNo, 128, '设备编号', false);
    const deviceType = object.deviceType === undefined ? undefined : text(object.deviceType, 64, '设备类型', false);
    return {
      requestId,
      mode: object.mode,
      assetCode,
      dataSourceId,
      timeoutMs,
      ...(deviceNo !== undefined ? { deviceNo } : {}),
      ...(deviceType !== undefined ? { deviceType } : {}),
      ...(idParamKind !== undefined ? { idParamKind } : {}),
      ...(object.compactFlowResponse !== undefined ? { compactFlowResponse: object.compactFlowResponse } : {}),
    };
  }

  if (object.mode === 'mqtt-latest') {
    const assetCode = text(object.assetCode, 128, '资产编号', true);
    return {
      requestId,
      mode: object.mode,
      assetCode,
      timeoutMs,
      namespace: text(object.namespace, 64, '存储空间'),
      deviceType: text(object.deviceType, 64, '设备类型'),
    };
  }

  if (object.mode === 'mqtt-latest-batch') {
    return {
      requestId,
      mode: object.mode,
      timeoutMs,
      namespace: text(object.namespace, 64, '存储空间'),
      deviceType: text(object.deviceType, 128, '设备类型'),
      deviceNos: textList(object.deviceNos, EFFECT_DATA_MAX_BATCH_ITEMS, 128, '设备编号列表'),
    };
  }

  // data-source-batch
  const dataSourceId = text(object.dataSourceId, 64, '数据源 ID');
  if (!/^[1-9]\d{0,63}$/.test(dataSourceId)) throw new Error('数据源 ID 必须为正整数字符串。');
  const assetCodes = object.assetCodes === undefined
    ? undefined
    : textList(object.assetCodes, EFFECT_DATA_MAX_BATCH_ITEMS, 128, '资产编号列表');
  const deviceNos = object.deviceNos === undefined
    ? undefined
    : textList(object.deviceNos, EFFECT_DATA_MAX_BATCH_ITEMS, 128, '设备编号列表');
  if (!assetCodes && !deviceNos) {
    throw new Error('批量托管数据源请求必须至少提供资产编号列表或设备编号列表。');
  }
  const batchParamName = object.batchParamName === undefined
    ? undefined
    : text(object.batchParamName, 64, '批量参数名');
  if (batchParamName && !BATCH_PARAM_NAME_PATTERN.test(batchParamName)) {
    throw new Error('批量参数名格式无效。');
  }
  const deviceType = object.deviceType === undefined ? undefined : text(object.deviceType, 64, '设备类型', false);
  return {
    requestId,
    mode: object.mode,
    dataSourceId,
    timeoutMs,
    ...(assetCodes ? { assetCodes } : {}),
    ...(deviceNos ? { deviceNos } : {}),
    ...(deviceType !== undefined ? { deviceType } : {}),
    ...(idParamKind !== undefined ? { idParamKind } : {}),
    ...(batchParamName !== undefined ? { batchParamName } : {}),
    ...(object.compactFlowResponse !== undefined ? { compactFlowResponse: object.compactFlowResponse } : {}),
  };
}

export function effectDataEndpoint(request: EffectDataRequest): { path: string; body: unknown } {
  const validated = validateEffectDataRequest(request);
  if (validated.mode === 'data-source') {
    const runParams: Record<string, unknown> = {};
    const effectiveDeviceNo = validated.deviceNo || validated.assetCode || '';
    if (validated.idParamKind === 'deviceNo') {
      runParams.deviceNo = effectiveDeviceNo;
    } else if (validated.idParamKind === 'both') {
      runParams.assetCode = validated.assetCode ?? '';
      runParams.deviceNo = effectiveDeviceNo;
    } else {
      runParams.assetCode = validated.assetCode ?? '';
      if (validated.deviceNo) runParams.deviceNo = validated.deviceNo;
    }
    if (validated.deviceType) runParams.deviceType = validated.deviceType;
    return {
      path: 'api/v1/data-sources/fetch',
      body: {
        id: validated.dataSourceId,
        runParams,
        ...(validated.compactFlowResponse ? { compactFlowResponse: true } : {}),
      },
    };
  }
  if (validated.mode === 'mqtt-latest') {
    return {
      path: 'api/v1/dataflow/mqtt-storage/detail',
      body: { namespace: validated.namespace, deviceType: validated.deviceType, deviceNo: validated.assetCode },
    };
  }
  if (validated.mode === 'mqtt-latest-batch') {
    return {
      path: 'api/v1/dataflow/mqtt-storage/batch-detail',
      body: { namespace: validated.namespace, deviceType: validated.deviceType, deviceNos: validated.deviceNos },
    };
  }
  const runParams: Record<string, unknown> = {};
  const primaryList = validated.idParamKind === 'deviceNo'
    ? (validated.deviceNos ?? validated.assetCodes ?? [])
    : (validated.assetCodes ?? validated.deviceNos ?? []);
  const paramName = validated.batchParamName || (validated.idParamKind === 'deviceNo' ? 'deviceNos' : 'assetCodes');
  runParams[paramName] = primaryList;
  if (validated.idParamKind === 'both' || !validated.idParamKind) {
    if (validated.assetCodes) runParams.assetCodes = validated.assetCodes;
    if (validated.deviceNos) runParams.deviceNos = validated.deviceNos;
  } else if (validated.idParamKind === 'assetCode' && validated.assetCodes) {
    runParams.assetCodes = validated.assetCodes;
  } else if (validated.idParamKind === 'deviceNo' && validated.deviceNos) {
    runParams.deviceNos = validated.deviceNos;
  }
  if (validated.deviceType) runParams.deviceType = validated.deviceType;
  return {
    path: 'api/v1/data-sources/fetch',
    body: {
      id: validated.dataSourceId,
      runParams,
      ...(validated.compactFlowResponse ? { compactFlowResponse: true } : {}),
    },
  };
}
