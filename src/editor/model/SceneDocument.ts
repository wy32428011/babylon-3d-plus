import { modelDeviceTypeField } from '../../../electron/shared/modelDeviceType.ts';
import { modelMetaExtensionsField } from '../../../electron/shared/modelMetaExtensions.ts';
import { normalizeHistoryReplaySettings, type HistoryReplaySettings } from '../../runtime/history/historyReplayContract';
import { modelRuntimeCapabilitiesField } from '../../../electron/shared/modelRuntimeCapabilities.ts';
import { normalizeSkyboxEnvironmentResource, skyboxEnvironmentMatchesSource, type SkyboxEnvironmentResource } from '../../../electron/shared/sceneSkyboxContract.ts';
import { normalizeSceneModelEntranceSettings, type SceneModelEntranceSettings } from './sceneModelEntrance';
import {
  normalizeSceneSlotInteractionSettings,
  type SceneSlotInteractionSettings,
} from './sceneSlotInteraction';
import {
  normalizeSceneGisConfig,
  type SceneGisConfig,
} from '../../../electron/shared/sceneGisContract.ts';
import { normalizeSceneOpeningConfig, type SceneOpeningConfig } from './sceneOpeningAnimation';
import { DEFAULT_SPOT_ANGLE, DEFAULT_SPOT_EXPONENT, DEFAULT_AREA_LIGHT_SIZE } from './lightSettings';
import { createId } from '../../shared/ids';
import { normalizeSceneRegionViews, type SceneRegionView } from './sceneRegionViews';
import { sanitizeSceneShadowBake, type SceneShadowBakeSnapshot } from './sceneShadowBake';
import { createDefaultEditorLightingConfig } from '../../../electron/shared/glbStandardPreview';
import { migrateSceneLightingDocument, normalizeSceneLightingConfig, normalizeSceneAppearanceConfig,
  type SceneLightingConfig, type SceneAppearanceConfig } from '../../../electron/shared/sceneLightingConfig';
import type { CadReferenceComponent, LightKind, MeshKind, PoiEffectKind, SkyboxComponent, SkyboxFormat, SkyboxResolution } from './components';
import type { Entity } from './Entity';
import type { Vector3Data } from './math';
import type { ModelParameterConfig } from './modelParameters';
import { createDefaultModelGeneratorComponent } from './modelGenerator';
import { createDefaultDeviceSpawner } from './deviceSpawner';
import { createDefaultAgvMapComponent } from './agvMap';
import { createDefaultPaintingLineGeneratorConfig } from './paintingLineGenerator';
import { createDefaultPoiEffectComponent, getPoiEffectDefinition } from './poiEffect';
import { createDefaultAutoPatrolComponent } from './autoPatrolInspection';
import { createDefaultClickEventBindingComponent, createGeneratorClickEventBindingComponent } from './clickEventBinding';
import { createDefaultModelParameterValues } from './modelParameters';
import {
  DEFAULT_MODEL_LENGTH_UNIT_INFO,
  normalizeModelLengthUnitInfo,
  type ModelLengthUnitInfo,
  type ModelSourceLengthUnit,
} from './sceneUnits';
import { vector3 } from './math';
import type { ModelScriptAsset } from './components';
import {
  createDefaultTelemetryBinding,
  normalizeModelDataDrivenConfig,
  normalizeTelemetryDeviceType,
} from './telemetryBinding';
import { normalizeBuiltInSlotBindingConfig, normalizeLayerChangePlatformBindingConfig } from './builtInSlotBinding';
import {
  STACKER_SIMULATION_SCENARIOS,
  type StackerSimulationScenario,
} from './stackerSimulation';
import {
  normalizeDataPlatformViewportScreen,
  type DataPlatformViewportScreenComponent,
} from './dataPlatformScreen';

export const MODEL_ASSET_CODE_MAX_LENGTH = 128;

const DEFAULT_MODEL_ASSET_CODE_PREFIX = 'MODEL';
const DEFAULT_MQTT_WS_PORT = 8083;
const DEFAULT_MQTT_WS_PATH = '/mqtt';
export const DEFAULT_DEVICE_MQTT_TOPIC = 'dt/factory/logistics/+/+/twindatadriven/joint';
export const DEFAULT_STACKER_MQTT_TOPIC = DEFAULT_DEVICE_MQTT_TOPIC;
export const DEFAULT_STACKER_SIMULATOR_ASSET_CODE = 'DDJ2';
export const DEFAULT_STACKER_SIMULATOR_INTERVAL_MS = 500;
export const AUTHORIZED_LOCAL_ASSET_URL_PREFIX = 'editor-asset://local/';
export const SCENE_VIEW_DISTANCE_MIN = 100;
export const SCENE_VIEW_DISTANCE_MAX = 20000;
export const SCENE_VIEW_DISTANCE_DEFAULT = 12000;
export const SCENE_SENSITIVITY_MIN = 1;
export const SCENE_SENSITIVITY_MAX = 20;
export const SCENE_SENSITIVITY_DEFAULT = 10;
export const SCENE_SHADOW_QUALITIES = ['performance', 'balanced', 'quality'] as const;
export const SCENE_SHADOW_QUALITY_DEFAULT = 'balanced';
export const SCENE_SHADOW_DARKNESS_MIN = 0;
export const SCENE_SHADOW_DARKNESS_MAX = 0.85;
export const SCENE_SHADOW_DARKNESS_DEFAULT = 0.32;
export const SCENE_SHADOW_CONCENTRATION_PERCENT_MIN = 15;
export const SCENE_SHADOW_CONCENTRATION_PERCENT_MAX = 100;
export const SCENE_SHADOW_SUN_AZIMUTH_MIN = 0;
export const SCENE_SHADOW_SUN_AZIMUTH_MAX = 360;
export const SCENE_SHADOW_SUN_AZIMUTH_DEFAULT = 56;
export const SCENE_SHADOW_SUN_ELEVATION_MIN = 5;
export const SCENE_SHADOW_SUN_ELEVATION_MAX = 85;
export const SCENE_SHADOW_SUN_ELEVATION_DEFAULT = 63;
export const SCENE_SHADOW_SUN_INTENSITY_MIN = 0.2;
export const SCENE_SHADOW_SUN_INTENSITY_MAX = 3;
export const SCENE_SHADOW_SUN_INTENSITY_DEFAULT = 1.05;
export const SCENE_SHADOW_DISTANCE_MIN = 0;
export const SCENE_SHADOW_DISTANCE_MAX = 800;
export const SCENE_SHADOW_DISTANCE_DEFAULT = 0;
export const SCENE_SHADOW_BIAS_MIN = 0;
export const SCENE_SHADOW_BIAS_MAX = 0.02;
export const SCENE_SHADOW_BIAS_DEFAULT = 0.002;
export const SCENE_SHADOW_NORMAL_BIAS_MIN = 0;
export const SCENE_SHADOW_NORMAL_BIAS_MAX = 0.2;
export const SCENE_SHADOW_NORMAL_BIAS_DEFAULT = 0.03;
export const SCENE_SHADOW_FILL_INTENSITY_MIN = 0;
export const SCENE_SHADOW_FILL_INTENSITY_MAX = 1;
export const SCENE_SHADOW_FILL_INTENSITY_DEFAULT = 0.2;
export const SCENE_SHADOW_IBL_INTENSITY_MAX_MIN = 0.1;
export const SCENE_SHADOW_IBL_INTENSITY_MAX_MAX = 1;
export const SCENE_SHADOW_IBL_INTENSITY_MAX_DEFAULT = 0.45;
export const SCENE_SKYBOX_ROTATION_MIN = 0;
export const SCENE_SKYBOX_ROTATION_MAX = 360;
export const SCENE_SKYBOX_INTENSITY_MIN = 0;
export const SCENE_SKYBOX_INTENSITY_MAX = 5;
export const SCENE_SKYBOX_INTENSITY_DEFAULT = 1;
export const SCENE_SKYBOX_RESOLUTIONS = [256, 512, 1024] as const;
export const SCENE_SKYBOX_RESOLUTION_DEFAULT = 512;
export const SCENE_ENVIRONMENT_OPACITY_MIN = 0;
export const SCENE_ENVIRONMENT_OPACITY_MAX = 1;
export const SCENE_ENVIRONMENT_OPACITY_DEFAULT = 1;
export const SCENE_ENVIRONMENT_SCALE_MIN = 0.001;
export const SCENE_ENVIRONMENT_SCALE_MAX = 1000;
export const SCENE_ENVIRONMENT_SCALE_DEFAULT = 1;

export { STACKER_SIMULATION_SCENARIOS, type StackerSimulationScenario };

export const STANDARD_SCENE_CAMERA_ORIENTATIONS = ['top', 'bottom', 'front', 'back', 'left', 'right'] as const;
export type StandardSceneCameraOrientation = (typeof STANDARD_SCENE_CAMERA_ORIENTATIONS)[number];
export const SCENE_CAMERA_ORIENTATIONS = ['orbit', ...STANDARD_SCENE_CAMERA_ORIENTATIONS] as const;
export type SceneCameraOrientation = (typeof SCENE_CAMERA_ORIENTATIONS)[number];
export const SCENE_CAMERA_ORIENTATION_DEFAULT: SceneCameraOrientation = 'orbit';

export const SCENE_CAMERA_PROJECTIONS = ['perspective', 'orthographic'] as const;
export type SceneCameraProjection = (typeof SCENE_CAMERA_PROJECTIONS)[number];
export const SCENE_CAMERA_PROJECTION_DEFAULT: SceneCameraProjection = 'perspective';

export type SceneCameraPose = {
  alpha: number;
  beta: number;
  radius: number;
  target: Vector3Data;
};

export type SceneCameraSettings = {
  savedPose: SceneCameraPose | null;
  savedOrientation: SceneCameraOrientation;
  savedProjection: SceneCameraProjection;
  viewDistance: number;
};

export type SceneSensitivitySettings = {
  zoom: number;
  pan: number;
  rotate: number;
};

/** 场景级阴影质量档。改 mapSize 时 runtime 会重建 ShadowGenerator。 */
export type SceneShadowQuality = (typeof SCENE_SHADOW_QUALITIES)[number];

/** 场景级阴影。darkness 与 Babylon ShadowGenerator.darkness 一致：0 最深，1 无阴影。 */
export type SceneShadowSettings = {
  enabled: boolean;
  /** 缺省使用静态烘焙；实时阴影由用户显式选择。 */
  mode?: 'baked' | 'realtime' | 'hybrid';
  bake?: SceneShadowBakeSnapshot | null;
  quality: SceneShadowQuality;
  darkness: number;
  catcherEnabled: boolean;
  /** 自动太阳光方位角，0 为正北，顺时针增加。有可见方向光时不生效。 */
  sunAzimuthDegrees: number;
  /** 自动太阳光高度角。 */
  sunElevationDegrees: number;
  /** 自动太阳光强度。 */
  sunIntensity: number;
  /** 主阴影覆盖距离；0 表示按相机自动计算。 */
  distanceMeters: number;
  bias: number;
  normalBias: number;
  /** 阴影开启时编辑器半球补光强度。 */
  fillIntensity: number;
  /** 阴影开启时天空盒环境光强度上限。 */
  iblIntensityMax: number;
  /** 阴影内同步压暗环境光/补光/反射的强度（0–1），省略表示 0。 */
  ambientDarkening?: number;
  /** 阴影色调颜色（#rrggbb），省略表示中性纯黑阴影（#000000）。 */
  color?: string;
  /** 可选原生接触硬化软影（PCSS），省略沿用原生 PCF。 */
  softShadowMode?: 'pcss';
};

export const DEFAULT_SCENE_SHADOW_SETTINGS: SceneShadowSettings = {
  enabled: true,
  mode: 'baked',
  bake: null,
  quality: SCENE_SHADOW_QUALITY_DEFAULT,
  darkness: SCENE_SHADOW_DARKNESS_DEFAULT,
  catcherEnabled: true,
  sunAzimuthDegrees: SCENE_SHADOW_SUN_AZIMUTH_DEFAULT,
  sunElevationDegrees: SCENE_SHADOW_SUN_ELEVATION_DEFAULT,
  sunIntensity: SCENE_SHADOW_SUN_INTENSITY_DEFAULT,
  distanceMeters: SCENE_SHADOW_DISTANCE_DEFAULT,
  bias: SCENE_SHADOW_BIAS_DEFAULT,
  normalBias: SCENE_SHADOW_NORMAL_BIAS_DEFAULT,
  fillIntensity: SCENE_SHADOW_FILL_INTENSITY_DEFAULT,
  iblIntensityMax: SCENE_SHADOW_IBL_INTENSITY_MAX_DEFAULT,
};

export type SceneSkyboxFormat = SkyboxFormat;
export type SceneSkyboxResolution = SkyboxResolution;

export type SceneSkyboxSettings = {
  environment?: SkyboxEnvironmentResource;
  sourceAvailable?: false;
  packagePath: string;
  sourcePath: string;
  sourceUrl: string;
  assetRevision?: string;
  dataPlatformResourceId?: string;
  format: SceneSkyboxFormat;
  rotationDegrees: number;
  intensity: number;
  resolution: SceneSkyboxResolution;
};

export type SceneEnvironmentVariant = {
  name: string;
  sourcePath: string;
  sourceUrl: string;
};

export type SceneEnvironmentPlacementMode = 'legacy-left' | 'scene-base';

/** 环境根节点使用米制位置、弧度旋转和统一无量纲缩放。 */
export type SceneEnvironmentTransform = {
  position: Vector3Data;
  rotation: Vector3Data;
  scale: number;
};

export type SceneEnvironmentSettings = {
  packagePath: string;
  lengthUnit: ModelSourceLengthUnit;
  unitScaleToMeters: number;
  thumbnailUrl?: string;
  displayName?: string;
  fileSizeBytes?: number;
  source?: 'data-platform';
  resourceType?: 'ENV_MODEL';
  dataPlatformResourceId?: string;
  dataPlatformSourceKey?: string;
  dataPlatformRevision?: string;
  displayNameSnapshot?: string;
  placementMode: SceneEnvironmentPlacementMode;
  transform: SceneEnvironmentTransform;
  visible: boolean;
  opacity: number;
  activeVariantUrl: string;
  variants: SceneEnvironmentVariant[];
};

/** 环境配置输入兼容旧场景缺失单位、摆放与显示字段，归一化后始终返回完整配置。 */
export type SceneEnvironmentSettingsInput = Omit<
  SceneEnvironmentSettings,
  | 'lengthUnit'
  | 'unitScaleToMeters'
  | 'placementMode'
  | 'transform'
  | 'visible'
  | 'opacity'
> & Partial<Pick<
  SceneEnvironmentSettings,
  | 'lengthUnit'
  | 'unitScaleToMeters'
  | 'placementMode'
  | 'transform'
  | 'visible'
  | 'opacity'
>>;

export type SceneSettings = {
  /** 可选的无凭据回溯声明；缺省不改变旧场景的实时链路。 */
  historyReplay?: HistoryReplaySettings;
  lighting: SceneLightingConfig;
  appearance: SceneAppearanceConfig;
  camera: SceneCameraSettings;
  regionViews: SceneRegionView[];
  openingAnimation?: SceneOpeningConfig;
  modelEntrance?: SceneModelEntranceSettings;
  /** 场景级虚拟货格高亮与聚焦配置；旧场景缺省不写入，运行时回退新版默认体验。 */
  slotInteraction?: SceneSlotInteractionSettings;
  /** 场景级 GIS 地理锚点、底图、倾斜摄影与矢量图层配置；旧场景缺省不写入。 */
  gis?: SceneGisConfig;
  sensitivity: SceneSensitivitySettings;
  environment: SceneEnvironmentSettings | null;
  skybox: SceneSkyboxSettings | null;
  /** 场景级默认模型生成器实体 ID；设备/定位线框未单独绑定时回退到它，仍为空才用内置立方体。 */
  defaultCargoGeneratorId: string | null;
  /** 相机视窗级完整大屏；宿主会挖空中间 sceneWindow，页面最好使用透明 HUD/embed 模式。 */
  viewportScreen: DataPlatformViewportScreenComponent | null;
};

export type FetchConfig = {
  url: string;
  apiKey: string;
  /** HTTP 请求方式；旧场景缺省为 POST。 */
  method: 'GET' | 'POST';
  /** 定时全量库存同步间隔（秒）；0 表示关闭定时，仅在进入运行预览时同步一次。 */
  syncIntervalSeconds: number;
};

/** 定时全量同步间隔取值边界（秒）：0 保留为"关闭定时"语义，其余最小 10 秒、上限 1 小时。 */
export const FETCH_SYNC_INTERVAL_MIN_SECONDS = 10;
export const FETCH_SYNC_INTERVAL_MAX_SECONDS = 3_600;
export const DEFAULT_FETCH_SYNC_INTERVAL_SECONDS = 60;

export const DEFAULT_FETCH_CONFIG: FetchConfig = {
  url: '',
  apiKey: '',
  method: 'POST',
  syncIntervalSeconds: DEFAULT_FETCH_SYNC_INTERVAL_SECONDS,
};

export type MqttAdapterConfig =
  | { kind: 'epv'; sourceId?: string; deviceType?: string }
  | {
      kind: 'json-path';
      sourceId?: string;
      deviceTypePath?: string;
      assetCodePath?: string;
      timestampPath?: string;
      sequencePath?: string;
      fields: Record<string, string>;
    };

export type MqttSubscriptionConfig = {
  topic: string;
  qos: 0 | 1;
  adapter: MqttAdapterConfig;
};

export type MqttConfig = {
  enabled: boolean;
  ip: string;
  address: string;
  topic: string;
  subscriptions: MqttSubscriptionConfig[];
  simulatorEnabled: boolean;
  simulatorAssetCode: string;
  simulatorScenario: StackerSimulationScenario;
  simulatorIntervalMs: number;
};

export const DEFAULT_MQTT_CONFIG: MqttConfig = {
  enabled: false,
  ip: '',
  address: '',
  topic: DEFAULT_STACKER_MQTT_TOPIC,
  subscriptions: [{ topic: DEFAULT_STACKER_MQTT_TOPIC, qos: 0, adapter: { kind: 'epv' } }],
  simulatorEnabled: false,
  simulatorAssetCode: DEFAULT_STACKER_SIMULATOR_ASSET_CODE,
  simulatorScenario: 'cycle',
  simulatorIntervalMs: DEFAULT_STACKER_SIMULATOR_INTERVAL_MS,
};

export const DEFAULT_SCENE_SETTINGS: SceneSettings = {
  lighting: createDefaultEditorLightingConfig(),
  appearance: normalizeSceneAppearanceConfig(undefined),
  regionViews: [],
  openingAnimation: normalizeSceneOpeningConfig(undefined),
  modelEntrance: normalizeSceneModelEntranceSettings(undefined),
  camera: {
    savedPose: null,
    savedOrientation: SCENE_CAMERA_ORIENTATION_DEFAULT,
    savedProjection: SCENE_CAMERA_PROJECTION_DEFAULT,
    viewDistance: SCENE_VIEW_DISTANCE_DEFAULT,
  },
  sensitivity: {
    zoom: SCENE_SENSITIVITY_DEFAULT,
    pan: SCENE_SENSITIVITY_DEFAULT,
    rotate: SCENE_SENSITIVITY_DEFAULT,
  },
  environment: null,
  skybox: null,
  defaultCargoGeneratorId: null,
  viewportScreen: null,
};

/** 将数值约束在指定范围内，非法输入直接回退到默认值。 */
function clampFiniteNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** 归一化 Scene View 可视距离；天空盒场景可传入更高的业务最小值。 */
export function sanitizeSceneViewDistance(
  value: number,
  minimum = SCENE_VIEW_DISTANCE_MIN,
): number {
  const safeMinimum = clampFiniteNumber(
    minimum,
    SCENE_VIEW_DISTANCE_MIN,
    SCENE_VIEW_DISTANCE_MAX,
    SCENE_VIEW_DISTANCE_MIN,
  );
  const fallback = Math.max(SCENE_VIEW_DISTANCE_DEFAULT, safeMinimum);
  return clampFiniteNumber(value, safeMinimum, SCENE_VIEW_DISTANCE_MAX, fallback);
}

/** 归一化相机操作灵敏度，滑杆值越大代表操作响应越快。 */
export function sanitizeSceneSensitivityValue(value: number): number {
  return clampFiniteNumber(value, SCENE_SENSITIVITY_MIN, SCENE_SENSITIVITY_MAX, SCENE_SENSITIVITY_DEFAULT);
}

export function isSceneShadowQuality(value: unknown): value is SceneShadowQuality {
  return (SCENE_SHADOW_QUALITIES as readonly string[]).includes(value as string);
}

/** 将阴影浓度限制在可看见但不至于全黑的范围内。 */
export function sanitizeSceneShadowDarkness(value: number): number {
  return clampFiniteNumber(
    value,
    SCENE_SHADOW_DARKNESS_MIN,
    SCENE_SHADOW_DARKNESS_MAX,
    SCENE_SHADOW_DARKNESS_DEFAULT,
  );
}

/** 生成器 darkness 转 Inspector 百分比：数值越大影子越实。 */
export function sceneShadowDarknessToConcentrationPercent(darkness: number): number {
  return Math.round((1 - sanitizeSceneShadowDarkness(darkness)) * 100);
}

/** Inspector 百分比转生成器 darkness。 */
export function sceneShadowConcentrationPercentToDarkness(percent: number): number {
  const safePercent = clampFiniteNumber(
    percent,
    SCENE_SHADOW_CONCENTRATION_PERCENT_MIN,
    SCENE_SHADOW_CONCENTRATION_PERCENT_MAX,
    sceneShadowDarknessToConcentrationPercent(SCENE_SHADOW_DARKNESS_DEFAULT),
  );
  return sanitizeSceneShadowDarkness(Math.round((1 - safePercent / 100) * 100) / 100);
}

export function isSceneShadowSettingsEqual(a: SceneShadowSettings, b: SceneShadowSettings): boolean {
  return a.enabled === b.enabled
    && (a.mode ?? 'baked') === (b.mode ?? 'baked')
    && a.bake?.signature === b.bake?.signature
    && a.bake?.createdAt === b.bake?.createdAt
    && a.quality === b.quality
    && a.darkness === b.darkness
    && a.catcherEnabled === b.catcherEnabled
    && a.sunAzimuthDegrees === b.sunAzimuthDegrees
    && a.sunElevationDegrees === b.sunElevationDegrees
    && a.sunIntensity === b.sunIntensity
    && a.distanceMeters === b.distanceMeters
    && a.bias === b.bias
    && a.normalBias === b.normalBias
    && a.fillIntensity === b.fillIntensity
    && a.iblIntensityMax === b.iblIntensityMax
    && (a.ambientDarkening ?? 0) === (b.ambientDarkening ?? 0)
    && (a.color ?? '#000000') === (b.color ?? '#000000');
}

/** 旧场景缺字段时回填默认阴影，非法值落到安全边界。 */
export const sanitizeSceneShadowSunAzimuth = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_SUN_AZIMUTH_MIN, SCENE_SHADOW_SUN_AZIMUTH_MAX, SCENE_SHADOW_SUN_AZIMUTH_DEFAULT,
);
export const sanitizeSceneShadowSunElevation = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_SUN_ELEVATION_MIN, SCENE_SHADOW_SUN_ELEVATION_MAX, SCENE_SHADOW_SUN_ELEVATION_DEFAULT,
);
export const sanitizeSceneShadowSunIntensity = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_SUN_INTENSITY_MIN, SCENE_SHADOW_SUN_INTENSITY_MAX, SCENE_SHADOW_SUN_INTENSITY_DEFAULT,
);
export const sanitizeSceneShadowDistance = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_DISTANCE_MIN, SCENE_SHADOW_DISTANCE_MAX, SCENE_SHADOW_DISTANCE_DEFAULT,
);
export const sanitizeSceneShadowBias = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_BIAS_MIN, SCENE_SHADOW_BIAS_MAX, SCENE_SHADOW_BIAS_DEFAULT,
);
export const sanitizeSceneShadowNormalBias = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_NORMAL_BIAS_MIN, SCENE_SHADOW_NORMAL_BIAS_MAX, SCENE_SHADOW_NORMAL_BIAS_DEFAULT,
);
export const sanitizeSceneShadowFillIntensity = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_FILL_INTENSITY_MIN, SCENE_SHADOW_FILL_INTENSITY_MAX, SCENE_SHADOW_FILL_INTENSITY_DEFAULT,
);
export const sanitizeSceneShadowIblIntensityMax = (value: number): number => clampFiniteNumber(
  value, SCENE_SHADOW_IBL_INTENSITY_MAX_MIN, SCENE_SHADOW_IBL_INTENSITY_MAX_MAX, SCENE_SHADOW_IBL_INTENSITY_MAX_DEFAULT,
);

/** 由方位角/高度角生成自动太阳光方向。0 度方位为正北，角度顺时针增加。 */
export function sceneShadowSunDirectionFromAngles(
  azimuthDegrees: number,
  elevationDegrees: number,
): { x: number; y: number; z: number } {
  const azimuth = sanitizeSceneShadowSunAzimuth(azimuthDegrees) * Math.PI / 180;
  const elevation = sanitizeSceneShadowSunElevation(elevationDegrees) * Math.PI / 180;
  const horizontal = Math.cos(elevation);
  return {
    x: -Math.sin(azimuth) * horizontal,
    y: -Math.sin(elevation),
    z: -Math.cos(azimuth) * horizontal,
  };
}

function readNumberOrDefault(value: unknown, fallback: number): number {
  return typeof value === 'number' ? value : fallback;
}

export function sanitizeSceneShadowSettings(
  value?: Partial<SceneShadowSettings> | null,
): SceneShadowSettings {
  const defaults = DEFAULT_SCENE_SHADOW_SETTINGS;
  return {
    enabled: typeof value?.enabled === 'boolean' ? value.enabled : defaults.enabled,
    mode: value?.mode === 'realtime' || value?.mode === 'hybrid' ? value.mode : 'baked',
    bake: sanitizeSceneShadowBake(value?.bake),
    quality: isSceneShadowQuality(value?.quality) ? value.quality : defaults.quality,
    darkness: sanitizeSceneShadowDarkness(readNumberOrDefault(value?.darkness, defaults.darkness)),
    catcherEnabled: typeof value?.catcherEnabled === 'boolean' ? value.catcherEnabled : defaults.catcherEnabled,
    sunAzimuthDegrees: sanitizeSceneShadowSunAzimuth(readNumberOrDefault(value?.sunAzimuthDegrees, defaults.sunAzimuthDegrees)),
    sunElevationDegrees: sanitizeSceneShadowSunElevation(readNumberOrDefault(value?.sunElevationDegrees, defaults.sunElevationDegrees)),
    sunIntensity: sanitizeSceneShadowSunIntensity(readNumberOrDefault(value?.sunIntensity, defaults.sunIntensity)),
    distanceMeters: sanitizeSceneShadowDistance(readNumberOrDefault(value?.distanceMeters, defaults.distanceMeters)),
    bias: sanitizeSceneShadowBias(readNumberOrDefault(value?.bias, defaults.bias)),
    normalBias: sanitizeSceneShadowNormalBias(readNumberOrDefault(value?.normalBias, defaults.normalBias)),
    fillIntensity: sanitizeSceneShadowFillIntensity(readNumberOrDefault(value?.fillIntensity, defaults.fillIntensity)),
    iblIntensityMax: sanitizeSceneShadowIblIntensityMax(readNumberOrDefault(value?.iblIntensityMax, defaults.iblIntensityMax)),
  };
}

/** 拷贝 Vector3 数据，保证场景设置不会共享可变引用。 */
function cloneVector3Data(vector: Vector3Data): Vector3Data {
  return { x: vector.x, y: vector.y, z: vector.z };
}

/** 判断相机位姿是否为可安全回放的有限数值。 */
function isValidCameraPose(pose: SceneCameraPose | null): pose is SceneCameraPose {
  return Boolean(
    pose &&
      Number.isFinite(pose.alpha) &&
      Number.isFinite(pose.beta) &&
      Number.isFinite(pose.radius) &&
      Number.isFinite(pose.target.x) &&
      Number.isFinite(pose.target.y) &&
      Number.isFinite(pose.target.z),
  );
}

/** 判断相机朝向是否属于场景文件支持的稳定枚举。 */
export function isSceneCameraOrientation(value: unknown): value is SceneCameraOrientation {
  return typeof value === 'string' && (SCENE_CAMERA_ORIENTATIONS as readonly string[]).includes(value);
}

/** 判断相机朝向是否为可由视口定向罗盘锁定的六个标准面。 */
export function isStandardSceneCameraOrientation(value: unknown): value is StandardSceneCameraOrientation {
  return typeof value === 'string' && (STANDARD_SCENE_CAMERA_ORIENTATIONS as readonly string[]).includes(value);
}

/** 判断相机投影是否属于场景文件支持的稳定枚举。 */
function isSceneCameraProjection(value: unknown): value is SceneCameraProjection {
  return value === 'perspective' || value === 'orthographic';
}

/** 从本地或部署虚拟资源路径读取天空盒扩展名。 */
function readSkyboxPathFormat(sourcePath: string): SceneSkyboxFormat | null {
  let normalizedPath = sourcePath.trim();
  if (normalizedPath.startsWith(AUTHORIZED_LOCAL_ASSET_URL_PREFIX)) {
    try {
      const parsed = new URL(normalizedPath);
      if (parsed.protocol !== 'editor-asset:' || parsed.hostname !== 'local') return null;
      normalizedPath = decodeURIComponent(parsed.pathname.slice(1));
    } catch {
      return null;
    }
  } else {
    normalizedPath = normalizedPath.split(/[?#]/, 1)[0] ?? '';
  }

  if (/\.hdr$/i.test(normalizedPath)) return 'hdr';
  if (/\.exr$/i.test(normalizedPath)) return 'exr';
  return null;
}

const DATA_PLATFORM_RESOURCE_ID_PATTERN = /^[1-9]\d{0,63}$/;

/** 归一化数据中台正整数资源 ID，始终保持字符串以避免 Long 精度丢失。 */
export function normalizeDataPlatformResourceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return DATA_PLATFORM_RESOURCE_ID_PATTERN.test(normalized) ? normalized : null;
}

export type OwnDataPropertyResult =
  | { kind: 'missing' }
  | { kind: 'accessor' }
  | { kind: 'data'; value: unknown };

/** 仅读取自有数据字段；继承属性和 accessor 不参与持久化，也不会执行 getter。 */
export function readOwnDataProperty(value: object, propertyKey: PropertyKey): OwnDataPropertyResult {
  const descriptor = Object.getOwnPropertyDescriptor(value, propertyKey);
  if (!descriptor) return { kind: 'missing' };
  if (!Object.hasOwn(descriptor, 'value')) return { kind: 'accessor' };
  return { kind: 'data', value: descriptor.value };
}

/** 归一化天空盒设置，拒绝非授权 URL、无效路径和格式不一致的资源。 */
export function sanitizeSceneSkybox(
  skybox: SceneSkyboxSettings | null | undefined,
): SceneSkyboxSettings | null {
  if (!skybox || typeof skybox.packagePath !== 'string' || typeof skybox.sourcePath !== 'string' || typeof skybox.sourceUrl !== 'string') return null;

  const packagePath = skybox.packagePath.trim();
  const sourcePath = skybox.sourcePath.trim();
  const sourceUrl = skybox.sourceUrl.trim();
  const format = skybox.format;
  const environmentField = readOwnDataProperty(skybox, 'environment');
  if (environmentField.kind === 'accessor') return null;
  let environment = environmentField.kind === 'data' && environmentField.value !== undefined
    ? normalizeSkyboxEnvironmentResource(environmentField.value) : undefined;
  const runtimeOnly = skybox.sourceAvailable === false;
  if (format !== 'hdr' && format !== 'exr') return null;
  if (runtimeOnly) {
    if (packagePath || sourcePath || sourceUrl || !environment) return null;
  } else if (!packagePath || !sourcePath || !sourceUrl.startsWith(AUTHORIZED_LOCAL_ASSET_URL_PREFIX)
    || readSkyboxPathFormat(sourcePath) !== format || readSkyboxPathFormat(sourceUrl) !== format) return null;

  const assetRevision = skybox.assetRevision?.trim();
  const resourceIdField = readOwnDataProperty(skybox, 'dataPlatformResourceId');
  const dataPlatformResourceId = resourceIdField.kind === 'data'
    ? normalizeDataPlatformResourceId(resourceIdField.value)
    : null;
  if (resourceIdField.kind === 'data' && !dataPlatformResourceId) return null;
  const resolution = SCENE_SKYBOX_RESOLUTIONS.includes(skybox.resolution)
    ? skybox.resolution
    : SCENE_SKYBOX_RESOLUTION_DEFAULT;
  if (environment && !skyboxEnvironmentMatchesSource({ resolution, assetRevision }, environment)) {
    if (runtimeOnly) return null;
    environment = undefined;
  }

  return {
    ...(environment ? { environment } : {}),
    ...(runtimeOnly ? { sourceAvailable: false as const } : {}),
    packagePath,
    sourcePath,
    sourceUrl,
    ...(assetRevision ? { assetRevision } : {}),
    ...(dataPlatformResourceId ? { dataPlatformResourceId } : {}),
    format,
    rotationDegrees: clampFiniteNumber(
      skybox.rotationDegrees,
      SCENE_SKYBOX_ROTATION_MIN,
      SCENE_SKYBOX_ROTATION_MAX,
      SCENE_SKYBOX_ROTATION_MIN,
    ),
    intensity: clampFiniteNumber(
      skybox.intensity,
      SCENE_SKYBOX_INTENSITY_MIN,
      SCENE_SKYBOX_INTENSITY_MAX,
      SCENE_SKYBOX_INTENSITY_DEFAULT,
    ),
    resolution,
  };
}

/** 从场景级兼容设置提取唯一天空配置，原始资源与运行产物分别保留。 */
export function createSkyboxComponent(skybox: SceneSkyboxSettings): SkyboxComponent {
  const normalized = sanitizeSceneSkybox(skybox);
  if (!normalized) throw new Error('天空盒资源配置无效。');
  return {
    ...(normalized.environment ? { environment: normalized.environment } : {}),
    ...(normalized.sourceAvailable === false ? { sourceAvailable: false as const } : {}),
    packagePath: normalized.packagePath,
    sourcePath: normalized.sourcePath,
    sourceUrl: normalized.sourceUrl,
    ...(normalized.assetRevision ? { assetRevision: normalized.assetRevision } : {}),
    ...(normalized.dataPlatformResourceId ? { dataPlatformResourceId: normalized.dataPlatformResourceId } : {}),
    format: normalized.format,
    intensity: normalized.intensity,
    resolution: normalized.resolution,
  };
}

/** 将任意弧度旋转折算为 Inspector 使用的 0-360° 水平角。 */
function normalizeSkyboxRotationRadians(rotationY: number): number {
  if (!Number.isFinite(rotationY)) return SCENE_SKYBOX_ROTATION_MIN;
  const degrees = rotationY * 180 / Math.PI;
  const wrapped = ((degrees % 360) + 360) % 360;
  return Number(wrapped.toFixed(6));
}

/** 读取场景中第一个天空背景实体；正常编辑流程只会维护一个。 */
export function getSceneSkyboxEntity(
  scene: Pick<SceneDocument, 'entityIds' | 'entities'>,
): Entity | null {
  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    if (entity?.components.skybox) return entity;
  }
  return null;
}

/** 从单个天空背景实体恢复兼容设置，供资源重关联、Inspector 与运行时共享。 */
export function createSceneSkyboxSettingsFromEntity(entity: Entity): SceneSkyboxSettings | null {
  const skybox = entity.components.skybox;
  if (!skybox) return null;
  const resourceIdField = readOwnDataProperty(skybox, 'dataPlatformResourceId');
  return sanitizeSceneSkybox({
    ...(skybox.environment ? { environment: skybox.environment } : {}),
    ...(skybox.sourceAvailable === false ? { sourceAvailable: false as const } : {}),
    packagePath: skybox.packagePath,
    sourcePath: skybox.sourcePath,
    sourceUrl: skybox.sourceUrl,
    ...(skybox.assetRevision === undefined ? {} : { assetRevision: skybox.assetRevision }),
    ...(resourceIdField.kind === 'data' ? { dataPlatformResourceId: resourceIdField.value as string } : {}),
    format: skybox.format,
    rotationDegrees: normalizeSkyboxRotationRadians(entity.components.transform.rotation.y),
    intensity: skybox.intensity,
    resolution: skybox.resolution,
  });
}

/** 从球形实体恢复兼容的天空盒设置；没有实体时回退旧 sceneSettings.skybox。 */
export function getSceneSkyboxSettings(scene: SceneDocument): SceneSkyboxSettings | null {
  const entity = getSceneSkyboxEntity(scene);
  return entity
    ? createSceneSkyboxSettingsFromEntity(entity)
    : sanitizeSceneSkybox(scene.sceneSettings.skybox);
}

/** 创建环境模型的默认根节点 Transform；新旧摆放模式都以此作为用户调整基线。 */
export function createDefaultSceneEnvironmentTransform(): SceneEnvironmentTransform {
  return {
    position: vector3(),
    rotation: vector3(),
    scale: SCENE_ENVIRONMENT_SCALE_DEFAULT,
  };
}

/** 对环境 Transform 的每个分量独立容错，避免单个非法输入污染整个场景。 */
export function sanitizeSceneEnvironmentTransform(
  transform: SceneEnvironmentTransform | null | undefined,
): SceneEnvironmentTransform {
  const defaults = createDefaultSceneEnvironmentTransform();
  if (!transform) return defaults;

  return {
    position: {
      x: Number.isFinite(transform.position?.x) ? transform.position.x : defaults.position.x,
      y: Number.isFinite(transform.position?.y) ? transform.position.y : defaults.position.y,
      z: Number.isFinite(transform.position?.z) ? transform.position.z : defaults.position.z,
    },
    rotation: {
      x: Number.isFinite(transform.rotation?.x) ? transform.rotation.x : defaults.rotation.x,
      y: Number.isFinite(transform.rotation?.y) ? transform.rotation.y : defaults.rotation.y,
      z: Number.isFinite(transform.rotation?.z) ? transform.rotation.z : defaults.rotation.z,
    },
    scale: Number.isFinite(transform.scale) && transform.scale > 0
      ? clampFiniteNumber(
          transform.scale,
          SCENE_ENVIRONMENT_SCALE_MIN,
          SCENE_ENVIRONMENT_SCALE_MAX,
          SCENE_ENVIRONMENT_SCALE_DEFAULT,
        )
      : SCENE_ENVIRONMENT_SCALE_DEFAULT,
  };
}

/** 归一化环境模型设置，非法 URL 或空变体会回退为未启用环境模型。 */
export function sanitizeSceneEnvironment(
  environment: SceneEnvironmentSettingsInput | null | undefined,
): SceneEnvironmentSettings | null {
  if (!environment) return null;

  const packagePath = environment.packagePath.trim();
  const variants = environment.variants
    .map((variant) => ({
      name: variant.name.trim() || '环境模型',
      sourcePath: variant.sourcePath.trim(),
      sourceUrl: variant.sourceUrl.trim(),
    }))
    .filter((variant) => variant.sourcePath && variant.sourceUrl.startsWith(AUTHORIZED_LOCAL_ASSET_URL_PREFIX));

  if (!packagePath || variants.length === 0) return null;

  const activeVariantUrl = environment.activeVariantUrl.trim();
  const activeVariant = variants.find((variant) => variant.sourceUrl === activeVariantUrl) ?? variants[0];
  const thumbnailUrl = environment.thumbnailUrl?.trim();
  const displayName = environment.displayName?.trim();
  const placementMode: SceneEnvironmentPlacementMode = environment.placementMode === 'scene-base'
    ? 'scene-base'
    : 'legacy-left';
  const fileSizeBytes = typeof environment.fileSizeBytes === 'number'
    && Number.isFinite(environment.fileSizeBytes)
    && environment.fileSizeBytes > 0
      ? Math.floor(environment.fileSizeBytes)
      : undefined;
  const sourceField = readOwnDataProperty(environment, 'source');
  const resourceTypeField = readOwnDataProperty(environment, 'resourceType');
  const resourceIdField = readOwnDataProperty(environment, 'dataPlatformResourceId');
  const sourceKeyField = readOwnDataProperty(environment, 'dataPlatformSourceKey');
  const revisionField = readOwnDataProperty(environment, 'dataPlatformRevision');
  const source = sourceField.kind === 'data' && sourceField.value === 'data-platform' ? 'data-platform' : undefined;
  const resourceType = resourceTypeField.kind === 'data' && resourceTypeField.value === 'ENV_MODEL' ? 'ENV_MODEL' : undefined;
  const dataPlatformResourceId = resourceIdField.kind === 'data'
    ? normalizeDataPlatformResourceId(resourceIdField.value)
    : null;
  const dataPlatformSourceKey = sourceKeyField.kind === 'data' && typeof sourceKeyField.value === 'string'
    && /^[0-9a-f]{64}$/.test(sourceKeyField.value.trim()) ? sourceKeyField.value.trim() : null;
  const dataPlatformRevision = revisionField.kind === 'data' && typeof revisionField.value === 'string'
    && /^[1-9]\d{0,63}$/.test(revisionField.value.trim()) ? revisionField.value.trim() : null;
  const hasAnyRemoteIdentity = [sourceField, resourceTypeField, resourceIdField, sourceKeyField, revisionField]
    .some((field) => field.kind !== 'missing');
  if (hasAnyRemoteIdentity && (!source || !resourceType || !dataPlatformResourceId || !dataPlatformSourceKey || !dataPlatformRevision)) {
    return null;
  }
  const displayNameSnapshot = environment.displayNameSnapshot?.trim();
  let unitInfo: ModelLengthUnitInfo;

  try {
    unitInfo = normalizeModelLengthUnitInfo(environment.lengthUnit, environment.unitScaleToMeters);
  } catch {
    return null;
  }

  return {
    packagePath,
    lengthUnit: unitInfo.lengthUnit,
    unitScaleToMeters: unitInfo.unitScaleToMeters,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(displayName ? { displayName } : {}),
    ...(fileSizeBytes ? { fileSizeBytes } : {}),
    ...(source ? {
      source,
      resourceType: resourceType!,
      dataPlatformResourceId: dataPlatformResourceId!,
      dataPlatformSourceKey: dataPlatformSourceKey!,
      dataPlatformRevision: dataPlatformRevision!,
      ...(displayNameSnapshot ? { displayNameSnapshot } : {}),
    } : {}),
    placementMode,
    transform: sanitizeSceneEnvironmentTransform(environment.transform),
    visible: environment.visible !== false,
    opacity: clampFiniteNumber(
      environment.opacity ?? SCENE_ENVIRONMENT_OPACITY_DEFAULT,
      SCENE_ENVIRONMENT_OPACITY_MIN,
      SCENE_ENVIRONMENT_OPACITY_MAX,
      SCENE_ENVIRONMENT_OPACITY_DEFAULT,
    ),
    activeVariantUrl: activeVariant.sourceUrl,
    variants,
  };
}

/** 归一化场景级编辑设置，作为 UI、运行时和序列化共同使用的边界。 */
export function sanitizeSceneSettings(settings: SceneSettings): SceneSettings {
  // 兼容读取集中在共享迁移器；返回值只有一份可写光照配置。
  const migrated = migrateSceneLightingDocument({ sceneSettings: settings }).sceneSettings;
  const regionViews = normalizeSceneRegionViews(settings.regionViews);
  if (regionViews.issues.length) console.warn('[区域视角]', regionViews.issues.join('；'));
  const savedPose = isValidCameraPose(settings.camera.savedPose)
    ? {
        alpha: settings.camera.savedPose.alpha,
        beta: settings.camera.savedPose.beta,
        radius: settings.camera.savedPose.radius,
        target: cloneVector3Data(settings.camera.savedPose.target),
      }
    : null;

  const savedOrientation = savedPose && isSceneCameraOrientation(settings.camera.savedOrientation)
    ? settings.camera.savedOrientation
    : SCENE_CAMERA_ORIENTATION_DEFAULT;
  const savedProjection = savedPose && isSceneCameraProjection(settings.camera.savedProjection)
    ? settings.camera.savedProjection
    : SCENE_CAMERA_PROJECTION_DEFAULT;
  const slotInteraction = normalizeSceneSlotInteractionSettings(settings.slotInteraction);
  const gis = normalizeSceneGisConfig(settings.gis);

  const sanitized: SceneSettings = {
    ...migrated,
    camera: {
      savedPose,
      savedOrientation,
      savedProjection,
      viewDistance: sanitizeSceneViewDistance(settings.camera.viewDistance),
    },
    regionViews: regionViews.views,
    openingAnimation: normalizeSceneOpeningConfig(settings.openingAnimation),
    modelEntrance: normalizeSceneModelEntranceSettings(settings.modelEntrance),
    ...(settings.historyReplay === undefined ? {} : { historyReplay: normalizeHistoryReplaySettings(settings.historyReplay) }),
    sensitivity: {
      zoom: sanitizeSceneSensitivityValue(settings.sensitivity.zoom),
      pan: sanitizeSceneSensitivityValue(settings.sensitivity.pan),
      rotate: sanitizeSceneSensitivityValue(settings.sensitivity.rotate),
    },
    environment: sanitizeSceneEnvironment(settings.environment),
    skybox: sanitizeSceneSkybox(settings.skybox),
    lighting: normalizeSceneLightingConfig(migrated.lighting),
    appearance: normalizeSceneAppearanceConfig(migrated.appearance),
    defaultCargoGeneratorId: sanitizeDefaultCargoGeneratorId(settings.defaultCargoGeneratorId),
    viewportScreen: normalizeDataPlatformViewportScreen(settings.viewportScreen),
  };
  if (slotInteraction !== undefined) sanitized.slotInteraction = slotInteraction;
  else delete sanitized.slotInteraction;
  if (gis !== undefined) sanitized.gis = gis;
  else delete sanitized.gis;
  return sanitized;
}

/** 场景默认模型生成器 ID：非字符串或 trim 后为空一律回退 null。 */
function sanitizeDefaultCargoGeneratorId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 128);
  return trimmed || null;
}

/** 创建一份新的默认场景设置，避免共享 DEFAULT_SCENE_SETTINGS 的嵌套引用。 */
export function createDefaultSceneSettings(): SceneSettings {
  return sanitizeSceneSettings(DEFAULT_SCENE_SETTINGS);
}

/** 按默认 MQTT over WebSocket 端口和路径，从 IP/域名生成浏览器可连接地址。 */
export function createMqttAddressFromIp(ip: string): string {
  const normalizedIp = ip.trim();
  return normalizedIp ? `ws://${normalizedIp}:${DEFAULT_MQTT_WS_PORT}${DEFAULT_MQTT_WS_PATH}` : '';
}

/** 判断 JSON Path 适配器路径是否只包含安全点号和数组索引。 */
function isSafeJsonPath(value: string): boolean {
  return /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*|\[[0-9]+\])*$/.test(value);
}

/** 清理 MQTT 适配器配置，避免保存凭据或任意表达式。 */
function sanitizeMqttAdapterConfig(adapter: unknown): MqttAdapterConfig {
  if (typeof adapter !== 'object' || adapter === null || Object.getPrototypeOf(adapter) !== Object.prototype) return { kind: 'epv' };
  const source = adapter as Record<string, unknown>;
  if (source.kind !== 'json-path') {
    const sourceId = typeof source.sourceId === 'string' ? source.sourceId.trim().slice(0, 128) : '';
    const deviceType = typeof source.deviceType === 'string' ? source.deviceType.trim().slice(0, 128) : '';
    return { kind: 'epv', ...(sourceId ? { sourceId } : {}), ...(deviceType ? { deviceType } : {}) };
  }

  const fields: Record<string, string> = {};
  if (typeof source.fields === 'object' && source.fields !== null && Object.getPrototypeOf(source.fields) === Object.prototype) {
    for (const [key, value] of Object.entries(source.fields).slice(0, 128)) {
      const field = key.trim().slice(0, 128);
      const path = typeof value === 'string' ? value.trim().slice(0, 256) : '';
      if (field && path && isSafeJsonPath(path)) fields[field] = path;
    }
  }

  const pickPath = (value: unknown) => typeof value === 'string' && isSafeJsonPath(value.trim()) ? value.trim().slice(0, 256) : undefined;
  const sourceId = typeof source.sourceId === 'string' ? source.sourceId.trim().slice(0, 128) : '';
  return {
    kind: 'json-path',
    ...(sourceId ? { sourceId } : {}),
    ...(pickPath(source.deviceTypePath) ? { deviceTypePath: pickPath(source.deviceTypePath) } : {}),
    ...(pickPath(source.assetCodePath) ? { assetCodePath: pickPath(source.assetCodePath) } : {}),
    ...(pickPath(source.timestampPath) ? { timestampPath: pickPath(source.timestampPath) } : {}),
    ...(pickPath(source.sequencePath) ? { sequencePath: pickPath(source.sequencePath) } : {}),
    fields,
  };
}

/** 清理单条 MQTT 订阅配置，非法 topic 会被过滤。 */
function sanitizeMqttSubscriptionConfig(value: unknown): MqttSubscriptionConfig | null {
  if (typeof value !== 'object' || value === null || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const source = value as Record<string, unknown>;
  const topic = typeof source.topic === 'string' ? source.topic.trim() : '';
  if (!topic) return null;
  return { topic, qos: source.qos === 1 ? 1 : 0, adapter: sanitizeMqttAdapterConfig(source.adapter) };
}

/** 从 legacy topic 字符串生成 EPV 订阅，兼容逗号分隔旧场景。 */
function createSubscriptionsFromLegacyTopic(topic: string): MqttSubscriptionConfig[] {
  return topic.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 32).map((item) => ({ topic: item, qos: 0, adapter: { kind: 'epv' } }));
}

export function sanitizeFetchConfig(config: unknown): FetchConfig {
  if (typeof config !== 'object' || config === null) return { ...DEFAULT_FETCH_CONFIG };
  const obj = config as Record<string, unknown>;
  const url = typeof obj.url === 'string' ? obj.url.trim().slice(0, 2048) : '';
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim().slice(0, 256) : '';
  const method = obj.method === 'GET' ? 'GET' : 'POST';
  return { url, apiKey, method, syncIntervalSeconds: sanitizeFetchSyncIntervalSeconds(obj.syncIntervalSeconds) };
}

/** 归一化 fetch 定时同步间隔（秒）：非数值回退默认；0 与负数表示关闭定时；1~9 收敛到最小 10 秒，上限 1 小时。 */
export function sanitizeFetchSyncIntervalSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_FETCH_SYNC_INTERVAL_SECONDS;
  const seconds = Math.trunc(value);
  if (seconds <= 0) return 0;
  return Math.min(FETCH_SYNC_INTERVAL_MAX_SECONDS, Math.max(FETCH_SYNC_INTERVAL_MIN_SECONDS, seconds));
}

/** 归一化场景 MQTT 配置，地址为空但 IP 存在时自动补齐默认 WebSocket 地址。 */
export function sanitizeMqttConfig(config: Omit<MqttConfig, 'subscriptions'> & { subscriptions?: unknown }): MqttConfig {
  const ip = config.ip.trim();
  const address = config.address.trim() || createMqttAddressFromIp(ip);
  const legacyTopic = config.topic.trim() || DEFAULT_STACKER_MQTT_TOPIC;
  const rawSubscriptions = Array.isArray(config.subscriptions) ? config.subscriptions : [];
  const subscriptions = rawSubscriptions.map(sanitizeMqttSubscriptionConfig).filter((item): item is MqttSubscriptionConfig => Boolean(item));
  const normalizedSubscriptions = subscriptions.length ? subscriptions : createSubscriptionsFromLegacyTopic(legacyTopic);
  const topic = normalizedSubscriptions.map((item) => item.topic).join(',') || DEFAULT_STACKER_MQTT_TOPIC;
  const simulatorAssetCode = config.simulatorAssetCode.trim() || DEFAULT_STACKER_SIMULATOR_ASSET_CODE;
  const simulatorIntervalMs = Number.isFinite(config.simulatorIntervalMs) ? Math.max(100, Math.trunc(config.simulatorIntervalMs)) : DEFAULT_STACKER_SIMULATOR_INTERVAL_MS;

  return {
    enabled: config.enabled,
    ip,
    address,
    topic,
    subscriptions: normalizedSubscriptions,
    simulatorEnabled: config.simulatorEnabled,
    simulatorAssetCode,
    simulatorScenario: normalizeStackerSimulationScenario(config.simulatorScenario),
    simulatorIntervalMs,
  };
}

/** 将外部输入约束到受支持的 Stacker 本地模拟场景。 */
export function normalizeStackerSimulationScenario(value: unknown): StackerSimulationScenario {
  return STACKER_SIMULATION_SCENARIOS.includes(value as StackerSimulationScenario)
    ? (value as StackerSimulationScenario)
    : DEFAULT_MQTT_CONFIG.simulatorScenario;
}

/** 将模型资产编号前缀压缩成稳定可读片段，避免导入实例编号包含路径类非法字符。 */
function normalizeModelAssetCodePrefix(prefix: string | undefined): string {
  const sanitized = (prefix ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_')
    .slice(0, 64);

  return sanitized || DEFAULT_MODEL_ASSET_CODE_PREFIX;
}

/** 从实体 ID 提取短编号，作为导入模型实例级资产编号的唯一后缀。 */
function createEntityShortId(entityId: string): string {
  const shortId = entityId.replace(/^entity_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase();
  return shortId || '00000000';
}

/** 生成导入模型实例资产编号，前缀来自模型包，后缀来自当前实体 ID。 */
export function createModelAssetCode(prefix: string | undefined, entityId: string): string {
  return `${normalizeModelAssetCodePrefix(prefix)}-${createEntityShortId(entityId)}`.slice(0, MODEL_ASSET_CODE_MAX_LENGTH);
}

/** 复制、粘贴和阵列时沿用原编号前缀，但必须用新实体 ID 重新生成实例编号。 */
export function extractModelAssetCodePrefix(assetCode: string | undefined): string | undefined {
  const normalizedAssetCode = assetCode?.trim();
  if (!normalizedAssetCode) return undefined;

  const separatorIndex = normalizedAssetCode.lastIndexOf('-');
  return separatorIndex > 0 ? normalizedAssetCode.slice(0, separatorIndex) : normalizedAssetCode;
}

export type SceneDocument = {
  id: string;
  name: string;
  entityIds: string[];
  entities: Record<string, Entity>;
  selectedEntityId: string | null;
  mqttConfig: MqttConfig;
  sceneSettings: SceneSettings;
  fetchConfig: FetchConfig;
};

export function createEmptySceneDocument(name = 'Untitled Scene'): SceneDocument {
  return {
    id: createId('scene'),
    name,
    entityIds: [],
    entities: {},
    selectedEntityId: null,
    mqttConfig: DEFAULT_MQTT_CONFIG,
    sceneSettings: createDefaultSceneSettings(),
    fetchConfig: DEFAULT_FETCH_CONFIG,
  };
}

/** 创建一个仅用于 Hierarchy 分组的文件夹实体，不参与 Babylon 运行时渲染。 */
export function createFolderEntity(name: string): Entity {
  const id = createId('folder');
  const trimmedName = name.trim();

  return {
    id,
    name: trimmedName.length > 0 ? trimmedName : '新建文件夹',
    isFolder: true,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
    },
  };
}

/** 创建一个内置 Mesh 实体，默认可见且未锁定。 */
export function createMeshEntity(meshKind: MeshKind, position: Vector3Data = vector3()): Entity {
  const id = createId('entity');
  const displayName = meshKind.charAt(0).toUpperCase() + meshKind.slice(1);

  return {
    id,
    name: displayName,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      meshRenderer: {
        meshKind,
        materialColor: '#8ab4f8',
      },
    },
  };
}

/** 创建可选择、可移动和可缩放的天空背景实体。 */
export function createSkyboxEntity(
  skybox: SceneSkyboxSettings,
  position: Vector3Data = vector3(0, 0, 0),
): Entity {
  const normalized = sanitizeSceneSkybox(skybox);
  if (!normalized) throw new Error('天空盒资源配置无效。');
  const id = createId('entity');
  const fileName = normalized.sourcePath.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? '天空盒';
  const displayName = fileName.replace(/\.(hdr|exr)$/i, '').trim() || '天空盒';

  return {
    id,
    name: `天空盒 ${displayName}`,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(0, normalized.rotationDegrees * Math.PI / 180, 0),
        scale: vector3(1, 1, 1),
      },
      skybox: createSkyboxComponent(normalized),
    },
  };
}

/** 创建一个内置虚拟定位线框实体，资产编号随实体 ID 自动生成。 */
export function createLocatorEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');
  const assetId = `LOC-${id.replace(/^entity_/, '').slice(0, 8).toUpperCase()}`;

  return {
    id,
    name: '虚拟定位线框',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      locator: {
        assetId,
        storageDepth: 'near',
        length: 1,
        width: 1,
        height: 1,
        columns: 1,
        layers: 1,
        startColumn: 1,
        startLayer: 1,
        columnReversed: false,
        columnGap: 0,
        layerGap: 0,
        deviceAssetCode: '',
        aisleCode: '',
        rowNumber: 1,
      },
    },
  };
}

/** 创建一个 CAD/DXF 网格参考图实体，默认锁定且只作为布局参考层使用。 */
export function createCadReferenceEntity(
  sourcePath: string,
  sourceUrl: string,
  displayName: string,
  cadReference: Omit<CadReferenceComponent, 'sourcePath' | 'sourceUrl'>,
  position: Vector3Data = vector3(),
): Entity {
  const id = createId('entity');
  const trimmedName = displayName.trim();

  return {
    id,
    name: trimmedName.length > 0 ? trimmedName : 'CAD参考图',
    visible: true,
    locked: true,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      cadReference: {
        sourcePath,
        sourceUrl,
        ...cadReference,
      },
    },
  };
}

/** 创建一个基础灯光实体，默认可见且未锁定。 */
export function createLightEntity(lightKind: LightKind, position?: Vector3Data): Entity {
  const id = createId('entity');
  const displayName = `${lightKind.charAt(0).toUpperCase()}${lightKind.slice(1)} Light`;
  const defaultPosition = lightKind === 'hemispheric' ? vector3(0, 2, 0) : vector3(0, 3, 0);
  const lightPosition = position ? vector3(position.x, position.y, position.z) : defaultPosition;

  return {
    id,
    name: displayName,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: lightPosition,
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      light: {
        lightKind,
        intensity: 0.8,
        ...(lightKind === 'spot' ? { angle: DEFAULT_SPOT_ANGLE, exponent: DEFAULT_SPOT_EXPONENT } : {}),
        ...(lightKind === 'rectArea' ? { width: DEFAULT_AREA_LIGHT_SIZE, height: DEFAULT_AREA_LIGHT_SIZE } : {}),
      },
    },
  };
}

/** 创建一个模型生成器实体，默认只保存空配置，不直接生成运行时模型。 */
export function createModelGeneratorEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');

  return {
    id,
    name: '模型生成器',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      modelGenerator: createDefaultModelGeneratorComponent(),
      clickEventBinding: createGeneratorClickEventBindingComponent(),
    },
  };
}

/** 创建一个设备产生器实体，默认空配置；运行预览时按 MQTT 消息克隆模板实例。 */
export function createDeviceSpawnerEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');

  return {
    id,
    name: '设备产生器',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      deviceSpawner: createDefaultDeviceSpawner(),
      clickEventBinding: createGeneratorClickEventBindingComponent(),
    },
  };
}

/** 创建 AGV 产生器；复用设备生成能力，实体位置同时作为所选地图的二维原点。 */
export function createAgvSpawnerEntity(position: Vector3Data = vector3()): Entity {
  const entity = createDeviceSpawnerEntity(position);
  return {
    ...entity,
    name: 'AGV产生器',
    components: {
      ...entity.components,
      agvMap: createDefaultAgvMapComponent(),
    },
  };
}

/** 创建涂装线产生器；Transform 作为内置路线的局部坐标原点。 */
export function createPaintingLineGeneratorEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');
  return {
    id,
    name: '涂装线产生器',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      paintingLineGenerator: createDefaultPaintingLineGeneratorConfig(),
      clickEventBinding: createGeneratorClickEventBindingComponent(),
    },
  };
}

/** 创建自动巡检 POI；实体 Transform 作为整条路线的局部坐标原点。 */
export function createAutoPatrolEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');
  return {
    id,
    name: '自动巡检',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      autoPatrol: createDefaultAutoPatrolComponent(),
    },
  };
}

/** 创建全场唯一的手动漫游出生点；Transform.position 表示人物脚底世界坐标。 */
export function createManualRoamSpawnEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');
  return {
    id,
    name: '手动漫游初始位置',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      manualRoamSpawn: {},
    },
  };
}

/** 创建点击事件绑定 POI；纯逻辑组件，运行预览态按设备类型匹配点击命中并执行效果。 */
export function createClickEventBindingEntity(position: Vector3Data = vector3()): Entity {
  const id = createId('entity');

  return {
    id,
    name: '点击事件绑定',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      clickEventBinding: createDefaultClickEventBindingComponent(),
    },
  };
}

/** 创建一个 POI 内置 EFF 实体，默认在编辑态持续播放并支持完整 Transform。 */
export function createPoiEffectEntity(effectKind: PoiEffectKind, position: Vector3Data = vector3()): Entity {
  const id = createId('entity');
  const definition = getPoiEffectDefinition(effectKind);

  return {
    id,
    name: definition.name,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      poiEffect: createDefaultPoiEffectComponent(effectKind),
    },
  };
}

/** 创建一个导入模型实体，参数化配置会随实体一起保存到场景文档。 */
export function createModelEntity(
  sourcePath: string,
  sourceUrl: string,
  displayName: string,
  unitInfo: ModelLengthUnitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO,
  position: Vector3Data = vector3(),
  parameterConfig?: ModelParameterConfig,
  scriptAssets?: ModelScriptAsset[],
  parameterScriptMetadata?: unknown[],
  animationScriptMetadata?: unknown[],
  defaultAssetCodePrefix?: string,
  assetRevision?: string,
  dataDrivenConfig?: unknown,
  builtInSlotBindingConfig?: unknown,
  layerChangePlatformBindingConfig?: unknown,
  runtimeCapabilities?: unknown,
  deviceType?: string,
  metaExtensions?: unknown,
): Entity {
  const id = createId('entity');
  const trimmedName = displayName.trim();
  const normalizedDataDrivenConfig = normalizeModelDataDrivenConfig(dataDrivenConfig);
  const normalizedBuiltInSlotBindingConfig = normalizeBuiltInSlotBindingConfig(builtInSlotBindingConfig);
  const normalizedLayerChangePlatformBindingConfig = normalizeLayerChangePlatformBindingConfig(layerChangePlatformBindingConfig);
  const assetCode = createModelAssetCode(normalizedDataDrivenConfig?.device.defaultAssetCode ?? defaultAssetCodePrefix, id);
  const telemetryDeviceType = normalizedDataDrivenConfig?.device.devType
    ?? (normalizeTelemetryDeviceType(deviceType)?.startsWith('agv') ? normalizeTelemetryDeviceType(deviceType) : undefined);
  const telemetryBinding = telemetryDeviceType
    ? createDefaultTelemetryBinding(telemetryDeviceType, normalizedDataDrivenConfig?.device.modelForwardAxis)
    : null;

  return {
    id,
    name: trimmedName.length > 0 ? trimmedName : 'Imported Model',
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      transform: {
        position: vector3(position.x, position.y, position.z),
        rotation: vector3(),
        scale: vector3(1, 1, 1),
      },
      modelAsset: {
        assetCode,
        ...modelDeviceTypeField(deviceType),
        sourcePath,
        sourceUrl,
        ...(assetRevision ? { assetRevision } : {}),
        lengthUnit: unitInfo.lengthUnit,
        unitScaleToMeters: unitInfo.unitScaleToMeters,
        ...(scriptAssets?.length ? { scriptAssets } : {}),
        ...(parameterScriptMetadata?.length ? { parameterScriptMetadata } : {}),
        ...modelRuntimeCapabilitiesField(runtimeCapabilities),
        ...(animationScriptMetadata?.length ? { animationScriptMetadata } : {}),
        ...(parameterConfig
          ? {
              parameterConfig,
              parameterValues: createDefaultModelParameterValues(parameterConfig),
            }
          : {}),
        ...(normalizedDataDrivenConfig ? { dataDrivenConfig: normalizedDataDrivenConfig } : {}),
        ...(normalizedBuiltInSlotBindingConfig ? { builtInSlotBindingConfig: normalizedBuiltInSlotBindingConfig } : {}),
        ...(normalizedLayerChangePlatformBindingConfig ? { layerChangePlatformBindingConfig: normalizedLayerChangePlatformBindingConfig } : {}),
        ...modelMetaExtensionsField(metaExtensions),
      },
      ...(telemetryBinding ? { telemetryBinding } : {}),
    },
  };
}
