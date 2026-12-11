import type { Scene } from '@babylonjs/core';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  clampNumber,
  filterTopLevelMotionNodes,
  getModelTransformNodes,
  getNodesProjectedBounds,
  projectPointOntoAxis,
  worldDeltaToParentLocalDelta,
} from '../../runtimeNodeGeometry';
import { isPlainRecord, readStringArrayPath } from '../../runtimeValueUtils';
import { readIntegerField, type DeviceTelemetrySnapshot } from '../../../mqtt/deviceTelemetry';
import type { LocatorRuntimeEntry, ModelRuntimeEntry } from '../../SceneRuntime';
import { resolveLocatorCellSupportWorldPosition } from '../stackerStorageLocation';
import { isConveyorRuntimeModel } from './specializedModelAssets';
import {
  createCargoHandoffState,
  type GeneratedCargoRuntimeEntry,
  type RgvTravelConstraint,
  type SpecializedTelemetryDriverContext,
  type SpecializedTelemetryHost,
  type SpecializedTelemetrySharedState,
  type StackerLiftConstraint,
} from './types';

/** 专项遥测运动驱动共享基类：统一收敛 context/scene/state/host 访问器。 */
export abstract class SpecializedKinematicDriverBase {
  protected readonly context: SpecializedTelemetryDriverContext;

  constructor(context: SpecializedTelemetryDriverContext) {
    this.context = context;
  }

  protected get scene(): Scene {
    return this.context.scene;
  }

  protected get state(): SpecializedTelemetrySharedState {
    return this.context.state;
  }

  protected get host(): SpecializedTelemetryHost {
    return this.context.host;
  }
}

/** 按路径读取有限数值配置；coerce=true 时兼容字符串数值转换。 */
export function readFiniteNumberPath(
  source: unknown,
  path: readonly string[],
  coerce = false,
): number | null {
  let current: unknown = source;
  for (const key of path) {
    if (!isPlainRecord(current)) return null;
    current = current[key];
  }
  const value = coerce ? Number(current) : current;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 从模型脚本 dataDriven 配置链按路径读取首个有效有限数值。 */
export function readDataDrivenNumber(
  model: ModelRuntimeEntry,
  path: readonly string[],
  coerce = false,
): number | null {
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    const value = readFiniteNumberPath(dataDriven, path, coerce);
    if (value !== null) return value;
  }
  return null;
}

/** 从模型脚本 dataDriven 配置链按路径读取首个非空字符串数组。 */
export function readDataDrivenStringArray(
  model: ModelRuntimeEntry,
  path: readonly string[],
): string[] {
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    const values = readStringArrayPath(dataDriven, [...path]);
    if (values.length > 0) return values;
  }
  return [];
}

/** 读取模型脚本声明的兜底节点正则；配置缺失或编译失败时回退默认正则。 */
export function readDataDrivenMotionFallbackPattern(
  model: ModelRuntimeEntry,
  motionKey: string,
  fallback: RegExp,
): RegExp {
  for (const dataDriven of model.externalScriptRuntime?.getDataDrivenConfigs() ?? []) {
    const motion = isPlainRecord(dataDriven) && isPlainRecord(dataDriven.motion) ? dataDriven.motion : {};
    const config = isPlainRecord(motion[motionKey]) ? motion[motionKey] : {};
    const patternText = typeof config.fallbackPattern === 'string' ? config.fallbackPattern.trim() : '';
    if (!patternText) continue;
    try {
      return new RegExp(patternText, 'i');
    } catch {
      return fallback;
    }
  }
  return fallback;
}

/** 读取 Inspector 模型参数中的正数配置（如速度）；缺失或非正数返回 null。 */
export function readInspectorPositiveNumber(model: ModelRuntimeEntry, key: string): number | null {
  const value = model.entitySnapshot?.components.modelAsset?.parameterValues?.[key];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** 读取参数化克隆继承的源运动节点名，普通场景节点不会进入该兼容链路。 */
export function readParametricMotionSourceNodeName(node: TransformNode): string | null {
  if (!isPlainRecord(node.metadata) || node.metadata.generatedByParametricRuntime !== true) return null;
  const sourceNodeName = typeof node.metadata.motionSourceNodeName === 'string'
    ? node.metadata.motionSourceNodeName
    : typeof node.metadata.sourceNodeName === 'string'
      ? node.metadata.sourceNodeName
      : '';
  const normalizedName = sourceNodeName.trim();
  return normalizedName || null;
}

/** 按声明节点名收集原始节点及其参数化运行时克隆（metadata.motionSourceNodeName 兼容链）。 */
export function findConfiguredParametricMotionNodes(
  model: ModelRuntimeEntry,
  scene: Scene,
  names: readonly string[],
): TransformNode[] {
  if (names.length === 0) return [];
  const nameSet = new Set(names);
  return getModelTransformNodes(model, scene).filter((node) => {
    if (nameSet.has(String(node.name ?? ''))) return true;
    const sourceNodeName = readParametricMotionSourceNodeName(node);
    return sourceNodeName !== null && nameSet.has(sourceNodeName);
  });
}

/** 收集模型变换节点并排除根节点、给定排除节点及其子树（可选同时排除祖先）。 */
export function findModelNodesExcludingSubtrees(
  model: ModelRuntimeEntry,
  scene: Scene,
  excludedNodes: readonly TransformNode[],
  excludeAncestors = false,
): TransformNode[] {
  if (excludedNodes.length === 0) {
    return getModelTransformNodes(model, scene).filter((node) => node !== model.root && node !== model.contentRoot);
  }
  const excludedSet = new Set(excludedNodes);
  return getModelTransformNodes(model, scene).filter((node) => {
    if (node === model.root || node === model.contentRoot || excludedSet.has(node)) return false;
    return !excludedNodes.some((excluded) =>
      node.isDescendantOf(excluded) || (excludeAncestors && excluded.isDescendantOf(node)),
    );
  });
}

/** 读取或记录遥测动作前的节点基线位置。 */
export function getOrCaptureNodeBaseline(
  nodeBaselines: Map<TransformNode, Vector3>,
  node: TransformNode,
): Vector3 {
  const existing = nodeBaselines.get(node);
  if (existing) return existing;
  const baseline = node.position.clone();
  nodeBaselines.set(node, baseline);
  return baseline;
}

/** 累加一组节点的世界位移，后续统一转换到各自父级本地坐标。 */
export function addWorldOffsetToMap(
  offsets: Map<TransformNode, Vector3>,
  nodes: Iterable<TransformNode>,
  worldOffset: Vector3,
): void {
  for (const node of nodes) {
    const existing = offsets.get(node) ?? Vector3.Zero();
    offsets.set(node, existing.add(worldOffset));
  }
}

/** 按世界位移写回节点位置，兼容模型内容根节点的单位缩放、旋转和父级层级。 */
export function applyWorldOffsetsFromBaselines(
  nodeBaselines: Map<TransformNode, Vector3>,
  offsets: ReadonlyMap<TransformNode, Vector3>,
): void {
  for (const [node, worldOffset] of offsets) {
    const baseline = getOrCaptureNodeBaseline(nodeBaselines, node);
    node.position = baseline.add(worldDeltaToParentLocalDelta(node, worldOffset));
  }
}

/** 将统一世界位移写回顶层运动节点（自动过滤嵌套子节点避免重复叠加）。 */
export function applyUniformWorldOffsetFromBaselines(
  nodeBaselines: Map<TransformNode, Vector3>,
  nodes: TransformNode[],
  worldOffset: Vector3,
): void {
  for (const node of filterTopLevelMotionNodes(nodes)) {
    const baseline = getOrCaptureNodeBaseline(nodeBaselines, node);
    node.position = baseline.add(worldDeltaToParentLocalDelta(node, worldOffset));
  }
}

/** 读取或重建沿轨道轴的水平行程约束。 */
export function resolveTrackTravelConstraint(
  current: RgvTravelConstraint | null,
  travelAxis: Vector3,
  getFixedNodes: () => TransformNode[],
  getMovingNodes: () => TransformNode[],
): RgvTravelConstraint | null {
  if (current && Vector3.Dot(current.axis, travelAxis) > 0.999) return current;
  const fixedBounds = getNodesProjectedBounds(getFixedNodes(), travelAxis);
  const movingBounds = getNodesProjectedBounds(getMovingNodes(), travelAxis);
  if (!fixedBounds || !movingBounds) return null;
  return {
    axis: travelAxis.clone(),
    trackMin: fixedBounds.min,
    trackMax: fixedBounds.max,
    movingMin: movingBounds.min,
    movingMax: movingBounds.max,
  };
}

/** 将目标位置投影到行走轴并限制在轨道约束范围内。 */
export function constrainPointToTrack(
  rootBasePosition: Vector3,
  position: Vector3,
  travelAxis: Vector3,
  constraint: RgvTravelConstraint | null,
): Vector3 {
  const projectedPosition = projectPointOntoAxis(rootBasePosition, travelAxis, position);
  if (!constraint) return projectedPosition;
  const requestedDelta = Vector3.Dot(projectedPosition.subtract(rootBasePosition), constraint.axis);
  const minDelta = constraint.trackMin - constraint.movingMin;
  const maxDelta = constraint.trackMax - constraint.movingMax;
  const clampedDelta = minDelta <= maxDelta
    ? clampNumber(requestedDelta, minDelta, maxDelta)
    : (constraint.trackMin + constraint.trackMax - constraint.movingMin - constraint.movingMax) / 2;
  return rootBasePosition.add(constraint.axis.scale(clampedDelta));
}

/** 读取或重建沿竖直轴的升降行程约束。 */
export function resolveLiftTravelConstraint(
  current: StackerLiftConstraint | null,
  upAxis: Vector3,
  getFrameNodes: () => TransformNode[],
  getMovingNodes: () => TransformNode[],
): StackerLiftConstraint | null {
  if (current && Vector3.Dot(current.axis, upAxis) > 0.999) return current;
  const frameBounds = getNodesProjectedBounds(getFrameNodes(), upAxis);
  const movingBounds = getNodesProjectedBounds(getMovingNodes(), upAxis);
  if (!frameBounds || !movingBounds) return null;
  return {
    axis: upAxis.clone(),
    frameMin: frameBounds.min,
    frameMax: frameBounds.max,
    movingMin: movingBounds.min,
    movingMax: movingBounds.max,
  };
}

/** 将升降偏移限制在物理行程或配置行程交集内。 */
export function clampLiftOffsetWithConstraint(
  offset: number,
  constraint: StackerLiftConstraint | null,
  minLimit = 0,
  maxLimit = Number.POSITIVE_INFINITY,
  intersectWithLimits = false,
): number {
  let min = minLimit;
  let max = maxLimit;
  if (constraint) {
    const physicalMin = constraint.frameMin - constraint.movingMin;
    const physicalMax = constraint.frameMax - constraint.movingMax;
    if (physicalMin <= physicalMax) {
      min = intersectWithLimits ? Math.max(min, physicalMin) : physicalMin;
      max = intersectWithLimits ? Math.min(max, physicalMax) : physicalMax;
    }
  }
  return clampNumber(offset, Math.min(min, max), Math.max(min, max));
}

/** 创建或复用运行时生成的货箱条目；可视化模板不写入场景文档。 */
export function getOrCreateGeneratedCargoEntry<T extends GeneratedCargoRuntimeEntry>(
  store: Map<string, T>,
  key: string,
  rootName: string,
  scene: Scene,
  assetCode: string,
  containerCode = '',
): T {
  const existing = store.get(key);
  if (existing) return existing;
  const entry = {
    assetCode,
    containerCode,
    task: '',
    root: new TransformNode(rootName, scene),
    outputOwner: null,
    fallback: null,
    generatorEntityId: null,
    handoff: null,
    axialLengthCache: null,
    lockedWorldRotation: null,
  } as T;
  store.set(key, entry);
  return entry;
}

/** 按键销毁运行时货箱条目，不存在时幂等跳过。 */
export function disposeCargoEntryByKey<T extends GeneratedCargoRuntimeEntry>(
  store: Map<string, T>,
  key: string,
  dispose: (cargo: T) => void,
): void {
  const cargo = store.get(key);
  if (!cargo) return;
  dispose(cargo);
  store.delete(key);
}

/** 按资产编号批量销毁运行时货箱条目。 */
export function disposeCargoEntriesByAssetCode<T extends GeneratedCargoRuntimeEntry>(
  store: Map<string, T>,
  assetCode: string,
  dispose: (cargo: T) => void,
): void {
  for (const [key, cargo] of store.entries()) {
    if (cargo.assetCode !== assetCode) continue;
    dispose(cargo);
    store.delete(key);
  }
}

/** 全局接管货箱收尾：释放旧占位条目、换绑身份、记录交接插值起点并写入目标映射。 */
export function finalizeAdoptedCargoEntry<T extends GeneratedCargoRuntimeEntry>(
  store: Map<string, T>,
  cargoKey: string,
  assetCode: string,
  task: string,
  containerCode: string,
  adopted: T,
  disposePlaceholder: (cargo: T) => void,
): void {
  const placeholder = store.get(cargoKey);
  if (placeholder && placeholder !== adopted) disposePlaceholder(placeholder);
  adopted.assetCode = assetCode;
  adopted.task = task;
  adopted.containerCode = containerCode || adopted.containerCode;
  adopted.handoff = createCargoHandoffState(adopted);
  store.set(cargoKey, adopted);
}

/** 按实体 ID 查找输送线运行时模型，命中非输送线或缺失时返回 null。 */
export function findConveyorModelByEntityId(
  host: SpecializedTelemetryHost,
  entityId: string,
): ModelRuntimeEntry | null {
  for (const entry of host.collectModels()) {
    if (entry.entityId !== entityId) continue;
    return isConveyorRuntimeModel(entry.model) ? entry.model : null;
  }
  return null;
}

/** 使用 locator 首格底面高度作为支撑位回退，水平坐标取 locator 原点。 */
export function getWarehouseLocatorSupportPosition(locator: LocatorRuntimeEntry): Vector3 {
  const supportPosition = resolveLocatorCellSupportWorldPosition(locator, 0);
  const position = locator.root.getAbsolutePosition();
  return new Vector3(position.x, supportPosition?.y ?? position.y, position.z);
}

/** 读取遥测快照时间戳（源时间戳优先，否则回退接收时间戳）。 */
export function readTelemetrySnapshotTime(snapshot: DeviceTelemetrySnapshot): number {
  return snapshot.sourceTimestamp ?? snapshot.receivedAt;
}

/** 解析相邻两帧遥测之间的插值时长，异常或非正间隔回退期望推送周期。 */
export function resolveTelemetrySegmentDuration(
  model: ModelRuntimeEntry,
  previousTimeMs: number,
  nextTimeMs: number,
  defaultSegmentSeconds = 0.5,
  minSegmentSeconds = 1 / 60,
): number {
  const measuredSeconds = (nextTimeMs - previousTimeMs) / 1000;
  if (Number.isFinite(measuredSeconds) && measuredSeconds > 0) {
    return Math.max(minSegmentSeconds, measuredSeconds);
  }
  const expectedSeconds = (model.telemetryBinding?.expectedIntervalMs
    ?? defaultSegmentSeconds * 1000) / 1000;
  return Math.max(minSegmentSeconds, expectedSeconds);
}

/** 设备故障/急停一次性节流日志上报，故障解除后自动清除去重记录。 */
export function reportDeviceFaultState(
  reportedFaults: Map<string, string>,
  pushLog: (message: string) => void,
  snapshot: DeviceTelemetrySnapshot,
  deviceLabel: string,
  options: { faultKind?: string; extraEmergencyStop?: { active: boolean; message: string } } = {},
): void {
  const deviceKey = `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}`;
  const extraStop = options.extraEmergencyStop;
  if (!snapshot.faulted && !extraStop?.active) {
    reportedFaults.delete(deviceKey);
    return;
  }
  const faultMessage = snapshot.faulted
    ? snapshot.message || `errorCode=${readIntegerField(snapshot.fields, 'errorCode') ?? 0}`
    : extraStop!.message;
  if (reportedFaults.get(deviceKey) === faultMessage) return;
  reportedFaults.set(deviceKey, faultMessage);
  pushLog(`${deviceLabel} ${snapshot.assetCode} ${options.faultKind ?? '故障/急停'}：${faultMessage}`);
}

/** 按稳定 key 去重的一次性运行问题日志上报。 */
export function reportDriverIssueOnce(
  reportedKeys: Set<string>,
  pushLog: (message: string) => void,
  key: string,
  message: string,
): void {
  if (reportedKeys.has(key)) return;
  reportedKeys.add(key);
  pushLog(message);
}
