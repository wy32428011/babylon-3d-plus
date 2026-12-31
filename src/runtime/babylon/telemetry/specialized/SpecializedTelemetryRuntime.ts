import type { Scene, Vector3 } from '@babylonjs/core';
import type { ExternalModelScriptTelemetrySnapshot } from '../../ExternalModelScriptRuntime';
import {
  isAgvTelemetryDeviceType,
  isGeoTelemetryCoordinateMode,
  isPaintingLineLiftModelSource,
  PAINTING_LINE_LIFT_DEVICE_TYPE,
} from '../../../../editor/model/telemetryBinding';
import type { ModelRuntimeEntry } from '../../SceneRuntime';
import {
  deviceTelemetryStore,
  readStringField,
  type DeviceTelemetrySnapshot,
  type StackerTelemetrySnapshot,
} from '../../../mqtt/deviceTelemetry';
import { telemetryRuntimeDiagnosticsStore, type TelemetryRuntimeDiagnosticStatus } from '../../../mqtt/telemetryRuntimeDiagnostics';
import { areFlatTelemetryFieldsEqual, areTelemetryStringArraysEqual } from '../../../mqtt/telemetryValueComparison';
import {
  collectSpecializedTelemetryConflictKeys,
  resolveSpecializedTelemetryBinding,
  resolveSpecializedTelemetrySnapshot,
  type ResolvedSpecializedTelemetryBinding,
  type SpecializedTelemetryDeviceType,
} from '../specializedTelemetryBinding';
import { isAgvRuntimeModel, isConveyorRuntimeModel, isHcliftRuntimeModel, isLedRuntimeModel, isLiftRuntimeModel, isRgvRuntimeModel, isRobotRuntimeModel, isShuttleRuntimeModel } from './specializedModelAssets';
import { AgvTelemetryDriver } from './agvDriver';
import { RobotTelemetryDriver } from './robotDriver';
import { RgvNlTelemetryDriver, isRgvNlRuntimeModel } from './rgvNlDriver';
import { StackerTelemetryDriver } from './stackerDriver';
import { ConveyorTelemetryDriver } from './conveyorDriver';
import { RgvTelemetryDriver } from './rgvDriver';
import { ShuttleTelemetryDriver } from './shuttleDriver';
import { LiftTelemetryDriver } from './liftDriver';
import { HcliftTelemetryDriver } from './hcliftDriver';
import { createTelemetryPerformanceStages, type TelemetryPerformanceStages } from '../telemetryPerformanceStages';
import {
  type ConveyorCargoRuntimeEntry,
  createSpecializedTelemetrySharedState,
  type GeneratedCargoRuntimeEntry,
  type RetainedSlotCargoEntry,
  type ShuttleCargoRuntimeEntry,
  type SpecializedTelemetryDriverContext,
  type SpecializedTelemetryHost,
  type SpecializedTelemetryRuntimeEntry,
  type SpecializedTelemetrySharedState,
  type StackerCargoRuntimeEntry,
  type StackerForkSide,
} from './types';

/** 切换为室外 GPS/北斗模式时应跳过本地位移驱动的专用设备（AGV 保留调用以维持货箱同步，其内部已隔离本地位移）。 */
const GEO_ISOLATED_LOCAL_POSE_DEVICE_TYPES: ReadonlySet<SpecializedTelemetryDeviceType> = new Set([
  'stacker',
  'rgv',
  'rgv_nl',
  'shuttle',
  'lift',
  'hclift',
]);
type SpecializedDriverRegistration = {
  readonly deviceType: SpecializedTelemetryDeviceType;
  readonly isCapable: (model: ModelRuntimeEntry) => boolean;
  readonly apply: (model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot, deltaSeconds: number) => void;
  /** 快照断流（stale）时仍要求帧级驱动的判定（如输送线接管货物后的自驱走行、定制载货台端点续行）。 */
  readonly applyWhenStale?: (model: ModelRuntimeEntry) => boolean;
};

type ModelBindingCacheEntry = {
  entityId: string;
  modelAssetCode: string;
  deviceType: SpecializedTelemetryDeviceType;
  enabled: boolean | undefined;
  sourceId: string | undefined;
  configuredType: string | undefined;
  assetCode: string | undefined;
  staleAfterMs: number | undefined;
  candidate: SpecializedTelemetryRuntimeEntry | null;
};
type CandidateGroup = { candidates: SpecializedTelemetryRuntimeEntry[]; conflictKeys: Set<string>; count: number; changed: boolean };
const EMPTY_DIAGNOSTIC_VALUES: string[] = [];
const EMPTY_TELEMETRY_FIELDS = {};

function matchesSpecializedDriverDeviceType(
  configuredDeviceType: string,
  driverDeviceType: SpecializedTelemetryDeviceType,
): boolean {
  return configuredDeviceType === driverDeviceType
    || (driverDeviceType === 'agv' && isAgvTelemetryDeviceType(configuredDeviceType));
}

/** 专用遥测运行时的门面类：组合各专用 Driver，并承担帧级调度与诊断状态管理。 */
function isPaintingLineLiftTelemetryModel(model: ModelRuntimeEntry): boolean {
  const modelAsset = model.entitySnapshot?.components.modelAsset ?? model.resolvedModelAsset;
  if (!isPaintingLineLiftModelSource(modelAsset)) return false;
  if (model.telemetryBinding?.enabled === false) return false;
  return !model.telemetryBinding
    || model.telemetryBinding.deviceType.trim().toLowerCase() === PAINTING_LINE_LIFT_DEVICE_TYPE;
}

export class SpecializedTelemetryRuntime implements SpecializedTelemetryDriverContext {
  /** 读取实际驱动目标，不注入遥测、不修改节点或动作状态。 */
  getLightingMotionNodes(model: ModelRuntimeEntry): { moving: import('@babylonjs/core').Node[]; fixed: import('@babylonjs/core').Node[]; known: boolean } {
    if (isRgvNlRuntimeModel(model)) return { ...this.rgvNlDriver.getLightingMotionNodes(model), known: true };
    if (model.stackerCapable) return { ...this.stackerDriver.getLightingMotionNodes(model), known: true };
    if (isHcliftRuntimeModel(model)) return { ...this.hcliftDriver.getLightingMotionNodes(model), known: true };
    if (isShuttleRuntimeModel(model)) return { ...this.shuttleDriver.getLightingMotionNodes(model), known: true };
    if (isRgvRuntimeModel(model)) return { ...this.rgvDriver.getLightingMotionNodes(model), known: true };
    if (isPaintingLineLiftTelemetryModel(model)) {
      const moving = model.contentRoot.getDescendants(false).filter(node => {
        const name = String(node?.name ?? '');
        return name.includes('Axis1_Lift_Carriage')
          || name.includes('Axis2_Counterweight')
          || name.includes('Drive_And_Chains');
      });
      return { moving, fixed: [], known: moving.some(node => String(node.name).includes('Axis1_Lift_Carriage')) };
    }
    if (isLiftRuntimeModel(model)) return { ...this.liftDriver.getLightingMotionNodes(model), known: true };
    if (isAgvRuntimeModel(model)) return { moving: [model.root], fixed: [], known: true };
    if (isRobotRuntimeModel(model)) return { ...this.robotDriver.getLightingMotionNodes(model), known: true };
    if (isConveyorRuntimeModel(model) || isLedRuntimeModel(model)) return { moving: [], fixed: [], known: true };
    return { moving: [], fixed: [], known: false };
  }

  applyRobotJointCalibration(model: ModelRuntimeEntry): void {
    if (isRobotRuntimeModel(model)) this.robotDriver.applyCalibrationToModel(model);
  }

  readonly scene: Scene;
  readonly state: SpecializedTelemetrySharedState;
  readonly host: SpecializedTelemetryHost;
  private readonly stackerDriver: StackerTelemetryDriver;
  private readonly conveyorDriver: ConveyorTelemetryDriver;
  private readonly unsubscribeDeviceTelemetry: () => void;
  private readonly rgvDriver: RgvTelemetryDriver;
  private readonly rgvNlDriver: RgvNlTelemetryDriver;
  private readonly shuttleDriver: ShuttleTelemetryDriver;
  private readonly liftDriver: LiftTelemetryDriver;
  private readonly hcliftDriver: HcliftTelemetryDriver;
  private readonly agvDriver: AgvTelemetryDriver;
  private readonly robotDriver: RobotTelemetryDriver;
  /** 驱动注册表，数组顺序即无实例绑定时的默认优先级（Stacker 优先）。 */
  private readonly drivers: readonly SpecializedDriverRegistration[];
  private bindingCache = new WeakMap<ModelRuntimeEntry, ModelBindingCacheEntry>();
  private contextCache = new WeakMap<DeviceTelemetrySnapshot, {
    context: ExternalModelScriptTelemetrySnapshot; keys: string[]; signature: string;
  }>();
  private readonly candidateGroups = new Map<SpecializedTelemetryDeviceType, CandidateGroup>();
  private injectedModels = new WeakMap<ModelRuntimeEntry, string>();
  private readonly performanceMetrics = { frames: 0, candidateRebuilds: 0, contextSignatureBuilds: 0, diagnosticWrites: 0 };
  private performanceTimingEnabled = false;
  private readonly performanceStages = createTelemetryPerformanceStages();

  setPerformanceTimingEnabled(enabled: boolean): void {
    if (enabled && !this.performanceTimingEnabled) Object.assign(this.performanceStages, createTelemetryPerformanceStages());
    this.performanceTimingEnabled = enabled;
  }

  constructor(scene: Scene, host: SpecializedTelemetryHost) {
    this.scene = scene;
    this.host = host;
    this.state = createSpecializedTelemetrySharedState();
    this.stackerDriver = new StackerTelemetryDriver(this);
    this.conveyorDriver = new ConveyorTelemetryDriver(this);
    this.rgvDriver = new RgvTelemetryDriver(this);
    this.rgvNlDriver = new RgvNlTelemetryDriver(this);
    this.shuttleDriver = new ShuttleTelemetryDriver(this);
    this.liftDriver = new LiftTelemetryDriver(this);
    this.hcliftDriver = new HcliftTelemetryDriver(this);
    this.agvDriver = new AgvTelemetryDriver(this);
    this.robotDriver = new RobotTelemetryDriver();
    this.drivers = [
      {
        deviceType: 'stacker',
        isCapable: (model) => model.stackerCapable,
        apply: (model, snapshot, deltaSeconds) => this.stackerDriver.applyToModel(model, snapshot as StackerTelemetrySnapshot, deltaSeconds),
        // 断流时有未完结插值/货叉动作继续推进，到位静止即休眠；故障帧仍由 faulted 检查冻结
        applyWhenStale: (model) => this.stackerDriver.hasPendingMotion(model),
      },
      {
        deviceType: 'conveyor',
        isCapable: isConveyorRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.conveyorDriver.applyToModel(model, snapshot, deltaSeconds),
        applyWhenStale: (model) => (model.conveyorTelemetry?.selfDriveDirection ?? 0) !== 0,
      },
      // hclift 必须注册在 shuttle 之前：提升机同帧先发布载货台高度，多穿小车 x=-2 换层当帧跟随
      {
        deviceType: 'hclift',
        isCapable: isHcliftRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.hcliftDriver.applyToModel(model, snapshot, deltaSeconds),
        // 断流时继续朝最后已知目标层做确定性插值并维持台面高度发布（同 stacker/shuttle）
        applyWhenStale: () => true,
      },
      // shuttle 必须注册在 rgv 之前：多穿小车脚本元数据含「穿梭车」字样会误中 isRgvModelAsset
      {
        deviceType: 'shuttle',
        isCapable: isShuttleRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.shuttleDriver.applyToModel(model, snapshot, deltaSeconds),
        // 断流时有未完结插值/货叉动作继续推进，到位静止即休眠
        applyWhenStale: (model) => this.shuttleDriver.hasPendingMotion(model),
      },
      {
        deviceType: 'rgv_nl',
        isCapable: isRgvNlRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.rgvNlDriver.applyToModel(model, snapshot, deltaSeconds),
        applyWhenStale: (model) => model.rgvNlTelemetry.targetOffset !== null,
      },
      {
        deviceType: 'rgv',
        isCapable: isRgvRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.rgvDriver.applyToModel(model, snapshot, deltaSeconds),
      },
      {
        deviceType: 'lift',
        isCapable: isLiftRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.liftDriver.applyToModel(model, snapshot, deltaSeconds),
      },
      {
        deviceType: 'led',
        isCapable: isLedRuntimeModel,
        apply: () => undefined,
      },
      {
        deviceType: 'agv',
        isCapable: isAgvRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.agvDriver.applyToModel(model, snapshot, deltaSeconds),
        applyWhenStale: (model) => this.agvDriver.hasPendingMotion(model),
      },
      {
        deviceType: 'robot',
        isCapable: isRobotRuntimeModel,
        apply: (model, snapshot, deltaSeconds) => this.robotDriver.applyToModel(model, snapshot, deltaSeconds),
        applyWhenStale: (model) => this.robotDriver.hasPendingMotion(model),
      },
    ];
    for (const driver of this.drivers) {
      this.candidateGroups.set(driver.deviceType, { candidates: [], conflictKeys: new Set(), count: 0, changed: false });
    }
    this.unsubscribeDeviceTelemetry = deviceTelemetryStore.subscribe((snapshot) => {
      if (!snapshot) {
        this.conveyorDriver.clearTaskPulseQueues();
        return;
      }
      if (snapshot.deviceType === 'conveyor') this.conveyorDriver.bufferTaskPulse(snapshot);
    });
  }

  /** 每帧把最新 MQTT 专用遥测应用到完整主键匹配且无冲突的模型实例；断流设备默认停摆，仅驱动声明 applyWhenStale 的例外（输送线接管自驱）。 */
  applyFrame(deltaSeconds: number, nowMs = Date.now()): void {
    this.performanceMetrics.frames++;
    if (this.performanceTimingEnabled) {
      this.performanceStages.candidatesMs = this.performanceStages.contextMs = this.performanceStages.driverMs
        = this.performanceStages.arrayRefreshMs = this.performanceStages.externalCargoMs = 0;
    }
    this.conveyorDriver.syncLinkTopology();
    const prepareStarted = this.performanceTimingEnabled ? performance.now() : null;
    this.prepareAllFrameCandidates();
    if (prepareStarted !== null) this.performanceStages.candidatesMs += performance.now() - prepareStarted;
    this.applyConveyorInitialSensorSync(nowMs);
    for (const driver of this.drivers) {
      const candidateStarted = this.performanceTimingEnabled ? performance.now() : null;
      this.refreshGroupCandidates(driver.deviceType);
      if (candidateStarted !== null) this.performanceStages.candidatesMs += performance.now() - candidateStarted;
      const { candidates, conflictKeys } = this.candidateGroups.get(driver.deviceType)!;
      for (const candidate of candidates) {
        const contextStarted = this.performanceTimingEnabled ? performance.now() : null;
        const frame = this.resolveSpecializedTelemetryFrameSnapshot(candidate, conflictKeys, nowMs);
        // 断流快照默认不驱动；驱动声明 applyWhenStale（如输送线接管自驱）时仍用缓存快照推进。
        const snapshot = frame && (!frame.stale || (driver.applyWhenStale?.(candidate.model) ?? false))
          ? frame.snapshot
          : null;
        const cachedContext = snapshot ? this.getScriptContext(snapshot) : null;
        const context = cachedContext?.context ?? null;
        // 上下文不含 receivedAt：字段未变即签名不变。签名不变时跳过注入与阵列刷新（含阵列批次重建），
        // 避免非断流设备每帧全量执行脚本 onUpdate/阵列刷新——设备全部在线时该成本随设备数线性增长直至卡死；
        // driver.apply 不受门控，货物走行/自驱仍按帧推进。
        const contextSignature = cachedContext?.signature ?? null;
        const scriptRuntime = candidate.model.externalScriptRuntime;
        const lastContext = this.state.lastInjectedScriptContexts.get(candidate.entityId);
        const runtimeTelemetryCleared = context !== null && scriptRuntime?.hasRuntimeTelemetrySnapshot?.() === false;
        const contextUnchanged = !runtimeTelemetryCleared && lastContext?.signature === contextSignature
          && lastContext?.runtime === scriptRuntime && this.injectedModels.get(candidate.model) === candidate.entityId;
        if (!snapshot && contextUnchanged) {
          if (contextStarted !== null) this.performanceStages.contextMs += performance.now() - contextStarted;
          continue;
        }
        const preparedArrayHost = contextUnchanged
          ? false
          : this.host.updateExternalScriptContext(candidate.model, context);
        if (!contextUnchanged) {
          this.state.lastInjectedScriptContexts.set(candidate.entityId, { signature: contextSignature, runtime: scriptRuntime });
          this.injectedModels.set(candidate.model, candidate.entityId);
        }
        if (contextStarted !== null) this.performanceStages.contextMs += performance.now() - contextStarted;
        if (snapshot) {
          const skipLocalPoseForGeo = GEO_ISOLATED_LOCAL_POSE_DEVICE_TYPES.has(driver.deviceType)
            && isGeoTelemetryCoordinateMode(candidate.model.telemetryBinding?.coordinateMode);
          if (!skipLocalPoseForGeo) {
            const driverStarted = this.performanceTimingEnabled ? performance.now() : null;
            driver.apply(candidate.model, snapshot, deltaSeconds);
            if (driverStarted !== null) this.performanceStages.driverMs += performance.now() - driverStarted;
          }
        }
        if (preparedArrayHost) {
          const arrayStarted = this.performanceTimingEnabled ? performance.now() : null;
          this.host.refreshModelArrayRepresentation(candidate.model);
          if (arrayStarted !== null) this.performanceStages.arrayRefreshMs += performance.now() - arrayStarted;
        }
      }
    }
    // 帧尾统一执行外部持货拉取：与快照新旧无关，conveyor 间流转已由链路协议事件驱动，
    // 仅 stacker/RGV 等无链路能力设备的持货需要扫描登记目标后代交付。
    const cargoStarted = this.performanceTimingEnabled ? performance.now() : null;
    this.conveyorDriver.pullExternalHolderCargo();
    if (cargoStarted !== null) this.performanceStages.externalCargoMs += performance.now() - cargoStarted;
  }

  /** 清理已不存在有效专用绑定的模型诊断，避免 Inspector 展示过期状态。 */
  clearInactiveDiagnostics(): void {
    this.clearInactiveSpecializedTelemetryDiagnostics();
  }

  /** 生命周期累计计数；只复制数值，不暴露遥测内容。 */
  getPerformanceMetrics(): Readonly<typeof this.performanceMetrics & { stages: TelemetryPerformanceStages | null }> {
    return { ...this.performanceMetrics, stages: this.performanceTimingEnabled ? { ...this.performanceStages } : null };
  }

  /** 为同时命中多种专用能力的模型选择唯一驱动类型，实例绑定优先、无绑定时按注册表顺序。 */
  resolveDeviceType(model: ModelRuntimeEntry): SpecializedTelemetryDeviceType | null {
    return this.resolveSpecializedTelemetryDeviceType(model);
  }

  /** 预计算并缓存堆垛机货叉参考位置，供首个驱动帧前捕获基线使用。 */
  primeStackerTargetReference(model: ModelRuntimeEntry): void {
    this.stackerDriver.getStackerTargetReferencePosition(model);
  }

  /** 预热输送线行程规划与双向探测邻居缓存，避免首个货物事件的级联把全场景几何扫描挤在一帧。 */
  primeConveyorLinkCaches(model: ModelRuntimeEntry): void {
    this.conveyorDriver.primeLinkCaches(model);
  }

  /** 清除模型 root/contentRoot 上的遥测运行态 metadata，避免预览状态泄漏到编辑态 Inspector。 */
  clearDiagnosticsForModel(model: ModelRuntimeEntry): void {
    this.clearSpecializedTelemetryDiagnosticsForModel(model);
  }

  /** 清空 SceneRuntime 级别的预览诊断、metadata 和已上报状态，不影响模型注册或编译绑定。 */
  clearReportedState(): void {
    this.conveyorDriver.clearTaskPulseQueues();
    this.agvDriver.resetMotionStates();
    this.robotDriver.resetMotionStates();
    this.contextCache = new WeakMap();
    this.bindingCache = new WeakMap();
    this.injectedModels = new WeakMap();
    this.clearCandidateGroups();
    this.state.reportedMissingTargets.clear();
    this.state.reportedFaults.clear();
    this.state.reportedStatuses.clear();
    this.state.reportedInvalidStackerBoxTargets.clear();
    this.state.lastReportedStackerTargetSignatures.clear();
    this.state.lastInjectedScriptContexts.clear();
    telemetryRuntimeDiagnosticsStore.clear();
  }

  /** 清理所有专用设备运行时货物，保证结束预览不污染编辑态场景。 */
  disposeAllCargo(): void {
    for (const cargo of this.state.stackerCargoMeshes.values()) {
      this.disposeStackerCargo(cargo);
    }
    this.state.stackerCargoMeshes.clear();
    for (const cargo of this.state.conveyorCargoMeshes.values()) {
      this.disposeConveyorCargo(cargo);
    }
    this.state.conveyorCargoMeshes.clear();
    for (const cargo of this.state.rgvCargoMeshes.values()) {
      this.host.disposeGeneratedCargo(cargo);
    }
    this.state.rgvCargoMeshes.clear();
    for (const cargo of this.state.rgvNlCargoMeshes.values()) {
      this.host.disposeGeneratedCargo(cargo);
    }
    this.state.rgvNlCargoMeshes.clear();
    for (const cargo of this.state.shuttleCargoMeshes.values()) {
      this.host.disposeGeneratedCargo(cargo);
    }
    this.state.shuttleCargoMeshes.clear();
    for (const cargo of this.state.liftCargoMeshes.values()) {
      this.host.disposeGeneratedCargo(cargo);
    }
    this.state.liftCargoMeshes.clear();
    for (const cargo of this.state.agvCargoMeshes.values()) {
      this.host.disposeGeneratedCargo(cargo);
    }
    this.state.agvCargoMeshes.clear();
    for (const entry of this.state.slotRetainedCargoMeshes.values()) {
      this.host.disposeGeneratedCargo(entry.cargo);
    }
    this.state.slotRetainedCargoMeshes.clear();
  }

  /** 删除指定资产编号下的全部专用运行时货物。 */
  disposeCargoForAssetCode(assetCode: string): void {
    this.stackerDriver.disposeStackerCargoForAssetCode(assetCode);
    this.conveyorDriver.disposeConveyorCargoForAssetCode(assetCode);
    this.rgvDriver.disposeRgvCargoForAssetCode(assetCode);
    this.rgvNlDriver.disposeRgvNlCargoForAssetCode(assetCode);
    this.shuttleDriver.disposeShuttleCargoForAssetCode(assetCode);
    this.liftDriver.disposeLiftCargoForAssetCode(assetCode);
    this.agvDriver.disposeCargoForAssetCode(assetCode);
    this.disposeRetainedSlotCargo((entry) => entry.cargo.assetCode === assetCode);
  }

  /** 释放指定生成器提供模板的全部运行时货箱。 */
  disposeCargoForGenerator(generatorEntityId: string): void {
    for (const [key, cargo] of this.state.conveyorCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.disposeConveyorCargo(cargo);
      this.state.conveyorCargoMeshes.delete(key);
    }
    for (const [key, cargo] of this.state.stackerCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.disposeStackerCargo(cargo);
      this.state.stackerCargoMeshes.delete(key);
    }
    for (const [key, cargo] of this.state.rgvCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.host.disposeGeneratedCargo(cargo);
      this.state.rgvCargoMeshes.delete(key);
    }
    for (const [key, cargo] of this.state.rgvNlCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.host.disposeGeneratedCargo(cargo);
      this.state.rgvNlCargoMeshes.delete(key);
    }
    for (const [key, cargo] of this.state.shuttleCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.host.disposeGeneratedCargo(cargo);
      this.state.shuttleCargoMeshes.delete(key);
    }
    for (const [key, cargo] of this.state.liftCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.host.disposeGeneratedCargo(cargo);
      this.state.liftCargoMeshes.delete(key);
    }
    for (const [key, cargo] of this.state.agvCargoMeshes.entries()) {
      if (cargo.generatorEntityId !== generatorEntityId) continue;
      this.host.disposeGeneratedCargo(cargo);
      this.state.agvCargoMeshes.delete(key);
    }
    this.disposeRetainedSlotCargo((entry) => entry.cargo.generatorEntityId === generatorEntityId);
  }

  /** 按条件销毁内置货格留存货物（预览退出 / 资产或生成器变更）。 */
  private disposeRetainedSlotCargo(predicate: (entry: RetainedSlotCargoEntry) => boolean): void {
    for (const [key, entry] of [...this.state.slotRetainedCargoMeshes.entries()]) {
      if (!predicate(entry)) continue;
      this.host.disposeGeneratedCargo(entry.cargo);
      this.state.slotRetainedCargoMeshes.delete(key);
    }
  }

  /** 货格实体被删除时销毁其格口上的全部留存货物。 */
  disposeRetainedSlotCargoForLocator(locatorEntityId: string): void {
    this.disposeRetainedSlotCargo((entry) => entry.locatorEntityId === locatorEntityId);
  }

  /** 按 key 释放单个堆垛机保留货箱（如 fetch 单排同步后的清理）。 */
  disposeStackerCargoByKey(key: string): void {
    const cargo = this.state.stackerCargoMeshes.get(key);
    if (!cargo) return;
    this.disposeStackerCargo(cargo);
    this.state.stackerCargoMeshes.delete(key);
  }

  /** 按 key 释放单个多穿小车保留货箱（如 fetch 单排同步后的清理）。 */
  disposeShuttleCargoByKey(key: string): void {
    const cargo = this.state.shuttleCargoMeshes.get(key);
    if (!cargo) return;
    this.host.disposeGeneratedCargo(cargo);
    this.state.shuttleCargoMeshes.delete(key);
  }

  /** 释放门面持有的全部运行时资源。 */
  dispose(): void {
    this.unsubscribeDeviceTelemetry();
    this.conveyorDriver.clearTaskPulseQueues();
    this.agvDriver.resetMotionStates();
    this.disposeAllCargo();
    this.contextCache = new WeakMap();
    this.bindingCache = new WeakMap();
    this.injectedModels = new WeakMap();
    this.clearCandidateGroups();
  }

  private clearCandidateGroups(): void {
    for (const group of this.candidateGroups.values()) {
      group.candidates.length = 0;
      group.conflictKeys.clear();
    }
  }

  // ===== SpecializedTelemetryDriverContext 实现 =====

  disposeStackerCargo(cargo: StackerCargoRuntimeEntry): void {
    this.host.disposeGeneratedCargo(cargo);
  }

  disposeConveyorCargo(cargo: ConveyorCargoRuntimeEntry): void {
    this.host.disposeGeneratedCargo(cargo);
  }

  disposeShuttleCargo(cargo: ShuttleCargoRuntimeEntry): void {
    this.host.disposeGeneratedCargo(cargo);
  }

  getOrCreateStackerCargo(assetCode: string, side: StackerForkSide): StackerCargoRuntimeEntry {
    return this.stackerDriver.getOrCreateStackerCargo(assetCode, side);
  }

  getOrCreateConveyorCargo(assetCode: string, containerCode: string): ConveyorCargoRuntimeEntry {
    return this.conveyorDriver.getOrCreateConveyorCargo(assetCode, containerCode);
  }

  getOrCreateShuttleCargo(assetCode: string): ShuttleCargoRuntimeEntry {
    return this.shuttleDriver.getOrCreateShuttleCargo(assetCode);
  }

  /**
   * 按 task 全局接管货物实例：各专用货物表即注册表，找到其他设备持有的同 task 货箱时
   * 由其 driver 清理遥测引用并取出条目（不销毁，视觉连续）返回；空 task 不参与，返回 null。
   */
  adoptGlobalCargoByTask(task: string, claimingCargoKey: string): GeneratedCargoRuntimeEntry | null {
    if (!task) return null;
    for (const [key, cargo] of this.state.stackerCargoMeshes) {
      if (key !== claimingCargoKey && cargo.task === task) {
        return this.stackerDriver.detachClaimedCargoByKey(key);
      }
    }
    for (const [key, cargo] of this.state.conveyorCargoMeshes) {
      if (key !== claimingCargoKey && cargo.task === task) {
        return this.conveyorDriver.detachClaimedCargoByKey(key);
      }
    }
    for (const [key, cargo] of this.state.rgvCargoMeshes) {
      if (key !== claimingCargoKey && cargo.task === task) {
        return this.rgvDriver.detachClaimedCargoByKey(key);
      }
    }
    for (const [key, cargo] of this.state.rgvNlCargoMeshes) {
      if (key !== claimingCargoKey && cargo.task === task && this.rgvNlDriver.isRgvNlCargoReadyForExternalPull(cargo)) {
        return this.rgvNlDriver.detachClaimedCargoByKey(key);
      }
    }
    for (const [key, cargo] of this.state.shuttleCargoMeshes) {
      if (key !== claimingCargoKey && cargo.task === task
        && !this.shuttleDriver.isShuttleCargoPendingPlatformHandoff(cargo)) {
        return this.shuttleDriver.detachClaimedCargoByKey(key);
      }
    }
    for (const [key, cargo] of this.state.liftCargoMeshes) {
      if (key !== claimingCargoKey && cargo.task === task
        && this.liftDriver.isLiftCargoReadyForExternalPull(cargo)) {
        return this.liftDriver.detachClaimedCargoByKey(key);
      }
    }
    return null;
  }

  /** 按货物实例引用摘除（不销毁）：扫全部专用货物表定位所属条目，交由对应 driver 清理遥测引用后取出。 */
  detachClaimedCargoByReference(cargo: GeneratedCargoRuntimeEntry): GeneratedCargoRuntimeEntry | null {
    for (const [key, entry] of this.state.stackerCargoMeshes) {
      if (entry === cargo) return this.stackerDriver.detachClaimedCargoByKey(key);
    }
    for (const [key, entry] of this.state.conveyorCargoMeshes) {
      if (entry === cargo) return this.conveyorDriver.detachClaimedCargoByKey(key);
    }
    for (const [key, entry] of this.state.rgvCargoMeshes) {
      if (entry === cargo) return this.rgvDriver.detachClaimedCargoByKey(key);
    }
    for (const [key, entry] of this.state.rgvNlCargoMeshes) {
      if (entry === cargo && this.rgvNlDriver.isRgvNlCargoReadyForExternalPull(entry)) {
        return this.rgvNlDriver.detachClaimedCargoByKey(key);
      }
    }
    for (const [key, entry] of this.state.shuttleCargoMeshes) {
      if (entry === cargo) return this.shuttleDriver.detachClaimedCargoByKey(key);
    }
    for (const [key, entry] of this.state.liftCargoMeshes) {
      if (entry === cargo) return this.liftDriver.detachClaimedCargoByKey(key);
    }
    return null;
  }

  /** stacker 从 conveyor/rgv_nl 内置站台取货：按货格宿主类型分流到对应驱动。 */
  adoptConveyorPlatformCargo(locatorEntityId: string, stackerAssetCode: string): GeneratedCargoRuntimeEntry | null {
    const resolved = this.host.resolveBuiltInSlotHost(locatorEntityId);
    if (!resolved) return null;
    if (isRgvNlRuntimeModel(resolved.model)) return this.rgvNlDriver.adoptPlatformCargoForStacker(resolved.model);
    if (!isConveyorRuntimeModel(resolved.model)) return null;
    return this.conveyorDriver.adoptPlatformCargoForStacker(resolved.model, stackerAssetCode);
  }

  /** 目标货格是否为输送线内置站台（宿主为 conveyor）：站台交接不走货架 fetch 排号。 */
  isConveyorPlatformLocator(locatorEntityId: string): boolean {
    const resolved = this.host.resolveBuiltInSlotHost(locatorEntityId);
    return Boolean(resolved && isConveyorRuntimeModel(resolved.model));
  }

  /** stacker 专用：目标货格是否为 rgv_nl 内置站台。 */
  isRgvNlPlatformLocator(locatorEntityId: string): boolean {
    const resolved = this.host.resolveBuiltInSlotHost(locatorEntityId);
    return Boolean(resolved && isRgvNlRuntimeModel(resolved.model));
  }

  /** 解析 rgv_nl 内置站台在远端对接位（stackerOffset）的固定支撑点世界坐标。 */
  resolveRgvNlPlatformDockSupportPosition(locatorEntityId: string, boxIndex = 0): Vector3 | null {
    const resolved = this.host.resolveBuiltInSlotHost(locatorEntityId);
    if (!resolved || !isRgvNlRuntimeModel(resolved.model)) return null;
    return this.rgvNlDriver.resolveStackerDockSupportWorldPosition(resolved.model, resolved.locator, boxIndex);
  }

  /** 当 rgv_nl 载货台提前离开对接位时，立即结束对应堆垛机的放货动作并返回滞留货物（如有）。 */
  completeStackerPlatformDelivery(locatorEntityId: string): { completed: boolean; cargo: GeneratedCargoRuntimeEntry | null } {
    return this.stackerDriver.completePlatformDeliveryImmediately(locatorEntityId);
  }

  /** 判断是否有堆垛机正在从指定内置站台取货。 */
  isStackerFetchingFromPlatform(locatorEntityId: string): boolean {
    return this.stackerDriver.isFetchingFromPlatform(locatorEntityId);
  }

  /** stacker 向 conveyor/rgv_nl 内置站台放货：按宿主类型交接；失败时货物放回原表。 */
  placeCargoIntoConveyorPlatform(locatorEntityId: string, cargoKey: string): boolean {
    const resolved = this.host.resolveBuiltInSlotHost(locatorEntityId);
    if (!resolved) return false;
    if (isRgvNlRuntimeModel(resolved.model)) {
      if (!this.rgvNlDriver.canAcceptPlatformPlacedCargo(resolved.model, resolved.locator)) return false;
      const cargo = this.stackerDriver.detachClaimedCargoByKey(cargoKey);
      if (!cargo) return false;
      if (!this.rgvNlDriver.acceptPlatformPlacedCargo(resolved.model, resolved.locator, cargo)) {
        this.state.stackerCargoMeshes.set(cargoKey, cargo);
        return false;
      }
      return true;
    }
    if (!isConveyorRuntimeModel(resolved.model)) return false;
    // 先预检再拆引用：拒绝时 stacker 侧货物状态保持完好，回退到 command 5 销毁路径
    if (!this.conveyorDriver.canAcceptPlatformPlacedCargo(resolved.model, resolved.locator)) return false;
    const cargo = this.stackerDriver.detachClaimedCargoByKey(cargoKey);
    if (!cargo) return false;
    if (!this.conveyorDriver.acceptPlatformPlacedCargo(resolved.model, resolved.locator, cargo)) {
      this.state.stackerCargoMeshes.set(cargoKey, cargo);
      return false;
    }
    return true;
  }

  /** shuttle 向 conveyor 站台放货完成：取出货物交接给该 conveyor；失败时货物放回原表，由调用方走原销毁路径。 */
  placeShuttleCargoIntoConveyorPlatform(locatorEntityId: string, cargoKey: string): boolean {
    const resolved = this.host.resolveBuiltInSlotHost(locatorEntityId);
    if (!resolved || !isConveyorRuntimeModel(resolved.model)) return false;
    // 先预检再拆引用：拒绝时 shuttle 侧货物状态保持完好，回退到 command 5 销毁路径
    if (!this.conveyorDriver.canAcceptPlatformPlacedCargo(resolved.model, resolved.locator)) return false;
    const cargo = this.shuttleDriver.detachClaimedCargoByKey(cargoKey);
    if (!cargo) return false;
    if (!this.conveyorDriver.acceptPlatformPlacedCargo(resolved.model, resolved.locator, cargo)) {
      this.state.shuttleCargoMeshes.set(cargoKey, cargo);
      return false;
    }
    return true;
  }

  /** RGV 列接驳对齐用：列绑定实体为 conveyor 时返回其载货面中心；非 conveyor 或实体不存在返回 null（调用方回退 root 位姿）。 */
  resolveConveyorDeckCenterWorld(entityId: string): Vector3 | null {
    for (const { entityId: id, model } of this.host.collectModels()) {
      if (id !== entityId) continue;
      return isConveyorRuntimeModel(model) ? this.conveyorDriver.resolveCargoDeckCenterWorld(model) : null;
    }
    return null;
  }

  /** RGV 列放货订阅仲裁交付：先预检再拆引用，任一步失败 RGV 侧货物状态保持完好，由调用方走原销毁路径。 */
  deliverRgvCargoToConveyorColumn(entityId: string, cargoKey: string, task: string, preserveAxialPosition = false): boolean {
    for (const { entityId: id, model } of this.host.collectModels()) {
      if (id !== entityId) continue;
      if (!isConveyorRuntimeModel(model)) return false;
      if (!this.conveyorDriver.canAcceptRgvColumnPlacedCargo(model, task)) return false;
      const cargo = this.rgvDriver.detachClaimedCargoByKey(cargoKey);
      if (!cargo) return false;
      if (!this.conveyorDriver.acceptRgvColumnPlacedCargo(model, cargo, task, preserveAxialPosition)) {
        this.state.rgvCargoMeshes.set(cargoKey, cargo);
        return false;
      }
      return true;
    }
    return false;
  }

  /** RGV 持货外部拉取就绪门控：委托 rgvDriver 判定（放货意图且车已到位才允许摘除）。 */
  isRgvCargoReadyForExternalPull(cargo: GeneratedCargoRuntimeEntry): boolean {
    return this.rgvDriver.isRgvCargoReadyForExternalPull(cargo);
  }

  /** lift 从来料层 conveyor 取货：按实体 ID 解析 conveyor 后无视 task 接管其当前持货（复用 stacker 站台取货语义，向下游发 taken 波）。 */
  adoptConveyorCargoForLift(entityId: string, liftAssetCode: string): GeneratedCargoRuntimeEntry | null {
    for (const { entityId: id, model } of this.host.collectModels()) {
      if (id !== entityId) continue;
      if (!isConveyorRuntimeModel(model)) return null;
      return this.conveyorDriver.adoptPlatformCargoForStacker(model, liftAssetCode);
    }
    return null;
  }

  /** lift 向送料层 conveyor 放货交付：仅查目标当前无货，不做 task 匹配；货物优先改标接收方等待中的 task，接收方未挂单时保留 lift 货物自身 task（task_num_fin_* 标注），避免匿名货滞留无法继续流转。先预检再拆引用，任一步失败 lift 侧货物状态保持完好，由调用方保持滞留重试（不销毁）。preserveAxialPosition 语义同 RGV 列放货（滞后承接按当前轴向投影落地）。 */
  deliverLiftCargoToConveyorLayer(entityId: string, cargoKey: string, preserveAxialPosition = false): boolean {
    for (const { entityId: id, model } of this.host.collectModels()) {
      if (id !== entityId) continue;
      if (!isConveyorRuntimeModel(model)) return false;
      if (!this.conveyorDriver.canAcceptRgvColumnPlacedCargo(model, '', false)) return false;
      const cargo = this.liftDriver.detachClaimedCargoByKey(cargoKey);
      if (!cargo) return false;
      if (!this.conveyorDriver.acceptRgvColumnPlacedCargo(model, cargo, '', preserveAxialPosition, false)) {
        this.state.liftCargoMeshes.set(cargoKey, cargo);
        return false;
      }
      return true;
    }
    return false;
  }

  /** lift 持货外部拉取就绪门控：委托 liftDriver 判定（载货台到位、货在台上且非交接中才允许摘除）。 */
  isLiftCargoReadyForExternalPull(cargo: GeneratedCargoRuntimeEntry): boolean {
    return this.liftDriver.isLiftCargoReadyForExternalPull(cargo);
  }

  /** lift 层对齐/交接落点用：层绑定实体为 conveyor 时返回其货物支撑点世界坐标；非 conveyor 或实体不存在返回 null。 */
  resolveConveyorDeckSurfacePoint(entityId: string): Vector3 | null {
    for (const { entityId: id, model } of this.host.collectModels()) {
      if (id !== entityId) continue;
      return isConveyorRuntimeModel(model) ? this.conveyorDriver.resolveCargoDeckSurfacePointWorld(model) : null;
    }
    return null;
  }

  /** stacker 持货外部拉取门控：委托 stackerDriver 判定（mode==4 待收叉完毕的站台滞留货不允许摘除）。 */
  isStackerCargoPendingPlatformHandoff(cargo: GeneratedCargoRuntimeEntry): boolean {
    return this.stackerDriver.isStackerCargoPendingPlatformHandoff(cargo);
  }

  /** shuttle 站台货待收叉门控：货叉归零前不允许外部拉取或全局 task 接管。 */
  isShuttleCargoPendingPlatformHandoff(cargo: GeneratedCargoRuntimeEntry): boolean {
    return this.shuttleDriver.isShuttleCargoPendingPlatformHandoff(cargo);
  }

  // ===== 帧内私有方法 =====

  /** 首载光电同步预扫描：直接复用帧首分桶结果，跳过禁用同步、已完成与冲突设备（避免重复码永久全扫）。 */
  private applyConveyorInitialSensorSync(nowMs: number): void {
    const { candidates, conflictKeys } = this.candidateGroups.get('conveyor')!;
    for (const candidate of candidates) {
      if (candidate.model.telemetryBinding?.cargoInitialSync === false) continue;
      if (!isConveyorRuntimeModel(candidate.model) || candidate.model.conveyorTelemetry.initialSyncDone) continue;
      if (conflictKeys.has(candidate.binding.key)) continue;
      const snapshot = resolveSpecializedTelemetrySnapshot(deviceTelemetryStore, candidate.binding);
      if (!snapshot || snapshot.faulted) continue;
      if (nowMs - snapshot.receivedAt > candidate.binding.staleAfterMs) continue;
      this.conveyorDriver.applyInitialSensorSync(candidate.model, snapshot);
    }
  }

  /** 帧首单次遍历 collectModels 完成全驱动类型分桶（严守 drivers 注册序：hclift -> shuttle -> rgv）。 */
  private prepareAllFrameCandidates(): void {
    for (const group of this.candidateGroups.values()) {
      group.count = 0;
      group.changed = false;
    }
    for (const { entityId, model } of this.host.collectModels()) {
      if (!model.assetHandle || !model.stackerTelemetryReady) continue;
      const binding = model.telemetryBinding;
      if (binding?.enabled === false) continue;
      const deviceType = this.resolveSpecializedTelemetryDeviceType(model);
      if (!deviceType) continue;
      const candidate = this.getCachedCandidate(entityId, model, deviceType);
      if (!candidate) continue;
      const group = this.candidateGroups.get(deviceType)!;
      if (group.candidates[group.count] !== candidate) {
        group.candidates[group.count] = candidate;
        group.changed = true;
      }
      group.count++;
    }
    for (const group of this.candidateGroups.values()) {
      if (group.candidates.length !== group.count) group.changed = true;
      group.candidates.length = group.count;
      if (!group.changed) continue;
      group.conflictKeys = collectSpecializedTelemetryConflictKeys(group.candidates.map((candidate) => candidate.binding));
      this.performanceMetrics.candidateRebuilds++;
    }
  }

  /** 仅复查当前驱动桶内的绑定变更，使前序驱动同步改写后续驱动组 sourceId/绑定时当帧立即生效且避免重扫全场。 */
  private refreshGroupCandidates(deviceType: SpecializedTelemetryDeviceType): void {
    const group = this.candidateGroups.get(deviceType)!;
    let writeIndex = 0;
    let changed = false;
    const candidates = group.candidates;
    for (let readIndex = 0; readIndex < candidates.length; readIndex++) {
      const existing = candidates[readIndex];
      const { entityId, model } = existing;
      if (!model.assetHandle || !model.stackerTelemetryReady || model.telemetryBinding?.enabled === false) {
        changed = true;
        continue;
      }
      if (this.resolveSpecializedTelemetryDeviceType(model) !== deviceType) {
        changed = true;
        continue;
      }
      const next = this.getCachedCandidate(entityId, model, deviceType);
      if (!next) {
        changed = true;
        continue;
      }
      if (next !== existing || writeIndex !== readIndex) changed = true;
      candidates[writeIndex++] = next;
    }
    if (writeIndex !== candidates.length) {
      candidates.length = writeIndex;
      changed = true;
    }
    if (!changed) return;
    group.count = writeIndex;
    group.conflictKeys = collectSpecializedTelemetryConflictKeys(candidates.map((candidate) => candidate.binding));
    this.performanceMetrics.candidateRebuilds++;
  }

  private getCachedCandidate(entityId: string, model: ModelRuntimeEntry, deviceType: SpecializedTelemetryDeviceType): SpecializedTelemetryRuntimeEntry | null {
    const binding = model.telemetryBinding;
    const cached = this.bindingCache.get(model);
    if (cached && cached.entityId === entityId && cached.modelAssetCode === model.assetCode
      && cached.deviceType === deviceType && cached.enabled === binding?.enabled
      && cached.sourceId === binding?.sourceId && cached.configuredType === binding?.deviceType
      && cached.assetCode === binding?.assetCode && cached.staleAfterMs === binding?.staleAfterMs) return cached.candidate;
    const resolved = resolveSpecializedTelemetryBinding({ modelAssetCode: model.assetCode, deviceType, binding });
    const candidate = resolved ? { entityId, model, binding: resolved } : null;
    this.bindingCache.set(model, { entityId, modelAssetCode: model.assetCode, deviceType, enabled: binding?.enabled,
      sourceId: binding?.sourceId, configuredType: binding?.deviceType, assetCode: binding?.assetCode,
      staleAfterMs: binding?.staleAfterMs, candidate });
    return candidate;
  }

  /** 为同时命中多种专用能力的模型选择唯一驱动类型，实例绑定优先、无绑定时按注册表顺序取首个可用驱动。 */
  private resolveSpecializedTelemetryDeviceType(model: ModelRuntimeEntry): SpecializedTelemetryDeviceType | null {
    if (model.telemetryBinding?.enabled === false) return null;
    const configuredDeviceType = model.telemetryBinding?.deviceType.trim().toLowerCase();
    if (configuredDeviceType) {
      const matched = this.drivers.find(
        (driver) => matchesSpecializedDriverDeviceType(configuredDeviceType, driver.deviceType) && driver.isCapable(model),
      );
      return matched ? matched.deviceType : null;
    }
    return this.drivers.find((driver) => driver.isCapable(model))?.deviceType ?? null;
  }

  /** 仅在模型没有任何有效专用绑定时清理诊断，避免另一专用类型遍历覆盖有效状态。 */
  private clearInactiveSpecializedTelemetryDiagnostics(): void {
    for (const { entityId, model } of this.host.collectModels()) {
      if (!model.assetHandle || !model.stackerTelemetryReady) continue;
      const isSpecialized = this.drivers.some((driver) => driver.isCapable(model));
      if (!isSpecialized || this.resolveSpecializedTelemetryDeviceType(model)) continue;
      if (isPaintingLineLiftTelemetryModel(model)) continue;
      this.clearSpecializedTelemetryDiagnostics(entityId, model);
    }
  }

  /** 解析当前帧专用快照，并统一处理冲突、离线、断流和诊断状态；冲突/无快照返回 null，否则返回快照与断流标记。 */
  private resolveSpecializedTelemetryFrameSnapshot(
    candidate: SpecializedTelemetryRuntimeEntry,
    conflictKeys: ReadonlySet<string>,
    nowMs: number,
  ): { snapshot: DeviceTelemetrySnapshot; stale: boolean } | null {
    const { entityId, model, binding } = candidate;
    const snapshot = resolveSpecializedTelemetrySnapshot(deviceTelemetryStore, binding);
    const conflictReportKey = `specialized-conflict:${binding.key}`;

    if (conflictKeys.has(binding.key)) {
      const errors = ['绑定冲突：同一 sourceId/deviceType/assetCode 匹配多个专用模型，已停止驱动。'];
      this.writeSpecializedTelemetryDiagnostics(entityId, model, binding, {
        online: false,
        stale: false,
        faulted: snapshot?.faulted ?? false,
        conflict: true,
        lastReceivedAt: snapshot?.receivedAt ?? null,
        errors,
      }, snapshot ?? undefined);
      if (this.state.reportedStatuses.get(conflictReportKey) !== 'conflict') {
        this.state.reportedStatuses.set(conflictReportKey, 'conflict');
        this.host.pushLog(
          `专用遥测绑定冲突，已停止驱动：sourceId=${binding.sourceId}，deviceType=${binding.deviceType}，assetCode=${binding.assetCode}`,
        );
      }
      return null;
    }

    this.state.reportedStatuses.delete(conflictReportKey);
    if (!snapshot) {
      this.writeSpecializedTelemetryDiagnostics(entityId, model, binding, {
        online: false,
        stale: false,
        faulted: false,
        conflict: false,
        lastReceivedAt: null,
        errors: EMPTY_DIAGNOSTIC_VALUES,
      });
      return null;
    }

    const stale = nowMs - snapshot.receivedAt > binding.staleAfterMs;
    this.writeSpecializedTelemetryDiagnostics(entityId, model, binding, {
      online: !stale && !snapshot.faulted,
      stale,
      faulted: snapshot.faulted,
      conflict: false,
      lastReceivedAt: snapshot.receivedAt,
      errors: EMPTY_DIAGNOSTIC_VALUES,
    }, snapshot);
    return { snapshot, stale };
  }

  /** 把专用驱动诊断写入 Babylon metadata 和只读外部 store，不进入场景文档或撤销历史。 */
  private writeSpecializedTelemetryDiagnostics(
    entityId: string,
    model: ModelRuntimeEntry,
    binding: ResolvedSpecializedTelemetryBinding,
    status: TelemetryRuntimeDiagnosticStatus,
    snapshot?: DeviceTelemetrySnapshot,
  ): void {
    const startNodeId = snapshot ? readStringField(snapshot.fields, 'task_begin_point')?.trim() || '' : '';
    const endNodeId = snapshot ? readStringField(snapshot.fields, 'task_end_point')?.trim() || '' : '';
    const taskRoute = startNodeId && endNodeId && isAgvRuntimeModel(model)
      ? this.agvDriver.getTaskRoute(model, startNodeId, endNodeId)
      : null;
    const input = {
      ...status,
      sourceId: snapshot?.sourceId ?? binding.sourceId,
      deviceType: snapshot?.deviceType ?? binding.deviceType,
      assetCode: snapshot?.assetCode ?? binding.assetCode,
      topic: snapshot?.topic ?? null,
      sequence: snapshot?.sequence ?? null,
      sourceTimestamp: snapshot?.sourceTimestamp ?? null,
      fields: snapshot?.fields ?? EMPTY_TELEMETRY_FIELDS,
      message: snapshot?.message ?? '',
      nodeTargets: EMPTY_DIAGNOSTIC_VALUES,
      boneTargets: EMPTY_DIAGNOSTIC_VALUES,
      animationTargets: EMPTY_DIAGNOSTIC_VALUES,
      ...(startNodeId && endNodeId && isAgvRuntimeModel(model) ? {
        agvTaskRoute: {
          startNodeId,
          endNodeId,
          nodeIds: taskRoute?.nodeIds ?? [],
          trackIds: taskRoute?.trackIds ?? [],
          distance: taskRoute?.distance ?? null,
        },
      } : {}),
    };
    const metadataMatches = (metadata: TelemetryRuntimeDiagnosticStatus | undefined): boolean => !!metadata
      && metadata.online === status.online && metadata.stale === status.stale
      && metadata.faulted === status.faulted && metadata.conflict === status.conflict
      && metadata.lastReceivedAt === status.lastReceivedAt && Array.isArray(metadata.errors)
      && areTelemetryStringArraysEqual(metadata.errors, status.errors);
    const metadataChanged = !metadataMatches(model.root.metadata?.telemetryRuntime)
      || !metadataMatches(model.contentRoot.metadata?.telemetryRuntime);
    if (metadataChanged) {
      const runtimeMetadata = { ...status, errors: [...status.errors] };
      model.root.metadata = { ...(model.root.metadata ?? {}), telemetryRuntime: runtimeMetadata };
      model.contentRoot.metadata = { ...(model.contentRoot.metadata ?? {}), telemetryRuntime: runtimeMetadata };
    }
    const changed = telemetryRuntimeDiagnosticsStore.upsert(entityId, input);
    if (changed || metadataChanged) this.performanceMetrics.diagnosticWrites++;
  }

  /** 清理禁用或类型错配的专用绑定诊断，避免 Inspector 展示过期状态。 */
  private clearSpecializedTelemetryDiagnostics(entityId: string, model: ModelRuntimeEntry): void {
    telemetryRuntimeDiagnosticsStore.delete(entityId);
    for (const node of [model.root, model.contentRoot]) {
      if (!node.metadata || typeof node.metadata !== 'object') continue;
      if (!Object.hasOwn(node.metadata, 'telemetryRuntime')) continue;
      const metadata = { ...(node.metadata as Record<string, unknown>) };
      delete metadata.telemetryRuntime;
      node.metadata = metadata;
    }
  }

  /** 清除模型 root/contentRoot 上的遥测运行态 metadata，避免预览状态泄漏到编辑态 Inspector。 */
  private clearSpecializedTelemetryDiagnosticsForModel(model: ModelRuntimeEntry): void {
    for (const node of [model.root, model.contentRoot]) {
      if (!node.metadata || typeof node.metadata !== 'object') continue;
      const metadata = { ...(node.metadata as Record<string, unknown>) };
      delete metadata.telemetryRuntime;
      delete metadata.telemetry;
      delete metadata.stackerTelemetry;
      delete metadata.conveyorTelemetry;
      delete metadata.shuttleTelemetry;
      node.metadata = metadata;
    }
  }

  /** 从设备遥测快照提取外置脚本可消费的最小上下文，避免泄漏可变 store 对象。 */
  private createExternalScriptTelemetrySnapshot(snapshot: DeviceTelemetrySnapshot): ExternalModelScriptTelemetrySnapshot {
    return {
      deviceType: snapshot.deviceType,
      assetCode: snapshot.assetCode,
      faulted: snapshot.faulted,
      fields: { ...snapshot.fields },
    };
  }

  /** 同一快照的标量字段沿用签名；复杂值和原位字段修改仍执行原比较路径。 */
  private getScriptContext(snapshot: DeviceTelemetrySnapshot) {
    const cached = this.contextCache.get(snapshot);
    if (cached && cached.context.deviceType === snapshot.deviceType && cached.context.assetCode === snapshot.assetCode
      && cached.context.faulted === snapshot.faulted
      && areFlatTelemetryFieldsEqual(snapshot.fields, cached.context.fields, cached.keys)) return cached;
    const context = this.createExternalScriptTelemetrySnapshot(snapshot);
    const next = { context, keys: Object.keys(context.fields), signature: JSON.stringify(context) };
    this.contextCache.set(snapshot, next);
    this.performanceMetrics.contextSignatureBuilds++;
    return next;
  }
}
