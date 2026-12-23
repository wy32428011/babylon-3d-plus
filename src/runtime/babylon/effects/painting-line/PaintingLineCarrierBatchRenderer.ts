import { BoundingSphere } from '@babylonjs/core/Culling/boundingSphere.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { matrixUploadRangesForRows, uploadMatrixRanges } from '../../thinInstanceSparseUpdates';
import {
  markPaintingLineCarrierSourceMeshSuppressed,
  removeMeshesFromSceneFast,
  restoreMeshesToScene,
} from './paintingLineBatchSuppression';
import {
  buildRigidCompositeTemplateMesh,
  multiplyMatrixArrayToBuffer,
  type RigidMergePartInput,
} from './paintingLineCarrierGeometryMerge';
import { ensureSyncedWorldMatrix } from './paintingLineRuntimeTransforms';

const MIN_BATCH_CAPACITY = 16;
const SPARSE_UPLOAD_MIN_INSTANCES = 16;
const FAST_BOUNDS_MIN_INSTANCES = 65;
const RIGID_MERGE_MIN_VEHICLES = 16;
const SPATIAL_BUCKET_MIN_VEHICLES = 24;
const SPATIAL_BUCKET_MIN_SPAN_METERS = 90;
const CARRIER_SPATIAL_CELL_METERS = 90;
const BUCKET_HYSTERESIS_METERS = 6;
const SPATIAL_BOUNDS_PADDING_METERS = 2;
const FRUSTUM_EXIT_HYSTERESIS_METERS = 3;
const DETERMINANT_EPSILON = 1e-9;

const TMP_VIEW_PROJ = new Matrix();
const TMP_FRUSTUM_PLANES: [Plane, Plane, Plane, Plane, Plane, Plane] = [
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
];
const TMP_SPHERE = new BoundingSphere(Vector3.Zero(), Vector3.Zero());
const TMP_MIN = new Vector3();
const TMP_MAX = new Vector3();
const TMP_BOUNDS_MIN = new Vector3();
const TMP_BOUNDS_MAX = new Vector3();
const TMP_LOCAL_TO_JOINT = new Matrix();

export type PaintingLineCarrierBatchEntry = {
  key: string;
  root: TransformNode | null;
  dirty: boolean;
  minimumWorld: Vector3;
  maximumWorld: Vector3;
  /** 可选：该小车运行时唯一会变动局部变换的刚性关节集合（例如 BaseCenter + 2R + 4M）。 */
  dynamicJoints?: readonly TransformNode[];
  /** 材质覆盖版本；变化时重建该车的零件模板与批次分组，不修改源网格 material。 */
  materialVersion?: number;
  /** 按源网格覆盖批次使用的材质（支持 InstancedMesh，且不影响原模型共享材质）。 */
  materialOverrides?: ReadonlyMap<AbstractMesh, Material>;
};

type CarrierPartTemplate = {
  key: string;
  cloneSource: Mesh;
  sample: AbstractMesh;
  material: Material | null;
  orientation: 1 | -1;
  geometryId: number;
  materialId: number;
  layerMask: number;
  renderingGroupId: number;
  alphaIndex: number;
  receiveShadows: boolean;
  hasVertexAlpha: boolean;
  useVertexColors: boolean;
  applyFog: boolean;
};

type CarrierPartBinding = {
  source: AbstractMesh;
  metadata: unknown;
  joint: TransformNode | null;
  /** 零件相对所属刚性关节的静态局部矩阵；null 表示几何已烘焙至关节空间（直接复用关节世界矩阵）。 */
  localToJoint: Float32Array | null;
};

type BatchEntry = {
  owner: PaintingLineCarrierBatchEntry;
  record: OriginalRootRecord;
  binding: CarrierPartBinding;
  partIndexInGroup: number;
  instanceIndex: number;
};

type CarrierBatch = {
  key: string;
  templateKey: string;
  isSpatiallyBucketed: boolean;
  mesh: Mesh;
  orientation: 1 | -1;
  sourceGeometryId: number;
  sourceMaterialId: number;
  matrices: Float32Array;
  capacity: number;
  entries: BatchEntry[];
  dirtyRows: number[];
  localCenterX: number;
  localCenterY: number;
  localCenterZ: number;
  localExtentX: number;
  localExtentY: number;
  localExtentZ: number;
  boundsMinX: number;
  boundsMinY: number;
  boundsMinZ: number;
  boundsMaxX: number;
  boundsMaxY: number;
  boundsMaxZ: number;
  hasBounds: boolean;
};

type OriginalMeshState = {
  layerMask: number;
  isPickable: boolean;
  enabled: boolean;
  removedFromScene: boolean;
};

type OriginalRootRecord = {
  root: TransformNode;
  materialVersion: number;
  dynamicJoints: readonly TransformNode[] | null;
  meshes: Set<AbstractMesh>;
  rawGroupedParts: Map<string, CarrierPartBinding[]>;
  rawTemplates: Map<string, CarrierPartTemplate>;
  mergedGroupedParts: Map<string, CarrierPartBinding[]> | null;
  mergedTemplates: Map<string, CarrierPartTemplate> | null;
  cachedMatricesByKey: Map<string, Float32Array>;
  cacheDirty: boolean;
  hasRenderable: boolean;
  bucketCellX: number | null;
  bucketCellZ: number | null;
};

export class PaintingLineCarrierBatchRenderer {
  private readonly batches: CarrierBatch[] = [];
  private readonly originalStates = new Map<AbstractMesh, OriginalMeshState>();
  private readonly originalRoots = new Map<string, OriginalRootRecord>();
  private readonly pooledRoots = new Set<string>();
  private readonly compositeTemplates = new Map<string, Mesh>();
  private readonly readyEntries: PaintingLineCarrierBatchEntry[] = [];
  private readonly readyByKey = new Map<string, TransformNode>();
  private readonly visibleEntries: PaintingLineCarrierBatchEntry[] = [];
  private readonly visibleRootIds: number[] = [];
  private readonly visibleBucketKeys: string[] = [];
  private readonly lastVisibleRootIds: number[] = [];
  private readonly lastVisibleBucketKeys: string[] = [];
  private readonly lastVisibleKeySet = new Set<string>();
  private hasLayoutCache = false;
  private lastUseRigidMerge = false;
  private lastUseSpatialBuckets = false;
  private templateVersion = 0;
  private lastMatchedTemplateVersion = -1;
  private batchOrdinal = 0;
  private compositeOrdinal = 0;

  constructor(private readonly scene: Scene) {}

  sync(entries: readonly PaintingLineCarrierBatchEntry[]): void {
    const ready = this.readyEntries;
    ready.length = 0;
    const readyByKey = this.readyByKey;
    readyByKey.clear();
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (!this.hasRenderableGeometry(entry)) continue;
      ready.push(entry);
      readyByKey.set(entry.key, entry.root!);
    }
    const toRestore: AbstractMesh[] = [];
    for (const [key, record] of this.originalRoots) {
      if (readyByKey.get(key) === record.root || this.pooledRoots.has(key)) continue;
      this.restoreOriginalRoot(key, record.meshes, toRestore);
    }
    if (toRestore.length > 0) {
      restoreMeshesToScene(this.scene, toRestore);
    }
    const newlySuppressed = new Set<AbstractMesh>();
    for (let index = 0; index < ready.length; index += 1) {
      const entry = ready[index];
      if (this.originalRoots.get(entry.key)?.root === entry.root) continue;
      this.hideOriginalMeshes(entry, newlySuppressed);
    }
    if (newlySuppressed.size > 0) {
      const removed = removeMeshesFromSceneFast(this.scene, newlySuppressed);
      for (const mesh of removed) {
        const state = this.originalStates.get(mesh);
        if (state) state.removedFromScene = true;
      }
    }
    for (let index = 0; index < ready.length; index += 1) {
      const entry = ready[index];
      if (!entry.dirty) continue;
      const record = this.originalRoots.get(entry.key);
      if (record) record.cacheDirty = true;
    }

    const camera = this.scene.activeCamera;
    let frustum: Plane[] | null = null;
    if (camera) {
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), TMP_VIEW_PROJ);
      Frustum.GetPlanesToRef(TMP_VIEW_PROJ, TMP_FRUSTUM_PLANES);
      frustum = TMP_FRUSTUM_PLANES;
    }

    const visible = this.visibleEntries;
    const visibleIds = this.visibleRootIds;
    const visibleBuckets = this.visibleBucketKeys;
    visible.length = 0;
    visibleIds.length = 0;
    visibleBuckets.length = 0;

    let minCenterX = Number.POSITIVE_INFINITY;
    let maxCenterX = Number.NEGATIVE_INFINITY;
    let minCenterZ = Number.POSITIVE_INFINITY;
    let maxCenterZ = Number.NEGATIVE_INFINITY;

    for (let index = 0; index < ready.length; index += 1) {
      const entry = ready[index];
      if (frustum) {
        if (this.lastVisibleKeySet.has(entry.key)) {
          // 视锥退出采用温和滞后裕量，抑制旋转镜头时边缘车辆逐帧进出引发高频 rebuild。
          TMP_MIN.set(
            entry.minimumWorld.x - FRUSTUM_EXIT_HYSTERESIS_METERS,
            entry.minimumWorld.y - FRUSTUM_EXIT_HYSTERESIS_METERS,
            entry.minimumWorld.z - FRUSTUM_EXIT_HYSTERESIS_METERS,
          );
          TMP_MAX.set(
            entry.maximumWorld.x + FRUSTUM_EXIT_HYSTERESIS_METERS,
            entry.maximumWorld.y + FRUSTUM_EXIT_HYSTERESIS_METERS,
            entry.maximumWorld.z + FRUSTUM_EXIT_HYSTERESIS_METERS,
          );
          TMP_SPHERE.reConstruct(TMP_MIN, TMP_MAX);
        } else {
          TMP_SPHERE.reConstruct(entry.minimumWorld, entry.maximumWorld);
        }
        if (!TMP_SPHERE.isInFrustum(frustum)) continue;
      }
      visible.push(entry);
      visibleIds.push(entry.root!.uniqueId);
      const cx = (entry.minimumWorld.x + entry.maximumWorld.x) * 0.5;
      const cz = (entry.minimumWorld.z + entry.maximumWorld.z) * 0.5;
      if (cx < minCenterX) minCenterX = cx;
      if (cx > maxCenterX) maxCenterX = cx;
      if (cz < minCenterZ) minCenterZ = cz;
      if (cz > maxCenterZ) maxCenterZ = cz;
    }

    this.lastVisibleKeySet.clear();
    for (let index = 0; index < visible.length; index += 1) {
      this.lastVisibleKeySet.add(visible[index].key);
    }

    const useRigidMerge = ready.length >= RIGID_MERGE_MIN_VEHICLES;
    const useSpatialBuckets = visible.length >= SPATIAL_BUCKET_MIN_VEHICLES
      && (
        maxCenterX - minCenterX >= SPATIAL_BUCKET_MIN_SPAN_METERS
        || maxCenterZ - minCenterZ >= SPATIAL_BUCKET_MIN_SPAN_METERS
      );

    for (let index = 0; index < visible.length; index += 1) {
      if (!useSpatialBuckets) {
        visibleBuckets.push('');
        continue;
      }
      const entry = visible[index];
      const record = this.getRootRecord(entry);
      const cx = (entry.minimumWorld.x + entry.maximumWorld.x) * 0.5;
      const cz = (entry.minimumWorld.z + entry.maximumWorld.z) * 0.5;
      visibleBuckets.push(resolveSpatialBucketKey(record, cx, cz));
    }

    let sameLayout = this.hasLayoutCache
      && this.lastUseRigidMerge === useRigidMerge
      && this.lastUseSpatialBuckets === useSpatialBuckets
      && visibleIds.length === this.lastVisibleRootIds.length;
    if (sameLayout) {
      for (let index = 0; index < visibleIds.length; index += 1) {
        if (
          visibleIds[index] !== this.lastVisibleRootIds[index]
          || visibleBuckets[index] !== this.lastVisibleBucketKeys[index]
        ) {
          sameLayout = false;
          break;
        }
      }
    }

    const templateMatches = sameLayout
      && (this.templateVersion === this.lastMatchedTemplateVersion
        || this.matchesTemplate(visible, visibleBuckets, useRigidMerge));
    if (!sameLayout) {
      const patched = this.tryPatchLayout(visible, visibleBuckets, useRigidMerge, useSpatialBuckets);
      if (patched) {
        this.lastVisibleRootIds.length = visibleIds.length;
        this.lastVisibleBucketKeys.length = visibleBuckets.length;
        for (let index = 0; index < visibleIds.length; index += 1) {
          this.lastVisibleRootIds[index] = visibleIds[index];
          this.lastVisibleBucketKeys[index] = visibleBuckets[index];
        }
        this.lastMatchedTemplateVersion = this.templateVersion;
        for (let index = 0; index < entries.length; index += 1) entries[index].dirty = false;
        return;
      }
    }
    if (!templateMatches) {
      this.rebuild(visible, visibleBuckets, useRigidMerge);
      this.lastVisibleRootIds.length = visibleIds.length;
      this.lastVisibleBucketKeys.length = visibleBuckets.length;
      for (let index = 0; index < visibleIds.length; index += 1) {
        this.lastVisibleRootIds[index] = visibleIds[index];
        this.lastVisibleBucketKeys[index] = visibleBuckets[index];
      }
      this.lastUseRigidMerge = useRigidMerge;
      this.lastUseSpatialBuckets = useSpatialBuckets;
      this.lastMatchedTemplateVersion = this.templateVersion;
      this.hasLayoutCache = true;
    } else {
      this.lastMatchedTemplateVersion = this.templateVersion;
      for (let batchIndex = 0; batchIndex < this.batches.length; batchIndex += 1) {
        const batch = this.batches[batchIndex];
        const dirtyRows = batch.dirtyRows;
        dirtyRows.length = 0;
        let boundsExceeded = !batch.hasBounds;
        for (let entryIndex = 0; entryIndex < batch.entries.length; entryIndex += 1) {
          const entry = batch.entries[entryIndex];
          if (!this.updateInstance(batch, entry)) continue;
          dirtyRows.push(entry.instanceIndex);
          if (!boundsExceeded && this.isInstanceOutsideBounds(batch, entry.instanceIndex)) {
            boundsExceeded = true;
          }
        }
        if (dirtyRows.length === 0) continue;
        if (batch.entries.length >= SPARSE_UPLOAD_MIN_INSTANCES) {
          const ranges = matrixUploadRangesForRows(dirtyRows, batch.entries.length);
          uploadMatrixRanges(batch.mesh, ranges, batch.entries.length);
        } else {
          batch.mesh.thinInstanceBufferUpdated('matrix');
        }
        if (boundsExceeded) {
          this.refreshBatchBounds(batch);
        }
      }
      for (let index = 0; index < visible.length; index += 1) {
        const record = this.originalRoots.get(visible[index].key);
        if (record) record.cacheDirty = false;
      }
    }
    for (let index = 0; index < entries.length; index += 1) entries[index].dirty = false;
  }

  private hasRenderableGeometry(entry: PaintingLineCarrierBatchEntry): boolean {
    if (!entry.root || entry.root.isDisposed()) return false;
    const original = this.originalRoots.get(entry.key);
    if (original?.root === entry.root) return original.hasRenderable;
    return entry.root.getChildMeshes(false).some(mesh => mesh.getTotalVertices() > 0);
  }

  getMetrics(): { batchCount: number; instanceCount: number; sourceMeshCount: number } {
    return {
      batchCount: this.batches.length,
      instanceCount: this.batches.length > 0 ? this.visibleEntries.length : 0,
      sourceMeshCount: this.originalStates.size,
    };
  }

  /** 返回当前活跃批次键列表，供外部按 partKey 提交预计算矩阵缓冲。 */
  getBatchKeys(): string[] {
    return this.batches.map(batch => batch.key);
  }

  /**
   * 可选外部预计算矩阵快路（例如 Web Worker 乒乓双缓冲输出）：
   * 按 batch.key（或唯一 templateKey）同步写入 CPU 权威矩阵缓冲，
   * 并按 dirtyRanges 走 thinInstancePartialBufferUpdate / thinInstanceSetBuffer 上传至 GPU，
   * 维持 WebGL 上下文恢复权威源一致；完全不影响既有默认 sync() 路径。
   */
  applyPrecomputedPartMatrices(
    partKey: string,
    matrices: Float32Array,
    activeCount: number,
    dirtyRanges?: ReadonlyArray<{ readonly offset: number; readonly count: number }>,
  ): boolean {
    if (!Number.isInteger(activeCount) || activeCount < 0 || matrices.length < activeCount * 16) {
      throw new RangeError('预计算实例矩阵范围无效。');
    }
    const batch = this.batches.find(item => item.key === partKey)
      ?? this.batches.find(item => item.templateKey === partKey);
    if (!batch) return false;

    if (activeCount === 0) {
      batch.mesh.thinInstanceCount = 0;
      batch.hasBounds = false;
      return true;
    }

    const previousCount = batch.mesh.thinInstanceCount;
    if (batch.capacity < activeCount) {
      batch.capacity = nextBatchCapacity(activeCount, batch.capacity);
      batch.matrices = new Float32Array(batch.capacity * 16);
      batch.matrices.set(matrices.subarray(0, activeCount * 16), 0);
      batch.mesh.thinInstanceSetBuffer('matrix', batch.matrices, 16, false);
      batch.mesh.thinInstanceCount = activeCount;
      this.refreshBatchBounds(batch, activeCount);
      return true;
    }

    const countChanged = previousCount !== activeCount;
    if (dirtyRanges && !countChanged) {
      if (dirtyRanges.length === 0) {
        uploadMatrixRanges(batch.mesh, [], activeCount);
        return true;
      }
      let end = 0;
      let totalDirty = 0;
      const uploadRanges: Array<{ start: number; count: number }> = [];
      for (let i = 0; i < dirtyRanges.length; i += 1) {
        const range = dirtyRanges[i];
        if (
          !Number.isInteger(range.offset)
          || !Number.isInteger(range.count)
          || range.offset < end
          || range.count <= 0
          || range.offset + range.count > activeCount
        ) {
          throw new RangeError('预计算实例矩阵脏区间无效。');
        }
        end = range.offset + range.count;
        totalDirty += range.count;
        uploadRanges.push({ start: range.offset, count: range.count });
      }

      let boundsExceeded = !batch.hasBounds;
      for (let i = 0; i < uploadRanges.length; i += 1) {
        const range = uploadRanges[i];
        const floatStart = range.start * 16;
        const floatEnd = (range.start + range.count) * 16;
        batch.matrices.set(matrices.subarray(floatStart, floatEnd), floatStart);
        if (!boundsExceeded) {
          for (let row = range.start; row < range.start + range.count; row += 1) {
            if (this.isInstanceOutsideBounds(batch, row)) {
              boundsExceeded = true;
              break;
            }
          }
        }
      }

      const usePartial = uploadRanges.length <= 8 && totalDirty < activeCount;
      uploadMatrixRanges(batch.mesh, usePartial ? uploadRanges : undefined, activeCount);
      if (boundsExceeded) {
        this.refreshBatchBounds(batch, activeCount);
      }
      return true;
    }

    batch.matrices.set(matrices.subarray(0, activeCount * 16), 0);
    batch.mesh.thinInstanceCount = activeCount;
    uploadMatrixRanges(batch.mesh, undefined, activeCount);
    this.refreshBatchBounds(batch, activeCount);
    return true;
  }

  dispose(): void {
    for (const batch of this.batches) batch.mesh.dispose(false, false);
    this.batches.length = 0;
    for (const composite of this.compositeTemplates.values()) composite.dispose(false, false);
    this.compositeTemplates.clear();
    this.pooledRoots.clear();
    const toRestore: AbstractMesh[] = [];
    for (const [mesh, state] of this.originalStates) this.restoreOriginalMesh(mesh, state, toRestore);
    if (toRestore.length > 0) {
      restoreMeshesToScene(this.scene, toRestore);
    }
    this.originalStates.clear();
    this.originalRoots.clear();
    this.readyEntries.length = 0;
    this.readyByKey.clear();
    this.visibleEntries.length = 0;
    this.visibleRootIds.length = 0;
    this.visibleBucketKeys.length = 0;
    this.lastVisibleRootIds.length = 0;
    this.lastVisibleBucketKeys.length = 0;
    this.lastVisibleKeySet.clear();
    this.hasLayoutCache = false;
    this.lastUseRigidMerge = false;
    this.lastUseSpatialBuckets = false;
    this.templateVersion += 1;
    this.lastMatchedTemplateVersion = -1;
  }

  /**
   * 同模式且无新建/清空批次时，对离场车辆做 Swap-and-Pop、对进场车辆做尾部追加，
   * 原子同步矩阵行与 generatedUnitInstances 元数据并仅稀疏上传脏槽位。
   */
  private tryPatchLayout(
    entries: readonly PaintingLineCarrierBatchEntry[],
    bucketKeys: readonly string[],
    useRigidMerge: boolean,
    useSpatialBuckets: boolean,
  ): boolean {
    if (
      !this.hasLayoutCache
      || this.lastUseRigidMerge !== useRigidMerge
      || this.lastUseSpatialBuckets !== useSpatialBuckets
      || entries.length === 0
      || this.batches.length === 0
    ) {
      return false;
    }

    const batchByKey = new Map<string, CarrierBatch>();
    for (let index = 0; index < this.batches.length; index += 1) {
      batchByKey.set(this.batches[index].key, this.batches[index]);
    }

    const desiredByBatch = new Map<string, Map<number, { owner: PaintingLineCarrierBatchEntry; record: OriginalRootRecord }>>();
    for (let index = 0; index < entries.length; index += 1) {
      const owner = entries[index];
      const record = this.getRootRecord(owner);
      if (useRigidMerge && record.dynamicJoints && !record.mergedGroupedParts) {
        this.ensureMergedParts(record);
      }
      const bucketKey = bucketKeys[index] ?? '';
      const templates = this.selectTemplates(record, useRigidMerge);
      const grouped = this.selectGroupedParts(record, useRigidMerge);
      for (const [templateKey, template] of templates) {
        const parts = grouped.get(templateKey);
        if (!parts || parts.length === 0) continue;
        const batchKey = bucketKey ? `${bucketKey}#${templateKey}` : templateKey;
        const batch = batchByKey.get(batchKey);
        if (
          !batch
          || batch.orientation !== template.orientation
          || batch.sourceGeometryId !== template.geometryId
          || batch.sourceMaterialId !== template.materialId
        ) {
          return false;
        }
        let targetMap = desiredByBatch.get(batchKey);
        if (!targetMap) {
          targetMap = new Map();
          desiredByBatch.set(batchKey, targetMap);
        }
        targetMap.set(owner.root!.uniqueId, { owner, record });
      }
    }

    if (desiredByBatch.size !== this.batches.length) return false;

    type BatchPatchPlan = {
      batch: CarrierBatch;
      removeSlots: number[];
      addItems: Array<{ owner: PaintingLineCarrierBatchEntry; record: OriginalRootRecord }>;
      retainedOwners: Map<number, PaintingLineCarrierBatchEntry>;
    };
    const plans: BatchPatchPlan[] = [];
    for (let index = 0; index < this.batches.length; index += 1) {
      const batch = this.batches[index];
      const desired = desiredByBatch.get(batch.key);
      if (!desired || desired.size === 0) return false;

      const removeSlots: number[] = [];
      const existingRootIds = new Set<number>();
      const retainedOwners = new Map<number, PaintingLineCarrierBatchEntry>();
      let partCountOk = true;
      for (let slot = 0; slot < batch.entries.length; slot += 1) {
        const entry = batch.entries[slot];
        const rootId = entry.owner.root?.uniqueId;
        if (rootId === undefined || !desired.has(rootId)) {
          removeSlots.push(slot);
        } else {
          existingRootIds.add(rootId);
          retainedOwners.set(rootId, desired.get(rootId)!.owner);
        }
      }

      let addedSlots = 0;
      const addItems: Array<{ owner: PaintingLineCarrierBatchEntry; record: OriginalRootRecord }> = [];
      for (const [rootId, item] of desired) {
        if (existingRootIds.has(rootId)) continue;
        const parts = this.selectGroupedParts(item.record, useRigidMerge).get(batch.templateKey);
        if (!parts || parts.length === 0) {
          partCountOk = false;
          break;
        }
        addedSlots += parts.length;
        addItems.push(item);
      }
      if (!partCountOk) return false;

      const nextCount = batch.entries.length - removeSlots.length + addedSlots;
      if (nextCount <= 0 || nextCount > batch.capacity) return false;
      plans.push({ batch, removeSlots, addItems, retainedOwners });
    }

    for (let planIndex = 0; planIndex < plans.length; planIndex += 1) {
      const { batch, removeSlots, addItems, retainedOwners } = plans[planIndex];
      const metadata = batch.mesh.metadata as { generatedUnitInstances?: unknown[] };
      const instancesMeta = metadata.generatedUnitInstances ?? (metadata.generatedUnitInstances = []);
      const dirtySlotSet = new Set<number>();

      // 倒序 Swap-and-Pop：先弹出较大槽位，保证剩余待移除槽位索引始终有效。
      for (let i = removeSlots.length - 1; i >= 0; i -= 1) {
        const slot = removeSlots[i];
        const lastIndex = batch.entries.length - 1;
        if (slot !== lastIndex) {
          const moved = batch.entries[lastIndex];
          moved.instanceIndex = slot;
          batch.entries[slot] = moved;
          batch.matrices.copyWithin(slot * 16, lastIndex * 16, lastIndex * 16 + 16);
          instancesMeta[slot] = instancesMeta[lastIndex];
          dirtySlotSet.add(slot);
        }
        batch.entries.pop();
        instancesMeta.pop();
      }

      for (let slot = 0; slot < batch.entries.length; slot += 1) {
        const entry = batch.entries[slot];
        const nextOwner = retainedOwners.get(entry.owner.root!.uniqueId);
        if (nextOwner) entry.owner = nextOwner;
        if (this.updateInstance(batch, entry)) {
          dirtySlotSet.add(entry.instanceIndex);
        }
      }

      for (let i = 0; i < addItems.length; i += 1) {
        const { owner, record } = addItems[i];
        const parts = this.selectGroupedParts(record, useRigidMerge).get(batch.templateKey)!;
        const partCount = parts.length;
        const startInstance = batch.entries.length;
        let cachedChunk = record.cachedMatricesByKey.get(batch.templateKey);
        let chunkInitialized = true;
        if (!cachedChunk || cachedChunk.length < partCount * 16) {
          cachedChunk = new Float32Array(partCount * 16);
          record.cachedMatricesByKey.set(batch.templateKey, cachedChunk);
          chunkInitialized = false;
        }
        const canReuseCache = chunkInitialized && !owner.dirty && !record.cacheDirty;
        if (canReuseCache) {
          batch.matrices.set(cachedChunk.subarray(0, partCount * 16), startInstance * 16);
        }
        for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
          const binding = parts[partIndex];
          const instanceIndex = batch.entries.length;
          const instanceEntry: BatchEntry = {
            owner,
            record,
            binding,
            partIndexInGroup: partIndex,
            instanceIndex,
          };
          batch.entries.push(instanceEntry);
          if (canReuseCache) {
            instancesMeta[instanceIndex] = binding.metadata;
          } else {
            this.updateInstance(batch, instanceEntry, true);
          }
          dirtySlotSet.add(instanceIndex);
        }
      }

      batch.mesh.thinInstanceCount = batch.entries.length;
      const dirtyRows = batch.dirtyRows;
      dirtyRows.length = 0;
      for (const slot of dirtySlotSet) {
        if (slot >= 0 && slot < batch.entries.length) dirtyRows.push(slot);
      }
      dirtyRows.sort((left, right) => left - right);
      if (dirtyRows.length > 0) {
        if (batch.entries.length >= SPARSE_UPLOAD_MIN_INSTANCES) {
          const ranges = matrixUploadRangesForRows(dirtyRows, batch.entries.length);
          uploadMatrixRanges(batch.mesh, ranges, batch.entries.length);
        } else {
          batch.mesh.thinInstanceBufferUpdated('matrix');
        }
      }
      this.refreshBatchBounds(batch);
    }

    for (let index = 0; index < entries.length; index += 1) {
      const record = this.originalRoots.get(entries[index].key);
      if (record) record.cacheDirty = false;
    }
    return true;
  }

  private rebuild(
    entries: readonly PaintingLineCarrierBatchEntry[],
    bucketKeys: readonly string[],
    useRigidMerge: boolean,
  ): void {
    const previous = new Map(this.batches.map(batch => [batch.key, batch]));
    this.batches.length = 0;
    if (entries.length > 0) {
      const records = entries.map((owner, index) => {
        const record = this.getRootRecord(owner);
        if (useRigidMerge && record.dynamicJoints && !record.mergedGroupedParts) {
          this.ensureMergedParts(record);
        }
        return {
          owner,
          record,
          bucketKey: bucketKeys[index] ?? '',
        };
      });

      type BatchPlan = {
        batchKey: string;
        bucketKey: string;
        templateKey: string;
        template: CarrierPartTemplate;
        needed: number;
      };
      const plans = new Map<string, BatchPlan>();
      for (let index = 0; index < records.length; index += 1) {
        const { record, bucketKey } = records[index];
        const templates = this.selectTemplates(record, useRigidMerge);
        const grouped = this.selectGroupedParts(record, useRigidMerge);
        for (const [templateKey, template] of templates) {
          const count = grouped.get(templateKey)?.length ?? 0;
          if (count <= 0) continue;
          const batchKey = bucketKey ? `${bucketKey}#${templateKey}` : templateKey;
          const existing = plans.get(batchKey);
          if (existing) {
            existing.needed += count;
          } else {
            plans.set(batchKey, {
              batchKey,
              bucketKey,
              templateKey,
              template,
              needed: count,
            });
          }
        }
      }

      for (const plan of plans.values()) {
        const { batchKey, bucketKey, templateKey, template, needed } = plan;
        let batch = previous.get(batchKey);
        if (batch) previous.delete(batchKey);
        if (
          batch
          && (
            batch.orientation !== template.orientation
            || batch.sourceGeometryId !== template.geometryId
            || batch.sourceMaterialId !== template.materialId
          )
        ) {
          batch.mesh.dispose(false, false);
          batch = undefined;
        }
        if (batch) {
          batch.entries.length = 0;
          batch.templateKey = templateKey;
          batch.isSpatiallyBucketed = bucketKey.length > 0;
          batch.mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
        } else {
          batch = this.createBatch(batchKey, templateKey, bucketKey.length > 0, template, needed);
        }
        let resized = false;
        if (batch.capacity < needed) {
          batch.capacity = nextBatchCapacity(needed, batch.capacity);
          batch.matrices = new Float32Array(batch.capacity * 16);
          resized = true;
        }
        const metadata = batch.mesh.metadata as { generatedUnitInstances?: unknown[] };
        const instancesMeta = metadata.generatedUnitInstances!;
        for (let index = 0; index < records.length; index += 1) {
          const { owner, record, bucketKey: entryBucket } = records[index];
          if (entryBucket !== bucketKey) continue;
          const parts = this.selectGroupedParts(record, useRigidMerge).get(templateKey);
          if (!parts) continue;
          const partCount = parts.length;
          const startInstance = batch.entries.length;
          let cachedChunk = record.cachedMatricesByKey.get(templateKey);
          let chunkInitialized = true;
          if (!cachedChunk || cachedChunk.length < partCount * 16) {
            cachedChunk = new Float32Array(partCount * 16);
            record.cachedMatricesByKey.set(templateKey, cachedChunk);
            chunkInitialized = false;
          }
          const canReuseCache = chunkInitialized && !owner.dirty && !record.cacheDirty;
          if (canReuseCache) {
            // 边缘车辆进出视锥或切桶触发 rebuild 时，静止车辆直接整块复用缓存矩阵，零世界矩阵重算。
            batch.matrices.set(cachedChunk.subarray(0, partCount * 16), startInstance * 16);
          }
          for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
            const binding = parts[partIndex];
            const instanceIndex = batch.entries.length;
            const instanceEntry: BatchEntry = {
              owner,
              record,
              binding,
              partIndexInGroup: partIndex,
              instanceIndex,
            };
            batch.entries.push(instanceEntry);
            if (canReuseCache) {
              instancesMeta[instanceIndex] = binding.metadata;
            } else {
              this.updateInstance(batch, instanceEntry, true);
            }
          }
        }
        if (resized) {
          batch.mesh.thinInstanceSetBuffer('matrix', batch.matrices, 16, false);
          batch.mesh.thinInstanceCount = batch.entries.length;
        } else {
          // thinInstanceBufferUpdated 按当前 instancesCount 上传；必须先写入新实例数再触发上传，避免缩容后扩容漏传尾部行。
          batch.mesh.thinInstanceCount = batch.entries.length;
          batch.mesh.thinInstanceBufferUpdated('matrix');
        }
        this.refreshBatchBounds(batch);
        this.batches.push(batch);
      }
      for (let index = 0; index < records.length; index += 1) {
        records[index].record.cacheDirty = false;
      }
    }
    for (const batch of previous.values()) batch.mesh.dispose(false, false);
  }

  private selectTemplates(
    record: OriginalRootRecord,
    useRigidMerge: boolean,
  ): Map<string, CarrierPartTemplate> {
    return useRigidMerge && record.mergedTemplates ? record.mergedTemplates : record.rawTemplates;
  }

  private selectGroupedParts(
    record: OriginalRootRecord,
    useRigidMerge: boolean,
  ): Map<string, CarrierPartBinding[]> {
    return useRigidMerge && record.mergedGroupedParts ? record.mergedGroupedParts : record.rawGroupedParts;
  }

  private ensureMergedParts(record: OriginalRootRecord): void {
    const mergedGroupedParts = new Map<string, CarrierPartBinding[]>();
    const mergedTemplates = new Map<string, CarrierPartTemplate>();

    type RigidGroupEntry = {
      template: CarrierPartTemplate;
      binding: CarrierPartBinding;
      localToJoint: Float32Array;
    };
    const rigidGroups = new Map<string, {
      joint: TransformNode;
      baseTemplate: CarrierPartTemplate;
      metadata: unknown;
      items: RigidGroupEntry[];
    }>();
    const unmergeable: Array<{ template: CarrierPartTemplate; binding: CarrierPartBinding }> = [];

    for (const [templateKey, template] of record.rawTemplates) {
      const bindings = record.rawGroupedParts.get(templateKey);
      if (!bindings) continue;
      for (let index = 0; index < bindings.length; index += 1) {
        const binding = bindings[index];
        if (!binding.joint || !binding.localToJoint) {
          unmergeable.push({ template, binding });
          continue;
        }
        const attrKey = vertexAttributeSignature(template.cloneSource);
        const groupKey = [
          binding.joint.uniqueId,
          template.materialId,
          template.cloneSource.sideOrientation,
          template.orientation,
          template.layerMask,
          template.renderingGroupId,
          template.alphaIndex,
          template.receiveShadows ? 1 : 0,
          template.cloneSource.overrideRenderingFillMode ?? -1,
          template.hasVertexAlpha ? 1 : 0,
          template.useVertexColors ? 1 : 0,
          template.applyFog ? 1 : 0,
          attrKey,
        ].join('|');
        let group = rigidGroups.get(groupKey);
        if (!group) {
          group = {
            joint: binding.joint,
            baseTemplate: template,
            metadata: binding.metadata,
            items: [],
          };
          rigidGroups.set(groupKey, group);
        }
        group.items.push({ template, binding, localToJoint: binding.localToJoint });
      }
    }

    const addPart = (template: CarrierPartTemplate, binding: CarrierPartBinding): void => {
      const list = mergedGroupedParts.get(template.key);
      if (list) list.push(binding);
      else mergedGroupedParts.set(template.key, [binding]);
      if (!mergedTemplates.has(template.key)) {
        mergedTemplates.set(template.key, template);
      }
    };

    for (let index = 0; index < unmergeable.length; index += 1) {
      addPart(unmergeable[index].template, unmergeable[index].binding);
    }

    for (const group of rigidGroups.values()) {
      const sameMetadata = group.items.every(item => item.binding.metadata === group.metadata);
      if (group.items.length < 2 || !sameMetadata) {
        for (let index = 0; index < group.items.length; index += 1) {
          addPart(group.items[index].template, group.items[index].binding);
        }
        continue;
      }

      const compositeSignature = buildCompositeSignature(group.baseTemplate, group.items);
      let compositeMesh = this.compositeTemplates.get(compositeSignature);
      if (!compositeMesh || compositeMesh.isDisposed()) {
        const mergeInputs: RigidMergePartInput[] = group.items.map(item => ({
          cloneSource: item.template.cloneSource,
          localToJoint: item.localToJoint,
        }));
        const created = buildRigidCompositeTemplateMesh(
          this.scene,
          `painting_line_rigid_template_${this.compositeOrdinal++}_${group.baseTemplate.cloneSource.name}`,
          mergeInputs,
        );
        if (!created) {
          for (let index = 0; index < group.items.length; index += 1) {
            addPart(group.items[index].template, group.items[index].binding);
          }
          continue;
        }
        this.compositeTemplates.set(compositeSignature, created);
        compositeMesh = created;
      }

      const base = group.baseTemplate;
      const geometryId = compositeMesh.geometry?.uniqueId ?? compositeMesh.uniqueId;
      const mergedKey = `merged|${geometryId}|${base.materialId}|${compositeMesh.sideOrientation}|${base.orientation}|${base.layerMask}|${base.renderingGroupId}|${base.alphaIndex}|${base.receiveShadows ? 1 : 0}|${compositeMesh.overrideRenderingFillMode ?? -1}|${base.hasVertexAlpha ? 1 : 0}|${base.useVertexColors ? 1 : 0}|${base.applyFog ? 1 : 0}`;
      const mergedTemplate: CarrierPartTemplate = {
        ...base,
        key: mergedKey,
        cloneSource: compositeMesh,
        geometryId,
      };
      addPart(mergedTemplate, {
        source: group.items[0].binding.source,
        metadata: group.metadata,
        joint: group.joint,
        localToJoint: null,
      });
    }

    record.mergedGroupedParts = mergedGroupedParts;
    record.mergedTemplates = mergedTemplates;
    this.templateVersion += 1;
  }

  private createBatch(
    batchKey: string,
    templateKey: string,
    isSpatiallyBucketed: boolean,
    template: CarrierPartTemplate,
    instanceCount: number,
  ): CarrierBatch {
    const { cloneSource: source, sample, orientation, geometryId, materialId } = template;
    const ordinal = this.batchOrdinal++;
    const mesh = source.clone(`painting_line_carrier_batch_${ordinal}_${source.name}`, null, true, false);
    // 独立几何避免 thinInstance world0-world3 顶点缓冲污染同源模型或其它批次。
    source.geometry?.copy(`${mesh.name}_geometry`)?.applyToMesh(mesh);
    const sourceMaterial = template.material ?? sample.material ?? source.material;
    const materialSideOrientation = sourceMaterial?.sideOrientation;
    mesh.sideOrientation = source.sideOrientation;
    if (mesh.material !== sourceMaterial) mesh.material = sourceMaterial;
    if (sourceMaterial && sourceMaterial.sideOrientation !== materialSideOrientation) {
      sourceMaterial.sideOrientation = materialSideOrientation ?? null;
    }
    if (orientation < 0) {
      // 负行列式薄实例通过翻转独立拷贝几何的三角形绕序保持正面朝向，直接复用共享单面材质并保留硬件背面剔除。
      flipMeshTriangleWinding(mesh, source.overrideRenderingFillMode ?? sourceMaterial?.fillMode);
    }
    mesh.unfreezeWorldMatrix();
    mesh.parent = null;
    mesh.position.setAll(0);
    mesh.rotationQuaternion = null;
    mesh.rotation.setAll(0);
    mesh.scaling.setAll(1);
    mesh.setPivotMatrix(Matrix.Identity());
    mesh.setPreTransformMatrix(Matrix.Identity());
    mesh.freezeWorldMatrix(mesh.computeWorldMatrix(true));
    if (source.overrideRenderingFillMode !== null && source.overrideRenderingFillMode !== undefined) {
      mesh.overrideRenderingFillMode = source.overrideRenderingFillMode;
    }
    mesh.layerMask = template.layerMask;
    mesh.renderingGroupId = template.renderingGroupId;
    mesh.alphaIndex = template.alphaIndex;
    mesh.receiveShadows = template.receiveShadows;
    mesh.hasVertexAlpha = template.hasVertexAlpha;
    mesh.useVertexColors = template.useVertexColors;
    mesh.applyFog = template.applyFog;
    mesh.isVisible = true;
    mesh.setEnabled(true);
    mesh.isPickable = true;
    mesh.thinInstanceEnablePicking = true;
    mesh.doNotSerialize = true;
    mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
    const capacity = nextBatchCapacity(instanceCount, 0);
    const localBox = source.getBoundingInfo().boundingBox;
    const batch: CarrierBatch = {
      key: batchKey,
      templateKey,
      isSpatiallyBucketed,
      mesh,
      orientation,
      sourceGeometryId: geometryId,
      sourceMaterialId: materialId,
      matrices: new Float32Array(capacity * 16),
      capacity,
      entries: [],
      dirtyRows: [],
      localCenterX: localBox.center.x,
      localCenterY: localBox.center.y,
      localCenterZ: localBox.center.z,
      localExtentX: localBox.extendSize.x,
      localExtentY: localBox.extendSize.y,
      localExtentZ: localBox.extendSize.z,
      boundsMinX: 0,
      boundsMinY: 0,
      boundsMinZ: 0,
      boundsMaxX: 0,
      boundsMaxY: 0,
      boundsMaxZ: 0,
      hasBounds: false,
    };
    mesh.thinInstanceSetBuffer('matrix', batch.matrices, 16, false);
    return batch;
  }

  private updateInstance(batch: CarrierBatch, entry: BatchEntry, force = false): boolean {
    if (!force && !entry.owner.dirty && !entry.record.cacheDirty) return false;
    const binding = entry.binding;
    const offset = entry.instanceIndex * 16;
    if (binding.joint) {
      if (binding.joint.isDisposed()) return false;
      const jointWorld = ensureSyncedWorldMatrix(binding.joint);
      if (binding.localToJoint) {
        multiplyMatrixArrayToBuffer(binding.localToJoint, jointWorld.m, batch.matrices, offset);
      } else {
        jointWorld.copyToArray(batch.matrices, offset);
      }
    } else {
      const source = binding.source;
      if (!source || source.isDisposed()) return false;
      const worldMatrix = ensureSyncedWorldMatrix(source);
      worldMatrix.copyToArray(batch.matrices, offset);
    }
    const cachedChunk = entry.record.cachedMatricesByKey.get(batch.templateKey);
    if (cachedChunk) {
      const cacheOffset = entry.partIndexInGroup * 16;
      if (cacheOffset + 16 <= cachedChunk.length) {
        cachedChunk.set(batch.matrices.subarray(offset, offset + 16), cacheOffset);
      }
    }
    const metadata = batch.mesh.metadata as { generatedUnitInstances?: unknown[] };
    metadata.generatedUnitInstances![entry.instanceIndex] = binding.metadata;
    return true;
  }

  private isInstanceOutsideBounds(batch: CarrierBatch, instanceIndex: number): boolean {
    const m = batch.matrices;
    const o = instanceIndex * 16;
    const cx = batch.localCenterX;
    const cy = batch.localCenterY;
    const cz = batch.localCenterZ;
    const ex = batch.localExtentX;
    const ey = batch.localExtentY;
    const ez = batch.localExtentZ;
    const x = cx * m[o] + cy * m[o + 4] + cz * m[o + 8] + m[o + 12];
    const y = cx * m[o + 1] + cy * m[o + 5] + cz * m[o + 9] + m[o + 13];
    const z = cx * m[o + 2] + cy * m[o + 6] + cz * m[o + 10] + m[o + 14];
    const rx = Math.abs(m[o]) * ex + Math.abs(m[o + 4]) * ey + Math.abs(m[o + 8]) * ez;
    const ry = Math.abs(m[o + 1]) * ex + Math.abs(m[o + 5]) * ey + Math.abs(m[o + 9]) * ez;
    const rz = Math.abs(m[o + 2]) * ex + Math.abs(m[o + 6]) * ey + Math.abs(m[o + 10]) * ez;
    const eps = 1e-4;
    return x - rx < batch.boundsMinX - eps || x + rx > batch.boundsMaxX + eps
      || y - ry < batch.boundsMinY - eps || y + ry > batch.boundsMaxY + eps
      || z - rz < batch.boundsMinZ - eps || z + rz > batch.boundsMaxZ + eps;
  }

  private refreshBatchBounds(batch: CarrierBatch, activeCount = batch.entries.length): void {
    const count = activeCount;
    // 小型未分块批次保留原生调用以兼容方法钩子观测；大批次与空间分块批次用零分配标量 Arvo 归约避免频繁角点计算。
    if (!batch.isSpatiallyBucketed && count < FAST_BOUNDS_MIN_INSTANCES) {
      batch.mesh.thinInstanceRefreshBoundingInfo(false);
      const box = batch.mesh.getBoundingInfo().boundingBox;
      const min = box.minimum;
      const max = box.maximum;
      batch.boundsMinX = min.x;
      batch.boundsMinY = min.y;
      batch.boundsMinZ = min.z;
      batch.boundsMaxX = max.x;
      batch.boundsMaxY = max.y;
      batch.boundsMaxZ = max.z;
      batch.hasBounds = Number.isFinite(min.x) && Number.isFinite(max.x);
      return;
    }

    const m = batch.matrices;
    const cx = batch.localCenterX;
    const cy = batch.localCenterY;
    const cz = batch.localCenterZ;
    const ex = batch.localExtentX;
    const ey = batch.localExtentY;
    const ez = batch.localExtentZ;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (let index = 0; index < count; index += 1) {
      const o = index * 16;
      const x = cx * m[o] + cy * m[o + 4] + cz * m[o + 8] + m[o + 12];
      const y = cx * m[o + 1] + cy * m[o + 5] + cz * m[o + 9] + m[o + 13];
      const z = cx * m[o + 2] + cy * m[o + 6] + cz * m[o + 10] + m[o + 14];
      const rx = Math.abs(m[o]) * ex + Math.abs(m[o + 4]) * ey + Math.abs(m[o + 8]) * ez;
      const ry = Math.abs(m[o + 1]) * ex + Math.abs(m[o + 5]) * ey + Math.abs(m[o + 9]) * ez;
      const rz = Math.abs(m[o + 2]) * ex + Math.abs(m[o + 6]) * ey + Math.abs(m[o + 10]) * ez;
      if (x - rx < minX) minX = x - rx;
      if (x + rx > maxX) maxX = x + rx;
      if (y - ry < minY) minY = y - ry;
      if (y + ry > maxY) maxY = y + ry;
      if (z - rz < minZ) minZ = z - rz;
      if (z + rz > maxZ) maxZ = z + rz;
    }

    if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
      batch.hasBounds = false;
      return;
    }
    const pad = batch.isSpatiallyBucketed ? SPATIAL_BOUNDS_PADDING_METERS : 0;
    const paddedMinX = minX - pad;
    const paddedMinY = minY - pad;
    const paddedMinZ = minZ - pad;
    const paddedMaxX = maxX + pad;
    const paddedMaxY = maxY + pad;
    const paddedMaxZ = maxZ + pad;
    TMP_BOUNDS_MIN.set(paddedMinX, paddedMinY, paddedMinZ);
    TMP_BOUNDS_MAX.set(paddedMaxX, paddedMaxY, paddedMaxZ);
    batch.mesh.getBoundingInfo().reConstruct(TMP_BOUNDS_MIN, TMP_BOUNDS_MAX, batch.mesh.getWorldMatrix());
    batch.boundsMinX = paddedMinX;
    batch.boundsMinY = paddedMinY;
    batch.boundsMinZ = paddedMinZ;
    batch.boundsMaxX = paddedMaxX;
    batch.boundsMaxY = paddedMaxY;
    batch.boundsMaxZ = paddedMaxZ;
    batch.hasBounds = true;
  }

  /** 标记某小车 key 进入/离开复用池，防止入池期间被 sync 误放回场景变成幽灵车。 */
  setKeyPooled(key: string, pooled: boolean): void {
    if (pooled) this.pooledRoots.add(key);
    else this.pooledRoots.delete(key);
  }

  /** 池满淘汰或无效丢弃池化小车时恢复并解除其抑制登记。 */
  releasePooledKey(key: string): void {
    this.pooledRoots.delete(key);
    const record = this.originalRoots.get(key);
    if (!record) return;
    const toRestore: AbstractMesh[] = [];
    this.restoreOriginalRoot(key, record.meshes, toRestore);
    if (toRestore.length > 0) restoreMeshesToScene(this.scene, toRestore);
  }

  /** 池化小车复用时同步迁移缓存键与拾取元数据，避免销毁重建源网格触发全场景级联。 */
  rebindRootKey(oldKey: string, newKey: string, metadataPatch: Record<string, unknown>): void {
    this.pooledRoots.delete(oldKey);
    const record = this.originalRoots.get(oldKey);
    if (!record) return;
    if (oldKey !== newKey) {
      this.originalRoots.delete(oldKey);
      this.originalRoots.set(newKey, record);
    }
    const patchMap = (groups: Map<string, CarrierPartBinding[]> | null) => {
      if (!groups) return;
      for (const bindings of groups.values()) {
        for (let index = 0; index < bindings.length; index += 1) {
          const binding = bindings[index];
          const base = binding.metadata && typeof binding.metadata === 'object'
            ? binding.metadata as Record<string, unknown>
            : {};
          binding.metadata = { ...base, ...metadataPatch };
        }
      }
    };
    patchMap(record.rawGroupedParts);
    patchMap(record.mergedGroupedParts);
  }

  private getRootRecord(entry: PaintingLineCarrierBatchEntry): OriginalRootRecord {
    const materialVersion = entry.materialVersion ?? 0;
    const record = this.originalRoots.get(entry.key);
    if (record?.root === entry.root) {
      if (record.materialVersion === materialVersion) return record;
      const rebuilt = buildRootRecord(
        entry.root,
        entry.dynamicJoints,
        entry.materialOverrides,
        materialVersion,
        this.originalStates,
      );
      rebuilt.bucketCellX = record.bucketCellX;
      rebuilt.bucketCellZ = record.bucketCellZ;
      this.originalRoots.set(entry.key, rebuilt);
      this.hasLayoutCache = false;
      return rebuilt;
    }
    return buildRootRecord(
      entry.root!,
      entry.dynamicJoints,
      entry.materialOverrides,
      materialVersion,
      this.originalStates,
    );
  }

  private hideOriginalMeshes(
    entry: PaintingLineCarrierBatchEntry,
    newlySuppressed: Set<AbstractMesh>,
  ): void {
    const record = buildRootRecord(
      entry.root!,
      entry.dynamicJoints,
      entry.materialOverrides,
      entry.materialVersion ?? 0,
      this.originalStates,
    );
    this.originalRoots.set(entry.key, record);
    this.templateVersion += 1;
    for (const parts of record.rawGroupedParts.values()) {
      for (let index = 0; index < parts.length; index += 1) {
        const mesh = parts[index].source;
        if (!this.originalStates.has(mesh)) {
          this.originalStates.set(mesh, {
            layerMask: mesh.layerMask,
            isPickable: mesh.isPickable,
            enabled: mesh.isEnabled(),
            removedFromScene: false,
          });
        }
        markPaintingLineCarrierSourceMeshSuppressed(mesh, true);
        mesh.layerMask = 0;
        mesh.isPickable = false;
        mesh.setEnabled(false);
        newlySuppressed.add(mesh);
      }
    }
  }

  private restoreOriginalMesh(
    mesh: AbstractMesh,
    state: OriginalMeshState,
    toRestore: AbstractMesh[],
  ): void {
    markPaintingLineCarrierSourceMeshSuppressed(mesh, false);
    if (mesh.isDisposed()) return;
    mesh.layerMask = state.layerMask;
    mesh.isPickable = state.isPickable;
    mesh.setEnabled(state.enabled);
    if (state.removedFromScene) toRestore.push(mesh);
  }

  private restoreOriginalRoot(
    key: string,
    meshes: ReadonlySet<AbstractMesh>,
    toRestore: AbstractMesh[],
  ): void {
    for (const mesh of meshes) {
      const state = this.originalStates.get(mesh);
      if (!state) continue;
      this.restoreOriginalMesh(mesh, state, toRestore);
      this.originalStates.delete(mesh);
    }
    this.originalRoots.delete(key);
    this.templateVersion += 1;
  }

  private matchesTemplate(
    entries: readonly PaintingLineCarrierBatchEntry[],
    bucketKeys: readonly string[],
    useRigidMerge: boolean,
  ): boolean {
    if (entries.length === 0) return this.batches.length === 0;
    const expected = new Map<string, CarrierPartTemplate>();
    for (let index = 0; index < entries.length; index += 1) {
      const record = this.getRootRecord(entries[index]);
      if (useRigidMerge && record.dynamicJoints && !record.mergedGroupedParts) {
        this.ensureMergedParts(record);
      }
      const bucketKey = bucketKeys[index] ?? '';
      const templates = this.selectTemplates(record, useRigidMerge);
      for (const [templateKey, template] of templates) {
        const batchKey = bucketKey ? `${bucketKey}#${templateKey}` : templateKey;
        if (!expected.has(batchKey)) expected.set(batchKey, template);
      }
    }
    if (expected.size !== this.batches.length) return false;
    let index = 0;
    for (const [batchKey, template] of expected) {
      const batch = this.batches[index];
      if (
        !batch
        || batch.key !== batchKey
        || batch.orientation !== template.orientation
        || batch.sourceGeometryId !== template.geometryId
        || batch.sourceMaterialId !== template.materialId
      ) {
        return false;
      }
      index += 1;
    }
    return true;
  }
}

function nextBatchCapacity(needed: number, current: number): number {
  let capacity = Math.max(MIN_BATCH_CAPACITY, current);
  while (capacity < needed) capacity *= 2;
  return capacity;
}

function flipMeshTriangleWinding(mesh: Mesh, fillMode: number | null | undefined): void {
  if (
    fillMode === Constants.MATERIAL_LineListDrawMode
    || fillMode === Constants.MATERIAL_LineStripDrawMode
    || fillMode === Constants.MATERIAL_PointListDrawMode
  ) {
    return;
  }
  const vertexCount = mesh.getTotalVertices();
  if (vertexCount < 3) return;
  const rawIndices = mesh.getIndices();
  if (rawIndices) {
    if (rawIndices.length < 3 || rawIndices.length % 3 !== 0) return;
    const flipped = vertexCount > 65535
      ? new Uint32Array(rawIndices.length)
      : new Uint16Array(rawIndices.length);
    for (let index = 0; index < rawIndices.length; index += 3) {
      flipped[index] = rawIndices[index];
      flipped[index + 1] = rawIndices[index + 2];
      flipped[index + 2] = rawIndices[index + 1];
    }
    mesh.setIndices(flipped, vertexCount, false);
    return;
  }
  if (vertexCount % 3 !== 0) return;
  const flipped = vertexCount > 65535
    ? new Uint32Array(vertexCount)
    : new Uint16Array(vertexCount);
  for (let index = 0; index < vertexCount; index += 3) {
    flipped[index] = index;
    flipped[index + 1] = index + 2;
    flipped[index + 2] = index + 1;
  }
  mesh.setIndices(flipped, vertexCount, false);
}

function resolveSpatialBucketKey(record: OriginalRootRecord, cx: number, cz: number): string {
  const cellSize = CARRIER_SPATIAL_CELL_METERS;
  if (record.bucketCellX !== null && record.bucketCellZ !== null) {
    const minX = record.bucketCellX * cellSize - BUCKET_HYSTERESIS_METERS;
    const maxX = (record.bucketCellX + 1) * cellSize + BUCKET_HYSTERESIS_METERS;
    const minZ = record.bucketCellZ * cellSize - BUCKET_HYSTERESIS_METERS;
    const maxZ = (record.bucketCellZ + 1) * cellSize + BUCKET_HYSTERESIS_METERS;
    if (cx >= minX && cx <= maxX && cz >= minZ && cz <= maxZ) {
      return `${record.bucketCellX}:${record.bucketCellZ}`;
    }
  }
  const nextX = Math.floor(cx / cellSize);
  const nextZ = Math.floor(cz / cellSize);
  record.bucketCellX = nextX;
  record.bucketCellZ = nextZ;
  return `${nextX}:${nextZ}`;
}

function resolveCloneSource(mesh: AbstractMesh): Mesh | null {
  if (mesh instanceof InstancedMesh) {
    const source = mesh.sourceMesh;
    return source && !source.isDisposed() && Object.getPrototypeOf(source) === Mesh.prototype
      ? source
      : null;
  }
  return Object.getPrototypeOf(mesh) === Mesh.prototype ? (mesh as Mesh) : null;
}

function isBatchableCarrierMesh(
  mesh: AbstractMesh,
  cloneSource: Mesh | null,
  material: Material | null | undefined,
): cloneSource is Mesh {
  if (!cloneSource || mesh.getTotalVertices() <= 0) return false;
  if (
    mesh.skeleton
    || mesh.morphTargetManager
    || mesh.bakedVertexAnimationManager
    || cloneSource.skeleton
    || cloneSource.morphTargetManager
    || cloneSource.bakedVertexAnimationManager
    || mesh.billboardMode !== 0
    || mesh.infiniteDistance
    || mesh.renderOutline
    || mesh.renderOverlay
    || material instanceof MultiMaterial
    || cloneSource.subMeshes.length !== 1
  ) {
    return false;
  }
  return true;
}

function resolveNearestDynamicJoint(
  mesh: AbstractMesh,
  jointSet: ReadonlySet<TransformNode>,
  fallbackRoot: TransformNode,
): TransformNode {
  let cursor: TransformNode | null = mesh;
  while (cursor) {
    if (jointSet.has(cursor)) return cursor;
    cursor = cursor.parent instanceof TransformNode ? cursor.parent : null;
  }
  return fallbackRoot;
}

function computeLocalToJointMatrix(
  mesh: AbstractMesh,
  joint: TransformNode,
  fallbackWorld: Matrix,
  jointInverse: Matrix,
  out: Matrix,
): void {
  out.copyFrom(Matrix.IdentityReadOnly);
  let cursor: TransformNode | null = mesh;
  while (cursor && cursor !== joint) {
    ensureSyncedWorldMatrix(cursor);
    const local = (cursor as TransformNode & { _localMatrix?: Matrix })._localMatrix;
    if (!local) {
      fallbackWorld.multiplyToRef(jointInverse, out);
      return;
    }
    out.multiplyToRef(local, out);
    cursor = cursor.parent instanceof TransformNode ? cursor.parent : null;
  }
  if (cursor !== joint) {
    fallbackWorld.multiplyToRef(jointInverse, out);
  }
}

function vertexAttributeSignature(mesh: Mesh): string {
  const n = mesh.isVerticesDataPresent('normal') ? 1 : 0;
  const u1 = mesh.isVerticesDataPresent('uv') ? 1 : 0;
  const u2 = mesh.isVerticesDataPresent('uv2') ? 1 : 0;
  const c = mesh.isVerticesDataPresent('color') ? 1 : 0;
  const t = mesh.isVerticesDataPresent('tangent') ? 1 : 0;
  return `${n}${u1}${u2}${c}${t}`;
}

function quantizeMatrixKey(m: Float32Array): string {
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    const q = Math.round(m[i] * 10000);
    out += (i === 0 ? '' : ',') + (q === 0 ? '0' : String(q));
  }
  return out;
}

function buildCompositeSignature(
  base: CarrierPartTemplate,
  items: ReadonlyArray<{ template: CarrierPartTemplate; localToJoint: Float32Array }>,
): string {
  const parts: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    parts.push(`${item.template.geometryId}:${quantizeMatrixKey(item.localToJoint)}`);
  }
  parts.sort();
  return [
    base.materialId,
    base.cloneSource.sideOrientation,
    base.orientation,
    base.cloneSource.overrideRenderingFillMode ?? -1,
    vertexAttributeSignature(base.cloneSource),
    parts.join(';'),
  ].join('|');
}

function buildRootRecord(
  root: TransformNode,
  dynamicJoints?: readonly TransformNode[],
  materialOverrides?: ReadonlyMap<AbstractMesh, Material>,
  materialVersion = 0,
  originalStates?: ReadonlyMap<AbstractMesh, OriginalMeshState>,
): OriginalRootRecord {
  const childMeshes = root.getChildMeshes(false);
  const meshes = new Set(childMeshes);
  const rawGroupedParts = new Map<string, CarrierPartBinding[]>();
  const rawTemplates = new Map<string, CarrierPartTemplate>();
  let hasRenderable = false;

  const validJoints = dynamicJoints && dynamicJoints.length > 0 ? dynamicJoints : null;
  const jointSet = validJoints ? new Set(validJoints) : null;
  const jointInverses = new Map<TransformNode, Matrix>();
  if (validJoints) {
    for (let index = 0; index < validJoints.length; index += 1) {
      const joint = validJoints[index];
      const world = ensureSyncedWorldMatrix(joint);
      const inv = new Matrix();
      world.invertToRef(inv);
      jointInverses.set(joint, inv);
    }
  }

  const sortedMeshes = childMeshes
    .filter(mesh => !mesh.isDisposed() && mesh.getTotalVertices() > 0)
    .sort((left, right) => left.name.localeCompare(right.name));

  for (let index = 0; index < sortedMeshes.length; index += 1) {
    const mesh = sortedMeshes[index];
    hasRenderable = true;
    const effectiveMaterial = materialOverrides?.get(mesh) ?? mesh.material ?? null;
    const cloneSource = resolveCloneSource(mesh);
    if (!isBatchableCarrierMesh(mesh, cloneSource, effectiveMaterial)) continue;
    const worldMatrix = ensureSyncedWorldMatrix(mesh);
    const determinant = worldMatrix.determinant();
    if (!Number.isFinite(determinant)) continue;
    const orientation: 1 | -1 = effectiveMaterial?.backFaceCulling === true && determinant < -DETERMINANT_EPSILON
      ? -1
      : 1;
    const geometryId = cloneSource.geometry?.uniqueId ?? cloneSource.uniqueId;
    const materialId = effectiveMaterial?.uniqueId ?? -1;
    const layerMask = originalStates?.get(mesh)?.layerMask ?? mesh.layerMask;
    const key = [
      geometryId,
      materialId,
      cloneSource.sideOrientation,
      orientation,
      layerMask,
      mesh.renderingGroupId,
      mesh.alphaIndex,
      mesh.receiveShadows ? 1 : 0,
      cloneSource.overrideRenderingFillMode ?? -1,
      mesh.hasVertexAlpha ? 1 : 0,
      mesh.useVertexColors ? 1 : 0,
      mesh.applyFog ? 1 : 0,
    ].join('|');

    let joint: TransformNode | null = null;
    let localToJoint: Float32Array | null = null;
    if (jointSet) {
      joint = resolveNearestDynamicJoint(mesh, jointSet, root);
      let inv = jointInverses.get(joint);
      if (!inv) {
        inv = new Matrix();
        ensureSyncedWorldMatrix(joint).invertToRef(inv);
        jointInverses.set(joint, inv);
      }
      computeLocalToJointMatrix(mesh, joint, worldMatrix, inv, TMP_LOCAL_TO_JOINT);
      localToJoint = new Float32Array(16);
      TMP_LOCAL_TO_JOINT.copyToArray(localToJoint, 0);
    }

    const binding: CarrierPartBinding = {
      source: mesh,
      metadata: mesh.metadata,
      joint,
      localToJoint,
    };
    const list = rawGroupedParts.get(key);
    if (list) list.push(binding);
    else rawGroupedParts.set(key, [binding]);
    if (!rawTemplates.has(key)) {
      rawTemplates.set(key, {
        key,
        cloneSource,
        sample: mesh,
        material: effectiveMaterial,
        orientation,
        geometryId,
        materialId,
        layerMask,
        renderingGroupId: mesh.renderingGroupId,
        alphaIndex: mesh.alphaIndex,
        receiveShadows: mesh.receiveShadows,
        hasVertexAlpha: mesh.hasVertexAlpha,
        useVertexColors: mesh.useVertexColors,
        applyFog: mesh.applyFog,
      });
    }
  }

  return {
    root,
    materialVersion,
    dynamicJoints: validJoints,
    meshes,
    rawGroupedParts,
    rawTemplates,
    mergedGroupedParts: null,
    mergedTemplates: null,
    cachedMatricesByKey: new Map(),
    cacheDirty: true,
    hasRenderable,
    bucketCellX: null,
    bucketCellZ: null,
  };
}
