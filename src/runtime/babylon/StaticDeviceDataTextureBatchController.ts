import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { AbstractMesh, BaseTexture, Material, Scene } from '@babylonjs/core';
import {
  STATIC_BATCH_MAX_SLOTS,
  STATIC_BATCH_SLOT_ATTRIBUTE,
} from './StaticBatchDataTexturePlugin.ts';
import {
  StaticGeometryDataTextureBatch,
  type StaticDtxBatchPart,
} from './StaticGeometryDataTextureBatch.ts';
import {
  ENTITY_ARRAY_MATRIX_DETERMINANT_EPSILON,
  STATIC_MERGE_MAX_INDICES,
  STATIC_MERGE_MAX_VERTICES,
  STATIC_MERGE_VERTEX_KINDS,
} from './thinInstanceBatchTypes.ts';

export type StaticDeviceRgbColor = {
  readonly r: number;
  readonly g: number;
  readonly b: number;
};

export type StaticDeviceColorInput = StaticDeviceRgbColor | string | null;

export type StaticDeviceBatchEntry = {
  readonly entityId: string;
  readonly meshes: readonly AbstractMesh[];
  readonly visible?: boolean;
  readonly pickable?: boolean;
  readonly selected?: boolean;
  readonly alarmTint?: StaticDeviceColorInput;
  /** 显式运行能力标记：任何运动/未知脚本/动态拓扑/动画均严格排除，保留原网格路径。 */
  readonly hasMotion?: boolean;
  readonly isDynamic?: boolean;
  readonly hasUnknownScript?: boolean;
  readonly hasDynamicTopologyScript?: boolean;
  readonly hasAnimations?: boolean;
};

export type StaticDeviceRegisterOptions = {
  readonly rebuildNow?: boolean;
};

export type StaticDeviceDtxControllerOptions = {
  readonly enabled?: boolean;
  readonly namePrefix?: string;
  readonly maxVerticesPerChunk?: number;
  readonly maxIndicesPerChunk?: number;
  readonly maxSlotsPerChunk?: number;
  readonly selectionHighlightColor?: StaticDeviceRgbColor;
  readonly selectionHighlightStrength?: number;
};

export type StaticDeviceDtxMetrics = {
  readonly enabled: boolean;
  readonly dirty: boolean;
  readonly registeredDeviceCount: number;
  readonly managedDeviceCount: number;
  readonly batchCount: number;
  readonly batchDrawCallCount: number;
  readonly mergedMeshCount: number;
  readonly totalMergedVertices: number;
  readonly totalMergedTriangles: number;
  readonly lutUpdateCount: number;
  readonly lutSlotWriteCount: number;
  readonly fallbackCount: number;
  readonly fallbackReasons: Readonly<Record<string, number>>;
  /** 契约不变量：严格 100% 事件驱动，恒为 0，不注册任何每帧全量巡检回调。 */
  readonly registeredFrameObserverCount: 0;
};

type DeviceRuntimeState = {
  entityId: string;
  entry: StaticDeviceBatchEntry;
  visible: boolean;
  pickable: boolean;
  selected: boolean;
  alarmTint: StaticDeviceRgbColor | null;
};

type ManagedSourceMeshSnapshot = {
  readonly entityId: string;
  readonly mesh: Mesh;
  readonly originalIsVisible: boolean;
  readonly originalIsPickable: boolean;
};

const DEFAULT_SELECTION_HIGHLIGHT_COLOR: StaticDeviceRgbColor = Object.freeze({
  r: 0.18,
  g: 0.68,
  b: 1.0,
});
const DEFAULT_SELECTION_HIGHLIGHT_STRENGTH = 0.38;
const EXCLUDED_VERTEX_KINDS = new Set([
  'world0',
  'world1',
  'world2',
  'world3',
  'instanceSelectionId',
  STATIC_BATCH_SLOT_ATTRIBUTE,
]);

/**
 * 独立于 MotionStaticBatchRuntime 的纯静态设备 DTX 合批控制器（对标 iTwin.js FeatureId + LUT 模式）：
 * - 默认关闭（enabled = false），不写入 .scene.json，不修改 SceneDocument；
 * - 100% 事件驱动：注册 0 个每帧全量巡检回调，不劫持 scene.getActiveMeshCandidates；
 * - 仅接管纯静态、不透明、无骨骼/Morph/未知拓扑脚本的设备网格，零删面（红线 R3）；
 * - 选中高亮、MQTT 告警变色、显隐切换均只写 RawTexture LUT 对应槽位像素，零拆批、零重建 VBO；
 * - 支持通过载体 mesh + faceId O(log N) 精确反查 entityId，释放/停用时优雅恢复源网格所有权。
 */
export class StaticDeviceDataTextureBatchController {
  private readonly namePrefix: string;
  private readonly maxVerticesPerChunk: number;
  private readonly maxIndicesPerChunk: number;
  private readonly maxSlotsPerChunk: number;
  private readonly selectionHighlightColor: StaticDeviceRgbColor;
  private readonly selectionHighlightStrength: number;

  private readonly devices = new Map<string, DeviceRuntimeState>();
  private readonly batches: StaticGeometryDataTextureBatch[] = [];
  private readonly batchesByEntityId = new Map<string, Set<StaticGeometryDataTextureBatch>>();
  private readonly batchByCarrierMesh = new Map<AbstractMesh, StaticGeometryDataTextureBatch>();
  private readonly managedSources = new Map<Mesh, ManagedSourceMeshSnapshot>();
  private readonly textureIdentities = new WeakMap<object, number>();
  private readonly fallbackReasons = new Map<string, number>();

  private enabled: boolean;
  private dirty = false;
  private disposed = false;
  private nextTextureIdentity = 0;
  private fallbackCount = 0;
  private lutUpdateCount = 0;
  private lutSlotWriteCount = 0;
  private batchTransactionDepth = 0;
  private readonly pendingFlushBatches = new Set<StaticGeometryDataTextureBatch>();

  constructor(
    private readonly scene: Scene,
    options: StaticDeviceDtxControllerOptions = {},
  ) {
    this.enabled = Boolean(options.enabled ?? false);
    this.namePrefix = options.namePrefix ?? '__staticDeviceDtx';
    this.maxVerticesPerChunk = options.maxVerticesPerChunk ?? STATIC_MERGE_MAX_VERTICES;
    this.maxIndicesPerChunk = options.maxIndicesPerChunk ?? STATIC_MERGE_MAX_INDICES;
    this.maxSlotsPerChunk = options.maxSlotsPerChunk ?? STATIC_BATCH_MAX_SLOTS;
    this.selectionHighlightColor = normalizeRgbColor(options.selectionHighlightColor)
      ?? DEFAULT_SELECTION_HIGHLIGHT_COLOR;
    this.selectionHighlightStrength = clampUnit(
      options.selectionHighlightStrength ?? DEFAULT_SELECTION_HIGHLIGHT_STRENGTH,
    );
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** 显式开关控制器；关闭时立刻释放载体并恢复全部源网格，保留注册表供重新启用。 */
  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    const nextEnabled = Boolean(enabled);
    if (this.enabled === nextEnabled) return;
    this.enabled = nextEnabled;
    if (!nextEnabled) {
      this.releaseActiveBatches();
      this.dirty = this.devices.size > 0;
      return;
    }
    this.dirty = this.devices.size > 0;
    this.rebuildBatchesIfDirty();
  }

  /** 批量登记或更新静态设备候选网格，不修改 SceneDocument，仅标记待合批。 */
  registerStaticDevices(
    entries: readonly StaticDeviceBatchEntry[],
    options: StaticDeviceRegisterOptions = {},
  ): number {
    if (this.disposed || entries.length === 0) return 0;
    let changed = 0;
    for (const entry of entries) {
      if (!entry.entityId) continue;
      const previous = this.devices.get(entry.entityId);
      const nextState: DeviceRuntimeState = {
        entityId: entry.entityId,
        entry,
        visible: entry.visible ?? previous?.visible ?? true,
        pickable: entry.pickable ?? previous?.pickable ?? true,
        selected: entry.selected ?? previous?.selected ?? false,
        alarmTint:
          entry.alarmTint !== undefined
            ? normalizeColorInput(entry.alarmTint)
            : previous?.alarmTint ?? null,
      };
      this.devices.set(entry.entityId, nextState);
      changed += 1;
    }
    if (changed > 0) {
      this.dirty = true;
      if (options.rebuildNow && this.enabled) {
        this.rebuildBatchesIfDirty();
      }
    }
    return changed;
  }

  /** 注销单个设备：立即在现役 LUT 隐藏该槽位并优雅恢复其原网格，避免重建前出现重影或残留拾取。 */
  unregisterDevice(entityId: string): boolean {
    if (this.disposed || !this.devices.delete(entityId)) return false;
    const activeBatches = this.batchesByEntityId.get(entityId);
    if (activeBatches) {
      for (const batch of activeBatches) {
        const changed = batch.setEntityVisible(entityId, false);
        batch.setEntityPickable(entityId, false);
        if (changed) {
          this.lutSlotWriteCount += 1;
          this.scheduleOrFlushBatch(batch);
        }
      }
      this.batchesByEntityId.delete(entityId);
    }
    for (const [mesh, snapshot] of [...this.managedSources.entries()]) {
      if (snapshot.entityId !== entityId) continue;
      this.restoreSourceMesh(snapshot);
      this.managedSources.delete(mesh);
    }
    this.dirty = true;
    return true;
  }

  /** 清空全部设备注册并释放现役批次。 */
  clearRegisteredDevices(): void {
    if (this.disposed) return;
    this.devices.clear();
    this.releaseActiveBatches();
    this.fallbackCount = 0;
    this.fallbackReasons.clear();
    this.dirty = false;
  }

  /** 仅在启用且结构脏时重建 DTX 静态合批；未变脏或未启用时零开销返回 false。 */
  rebuildBatchesIfDirty(): boolean {
    if (this.disposed || this.scene.isDisposed || !this.enabled || !this.dirty) {
      return false;
    }
    this.releaseActiveBatches();
    this.fallbackCount = 0;
    this.fallbackReasons.clear();
    this.dirty = false;

    const groupedParts = new Map<string, StaticDtxBatchPart[]>();
    const seenMeshes = new Set<Mesh>();

    for (const state of this.devices.values()) {
      const deviceBlockReason = evaluateDeviceEligibility(state.entry);
      if (deviceBlockReason) {
        const meshCount = Math.max(1, state.entry.meshes.length);
        this.recordFallback(deviceBlockReason, meshCount);
        continue;
      }

      for (const candidate of state.entry.meshes) {
        if (!(candidate instanceof Mesh)) {
          this.recordFallback('non-mesh-or-instance', 1);
          continue;
        }
        if (seenMeshes.has(candidate)) continue;
        seenMeshes.add(candidate);

        const meshBlockReason = evaluateMeshEligibility(candidate);
        if (meshBlockReason) {
          this.recordFallback(meshBlockReason, 1);
          continue;
        }

        const bucketKey = this.createBucketKey(candidate);
        if (!bucketKey) {
          this.recordFallback('unsupported-material-signature', 1);
          continue;
        }
        let bucket = groupedParts.get(bucketKey);
        if (!bucket) {
          bucket = [];
          groupedParts.set(bucketKey, bucket);
        }
        bucket.push({ entityId: state.entityId, mesh: candidate });
      }
    }

    let bucketOrdinal = 0;
    for (const parts of groupedParts.values()) {
      if (parts.length < 2) {
        this.recordFallback('singleton-bucket', parts.length);
        continue;
      }
      const batch = StaticGeometryDataTextureBatch.create(this.scene, parts, {
        namePrefix: `${this.namePrefix}_${bucketOrdinal}`,
        maxVertices: this.maxVerticesPerChunk,
        maxIndices: this.maxIndicesPerChunk,
        maxSlots: this.maxSlotsPerChunk,
        metadata: {
          staticDeviceDtxBatch: true,
        },
      });
      bucketOrdinal += 1;

      if (!batch) {
        this.recordFallback('batch-build-failed', parts.length);
        continue;
      }

      const batchedSourceMeshes = batch.getBatchedSourceMeshes();
      const skippedInBucket = parts.length - batchedSourceMeshes.size;
      if (skippedInBucket > 0) {
        this.recordFallback('chunk-tail-or-budget-skipped', skippedInBucket);
      }

      this.batches.push(batch);
      for (const carrierMesh of batch.meshes) {
        this.batchByCarrierMesh.set(carrierMesh, batch);
      }
      for (const entityId of batch.getEntityIds()) {
        let entityBatchSet = this.batchesByEntityId.get(entityId);
        if (!entityBatchSet) {
          entityBatchSet = new Set();
          this.batchesByEntityId.set(entityId, entityBatchSet);
        }
        entityBatchSet.add(batch);
      }

      // 仅隐藏真正被合批成功的源网格，未入批网格完整保留，严守红线 R3。
      for (const part of parts) {
        if (!batchedSourceMeshes.has(part.mesh)) continue;
        if (this.managedSources.has(part.mesh)) continue;
        this.managedSources.set(part.mesh, {
          entityId: part.entityId,
          mesh: part.mesh,
          originalIsVisible: part.mesh.isVisible,
          originalIsPickable: part.mesh.isPickable,
        });
        part.mesh.isVisible = false;
        part.mesh.isPickable = false;
      }

      // 一次性同步当前注册的初始显隐、选中与告警色至 LUT，最多上传 1 次。
      let anyStateChanged = false;
      for (const entityId of batch.getEntityIds()) {
        const state = this.devices.get(entityId);
        if (!state) continue;
        batch.setEntityPickable(entityId, state.pickable);
        if (!state.visible && batch.setEntityVisible(entityId, false)) {
          this.lutSlotWriteCount += 1;
          anyStateChanged = true;
        }
        if (state.alarmTint && batch.setEntityTint(entityId, state.alarmTint.r, state.alarmTint.g, state.alarmTint.b)) {
          this.lutSlotWriteCount += 1;
          anyStateChanged = true;
        }
        if (
          state.selected
          && batch.setEntityHighlight(
            entityId,
            this.selectionHighlightColor.r,
            this.selectionHighlightColor.g,
            this.selectionHighlightColor.b,
            this.selectionHighlightStrength,
          )
        ) {
          this.lutSlotWriteCount += 1;
          anyStateChanged = true;
        }
      }
      if (anyStateChanged && batch.flushStateTexture()) {
        this.lutUpdateCount += 1;
      }
    }

    return true;
  }

  /** 将多台设备的状态变更（如批量 MQTT 告警或框选）合并为单次 LUT RawTexture 上传。 */
  batchStateUpdates(updater: () => void): void {
    if (this.disposed) return;
    this.batchTransactionDepth += 1;
    try {
      updater();
    } finally {
      this.batchTransactionDepth -= 1;
      if (this.batchTransactionDepth === 0 && this.pendingFlushBatches.size > 0) {
        for (const batch of this.pendingFlushBatches) {
          if (batch.flushStateTexture()) {
            this.lutUpdateCount += 1;
          }
        }
        this.pendingFlushBatches.clear();
      }
    }
  }

  /** 事件驱动更新单设备选中高亮（仅写 LUT Row 1，不拆批、不重传顶点缓冲）。 */
  setEntitySelected(entityId: string, selected: boolean): boolean {
    if (this.disposed) return false;
    const state = this.devices.get(entityId);
    if (!state) return false;
    const nextSelected = Boolean(selected);
    if (state.selected === nextSelected) return false;
    state.selected = nextSelected;

    const batches = this.batchesByEntityId.get(entityId);
    if (!batches || batches.size === 0) return false;

    const r = nextSelected ? this.selectionHighlightColor.r : 0;
    const g = nextSelected ? this.selectionHighlightColor.g : 0;
    const b = nextSelected ? this.selectionHighlightColor.b : 0;
    const strength = nextSelected ? this.selectionHighlightStrength : 0;
    let updated = false;
    for (const batch of batches) {
      if (batch.setEntityHighlight(entityId, r, g, b, strength)) {
        this.lutSlotWriteCount += 1;
        this.scheduleOrFlushBatch(batch);
        updated = true;
      }
    }
    return updated;
  }

  /** 事件驱动更新单设备 MQTT 告警变色（color 为 null 时恢复原色；仅写 LUT Row 0 RGB）。 */
  setEntityAlarmTint(entityId: string, color: StaticDeviceColorInput): boolean {
    if (this.disposed) return false;
    const state = this.devices.get(entityId);
    if (!state) return false;
    const nextColor = normalizeColorInput(color);
    if (areRgbColorsEqual(state.alarmTint, nextColor)) return false;
    state.alarmTint = nextColor;

    const batches = this.batchesByEntityId.get(entityId);
    if (!batches || batches.size === 0) return false;

    const r = nextColor ? nextColor.r : 1;
    const g = nextColor ? nextColor.g : 1;
    const b = nextColor ? nextColor.b : 1;
    let updated = false;
    for (const batch of batches) {
      if (batch.setEntityTint(entityId, r, g, b)) {
        this.lutSlotWriteCount += 1;
        this.scheduleOrFlushBatch(batch);
        updated = true;
      }
    }
    return updated;
  }

  /** 事件驱动更新单设备显隐（仅写 LUT Row 0 Alpha，不拆批、不重传顶点缓冲）。 */
  setEntityVisible(entityId: string, visible: boolean): boolean {
    if (this.disposed) return false;
    const state = this.devices.get(entityId);
    if (!state) return false;
    const nextVisible = Boolean(visible);
    if (state.visible === nextVisible) return false;
    state.visible = nextVisible;

    const batches = this.batchesByEntityId.get(entityId);
    if (!batches || batches.size === 0) return false;

    let updated = false;
    for (const batch of batches) {
      if (batch.setEntityVisible(entityId, nextVisible)) {
        this.lutSlotWriteCount += 1;
        this.scheduleOrFlushBatch(batch);
        updated = true;
      }
    }
    return updated;
  }

  /** 事件驱动更新单设备是否允许被拾取。 */
  setEntityPickable(entityId: string, pickable: boolean): boolean {
    if (this.disposed) return false;
    const state = this.devices.get(entityId);
    if (!state) return false;
    const nextPickable = Boolean(pickable);
    if (state.pickable === nextPickable) return false;
    state.pickable = nextPickable;

    const batches = this.batchesByEntityId.get(entityId);
    if (!batches || batches.size === 0) return false;
    for (const batch of batches) {
      batch.setEntityPickable(entityId, nextPickable);
    }
    return true;
  }

  /** 供拾取控制器 / BVH 拾取链路按命中载体网格与 faceId 反查精确 entityId。 */
  pickEntityByHit(
    mesh: AbstractMesh | null | undefined,
    faceId: number | null | undefined,
  ): string | null {
    if (this.disposed || !mesh || typeof faceId !== 'number' || !Number.isInteger(faceId) || faceId < 0) {
      return null;
    }
    const batch = this.batchByCarrierMesh.get(mesh);
    if (!batch) return null;
    const hit = batch.resolvePickByFaceId(faceId, mesh, {
      respectVisibility: true,
      respectPickable: true,
    });
    return hit?.entityId ?? null;
  }

  isCarrierMesh(mesh: AbstractMesh | null | undefined): boolean {
    return Boolean(mesh && this.batchByCarrierMesh.has(mesh));
  }

  getCarrierMeshes(): readonly Mesh[] {
    return this.batches.flatMap((batch) => batch.meshes);
  }

  isManagedSourceMesh(mesh: AbstractMesh | null | undefined): boolean {
    return mesh instanceof Mesh && this.managedSources.has(mesh);
  }

  hasManagedDevice(entityId: string): boolean {
    return (this.batchesByEntityId.get(entityId)?.size ?? 0) > 0;
  }

  getMetrics(): Readonly<StaticDeviceDtxMetrics> {
    let batchDrawCallCount = 0;
    let totalMergedVertices = 0;
    let totalMergedTriangles = 0;
    for (const batch of this.batches) {
      const m = batch.getMetrics();
      batchDrawCallCount += m.chunkCount;
      totalMergedVertices += m.totalVertices;
      totalMergedTriangles += m.totalTriangles;
    }
    return Object.freeze({
      enabled: this.enabled,
      dirty: this.dirty,
      registeredDeviceCount: this.devices.size,
      managedDeviceCount: this.batchesByEntityId.size,
      batchCount: this.batches.length,
      batchDrawCallCount,
      mergedMeshCount: this.managedSources.size,
      totalMergedVertices,
      totalMergedTriangles,
      lutUpdateCount: this.lutUpdateCount,
      lutSlotWriteCount: this.lutSlotWriteCount,
      fallbackCount: this.fallbackCount,
      fallbackReasons: Object.freeze(Object.fromEntries(this.fallbackReasons)),
      registeredFrameObserverCount: 0,
    });
  }

  /** 彻底释放自身载体与状态纹理，优雅恢复所有被接管源网格的原始可见与拾取状态，绝不释放源资产。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.dirty = false;
    this.pendingFlushBatches.clear();
    this.releaseActiveBatches();
    this.devices.clear();
    this.fallbackReasons.clear();
  }

  private scheduleOrFlushBatch(batch: StaticGeometryDataTextureBatch): void {
    if (this.batchTransactionDepth > 0) {
      this.pendingFlushBatches.add(batch);
      return;
    }
    if (batch.flushStateTexture()) {
      this.lutUpdateCount += 1;
    }
  }

  private releaseActiveBatches(): void {
    this.pendingFlushBatches.clear();
    for (const snapshot of this.managedSources.values()) {
      this.restoreSourceMesh(snapshot);
    }
    this.managedSources.clear();
    this.batchesByEntityId.clear();
    this.batchByCarrierMesh.clear();
    for (const batch of this.batches.splice(0)) {
      batch.dispose();
    }
  }

  private restoreSourceMesh(snapshot: ManagedSourceMeshSnapshot): void {
    if (snapshot.mesh.isDisposed()) return;
    snapshot.mesh.isVisible = snapshot.originalIsVisible;
    snapshot.mesh.isPickable = snapshot.originalIsPickable;
  }

  private recordFallback(reason: string, count: number): void {
    this.fallbackCount += count;
    this.fallbackReasons.set(reason, (this.fallbackReasons.get(reason) ?? 0) + count);
  }

  private getTextureIdentity(texture: BaseTexture | null | undefined): number {
    if (!texture) return 0;
    const identityObject = texture.getInternalTexture() ?? texture;
    let id = this.textureIdentities.get(identityObject);
    if (!id) {
      this.nextTextureIdentity += 1;
      id = this.nextTextureIdentity;
      this.textureIdentities.set(identityObject, id);
    }
    return id;
  }

  private createBucketKey(mesh: Mesh): string | null {
    const material = mesh.material;
    if (!material) return null;
    const materialKey = this.createMaterialKey(material);
    if (!materialKey) return null;
    const vertexKinds = mesh
      .getVerticesDataKinds()
      .filter((kind) => STATIC_MERGE_VERTEX_KINDS.has(kind) && !EXCLUDED_VERTEX_KINDS.has(kind))
      .sort()
      .join(',');
    if (!vertexKinds.includes('position')) return null;
    return JSON.stringify([
      materialKey,
      vertexKinds,
      mesh.layerMask,
      mesh.renderingGroupId,
      mesh.alphaIndex,
      mesh.receiveShadows,
      mesh.applyFog,
      mesh.useVertexColors,
      mesh.overrideRenderingFillMode,
      mesh.sideOrientation,
    ]);
  }

  private createMaterialKey(material: Material): string | null {
    if (hasUnsupportedPlugins(material)) return null;
    const activeTextures = material.getActiveTextures();
    if (activeTextures.some((texture) => texture.isRenderTarget || (texture.animations?.length ?? 0) > 0)) {
      return null;
    }

    if (material instanceof PBRMaterial) {
      return JSON.stringify([
        'PBR',
        colorKey(material.albedoColor),
        colorKey(material.emissiveColor),
        colorKey(material.reflectivityColor),
        round6(material.metallic ?? -1),
        round6(material.roughness ?? -1),
        round6(material.alpha),
        round6(material.alphaCutOff),
        material.transparencyMode ?? 0,
        material.backFaceCulling,
        material.twoSidedLighting,
        material.unlit,
        material.wireframe,
        material.zOffset,
        this.textureKey(material.albedoTexture),
        this.textureKey(material.metallicTexture),
        this.textureKey(material.bumpTexture),
        this.textureKey(material.ambientTexture),
        this.textureKey(material.emissiveTexture),
        this.textureKey(material.lightmapTexture),
        this.textureKey(material.reflectionTexture),
      ]);
    }
    if (material instanceof StandardMaterial) {
      return JSON.stringify([
        'Standard',
        colorKey(material.diffuseColor),
        colorKey(material.emissiveColor),
        colorKey(material.specularColor),
        colorKey(material.ambientColor),
        round6(material.specularPower),
        round6(material.alpha),
        round6(material.alphaCutOff),
        material.backFaceCulling,
        material.disableLighting,
        material.wireframe,
        material.zOffset,
        this.textureKey(material.diffuseTexture),
        this.textureKey(material.emissiveTexture),
        this.textureKey(material.bumpTexture),
        this.textureKey(material.specularTexture),
        this.textureKey(material.ambientTexture),
        this.textureKey(material.lightmapTexture),
      ]);
    }
    return null;
  }

  private textureKey(texture: BaseTexture | null | undefined): unknown {
    if (!texture) return 0;
    const maybeUv = texture as BaseTexture & {
      uScale?: number;
      vScale?: number;
      uOffset?: number;
      vOffset?: number;
      uAng?: number;
      vAng?: number;
      wAng?: number;
    };
    return [
      this.getTextureIdentity(texture),
      texture.coordinatesIndex,
      texture.wrapU,
      texture.wrapV,
      round6(texture.level),
      texture.gammaSpace,
      round6(maybeUv.uScale ?? 1),
      round6(maybeUv.vScale ?? 1),
      round6(maybeUv.uOffset ?? 0),
      round6(maybeUv.vOffset ?? 0),
      round6(maybeUv.uAng ?? 0),
      round6(maybeUv.vAng ?? 0),
      round6(maybeUv.wAng ?? 0),
    ];
  }
}

function evaluateDeviceEligibility(entry: StaticDeviceBatchEntry): string | null {
  if (entry.hasMotion || entry.isDynamic) return 'dynamic-or-motion-device';
  if (entry.hasUnknownScript || entry.hasDynamicTopologyScript) return 'unknown-or-dynamic-script';
  if (entry.hasAnimations) return 'animated-device';
  if (!entry.meshes || entry.meshes.length === 0) return 'empty-meshes';
  return null;
}

function evaluateMeshEligibility(mesh: Mesh): string | null {
  if (mesh.isDisposed() || !mesh.geometry || mesh.getTotalVertices() <= 0) {
    return 'disposed-or-empty-geometry';
  }
  if (mesh.isAnInstance) return 'instanced-mesh';
  if (mesh.hasThinInstances) return 'has-thin-instances';
  if (mesh.skeleton) return 'has-skeleton';
  if (mesh.morphTargetManager && mesh.morphTargetManager.numTargets > 0) return 'has-morph-targets';
  if (mesh.bakedVertexAnimationManager) return 'has-baked-vertex-animation';
  if (mesh.animations.length > 0) return 'has-mesh-animations';
  if (mesh.subMeshes.length > 1) return 'multi-submesh';
  if (mesh.visibility < 1 || mesh.hasVertexAlpha) return 'transparent-or-vertex-alpha';

  const indexCount = mesh.getTotalIndices();
  if (indexCount > 0 ? indexCount % 3 !== 0 : mesh.getTotalVertices() % 3 !== 0) {
    return 'non-triangle-topology';
  }

  const material = mesh.material;
  if (!(material instanceof PBRMaterial) && !(material instanceof StandardMaterial)) {
    return 'unsupported-material-class';
  }
  if ((material.animations?.length ?? 0) > 0) return 'has-material-animations';
  if (material.alpha < 1) return 'alpha-blended-material';
  if (
    material instanceof PBRMaterial
    && (material.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHABLEND
      || material.transparencyMode === PBRMaterial.PBRMATERIAL_ALPHATESTANDBLEND)
  ) {
    return 'alpha-blended-material';
  }
  try {
    if (material.needAlphaBlendingForMesh(mesh)) return 'alpha-blended-material';
  } catch {
    return 'alpha-blended-material';
  }

  mesh.computeWorldMatrix(true);
  const det = mesh.getWorldMatrix().determinant();
  if (!Number.isFinite(det) || Math.abs(det) < ENTITY_ARRAY_MATRIX_DETERMINANT_EPSILON) {
    return 'degenerate-world-matrix';
  }

  return null;
}

function hasUnsupportedPlugins(material: Material): boolean {
  const manager = material.pluginManager as { _plugins?: Array<{ name?: string; isEnabled?: boolean }> } | null | undefined;
  const plugins = manager?._plugins;
  if (!Array.isArray(plugins) || plugins.length === 0) return false;
  // 排除已挂载了其他非默认启用插件的材质（如离线 GI、溶解入场、LED 滚动等），防止着色器冲突。
  return plugins.some((plugin) => {
    const name = plugin?.name ?? '';
    const isBuiltInPbrSubPlugin =
      name === 'PBRBRDF'
      || name === 'PBRClearCoat'
      || name === 'PBRIridescence'
      || name === 'PBRAnisotropic'
      || name === 'PBRSheen'
      || name === 'PBRSubSurface'
      || name === 'DetailMap'
      || name === 'PrePass';
    return !isBuiltInPbrSubPlugin && plugin?.isEnabled !== false;
  });
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round6(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : 0;
}

function colorKey(color: { r: number; g: number; b: number } | null | undefined): [number, number, number] {
  return color ? [round6(color.r), round6(color.g), round6(color.b)] : [0, 0, 0];
}

function normalizeRgbColor(color: StaticDeviceRgbColor | null | undefined): StaticDeviceRgbColor | null {
  if (!color || typeof color !== 'object') return null;
  if (!Number.isFinite(color.r) || !Number.isFinite(color.g) || !Number.isFinite(color.b)) {
    return null;
  }
  // 支持 0..1 浮点（兼容 Babylon Color3）
  return Object.freeze({
    r: clampUnit(color.r),
    g: clampUnit(color.g),
    b: clampUnit(color.b),
  });
}

function normalizeColorInput(color: StaticDeviceColorInput | undefined): StaticDeviceRgbColor | null {
  if (color == null) return null;
  if (typeof color === 'string') {
    const trimmed = color.trim();
    const match = /^#?([0-9a-f]{6})$/i.exec(trimmed);
    if (!match) return null;
    const hex = match[1];
    return Object.freeze({
      r: parseInt(hex.slice(0, 2), 16) / 255,
      g: parseInt(hex.slice(2, 4), 16) / 255,
      b: parseInt(hex.slice(4, 6), 16) / 255,
    });
  }
  return normalizeRgbColor(color);
}

function areRgbColorsEqual(
  left: StaticDeviceRgbColor | null,
  right: StaticDeviceRgbColor | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    Math.round(left.r * 255) === Math.round(right.r * 255)
    && Math.round(left.g * 255) === Math.round(right.g * 255)
    && Math.round(left.b * 255) === Math.round(right.b * 255)
  );
}
