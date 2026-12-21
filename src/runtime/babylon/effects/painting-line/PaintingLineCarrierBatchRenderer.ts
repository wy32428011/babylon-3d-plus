import { BoundingSphere } from '@babylonjs/core/Culling/boundingSphere.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { matrixUploadRangesForRows, uploadMatrixRanges } from '../../thinInstanceSparseUpdates';
import {
  markPaintingLineCarrierSourceMeshSuppressed,
  removeMeshesFromSceneFast,
  restoreMeshesToScene,
} from './paintingLineBatchSuppression';
import { ensureSyncedWorldMatrix } from './paintingLineRuntimeTransforms';

const MIN_BATCH_CAPACITY = 16;
const SPARSE_UPLOAD_MIN_INSTANCES = 16;
const FAST_BOUNDS_MIN_INSTANCES = 65;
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
const TMP_BOUNDS_MIN = new Vector3();
const TMP_BOUNDS_MAX = new Vector3();

export type PaintingLineCarrierBatchEntry = {
  key: string;
  root: TransformNode | null;
  dirty: boolean;
  minimumWorld: Vector3;
  maximumWorld: Vector3;
};

type CarrierPartTemplate = {
  key: string;
  cloneSource: Mesh;
  sample: AbstractMesh;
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

type BatchEntry = {
  owner: PaintingLineCarrierBatchEntry;
  record: OriginalRootRecord;
  source: AbstractMesh;
  partIndexInGroup: number;
  instanceIndex: number;
};

type CarrierBatch = {
  key: string;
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
  meshes: Set<AbstractMesh>;
  groupedMeshes: Map<string, AbstractMesh[]>;
  templates: Map<string, CarrierPartTemplate>;
  cachedMatricesByKey: Map<string, Float32Array>;
  cacheDirty: boolean;
  hasRenderable: boolean;
};

export class PaintingLineCarrierBatchRenderer {
  private readonly batches: CarrierBatch[] = [];
  private readonly originalStates = new Map<AbstractMesh, OriginalMeshState>();
  private readonly originalRoots = new Map<string, OriginalRootRecord>();
  private readonly mirroredMaterials = new Map<Material, Material>();
  private readonly readyEntries: PaintingLineCarrierBatchEntry[] = [];
  private readonly readyByKey = new Map<string, TransformNode>();
  private readonly visibleEntries: PaintingLineCarrierBatchEntry[] = [];
  private readonly visibleRootIds: number[] = [];
  private readonly lastVisibleRootIds: number[] = [];
  private hasLayoutCache = false;
  private batchOrdinal = 0;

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
      if (readyByKey.get(key) === record.root) continue;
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
    visible.length = 0;
    visibleIds.length = 0;
    for (let index = 0; index < ready.length; index += 1) {
      const entry = ready[index];
      if (frustum) {
        TMP_SPHERE.reConstruct(entry.minimumWorld, entry.maximumWorld);
        if (!TMP_SPHERE.isInFrustum(frustum)) continue;
      }
      visible.push(entry);
      visibleIds.push(entry.root!.uniqueId);
    }
    let sameLayout = this.hasLayoutCache && visibleIds.length === this.lastVisibleRootIds.length;
    if (sameLayout) {
      for (let index = 0; index < visibleIds.length; index += 1) {
        if (visibleIds[index] !== this.lastVisibleRootIds[index]) {
          sameLayout = false;
          break;
        }
      }
    }
    if (!sameLayout || !this.matchesTemplate(visible)) {
      this.rebuild(visible);
      this.lastVisibleRootIds.length = visibleIds.length;
      for (let index = 0; index < visibleIds.length; index += 1) {
        this.lastVisibleRootIds[index] = visibleIds[index];
      }
      this.hasLayoutCache = true;
    } else {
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

  dispose(): void {
    for (const batch of this.batches) batch.mesh.dispose(false, false);
    this.batches.length = 0;
    const toRestore: AbstractMesh[] = [];
    for (const [mesh, state] of this.originalStates) this.restoreOriginalMesh(mesh, state, toRestore);
    if (toRestore.length > 0) {
      restoreMeshesToScene(this.scene, toRestore);
    }
    for (const material of this.mirroredMaterials.values()) material.dispose();
    this.mirroredMaterials.clear();
    this.originalStates.clear();
    this.originalRoots.clear();
    this.readyEntries.length = 0;
    this.readyByKey.clear();
    this.visibleEntries.length = 0;
    this.visibleRootIds.length = 0;
    this.lastVisibleRootIds.length = 0;
    this.hasLayoutCache = false;
  }

  private rebuild(entries: readonly PaintingLineCarrierBatchEntry[]): void {
    const previous = new Map(this.batches.map(batch => [batch.key, batch]));
    this.batches.length = 0;
    if (entries.length > 0) {
      const records = entries.map(owner => ({
        owner,
        record: this.getRootRecord(owner),
      }));
      const templates = new Map<string, CarrierPartTemplate>();
      const instanceCounts = new Map<string, number>();
      for (const { record } of records) {
        for (const [key, template] of record.templates) {
          if (!templates.has(key)) templates.set(key, template);
          const count = record.groupedMeshes.get(key)?.length ?? 0;
          instanceCounts.set(key, (instanceCounts.get(key) ?? 0) + count);
        }
      }
      for (const [key, template] of templates) {
        const needed = instanceCounts.get(key) ?? 0;
        if (needed <= 0) continue;
        let batch = previous.get(key);
        if (batch) previous.delete(key);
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
          batch.mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
        } else {
          batch = this.createBatch(template, needed);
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
          const { owner, record } = records[index];
          const sources = record.groupedMeshes.get(key);
          if (!sources) continue;
          const partCount = sources.length;
          const startInstance = batch.entries.length;
          let cachedChunk = record.cachedMatricesByKey.get(key);
          if (!cachedChunk || cachedChunk.length < partCount * 16) {
            cachedChunk = new Float32Array(partCount * 16);
            record.cachedMatricesByKey.set(key, cachedChunk);
            record.cacheDirty = true;
          }
          const canReuseCache = !owner.dirty && !record.cacheDirty;
          if (canReuseCache) {
            // 边缘车辆进出视锥触发 rebuild 时，静止车辆直接整块复用缓存矩阵，零世界矩阵重算。
            batch.matrices.set(cachedChunk.subarray(0, partCount * 16), startInstance * 16);
          }
          for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
            const source = sources[partIndex];
            const instanceIndex = batch.entries.length;
            const instanceEntry: BatchEntry = {
              owner,
              record,
              source,
              partIndexInGroup: partIndex,
              instanceIndex,
            };
            batch.entries.push(instanceEntry);
            if (canReuseCache) {
              instancesMeta[instanceIndex] = source.metadata;
            } else {
              this.updateInstance(batch, instanceEntry, true);
            }
          }
        }
        if (resized) {
          batch.mesh.thinInstanceSetBuffer('matrix', batch.matrices, 16, false);
        } else {
          batch.mesh.thinInstanceBufferUpdated('matrix');
        }
        batch.mesh.thinInstanceCount = batch.entries.length;
        this.refreshBatchBounds(batch);
        this.batches.push(batch);
      }
      for (let index = 0; index < records.length; index += 1) {
        records[index].record.cacheDirty = false;
      }
    }
    for (const batch of previous.values()) batch.mesh.dispose(false, false);
  }

  private createBatch(template: CarrierPartTemplate, instanceCount: number): CarrierBatch {
    const { key, cloneSource: source, sample, orientation, geometryId, materialId } = template;
    const ordinal = this.batchOrdinal++;
    const mesh = source.clone(`painting_line_carrier_batch_${ordinal}_${source.name}`, null, true, false);
    // 独立几何避免 thinInstance world0-world3 顶点缓冲污染同源模型或其它批次。
    source.geometry?.copy(`${mesh.name}_geometry`)?.applyToMesh(mesh);
    const sourceMaterial = sample.material ?? source.material;
    const materialSideOrientation = sourceMaterial?.sideOrientation;
    mesh.sideOrientation = source.sideOrientation;
    const batchMaterial = orientation < 0 && sourceMaterial
      ? this.getMirroredMaterial(sourceMaterial)
      : sourceMaterial;
    if (mesh.material !== batchMaterial) mesh.material = batchMaterial;
    if (sourceMaterial && sourceMaterial.sideOrientation !== materialSideOrientation) {
      sourceMaterial.sideOrientation = materialSideOrientation ?? null;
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
      key,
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

  private getMirroredMaterial(source: Material): Material {
    const existing = this.mirroredMaterials.get(source);
    if (existing) return existing;
    const material = source.clone(`${source.name}_paintingLineMirrored`);
    if (!material) throw new Error(`无法为镜像零件复制材质：${source.name}`);
    material.backFaceCulling = false;
    material.separateCullingPass = false;
    if ('twoSidedLighting' in material && typeof material.twoSidedLighting === 'boolean') {
      material.twoSidedLighting = true;
    }
    this.mirroredMaterials.set(source, material);
    return material;
  }

  private updateInstance(batch: CarrierBatch, entry: BatchEntry, force = false): boolean {
    if (!force && !entry.owner.dirty && !entry.record.cacheDirty) return false;
    const source = entry.source;
    if (!source || source.isDisposed()) return false;
    const worldMatrix = ensureSyncedWorldMatrix(source);
    const offset = entry.instanceIndex * 16;
    worldMatrix.copyToArray(batch.matrices, offset);
    if (batch.orientation < 0) {
      applyNegativeOrientationCarrierToBuffer(batch.matrices, offset);
    }
    const cachedChunk = entry.record.cachedMatricesByKey.get(batch.key);
    if (cachedChunk) {
      const cacheOffset = entry.partIndexInGroup * 16;
      if (cacheOffset + 16 <= cachedChunk.length) {
        cachedChunk.set(batch.matrices.subarray(offset, offset + 16), cacheOffset);
      }
    }
    const metadata = batch.mesh.metadata as { generatedUnitInstances?: unknown[] };
    metadata.generatedUnitInstances![entry.instanceIndex] = source.metadata;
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

  private refreshBatchBounds(batch: CarrierBatch): void {
    const count = batch.entries.length;
    // 小批次保留原生调用以兼容方法钩子观测；大批次（如 18,000+ 链节薄实例）用零分配标量 Arvo 归约避免 14 万次角点函数调用。
    if (count < FAST_BOUNDS_MIN_INSTANCES) {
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
    TMP_BOUNDS_MIN.set(minX, minY, minZ);
    TMP_BOUNDS_MAX.set(maxX, maxY, maxZ);
    batch.mesh.getBoundingInfo().reConstruct(TMP_BOUNDS_MIN, TMP_BOUNDS_MAX, batch.mesh.getWorldMatrix());
    batch.boundsMinX = minX;
    batch.boundsMinY = minY;
    batch.boundsMinZ = minZ;
    batch.boundsMaxX = maxX;
    batch.boundsMaxY = maxY;
    batch.boundsMaxZ = maxZ;
    batch.hasBounds = true;
  }

  private getRootRecord(entry: PaintingLineCarrierBatchEntry): OriginalRootRecord {
    const record = this.originalRoots.get(entry.key);
    if (record?.root === entry.root) return record;
    return buildRootRecord(entry.root!);
  }

  private hideOriginalMeshes(
    entry: PaintingLineCarrierBatchEntry,
    newlySuppressed: Set<AbstractMesh>,
  ): void {
    const record = buildRootRecord(entry.root!);
    this.originalRoots.set(entry.key, record);
    for (const sources of record.groupedMeshes.values()) {
      for (const mesh of sources) {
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
  }

  private matchesTemplate(entries: readonly PaintingLineCarrierBatchEntry[]): boolean {
    if (entries.length === 0) return this.batches.length === 0;
    const expected = new Map<string, CarrierPartTemplate>();
    for (let index = 0; index < entries.length; index += 1) {
      const record = this.getRootRecord(entries[index]);
      for (const [key, template] of record.templates) {
        if (!expected.has(key)) expected.set(key, template);
      }
    }
    if (expected.size !== this.batches.length) return false;
    let index = 0;
    for (const [key, template] of expected) {
      const batch = this.batches[index];
      if (
        !batch
        || batch.key !== key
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

function resolveCloneSource(mesh: AbstractMesh): Mesh | null {
  if (mesh instanceof InstancedMesh) {
    const source = mesh.sourceMesh;
    return source && !source.isDisposed() && Object.getPrototypeOf(source) === Mesh.prototype
      ? source
      : null;
  }
  return Object.getPrototypeOf(mesh) === Mesh.prototype ? (mesh as Mesh) : null;
}

function isBatchableCarrierMesh(mesh: AbstractMesh, cloneSource: Mesh | null): cloneSource is Mesh {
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
    || mesh.material instanceof MultiMaterial
    || cloneSource.subMeshes.length !== 1
  ) {
    return false;
  }
  return true;
}

function buildRootRecord(root: TransformNode): OriginalRootRecord {
  const childMeshes = root.getChildMeshes(false);
  const meshes = new Set(childMeshes);
  const groupedMeshes = new Map<string, AbstractMesh[]>();
  const templates = new Map<string, CarrierPartTemplate>();
  let hasRenderable = false;

  const sortedMeshes = childMeshes
    .filter(mesh => !mesh.isDisposed() && mesh.getTotalVertices() > 0)
    .sort((left, right) => left.name.localeCompare(right.name));

  for (let index = 0; index < sortedMeshes.length; index += 1) {
    const mesh = sortedMeshes[index];
    hasRenderable = true;
    const cloneSource = resolveCloneSource(mesh);
    if (!isBatchableCarrierMesh(mesh, cloneSource)) continue;
    const determinant = ensureSyncedWorldMatrix(mesh).determinant();
    if (!Number.isFinite(determinant)) continue;
    const orientation: 1 | -1 = mesh.material?.backFaceCulling === true && determinant < -DETERMINANT_EPSILON
      ? -1
      : 1;
    const geometryId = cloneSource.geometry?.uniqueId ?? cloneSource.uniqueId;
    const materialId = mesh.material?.uniqueId ?? -1;
    const key = [
      geometryId,
      materialId,
      cloneSource.sideOrientation,
      orientation,
      mesh.layerMask,
      mesh.renderingGroupId,
      mesh.alphaIndex,
      mesh.receiveShadows ? 1 : 0,
      cloneSource.overrideRenderingFillMode ?? -1,
      mesh.hasVertexAlpha ? 1 : 0,
      mesh.useVertexColors ? 1 : 0,
      mesh.applyFog ? 1 : 0,
    ].join('|');
    const list = groupedMeshes.get(key);
    if (list) list.push(mesh);
    else groupedMeshes.set(key, [mesh]);
    if (!templates.has(key)) {
      templates.set(key, {
        key,
        cloneSource,
        sample: mesh,
        orientation,
        geometryId,
        materialId,
        layerMask: mesh.layerMask,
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
    meshes,
    groupedMeshes,
    templates,
    cachedMatricesByKey: new Map(),
    cacheDirty: true,
    hasRenderable,
  };
}
