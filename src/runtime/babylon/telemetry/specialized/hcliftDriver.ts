import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  getModelAxis,
  getNodesWorldBounds,
  moveNumberTowards,
  projectWorldBoundsOntoAxis,
} from '../../runtimeNodeGeometry';
import { readIntegerField, type DeviceTelemetrySnapshot } from '../../../mqtt/deviceTelemetry';
import { resolveLocatorBoxIndex, resolveLocatorCellSupportWorldPosition } from '../stackerStorageLocation';
import type { LocatorRuntimeEntry, ModelRuntimeEntry } from '../../SceneRuntime';
import { isShuttleRuntimeModel } from './specializedModelAssets';
import { writeDeviceTelemetryMetadata } from './telemetryMetadata';
import { clearLiftMotionFrame, getLiftMotionFrame, publishLiftMotionFrame } from '../liftMotionState';
import {
  SpecializedKinematicDriverBase,
  applyUniformWorldOffsetFromBaselines,
  clampLiftOffsetWithConstraint,
  findConfiguredParametricMotionNodes,
  findModelNodesExcludingSubtrees,
  readDataDrivenNumber,
  readDataDrivenStringArray,
  readInspectorPositiveNumber,
  reportDeviceFaultState,
  reportDriverIssueOnce,
  resolveLiftTravelConstraint,
} from './kinematicDriverShared';
import {
  HCLIFT_DECK_OCCUPANCY_STALE_MS,
  LIFT_DEFAULT_LIFT_SPEED_METERS_PER_SECOND,
  type StackerLiftConstraint,
} from './types';

/**
 * 小车提升机（hclift）遥测驱动：多穿库的真实换层设备，竖版 RGV——载货台沿模型 Y 轴升降，
 * 按巷道对应多穿库换层站台货格（findLayerChangePlatformLocator：deviceAssetCode 命中优先，其次 aisleCode）。
 * lift_current_level 仅首个有效值吸附定位；task_target_level 直接驱动升降动画，不作 finish 完结门控
 * （2/5/7 均可能缺失）；work_state：10（急停）冻结；协议提供 work_state 时**仅 5（移动中）执行升降**，
 * 1（取小车中）/3（卸小车中）及 0/2/4/6 一律锁高度；work_state 缺失时沿用原占位门控。
 * 层高度口径：站台货格下表面中心世界 Y = 载货台（cargo.nodes，Box050/Box051）上表面中心。
 * 只托举多穿小车（hcliftPlatformSurfaces 发布台面实时高度供 shuttle x=-2 跟随），不交接货箱。
 */
type HcliftNodeCache = {
  assetHandle: ModelRuntimeEntry['assetHandle'];
  scriptRuntime: ModelRuntimeEntry['externalScriptRuntime'];
  scriptSignature: string;
  parameterSignature: string;
  meshesLength: number;
  deckNodes: TransformNode[] | null;
  cargoDeckNodes: TransformNode[] | null;
  appliedBaselinesRef: Map<TransformNode, Vector3> | null;
  appliedLiftOffset: number;
  publishedLiftOffset: number;
  publishedRootValues: Float32Array;
  hasPublishedSurface: boolean;
  publishedSupportY: number;
  publishedDeckCenter: Vector3;
};

export class HcliftTelemetryDriver extends SpecializedKinematicDriverBase {
  private readonly nodeCaches = new WeakMap<ModelRuntimeEntry, HcliftNodeCache>();

  private getHcliftNodeCache(model: ModelRuntimeEntry): HcliftNodeCache {
    const cached = this.nodeCaches.get(model);
    if (
      cached
      && cached.assetHandle === model.assetHandle
      && cached.scriptRuntime === model.externalScriptRuntime
      && cached.scriptSignature === model.externalScriptSignature
      && cached.parameterSignature === model.parameterSignature
      && cached.meshesLength === model.meshes.length
    ) {
      return cached;
    }
    const next: HcliftNodeCache = {
      assetHandle: model.assetHandle,
      scriptRuntime: model.externalScriptRuntime,
      scriptSignature: model.externalScriptSignature,
      parameterSignature: model.parameterSignature,
      meshesLength: model.meshes.length,
      deckNodes: null,
      cargoDeckNodes: null,
      appliedBaselinesRef: null,
      appliedLiftOffset: NaN,
      publishedLiftOffset: NaN,
      publishedRootValues: new Float32Array(16),
      hasPublishedSurface: false,
      publishedSupportY: 0,
      publishedDeckCenter: Vector3.Zero(),
    };
    this.nodeCaches.set(model, next);
    return next;
  }

  /** 只读暴露实际驱动解析的运动节点，光照分类不另建名称猜测规则。 */
  getLightingMotionNodes(model: ModelRuntimeEntry): { moving: TransformNode[]; fixed: TransformNode[] } {
    return { moving: this.findHcliftDeckNodes(model), fixed: [] };
  }

  private readonly motionObservations = new WeakMap<ModelRuntimeEntry, {
    runtimeState: ModelRuntimeEntry['hcliftTelemetry']; baseline: Vector3; deviceIdentity: string;
  }>();

  /** 对单台小车提升机应用载货台升降的遥测驱动，并发布载货台实时台面高度。 */
  applyToModel(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot, deltaSeconds: number): void {
    const runtimeState = model.hcliftTelemetry;
    const previous = this.motionObservations.get(model);
    const deviceIdentity = `${snapshot.sourceId}\0${snapshot.deviceType}\0${snapshot.assetCode}`;
    const initialized = previous?.runtimeState === runtimeState && previous.baseline === runtimeState.rootBasePosition
      && previous.deviceIdentity === deviceIdentity && getLiftMotionFrame(model) !== null;
    if (!initialized) clearLiftMotionFrame(model);
    this.reportHcliftRuntimeState(snapshot);
    writeDeviceTelemetryMetadata(model, snapshot);
    model.hcliftTelemetry.workState = readIntegerField(snapshot.fields, 'work_state');
    const lift = this.applyHcliftMotion(model, snapshot, deltaSeconds);
    this.applyHcliftNodeMotionOffsets(model);
    this.publishPlatformSurface(model, snapshot);
    publishLiftMotionFrame(model, this.scene.getFrameId(), initialized && !this.isHcliftFrozen(model, snapshot) ? deltaSeconds : 0, { lift, front: 0, back: 0 });
    this.motionObservations.set(model, { runtimeState, baseline: runtimeState.rootBasePosition, deviceIdentity });
  }

  // ===== 载货台升降 =====

  private applyHcliftMotion(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot, deltaSeconds: number): number {
    const state = model.hcliftTelemetry;
    const upAxis = getModelAxis(model.root, 'y');
    const frozen = this.isHcliftFrozen(model, snapshot);

    const locator = this.resolvePlatformLocator(model, snapshot);
    if (!locator) return 0;

    const currentLevel = readIntegerField(snapshot.fields, 'lift_current_level');
    const targetLevel = readIntegerField(snapshot.fields, 'task_target_level');
    // 偏移解析必须先于任何 liftOffset 改写：载货台基线 = 当前台面世界高度 − 当前已写回节点的位移，
    // 首帧若先吸附当前层再解析目标层，吸附位移会被重复扣除，目标层偏移被放大到站台范围之外。
    const initialLevel = !state.hasInitialLevel && currentLevel !== null && currentLevel >= 1 ? currentLevel : null;
    const initialOffset = initialLevel === null
      ? null
      : this.resolveLevelLiftOffset(model, locator, initialLevel, upAxis, snapshot);
    const levelAfterSnap = initialLevel !== null && initialOffset !== null ? initialLevel : state.targetLevel;
    const nextTargetLevel = !frozen && targetLevel !== null && targetLevel >= 1 && targetLevel !== levelAfterSnap
      ? targetLevel
      : null;
    const nextTargetOffset = nextTargetLevel === null
      ? null
      : this.resolveLevelLiftOffset(model, locator, nextTargetLevel, upAxis, snapshot);

    if (initialLevel !== null && initialOffset !== null) {
      // 首个实际层直接吸附，避免从导入姿态缓慢追赶
      state.liftOffset = initialOffset;
      state.liftTargetOffset = initialOffset;
      state.targetLevel = initialLevel;
      state.hasInitialLevel = true;
    }
    if (nextTargetLevel !== null && nextTargetOffset !== null) {
      state.targetLevel = nextTargetLevel;
      state.liftTargetOffset = nextTargetOffset;
    }

    // 初层吸附在此前完成，只观察其后真正执行的连续升降。
    const before = state.liftOffset;
    const correctedBefore = this.clampLiftOffset(model, before);
    if (this.isHcliftLiftAllowed(model, snapshot) && state.liftTargetOffset !== null) {
      state.liftOffset = moveNumberTowards(state.liftOffset, state.liftTargetOffset, this.readHcliftSpeed(model) * deltaSeconds);
    }

    state.liftOffset = this.clampLiftOffset(model, state.liftOffset);
    return frozen || before !== correctedBefore ? 0 : state.liftOffset - before;
  }

  /**
   * 升降门控（hclift work_state：0 待机/1 取小车中/2 取完/3 卸小车中/4 卸完/5 移动中/6 移动完）：
   * - 协议提供 work_state 时**只有 5（移动中）执行升降**；1（取小车中）/3（卸小车中）与
   *   0/2/4/6 一律锁高度——小车进梯、出梯期间提升机不得升降；
   * - 状态 5 仍保留占位可见的急停/故障否决（小车本身 faulted/status=10 时冻结）；
   * - work_state 缺失（null）的旧模型沿用原占位门控，避免无状态协议失步。
   * 急停（work_state=10）/faulted 始终冻结。
   */
  private isHcliftLiftAllowed(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): boolean {
    if (this.isHcliftFrozen(model, snapshot)) return false;
    const key = model.entitySnapshot?.id ?? snapshot.assetCode;
    const occupancy = this.state.hcliftDeckOccupancies.get(key);
    const workState = model.hcliftTelemetry.workState;
    if (workState !== null) {
      if (workState !== 5) return false;
      if (!occupancy || Date.now() - occupancy.updatedAtMs > HCLIFT_DECK_OCCUPANCY_STALE_MS) return true;
      return !occupancy.shuttleFaulted && occupancy.shuttleStatus !== 10;
    }
    // 兼容：无 work_state 字段的旧模型沿用原占位门控
    if (!this.hasAssociatedShuttle(model)) return true;
    if (!occupancy) return false;
    if (Date.now() - occupancy.updatedAtMs > HCLIFT_DECK_OCCUPANCY_STALE_MS) return false;
    if (occupancy.phase !== 'loaded') return false;
    return !occupancy.shuttleFaulted && occupancy.shuttleStatus !== 10;
  }

  /** 本 hclift 是否有关联的多穿小车：巷道号一致，或任一方未配置巷道时视为可能关联。 */
  private hasAssociatedShuttle(model: ModelRuntimeEntry): boolean {
    const aisleCode = this.resolveHcliftAisleCode(model);
    for (const { model: candidate } of this.host.collectModels()) {
      if (candidate === model || !isShuttleRuntimeModel(candidate)) continue;
      const rawAisle = candidate.entitySnapshot?.components.modelAsset?.parameterValues?.['aisleCode'];
      const shuttleAisle = typeof rawAisle === 'string' ? rawAisle.trim() : '';
      if (!aisleCode || !shuttleAisle || shuttleAisle === aisleCode) return true;
    }
    return false;
  }

  /** 目标层 → 载货台 Y 偏移：站台格下表面中心世界 Y − 载货台上表面基线世界 Y；层越界一次性告警并返回 null。 */
  private resolveLevelLiftOffset(
    model: ModelRuntimeEntry,
    locator: LocatorRuntimeEntry,
    level: number,
    upAxis: Vector3,
    snapshot: DeviceTelemetrySnapshot,
  ): number | null {
    const boxIndex = resolveLocatorBoxIndex({
      startColumn: locator.startColumn,
      startLayer: locator.startLayer,
      columns: locator.columns,
      layers: locator.layers,
      columnReversed: locator.columnReversed,
      toX: locator.startColumn,
      toY: level,
    });
    const supportPosition = boxIndex === null ? null : resolveLocatorCellSupportWorldPosition(locator, boxIndex);
    if (!supportPosition) {
      this.reportHcliftIssueOnce(
        `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}:level:${level}`,
        `错误：小车提升机 ${snapshot.assetCode} 目标层 ${level} 超出换层站台货格范围（层 ${locator.startLayer}-${locator.startLayer + locator.layers - 1}），已忽略移动指令。`,
      );
      return null;
    }
    const deckTopBase = this.resolveDeckTopBaseCoordinate(model, upAxis);
    if (deckTopBase === null) return null;
    return this.clampLiftOffset(model, Vector3.Dot(supportPosition, upAxis) - deckTopBase);
  }

  /** 站台解析：assetCode（站台 deviceAssetCode）优先，巷道号（Inspector aisleCode 参数，同多穿小车）其次；未匹配一次性告警。 */
  private resolvePlatformLocator(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): LocatorRuntimeEntry | null {
    const aisleCode = this.resolveHcliftAisleCode(model);
    const locator = this.host.findLayerChangePlatformLocator(snapshot.assetCode, aisleCode);
    if (!locator) {
      this.reportHcliftIssueOnce(
        `${snapshot.sourceId}:${snapshot.deviceType}:${snapshot.assetCode}:platform-missing`,
        `错误：小车提升机 ${snapshot.assetCode} 未匹配到换层站台（站台 deviceAssetCode 与巷道${aisleCode || '未配置'}均无命中），已忽略移动指令。`,
      );
    }
    return locator;
  }

  /** 读取提升机绑定的巷道编号（数据驱动遥测绑定 aisleCode，同 RGV 列绑定模式）；空串表示未配置，不参与巷道匹配。 */
  private resolveHcliftAisleCode(model: ModelRuntimeEntry): string {
    return model.telemetryBinding?.aisleCode?.trim() ?? '';
  }

  /** 载货台节点包围盒顶面在基线（liftOffset=0）时的世界 Y 投影坐标。 */
  private resolveDeckTopBaseCoordinate(model: ModelRuntimeEntry, upAxis: Vector3): number | null {
    const bounds = getNodesWorldBounds(this.findHcliftCargoDeckNodes(model));
    if (!bounds) return null;
    const projected = projectWorldBoundsOntoAxis(bounds, upAxis);
    return projected.max - model.hcliftTelemetry.liftOffset;
  }

  /** 将载货台升降偏移限制在物理行程内：整机静态框架 × 提升部件基线投影（同 lift）；约束不可用时保持 [0, +∞)。 */
  private clampLiftOffset(model: ModelRuntimeEntry, offset: number): number {
    return clampLiftOffsetWithConstraint(offset, this.getLiftConstraint(model));
  }

  /** 读取或创建升降行程约束：整机静态框架决定可升范围，提升部件基线决定端点余量。 */
  private getLiftConstraint(model: ModelRuntimeEntry): StackerLiftConstraint | null {
    const state = model.hcliftTelemetry;
    const upAxis = getModelAxis(model.root, 'y');
    const constraint = resolveLiftTravelConstraint(
      state.liftConstraint,
      upAxis,
      () => findModelNodesExcludingSubtrees(model, this.scene, this.findHcliftDeckNodes(model)),
      () => this.findHcliftDeckNodes(model),
    );
    if (constraint) state.liftConstraint = constraint;
    return constraint;
  }

  /** 把载货台升降偏移一次性写回提升部件节点，其余结构保持不动。 */
  private applyHcliftNodeMotionOffsets(model: ModelRuntimeEntry): void {
    const state = model.hcliftTelemetry;
    const cache = this.getHcliftNodeCache(model);
    if (
      cache.appliedBaselinesRef === state.nodeBaselines
      && Math.abs(cache.appliedLiftOffset - state.liftOffset) <= 1e-6
    ) {
      return;
    }
    const upAxis = getModelAxis(model.root, 'y');
    applyUniformWorldOffsetFromBaselines(
      state.nodeBaselines,
      this.findHcliftDeckNodes(model),
      upAxis.scale(state.liftOffset),
    );
    cache.appliedBaselinesRef = state.nodeBaselines;
    cache.appliedLiftOffset = state.liftOffset;
  }

  /** 发布载货台上表面实时世界 Y 与层状态：多穿小车 x=-2 换层时按巷道/assetCode 匹配跟随，到层（arrived）触发自动出梯。 */
  private publishPlatformSurface(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): void {
    const state = model.hcliftTelemetry;
    const cache = this.getHcliftNodeCache(model);
    const rootWorld = model.root.getWorldMatrix().m;
    let rootUnchanged = cache.hasPublishedSurface;
    if (rootUnchanged) {
      for (let index = 0; index < 16; index += 1) {
        if (Math.abs(rootWorld[index] - cache.publishedRootValues[index]) > 1e-6) {
          rootUnchanged = false;
          break;
        }
      }
    }
    const surfaceKey = model.entitySnapshot?.id ?? snapshot.assetCode;
    const arrived = state.liftTargetOffset !== null && Math.abs(state.liftOffset - state.liftTargetOffset) <= 1e-3;
    // 静止到位态仅轻量续期 updatedAtMs，确保 shuttle 2s 心跳判定不断联且零子网包围盒扫描。
    if (
      cache.hasPublishedSurface
      && rootUnchanged
      && Math.abs(cache.publishedLiftOffset - state.liftOffset) <= 1e-6
    ) {
      const existing = this.state.hcliftPlatformSurfaces.get(surfaceKey);
      if (existing) {
        existing.assetCode = snapshot.assetCode;
        existing.targetLevel = state.targetLevel;
        existing.arrived = arrived;
        existing.workState = state.workState;
        existing.updatedAtMs = Date.now();
        return;
      }
    }
    const bounds = getNodesWorldBounds(this.findHcliftCargoDeckNodes(model));
    if (!bounds) return;
    const supportY = projectWorldBoundsOntoAxis(bounds, getModelAxis(model.root, 'y')).max;
    const deckCenter = bounds.minimum.add(bounds.maximum).scale(0.5);
    cache.publishedSupportY = supportY;
    cache.publishedDeckCenter.copyFrom(deckCenter);
    cache.publishedLiftOffset = state.liftOffset;
    for (let index = 0; index < 16; index += 1) cache.publishedRootValues[index] = rootWorld[index];
    cache.hasPublishedSurface = true;
    this.state.hcliftPlatformSurfaces.set(surfaceKey, {
      assetCode: snapshot.assetCode,
      aisleCode: this.resolveHcliftAisleCode(model),
      supportY,
      deckCenter,
      targetLevel: state.targetLevel,
      arrived,
      workState: state.workState,
      updatedAtMs: Date.now(),
    });
  }

  /** 急停（work_state=10）与 faulted 同等冻结：不寻址、不移动。 */
  private isHcliftFrozen(model: ModelRuntimeEntry, snapshot: DeviceTelemetrySnapshot): boolean {
    return snapshot.faulted || model.hcliftTelemetry.workState === 10;
  }

  // ===== 节点与配置读取 =====

  /** 查找提升部件随动节点：模型脚本 dataDriven.motion.lift.nodes 声明，兼容参数化运行时克隆。 */
  private findHcliftDeckNodes(model: ModelRuntimeEntry): TransformNode[] {
    const cache = this.getHcliftNodeCache(model);
    if (cache.deckNodes && cache.deckNodes.every(node => !node.isDisposed())) return cache.deckNodes;
    const resolved = findConfiguredParametricMotionNodes(model, this.scene, readDataDrivenStringArray(model, ['motion', 'lift', 'nodes']));
    cache.deckNodes = resolved;
    return resolved;
  }

  /** 查找载货台节点（层对齐/台面发布口径）：dataDriven.cargo.nodes 声明，未声明回退提升部件全集。 */
  private findHcliftCargoDeckNodes(model: ModelRuntimeEntry): TransformNode[] {
    const cache = this.getHcliftNodeCache(model);
    if (cache.cargoDeckNodes && cache.cargoDeckNodes.every(node => !node.isDisposed())) return cache.cargoDeckNodes;
    const configuredNames = readDataDrivenStringArray(model, ['cargo', 'nodes']);
    if (configuredNames.length === 0) return this.findHcliftDeckNodes(model);
    const nodes = findConfiguredParametricMotionNodes(model, this.scene, configuredNames);
    const resolved = nodes.length > 0 ? nodes : this.findHcliftDeckNodes(model);
    cache.cargoDeckNodes = resolved;
    return resolved;
  }

  /** 读取载货台升降速度（米/秒）：Inspector liftSpeed 参数优先，其次 dataDriven.motion.lift.speed，最后常量兜底（同 lift 优先级）。 */
  private readHcliftSpeed(model: ModelRuntimeEntry): number {
    const inspectorSpeed = readInspectorPositiveNumber(model, 'liftSpeed');
    if (inspectorSpeed !== null) return inspectorSpeed;
    const speed = readDataDrivenNumber(model, ['motion', 'lift', 'speed'], true);
    return speed !== null && speed > 0 ? speed : LIFT_DEFAULT_LIFT_SPEED_METERS_PER_SECOND;
  }

  // ===== 上报 =====

  private reportHcliftRuntimeState(snapshot: DeviceTelemetrySnapshot): void {
    reportDeviceFaultState(this.state.reportedFaults, (msg) => this.host.pushLog(msg), snapshot, '小车提升机');
  }

  /** 小车提升机运行问题按稳定 key 只写一次 Console。 */
  private reportHcliftIssueOnce(key: string, message: string): void {
    reportDriverIssueOnce(this.state.reportedMissingTargets, (msg) => this.host.pushLog(msg), key, message);
  }
}
