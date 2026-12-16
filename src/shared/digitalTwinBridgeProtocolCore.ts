/**
 * 跨仓数字孪生桥接协议单一事实源权威内核（零外部依赖）。
 *
 * 覆盖主视口（v1 + RegionView 扩展）与爆炸图详情（v1 场景包 + v2 平台固定版本）
 * 的全部协议常量、类型定义、有界 JSON 守卫、零件/路径/受控文件 URL 校验及消息解码器。
 * `babylon-3d-plus/src/shared/digitalTwinBridgeProtocolCore.ts` 与
 * `central-data-platform/frontend/src/shared/digitalTwinBridgeProtocolCore.ts`
 * 保持逐字节一致（统一 `\n` 换行后由跨仓 SHA-256 门禁校验）。
 */

export const DIGITAL_TWIN_BRIDGE_CHANNEL = 'zending.digital-twin.bridge' as const;
export const DIGITAL_TWIN_BRIDGE_VERSION = 1 as const;
export const DIGITAL_TWIN_HARDWARE_GPU_CAPABILITY = 'hardwareGpu' as const;
export const DIGITAL_TWIN_FOCUS_ASSET_CAPABILITY = 'focusAsset' as const;
export const DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY = 'clearSelection' as const;
export const DIGITAL_TWIN_GLOBAL_OVERVIEW_CAPABILITY = 'globalOverview' as const;
export const DIGITAL_TWIN_START_AUTO_PATROL_CAPABILITY = 'startAutoPatrol' as const;
export const DIGITAL_TWIN_START_MANUAL_ROAM_CAPABILITY = 'startManualRoam' as const;
export const DIGITAL_TWIN_INITIAL_LOAD_PHASES = ['loading', 'complete'] as const;
export const DIGITAL_TWIN_RUNTIME_ACTIONS = [
  DIGITAL_TWIN_GLOBAL_OVERVIEW_CAPABILITY,
  DIGITAL_TWIN_START_AUTO_PATROL_CAPABILITY,
  DIGITAL_TWIN_START_MANUAL_ROAM_CAPABILITY,
] as const;
export const DIGITAL_TWIN_VIEWER_ERROR_CODES = [
  'INVALID_ASSET_CODE', 'ASSET_NOT_FOUND', 'ASSET_CODE_AMBIGUOUS', 'ASSET_NOT_VISIBLE',
  'ASSET_GEOMETRY_NOT_READY', 'COMMAND_CANCELLED', 'UNSUPPORTED_COMMAND', 'INTERNAL_ERROR',
] as const;

/** 编辑器运行预览发送事件时使用的固定会话标识；编辑器无握手流程，仅供宿主页面识别来源。 */
export const DIGITAL_TWIN_EDITOR_PREVIEW_SESSION_ID = 'editor-preview' as const;

export const MAX_IDENTIFIER_LENGTH = 256;
export const MAX_PROJECT_ID_LENGTH = 64;
export const MAX_SCREEN_ID_LENGTH = 128;
export const MAX_ASSET_CODE_LENGTH = 128;
export const MAX_ENTITY_ID_LENGTH = 256;
export const MAX_ERROR_MESSAGE_LENGTH = 1024;

/** 巡检扩展在原 v1 ready 之后单独探测，绝不添加到 viewer.ready.capabilities。 */
export const DIGITAL_TWIN_INSPECTION_CAPABILITIES = [
  'openInspection', 'focusCause', 'openAssetInspection', 'inspectionLoad', 'selectPart',
  'selectionCause', 'cancelSelect', 'setProgress', 'reset', 'deviceContext', 'modelVersionLoad',
] as const;

/** 高模元数据支持的长度单位到米的换算倍率（与后端 ModelMetadataSupport 一致）。 */
export const MODEL_INSPECTION_LENGTH_UNIT_SCALES: Readonly<Record<string, number>> = {
  meter: 1, m: 1, centimeter: 0.01, cm: 0.01, millimeter: 0.001, mm: 0.001,
};

export type DigitalTwinViewerErrorCode = (typeof DIGITAL_TWIN_VIEWER_ERROR_CODES)[number];
export type DigitalTwinRuntimeAction = (typeof DIGITAL_TWIN_RUNTIME_ACTIONS)[number];
export type DigitalTwinInitialLoadPhase = (typeof DIGITAL_TWIN_INITIAL_LOAD_PHASES)[number];
export type DigitalTwinCapability =
  | typeof DIGITAL_TWIN_HARDWARE_GPU_CAPABILITY
  | typeof DIGITAL_TWIN_FOCUS_ASSET_CAPABILITY
  | typeof DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY
  | DigitalTwinRuntimeAction;

export type DigitalTwinRegionViewItem = { id: string; name: string };
export type DigitalTwinRegionViewError =
  | 'REGION_VIEW_NOT_FOUND' | 'COMMAND_CANCELLED' | 'INTERNAL_ERROR' | 'UNSUPPORTED_COMMAND';

type BridgeEnvelope = {
  channel: typeof DIGITAL_TWIN_BRIDGE_CHANNEL;
  version: typeof DIGITAL_TWIN_BRIDGE_VERSION;
  sessionId: string;
};
type RequestEnvelope = BridgeEnvelope & { requestId: string };

export type DigitalTwinRegionViewMessage = RequestEnvelope & (
  | { type: 'host.regionViews' }
  | { type: 'viewer.regionViews'; payload: { views: DigitalTwinRegionViewItem[] } }
  | { type: 'command.regionView'; payload: { viewId: string; animate: boolean } }
  | { type: 'command.cancelRegionView' }
  | { type: 'viewer.regionViewCleared' }
  | { type: 'viewer.regionViewResult'; ok: true; payload: { viewId: string } }
  | { type: 'viewer.regionViewResult'; ok: false; error: { code: DigitalTwinRegionViewError; message: string } }
);
export type DigitalTwinRegionViewsState =
  | { phase: 'loading' }
  | { phase: 'unsupported'; message: string }
  | { phase: 'ready'; views: DigitalTwinRegionViewItem[]; selectedViewId?: string; pendingViewId?: string; error?: string };

export type DigitalTwinScreenTarget = { projectId: string; screenId: string };
export type DigitalTwinHostHelloMessage = BridgeEnvelope & { type: 'host.hello' };
export type DigitalTwinBridgeReadyMessage = BridgeEnvelope & { type: 'bridge.ready' };
export type DigitalTwinViewerReadyMessage = BridgeEnvelope & {
  type: 'viewer.ready';
  payload: { projectId?: string; capabilities: DigitalTwinCapability[] };
};
export type DigitalTwinViewerInitialLoadStateMessage = BridgeEnvelope & {
  type: 'viewer.initialLoadState';
  payload: { phase: DigitalTwinInitialLoadPhase };
};
/** 主题内容由数据中台宿主加载，Viewer 只发送项目和大屏标识。 */
export type DigitalTwinShowScreenMessage = BridgeEnvelope & {
  type: 'viewer.showScreen';
  payload: DigitalTwinScreenTarget & { selectionToken?: string };
};
export type DigitalTwinViewerShowScreenMessage = DigitalTwinShowScreenMessage;
export type DigitalTwinNavigateSceneRequest = RequestEnvelope & {
  type: 'viewer.navigateScene';
  payload: { url: string };
};
export type DigitalTwinNavigateSceneResult = RequestEnvelope & {
  type: 'host.navigateSceneResult';
} & ({ ok: true } | { ok: false; error: { code: 'NAVIGATION_DENIED'; message: string } });
export type DigitalTwinClearSelectionCommand = RequestEnvelope & {
  type: 'command.clearSelection';
  payload: { selectionToken: string };
};
export type DigitalTwinFocusAssetCommand = RequestEnvelope & {
  type: 'command.focusAsset';
  payload: { assetCode: string };
};
export type DigitalTwinCancelFocusAssetCommand = RequestEnvelope & { type: 'command.cancelFocusAsset' };
export type DigitalTwinGlobalOverviewCommand = RequestEnvelope & { type: 'command.globalOverview' };
export type DigitalTwinStartAutoPatrolCommand = RequestEnvelope & { type: 'command.startAutoPatrol' };
export type DigitalTwinStartManualRoamCommand = RequestEnvelope & { type: 'command.startManualRoam' };
export type DigitalTwinRuntimeActionCommand =
  | DigitalTwinGlobalOverviewCommand
  | DigitalTwinStartAutoPatrolCommand
  | DigitalTwinStartManualRoamCommand;
export type DigitalTwinCommandSuccessPayload =
  | { action: typeof DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY; cleared: boolean }
  | { assetCode: string; entityIds: string[] }
  | { action: DigitalTwinRuntimeAction };
export type DigitalTwinCommandSuccessResult = RequestEnvelope & {
  type: 'command.result';
  ok: true;
  payload: DigitalTwinCommandSuccessPayload;
};
export type DigitalTwinCommandFailureResult = RequestEnvelope & {
  type: 'command.result';
  ok: false;
  error: { code: DigitalTwinViewerErrorCode; message: string };
};
export type DigitalTwinCommandResult = DigitalTwinCommandSuccessResult | DigitalTwinCommandFailureResult;
/** 点击单元时货格的库位坐标（排-列-层）。 */
export type DigitalTwinAssetClickedSlot = { row: number; column: number; layer: number };
export type DigitalTwinClickValue =
  | string | number | boolean | null | DigitalTwinClickValue[]
  | { [key: string]: DigitalTwinClickValue | undefined };
/** Viewer 内部点击命中 show-chart 效果时发送给宿主页面的点击事件。 */
export type DigitalTwinAssetClickedEvent = BridgeEnvelope & {
  type: 'event.assetClicked';
  payload: {
    assetCode?: string;
    entityId?: string;
    deviceType?: string;
    namespace?: string;
    deviceNo?: string;
    slot?: DigitalTwinAssetClickedSlot;
    chartId?: string;
    unit?: { kind: 'cargo' | 'spawned-device' | 'painting-line-stopper'; containerCode?: string; assetCode?: string };
    host?: { entityId: string; assetCode?: string; name?: string };
    [key: string]: DigitalTwinClickValue | undefined;
  };
};
export type DigitalTwinBridgeMessage =
  | DigitalTwinRegionViewMessage | DigitalTwinHostHelloMessage | DigitalTwinBridgeReadyMessage
  | DigitalTwinViewerReadyMessage | DigitalTwinViewerInitialLoadStateMessage
  | DigitalTwinShowScreenMessage | DigitalTwinNavigateSceneRequest | DigitalTwinNavigateSceneResult
  | DigitalTwinClearSelectionCommand | DigitalTwinFocusAssetCommand | DigitalTwinCancelFocusAssetCommand
  | DigitalTwinRuntimeActionCommand | DigitalTwinCommandResult | DigitalTwinAssetClickedEvent;

export type DigitalTwinInspectionCapability = (typeof DIGITAL_TWIN_INSPECTION_CAPABILITIES)[number];
export type DigitalTwinInspectionRole = 'scene' | 'detail';
export type DigitalTwinInspectionDevice = { namespace: string; deviceType: string; deviceNo: string };
export type DigitalTwinInspectionPart = {
  partKey: string;
  name: string;
  nodePath: string;
  parentPartKey?: string;
  axis?: { x: number; y: number; z: number };
  distanceMeters?: number;
  fixed: boolean;
};
export type DigitalTwinInspectionBinding = {
  schemaVersion: 1;
  device?: DigitalTwinInspectionDevice;
  model: {
    dataPlatformModel: { sourceKey: string; kind: 'model'; resourceId: string; modelPath: string };
    versionId: string; contentSha256: string; sourcePath: string; sourceUrl: string;
    metaPath: string; metaUrl: string; unitScaleToMeters: number;
  };
  configuration: { id: string; parameters: Record<string, unknown> };
  parts: DigitalTwinInspectionPart[];
};
export type DigitalTwinInspectionLoad = {
  loadId: string; assetCode: string; entityId: string;
  inspection: DigitalTwinInspectionBinding & { device: DigitalTwinInspectionDevice };
};
export type DigitalTwinInspectionIdentity = { loadId: string; assetCode: string };
/** 场景提供真实设备上下文；设备数据键可缺省，不能由 assetCode 推导。 */
export type DigitalTwinDeviceContext = {
  assetCode: string; entityId: string; deviceType?: string; namespace?: string; deviceNo?: string;
  parameterValues?: Record<string, unknown>; parametersUnavailable?: true;
};
/** 中台版本资源与场景包资源分开表达，不伪造本地路径或完整包摘要。 */
export type DigitalTwinModelVersionInspectionLoad = {
  loadId: string; assetCode: string; entityId: string;
  inspection: {
    schemaVersion: 2; source: 'model-version';
    device: { deviceType: string; namespace?: string; deviceNo?: string };
    model: {
      modelId: string; versionId: string; fileUrl: string;
      fileExtension: '.glb' | '.gltf'; unitScaleToMeters: number;
    };
    configuration?: DigitalTwinInspectionBinding['configuration'];
    parts: DigitalTwinInspectionPart[];
  };
};
export type DigitalTwinInspectionAnyLoad = DigitalTwinInspectionLoad | DigitalTwinModelVersionInspectionLoad;
export type DigitalTwinInspectionMessage = BridgeEnvelope & (
  | { type: 'host.inspectionHello'; requestId: string; payload: { role: DigitalTwinInspectionRole } }
  | { type: 'viewer.inspectionReady'; requestId: string; payload: { role: DigitalTwinInspectionRole; capabilities: DigitalTwinInspectionCapability[] } }
  | { type: 'event.openInspection'; payload: Omit<DigitalTwinInspectionLoad, 'loadId'> & { causeRequestId?: string } }
  | { type: 'command.openInspectionAsset'; requestId: string; payload: { assetCode: string; entityId: string } }
  | { type: 'viewer.openInspectionAssetFailed'; requestId: string; error: string }
  | { type: 'event.inspectionDeviceSelected'; payload: { assetCode: string; entityId: string; device: DigitalTwinInspectionDevice; causeRequestId?: string } }
  | { type: 'event.deviceContext'; payload: { context: DigitalTwinDeviceContext | null; causeRequestId?: string } }
  | { type: 'command.inspectionLoadModelVersion'; requestId: string; payload: DigitalTwinModelVersionInspectionLoad }
  | { type: 'command.inspectionLoad'; requestId: string; payload: DigitalTwinInspectionLoad }
  | { type: 'command.inspectionSelectPart'; requestId: string; payload: DigitalTwinInspectionIdentity & { partKey: string | null } }
  | { type: 'command.inspectionCancelSelect'; payload: DigitalTwinInspectionIdentity }
  | { type: 'command.inspectionSetProgress'; requestId: string; payload: DigitalTwinInspectionIdentity & { progress: number } }
  | { type: 'command.inspectionReset'; requestId: string; payload: DigitalTwinInspectionIdentity }
  | { type: 'event.inspectionPartSelected'; payload: DigitalTwinInspectionIdentity & { partKey: string | null; causeRequestId?: string } }
  | { type: 'event.inspectionClosed'; payload: DigitalTwinInspectionIdentity }
  | { type: 'viewer.inspectionResult'; requestId: string; payload: DigitalTwinInspectionIdentity; ok: boolean; error?: string }
);

export type JsonBudgetLimits = {
  maxNodes: number; maxCharacters: number; maxDepth: number;
  maxStringLength: number; maxArrayLength: number; maxObjectKeys: number; allowUndefined: boolean;
};

export const CLICK_JSON_LIMITS: Readonly<JsonBudgetLimits> = {
  maxNodes: 512, maxCharacters: 65_536, maxDepth: 8, maxStringLength: 16_384,
  maxArrayLength: 256, maxObjectKeys: 256, allowUndefined: true,
};
export const INSPECTION_JSON_LIMITS: Readonly<JsonBudgetLimits> = {
  maxNodes: 160_000, maxCharacters: 16 * 1_048_576, maxDepth: 12, maxStringLength: 16_384,
  maxArrayLength: 10_000, maxObjectKeys: Infinity, allowUndefined: false,
};

const MAX_SLOT_COORD = 100_000;
const REGION_VIEW_ERROR_SET = new Set<string>([
  'REGION_VIEW_NOT_FOUND', 'COMMAND_CANCELLED', 'INTERNAL_ERROR', 'UNSUPPORTED_COMMAND',
]);
const VIEWER_ERROR_SET = new Set<string>(DIGITAL_TWIN_VIEWER_ERROR_CODES);
const CAPABILITY_SET = new Set<string>([
  DIGITAL_TWIN_HARDWARE_GPU_CAPABILITY, DIGITAL_TWIN_FOCUS_ASSET_CAPABILITY,
  DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY, ...DIGITAL_TWIN_RUNTIME_ACTIONS,
]);
const RUNTIME_ACTION_SET = new Set<string>(DIGITAL_TWIN_RUNTIME_ACTIONS);
const INITIAL_LOAD_PHASE_SET = new Set<string>(DIGITAL_TWIN_INITIAL_LOAD_PHASES);
const INSPECTION_CAPABILITY_SET = new Set<string>(DIGITAL_TWIN_INSPECTION_CAPABILITIES);
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const ENV_BASE = ['channel', 'version', 'sessionId', 'type'] as const;
const ENV_PAYLOAD = [...ENV_BASE, 'payload'] as const;
const ENV_REQ = [...ENV_BASE, 'requestId'] as const;
const ENV_REQ_PAYLOAD = [...ENV_REQ, 'payload'] as const;
const ENV_REQ_ERROR = [...ENV_REQ, 'error'] as const;
const ENV_REQ_OK = [...ENV_REQ, 'ok'] as const;
const ENV_REQ_OK_PAYLOAD = [...ENV_REQ_OK, 'payload'] as const;
const ENV_REQ_OK_ERROR = [...ENV_REQ_OK, 'error'] as const;
const ENV_REQ_PAYLOAD_OK = [...ENV_REQ_PAYLOAD, 'ok'] as const;
const ENV_REQ_PAYLOAD_OK_ERROR = [...ENV_REQ_PAYLOAD_OK, 'error'] as const;

const CLICK_TEXT_KEYS = ['entityId', 'deviceType', 'namespace', 'deviceNo'] as const;
const DEVICE_CONTEXT_KEYS = [
  'assetCode', 'entityId', 'deviceType', 'namespace', 'deviceNo', 'parameterValues', 'parametersUnavailable',
] as const;
const DEVICE_KEYS = ['namespace', 'deviceType', 'deviceNo'] as const;
const IDENTITY_KEYS = ['loadId', 'assetCode'] as const;
const LOAD_PAYLOAD_KEYS = ['loadId', 'assetCode', 'entityId', 'inspection'] as const;
const MODEL_VERSION_KEYS = ['schemaVersion', 'source', 'device', 'model', 'configuration', 'parts'] as const;
const MODEL_VERSION_MODEL_KEYS = ['modelId', 'versionId', 'fileUrl', 'fileExtension', 'unitScaleToMeters'] as const;
const PART_KEYS = ['partKey', 'name', 'nodePath', 'parentPartKey', 'axis', 'distanceMeters', 'fixed'] as const;
const AXIS_KEYS = ['x', 'y', 'z'] as const;

const POSITIVE_INT_RE = /^[1-9]\d*$/;
const POSITIVE_LONG_RE = /^[1-9]\d{0,18}$/;
const SHA256_RE = /^[a-f\d]{64}$/i;
const HTTP_SCHEME_RE = /^https?:\/\//i;
const RELATIVE_FILE_URL_RE = /^\/api\/v1\/files\/[^/?#]+(?:\/[^/?#]+)*$/;
const ABSOLUTE_FILE_PATH_RE = /(?:^|\/)api\/v1\/files\/[^/]+(?:\/[^/]+)*$/;
const ENCODED_FORBIDDEN_RE = /%(?:2f|5c|2e|00)/i;
const PERCENT_ENCODED_RE = /%[0-9a-f]{2}/i;

export function isProtocolRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isBoundedString(value: unknown, maxLength: number, trim = true): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength && (!trim || value.trim().length > 0);
}

export function hasOnlyKeys(value: Record<string, unknown>, allowedKeys: readonly string[]): boolean {
  const keys = Object.keys(value);
  if (keys.length !== allowedKeys.length) return false;
  for (let i = 0; i < keys.length; i += 1) if (!allowedKeys.includes(keys[i])) return false;
  return true;
}

export function hasAllowedKeys(value: Record<string, unknown>, allowedKeys: readonly string[]): boolean {
  for (const key in value) if (Object.hasOwn(value, key) && !allowedKeys.includes(key)) return false;
  return true;
}

export function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isBaseEnvelope(value: Record<string, unknown>): boolean {
  return value.channel === DIGITAL_TWIN_BRIDGE_CHANNEL
    && value.version === DIGITAL_TWIN_BRIDGE_VERSION
    && isBoundedString(value.sessionId, MAX_IDENTIFIER_LENGTH);
}

export function isSignedLongIdString(value: unknown): value is string {
  return typeof value === 'string' && POSITIVE_LONG_RE.test(value)
    && (value.length < 19 || value <= '9223372036854775807');
}

export function isInspectionText(value: unknown, maxLength: number): value is string {
  return isBoundedString(value, maxLength) && value === value.trim() && !hasAsciiControlChar(value);
}

/** 规范化模型元数据长度单位到米的比例；不在受控集合内返回 null。 */
export function normalizeInspectionLengthUnitScale(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return Object.hasOwn(MODEL_INSPECTION_LENGTH_UNIT_SCALES, normalized)
    ? MODEL_INSPECTION_LENGTH_UNIT_SCALES[normalized] : null;
}

const isOptionalCause = (value: unknown): boolean => value === undefined || isBoundedString(value, MAX_IDENTIFIER_LENGTH);
const isIdentityRecord = (value: unknown): value is Record<string, unknown> =>
  isProtocolRecord(value) && isBoundedString(value.loadId, MAX_IDENTIFIER_LENGTH)
  && isBoundedString(value.assetCode, MAX_ASSET_CODE_LENGTH);

function isUniqueStrings(
  value: unknown, maxCount: number, maxLen: number, allowed?: ReadonlySet<string>, minCount = 0,
): value is string[] {
  if (!Array.isArray(value) || value.length < minCount || value.length > maxCount) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!isBoundedString(item, maxLen) || (allowed && !allowed.has(item)) || seen.has(item)) return false;
    seen.add(item);
  }
  return true;
}

function isSceneNavigationUrl(value: unknown): value is string {
  if (!isBoundedString(value, 4096) || hasAsciiControlChar(value)
    || !HTTP_SCHEME_RE.test(value.trim()) || value.includes('\\')) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** 有界 JSON 结构与规模守卫；区分预算超限与非法值/原型污染键。 */
export function checkBoundedJson(value: unknown, limits: JsonBudgetLimits): 'budget' | 'invalid' | null {
  let nodes = limits.maxNodes;
  let characters = limits.maxCharacters;
  let issue: 'budget' | 'invalid' = 'invalid';
  const exceed = (): false => { issue = 'budget'; return false; };
  const visit = (entry: unknown, depth: number): boolean => {
    if (--nodes < 0 || depth > limits.maxDepth) return exceed();
    if (entry === null || typeof entry === 'boolean') return true;
    if (entry === undefined) return limits.allowUndefined;
    if (typeof entry === 'number') return Number.isFinite(entry);
    if (typeof entry === 'string') return entry.length > limits.maxStringLength || (characters -= entry.length) < 0 ? exceed() : true;
    if (Array.isArray(entry)) {
      if (entry.length > limits.maxArrayLength) return exceed();
      for (let i = 0; i < entry.length; i += 1) if (!visit(entry[i], depth + 1)) return false;
      return true;
    }
    if (typeof entry !== 'object') return false;
    const proto = Object.getPrototypeOf(entry);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = entry as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length > limits.maxObjectKeys) return exceed();
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (!key.length || FORBIDDEN_KEYS.has(key)) return false;
      if (key.length > 128 || (characters -= key.length) < 0) return exceed();
      if (!visit(record[key], depth + 1)) return false;
    }
    return true;
  };
  return visit(value, 0) ? null : issue;
}

function isAssetClickedSlot(value: unknown): value is DigitalTwinAssetClickedSlot {
  if (!isProtocolRecord(value) || !hasOnlyKeys(value, ['row', 'column', 'layer'])) return false;
  const { row, column, layer } = value;
  return typeof row === 'number' && Number.isInteger(row) && row >= 0 && row <= MAX_SLOT_COORD
    && typeof column === 'number' && Number.isInteger(column) && column >= 0 && column <= MAX_SLOT_COORD
    && typeof layer === 'number' && Number.isInteger(layer) && layer >= 0 && layer <= MAX_SLOT_COORD;
}

/** 扩展参数仅允许有界 JSON；保持来源、会话和已知字段校验，不因新增业务字段丢弃整条点击消息。 */
export function isDigitalTwinClickPayload(value: unknown): value is DigitalTwinAssetClickedEvent['payload'] {
  if (!isProtocolRecord(value) || checkBoundedJson(value, CLICK_JSON_LIMITS) !== null) return false;
  if (value.assetCode !== undefined && !isBoundedString(value.assetCode, MAX_ASSET_CODE_LENGTH)) return false;
  for (let i = 0; i < CLICK_TEXT_KEYS.length; i += 1) {
    const item = value[CLICK_TEXT_KEYS[i]];
    if (item !== undefined && (!isBoundedString(item, 256) || hasAsciiControlChar(item))) return false;
  }
  if (value.parameterValues !== undefined && !isProtocolRecord(value.parameterValues)) return false;
  if (value.parametersUnavailable !== undefined && value.parametersUnavailable !== true) return false;
  if (value.chartId !== undefined && !isBoundedString(value.chartId, 256)) return false;
  if (value.slot !== undefined && !isAssetClickedSlot(value.slot)) return false;
  if (value.unit !== undefined) {
    if (!isProtocolRecord(value.unit) || !['cargo', 'spawned-device', 'painting-line-stopper'].includes(value.unit.kind as string)) return false;
    if (value.unit.containerCode !== undefined && !isBoundedString(value.unit.containerCode, 16_384)) return false;
    if (value.unit.assetCode !== undefined && !isBoundedString(value.unit.assetCode, MAX_ASSET_CODE_LENGTH)) return false;
  }
  if (value.host !== undefined) {
    if (!isProtocolRecord(value.host) || !isBoundedString(value.host.entityId, MAX_ENTITY_ID_LENGTH)) return false;
    if (value.host.assetCode !== undefined && !isBoundedString(value.host.assetCode, MAX_ASSET_CODE_LENGTH)) return false;
    if (value.host.name !== undefined && !isBoundedString(value.host.name, 16_384, false)) return false;
  }
  return true;
}

/** 严格解析可选的 RegionView 扩展消息。 */
export function parseDigitalTwinRegionViewMessage(value: unknown): DigitalTwinRegionViewMessage | null {
  if (!isProtocolRecord(value) || !isBaseEnvelope(value)
    || !isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)) return null;
  const payload = isProtocolRecord(value.payload) ? value.payload : null;
  let valid = false;
  switch (value.type) {
    case 'host.regionViews':
    case 'viewer.regionViewCleared':
    case 'command.cancelRegionView':
      valid = hasOnlyKeys(value, ENV_REQ);
      break;
    case 'viewer.regionViews': {
      if (!hasOnlyKeys(value, ENV_REQ_PAYLOAD) || !payload || !hasOnlyKeys(payload, ['views'])
        || !Array.isArray(payload.views) || payload.views.length > 256) return null;
      const ids = new Set<string>();
      valid = payload.views.every((item) => {
        if (!isProtocolRecord(item) || !hasOnlyKeys(item, ['id', 'name'])
          || !isBoundedString(item.id, MAX_IDENTIFIER_LENGTH)
          || !isBoundedString(item.name, 80) || ids.has(item.id)) return false;
        ids.add(item.id);
        return true;
      });
      break;
    }
    case 'command.regionView':
      valid = hasOnlyKeys(value, ENV_REQ_PAYLOAD) && Boolean(payload && hasOnlyKeys(payload, ['viewId', 'animate'])
        && isBoundedString(payload.viewId, MAX_IDENTIFIER_LENGTH) && typeof payload.animate === 'boolean');
      break;
    case 'viewer.regionViewResult':
      if (value.ok === true) {
        valid = hasOnlyKeys(value, ENV_REQ_OK_PAYLOAD)
          && Boolean(payload && hasOnlyKeys(payload, ['viewId']) && isBoundedString(payload.viewId, MAX_IDENTIFIER_LENGTH));
      } else if (value.ok === false) {
        valid = hasOnlyKeys(value, ENV_REQ_OK_ERROR) && isProtocolRecord(value.error)
          && hasOnlyKeys(value.error, ['code', 'message'])
          && isBoundedString(value.error.message, MAX_ERROR_MESSAGE_LENGTH)
          && typeof value.error.code === 'string' && REGION_VIEW_ERROR_SET.has(value.error.code);
      }
      break;
    default:
      return null;
  }
  return valid ? value as DigitalTwinRegionViewMessage : null;
}

function isSuccessPayload(value: unknown): value is DigitalTwinCommandSuccessResult['payload'] {
  if (!isProtocolRecord(value)) return false;
  if (value.action === DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY) {
    return hasOnlyKeys(value, ['action', 'cleared']) && typeof value.cleared === 'boolean';
  }
  if (hasOnlyKeys(value, ['action'])) return typeof value.action === 'string' && RUNTIME_ACTION_SET.has(value.action);
  return hasOnlyKeys(value, ['assetCode', 'entityIds'])
    && isBoundedString(value.assetCode, MAX_ASSET_CODE_LENGTH)
    && isUniqueStrings(value.entityIds, 64, MAX_ENTITY_ID_LENGTH, undefined, 1);
}

/** 严格解析宿主与发布 Viewer 的 v1 交互消息；非法或未知消息返回 null。 */
export function parseDigitalTwinBridgeMessage(value: unknown): DigitalTwinBridgeMessage | null {
  if (!isProtocolRecord(value) || !isBaseEnvelope(value) || typeof value.type !== 'string') return null;
  const p = value.payload;
  switch (value.type) {
    case 'host.regionViews':
    case 'viewer.regionViews':
    case 'command.regionView':
    case 'command.cancelRegionView':
    case 'viewer.regionViewResult':
    case 'viewer.regionViewCleared':
      return parseDigitalTwinRegionViewMessage(value);
    case 'host.hello':
    case 'bridge.ready':
      return hasOnlyKeys(value, ENV_BASE) ? value as DigitalTwinHostHelloMessage | DigitalTwinBridgeReadyMessage : null;
    case 'viewer.ready':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isProtocolRecord(p) && hasAllowedKeys(p, ['projectId', 'capabilities'])
        && Object.hasOwn(p, 'capabilities') && isUniqueStrings(p.capabilities, 16, 64, CAPABILITY_SET)
        && (p.projectId === undefined || isBoundedString(p.projectId, MAX_PROJECT_ID_LENGTH))
        ? value as DigitalTwinViewerReadyMessage : null;
    case 'viewer.initialLoadState':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isProtocolRecord(p) && hasOnlyKeys(p, ['phase'])
        && typeof p.phase === 'string' && INITIAL_LOAD_PHASE_SET.has(p.phase)
        ? value as DigitalTwinViewerInitialLoadStateMessage : null;
    case 'viewer.navigateScene':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isProtocolRecord(p) && hasOnlyKeys(p, ['url']) && isSceneNavigationUrl(p.url)
        ? value as DigitalTwinNavigateSceneRequest : null;
    case 'host.navigateSceneResult':
      if (!isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH) || typeof value.ok !== 'boolean') return null;
      return value.ok
        ? (hasOnlyKeys(value, ENV_REQ_OK) ? value as DigitalTwinNavigateSceneResult : null)
        : (hasOnlyKeys(value, ENV_REQ_OK_ERROR) && isProtocolRecord(value.error) && hasOnlyKeys(value.error, ['code', 'message'])
          && value.error.code === 'NAVIGATION_DENIED' && isBoundedString(value.error.message, MAX_ERROR_MESSAGE_LENGTH)
          ? value as DigitalTwinNavigateSceneResult : null);
    case 'viewer.showScreen':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isProtocolRecord(p) && hasAllowedKeys(p, ['projectId', 'screenId', 'selectionToken'])
        && (p.selectionToken === undefined || isBoundedString(p.selectionToken, MAX_IDENTIFIER_LENGTH))
        && isBoundedString(p.projectId, MAX_PROJECT_ID_LENGTH) && isBoundedString(p.screenId, MAX_SCREEN_ID_LENGTH)
        ? value as DigitalTwinShowScreenMessage : null;
    case 'command.clearSelection':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isProtocolRecord(p) && hasOnlyKeys(p, ['selectionToken']) && isBoundedString(p.selectionToken, MAX_IDENTIFIER_LENGTH)
        ? value as DigitalTwinClearSelectionCommand : null;
    case 'command.focusAsset':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isProtocolRecord(p) && hasOnlyKeys(p, ['assetCode']) && isBoundedString(p.assetCode, MAX_ASSET_CODE_LENGTH)
        ? value as DigitalTwinFocusAssetCommand : null;
    case 'command.cancelFocusAsset':
    case 'command.globalOverview':
    case 'command.startAutoPatrol':
    case 'command.startManualRoam':
      return hasOnlyKeys(value, ENV_REQ) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        ? value as DigitalTwinCancelFocusAssetCommand | DigitalTwinRuntimeActionCommand : null;
    case 'command.result':
      if (!isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH) || typeof value.ok !== 'boolean') return null;
      return value.ok
        ? (hasOnlyKeys(value, ENV_REQ_OK_PAYLOAD) && isSuccessPayload(p) ? value as DigitalTwinCommandSuccessResult : null)
        : (hasOnlyKeys(value, ENV_REQ_OK_ERROR) && isProtocolRecord(value.error) && hasOnlyKeys(value.error, ['code', 'message'])
          && typeof value.error.code === 'string' && VIEWER_ERROR_SET.has(value.error.code)
          && isBoundedString(value.error.message, MAX_ERROR_MESSAGE_LENGTH) ? value as DigitalTwinCommandFailureResult : null);
    case 'event.assetClicked':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isDigitalTwinClickPayload(p) ? value as DigitalTwinAssetClickedEvent : null;
    default:
      return null;
  }
}

/** 限制跨窗口数据规模，同时区分超出预算和无效结构，供入口给出明确提示。 */
export function getInspectionDataIssue(value: unknown): 'budget' | 'invalid' | null {
  return checkBoundedJson(value, INSPECTION_JSON_LIMITS);
}

/** 校验爆炸图零件节点路径：支持根 `.` 或以 `/` 分隔的合法非空非逃逸段。 */
export function isValidNodePath(nodePath: string): boolean {
  if (nodePath === '.') return true;
  if (!nodePath.length) return false;
  let start = 0;
  for (let i = 0; i <= nodePath.length; i += 1) {
    const ch = i < nodePath.length ? nodePath.charCodeAt(i) : 47;
    if (ch === 44 || ch === 59) return false;
    if (ch !== 47) continue;
    const len = i - start;
    if (len === 0 || (len === 1 && nodePath.charCodeAt(start) === 46)
      || (len === 2 && nodePath.charCodeAt(start) === 46 && nodePath.charCodeAt(start + 1) === 46)) return false;
    start = i + 1;
  }
  return true;
}

export const isValidInspectionNodePath = isValidNodePath;

/**
 * 校验爆炸图零件数组：
 * - `strict: true`（默认，v2 平台固定版本与元数据写入）：至少 1 项、严格键集与文本校验、检查父子引用存在且无环；
 * - `strict: false`（v1 场景包向后兼容）：允许 0~10000 项，仍严格拦截重复键/路径、非法节点路径与非法运动学参数。
 */
export function isValidInspectionParts(parts: unknown, strict = true): parts is DigitalTwinInspectionPart[] {
  const minLength = strict ? 1 : 0;
  if (!Array.isArray(parts) || parts.length < minLength || parts.length > 10_000) return false;
  const checkText = strict ? isInspectionText : isBoundedString;
  const nameMax = strict ? 256 : 4096;
  const pathMax = strict ? 2048 : 4096;
  const parents = new Map<string, string | undefined>();
  const paths = new Set<string>();
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!isProtocolRecord(part) || (strict && !hasAllowedKeys(part, PART_KEYS))
      || !checkText(part.partKey, 256) || !checkText(part.name, nameMax) || !checkText(part.nodePath, pathMax)
      || (part.parentPartKey !== undefined && !checkText(part.parentPartKey, 256))
      || typeof part.fixed !== 'boolean' || !isValidNodePath(part.nodePath)
      || parents.has(part.partKey) || paths.has(part.nodePath)) return false;
    if (part.axis !== undefined) {
      if (!isProtocolRecord(part.axis) || (strict && !hasOnlyKeys(part.axis, AXIS_KEYS))) return false;
      const { x, y, z } = part.axis;
      if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number'
        || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
      if (!part.fixed && x === 0 && y === 0 && z === 0) return false;
    } else if (!part.fixed) return false;
    if (part.distanceMeters !== undefined) {
      if (typeof part.distanceMeters !== 'number' || !Number.isFinite(part.distanceMeters) || part.distanceMeters < 0) return false;
    } else if (!part.fixed) return false;
    parents.set(part.partKey, part.parentPartKey as string | undefined);
    paths.add(part.nodePath);
  }
  if (!strict) return true;
  const checked = new Set<string>();
  for (const key of parents.keys()) {
    const chain = new Set<string>();
    let current: string | undefined = key;
    while (current !== undefined && !checked.has(current)) {
      if (!parents.has(current) || chain.has(current)) return false;
      chain.add(current);
      current = parents.get(current);
    }
    for (const item of chain) checked.add(item);
  }
  return true;
}

export function isDigitalTwinInspectionBinding(
  value: unknown,
): value is DigitalTwinInspectionBinding & { device: DigitalTwinInspectionDevice } {
  if (!isProtocolRecord(value) || getInspectionDataIssue(value) !== null || value.schemaVersion !== 1
    || !isProtocolRecord(value.device) || !isProtocolRecord(value.model) || !isProtocolRecord(value.model.dataPlatformModel)
    || !isProtocolRecord(value.configuration) || !isProtocolRecord(value.configuration.parameters)) return false;
  const { device, model } = value;
  const source = model.dataPlatformModel as Record<string, unknown>;
  const strings = [
    device.namespace, device.deviceType, device.deviceNo, value.configuration.id,
    source.sourceKey, source.modelPath, model.sourcePath, model.sourceUrl, model.metaPath, model.metaUrl,
  ];
  for (let i = 0; i < strings.length; i += 1) if (!isBoundedString(strings[i], 4096)) return false;
  return source.kind === 'model'
    && typeof source.resourceId === 'string' && POSITIVE_INT_RE.test(source.resourceId)
    && typeof model.versionId === 'string' && POSITIVE_INT_RE.test(model.versionId)
    && typeof model.contentSha256 === 'string' && SHA256_RE.test(model.contentSha256)
    && typeof model.unitScaleToMeters === 'number' && model.unitScaleToMeters > 0 && Number.isFinite(model.unitScaleToMeters)
    && isValidInspectionParts(value.parts, false);
}

export function isDigitalTwinDeviceContext(value: unknown): value is DigitalTwinDeviceContext {
  return isProtocolRecord(value) && hasAllowedKeys(value, DEVICE_CONTEXT_KEYS) && isDigitalTwinClickPayload(value)
    && isBoundedString(value.assetCode, MAX_ASSET_CODE_LENGTH) && isBoundedString(value.entityId, MAX_ENTITY_ID_LENGTH)
    && (value.deviceType === undefined || isInspectionText(value.deviceType, 256))
    && (value.namespace === undefined || isInspectionText(value.namespace, 256))
    && (value.deviceNo === undefined || isInspectionText(value.deviceNo, 256))
    && !(value.parametersUnavailable && value.parameterValues !== undefined);
}

/** 校验爆炸图高模受控文件地址：支持受控相对路径 /api/v1/files/... 与无查询/片段/凭据的同构 HTTP(S) URL。 */
export function isControlledInspectionModelFileUrl(value: unknown): value is string {
  if (!isInspectionText(value, 4096) || value.includes('\\') || ENCODED_FORBIDDEN_RE.test(value)) return false;
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { return false; }
  if (decoded.includes('\\') || hasAsciiControlChar(decoded) || PERCENT_ENCODED_RE.test(decoded)
    || decoded.split(/[/?#]/).some((segment) => segment === '.' || segment === '..')) return false;
  if (value.startsWith('/')) return RELATIVE_FILE_URL_RE.test(value);
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      && !url.hash && !url.search && ABSOLUTE_FILE_PATH_RE.test(url.pathname);
  } catch {
    return false;
  }
}

export function isDigitalTwinModelVersionInspection(
  value: unknown,
): value is DigitalTwinModelVersionInspectionLoad['inspection'] {
  if (!isProtocolRecord(value) || getInspectionDataIssue(value) !== null || value.schemaVersion !== 2
    || value.source !== 'model-version' || !hasAllowedKeys(value, MODEL_VERSION_KEYS)
    || !isProtocolRecord(value.device) || !isProtocolRecord(value.model)) return false;
  const { device, model } = value;
  if (!hasAllowedKeys(device, DEVICE_KEYS) || !isInspectionText(device.deviceType, 256)
    || (device.namespace !== undefined && !isInspectionText(device.namespace, 256))
    || (device.deviceNo !== undefined && !isInspectionText(device.deviceNo, 256))
    || !hasOnlyKeys(model, MODEL_VERSION_MODEL_KEYS)
    || !isSignedLongIdString(model.modelId) || !isSignedLongIdString(model.versionId)
    || !isControlledInspectionModelFileUrl(model.fileUrl)
    || (model.fileExtension !== '.glb' && model.fileExtension !== '.gltf')
    || typeof model.unitScaleToMeters !== 'number' || !Number.isFinite(model.unitScaleToMeters)
    || model.unitScaleToMeters <= 0) return false;
  if (value.configuration !== undefined && (!isProtocolRecord(value.configuration)
    || !hasOnlyKeys(value.configuration, ['id', 'parameters'])
    || !isInspectionText(value.configuration.id, 256) || !isProtocolRecord(value.configuration.parameters))) return false;
  return isValidInspectionParts(value.parts, true);
}

/** 单独解析巡检扩展消息；旧版严格 v1 解析及能力白名单保持原样。 */
export function parseDigitalTwinInspectionMessage(value: unknown): DigitalTwinInspectionMessage | null {
  if (!isProtocolRecord(value) || !isBaseEnvelope(value) || typeof value.type !== 'string') return null;
  const p = value.payload;
  switch (value.type) {
    case 'host.inspectionHello':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isProtocolRecord(p) && hasOnlyKeys(p, ['role']) && (p.role === 'scene' || p.role === 'detail')
        ? value as DigitalTwinInspectionMessage : null;
    case 'viewer.inspectionReady':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isProtocolRecord(p) && hasOnlyKeys(p, ['role', 'capabilities']) && (p.role === 'scene' || p.role === 'detail')
        && isUniqueStrings(p.capabilities, DIGITAL_TWIN_INSPECTION_CAPABILITIES.length, 64, INSPECTION_CAPABILITY_SET)
        ? value as DigitalTwinInspectionMessage : null;
    case 'event.openInspection':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isProtocolRecord(p)
        && hasAllowedKeys(p, ['assetCode', 'entityId', 'inspection', 'causeRequestId'])
        && isBoundedString(p.assetCode, MAX_ASSET_CODE_LENGTH) && isBoundedString(p.entityId, MAX_ENTITY_ID_LENGTH)
        && isOptionalCause(p.causeRequestId) && isDigitalTwinInspectionBinding(p.inspection)
        ? value as DigitalTwinInspectionMessage : null;
    case 'command.openInspectionAsset':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isProtocolRecord(p) && hasOnlyKeys(p, ['assetCode', 'entityId'])
        && isBoundedString(p.assetCode, MAX_ASSET_CODE_LENGTH) && isBoundedString(p.entityId, MAX_ENTITY_ID_LENGTH)
        ? value as DigitalTwinInspectionMessage : null;
    case 'viewer.openInspectionAssetFailed':
      return hasOnlyKeys(value, ENV_REQ_ERROR) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isBoundedString(value.error, MAX_ERROR_MESSAGE_LENGTH) ? value as DigitalTwinInspectionMessage : null;
    case 'event.inspectionDeviceSelected':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isProtocolRecord(p)
        && hasAllowedKeys(p, ['assetCode', 'entityId', 'device', 'causeRequestId'])
        && isBoundedString(p.assetCode, MAX_ASSET_CODE_LENGTH) && isBoundedString(p.entityId, MAX_ENTITY_ID_LENGTH)
        && isOptionalCause(p.causeRequestId) && isProtocolRecord(p.device) && hasOnlyKeys(p.device, DEVICE_KEYS)
        && isBoundedString(p.device.namespace, 256) && isBoundedString(p.device.deviceType, 256)
        && isBoundedString(p.device.deviceNo, 256)
        ? value as DigitalTwinInspectionMessage : null;
    case 'event.deviceContext':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isProtocolRecord(p) && hasAllowedKeys(p, ['context', 'causeRequestId'])
        && (p.context === null || isDigitalTwinDeviceContext(p.context)) && isOptionalCause(p.causeRequestId)
        ? value as DigitalTwinInspectionMessage : null;
    case 'command.inspectionLoadModelVersion':
    case 'command.inspectionLoad':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isIdentityRecord(p) && hasOnlyKeys(p, LOAD_PAYLOAD_KEYS) && isBoundedString(p.entityId, MAX_ENTITY_ID_LENGTH)
        && (value.type === 'command.inspectionLoadModelVersion'
          ? isDigitalTwinModelVersionInspection(p.inspection) : isDigitalTwinInspectionBinding(p.inspection))
        ? value as DigitalTwinInspectionMessage : null;
    case 'command.inspectionSelectPart':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isIdentityRecord(p) && hasOnlyKeys(p, ['loadId', 'assetCode', 'partKey'])
        && (p.partKey === null || isBoundedString(p.partKey, 256)) ? value as DigitalTwinInspectionMessage : null;
    case 'event.inspectionPartSelected':
      return hasOnlyKeys(value, ENV_PAYLOAD) && isIdentityRecord(p)
        && hasAllowedKeys(p, ['loadId', 'assetCode', 'partKey', 'causeRequestId'])
        && (p.partKey === null || isBoundedString(p.partKey, 256)) && isOptionalCause(p.causeRequestId)
        ? value as DigitalTwinInspectionMessage : null;
    case 'command.inspectionSetProgress':
      return hasOnlyKeys(value, ENV_REQ_PAYLOAD) && isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)
        && isIdentityRecord(p) && hasOnlyKeys(p, ['loadId', 'assetCode', 'progress'])
        && typeof p.progress === 'number' && Number.isFinite(p.progress) && p.progress >= 0 && p.progress <= 1
        ? value as DigitalTwinInspectionMessage : null;
    case 'command.inspectionCancelSelect':
    case 'command.inspectionReset':
    case 'event.inspectionClosed': {
      const needsReq = value.type === 'command.inspectionReset';
      return hasOnlyKeys(value, needsReq ? ENV_REQ_PAYLOAD : ENV_PAYLOAD)
        && (!needsReq || isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH))
        && isIdentityRecord(p) && hasOnlyKeys(p, IDENTITY_KEYS) ? value as DigitalTwinInspectionMessage : null;
    }
    case 'viewer.inspectionResult':
      return isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH) && isIdentityRecord(p) && hasOnlyKeys(p, IDENTITY_KEYS)
        && typeof value.ok === 'boolean' && (value.ok
          ? hasOnlyKeys(value, ENV_REQ_PAYLOAD_OK)
          : hasOnlyKeys(value, ENV_REQ_PAYLOAD_OK_ERROR) && isBoundedString(value.error, MAX_ERROR_MESSAGE_LENGTH))
        ? value as DigitalTwinInspectionMessage : null;
    default:
      return null;
  }
}
