/**
 * 发布 Viewer 与数据中台宿主的桥接协议门面。
 * 单一事实源维护在 `src/shared/digitalTwinBridgeProtocolCore.ts`，本文件保持原有全部导出兼容。
 */
export {
  CLICK_JSON_LIMITS,
  DIGITAL_TWIN_BRIDGE_CHANNEL,
  DIGITAL_TWIN_BRIDGE_VERSION,
  DIGITAL_TWIN_CLEAR_SELECTION_CAPABILITY,
  DIGITAL_TWIN_EDITOR_PREVIEW_SESSION_ID,
  DIGITAL_TWIN_FOCUS_ASSET_CAPABILITY,
  DIGITAL_TWIN_GLOBAL_OVERVIEW_CAPABILITY,
  DIGITAL_TWIN_HARDWARE_GPU_CAPABILITY,
  DIGITAL_TWIN_INITIAL_LOAD_PHASES,
  DIGITAL_TWIN_INSPECTION_CAPABILITIES,
  DIGITAL_TWIN_RUNTIME_ACTIONS,
  DIGITAL_TWIN_START_AUTO_PATROL_CAPABILITY,
  DIGITAL_TWIN_START_MANUAL_ROAM_CAPABILITY,
  DIGITAL_TWIN_VIEWER_ERROR_CODES,
  INSPECTION_JSON_LIMITS,
  MAX_ASSET_CODE_LENGTH,
  MAX_ENTITY_ID_LENGTH,
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_IDENTIFIER_LENGTH,
  MAX_PROJECT_ID_LENGTH,
  MAX_SCREEN_ID_LENGTH,
  MODEL_INSPECTION_LENGTH_UNIT_SCALES,
  checkBoundedJson,
  getInspectionDataIssue,
  hasAllowedKeys,
  hasAsciiControlChar,
  hasOnlyKeys,
  isBaseEnvelope,
  isBoundedString,
  isControlledInspectionModelFileUrl,
  isDigitalTwinClickPayload,
  isDigitalTwinDeviceContext,
  isDigitalTwinInspectionBinding,
  isDigitalTwinModelVersionInspection,
  isInspectionText,
  isProtocolRecord,
  isSignedLongIdString,
  isValidInspectionNodePath,
  isValidInspectionParts,
  isValidNodePath,
  normalizeInspectionLengthUnitScale,
  parseDigitalTwinBridgeMessage,
  parseDigitalTwinInspectionMessage,
  parseDigitalTwinRegionViewMessage,
  type DigitalTwinAssetClickedEvent,
  type DigitalTwinAssetClickedSlot,
  type DigitalTwinBridgeMessage,
  type DigitalTwinBridgeReadyMessage,
  type DigitalTwinCancelFocusAssetCommand,
  type DigitalTwinCapability,
  type DigitalTwinClearSelectionCommand,
  type DigitalTwinClickValue,
  type DigitalTwinCommandFailureResult,
  type DigitalTwinCommandResult,
  type DigitalTwinCommandSuccessPayload,
  type DigitalTwinCommandSuccessResult,
  type DigitalTwinDeviceContext,
  type DigitalTwinFocusAssetCommand,
  type DigitalTwinGlobalOverviewCommand,
  type DigitalTwinHostHelloMessage,
  type DigitalTwinInitialLoadPhase,
  type DigitalTwinInspectionAnyLoad,
  type DigitalTwinInspectionBinding,
  type DigitalTwinInspectionCapability,
  type DigitalTwinInspectionDevice,
  type DigitalTwinInspectionIdentity,
  type DigitalTwinInspectionLoad,
  type DigitalTwinInspectionMessage,
  type DigitalTwinInspectionPart,
  type DigitalTwinInspectionRole,
  type DigitalTwinModelVersionInspectionLoad,
  type DigitalTwinNavigateSceneRequest,
  type DigitalTwinNavigateSceneResult,
  type DigitalTwinRegionViewError,
  type DigitalTwinRegionViewItem,
  type DigitalTwinRegionViewMessage,
  type DigitalTwinRegionViewsState,
  type DigitalTwinRuntimeAction,
  type DigitalTwinRuntimeActionCommand,
  type DigitalTwinScreenTarget,
  type DigitalTwinShowScreenMessage,
  type DigitalTwinStartAutoPatrolCommand,
  type DigitalTwinStartManualRoamCommand,
  type DigitalTwinViewerErrorCode,
  type DigitalTwinViewerInitialLoadStateMessage,
  type DigitalTwinViewerReadyMessage,
  type DigitalTwinViewerShowScreenMessage,
  type JsonBudgetLimits,
} from '../shared/digitalTwinBridgeProtocolCore.ts';

import {
  DIGITAL_TWIN_BRIDGE_CHANNEL,
  DIGITAL_TWIN_BRIDGE_VERSION,
  MAX_IDENTIFIER_LENGTH,
  hasAllowedKeys,
  hasAsciiControlChar,
  isBaseEnvelope,
  isBoundedString,
  isProtocolRecord,
} from '../shared/digitalTwinBridgeProtocolCore.ts';

export const DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE = 'focusGeoPoint' as const;
export const DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE = 'command.focusGeoPoint' as const;
export const DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE = 'event.geofenceTransition' as const;
export const MAX_FOCUS_GEO_LABEL_LENGTH = 128;
export const DEFAULT_FOCUS_GEO_RADIUS_METERS = 50;
export const MIN_FOCUS_GEO_RADIUS_METERS = 2;
export const MAX_FOCUS_GEO_RADIUS_METERS = 50_000;
const FOCUS_GEO_MAX_LATITUDE = 85.05112877980659;

export type DigitalTwinFocusGeoPointCrs = 'WGS84' | 'GCJ02';

export type DigitalTwinFocusGeoPointErrorCode =
  | 'GIS_DISABLED'
  | 'INVALID_PAYLOAD'
  | 'COMMAND_CANCELLED'
  | 'INTERNAL_ERROR';

export type DigitalTwinGeofenceTransitionPayload = {
  readonly deviceKey: string;
  readonly assetCode: string;
  readonly fenceId: string;
  readonly fenceName: string;
  readonly fenceSource: 'geojson' | 'light-wall-fence';
  readonly kind: 'enter' | 'exit';
  readonly initialBreach?: boolean;
  readonly breached: boolean;
  readonly insideFenceIds: readonly string[];
  readonly insideFenceNames: readonly string[];
  readonly position: { readonly x: number; readonly z: number };
  readonly timestampMs: number;
};

export type DigitalTwinGeofenceTransitionEvent = {
  readonly channel: typeof DIGITAL_TWIN_BRIDGE_CHANNEL;
  readonly version: typeof DIGITAL_TWIN_BRIDGE_VERSION;
  readonly sessionId: string;
  readonly type: typeof DIGITAL_TWIN_GEOFENCE_TRANSITION_EVENT_TYPE;
  readonly payload: DigitalTwinGeofenceTransitionPayload;
};

/** 跨仓大屏联动 `focusGeoPoint` 载荷：按真实经纬度与可选海拔/坐标系聚焦 3D 视口。 */
export type DigitalTwinFocusGeoPointPayload = {
  type: typeof DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE;
  longitude: number;
  latitude: number;
  altitudeMeters?: number;
  crs?: DigitalTwinFocusGeoPointCrs;
  radiusMeters?: number;
  label?: string;
};

export type DigitalTwinFocusGeoPointEnvelope = {
  channel: typeof DIGITAL_TWIN_BRIDGE_CHANNEL;
  version: typeof DIGITAL_TWIN_BRIDGE_VERSION;
  sessionId: string;
  requestId?: string;
  type: typeof DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE | typeof DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE;
  payload: Omit<DigitalTwinFocusGeoPointPayload, 'type'>;
};

export type ParsedDigitalTwinFocusGeoPointCommand = {
  kind: 'direct' | 'envelope';
  sessionId?: string;
  requestId?: string;
  payload: DigitalTwinFocusGeoPointPayload;
};

const FOCUS_GEO_DIRECT_KEYS = ['type', 'requestId', 'longitude', 'latitude', 'altitudeMeters', 'crs', 'radiusMeters', 'label'] as const;
const FOCUS_GEO_PAYLOAD_KEYS = ['longitude', 'latitude', 'altitudeMeters', 'crs', 'radiusMeters', 'label'] as const;
const FOCUS_GEO_ENVELOPE_KEYS = ['channel', 'version', 'sessionId', 'requestId', 'type', 'payload'] as const;

function parseFocusGeoPointFields(source: Record<string, unknown>): DigitalTwinFocusGeoPointPayload | null {
  const { longitude, latitude, altitudeMeters, crs, radiusMeters, label } = source;
  if (
    typeof longitude !== 'number'
    || !Number.isFinite(longitude)
    || longitude < -180
    || longitude > 180
  ) {
    return null;
  }
  if (
    typeof latitude !== 'number'
    || !Number.isFinite(latitude)
    || latitude < -FOCUS_GEO_MAX_LATITUDE
    || latitude > FOCUS_GEO_MAX_LATITUDE
  ) {
    return null;
  }
  if (
    altitudeMeters !== undefined
    && (typeof altitudeMeters !== 'number' || !Number.isFinite(altitudeMeters) || altitudeMeters < -500 || altitudeMeters > 9000)
  ) {
    return null;
  }
  if (crs !== undefined && crs !== 'WGS84' && crs !== 'GCJ02') {
    return null;
  }
  if (
    radiusMeters !== undefined
    && (typeof radiusMeters !== 'number' || !Number.isFinite(radiusMeters) || radiusMeters <= 0)
  ) {
    return null;
  }
  if (
    label !== undefined
    && (!isBoundedString(label, MAX_FOCUS_GEO_LABEL_LENGTH) || hasAsciiControlChar(label))
  ) {
    return null;
  }

  return {
    type: DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE,
    longitude,
    latitude,
    ...(altitudeMeters !== undefined ? { altitudeMeters } : {}),
    ...(crs !== undefined ? { crs } : {}),
    ...(radiusMeters !== undefined ? { radiusMeters } : {}),
    ...(label !== undefined ? { label: label.trim() } : {}),
  };
}

/** 从原始 focusGeoPoint 消息安全提取信封 sessionId 与 requestId（用于 payload 校验失败时回发 INVALID_PAYLOAD ACK）。 */
export function extractFocusGeoPointRequestMeta(value: unknown): {
  kind: 'direct' | 'envelope';
  sessionId?: string;
  requestId?: string;
} | null {
  if (!isProtocolRecord(value) || typeof value.type !== 'string') return null;
  const requestId = isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH) ? value.requestId : undefined;
  if (value.type === DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE && !('channel' in value)) {
    return { kind: 'direct', ...(requestId ? { requestId } : {}) };
  }
  if (
    (value.type === DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE || value.type === DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE)
    && isBaseEnvelope(value)
  ) {
    return {
      kind: 'envelope',
      sessionId: value.sessionId as string,
      ...(requestId ? { requestId } : {}),
    };
  }
  return null;
}

/**
 * 解析并严格校验跨仓 `focusGeoPoint` 聚焦地理坐标命令（独立于 v1 桥接核，不改变跨仓 SHA-256）。
 * 同时支持直发载荷 `{ type: 'focusGeoPoint', longitude, latitude, ... }` 与标准桥接信封格式。
 */
export function parseDigitalTwinFocusGeoPointMessage(
  value: unknown,
): ParsedDigitalTwinFocusGeoPointCommand | null {
  if (!isProtocolRecord(value) || typeof value.type !== 'string') return null;

  if (value.type === DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE && !('channel' in value)) {
    if (!hasAllowedKeys(value, FOCUS_GEO_DIRECT_KEYS)) return null;
    if (value.requestId !== undefined && !isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)) return null;
    const payload = parseFocusGeoPointFields(value);
    return payload
      ? {
          kind: 'direct',
          ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}),
          payload,
        }
      : null;
  }

  if (
    value.type !== DIGITAL_TWIN_FOCUS_GEO_POINT_COMMAND_TYPE
    && value.type !== DIGITAL_TWIN_FOCUS_GEO_POINT_TYPE
  ) {
    return null;
  }
  if (!hasAllowedKeys(value, FOCUS_GEO_ENVELOPE_KEYS) || !isBaseEnvelope(value)) return null;
  if (value.requestId !== undefined && !isBoundedString(value.requestId, MAX_IDENTIFIER_LENGTH)) return null;
  if (!isProtocolRecord(value.payload) || !hasAllowedKeys(value.payload, FOCUS_GEO_PAYLOAD_KEYS)) return null;
  const payload = parseFocusGeoPointFields(value.payload);
  if (!payload) return null;
  return {
    kind: 'envelope',
    sessionId: value.sessionId as string,
    ...(typeof value.requestId === 'string' ? { requestId: value.requestId } : {}),
    payload,
  };
}
