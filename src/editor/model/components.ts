import type { SkyboxEnvironmentResource } from '../../../electron/shared/sceneSkyboxContract.ts';
import type { EffectConfiguration } from './effectConfiguration';
import type { CompositionResourceReference } from '../../../electron/shared/compositionTypes';
import type { ModelMetaExtensions } from '../../../electron/shared/modelMetaExtensions.ts';
import type { DigitalTwinEffectConfig, DigitalTwinEffectKind } from './digitalTwinEffect';
import type { DataPlatformModelIdentity } from '../../../electron/shared/sceneModelUpdatePlan';
import type { AlarmManagerComponent } from './alarmManager';
import type { DeviceFloatingBoardComponent } from './deviceFloatingBoard';
import type { Vector3Data } from './math';
import type { InspectionBinding } from './inspectionBinding';
import type { BuiltInSlotBindingConfig, LayerChangePlatformBindingConfig, LocatorBuiltInBinding } from './builtInSlotBinding';
import type { ModelParameterConfig, ModelParameterValues } from './modelParameters';
import type { ModelSourceLengthUnit } from './sceneUnits';
import type {
  ModelDataDrivenConfig,
  TelemetryBindingComponent,
  TelemetryCoordinateMode,
  TelemetryGeoFieldMapping,
} from './telemetryBinding';
import type { CompositeDeviceFolderComponent, DevicePartBindingComponent } from './devicePartBinding';
import type { EntityLightingSettings } from '../../../electron/shared/sceneLightingBakeContract';
import type { AgvMapDefinition, AgvMapPoint, AgvMapSceneAxis, AgvRouteHighlightConfig } from './agvMap';
import type { CargoContactSelection, CargoContactSupport } from './cargoContact';
import type { PaintingLineGeneratorConfig } from './paintingLineGenerator';

export type TransformComponent = {
  position: Vector3Data;
  rotation: Vector3Data;
  scale: Vector3Data;
};

export type MeshKind = 'cube' | 'sphere' | 'plane';

export type MeshRendererComponent = {
  meshKind: MeshKind;
  materialColor: string;
};

export type DataPlatformScreenRenderMode = 'iframe' | 'texture';

/** 数据中台大屏的场景绑定；screenUrl 用于交互 Overlay，thumbnailUrl 用于纹理降级。 */
export type DataPlatformScreenComponent = {
  projectId: string;
  screenId: string;
  screenUrl?: string;
  thumbnailUrl?: string;
  renderMode: DataPlatformScreenRenderMode;
  widthMeters: number;
  heightMeters: number;
};

export type SkyboxFormat = 'hdr' | 'exr';
export type SkyboxResolution = 256 | 512 | 1024;

/** 天空背景配置：保留 HDR/EXR 原图与旧位姿数据，运行时只使用独立 ENV 和水平旋转。 */
export type SkyboxComponent = {
  environment?: SkyboxEnvironmentResource;
  /** DIST 仅保留源身份；为 false 时三个源地址为空，不可用于重新烘焙。 */
  sourceAvailable?: false;
  packagePath: string;
  sourcePath: string;
  sourceUrl: string;
  assetRevision?: string;
  dataPlatformResourceId?: string;
  format: SkyboxFormat;
  intensity: number;
  resolution: SkyboxResolution;
};

export type LocatorStorageDepth = 'near' | 'far';

/** 定位线框的 fetch 数据驱动配置；区别于 MQTT 遥测驱动，由 HTTP 接口按排号拉取库存数据。 */
export type LocatorFetchDriveConfig = {
  enabled: boolean;
  /** 货箱模板来源：场景内模型生成器实体 ID；空 = 内置立方体回退。 */
  cargoGeneratorId?: string;
};

export type LocatorComponent = {
  assetId: string;
  storageDepth: LocatorStorageDepth;
  length: number;
  width: number;
  height: number;
  columns: number;
  layers: number;
  startColumn: number;
  startLayer: number;
  /** 列反向：true 时靠近原点侧为大数列（仅翻转列号映射，几何不变）。 */
  columnReversed: boolean;
  columnGap: number;
  layerGap: number;
  deviceAssetCode: string;
  /** 关联巷道编号：堆垛机/多穿车等运载设备与站台/内置货格等库位设备共用；当前仅存值，关联逻辑待补。 */
  aisleCode: string;
  rowNumber: number;
  /** fetch 数据驱动；缺省表示不启用。 */
  fetchDrive?: LocatorFetchDriveConfig;
  /** 内置货格绑定标记；存在且 parentId 指向声明了绑定的模型实体时，维度与位置由宿主模型驱动。 */
  builtInBinding?: LocatorBuiltInBinding;
  /** 内置货格留存：设备放货后货物保留在格口，直到设备再次取货；缺省 false（按 fetch/即时销毁）。 */
  retainCargo?: boolean;
};

export type CadReferenceOriginMode = 'center';
export type CadReferenceImportMode = 'exact' | 'large-preview';
/** CAD 单位判定来源：DXF 明确声明、MEASUREMENT 推断、毫米兜底或旧场景兼容。 */
export type CadReferenceUnitDetection = 'insunits' | 'measurement' | 'fallback' | 'legacy';

export type CadReferenceLayerStat = {
  name: string;
  entityCount: number;
  polylineCount: number;
  pointCount: number;
};

export type CadReferenceBounds = {
  min: Vector3Data;
  max: Vector3Data;
  size: Vector3Data;
  center: Vector3Data;
};

export type CadReferenceComponent = {
  sourcePath: string;
  sourceUrl: string;
  sourceFileSizeBytes: number;
  importMode: CadReferenceImportMode;
  sourceUnitCode: number | null;
  sourceUnitName: string;
  unitDetection: CadReferenceUnitDetection;
  unitScaleToMeters: number;
  originMode: CadReferenceOriginMode;
  /** CAD 线稿居中点在 AGV 原始地图米制坐标中的位置。 */
  agvMapOrigin?: AgvMapPoint;
  lineColor: string;
  opacity: number;
  layerStats: CadReferenceLayerStat[];
  bounds: CadReferenceBounds;
  polylineCount: number;
  pointCount: number;
};

export type ModelScriptAsset = {
  path: string;
  sourceUrl: string;
  name: string;
};

/** 发布工程包固定的完整模型包内容版本，后台同步不得替换。 */
export type ModelSourceSnapshot = {
  contentSha256: string;
  composition?: true;
  compositionResource?: CompositionResourceReference;
  /** 组合固定包成员保留的原始模型类型标识，供点击事件等按设备类型匹配，不触发普通模型同步。 */
  originModel?: import('../../../electron/shared/clickEventModelIdentity').CompositionOriginModelIdentity;
};

/** 可复用的模型资产模板，不包含实例级 assetCode。 */
export type ModelAssetTemplate = {
  /** 中台 model_device_type.devType；缺失表示旧模型尚未配置。 */
  deviceType?: string;
  /** 模型版本更新时保留来源和包内身份，避免跨中台误关联。 */
  dataPlatformModel?: DataPlatformModelIdentity;
  sourcePath: string;
  sourceUrl: string;
  sourceSnapshot?: ModelSourceSnapshot;
  assetRevision?: string;
  /** 仅实际模型源声明且配置校验通过时允许只读共享，旧包继续完整隔离。 */
  runtimeCapabilities?: import('../../../electron/shared/modelRuntimeCapabilities.ts').ModelRuntimeCapabilities;
  lengthUnit: ModelSourceLengthUnit;
  unitScaleToMeters: number;
  scriptAssets?: ModelScriptAsset[];
  parameterScriptMetadata?: unknown[];
  animationScriptMetadata?: unknown[];
  parameterConfig?: ModelParameterConfig;
  parameterValues?: ModelParameterValues;
  dataDrivenConfig?: ModelDataDrivenConfig;
  /** 模型包声明的内置货格绑定映射；缺省表示该模型不支持内置货格。 */
  builtInSlotBindingConfig?: BuiltInSlotBindingConfig;
  /** 模型包声明的换层站台绑定映射；缺省表示该模型不支持换层站台。 */
  layerChangePlatformBindingConfig?: LayerChangePlatformBindingConfig;
  /** 模型包 meta.json 中与 dataDriven 平级的扩展顶层字段。 */
  metaExtensions?: ModelMetaExtensions;
};

/** 运行时模型资产组件，在模板基础上追加实例级资产编号。 */
export type ModelAssetComponent = ModelAssetTemplate & {
  assetCode: string;
  /** 高精度详情是实例绑定，不进入生成器通用模型模板。 */
  inspection?: InspectionBinding;
};

/**
 * 旧版模型矩阵阵列中的隐藏逻辑项。
 * 仅用于兼容已有场景文件；新阵列会创建真实 Scene Entity，并使用 modelArrayInstance 关联渲染源。
 */
export type ModelArrayItem = {
  id: string;
  name: string;
  assetCode: string;
  /** 相对源模型的世界坐标偏移。 */
  offset: Vector3Data;
};

/** 旧版挂载在源模型实体上的隐藏矩阵阵列，反序列化时会迁移为独立实体。 */
export type ModelArrayComponent = {
  items: ModelArrayItem[];
};

/**
 * 独立模型实体的矩阵实例关联。
 * 实体仍保留名称、资产编号、Transform、显隐和锁定等完整编辑语义，Babylon 运行时只复用 sourceEntityId 的模型几何。
 */
export type ModelArrayInstanceComponent = {
  sourceEntityId: string;
};

/** 模型生成器的导入模型目标，保存资产索引信息和完整模型模板。 */
export type ModelGeneratorModelTarget = {
  kind: 'model';
  assetId: string;
  displayName: string;
  packagePath?: string;
  thumbnailUrl?: string;
  modelAsset: ModelAssetTemplate;
  /** 模型包提供的可选支撑位定义；随目标保存，供场景独立配置。 */
  cargoContactSupports?: CargoContactSupport[];
  /** 当前选择的支撑位；选择后替代整体包围盒底面，未选择时保持原行为。 */
  cargoContact?: CargoContactSelection;
};

/** 模型生成器的内置 Mesh 目标，保存创建基础几何体所需字段。 */
export type ModelGeneratorMeshTarget = {
  kind: 'mesh';
  meshKind: MeshKind;
  displayName: string;
  materialColor: string;
};

/**
 * 模型生成器的组合资源库引用目标：只存 libraryId + revision（拖入时钉死版本），
 * 组合定义与成员参数固化在组合包 composition.json 中，运行时经 loadComposition IPC 现取。
 */
export type ModelGeneratorCompositionTarget = {
  kind: 'composition';
  libraryId: string;
  revision: string;
  displayName: string;
  thumbnailUrl?: string;
  /** 拖入时组合的成员数量，仅作 Inspector 摘要展示。 */
  memberCount?: number;
};

/** 模型生成器可生成的目标类型集合。 */
export type ModelGeneratorTarget = ModelGeneratorModelTarget | ModelGeneratorMeshTarget | ModelGeneratorCompositionTarget;

/** 模型生成器规则，根据属性名和值选择一个生成目标。 */
export type ModelGeneratorRule = {
  id: string;
  attributeName: string;
  attributeValue: string;
  target: ModelGeneratorTarget | null;
};

/** 模型生成器组件，作为纯货箱模板库保存默认目标与规则；由设备遥测绑定或定位线框 fetch 驱动引用。 */
export type ModelGeneratorComponent = {
  defaultTarget: ModelGeneratorTarget | null;
  rules: ModelGeneratorRule[];
};

/**
 * 设备产生器组件：运行预览时按 MQTT 消息（s=spawnerCode）动态克隆模板实体生成设备实例，
 * 超时无消息或收到下线点位后销毁。模型与参数全部从模板实体派生，assetCode 由消息 e 字段提供。
 */
export type DeviceSpawnerTemplateRule = {
  id: string;
  attributeName: string;
  attributeValue: string;
  /** 命中后使用的场景模板实例；null 表示回退默认模板。 */
  templateEntityId: string | null;
};

export type DeviceSpawnerComponent = {
  /** 产生器 id，与消息 s 字段严格匹配。 */
  spawnerCode: string;
  /** 场景模板实例 id（带 modelAsset 的设备实体）；模板自身不参与驱动。 */
  templateEntityId: string | null;
  /** 无消息自动销毁超时（秒）。 */
  timeoutSeconds: number;
  /** 按顺序匹配消息字段并选择模板；当前由 AGV 产生器编辑和使用。 */
  templateRules: DeviceSpawnerTemplateRule[];
  /** 室外 GPS/北斗遥测坐标模式；缺省视为 local-meters，旧场景不写入。 */
  coordinateMode?: TelemetryCoordinateMode;
  /** 室外 GPS/北斗遥测字段名自定义映射；缺省自动匹配常见别名。 */
  geoFields?: TelemetryGeoFieldMapping;
  /** 是否为生成的动态设备绘制轨迹尾迹；缺省关闭。 */
  geoTrackEnabled?: boolean;
  /** 是否为生成的动态设备启用电子围栏越界检测告警；缺省关闭。 */
  geoGeofenceAlarmEnabled?: boolean;
};

/** AGV 产生器的地图显示配置；实体位置是地图 (0,0)，比例尺单位为米/地图单位。 */
export type AgvMapComponent = {
  mapId: string | null;
  importedMap?: AgvMapDefinition;
  showTrajectories: boolean;
  showBaseMap: boolean;
  nodeRadius: number;
  routeHighlight: AgvRouteHighlightConfig;
  xAxis: AgvMapSceneAxis;
  yAxis: AgvMapSceneAxis;
  scale: number;
};

export type CameraComponent = {
  fov: number;
  near: number;
  far: number;
};

export type LightKind = 'hemispheric' | 'directional' | 'point' | 'spot' | 'rectArea';

export type LightComponent = {
  lightKind: LightKind;
  intensity: number;
  /** 缺少颜色和范围时沿用 Babylon 的既有默认值。 */
  color?: string;
  groundColor?: string;
  range?: number;
  /** 聚光灯完整锥角（弧度）及光束衰减指数。 */
  angle?: number;
  exponent?: number;
  /** 矩形发光面尺寸，单位为米。 */
  width?: number;
  height?: number;
  /** 作业灯可在昼夜变化时保持亮度，旧灯光继续随环境变暗。 */
  nightBehavior?: 'dim' | 'keep';
};

/** POI 库内置 EFF 的稳定类型集合。 */
export type PoiEffectKind =
  | 'alarm-pulse'
  | 'warning-beacon'
  | 'locator-beam'
  | 'radar-scan'
  | 'fire'
  | 'smoke'
  | 'sparks'
  | 'steam-leak'
  | 'gas-leak'
  | 'water-jet'
  | 'pipeline-flow-particles'
  | 'pipeline-flow-arrows'
  | 'moving-double-arrow'
  | 'cargo-target-frame'
  | 'conveyor-direction'
  | 'evacuation-route'
  | 'light-wall-fence'
  | ConveyorArrowEffectKind
  | DigitalTwinEffectKind;

export type ConveyorArrowEffectKind = 'conveyor-arrow-single' | 'conveyor-arrow-chevron' | 'conveyor-arrow-segmented'
  | 'conveyor-arrow-ribbon' | 'conveyor-arrow-double' | 'conveyor-arrow-speed';

/** 局部 X/Z 平面的输送方向箭头，尺寸单位为米。 */
export type ConveyorArrowEffectConfig = { length: number; width: number; opacity: number; count: number; reverse: boolean };

export type LightWallFencePoint = { x: number; z: number };

/** 围栏局部 X/Z 平面轮廓，首尾由运行时闭合，高度以米计。 */
export type LightWallFenceConfig = { height: number; opacity: number; points: LightWallFencePoint[] };

/** EFF 实体只持久化可编辑参数，Babylon 运行时资源不进入场景文件。 */
export type PoiEffectComponent = {
  effectKind: PoiEffectKind;
  configuration?: EffectConfiguration;
  lightWall?: LightWallFenceConfig;
  conveyorArrow?: ConveyorArrowEffectConfig;
  visual?: DigitalTwinEffectConfig;
  enabled: boolean;
  primaryColor: string;
  secondaryColor: string;
  intensity: number;
  speed: number;
  density: number;
};

export type AutoPatrolPathType = 'smooth' | 'linear';

export type AutoPatrolPlaybackMode = 'once' | 'loop' | 'ping-pong';

export type AutoPatrolViewMode = 'first-person' | 'third-person' | 'orbit';

export type AutoPatrolEventResponse = 'panel' | 'highlight' | 'screenshot' | 'pause' | 'report';

export type AutoPatrolTriggerRegionShape = 'box' | 'sphere';

export type AutoPatrolEventTrigger =
  | { kind: 'waypoint'; waypointId: string }
  | { kind: 'distance'; waypointId: string; radiusMeters: number }
  | { kind: 'region-enter' | 'region-leave'; regionId: string }
  | { kind: 'manual' };

export type AutoPatrolEventDefinition = {
  id: string;
  name: string;
  enabled: boolean;
  /** 是否计入本次巡检的异常事件汇总。 */
  anomaly?: boolean;
  trigger: AutoPatrolEventTrigger;
  responses: AutoPatrolEventResponse[];
  targetEntityId: string | null;
  cooldownSeconds: number;
  oncePerPatrol: boolean;
  businessData: Record<string, string | number | boolean | null>;
};

/** 触发区域坐标相对于巡检路线实体，运行时按路线 Transform 转换为有向包围盒。 */
export type AutoPatrolTriggerRegion = {
  id: string;
  name: string;
  enabled: boolean;
  /** 旧场景缺少该字段时按 box 处理。 */
  shape?: AutoPatrolTriggerRegionShape;
  center: Vector3Data;
  size: Vector3Data;
  /** 球形区域半径；旧数据缺失时取 size 最大边的一半。 */
  radiusMeters?: number;
  color: string;
  alert: boolean;
};

export type AutoPatrolCameraConfig = {
  eyeHeightMeters: number;
  thirdPersonDistanceMeters: number;
  thirdPersonHeightMeters: number;
  thirdPersonRotationOffsetDegrees: number;
  approachDistanceMeters: number;
  transitionSeconds: number;
};

/** 自动巡检节点内部保存完整 ArcRotateCamera 位姿；坐标相对于巡检实体原点。 */
export type AutoPatrolCameraPose = {
  alpha: number;
  beta: number;
  radius: number;
  target: Vector3Data;
};

/** 保留到达动作 ID，事件定义统一存放在路线 events 中。 */
export type AutoPatrolWaypoint = {
  id: string;
  pose: AutoPatrolCameraPose;
  travelDurationSeconds: number;
  dwellSeconds: number;
  arrivalActions: string[];
};

export type AutoPatrolComponent = {
  enabled: boolean;
  autoStart: boolean;
  isDefault?: boolean;
  tags?: string[];
  pathType: AutoPatrolPathType;
  playbackMode: AutoPatrolPlaybackMode;
  useRouteSpeed?: boolean;
  speedMetersPerSecond?: number;
  automaticViewSwitching?: boolean;
  camera?: AutoPatrolCameraConfig;
  triggerRegions?: AutoPatrolTriggerRegion[];
  events?: AutoPatrolEventDefinition[];
  waypoints: AutoPatrolWaypoint[];
};

/** 人物只引用模型文件，不执行模型库中的设备脚本。 */
export type ManualRoamAvatar = Pick<ModelAssetTemplate, 'sourcePath' | 'sourceUrl' | 'assetRevision' | 'sourceSnapshot' | 'dataPlatformModel'> & {
  name: string;
};

/** 缺省 avatar 兼容旧场景，继续使用内置人物。 */
export type ManualRoamSpawnComponent = { avatar?: ManualRoamAvatar };

/** 点击事件绑定支持的事件类型；click-cell 命中货架虚拟货格单元格时触发，同一绑定中优先于 click。 */
export type ClickEventBindingEventType = 'click' | 'click-cell';

/** 生成器事件的作用对象；缺省保持普通货物、动态设备及涂装线小车的历史行为。 */
export type ClickEventBindingGeneratedTarget = 'generated-unit' | 'painting-line-stopper';

/** 点击命中后执行的效果类型，单个事件内同类效果只保留一条；show-chart 命中后通过 postMessage 通知宿主页面展示图表。 */
export type ClickEventBindingEffect = 'highlight' | 'focus' | 'follow' | 'show-chart' | 'open-inspection-detail';

/** show-chart 效果绑定的数据中台大屏引用；projectId/screenId 供发布 Viewer 请求宿主切换大屏，id 兼容旧图表事件。 */
export type ClickEventBindingChartRef = {
  id: string;
  projectId?: string;
  screenId?: string;
  name: string;
  thumbnailUrl?: string;
};

/** highlight 效果参数：堆垛机/RGV 等轨道设备点击高亮时可排除固定轨道网格，只描设备本体。 */
export type ClickEventBindingHighlightOptions = {
  excludeFixedTrack?: boolean;
};

/** 绑定的设备类型条目，以模型包 sourceUrl 作为运行态匹配主键。 */
export type ClickEventBindingDeviceType = {
  id: string;
  /** 资产索引条目 ID，仅编辑期展示与追溯使用。 */
  assetId: string;
  displayName: string;
  thumbnailUrl?: string;
  sourcePath: string;
  sourceUrl: string;
  assetRevision?: string;
  /** 经数据中台确认的稳定模型身份；历史场景可缺省，后续同步成功时补齐。 */
  dataPlatformModel?: DataPlatformModelIdentity;
  /** 发布导出场景改写旧版中台槽位 URL 到组合副本路径时，保留中台资源键供多个组合副本对齐。 */
  resourceKey?: string;
  /** 发布导出场景同时存在普通本地模型与同源组合固定包副本时，保留原本地路径摘要供运行态对齐。 */
  localPathSha256?: string;
  /** 跨项目或工程/共享库复用的本地模型保留相对 Assets/Models 路径摘要供运行态对齐。 */
  portablePathSha256?: string;
};

/** 设备类型列表单元；deviceType 为 null 表示待配置的空槽，从模型库拖入后填充。 */
export type ClickEventBindingDeviceSlot = {
  id: string;
  deviceType: ClickEventBindingDeviceType | null;
};

/** 单条事件配置：事件类型 + 命中后执行的效果列表；chart 为 show-chart 效果的参数，highlight 为高亮效果的参数。 */
export type ClickEventBindingEvent = {
  id: string;
  eventType: ClickEventBindingEventType;
  /** 生成器事件的作用对象；缺省为 generated-unit，涂装线停止器使用 painting-line-stopper。 */
  target?: ClickEventBindingGeneratedTarget;
  effects: ClickEventBindingEffect[];
  /** show-chart 效果参数：图表库中的图表引用；effects 不含 show-chart 时不保留。 */
  chart?: ClickEventBindingChartRef;
  /** highlight 效果参数；effects 不含 highlight 时不保留。 */
  highlight?: ClickEventBindingHighlightOptions;
};

/** 点击事件绑定组件，仅在运行预览态生效；事件列表中同类型事件取第一条匹配。 */
export type ClickEventBindingComponent = {
  deviceSlots: ClickEventBindingDeviceSlot[];
  events: ClickEventBindingEvent[];
};

/** 主题展示动作绑定的图表库大屏；运行时从 HTTP(S) 地址加载完整内容。 */
export type ChartMarkerThemeScreen = {
  projectId: string;
  screenId: string;
  name: string;
  screenUrl: string;
  thumbnailUrl?: string;
};

export type ChartMarkerClickAction =
  | { type: 'focus' | 'select'; targetEntityId: string }
  | { type: 'refresh' }
  | { type: 'theme'; screen?: ChartMarkerThemeScreen }
  | { type: 'scene-switch'; url: string; target: 'same-window' | 'new-window' };

export type ChartMarkerClickEvent = {
  type: 'left-click';
  actions: ChartMarkerClickAction[];
};

/** 图表立标的外观、内容和行为；可选字段兼容旧场景的空图表槽。 */
export type ChartMarkerComponent = {
  /** 缺省 ground 为旧版 XZ 平面；upright 将立起面板的旋转放入几何，实体保持标准 XYZ 轴。 */
  geometryBasis?: 'ground' | 'upright';
  /** 缺省为矩形；环形将展开内容沿闭合圆周显示。 */
  panelShape?: 'plane' | 'ring';
  /** 环形局部半径，单位为米，仍受实体 Transform 缩放影响。 */
  ringRadius?: number;
  /** 一张画面沿圆周平铺的次数；全景内容可设为 1。 */
  ringRepeat?: number;
  screenName?: string;
  contentType?: 'builtin' | 'screen' | 'video';
  /** 视频使用可发布的 HTTP(S) 直链，播放实例不进入场景。 */
  videoUrl?: string;
  videoLoop?: boolean;
  videoControls?: boolean;
  videoFit?: 'contain' | 'cover' | 'fill';
  /** 相对画面适配结果的宽、高拉伸百分比。 */
  videoStretchX?: number;
  videoStretchY?: number;
  text?: string;
  fontSize?: number;
  marquee?: boolean;
  /** 仅保存有限大小的 PNG、JPEG 或 WebP 内嵌图片。 */
  backgroundImage?: string;
  backgroundColor?: string;
  appearance?: 'line' | 'column' | 'none';
  indicatorSize?: number;
  appearanceColor?: string;
  /** 面板内容尺寸单位为像素；环形宽度为展开内容宽度，高度为环高，并受实体 Transform 缩放影响。 */
  width?: number;
  height?: number;
  /** 面板相对原位置的向上偏移，单位为米。 */
  floatHeight?: number;
  faceCamera?: boolean;
  driveMode?: 'none' | 'data';
  dataSourceEntityId?: string;
  dataField?: string;
  clickAction?: 'none' | 'focus' | 'refresh';
  clickEvents?: ChartMarkerClickEvent[];
};

export type EntityComponents = {
  /** 实体默认动静与稳定模型节点覆盖；运行时分类结果不写入文档。 */
  lighting?: EntityLightingSettings;
  transform: TransformComponent;
  meshRenderer?: MeshRendererComponent;
  dataPlatformScreen?: DataPlatformScreenComponent;
  /** POI 图表立标；面板直接绑定的大屏由 dataPlatformScreen 保存。 */
  chartMarker?: ChartMarkerComponent;
  alarmManager?: AlarmManagerComponent;
  /** 按设备类型自动派生、跟随移动设备悬浮的数据面板规则。 */
  deviceFloatingBoard?: DeviceFloatingBoardComponent;
  skybox?: SkyboxComponent;
  locator?: LocatorComponent;
  cadReference?: CadReferenceComponent;
  modelAsset?: ModelAssetComponent;
  /** @deprecated 仅用于加载旧版隐藏阵列项。 */
  modelArray?: ModelArrayComponent;
  modelArrayInstance?: ModelArrayInstanceComponent;
  modelGenerator?: ModelGeneratorComponent;
  /** 设备产生器：MQTT 消息驱动动态克隆模板实例（AGV/穿梭车等编辑期数量不确定的设备）。 */
  deviceSpawner?: DeviceSpawnerComponent;
  /** AGV 产生器附加地图；与 deviceSpawner 同实体使用。 */
  agvMap?: AgvMapComponent;
  /** 涂装线产生器：保存共享小车模板，绑定模拟实例并按内置地图、场景线体或外部累计行程驱动。 */
  paintingLineGenerator?: PaintingLineGeneratorConfig;
  /** 复合设备文件夹的组织元数据，不创建运行时几何。 */
  compositeDevice?: CompositeDeviceFolderComponent;
  /** 共享宿主模型几何的独立逻辑设备。 */
  devicePartBinding?: DevicePartBindingComponent;
  telemetryBinding?: TelemetryBindingComponent;
  camera?: CameraComponent;
  light?: LightComponent;
  poiEffect?: PoiEffectComponent;
  autoPatrol?: AutoPatrolComponent;
  manualRoamSpawn?: ManualRoamSpawnComponent;
  clickEventBinding?: ClickEventBindingComponent;
};
