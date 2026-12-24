import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  resolveLocatorBoxIndex,
  resolveLocatorCellSupportWorldPosition,
  resolveStackerStorageTargetOffsets,
} from '../stackerStorageLocation';
import {
  filterTopLevelMotionNodes,
  findModelNodes,
  findModelNodesByName,
  getHorizontalModelAxis,
  getModelAxis,
  getNodesProjectedBounds,
  getNodesWorldBounds,
  getNodeWorldPosePreservingMirror,
  moveNumberTowards,
  moveVectorTowards,
  projectWorldBoundsOntoAxis,
  uniqueTransformNodes,
} from '../../runtimeNodeGeometry';
import { readStringArrayPath, sanitizeBabylonName } from '../../runtimeValueUtils';
import { readStackerMotionAxis, readStackerTravelAxis } from './specializedModelAssets';
import {
  readIntegerField,
  readNumberField,
  readStringField,
  type StackerTelemetrySnapshot,
} from '../../../mqtt/deviceTelemetry';
import type { LocatorRuntimeEntry, ModelRuntimeEntry } from '../../SceneRuntime';
import { publishStackerMotionFrame } from '../stackerMotionState';
import { writeDeviceTelemetryMetadata } from './telemetryMetadata';
import {
  SpecializedKinematicDriverBase,
  addWorldOffsetToMap,
  applyWorldOffsetsFromBaselines,
  clampLiftOffsetWithConstraint,
  constrainPointToTrack,
  disposeCargoEntriesByAssetCode,
  disposeCargoEntryByKey,
  finalizeAdoptedCargoEntry,
  getOrCreateGeneratedCargoEntry,
  getWarehouseLocatorSupportPosition,
  readDataDrivenMotionFallbackPattern,
  readDataDrivenNumber,
  readDataDrivenStringArray,
  readInspectorPositiveNumber,
  reportDeviceFaultState,
  resolveLiftTravelConstraint,
  resolveTrackTravelConstraint,
} from './kinematicDriverShared';
import {
  createCargoSpawnWorldRotation,
  createRetainedSlotCargoKey,
  takeRetainedSlotCargo,
  type GeneratedCargoRuntimeEntry,
  normalizeCargoTask,
  resolveCargoHandoffPose,
  type SlotPlaceTarget,
  type StackerCargoRuntimeEntry,
  type StackerForkNodeGroups,
  type StackerForkOffsetParts,
  type StackerForkReachConfig,
  type StackerForkSide,
  type StackerLiftConstraint,
  type StackerTravelConstraint,
  STACKER_DEFAULT_FORK_SPEED_METERS_PER_SECOND,
  STACKER_DEFAULT_LIFT_SPEED_METERS_PER_SECOND,
  STACKER_DEFAULT_TRAVEL_SPEED_METERS_PER_SECOND,
  STACKER_CATCH_UP_MAX_WINDOW_SECONDS,
  STACKER_CATCH_UP_MIN_WINDOW_SECONDS,
  STACKER_FALLBACK_FIXED_NODE_NAMES,
  STACKER_FALLBACK_TRAVEL_NODE_NAMES,
  STACKER_FORK_CATCH_UP_SPEED_MULTIPLIER,
  STACKER_CLAMP_FORK_ENGAGE_METERS,
  STACKER_MAX_CATCH_UP_SPEED_METERS_PER_SECOND,
  STACKER_RPM_TO_METERS_PER_SECOND,
  STACKER_CARGO_PRESENT_SIGNAL_BIT,
} from './types';

type StackerNodeCache = {
  assetHandle: ModelRuntimeEntry['assetHandle'];
  scriptRuntime: ModelRuntimeEntry['externalScriptRuntime'];
  scriptSignature: string;
  parameterSignature: string;
  meshesLength: number;
  travelNodes: TransformNode[] | null;
  fixedNodes: TransformNode[] | null;
  liftNodes: TransformNode[] | null;
  platformNodes: TransformNode[] | null;
  forkNodeGroups: StackerForkNodeGroups | null;
  appliedOffsets: {
    baselinesRef: Map<TransformNode, Vector3>;
    tx: number; ty: number; tz: number;
    lift: number; frontFork: number; backFork: number;
    hasApplied: boolean;
  };
};

export class StackerTelemetryDriver extends SpecializedKinematicDriverBase {
  private readonly nodeCaches = new WeakMap<ModelRuntimeEntry, StackerNodeCache>();
  private readonly pendingMotionModels = new WeakMap<ModelRuntimeEntry, boolean>();

  hasPendingMotion(model: ModelRuntimeEntry): boolean {
    const state = model.stackerTelemetry;
    if (!state) return false;
    if (state.forkCatchUp) return true;
    if (Math.abs(state.frontForkOffset) > 1e-5 || Math.abs(state.backForkOffset) > 1e-5) return true;
    return this.pendingMotionModels.get(model) === true;
  }

  private getStackerNodeCache(model: ModelRuntimeEntry): StackerNodeCache {
    const cached = this.nodeCaches.get(model);
    if (
      cached
      && cached.assetHandle === model.assetHandle
      && cached.scriptRuntime === model.externalScriptRuntime
      && cached.scriptSignature === model.externalScriptSignature
      && cached.parameterSignature === model.parameterSignature
      && cached.meshesLength === (model.meshes?.length ?? 0)
    ) {
      return cached;
    }
    const next: StackerNodeCache = {
      assetHandle: model.assetHandle,
      scriptRuntime: model.externalScriptRuntime,
      scriptSignature: model.externalScriptSignature,
      parameterSignature: model.parameterSignature,
      meshesLength: model.meshes.length,
      travelNodes: null,
      fixedNodes: null,
      liftNodes: null,
      platformNodes: null,
      forkNodeGroups: null,
      appliedOffsets: {
        baselinesRef: model.stackerTelemetry.nodeBaselines,
        tx: 0, ty: 0, tz: 0, lift: 0, frontFork: 0, backFork: 0, hasApplied: false,
      },
    };
    this.nodeCaches.set(model, next);
    return next;
  }

  /** 只读暴露实际驱动解析的运动节点，光照分类不另建名称猜测规则。 */
  getLightingMotionNodes(model: ModelRuntimeEntry): { moving: TransformNode[]; fixed: TransformNode[] } {
    const forks = this.findStackerForkNodeGroups(model);
    return { moving: [...new Set([...this.findStackerTravelNodes(model), ...this.findStackerLiftNodes(model), ...forks.frontNodes, ...forks.backNodes])], fixed: this.findStackerFixedNodes(model) };
  }

  /** 对单台 stacker 应用根节点、载货台和前后叉的遥测驱动；移动目标优先取 to_x/to_y/to_z 目标货格，缺省回退 front_x/front_y/front_z 当前库位。 */
  applyToModel(model: ModelRuntimeEntry, snapshot: StackerTelemetrySnapshot, deltaSeconds: number): void {
    // 异常帧间隔不能传入插值，否则 NaN/Infinity 会污染后续遥测运行态。
    deltaSeconds = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0;
    const state = model.stackerTelemetry;
    const frontCell = this.resolveStackerFrontCell(model, snapshot);
    this.reportStackerRuntimeState(snapshot);
    writeDeviceTelemetryMetadata(model, snapshot);

    const frontOffsets = frontCell.cell ? this.resolveStackerTargetMotionOffsets(model, frontCell.cell.supportPosition) : null;
    // to_x/to_y/to_z（WCS 目标货格）非全 0 且能匹配已绑定货格时，以目标格支撑位为行走/升降终点：
    // 任务下发即给出目的地，本体连续滑向目标，不等当前位 front_ 到位跳变再追赶；全 0/失配回退当前位驱动
    const toCell = this.resolveStackerToCell(model, snapshot);
    const targetOffsets = toCell ? this.resolveStackerTargetMotionOffsets(model, toCell.supportPosition) : frontOffsets;
    this.updateStackerForcedPlaceDone(model, snapshot, 'front');
    this.updateStackerForcedPlaceDone(model, snapshot, 'back');
    // 有效 command 每帧只解析一次（mode==4 时推进 signalBits 锁存机），三处消费点共用同一值
    const frontCommand = this.resolveStackerSideCommand(model, snapshot, 'front');
    const backCommand = this.resolveStackerSideCommand(model, snapshot, 'back');
    // command 相位离开边沿收尾须在 front_ 跳变跟踪之前：同帧「command 跳变 + 库位跳变」时先清滞留状态，避免 catch-up 误判
    this.completeStackerCargoOnPhaseExit(model, frontCommand, frontCell.cell, 'front');
    this.completeStackerCargoOnPhaseExit(model, backCommand, frontCell.cell, 'back');
    // front_ 跟踪：首帧直接吸附到上报库位；后续跳变表示设备转场，快速收尾取/放动作并收叉，收回前冻结平移/升降
    this.trackStackerFrontCellChange(model, frontCell.key, frontCell.cell, frontOffsets ?? targetOffsets, frontCommand, backCommand);

    // 从吸附/相位校正之后开始采样；先钳制采样基准，排除轨道或升降范围变化产生的纠偏。
    const motionTravelAxis = getHorizontalModelAxis(model.root, readStackerTravelAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? []));
    const previousTravelPosition = this.constrainStackerTravelPosition(model, state.rootPosition ?? state.rootBasePosition, motionTravelAxis);
    const previousTravel = Vector3.Dot(previousTravelPosition, motionTravelAxis);
    const previousLift = this.clampStackerLiftOffset(model, state.liftOffset);
    const previousFrontFork = state.frontForkOffset;
    const previousBackFork = state.backForkOffset;
    const bodyMotionAllowed = !state.forkCatchUp && targetOffsets !== null;

    let bodyMoving: boolean;
    if (state.forkCatchUp) {
      this.applyStackerForkCatchUpRetract(model, snapshot, deltaSeconds);
      bodyMoving = true;
    } else {
      const travelMoving = this.applyStackerRootMotion(model, snapshot, targetOffsets?.travelOffset ?? null, deltaSeconds);
      const liftMoving = this.applyStackerLiftMotion(model, snapshot, targetOffsets?.liftOffset ?? null, deltaSeconds);
      bodyMoving = travelMoving || liftMoving;
      this.applyStackerForkMotion(model, snapshot, frontCell.cell, deltaSeconds, bodyMoving, frontCell.mismatch, frontCommand, backCommand);
    }
    if (Math.abs(state.frontForkOffset) < 1e-4) {
      state.frontLastPlacedPlatformLocatorId = null;
      if (frontCommand !== 1) state.frontFetchPlatformLocatorId = null;
    }
    if (Math.abs(state.backForkOffset) < 1e-4) {
      state.backLastPlacedPlatformLocatorId = null;
      if (backCommand !== 1) state.backFetchPlatformLocatorId = null;
    }
    this.pendingMotionModels.set(model, !snapshot.faulted && bodyMoving);
    this.applyStackerNodeMotionOffsets(model);
    this.applyStackerCargoMotion(model, snapshot, frontCell.cell?.locator ?? null, frontCell.cell?.supportPosition ?? null, deltaSeconds, frontCommand, backCommand);
    this.writeStackerTelemetryMetadata(model, snapshot, frontCell.cell?.locator ?? null);
    publishStackerMotionFrame(model, this.scene.getFrameId(), snapshot.faulted ? 0 : deltaSeconds, {
      travel: bodyMotionAllowed
        ? Vector3.Dot(state.rootPosition ?? state.rootBasePosition, motionTravelAxis) - previousTravel
        : 0,
      lift: bodyMotionAllowed ? state.liftOffset - previousLift : 0,
      frontFork: state.frontForkOffset - previousFrontFork,
      backFork: state.backForkOffset - previousBackFork,
    });
  }

  /**
   * 按 front_x/front_y/front_z 解析当前货格：三字段全部缺失或全为 0（设备回原点空闲姿态）视为未上报（保持原位）；
   * 任一非零即为真实坐标（允许单列/单层为 0，如起始列 0 的库位）；
   * 有值但匹配不到已绑定货格时一次性报错并冻结移动与伸叉（mismatch）。
   * key 为三字段组成的库位键，供首帧吸附与变化检测使用。
   */
  private resolveStackerFrontCell(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
  ): { cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null; mismatch: boolean; key: string | null } {
    const frontX = readIntegerField(snapshot.fields, 'front_x');
    const frontY = readIntegerField(snapshot.fields, 'front_y');
    const frontZ = readIntegerField(snapshot.fields, 'front_z');
    if (!snapshot.assetCode || frontX === null || frontY === null || frontZ === null) {
      return { cell: null, mismatch: false, key: null };
    }
    if (frontX === 0 && frontY === 0 && frontZ === 0) return { cell: null, mismatch: false, key: null };
    const key = JSON.stringify([frontX, frontY, frontZ]);
    const locator = this.resolveStackerLocator(model, snapshot.assetCode, frontX, frontY, frontZ);
    if (!locator) {
      this.reportStackerFrontCellMiss(snapshot, frontX, frontY, frontZ);
      return { cell: null, mismatch: true, key };
    }
    const supportPosition = this.resolveLocatorBoxSupportPosition(locator, frontX, frontY);
    return supportPosition
      ? { cell: { locator, supportPosition }, mismatch: false, key }
      : { cell: null, mismatch: true, key };
  }

  /**
   * to_x/to_y/to_z 目标货格解析：三字段全部缺失或全为 0（无目标/任务完结）返回 null，调用方回退当前位驱动；
   * 非全 0 但匹配不到已绑定货格（或货格列层越界）时一次性告警并回退当前位驱动。
   * 目标货格只决定行走/升降的移动终点，货叉几何、库位键跟踪与交接判定仍由 front_ 当前位承担。
   */
  private resolveStackerToCell(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
  ): { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null {
    const toX = readIntegerField(snapshot.fields, 'to_x');
    const toY = readIntegerField(snapshot.fields, 'to_y');
    const toZ = readIntegerField(snapshot.fields, 'to_z');
    if (!snapshot.assetCode || toX === null || toY === null || toZ === null) return null;
    if (toX === 0 && toY === 0 && toZ === 0) return null;
    const locator = this.resolveStackerLocator(model, snapshot.assetCode, toX, toY, toZ);
    if (!locator) {
      const reportKey = `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}:to-cell:${toZ}:${toX}:${toY}`;
      if (!this.state.reportedMissingTargets.has(reportKey)) {
        this.state.reportedMissingTargets.add(reportKey);
        const aisleNote = model.telemetryBinding?.aisleCode?.trim() ? '（含关联巷道回退）' : '';
        this.host.pushLog(`错误：Stacker ${snapshot.assetCode} 目标位（排${toZ} 列${toX} 层${toY}）未匹配到任何已绑定货格${aisleNote}，回退当前位驱动。`);
      }
      return null;
    }
    const supportPosition = this.resolveLocatorBoxSupportPosition(locator, toX, toY);
    return supportPosition ? { locator, supportPosition } : null;
  }

  /** 当前位匹配失败的两类一次性报错：设备无任何已绑定货格 / 当前位超出已绑定货格的列层范围。 */
  private reportStackerFrontCellMiss(snapshot: StackerTelemetrySnapshot, frontX: number, frontY: number, frontZ: number): void {
    const boundLocators = this.host.findLocatorsByDevice(snapshot.assetCode!);
    const kind = boundLocators.length > 0 ? 'front-cell-range' : 'front-cell';
    const reportKey = `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}:${kind}:${frontZ}:${frontX}:${frontY}`;
    if (this.state.reportedMissingTargets.has(reportKey)) return;
    this.state.reportedMissingTargets.add(reportKey);
    if (boundLocators.length === 0) {
      this.host.pushLog(`错误：Stacker ${snapshot.assetCode} 当前位（排${frontZ} 列${frontX} 层${frontY}）未匹配到任何已绑定货格，已忽略移动。`);
      return;
    }
    const ranges = boundLocators
      .map((entry) => `排${entry.rowNumber}：列${entry.startColumn}-${entry.startColumn + entry.columns - 1} 层${entry.startLayer}-${entry.startLayer + entry.layers - 1}`)
      .join('；');
    this.host.pushLog(`错误：Stacker ${snapshot.assetCode} 当前位（排${frontZ} 列${frontX} 层${frontY}）超出已绑定货格范围（${ranges}），已忽略移动。`);
  }

  /**
   * 解析单侧有效 command：
   * - mode != 4 或 signalBits 缺失：command 可靠，直接返回报文值；
   * - mode == 4 且 signalBits 有效：command 不可靠，改按 signalBits 第 17 位（2^17，货箱内有货）锁存行为——
   *   伸叉起点按「前一帧」是否有货判定（伸叉消息与有货翻位可能同帧到达，当前帧不可靠）：
   *   前一帧有货 = 放货（虚拟 3），无货 = 取货（虚拟 1）；锁存保持到该侧货叉真正伸出后又收回原点，
   *   期间信号位翻空（货已到叉上）不改变本次动作语义；锁存为空时返回 0（空闲）。
   * 有货位样本每帧持续跟踪（含非 mode 4 帧），保证切入 mode 4 后前一帧样本新鲜；首帧无样本时回退当前帧。
   * 收叉回零产生 1/3 → 0 的相位离开边沿，由 completeStackerCargoOnPhaseExit 统一收尾，其余逻辑与 command 驱动完全一致。
   */
  private resolveStackerSideCommand(model: ModelRuntimeEntry, snapshot: StackerTelemetrySnapshot, side: StackerForkSide): number | null {
    const rawCommand = readIntegerField(snapshot.fields, side === 'front' ? 'front_command' : 'back_command');
    const signalBits = readNumberField(snapshot.fields, side === 'front' ? 'front_signalBits' : 'back_signalBits');
    if (signalBits === null || !Number.isFinite(signalBits)) return rawCommand;

    const state = model.stackerTelemetry;
    const presentKey = side === 'front' ? 'frontSignalCargoPresent' : 'backSignalCargoPresent';
    // 整数值可能超过 int32，用除法取位避免位运算截断
    const cargoPresent = Math.floor(signalBits / STACKER_CARGO_PRESENT_SIGNAL_BIT) % 2 === 1;
    const previousPresent = state[presentKey] ?? cargoPresent;
    state[presentKey] = cargoPresent;

    const mode = readIntegerField(snapshot.fields, 'mode');
    if (mode !== 4) return rawCommand;

    const offset = side === 'front' ? state.frontForkOffset : state.backForkOffset;
    const movement = readIntegerField(snapshot.fields, side === 'front' ? 'front_movement_z' : 'back_movement_z');
    const extending = movement === 1 || movement === 3;
    const actionKey = side === 'front' ? 'frontSignalAction' : 'backSignalAction';
    const extendedKey = side === 'front' ? 'frontSignalExtended' : 'backSignalExtended';
    const absoluteOffset = Math.abs(offset);

    const forcedDoneKey = side === 'front' ? 'frontForcedPlaceDone' : 'backForcedPlaceDone';
    if (state[forcedDoneKey]) {
      state[actionKey] = null;
      state[extendedKey] = false;
      return 0;
    }

    if (extending && absoluteOffset < 1e-3) {
      state[actionKey] = previousPresent ? 'place' : 'fetch';
      state[extendedKey] = false;
    } else if (state[actionKey] !== null) {
      if (absoluteOffset > 0.05) state[extendedKey] = true;
      else if (state[extendedKey] && absoluteOffset < 1e-3 && !extending) {
        state[actionKey] = null;
        state[extendedKey] = false;
      }
    }

    if (state[actionKey] === 'fetch') return 1;
    if (state[actionKey] === 'place') return 3;
    return 0;
  }

  /**
   * front_ 库位键跟踪：
   * - 首条有效库位：行走/升降直接吸附到上报库位，避免从原点缓慢追赶期间消息已经推进；
   * - 后续跳变：记录变化间隔（供自适应追赶速度估算），货叉已伸出或仍有货物滞留货格（未绑定）时进入 catch-up 并立即补齐动作语义。
   */
  private trackStackerFrontCellChange(
    model: ModelRuntimeEntry,
    key: string | null,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
    targetOffsets: { travelOffset: number; liftOffset: number } | null,
    frontCommand: number | null,
    backCommand: number | null,
  ): void {
    const state = model.stackerTelemetry;
    if (key === null) return;

    const nowMs = performance.now();
    if (state.lastFrontCellKey === null) {
      state.lastFrontCellKey = key;
      state.lastFrontCellChangedAtMs = nowMs;
      if (targetOffsets) this.snapStackerToTargetOffsets(model, targetOffsets);
      return;
    }
    if (key === state.lastFrontCellKey) return;

    if (state.lastFrontCellChangedAtMs !== null) {
      state.frontCellChangeIntervalMs = nowMs - state.lastFrontCellChangedAtMs;
    }
    state.lastFrontCellChangedAtMs = nowMs;
    state.lastFrontCellKey = key;
    state.frontForcedPlaceDone = false;
    state.backForcedPlaceDone = false;
    state.frontLastPlacedPlatformLocatorId = null;
    state.backLastPlacedPlatformLocatorId = null;
    state.frontFetchPlatformLocatorId = null;
    state.backFetchPlatformLocatorId = null;
    if (state.forkCatchUp) return;

    const forkDeployed = Math.abs(state.frontForkOffset) > 1e-3 || Math.abs(state.backForkOffset) > 1e-3;
    // 已绑定货物随叉随行是正常搬运，库位连续更新（真实 WCS 行走期间持续上报）不算动作未完结；
    // 仅滞留货格的未绑定货物才需在转场跳变时补齐取/放语义
    const frontMidAction = state.frontCargoKey !== null && !state.frontCargoBoundToFork;
    const backMidAction = state.backCargoKey !== null && !state.backCargoBoundToFork;
    if (!forkDeployed && !frontMidAction && !backMidAction) return;

    state.forkCatchUp = true;
    this.forceCompleteStackerForkAction(model, 'front', frontCommand, cell);
    this.forceCompleteStackerForkAction(model, 'back', backCommand, cell);
  }

  /** 首帧吸附：行走/升降一步到位对齐上报库位（仍受轨道与升降框架物理钳制），货叉保持原点。 */
  private snapStackerToTargetOffsets(
    model: ModelRuntimeEntry,
    targetOffsets: { travelOffset: number; liftOffset: number },
  ): void {
    const state = model.stackerTelemetry;
    const travelAxis = getHorizontalModelAxis(model.root, readStackerTravelAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? []));
    state.rootPosition = this.constrainStackerTravelPosition(
      model,
      state.rootBasePosition.add(travelAxis.scale(targetOffsets.travelOffset)),
      travelAxis,
    );
    state.liftOffset = this.clampStackerLiftOffset(model, targetOffsets.liftOffset);
  }

  /**
   * 自适应追赶速度：按最近两次 front_ 变化间隔估算本期窗口（夹在 0.25s~2s），
   * 速度 = 剩余距离 ÷ 窗口剩余时间，不低于默认速度、不超过上限，保证推送再快也能在下次变化前到位。
   */
  private resolveStackerCatchUpSpeed(
    model: ModelRuntimeEntry,
    distance: number,
    defaultSpeed: number,
  ): number {
    const state = model.stackerTelemetry;
    if (distance <= 1e-6 || state.frontCellChangeIntervalMs === null || state.lastFrontCellChangedAtMs === null) {
      return defaultSpeed;
    }
    const windowMs = Math.min(
      Math.max(state.frontCellChangeIntervalMs, STACKER_CATCH_UP_MIN_WINDOW_SECONDS * 1000),
      STACKER_CATCH_UP_MAX_WINDOW_SECONDS * 1000,
    );
    const remainingSeconds = Math.max(0.05, (windowMs - (performance.now() - state.lastFrontCellChangedAtMs)) / 1000);
    return Math.min(
      STACKER_MAX_CATCH_UP_SPEED_METERS_PER_SECOND,
      Math.max(defaultSpeed, distance / remainingSeconds),
    );
  }

  /** catch-up 进入时按当前 command 补齐单侧取/放语义：取货立即绑定并完成，放货立即解绑落位并完成。 */
  private forceCompleteStackerForkAction(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    command: number | null,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
  ): void {
    // 转场强制收尾意味着本次动作结束：signalBits 锁存一并清除，防止残留到下一库位
    const state = model.stackerTelemetry;
    if (side === 'front') {
      state.frontSignalAction = null;
      state.frontSignalExtended = false;
      state.frontClampPhase = 'done';
    } else {
      state.backSignalAction = null;
      state.backSignalExtended = false;
      state.backClampPhase = 'done';
    }
    if (!this.getStackerForkCargoKey(model, side)) return;
    if (command === 1 || command === 2) {
      this.bindStackerCargo(model, side);
      this.completeStackerFetch(model, side);
      return;
    }
    if (command === 3 || command === 4) {
      // 货物在叉上但本侧没有放货目标格：这是取货后携带转场（真实设备缩回到位后位置才跳变，
      // 新帧可能已是下一段放货相位），货物必须继续随叉搬运到真正放货格，不得在中转格口解绑丢货。
      const placeTarget = side === 'front' ? state.frontCargoPlaceTarget : state.backCargoPlaceTarget;
      if (!placeTarget) return;
      this.unbindStackerCargo(model, cell?.locator ?? null, cell?.supportPosition ?? null, side);
      this.completeStackerPlace(model, cell?.locator ?? null, cell?.supportPosition ?? null, side);
    }
  }

  /** catch-up 期间货叉按倍率速度收回原点，双叉都归零后退出 catch-up 放行平移/升降。 */
  private applyStackerForkCatchUpRetract(model: ModelRuntimeEntry, snapshot: StackerTelemetrySnapshot, deltaSeconds: number): void {
    const state = model.stackerTelemetry;
    const frontSpeed = this.readSpeed(model, snapshot, 'front_rpm_z', 'fork', STACKER_DEFAULT_FORK_SPEED_METERS_PER_SECOND)
      * STACKER_FORK_CATCH_UP_SPEED_MULTIPLIER;
    const backSpeed = this.readSpeed(model, snapshot, 'back_rpm_z', 'fork', STACKER_DEFAULT_FORK_SPEED_METERS_PER_SECOND)
      * STACKER_FORK_CATCH_UP_SPEED_MULTIPLIER;
    state.frontForkTargetOffset = 0;
    state.backForkTargetOffset = 0;
    state.frontForkOffset = moveNumberTowards(state.frontForkOffset, 0, frontSpeed * deltaSeconds);
    state.backForkOffset = moveNumberTowards(state.backForkOffset, 0, backSpeed * deltaSeconds);
    if (Math.abs(state.frontForkOffset) < 1e-4 && Math.abs(state.backForkOffset) < 1e-4) {
      state.frontForkOffset = 0;
      state.backForkOffset = 0;
      state.forkCatchUp = false;
    }
  }

  /** 解析目标格口的支撑位世界坐标：水平取 box 中心、高度取 box 底面，越界时返回 null 由调用方回退。 */
  private resolveLocatorBoxSupportPosition(
    locator: LocatorRuntimeEntry,
    toX: number,
    toY: number,
  ): Vector3 | null {
    const boxIndex = resolveLocatorBoxIndex({
      startColumn: locator.startColumn,
      startLayer: locator.startLayer,
      columns: locator.columns,
      layers: locator.layers,
      columnReversed: locator.columnReversed,
      toX,
      toY,
    });
    const supportPosition = boxIndex === null
      ? null
      : (this.context.resolveRgvNlPlatformDockSupportPosition?.(locator.entityId, boxIndex)
        ?? resolveLocatorCellSupportWorldPosition(locator, boxIndex));
    if (!supportPosition) {
      const reportKey = `${locator.assetId}:${toX}:${toY}`;
      if (!this.state.reportedInvalidStackerBoxTargets.has(reportKey)) {
        this.state.reportedInvalidStackerBoxTargets.add(reportKey);
        this.host.pushLog(`错误：库位 ${locator.assetId} 不存在目标货格（列${toX} 层${toY}），已忽略移动指令。`);
      }
      return null;
    }

    return supportPosition;
  }

  /** 使用 locator 盒体底面作为生成模型原点，保证模型落在定位框内部而不是悬在中心高度。 */
  private getWarehouseLocatorSupportPosition(locator: LocatorRuntimeEntry): Vector3 {
    return getWarehouseLocatorSupportPosition(locator);
  }

  /** 按货叉初始世界锚点把 Locator 绝对坐标换算成运行时偏移；升降目标叠加货物竖直间隙，叉顶面定位到支撑位 + 间隙，整机（含载货）在移动定位时整体偏移。 */
  private resolveStackerTargetMotionOffsets(model: ModelRuntimeEntry, targetPosition: Vector3) {
    const referencePosition = this.getStackerTargetReferencePosition(model);
    const travelAxis = getHorizontalModelAxis(model.root, readStackerTravelAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? []));
    return resolveStackerStorageTargetOffsets({
      targetTravelCoordinate: Vector3.Dot(targetPosition, travelAxis),
      targetLiftCoordinate: targetPosition.y + this.resolveStackerCargoGapY(model),
      referenceTravelCoordinate: Vector3.Dot(referencePosition, travelAxis),
      referenceLiftCoordinate: referencePosition.y,
    });
  }

  /** 有当前库位偏移时沿轨道向目标推进，否则保持原位；返回本帧是否在移动。 */
  private applyStackerRootMotion(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    targetTravelOffset: number | null,
    deltaSeconds: number,
  ): boolean {
    const state = model.stackerTelemetry;
    const travelAxis = getHorizontalModelAxis(model.root, readStackerTravelAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? []));
    state.rootPosition ??= state.rootBasePosition.clone();

    let moving = false;
    if (!snapshot.faulted && targetTravelOffset !== null) {
      const rootTargetPosition = this.constrainStackerTravelPosition(
        model,
        state.rootBasePosition.add(travelAxis.scale(targetTravelOffset)),
        travelAxis,
      );
      const inspectorSpeed = this.readStackerInspectorSpeed(model, 'travelSpeed');
      const defaultSpeed = inspectorSpeed
        ?? this.readStackerDataDrivenNumber(model, ['motion', 'travel', 'speed'])
        ?? STACKER_DEFAULT_TRAVEL_SPEED_METERS_PER_SECOND;
      const targetSpeed = inspectorSpeed
        ?? this.resolveStackerCatchUpSpeed(model, Vector3.Distance(state.rootPosition, rootTargetPosition), defaultSpeed);
      const previous = state.rootPosition;
      state.rootPosition = moveVectorTowards(
        state.rootPosition,
        rootTargetPosition,
        targetSpeed * deltaSeconds,
      );
      moving = Vector3.DistanceSquared(previous, state.rootPosition) > 1e-12;
    }

    state.rootPosition = this.constrainStackerTravelPosition(model, state.rootPosition, travelAxis);
    return moving;
  }

  /** 有当前库位层高偏移时向目标升降，否则保持原位；返回本帧是否在移动。 */
  private applyStackerLiftMotion(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    targetLiftOffset: number | null,
    deltaSeconds: number,
  ): boolean {
    const state = model.stackerTelemetry;

    let moving = false;
    if (!snapshot.faulted && targetLiftOffset !== null) {
      const inspectorSpeed = this.readStackerInspectorSpeed(model, 'liftSpeed');
      const targetSpeed = inspectorSpeed ?? this.resolveStackerCatchUpSpeed(
        model,
        Math.abs(targetLiftOffset - state.liftOffset),
        this.readStackerDataDrivenNumber(model, ['motion', 'lift', 'speed'])
          ?? STACKER_DEFAULT_LIFT_SPEED_METERS_PER_SECOND,
      );
      const previous = state.liftOffset;
      state.liftOffset = this.clampStackerLiftOffset(
        model,
        moveNumberTowards(
          state.liftOffset,
          targetLiftOffset,
          targetSpeed * deltaSeconds,
        ),
      );
      moving = Math.abs(state.liftOffset - previous) > 1e-9;
    }
    return moving;
  }

  /** 根据前后叉 movement_z 信号分别驱动两组货叉伸缩；本体行走/升降期间强制收回原点。 */
  private applyStackerForkMotion(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
    deltaSeconds: number,
    bodyMoving: boolean,
    extensionBlocked: boolean,
    frontCommand: number | null,
    backCommand: number | null,
  ): void {
    // 当前位匹配失败时禁止伸叉（1/3 归一为静止），收回（2/4）始终可用
    const rawFrontMovement = readIntegerField(snapshot.fields, 'front_movement_z');
    const rawBackMovement = readIntegerField(snapshot.fields, 'back_movement_z');
    const frontMovement = extensionBlocked && (rawFrontMovement === 1 || rawFrontMovement === 3) ? null : rawFrontMovement;
    const backMovement = extensionBlocked && (rawBackMovement === 1 || rawBackMovement === 3) ? null : rawBackMovement;
    const frontForkSpeed = this.readSpeed(model, snapshot, 'front_rpm_z', 'fork', STACKER_DEFAULT_FORK_SPEED_METERS_PER_SECOND);
    const backForkSpeed = this.readSpeed(model, snapshot, 'back_rpm_z', 'fork', STACKER_DEFAULT_FORK_SPEED_METERS_PER_SECOND);
    const state = model.stackerTelemetry;
    const frontForcedDone = state.frontForcedPlaceDone;
    const backForcedDone = state.backForcedPlaceDone;

    // 平移/升降与货叉伸出互斥：本体移动期间两叉收回并保持原点
    if (bodyMoving) {
      state.frontForkOffset = frontForcedDone ? 0 : moveNumberTowards(state.frontForkOffset, 0, frontForkSpeed * deltaSeconds);
      state.backForkOffset = backForcedDone ? 0 : moveNumberTowards(state.backForkOffset, 0, backForkSpeed * deltaSeconds);
      state.frontClampPhase = frontForcedDone ? 'done' : 'idle';
      state.backClampPhase = backForcedDone ? 'done' : 'idle';
      return;
    }

    // 夹抱式：主动相位状态机（伸满即绑定/解绑并自动收叉，不等 movement_z 收放指令）
    if (this.resolveStackerCargoPlatformAnchor(model)) {
      if (frontForcedDone) {
        state.frontForkOffset = 0;
        state.frontForkTargetOffset = 0;
        state.frontClampPhase = 'done';
      } else {
        state.frontForkOffset = this.updateClampForkOffset(model, 'front', state.frontForkOffset, frontMovement, frontForkSpeed, cell, snapshot.faulted, deltaSeconds, frontCommand);
      }
      if (backForcedDone) {
        state.backForkOffset = 0;
        state.backForkTargetOffset = 0;
        state.backClampPhase = 'done';
      } else {
        state.backForkOffset = this.updateClampForkOffset(model, 'back', state.backForkOffset, backMovement, backForkSpeed, cell, snapshot.faulted, deltaSeconds, backCommand);
      }
      return;
    }

    if (frontForcedDone) {
      state.frontForkOffset = 0;
      state.frontForkTargetOffset = 0;
      state.frontClampPhase = 'done';
    } else {
      state.frontForkOffset = this.updateForkOffset(model, 'front', state.frontForkOffset, frontMovement, frontForkSpeed, cell, snapshot.faulted, deltaSeconds);
    }
    if (backForcedDone) {
      state.backForkOffset = 0;
      state.backForkTargetOffset = 0;
      state.backClampPhase = 'done';
    } else {
      state.backForkOffset = this.updateForkOffset(model, 'back', state.backForkOffset, backMovement, backForkSpeed, cell, snapshot.faulted, deltaSeconds);
    }
  }

  /**
   * 夹抱式单侧主动取放相位：command 决定取/放，movement_z 1/3 仅作伸出启动信号；
   * 伸到叉尖覆盖货箱全深即由货物状态机绑定/解绑，随后自动收回原点，归零后进入 done 等待 command 相位退出。
   * 无货格/当前位失配时回退原 movement_z 遥测语义（全行程伸出/收回），保证输送线侧与异常帧行为不变。
   */
  private updateClampForkOffset(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    currentOffset: number,
    movement: number | null,
    speed: number,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
    faulted: boolean,
    deltaSeconds: number,
    command: number | null,
  ): number {
    const state = model.stackerTelemetry;
    const phaseKey = side === 'front' ? 'frontClampPhase' : 'backClampPhase';
    const lastCommand = side === 'front' ? state.frontLastCommand : state.backLastCommand;
    let phase = state[phaseKey];
    // command 切换（含取货完成转放货）允许新一轮主动取放；同一 command 相位的 done 不被 movement 持续伸出重启
    if (lastCommand !== command) phase = 'idle';

    const writeTarget = (target: number): void => {
      if (side === 'front') state.frontForkTargetOffset = target;
      else state.backForkTargetOffset = target;
    };
    const retract = (): number => {
      writeTarget(0);
      return moveNumberTowards(currentOffset, 0, speed * deltaSeconds);
    };

    if (faulted) {
      state[phaseKey] = phase;
      return currentOffset;
    }
    if (!cell) {
      state[phaseKey] = 'idle';
      return this.updateForkOffset(model, side, currentOffset, movement, speed, cell, faulted, deltaSeconds);
    }

    const isFetch = command === 1 || command === 2;
    const isPlace = command === 3 || command === 4;
    if (!isFetch && !isPlace) {
      state[phaseKey] = 'idle';
      return retract();
    }
    if (phase === 'done') {
      state[phaseKey] = phase;
      return retract();
    }

    if (phase === 'idle') {
      if (movement === 1 || movement === 3) {
        phase = 'extending';
      } else {
        state[phaseKey] = phase;
        return retract();
      }
    }

    if (phase === 'extending') {
      const direction = this.resolveForkExtendDirection(model, side, cell) ?? (Math.sign(currentOffset) || 1);
      const target = this.resolveForkTargetOffset(model, side, direction, cell, this.getStackerForkStroke(model, side));
      writeTarget(target);
      const next = moveNumberTowards(currentOffset, target, speed * deltaSeconds);
      // 到位判定与 isStackerForkFullyExtended 同余量：本帧到位后，货物状态机在同一帧绑定/解绑，下一帧起自动收叉
      if (Math.abs(target) > 0.001 && Math.abs(next) >= Math.abs(target) - 0.02) phase = 'retracting';
      state[phaseKey] = phase;
      return next;
    }

    const next = retract();
    if (Math.abs(next) < 1e-4) {
      state[phaseKey] = 'done';
      // 主动相位在 command 尚未退出时已完结：放货当场落账（解绑/留存/交接），
      // 与后续 completeStackerCargoOnPhaseExit 的相位退出兜底幂等；取货货物保持绑定等转场。
      if (isPlace) this.completeStackerPlace(model, cell.locator, cell.supportPosition, side);
      return 0;
    }
    state[phaseKey] = 'retracting';
    return next;
  }

  /** 更新单侧货叉偏移：movement_z 1/3 向目标行程伸出，2/4 收回原点，其余保持；目标行程由当前货格几何决定，超出叉长允许悬空。 */
  private updateForkOffset(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    currentOffset: number,
    movement: number | null,
    speed: number,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
    faulted: boolean,
    deltaSeconds: number,
  ): number {
    const state = model.stackerTelemetry;
    const stroke = this.getStackerForkStroke(model, side);
    if (faulted) return currentOffset;

    if (movement === 1 || movement === 3) {
      // 伸出方向由目标货格几何决定：1/3 不再区分左右编码；无货格或货格正对叉中心时回退编码语义
      const direction = this.resolveForkExtendDirection(model, side, cell) ?? (movement === 1 ? 1 : -1);
      const target = this.resolveForkTargetOffset(model, side, direction, cell, stroke);
      if (side === 'front') state.frontForkTargetOffset = target;
      else state.backForkTargetOffset = target;
      return moveNumberTowards(currentOffset, target, speed * deltaSeconds);
    }

    if (movement === 2 || movement === 4) {
      if (side === 'front') state.frontForkTargetOffset = 0;
      else state.backForkTargetOffset = 0;
      return moveNumberTowards(currentOffset, 0, speed * deltaSeconds);
    }

    return currentOffset;
  }

  /**
   * 按货格几何求伸出方向：货格支撑位相对叉收回位中心在货叉轴上的投影符号。
   * 参照点减去当前偏移还原收回原位，伸出过程中保持恒定（不会中途掉头）；
   * 无货格、叉节点不可投影或货格正对叉中心（方向无意义）时返回 null，由调用方回退编码语义。
   */
  private resolveForkExtendDirection(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
  ): number | null {
    if (!cell) return null;
    const forkAxis = getModelAxis(model.root, readStackerMotionAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? [], 'fork'));
    const homeCenter = this.resolveForkCenterHomeCoordinate(model, side, forkAxis);
    if (homeCenter === null) return null;
    const diff = Vector3.Dot(cell.supportPosition, forkAxis) - homeCenter;
    if (!Number.isFinite(diff) || Math.abs(diff) < 1e-6) return null;
    return Math.sign(diff);
  }

  /** 锚点叉中心在货叉完全收回（offset=0）时沿货叉轴的坐标；当前投影中点减去当前偏移还原原位。 */
  private resolveForkCenterHomeCoordinate(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    forkAxis: Vector3,
  ): number | null {
    const projected = getNodesProjectedBounds(this.resolveForkAnchorNodes(model, side), forkAxis);
    if (!projected) return null;
    const state = model.stackerTelemetry;
    const offset = side === 'front' ? state.frontForkOffset : state.backForkOffset;
    return (projected.max + projected.min) / 2 - offset;
  }

  /**
   * 按货格几何求单侧货叉目标行程（带方向符号）：锚点叉中心对准货格中心即停，
   * 绑定时货物锚点（叉顶面中心）与货格支撑位重合，交接无跳变；
   * 行程不按货叉模型长度钳位，货格纵深超过叉长时允许悬空。无货格（输送线侧）或货格不在伸出方向上时回退全行程。
   * 夹抱式模型（声明 cargoPlatformNodes）改按叉尖对标：货叉尖端（二段叉沿伸出方向最远端）推进到
   * 货格中心 + 夹抱咬合深度即停——两侧都只伸到"恰好够到料箱"，与货叉停放位置是否居中无关。
   */
  private resolveForkTargetOffset(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    direction: number,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
    stroke: StackerForkReachConfig,
  ): number {
    // 实测叉长只作无货格/方向不明时的全行程回退；有货格时目标由几何解算，不再受叉长限制
    if (!cell) return stroke.total > 0 ? direction * stroke.total : 0;

    const clampTipTarget = this.resolveStackerClampForkTipTarget(model, side, direction, cell);
    if (clampTipTarget !== null) return clampTipTarget;

    const forkAxis = getModelAxis(model.root, readStackerMotionAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? [], 'fork'));
    const centerHome = this.resolveForkCenterHomeCoordinate(model, side, forkAxis);
    if (centerHome === null) return direction * stroke.total;

    // needed 贴近 0 仅出现于货格正对叉中心的退化布局（真实货格恒在叉侧向），回退全行程保持旧语义
    const needed = direction * (Vector3.Dot(cell.supportPosition, forkAxis) - centerHome);
    if (!Number.isFinite(needed) || needed <= 0.001) return direction * stroke.total;
    return direction * needed;
  }

  /**
   * 夹抱式（声明 cargoPlatformNodes）伸出行程：货叉尖端（二段叉模型沿伸出方向的最远端，
   * 左右取相反端点）推进到货格远端面 + 夹抱咬合深度（dataDriven.motion.fork.clampEngage，默认 0.05m）即停。
   * 行程完全由货格几何决定（cellSize.width 在货叉轴上的投影），不依赖货箱异步加载与包围盒测量。
   * 货格紧邻叉尖时只需微伸（不再回退全行程）；叉节点缺失时返回 null 走原中心对标链路。
   */
  private resolveStackerClampForkTipTarget(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    direction: number,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 },
  ): number | null {
    if (!this.resolveStackerCargoPlatformAnchor(model)) return null;
    const forkAxis = getModelAxis(model.root, readStackerMotionAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? [], 'fork'));
    const projected = getNodesProjectedBounds(this.resolveForkAnchorNodes(model, side), forkAxis);
    if (!projected) return null;
    const state = model.stackerTelemetry;
    const offset = side === 'front' ? state.frontForkOffset : state.backForkOffset;
    // 收回态叉尖投影 = 当前叉尖减去当前伸出位移（叉整体刚性平移）
    const tipNow = direction > 0 ? projected.max : projected.min;
    const tipHome = tipNow - offset;
    const engage = this.readStackerDataDrivenNumber(model, ['motion', 'fork', 'clampEngage'])
      ?? STACKER_CLAMP_FORK_ENGAGE_METERS;
    // 目标投影 = 货格中心 + 沿伸出方向的货格半深 + 咬合深度（叉尖到货格远端面外 engage 处）。
    // 货格局部 Z 为排深方向，按其在货叉轴上的投影换算世界半深。
    const locatorDepthAxis = getModelAxis(cell.locator.root, 'z');
    const cellDepthHalf = (cell.locator.cellSize.width / 2) * Math.abs(Vector3.Dot(locatorDepthAxis, forkAxis));
    // 与收回态叉尖的差值即带符号目标行程（无需再乘 direction——差值自身符号已表示伸缩方向）。
    const signed = Vector3.Dot(cell.supportPosition, forkAxis) + direction * (cellDepthHalf + engage) - tipHome;
    if (!Number.isFinite(signed)) return null;
    return signed;
  }

  /** 单侧货叉几何行程：一段/二段节点沿货叉轴的实测长度，仅作无货格时的默认全行程回退，不再钳位；缓存于遥测状态。 */
  private getStackerForkStroke(model: ModelRuntimeEntry, side: StackerForkSide): StackerForkReachConfig {
    const state = model.stackerTelemetry;
    const cached = side === 'front' ? state.frontForkStroke : state.backForkStroke;
    if (cached) return cached;

    const groups = this.findStackerForkNodeGroups(model);
    const forkAxis = getModelAxis(model.root, readStackerMotionAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? [], 'fork'));
    const measure = (nodes: TransformNode[]): number => {
      const projected = getNodesProjectedBounds(nodes, forkAxis);
      return projected ? Math.max(0, projected.max - projected.min) : 0;
    };
    const stageOneNodes = side === 'front' ? groups.frontStageOneNodes : groups.backStageOneNodes;
    const stageTwoNodes = side === 'front' ? groups.frontStageTwoNodes : groups.backStageTwoNodes;
    const allNodes = side === 'front' ? groups.frontNodes : groups.backNodes;
    const stageOne = stageOneNodes.length > 0 ? measure(stageOneNodes) : measure(allNodes);
    const stageTwo = measure(stageTwoNodes);
    const stroke: StackerForkReachConfig = { stageOne, stageTwo, total: stageOne + stageTwo };
    if (side === 'front') state.frontForkStroke = stroke;
    else state.backForkStroke = stroke;
    return stroke;
  }

  /** 将货叉总偏移均分到一段/二段：一段远端停在总行程一半处，二段直达最终行程；不按模型叉长钳位，允许悬空。 */
  private splitForkOffset(offset: number): StackerForkOffsetParts {
    const direction = Math.sign(offset) || 1;
    const absoluteOffset = Math.abs(offset);
    const stageOneDistance = absoluteOffset / 2;
    const stageTwoDistance = absoluteOffset - stageOneDistance;

    return {
      totalOffset: absoluteOffset * direction,
      stageOneOffset: stageOneDistance * direction,
      stageTwoOffset: stageTwoDistance * direction,
      activeStage: stageTwoDistance > 0.001 ? 2 : (stageOneDistance > 0.001 ? 1 : 0),
    };
  }

  /** 根据前叉/后叉托盘条码驱动货物：取货时随叉运动，放货时进入目标定位线框。command 为已解析的有效值。 */
  private applyStackerCargoMotion(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    targetLocator: LocatorRuntimeEntry | null,
    targetPosition: Vector3 | null,
    deltaSeconds: number,
    frontCommand: number | null,
    backCommand: number | null,
  ): void {
    this.applyStackerForkCargoMotion(model, snapshot, targetLocator, targetPosition, 'front', deltaSeconds, frontCommand);
    this.applyStackerForkCargoMotion(model, snapshot, targetLocator, targetPosition, 'back', deltaSeconds, backCommand);
  }

  /**
   * 单侧货叉的货物状态机：command 决定取/放阶段；取货货物在伸叉开始瞬间于当前货格刷出，
   * 货叉伸出到位（伸叉动画完结）执行绑定/解绑；伸出窗口结束（收叉阶段）但叉未达计算行程时
   * 每帧按到达动作点幂等重试绑定/解绑，避免放货货物随叉带回。
   * command 为已解析的有效值（mode==4 时为 signalBits 锁存合成）：1 取货中 / 2 取货完成 / 3、4 放货中 / 5 放货完成；
   * 完成确认值（2/5）可能缺失，完成逻辑统一在离开对应 command 相位时执行（completeStackerCargoOnPhaseExit）。
   */
  private applyStackerForkCargoMotion(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    targetLocator: LocatorRuntimeEntry | null,
    targetPosition: Vector3 | null,
    side: StackerForkSide,
    deltaSeconds: number,
    command: number | null,
  ): void {
    const state = model.stackerTelemetry;
    const movement = readIntegerField(snapshot.fields, side === 'front' ? 'front_movement_z' : 'back_movement_z');
    // mode==4 放货站台交接延后到收叉完毕（signalBits 锁存相位没有可靠的 command 5 时序，
    // 落货当场交付会让 conveyor 在货叉尚未退出时就把货拉走）
    const deferPlatformHandoff = readIntegerField(snapshot.fields, 'mode') === 4;

    const forcedPlaceDone = side === 'front' ? state.frontForcedPlaceDone : state.backForcedPlaceDone;
    if (!snapshot.faulted && !forcedPlaceDone) {
      // 取货伸叉开始瞬间才在当前货格刷出货物并接管该格口渲染；command 1 本身不刷货，
      // 避免货物在设备仍在就位途中时提前出现。cargoKey 保证一次取货只刷一次。
      if (command === 1 && (movement === 1 || movement === 3) && targetLocator && !this.getStackerForkCargoKey(model, side)) {
        this.beginStackerFetch(model, snapshot, targetLocator, targetPosition, side);
      }
      // 放货阶段：未经历取货直接放货（如开机即放货）时叉上补建货物并绑定叉尖；
      // 补建仅限本相位尚未伸叉（伸出标记为空）：伸叉后落货交接会摘除 cargoKey，
      // 此时再补建会在叉上刷出第二个货物，与站台上的交接货物重叠；
      // 同时接管目标格口渲染使其保持为空，货物全程由 stacker 渲染；
      // 放货途中随当前货格重算排号，落货解绑后固定供完成阶段同步
      if ((command === 3 || command === 4) && targetLocator) {
        const placeExtendSeen = side === 'front' ? state.frontLastMovementZ !== null : state.backLastMovementZ !== null;
        if (!this.getStackerForkCargoKey(model, side) && !placeExtendSeen) {
          this.beginStackerPlaceWithCargo(model, snapshot, side);
        }
        const frontX = readIntegerField(snapshot.fields, 'front_x');
        const frontY = readIntegerField(snapshot.fields, 'front_y');
        const previousPlaceTarget = side === 'front' ? state.frontCargoPlaceTarget : state.backCargoPlaceTarget;
        // 放货期间跟踪当前目标格，解绑后由状态保留供完成阶段使用。
        const placeTarget: SlotPlaceTarget | null = frontX !== null && frontY !== null
          ? {
              locator: targetLocator,
              column: frontX,
              layer: frontY,
              supportPosition: targetPosition,
              retainCargo: targetLocator.retainCargo === true,
            }
          : null;
        if (side === 'front') state.frontCargoPlaceTarget = placeTarget;
        else state.backCargoPlaceTarget = placeTarget;
        // 夹抱式已绑定货物随放货相位更新滑移目标格（放货伸出时货物被拨指推到该格）。
        // 跳变保护：取货携带转场的中转帧（货叉部分伸出且本帧无伸出指令）不得覆盖取货滑移参数，
        // 否则货物会被拉回中转格口；放货伸出指令生效（targetOffset 非零）时持续更新目标格与行程。
        const boundForSlide = side === 'front' ? state.frontCargoBoundToFork : state.backCargoBoundToFork;
        const placeLocatorChanged = previousPlaceTarget?.locator.entityId !== placeTarget?.locator.entityId;
        if (boundForSlide && placeLocatorChanged) {
          if (side === 'front') state.frontCargoFetchRow = null;
          else state.backCargoFetchRow = null;
        }
        const slideExists = side === 'front' ? state.frontCargoClampSlide !== null : state.backCargoClampSlide !== null;
        const offsetNow = side === 'front' ? state.frontForkOffset : state.backForkOffset;
        const targetOffsetNow = side === 'front' ? state.frontForkTargetOffset : state.backForkTargetOffset;
        const slidingOut = Math.abs(targetOffsetNow) > 1e-6;
        if (boundForSlide && placeTarget && (!slideExists || slidingOut || Math.abs(offsetNow) < 0.02)) {
          this.setupStackerCargoClampSlide(model, side, placeTarget.supportPosition);
        }
        // 设备内置站台不是货架格口：不得解析 fetch 排号，否则会跳过站台货物交接。
        if (this.context.isConveyorPlatformLocator?.(targetLocator.entityId) === true
          || this.context.isRgvNlPlatformLocator?.(targetLocator.entityId) === true) {
          if (side === 'front') state.frontCargoFetchRow = null;
          else state.backCargoFetchRow = null;
        } else {
          const lockedRow = side === 'front' ? state.frontCargoFetchRow : state.backCargoFetchRow;
          if (lockedRow === null) {
            const fetchRow = frontX !== null && frontY !== null
              ? this.host.suppressFetchCellForLocator(targetLocator, frontX, frontY)
              : this.host.resolveFetchDriveRowForLocator(targetLocator);
            if (side === 'front') state.frontCargoFetchRow = fetchRow;
            else state.backCargoFetchRow = fetchRow;
          }
        }
      }
      // 伸叉动画完结（偏移到达目标行程）：取货阶段绑定货物上叉，放货阶段解绑落入箱位
      if (!state.forkCatchUp && this.isStackerForkFullyExtended(model, side)) {
        if (command === 1 || command === 2) this.bindStackerCargo(model, side);
        else if (command === 3 || command === 4) this.unbindStackerCargo(model, targetLocator, targetPosition, side, deferPlatformHandoff);
      }
      // 收叉阶段补齐：伸出窗口结束（伸 1/3 → 收 2/4）但叉未达计算行程时，上面的到位判定永不触发；
      // 收叉期间每帧按到达动作点重试绑定/解绑（两者幂等：已绑定/已解绑直接早退），
      // 覆盖伸出窗口短于计算行程、首条收叉消息丢失、收叉首帧恰逢库位上报抖动解析失败等情形；
      // 伸出标记只在伸出（1/3）时写入，收叉（2/4）与停止（0）帧均不覆盖，保证重试在整个收叉阶段有效
      const lastMovement = side === 'front' ? state.frontLastMovementZ : state.backLastMovementZ;
      const extendSeen = lastMovement === 1 || lastMovement === 3;
      const retracting = movement === 2 || movement === 4;
      if (!state.forkCatchUp && extendSeen && retracting) {
        if (command === 1 || command === 2) this.bindStackerCargo(model, side);
        else if (command === 3 || command === 4) this.unbindStackerCargo(model, targetLocator, targetPosition, side, deferPlatformHandoff);
      }
      // mode==4 延后交接的收叉停止边沿：上一帧在收叉、本帧货叉停止即视为收叉完毕，当场交付站台滞留货；
      // 收叉动画完结（锁存清除）路径由 completeStackerPlace 相位退出兜底交付，两者幂等；
      // 边沿判定必须用逐帧原始值（frontLastMovementZ 是粘性伸出标记，不记录收叉）
      const pendingLocatorId = side === 'front' ? state.frontCargoPendingPlatformLocatorId : state.backCargoPendingPlatformLocatorId;
      const prevRawMovement = side === 'front' ? state.frontPrevRawMovementZ : state.backPrevRawMovementZ;
      if (pendingLocatorId !== null && (prevRawMovement === 2 || prevRawMovement === 4) && movement === 0) {
        const pendingCargoKey = this.getStackerForkCargoKey(model, side);
        if (pendingCargoKey && this.context.placeCargoIntoConveyorPlatform(pendingLocatorId, pendingCargoKey)) {
          const forkOffsetNow = side === 'front' ? state.frontForkOffset : state.backForkOffset;
          if (Math.abs(forkOffsetNow) > 1e-4) {
            if (side === 'front') state.frontLastPlacedPlatformLocatorId = pendingLocatorId;
            else state.backLastPlacedPlatformLocatorId = pendingLocatorId;
          }
        }
      }
    }

    this.updateStackerCargoPose(model, snapshot, side, deltaSeconds);

    if (side === 'front') {
      state.frontLastCommand = command;
      if (movement === 1 || movement === 3) state.frontLastMovementZ = movement;
      state.frontPrevRawMovementZ = movement;
    } else {
      state.backLastCommand = command;
      if (movement === 1 || movement === 3) state.backLastMovementZ = movement;
      state.backPrevRawMovementZ = movement;
    }
  }

  /** 货叉是否已伸出到目标行程（伸叉动画完结）；目标行程为零视为未在伸出，留 2cm 到位余量。 */
  private isStackerForkFullyExtended(model: ModelRuntimeEntry, side: StackerForkSide): boolean {
    const state = model.stackerTelemetry;
    const target = side === 'front' ? state.frontForkTargetOffset : state.backForkTargetOffset;
    if (Math.abs(target) < 0.001) return false;
    const forkOffset = side === 'front' ? state.frontForkOffset : state.backForkOffset;
    return Math.abs(forkOffset) >= Math.abs(target) - 0.02;
  }

  /** 取货初始化（伸叉开始瞬间触发）：在当前货格支撑位创建货物并抑制该格口 fetch 渲染，货物暂留货格等待伸叉到位绑定。 */
  private beginStackerFetch(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    targetLocator: LocatorRuntimeEntry | null,
    targetPosition: Vector3 | null,
    side: StackerForkSide,
  ): void {
    const state = model.stackerTelemetry;
    // 同侧旧货物（含 fetch 保留中的滞留项）先销毁，避免新任务复用到已交接的货物
    this.disposeStackerCargoByKey(this.getStackerCargoKey(model.assetCode, side));
    this.clearStackerForkCargoState(model, side);

    // 触发方已保证当前货格存在；防御空指针直接返回
    if (!targetLocator) return;

    const isRgvNlPlatform = this.context.isRgvNlPlatformLocator?.(targetLocator.entityId) === true;
    if (side === 'front') state.frontFetchPlatformLocatorId = isRgvNlPlatform ? targetLocator.entityId : null;
    else state.backFetchPlatformLocatorId = isRgvNlPlatform ? targetLocator.entityId : null;

    this.getOrCreateStackerCargo(model.assetCode, side);
    const frontX = readIntegerField(snapshot.fields, 'front_x');
    const frontY = readIntegerField(snapshot.fields, 'front_y');
    // 内置货格留存货物优先：按当前格口接管留在货架上的同一货物实例。
    const retained = frontX !== null && frontY !== null
      ? takeRetainedSlotCargo(this.state, targetLocator.entityId, frontX, frontY)
      : null;
    if (retained) {
      this.finalizeAdoptedStackerCargo(model, snapshot, side, retained);
    } else {
      // 目标是 conveyor 站台（内置 1×1 货格）：无视 task 直接接管该 conveyor 的滞留持货；
      // 未命中（普通库位/对方无货）回退按 task 全局接管或自建。
      const platformAdopted = this.context.adoptConveyorPlatformCargo(targetLocator.entityId, model.assetCode);
      if (platformAdopted) {
        this.finalizeAdoptedStackerCargo(model, snapshot, side, platformAdopted);
      } else {
        this.adoptOrCreateStackerCargo(model, snapshot, side);
      }
    }
    // 抑制源格口 fetch 渲染（货物改由 stacker 渲染）；取货不留存排号，fetch 单排同步不由取货完成触发
    if (frontX !== null && frontY !== null) {
      this.host.suppressFetchCellForLocator(targetLocator, frontX, frontY);
      // 接管留存货物后解除该格的持久抑制：瞬态抑制已就位，不会闪出旧 fetch 记录
      if (retained) this.host.releaseRetainedFetchCellForLocator?.(targetLocator, frontX, frontY);
    }
    const holdPosition = this.resolveCellCargoHoldPosition(targetLocator, targetPosition);
    const holdPose = getNodeWorldPosePreservingMirror(targetLocator.root);
    // 接管货保持来货世界朝向（交接只平移）；fresh 刷出取货物模板自身朝向（世界恒等），不继承货格/机体旋转
    const holdRotation = this.state.stackerCargoMeshes.get(this.getStackerCargoKey(model.assetCode, side))?.lockedWorldRotation
      ?? createCargoSpawnWorldRotation();
    if (side === 'front') {
      state.frontCargoKey = this.getStackerCargoKey(model.assetCode, side);
      state.frontCargoHoldPosition = holdPosition;
      state.frontCargoHoldRotation = holdRotation;
      state.frontCargoHoldScaling = holdPose.scaling;
    } else {
      state.backCargoKey = this.getStackerCargoKey(model.assetCode, side);
      state.backCargoHoldPosition = holdPosition;
      state.backCargoHoldRotation = holdRotation;
      state.backCargoHoldScaling = holdPose.scaling;
    }
  }

  /** 直接进入放货流程时补建叉上货物：初始即绑定货物锚点（挂槽携带：货物底面 = 锚点 − 竖直间隙；锚点默认叉顶面，夹抱式模型按 dataDriven.motion.cargoPlatformNodes 声明锚定载货台面），与取货锁存偏移一致，落货零跳变），等待伸叉到位后解绑落入目标箱位。 */
  private beginStackerPlaceWithCargo(model: ModelRuntimeEntry, snapshot: StackerTelemetrySnapshot, side: StackerForkSide): void {
    this.disposeStackerCargoByKey(this.getStackerCargoKey(model.assetCode, side));
    this.clearStackerForkCargoState(model, side);
    this.getOrCreateStackerCargo(model.assetCode, side);
    this.adoptOrCreateStackerCargo(model, snapshot, side);
    const state = model.stackerTelemetry;
    const cargoKey = this.getStackerCargoKey(model.assetCode, side);
    const slotOffset = getModelAxis(model.root, 'y').scale(-this.resolveStackerCargoGapY(model));
    if (side === 'front') {
      state.frontCargoKey = cargoKey;
      state.frontCargoBoundToFork = true;
      state.frontCargoBindOffset = slotOffset;
    } else {
      state.backCargoKey = cargoKey;
      state.backCargoBoundToFork = true;
      state.backCargoBindOffset = slotOffset;
    }
    const placeTarget = side === 'front' ? state.frontCargoPlaceTarget : state.backCargoPlaceTarget;
    this.setupStackerCargoClampSlide(model, side, placeTarget?.supportPosition ?? null);
  }

  /** 伸叉结束，货物绑定到叉尖，之后随货叉一同运动；绑定瞬间锁定货物当前世界朝向（货叉托举不改变货物姿态）。
   *  货叉插入货槽而非从底部托起：绑定时锁存「持货位 − 叉面锚点」偏移，货物保持原位零跳变，
   *  随叉运动期间偏移保持，目的地放货落位时同源抵消（源/目的货格几何一致即无残余差）。 */
  private bindStackerCargo(model: ModelRuntimeEntry, side: StackerForkSide): void {
    const state = model.stackerTelemetry;
    const cargoKey = this.getStackerForkCargoKey(model, side);
    if (!cargoKey) return;
    const carriedRotation = this.state.stackerCargoMeshes.get(cargoKey)?.root.rotationQuaternion?.clone() ?? null;
    if (side === 'front') {
      if (state.frontCargoBoundToFork) return;
      state.frontCargoBindOffset = state.frontCargoHoldPosition
        ? state.frontCargoHoldPosition.subtract(this.getStackerForkCargoPosition(model, side))
        : null;
      if (state.frontCargoHoldPosition) this.setupStackerCargoClampSlide(model, side, state.frontCargoHoldPosition);
      state.frontCargoBoundToFork = true;
      state.frontCargoHoldPosition = null;
      state.frontCargoHoldRotation = carriedRotation ?? state.frontCargoHoldRotation;
      state.frontCargoHoldScaling = null;
    } else {
      if (state.backCargoBoundToFork) return;
      state.backCargoBindOffset = state.backCargoHoldPosition
        ? state.backCargoHoldPosition.subtract(this.getStackerForkCargoPosition(model, side))
        : null;
      if (state.backCargoHoldPosition) this.setupStackerCargoClampSlide(model, side, state.backCargoHoldPosition);
      state.backCargoBoundToFork = true;
      state.backCargoHoldPosition = null;
      state.backCargoHoldRotation = carriedRotation ?? state.backCargoHoldRotation;
      state.backCargoHoldScaling = null;
    }
  }

  /**
   * 放货伸叉结束，货物解绑并留在目标箱位支撑位，货叉随后空收。
   * 落货保持搬运朝向（货叉托举/放下均不改变货物姿态）：优先沿用绑定时锁定的朝向，
   * 其次取货物当前世界朝向，最后回退货格朝向；缩放不取货格镜像，避免与保留朝向错配。
   * 非 fetch 的 conveyor 站台目标：mode==4 时交接延后到收叉完毕（登记待交接站台，由收叉停止边沿
   * 或相位退出兜底交付），其余模式在落货当场交接给 conveyor 继续流转，不等 command 5；
   * 交接被拒（对方已有货等）保持原位，command 5 走原销毁路径。
   */
  private unbindStackerCargo(
    model: ModelRuntimeEntry,
    targetLocator: LocatorRuntimeEntry | null,
    targetPosition: Vector3 | null,
    side: StackerForkSide,
    deferPlatformHandoff = false,
  ): void {
    const state = model.stackerTelemetry;
    const cargoKey = this.getStackerForkCargoKey(model, side);
    if (!cargoKey || !targetLocator) return;
    const bound = side === 'front' ? state.frontCargoBoundToFork : state.backCargoBoundToFork;
    if (!bound) return;
    const holdPosition = this.resolveCellCargoHoldPosition(targetLocator, targetPosition);
    const holdPose = getNodeWorldPosePreservingMirror(targetLocator.root);
    const currentRotation = this.state.stackerCargoMeshes.get(cargoKey)?.root.rotationQuaternion?.clone() ?? null;
    if (side === 'front') {
      state.frontCargoBoundToFork = false;
      state.frontCargoBindOffset = null;
      state.frontCargoHoldPosition = holdPosition;
      state.frontCargoHoldRotation = state.frontCargoHoldRotation ?? currentRotation ?? holdPose.rotation;
      state.frontCargoHoldScaling = null;
    } else {
      state.backCargoBoundToFork = false;
      state.backCargoBindOffset = null;
      state.backCargoHoldPosition = holdPosition;
      state.backCargoHoldRotation = state.backCargoHoldRotation ?? currentRotation ?? holdPose.rotation;
      state.backCargoHoldScaling = null;
    }

    const fetchRow = side === 'front' ? state.frontCargoFetchRow : state.backCargoFetchRow;
    const placeTarget = side === 'front' ? state.frontCargoPlaceTarget : state.backCargoPlaceTarget;
    if (placeTarget?.retainCargo === true) {
      // 留存格口：只落到目标支撑位，不再尝试 conveyor 站台交接（留存优先于平台接手）。
      const cargo = this.state.stackerCargoMeshes.get(cargoKey);
      if (cargo) {
        const rotation = (side === 'front' ? state.frontCargoHoldRotation : state.backCargoHoldRotation)
          ?? currentRotation ?? holdPose.rotation;
        this.host.setGeneratedCargoRootPose(cargo, holdPosition, rotation, null);
        cargo.handoff = null;
      }
    } else if (fetchRow === null) {
      // 货物网格位姿落后叉状态一帧：交接前对齐到持货位，
      // 否则 conveyor 交接插值以滞后位姿起步，放货后多出一段本不存在的滑行动画
      const cargo = this.state.stackerCargoMeshes.get(cargoKey);
      if (cargo) {
        const rotation = (side === 'front' ? state.frontCargoHoldRotation : state.backCargoHoldRotation)
          ?? currentRotation ?? holdPose.rotation;
        this.host.setGeneratedCargoRootPose(cargo, holdPosition, rotation, null);
      }
      if (deferPlatformHandoff) {
        // mode==4：登记待交接站台，收叉完毕（收叉停止边沿/相位退出兜底）才交付
        if (side === 'front') state.frontCargoPendingPlatformLocatorId = targetLocator.entityId;
        else state.backCargoPendingPlatformLocatorId = targetLocator.entityId;
      } else {
        if (this.context.placeCargoIntoConveyorPlatform(targetLocator.entityId, cargoKey)) {
          const forkOffsetNow = side === 'front' ? state.frontForkOffset : state.backForkOffset;
          if (Math.abs(forkOffsetNow) > 1e-4) {
            if (side === 'front') state.frontLastPlacedPlatformLocatorId = targetLocator.entityId;
            else state.backLastPlacedPlatformLocatorId = targetLocator.entityId;
          }
        }
      }
    }
  }

  /**
   * command 相位离开边沿收尾：取/放完成确认值（2/5）可能缺失，统一在离开取货（1）/放货（3、4）
   * 相位时执行原确认值逻辑；正常路径（1→2、3/4→5）边沿时刻与原确认值边沿一致，行为不变。
   * 传入的是有效 command（mode==4 时为 signalBits 锁存合成的虚拟值），不受 faulted 门控：
   * 纯状态簿记，且故障恰好跨越跳变时仍要收尾，避免货物状态滞留。
   */
  private completeStackerCargoOnPhaseExit(
    model: ModelRuntimeEntry,
    command: number | null,
    cell: { locator: LocatorRuntimeEntry; supportPosition: Vector3 } | null,
    side: StackerForkSide,
  ): void {
    const state = model.stackerTelemetry;
    const lastCommand = side === 'front' ? state.frontLastCommand : state.backLastCommand;
    if (lastCommand === 1 && command !== 1) {
      this.completeStackerFetch(model, side);
      // 相位结束清零伸出标记，避免上一任务的伸出记录串到下一任务的收叉补齐（如放货行程中 mz=2 被误判）
      if (side === 'front') state.frontLastMovementZ = null;
      else state.backLastMovementZ = null;
      return;
    }
    if ((lastCommand === 3 || lastCommand === 4) && command !== 3 && command !== 4) {
      this.completeStackerPlace(model, cell?.locator ?? null, cell?.supportPosition ?? null, side);
      if (side === 'front') state.frontLastMovementZ = null;
      else state.backLastMovementZ = null;
    }
  }

  /** 取货完成：兜底绑定后交还源库位；fetch 单排同步不在此触发。 */
  private completeStackerFetch(model: ModelRuntimeEntry, side: StackerForkSide): void {
    if (!this.getStackerForkCargoKey(model, side)) return;
    this.bindStackerCargo(model, side);
  }

  /**
   * 放货完成：开启「留存货物」的内置货格把货物移入共享留存表，等待再次取货；
   * 其余 fetch 库位保留至单排同步响应后销毁，非 fetch 库位立即销毁；conveyor 站台交接在落货时（mode==4 延后到收叉完毕）完成。
   */
  private completeStackerPlace(
    model: ModelRuntimeEntry,
    targetLocator: LocatorRuntimeEntry | null,
    targetPosition: Vector3 | null,
    side: StackerForkSide,
  ): void {
    const cargoKey = this.getStackerForkCargoKey(model, side);
    if (!cargoKey) return;
    this.unbindStackerCargo(model, targetLocator, targetPosition, side);

    const state = model.stackerTelemetry;
    const fetchRow = side === 'front' ? state.frontCargoFetchRow : state.backCargoFetchRow;
    const placeTarget = side === 'front' ? state.frontCargoPlaceTarget : state.backCargoPlaceTarget;
    if (placeTarget?.retainCargo === true) {
      this.retainStackerCargoAtSlot(model, cargoKey, placeTarget, targetPosition, side);
    } else if (this.host.keepCargoForFetchRowSync(fetchRow, model.assetCode, side)) {
      this.host.handleFetchRowSync(fetchRow as number);
    } else if (fetchRow === null) {
      // mode==4 延后交接兜底：收叉动画完结（锁存清除）即相位退出，当场补交付站台滞留货；
      // 交付成功不销毁，被拒（对方已有货等）保持原销毁路径
      const pendingLocatorId = side === 'front' ? state.frontCargoPendingPlatformLocatorId : state.backCargoPendingPlatformLocatorId;
      if (pendingLocatorId !== null && this.context.placeCargoIntoConveyorPlatform(pendingLocatorId, cargoKey)) {
        const forkOffsetNow = side === 'front' ? state.frontForkOffset : state.backForkOffset;
        if (Math.abs(forkOffsetNow) > 1e-4) {
          if (side === 'front') state.frontLastPlacedPlatformLocatorId = pendingLocatorId;
          else state.backLastPlacedPlatformLocatorId = pendingLocatorId;
        }
        this.clearStackerForkCargoState(model, side);
        return;
      }
      this.disposeStackerCargoByKey(cargoKey);
    }
    this.clearStackerForkCargoState(model, side);
  }

  /** 把货物留在目标格口：强制落到支撑位、移出本机货物表、登记共享留存表并持久抑制该格 fetch 渲染。 */
  private retainStackerCargoAtSlot(
    model: ModelRuntimeEntry,
    cargoKey: string,
    placeTarget: SlotPlaceTarget,
    targetPosition: Vector3 | null,
    side: StackerForkSide,
  ): void {
    const state = model.stackerTelemetry;
    const cargo = this.state.stackerCargoMeshes.get(cargoKey);
    if (!cargo) return;
    const holdPosition = side === 'front' ? state.frontCargoHoldPosition : state.backCargoHoldPosition;
    const holdRotation = side === 'front' ? state.frontCargoHoldRotation : state.backCargoHoldRotation;
    const holdScaling = side === 'front' ? state.frontCargoHoldScaling : state.backCargoHoldScaling;
    const position = targetPosition ?? holdPosition ?? placeTarget.supportPosition;
    const rotation = holdRotation ?? cargo.root.rotationQuaternion ?? createCargoSpawnWorldRotation();
    if (position) this.host.setGeneratedCargoRootPose(cargo, position, rotation, holdScaling);
    // 留存货物保持静止，不保留跨设备交接插值，避免停止更新后冻结在半途。
    cargo.handoff = null;

    this.state.stackerCargoMeshes.delete(cargoKey);
    const key = createRetainedSlotCargoKey(placeTarget.locator.entityId, placeTarget.column, placeTarget.layer);
    const existing = this.state.slotRetainedCargoMeshes.get(key);
    if (existing && existing.cargo !== cargo) this.disposeStackerCargo(existing.cargo);
    const fetchRow = side === 'front' ? state.frontCargoFetchRow : state.backCargoFetchRow;
    this.state.slotRetainedCargoMeshes.set(key, {
      locatorEntityId: placeTarget.locator.entityId,
      column: placeTarget.column,
      layer: placeTarget.layer,
      rowNumber: fetchRow,
      cargo,
    });
    if (fetchRow !== null) {
      this.host.retainFetchCellForLocator?.(placeTarget.locator, placeTarget.column, placeTarget.layer);
      this.host.handleFetchRowSync(fetchRow);
    }
  }

  /** 每帧刷新货物外观与位姿：绑定跟随叉尖 + 绑定锁存偏移，未绑定静止于箱位支撑位；朝向取锁定的世界朝向，未锁定（fresh 刷出）取货物模板自身朝向。 */
  private updateStackerCargoPose(model: ModelRuntimeEntry, snapshot: StackerTelemetrySnapshot, side: StackerForkSide, deltaSeconds: number): void {
    const cargoKey = this.getStackerForkCargoKey(model, side);
    if (!cargoKey) return;
    const cargo = this.state.stackerCargoMeshes.get(cargoKey);
    if (!cargo) return;

    const state = model.stackerTelemetry;
    const bound = side === 'front' ? state.frontCargoBoundToFork : state.backCargoBoundToFork;
    const bindOffset = side === 'front' ? state.frontCargoBindOffset : state.backCargoBindOffset;
    const holdPosition = side === 'front' ? state.frontCargoHoldPosition : state.backCargoHoldPosition;
    const holdRotation = side === 'front' ? state.frontCargoHoldRotation : state.backCargoHoldRotation;
    const holdScaling = side === 'front' ? state.frontCargoHoldScaling : state.backCargoHoldScaling;

    this.host.syncGeneratedCargoVisual(
      cargo, 'stacker', snapshot, this.host.resolveCargoGeneratorForModel(model), model.entitySnapshot?.id ?? '',
    );
    let targetPosition: Vector3;
    if (bound || !holdPosition) {
      const clampSlide = bound && bindOffset
        ? (side === 'front' ? state.frontCargoClampSlide : state.backCargoClampSlide)
        : null;
      const forkOffset = side === 'front' ? state.frontForkOffset : state.backForkOffset;
      if (clampSlide) {
        // 夹抱式：货物在货叉收回位与格口之间随货叉伸出比例滑移（收叉回零精确停在收回位中心）
        targetPosition = this.resolveStackerClampSlidePosition(model, side, clampSlide, forkOffset);
      } else {
        const forkPosition = this.getStackerForkCargoPosition(model, side);
        targetPosition = bound && bindOffset ? forkPosition.add(bindOffset) : forkPosition;
      }
    } else {
      targetPosition = holdPosition;
    }
    const targetRotation = holdRotation ?? cargo.lockedWorldRotation ?? createCargoSpawnWorldRotation();
    // 跨设备接管的货物从原世界位姿插值接入本机锚点，目标位姿每帧动态追踪（如叉尖随叉移动）
    const pose = resolveCargoHandoffPose(cargo, targetPosition, targetRotation, deltaSeconds);
    this.host.setGeneratedCargoRootPose(cargo, pose.position, pose.rotation, bound ? null : holdScaling);
  }

  /** 货叉（锚点叉节点）当前世界中心减去当前伸缩量，即收回原位中心（随大车走行/升降实时）；叉节点缺失时返回 null。 */
  private resolveStackerForkHomeCenter(model: ModelRuntimeEntry, side: StackerForkSide): Vector3 | null {
    const forkAxis = getModelAxis(model.root, readStackerMotionAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? [], 'fork'));
    const bounds = getNodesWorldBounds(this.resolveForkAnchorNodes(model, side));
    if (!bounds) return null;
    const center = bounds.minimum.add(bounds.maximum).scale(0.5);
    const offset = side === 'front' ? model.stackerTelemetry.frontForkOffset : model.stackerTelemetry.backForkOffset;
    return center.subtract(forkAxis.scale(offset));
  }

  /** 读取载货台面锚点（世界）：包围盒中心与顶面在模型竖直轴上的投影；未声明 cargoPlatformNodes 或解析不到时返回 null。 */
  private resolveStackerCargoPlatformAnchor(model: ModelRuntimeEntry): { center: Vector3; top: number } | null {
    const upAxis = getModelAxis(model.root, 'y');
    const platformNodes = this.resolveStackerCargoPlatformNodes(model);
    if (platformNodes.length === 0) return null;
    const platformBounds = getNodesWorldBounds(platformNodes);
    if (!platformBounds) return null;
    const center = platformBounds.minimum.add(platformBounds.maximum).scale(0.5);
    const top = projectWorldBoundsOntoAxis(platformBounds, upAxis).max;
    return { center, top };
  }

  /**
   * 叉上货物锚点：夹抱式模型声明 dataDriven.motion.cargoPlatformNodes 时，水平仍取货叉锚点中心
   * （货叉收回位中心即视觉上正确的载货停位中心，与叉托式一致），竖直改落载货台面顶面
   * （cargoPlatformNodes 只覆盖竖直参照）；已绑定货物的实际位姿走滑移插值（resolveStackerClampSlidePosition），
   * 收叉回零时精确停在收回位中心（与几何解算伸出行程的误差无关）。
   * 未声明保持叉顶面锚定（叉托式）。竖直间隙已计入升降瞄准基点，锚点不再叠加，避免绑定瞬间二次偏移。
   */
  private getStackerForkCargoPosition(model: ModelRuntimeEntry, side: StackerForkSide): Vector3 {
    const upAxis = getModelAxis(model.root, 'y');
    const nodes = this.resolveForkAnchorNodes(model, side);
    const bounds = getNodesWorldBounds(nodes);
    if (!bounds) return model.root.getAbsolutePosition();

    const center = bounds.minimum.add(bounds.maximum).scale(0.5);
    const platformTop = this.resolveStackerCargoPlatformAnchor(model)?.top;
    if (platformTop !== undefined) {
      return center.add(upAxis.scale(platformTop - Vector3.Dot(center, upAxis)));
    }
    const topOffset = projectWorldBoundsOntoAxis(bounds, upAxis).max - Vector3.Dot(center, upAxis);
    return center.add(upAxis.scale(topOffset));
  }

  /**
   * 夹抱式绑定货物的滑移位姿：货物在「货叉收回位中心（随大车走行/升降实时）」与格口位之间按货叉伸出比例插值，
   * 竖直落在载货台面顶面。绑定瞬间比例=1（货物在格口，零跳变），收叉回零比例=0（货物精确停在收回位中心，
   * 与几何解算伸出行程的误差无关——退化解算回退全行程也不会带偏停位）；放货伸出比例 0→1，货物被拨指推出到目标格。
   */
  private resolveStackerClampSlidePosition(
    model: ModelRuntimeEntry,
    side: StackerForkSide,
    slide: { cell: Vector3; home: Vector3; reach: number },
    offset: number,
  ): Vector3 {
    const upAxis = getModelAxis(model.root, 'y');
    const homeNow = this.resolveStackerForkHomeCenter(model, side) ?? slide.home;
    const top = this.resolveStackerCargoPlatformAnchor(model)?.top ?? Vector3.Dot(homeNow, upAxis);
    const ratio = Math.abs(slide.reach) > 1e-6 ? offset / slide.reach : 0;
    const center = homeNow.add(slide.cell.subtract(slide.home).scale(ratio));
    return center.add(upAxis.scale(top - Vector3.Dot(center, upAxis)));
  }

  /** 夹抱式货物绑定/放货补建时登记滑移参数；非夹抱式（未声明 cargoPlatformNodes）返回 false，位姿继续走叉面锚点+锁存偏移。reach 有符号（与货叉 offset 同号），两侧取放的比例计算才能一致。 */
  private setupStackerCargoClampSlide(model: ModelRuntimeEntry, side: StackerForkSide, cellPosition: Vector3 | null): boolean {
    if (!this.resolveStackerCargoPlatformAnchor(model)) return false;
    const home = this.resolveStackerForkHomeCenter(model, side);
    if (!home) return false;
    const state = model.stackerTelemetry;
    const offset = side === 'front' ? state.frontForkOffset : state.backForkOffset;
    const targetOffset = side === 'front' ? state.frontForkTargetOffset : state.backForkTargetOffset;
    const reach = Math.abs(targetOffset) > 1e-6
      ? targetOffset
      : (Math.abs(offset) > 1e-6 ? offset : 0);
    const slide = {
      cell: cellPosition ?? home,
      home,
      reach,
    };
    if (side === 'front') state.frontCargoClampSlide = slide;
    else state.backCargoClampSlide = slide;
    return true;
  }

  /** 读取模型脚本 dataDriven.motion.cargoPlatformNodes 声明的载货台面节点；未声明或解析不到时返回空数组，回退叉顶面锚定。 */
  private resolveStackerCargoPlatformNodes(model: ModelRuntimeEntry): TransformNode[] {
    for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
      const names = readStringArrayPath(dataDriven, ['motion', 'cargoPlatformNodes']);
      if (names.length === 0) continue;
      const nodes = findModelNodesByName(model, this.scene, names);
      if (nodes.length > 0) return nodes;
    }

    return [];
  }

  /** 货物锚点/伸出方向/目标行程共用的叉节点选择链：二段优先，回退一段，再回退该侧全部叉节点。 */
  private resolveForkAnchorNodes(model: ModelRuntimeEntry, side: StackerForkSide): TransformNode[] {
    const forkGroups = this.findStackerForkNodeGroups(model);
    const stageTwoNodes = side === 'front' ? forkGroups.frontStageTwoNodes : forkGroups.backStageTwoNodes;
    const stageOneNodes = side === 'front' ? forkGroups.frontStageOneNodes : forkGroups.backStageOneNodes;
    const allNodes = side === 'front' ? forkGroups.frontNodes : forkGroups.backNodes;
    return stageTwoNodes.length > 0 ? stageTwoNodes : (stageOneNodes.length > 0 ? stageOneNodes : allNodes);
  }

  /** 货物竖直间隙（telemetryBinding.stackerCargoGapY，允许负值）：只叠加在升降瞄准基点——叉顶面定位到支撑位 + 间隙，插入货物底部货槽；货物在货格内落位于支撑位，不随间隙移动。 */
  private resolveStackerCargoGapY(model: ModelRuntimeEntry): number {
    return model.telemetryBinding?.stackerCargoGapY ?? 0;
  }

  /** 货格内货物的支撑位：箱位底面中心，与货架/站台自身渲染同源（接管零跳变）；竖直间隙只作用于叉面瞄准（叉插入货槽），不改变货物落位。 */
  private resolveCellCargoHoldPosition(
    targetLocator: LocatorRuntimeEntry,
    targetPosition: Vector3 | null,
  ): Vector3 {
    return targetPosition
      ?? this.context.resolveRgvNlPlatformDockSupportPosition?.(targetLocator.entityId, 0)
      ?? this.getWarehouseLocatorSupportPosition(targetLocator);
  }

  /** 读取某侧货叉当前货物键（JSON.stringify([assetCode, side])），null 表示叉上无货。 */
  private getStackerForkCargoKey(model: ModelRuntimeEntry, side: StackerForkSide): string | null {
    return side === 'front' ? model.stackerTelemetry.frontCargoKey : model.stackerTelemetry.backCargoKey;
  }

  /** 清空某侧货叉的全部货物状态，保留 lastCommand/lastMovementZ 边沿检测基线。 */
  private clearStackerForkCargoState(model: ModelRuntimeEntry, side: StackerForkSide): void {
    const state = model.stackerTelemetry;
    if (side === 'front') {
      state.frontCargoKey = null;
      state.frontCargoBoundToFork = false;
      state.frontCargoBindOffset = null;
      state.frontCargoClampSlide = null;
      state.frontCargoHoldPosition = null;
      state.frontCargoHoldRotation = null;
      state.frontCargoHoldScaling = null;
      state.frontCargoFetchRow = null;
      state.frontCargoPlaceTarget = null;
      state.frontCargoPendingPlatformLocatorId = null;
      return;
    }

    state.backCargoKey = null;
    state.backCargoBoundToFork = false;
    state.backCargoBindOffset = null;
    state.backCargoClampSlide = null;
    state.backCargoHoldPosition = null;
    state.backCargoHoldRotation = null;
    state.backCargoHoldScaling = null;
    state.backCargoFetchRow = null;
    state.backCargoPlaceTarget = null;
    state.backCargoPendingPlatformLocatorId = null;
  }

  /** 按键销毁堆垛机运行时货物，map 中不存在时幂等跳过。 */
  private disposeStackerCargoByKey(key: string): void {
    disposeCargoEntryByKey(this.state.stackerCargoMeshes, key, (cargo) => this.disposeStackerCargo(cargo));
  }

  /**
   * 其他设备凭同一 task 接管本货箱：清理引用该货箱的模型遥测引用后从表中取出（不销毁），
   * 货箱实例交给接管方保持视觉连续；fetch 保留中的滞留货箱无模型引用，同样直接取出。
   */
  detachClaimedCargoByKey(key: string): StackerCargoRuntimeEntry | null {
    const cargo = this.state.stackerCargoMeshes.get(key);
    if (!cargo) return null;
    for (const { model } of this.host.collectModels()) {
      if (model.stackerTelemetry.frontCargoKey === key) this.clearStackerForkCargoState(model, 'front');
      if (model.stackerTelemetry.backCargoKey === key) this.clearStackerForkCargoState(model, 'back');
    }
    this.state.stackerCargoMeshes.delete(key);
    return cargo;
  }

  /** 强制完成锁定解除：mode==4 看 movement_z 归零，其余模式看放货 command 相位退出。 */
  private updateStackerForcedPlaceDone(model: ModelRuntimeEntry, snapshot: StackerTelemetrySnapshot, side: StackerForkSide): void {
    const state = model.stackerTelemetry;
    const doneKey = side === 'front' ? 'frontForcedPlaceDone' : 'backForcedPlaceDone';
    if (!state[doneKey]) return;
    const mode = readIntegerField(snapshot.fields, 'mode');
    const rawMovement = readIntegerField(snapshot.fields, side === 'front' ? 'front_movement_z' : 'back_movement_z');
    const rawCommand = readIntegerField(snapshot.fields, side === 'front' ? 'front_command' : 'back_command');
    const phaseEnded = mode === 4
      ? (rawMovement === 0 || rawMovement === null)
      : (rawCommand !== 3 && rawCommand !== 4);
    if (phaseEnded) state[doneKey] = false;
  }

  /** 目标站台（如 rgv_nl 载货台）提前离开对接位时，立即结束对应堆垛机的放货动作并收回货叉；若有滞留货物则摘除返回给对方带走。 */
  completePlatformDeliveryImmediately(locatorEntityId: string): { completed: boolean; cargo: StackerCargoRuntimeEntry | null } {
    for (const { model } of this.host.collectModels()) {
      if (!model.stackerCapable) continue;
      const state = model.stackerTelemetry;
      if (!state) continue;
      for (const side of ['front', 'back'] as const) {
        const isFront = side === 'front';
        const cargoKey = isFront ? state.frontCargoKey : state.backCargoKey;
        const pendingId = isFront ? state.frontCargoPendingPlatformLocatorId : state.backCargoPendingPlatformLocatorId;
        const placeTargetId = (isFront ? state.frontCargoPlaceTarget : state.backCargoPlaceTarget)?.locator.entityId ?? null;
        const lastPlacedId = isFront ? state.frontLastPlacedPlatformLocatorId : state.backLastPlacedPlatformLocatorId;
        const forkOffset = isFront ? state.frontForkOffset : state.backForkOffset;
        const hasPendingCargo = cargoKey !== null && (pendingId === locatorEntityId || placeTargetId === locatorEntityId);
        const hasActiveFork = Math.abs(forkOffset) > 1e-4 && (
          pendingId === locatorEntityId || placeTargetId === locatorEntityId || lastPlacedId === locatorEntityId
        );
        if (!hasPendingCargo && !hasActiveFork) continue;
        const detachedCargo = hasPendingCargo && cargoKey ? this.detachClaimedCargoByKey(cargoKey) : null;
        if (isFront) {
          state.frontForkOffset = 0;
          state.frontForkTargetOffset = 0;
          state.frontClampPhase = 'done';
          state.frontSignalAction = null;
          state.frontSignalExtended = false;
          state.frontLastMovementZ = 1;
          state.frontLastPlacedPlatformLocatorId = null;
          state.frontForcedPlaceDone = true;
        } else {
          state.backForkOffset = 0;
          state.backForkTargetOffset = 0;
          state.backClampPhase = 'done';
          state.backSignalAction = null;
          state.backSignalExtended = false;
          state.backLastMovementZ = 1;
          state.backLastPlacedPlatformLocatorId = null;
          state.backForcedPlaceDone = true;
        }
        this.applyStackerNodeMotionOffsets(model);
        return { completed: true, cargo: detachedCargo };
      }
    }
    return { completed: false, cargo: null };
  }

  /** 判断是否有堆垛机正在从指定内置站台取货。 */
  isFetchingFromPlatform(locatorEntityId: string): boolean {
    for (const { model } of this.host.collectModels()) {
      if (!model.stackerCapable) continue;
      const state = model.stackerTelemetry;
      if (!state) continue;
      if (state.frontFetchPlatformLocatorId === locatorEntityId || state.backFetchPlatformLocatorId === locatorEntityId) {
        return true;
      }
    }
    return false;
  }

  /**
   * 货物是否处于 mode==4 延后交接等待期（已落货站台、待收叉完毕交付）：
   * 外部拉取（订阅链 pull）不得提前摘走，否则货叉尚未退出货物就被下游拉走。
   */
  isStackerCargoPendingPlatformHandoff(cargo: GeneratedCargoRuntimeEntry): boolean {
    for (const { model } of this.host.collectModels()) {
      const state = model.stackerTelemetry;
      if (!state) continue;
      if (state.frontCargoPendingPlatformLocatorId !== null && state.frontCargoKey !== null
        && this.state.stackerCargoMeshes.get(state.frontCargoKey) === cargo) return true;
      if (state.backCargoPendingPlatformLocatorId !== null && state.backCargoKey !== null
        && this.state.stackerCargoMeshes.get(state.backCargoKey) === cargo) return true;
    }
    return false;
  }

  /**
   * 刷出货物时按 task 全局接管或自建：接管成功则以货箱当前世界位姿为起点进入交接插值，
   * 并销毁本侧刚建的占位条目（从未渲染）；无 task 匿名，不参与全局接管。
   */
  private adoptOrCreateStackerCargo(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    side: StackerForkSide,
  ): void {
    const cargoKey = this.getStackerCargoKey(model.assetCode, side);
    const task = normalizeCargoTask(readIntegerField(snapshot.fields, `${side}_task`));
    const adopted = this.context.adoptGlobalCargoByTask(task, cargoKey);
    if (adopted) {
      this.finalizeAdoptedStackerCargo(model, snapshot, side, adopted);
      return;
    }
    const cargo = this.state.stackerCargoMeshes.get(cargoKey);
    if (!cargo) return;
    cargo.task = task;
    cargo.containerCode = readStringField(snapshot.fields, `${side}_containerCode`)?.trim() ?? '';
  }

  /** 接管收尾：销毁本侧占位条目（从未渲染），货物身份换绑本机、记录交接插值起点并登记到本侧货叉键。 */
  private finalizeAdoptedStackerCargo(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    side: StackerForkSide,
    adopted: GeneratedCargoRuntimeEntry,
  ): void {
    finalizeAdoptedCargoEntry(
      this.state.stackerCargoMeshes,
      this.getStackerCargoKey(model.assetCode, side),
      model.assetCode,
      normalizeCargoTask(readIntegerField(snapshot.fields, `${side}_task`)),
      readStringField(snapshot.fields, `${side}_containerCode`)?.trim() ?? '',
      adopted,
      (placeholder) => this.disposeStackerCargo(placeholder),
    );
  }

  /** 创建或复用某侧货叉的堆垛机运行时货物。 */
  getOrCreateStackerCargo(assetCode: string, side: StackerForkSide): StackerCargoRuntimeEntry {
    return getOrCreateGeneratedCargoEntry(
      this.state.stackerCargoMeshes,
      this.getStackerCargoKey(assetCode, side),
      `stacker_cargo_root_${sanitizeBabylonName(assetCode)}_${side}`,
      this.scene,
      assetCode,
    );
  }

  /** 删除指定 Stacker 实例生成的运行时货物，不污染场景文档。 */
  disposeStackerCargoForAssetCode(assetCode: string): void {
    disposeCargoEntriesByAssetCode(this.state.stackerCargoMeshes, assetCode, (cargo) => this.disposeStackerCargo(cargo));
  }

  /** 释放单个堆垛机运行时货物的模板、回退 Box 和支撑点根节点。 */
  disposeStackerCargo(cargo: StackerCargoRuntimeEntry): void {
    this.host.disposeGeneratedCargo(cargo);
  }

  /** 生成堆垛机运行时货物的唯一键：每台设备每侧货叉同时最多携带一箱。 */
  getStackerCargoKey(assetCode: string, side: StackerForkSide): string {
    return JSON.stringify([assetCode, side]);
  }

  /**
   * 读取并缓存货叉收回位的顶面中心（前/后锚点叉节点并集），作为行走/升降定位参考：
   * 定位后叉顶面对齐货格支撑位 + 货物竖直间隙（间隙在 resolveStackerTargetMotionOffsets 计入），货物在叉锚点与货格支撑位间交接无竖直跳变；缺失货叉时回退到载货台。
   * 夹抱式模型声明 dataDriven.motion.cargoPlatformNodes 时改按载货台面顶面中心定位：载货台面对齐货格支撑位，货物底（停留台面）与货格底面平齐。
   */
  getStackerTargetReferencePosition(model: ModelRuntimeEntry): Vector3 {
    const state = model.stackerTelemetry;
    if (state.targetReferencePosition) return state.targetReferencePosition;

    const platformNodes = this.resolveStackerCargoPlatformNodes(model);
    const platformBounds = platformNodes.length > 0 ? getNodesWorldBounds(platformNodes) : null;
    const anchorNodes = uniqueTransformNodes([
      ...this.resolveForkAnchorNodes(model, 'front'),
      ...this.resolveForkAnchorNodes(model, 'back'),
    ]);
    const bounds = platformBounds
      ?? getNodesWorldBounds(anchorNodes)
      ?? getNodesWorldBounds(this.findStackerPlatformNodes(model));
    if (!bounds) {
      state.targetReferencePosition = state.rootBasePosition.clone();
      return state.targetReferencePosition;
    }
    const upAxis = getModelAxis(model.root, 'y');
    const center = bounds.minimum.add(bounds.maximum).scale(0.5);
    const topOffset = projectWorldBoundsOntoAxis(bounds, upAxis).max - Vector3.Dot(center, upAxis);
    state.targetReferencePosition = center.add(upAxis.scale(topOffset));
    return state.targetReferencePosition;
  }

  /** 写入堆垛机兼容 metadata，保留旧调试入口 stackerTelemetry。 */
  private writeStackerTelemetryMetadata(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    targetLocator: LocatorRuntimeEntry | null,
  ): void {
    const frontForkStroke = this.getStackerForkStroke(model, 'front');
    const backForkStroke = this.getStackerForkStroke(model, 'back');
    const frontFork = this.splitForkOffset(model.stackerTelemetry.frontForkOffset);
    const backFork = this.splitForkOffset(model.stackerTelemetry.backForkOffset);
    const telemetryMetadata = {
      assetCode: snapshot.assetCode,
      payloadDeviceCode: snapshot.payloadDeviceCode,
      sourceTimestamp: snapshot.sourceTimestamp,
      receivedAt: snapshot.receivedAt,
      currentLocationKey: snapshot.currentLocationKey,
      targetFound: Boolean(targetLocator),
      faulted: snapshot.faulted,
      message: snapshot.message,
      fields: snapshot.fields,
      forkReach: { front: frontForkStroke, back: backForkStroke },
      forkOffsets: {
        front: frontFork,
        back: backFork,
      },
    };

    model.root.metadata = {
      ...(model.root.metadata ?? {}),
      stackerTelemetry: telemetryMetadata,
    };
    model.contentRoot.metadata = {
      ...(model.contentRoot.metadata ?? {}),
      stackerTelemetry: telemetryMetadata,
    };
  }

  /** 对故障和状态变化做一次性 Console 提示，避免每帧刷屏。 */
  private reportStackerRuntimeState(snapshot: StackerTelemetrySnapshot): void {
    const deviceKey = `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}`;
    const mode = readIntegerField(snapshot.fields, 'mode');
    const frontCommand = readIntegerField(snapshot.fields, 'front_command');
    const backCommand = readIntegerField(snapshot.fields, 'back_command');
    const statusSignature = JSON.stringify([mode, frontCommand, backCommand, snapshot.message]);
    if (this.state.reportedStatuses.get(deviceKey) !== statusSignature) {
      this.state.reportedStatuses.set(deviceKey, statusSignature);
      this.host.pushLog(
        `Stacker ${snapshot.assetCode} 状态：mode=${mode ?? '未知'}，front=${frontCommand ?? '未知'}，back=${backCommand ?? '未知'}${snapshot.message ? `，${snapshot.message}` : ''}`,
      );
    }
    reportDeviceFaultState(this.state.reportedFaults, (msg) => this.host.pushLog(msg), snapshot, 'Stacker');
  }

  /** 将行走、升降和货叉伸缩合成为每个节点的一次性世界偏移，避免重叠节点被后续动作覆盖。 */
  private applyStackerNodeMotionOffsets(model: ModelRuntimeEntry): void {
    const state = model.stackerTelemetry;
    const travelPosition = state.rootPosition ?? state.rootBasePosition;
    const tx = travelPosition.x - state.rootBasePosition.x;
    const ty = travelPosition.y - state.rootBasePosition.y;
    const tz = travelPosition.z - state.rootBasePosition.z;
    const cache = this.getStackerNodeCache(model);
    const applied = cache.appliedOffsets;
    if (
      applied.hasApplied
      && applied.baselinesRef === state.nodeBaselines
      && Math.abs(applied.tx - tx) <= 1e-6
      && Math.abs(applied.ty - ty) <= 1e-6
      && Math.abs(applied.tz - tz) <= 1e-6
      && Math.abs(applied.lift - state.liftOffset) <= 1e-6
      && Math.abs(applied.frontFork - state.frontForkOffset) <= 1e-6
      && Math.abs(applied.backFork - state.backForkOffset) <= 1e-6
    ) {
      return;
    }
    const travelWorldOffset = new Vector3(tx, ty, tz);
    const liftWorldOffset = getModelAxis(model.root, 'y').scale(state.liftOffset);
    const forkAxis = getModelAxis(model.root, readStackerMotionAxis(model.externalScriptRuntime?.getDataDrivenConfigs() ?? [], 'fork'));
    const frontOffset = this.splitForkOffset(state.frontForkOffset);
    const backOffset = this.splitForkOffset(state.backForkOffset);
    const {
      frontStageOneNodes,
      frontStageTwoNodes,
      backStageOneNodes,
      backStageTwoNodes,
    } = this.findStackerForkNodeGroups(model);
    const offsets = new Map<TransformNode, Vector3>();

    addWorldOffsetToMap(offsets, filterTopLevelMotionNodes(this.findStackerTravelNodes(model)), travelWorldOffset);
    addWorldOffsetToMap(offsets, filterTopLevelMotionNodes(this.findStackerLiftNodes(model)), liftWorldOffset);
    this.addStackerForkStageOffsets(offsets, frontStageOneNodes, frontStageTwoNodes, forkAxis, frontOffset);
    this.addStackerForkStageOffsets(offsets, backStageOneNodes, backStageTwoNodes, forkAxis, backOffset);
    applyWorldOffsetsFromBaselines(state.nodeBaselines, offsets);
    applied.baselinesRef = state.nodeBaselines;
    applied.tx = tx; applied.ty = ty; applied.tz = tz;
    applied.lift = state.liftOffset;
    applied.frontFork = state.frontForkOffset;
    applied.backFork = state.backForkOffset;
    applied.hasApplied = true;
  }

  /** 将单侧货叉总偏移拆到一段/二段节点；没有二段节点时保持旧模型整体伸缩行为。 */
  private addStackerForkStageOffsets(
    offsets: Map<TransformNode, Vector3>,
    stageOneNodes: TransformNode[],
    stageTwoNodes: TransformNode[],
    forkAxis: Vector3,
    offset: StackerForkOffsetParts,
  ): void {
    if (stageTwoNodes.length === 0) {
      addWorldOffsetToMap(offsets, filterTopLevelMotionNodes(stageOneNodes), forkAxis.scale(offset.totalOffset));
      return;
    }

    addWorldOffsetToMap(offsets, filterTopLevelMotionNodes(stageOneNodes), forkAxis.scale(offset.stageOneOffset));
    addWorldOffsetToMap(offsets, filterTopLevelMotionNodes(stageTwoNodes), forkAxis.scale(offset.totalOffset));
  }

  /** 查找随水平行走机构移动的节点；优先使用模型脚本 dataDriven 声明，缺失时回退当前 Stacker GLB 名称。 */
  private findStackerTravelNodes(model: ModelRuntimeEntry): TransformNode[] {
    const cache = this.getStackerNodeCache(model);
    if (cache.travelNodes && cache.travelNodes.every(node => !node.isDisposed())) return cache.travelNodes;
    const configuredNames = this.readStackerMotionNodeNames(model, 'travel');
    const configuredNodes = configuredNames.length > 0 ? findModelNodesByName(model, this.scene, configuredNames) : [];
    let resolved: TransformNode[];
    if (configuredNodes.length > 0) {
      const forkGroups = this.findStackerForkNodeGroups(model);
      resolved = this.excludeStackerFixedNodes(model, uniqueTransformNodes([
        ...configuredNodes,
        ...forkGroups.frontStageTwoNodes,
        ...forkGroups.backStageTwoNodes,
      ]));
    } else {
      const exactNodes = findModelNodesByName(model, this.scene, STACKER_FALLBACK_TRAVEL_NODE_NAMES);
      resolved = exactNodes.length > 0
        ? this.excludeStackerFixedNodes(model, exactNodes)
        : this.excludeStackerFixedNodes(
          model,
          findModelNodes(
            model,
            this.scene,
            this.readStackerMotionFallbackPattern(model, 'travel', /dingbuhuagui|dingbu|dibu|lizhu|dianji|caozuotai|xiang|huocha|顶部|底部|立柱|电机|操作台|载货|货叉/i),
          ),
        );
    }
    cache.travelNodes = resolved;
    return resolved;
  }

  /** 查找模型脚本声明或当前 GLB 中的固定轨道节点，水平遥测不会直接写入这些节点。 */
  private findStackerFixedNodes(model: ModelRuntimeEntry): TransformNode[] {
    const cache = this.getStackerNodeCache(model);
    if (cache.fixedNodes && cache.fixedNodes.every(node => !node.isDisposed())) return cache.fixedNodes;
    const configuredNodes = findModelNodesByName(model, this.scene, this.readStackerFixedNodeNames(model));
    const resolved = configuredNodes.length > 0
      ? configuredNodes
      : findModelNodesByName(model, this.scene, STACKER_FALLBACK_FIXED_NODE_NAMES);
    cache.fixedNodes = resolved;
    return resolved;
  }

  /** 从候选运动节点中剔除固定轨道节点，避免上下轨道被行走偏移带动。 */
  private excludeStackerFixedNodes(model: ModelRuntimeEntry, nodes: TransformNode[]): TransformNode[] {
    const fixedNodes = new Set(this.findStackerFixedNodes(model));
    return nodes.filter((node) => !fixedNodes.has(node));
  }

  /** 将行走虚拟位置限制在固定轨道范围内，避免目标位或编码器值把机体推出轨道端点。 */
  private constrainStackerTravelPosition(model: ModelRuntimeEntry, position: Vector3, travelAxis: Vector3): Vector3 {
    return constrainPointToTrack(
      model.stackerTelemetry.rootBasePosition,
      position,
      travelAxis,
      this.getStackerTravelConstraint(model, travelAxis),
    );
  }

  /** 读取或创建 Stacker 轨道约束，固定轨道决定可行范围，行走机构基线决定端点余量。 */
  private getStackerTravelConstraint(model: ModelRuntimeEntry, travelAxis: Vector3): StackerTravelConstraint | null {
    const state = model.stackerTelemetry;
    const constraint = resolveTrackTravelConstraint(
      state.travelConstraint,
      travelAxis,
      () => this.findStackerFixedNodes(model),
      () => this.findStackerTravelNodes(model),
    );
    if (constraint) state.travelConstraint = constraint;
    return constraint;
  }

  /** 查找载货台和货叉节点，升降时这两类部件需要一起动；优先使用模型脚本 dataDriven 声明。 */
  private findStackerLiftNodes(model: ModelRuntimeEntry): TransformNode[] {
    const cache = this.getStackerNodeCache(model);
    if (cache.liftNodes && cache.liftNodes.every(node => !node.isDisposed())) return cache.liftNodes;
    const configuredNames = this.readStackerMotionNodeNames(model, 'lift');
    const configuredNodes = configuredNames.length > 0 ? findModelNodesByName(model, this.scene, configuredNames) : [];
    const resolved = configuredNodes.length > 0
      ? configuredNodes
      : uniqueTransformNodes([
        ...this.findStackerPlatformNodes(model),
        ...this.findStackerForkNodeGroups(model).frontNodes,
        ...this.findStackerForkNodeGroups(model).backNodes,
      ]);
    cache.liftNodes = resolved;
    return resolved;
  }

  /** 将载货台升降偏移限制在配置行程与物理行程的交集内：配置读 dataDriven.motion.lift.limits，物理行程由整机框架与载货台基线投影得出；两者都不可用时保持 [0, +∞) 现行为。 */
  private clampStackerLiftOffset(model: ModelRuntimeEntry, offset: number): number {
    const minLimit = this.readStackerDataDrivenNumber(model, ['motion', 'lift', 'limits', 'min']) ?? 0;
    const maxLimit = this.readStackerDataDrivenNumber(model, ['motion', 'lift', 'limits', 'max']) ?? Number.POSITIVE_INFINITY;
    return clampLiftOffsetWithConstraint(offset, this.getStackerLiftConstraint(model), minLimit, maxLimit, true);
  }

  /** 读取或创建 Stacker 升降行程约束：整机移动框架（含立柱/顶部）决定可升范围，载货台与货叉基线决定端点余量。 */
  private getStackerLiftConstraint(model: ModelRuntimeEntry): StackerLiftConstraint | null {
    const state = model.stackerTelemetry;
    const upAxis = getModelAxis(model.root, 'y');
    const constraint = resolveLiftTravelConstraint(
      state.liftConstraint,
      upAxis,
      () => this.findStackerTravelNodes(model),
      () => this.findStackerLiftNodes(model),
    );
    if (constraint) state.liftConstraint = constraint;
    return constraint;
  }

  /** 查找 stacker 载货台节点。 */
  private findStackerPlatformNodes(model: ModelRuntimeEntry): TransformNode[] {
    const cache = this.getStackerNodeCache(model);
    if (cache.platformNodes && cache.platformNodes.every(node => !node.isDisposed())) return cache.platformNodes;
    const namedNodes = findModelNodesByName(model, this.scene, ['xiang.13']);
    const resolved = namedNodes.length > 0
      ? namedNodes
      : findModelNodes(model, this.scene, this.readStackerMotionFallbackPattern(model, 'lift', /platform|cargo|bay|xiang|台|仓/i));
    cache.platformNodes = resolved;
    return resolved;
  }

  /**
   * 查找前后货叉节点：优先按模型脚本 dataDriven.motion.fork 的四个 stage 数组构建，
   * 缺失时回退到精确命名和正则探测链。
   * stage 数组是偏移驱动对象（一段得 stageOneOffset、二段得 totalOffset）；
   * 单侧无独立货叉节点时该侧 Nodes 回退到对侧并集（共享叉），
   * 使校准距离与货物跟随仍能解析到物理叉，且该侧 stage 为空不产生双重位移。
   */
  private findStackerForkNodeGroups(model: ModelRuntimeEntry): StackerForkNodeGroups {
    const cache = this.getStackerNodeCache(model);
    if (
      cache.forkNodeGroups
      && cache.forkNodeGroups.frontNodes.every(node => !node.isDisposed())
      && cache.forkNodeGroups.backNodes.every(node => !node.isDisposed())
    ) {
      return cache.forkNodeGroups;
    }
    const configured = this.readStackerForkStageNodeNames(model);
    let resolved: StackerForkNodeGroups;
    if (configured) {
      const frontStageOneNodes = findModelNodesByName(model, this.scene, configured.frontStageOne);
      const frontStageTwoNodes = findModelNodesByName(model, this.scene, configured.frontStageTwo);
      const backStageOneNodes = findModelNodesByName(model, this.scene, configured.backStageOne);
      const backStageTwoNodes = findModelNodesByName(model, this.scene, configured.backStageTwo);
      const frontNodes = uniqueTransformNodes([...frontStageOneNodes, ...frontStageTwoNodes]);
      const backNodes = uniqueTransformNodes([...backStageOneNodes, ...backStageTwoNodes]);
      resolved = {
        frontNodes: frontNodes.length > 0 ? frontNodes : backNodes,
        backNodes: backNodes.length > 0 ? backNodes : frontNodes,
        frontStageOneNodes,
        frontStageTwoNodes,
        backStageOneNodes,
        backStageTwoNodes,
      };
    } else {
      // 当前 Stacker GLB：huocha2.10 为一段叉（得 stageOneOffset），huocha.9 为二段叉（得 totalOffset）；后叉与前叉共享
      const exactStageOneNodes = findModelNodesByName(model, this.scene, ['huocha2.10']);
      const exactStageTwoNodes = findModelNodesByName(model, this.scene, ['huocha.9']);
      if (exactStageOneNodes.length > 0 || exactStageTwoNodes.length > 0) {
        const frontNodes = uniqueTransformNodes([...exactStageOneNodes, ...exactStageTwoNodes]);
        resolved = {
          frontNodes,
          backNodes: frontNodes,
          frontStageOneNodes: exactStageOneNodes,
          frontStageTwoNodes: exactStageTwoNodes,
          backStageOneNodes: [],
          backStageTwoNodes: [],
        };
      } else {
        const forkNodes = findModelNodes(model, this.scene, this.readStackerMotionFallbackPattern(model, 'fork', /fork|叉|huocha|cha\d*/i));
        const frontStageOneNodes = forkNodes.slice(0, 1);
        const backStageOneNodes = forkNodes.slice(1, 2);
        resolved = {
          frontNodes: frontStageOneNodes,
          backNodes: backStageOneNodes,
          frontStageOneNodes,
          frontStageTwoNodes: [],
          backStageOneNodes,
          backStageTwoNodes: [],
        };
      }
    }
    cache.forkNodeGroups = resolved;
    return resolved;
  }

  /** 读取模型脚本 dataDriven.motion.fork 声明的前后叉两段节点名，任一数组非空即视为完整配置。 */
  private readStackerForkStageNodeNames(
    model: ModelRuntimeEntry,
  ): { frontStageOne: string[]; frontStageTwo: string[]; backStageOne: string[]; backStageTwo: string[] } | null {
    for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
      const frontStageOne = readStringArrayPath(dataDriven, ['motion', 'fork', 'frontStageOneNodes']);
      const frontStageTwo = readStringArrayPath(dataDriven, ['motion', 'fork', 'frontStageTwoNodes']);
      const backStageOne = readStringArrayPath(dataDriven, ['motion', 'fork', 'backStageOneNodes']);
      const backStageTwo = readStringArrayPath(dataDriven, ['motion', 'fork', 'backStageTwoNodes']);
      if (frontStageOne.length > 0 || frontStageTwo.length > 0 || backStageOne.length > 0 || backStageTwo.length > 0) {
        return { frontStageOne, frontStageTwo, backStageOne, backStageTwo };
      }
    }

    return null;
  }

  /** 读取模型脚本 dataDriven.motion.<key>.nodes 中声明的节点名。 */
  private readStackerMotionNodeNames(model: ModelRuntimeEntry, motionKey: string): string[] {
    return readDataDrivenStringArray(model, ['motion', motionKey, 'nodes']);
  }

  /** 读取模型脚本声明的兜底节点正则；配置缺失或编译失败时回退硬编码正则。 */
  private readStackerMotionFallbackPattern(model: ModelRuntimeEntry, motionKey: string, fallback: RegExp): RegExp {
    return readDataDrivenMotionFallbackPattern(model, motionKey, fallback);
  }

  /** 读取模型脚本 dataDriven.fixedNodes 中声明的固定节点名。 */
  private readStackerFixedNodeNames(model: ModelRuntimeEntry): string[] {
    const nodes = readDataDrivenStringArray(model, ['fixedNodes']);
    return nodes.length > 0 ? nodes : STACKER_FALLBACK_FIXED_NODE_NAMES;
  }

  /** 读取模型脚本 dataDriven 配置中的数值字段。 */
  private readStackerDataDrivenNumber(model: ModelRuntimeEntry, path: string[]): number | null {
    return readDataDrivenNumber(model, path);
  }

  /** 读取 Inspector 模型参数中的速度配置（米/秒）；未设置或非正数时返回 null，由 dataDriven/常量兜底。 */
  private readStackerInspectorSpeed(model: ModelRuntimeEntry, key: string): number | null {
    return readInspectorPositiveNumber(model, key);
  }

  /**
   * 按设备编号查找货格；未命中时若绑定配置了关联巷道（telemetryBinding.aisleCode），回退匹配同一巷道编号的货格
   * （货格可只绑巷道不绑本机 assetCode）。巷道回退同样要求 (x, y, z) 唯一命中。
   */
  private resolveStackerLocator(
    model: ModelRuntimeEntry,
    assetCode: string,
    x: number,
    y: number,
    z: number,
  ): LocatorRuntimeEntry | null {
    const locator = this.host.findLocatorByDevice(assetCode, x, y, z);
    if (locator) return locator;
    const aisleCode = model.telemetryBinding?.aisleCode?.trim() ?? '';
    if (!aisleCode) return null;
    return this.host.findLocatorByAisle(aisleCode, x, y, z);
  }

  /** Inspector 显式速度优先；未设置时使用 rpm 绝对值换算，rpm 缺失再回退 dataDriven.motion.<motionKey>.speed 或模型默认速度。 */
  private readSpeed(
    model: ModelRuntimeEntry,
    snapshot: StackerTelemetrySnapshot,
    rpmKey: string,
    motionKey: 'travel' | 'lift' | 'fork',
    fallbackSpeed: number,
  ): number {
    const inspectorSpeed = this.readStackerInspectorSpeed(model, `${motionKey}Speed`);
    if (inspectorSpeed !== null) return inspectorSpeed;
    const defaultSpeed = this.readStackerDataDrivenNumber(model, ['motion', motionKey, 'speed'])
      ?? fallbackSpeed;
    const rpm = readNumberField(snapshot.fields, rpmKey);
    if (rpm === null) return defaultSpeed;
    const rpmScale = this.readStackerDataDrivenNumber(model, ['device', 'rpmToMetersPerSecond']) ?? STACKER_RPM_TO_METERS_PER_SECOND;
    return Math.max(defaultSpeed * 0.25, Math.abs(rpm) * rpmScale);
  }
}
