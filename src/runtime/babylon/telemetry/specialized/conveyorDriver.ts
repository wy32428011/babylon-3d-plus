import type { Scene } from '@babylonjs/core';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  clampNumber,
  computeRootRelativeWorldMatrix,
  filterTopLevelMotionNodes,
  findModelNodes,
  getHorizontalModelAxis,
  getModelAxis,
  getModelTransformNodes,
  getNodesWorldBounds,
  getThinInstanceMeshWorldBounds,
  mergeWorldBounds,
  projectWorldBoundsOntoAxis,
  transformWorldBounds,
  type RuntimeWorldBounds,
} from '../../runtimeNodeGeometry';
import { isPlainRecord, sanitizeBabylonName } from '../../runtimeValueUtils';
import { isMeasurableModelMesh } from '../../modelMeasurement';
import {
  readBooleanField,
  readIntegerField,
  readStringField,
  type DeviceTelemetrySnapshot,
} from '../../../mqtt/deviceTelemetry';
import { resolveConveyorCargoTravelHalfRange, resolvePerpendicularHandoffOffset } from '../conveyorCargoTravel';
import { readConveyorMotionSignal, resolveConveyorTrajectoryForwardSign } from '../conveyorMotionSignal';
import { resolveLocatorCellSupportWorldPosition } from '../stackerStorageLocation';
import type { LocatorRuntimeEntry, ModelRuntimeEntry } from '../../SceneRuntime';
import { readConveyorCargoSignalFields, readConveyorCargoSurfaceOffset, readConveyorCargoTravelConfig, isConveyorRuntimeModel, isRgvRuntimeModel, isLiftRuntimeModel } from './specializedModelAssets';
import { writeDeviceTelemetryMetadata } from './telemetryMetadata';
import {
  type ConveyorCargoRuntimeEntry,
  type ConveyorCargoTravelConfig,
  type ConveyorCargoTravelPlan,
  type ConveyorDownstreamLink,
  type ConveyorModelTelemetryState,
  CARGO_HANDOFF_SECONDS,
  CONVEYOR_CARGO_SIZE,
  createCargoHandoffState,
  createCargoSpawnWorldRotation,
  type GeneratedCargoRuntimeEntry,
  normalizeCargoTask,
  resolveCargoHandoffPose,
  type SpecializedTelemetryDriverContext,
  type SpecializedTelemetryHost,
  type SpecializedTelemetrySharedState,
} from './types';

/** 输送线运行时单货物固定身份键：刷出与走行不依赖光电信号，位置只由 movement_x 方向决定。 */
const CONVEYOR_CARGO_IDENTITY = 'cargo';

/** 单设备尚未被渲染帧消费的 task 脉冲上限，防止模型长期未就绪时无限累积。 */
const CONVEYOR_TASK_PULSE_QUEUE_LIMIT = 64;

/** 行程终点判定容差（米）：自驱续行登记时认为货箱已抵端点的剩余距离。 */
const CONVEYOR_TRAVEL_ENDPOINT_EPSILON = 1e-3;

/**
 * 新 task 边沿到达时，在机异 task 货物的复用宽限（秒）。
 * 提升机双货连续下料时，先到的货还没被下游订阅接走，同机就报出下一件货的 task 边沿；
 * 立即按滞留箱复用改号会把前一件货改姓丢失，同时接收方被占用导致后一件货滞留在提升机上。
 * 宽限期内只等下游接走在机货，到期仍无下游订阅才按滞留箱复用盖号。
 */
const CONVEYOR_HELD_CARGO_REUSE_GRACE_SECONDS = 3;

/**
 * 下游 conveyor 仍被占用（排队）时的复用宽限（秒）。
 * 进提升机方向常出现多台连排：下游来料口被前一件货占着等提升机取走，
 * 上游此时收到下一件 task 边沿不得改号，否则队列里的前一件会在等待期间被改姓丢失。
 */
const CONVEYOR_HELD_CARGO_QUEUE_GRACE_SECONDS = 30;

/**
 * 进提升机来料口 conveyor 的在机货复用宽限（秒）。
 * 提升机往返多层下料再回到来料层常需 4–6s；这段时间内来料口可能已报出下一件 task，
 * 但在机货必须保留到提升机把它取走，否则改号后提升机取走的是下一件的箱子，前一件 task 丢失。
 */
const CONVEYOR_LIFT_INFEED_REUSE_GRACE_SECONDS = 10;

/** 首载光电同步：连续确认的新快照数；按 receivedAt 去重，同一报文多帧不重复计数。 */
const CONVEYOR_INITIAL_SYNC_SAMPLE_COUNT = 3;

/** 首载光电同步确认窗口（毫秒）：从首条健康快照起算，覆盖 PLC 启动晚于孪生的情况。 */
const CONVEYOR_INITIAL_SYNC_WINDOW_MS = 15_000;

/** 临时链路诊断开关（排查残留订阅/越级拽货时置 true，输出到浏览器 console；平时关闭）。 */
const CONVEYOR_LINK_TRACE = false;

/**
 * 相邻上游吸附开关：
 * - false（默认）：无货新 task 边沿一律走订阅驱动交付——下游报 task 即向上订阅，持有方按
 *   1s/hops 插值交付。动作连贯，代价是可能跨多台越级交付（被提前拽走）；
 * - true：启用 1 跳吸附跟随，交付限制在相邻上游，慢节点会停在机尾等下游 task 边沿。
 * 两种模式都保留提升机匿名货不匹配残留等待的保护。
 */
const CONVEYOR_UPSTREAM_ADOPT_ENABLED = false;

/**
 * 链路消息：available/taken 下行泛洪，subscribe/unsubscribe 上行传递；visited 防环，hops 逐跳递增。
 * 消息处理为同步方法调用，与设备各自 MQTT 快照到达无关（断流设备也能收到链路事件）。
 */
type ConveyorLinkMessage = {
  kind: 'available' | 'taken' | 'subscribe' | 'unsubscribe';
  task: string;
  /** available/taken：持货方 assetCode；subscribe/unsubscribe：最终订阅者 assetCode。 */
  originAssetCode: string;
  /** taken 专用：货物交付对象（null=货物消失/销毁）。 */
  recipientAssetCode: string | null;
  /** 发送方距 origin 的跳数；接收方登记链路时 +1，兼作交付交接动画的时长除数。 */
  hops: number;
  /** 传播波的流向（±1，movement_x 约定）；各机据自身入口/出口探测邻居解析上下游。 */
  direction: number;
  /** 已处理设备 assetCode 链：命中即丢弃，防止环型布局消息死循环。 */
  visited: string[];
};

export class ConveyorTelemetryDriver {
  /** assetCode→model 索引：帧内首次使用时懒构建，帧尾 pullExternalHolderCargo 结束清空，下一帧重建。 */
  private modelIndex: Map<string, ModelRuntimeEntry> | null = null;
  /** 专用邻居模型的就绪快照：仅在集合或 ready 变化时重建几何拓扑。 */
  private linkTopology: Map<ModelRuntimeEntry, boolean> | null = null;
  /** store 已接受但尚未被帧消费的非零 task，按完整设备主键隔离。 */
  private readonly taskPulseQueues = new Map<string, string[]>();

  constructor(private readonly context: SpecializedTelemetryDriverContext) {}

  bufferTaskPulse(snapshot: DeviceTelemetrySnapshot): void {
    const task = normalizeCargoTask(readIntegerField(snapshot.fields, 'task'));
    if (!task) return;
    const key = this.getTaskPulseKey(snapshot);
    const queue = this.taskPulseQueues.get(key) ?? [];
    if (queue.length >= CONVEYOR_TASK_PULSE_QUEUE_LIMIT) queue.shift();
    queue.push(task);
    this.taskPulseQueues.set(key, queue);
  }

  clearTaskPulseQueues(): void {
    this.taskPulseQueues.clear();
  }

  private getTaskPulseKey(snapshot: DeviceTelemetrySnapshot): string {
    return `${snapshot.sourceId}:${snapshot.deviceType.toLowerCase()}:${snapshot.assetCode}`;
  }

  private consumeTaskPulseQueues(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot, movementDirection: number, mode: number | null): void {
    const key = this.getTaskPulseKey(snapshot);
    const queue = this.taskPulseQueues.get(key);
    if (!queue) return;
    this.taskPulseQueues.delete(key);
    for (const task of queue) this.registerTaskEdge(model, task, movementDirection, mode);
  }

  private registerTaskEdge(model: ModelRuntimeEntry, task: string, movementDirection: number, mode: number | null): void {
    const state = model.conveyorTelemetry;
    if (!task) {
      if (model.telemetryBinding?.cargoOriginDevice === true) state.lastTask = null;
      return;
    }
    if (task === state.lastTask) return;
    this.trace(`${model.assetCode} 任务边沿 task=${task} 上一=${state.lastTask || '-'} dir=${movementDirection} mode=${mode ?? '-'} 持货=${state.cargoCode ?? '-'} 等待=${state.waitingTask ?? '-'} 过境=${state.transitedTasks.has(task) ? 'Y' : 'N'}`);
    const previousWaitingTask = state.waitingTask;
    const previousLastTask = state.lastTask;
    state.lastTask = task;
    if (state.transitedTasks.has(task)) return;
    // 新 task 取代旧等待：先沿链退订旧 task，再走新 task 的刷出/订阅判定
    if (previousWaitingTask !== null) {
      this.sendUnsubscribe(model, previousWaitingTask, this.resolveFlowDirection(model));
    }
    state.currentTask = task;
    state.pendingTask = task;
    state.pendingTaskAgeSeconds = 0;
    state.pendingPreviousTask = previousLastTask;
    state.waitingTask = null;
  }

  /** 临时链路诊断：仅在 CONVEYOR_LINK_TRACE 打开时输出到浏览器 console，带相对毫秒便于对齐消息记录。 */
  private trace(message: string): void {
    if (!CONVEYOR_LINK_TRACE || typeof window === 'undefined') return;
    console.log(`[CVTRACE] +${Math.round(performance.now())}ms ${message}`);
  }

  private get scene(): Scene {
    return this.context.scene;
  }

  private get state(): SpecializedTelemetrySharedState {
    return this.context.state;
  }

  private get host(): SpecializedTelemetryHost {
    return this.context.host;
  }

  /** 预热当前逻辑设备的双向缓存，避免首个货物事件的级联把全场景几何扫描挤在一帧。 */
  primeLinkCaches(model: ModelRuntimeEntry): void {
    if (!isConveyorRuntimeModel(model)) return;
    this.resolveConveyorTravelPlan(model);
    this.resolveProbeNeighbor(model, 1);
    this.resolveProbeNeighbor(model, -1);
  }

  /** 帧首核对异步模型集合与 ready 状态；拓扑变化时重建几何缓存并补通已有持货/等待。 */
  syncLinkTopology(): void {
    const previous = this.linkTopology;
    let candidateCount = 0;
    let changed = previous === null;
    for (const { model } of this.host.collectModels()) {
      if (!this.isLinkTopologyCandidate(model)) continue;
      candidateCount++;
      if (changed) continue;
      const ready = this.isLinkTopologyReady(model);
      if (!previous!.has(model) || previous!.get(model) !== ready) changed = true;
    }
    if (!changed && candidateCount !== previous!.size) changed = true;
    if (!changed) return;

    const models: ModelRuntimeEntry[] = [];
    const next = new Map<ModelRuntimeEntry, boolean>();
    for (const { model } of this.host.collectModels()) {
      if (!this.isLinkTopologyCandidate(model)) continue;
      models.push(model);
      next.set(model, this.isLinkTopologyReady(model));
    }
    this.linkTopology = next;
    this.modelIndex = null;

    for (const model of models) {
      if (!this.isLinkTopologyReady(model) || !isConveyorRuntimeModel(model)) continue;
      model.conveyorTelemetry.probeNeighbors = null;
      model.conveyorTelemetry.travelPlan = null;
      model.conveyorTelemetry.taskRoute = null;
      this.primeLinkCaches(model);
    }
    if (previous === null) return;

    // 先补 available，让已有等待沿新链路订阅；外部持货等无 conveyor 波源的场景再由 waitingTask 补订阅。
    for (const model of models) {
      if (!this.isLinkTopologyReady(model) || !isConveyorRuntimeModel(model)) continue;
      const state = model.conveyorTelemetry;
      if (state.cargoCode === null) continue;
      const cargo = this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode));
      if (cargo?.task) this.notifyAvailable(model, cargo.task, this.resolveFlowDirection(model));
    }
    for (const model of models) {
      if (!this.isLinkTopologyReady(model) || !isConveyorRuntimeModel(model)) continue;
      const state = model.conveyorTelemetry;
      if (state.cargoCode === null && state.waitingTask) {
        this.sendSubscribe(model, state.waitingTask, this.resolveFlowDirection(model));
      }
    }
  }

  private isLinkTopologyCandidate(model: ModelRuntimeEntry): boolean {
    return isConveyorRuntimeModel(model) || isRgvRuntimeModel(model) || model.stackerCapable || isLiftRuntimeModel(model);
  }

  private isLinkTopologyReady(model: ModelRuntimeEntry): boolean {
    return Boolean(model.assetHandle && model.stackerTelemetryReady);
  }

  /** 对单条输送线应用货物占位/走行和状态 metadata；本体滚筒/链条不再驱动，仅维护货物运动。 */
  applyToModel(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot, deltaSeconds: number): void {
    this.tryInitialSensorSync(model, snapshot);
    this.reportConveyorRuntimeState(snapshot);
    writeDeviceTelemetryMetadata(model, snapshot);

    this.applyConveyorCargoMotion(model, snapshot, deltaSeconds);
  }

  /** 帧首全局预扫描入口：在任一 task 边沿处理前先按光电物化存量货，避免起点设备先刷出幻影货。 */
  applyInitialSensorSync(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): void {
    this.tryInitialSensorSync(model, snapshot);
  }

  /**
   * 首载光电同步（默认开启，实例可显式关闭）：首次加载/模型重置后，确认前后光电有货且报文带 task，
   * 在本机物化一个正常货箱，弥补数字孪生与真实产线非同时启动时中途段存量货缺失。
   * 只做“存在性”兜底：无 task 不建箱；同一 task 已有任何设备持货时不重复建；
   * 物化后先滞留（initialSensorHold），线体未走行前禁止下游订阅把箱立即拉走。
   * 位置按模型局部轴约定：前端=负端、后端=正端、双端都有货=中心；精确测点偏移留待后续配置。
   */
  private tryInitialSensorSync(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): void {
    const state = model.conveyorTelemetry;
    // 默认开启；历史场景没有该字段也参与首载同步，只有显式 false 才关闭。
    if (model.telemetryBinding?.cargoInitialSync === false) return;
    if (state.initialSyncDone) return;
    // 同一报文可能被多帧重复应用；优先用来源时间戳/序号识别新报文，快放回放时 receivedAt 可能相同。
    const sampleKey = snapshot.sourceTimestamp !== null ? `ts:${snapshot.sourceTimestamp}`
      : snapshot.sequence !== null ? `seq:${snapshot.sequence}`
        : `at:${snapshot.receivedAt}`;
    if (state.initialSyncSampleKey === sampleKey) return;
    state.initialSyncSampleKey = sampleKey;

    if (snapshot.faulted) {
      state.initialSyncSamples = 0;
      state.initialSyncStartedAt = null;
      return;
    }
    // 正常 task 边沿已经建货、或已有货物被交付到本机时，后续完全交给既有状态机。
    if (state.cargoCode !== null) {
      state.initialSyncDone = true;
      return;
    }

    if (state.initialSyncStartedAt === null) state.initialSyncStartedAt = snapshot.receivedAt;
    else if (snapshot.receivedAt - state.initialSyncStartedAt > CONVEYOR_INITIAL_SYNC_WINDOW_MS) {
      state.initialSyncDone = true;
      return;
    }

    const signalFields = readConveyorCargoSignalFields(model);
    const frontHasGoods = readBooleanField(snapshot.fields, signalFields.frontHasGoods);
    const backHasGoods = readBooleanField(snapshot.fields, signalFields.backHasGoods);
    if (frontHasGoods !== true && backHasGoods !== true) {
      state.initialSyncSamples = 0;
      return;
    }
    state.initialSyncSamples += 1;
    // 停线的存量箱是稳定状态，首条有效快照即可物化；运行中的光电脉冲才需要连续 3 条确认。
    const reportedDirection = readConveyorMotionSignal(snapshot.fields, readConveyorCargoTravelConfig(model)).direction;
    const requiredSamples = reportedDirection === 0 ? 1 : CONVEYOR_INITIAL_SYNC_SAMPLE_COUNT;
    if (state.initialSyncSamples < requiredSamples) return;

    const task = normalizeCargoTask(readIntegerField(snapshot.fields, 'task'));
    if (!task) return;
    if (this.hasAnyCargoForTask(task)) {
      state.initialSyncDone = true;
      return;
    }

    const plan = this.resolveConveyorTravelPlan(model);
    const halfRange = this.resolveTravelHalfRangeMeters(null, plan);
    const offset = frontHasGoods === true && backHasGoods === true
      ? 0
      : backHasGoods === true ? halfRange : -halfRange;
    state.cargoCode = CONVEYOR_CARGO_IDENTITY;
    state.currentTask = task;
    state.lastTask = task;
    state.pendingTask = null;
    state.waitingTask = null;
    state.pendingTaskAgeSeconds = 0;
    state.pendingPreviousTask = null;
    state.cargoTravelOffset = offset;
    state.handoffEntryOffset = null;
    state.entryHandoffPending = false;
    state.platformInboundCargo = false;
    state.platformPlacedCargo = false;
    state.platformOutboundTaskPending = false;
    state.cargoDriveEngaged = false;
    state.selfDriveDirection = 0;
    state.initialSyncDone = true;
    this.createConveyorCargoForTask(model, snapshot, CONVEYOR_CARGO_IDENTITY);
    state.initialSensorHold = true;
    this.notifyAvailable(model, task, reportedDirection !== 0 ? reportedDirection : this.resolveFlowDirection(model));
  }

  /** 五张货物表里是否已有该 task 的活货物；首载同步只允许一个设备持有同一 task。 */
  private hasAnyCargoForTask(task: string): boolean {
    return this.hasConveyorCargoForTask(task) || this.hasExternalHolderForTask(task);
  }

  /** 输送线货物表里是否已有该 task 的活货物（含本机与其它线体）。 */
  private hasConveyorCargoForTask(task: string): boolean {
    if (!task) return false;
    for (const cargo of this.state.conveyorCargoMeshes.values()) {
      if (cargo.task === task) return true;
    }
    return false;
  }

  /**
   * 货物生命周期（task 模式）：快照携带数值 task 字段，仅当 task 相对 lastTask 发生变化才登记 pendingTask（新 task 边沿），
   * 边沿当帧即刷出/订阅判定；movement_x 为 0 时按正转（方向 1）处理。
   * 普通设备同 task 重复到达（含线体清空后的重发）不再触发刷出+走行；起点设备在 task=0 后允许相同占位 task 再次刷出。
   * 匿名模式已移除：无 task 字段不再刷出货箱。
   *
   * 链路流转协议（每台 conveyor 显式维护上位/下位链路，事件驱动，无帧级全量扫描）：
   * - 探测邻接：轨迹轴向两端各向外延伸一个货箱长度为探测点，落在其他专用设备包围盒内即邻居；
   *   入口侧（运行方向一侧）为轨迹上游，出口侧为轨迹下游，缓存于 probeNeighbors。
   * - 通知 available/taken（下行泛洪）：持货（交付到达/起点自建/复用盖 task）时向出口探测邻居逐跳
   *   通知 task 货物在本机；交付/销毁时通知货物已离开（含交付对象）。接收方登记/清除 upstreamLinks
   *   （key=上一跳，记录持货方与跳数），并继续向下游转发。泛洪仅走探测邻居（单波 O(N)），
   *   注册下游不直发——只作交付目标；转发不依赖中间设备的 MQTT 快照，断流设备不断链。
   * - 订阅 subscribe/unsubscribe（上行传递）：等待新 task 时向「入口探测邻居 + 注册上游」传递式订阅；
   *   途经设备登记 downstreamLinks（key=最终订阅者，记录 task 与跳数）；持有所订阅 task 货物的设备不再转发，
   *   直接交付给最终订阅者。收到货/变更 task/mode=0/流向翻转时退订，沿链清除登记。
   * - 交付：实例不销毁（交接插值保持视觉连续），越级直达最终订阅者，交接时长 = CARGO_HANDOFF_SECONDS / hops；
   *   订阅者置刷出端并按订阅方向自驱走行（断流期间由帧调度驱动，movement 非 0 的新消息才接管为字段驱动）；
   *   收货即退订。级联接力合并下行波：K 跳接力只在终点发一次 taken（原始持货方）+ 一次 available
   *   （最终持有方），中间跳不发波——避免接力放大为链路消息风暴。
   * - 过境标记 transitedTasks：taken 波经过时 pendingTask 匹配且交付对象非本机 → 货已越过，
   *   此后收到同 task 仅更新 lastTask，不再挂单（替代旧 bypassedTasks 语义）。
   * - 新 task 到达且本机持货：旧货有下游订阅 → 先交付再按无货流程处理；尚未到交接点时保留旧货并暂停
   *   新 task 接管，不适用复用宽限或上游新货销毁；无订阅且上游链路有新 task 持货 → 销毁当前货物等传递；
   *   否则复用滞留箱盖新 task。**复用宽限**：在机货的 task 正是本机上一条上报
   *   的 task（pendingPreviousTask）且下游探测邻居是可接货 conveyor / 提升机来料口时，先等下游把在机货
   *   接走——提升机双货连续下料时，前一件货还没被下游接走、同机就报出下一件 task，立即复用会把前一件
   *   改号丢失，接收方被占用还会把后一件货卡在提升机上。空 conveyor 下游宽限 3s；下游 conveyor 仍持货
   *   （排队）时宽限 30s，必须等队列排空；提升机来料口宽限 10s（往返多层下料再回收常需 4–6s）。
   *   到期仍未被接走才复用。实例 cargoTaskPolicy='overwrite' 表示任务下发器：新 task 直接覆盖同一在机货，
   *   跳过旧任务优先交付、复用宽限和上游新货销毁规则；下游匹配、占用与出口门控不变。
   * - 外部持货（stacker/RGV）：无链路能力，订阅传播触达时由相邻 conveyor 登记 externalPulls，
   *   facade 帧尾扫描其持货，命中即代交付（同样直达最终订阅者）。
   * - 站台（模型脚本声明的内置 1×1 货格）：conveyor↔stacker 双向交接缓冲，locator 事件驱动、不经链路。
   *   上游来货恒以站台为终点（按交付流向钳制收敛到站台支撑位，与站台在 A/B 端无关）；stacker 对站台
   *   货格取货时无视 task 直接接管本机持货（发 taken 波）；放货完成后货物落座站台成为本机滞留货物
   *   （不销毁、不自动驶离），已挂起的等待 task 由匿名货或 task 一致的货物立即兑现；放入货物自带
   *   不同 task 时不盖号（防启动晚滞留等待劫走新货补位），退订清除等待且不预写 lastTask，
   *   本机上报该 task 时形成新 task 边沿走滞留箱复用驶离；
   *   线首（无上游）站台机新 task 到达时不自建也不订阅，等待 stacker 放入。
   * - 防环：消息携带 visited 设备链，命中即丢弃；hops 逐跳 +1。
   * 轨迹方向（telemetryBinding.trajectoryDirection）定义为 movement_x 正转时货物的运动方向，
   * 取**模型本地坐标**（x/-x/z/-z，缺省 x），模型旋转后仍跟随本地轴：
   * 正转（=1）刷在轨迹起点向终点移动；反转（=2）刷在轨迹终点向起点移动。
   */
  /** 逻辑移栽记录 movement_y 对应的升降阶段；货物走行与交付只使用任务路线和端口位置。 */
  private updateConveyorLiftPhase(
    model: ModelRuntimeEntry,
    snapshot: DeviceTelemetrySnapshot,
  ): ConveyorCargoTravelConfig {
    const config = readConveyorCargoTravelConfig(model);
    const state = model.conveyorTelemetry;
    if (!config.lift) {
      state.liftPhase = 'home';
      return config;
    }
    const value = readIntegerField(snapshot.fields, config.lift.field);
    if (value === config.lift.raisedValue) state.liftPhase = 'raised';
    else if (value === config.lift.loweringValue) state.liftPhase = 'lowering';
    else state.liftPhase = 'home';
    return config;
  }

  /** 按货物 task 和订阅的直下一跳匹配左右端口；接收方占用不妨碍提前规划路线。 */
  private resolveTaskRoute(
    model: ModelRuntimeEntry,
    cargoTask: string,
  ): ConveyorModelTelemetryState['taskRoute'] {
    const state = model.conveyorTelemetry;
    const config = readConveyorCargoTravelConfig(model);
    if (config.directionSource !== 'task' || !cargoTask) return null;
    this.resolveProbeNeighbor(model, 1);
    this.resolveProbeNeighbor(model, -1);
    const neighbors = state.probeNeighbors;
    if (!neighbors) return null;

    const locked = state.taskRoute;
    const resolveLink = (link: ConveyorDownstreamLink, subscriberCode: string): ConveyorModelTelemetryState['taskRoute'] => {
      if (link.task !== cargoTask) return null;
      const subscriber = this.findModelByAssetCode(subscriberCode);
      const subscriberState = subscriber?.conveyorTelemetry;
      if (!subscriber || !subscriberState
        || (subscriberState.pendingTask !== link.task && subscriberState.waitingTask !== link.task)) return null;
      const nextHopAssetCode = link.nextHopAssetCode ?? subscriberCode;
      const direction = neighbors.reverse === nextHopAssetCode ? 1 : neighbors.forward === nextHopAssetCode ? -1 : null;
      return direction === null ? null : { task: cargoTask, nextHopAssetCode, direction };
    };

    if (locked?.task === cargoTask) {
      for (const [subscriberCode, link] of state.downstreamLinks) {
        const route = resolveLink(link, subscriberCode);
        if (route?.nextHopAssetCode === locked.nextHopAssetCode) return locked;
      }
    }
    for (const [subscriberCode, link] of state.downstreamLinks) {
      const route = resolveLink(link, subscriberCode);
      if (!route) continue;
      state.taskRoute = route;
      return route;
    }
    state.taskRoute = null;
    return null;
  }

  private resolveActiveTaskRouteDirection(model: ModelRuntimeEntry): 1 | -1 | null {
    const state = model.conveyorTelemetry;
    const cargo = state.cargoCode !== null
      ? this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode)) ?? null
      : null;
    const route = this.resolveTaskRoute(model, cargo?.task ?? state.currentTask ?? '');
    return route?.direction ?? null;
  }

  private applyConveyorCargoMotion(
    model: ModelRuntimeEntry,
    snapshot: DeviceTelemetrySnapshot,
    deltaSeconds: number,
  ): void {
    const state = model.conveyorTelemetry;
    const signalFields = readConveyorCargoSignalFields(model);
    const frontHasGoods = readBooleanField(snapshot.fields, signalFields.frontHasGoods) ?? false;
    const backHasGoods = readBooleanField(snapshot.fields, signalFields.backHasGoods) ?? false;
    const mode = readIntegerField(snapshot.fields, 'mode');

    // 移栽逻辑设备独立消费 movement_y；task 定向时 movement_x 的 1/2 不代表左右。
    const travelConfig = this.updateConveyorLiftPhase(model, snapshot);
    const reportedMovementDirection = this.readConveyorMotionDirection(snapshot, travelConfig);
    const taskDrivenTravel = travelConfig.directionSource === 'task';
    const movementDirection = taskDrivenTravel
      ? this.resolveActiveTaskRouteDirection(model) ?? 0
      : reportedMovementDirection;

    // 自驱只被字段显式接管打断（movement 非 0 的新消息）：movement=0 的新消息保持自驱，连贯驶到目标位。
    // 字段接管结束后（movement 归 0）持货未达流向终点时，走行前检查会重新登记自驱续行。
    // 停止语义由 mode==2 销货、故障冻结与行程端点/站台钳制承担；断流重放（receivedAt 不变）本就不复位。
    if (snapshot.receivedAt !== state.lastSnapshotReceivedAt) {
      state.lastSnapshotReceivedAt = snapshot.receivedAt;
      if (movementDirection !== 0) state.selfDriveDirection = 0;
    }

    // task 语义：数值 0/缺失为无任务；仅新 task 边沿（相对 lastTask 变化）登记。
    // 普通设备的 lastTask 持久保存：货物销毁/被交付走后同 task 重发不得重走刷出+走行；
    // 起点设备收到 task=0 时复位，允许固定占位任务号在下一托继续使用。
    // 已过境 task（transitedTasks）：货已越过本机交付给更下游，仅更新 lastTask，不触发边沿，防止再次向上游订阅。
    const taskValue = readIntegerField(snapshot.fields, 'task');
    const taskMode = taskValue !== null;
    const task = normalizeCargoTask(taskValue);
    state.snapshotTask = taskMode ? task : null;
    this.consumeTaskPulseQueues(model, snapshot, movementDirection, mode);
    if (taskMode) this.registerTaskEdge(model, task, movementDirection, mode);

    // 普通输送线保留流向翻转语义；task 定向的移栽 1/2 不代表左右，不得据此清链。
    const previousDirection = state.lastMovementDirection;
    if (movementDirection !== 0) state.lastMovementDirection = movementDirection;
    if (!taskDrivenTravel && movementDirection !== 0 && previousDirection !== 0 && movementDirection !== previousDirection) {
      if (state.waitingTask !== null) this.sendUnsubscribe(model, state.waitingTask, previousDirection);
      state.upstreamLinks.clear();
      state.downstreamLinks.clear();
      state.externalPulls.clear();
      if (state.waitingTask !== null) this.sendSubscribe(model, state.waitingTask, movementDirection);
    }

    // 等待方退出等待：仅 mode === 0（空闲，level 判断覆盖边沿）；持有方货物中途消失不自动退出。
    // mode=2 是销毁条件而非等待退出条件：等待方 mode=2 不退出等待、不影响被交付资格。
    // 退出等待必须同时放弃 pendingTask 并沿链退订，否则当帧立即重新订阅。
    if (mode === 0) {
      if (state.waitingTask !== null) {
        this.sendUnsubscribe(model, state.waitingTask, movementDirection !== 0 ? movementDirection : this.resolveFlowDirection(model));
        state.pendingTask = null;
      }
      state.waitingTask = null;
    }

    // 销货条件：mode==2 且双光电（前后）都无货；与线体是否在走行无关。
    if (mode === 2 && !frontHasGoods && !backHasGoods) {
      // 勾选自动销毁时才销毁；缺省不勾选：保留货物与位姿（遗留箱），等下游订阅交付或新 task 复用。
      if (model.telemetryBinding?.cargoAutoDispose === true) {
        const heldCargo = state.cargoCode !== null
          ? this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode)) ?? null
          : null;
        const heldTask = heldCargo?.task ?? '';
        this.disposeConveyorCargoForAssetCode(model.assetCode);
        state.cargoCode = null;
        state.handoffEntryOffset = null;
        state.entryHandoffPending = false;
        state.platformPlacedCargo = false;
        state.platformOutboundTaskPending = false;
        state.initialSensorHold = false;
        if (heldTask) {
          this.notifyTaken(model, heldTask, null, movementDirection !== 0 ? movementDirection : this.resolveFlowDirection(model));
        }
        return;
      }
    }

    // task 模式：新 task 边沿（pendingTask 登记）即刷出/订阅判定，不再等线体运行；movement_x 为 0 时按正转处理。
    // 事件驱动：订阅只在首次进入等待（或 available 通知到达）时发出，等待期间（waitingTask 非空）本块幂等不重发。
    // 行程规划按需懒计算并缓存：等待中的设备不触及全场景几何扫描。
    if (state.pendingTask !== null) state.pendingTaskAgeSeconds += deltaSeconds;
    if (taskMode && state.pendingTask) {
      const probeDirection = movementDirection !== 0 ? movementDirection : 1;
      let heldCargo = state.cargoCode !== null
        ? this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode)) ?? null
        : null;
      const taskOverwrite = model.telemetryBinding?.cargoTaskPolicy === 'overwrite';
      const heldCargoAwaitingDelivery = heldCargo !== null && !taskOverwrite
        && this.hasDownstreamSubscriberForTask(state, heldCargo.task);
      if (heldCargo && heldCargoAwaitingDelivery) {
        // 旧货已有下游订阅：先正常交付，本机按无货流程处理新 task
        this.trace(`${model.assetCode} 在机货 task=${heldCargo.task} 已有下游订阅，先交付再处理新 task=${state.pendingTask}`);
        this.tryDeliverHeldCargo(model);
        heldCargo = state.cargoCode !== null
          ? this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode)) ?? null
          : null;
      }
      if (heldCargo) {
        const flowDirection = movementDirection !== 0 ? movementDirection : this.resolveFlowDirection(model);
        const upstreamHoldsNewTask = this.hasUpstreamLinkForTask(state, state.pendingTask)
          || this.probeUpstreamHoldsTask(model, probeDirection, state.pendingTask);
        // 复用宽限只针对「本机自己上报过该 task、且下游还有 conveyor 可接走」的在机货：提升机双货
        // 连续下料时先到的货刚落地、下游 task 边沿还没到，立即改号会把前一件货改姓丢失，接收方被占用
        // 还会把后一件货卡在提升机上。外部放入（lastTask 未上报）或末端无下游的滞留箱仍按即时复用处理；
        // 上游已持新 task 货时也立即销毁让位，但旧货已有接货订阅时必须等到实际交付，不能销毁或改号。
        // 线首站台的首次出库任务始终复用外部放入的同一货物，不走上述宽限或销毁分支。
        const exitNeighbor = this.resolveProbeNeighbor(model, -flowDirection);
        // 提升机来料口的“下游”是 lift：同样要把在机货留到提升机取走，否则会丢掉前一件 task。
        const liftExit = exitNeighbor !== null && isLiftRuntimeModel(exitNeighbor);
        const canHandDownstream = exitNeighbor !== null && (isConveyorRuntimeModel(exitNeighbor) || liftExit);
        // 下游 conveyor 仍持货 = 本机货在排队，必须保留到队列排空；空下游只给短宽限等它的订阅。
        const downstreamQueued = exitNeighbor !== null && isConveyorRuntimeModel(exitNeighbor)
          && (exitNeighbor.conveyorTelemetry?.cargoCode ?? null) !== null;
        const reuseGraceSeconds = liftExit
          ? CONVEYOR_LIFT_INFEED_REUSE_GRACE_SECONDS
          : downstreamQueued
            ? CONVEYOR_HELD_CARGO_QUEUE_GRACE_SECONDS
            : CONVEYOR_HELD_CARGO_REUSE_GRACE_SECONDS;
        const deferReuse = !taskOverwrite && (
          heldCargoAwaitingDelivery
          || (
            (state.platformPlacedCargo || state.platformOutboundTaskPending)
            && this.hasDownstreamSubscriberForTask(state, heldCargo.task)
          )
          || (
            !state.platformOutboundTaskPending
            && !upstreamHoldsNewTask
            && canHandDownstream
            && heldCargo.task === state.pendingPreviousTask
            && heldCargo.task !== state.pendingTask
            && state.pendingTaskAgeSeconds < reuseGraceSeconds
          )
        );
        if (deferReuse) {
          // 已有订阅的旧货等到点交付；其余仅在宽限期或出口门控期间暂缓改号。
          this.trace(`${model.assetCode} 在机货 task=${heldCargo.task} 等下游接走，新 task=${state.pendingTask} 暂缓复用（${state.pendingTaskAgeSeconds.toFixed(1)}s）`);
        } else if (!taskOverwrite && upstreamHoldsNewTask && !state.platformOutboundTaskPending) {
          // 上游链路已有新 task 的货：销毁当前货物，订阅等传递
          const oldTask = heldCargo.task;
          this.trace(`${model.assetCode} 上游已有新 task=${state.pendingTask} 货，销毁在机货 task=${oldTask} 并订阅`);
          this.disposeConveyorCargoForAssetCode(model.assetCode);
          state.cargoCode = null;
          state.handoffEntryOffset = null;
          state.entryHandoffPending = false;
          state.platformPlacedCargo = false;
          state.platformOutboundTaskPending = false;
          state.initialSensorHold = false;
          this.notifyTaken(model, oldTask, null, flowDirection);
          state.waitingTask = state.pendingTask;
          this.sendSubscribe(model, state.pendingTask, probeDirection);
        } else {
          // 滞留箱复用：保持位置，盖上新 task；旧 task 货物视为消失，新 task 货物通知下游
          const oldTask = heldCargo.task;
          this.trace(`${model.assetCode} 滞留箱复用 task ${oldTask || '-'} -> ${state.pendingTask}`);
          heldCargo.task = state.pendingTask;
          state.platformOutboundTaskPending = false;
          state.initialSensorHold = false;
          // 复用后货物可驶离（含从站台出发），不再按上游来货钳制终点
          state.platformInboundCargo = false;
          const containerCode = readStringField(snapshot.fields, 'containerCode')?.trim() ?? '';
          heldCargo.containerCode = containerCode || heldCargo.containerCode;
          state.pendingTask = null;
          state.waitingTask = null;
          if (oldTask && oldTask !== heldCargo.task) this.notifyTaken(model, oldTask, null, flowDirection);
          this.notifyAvailable(model, heldCargo.task, flowDirection);
          this.tryDeliverHeldCargo(model);
          // movement_x=0 按正转处理：登记自驱从滞留位置继续移向终点（movement 非 0 的新消息才接管字段驱动）。
          if (state.cargoCode !== null && movementDirection === 0) state.selfDriveDirection = 1;
        }
      } else if (state.waitingTask === null) {
        const hasUpstream = this.resolveProbeNeighbor(model, probeDirection) !== null || state.upstreamLinks.size > 0;
        if (!hasUpstream && this.resolvePlatformLocator(model)) {
          // 线首站台机：货物只能由 stacker 放入站台（acceptPlatformPlacedCargo 事件满足），
          // 不自建货箱也不发订阅；无需勾选起点设备/货物自动销毁。
          this.trace(`${model.assetCode} 线首站台挂起 task=${state.pendingTask}（等 stacker 放入）`);
          state.waitingTask = state.pendingTask;
        } else if (!hasUpstream && model.telemetryBinding?.cargoOriginDevice === true
          && !this.hasExternalHolderForTask(state.pendingTask)) {
          // 起点设备：探测点未触及上游且无注册上游时允许自行创建货箱。
          // 其它 conveyor 可持有相同占位 task 的上一托货物，不得因此阻止下一托刷出；
          // stacker/RGV 等外部设备已持有同 task 实物时仍须等待，避免刷出幻影货。
          // 刷出端由运行方向决定：正转刷在轨迹起点向终点移动，反转刷在轨迹终点向起点移动。
          // 刷出瞬间货箱模板尚未加载，按内置长度计算行程；模板就绪后下一帧 clamp 自动收敛到实测端点。
          const plan = this.resolveConveyorTravelPlan(model);
          this.trace(`${model.assetCode} 起点刷出 task=${state.pendingTask} dir=${probeDirection}`);
          state.pendingTask = null;
          state.waitingTask = null;
          state.cargoTravelOffset = -probeDirection * plan.forwardSign * this.resolveTravelHalfRangeMeters(null, plan);
          state.cargoCode = CONVEYOR_CARGO_IDENTITY;
          state.handoffEntryOffset = null;
          state.entryHandoffPending = false;
          state.platformInboundCargo = false;
          state.platformPlacedCargo = false;
          state.platformOutboundTaskPending = false;
          state.initialSensorHold = false;
          state.cargoDriveEngaged = false;
          this.createConveyorCargoForTask(model, snapshot, state.cargoCode);
          if (movementDirection === 0) state.selfDriveDirection = 1;
          this.notifyAvailable(model, state.currentTask ?? '', probeDirection);
          this.tryDeliverHeldCargo(model);
        } else {
          // 相邻上游吸附优先：货到才报 task（物理货已在本机），直接上游 conveyor 持有同 task 在途货时
          // 瞬时转移落本机走行——否则本机误挂等待、subscribe 命中即交付不看走行位置，
          // 快速逐台传递时货被链尾订阅隔空拽走、全程滞留交接插值（"飘走"）。
          if (CONVEYOR_UPSTREAM_ADOPT_ENABLED && this.tryAdoptUpstreamInTransitCargo(model, probeDirection, state.pendingTask)) {
            state.pendingTask = null;
          } else {
            // 等待上游传递：传递式订阅（沿入口探测邻居 + 注册上游上行，持货方命中即交付）
            this.trace(`${model.assetCode} 进入等待 task=${state.pendingTask} probeDir=${probeDirection} 上游=${this.resolveProbeNeighbor(model, probeDirection)?.assetCode ?? '-'}`);
            state.waitingTask = state.pendingTask;
            this.sendSubscribe(model, state.pendingTask, probeDirection);
          }
        }
      }
    }

    // 等待中：放弃主动创建货物和运动；接管完全由链路交付完成，本机断流也能收到交付。
    if (state.waitingTask) return;

    if (!state.cargoCode) return;
    // 帧级交付兜底：正常路径全部由事件驱动（持货/订阅登记时触发），此处仅遍历本机 downstreamLinks
    // 自愈事件缺口（如运行期外部直接注入持货），交付后本机不再持有，直接返回。
    this.tryDeliverHeldCargo(model);
    if (state.cargoCode === null) return;
    const cargo = this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode));
    if (!cargo) return;

    const plan = this.resolveConveyorTravelPlan(model);
    const cargoSpeed = this.resolveConveyorCargoTravelSpeed(model, travelConfig.speed);
    // 每帧按当前货箱实测模板长度钳制偏移：货箱前沿到端即停住，参数化改长度后旧偏移也不会把货箱留在机外。
    const travelHalfRange = this.resolveTravelHalfRangeMeters(cargo, plan);
    // 上游来货恒以站台为终点：按交付流向把终点收敛到站台支撑位，与站台在 A/B 端无关；
    // stacker 放货/滞留箱复用的持货不钳站台（platformInboundCargo=false），可正常驶离。
    let minOffset = -travelHalfRange;
    let maxOffset = travelHalfRange;
    // 直角接驳从拐角进入：进入侧钳制先放宽到交叉点，货物沿本机轴驶入后恢复常规行程。
    const handoffEntryOffset = state.handoffEntryOffset;
    if (handoffEntryOffset !== null) {
      minOffset = Math.min(minOffset, handoffEntryOffset);
      maxOffset = Math.max(maxOffset, handoffEntryOffset);
    }
    if (state.platformInboundCargo) {
      const platform = this.resolvePlatformLocator(model);
      const platformOffset = platform ? this.resolvePlatformTravelOffset(plan.travelContext, platform) : null;
      if (platformOffset !== null) {
        if (state.platformInboundDirection * plan.forwardSign >= 0) {
          maxOffset = Math.min(platformOffset, travelHalfRange);
        } else {
          minOffset = Math.max(platformOffset, -travelHalfRange);
        }
      }
    }
    // 直角接驳：本机走行终点钳制到与相邻 conveyor 中心线的交叉点（拐角），
    // 货箱停在交叉点由下游沿其中心轴继续，不再开到设备边沿后横向平移。
    // 首次持货时才扫描邻居（此时模型集合已稳定），避免把加载期的残缺视图缓存进行程计划。
    const perpendicularEndOffsets = plan.perpendicularEndOffsets
      ?? (plan.perpendicularEndOffsets = this.resolvePerpendicularEndOffsets(model, plan.travelContext));
    if (perpendicularEndOffsets) {
      const flowDirection = movementDirection !== 0
        ? movementDirection
        : state.selfDriveDirection !== 0 ? state.selfDriveDirection : this.resolveFlowDirection(model);
      const exitSign = flowDirection * plan.forwardSign;
      if (exitSign > 0 && perpendicularEndOffsets.positive !== null) {
        maxOffset = Math.min(maxOffset, perpendicularEndOffsets.positive);
      } else if (exitSign < 0 && perpendicularEndOffsets.negative !== null) {
        minOffset = Math.max(minOffset, perpendicularEndOffsets.negative);
      }
    }
    const flowDirection = state.platformInboundCargo && state.platformInboundDirection !== 0
      ? state.platformInboundDirection
      : this.resolveFlowDirection(model);
    // 宿主路由未知时在内部交叉点等待；直行路由不钳制，内部路由到点后交付。
    const internalParts = this.resolveInternalDeviceParts(model);
    let internalDriveDirection: 1 | -1 | null = null;
    if (internalParts.length > 0) {
      const route = [...state.downstreamLinks].find(([, link]) => link.task === cargo.task);
      const routePart = route
        ? internalParts.find(part => part.assetCode === route[0])
        : undefined;
      const decisionPart = routePart
        ?? (!model.entitySnapshot?.components?.devicePartBinding && !route ? internalParts[0] : undefined);
      const decisionOffset = decisionPart ? this.resolveInternalHandoffOffset(model, decisionPart) : null;
      if (decisionOffset !== null) {
        const distanceToInternalHandoff = decisionOffset - state.cargoTravelOffset;
        if (routePart && Math.abs(distanceToInternalHandoff) > CONVEYOR_TRAVEL_ENDPOINT_EPSILON) {
          internalDriveDirection = distanceToInternalHandoff > 0
            ? plan.forwardSign > 0 ? 1 : -1
            : plan.forwardSign > 0 ? -1 : 1;
          // 内部交接点与相邻设备交点可能相差数毫米；已明确内部路由时以内部交点为唯一终点。
          if (distanceToInternalHandoff > 0) maxOffset = decisionOffset;
          else minOffset = decisionOffset;
        } else if (flowDirection * plan.forwardSign > 0) {
          maxOffset = Math.min(maxOffset, decisionOffset);
        } else if (flowDirection * plan.forwardSign < 0) {
          minOffset = Math.max(minOffset, decisionOffset);
        }
      }
    }
    const isAtFlowEnd = () => flowDirection * plan.forwardSign >= 0
      ? state.cargoTravelOffset >= maxOffset - CONVEYOR_TRAVEL_ENDPOINT_EPSILON
      : state.cargoTravelOffset <= minOffset + CONVEYOR_TRAVEL_ENDPOINT_EPSILON;
    // 字段接管是暂时的：movement 归 0 后持货已被驱动过且未达流向终点则按流向重新登记自驱续行，
    // 否则接管期间 movement 非 0 消息已清零自驱（见帧首），字段静默后货物会滞留行程中段。
    // 从未被驱动过的持货（stacker 站台放货落座）不续行，保持滞留停泊等待 task 复用。
    if (internalDriveDirection !== null) {
      state.selfDriveDirection = internalDriveDirection;
    } else if (movementDirection === 0 && state.selfDriveDirection === 0 && state.cargoDriveEngaged) {
      if (!isAtFlowEnd()) state.selfDriveDirection = flowDirection;
    }
    // 快照 movement 为 0 时回退到接管自驱方向：承接货物控制权后立即走行，不等下一条 MQTT 消息。
    // 直角交接插值期间冻结走行：目标点固定在拐角，货物沿上游轴滑到拐角后再沿本机轴驱动。
    const awaitingEntryHandoff = state.entryHandoffPending && cargo.handoff !== null;
    const cargoDirection = awaitingEntryHandoff
      ? 0
      : internalDriveDirection ?? (movementDirection !== 0 ? movementDirection : state.selfDriveDirection);
    if (!snapshot.faulted && cargoDirection !== 0) {
      state.cargoTravelOffset += cargoDirection * plan.forwardSign * cargoSpeed * deltaSeconds;
      state.cargoDriveEngaged = true;
      state.initialSensorHold = false;
    }
    state.cargoTravelOffset = clampNumber(state.cargoTravelOffset, minOffset, maxOffset);
    if (state.platformPlacedCargo && isAtFlowEnd()) state.platformPlacedCargo = false;
    // 货物已驶入常规行程后解除拐角进入放宽，反向再走也不会退到机外。
    if (state.handoffEntryOffset !== null && Math.abs(state.cargoTravelOffset) <= travelHalfRange + CONVEYOR_TRAVEL_ENDPOINT_EPSILON) {
      state.handoffEntryOffset = null;
    }

    this.host.syncGeneratedCargoVisual(
      cargo, 'conveyor', snapshot, this.host.resolveCargoGeneratorForModel(model), model.entitySnapshot?.id ?? '',
    );
    const pose = resolveCargoHandoffPose(
      cargo,
      this.getConveyorCargoPosition(model, plan.travelContext, state.cargoTravelOffset),
      // 未锁定时（fresh 刷出）取货物模板自身朝向（世界恒等），不继承机体旋转
      cargo.lockedWorldRotation ?? createCargoSpawnWorldRotation(),
      deltaSeconds,
    );
    this.host.setGeneratedCargoRootPose(cargo, pose.position, pose.rotation);
    // 插值到达拐角后解除冻结，下一帧开始沿本机轴走行。
    if (state.entryHandoffPending && !cargo.handoff) state.entryHandoffPending = false;
  }

  /** 货物走行速度：实例级 telemetryBinding.cargoTravelSpeed 优先，缺省沿用模型脚本 dataDriven.cargo.travel.speed。 */
  private resolveConveyorCargoTravelSpeed(model: ModelRuntimeEntry, defaultSpeed: number): number {
    const override = model.telemetryBinding?.cargoTravelSpeed;
    return typeof override === 'number' && Number.isFinite(override) && override > 0 ? override : defaultSpeed;
  }

  /**
   * 帧尾外部持货拉取扫描（facade 每帧调用，与快照新旧无关）：stacker/RGV 无链路能力，
   * 订阅传播触达它们时由相邻 conveyor 登记 externalPulls；此处检查登记目标的持货，
   * 命中即代交付给最终订阅者（实例不销毁，hops 加速交接插值）。
   */
  pullExternalHolderCargo(): void {
    for (const { model } of this.host.collectModels()) {
      const state = model.conveyorTelemetry;
      if (!state || state.externalPulls.size === 0) continue;
      for (const [subscriberCode, pull] of [...state.externalPulls.entries()]) {
        const subscriber = this.findModelByAssetCode(subscriberCode);
        const subscriberState = subscriber?.conveyorTelemetry ?? null;
        // 登记自愈合：订阅者已不想要该 task → 摘除登记；暂时有货则保留并等待下帧
        if (!subscriber || !subscriberState
          || (subscriberState.pendingTask !== pull.task && subscriberState.waitingTask !== pull.task)) {
          state.externalPulls.delete(subscriberCode);
          continue;
        }
        if (subscriberState.cargoCode !== null) continue;
        const cargo = this.findHeldCargoByTask(pull.holderAssetCode, pull.task);
        if (!cargo) continue;
        // RGV 持货门控：仅放货到位才允许摘除，防止行车中途摘货（stacker 持货语义不变）
        if (this.isRgvHeldCargo(cargo) && !this.context.isRgvCargoReadyForExternalPull(cargo)) continue;
        // lift 持货门控：仅载货台到位且货在台上才允许摘除，防止升降/交接中途摘货
        if (this.isLiftHeldCargo(cargo) && !this.context.isLiftCargoReadyForExternalPull(cargo)) continue;
        // stacker mode==4 延后交接门控：落货站台后待收叉完毕的滞留货由推送路径交付，pull 不得提前摘走
        if (this.context.isStackerCargoPendingPlatformHandoff(cargo)) continue;
        // shuttle 站台货同样等货叉实际归零才交付，收叉前不得被订阅波拉走
        if (this.context.isShuttleCargoPendingPlatformHandoff(cargo)) continue;
        state.externalPulls.delete(subscriberCode);
        this.trace(`外部拉取 ${pull.holderAssetCode} task=${pull.task} -> ${subscriberCode} hops=${pull.hops}`);
        const detached = this.context.detachClaimedCargoByReference(cargo);
        if (!detached) continue;
        // 代外部持有方交付并参与接力合并：本机为 taken 波起点，持货方记为外部设备
        this.runCargoDeliveryRelay(model, pull.holderAssetCode, detached, null, {
          subscriber,
          link: { task: pull.task, hops: pull.hops, direction: pull.direction },
        });
      }
    }
    // 帧尾边界：清空模型索引缓存，下一帧首次使用时按最新模型集合重建
    this.modelIndex = null;
  }

  /** 链路消息分发：visited 防环；非 conveyor 模型无链路能力，直接丢弃。 */
  private dispatchLinkMessage(target: ModelRuntimeEntry, msg: ConveyorLinkMessage): void {
    if (msg.visited.includes(target.assetCode)) return;
    if (!isConveyorRuntimeModel(target)) return;
    switch (msg.kind) {
      case 'available': this.handleAvailableMessage(target, msg); break;
      case 'taken': this.handleTakenMessage(target, msg); break;
      case 'subscribe': this.handleSubscribeMessage(target, msg); break;
      case 'unsubscribe': this.handleUnsubscribeMessage(target, msg); break;
    }
  }

  /** available（下行）：登记上一跳→持货方的上位链路；正等该 task 且无货则立即向上订阅；继续下行泛洪。 */
  private handleAvailableMessage(model: ModelRuntimeEntry, msg: ConveyorLinkMessage): void {
    const state = model.conveyorTelemetry;
    const prevHop = msg.visited[msg.visited.length - 1];
    const previousLink = state.upstreamLinks.get(prevHop);
    const newUpstreamPath = !previousLink || previousLink.task !== msg.task || previousLink.holderAssetCode !== msg.originAssetCode;
    state.upstreamLinks.set(prevHop, {
      task: msg.task,
      holderAssetCode: msg.originAssetCode,
      hops: msg.hops + 1,
      direction: msg.direction,
    });
    // 本机正等该 task 且无货：立即沿注册路径向上订阅（覆盖新出现的持货方路径）。
    // 去重：waitingTask 已是该 task 且上游路径未变化时只刷新登记；但新持货方路径首次出现时仍必须补发订阅——
    // 直角相邻设备的探测点跨不过拐角，原订阅可能从未到达该上游。
    if (state.pendingTask === msg.task && state.cargoCode === null
      && (state.waitingTask !== msg.task || newUpstreamPath)) {
      this.trace(`${model.assetCode} <-available ${msg.originAssetCode} task=${msg.task} 触发订阅 hops=${msg.hops}`);
      state.waitingTask = msg.task;
      this.sendSubscribe(model, msg.task, msg.direction);
    }
    this.floodDownstream(model, { ...msg, hops: msg.hops + 1, visited: [...msg.visited, model.assetCode] });
  }

  /** taken（下行）：清除该 task 的上位链路记录；货物越过本机交付给更下游/消失 → 标记过境、不再挂单；继续泛洪。 */
  private handleTakenMessage(model: ModelRuntimeEntry, msg: ConveyorLinkMessage): void {
    const state = model.conveyorTelemetry;
    for (const [key, link] of [...state.upstreamLinks.entries()]) {
      if (link.task === msg.task && link.holderAssetCode === msg.originAssetCode) {
        state.upstreamLinks.delete(key);
      }
    }
    if (state.pendingTask === msg.task && msg.recipientAssetCode !== model.assetCode) {
      this.trace(`${model.assetCode} <-taken ${msg.originAssetCode} task=${msg.task} recipient=${msg.recipientAssetCode ?? 'null'} 清除挂单/等待`);
      state.transitedTasks.add(msg.task);
      state.pendingTask = null;
      // 过境即退订：沿链清除本机的下位链路/外部拉取登记，不再挂单
      if (state.waitingTask !== null) {
        this.sendUnsubscribe(model, state.waitingTask, msg.direction);
        state.waitingTask = null;
      }
    }
    this.floodDownstream(model, { ...msg, hops: msg.hops + 1, visited: [...msg.visited, model.assetCode] });
  }

  /** subscribe（上行）：登记最终订阅者的下位链路；持有所订阅 task 的货 → 直接交付不再转发；否则继续上行传递。 */
  private handleSubscribeMessage(model: ModelRuntimeEntry, msg: ConveyorLinkMessage): void {
    const state = model.conveyorTelemetry;
    const linkHops = msg.hops + 1;
    state.downstreamLinks.set(msg.originAssetCode, {
      task: msg.task,
      hops: linkHops,
      direction: msg.direction,
      nextHopAssetCode: msg.visited[msg.visited.length - 1],
    });
    const heldCargo = state.cargoCode !== null
      ? this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode)) ?? null
      : null;
    const internalTaskHandoff = heldCargo !== null && heldCargo.task !== msg.task
      && this.resolveInternalDeviceParts(model).some((part) => part.assetCode === msg.originAssetCode)
      && !this.hasDownstreamSubscriberForTask(state, heldCargo.task)
      && !this.hasAnyCargoForTask(msg.task);
    // 线首站台本机 task=0、尚未取得首次出库 task 时，下游首次订阅即作为该实物的出库任务。
    // 仅复用同一货物并登记自驱，platformPlacedCargo 仍要求货物抵达本机出口后才可交付。
    if (heldCargo && heldCargo.task !== msg.task
      && state.platformOutboundTaskPending && state.snapshotTask === ''
      && !this.hasDownstreamSubscriberForTask(state, heldCargo.task)) {
      const oldTask = heldCargo.task;
      this.trace(`${model.assetCode} <-subscribe ${msg.originAssetCode} task=${msg.task} 驱动站台货 ${oldTask || '-'} 换号并自驱`);
      heldCargo.task = msg.task;
      state.currentTask = msg.task;
      state.lastTask = msg.task;
      state.pendingTask = null;
      state.waitingTask = null;
      state.platformInboundCargo = false;
      state.platformOutboundTaskPending = false;
      state.selfDriveDirection = msg.direction;
      if (oldTask) this.notifyTaken(model, oldTask, null, msg.direction);
      this.notifyAvailable(model, msg.task, msg.direction);
    } else if (heldCargo && internalTaskHandoff) {
      // 复合设备内部允许主次任务互换：只改货物任务，不提前改持货方 lastTask，
      // 持货方随后上报该新任务时仍需形成边沿并等待实物交回。
      // 请求任务已有实物时必须由实际持货方交付，不能把另一方旧货改号后制造同 task 双货。
      const oldTask = heldCargo.task;
      heldCargo.task = msg.task;
      if (oldTask) this.notifyTaken(model, oldTask, null, msg.direction);
    }
    if (heldCargo && heldCargo.task === msg.task) {
      this.trace(`${model.assetCode} <-subscribe ${msg.originAssetCode} task=${msg.task} 持货命中立即交付 hops=${msg.hops}`);
      this.tryDeliverHeldCargo(model);
      return;
    }
    this.propagateUpstream(model, { ...msg, hops: linkHops, visited: [...msg.visited, model.assetCode] }, linkHops);
  }

  /** unsubscribe（上行）：摘除最终订阅者的下位链路与外部拉取登记，继续上行传递。 */
  private handleUnsubscribeMessage(model: ModelRuntimeEntry, msg: ConveyorLinkMessage): void {
    const state = model.conveyorTelemetry;
    state.downstreamLinks.delete(msg.originAssetCode);
    state.externalPulls.delete(msg.originAssetCode);
    this.propagateUpstream(model, { ...msg, hops: msg.hops + 1, visited: [...msg.visited, model.assetCode] }, msg.hops + 1);
  }

  /**
   * 下行泛洪 available/taken：仅出口探测邻居逐跳传播，单波 O(N) 派发。
   * 不再直发注册下游——直发使单波派发数放大到全网 downstreamLinks 总数（O(N×订阅数)），
   * 接力每跳三波叠加即链路消息风暴根因；注册下游仍作为交付目标（tryDeliverHeldCargo）。
   * 转发由发送方驱动、用静态几何探测缓存，不依赖中间设备的 MQTT 快照，断流设备不断链。
   */
  private floodDownstream(model: ModelRuntimeEntry, msg: ConveyorLinkMessage): void {
    const exitNeighbor = this.resolveProbeNeighbor(model, -msg.direction);
    if (exitNeighbor && exitNeighbor.assetCode !== model.assetCode && isConveyorRuntimeModel(exitNeighbor)) {
      this.dispatchLinkMessage(exitNeighbor, msg);
    }
    for (const part of this.resolveInternalDeviceParts(model)) this.dispatchLinkMessage(part, msg);
  }

  /**
   * 上行传递 subscribe/unsubscribe：入口探测邻居 + 所有注册上游（按 assetCode 去重）。
   * 入口探测邻居为非 conveyor 专用设备（stacker/RGV）时，由本机登记外部持货拉取（帧尾扫描代交付）。
   */
  private propagateUpstream(model: ModelRuntimeEntry, msg: ConveyorLinkMessage, registrarHops: number): void {
    const state = model.conveyorTelemetry;
    const targets = new Map<string, ModelRuntimeEntry>();
    const entryNeighbor = this.resolveProbeNeighbor(model, msg.direction);
    if (entryNeighbor && entryNeighbor.assetCode !== model.assetCode) {
      if (isConveyorRuntimeModel(entryNeighbor)) {
        targets.set(entryNeighbor.assetCode, entryNeighbor);
      } else if (msg.kind === 'subscribe') {
        state.externalPulls.set(msg.originAssetCode, {
          holderAssetCode: entryNeighbor.assetCode,
          task: msg.task,
          hops: registrarHops + 1,
          direction: msg.direction,
        });
      }
    }
    for (const part of this.resolveInternalDeviceParts(model)) targets.set(part.assetCode, part);
    for (const key of state.upstreamLinks.keys()) {
      if (targets.has(key)) continue;
      const target = this.findModelByAssetCode(key);
      if (target) targets.set(key, target);
    }
    for (const target of targets.values()) this.dispatchLinkMessage(target, msg);
  }

  /** 持货事件下行通知：本机持有 task 货物（交付到达/起点自建/复用盖 task 后调用）。 */
  private notifyAvailable(model: ModelRuntimeEntry, task: string, direction: number): void {
    if (!task) return;
    this.trace(`${model.assetCode} 发available task=${task} dir=${direction} 出口=${this.resolveProbeNeighbor(model, -direction)?.assetCode ?? '-'}`);
    this.floodDownstream(model, {
      kind: 'available',
      task,
      originAssetCode: model.assetCode,
      recipientAssetCode: null,
      hops: 0,
      direction,
      visited: [model.assetCode],
    });
  }

  /** 货物离开本机（交付/销毁）的下行通知；recipientAssetCode=null 表示货物消失。 */
  private notifyTaken(model: ModelRuntimeEntry, task: string, recipientAssetCode: string | null, direction: number): void {
    if (!task) return;
    this.sendTakenWave(model, model.assetCode, task, recipientAssetCode, direction);
  }

  /** taken 泛洪：waveOrigin 为波起点（外部持货时为相邻 conveyor），originAssetCode 记实际持货方。 */
  private sendTakenWave(
    waveOrigin: ModelRuntimeEntry,
    holderAssetCode: string,
    task: string,
    recipientAssetCode: string | null,
    direction: number,
  ): void {
    if (!task) return;
    this.floodDownstream(waveOrigin, {
      kind: 'taken',
      task,
      originAssetCode: holderAssetCode,
      recipientAssetCode,
      hops: 0,
      direction,
      visited: [waveOrigin.assetCode],
    });
  }

  /** task 定向设备向左右两个端口传递订阅，路由锁定后由下一跳决定实际出口。 */
  private sendSubscribe(model: ModelRuntimeEntry, task: string, direction: number): void {
    if (!task) return;
    const directions = readConveyorCargoTravelConfig(model).directionSource === 'task' ? [1, -1] : [direction];
    for (const routeDirection of directions) {
      this.propagateUpstream(model, {
        kind: 'subscribe',
        task,
        originAssetCode: model.assetCode,
        recipientAssetCode: null,
        hops: 0,
        direction: routeDirection,
        visited: [model.assetCode],
      }, 0);
    }
  }

  /** 退订沿原端口及 task 定向双端口传播，确保两侧登记都能清除。 */
  private sendUnsubscribe(model: ModelRuntimeEntry, task: string, direction: number): void {
    if (!task) return;
    const directions = readConveyorCargoTravelConfig(model).directionSource === 'task' ? [1, -1] : [direction];
    for (const routeDirection of directions) {
      this.trace(`${model.assetCode} 退订 task=${task} dir=${routeDirection}`);
      this.propagateUpstream(model, {
        kind: 'unsubscribe',
        task,
        originAssetCode: model.assetCode,
        recipientAssetCode: null,
        hops: 0,
        direction: routeDirection,
        visited: [model.assetCode],
      }, 0);
    }
  }

  /** task 定向移栽按订阅路线到达目标端口后交付；内部主次设备到交叉点交接，不使用 movement_y 门控。 */
  private isCargoReadyForDelivery(
    model: ModelRuntimeEntry,
    cargo: GeneratedCargoRuntimeEntry,
    subscriber: ModelRuntimeEntry,
  ): boolean {
    const config = readConveyorCargoTravelConfig(model);
    const internalDelivery = this.resolveInternalDeviceParts(model).some((part) => part === subscriber);
    if (internalDelivery) {
      const offset = this.resolveInternalHandoffOffset(model, subscriber);
      return offset === null
        || Math.abs(model.conveyorTelemetry.cargoTravelOffset - offset) <= CONVEYOR_TRAVEL_ENDPOINT_EPSILON;
    }
    if (config.directionSource !== 'task') return true;
    if (!cargo.task) return false;
    const route = this.resolveTaskRoute(model, cargo.task);
    if (!route) return false;
    const state = model.conveyorTelemetry;
    const plan = this.resolveConveyorTravelPlan(model);
    const halfRange = this.resolveTravelHalfRangeMeters(cargo, plan);
    const exitSign = route.direction * plan.forwardSign;
    const perpendicularOffset = exitSign > 0
      ? plan.perpendicularEndOffsets?.positive
      : plan.perpendicularEndOffsets?.negative;
    const exitOffset = perpendicularOffset ?? exitSign * halfRange;
    return Math.abs(state.cargoTravelOffset - exitOffset) <= CONVEYOR_TRAVEL_ENDPOINT_EPSILON;
  }

  /** 持货交付检查：本机持有货物且 downstreamLinks 中有该 task 的订阅者 → 开启交付接力。 */
  private tryDeliverHeldCargo(model: ModelRuntimeEntry): void {
    const state = model.conveyorTelemetry;
    if (state.cargoCode === null) return;
    const cargo = this.state.conveyorCargoMeshes.get(this.getConveyorCargoKey(model.assetCode, state.cargoCode));
    if (!cargo || !cargo.task || state.platformPlacedCargo || state.initialSensorHold) return;
    const target = this.findDeliveryTarget(model, cargo);
    const ready = target ? this.isCargoReadyForDelivery(model, cargo, target.subscriber) : false;
    if (!target || !ready) return;
    const detached = this.context.detachClaimedCargoByReference(cargo);
    if (!detached) return;
    if (state.pendingTask === cargo.task) state.pendingTask = null;
    this.runCargoDeliveryRelay(model, model.assetCode, detached, model, target);
  }

  /**
   * 在本机 downstreamLinks 中找该货物的最先登记订阅者（Map 插入序）；
   * 顺带自愈合：订阅者已不想要该 task → 摘除登记看下一个；暂时有货则保留登记等待。
   */
  private findDeliveryTarget(
    model: ModelRuntimeEntry,
    cargo: GeneratedCargoRuntimeEntry,
  ): { subscriber: ModelRuntimeEntry; link: ConveyorDownstreamLink } | null {
    const state = model.conveyorTelemetry;
    for (const [subscriberCode, link] of state.downstreamLinks) {
      if (link.task !== cargo.task) continue;
      const subscriber = this.findModelByAssetCode(subscriberCode);
      const subscriberState = subscriber?.conveyorTelemetry ?? null;
      if (!subscriber || !subscriberState
        || (subscriberState.pendingTask !== link.task && subscriberState.waitingTask !== link.task)) {
        state.downstreamLinks.delete(subscriberCode);
        continue;
      }
      if (subscriberState.cargoCode !== null) return null;
      return { subscriber, link };
    }
    return null;
  }

  /**
   * 交付接力主循环（越级直达的级联）：首跳货物已由调用方摘除，逐跳落地换绑直到无下游订阅者。
   * 接力期间抑制每跳 available/taken 下行波——中间跳信息对下游零行动价值（订阅早已在链），
   * K 跳接力从 3K 个全链波降为 2 个：终点处由原始持货方发一次 taken（含最终接收方）、
   * 最终持有方发一次 available。每跳退订保留（上行传递 O(路径)，清除该跳的订阅登记）。
   */
  private runCargoDeliveryRelay(
    waveOrigin: ModelRuntimeEntry,
    originHolderAssetCode: string,
    firstCargo: GeneratedCargoRuntimeEntry,
    firstHolder: ModelRuntimeEntry | null,
    firstTarget: { subscriber: ModelRuntimeEntry; link: ConveyorDownstreamLink },
  ): void {
    let cargo = firstCargo;
    let cargoDetached = true;
    let holder = firstHolder;
    let target = firstTarget;
    // 保留原初始字段读取的getter/异常时机；循环使用各跳最新值。
    void firstTarget.link.task;
    void firstTarget.link.direction;
    while (true) {
      if (!cargoDetached) {
        const detached = this.context.detachClaimedCargoByReference(cargo);
        if (!detached) return;
        cargo = detached;
      }
      holder?.conveyorTelemetry?.downstreamLinks.delete(target.subscriber.assetCode);
      const task = target.link.task;
      const direction = target.link.direction;
      this.settleCargoTransfer(cargo, target.subscriber, task, target.link.hops, direction, false, holder);
      const nextTarget = this.findDeliveryTarget(target.subscriber, cargo);
      const next = nextTarget && this.isCargoReadyForDelivery(target.subscriber, cargo, nextTarget.subscriber)
        ? nextTarget
        : null;
      if (!next) {
        // 接力终点：唯一一次 taken + available
        this.trace(`接力终点 task=${task} 持货方=${originHolderAssetCode} -> ${target.subscriber.assetCode}`);
        this.sendTakenWave(waveOrigin, originHolderAssetCode, task, target.subscriber.assetCode, direction);
        this.notifyAvailable(target.subscriber, task, direction);
        return;
      }
      holder = target.subscriber;
      target = next;
      cargoDetached = false;
    }
  }

  /**
   * 交付落地（接力每一跳）：换绑订阅者、交接插值（hops 加速）、刷出端+自驱、清等待；
   * 收货即退订（沿订阅路径清除登记）。不发 available/taken 下行波，由接力驱动者在终点统一发。
   * preserveAxialPosition=true（滞后承接：货物已随交接插值离车）时按货物当前位置在行走轴上的投影落地，
   * handoff 从当前位姿平滑对齐轨迹后向终点走行，不强制回到进入端。
   */
  private settleCargoTransfer(
    cargo: GeneratedCargoRuntimeEntry,
    subscriber: ModelRuntimeEntry,
    task: string,
    hops: number,
    direction: number,
    preserveAxialPosition = false,
    upstream: ModelRuntimeEntry | null = null,
  ): void {
    const subscriberState = subscriber.conveyorTelemetry;
    this.trace(`交付 task=${task} from=${cargo.assetCode || '-'}${upstream ? `/${upstream.assetCode}` : ''} -> ${subscriber.assetCode} hops=${hops} preserve=${preserveAxialPosition}`);
    cargo.assetCode = subscriber.assetCode;
    cargo.task = task;

    const plan = this.resolveConveyorTravelPlan(subscriber);
    subscriberState.cargoCode = CONVEYOR_CARGO_IDENTITY;
    subscriberState.taskRoute = null;
    subscriberState.initialSensorHold = false;
    subscriberState.initialSyncDone = true;
    // 交接货箱已在上游渲染完毕，模板长度实测可用，直接按实测端点计算行程。
    const cargoAxialLength = this.resolveCargoAxialLengthMeters(cargo, plan.travelContext);
    const travelHalfRange = resolveConveyorCargoTravelHalfRange(
      plan.travelContext.spanMeters ?? 0,
      cargoAxialLength,
    );
    // 直角相邻：起点落在两条中心轨迹的交叉点，先沿上游轴到拐角，再沿下游轴走行；
    // 拐角可落在下游几何端面外一个货箱长度内（现场直角接驳由第三方/过渡段填充），
    // 记录进入偏移供走行钳制放宽。非直角/交叉点远离设备时回退到进入端。
    let perpendicularOffset: number | null = null;
    if (!preserveAxialPosition && upstream && upstream !== subscriber && isConveyorRuntimeModel(upstream)) {
      const upstreamPlan = this.resolveConveyorTravelPlan(upstream);
      // 拐角允许超出正常停靠点：下游端面之外的过渡段 + 一个货箱长度。
      const downstreamHalfSpan = (plan.travelContext.spanMeters ?? 0) / 2;
      const downstreamOverhang = Math.max(0, downstreamHalfSpan - travelHalfRange) + cargoAxialLength;
      perpendicularOffset = resolvePerpendicularHandoffOffset(
        {
          center: upstreamPlan.travelContext.center,
          axis: upstreamPlan.travelContext.travelAxis,
          halfSpanMeters: upstreamPlan.travelContext.spanMeters === null
            ? null
            : upstreamPlan.travelContext.spanMeters / 2,
        },
        { center: plan.travelContext.center, axis: plan.travelContext.travelAxis, halfSpanMeters: null },
        travelHalfRange,
        downstreamOverhang,
      );
    }
    subscriberState.handoffEntryOffset = perpendicularOffset;
    // 直角交接：下游先等插值把货物送到拐角，再沿本机轴驱动（否则目标点随走行前移会被拉成斜线）。
    subscriberState.entryHandoffPending = perpendicularOffset !== null;
    subscriberState.cargoTravelOffset = preserveAxialPosition
      ? clampNumber(
          Vector3.Dot(cargo.root.position.subtract(plan.travelContext.center), plan.travelContext.travelAxis),
          -travelHalfRange,
          travelHalfRange,
        )
      : perpendicularOffset ?? -direction * plan.forwardSign * travelHalfRange;
    // 交接插值时长固定 1s/hops：距离/速度折算在短距离交付时可短到 0.1s，逐台传递会表现为瞬跳；
    // 固定时长更贴合 task 边沿驱动的链路节奏。cargoTravelSpeed 仍影响机内走行，设备间过渡保持该时长。
    cargo.handoff = createCargoHandoffState(cargo, CARGO_HANDOFF_SECONDS / Math.max(hops, 1));
    subscriberState.pendingTask = null;
    subscriberState.waitingTask = null;
    // 承接即走行：登记自驱方向，快照断流或 movement=0 期间由帧调度继续驱动，movement 非 0 的新消息才接管字段驱动。
    subscriberState.selfDriveDirection = direction;
    // 新货到达重置驱动履历：首帧走行（字段或自驱）后才允许字段静默续行。
    subscriberState.cargoDriveEngaged = false;
    // 上游来货恒以站台为终点：记录交付流向，走行钳制按流向收敛到站台支撑位（无站台则不钳）。
    subscriberState.platformInboundCargo = this.resolvePlatformLocator(subscriber) !== null;
    subscriberState.platformInboundDirection = direction;
    subscriberState.platformPlacedCargo = false;
    subscriberState.platformOutboundTaskPending = false;
    this.state.conveyorCargoMeshes.set(this.getConveyorCargoKey(subscriber.assetCode, CONVEYOR_CARGO_IDENTITY), cargo);

    this.sendUnsubscribe(subscriber, task, direction);
  }

  /** 本机 downstreamLinks 中是否有该 task 的订阅者（新 task 边沿时决定旧货先交付还是走复用/销毁规则）。 */
  private hasDownstreamSubscriberForTask(state: ConveyorModelTelemetryState, task: string): boolean {
    if (!task) return false;
    for (const link of state.downstreamLinks.values()) {
      if (link.task === task) return true;
    }
    return false;
  }

  /** 本机 upstreamLinks 中是否有该 task 的在持货物记录。 */
  private hasUpstreamLinkForTask(state: ConveyorModelTelemetryState, task: string): boolean {
    if (!task) return false;
    for (const link of state.upstreamLinks.values()) {
      if (link.task === task) return true;
    }
    return false;
  }

  /**
   * 直接探测上游邻居是否持有该 task 的货物（覆盖 stacker/RGV 等无链路能力邻居与通知缺口）。
   * lift 不参与 task 仲裁（放货无视 task 匹配、task_num_fin_* 仅标注），其持同 task 在途货不触发规则三：
   * lift 是推送制且只推给空闲机，本机在机货多半正是 lift 刚推送的上一托实物，销毁会丢真实货箱——应走滞留箱复用盖戳。
   */
  private probeUpstreamHoldsTask(model: ModelRuntimeEntry, direction: number, task: string): boolean {
    if (!task) return false;
    const neighbor = this.resolveProbeNeighbor(model, direction);
    if (neighbor === null || isLiftRuntimeModel(neighbor)) return false;
    return this.findHeldCargoByTask(neighbor.assetCode, task) !== null;
  }

  /**
   * 相邻上游同 task 在途货吸附（货到才报 task 的物理跟随）：直接上游 conveyor 持有该 task 在途货时，
   * 转移货物身份并把落点定在本机进入端，以短交接插值从货物当前位姿滑入——不瞬移（PLC 边沿比孪生
   * 实际走行更快时，硬跳会表现为"走一下、跳一下"）；插值中被下一台再次吸附时从当前插值位姿接续，
   * 形成连续滑行。并以原持货方为波源发 taken 清理更下游的悬空等待，同时以本机为持货方发 available：
   * 下游探测点够不到本机（单向探测，如 1006→1007）时只能靠 available 注册上位链路，否则货会停在本机
   * 不再向下交付。
   * 仅 conveyor 持货参与：stacker/RGV/shuttle 在途货由其自身放货流程交付，
   * lift 推送制不参与 task 仲裁（探测排除，同规则三）。返回 true 表示已吸附接管。
   */
  private tryAdoptUpstreamInTransitCargo(model: ModelRuntimeEntry, direction: number, task: string): boolean {
    if (!task) return false;
    const neighbor = this.resolveProbeNeighbor(model, direction);
    if (neighbor === null || isLiftRuntimeModel(neighbor)) return false;
    // 首载物化货在线体未走行前保持滞留，下游吸附也不得提前摘走。
    if (neighbor.conveyorTelemetry?.initialSensorHold) return false;
    // 直角相邻不吸附：货物物理上停在两条中心线的交叉拐角而非本机进入端，
    // 交回 subscribe 路径由 settleCargoTransfer 的 perpendicularOffset 拐角交付处理。
    const selfPlan = this.resolveConveyorTravelPlan(model);
    const neighborPlan = this.resolveConveyorTravelPlan(neighbor);
    if (Math.abs(Vector3.Dot(selfPlan.travelContext.travelAxis, neighborPlan.travelContext.travelAxis)) < 0.999) {
      return false;
    }
    const neighborCargoCode = neighbor.conveyorTelemetry?.cargoCode ?? null;
    if (neighborCargoCode === null) return false;
    const cargoKey = this.getConveyorCargoKey(neighbor.assetCode, neighborCargoCode);
    const cargo = this.state.conveyorCargoMeshes.get(cargoKey) ?? null;
    if (!cargo || cargo.task !== task) return false;
    this.trace(`${model.assetCode} 吸附上游 ${neighbor.assetCode} task=${task}`);
    const detached = this.detachClaimedCargoByKey(cargoKey);
    if (!detached) return false;
    this.notifyTaken(neighbor, task, model.assetCode, direction);
    this.settleCargoTransfer(detached, model, task, 1, direction, false, neighbor);
    this.notifyAvailable(model, task, direction);
    return true;
  }

  /** stacker/RGV/shuttle/lift（无链路能力、可能被静态探测缓存漏掉的行车中设备）是否正持有该 task 的货物在途。 */
  private hasExternalHolderForTask(task: string): boolean {
    if (!task) return false;
    for (const cargo of this.state.stackerCargoMeshes.values()) {
      if (cargo.task === task) return true;
    }
    for (const cargo of this.state.rgvCargoMeshes.values()) {
      if (cargo.task === task) return true;
    }
    for (const cargo of this.state.shuttleCargoMeshes.values()) {
      if (cargo.task === task) return true;
    }
    for (const cargo of this.state.liftCargoMeshes.values()) {
      if (cargo.task === task) return true;
    }
    return false;
  }

  /** 五张货物表（stacker/conveyor/rgv/shuttle/lift）中查找指定设备持有的指定 task 货物。 */
  private findHeldCargoByTask(holderAssetCode: string, task: string): GeneratedCargoRuntimeEntry | null {
    if (!task) return null;
    const tables = [this.state.stackerCargoMeshes, this.state.conveyorCargoMeshes, this.state.rgvCargoMeshes, this.state.shuttleCargoMeshes, this.state.liftCargoMeshes];
    for (const table of tables) {
      for (const cargo of table.values()) {
        if (cargo.assetCode === holderAssetCode && cargo.task === task) return cargo;
      }
    }
    return null;
  }

  /** 判断货物当前是否由 RGV 持有（决定外部拉取是否需要 RGV 就绪门控）。 */
  private isRgvHeldCargo(cargo: GeneratedCargoRuntimeEntry): boolean {
    for (const entry of this.state.rgvCargoMeshes.values()) {
      if (entry === cargo) return true;
    }
    return false;
  }

  /** 判断货物当前是否由 lift 持有（决定外部拉取是否需要 lift 就绪门控）。 */
  private isLiftHeldCargo(cargo: GeneratedCargoRuntimeEntry): boolean {
    for (const entry of this.state.liftCargoMeshes.values()) {
      if (entry === cargo) return true;
    }
    return false;
  }

  /** task 定向设备优先使用路由方向；其它设备沿用最近非 0 运行方向。 */
  private resolveFlowDirection(model: ModelRuntimeEntry, fallback = 1): number {
    const taskDirection = this.resolveActiveTaskRouteDirection(model);
    if (taskDirection !== null) return taskDirection;
    const direction = model.conveyorTelemetry?.lastMovementDirection ?? 0;
    return direction !== 0 ? direction : fallback;
  }

  /** 本机的内置站台货格（模型脚本声明 enablePlatform 并生成绑定时存在）；阵列代理等无实体快照时返回 null。 */
  private resolvePlatformLocator(model: ModelRuntimeEntry): LocatorRuntimeEntry | null {
    const entityId = model.entitySnapshot?.id;
    return entityId ? this.host.findBuiltInSlotLocatorForHostModel(entityId) : null;
  }

  /** 站台支撑位（1×1 货格 boxIndex=0）在行走轴上相对行程中心的投影偏移；站台在预览隐藏态也可解析。 */
  private resolvePlatformTravelOffset(
    travelContext: { center: Vector3; travelAxis: Vector3 },
    platform: LocatorRuntimeEntry,
  ): number | null {
    const supportWorld = resolveLocatorCellSupportWorldPosition(platform, 0);
    if (!supportWorld) return null;
    return Vector3.Dot(supportWorld.subtract(travelContext.center), travelContext.travelAxis);
  }

  /** 按资产编号查找模型：帧内懒构建索引一次，链路消息逐链路查找不再全量扫描。 */
  private findModelByAssetCode(assetCode: string): ModelRuntimeEntry | null {
    if (!this.modelIndex) {
      this.modelIndex = new Map();
      for (const { model } of this.host.collectModels()) {
        if (!this.modelIndex.has(model.assetCode)) this.modelIndex.set(model.assetCode, model);
      }
    }
    return this.modelIndex.get(assetCode) ?? null;
  }

  /** 同一物理模型的主设备与逻辑子设备显式互连，不使用重叠包围盒推断内部拓扑。 */
  private resolveInternalDeviceParts(model: ModelRuntimeEntry): ModelRuntimeEntry[] {
    const part = model.entitySnapshot?.components?.devicePartBinding;
    if (part) return model.telemetryProxySource ? [model.telemetryProxySource] : [];
    const hostEntityId = model.entitySnapshot?.id;
    if (!hostEntityId) return [];
    const result: ModelRuntimeEntry[] = [];
    for (const { model: candidate } of this.host.collectModels()) {
      const binding = candidate.entitySnapshot?.components?.devicePartBinding;
      if (candidate.telemetryProxySource === model && binding?.hostEntityId === hostEntityId && candidate.assetCode) {
        result.push(candidate);
      }
    }
    return result;
  }

  private resolveInternalHandoffOffset(model: ModelRuntimeEntry, part: ModelRuntimeEntry): number | null {
    const plan = this.resolveConveyorTravelPlan(model);
    const cached = plan.internalHandoffOffsets?.[part.assetCode];
    if (cached !== undefined) return cached;
    const self = plan.travelContext;
    const other = this.resolveConveyorCargoTravelContext(part);
    const offset = resolvePerpendicularHandoffOffset(
      {
        center: other.center,
        axis: other.travelAxis,
        halfSpanMeters: other.spanMeters === null ? null : other.spanMeters / 2,
      },
      { center: self.center, axis: self.travelAxis, halfSpanMeters: null },
      (self.spanMeters ?? 0) / 2,
    );
    (plan.internalHandoffOffsets ??= {})[part.assetCode] = offset;
    return offset;
  }

  /** 按当前逻辑设备的根节点轴缓存正、负两个探测端口。 */
  private resolveProbeNeighbor(model: ModelRuntimeEntry, direction: number): ModelRuntimeEntry | null {
    const state = model.conveyorTelemetry;
    if (!state.probeNeighbors) {
      state.probeNeighbors = {
        forward: this.findProbeNeighborAssetCode(model, 1),
        reverse: this.findProbeNeighborAssetCode(model, -1),
      };
    }
    const assetCode = direction < 0 ? state.probeNeighbors.reverse : state.probeNeighbors.forward;
    return assetCode ? this.findModelByAssetCode(assetCode) : null;
  }

  /** 探测点使用行程节点几何，运动轴始终取自整个模型根节点，不继承子节点轴向。 */
  private resolveProbePoint(model: ModelRuntimeEntry, direction: number): Vector3 {
    const plan = this.resolveConveyorTravelPlan(model);
    const cargoAxialLength = CONVEYOR_CARGO_SIZE[plan.travelContext.travelAxisName];
    const travelHalfRange = resolveConveyorCargoTravelHalfRange(plan.travelContext.spanMeters ?? 0, cargoAxialLength);
    return this.getConveyorCargoPosition(
      model,
      plan.travelContext,
      -direction * plan.forwardSign * (travelHalfRange + cargoAxialLength),
    );
  }

  /** 探测点落在哪个专用设备（conveyor/stacker/rgv/lift）的世界包围盒内；多个命中取盒中心最近者。 */
  private findProbeNeighborAssetCode(model: ModelRuntimeEntry, direction: number): string | null {
    const probePoint = this.resolveProbePoint(model, direction);
    const axis = readConveyorCargoTravelConfig(model).axis;
    const epsilon = 0.05;
    let nearestAssetCode: string | null = null;
    let nearestDistance = Infinity;
    for (const { model: candidate } of this.host.collectModels()) {
      if (candidate === model || candidate.assetCode === model.assetCode) continue;
      const partHost = model.entitySnapshot?.components?.devicePartBinding ? model.telemetryProxySource : null;
      const candidatePartHost = candidate.entitySnapshot?.components?.devicePartBinding ? candidate.telemetryProxySource : null;
      if (partHost && (candidate === partHost || candidatePartHost === partHost)) continue;
      if (candidatePartHost && candidatePartHost === model) continue;
      if (!this.isLinkTopologyCandidate(candidate) || !this.isLinkTopologyReady(candidate)) continue;
      const compositeHost = !candidate.entitySnapshot?.components?.devicePartBinding
        && (candidate.externalScriptRuntime?.getDataDrivenConfigs() ?? []).some(declaration => {
          const subDevices = declaration && typeof declaration === 'object'
            ? (declaration as { subDevices?: unknown }).subDevices : null;
          return Array.isArray(subDevices) && subDevices.length > 0;
        });
      if (compositeHost && axis !== readConveyorCargoTravelConfig(candidate).axis) continue;
      const bounds = this.host.getModelWorldBounds(candidate);
      if (!bounds) continue;
      const { minimum, maximum } = bounds;
      if (probePoint.x < minimum.x - epsilon || probePoint.x > maximum.x + epsilon
        || probePoint.y < minimum.y - epsilon || probePoint.y > maximum.y + epsilon
        || probePoint.z < minimum.z - epsilon || probePoint.z > maximum.z + epsilon) continue;
      const distance = Vector3.DistanceSquared(probePoint, minimum.add(maximum).scale(0.5));
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestAssetCode = candidate.assetCode;
      }
    }
    return nearestAssetCode;
  }

  /** task 模式刷出：探测点无上游的起点设备自建货箱。 */
  private createConveyorCargoForTask(
    model: ModelRuntimeEntry,
    snapshot: DeviceTelemetrySnapshot,
    cargoCode: string,
  ): void {
    const cargo = this.getOrCreateConveyorCargo(model.assetCode, cargoCode);
    cargo.task = model.conveyorTelemetry.currentTask ?? '';
    cargo.containerCode = readStringField(snapshot.fields, 'containerCode')?.trim() ?? '';
  }

  /** 按 cargo.travel.fields 读取输送线方向，支持模型脚本自定义 actionMap。 */
  private readConveyorMotionDirection(snapshot: DeviceTelemetrySnapshot, config: ConveyorCargoTravelConfig): number {
    return readConveyorMotionSignal(snapshot.fields, config).direction;
  }

  /** 查找 cargo.travel 声明的行程节点，优先精确名称，失败后按 fallbackPattern 兜底。 */
  private findConveyorCargoSpanNodes(model: ModelRuntimeEntry, config: ConveyorCargoTravelConfig): TransformNode[] {
    const configuredNodes = config.nodes.length > 0
      ? this.findConfiguredConveyorMotionNodes(model, config.nodes)
      : [];
    if (configuredNodes.length > 0) return filterTopLevelMotionNodes(configuredNodes);

    const fallbackPattern = this.createConveyorFallbackPattern(config.fallbackPattern);
    return fallbackPattern ? filterTopLevelMotionNodes(findModelNodes(model, this.scene, fallbackPattern)) : [];
  }

  /**
   * 按 motion.nodes 收集原始节点及其参数化运行时克隆。
   * 参数脚本通过 metadata.motionSourceNodeName 声明克隆继承哪个源节点的遥测动作，
   * 同时兼容旧脚本已经写入的 metadata.sourceNodeName。
   */
  private findConfiguredConveyorMotionNodes(model: ModelRuntimeEntry, names: string[]): TransformNode[] {
    const nameSet = new Set(names);
    return getModelTransformNodes(model, this.scene).filter((node) => {
      if (nameSet.has(String(node.name ?? ''))) return true;
      const sourceNodeName = this.readParametricMotionSourceNodeName(node);
      return sourceNodeName !== null && nameSet.has(sourceNodeName);
    });
  }

  /** 读取参数化克隆继承的源运动节点名，普通场景节点不会进入该兼容链路。 */
  private readParametricMotionSourceNodeName(node: TransformNode): string | null {
    if (!isPlainRecord(node.metadata) || node.metadata.generatedByParametricRuntime !== true) return null;
    const sourceNodeName = typeof node.metadata.motionSourceNodeName === 'string'
      ? node.metadata.motionSourceNodeName
      : typeof node.metadata.sourceNodeName === 'string'
        ? node.metadata.sourceNodeName
        : '';
    const normalizedName = sourceNodeName.trim();
    return normalizedName || null;
  }

  /** 创建模型脚本显式声明的兜底正则；未声明或非法时跳过，避免猜中静态结构。 */
  private createConveyorFallbackPattern(patternText: string | null): RegExp | null {
    if (!patternText) return null;
    try {
      return new RegExp(patternText, 'i');
    } catch {
      return null;
    }
  }

  /** 创建或复用输送线运行时货物；可视模板不写入场景文档。 */
  getOrCreateConveyorCargo(assetCode: string, containerCode: string): ConveyorCargoRuntimeEntry {
    const key = this.getConveyorCargoKey(assetCode, containerCode);
    const existing = this.state.conveyorCargoMeshes.get(key);
    if (existing) return existing;

    const root = new TransformNode(
      `conveyor_cargo_root_${sanitizeBabylonName(assetCode)}_${sanitizeBabylonName(containerCode)}`,
      this.scene,
    );
    const entry: ConveyorCargoRuntimeEntry = {
      assetCode,
      containerCode,
      task: '',
      root,
      outputOwner: null,
      fallback: null,
      generatorEntityId: null,
      handoff: null,
      axialLengthCache: null,
      lockedWorldRotation: null,
    };
    this.state.conveyorCargoMeshes.set(key, entry);
    return entry;
  }

  /** 删除指定输送线实例生成的运行时货物，不影响其他设备。 */
  disposeConveyorCargoForAssetCode(assetCode: string): void {
    for (const [key, cargo] of this.state.conveyorCargoMeshes.entries()) {
      if (cargo.assetCode !== assetCode) continue;
      this.disposeConveyorCargo(cargo);
      this.state.conveyorCargoMeshes.delete(key);
    }
  }

  /** 其他设备凭同一 task 接管本货物：清理引用该货物的模型遥测引用后从表中取出（不销毁），实例交给接管方保持视觉连续。 */
  detachClaimedCargoByKey(key: string): ConveyorCargoRuntimeEntry | null {
    const cargo = this.state.conveyorCargoMeshes.get(key);
    if (!cargo) return null;
    for (const { model } of this.host.collectModels()) {
      if (model.assetCode !== cargo.assetCode) continue;
      const cargoCode = model.conveyorTelemetry.cargoCode;
      if (cargoCode !== null && this.getConveyorCargoKey(model.assetCode, cargoCode) === key) {
        model.conveyorTelemetry.cargoCode = null;
        model.conveyorTelemetry.handoffEntryOffset = null;
        model.conveyorTelemetry.entryHandoffPending = false;
        model.conveyorTelemetry.platformInboundCargo = false;
        model.conveyorTelemetry.platformPlacedCargo = false;
        model.conveyorTelemetry.platformOutboundTaskPending = false;
        model.conveyorTelemetry.initialSensorHold = false;
        model.conveyorTelemetry.initialSyncDone = true;
      }
    }
    this.state.conveyorCargoMeshes.delete(key);
    return cargo;
  }

  /** stacker 从本机站台取货：无视 task 取出本机当前持货（不销毁），并向下游发 taken 波；无货返回 null。 */
  adoptPlatformCargoForStacker(model: ModelRuntimeEntry, stackerAssetCode: string): ConveyorCargoRuntimeEntry | null {
    const state = model.conveyorTelemetry;
    if (state.cargoCode === null) return null;
    const cargo = this.detachClaimedCargoByKey(this.getConveyorCargoKey(model.assetCode, state.cargoCode));
    if (!cargo) return null;
    this.notifyTaken(model, cargo.task, stackerAssetCode, this.resolveFlowDirection(model));
    return cargo;
  }

  /** RGV 列接驳对齐用：本机载货面中心（cargo.travel.nodes 包围盒中心，未配置回退整机包围盒/根点）。 */
  resolveCargoDeckCenterWorld(model: ModelRuntimeEntry): Vector3 {
    return this.resolveConveyorCargoTravelContext(model).center;
  }

  /** lift 层对齐/交接落点用：本机货物支撑点世界坐标（载货面中心 + 竖直轴×支撑面抬升量，与本机货物落点同一口径）。 */
  resolveCargoDeckSurfacePointWorld(model: ModelRuntimeEntry): Vector3 {
    const context = this.resolveConveyorCargoTravelContext(model);
    return context.center.add(context.upAxis.scale(context.surfaceLiftMeters));
  }

  /** 站台放货预检：本机空闲且站台偏移可解析才允许交接；纯读无副作用，供调用方在拆除原持货引用前判定。 */
  canAcceptPlatformPlacedCargo(model: ModelRuntimeEntry, platform: LocatorRuntimeEntry): boolean {
    const state = model.conveyorTelemetry;
    if (state.cargoCode !== null) return false;
    const plan = this.resolveConveyorTravelPlan(model);
    return this.resolvePlatformTravelOffset(plan.travelContext, platform) !== null;
  }

  /**
   * stacker 向本机站台放货完成：货物落座站台成为本机滞留货物（不销毁、不自动驶离），由本机继续维护；
   * 本机正等待的 task 由匿名货或 task 一致的货物立即兑现。线首站台已先收到下一出库 task、当前报文仍持有
   * 该 task 且放入货物属于上一 task 时，也由该等待 task 兑现；其它异 task 货物保留身份，避免启动晚的
   * 残留等待劫走新货。未兑现时退订清除等待且不预写 currentTask/lastTask，本机后续上报形成新 task 边沿。
   * 本机已有货或站台偏移不可解析时返回 false（调用方走原销毁路径）。
   */
  acceptPlatformPlacedCargo(
    model: ModelRuntimeEntry,
    platform: LocatorRuntimeEntry,
    cargo: GeneratedCargoRuntimeEntry,
  ): boolean {
    const state = model.conveyorTelemetry;
    if (state.cargoCode !== null) return false;
    const plan = this.resolveConveyorTravelPlan(model);
    const platformOffset = this.resolvePlatformTravelOffset(plan.travelContext, platform);
    if (platformOffset === null) return false;

    cargo.assetCode = model.assetCode;
    cargo.handoff = createCargoHandoffState(cargo);
    this.state.conveyorCargoMeshes.set(this.getConveyorCargoKey(model.assetCode, CONVEYOR_CARGO_IDENTITY), cargo);
    state.cargoCode = CONVEYOR_CARGO_IDENTITY;
    state.cargoTravelOffset = platformOffset;
    state.handoffEntryOffset = null;
    state.entryHandoffPending = false;
    state.platformInboundCargo = false;
    state.initialSensorHold = false;
    state.initialSyncDone = true;
    // 线首站台货须先完成本机走行，不能被已登记的下游订阅从站台直接接走。
    // 入口侧的 stacker/RGV 是本次外部放货设备，不属于输送线上游，不得因此取消线首站台门控。
    const upstreamNeighbor = this.resolveProbeNeighbor(model, this.resolveFlowDirection(model));
    const hasConveyorUpstream = upstreamNeighbor !== null && isConveyorRuntimeModel(upstreamNeighbor);
    state.platformPlacedCargo = !hasConveyorUpstream && state.upstreamLinks.size === 0;
    state.platformOutboundTaskPending = state.platformPlacedCargo;
    // 站台落座为滞留停泊：未驱动前不允许字段静默续行，等待 task 复用才驶离。
    state.cargoDriveEngaged = false;
    if (state.waitingTask !== null) {
      const claimedByWaitingTask = !cargo.task || cargo.task === state.waitingTask || (
        state.platformOutboundTaskPending
        && cargo.task === state.pendingPreviousTask
        && state.snapshotTask === state.waitingTask
      );
      if (claimedByWaitingTask) {
        cargo.task = state.waitingTask;
        state.platformOutboundTaskPending = false;
      }
      this.sendUnsubscribe(model, state.waitingTask, this.resolveFlowDirection(model));
      state.waitingTask = null;
      if (!claimedByWaitingTask) {
        state.pendingTask = null;
        this.notifyAvailable(model, cargo.task, this.resolveFlowDirection(model));
        return true;
      }
    }
    state.pendingTask = null;
    if (cargo.task) {
      state.currentTask = cargo.task;
      state.lastTask = cargo.task;
    }
    this.notifyAvailable(model, cargo.task, this.resolveFlowDirection(model));
    return true;
  }

  /** RGV 列放货预检：本机空闲且正在等待该 task（pendingTask/waitingTask 匹配）才允许接收；纯读无副作用。requireTaskMatch=false（lift 送料层放货：lift task 号与输送线协议无关）时仅要求本机当前无货——等待中的 task 不挡交付，交付瞬间由 accept 改标接收方 task。 */
  canAcceptRgvColumnPlacedCargo(model: ModelRuntimeEntry, task: string, requireTaskMatch = true): boolean {
    const state = model.conveyorTelemetry;
    if (state.cargoCode !== null) return false;
    if (!requireTaskMatch) return true;
    if (!task) return false;
    return state.pendingTask === task || state.waitingTask === task;
  }

  /**
   * RGV 列放货交付（订阅仲裁）：货物落地本机并自驱，等价的 taken/available 波接入链路广播，
   * 本机下游若已有订阅者则继续接力。预检由 canAcceptRgvColumnPlacedCargo 承担（调用方先预检再拆原引用）。
   * preserveAxialPosition=true（承接方消息滞后、交接插值已推进）时按货物当前轴向位置落地，不回进入端。
   * requireTaskMatch=false 供 lift 送料层使用：接收方等待的 task 仅在以下情形兑现——货物带了同 task；
   * 或货物匿名且接收方**当前报文仍在上报该等待 task**（PLC 仍持有，推来的正是它）。货物自带异 task、
   * 或货物匿名但 PLC 已不再上报该等待 task（启动晚残留的旧等待）时保留货物身份、退订清除残留等待，
   * 防止新货被旧 task 订阅链改号后越级拽走（同站台放入异 task 货物规则）。清等待后不预写
   * currentTask/lastTask，本机上报该 task 时形成新 task 边沿走滞留箱复用驶离；未挂单时保留货物自身 task
   * （提升机 task_num_fin_* 标注），否则匿名货无法沿 task 链路继续交付。
   */
  acceptRgvColumnPlacedCargo(model: ModelRuntimeEntry, cargo: GeneratedCargoRuntimeEntry, task: string, preserveAxialPosition = false, requireTaskMatch = true): boolean {
    if (!this.canAcceptRgvColumnPlacedCargo(model, task, requireTaskMatch)) return false;
    const holderAssetCode = cargo.assetCode;
    const direction = this.resolveFlowDirection(model);
    const state = model.conveyorTelemetry;
    const waitedTask = state.pendingTask ?? state.waitingTask;
    const cargoTask = cargo.task ?? '';
    const adoptsWaitedTask = requireTaskMatch || (waitedTask !== null
      && (cargoTask ? cargoTask === waitedTask : state.snapshotTask === waitedTask));
    if (!requireTaskMatch && !adoptsWaitedTask && waitedTask !== null) {
      this.sendUnsubscribe(model, waitedTask, direction);
      state.pendingTask = null;
      state.waitingTask = null;
    }
    const effectiveTask = requireTaskMatch
      ? task
      : adoptsWaitedTask ? waitedTask ?? cargoTask : cargoTask;
    this.trace(`推送落机 -> ${model.assetCode} 货task=${cargoTask || '-'} 等待=${waitedTask ?? '-'} 当前task=${state.snapshotTask || '-'} 生效=${effectiveTask || '-'} requireMatch=${requireTaskMatch} 方向=${direction}`);
    this.settleCargoTransfer(cargo, model, effectiveTask, 1, direction, preserveAxialPosition);
    // 以接收方为波起点、原持货方记 RGV：沿下行链清除 upstreamLinks 中 holder=RGV 的残留登记
    this.sendTakenWave(model, holderAssetCode, effectiveTask, model.assetCode, direction);
    this.notifyAvailable(model, effectiveTask, direction);
    this.tryDeliverHeldCargo(model);
    return true;
  }

  /** 释放单个输送线运行时货物的模板、回退 Box 和支撑点根节点。 */
  disposeConveyorCargo(cargo: ConveyorCargoRuntimeEntry): void {
    this.host.disposeGeneratedCargo(cargo);
  }

  /** 生成输送线运行时货物的无歧义唯一键，允许设备编号和条码包含任意分隔符。 */
  getConveyorCargoKey(assetCode: string, containerCode: string): string {
    return JSON.stringify([assetCode, containerCode]);
  }

  /**
   * 行程规划（带缓存）：走行上下文与轨迹符号首次使用时计算并缓存在遥测状态上。
   * 预览期间模型不动，缓存安全（与 probeNeighbors 同一假设）；reset 时随状态清空重算。
   * 行程半径不进缓存——按当前货箱实测模板长度每帧动态计算，见 resolveTravelHalfRangeMeters。
   */
  private resolveConveyorTravelPlan(model: ModelRuntimeEntry): ConveyorCargoTravelPlan {
    const state = model.conveyorTelemetry;
    if (state.travelPlan) return state.travelPlan;
    const config = readConveyorCargoTravelConfig(model);
    const travelContext = this.resolveConveyorCargoTravelContext(model);
    const plan: ConveyorCargoTravelPlan = {
      travelContext,
      forwardSign: config.forwardSign
        ?? this.readConveyorTrajectoryForwardSign(model, travelContext.travelAxisName),
    };
    state.travelPlan = plan;
    return plan;
  }

  /**
   * 本机中心线与其它 conveyor 中心线的直角交叉点（沿本机轴偏移）。
   * 只认落在本机跨度内、且交叉点不远离对方设备的直角交叉：这类设备是现场直角接驳的过渡段，
   * 货箱应停在交叉点转向，而不是开到本机边沿再横向平移。
   */
  private resolvePerpendicularEndOffsets(
    model: ModelRuntimeEntry,
    self: ConveyorCargoTravelPlan['travelContext'],
  ): { positive: number | null; negative: number | null } {
    const result: { positive: number | null; negative: number | null } = { positive: null, negative: null };
    const selfHalfSpan = (self.spanMeters ?? 0) / 2;
    if (!(selfHalfSpan > 0)) return result;
    // 交叉点必须落在本机跨度内（中心线交点在设备长度范围内），才作为走行终点
    for (const { model: candidate } of this.host.collectModels()) {
      if (candidate === model || !isConveyorRuntimeModel(candidate)) continue;
      const partHost = model.entitySnapshot?.components?.devicePartBinding ? model.telemetryProxySource : null;
      const candidatePartHost = candidate.entitySnapshot?.components?.devicePartBinding ? candidate.telemetryProxySource : null;
      if (partHost && (candidate === partHost || candidatePartHost === partHost)) continue;
      if (candidatePartHost && candidatePartHost === model) continue;
      // 不使用 resolveConveyorTravelPlan 缓存，避免两台设备互相解析时递归
      const other = this.resolveConveyorCargoTravelContext(candidate);
      const offset = resolvePerpendicularHandoffOffset(
        {
          center: other.center,
          axis: other.travelAxis,
          halfSpanMeters: other.spanMeters === null ? null : other.spanMeters / 2,
        },
        { center: self.center, axis: self.travelAxis, halfSpanMeters: null },
        selfHalfSpan,
      );
      if (offset === null || Math.abs(offset) < 1e-3) continue;
      if (offset > 0) {
        result.positive = result.positive === null ? offset : Math.min(result.positive, offset);
      } else {
        result.negative = result.negative === null ? offset : Math.max(result.negative, offset);
      }
    }
    return result;
  }

  /**
   * 实测货箱沿行走轴的模板长度（米）：生成器输出就绪后按世界包围盒在行走轴上的投影测量，
   * 按模板 target 签名缓存避免每帧重测；内置立方体/加载中/无货箱一律回退 CONVEYOR_CARGO_SIZE。
   */
  private resolveCargoAxialLengthMeters(
    cargo: ConveyorCargoRuntimeEntry | null,
    travelContext: ConveyorCargoTravelPlan['travelContext'],
  ): number {
    const fallbackLength = CONVEYOR_CARGO_SIZE[travelContext.travelAxisName];
    const owner = cargo?.outputOwner ?? null;
    const output = owner?.output ?? null;
    if (!cargo || !owner || !output) return fallbackLength;

    const cacheKey = `${owner.activeTargetSignature ?? ''}:${travelContext.travelAxisName}`;
    if (cargo.axialLengthCache?.key === cacheKey) return cargo.axialLengthCache.lengthMeters;

    const nodes = output.kind === 'mesh'
      ? [output.mesh]
      : output.kind === 'model'
        ? output.model.contentRoot.getChildMeshes(false).filter(isMeasurableModelMesh)
        : output.members.flatMap((member) => [
            ...(member.model ? member.model.contentRoot.getChildMeshes(false) : []),
            ...(member.mesh ? [member.mesh] : []),
          ]).filter(isMeasurableModelMesh);

    cargo.root.computeWorldMatrix(true);
    let bounds: RuntimeWorldBounds | null = nodes.length > 0 ? getNodesWorldBounds(nodes) : null;
    if (output.kind === 'composition') {
      // 阵列批次网格的几何保留成员原始坐标（单位换算烘在逐实例矩阵里，网格自身世界矩阵不含缩放），
      // getMeshWorldBounds 的几何×网格世界矩阵路径会按原始单位放大测量值，必须逐实例矩阵测量。
      for (const member of output.members) {
        for (const batchMesh of member.arrayBatch?.meshes ?? []) {
          if (!isMeasurableModelMesh(batchMesh)) continue;
          const batchBounds = getThinInstanceMeshWorldBounds(batchMesh);
          if (batchBounds) bounds = bounds ? mergeWorldBounds(bounds, batchBounds) : batchBounds;
        }
      }
    }
    if (!bounds) return fallbackLength;

    const projected = projectWorldBoundsOntoAxis(bounds, travelContext.travelAxis);
    const lengthMeters = projected && projected.max > projected.min ? projected.max - projected.min : fallbackLength;
    cargo.axialLengthCache = { key: cacheKey, lengthMeters };
    return lengthMeters;
  }

  /** 行程半径 = 输送线跨度/2 − 当前货箱实测半长：货箱前沿到达输送线末端即停住。 */
  private resolveTravelHalfRangeMeters(
    cargo: ConveyorCargoRuntimeEntry | null,
    plan: ConveyorCargoTravelPlan,
  ): number {
    return resolveConveyorCargoTravelHalfRange(
      plan.travelContext.spanMeters ?? 0,
      this.resolveCargoAxialLengthMeters(cargo, plan.travelContext),
    );
  }

  /** 货箱行程上下文：支撑中心、竖直轴、行走轴、行走跨度与支撑面抬升量，供货物定位与探测点共用一份包围盒计算。 */
  private resolveConveyorCargoTravelContext(model: ModelRuntimeEntry): {
    center: Vector3;
    upAxis: Vector3;
    travelAxis: Vector3;
    travelAxisName: 'x' | 'z';
    spanMeters: number | null;
    surfaceLiftMeters: number;
  } {
    const travelConfig = readConveyorCargoTravelConfig(model);
    // 合批遥测代理无自身节点：行程节点与包围盒取自宿主模型，再按相对位姿换算到代理世界系。
    const geometryHost = model.telemetryProxySource ?? model;
    const configuredNodes = this.findConveyorCargoSpanNodes(geometryHost, travelConfig);
    const conveyorNodes = configuredNodes.length > 0
      ? configuredNodes
      : findModelNodes(geometryHost, this.scene, /conveyor|roller|chain|rail|GT|输送|滚筒|链条|轨道/i);
    let bounds = (conveyorNodes.length > 0 ? getNodesWorldBounds(conveyorNodes) : null)
      ?? this.host.getModelWorldBounds(geometryHost);
    if (model.telemetryProxySource && bounds) {
      const relativeMatrix = computeRootRelativeWorldMatrix(model.telemetryProxySource.root, model.root);
      bounds = relativeMatrix ? transformWorldBounds(bounds, relativeMatrix) : null;
    }
    const center = bounds
      ? bounds.minimum.add(bounds.maximum).scale(0.5)
      : model.root.getAbsolutePosition();
    const upAxis = getModelAxis(model.root, 'y');
    const travelAxisName = travelConfig.axis;
    const travelAxis = getHorizontalModelAxis(model.root, travelAxisName);
    const projected = bounds ? projectWorldBoundsOntoAxis(bounds, travelAxis) : null;
    const spanMeters = projected ? Math.max(0, projected.max - projected.min) : null;
    // 支撑面优先取模型脚本实测链面顶（conveyorSurfaceY metadata，与站台货格同一链面口径）；
    // 缺失时回退到节点包围盒上表面（合并 mesh 场景会含挡板/电机等更高件）。
    const measuredSurfaceY = this.readConveyorChainSurfaceY(geometryHost, model.telemetryProxySource ? model : null);
    const surfaceLiftMeters = (measuredSurfaceY !== null
      ? measuredSurfaceY - Vector3.Dot(center, upAxis)
      : (bounds ? projectWorldBoundsOntoAxis(bounds, upAxis).max - Vector3.Dot(center, upAxis) : 0)
    ) + readConveyorCargoSurfaceOffset(model);
    return { center, upAxis, travelAxis, travelAxisName, spanMeters, surfaceLiftMeters };
  }

  /** 读取模型脚本写入 contentRoot metadata 的链面顶高（实体根局部米空间 y），换算到世界系竖直投影；无该字段返回 null。 */
  private readConveyorChainSurfaceY(geometryHost: ModelRuntimeEntry, proxy: ModelRuntimeEntry | null): number | null {
    const metadata: unknown = geometryHost.contentRoot?.metadata;
    if (!metadata || typeof metadata !== 'object') return null;
    const value = (metadata as Record<string, unknown>).conveyorSurfaceY;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    geometryHost.root.computeWorldMatrix(true);
    let worldPoint = Vector3.TransformCoordinates(new Vector3(0, value, 0), geometryHost.root.getWorldMatrix());
    if (proxy) {
      const relativeMatrix = computeRootRelativeWorldMatrix(geometryHost.root, proxy.root);
      if (relativeMatrix) worldPoint = Vector3.TransformCoordinates(worldPoint, relativeMatrix);
    }
    return Vector3.Dot(worldPoint, getModelAxis((proxy ?? geometryHost).root, 'y'));
  }

  /** 基于输送线行程上下文计算货物底部支撑点：落在设备包围盒上表面，并沿输送方向加入给定行程偏移。 */
  private getConveyorCargoPosition(
    model: ModelRuntimeEntry,
    travelContext: { center: Vector3; upAxis: Vector3; travelAxis: Vector3; surfaceLiftMeters: number },
    travelOffset: number,
  ): Vector3 {
    return travelContext.center
      .add(travelContext.upAxis.scale(travelContext.surfaceLiftMeters))
      .add(travelContext.travelAxis.scale(travelOffset));
  }

  /**
   * 轨迹方向（movement_x 正转时货物运动方向）与行走轴的对齐符号，取**模型本地坐标**：
   * trajectoryDirection 的轴与行走轴名一致时按其正负号返回 ±1；轴向不一致（配置缺省/错配）回退 1。
   * 同向返回 1：正转时偏移量沿行走轴正向增加；反向返回 -1。模型整体旋转不影响判定。
   */
  private readConveyorTrajectoryForwardSign(model: ModelRuntimeEntry, travelAxisName: 'x' | 'z'): 1 | -1 {
    return resolveConveyorTrajectoryForwardSign(model.telemetryBinding?.trajectoryDirection, travelAxisName);
  }

  /** 输送线故障做节流日志，实时字段仍完整写入 metadata；info 类状态不进编辑器 Console。 */
  private reportConveyorRuntimeState(snapshot: DeviceTelemetrySnapshot): void {
    const deviceKey = `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}`;
    if (!snapshot.faulted) {
      this.state.reportedFaults.delete(deviceKey);
      return;
    }

    const faultMessage = snapshot.message || `errorCode=${readIntegerField(snapshot.fields, 'errorCode') ?? 0}`;
    if (this.state.reportedFaults.get(deviceKey) === faultMessage) return;

    this.state.reportedFaults.set(deviceKey, faultMessage);
    this.host.pushLog(`Conveyor ${snapshot.assetCode} 故障：${faultMessage}`);
  }
}
