import type { ChartMarkerThemeScreen, ModelGeneratorTarget } from './components';
import type { Entity } from './Entity';
import type { Vector3Data } from './math';
import { createId } from '../../shared/ids';
import { CHART_MARKER_MAX_IMAGE_LENGTH, normalizeChartMarkerThemeScreen } from './chartMarker';
import { sanitizeModelGeneratorTarget } from './modelGenerator';
import { containsAsciiControlCharactersOr } from '../../../electron/shared/asciiControlCharacters';

export type DeviceFloatingBoardInstanceSource = 'all' | 'scene' | 'generated';
export type DeviceFloatingBoardDisplayMode = 'card' | 'screen' | 'hybrid';
export type DeviceFloatingBoardFaceCameraMode = 'all' | 'y';
export type DeviceFloatingBoardAppearance = 'line' | 'none';
export type DeviceFloatingBoardDataMode = 'mqtt' | 'data-source' | 'mqtt-latest' | 'hybrid';
export type DeviceFloatingBoardIdParamKind = 'both' | 'assetCode' | 'deviceNo';
export type DeviceFloatingBoardBatchMode = 'batch' | 'single';
export type DeviceFloatingBoardRowFormat = 'text' | 'percent' | 'badge';
export type DeviceFloatingBoardScreenInteractionMode = 'click-popup' | 'display-only';

export type DeviceFloatingBoardCardRow = {
  id: string;
  label: string;
  field: string;
  unit: string;
  format: DeviceFloatingBoardRowFormat;
};

/** 按设备类型自动派生、跟随移动设备悬浮的数据面板规则（仅规则落盘，实例只活在运行时）。 */
export type DeviceFloatingBoardComponent = {
  enabled: boolean;
  /** 从模型库拖入的代表设备模型（表示目标设备类型）；运行时按该模型资产与协议类型共同匹配。 */
  targetModel: ModelGeneratorTarget | null;
  deviceType: string;
  instanceSource: DeviceFloatingBoardInstanceSource;
  spawnerCode: string;
  displayMode: DeviceFloatingBoardDisplayMode;
  floatHeight: number;
  worldWidthMeters: number;
  width: number;
  height: number;
  faceCamera: DeviceFloatingBoardFaceCameraMode;
  appearance: DeviceFloatingBoardAppearance;
  appearanceColor: string;
  lodNearMeters: number;
  lodFarMeters: number;
  dataMode: DeviceFloatingBoardDataMode;
  sourceId: string;
  dataSourceId: string;
  namespace: string;
  pollIntervalMs: number;
  timeoutMs: number;
  staleAfterMs: number;
  idParamKind: DeviceFloatingBoardIdParamKind;
  batchMode: DeviceFloatingBoardBatchMode;
  batchParamName: string;
  titleField: string;
  backgroundColor: string;
  backgroundImage: string;
  rows: DeviceFloatingBoardCardRow[];
  screen: ChartMarkerThemeScreen | null;
  maxActiveIframes: number;
  screenInteractionMode: DeviceFloatingBoardScreenInteractionMode;
};

export const DEVICE_FLOATING_BOARD_MAX_ROWS = 8;
export const DEVICE_FLOATING_BOARD_MAX_ACTIVE_IFRAMES = 5;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FIELD_PATH_PATTERN = /^[\w$\u0080-\uffff-]+(?:\[\d+\])*(?:\.[\w$\u0080-\uffff-]+(?:\[\d+\])*)*$/;
const PARAM_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

export function createDefaultDeviceFloatingBoardRows(): DeviceFloatingBoardCardRow[] {
  return [
    { id: 'row_status', label: '状态', field: 'status', unit: '', format: 'badge' },
    { id: 'row_battery', label: '电量', field: 'battery', unit: '%', format: 'percent' },
    { id: 'row_task', label: '任务', field: 'taskNo', unit: '', format: 'text' },
  ];
}

export function createDefaultDeviceFloatingBoard(): DeviceFloatingBoardComponent {
  return {
    enabled: true,
    targetModel: null,
    deviceType: '',
    instanceSource: 'all',
    spawnerCode: '',
    displayMode: 'hybrid',
    floatHeight: 0.8,
    worldWidthMeters: 1.8,
    width: 280,
    height: 140,
    faceCamera: 'all',
    appearance: 'line',
    appearanceColor: '#00cbe6',
    lodNearMeters: 12,
    lodFarMeters: 45,
    dataMode: 'hybrid',
    sourceId: '',
    dataSourceId: '',
    namespace: '',
    pollIntervalMs: 3000,
    timeoutMs: 8000,
    staleAfterMs: 15000,
    idParamKind: 'both',
    batchMode: 'batch',
    batchParamName: 'assetCodes',
    titleField: 'assetCode',
    backgroundColor: 'transparent',
    backgroundImage: '',
    rows: createDefaultDeviceFloatingBoardRows(),
    screen: null,
    maxActiveIframes: 3,
    screenInteractionMode: 'click-popup',
  };
}

/** 从拖入的模型库目标中提取归一化后的协议设备类型。 */
export function resolveTargetModelDeviceType(target: ModelGeneratorTarget | null | undefined): string {
  if (!target || target.kind !== 'model') return '';
  return (
    target.modelAsset.dataDrivenConfig?.device.devType
    || target.modelAsset.deviceType
    || ''
  ).trim().toLowerCase();
}

function readPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(`${label}必须为普通对象`);
  }
  const fields: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !('value' in desc)) throw new Error(`${label}不允许访问器`);
    if (typeof key === 'string') {
      if (DANGEROUS_KEYS.has(key)) throw new Error(`${label}包含非法字段`);
      fields[key] = desc.value;
    }
  }
  return fields;
}

function readText(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length > max || containsAsciiControlCharactersOr(value, '\u007f')) {
    throw new Error(`${label}格式或长度无效`);
  }
  return value;
}

function readNumber(value: unknown, min: number, max: number, label: string, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`${label}超出有效范围`);
  }
  return value;
}

function readColor(value: unknown, label: string, allowTransparent = false): string {
  if (typeof value !== 'string' || (!/^#[0-9a-f]{6}$/i.test(value) && !(allowTransparent && value === 'transparent'))) {
    throw new Error(`${label}颜色无效`);
  }
  return value;
}

function validateFieldPath(value: string, label: string, allowEmpty = false): string {
  const trimmed = value.trim();
  if (!trimmed) {
    if (allowEmpty) return '';
    throw new Error(`${label}不能为空`);
  }
  if (trimmed.length > 256 || !FIELD_PATH_PATTERN.test(trimmed) || trimmed.split(/[.[\]]/).some((s) => DANGEROUS_KEYS.has(s))) {
    throw new Error(`${label}包含非法路径段`);
  }
  return trimmed;
}

function validateBackgroundImage(value: unknown): string {
  if (typeof value !== 'string') throw new Error('背景图必须为字符串');
  if (value === '') return '';
  const comma = value.indexOf(',');
  const base64 = comma >= 0 ? value.slice(comma + 1) : '';
  if (value.length > CHART_MARKER_MAX_IMAGE_LENGTH || !/^data:image\/(png|jpeg|webp);base64,/.test(value) || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length % 4 !== 0) {
    throw new Error('背景图格式无效');
  }
  return value;
}

function normalizeRows(value: unknown): DeviceFloatingBoardCardRow[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error('设备跟随立标字段行必须为数组');
  }
  if (value.length > DEVICE_FLOATING_BOARD_MAX_ROWS) {
    throw new Error(`设备跟随立标最多支持 ${DEVICE_FLOATING_BOARD_MAX_ROWS} 行数据指标`);
  }
  const seenIds = new Set<string>();
  return value.map((entry, index) => {
    const row = readPlainRecord(entry, `第 ${index + 1} 行指标`);
    const id = readText(row.id, 64, `第 ${index + 1} 行 ID`).trim();
    if (!id || seenIds.has(id)) {
      throw new Error(`第 ${index + 1} 行指标 ID 为空或重复`);
    }
    seenIds.add(id);
    const label = readText(row.label, 64, `第 ${index + 1} 行名称`).trim();
    const field = validateFieldPath(
      readText(row.field, 256, `第 ${index + 1} 行字段`),
      `第 ${index + 1} 行字段`,
      true,
    );
    const unit = readText(row.unit ?? '', 32, `第 ${index + 1} 行单位`).trim();
    const format = row.format ?? 'text';
    if (format !== 'text' && format !== 'percent' && format !== 'badge') {
      throw new Error(`第 ${index + 1} 行显示格式无效`);
    }
    return { id, label, field, unit, format };
  });
}

const ENUM_OPTIONS = {
  instanceSource: ['all', 'scene', 'generated'],
  displayMode: ['card', 'screen', 'hybrid'],
  faceCamera: ['all', 'y'],
  appearance: ['line', 'none'],
  dataMode: ['mqtt', 'data-source', 'mqtt-latest', 'hybrid'],
  idParamKind: ['both', 'assetCode', 'deviceNo'],
  batchMode: ['batch', 'single'],
  screenInteractionMode: ['click-popup', 'display-only'],
} as const;

/** 保存、加载与属性编辑共用严格校验；仅输出公开定义字段，防止无关或非法字段入盘。 */
export function normalizeDeviceFloatingBoard(value: unknown): DeviceFloatingBoardComponent {
  const source = readPlainRecord(value, '设备跟随立标配置');
  const defaults = createDefaultDeviceFloatingBoard();
  const merged: Record<string, unknown> = { ...defaults, ...source };

  if (typeof merged.enabled !== 'boolean') {
    throw new Error('设备跟随立标启用开关必须为布尔值');
  }
  for (const [key, allowed] of Object.entries(ENUM_OPTIONS)) {
    if (!(allowed as readonly string[]).includes(String(merged[key]))) {
      throw new Error(`设备跟随立标选项无效: ${key}`);
    }
  }

  let targetModel: ModelGeneratorTarget | null = null;
  if (merged.targetModel !== null && merged.targetModel !== undefined) {
    const sanitized = sanitizeModelGeneratorTarget(merged.targetModel);
    if (!sanitized || sanitized.kind !== 'model') {
      throw new Error('设备跟随立标目标模型无效，请从模型库拖入普通模型');
    }
    targetModel = sanitized;
  }

  const rawDeviceType = readText(merged.deviceType, 64, '设备类型').trim().toLowerCase();
  const deviceType = rawDeviceType || resolveTargetModelDeviceType(targetModel);
  const spawnerCode = readText(merged.spawnerCode, 128, '产生器编码').trim();
  const floatHeight = readNumber(merged.floatHeight, 0, 50, '悬浮高度');
  const worldWidthMeters = readNumber(merged.worldWidthMeters, 0.2, 20, '世界宽度');
  const width = readNumber(merged.width, 120, 1024, '面板像素宽', true);
  const height = readNumber(merged.height, 64, 1024, '面板像素高', true);
  const appearanceColor = readColor(merged.appearanceColor, '外观强调色', true);
  const lodNearMeters = readNumber(merged.lodNearMeters, 1, 500, '近景切换距离');
  const lodFarMeters = readNumber(merged.lodFarMeters, 2, 2000, '远景简化距离');
  if (lodFarMeters < lodNearMeters) {
    throw new Error('远景简化距离不能小于近景切换距离');
  }

  const sourceId = readText(merged.sourceId, 128, 'MQTT 数据源 ID').trim();
  const dataSourceId = readText(merged.dataSourceId, 64, '中台数据源 ID').trim();
  if (dataSourceId && !/^[1-9]\d{0,63}$/.test(dataSourceId)) {
    throw new Error('中台数据源 ID 必须为正整数字符串');
  }
  const namespace = readText(merged.namespace, 64, '中台存储空间').trim();
  const pollIntervalMs = readNumber(merged.pollIntervalMs, 500, 3_600_000, '轮询间隔', true);
  const timeoutMs = readNumber(merged.timeoutMs, 500, 30_000, '请求超时', true);
  const staleAfterMs = readNumber(merged.staleAfterMs, 1000, 3_600_000, '数据过期时长', true);

  const batchParamName = readText(merged.batchParamName, 64, '批量参数名').trim() || 'assetCodes';
  if (!PARAM_NAME_PATTERN.test(batchParamName)) {
    throw new Error('批量参数名格式无效');
  }
  const titleField = validateFieldPath(
    readText(merged.titleField, 256, '标题字段'),
    '标题字段',
    true,
  );
  const backgroundColor = readColor(merged.backgroundColor, '背景颜色', true);
  const backgroundImage = validateBackgroundImage(merged.backgroundImage);
  const rows = normalizeRows(merged.rows);
  const screen = merged.screen === null ? null : normalizeChartMarkerThemeScreen(merged.screen);
  const maxActiveIframes = readNumber(
    merged.maxActiveIframes,
    1,
    DEVICE_FLOATING_BOARD_MAX_ACTIVE_IFRAMES,
    '最大同时活跃大屏数',
    true,
  );

  return {
    enabled: merged.enabled,
    targetModel,
    deviceType,
    instanceSource: merged.instanceSource as DeviceFloatingBoardInstanceSource,
    spawnerCode,
    displayMode: merged.displayMode as DeviceFloatingBoardDisplayMode,
    floatHeight,
    worldWidthMeters,
    width,
    height,
    faceCamera: merged.faceCamera as DeviceFloatingBoardFaceCameraMode,
    appearance: merged.appearance as DeviceFloatingBoardAppearance,
    appearanceColor,
    lodNearMeters,
    lodFarMeters,
    dataMode: merged.dataMode as DeviceFloatingBoardDataMode,
    sourceId,
    dataSourceId,
    namespace,
    pollIntervalMs,
    timeoutMs,
    staleAfterMs,
    idParamKind: merged.idParamKind as DeviceFloatingBoardIdParamKind,
    batchMode: merged.batchMode as DeviceFloatingBoardBatchMode,
    batchParamName,
    titleField,
    backgroundColor,
    backgroundImage,
    rows,
    screen,
    maxActiveIframes,
    screenInteractionMode: merged.screenInteractionMode as DeviceFloatingBoardScreenInteractionMode,
  };
}

export function createDeviceFloatingBoardRow(): DeviceFloatingBoardCardRow {
  return { id: createId('board_row'), label: '指标', field: '', unit: '', format: 'text' };
}

/** 创建独立 POI 规则实体；其 Transform 仅用于编辑期放置标记，运行时在全场按 deviceType 生效。 */
export function createDeviceFloatingBoardEntity(position: Vector3Data): Entity {
  return {
    id: createId('entity'),
    name: '设备跟随立标',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 0.5, y: 0.5, z: 0.5 },
      },
      meshRenderer: { meshKind: 'sphere', materialColor: '#00cbe6' },
      deviceFloatingBoard: createDefaultDeviceFloatingBoard(),
    },
  };
}
