import type { TransformNode } from '@babylonjs/core';
import type { ModelAssetComponent } from '../../../../editor/model/components';
import { isAgvTelemetryDeviceType } from '../../../../editor/model/telemetryBinding';
import { isPlainRecord, readStringArrayPath } from '../../runtimeValueUtils';
import type { ModelRuntimeEntry } from '../../SceneRuntime';
import {
  type ConveyorCargoTravelConfig,
  type ConveyorModelTelemetryState,
  CONVEYOR_DEFAULT_TRANSLATE_SPEED_METERS_PER_SECOND,
  createLiftStationState,
  type HcliftModelTelemetryState,
  type LiftModelTelemetryState,
  type RgvModelTelemetryState,
  type RgvNlModelTelemetryState,
  type ShuttleModelTelemetryState,
  type StackerModelTelemetryState,
} from './types';

/** 堆垛机运动轴配置：dataDriven.motion.<motionKey>.axis 可选声明（'x'/'y'/'z'）；缺省 fork='x'、travel='z'（旧模型与普通堆垛机约定）。 */
export function readStackerMotionAxis(configs: readonly unknown[], motionKey: 'travel' | 'fork'): 'x' | 'y' | 'z' {
  for (const config of configs) {
    if (!isPlainRecord(config)) continue;
    const motion = config.motion;
    if (!isPlainRecord(motion)) continue;
    const motionConfig = motion[motionKey];
    if (!isPlainRecord(motionConfig)) continue;
    const axis = motionConfig.axis;
    if (axis === 'x' || axis === 'y' || axis === 'z') return axis;
  }
  return motionKey === 'fork' ? 'x' : 'z';
}

/** 堆垛机行走轴（仅水平 x/z；dataDriven.motion.travel.axis 误配其他值时回退默认 z）。 */
export function readStackerTravelAxis(configs: readonly unknown[]): 'x' | 'z' {
  return readStackerMotionAxis(configs, 'travel') === 'x' ? 'x' : 'z';
}

/** 判断当前模型是否具备输送线驱动能力，脚本声明 devType=conveyor 或文件名兜底识别即接入。 */
export function isConveyorRuntimeModel(model: ModelRuntimeEntry): boolean {
  if (model.conveyorCapable) return true;
  for (const _config of iterateConveyorDataDrivenConfigs(model)) return true;
  return false;
}

/** 通过模型包脚本、路径和资产编号兜底识别输送线模型。 */
export function isConveyorModelAsset(modelAsset: ModelAssetComponent): boolean {
  const signature = JSON.stringify([
    modelAsset.assetCode,
    modelAsset.sourcePath,
    modelAsset.sourceUrl,
    modelAsset.parameterScriptMetadata ?? [],
    modelAsset.animationScriptMetadata ?? [],
  ]).toLowerCase();

  return signature.includes('conveyor')
    || signature.includes('roller-conveyor')
    || signature.includes('chain-conveyor')
    || signature.includes('输送')
    || signature.includes('滚筒')
    || signature.includes('链条');
}

/** AGV 由整机根节点消费绝对平面位姿，不依赖模型包外置脚本。 */
export function isAgvRuntimeModel(model: ModelRuntimeEntry): boolean {
  const modelAsset = model.entitySnapshot?.components.modelAsset ?? model.resolvedModelAsset;
  if (isAgvTelemetryDeviceType(modelAsset?.deviceType)
    || isAgvTelemetryDeviceType(modelAsset?.dataDrivenConfig?.device.devType)) return true;
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (isAgvTelemetryDeviceType(devType)) return true;
  }
  return false;
}

/** 机器人按模型包 deviceType/devType=robot 识别，关节通道由 dataDriven.motion 声明。 */
export function isRobotRuntimeModel(model: ModelRuntimeEntry): boolean {
  const modelAsset = model.entitySnapshot?.components.modelAsset ?? model.resolvedModelAsset;
  if (modelAsset?.deviceType?.trim().toLowerCase() === 'robot'
    || modelAsset?.dataDrivenConfig?.device.devType === 'robot') return true;
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    if (typeof deviceConfig.devType === 'string' && deviceConfig.devType.trim().toLowerCase() === 'robot') return true;
  }
  return false;
}

/** LED 只消费脚本遥测上下文，不由专用驱动修改节点或几何。 */
export function isLedRuntimeModel(model: ModelRuntimeEntry): boolean {
  if (model.entitySnapshot?.components.modelAsset?.deviceType?.trim().toLowerCase() === 'led') return true;
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (devType === 'led') return true;
  }
  return false;
}

/** 通过模型包脚本、元数据或路径判断当前导入模型是否是 stacker。 */
export function isStackerModelAsset(modelAsset: ModelAssetComponent): boolean {
  const signature = JSON.stringify([
    modelAsset.assetCode,
    modelAsset.sourcePath,
    modelAsset.sourceUrl,
    modelAsset.parameterScriptMetadata ?? [],
    modelAsset.animationScriptMetadata ?? [],
  ]).toLowerCase();

  return signature.includes('stacker') || signature.includes('堆垛机');
}

/** 通过模型包脚本、元数据或路径判断当前导入模型是否是 rgv。 */
export function isRgvModelAsset(modelAsset: ModelAssetComponent): boolean {
  const signature = JSON.stringify([
    modelAsset.assetCode,
    modelAsset.sourcePath,
    modelAsset.sourceUrl,
    modelAsset.parameterScriptMetadata ?? [],
    modelAsset.animationScriptMetadata ?? [],
  ]).toLowerCase();

  return signature.includes('rgv') || signature.includes('穿梭车');
}

/** 通过模型包脚本、元数据或路径判断当前导入模型是否是多穿小车。 */
export function isShuttleModelAsset(modelAsset: ModelAssetComponent): boolean {
  const signature = JSON.stringify([
    modelAsset.assetCode,
    modelAsset.sourcePath,
    modelAsset.sourceUrl,
    modelAsset.parameterScriptMetadata ?? [],
    modelAsset.animationScriptMetadata ?? [],
  ]).toLowerCase();

  return signature.includes('shuttle') || signature.includes('多穿');
}

/** 判断当前模型是否具备多穿小车驱动能力：仅按脚本声明 devType=shuttle 识别（该模型必有外置脚本，不维护 capable 标志位）。 */
export function isShuttleRuntimeModel(model: ModelRuntimeEntry): boolean {
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (devType === 'shuttle') return true;
  }
  return false;
}

/** 通过模型包脚本、元数据或路径判断当前导入模型是否是物料提升机。 */
export function isLiftModelAsset(modelAsset: ModelAssetComponent): boolean {
  const signature = JSON.stringify([
    modelAsset.assetCode,
    modelAsset.sourcePath,
    modelAsset.sourceUrl,
    modelAsset.parameterScriptMetadata ?? [],
    modelAsset.animationScriptMetadata ?? [],
  ]).toLowerCase();

  return signature.includes('lift') || signature.includes('提升机');
}

/** 判断当前模型是否具备小车提升机（hclift）驱动能力：仅按脚本声明 devType=hclift 识别（同 shuttle 策略，不维护 capable 标志）。 */
export function isHcliftRuntimeModel(model: ModelRuntimeEntry): boolean {
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (devType === 'hclift') return true;
  }
  return false;
}

/** 创建小车提升机遥测运行态，所有偏移只保存在内存中。 */
export function createHcliftTelemetryState(root: TransformNode): HcliftModelTelemetryState {
  return {
    rootBasePosition: root.position.clone(),
    liftOffset: 0,
    liftTargetOffset: null,
    liftConstraint: null,
    targetLevel: null,
    hasInitialLevel: false,
    workState: null,
    nodeBaselines: new Map(),
  };
}

/** 模型完成归一化和外置脚本初始化后，重新建立小车提升机遥测基线。 */
export function resetHcliftTelemetryState(model: ModelRuntimeEntry): void {
  model.hcliftTelemetry.rootBasePosition = model.root.position.clone();
  model.hcliftTelemetry.liftOffset = 0;
  model.hcliftTelemetry.liftTargetOffset = null;
  model.hcliftTelemetry.liftConstraint = null;
  model.hcliftTelemetry.targetLevel = null;
  model.hcliftTelemetry.hasInitialLevel = false;
  model.hcliftTelemetry.workState = null;
  model.hcliftTelemetry.nodeBaselines.clear();
}

/** 判断当前模型是否具备提升机驱动能力：仅按脚本声明 devType=lift 识别（同 shuttle 策略，中文签名不进运行时判定，防误接管）。 */
export function isLiftRuntimeModel(model: ModelRuntimeEntry): boolean {
  if (model.liftCapable) return true;
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (devType === 'lift') return true;
  }
  return false;
}

/** 创建提升机遥测运行态，所有偏移和货物占位只保存在内存中。 */
export function createLiftTelemetryState(root: TransformNode): LiftModelTelemetryState {
  return {
    rootBasePosition: root.position.clone(),
    liftOffset: 0,
    liftTargetOffset: null,
    liftConstraint: null,
    targetKey: null,
    targetSide: null,
    targetLayer: null,
    targetEntityId: null,
    arrivedTargetKey: null,
    workState: null,
    stations: [createLiftStationState(), createLiftStationState()],
    outgoingHandoffCooldown: 0,
    outgoingHandoffActive: false,
    travelAxis: null,
    nodeBaselines: new Map(),
  };
}

/** 模型完成归一化和外置脚本初始化后，重新建立提升机遥测基线。 */
export function resetLiftTelemetryState(model: ModelRuntimeEntry): void {
  model.liftTelemetry.rootBasePosition = model.root.position.clone();
  model.liftTelemetry.liftOffset = 0;
  model.liftTelemetry.liftTargetOffset = null;
  model.liftTelemetry.liftConstraint = null;
  model.liftTelemetry.targetKey = null;
  model.liftTelemetry.targetSide = null;
  model.liftTelemetry.targetLayer = null;
  model.liftTelemetry.targetEntityId = null;
  model.liftTelemetry.arrivedTargetKey = null;
  model.liftTelemetry.workState = null;
  model.liftTelemetry.stations = [createLiftStationState(), createLiftStationState()];
  model.liftTelemetry.outgoingHandoffCooldown = 0;
  model.liftTelemetry.outgoingHandoffActive = false;
  model.liftTelemetry.travelAxis = null;
  model.liftTelemetry.nodeBaselines.clear();
}

/** 创建多穿小车遥测运行态，所有偏移和货物占位只保存在内存中。 */
export function createShuttleTelemetryState(root: TransformNode): ShuttleModelTelemetryState {
  return {
    rootBasePosition: root.position.clone(),
    rootPosition: null,
    targetReferencePosition: null,
    travelConstraint: null,
    forkOffset: 0,
    forkTargetOffset: 0,
    forkStroke: null,
    cargoBaseHomeY: null,
    travelBodyHome: null,
    forkCatchUp: false,
    cargoKey: null,
    cargoBoundToFork: false,
    cargoHoldPosition: null,
    cargoHoldRotation: null,
    cargoHoldScaling: null,
    cargoFetchRow: null,
    cargoPlaceTarget: null,
    cargoPendingPlatformLocatorId: null,
    lastStatus: null,
    forkPhase: 'idle',
    statusActionDone: false,
    nodeBaselines: new Map(),
    lastTargetCellKey: null,
    lastTargetCellChangedAtMs: null,
    targetCellChangeIntervalMs: null,
    hcliftOccupancyKey: null,
    lastHcliftLayer: null,
    hcliftExitDoneKey: null,
    hcliftLoadedSawMoving: false,
    hcliftExitFlashOutY: null,
    hcliftEntryStartPosition: null,
    hcliftExitStartPosition: null,
    hcliftDeckSupportYKey: null,
    hcliftDeckSupportY: null,
    lastYFlashOffset: null,
  };
}

/** 模型完成归一化和外置脚本初始化后，重新建立多穿小车遥测基线。 */
export function resetShuttleTelemetryState(model: ModelRuntimeEntry): void {
  model.shuttleTelemetry.rootBasePosition = model.root.position.clone();
  model.shuttleTelemetry.rootPosition = null;
  model.shuttleTelemetry.targetReferencePosition = null;
  model.shuttleTelemetry.travelConstraint = null;
  model.shuttleTelemetry.forkOffset = 0;
  model.shuttleTelemetry.forkTargetOffset = 0;
  model.shuttleTelemetry.forkStroke = null;
  model.shuttleTelemetry.cargoBaseHomeY = null;
  model.shuttleTelemetry.travelBodyHome = null;
  model.shuttleTelemetry.forkCatchUp = false;
  model.shuttleTelemetry.cargoKey = null;
  model.shuttleTelemetry.cargoBoundToFork = false;
  model.shuttleTelemetry.cargoHoldPosition = null;
  model.shuttleTelemetry.cargoHoldRotation = null;
  model.shuttleTelemetry.cargoHoldScaling = null;
  model.shuttleTelemetry.cargoFetchRow = null;
  model.shuttleTelemetry.cargoPlaceTarget = null;
  model.shuttleTelemetry.cargoPendingPlatformLocatorId = null;
  model.shuttleTelemetry.lastStatus = null;
  model.shuttleTelemetry.forkPhase = 'idle';
  model.shuttleTelemetry.statusActionDone = false;
  model.shuttleTelemetry.nodeBaselines.clear();
  model.shuttleTelemetry.lastTargetCellKey = null;
  model.shuttleTelemetry.lastTargetCellChangedAtMs = null;
  model.shuttleTelemetry.targetCellChangeIntervalMs = null;
  model.shuttleTelemetry.hcliftOccupancyKey = null;
  model.shuttleTelemetry.lastHcliftLayer = null;
  model.shuttleTelemetry.hcliftExitDoneKey = null;
  model.shuttleTelemetry.hcliftLoadedSawMoving = false;
  model.shuttleTelemetry.hcliftExitFlashOutY = null;
  model.shuttleTelemetry.hcliftEntryStartPosition = null;
  model.shuttleTelemetry.hcliftExitStartPosition = null;
  model.shuttleTelemetry.hcliftDeckSupportYKey = null;
  model.shuttleTelemetry.hcliftDeckSupportY = null;
  model.shuttleTelemetry.lastYFlashOffset = null;
}

/** 判断当前模型是否具备 RGV 驱动能力：资产识别命中，或脚本声明 devType=rgv。 */
export function isRgvRuntimeModel(model: ModelRuntimeEntry): boolean {
  if (model.rgvCapable) return true;
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (devType === 'rgv') return true;
  }
  return false;
}

/** 创建诺力定制 RGV 的独立遥测状态，不与普通 RGV 或 conveyor 共用。 */
export function createRgvNlTelemetryState(): RgvNlModelTelemetryState {
  return {
    initialized: false,
    workingMode: null,
    currentOffset: 0,
    targetOffset: null,
    homeOffset: 0,
    stackerOffset: 0,
    sensorSpawnBlocked: false,
    cargoKey: null,
    currentTask: null,
    lastTask: null,
    usesExplicitMotionProtocol: false,
    lastSnapshotReceivedAt: 0,
    stackerDockHold: false,
    stackerDockHoldSnapshotAt: 0,
  };
}

/** 重置诺力定制 RGV 的全部运行状态，几何缓存以新状态对象为会话边界。 */
export function resetRgvNlTelemetryState(model: ModelRuntimeEntry): void {
  model.rgvNlTelemetry = createRgvNlTelemetryState();
}

/** 创建 RGV 遥测运行态，所有偏移和货物占位只保存在内存中。 */
export function createRgvTelemetryState(root: TransformNode): RgvModelTelemetryState {
  return {
    rootBasePosition: root.position.clone(),
    rootPosition: null,
    travelConstraint: null,
    travelTargetPosition: null,
    travelTargetColumn: null,
    frontCargoKey: null,
    backCargoKey: null,
    frontCargoOnBoard: false,
    backCargoOnBoard: false,
    frontCargoHoldPosition: null,
    backCargoHoldPosition: null,
    frontCargoHoldRotation: null,
    backCargoHoldRotation: null,
    frontTransferProgress: 0,
    backTransferProgress: 0,
    frontLastCommand: null,
    backLastCommand: null,
    frontLastMovementZ: null,
    backLastMovementZ: null,
    nodeBaselines: new Map(),
  };
}

/** 模型完成归一化和外置脚本初始化后，重新建立 RGV 遥测基线。 */
export function resetRgvTelemetryState(model: ModelRuntimeEntry): void {
  model.rgvTelemetry.rootBasePosition = model.root.position.clone();
  model.rgvTelemetry.rootPosition = null;
  model.rgvTelemetry.travelConstraint = null;
  model.rgvTelemetry.travelTargetPosition = null;
  model.rgvTelemetry.travelTargetColumn = null;
  model.rgvTelemetry.frontCargoKey = null;
  model.rgvTelemetry.backCargoKey = null;
  model.rgvTelemetry.frontCargoOnBoard = false;
  model.rgvTelemetry.backCargoOnBoard = false;
  model.rgvTelemetry.frontCargoHoldPosition = null;
  model.rgvTelemetry.backCargoHoldPosition = null;
  model.rgvTelemetry.frontCargoHoldRotation = null;
  model.rgvTelemetry.backCargoHoldRotation = null;
  model.rgvTelemetry.frontTransferProgress = 0;
  model.rgvTelemetry.backTransferProgress = 0;
  model.rgvTelemetry.frontLastCommand = null;
  model.rgvTelemetry.backLastCommand = null;
  model.rgvTelemetry.frontLastMovementZ = null;
  model.rgvTelemetry.backLastMovementZ = null;
  model.rgvTelemetry.nodeBaselines.clear();
}

/** 遍历模型脚本声明的 conveyor dataDriven 配置块；逻辑子设备按 role 读取自己的声明。 */
function* iterateConveyorDataDrivenConfigs(model: ModelRuntimeEntry): Generator<Record<string, unknown>> {
  // 遥测代理自身不持有脚本运行时，配置读取委托给承载几何的宿主模型。
  const scriptRuntime = model.externalScriptRuntime ?? model.telemetryProxySource?.externalScriptRuntime ?? null;
  const role = model.entitySnapshot?.components?.devicePartBinding?.role ?? null;
  for (const dataDriven of scriptRuntime?.getDataDrivenConfigs() ?? []) {
    if (!isPlainRecord(dataDriven)) continue;
    if (role) {
      const subDevices = Array.isArray(dataDriven.subDevices) ? dataDriven.subDevices : [];
      for (const subDevice of subDevices) {
        if (!isPlainRecord(subDevice) || subDevice.role !== role) continue;
        const deviceConfig = isPlainRecord(subDevice.device) ? subDevice.device : {};
        const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
        if (devType === 'conveyor') yield subDevice;
      }
      continue;
    }
    const deviceConfig = isPlainRecord(dataDriven.device) ? dataDriven.device : {};
    const devType = typeof deviceConfig.devType === 'string' ? deviceConfig.devType.trim().toLowerCase() : '';
    if (devType === 'conveyor') yield dataDriven;
  }
}

type CachedConveyorConfigEntry<T> = {
  entityConfig: unknown;
  resolvedConfig: unknown;
  scriptRuntime: ModelRuntimeEntry['externalScriptRuntime'];
  scriptSignature: string;
  parameterSignature: string;
  value: T;
};

const conveyorTravelConfigCache = new WeakMap<ModelRuntimeEntry, CachedConveyorConfigEntry<ConveyorCargoTravelConfig>>();
const conveyorSignalFieldsCache = new WeakMap<ModelRuntimeEntry, CachedConveyorConfigEntry<ConveyorCargoSignalFields>>();

function matchesConveyorConfigCache<T>(entry: CachedConveyorConfigEntry<T> | undefined, model: ModelRuntimeEntry): entry is CachedConveyorConfigEntry<T> {
  return Boolean(
    entry
    && entry.entityConfig === model.entitySnapshot?.components.modelAsset?.dataDrivenConfig
    && entry.resolvedConfig === model.resolvedModelAsset?.dataDrivenConfig
    && entry.scriptRuntime === model.externalScriptRuntime
    && entry.scriptSignature === model.externalScriptSignature
    && entry.parameterSignature === model.parameterSignature,
  );
}

/** 读取模型脚本 dataDriven.cargo.travel 声明的货物走行配置，逐键归一化；conveyor 本体无自主动画，全部走行语义集中于此。 */
export function readConveyorCargoTravelConfig(model: ModelRuntimeEntry): ConveyorCargoTravelConfig {
  const cached = conveyorTravelConfigCache.get(model);
  if (matchesConveyorConfigCache(cached, model)) return cached.value;
  let value: ConveyorCargoTravelConfig | null = null;
  for (const dataDriven of iterateConveyorDataDrivenConfigs(model)) {
    const cargo = isPlainRecord(dataDriven.cargo) ? dataDriven.cargo : null;
    const travel = cargo && isPlainRecord(cargo.travel) ? cargo.travel : null;
    if (!travel) continue;

    const rawAxis = typeof travel.axis === 'string' ? travel.axis.trim().toLowerCase() : '';
    const axis: ConveyorCargoTravelConfig['axis'] = rawAxis === 'z' ? 'z' : 'x';
    const rawSpeed = typeof travel.speed === 'number' ? travel.speed : Number(travel.speed);
    const speed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : CONVEYOR_DEFAULT_TRANSLATE_SPEED_METERS_PER_SECOND;
    const nodes = readStringArrayPath(travel, ['nodes']);
    const fields = readStringArrayPath(travel, ['fields']);
    const rawFallbackPattern = typeof travel.fallbackPattern === 'string' ? travel.fallbackPattern.trim() : '';
    const lift = cargo && isPlainRecord(cargo.lift) ? cargo.lift : null;
    const readLiftValue = (key: 'homeValue' | 'raisedValue' | 'loweringValue', fallback: number) => {
      const num = Number(lift?.[key]);
      return Number.isFinite(num) ? num : fallback;
    };

    value = {
      axis,
      speed,
      nodes,
      fallbackPattern: rawFallbackPattern || null,
      fields: fields.length > 0 ? fields : ['movement_x'],
      actionMap: readConveyorActionMap(travel.actionMap),
      ...(travel.directionSource === 'task' ? { directionSource: 'task' as const } : {}),
      ...(travel.forwardSign !== undefined ? { forwardSign: Number(travel.forwardSign) === -1 ? -1 as const : 1 as const } : {}),
      ...(lift ? { lift: {
        field: typeof lift.field === 'string' && lift.field.trim() ? lift.field.trim() : 'movement_y',
        homeValue: readLiftValue('homeValue', 0),
        raisedValue: readLiftValue('raisedValue', 1),
        loweringValue: readLiftValue('loweringValue', 2),
      } } : {}),
    };
    break;
  }
  const result: ConveyorCargoTravelConfig = value ?? {
    axis: 'x',
    speed: CONVEYOR_DEFAULT_TRANSLATE_SPEED_METERS_PER_SECOND,
    nodes: [],
    fallbackPattern: null,
    fields: ['movement_x'],
    actionMap: readConveyorActionMap(undefined),
  };
  conveyorTravelConfigCache.set(model, {
    entityConfig: model.entitySnapshot?.components.modelAsset?.dataDrivenConfig,
    resolvedConfig: model.resolvedModelAsset?.dataDrivenConfig,
    scriptRuntime: model.externalScriptRuntime,
    scriptSignature: model.externalScriptSignature,
    parameterSignature: model.parameterSignature,
    value: result,
  });
  return result;
}

/** 输送线货物生命周期信号字段名，缺省遵循 front_has_goods/back_has_goods 光电约定。 */
export type ConveyorCargoSignalFields = {
  frontHasGoods: string;
  backHasGoods: string;
};

const DEFAULT_CONVEYOR_CARGO_SIGNAL_FIELDS: ConveyorCargoSignalFields = {
  frontHasGoods: 'front_has_goods',
  backHasGoods: 'back_has_goods',
};

/** 读取模型脚本 dataDriven.cargo.surfaceOffset 声明的货物支撑面微调偏移（米，正抬负沉），未声明或非法时为 0。 */
export function readConveyorCargoSurfaceOffset(model: ModelRuntimeEntry): number {
  for (const dataDriven of iterateConveyorDataDrivenConfigs(model)) {
    const cargoConfig = isPlainRecord(dataDriven.cargo) ? dataDriven.cargo : null;
    if (!cargoConfig) continue;

    const raw = typeof cargoConfig.surfaceOffset === 'number' ? cargoConfig.surfaceOffset : Number(cargoConfig.surfaceOffset);
    return Number.isFinite(raw) ? raw : 0;
  }
  return 0;
}

/** 读取模型脚本 dataDriven.cargo 声明的货物生命周期信号字段名，未声明时遵循默认约定。 */
export function readConveyorCargoSignalFields(model: ModelRuntimeEntry): ConveyorCargoSignalFields {
  const cached = conveyorSignalFieldsCache.get(model);
  if (matchesConveyorConfigCache(cached, model)) return cached.value;
  let value: ConveyorCargoSignalFields = DEFAULT_CONVEYOR_CARGO_SIGNAL_FIELDS;
  for (const dataDriven of iterateConveyorDataDrivenConfigs(model)) {
    const cargoConfig = isPlainRecord(dataDriven.cargo) ? dataDriven.cargo : null;
    if (!cargoConfig) continue;

    const front = typeof cargoConfig.frontHasGoodsField === 'string' ? cargoConfig.frontHasGoodsField.trim() : '';
    const back = typeof cargoConfig.backHasGoodsField === 'string' ? cargoConfig.backHasGoodsField.trim() : '';
    value = {
      frontHasGoods: front || DEFAULT_CONVEYOR_CARGO_SIGNAL_FIELDS.frontHasGoods,
      backHasGoods: back || DEFAULT_CONVEYOR_CARGO_SIGNAL_FIELDS.backHasGoods,
    };
    break;
  }
  conveyorSignalFieldsCache.set(model, {
    entityConfig: model.entitySnapshot?.components.modelAsset?.dataDrivenConfig,
    resolvedConfig: model.resolvedModelAsset?.dataDrivenConfig,
    scriptRuntime: model.externalScriptRuntime,
    scriptSignature: model.externalScriptSignature,
    parameterSignature: model.parameterSignature,
    value,
  });
  return value;
}

/** 读取 movement 编码映射，缺省遵循 0=停、1=正向、2=反向。 */
function readConveyorActionMap(rawActionMap: unknown): Record<string, number> {
  const actionMap: Record<string, number> = { 0: 0, 1: 1, 2: -1 };
  if (!isPlainRecord(rawActionMap)) return actionMap;

  for (const [key, value] of Object.entries(rawActionMap)) {
    const numberValue = typeof value === 'number' ? value : Number(value);
    if (Number.isFinite(numberValue)) {
      actionMap[key] = numberValue;
    }
  }

  return actionMap;
}

/** 创建输送线运行时状态，货物占位只保存在内存。 */
export function createConveyorTelemetryState(): ConveyorModelTelemetryState {
  return {
    cargoCode: null,
    currentTask: null,
    pendingTask: null,
    lastTask: null,
    waitingTask: null,
    snapshotTask: null,
    pendingTaskAgeSeconds: 0,
    pendingPreviousTask: null,
    probeNeighbors: null,
    travelPlan: null,
    liftPhase: 'home',
    taskRoute: null,
    upstreamLinks: new Map(),
    downstreamLinks: new Map(),
    externalPulls: new Map(),
    transitedTasks: new Set(),
    lastMovementDirection: 0,
    selfDriveDirection: 0,
    cargoDriveEngaged: false,
    initialSyncDone: false,
    initialSyncSamples: 0,
    initialSyncStartedAt: null,
    initialSyncSampleKey: null,
    initialSensorHold: false,
    lastSnapshotReceivedAt: 0,
    cargoTravelOffset: 0,
    handoffEntryOffset: null,
    entryHandoffPending: false,
    platformInboundCargo: false,
    platformInboundDirection: 1,
    platformPlacedCargo: false,
    platformOutboundTaskPending: false,
  };
}

/** 模型脚本或资产编号变化后重置输送线基线，避免旧状态污染新模型。 */
export function resetConveyorTelemetryState(model: ModelRuntimeEntry): void {
  model.conveyorTelemetry.cargoCode = null;
  model.conveyorTelemetry.currentTask = null;
  model.conveyorTelemetry.pendingTask = null;
  model.conveyorTelemetry.lastTask = null;
  model.conveyorTelemetry.waitingTask = null;
  model.conveyorTelemetry.snapshotTask = null;
  model.conveyorTelemetry.pendingTaskAgeSeconds = 0;
  model.conveyorTelemetry.pendingPreviousTask = null;
  model.conveyorTelemetry.probeNeighbors = null;
  model.conveyorTelemetry.travelPlan = null;
  model.conveyorTelemetry.liftPhase = 'home';
  model.conveyorTelemetry.taskRoute = null;
  model.conveyorTelemetry.upstreamLinks.clear();
  model.conveyorTelemetry.downstreamLinks.clear();
  model.conveyorTelemetry.externalPulls.clear();
  model.conveyorTelemetry.transitedTasks.clear();
  model.conveyorTelemetry.lastMovementDirection = 0;
  model.conveyorTelemetry.selfDriveDirection = 0;
  model.conveyorTelemetry.cargoDriveEngaged = false;
  model.conveyorTelemetry.initialSyncDone = false;
  model.conveyorTelemetry.initialSyncSamples = 0;
  model.conveyorTelemetry.initialSyncStartedAt = null;
  model.conveyorTelemetry.initialSyncSampleKey = null;
  model.conveyorTelemetry.initialSensorHold = false;
  model.conveyorTelemetry.lastSnapshotReceivedAt = 0;
  model.conveyorTelemetry.cargoTravelOffset = 0;
  model.conveyorTelemetry.handoffEntryOffset = null;
  model.conveyorTelemetry.entryHandoffPending = false;
  model.conveyorTelemetry.platformInboundCargo = false;
  model.conveyorTelemetry.platformInboundDirection = 1;
  model.conveyorTelemetry.platformPlacedCargo = false;
  model.conveyorTelemetry.platformOutboundTaskPending = false;
}

/** 创建 stacker 遥测运行态，所有偏移都只保存在内存中。 */
export function createStackerTelemetryState(root: TransformNode): StackerModelTelemetryState {
  return {
    rootBasePosition: root.position.clone(),
    rootPosition: null,
    travelConstraint: null,
    liftConstraint: null,
    targetReferencePosition: null,
    liftOffset: 0,
    frontForkOffset: 0,
    backForkOffset: 0,
    lastFrameTimeMs: performance.now(),
    frontCargoKey: null,
    backCargoKey: null,
    frontCargoBoundToFork: false,
    backCargoBoundToFork: false,
    frontCargoHoldPosition: null,
    backCargoHoldPosition: null,
    frontCargoBindOffset: null,
    backCargoBindOffset: null,
    frontCargoClampSlide: null,
    backCargoClampSlide: null,
    frontCargoHoldRotation: null,
    backCargoHoldRotation: null,
    frontCargoHoldScaling: null,
    backCargoHoldScaling: null,
    frontCargoFetchRow: null,
    backCargoFetchRow: null,
    frontCargoPlaceTarget: null,
    backCargoPlaceTarget: null,
    frontCargoPendingPlatformLocatorId: null,
    backCargoPendingPlatformLocatorId: null,
    frontLastPlacedPlatformLocatorId: null,
    backLastPlacedPlatformLocatorId: null,
    frontForcedPlaceDone: false,
    backForcedPlaceDone: false,
    frontFetchPlatformLocatorId: null,
    backFetchPlatformLocatorId: null,
    frontLastCommand: null,
    backLastCommand: null,
    frontClampPhase: 'idle',
    backClampPhase: 'idle',
    frontSignalAction: null,
    backSignalAction: null,
    frontSignalExtended: false,
    backSignalExtended: false,
    frontSignalCargoPresent: null,
    backSignalCargoPresent: null,
    frontLastMovementZ: null,
    backLastMovementZ: null,
    frontPrevRawMovementZ: null,
    backPrevRawMovementZ: null,
    nodeBaselines: new Map(),
    lastTargetKey: null,
    lastFrontCellKey: null,
    forkCatchUp: false,
    frontForkStroke: null,
    backForkStroke: null,
    frontForkTargetOffset: 0,
    backForkTargetOffset: 0,
    lastFrontCellChangedAtMs: null,
    frontCellChangeIntervalMs: null,
  };
}

/** 模型完成归一化和外置脚本初始化后，重新建立 Stacker 遥测基线。 */
export function resetStackerTelemetryState(model: ModelRuntimeEntry): void {
  model.stackerTelemetry.rootBasePosition = model.root.position.clone();
  model.stackerTelemetry.rootPosition = null;
  model.stackerTelemetry.travelConstraint = null;
  model.stackerTelemetry.liftConstraint = null;
  model.stackerTelemetry.targetReferencePosition = null;
  model.stackerTelemetry.liftOffset = 0;
  model.stackerTelemetry.frontForkOffset = 0;
  model.stackerTelemetry.backForkOffset = 0;
  model.stackerTelemetry.frontCargoKey = null;
  model.stackerTelemetry.backCargoKey = null;
  model.stackerTelemetry.frontCargoBoundToFork = false;
  model.stackerTelemetry.backCargoBoundToFork = false;
  model.stackerTelemetry.frontCargoHoldPosition = null;
  model.stackerTelemetry.backCargoHoldPosition = null;
  model.stackerTelemetry.frontCargoBindOffset = null;
  model.stackerTelemetry.backCargoBindOffset = null;
  model.stackerTelemetry.frontCargoHoldRotation = null;
  model.stackerTelemetry.backCargoHoldRotation = null;
  model.stackerTelemetry.frontCargoHoldScaling = null;
  model.stackerTelemetry.backCargoHoldScaling = null;
  model.stackerTelemetry.frontCargoFetchRow = null;
  model.stackerTelemetry.backCargoFetchRow = null;
  model.stackerTelemetry.frontCargoPlaceTarget = null;
  model.stackerTelemetry.backCargoPlaceTarget = null;
  model.stackerTelemetry.frontCargoPendingPlatformLocatorId = null;
  model.stackerTelemetry.backCargoPendingPlatformLocatorId = null;
  model.stackerTelemetry.frontLastPlacedPlatformLocatorId = null;
  model.stackerTelemetry.backLastPlacedPlatformLocatorId = null;
  model.stackerTelemetry.frontForcedPlaceDone = false;
  model.stackerTelemetry.backForcedPlaceDone = false;
  model.stackerTelemetry.frontFetchPlatformLocatorId = null;
  model.stackerTelemetry.backFetchPlatformLocatorId = null;
  model.stackerTelemetry.frontLastCommand = null;
  model.stackerTelemetry.backLastCommand = null;
  model.stackerTelemetry.frontSignalAction = null;
  model.stackerTelemetry.backSignalAction = null;
  model.stackerTelemetry.frontSignalExtended = false;
  model.stackerTelemetry.backSignalExtended = false;
  model.stackerTelemetry.frontSignalCargoPresent = null;
  model.stackerTelemetry.backSignalCargoPresent = null;
  model.stackerTelemetry.frontLastMovementZ = null;
  model.stackerTelemetry.backLastMovementZ = null;
  model.stackerTelemetry.frontPrevRawMovementZ = null;
  model.stackerTelemetry.backPrevRawMovementZ = null;
  model.stackerTelemetry.nodeBaselines.clear();
  model.stackerTelemetry.lastTargetKey = null;
  model.stackerTelemetry.lastFrontCellKey = null;
  model.stackerTelemetry.forkCatchUp = false;
  model.stackerTelemetry.frontForkStroke = null;
  model.stackerTelemetry.backForkStroke = null;
  model.stackerTelemetry.frontForkTargetOffset = 0;
  model.stackerTelemetry.backForkTargetOffset = 0;
  model.stackerTelemetry.lastFrontCellChangedAtMs = null;
  model.stackerTelemetry.frontCellChangeIntervalMs = null;
}
