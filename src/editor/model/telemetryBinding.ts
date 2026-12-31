import { createDefaultConveyorSurfaceArrowsConfig, normalizeConveyorSurfaceArrowsConfig, type ConveyorSurfaceArrowsConfig } from './conveyorSurfaceArrows';
import { normalizeStackerMotionArrowsConfig, type StackerMotionArrowsConfig } from './stackerMotionArrows';
import { normalizeRgvMotionArrowsConfig, type RgvMotionArrowsConfig } from './rgvMotionArrows';
import { normalizeLiftMotionArrowsConfig, type LiftMotionArrowsConfig } from './liftMotionArrows';

export const DEFAULT_TELEMETRY_EXPECTED_INTERVAL_MS = 500;
export const TELEMETRY_CONFIG_MAX_DEPTH = 8;
export const TELEMETRY_COLLECTION_MAX_ITEMS = 128;

export type ModelSubDeviceConfig = {
  role: string;
  displayName: string;
  device: {
    devType?: string;
    defaultAssetCode?: string;
  };
  cargo?: Record<string, unknown>;
  fixedNodes: string[];
};

export type ModelDataDrivenConfig = {
  device: {
    device?: string;
    devType?: string;
    defaultAssetCode?: string;
    /** AGV 模型包声明的局部车头轴；场景模板可用 telemetryBinding 覆盖。 */
    modelForwardAxis?: 'x' | '-x' | 'z' | '-z';
    calibrationRate?: number;
    rpmToMetersPerSecond?: number;
  };
  /** meta.json 的 dataDriven 是否声明自有 motion 键；只记录键存在语义，值仍按既有规则归一化。 */
  motion?: true;
  /** specialized 模型的 motion 原文透传，仅作 Inspector 只读摘要数据源。 */
  specializedMotion?: Record<string, unknown>;
  /** specialized 模型的 cargo 原文透传（conveyor 走行参数 / rgv 载货台面节点），仅作 Inspector 只读摘要数据源。 */
  cargo?: Record<string, unknown>;
  /** 同一几何模型上的独立逻辑设备；实例 assetCode 由场景逻辑节点单独保存。 */
  subDevices?: ModelSubDeviceConfig[];
  fixedNodes: string[];
};

/** 判断归一化 dataDriven 是否保留 motion 键语义；specializedMotion 用于兼容旧场景。 */
export function hasModelDataDrivenMotionKey(config: ModelDataDrivenConfig | null | undefined): boolean {
  if (!config) return false;
  return (
    Object.prototype.hasOwnProperty.call(config, 'motion')
    || Object.prototype.hasOwnProperty.call(config, 'specializedMotion')
  );
}

/** 专用驱动接管的设备类型；lift_tz 由涂装线提升机运行时驱动，登记后复用数据驱动 Inspector 入口。 */
export const SPECIALIZED_TELEMETRY_DEVICE_TYPES: readonly string[] = ['stacker', 'conveyor', 'shuttle', 'rgv', 'rgv_nl', 'lift', 'hclift', 'led', 'agv', 'robot', 'lift_tz'];

/** 涂装线提升机 MQTT 设备类型（lift_tz）。 */
export const PAINTING_LINE_LIFT_DEVICE_TYPE = 'lift_tz';

export type PaintingLineLiftMode = 'auto' | 'level' | 'ground';

/** 判断模型资产是否为涂装线提升机：优先模型包 meta/deviceType 声明，兼容现有 ZYF_EQ_TZTSJ 包路径。 */
export function isPaintingLineLiftModelSource(modelAsset: {
  readonly sourcePath?: string;
  readonly sourceUrl?: string;
  readonly deviceType?: string;
  readonly dataDrivenConfig?: ModelDataDrivenConfig | null;
  readonly metaExtensions?: Record<string, unknown>;
} | null | undefined): boolean {
  if (!modelAsset) return false;
  if (modelAsset.metaExtensions?.paintingLineLift) return true;
  if (normalizeTelemetryDeviceType(modelAsset.deviceType) === PAINTING_LINE_LIFT_DEVICE_TYPE) return true;
  if (modelAsset.dataDrivenConfig?.device.devType === PAINTING_LINE_LIFT_DEVICE_TYPE) return true;
  let pathText = `${modelAsset.sourcePath ?? ''}|${modelAsset.sourceUrl ?? ''}`.toLowerCase();
  try {
    pathText += `|${decodeURIComponent(pathText)}`;
  } catch {
    // sourceUrl 已编码时解码失败不影响原始路径判断。
  }
  return pathText.includes('涂装线提升机') || pathText.includes('tztsj');
}

/** AGV 模型允许使用 agv 或 agv_xxx 子类型，运行时仍由同一 AGV 驱动处理。 */
export function isAgvTelemetryDeviceType(devType: string | undefined): boolean {
  return devType?.trim().toLowerCase().startsWith('agv') ?? false;
}

/** 判断归一化后的 devType 是否由 specialized 驱动接管。 */
export function isSpecializedTelemetryDeviceType(devType: string | undefined): boolean {
  return devType !== undefined && (SPECIALIZED_TELEMETRY_DEVICE_TYPES.includes(devType) || isAgvTelemetryDeviceType(devType));
}

export type RobotSignedJointAxis = 'x' | '-x' | 'y' | '-y' | 'z' | '-z';

export type RobotJointArmCalibration = {
  /** 实例级零位偏置，统一使用角度；运行时换算到模型包声明的 MQTT 角度单位。 */
  offsetsDeg: number[];
  /** 每个关节的 MQTT 正方向映射到模型局部正负 XYZ 轴。 */
  axes?: RobotSignedJointAxis[];
  /** 旧版仅翻转模型包轴方向的实例配置；新配置统一写 axes。 */
  signs?: (1 | -1)[];
};

export type RobotJointCalibration = Partial<Record<'L' | 'R' | 'waist', RobotJointArmCalibration>>;

/** 遥测定位坐标系：默认本地米制；室外 GPS/北斗支持 WGS-84 与 GCJ-02 实时投影到场景锚点。 */
export type TelemetryCoordinateMode = 'local-meters' | 'geo-wgs84' | 'geo-gcj02';

/** 室外 GPS/北斗遥测点位键名映射；缺省自动尝试常见字段别名。 */
export type TelemetryGeoFieldMapping = {
  longitude?: string;
  latitude?: string;
  altitude?: string;
  heading?: string;
  speed?: string;
};

export const DEFAULT_TELEMETRY_GEO_FIELD_ALIASES = Object.freeze({
  longitude: ['lng', 'lon', 'longitude'] as const,
  latitude: ['lat', 'latitude'] as const,
  altitude: ['alt', 'altitude', 'elevation'] as const,
  heading: ['heading', 'course', 'yaw', 'r', 'bearing'] as const,
  speed: ['speed', 'velocity'] as const,
});

export type TelemetryBindingComponent = {
  enabled: boolean;
  sourceId: string;
  deviceType: string;
  assetCode?: string;
  expectedIntervalMs: number;
  staleAfterMs: number;
  /** 货箱模板来源：场景内模型生成器实体 ID；缺省回退内置立方体。 */
  cargoGeneratorId?: string;
  /** RGV 专用：协议列号(十进制正整数字符串) → 场景实体 ID 列表；同列可绑多台 conveyor，交接对象按 task 订阅状态仲裁；仅 deviceType === 'rgv' 时有意义。 */
  columnBindings?: Record<string, string[]>;
  /** 提升机专用：来料层号(十进制正整数字符串) → 来料 conveyor 实体 ID 列表；reference_upper_step=1 时按 level_upper 选层；仅 deviceType === 'lift' 时有意义。 */
  incomingLayerBindings?: Record<string, string[]>;
  /** 提升机专用：送料层号(十进制正整数字符串) → 送料 conveyor 实体 ID 列表；reference_upper_step=2 时按 level_upper 选层；仅 deviceType === 'lift' 时有意义。 */
  outgoingLayerBindings?: Record<string, string[]>;
  /** 小车提升机/堆垛机专用：绑定巷道编号——hclift 靠它匹配同巷道多穿库的换层站台；stacker 找不到本设备绑定的货格时按相同巷道编号回退匹配；空串不参与巷道匹配。 */
  aisleCode?: string;
  /** 输送线专用：模型局部正向校准，同时供货物行走、编辑轨迹和表面箭头使用。 */
  trajectoryDirection?: 'x' | '-x' | 'z' | '-z';
  /** AGV 专用：模型局部车头轴；遥测 r=0 指向场景 +X，顺时针为正。 */
  modelForwardAxis?: 'x' | '-x' | 'z' | '-z';
  /** 机器人专用：当前实例的双臂和腰部零位偏置与方向覆盖；缺省沿用模型包配置。 */
  robotJointCalibration?: RobotJointCalibration;
  /** 输送线专用：实例表面箭头配置；缺省不启用，实时方向和编辑预览不保存在此处。 */
  surfaceArrows?: ConveyorSurfaceArrowsConfig;
  /** 堆垛机专用：行走、升降及双货叉的箭头外观；缺省不启用，实时运动与预览不保存。 */
  stackerMotionArrows?: StackerMotionArrowsConfig;
  /** RGV 专用：固定轨道行走及前后工位箭头；缺省不启用，实时运动与预览不保存。 */
  rgvMotionArrows?: RgvMotionArrowsConfig;
  /** 提升机和换层提升机专用：升降及前后工位箭头；缺省不启用，实时运动与预览不保存。 */
  liftMotionArrows?: LiftMotionArrowsConfig;
  /** 输送线专用：停线且光电无货时自动销毁货物；未勾选时货物滞留，等下游订阅推送取走或新 task 复用。缺省关闭。 */
  cargoAutoDispose?: boolean;
  /** 输送线专用：起点设备——探测点未触及上游设备时允许自行创建货箱；task=0 后允许重复占位任务刷货；缺省关闭。 */
  cargoOriginDevice?: boolean;
  /** 输送线专用：首次加载时按前后光电补建机上货箱；缺省开启，显式 false 关闭，只对带 task 的快照生效。 */
  cargoInitialSync?: boolean;
  /** 输送线专用：overwrite 表示任务下发器，新 task 立即覆盖当前在机货；缺省保留原任务并应用复用宽限。 */
  cargoTaskPolicy?: 'preserve' | 'overwrite';
  /** 输送线专用：货物走行速度覆盖（米/秒）；缺省沿用模型脚本 dataDriven.cargo.travel.speed。 */
  cargoTravelSpeed?: number;
  /** 堆垛机专用：货叉瞄准基点相对货格支撑位的竖直偏移（米）——只计入升降目标，叉顶面定位到支撑位 + 间隙（插入货物底部货槽）；货物在货格内落位保持支撑位不变；允许负值；缺省 0。 */
  stackerCargoGapY?: number;
  /** 多穿小车专用：驶入/驶出换层提升机载货台的走行限速（米/秒）；缺省 0.5，不影响换层站台（x=-1）等待走行。 */
  shuttleDeckTravelSpeed?: number;
  /** 涂装线提升机（deviceType === 'lift_tz'）专用：上游停止器 ST 编号，其释放小车进入提升机并决定进车时机。 */
  upstreamStopperId?: string;
  /** 涂装线提升机（deviceType === 'lift_tz'）专用：下游停止器 ST 编号，接收小车并提供出车标高与车型/颜色数据。 */
  downstreamStopperId?: string;
  /** 涂装线提升机转运模式：auto（缺省，按上下游停止器标高差自动判定）/ level（上下层切换）/ ground（地面装卸循环）。 */
  paintingLineLiftMode?: PaintingLineLiftMode;
  /** 涂装线提升机载货台升降速度（米/秒），缺省 0.5。 */
  liftHoistSpeedMetersPerSecond?: number;
  /** 涂装线提升机地面装卸停留时间（秒），缺省 8；仅地面装卸模式使用。 */
  liftGroundDwellSeconds?: number;
  /** 涂装线提升机地面支撑位相对提升机底部的高度偏移（米），缺省 0。 */
  liftGroundHeightOffsetMeters?: number;
  /** 遥测定位坐标系；缺省为 local-meters（旧场景不写入、零行为变化）。 */
  coordinateMode?: TelemetryCoordinateMode;
  /** 室外 GPS/北斗字段名自定义映射；缺省自动匹配常见别名。 */
  geoFields?: TelemetryGeoFieldMapping;
  /** 室外 GPS/北斗设备是否绘制运行时轨迹尾迹；缺省关闭。 */
  geoTrackEnabled?: boolean;
  /** 室外 GPS/北斗设备是否启用电子围栏进入/越界检测告警；缺省关闭。 */
  geoGeofenceAlarmEnabled?: boolean;
};

type PlainObject = Record<string, unknown>;

/** 判断输入是否为普通 JSON 对象，避免原型污染对象进入场景状态。 */
function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/** 检查 JSON 深度和集合规模，防止超深模型配置拖垮序列化与 Inspector。 */
export function isSafeTelemetryJson(value: unknown, depth = 0): boolean {
  if (depth > TELEMETRY_CONFIG_MAX_DEPTH) return false;
  if (value === null) return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.length <= TELEMETRY_COLLECTION_MAX_ITEMS && value.every((item) => isSafeTelemetryJson(item, depth + 1));
  if (!isPlainObject(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= TELEMETRY_COLLECTION_MAX_ITEMS && entries.every(([key, item]) => key.length <= 128 && isSafeTelemetryJson(item, depth + 1));
}


/** 仅检查结构深度和集合规模，数值有限性由字段级 normalizer 处理。 */
function isSafeTelemetryShape(value: unknown, depth = 0): boolean {
  if (depth > TELEMETRY_CONFIG_MAX_DEPTH) return false;
  if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.length <= TELEMETRY_COLLECTION_MAX_ITEMS && value.every((item) => isSafeTelemetryShape(item, depth + 1));
  if (!isPlainObject(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= TELEMETRY_COLLECTION_MAX_ITEMS && entries.every(([key, item]) => key.length <= 128 && isSafeTelemetryShape(item, depth + 1));
}

/** 清理普通字符串字段，空字符串按 undefined 处理。 */
function normalizeOptionalString(value: unknown, maxLength = 128): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().slice(0, maxLength);
  return normalized || undefined;
}

/** 清理必填字符串字段，非法时使用兜底值。 */
function normalizeString(value: unknown, fallback: string, maxLength = 128): string {
  return normalizeOptionalString(value, maxLength) ?? fallback;
}

/** 清理设备类型标识，统一去除首尾空格并转成小写，避免 Stacker/stacker 被视为不同设备。 */
export function normalizeTelemetryDeviceType(value: unknown, fallback?: string): string | undefined {
  const normalized = normalizeOptionalString(value)?.toLowerCase();
  if (normalized) return normalized;
  return fallback ? normalizeOptionalString(fallback)?.toLowerCase() : undefined;
}

/** 清理有限数值字段，非法时使用兜底值并限制范围。 */
function normalizeFiniteNumber(value: unknown, fallback: number, min = -1000000, max = 1000000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** 清理正整数毫秒配置，非法值回退到指定默认值。 */
function normalizePositiveInteger(value: unknown, fallback: number, min = 1, max = 60000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** 清理字符串数组，只保留非空且不重复的安全字段名。 */
function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const normalized = normalizeOptionalString(item);
    if (normalized && !result.includes(normalized)) result.push(normalized);
    if (result.length >= TELEMETRY_COLLECTION_MAX_ITEMS) break;
  }
  return result;
}

const TELEMETRY_TRAJECTORY_DIRECTIONS = ['x', '-x', 'z', '-z'] as const;

function normalizeTrajectoryDirection(value: unknown): string | undefined {
  return typeof value === 'string' && (TELEMETRY_TRAJECTORY_DIRECTIONS as readonly string[]).includes(value)
    ? value
    : undefined;
}

const TELEMETRY_COORDINATE_MODES: readonly TelemetryCoordinateMode[] = ['local-meters', 'geo-wgs84', 'geo-gcj02'];

/** 判断坐标模式是否为室外地理坐标模式（供运行态轻量化分流判断，避免静态引入 GIS 投影内核）。 */
export function isGeoTelemetryCoordinateMode(
  mode: TelemetryCoordinateMode | undefined,
): mode is 'geo-wgs84' | 'geo-gcj02' {
  return mode === 'geo-wgs84' || mode === 'geo-gcj02';
}

/** 归一化遥测定位坐标系；缺省或 local-meters 返回 undefined 以保持旧场景 JSON 零漂移。 */
export function normalizeTelemetryCoordinateMode(value: unknown): TelemetryCoordinateMode | undefined {
  if (typeof value !== 'string') return undefined;
  if (!(TELEMETRY_COORDINATE_MODES as readonly string[]).includes(value)) return undefined;
  return value === 'local-meters' ? undefined : (value as TelemetryCoordinateMode);
}

/** 归一化 GPS 字段名映射；所有字段均为空时返回 undefined。 */
export function normalizeTelemetryGeoFields(value: unknown): TelemetryGeoFieldMapping | undefined {
  if (!isPlainObject(value)) return undefined;
  const longitude = normalizeOptionalString(value.longitude, 64);
  const latitude = normalizeOptionalString(value.latitude, 64);
  const altitude = normalizeOptionalString(value.altitude, 64);
  const heading = normalizeOptionalString(value.heading, 64);
  const speed = normalizeOptionalString(value.speed, 64);
  if (!longitude && !latitude && !altitude && !heading && !speed) return undefined;
  return {
    ...(longitude ? { longitude } : {}),
    ...(latitude ? { latitude } : {}),
    ...(altitude ? { altitude } : {}),
    ...(heading ? { heading } : {}),
    ...(speed ? { speed } : {}),
  };
}

/** 合并用户自定义 GPS 字段与默认常见别名，保持自定义键最高优先级且无重复。 */
export function resolveTelemetryGeoFieldKeys(
  geoFields: TelemetryGeoFieldMapping | undefined,
): {
  longitude: readonly string[];
  latitude: readonly string[];
  altitude: readonly string[];
  heading: readonly string[];
  speed: readonly string[];
} {
  const build = (custom: string | undefined, defaults: readonly string[]): readonly string[] => {
    const trimmed = custom?.trim();
    if (!trimmed) return defaults;
    return [trimmed, ...defaults.filter((key) => key !== trimmed)];
  };
  return {
    longitude: build(geoFields?.longitude, DEFAULT_TELEMETRY_GEO_FIELD_ALIASES.longitude),
    latitude: build(geoFields?.latitude, DEFAULT_TELEMETRY_GEO_FIELD_ALIASES.latitude),
    altitude: build(geoFields?.altitude, DEFAULT_TELEMETRY_GEO_FIELD_ALIASES.altitude),
    heading: build(geoFields?.heading, DEFAULT_TELEMETRY_GEO_FIELD_ALIASES.heading),
    speed: build(geoFields?.speed, DEFAULT_TELEMETRY_GEO_FIELD_ALIASES.speed),
  };
}

/** 清理 RGV 列绑定表：列号必须为正整数，实体 ID 必须为非空字符串；兼容旧版单实体值（string 归一为单元素数组）；同列多台按数组序保留，非法条目丢弃。 */
function normalizeColumnBindings(value: unknown): Record<string, string[]> | undefined {
  if (!isPlainObject(value)) return undefined;
  const result: Record<string, string[]> = {};
  for (const [key, item] of Object.entries(value)) {
    const column = Number(key);
    if (!Number.isInteger(column) || column <= 0) continue;
    const rawIds = Array.isArray(item) ? item : [item];
    const entityIds: string[] = [];
    for (const rawId of rawIds) {
      const entityId = normalizeOptionalString(rawId);
      if (entityId && !entityIds.includes(entityId)) entityIds.push(entityId);
    }
    if (entityIds.length === 0) continue;
    result[String(column)] = entityIds;
    if (Object.keys(result).length >= TELEMETRY_COLLECTION_MAX_ITEMS) break;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeRobotJointCalibration(value: unknown): RobotJointCalibration | undefined {
  if (!isPlainObject(value)) return undefined;
  const result: RobotJointCalibration = {};
  for (const target of [{ key: 'L', count: 7 }, { key: 'R', count: 7 }, { key: 'waist', count: 1 }] as const) {
    const group = value[target.key];
    if (!isPlainObject(group) || (!Array.isArray(group.offsetsDeg) && !Array.isArray(group.axes) && !Array.isArray(group.signs))) continue;
    const offsetsDeg = Array.isArray(group.offsetsDeg) ? group.offsetsDeg : [];
    const axes = Array.isArray(group.axes) ? group.axes : [];
    const signs = Array.isArray(group.signs) ? group.signs : [];
    const normalizedAxes = Array.from({ length: target.count }, (_, index) => (
      ['x', '-x', 'y', '-y', 'z', '-z'].includes(String(axes[index])) ? axes[index] : 'z'
    )) as RobotSignedJointAxis[];
    result[target.key] = {
      offsetsDeg: Array.from({ length: target.count }, (_, index) => normalizeFiniteNumber(offsetsDeg[index], 0, -36000, 36000)),
      ...(Array.isArray(group.axes)
        ? { axes: normalizedAxes }
        : { signs: Array.from({ length: target.count }, (_, index) => signs[index] === -1 ? -1 : 1) as (1 | -1)[] }),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeSubDevices(value: unknown): ModelSubDeviceConfig[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const roles = new Set<string>();
  const result: ModelSubDeviceConfig[] = [];
  for (const item of value) {
    if (!isPlainObject(item)) continue;
    const role = normalizeOptionalString(item.role);
    const displayName = normalizeOptionalString(item.displayName);
    const device = isPlainObject(item.device) ? item.device : {};
    const devType = normalizeTelemetryDeviceType(device.devType);
    if (!role || !displayName || !isSpecializedTelemetryDeviceType(devType) || roles.has(role)) continue;
    roles.add(role);
    result.push({
      role,
      displayName,
      device: {
        devType,
        ...(normalizeOptionalString(device.defaultAssetCode)
          ? { defaultAssetCode: normalizeOptionalString(device.defaultAssetCode) }
          : {}),
      },
      ...(isPlainObject(item.cargo) ? { cargo: JSON.parse(JSON.stringify(item.cargo)) as Record<string, unknown> } : {}),
      fixedNodes: normalizeStringArray(item.fixedNodes),
    });
  }
  return result.length > 0 ? result : undefined;
}

/** 归一化模型包 dataDriven 配置，输出纯 JSON 供场景和运行时共享。 */
export function normalizeModelDataDrivenConfig(value: unknown): ModelDataDrivenConfig | null {
  if (!isSafeTelemetryShape(value) || !isPlainObject(value)) return null;
  const device = isPlainObject(value.device) ? value.device : {};
  const deviceName = normalizeOptionalString(device.device);
  const devType = normalizeTelemetryDeviceType(device.devType);
  const defaultAssetCode = normalizeOptionalString(device.defaultAssetCode);
  const modelForwardAxis = normalizeTrajectoryDirection(device.modelForwardAxis) as ModelDataDrivenConfig['device']['modelForwardAxis'];
  const calibrationRate = device.calibrationRate === undefined ? undefined : normalizeFiniteNumber(device.calibrationRate, 4, 0.01, 10000);
  const rpmToMetersPerSecond = device.rpmToMetersPerSecond === undefined ? undefined : normalizeFiniteNumber(device.rpmToMetersPerSecond, 0.01, 0, 1000);
  // specializedMotion 是旧场景中的归一化字段；将它视为 motion 来源可保持再次打开时的键存在语义和配置幂等。
  const hasMotionKey = Object.prototype.hasOwnProperty.call(value, 'motion')
    || Object.prototype.hasOwnProperty.call(value, 'specializedMotion');
  const motionValue = isPlainObject(value.specializedMotion) ? value.specializedMotion : value.motion;
  const specializedMotion = isSpecializedTelemetryDeviceType(devType) && isPlainObject(motionValue)
    ? JSON.parse(JSON.stringify(motionValue)) as Record<string, unknown>
    : undefined;
  const cargo = isSpecializedTelemetryDeviceType(devType) && isPlainObject(value.cargo)
    ? JSON.parse(JSON.stringify(value.cargo)) as Record<string, unknown>
    : undefined;
  const subDevices = normalizeSubDevices(value.subDevices);
  const fixedNodes = normalizeStringArray(value.fixedNodes);
  if (!deviceName && !devType && !defaultAssetCode && !modelForwardAxis && !hasMotionKey && !specializedMotion && !cargo && !subDevices && fixedNodes.length === 0) return null;
  return {
    device: {
      ...(deviceName ? { device: deviceName } : {}),
      ...(devType ? { devType } : {}),
      ...(defaultAssetCode ? { defaultAssetCode } : {}),
      ...(modelForwardAxis ? { modelForwardAxis } : {}),
      ...(calibrationRate !== undefined ? { calibrationRate } : {}),
      ...(rpmToMetersPerSecond !== undefined ? { rpmToMetersPerSecond } : {}),
    },
    ...(hasMotionKey ? { motion: true } : {}),
    ...(specializedMotion ? { specializedMotion } : {}),
    ...(cargo ? { cargo } : {}),
    ...(subDevices ? { subDevices } : {}),
    fixedNodes,
  };
}

/** 兼容 dataDriven 引入前的 LED 场景：旧实体已持久化 deviceType，可直接恢复声明与诊断面板。 */
export function resolveModelTelemetryDataDrivenConfig(modelAsset: {
  readonly dataDrivenConfig?: ModelDataDrivenConfig;
  readonly deviceType?: string;
  readonly sourcePath?: string;
  readonly sourceUrl?: string;
  readonly metaExtensions?: Record<string, unknown>;
}): ModelDataDrivenConfig | null {
  if (modelAsset.dataDrivenConfig) return modelAsset.dataDrivenConfig;
  if (isPaintingLineLiftModelSource(modelAsset)) {
    return { device: { devType: PAINTING_LINE_LIFT_DEVICE_TYPE }, fixedNodes: [] };
  }
  const deviceType = normalizeTelemetryDeviceType(modelAsset.deviceType);
  return deviceType === 'led' || deviceType === 'robot' || isAgvTelemetryDeviceType(deviceType)
    ? { device: { devType: deviceType! }, fixedNodes: [] }
    : null;
}

/** 根据 expectedIntervalMs 计算保守 stale 阈值，最低 2000ms。 */
export function createTelemetryStaleAfterMs(expectedIntervalMs: number): number {
  return Math.max(2000, expectedIntervalMs * 3);
}

/** 为带 devType 的模型创建默认遥测绑定。 */
export function createDefaultTelemetryBinding(
  deviceType: string,
  modelForwardAxis?: TelemetryBindingComponent['modelForwardAxis'],
): TelemetryBindingComponent {
  const expectedIntervalMs = DEFAULT_TELEMETRY_EXPECTED_INTERVAL_MS;
  return {
    enabled: true,
    sourceId: 'default',
    deviceType: normalizeTelemetryDeviceType(deviceType, 'device') ?? 'device',
    ...(normalizeTelemetryDeviceType(deviceType) === 'conveyor' ? { surfaceArrows: createDefaultConveyorSurfaceArrowsConfig() } : {}),
    ...(isAgvTelemetryDeviceType(normalizeTelemetryDeviceType(deviceType)) ? { modelForwardAxis: modelForwardAxis ?? 'x' } : {}),
    expectedIntervalMs,
    staleAfterMs: createTelemetryStaleAfterMs(expectedIntervalMs),
  };
}

/** 清理实体上的遥测绑定组件，保证 undo/redo 与序列化只存安全 JSON。 */
export function normalizeTelemetryBindingComponent(value: unknown): TelemetryBindingComponent | null {
  if (!isSafeTelemetryJson(value) || !isPlainObject(value)) return null;
  const expectedIntervalMs = normalizePositiveInteger(value.expectedIntervalMs, DEFAULT_TELEMETRY_EXPECTED_INTERVAL_MS, 1, 60000);
  const staleAfterMs = normalizePositiveInteger(value.staleAfterMs, createTelemetryStaleAfterMs(expectedIntervalMs), 1, 300000);
  const deviceType = normalizeTelemetryDeviceType(value.deviceType);
  if (!deviceType) return null;
  const assetCode = normalizeOptionalString(value.assetCode);
  const aisleCode = normalizeOptionalString(value.aisleCode);
  const cargoGeneratorId = normalizeOptionalString(value.cargoGeneratorId);
  const columnBindings = normalizeColumnBindings(value.columnBindings);
  const incomingLayerBindings = normalizeColumnBindings(value.incomingLayerBindings);
  const outgoingLayerBindings = normalizeColumnBindings(value.outgoingLayerBindings);
  const surfaceArrows = normalizeConveyorSurfaceArrowsConfig(value.surfaceArrows)
    ?? (deviceType === 'conveyor' ? createDefaultConveyorSurfaceArrowsConfig() : undefined);
  const stackerMotionArrows = normalizeStackerMotionArrowsConfig(value.stackerMotionArrows);
  const rgvMotionArrows = normalizeRgvMotionArrowsConfig(value.rgvMotionArrows);
  const liftMotionArrows = normalizeLiftMotionArrowsConfig(value.liftMotionArrows);
  const robotJointCalibration = normalizeRobotJointCalibration(value.robotJointCalibration);
  const upstreamStopperId = normalizeOptionalString(value.upstreamStopperId, 64);
  const downstreamStopperId = normalizeOptionalString(value.downstreamStopperId, 64);
  const paintingLineLiftMode = value.paintingLineLiftMode === 'auto' || value.paintingLineLiftMode === 'level' || value.paintingLineLiftMode === 'ground'
    ? value.paintingLineLiftMode
    : undefined;
  const coordinateMode = normalizeTelemetryCoordinateMode(value.coordinateMode);
  const geoFields = normalizeTelemetryGeoFields(value.geoFields);
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : true,
    sourceId: normalizeString(value.sourceId, 'default'),
    deviceType,
    ...(assetCode ? { assetCode } : {}),
    ...(aisleCode ? { aisleCode } : {}),
    expectedIntervalMs,
    staleAfterMs: Math.max(createTelemetryStaleAfterMs(expectedIntervalMs), staleAfterMs),
    ...(cargoGeneratorId ? { cargoGeneratorId } : {}),
    ...(columnBindings ? { columnBindings } : {}),
    ...(incomingLayerBindings ? { incomingLayerBindings } : {}),
    ...(outgoingLayerBindings ? { outgoingLayerBindings } : {}),
    ...(surfaceArrows ? { surfaceArrows } : {}),
    ...(stackerMotionArrows ? { stackerMotionArrows } : {}),
    ...(rgvMotionArrows ? { rgvMotionArrows } : {}),
    ...(liftMotionArrows ? { liftMotionArrows } : {}),
    ...(normalizeTrajectoryDirection(value.trajectoryDirection) ? { trajectoryDirection: value.trajectoryDirection as TelemetryBindingComponent['trajectoryDirection'] } : {}),
    ...(normalizeTrajectoryDirection(value.modelForwardAxis) ? { modelForwardAxis: value.modelForwardAxis as TelemetryBindingComponent['modelForwardAxis'] } : {}),
    ...(robotJointCalibration ? { robotJointCalibration } : {}),
    ...(typeof value.cargoAutoDispose === 'boolean' ? { cargoAutoDispose: value.cargoAutoDispose } : {}),
    ...(typeof value.cargoOriginDevice === 'boolean' ? { cargoOriginDevice: value.cargoOriginDevice } : {}),
    ...(typeof value.cargoInitialSync === 'boolean' ? { cargoInitialSync: value.cargoInitialSync } : {}),
    ...(value.cargoTaskPolicy === 'overwrite' ? { cargoTaskPolicy: 'overwrite' as const } : {}),
    ...(typeof value.cargoTravelSpeed === 'number' && Number.isFinite(value.cargoTravelSpeed) && value.cargoTravelSpeed > 0
      ? { cargoTravelSpeed: Math.min(value.cargoTravelSpeed, 100) }
      : {}),
    ...(typeof value.stackerCargoGapY === 'number' ? { stackerCargoGapY: normalizeFiniteNumber(value.stackerCargoGapY, 0, -1, 1) } : {}),
    ...(typeof value.shuttleDeckTravelSpeed === 'number' && Number.isFinite(value.shuttleDeckTravelSpeed) && value.shuttleDeckTravelSpeed > 0
      ? { shuttleDeckTravelSpeed: Math.min(value.shuttleDeckTravelSpeed, 100) }
      : {}),
    ...(upstreamStopperId ? { upstreamStopperId } : {}),
    ...(downstreamStopperId ? { downstreamStopperId } : {}),
    ...(paintingLineLiftMode && paintingLineLiftMode !== 'auto' ? { paintingLineLiftMode } : {}),
    ...(typeof value.liftHoistSpeedMetersPerSecond === 'number' && Number.isFinite(value.liftHoistSpeedMetersPerSecond) && value.liftHoistSpeedMetersPerSecond > 0
      ? { liftHoistSpeedMetersPerSecond: normalizeFiniteNumber(value.liftHoistSpeedMetersPerSecond, 0.5, 0.05, 20) }
      : {}),
    ...(typeof value.liftGroundDwellSeconds === 'number' && Number.isFinite(value.liftGroundDwellSeconds) && value.liftGroundDwellSeconds >= 0
      ? { liftGroundDwellSeconds: normalizeFiniteNumber(value.liftGroundDwellSeconds, 8, 0, 600) }
      : {}),
    ...(typeof value.liftGroundHeightOffsetMeters === 'number' && Number.isFinite(value.liftGroundHeightOffsetMeters)
      ? { liftGroundHeightOffsetMeters: normalizeFiniteNumber(value.liftGroundHeightOffsetMeters, 0, -50, 50) }
      : {}),
    ...(coordinateMode ? { coordinateMode } : {}),
    ...(geoFields ? { geoFields } : {}),
    ...(value.geoTrackEnabled === true ? { geoTrackEnabled: true } : {}),
    ...(value.geoGeofenceAlarmEnabled === true ? { geoGeofenceAlarmEnabled: true } : {}),
  };
}
