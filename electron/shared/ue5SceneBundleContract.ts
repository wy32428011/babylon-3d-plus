/**
 * ZENDING 3D EDITOR ↔ Unreal Engine 5 跨引擎场景交换契约（纯数据与纯数学，零外部依赖）。
 *
 * 坐标系约定：
 * - Babylon.js：左手系、Y-up（+X 右、+Y 上、+Z 前）、单位：米（m）
 * - UE5：左手系、Z-up（+X 前、+Y 右、+Z 上）、单位：厘米（cm）
 *
 * 循环偶置换矩阵 P = [[0,0,1],[1,0,0],[0,1,0]]（det(P) = +1）：
 * - P * (x, y, z)_babylon = (z, x, y)_ue5，严格保持左手空间手性，杜绝镜像翻转。
 */

export const UE5_SCENE_BUNDLE_SCHEMA_VERSION = 1 as const;
export const UE5_MIN_SUPPORTED_MAJOR = 5;
export const UE5_MIN_SUPPORTED_MINOR = 4;

export type Vec3 = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type Quat = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
};

/** UE5 FRotator（角度制，Pitch 抬头为正，Yaw 顺时针右转为正，Roll 向右倾为正）。 */
export type Ue5Rotator = {
  readonly pitch: number;
  readonly yaw: number;
  readonly roll: number;
};

export type Ue5Transform = {
  readonly locationCm: Vec3;
  readonly rotationDeg: Ue5Rotator;
  readonly quaternion: Quat;
  readonly scale: Vec3;
};

export type Ue5EngineStatus = {
  readonly available: boolean;
  readonly path?: string;
  readonly version?: string;
  readonly message?: string;
};

export type Ue5EngineConfiguration = {
  readonly configuredPath: string | null;
  readonly configPath: string;
  readonly environmentPath: string | null;
  readonly source: 'environment' | 'configuration' | 'installation' | null;
  readonly engine: Ue5EngineStatus;
  readonly configurationError?: string;
  readonly busy: boolean;
};

export type Ue5BundleExportFormat = 'directory' | 'zip';

export type Ue5BundleExportRequest = {
  requestId: string;
  suggestedName: string;
  format: Ue5BundleExportFormat;
  sceneContent: string;
  signalingUrl?: string;
  fallbackBabylonUrl?: string;
};

export type Ue5BundleExportResult = {
  requestId: string;
  canceled: boolean;
  format: Ue5BundleExportFormat;
  outputPath: string | null;
  assetCount: number;
  totalBytes: number;
  warnings: string[];
};

export type Ue5BundleAssetEntry = {
  readonly relativePath: string;
  readonly category: 'environment' | 'model' | 'skybox' | 'gis' | 'texture' | 'other';
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly sourceLogicalUrl?: string;
};

export type Ue5BundleEntityEntry = {
  readonly entityId: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly assetCode: string | null;
  readonly deviceType: string | null;
  readonly mobility: 'Static' | 'Movable';
  readonly naniteEnabled: boolean;
  readonly visible: boolean;
  readonly transform: Ue5Transform;
  readonly modelPath: string | null;
  readonly unitScaleToMeters: number;
  readonly clickEventBinding: Record<string, unknown> | null;
  readonly telemetryBinding: Record<string, unknown> | null;
  readonly niagaraEffectTemplate: string | null;
};

export type Ue5BundleLightEntry = {
  readonly id: string;
  readonly name: string;
  readonly kind: 'directional' | 'point' | 'spot' | 'rect-area';
  readonly colorHex: string;
  /** Directional 使用 Lux，Point/Spot/RectArea 使用流明（Lumens）。 */
  readonly intensityUe5: number;
  readonly intensityUnit: 'lux' | 'lumens';
  readonly locationCm?: Vec3;
  readonly directionUe5?: Vec3;
  readonly rangeCm?: number;
  readonly innerConeAngleDeg?: number;
  readonly outerConeAngleDeg?: number;
  readonly castShadows: boolean;
};

export type Ue5BundleCameraPose = {
  readonly locationCm: Vec3;
  readonly targetCm: Vec3;
  readonly forwardUe5: Vec3;
  readonly fovDegrees: number;
  readonly projection: 'perspective' | 'orthographic';
};

export type Ue5BundleRegionView = {
  readonly id: string;
  readonly name: string;
  readonly pose: Ue5BundleCameraPose;
};

export type Ue5BundlePatrolRoute = {
  readonly id: string;
  readonly name: string;
  readonly loop: boolean;
  readonly waypoints: readonly {
    readonly id: string;
    readonly name: string;
    readonly pose: Ue5BundleCameraPose;
    readonly durationSeconds: number;
    readonly dwellSeconds: number;
  }[];
};

export type Ue5BundleGisSection = {
  readonly enabled: boolean;
  readonly origin: {
    readonly longitude: number;
    readonly latitude: number;
    readonly altitudeMeters: number;
    readonly trueNorthOffsetDegrees: number;
  } | null;
  readonly tilesetUrls: readonly {
    readonly id: string;
    readonly name: string;
    readonly url: string;
    readonly visible: boolean;
  }[];
  readonly vectorLayers: readonly {
    readonly id: string;
    readonly name: string;
    readonly filePath: string | null;
    readonly url: string | null;
    readonly visible: boolean;
  }[];
  readonly geofences: readonly {
    readonly id: string;
    readonly name: string;
    readonly verticesCm: readonly Vec3[];
  }[];
};

export type Ue5BundlePixelStreamingDefaults = {
  readonly signalingUrl: string;
  readonly streamId: string;
  readonly fallbackBabylonUrl: string;
  readonly fallbackTimeoutMs: number;
  readonly autoFallbackOnCapacityFull: boolean;
};

export type Ue5SceneBundleManifest = {
  readonly schemaVersion: typeof UE5_SCENE_BUNDLE_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly exporterVersion: string;
  readonly sceneId: string;
  readonly sceneName: string;
  readonly coordinateSystem: {
    readonly source: 'babylon-lh-yup-meters';
    readonly target: 'ue5-lh-zup-centimeters';
    readonly metersToCentimeters: 100;
  };
  readonly environment: {
    readonly modelPath: string;
    readonly transform: Ue5Transform;
    readonly unitScaleToMeters: number;
    readonly naniteEnabled: boolean;
  } | null;
  readonly entities: readonly Ue5BundleEntityEntry[];
  readonly lighting: {
    readonly sun: Ue5BundleLightEntry | null;
    readonly localLights: readonly Ue5BundleLightEntry[];
    readonly skyboxPath: string | null;
    readonly skyboxRotationDeg: number;
    readonly skyLightIntensity: number;
    readonly exposureEv100: number;
    readonly toneMapping: 'aces' | 'pbr-neutral' | 'standard';
  };
  readonly cameras: {
    readonly initialPose: Ue5BundleCameraPose;
    readonly regionViews: readonly Ue5BundleRegionView[];
    readonly patrolRoutes: readonly Ue5BundlePatrolRoute[];
  };
  readonly gis: Ue5BundleGisSection;
  readonly telemetry: {
    readonly mqttEnabled: boolean;
    readonly mqttWsAddress: string;
    readonly subscriptions: readonly Record<string, unknown>[];
    readonly historyReplayEnabled: boolean;
    readonly effectTemplateMap: Readonly<Record<string, string>>;
  };
  readonly pixelStreaming?: Ue5BundlePixelStreamingDefaults;
  readonly assets: readonly Ue5BundleAssetEntry[];
};

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const METERS_TO_CM = 100;

/** 67 种内置 EFF（含 17 基础 + 6 输送箭头 + 44 数字孪生视觉特效）到 UE5 Niagara / 材质 / 蓝图模板的标准映射表。 */
export const BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP: Readonly<Record<string, string>> = Object.freeze({
  // 基础内置 POI 特效（17）
  'alarm-pulse': '/ZendingTwinBridge/Niagara/NS_AlarmPulseRing',
  'warning-beacon': '/ZendingTwinBridge/Niagara/NS_AlarmBeacon',
  'locator-beam': '/ZendingTwinBridge/Niagara/NS_LocatorBeam',
  'radar-scan': '/ZendingTwinBridge/Niagara/NS_RadarScan',
  'fire': '/ZendingTwinBridge/Niagara/NS_Fire',
  'smoke': '/ZendingTwinBridge/Niagara/NS_Smoke',
  'sparks': '/ZendingTwinBridge/Niagara/NS_SparkWeld',
  'steam-leak': '/ZendingTwinBridge/Niagara/NS_SteamVent',
  'gas-leak': '/ZendingTwinBridge/Niagara/NS_GasLeak',
  'water-jet': '/ZendingTwinBridge/Niagara/NS_WaterSpray',
  'pipeline-flow-particles': '/ZendingTwinBridge/Niagara/NS_PipelineFlowParticles',
  'pipeline-flow-arrows': '/ZendingTwinBridge/Niagara/NS_FlowArrow',
  'moving-double-arrow': '/ZendingTwinBridge/Niagara/NS_MovingDoubleArrow',
  'cargo-target-frame': '/ZendingTwinBridge/Materials/MI_CargoTargetFrame',
  'conveyor-direction': '/ZendingTwinBridge/Niagara/NS_ConveyorDirection',
  'evacuation-route': '/ZendingTwinBridge/Niagara/NS_EvacuationRoute',
  'light-wall-fence': '/ZendingTwinBridge/Materials/MI_LightWallFence',
  // 输送方向箭头系列（6）
  'conveyor-arrow-single': '/ZendingTwinBridge/Materials/MI_ConveyorArrowSingle',
  'conveyor-arrow-chevron': '/ZendingTwinBridge/Materials/MI_ConveyorArrowChevron',
  'conveyor-arrow-segmented': '/ZendingTwinBridge/Materials/MI_ConveyorArrowSegmented',
  'conveyor-arrow-ribbon': '/ZendingTwinBridge/Materials/MI_ConveyorArrowRibbon',
  'conveyor-arrow-double': '/ZendingTwinBridge/Materials/MI_ConveyorArrowDouble',
  'conveyor-arrow-speed': '/ZendingTwinBridge/Materials/MI_ConveyorArrowSpeed',
  // 数字孪生视觉特效（44）
  'model-color': '/ZendingTwinBridge/Materials/MI_ModelAlarmTint',
  'model-flash': '/ZendingTwinBridge/Materials/MI_ModelFlashHighlight',
  'alarm-icon': '/ZendingTwinBridge/Blueprints/BP_AlarmFloatingIcon',
  'alarm-zone': '/ZendingTwinBridge/Materials/MI_AlarmGroundZone',
  'alarm-label': '/ZendingTwinBridge/Blueprints/BP_AlarmFloatingCard',
  'alarm-route': '/ZendingTwinBridge/Niagara/NS_AlarmRouteGuide',
  'model-outline': '/ZendingTwinBridge/Materials/MI_ModelOutline',
  'model-edges': '/ZendingTwinBridge/Materials/MI_ModelEdgesGlow',
  'model-emissive': '/ZendingTwinBridge/Materials/MI_ModelEmissiveGlow',
  'model-scan': '/ZendingTwinBridge/Materials/MI_BuildingScanSweep',
  'height-gradient': '/ZendingTwinBridge/Materials/MI_HeightGradient',
  'hologram': '/ZendingTwinBridge/Materials/MI_ModelHologram',
  'xray': '/ZendingTwinBridge/Materials/MI_ModelXRay',
  'dissolve': '/ZendingTwinBridge/Materials/MI_ModelDissolveGrowth',
  'boundary-flow': '/ZendingTwinBridge/Materials/MI_BoundaryFlow',
  'area-fill': '/ZendingTwinBridge/Materials/MI_AreaFillOverlay',
  'ripple-ring': '/ZendingTwinBridge/Niagara/NS_RippleRing',
  'breathing-ring': '/ZendingTwinBridge/Niagara/NS_BreathingRing',
  'radar-sector': '/ZendingTwinBridge/Materials/MI_RadarSector',
  'light-pillar': '/ZendingTwinBridge/Niagara/NS_LightPillar',
  'energy-dome': '/ZendingTwinBridge/Materials/MI_EnergyDome',
  'glow-strip': '/ZendingTwinBridge/Materials/MI_GlowStrip',
  'flow-path': '/ZendingTwinBridge/Niagara/NS_FlowPath',
  'flow-arrows': '/ZendingTwinBridge/Niagara/NS_FlowArrow',
  'fly-line': '/ZendingTwinBridge/Niagara/NS_FlyLine',
  'motion-trail': '/ZendingTwinBridge/Niagara/NS_MotionTrail',
  'path-reveal': '/ZendingTwinBridge/Niagara/NS_PathReveal',
  'pipe-flow': '/ZendingTwinBridge/Niagara/NS_PipeFlow',
  'heatmap': '/ZendingTwinBridge/Materials/MI_HeatMapOverlay',
  'region-level': '/ZendingTwinBridge/Materials/MI_RegionLevelOverlay',
  'data-bars': '/ZendingTwinBridge/Blueprints/BP_DataBars3D',
  'camera-frustum': '/ZendingTwinBridge/Materials/MI_CameraFrustum',
  'floor-expand': '/ZendingTwinBridge/Blueprints/BP_FloorExpandController',
  'explode': '/ZendingTwinBridge/Blueprints/BP_ModelExplodeController',
  'clip-section': '/ZendingTwinBridge/Materials/MI_ClipSectionPlane',
  'roof-fade': '/ZendingTwinBridge/Materials/MI_RoofFade',
  'target-follow': '/ZendingTwinBridge/Blueprints/BP_TargetFollowCamera',
  'environment-fog': '/ZendingTwinBridge/Blueprints/BP_ExponentialHeightFog',
  'rain': '/ZendingTwinBridge/Niagara/NS_WeatherRain',
  'snow': '/ZendingTwinBridge/Niagara/NS_WeatherSnow',
  'smoke-plume': '/ZendingTwinBridge/Niagara/NS_SmokePlume',
  'flame': '/ZendingTwinBridge/Niagara/NS_FireSmoke',
  'day-night': '/ZendingTwinBridge/Blueprints/BP_DayNightCycle',
  'water-surface': '/ZendingTwinBridge/Materials/MI_WaterSurfaceRipple',
  // 向后兼容旧别名与兜底
  'warning-halo': '/ZendingTwinBridge/Niagara/NS_WarningHalo',
  'alarm-beacon': '/ZendingTwinBridge/Niagara/NS_AlarmBeacon',
  'electronic-fence': '/ZendingTwinBridge/Materials/MI_ElectronicFence',
  'default': '/ZendingTwinBridge/Niagara/NS_GenericPoiEffect',
});

/** 校验导出包内相对资产路径，严禁绝对路径、驱动器盘符、反斜杠或 .. 目录穿越。 */
export function assertSafeUe5BundleRelativePath(relativePath: string): string {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw new Error('UE5 场景包资源路径不能为空。');
  }
  const normalized = relativePath.trim();
  if (
    normalized.includes('\\')
    || normalized.startsWith('/')
    || /^[a-zA-Z]:/.test(normalized)
    || normalized.includes('\0')
  ) {
    throw new Error(`UE5 场景包资源路径非法：${relativePath}`);
  }
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error(`UE5 场景包资源路径存在目录穿越或空段：${relativePath}`);
    }
  }
  return normalized;
}

/** Babylon（左手 Y-up 米）位置 → UE5（左手 Z-up 厘米）位置。 */
export function babylonPositionToUe5(pos: Vec3): Vec3 {
  return {
    x: pos.z * METERS_TO_CM,
    y: pos.x * METERS_TO_CM,
    z: pos.y * METERS_TO_CM,
  };
}

/** UE5（左手 Z-up 厘米）位置 → Babylon（左手 Y-up 米）位置。 */
export function ue5PositionToBabylon(posCm: Vec3): Vec3 {
  return {
    x: posCm.y / METERS_TO_CM,
    y: posCm.z / METERS_TO_CM,
    z: posCm.x / METERS_TO_CM,
  };
}

/** Babylon 缩放 → UE5 缩放（保持各几何局部轴一一对应）。 */
export function babylonScaleToUe5(scale: Vec3): Vec3 {
  return { x: scale.z, y: scale.x, z: scale.y };
}

/** UE5 缩放 → Babylon 缩放。 */
export function ue5ScaleToBabylon(scale: Vec3): Vec3 {
  return { x: scale.y, y: scale.z, z: scale.x };
}

/** Babylon 单位方向向量 → UE5 单位方向向量。 */
export function babylonDirectionToUe5(dir: Vec3): Vec3 {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (!Number.isFinite(len) || len <= 1e-12) return { x: 1, y: 0, z: 0 };
  return { x: dir.z / len, y: dir.x / len, z: dir.y / len };
}

/** UE5 单位方向向量 → Babylon 单位方向向量。 */
export function ue5DirectionToBabylon(dir: Vec3): Vec3 {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (!Number.isFinite(len) || len <= 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: dir.y / len, y: dir.z / len, z: dir.x / len };
}

/** 归一化四元数（保证单位长度与 w >= 0 规范表示）。 */
export function normalizeQuaternion(q: Quat): Quat {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(len) || len <= 1e-12) return { x: 0, y: 0, z: 0, w: 1 };
  const sign = q.w < 0 ? -1 : 1;
  return {
    x: (q.x / len) * sign,
    y: (q.y / len) * sign,
    z: (q.z / len) * sign,
    w: (q.w / len) * sign,
  };
}

/**
 * 将 Babylon 欧拉角（弧度制，遵循 Babylon.js Quaternion.RotationYawPitchRoll(yaw=y, pitch=x, roll=z) 内在 YXZ 顺序）
 * 转换为单位四元数。
 */
export function babylonEulerRadiansToQuaternion(eulerRad: Vec3): Quat {
  const halfRoll = eulerRad.z * 0.5;
  const halfPitch = eulerRad.x * 0.5;
  const halfYaw = eulerRad.y * 0.5;
  const sr = Math.sin(halfRoll), cr = Math.cos(halfRoll);
  const sp = Math.sin(halfPitch), cp = Math.cos(halfPitch);
  const sy = Math.sin(halfYaw), cy = Math.cos(halfYaw);
  return normalizeQuaternion({
    x: cy * sp * cr + sy * cp * sr,
    y: sy * cp * cr - cy * sp * sr,
    z: cy * cp * sr - sy * sp * cr,
    w: cy * cp * cr + sy * sp * sr,
  });
}

/**
 * 将 Babylon 四元数通过偶置换相似变换 P R_bab P^T 映射至 UE5 FQuat。
 * 因 P = [[0,0,1],[1,0,0],[0,1,0]] 满足 det(P) = +1，旋转轴直接循环映射 (x,y,z) -> (z,x,y) 且手性与符号严格守恒。
 */
export function babylonQuaternionToUe5Quaternion(q: Quat): Quat {
  return normalizeQuaternion({ x: q.z, y: q.x, z: q.y, w: q.w });
}

/** UE5 FQuat 逆映射回 Babylon 四元数。 */
export function ue5QuaternionToBabylonQuaternion(q: Quat): Quat {
  return normalizeQuaternion({ x: q.y, y: q.z, z: q.x, w: q.w });
}

/** 使用标准四元数共轭公式 v' = q * v * q^* 旋转 3D 向量（与 Babylon 与 UE5 FQuat::RotateVector 完全一致）。 */
export function rotateVectorByQuaternion(v: Vec3, q: Quat): Vec3 {
  const nq = normalizeQuaternion(q);
  const tx = 2 * (nq.y * v.z - nq.z * v.y);
  const ty = 2 * (nq.z * v.x - nq.x * v.z);
  const tz = 2 * (nq.x * v.y - nq.y * v.x);
  return {
    x: v.x + nq.w * tx + (nq.y * tz - nq.z * ty),
    y: v.y + nq.w * ty + (nq.z * tx - nq.x * tz),
    z: v.z + nq.w * tz + (nq.x * ty - nq.y * tx),
  };
}

/** 将 UE5 FRotator（Pitch, Yaw, Roll 角度制）按官方 FRotator::Quaternion() 精确转为 FQuat。 */
export function ue5RotatorToQuaternion(rot: Ue5Rotator): Quat {
  const hp = (rot.pitch * DEG_TO_RAD) * 0.5;
  const hy = (rot.yaw * DEG_TO_RAD) * 0.5;
  const hr = (rot.roll * DEG_TO_RAD) * 0.5;
  const sp = Math.sin(hp), cp = Math.cos(hp);
  const sy = Math.sin(hy), cy = Math.cos(hy);
  const sr = Math.sin(hr), cr = Math.cos(hr);
  return normalizeQuaternion({
    x: cr * sp * sy - sr * cp * cy,
    y: -cr * sp * cy - sr * cp * sy,
    z: cr * cp * sy - sr * sp * cy,
    w: cr * cp * cy + sr * sp * sy,
  });
}

/** 将 UE5 FQuat 按官方 FQuat::Rotator() 精确反解为 FRotator（含万向锁奇异点稳定处理）。 */
export function ue5QuaternionToRotator(q: Quat): Ue5Rotator {
  const nq = normalizeQuaternion(q);
  const { x, y, z, w } = nq;
  const singularityTest = z * x - w * y;
  const yawY = 2 * (w * z + x * y);
  const yawX = 1 - 2 * (y * y + z * z);
  const SINGULARITY_THRESHOLD = 0.4999995;

  if (singularityTest < -SINGULARITY_THRESHOLD) {
    const yaw = Math.atan2(yawY, yawX) * RAD_TO_DEG;
    const roll = normalizeAngleDeg(-yaw - 2 * Math.atan2(x, w) * RAD_TO_DEG);
    return { pitch: -90, yaw: normalizeAngleDeg(yaw), roll };
  }
  if (singularityTest > SINGULARITY_THRESHOLD) {
    const yaw = Math.atan2(yawY, yawX) * RAD_TO_DEG;
    const roll = normalizeAngleDeg(yaw - 2 * Math.atan2(x, w) * RAD_TO_DEG);
    return { pitch: 90, yaw: normalizeAngleDeg(yaw), roll };
  }

  const pitch = Math.asin(Math.max(-1, Math.min(1, 2 * singularityTest))) * RAD_TO_DEG;
  const yaw = Math.atan2(yawY, yawX) * RAD_TO_DEG;
  const roll = Math.atan2(-2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) * RAD_TO_DEG;
  return {
    pitch: cleanZero(pitch),
    yaw: normalizeAngleDeg(yaw),
    roll: normalizeAngleDeg(roll),
  };
}

/** 一步完成 Babylon Transform (position米, rotation弧度YXZ, scale) → UE5 Transform。 */
export function babylonTransformToUe5(transform: {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}): Ue5Transform {
  const qBab = babylonEulerRadiansToQuaternion(transform.rotation);
  const qUe = babylonQuaternionToUe5Quaternion(qBab);
  return {
    locationCm: babylonPositionToUe5(transform.position),
    rotationDeg: ue5QuaternionToRotator(qUe),
    quaternion: qUe,
    scale: babylonScaleToUe5(transform.scale),
  };
}

/** 由 Babylon ArcRotateCamera 轨道参数 (alpha, beta, radius, target) 换算为 UE5 相机位置与朝向。 */
export function babylonArcRotatePoseToUe5Camera(pose: {
  alpha: number;
  beta: number;
  radius: number;
  target: Vec3;
  fovRadians?: number;
  projection?: 'perspective' | 'orthographic';
}): Ue5BundleCameraPose {
  const safeRadius = Number.isFinite(pose.radius) && pose.radius > 0 ? pose.radius : 12;
  const safeBeta = Number.isFinite(pose.beta) ? pose.beta : Math.PI / 3;
  const safeAlpha = Number.isFinite(pose.alpha) ? pose.alpha : -Math.PI / 2;
  const sinBeta = Math.sin(safeBeta);
  const camBab: Vec3 = {
    x: pose.target.x + safeRadius * sinBeta * Math.cos(safeAlpha),
    y: pose.target.y + safeRadius * Math.cos(safeBeta),
    z: pose.target.z + safeRadius * sinBeta * Math.sin(safeAlpha),
  };
  const forwardBab: Vec3 = {
    x: pose.target.x - camBab.x,
    y: pose.target.y - camBab.y,
    z: pose.target.z - camBab.z,
  };
  return {
    locationCm: babylonPositionToUe5(camBab),
    targetCm: babylonPositionToUe5(pose.target),
    forwardUe5: babylonDirectionToUe5(forwardBab),
    fovDegrees: Number.isFinite(pose.fovRadians) ? Math.round((pose.fovRadians! * RAD_TO_DEG) * 100) / 100 : 45.84,
    projection: pose.projection === 'orthographic' ? 'orthographic' : 'perspective',
  };
}

/** 根据太阳方位角与高度角（角度制）计算 UE5 方向光照射方向向量（从太阳指向地面）。 */
export function babylonSunAnglesToUe5Direction(azimuthDegrees: number, elevationDegrees: number): Vec3 {
  const az = azimuthDegrees * DEG_TO_RAD;
  const el = elevationDegrees * DEG_TO_RAD;
  const cosEl = Math.cos(el);
  // Babylon 中太阳位于 (+cosEl*sinAz, +sinEl, +cosEl*cosAz)，光照方向取反指向地面
  const dirBab: Vec3 = {
    x: -cosEl * Math.sin(az),
    y: -Math.sin(el),
    z: -cosEl * Math.cos(az),
  };
  return babylonDirectionToUe5(dirBab);
}

/** 脱敏 MQTT 浏览器地址：绝不允许导出内嵌用户名/密码或敏感 query 参数。 */
export function sanitizeUe5MqttAddress(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/')) return trimmed.split(/[?#]/, 1)[0];
  try {
    const url = new URL(trimmed);
    if (!['ws:', 'wss:', 'mqtt:', 'mqtts:'].includes(url.protocol)) return '';
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export type BuildUe5ManifestOptions = {
  exporterVersion?: string;
  exportedAt?: string;
  assetPathResolver?: (sourcePathOrUrl: string) => string | null;
  assets?: readonly Ue5BundleAssetEntry[];
  pixelStreaming?: Ue5BundlePixelStreamingDefaults;
};

type JsonRecord = Record<string, unknown>;
const asObj = (v: unknown): JsonRecord => (v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonRecord) : {});
const asNum = (v: unknown, fb = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
const asStr = (v: unknown, fb = ''): string => (typeof v === 'string' ? v.trim() : fb);
const asVec3 = (v: unknown, fb: Vec3): Vec3 => {
  const o = asObj(v);
  return { x: asNum(o.x, fb.x), y: asNum(o.y, fb.y), z: asNum(o.z, fb.z) };
};

/**
 * 将 ZENDING SceneDocument 纯内存对象转换为标准 UE5 Scene Bundle 清单（schemaVersion: 1）。
 * - 严格保留全部实体身份（entityId/assetCode/deviceType）、静态/动态分流、光照、相机/巡检、GIS 与脱敏遥测；
 * - 所有资源相对路径均经过 assertSafeUe5BundleRelativePath 防目录穿越校验。
 */
export function buildUe5SceneBundleManifest(
  sceneDocInput: unknown,
  options: BuildUe5ManifestOptions = {},
): Ue5SceneBundleManifest {
  const root = asObj(sceneDocInput);
  const scene = root.scene && typeof root.scene === 'object' && !Array.isArray(root.scene)
    ? asObj(root.scene)
    : root;

  const resolveAsset = (sourcePath?: unknown, sourceUrl?: unknown): string | null => {
    if (!options.assetPathResolver) return null;
    for (const candidate of [asStr(sourcePath), asStr(sourceUrl)]) {
      if (!candidate) continue;
      const mapped = options.assetPathResolver(candidate);
      if (mapped) return assertSafeUe5BundleRelativePath(mapped);
    }
    return null;
  };

  const sceneSettings = asObj(scene.sceneSettings);
  const entitiesRecord = asObj(scene.entities);
  const entityIds = Array.isArray(scene.entityIds)
    ? scene.entityIds.filter((id): id is string => typeof id === 'string')
    : Object.keys(entitiesRecord);

  // 1. 环境模型（SceneEnvironmentTransform.scale 为标量 number，兼容历史 Vec3 写法）
  let environment: Ue5SceneBundleManifest['environment'] = null;
  const rawEnv = asObj(sceneSettings.environment);
  const envVariants = Array.isArray(rawEnv.variants) ? rawEnv.variants.map(asObj) : [];
  if (envVariants.length > 0) {
    const activeUrl = asStr(rawEnv.activeVariantUrl);
    const chosen = envVariants.find((v) => asStr(v.sourceUrl) === activeUrl) ?? envVariants[0];
    const envPath = resolveAsset(chosen.sourcePath, chosen.sourceUrl);
    if (envPath) {
      const envTransform = asObj(rawEnv.transform);
      const rawEnvScale = envTransform.scale;
      const envScaleVec: Vec3 = typeof rawEnvScale === 'number' && Number.isFinite(rawEnvScale) && rawEnvScale > 0
        ? { x: rawEnvScale, y: rawEnvScale, z: rawEnvScale }
        : asVec3(rawEnvScale, { x: 1, y: 1, z: 1 });
      environment = {
        modelPath: envPath,
        transform: babylonTransformToUe5({
          position: asVec3(envTransform.position, { x: 0, y: 0, z: 0 }),
          rotation: asVec3(envTransform.rotation, { x: 0, y: 0, z: 0 }),
          scale: envScaleVec,
        }),
        unitScaleToMeters: asNum(chosen.unitScaleToMeters ?? rawEnv.unitScaleToMeters, 1),
        naniteEnabled: true,
      };
    }
  }

  // 2. 场景实体 + 局部灯光 + 巡检路线 + 实体天空盒 + 光墙电子围栏
  const entities: Ue5BundleEntityEntry[] = [];
  const localLights: Ue5BundleLightEntry[] = [];
  const patrolRoutes: Ue5BundlePatrolRoute[] = [];
  const geofences: Array<{ readonly id: string; readonly name: string; readonly verticesCm: readonly Vec3[] }> = [];
  let entitySkybox: { sourcePath: unknown; sourceUrl: unknown; rotationDegrees: number; intensity: number } | null = null;

  for (const entityId of entityIds) {
    const entity = asObj(entitiesRecord[entityId]);
    if (!Object.keys(entity).length) continue;
    const components = asObj(entity.components);
    const rawTransform = asObj(components.transform);
    const rawPos = asVec3(rawTransform.position, { x: 0, y: 0, z: 0 });
    const rawRot = asVec3(rawTransform.rotation, { x: 0, y: 0, z: 0 });
    const rawScale = asVec3(rawTransform.scale, { x: 1, y: 1, z: 1 });
    const transform = babylonTransformToUe5({
      position: rawPos,
      rotation: rawRot,
      scale: rawScale,
    });

    // 新版场景天空盒以实体 components.skybox 存储（优先级高于旧 sceneSettings.skybox）
    const skyboxComp = asObj(components.skybox);
    if (!entitySkybox && Object.keys(skyboxComp).length > 0) {
      const rotDeg = ((rawRot.y * RAD_TO_DEG) % 360 + 360) % 360;
      entitySkybox = {
        sourcePath: skyboxComp.sourcePath,
        sourceUrl: skyboxComp.sourceUrl,
        rotationDegrees: Number(rotDeg.toFixed(4)),
        intensity: asNum(skyboxComp.intensity, 1),
      };
    }

    const lightComp = asObj(components.light);
    if (Object.keys(lightComp).length > 0) {
      const kindRaw = asStr(lightComp.lightKind, 'point');
      if (kindRaw !== 'hemispheric') {
        const kind: Ue5BundleLightEntry['kind'] =
          kindRaw === 'spot' ? 'spot'
          : (kindRaw === 'rectArea' || kindRaw === 'rect-area') ? 'rect-area'
          : kindRaw === 'directional' ? 'directional'
          : 'point';
        const intensityBab = asNum(lightComp.intensity, 1);
        const outerConeDeg = typeof lightComp.angle === 'number' && Number.isFinite(lightComp.angle)
          ? Math.round((lightComp.angle * RAD_TO_DEG) * 100) / 100
          : asNum(lightComp.angleDegrees, 45);
        const innerConeDeg = typeof lightComp.innerAngleDegrees === 'number' && Number.isFinite(lightComp.innerAngleDegrees)
          ? lightComp.innerAngleDegrees
          : Math.round(outerConeDeg * 0.6 * 100) / 100;
        // Babylon 聚光灯/方向光默认沿局部 -Y 向下照射，经实体四元数变换后映射为 UE5 单位方向向量
        const localLightDirBab = rotateVectorByQuaternion({ x: 0, y: -1, z: 0 }, babylonEulerRadiansToQuaternion(rawRot));
        const directionUe5 = (kind === 'directional' || kind === 'spot' || kind === 'rect-area')
          ? babylonDirectionToUe5(localLightDirBab)
          : undefined;
        localLights.push({
          id: entityId,
          name: asStr(entity.name, entityId),
          kind,
          colorHex: asStr(lightComp.color, '#ffffff'),
          intensityUe5: kind === 'directional'
            ? Math.round(intensityBab * 10 * 100) / 100
            : Math.round(intensityBab * 800 * 100) / 100,
          intensityUnit: kind === 'directional' ? 'lux' : 'lumens',
          locationCm: transform.locationCm,
          ...(directionUe5 ? { directionUe5 } : {}),
          rangeCm: asNum(lightComp.range, 20) * METERS_TO_CM,
          ...(kind === 'spot' ? {
            innerConeAngleDeg: innerConeDeg,
            outerConeAngleDeg: outerConeDeg,
          } : {}),
          castShadows: lightComp.castShadows === true,
        });
      }
    }

    const patrolComp = asObj(components.autoPatrol);
    if (Object.keys(patrolComp).length > 0 && Array.isArray(patrolComp.waypoints)) {
      const playbackMode = asStr(patrolComp.playbackMode);
      const loop = patrolComp.loop === true || playbackMode === 'loop' || playbackMode === 'ping-pong';
      const waypoints = patrolComp.waypoints.map((wpRaw, idx) => {
        const wp = asObj(wpRaw);
        // 真实 AutoPatrolWaypoint.pose 保存相机轨道位姿，兼容旧测试简写 wp.camera
        const cam = Object.keys(asObj(wp.pose)).length > 0 ? asObj(wp.pose) : asObj(wp.camera);
        return {
          id: asStr(wp.id, `${entityId}-wp-${idx + 1}`),
          name: asStr(wp.name, `航点 ${idx + 1}`),
          pose: babylonArcRotatePoseToUe5Camera({
            alpha: asNum(cam.alpha, -Math.PI / 2),
            beta: asNum(cam.beta, Math.PI / 3),
            radius: asNum(cam.radius, 12),
            target: asVec3(cam.target, { x: 0, y: 0, z: 0 }),
          }),
          durationSeconds: asNum(wp.travelDurationSeconds ?? wp.durationSeconds, 3),
          dwellSeconds: asNum(wp.dwellSeconds, 1),
        };
      });
      patrolRoutes.push({
        id: entityId,
        name: asStr(entity.name, entityId),
        loop,
        waypoints,
      });
    }

    const modelAsset = asObj(components.modelAsset);
    const hasModel = Object.keys(modelAsset).length > 0;
    const telemetryBinding = Object.keys(asObj(components.telemetryBinding)).length > 0
      ? asObj(components.telemetryBinding)
      : null;
    const clickEventBinding = Object.keys(asObj(components.clickEventBinding)).length > 0
      ? asObj(components.clickEventBinding)
      : null;
    const poiEffect = asObj(components.poiEffect);
    // 真实 PoiEffectComponent 字段为 effectKind，兼容旧别名 effectType / presetId
    const effectTypeKey = asStr(poiEffect.effectKind || poiEffect.effectType || poiEffect.presetId);
    const niagaraEffectTemplate = effectTypeKey
      ? (BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP[effectTypeKey] ?? BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP.default)
      : null;

    // 导出光墙围栏（light-wall-fence）多边形为 UE5 电子围栏顶点（厘米）
    if (effectTypeKey === 'light-wall-fence') {
      const lightWall = asObj(poiEffect.lightWall);
      if (Array.isArray(lightWall.points) && lightWall.points.length >= 3) {
        const qBab = babylonEulerRadiansToQuaternion(rawRot);
        const verticesCm: Vec3[] = [];
        for (const ptRaw of lightWall.points) {
          const pt = asObj(ptRaw);
          if (typeof pt.x !== 'number' || typeof pt.z !== 'number' || !Number.isFinite(pt.x) || !Number.isFinite(pt.z)) {
            continue;
          }
          const localBab: Vec3 = {
            x: pt.x * rawScale.x,
            y: 0,
            z: pt.z * rawScale.z,
          };
          const rotated = rotateVectorByQuaternion(localBab, qBab);
          verticesCm.push(babylonPositionToUe5({
            x: rotated.x + rawPos.x,
            y: rotated.y + rawPos.y,
            z: rotated.z + rawPos.z,
          }));
        }
        if (verticesCm.length >= 3) {
          geofences.push({
            id: entityId,
            name: asStr(entity.name, entityId),
            verticesCm,
          });
        }
      }
    }

    const hasScripts = Array.isArray(modelAsset.scriptAssets) && modelAsset.scriptAssets.length > 0;
    const isDynamic = Boolean(
      telemetryBinding
      || hasScripts
      || Object.keys(asObj(components.modelGenerator)).length > 0
      || Object.keys(asObj(components.deviceSpawner)).length > 0
      || Object.keys(asObj(components.paintingLineGenerator)).length > 0,
    );

    if (hasModel || telemetryBinding || clickEventBinding || niagaraEffectTemplate) {
      const modelPath = hasModel ? resolveAsset(modelAsset.sourcePath, modelAsset.sourceUrl) : null;
      const assetCode = asStr(modelAsset.assetCode) || asStr(entity.assetCode) || null;
      const deviceType = asStr(modelAsset.deviceType) || asStr(telemetryBinding?.deviceType) || null;
      entities.push({
        entityId,
        name: asStr(entity.name, entityId),
        parentId: typeof entity.parentId === 'string' && entity.parentId ? entity.parentId : null,
        assetCode,
        deviceType,
        mobility: isDynamic ? 'Movable' : 'Static',
        naniteEnabled: !isDynamic && Boolean(modelPath),
        visible: entity.visible !== false,
        transform,
        modelPath,
        unitScaleToMeters: asNum(modelAsset.unitScaleToMeters, 1),
        clickEventBinding,
        telemetryBinding,
        niagaraEffectTemplate,
      });
    }
  }

  // 3. 光照与天空盒（优先实体天空盒，回退 sceneSettings.skybox）
  const lightingCfg = asObj(sceneSettings.lighting);
  const mainLight = asObj(lightingCfg.main);
  const appearanceCfg = asObj(sceneSettings.appearance);
  const skyboxCfg = asObj(sceneSettings.skybox);
  const skyboxPath = entitySkybox
    ? resolveAsset(entitySkybox.sourcePath, entitySkybox.sourceUrl)
    : resolveAsset(skyboxCfg.sourcePath, skyboxCfg.sourceUrl);
  const skyboxRotationDeg = entitySkybox
    ? entitySkybox.rotationDegrees
    : asNum(skyboxCfg.rotationDegrees, 0);
  const sun: Ue5BundleLightEntry | null = mainLight.enabled === false
    ? null
    : {
        id: 'sun-main',
        name: 'ManagedSunDirectionalLight',
        kind: 'directional',
        colorHex: asStr(mainLight.color, '#fff4e5'),
        intensityUe5: Math.round(asNum(mainLight.intensity, 1.05) * 10 * 100) / 100,
        intensityUnit: 'lux',
        directionUe5: babylonSunAnglesToUe5Direction(
          asNum(mainLight.azimuthDegrees, 56),
          asNum(mainLight.elevationDegrees, 63),
        ),
        castShadows: asObj(lightingCfg.shadows).enabled !== false,
      };
  const rawToneMapping = asStr(appearanceCfg.toneMappingType, 'aces');
  const toneMapping: 'aces' | 'pbr-neutral' | 'standard' =
    rawToneMapping === 'pbr-neutral' || rawToneMapping === 'standard' ? rawToneMapping : 'aces';

  // 4. 初始视角与区域视角（真实 SceneCameraSettings.savedProjection 与 SceneRegionView.camera.savedPose）
  const cameraCfg = asObj(sceneSettings.camera);
  const savedPose = asObj(cameraCfg.savedPose);
  const initialProjection = asStr(cameraCfg.savedProjection || cameraCfg.projection);
  const initialPose = babylonArcRotatePoseToUe5Camera({
    alpha: asNum(savedPose.alpha, -Math.PI / 2),
    beta: asNum(savedPose.beta, Math.PI / 3),
    radius: asNum(savedPose.radius, 18),
    target: asVec3(savedPose.target, { x: 0, y: 0, z: 0 }),
    projection: initialProjection === 'orthographic' ? 'orthographic' : 'perspective',
  });
  const rawRegionViews = Array.isArray(sceneSettings.regionViews) ? sceneSettings.regionViews.map(asObj) : [];
  const regionViews: Ue5BundleRegionView[] = rawRegionViews.map((rv, idx) => {
    const rvCam = asObj(rv.camera);
    const rvSavedPose = asObj(rvCam.savedPose);
    const pose = Object.keys(rvSavedPose).length > 0
      ? rvSavedPose
      : Object.keys(asObj(rv.pose)).length > 0
        ? asObj(rv.pose)
        : rvCam;
    const rvProjection = asStr(rvCam.savedProjection || rv.projection);
    return {
      id: asStr(rv.id, `region-view-${idx + 1}`),
      name: asStr(rv.name, `区域视角 ${idx + 1}`),
      pose: babylonArcRotatePoseToUe5Camera({
        alpha: asNum(pose.alpha, -Math.PI / 2),
        beta: asNum(pose.beta, Math.PI / 3),
        radius: asNum(pose.radius, 14),
        target: asVec3(pose.target, { x: 0, y: 0, z: 0 }),
        projection: rvProjection === 'orthographic' ? 'orthographic' : 'perspective',
      }),
    };
  });

  // 5. GIS（真实 SceneGisConfig.anchor + northYawDegrees，兼容 origin + trueNorthOffsetDegrees）
  const gisCfg = asObj(sceneSettings.gis);
  const gisEnabled = gisCfg.enabled === true;
  const gisAnchor = Object.keys(asObj(gisCfg.anchor)).length > 0 ? asObj(gisCfg.anchor) : asObj(gisCfg.origin);
  const tilesetLayers = Array.isArray(gisCfg.tilesetLayers)
    ? gisCfg.tilesetLayers.map((raw, idx) => {
        const layer = asObj(raw);
        return {
          id: asStr(layer.id, `tileset-${idx + 1}`),
          name: asStr(layer.name, `3D Tiles ${idx + 1}`),
          url: asStr(layer.publishedUrl) || asStr(layer.url),
          visible: layer.visible !== false,
        };
      }).filter((item) => Boolean(item.url))
    : [];
  const vectorLayers = Array.isArray(gisCfg.vectorLayers)
    ? gisCfg.vectorLayers.map((raw, idx) => {
        const layer = asObj(raw);
        const sourceKind = asStr(layer.sourceKind);
        const filePath = sourceKind === 'url' ? null : resolveAsset(layer.sourcePath, layer.sourceUrl);
        const remoteUrl = asStr(layer.publishedUrl)
          || asStr(layer.url)
          || (sourceKind === 'url' ? asStr(layer.sourceUrl) : '')
          || null;
        return {
          id: asStr(layer.id, `vector-${idx + 1}`),
          name: asStr(layer.name, `GeoJSON ${idx + 1}`),
          filePath,
          url: remoteUrl,
          visible: layer.visible !== false,
        };
      })
    : [];

  // 6. 遥测配置（严格脱敏）
  const mqttCfg = asObj(scene.mqttConfig);
  const historyCfg = asObj(sceneSettings.historyReplay);
  const subscriptions = Array.isArray(mqttCfg.subscriptions)
    ? mqttCfg.subscriptions.filter((item): item is JsonRecord => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    : [];

  return {
    schemaVersion: UE5_SCENE_BUNDLE_SCHEMA_VERSION,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    exporterVersion: options.exporterVersion ?? '1.0.0',
    sceneId: asStr(scene.id, 'untitled-scene'),
    sceneName: asStr(scene.name, 'Untitled Scene'),
    coordinateSystem: {
      source: 'babylon-lh-yup-meters',
      target: 'ue5-lh-zup-centimeters',
      metersToCentimeters: 100,
    },
    environment,
    entities,
    lighting: {
      sun,
      localLights,
      skyboxPath,
      skyboxRotationDeg,
      skyLightIntensity: asNum(lightingCfg.environmentIntensity, 1),
      exposureEv100: Math.round(Math.log2(Math.max(0.1, asNum(appearanceCfg.exposure, 1))) * 1000) / 1000,
      toneMapping,
    },
    cameras: {
      initialPose,
      regionViews,
      patrolRoutes,
    },
    gis: {
      enabled: gisEnabled,
      origin: gisEnabled
        ? {
            longitude: asNum(gisAnchor.longitude, 0),
            latitude: asNum(gisAnchor.latitude, 0),
            altitudeMeters: asNum(gisAnchor.altitudeMeters, 0),
            trueNorthOffsetDegrees: asNum(gisAnchor.northYawDegrees ?? gisAnchor.trueNorthOffsetDegrees, 0),
          }
        : null,
      tilesetUrls: tilesetLayers,
      vectorLayers,
      geofences,
    },
    telemetry: {
      mqttEnabled: mqttCfg.enabled === true,
      mqttWsAddress: sanitizeUe5MqttAddress(mqttCfg.address),
      subscriptions,
      historyReplayEnabled: historyCfg.enabled === true,
      effectTemplateMap: BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP,
    },
    ...(options.pixelStreaming ? { pixelStreaming: options.pixelStreaming } : {}),
    assets: (options.assets ?? []).map((asset) => ({
      ...asset,
      relativePath: assertSafeUe5BundleRelativePath(asset.relativePath),
    })),
  };
}

/** 校验本机 UE5 引擎可执行路径（UnrealEditor-Cmd.exe / UnrealEditor-Cmd），拒绝相对路径或注入字符。 */
export function validateUe5EngineExecutablePath(candidate: unknown): string {
  if (typeof candidate !== 'string' || candidate.length > 4096 || candidate.includes('\0')) {
    throw new Error('UE5 引擎路径格式不正确。');
  }
  const normalized = candidate.trim();
  const isAbs = /^(?:[a-zA-Z]:[\\/]|\/)/.test(normalized);
  const baseName = normalized.split(/[\\/]/).pop() ?? '';
  if (!isAbs || !/^UnrealEditor-Cmd(?:\.exe)?$/i.test(baseName)) {
    throw new Error('请选择 UE 5.4+ 的完整可执行文件路径（UnrealEditor-Cmd.exe 或 UnrealEditor-Cmd）。');
  }
  return normalized;
}

/** 校验解析出的 UE5 主次版本号是否满足 >= 5.4。 */
export function isSupportedUe5EngineVersion(versionString: string): boolean {
  const match = /(\d+)\.(\d+)/.exec(versionString);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > UE5_MIN_SUPPORTED_MAJOR
    || (major === UE5_MIN_SUPPORTED_MAJOR && minor >= UE5_MIN_SUPPORTED_MINOR);
}

function normalizeAngleDeg(angle: number): number {
  let a = ((angle % 360) + 360) % 360;
  if (a > 180) a -= 360;
  return cleanZero(a);
}

function cleanZero(value: number): number {
  return Math.abs(value) < 1e-9 ? 0 : value;
}
