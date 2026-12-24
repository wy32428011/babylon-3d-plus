import type { Mesh, Scene, StandardMaterial, TransformNode } from '@babylonjs/core';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { LocatorStorageDepth, ModelGeneratorComponent } from '../../../../editor/model/components';
import type { ExternalModelScriptRuntime, ExternalModelScriptTelemetrySnapshot } from '../../ExternalModelScriptRuntime';
import type {
  GeneratedOutputOwnerRuntimeEntry,
  LocatorRuntimeEntry,
  ModelGeneratorRuntimeEntry,
  ModelRuntimeEntry,
} from '../../SceneRuntime';
import type { RuntimeWorldBounds } from '../../runtimeNodeGeometry';
import type { DeviceTelemetrySnapshot } from '../../../mqtt/deviceTelemetry';
import type { ResolvedSpecializedTelemetryBinding } from '../specializedTelemetryBinding';

export const STACKER_DEFAULT_TRAVEL_SPEED_METERS_PER_SECOND = 0.8;
export const STACKER_DEFAULT_LIFT_SPEED_METERS_PER_SECOND = 0.3;
export const STACKER_DEFAULT_FORK_SPEED_METERS_PER_SECOND = 0.25;
/** front_ 变化触发动作收尾时，货叉收回速度倍率。 */
export const STACKER_FORK_CATCH_UP_SPEED_MULTIPLIER = 4;
/** 夹抱式（cargoPlatformNodes）伸叉的叉尖咬合深度默认值：叉尖推进到货格中心再深入该距离即停。 */
export const STACKER_CLAMP_FORK_ENGAGE_METERS = 0.05;
/** 自适应追赶速度的估算窗口下限/上限（秒）：按 front_ 变化间隔估算，夹在 0.25s~2s。 */
export const STACKER_CATCH_UP_MIN_WINDOW_SECONDS = 0.25;
export const STACKER_CATCH_UP_MAX_WINDOW_SECONDS = 2;
/** 自适应追赶速度上限（m/s），防止极端间隔下速度爆炸。 */
export const STACKER_MAX_CATCH_UP_SPEED_METERS_PER_SECOND = 8;
export const STACKER_RPM_TO_METERS_PER_SECOND = 0.01;
/** mode==4 时 front/back_signalBits 中「货箱内有货物」的位（2^17）：伸叉起点有货=放货，无货=取货。 */
export const STACKER_CARGO_PRESENT_SIGNAL_BIT = 131072;
export const STACKER_CARGO_COLOR = '#d8a03a';
export const STACKER_CARGO_EMISSIVE_COLOR = '#3a2508';
export const STACKER_CARGO_SIZE = new Vector3(0.8, 0.42, 0.8);
export const CONVEYOR_CARGO_COLOR = '#4fa3d8';
export const CONVEYOR_CARGO_EMISSIVE_COLOR = '#09283a';
export const CONVEYOR_CARGO_SIZE = new Vector3(0.72, 0.34, 0.72);
export const CONVEYOR_ANONYMOUS_CARGO_CODE = '__anonymous__';

export const SHUTTLE_DEFAULT_TRAVEL_SPEED_METERS_PER_SECOND = 1;
export const SHUTTLE_DEFAULT_FORK_SPEED_METERS_PER_SECOND = 0.25;
/** front_ 库位跳变触发动作收尾时，货叉收回速度倍率。 */
export const SHUTTLE_FORK_CATCH_UP_SPEED_MULTIPLIER = 4;
/** 自适应追赶速度的估算窗口下限/上限（秒）：按 front_ 变化间隔估算。 */
export const SHUTTLE_CATCH_UP_MIN_WINDOW_SECONDS = 0.25;
export const SHUTTLE_CATCH_UP_MAX_WINDOW_SECONDS = 2;
/** 自适应追赶速度上限（m/s），防止极端间隔下速度爆炸。 */
export const SHUTTLE_MAX_CATCH_UP_SPEED_METERS_PER_SECOND = 8;
export const SHUTTLE_RPM_TO_METERS_PER_SECOND = 0.01;
export const SHUTTLE_CARGO_COLOR = '#c9a227';
export const SHUTTLE_CARGO_EMISSIVE_COLOR = '#3a2f08';
export const SHUTTLE_CARGO_SIZE = new Vector3(0.6, 0.3, 0.45);

/** 归一化 MQTT task 字段为全局货物身份：null/0 为匿名（空串），不参与全局唯一。 */
export function normalizeCargoTask(value: number | null): string {
  return value !== null && value !== 0 ? String(value) : '';
}

/** 货物跨设备交接的视觉过渡时长（秒）：接管后从原世界位姿插值接入新设备动画。 */
export const CARGO_HANDOFF_SECONDS = 1.0;

/** 交接插值状态：adopt 时记录货物当前世界位姿，progress 到 1 后过渡结束。 */
export type CargoHandoffState = {
  fromPosition: Vector3;
  fromRotation: Quaternion;
  progress: number;
  /** 本次交接的插值总时长（秒）：越级交付按跳数除数加快（CARGO_HANDOFF_SECONDS / hops）。 */
  durationSeconds: number;
};

/** 交接插值：handoff 未完结时在接管起点与目标位姿间插值并推进进度，完结后清除并返回目标位姿。 */
export function resolveCargoHandoffPose(
  cargo: { handoff: CargoHandoffState | null },
  targetPosition: Vector3,
  targetRotation: Quaternion,
  deltaSeconds: number,
): { position: Vector3; rotation: Quaternion } {
  const handoff = cargo.handoff;
  if (!handoff) return { position: targetPosition, rotation: targetRotation };
  handoff.progress = Math.min(1, handoff.progress + deltaSeconds / handoff.durationSeconds);
  const position = Vector3.Lerp(handoff.fromPosition, targetPosition, handoff.progress);
  const rotation = Quaternion.Slerp(handoff.fromRotation, targetRotation, handoff.progress);
  if (handoff.progress >= 1) cargo.handoff = null;
  return { position, rotation };
}

/** 货物刷出初始朝向：恒为货物模板自身朝向（世界恒等），不继承载体机体/货格旋转；载货面主动旋转货物朝向的设备后续另行建模。 */
export function createCargoSpawnWorldRotation(): Quaternion {
  return Quaternion.Identity();
}

/** 以货物当前世界位姿为起点创建交接插值状态（root 无父级，本地位姿即世界位姿）。从未写过位姿的新货物返回 null：避免从世界原点飞入 / 从 Identity 自旋，首次写入直接在目标位姿稳定落位。 */
export function createCargoHandoffState(
  cargo: { root: TransformNode },
  durationSeconds: number = CARGO_HANDOFF_SECONDS,
): CargoHandoffState | null {
  if (!cargo.root.rotationQuaternion) return null;
  return {
    fromPosition: cargo.root.position.clone(),
    fromRotation: cargo.root.rotationQuaternion.clone(),
    progress: 0,
    durationSeconds: Math.max(durationSeconds, 0.05),
  };
}
export const CONVEYOR_DEFAULT_TRANSLATE_SPEED_METERS_PER_SECOND = 0.3;
export const RGV_DEFAULT_TRAVEL_SPEED_METERS_PER_SECOND = 0.8;
/** RGV 货箱交接（列接驳位 ↔ 车工位）一次完整移行时长。 */
export const RGV_CARGO_TRANSFER_SECONDS = 1.5;
export const RGV_CARGO_COLOR = '#7db85c';
export const RGV_CARGO_EMISSIVE_COLOR = '#1e3a14';
export const RGV_CARGO_SIZE = new Vector3(0.8, 0.42, 0.8);
/** 提升机载货台升降速度缺省（m/s）：dataDriven.motion.lift.speed 缺失时回退。 */
export const LIFT_DEFAULT_LIFT_SPEED_METERS_PER_SECOND = 0.3;
export const LIFT_CARGO_COLOR = '#5cb8b2';
export const LIFT_CARGO_EMISSIVE_COLOR = '#143a38';
export const LIFT_CARGO_SIZE = new Vector3(0.8, 0.42, 0.8);
/** RGV 固定轨道节点（导轨 A45/A46 + 盖板 A37~A44）名称兜底匹配，兼容 GLB 导入的 . / _ 后缀。 */
export const RGV_FALLBACK_FIXED_NODE_PATTERN = /^A(?:3[7-9]|4[0-6])(?:[._]|$)/i;
export const STACKER_FALLBACK_FIXED_NODE_NAMES = ['guidaoshang.1', 'guidaoxia.2'];
export const STACKER_FALLBACK_TRAVEL_NODE_NAMES = [
  'dingbuhuagui2.3',
  'dingbuhuagui1.4',
  'dingbu.5',
  'dibu.6',
  'lizhu1.11',
  'lizhu2.12',
  'dianji.7',
  'caozuotai.8',
  'xiang.13',
  'huocha.9',
  'huocha2.10',
];

export type StackerTravelConstraint = {
  axis: Vector3;
  trackMin: number;
  trackMax: number;
  movingMin: number;
  movingMax: number;
};

/** 升降物理行程：整机移动框架（含立柱）决定框架范围，载货台/货叉基线决定端点余量。 */
export type StackerLiftConstraint = {
  axis: Vector3;
  frameMin: number;
  frameMax: number;
  movingMin: number;
  movingMax: number;
};

export type StackerForkSide = 'front' | 'back';

/** 夹抱式货叉主动相位：idle 等待伸出指令 → extending 伸到叉尖覆盖货箱 → retracting 自动收叉 → done 等待 command 相位退出。 */
export type StackerClampForkPhase = 'idle' | 'extending' | 'retracting' | 'done';

export type StackerForkReachConfig = {
  stageOne: number;
  stageTwo: number;
  total: number;
};

export type StackerForkOffsetParts = {
  totalOffset: number;
  stageOneOffset: number;
  stageTwoOffset: number;
  activeStage: 0 | 1 | 2;
};

export type StackerForkNodeGroups = {
  frontNodes: TransformNode[];
  backNodes: TransformNode[];
  frontStageOneNodes: TransformNode[];
  frontStageTwoNodes: TransformNode[];
  backStageOneNodes: TransformNode[];
  backStageTwoNodes: TransformNode[];
};

export type GeneratedCargoKind = 'stacker' | 'conveyor' | 'rgv' | 'rgv_nl' | 'shuttle' | 'lift' | 'agv';

export type GeneratedCargoFallbackRuntimeEntry = {
  mesh: Mesh;
  material: StandardMaterial;
};

/** 普通自动货物共享字段；root 始终表示货物底部支撑点。 */
export type GeneratedCargoRuntimeEntry = {
  assetCode: string;
  /** MQTT containerCode，仅作元数据（命名/metadata），不参与全局唯一性。 */
  containerCode: string;
  /** MQTT task（归一化字符串）：全局货物唯一身份，空串为匿名不参与跨设备接管。 */
  task: string;
  root: TransformNode;
  outputOwner: GeneratedOutputOwnerRuntimeEntry | null;
  fallback: GeneratedCargoFallbackRuntimeEntry | null;
  /** 货箱模板来源生成器实体 ID；null 表示内置几何体回退。 */
  generatorEntityId: string | null;
  /** 当前承运该货物的宿主设备实体 ID；跨设备接管时随驱动刷新，供点击事件回溯宿主资产编号。 */
  hostEntityId?: string;
  /** 跨设备接管时的视觉过渡；null 表示无交接插值。 */
  handoff: CargoHandoffState | null;
  /** conveyor 专用：按模板 target 签名缓存的实测沿行走轴长度（米），避免每帧重测包围盒。 */
  axialLengthCache: { key: string; lengthMeters: number } | null;
  /** 货箱全生命周期锁定的世界朝向：首次位姿写入时建立，转运/交接只平移不旋转；后续物理旋转设备经改写此字段接入。 */
  lockedWorldRotation: Quaternion | null;
  /** 最近一次写入 root 的位姿快照，用于静止态跳过重复矩阵强刷。 */
  lastAppliedPose?: { px: number; py: number; pz: number; rx: number; ry: number; rz: number; rw: number; sx: number; sy: number; sz: number } | null;
};

export type StackerCargoRuntimeEntry = GeneratedCargoRuntimeEntry;

export type StackerModelTelemetryState = {
  rootBasePosition: Vector3;
  /** 行走机构的虚拟世界位置；模型根节点和上下轨道保持静止。 */
  rootPosition: Vector3 | null;
  /** 基于固定轨道和行走机构基线计算的轨道约束，防止遥测把机体推出轨道。 */
  travelConstraint: StackerTravelConstraint | null;
  /** 基于整机框架和载货台基线计算的升降行程约束，防止遥测把载货台顶出立柱。 */
  liftConstraint: StackerLiftConstraint | null;
  /** 货叉未伸出时用于对齐库位的世界坐标锚点。 */
  targetReferencePosition: Vector3 | null;
  liftOffset: number;
  frontForkOffset: number;
  backForkOffset: number;
  lastFrameTimeMs: number;
  /** 叉上货物键（JSON.stringify([assetCode, side])）；非 null 表示叉上有货。 */
  frontCargoKey: string | null;
  backCargoKey: string | null;
  /** 货物是否绑定叉尖；false 时静止于 holdPosition（取货=源箱位，放货=目标箱位）。 */
  frontCargoBoundToFork: boolean;
  backCargoBoundToFork: boolean;
  frontCargoHoldPosition: Vector3 | null;
  backCargoHoldPosition: Vector3 | null;
  /** 取货绑定时锁存的「持货位 − 叉面锚点」世界偏移：货叉插入货槽不推动货物，绑定瞬间保持原位，随叉运动后在目的地同源抵消；放货流程直接锚定叉面，为 null。 */
  frontCargoBindOffset: Vector3 | null;
  backCargoBindOffset: Vector3 | null;
  /**
   * 夹抱式（声明 cargoPlatformNodes）绑定货物的滑移参数：货物在「货叉收回位中心（随大车走行/升降）」与
   * 目标格支撑位之间按货叉伸出比例插值——绑定瞬间比例=1 货物在格口零跳变，收叉回零比例=0 货物精确停在
   * 货叉收回位中心（即视觉上正确的载货停位中心，与几何解算伸出行程的误差无关）；放货伸出时比例 0→1。
   * reach 为货叉伸出比例的分母，带符号（与货叉 offset 同号），保证货叉轴两侧取放比例一致。
   */
  frontCargoClampSlide: { cell: Vector3; home: Vector3; reach: number } | null;
  backCargoClampSlide: { cell: Vector3; home: Vector3; reach: number } | null;
  /** 货物朝向：未绑定时为所在箱位朝向；绑定瞬间锁定为货物当前世界朝向，随叉全程保持（货叉托举不改变货物姿态）。 */
  frontCargoHoldRotation: Quaternion | null;
  backCargoHoldRotation: Quaternion | null;
  /** 箱位朝向含镜像（负缩放）时的缩放分量；null 表示无镜像，按单位缩放渲染。 */
  frontCargoHoldScaling: Vector3 | null;
  backCargoHoldScaling: Vector3 | null;
  /** 放货时锁定的目标排号，放货完成（command 5）用于 fetch 保留与单排同步；取货不留存排号。 */
  frontCargoFetchRow: number | null;
  backCargoFetchRow: number | null;
  /** 放货入场锁定的目标格（列/层/留存开关）：相位退出或目标字段变化仍按该格留存。 */
  frontCargoPlaceTarget: SlotPlaceTarget | null;
  backCargoPlaceTarget: SlotPlaceTarget | null;
  /** mode==4 放货到 conveyor 站台的延后交接：解绑落货时登记站台货格 entityId，收叉完毕才真正交付。 */
  frontCargoPendingPlatformLocatorId: string | null;
  backCargoPendingPlatformLocatorId: string | null;
  /** 最近一次已完成站台交接但货叉尚未收回原位的站台货格 ID：目标提前驶离时立即收叉并锁定本次放货完成。 */
  frontLastPlacedPlatformLocatorId: string | null;
  backLastPlacedPlatformLocatorId: string | null;
  /** 目标站台提前驶离触发强制收叉后置位，直至放货相位结束或切换货格才解除，防止旧指令重启伸叉或重复刷货。 */
  frontForcedPlaceDone: boolean;
  backForcedPlaceDone: boolean;
  /** 当前正在从 rgv_nl 站台取货的货格 ID：用于对方驱动判断堆垛机是否仍在取货中，避免提前退回原位。 */
  frontFetchPlatformLocatorId: string | null;
  backFetchPlatformLocatorId: string | null;
  /** command 边沿检测：取货/放货完成只触发一次。 */
  frontLastCommand: number | null;
  backLastCommand: number | null;
  /** 夹抱式（cargoPlatformNodes）主动取放相位：伸满即绑定/解绑并自动收叉，不等 movement_z 收放指令；普通堆垛机不使用。 */
  frontClampPhase: StackerClampForkPhase;
  backClampPhase: StackerClampForkPhase;
  /** mode==4 时按 signalBits 在伸叉起点锁存的动作（command 此时不可靠）；保持到该侧货叉收叉回零。 */
  frontSignalAction: 'fetch' | 'place' | null;
  backSignalAction: 'fetch' | 'place' | null;
  /** 锁存动作期间货叉是否已真正伸出过；仅伸过再收叉回零才清除锁存（放货下一时序货箱已空但仍是放货）。 */
  frontSignalExtended: boolean;
  backSignalExtended: boolean;
  /** signalBits 第 17 位的前一帧样本：伸叉帧与有货翻位可能同帧到达，取/放判定须用前一帧；null 表示尚无样本。 */
  frontSignalCargoPresent: boolean | null;
  backSignalCargoPresent: boolean | null;
  /** 伸出标记：仅在 movement_z 伸出（1/3）时写入，收叉（2/4）期间保持有效并每帧幂等重试绑定/解绑；command 相位退出时清零，防止跨任务串扰。 */
  frontLastMovementZ: number | null;
  backLastMovementZ: number | null;
  /** 上一帧原始 movement_z（每帧无条件覆盖）：mode==4 延后交接的收叉停止边沿（上帧收叉 2/4 → 本帧停止 0）检测用。 */
  frontPrevRawMovementZ: number | null;
  backPrevRawMovementZ: number | null;
  nodeBaselines: Map<TransformNode, Vector3>;
  lastTargetKey: string | null;
  /** 上一帧 front_x/front_y/front_z 组成的库位键；变化时触发动作收尾（catch-up）。 */
  lastFrontCellKey: string | null;
  /** true 表示正在快速收尾：货叉加速收回，收回前冻结平移/升降。 */
  forkCatchUp: boolean;
  /** 按节点几何实测的前叉一段/二段行程（仅作无货格时的默认全行程回退，不再钳位）；null 表示尚未测量。 */
  frontForkStroke: StackerForkReachConfig | null;
  backForkStroke: StackerForkReachConfig | null;
  /** 当前货格要求的前叉目标行程（有符号，沿伸出方向）；由库位几何每帧求解。 */
  frontForkTargetOffset: number;
  backForkTargetOffset: number;
  /** 最近一次 front_ 库位键变化的时间戳（performance.now()）；null 表示尚未收到过有效库位。 */
  lastFrontCellChangedAtMs: number | null;
  /** 最近两次 front_ 变化的间隔（毫秒），用于估算自适应追赶窗口；null 表示尚未观察到变化。 */
  frontCellChangeIntervalMs: number | null;
};

/** 上位链路：本机的一条货物来向通道，由持有方的 available 通知建立（探测邻居或注册设备均可为上一跳）。 */
export type ConveyorUpstreamLink = {
  /** 该链路通报的在持货物 task。 */
  task: string;
  /** 实际持货设备 assetCode（链路可跨越多跳，holder 未必是上一跳）。 */
  holderAssetCode: string;
  /** 本机距持货设备的跳数，兼作越级交付交接动画的时长除数。 */
  hops: number;
  /** 链路建立时的流向；流向翻转后链路失效清空。 */
  direction: number;
};

/** 下位链路：最终订阅者的货物订阅登记，由 subscribe 消息建立。 */
export type ConveyorDownstreamLink = {
  /** 订阅的货物 task。 */
  task: string;
  /** 订阅者距本机的跳数，兼作越级交付交接动画的时长除数。 */
  hops: number;
  /** 链路建立时的流向；流向翻转后链路失效清空。 */
  direction: number;
  /** 订阅到达本机前的直接下一跳；task 定向设备据此选择实际出口端口。 */
  nextHopAssetCode?: string;
};

export type ConveyorTravelAxis = 'x' | 'z';
export type ConveyorLiftPhase = 'home' | 'raised' | 'lowering';
export type ConveyorProbeNeighbors = { forward: string | null; reverse: string | null };
export type ConveyorTaskRoute = {
  task: string;
  nextHopAssetCode: string;
  direction: 1 | -1;
};

/** 外部持货拉取登记：订阅传播到 stacker/RGV 邻居时由相邻 conveyor 登记，帧尾扫描拉取。key=最终订阅者 assetCode。 */
export type ConveyorExternalPull = {
  holderAssetCode: string;
  task: string;
  /** 订阅者距外部持货设备的跳数，兼作交接动画时长除数。 */
  hops: number;
  direction: number;
};

/** 输送线行程规划缓存：走行上下文与轨迹符号，预览期间模型不动可安全缓存，reset 时清空重算。行程半径不缓存——按货箱实测模板长度每帧动态计算。 */
export type ConveyorCargoTravelPlan = {
  readonly travelContext: {
    readonly center: Vector3;
    readonly upAxis: Vector3;
    readonly travelAxis: Vector3;
    readonly travelAxisName: 'x' | 'z';
    readonly spanMeters: number | null;
    /** 支撑面抬升量（米）：center 沿 upAxis 到设备包围盒上表面的距离 + dataDriven.cargo.surfaceOffset 微调。 */
    readonly surfaceLiftMeters: number;
  };
  readonly forwardSign: 1 | -1;
  /**
   * 本机中心线与其它 conveyor 中心线的直角交叉点（沿本机轴偏移，米；null=该侧无交叉）。
   * 走行到该侧的终点钳制到交叉点：货箱停在拐角而不是设备边沿，交给下游沿其中心轴继续。
   */
  perpendicularEndOffsets?: { positive: number | null; negative: number | null };
  /** 复合设备内部交接点：key=内部设备 assetCode，value=交叉点沿本机轴偏移；null=无有效直角交叉。 */
  internalHandoffOffsets?: Record<string, number | null>;
};

export type ConveyorModelTelemetryState = {
  cargoCode: string | null;
  /** 当前 task（归一化字符串）：刷出时盖到货物上，供全局接管匹配。 */
  currentTask: string | null;
  /** 已登记待确认的 task；新 task 边沿当帧进入持货复用/销毁或订阅判定。 */
  pendingTask: string | null;
  /** 最近接受的 task：边沿判定基准；普通设备不随线体清空复位，起点设备在 task=0 时复位以允许重复占位任务。 */
  lastTask: string | null;
  /** 正在等待上游交付的 task（归一化字符串）；非 null 时本机不刷出、不走行。 */
  waitingTask: string | null;
  /** 最近一条报文上报的 task（归一化字符串，缺失/0 为空串）：推货兑现等待时判定 PLC 当前是否仍持有该 task。 */
  snapshotTask: string | null;
  /** 当前 pendingTask 已持续的时间（秒，帧级积分）：在机异 task 货物的复用宽限判定。 */
  pendingTaskAgeSeconds: number;
  /** 建立当前 pendingTask 之前本机最近的 task：判断在机货是否是本机刚上报过的那一件。 */
  pendingPreviousTask: string | null;
  /** 当前设备探测点邻居缓存（按正/反转各存邻居 assetCode），reset 时清空重算。 */
  probeNeighbors: ConveyorProbeNeighbors | null;
  /** 当前设备行程规划缓存：首次需要时计算（避免等待设备每帧全场景几何扫描），reset 时清空。 */
  travelPlan: ConveyorCargoTravelPlan | null;
  /** 独立移栽机构按 movement_y 记录的升降阶段；不参与货物走行或交付门控。 */
  liftPhase: ConveyorLiftPhase;
  /** task 路由：下一跳命中的端口决定左右，不读取 movement_x 的正负。 */
  taskRoute: ConveyorTaskRoute | null;
  /** 上位链路表：key=上一跳 assetCode；available 通知建立、taken 通知清除，含通知注册进来的非探测上游。 */
  upstreamLinks: Map<string, ConveyorUpstreamLink>;
  /** 下位链路表：key=最终订阅者 assetCode；subscribe 建立、unsubscribe/交付完成清除。 */
  downstreamLinks: Map<string, ConveyorDownstreamLink>;
  /** 外部持货拉取登记：订阅传播到 stacker/RGV 邻居时由相邻 conveyor 登记，帧尾扫描拉取。key=最终订阅者 assetCode。 */
  externalPulls: Map<string, ConveyorExternalPull>;
  /** 已过境 task：货物沿链路越过本机交付给更下游后标记，此后收到同 task 仅更新 lastTask，不再订阅。 */
  transitedTasks: Set<string>;
  /** 最近一次非 0 的 movement_x 运行方向（±1），供持有方计算机等待设备的上货坐标。 */
  lastMovementDirection: number;
  /** 接管货物后的自驱走行方向（±1，0=关闭）：快照断流期间不等新 MQTT 消息直接执行移动动画，新消息到达即清零。 */
  selfDriveDirection: number;
  /**
   * 本机持货是否已被驱动过（字段或自驱使货物走行过）：true 时字段静默（movement 归 0）允许重新登记自驱续行到终点；
   * false（如 stacker 站台放货落座后从未走行）保持滞留停泊，等待 task 复用才驶离。
   * 货物到达本机的三条路径（settleCargoTransfer / acceptPlatformPlacedCargo / 起点刷出）均复位为 false。
   */
  cargoDriveEngaged: boolean;
  /** 首载光电同步是否已结束：物化成功、被正常 task 接管或确认窗口到期后置 true，reset 时清零。 */
  initialSyncDone: boolean;
  /** 首载光电同步连续命中样本数（按新快照计，同一报文多帧不重复计数）。 */
  initialSyncSamples: number;
  /** 首载光电同步窗口起点（首条健康快照 receivedAt）；null 表示尚未开始。 */
  initialSyncStartedAt: number | null;
  /** 已计入首载光电同步的最近报文样本键（优先 sourceTimestamp/sequence，缺失时 receivedAt）。 */
  initialSyncSampleKey: string | null;
  /** 首载光电物化的滞留货：线体未走行前禁止下游订阅立即拉走；走行/复用/交付/销毁时清除。 */
  initialSensorHold: boolean;
  /** 最近一次应用的快照 receivedAt：识别新消息到达并结束自驱；断流重放时保持不变。 */
  lastSnapshotReceivedAt: number;
  cargoTravelOffset: number;
  /**
   * 直角接驳进入偏移（米，沿本机行走轴）：交付落点取两条中心线交叉点且超出正常行程半径时记录，
   * 走行钳制在进入侧放宽到该点，货物从拐角开始沿本机轴走行；进入正常行程范围后清空。
   */
  handoffEntryOffset: number | null;
  /**
   * 直角交接插值未完成：true 时本机暂停走行，等货物沿上游轴滑到拐角后再沿本机轴驱动。
   * 否则交接目标会随本机偏移持续前移，货物被拉成斜线直接飞向下游终点。
   */
  entryHandoffPending: boolean;
  /** 当前持货为上游交付来货且以站台为终点：true 时按 platformInboundDirection 把终点钳制收敛到站台支撑位；stacker 放货/滞留箱复用后为 false（不钳，可驶离）。 */
  platformInboundCargo: boolean;
  /** 交付流向（settleCargoTransfer 的 direction，±1）：×forwardSign 得偏移空间的站台钳制方向。 */
  platformInboundDirection: number;
  /** 外部设备放入线首站台的货：到达本机流向出口前禁止下游订阅交付。 */
  platformPlacedCargo: boolean;
  /** 线首站台货等待首次有效出库任务：到达后复用同一货物换号，不走普通在机货复用宽限。 */
  platformOutboundTaskPending: boolean;
};

export type ConveyorCargoRuntimeEntry = GeneratedCargoRuntimeEntry;

export type RgvForkSide = 'front' | 'back';

export type RgvTravelConstraint = {
  axis: Vector3;
  trackMin: number;
  trackMax: number;
  movingMin: number;
  movingMax: number;
};

export type RgvNlModelTelemetryState = {
  initialized: boolean;
  workingMode: 1 | 2 | null;
  currentOffset: number;
  targetOffset: number | null;
  homeOffset: number;
  stackerOffset: number;
  sensorSpawnBlocked: boolean;
  cargoKey: string | null;
  currentTask: string | null;
  lastTask: string | null;
  /** 是否观测到显式 device_status / device_trajectory 协议字段；开启后不按旧 working_mode 自动回退/发车。 */
  usesExplicitMotionProtocol: boolean;
  /** 最近一次应用到本机的快照 receivedAt。 */
  lastSnapshotReceivedAt: number;
  /** 堆垛机取货时强制吸附到远端后的停泊锁：在旧快照未更新且堆垛机未完成取货前防止同帧退回原位。 */
  stackerDockHold: boolean;
  /** 置位 stackerDockHold 时的快照 receivedAt，用于识别后续新报文。 */
  stackerDockHoldSnapshotAt: number;
};

export type RgvNlCargoRuntimeEntry = GeneratedCargoRuntimeEntry;

export type RgvModelTelemetryState = {
  rootBasePosition: Vector3;
  /** 车体的虚拟世界位置；模型根节点和固定轨道保持静止（同 stacker rootPosition 语义）。 */
  rootPosition: Vector3 | null;
  /** 基于固定轨道和车体基线计算的行走约束，防止遥测把车推出轨道。 */
  travelConstraint: RgvTravelConstraint | null;
  /** 列信号给出的行走目标世界位置（沿行走轴投影）。 */
  travelTargetPosition: Vector3 | null;
  /** 行走目标对应的列号，用于列号边沿检测。 */
  travelTargetColumn: number | null;
  frontCargoKey: string | null;
  backCargoKey: string | null;
  /** true=货箱在车上随工位；false=静止于列接驳位或正在交接插值。 */
  frontCargoOnBoard: boolean;
  backCargoOnBoard: boolean;
  frontCargoHoldPosition: Vector3 | null;
  backCargoHoldPosition: Vector3 | null;
  frontCargoHoldRotation: Quaternion | null;
  backCargoHoldRotation: Quaternion | null;
  /** 0=在车体朝向列设备一侧的侧缘，1=在车上工位（交接插值进度）。 */
  frontTransferProgress: number;
  backTransferProgress: number;
  frontLastCommand: number | null;
  backLastCommand: number | null;
  frontLastMovementZ: number | null;
  backLastMovementZ: number | null;
  nodeBaselines: Map<TransformNode, Vector3>;
};

export type RgvCargoRuntimeEntry = GeneratedCargoRuntimeEntry;

/**
 * 提升机遥测运行态：RGV 的垂直版——载货台沿模型 Y 轴升降，层绑定分来料/送料两张表。
 * 双工位载货：载物台按货物轨迹轴分前（step1，stations[0]）后（step2，stations[1]）两区；
 * 载货台运动由 reference_upper_step（1=来料侧/2=送料侧）+ level_upper 目标层驱动，
 * work_state 存在时交接动作由状态机门控（缺失走旧的到位自动交接兼容路径）。
 */
export type LiftModelTelemetryState = {
  rootBasePosition: Vector3;
  /** 载货台当前 Y 偏移（米，世界轴投影；基线 0 = 脚本导入姿态）。 */
  liftOffset: number;
  /** 目标层支撑面换算出的 Y 偏移目标；null 表示无有效目标。 */
  liftTargetOffset: number | null;
  /** 升降物理行程约束（整机框架 × 载货台基线），与 dataDriven limits 取交集。 */
  liftConstraint: StackerLiftConstraint | null;
  /** 当前目标键 `${side}:${layer}`：边沿检测基准，变化时重解析目标层。 */
  targetKey: string | null;
  /** 当前目标侧（内部表示）：0=来料（incomingLayerBindings，协议 reference_upper_step=1），1=送料（outgoingLayerBindings，协议=2）。 */
  targetSide: 0 | 1 | null;
  /** 当前目标层号（level_upper）。 */
  targetLayer: number | null;
  /** 目标层选中的 conveyor 实体 ID（候选仲裁结果），交接与重试共用。 */
  targetEntityId: string | null;
  /** 到位锁：liftOffset 到达 liftTargetOffset 后等于 targetKey，防止重复触发交接。 */
  arrivedTargetKey: string | null;
  /** work_state 原始值（0 空闲/1 取货中/2 取货完成/3 卸货中/5 卸货完成/6 移动中/7 移动完成/10 急停/11 未知）；null=协议未提供，走兼容路径。 */
  workState: number | null;
  /** 双工位：[0]=step1 前端（来料侧），[1]=step2 后端（送料侧）。 */
  stations: [LiftStationState, LiftStationState];
  /** 出站交付后 step1→step2 排队平移的延迟剩余秒数：让离台货在接收方的承接平滑先播完，避免两货动画同时启动视觉上 step1 先动。 */
  outgoingHandoffCooldown: number;
  /** 出站交接已启动（work_state 3/5 期间）：协议状态回落后仍允许完成第二箱排队平移与交付；目标侧切换或无货时复位。 */
  outgoingHandoffActive: boolean;
  /** 载物台货物轨迹轴缓存（来料→送料水平方向 + 工位锚点偏移），按绑定表签名失效重建。 */
  travelAxis: LiftTravelAxisCache | null;
  nodeBaselines: Map<TransformNode, Vector3>;
};

/** 提升机单工位货物状态。 */
export type LiftStationState = {
  /** 货物键（JSON.stringify([assetCode, stationIndex])）；非 null 表示该工位持有货箱。 */
  cargoKey: string | null;
  /** true=货箱在载货台上随台升降；false=正在交接/排队平移插值（静止端）。 */
  cargoOnBoard: boolean;
  /** 交接插值另一端（来料输送线上货物的实际位置），或排队平移起点。 */
  cargoHoldPosition: Vector3 | null;
  cargoHoldRotation: Quaternion | null;
  /** 0=交接另一端，1=本工位锚点（交接/排队平移插值进度）。 */
  transferProgress: number;
  /** 插值方向：恒 1（取货/排队平移，向工位锚点）；放货无台上插值——接收方忙时货留 step2 锚点等空闲。 */
  transferDirection: 1 | -1;
  /** 交接或排队平移插值进行中。 */
  transferActive: boolean;
  /** 上一帧本工位载货台锚点：交接两端按逐帧台面位移一起搬走，货物以台面为参照系插值。 */
  cargoAnchorPosition: Vector3 | null;
  /** task_num_fin_* 标注曾非零（PLC 确认货在该工位）：标注归零对账的前置条件，防止取货上台初期标注未刷新被误判已卸出。 */
  taskAnnotationSeen: boolean;
  /** 该货曾随载货台到位送料层：标注归零强制补交付的前置条件（未到过送料层的货标注归零只是取货侧标注滞后）。 */
  reachedOutgoing: boolean;
  /** 到位送料层时记录的接收方 conveyor 实体 ID：标注归零强制补交付的交付对象（不随后续目标切换覆盖）。 */
  outgoingEntityId: string | null;
};

/** 载物台货物轨迹轴缓存：绑定表实体集签名变化时失效重建。 */
export type LiftTravelAxisCache = {
  /** 货物在载物台上的运行方向（世界水平单位向量，来料→送料为正）。 */
  axis: Vector3;
  /** 工位锚点相对载货面中心的轴向偏移（米）：step1=−offset、step2=+offset。 */
  stationOffset: number;
  /** 推断时的来料+送料绑定表实体集签名。 */
  bindingsSignature: string;
};

/** 创建空工位状态。 */
export function createLiftStationState(): LiftStationState {
  return {
    cargoKey: null,
    cargoOnBoard: false,
    cargoHoldPosition: null,
    cargoHoldRotation: null,
    transferProgress: 0,
    transferDirection: 1,
    transferActive: false,
    cargoAnchorPosition: null,
    taskAnnotationSeen: false,
    reachedOutgoing: false,
    outgoingEntityId: null,
  };
}

export type LiftCargoRuntimeEntry = GeneratedCargoRuntimeEntry;

/**
 * 小车提升机（hclift）遥测运行态：多穿库的真实换层设备，竖版 RGV——按巷道对应多穿库换层站台货格，
 * 载货台（dataDriven.cargo.nodes 上表面中心）对齐站台货格下表面中心。只托举多穿小车，无货物交接状态机。
 * lift_current_level 仅首个有效值吸附定位；task_target_level 驱动升降动画（不作 finish 门控）；work_state=10 急停冻结。
 */
export type HcliftModelTelemetryState = {
  rootBasePosition: Vector3;
  /** 载货台当前 Y 偏移（米，世界轴投影；基线 0 = 脚本导入姿态）。 */
  liftOffset: number;
  /** task_target_level 换算出的 Y 偏移目标；null 表示无有效目标。 */
  liftTargetOffset: number | null;
  /** 升降物理行程约束（整机静态框架 × 提升部件基线投影）。 */
  liftConstraint: StackerLiftConstraint | null;
  /** 当前目标层号（task_target_level）；null 表示尚未收到有效目标层。 */
  targetLevel: number | null;
  /** 首个有效 lift_current_level 已吸附定位（吸附前不响应 task_target_level 动画）。 */
  hasInitialLevel: boolean;
  /** work_state 原始值（0 待机/1 取小车中/2 取完/3 卸小车中/4 卸完/5 移动中/6 移动完/10 急停/11 未知）；仅 5 放行升降，其余锁高度，10 冻结；缺失时走原占位门控。 */
  workState: number | null;
  nodeBaselines: Map<TransformNode, Vector3>;
};

/**
 * 多穿小车遥测运行态：堆垛机的水平裁剪版——仅 Z 轴走行（Y 层变换直接闪现）、
 * 两段货叉沿 X 比例联动（一段=二段偏移的一半，二段几何中心锚定货箱）。
 * Status 单字段驱动：0 空闲待机 / 1 取货中 / 2 取货完成 / 3 卸货中 / 4 卸货完成 / 5 移动中 / 6 移动完成 / 10 急停 / 11 未知；
 * _finish 事件不保证送达，不用于动作门控。
 */
export type ShuttleModelTelemetryState = {
  rootBasePosition: Vector3;
  /** 车体的虚拟世界位置；模型根节点保持静止（同 stacker rootPosition 语义）。 */
  rootPosition: Vector3 | null;
  /** 货叉未伸出时用于对齐库位的世界坐标锚点（叉心收回位）。 */
  targetReferencePosition: Vector3 | null;
  /** 可选轨道约束：仅在 dataDriven.fixedNodes 声明轨道节点时建立。 */
  travelConstraint: RgvTravelConstraint | null;
  /** 单套货叉的带符号偏移（沿货叉轴，伸出方向由货格几何决定）。 */
  forkOffset: number;
  /** 当前货格要求的货叉目标行程（有符号）；由库位几何每帧求解。 */
  forkTargetOffset: number;
  /** 按节点几何实测的货叉全行程（仅作无货格时的回退，不再钳位）；null 表示尚未测量。 */
  forkStroke: number | null;
  /** 载货基准面（cargoDeckNodes 包围盒顶面，缺失时回退二段叉顶面）在无 Y 闪现偏移时的世界高度（首个目标格帧缓存，此时节点尚未施加 Y 偏移）；null 表示尚未测量。 */
  cargoBaseHomeY: number | null;
  /** 行走车体（travelNodes）包围盒无偏移时的原位量：center=世界中心、axisMin/Max=走行轴投影区间；换层站台目标的水平对齐与轨道尽头钳制用，与 cargoBaseHomeY 同帧缓存防污染。 */
  travelBodyHome: { center: Vector3; axisMin: number; axisMax: number } | null;
  /** true 表示库位跳变收尾中：货叉加速收回，收回前冻结走行。 */
  forkCatchUp: boolean;
  /** 货物键（JSON.stringify([assetCode])，单车单货）；非 null 表示叉上/滞留货格有货。 */
  cargoKey: string | null;
  /** 货物是否绑定叉尖；false 时静止于 holdPosition（取货=源箱位，放货=目标箱位）。 */
  cargoBoundToFork: boolean;
  cargoHoldPosition: Vector3 | null;
  /** 货物朝向：未绑定时为所在箱位朝向；绑定瞬间锁定为货物当前世界朝向，随叉全程保持。 */
  cargoHoldRotation: Quaternion | null;
  /** 箱位朝向含镜像（负缩放）时的缩放分量；null 表示无镜像。 */
  cargoHoldScaling: Vector3 | null;
  /** 放货时锁定的目标排号，放货完成（command 5）用于 fetch 保留与单排同步。 */
  cargoFetchRow: number | null;
  /** 放货入场锁定的目标格（列/层/留存开关）：相位退出或目标字段变化仍按该格留存。 */
  cargoPlaceTarget: SlotPlaceTarget | null;
  /** 已落座、待货叉归零后交接的 conveyor 站台；等待期间货物仍由 shuttle 持有。 */
  cargoPendingPlatformLocatorId: string | null;
  /** 上一帧原始 Status；相位退出边沿兜底收尾用。 */
  lastStatus: number | null;
  /** 货叉相位：idle 收回位 / extending 伸出中 / retracting 收回中。 */
  forkPhase: 'idle' | 'extending' | 'retracting';
  /** 当前 Status=1/3 相位的取/卸动作已完结：同相位内不再重复触发，Status 变化时复位。 */
  statusActionDone: boolean;
  nodeBaselines: Map<TransformNode, Vector3>;
  /** 上一帧目标货格键（to_x/to_y/to_z + to_Depth 解码）；变化时触发动作收尾（catch-up）。 */
  lastTargetCellKey: string | null;
  /** 最近一次目标货格键变化的时间戳（performance.now()）；null 表示尚未收到过有效目标。 */
  lastTargetCellChangedAtMs: number | null;
  /** 最近两次目标货格变化的间隔（毫秒），用于估算自适应追赶窗口；null 表示尚未观察到变化。 */
  targetCellChangeIntervalMs: number | null;
  /** 当前占用的 hclift 载货台键（共享占位表 key）；null 表示未在提升机上。离开时用于清除自己的占位。 */
  hcliftOccupancyKey: string | null;
  /** 最近一次换层站台有效层号：x=-2 且提升机台面数据尚未发布时用它保持进梯前高度，避免闪到目标层。 */
  lastHcliftLayer: number | null;
  /** 到层自动出梯闩锁（hclift 键 + 目标层）：触发即置位，同轮换层不重复出梯；x 回正常列时复位。 */
  hcliftExitDoneKey: string | null;
  /** 占位 loaded 期间观察到提升机未到位（arrived=false）：载车移动过的证据，之后的 arrived 边沿才触发出梯。 */
  hcliftLoadedSawMoving: boolean;
  /** 出梯途中提升机提前升降（arrived=false）时闪出并锁定的站台层高；null 表示未锁定（正常速度出梯）。 */
  hcliftExitFlashOutY: number | null;
  /** 进梯相位开始时的车体水平位置：仅当车已真正驶离该位置后才允许「提前升降闪入」，门控未放行时不抢跑。 */
  hcliftEntryStartPosition: Vector3 | null;
  /** 出梯相位开始时的车体水平位置：出梯动画真正起步后，台面再升降才允许闪出（未等 ws=3 前不掐断）。 */
  hcliftExitStartPosition: Vector3 | null;
  /** 上一个在载货台侧的 hclift 键与台面支撑高度：比较本帧高度变化判定台面是否真的开始升降（兼容无 work_state 的旧模型）。 */
  hcliftDeckSupportYKey: string | null;
  hcliftDeckSupportY: number | null;
  /** 最近一帧生效的 Y 闪现偏移：目标字段清零（无目标）时沿用，避免整车弹回模型初始高度。 */
  lastYFlashOffset: Vector3 | null;
};

export type ShuttleCargoRuntimeEntry = GeneratedCargoRuntimeEntry;

export type ConveyorLiftConfig = {
  field: string;
  homeValue: number;
  raisedValue: number;
  loweringValue: number;
};

/** conveyor 货物走行配置：由模型脚本 dataDriven.cargo.travel 归一化而来，本体无自主动画。 */
export type ConveyorCargoTravelConfig = {
  axis: 'x' | 'z';
  speed: number;
  nodes: string[];
  fallbackPattern: string | null;
  fields: string[];
  actionMap: Record<string, number>;
  /** task 表示 movement_x 不决定左右，由匹配任务的下一跳端口决定；缺省读取遥测方向。 */
  directionSource?: 'task';
  forwardSign?: 1 | -1;
  /** 独立移栽机构的升降字段映射，定义在 dataDriven.cargo.lift。 */
  lift?: ConveyorLiftConfig;
};

export type SpecializedTelemetryRuntimeEntry = {
  entityId: string;
  model: ModelRuntimeEntry;
  binding: ResolvedSpecializedTelemetryBinding;
};

/** 小车上台占位超过该时长视为失联，hclift 不再放行升降（保持原地，安全侧）。 */
export const HCLIFT_DECK_OCCUPANCY_STALE_MS = 2000;

/** hclift 载货台每帧发布的状态：台面高度与水平中心供多穿小车 x=-2 上台/跟随；层信息供到层自动出梯。 */
export type HcliftPlatformSurfaceState = {
  assetCode: string;
  aisleCode: string;
  supportY: number;
  /** 载货台 cargo.nodes 包围盒中心世界坐标（XZ 固定，Y 随升降变化）。 */
  deckCenter: Vector3;
  /** 当前 task_target_level；null 表示无有效目标层。 */
  targetLevel: number | null;
  /** 载货台动画已到目标层停稳（liftOffset 逼近 liftTargetOffset）：shuttle 到层出梯触发条件。 */
  arrived: boolean;
  /** hclift 当前 work_state（0 待机/1 取小车中/2 取完/3 卸小车中/4 卸完/5 移动中/6 移动完）：小车进出载台门控；旧测试/旧数据可缺省。 */
  workState?: number | null;
  updatedAtMs: number;
};

/** 多穿小车在 hclift 载货台上的占位阶段：entering=驶入中，loaded=已停稳在载货台上。 */
export type HcliftDeckOccupancyPhase = 'entering' | 'loaded';

/** hclift 载货台占位：由 shuttle 每帧刷新，hclift 用于升降门控。 */
export type HcliftDeckOccupancyState = {
  shuttleAssetCode: string;
  aisleCode: string;
  phase: HcliftDeckOccupancyPhase;
  shuttleStatus: number | null;
  shuttleFaulted: boolean;
  /** 报文时间（snapshot.receivedAt）：断流后不再刷新，hclift 侧按过期阈值丢弃。 */
  updatedAtMs: number;
};

/** 放货目标格锁定：入场时记录货格/列/层，后续目标字段变化或相位退出仍按该格留存。 */
export type SlotPlaceTarget = {
  locator: LocatorRuntimeEntry;
  column: number;
  layer: number;
  supportPosition: Vector3 | null;
  /** 目标内置货格开启「留存货物」。 */
  retainCargo: boolean;
};

/** 留存于内置货格、等待设备再次取走的货物。 */
export type RetainedSlotCargoEntry = {
  locatorEntityId: string;
  column: number;
  layer: number;
  rowNumber: number | null;
  cargo: GeneratedCargoRuntimeEntry;
};

/** 留存货物键：货格实体 + 列/层唯一定位一个格口。 */
export function createRetainedSlotCargoKey(locatorEntityId: string, column: number, layer: number): string {
  return JSON.stringify([locatorEntityId, column, layer]);
}

/** 按格口从留存表取出货物（不销毁）；未命中返回 null，调用方回退既有接管/新建逻辑。 */
export function takeRetainedSlotCargo(
  state: SpecializedTelemetrySharedState,
  locatorEntityId: string,
  column: number,
  layer: number,
): GeneratedCargoRuntimeEntry | null {
  const key = createRetainedSlotCargoKey(locatorEntityId, column, layer);
  const entry = state.slotRetainedCargoMeshes.get(key);
  if (!entry) return null;
  state.slotRetainedCargoMeshes.delete(key);
  return entry.cargo;
}

/** 门面与两个 driver 共享的可变状态；由 SpecializedTelemetryRuntime 构造时创建一份。 */
export type SpecializedTelemetrySharedState = {
  stackerCargoMeshes: Map<string, StackerCargoRuntimeEntry>;
  conveyorCargoMeshes: Map<string, ConveyorCargoRuntimeEntry>;
  rgvCargoMeshes: Map<string, RgvCargoRuntimeEntry>;
  rgvNlCargoMeshes: Map<string, RgvNlCargoRuntimeEntry>;
  shuttleCargoMeshes: Map<string, ShuttleCargoRuntimeEntry>;
  liftCargoMeshes: Map<string, LiftCargoRuntimeEntry>;
  agvCargoMeshes: Map<string, GeneratedCargoRuntimeEntry>;
  /** hclift 载货台状态（key=hclift entityId）：每帧发布供多穿小车 x=-2 上台/换层跟随（巷道号匹配优先，其次 assetCode 命中站台 deviceAssetCode）；updatedAtMs 供跟随方丢弃失联设备的滞留值。 */
  hcliftPlatformSurfaces: Map<string, HcliftPlatformSurfaceState>;
  /** hclift 载货台占位（key=hclift entityId）：shuttle 驶入/停稳时刷新，hclift 升降门控读取。 */
  hcliftDeckOccupancies: Map<string, HcliftDeckOccupancyState>;
  /** 内置货格留存货物的运行时货物（key=货格实体+列+层）：放货后不再随设备销毁，等待下次取货按格口接管。 */
  slotRetainedCargoMeshes: Map<string, RetainedSlotCargoEntry>;
  reportedMissingTargets: Set<string>;
  reportedFaults: Map<string, string>;
  reportedStatuses: Map<string, string>;
  reportedInvalidStackerBoxTargets: Set<string>;
  lastReportedStackerTargetSignatures: Map<string, string>;
  /** 各模型最近一次注入的外置脚本遥测上下文（签名 + 脚本运行时实例）：无快照且未变化时跳过重复注入与阵列刷新。 */
  lastInjectedScriptContexts: Map<string, { signature: string | null; runtime: ExternalModelScriptRuntime | null }>;
};

export function createSpecializedTelemetrySharedState(): SpecializedTelemetrySharedState {
  return {
    stackerCargoMeshes: new Map(),
    conveyorCargoMeshes: new Map(),
    rgvCargoMeshes: new Map(),
    rgvNlCargoMeshes: new Map(),
    shuttleCargoMeshes: new Map(),
    liftCargoMeshes: new Map(),
    agvCargoMeshes: new Map(),
    hcliftPlatformSurfaces: new Map(),
    hcliftDeckOccupancies: new Map(),
    slotRetainedCargoMeshes: new Map(),
    reportedMissingTargets: new Set(),
    reportedFaults: new Map(),
    reportedStatuses: new Map(),
    reportedInvalidStackerBoxTargets: new Set(),
    lastReportedStackerTargetSignatures: new Map(),
    lastInjectedScriptContexts: new Map(),
  };
}

export interface SpecializedTelemetryHost {
  pushLog(message: string): void;
  /** models + modelArrayParameterVariants 的合并视图（entityId 用 representativeEntityId）。 */
  collectModels(): Iterable<{ entityId: string; model: ModelRuntimeEntry }>;
  /** 按设备编号 + 排号 + 列/层范围查找目标 Locator；传 storageDepth 时按排深过滤（同排浅/深库位区分）。 */
  findLocatorByDevice(assetCode: string, x: number, y: number, z: number, storageDepth?: LocatorStorageDepth): LocatorRuntimeEntry | null;
  /** 按巷道编号 + 排号 + 列/层范围查找目标 Locator（多穿小车等巷道设备用），语义同 findLocatorByDevice。 */
  findLocatorByAisle(aisleCode: string, x: number, y: number, z: number, storageDepth?: LocatorStorageDepth): LocatorRuntimeEntry | null;
  /** 返回巷道绑定的全部 Locator（所有排），无绑定返回空数组；用于区分「未绑定」与「坐标越界」。 */
  findLocatorsByAisle(aisleCode: string): LocatorRuntimeEntry[];
  /** 按设备编号或巷道编号找换层站台 Locator（多穿小车 x 负值语义用）：deviceAssetCode 命中优先，其次 aisleCode 匹配。 */
  findLayerChangePlatformLocator(assetCode: string, aisleCode: string): LocatorRuntimeEntry | null;
  /** 按宿主实体 ID 找其内置货格运行时条目（无绑定返回 null）。 */
  findBuiltInSlotLocatorForHostModel(hostEntityId: string): LocatorRuntimeEntry | null;
  /** 反查内置货格的宿主模型与其货格条目（非内置货格返回 null）。 */
  resolveBuiltInSlotHost(locatorEntityId: string): { model: ModelRuntimeEntry; locator: LocatorRuntimeEntry } | null;
  /** 返回设备绑定的全部 Locator（所有排），无绑定返回空数组；用于区分「未绑定」与「坐标越界」。 */
  findLocatorsByDevice(assetCode: string): LocatorRuntimeEntry[];
  resolveCargoGeneratorForModel(model: ModelRuntimeEntry): ModelGeneratorRuntimeEntry | null;
  /** 按实体 ID 解析 RGV 列接驳位的世界位姿（模型/定位线框/基础网格实体的 root，或合批阵列实例的实体位姿）；不存在返回 null。 */
  resolveColumnTargetPose(entityId: string): { position: Vector3; rotation: Quaternion } | null;
  resolveFetchDriveRowForLocator(locator: LocatorRuntimeEntry): number | null;
  /** 抑制 locator 某格口的 fetch 渲染（货物改由设备侧渲染）；返回排号，未启用 fetch 返回 null。 */
  suppressFetchCellForLocator(locator: LocatorRuntimeEntry, column: number, layer: number): number | null;
  /** 持久抑制某格口（内置货格留存货物）：同步后仍生效，直到取货时释放；返回排号。 */
  retainFetchCellForLocator?(locator: LocatorRuntimeEntry, column: number, layer: number): number | null;
  /** 取走留存货物后解除持久抑制，渲染权交还 fetch。 */
  releaseRetainedFetchCellForLocator?(locator: LocatorRuntimeEntry, column: number, layer: number): void;
  handleFetchRowSync(rowNumber: number): void;
  keepCargoForFetchRowSync(rowNumber: number | null, assetCode: string, cargoKey: string): boolean;
  /** 返回 preparedArrayHost；defer 刷新由调用方决定。对应 updateModelExternalScriptRuntimeContext(model, 'runtime', telemetry, true)。 */
  updateExternalScriptContext(
    model: ModelRuntimeEntry,
    telemetry: ExternalModelScriptTelemetrySnapshot | null,
  ): boolean;
  refreshModelArrayRepresentation(model: ModelRuntimeEntry): void;
  getGeneratedCargoFallbackSpec(kind: GeneratedCargoKind): {
    size: Vector3;
    color: string;
    emissiveColor: string;
  };
  ensureGeneratedCargoFallback(cargo: GeneratedCargoRuntimeEntry, kind: GeneratedCargoKind): void;
  ensureGeneratedCargoOutputOwner(
    cargo: GeneratedCargoRuntimeEntry,
    kind: GeneratedCargoKind,
    component: ModelGeneratorComponent,
    snapshot: DeviceTelemetrySnapshot,
  ): GeneratedOutputOwnerRuntimeEntry;
  /** hostEntityId 为本帧承运该货物的宿主设备实体，写入 cargo 供生成器产物点击事件回溯。 */
  syncGeneratedCargoVisual(
    cargo: GeneratedCargoRuntimeEntry,
    kind: GeneratedCargoKind,
    snapshot: DeviceTelemetrySnapshot,
    generator: ModelGeneratorRuntimeEntry | null,
    hostEntityId: string,
  ): void;
  setGeneratedCargoRootPose(cargo: GeneratedCargoRuntimeEntry, position: Vector3, rotation: Quaternion, scaling?: Vector3 | null): void;
  disposeGeneratedCargo(cargo: GeneratedCargoRuntimeEntry): void;
  /** 导入模型优先汇总子网格包围盒，加载中则回退到模型根节点位置。 */
  getModelWorldBounds(model: ModelRuntimeEntry): RuntimeWorldBounds | null;
}

export interface SpecializedTelemetryDriverContext {
  readonly scene: Scene;
  readonly state: SpecializedTelemetrySharedState;
  readonly host: SpecializedTelemetryHost;
  disposeStackerCargo(cargo: StackerCargoRuntimeEntry): void;
  disposeConveyorCargo(cargo: ConveyorCargoRuntimeEntry): void;
  disposeShuttleCargo(cargo: ShuttleCargoRuntimeEntry): void;
  getOrCreateStackerCargo(assetCode: string, side: StackerForkSide): StackerCargoRuntimeEntry;
  getOrCreateConveyorCargo(assetCode: string, containerCode: string): ConveyorCargoRuntimeEntry;
  getOrCreateShuttleCargo(assetCode: string): ShuttleCargoRuntimeEntry;
  /**
   * 按 task 全局接管货物：找到其他设备持有的同 task 货箱时，由其 driver 清理遥测引用后
   * 取出条目（不销毁）返回给调用方；未找到返回 null，调用方走自建路径。
   * 空 task（匿名）不参与，直接返回 null。
   */
  adoptGlobalCargoByTask(task: string, claimingCargoKey: string): GeneratedCargoRuntimeEntry | null;
  /**
   * 按货物实例引用摘除（不销毁）：扫三张货物表找到所属条目，交由对应 driver 清理遥测引用后取出；
   * 未找到返回 null。输送线探测点推送用。
   */
  detachClaimedCargoByReference(cargo: GeneratedCargoRuntimeEntry): GeneratedCargoRuntimeEntry | null;
  /** stacker 从 conveyor/rgv_nl 内置站台取货：按宿主类型分流，无货或非站台货格返回 null。 */
  adoptConveyorPlatformCargo(locatorEntityId: string, stackerAssetCode: string): GeneratedCargoRuntimeEntry | null;
  /** stacker 落货到 conveyor/rgv_nl 内置站台时按宿主类型交接；目标已有货、未到位或非站台货格返回 false。 */
  placeCargoIntoConveyorPlatform(locatorEntityId: string, cargoKey: string): boolean;
  /**
   * 目标货格是否为「输送线内置站台」（宿主是 conveyor）。站台是设备交接缓冲而不是货架格口：
   * 返回 true 时堆垛机/多穿小车不得把它当作 fetch 库位解析排号。
   */
  isConveyorPlatformLocator?(locatorEntityId: string): boolean;
  /** stacker 专用：目标货格是否为 rgv_nl 内置站台，语义同 conveyor 站台但由独立驱动交接。 */
  isRgvNlPlatformLocator?(locatorEntityId: string): boolean;
  /** 解析 rgv_nl 内置站台在远端对接位（stackerOffset）的固定支撑点世界坐标，避免堆垛机跟随移动载货台。 */
  resolveRgvNlPlatformDockSupportPosition?(locatorEntityId: string, boxIndex?: number): Vector3 | null;
  /** 当 rgv_nl 载货台提前离开对接位时，立即结束对应堆垛机的放货动作并返回滞留货物（如有）。 */
  completeStackerPlatformDelivery?(locatorEntityId: string): { completed: boolean; cargo: GeneratedCargoRuntimeEntry | null };
  /** 判断是否有堆垛机正在从指定内置站台取货。 */
  isStackerFetchingFromPlatform?(locatorEntityId: string): boolean;
  /** shuttle 落货到 conveyor 站台时交接货物给该 conveyor；语义同 placeCargoIntoConveyorPlatform，货物来源为 shuttleCargoMeshes。 */
  placeShuttleCargoIntoConveyorPlatform(locatorEntityId: string, cargoKey: string): boolean;
  /** RGV 列接驳对齐用：列绑定实体为 conveyor 时返回其载货面中心（cargo.travel.nodes 包围盒中心）；非 conveyor 或实体不存在返回 null。 */
  resolveConveyorDeckCenterWorld(entityId: string): Vector3 | null;
  /**
   * RGV 列放货订阅仲裁交付：列绑定实体为等待该 task 的 conveyor 时把货物交付给它（settle+广播）；预检不过返回 false，不拆除 RGV 侧引用。
   * preserveAxialPosition=true（承接方消息滞后、交接插值已推进、货物已离车）时按货物当前位置在行走轴上的投影落地，
   * 对齐轨迹后直接向终点走行，不强制回到进入端。
   */
  deliverRgvCargoToConveyorColumn(entityId: string, cargoKey: string, task: string, preserveAxialPosition?: boolean): boolean;
  /** RGV 持货外部拉取就绪门控：仅放货意图（command 2）且车已到位时允许 pull 摘除，防止行车中途摘货。 */
  isRgvCargoReadyForExternalPull(cargo: GeneratedCargoRuntimeEntry): boolean;
  /** stacker 持货外部拉取门控：mode==4 落货站台后待收叉完毕的货物不允许 pull 提前摘除。 */
  isStackerCargoPendingPlatformHandoff(cargo: GeneratedCargoRuntimeEntry): boolean;
  /** shuttle 持货门控：站台货已落座但货叉未归零时不允许 pull 或全局 task 接管。 */
  isShuttleCargoPendingPlatformHandoff(cargo: GeneratedCargoRuntimeEntry): boolean;
  /** lift 从来料层 conveyor 取货：无视 task 接管该 conveyor 当前持货（无货返回 null）。 */
  adoptConveyorCargoForLift(entityId: string, liftAssetCode: string): GeneratedCargoRuntimeEntry | null;
  /**
   * lift 向送料层 conveyor 放货：仅查目标当前无货，不做 task 匹配（lift 的 task 号与输送线无必然联系，
   * 货物改标接收方等待中的 pendingTask/waitingTask 接入仲裁链，无等待则匿名）；预检不过返回 false，
   * 不拆除 lift 侧引用（货物滞留台上持续重试，不销毁）。
   * preserveAxialPosition 语义同 RGV 列放货：放货插值已推进（滞后承接）时按货物当前轴向投影落地，不回进入端。
   */
  deliverLiftCargoToConveyorLayer(entityId: string, cargoKey: string, preserveAxialPosition?: boolean): boolean;
  /** lift 持货外部拉取就绪门控：到位锁 + 货在台上 + 非交接中才允许 pull 摘除，防止升降中途摘货。 */
  isLiftCargoReadyForExternalPull(cargo: GeneratedCargoRuntimeEntry): boolean;
  /** lift 层对齐/交接落点用：层绑定实体为 conveyor 时返回其货物支撑点世界坐标（deck center + upAxis×surfaceLift）；非 conveyor 或实体不存在返回 null。 */
  resolveConveyorDeckSurfacePoint(entityId: string): Vector3 | null;
}
