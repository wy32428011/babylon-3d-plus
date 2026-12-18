import { Material } from '@babylonjs/core/Materials/material.js';
import { BoundingSphere } from '@babylonjs/core/Culling/boundingSphere.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { matrixUploadRangesForRows, uploadMatrixRanges } from '../../thinInstanceSparseUpdates';
import { markPaintingLineCarrierSourceMeshSuppressed } from './paintingLineBatchSuppression';
import { ensureSyncedWorldMatrix } from './paintingLineRuntimeTransforms';

const MIN_BATCH_CAPACITY = 16;
const SPARSE_UPLOAD_MIN_INSTANCES = 16;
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

export type PaintingLineCarrierBatchEntry = {
  key: string;
  root: TransformNode | null;
  dirty: boolean;
  minimumWorld: Vector3;
  maximumWorld: Vector3;
};

type BatchEntry = {
  owner: PaintingLineCarrierBatchEntry;
  meshes: Map<string, AbstractMesh>;
  instanceIndex: number;
};

type CarrierBatch = {
  key: string;
  mesh: Mesh;
  sourceGeometryId: number;
  sourceMaterial: Material | null;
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
};

type OriginalRootRecord = {
  root: TransformNode;
  meshes: Set<AbstractMesh>;
  meshMap: Map<string, AbstractMesh>;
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
  private layoutSignature = '';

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
    for (const [key, record] of this.originalRoots) {
      if (readyByKey.get(key) === record.root) continue;
      this.restoreOriginalRoot(key, record.meshes);
    }
    for (let index = 0; index < ready.length; index += 1) {
      const entry = ready[index];
      if (this.originalRoots.get(entry.key)?.root === entry.root) continue;
      this.hideOriginalMeshes(entry);
    }
    const camera = this.scene.activeCamera;
    let frustum: Plane[] | null = null;
    if (camera) {
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), TMP_VIEW_PROJ);
      Frustum.GetPlanesToRef(TMP_VIEW_PROJ, TMP_FRUSTUM_PLANES);
      frustum = TMP_FRUSTUM_PLANES;
    }
    const visible = this.visibleEntries;
    visible.length = 0;
    let layoutSignature = '';
    for (let index = 0; index < ready.length; index += 1) {
      const entry = ready[index];
      if (frustum) {
        TMP_SPHERE.reConstruct(entry.minimumWorld, entry.maximumWorld);
        if (!TMP_SPHERE.isInFrustum(frustum)) continue;
      }
      visible.push(entry);
      layoutSignature += (layoutSignature ? '|' : '') + `${entry.key}:${entry.root!.uniqueId}`;
    }
    if (layoutSignature !== this.layoutSignature || !this.matchesTemplate(visible[0])) {
      this.rebuild(visible);
      this.layoutSignature = layoutSignature;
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
      instanceCount: this.batches[0]?.mesh.thinInstanceCount ?? 0,
      sourceMeshCount: this.originalStates.size,
    };
  }

  dispose(): void {
    for (const batch of this.batches) batch.mesh.dispose(false, false);
    this.batches.length = 0;
    for (const [mesh, state] of this.originalStates) this.restoreOriginalMesh(mesh, state);
    for (const material of this.mirroredMaterials.values()) material.dispose();
    this.mirroredMaterials.clear();
    this.originalStates.clear();
    this.originalRoots.clear();
    this.readyEntries.length = 0;
    this.readyByKey.clear();
    this.visibleEntries.length = 0;
    this.layoutSignature = '';
  }

  private rebuild(entries: readonly PaintingLineCarrierBatchEntry[]): void {
    const previous = new Map(this.batches.map(batch => [batch.key, batch]));
    this.batches.length = 0;
    if (entries.length > 0) {
      const batchEntries: BatchEntry[] = entries.map(owner => ({
        owner,
        meshes: this.getMeshMap(owner),
        instanceIndex: 0,
      }));
      const template = batchEntries[0].meshes;
      for (const [key, source] of template) {
        const cloneSource = source instanceof InstancedMesh ? source.sourceMesh : source instanceof Mesh ? source : null;
        if (!cloneSource) continue;
        let batch = previous.get(key);
        if (batch) previous.delete(key);
        if (batch?.sourceGeometryId !== (cloneSource.geometry?.uniqueId ?? 0)
          || batch?.sourceMaterial !== cloneSource.material) {
          batch?.mesh.dispose(false, false);
          batch = undefined;
        }
        if (batch) {
          batch.entries.length = 0;
          batch.mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
        } else {
          batch = this.createBatch(
            key,
            cloneSource,
            batchEntries.length,
            source.material?.backFaceCulling === true && ensureSyncedWorldMatrix(source).determinant() < 0,
          );
        }
        const needed = batchEntries.length;
        let resized = false;
        if (batch.capacity < needed) {
          batch.capacity = nextBatchCapacity(needed, batch.capacity);
          batch.matrices = new Float32Array(batch.capacity * 16);
          resized = true;
        }
        for (let index = 0; index < batchEntries.length; index += 1) {
          const entry = batchEntries[index];
          if (!entry.meshes.has(key)) continue;
          const instanceEntry: BatchEntry = {
            owner: entry.owner,
            meshes: entry.meshes,
            instanceIndex: batch.entries.length,
          };
          batch.entries.push(instanceEntry);
          this.updateInstance(batch, instanceEntry, true);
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
    }
    for (const batch of previous.values()) batch.mesh.dispose(false, false);
  }

  private createBatch(key: string, source: Mesh, instanceCount: number, mirrored: boolean): CarrierBatch {
    const mesh = source.clone(`painting_line_carrier_batch_${key}`, null, false, false);
    source.geometry?.copy(`${mesh.name}_geometry`)?.applyToMesh(mesh);
    if (mirrored && source.material) mesh.material = this.getMirroredMaterial(source.material);
    mesh.parent = null;
    mesh.position.setAll(0);
    mesh.scaling.setAll(1);
    mesh.rotationQuaternion = Quaternion.Identity();
    mesh.computeWorldMatrix(true);
    mesh.isVisible = true;
    mesh.setEnabled(true);
    mesh.isPickable = true;
    mesh.thinInstanceEnablePicking = true;
    mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
    const capacity = nextBatchCapacity(instanceCount, 0);
    const localBox = source.getBoundingInfo().boundingBox;
    const batch: CarrierBatch = {
      key,
      mesh,
      sourceGeometryId: source.geometry?.uniqueId ?? 0,
      sourceMaterial: source.material,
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
    if (!force && !entry.owner.dirty) return false;
    const source = entry.meshes.get(batch.key);
    if (!source || source.isDisposed()) return false;
    const worldMatrix = ensureSyncedWorldMatrix(source);
    worldMatrix.copyToArray(batch.matrices, entry.instanceIndex * 16);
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
  }

  private getMeshMap(entry: PaintingLineCarrierBatchEntry): Map<string, AbstractMesh> {
    const record = this.originalRoots.get(entry.key);
    if (record?.root === entry.root) return record.meshMap;
    return meshMap(entry.root!);
  }

  private hideOriginalMeshes(entry: PaintingLineCarrierBatchEntry): void {
    const childMeshes = entry.root!.getChildMeshes(false);
    const meshes = new Set(childMeshes);
    const map = meshMapFromArray(childMeshes);
    this.originalRoots.set(entry.key, {
      root: entry.root!,
      meshes,
      meshMap: map,
      hasRenderable: childMeshes.some(mesh => mesh.getTotalVertices() > 0),
    });
    for (const mesh of meshes) {
      if (mesh.getTotalVertices() <= 0) continue;
      if (!this.originalStates.has(mesh)) {
        this.originalStates.set(mesh, {
          layerMask: mesh.layerMask,
          isPickable: mesh.isPickable,
          enabled: mesh.isEnabled(),
        });
      }
      markPaintingLineCarrierSourceMeshSuppressed(mesh, true);
      mesh.layerMask = 0;
      mesh.isPickable = false;
      mesh.setEnabled(false);
    }
  }

  private restoreOriginalMesh(mesh: AbstractMesh, state: OriginalMeshState): void {
    markPaintingLineCarrierSourceMeshSuppressed(mesh, false);
    if (mesh.isDisposed()) return;
    mesh.layerMask = state.layerMask;
    mesh.isPickable = state.isPickable;
    mesh.setEnabled(state.enabled);
  }

  private restoreOriginalRoot(key: string, meshes: ReadonlySet<AbstractMesh>): void {
    for (const mesh of meshes) {
      const state = this.originalStates.get(mesh);
      if (!state) continue;
      this.restoreOriginalMesh(mesh, state);
      this.originalStates.delete(mesh);
    }
    this.originalRoots.delete(key);
  }

  private matchesTemplate(entry: PaintingLineCarrierBatchEntry | undefined): boolean {
    if (!entry?.root) return this.batches.length === 0;
    const template = this.getMeshMap(entry);
    if (template.size !== this.batches.length) return false;
    let index = 0;
    for (const [key, mesh] of template) {
      const batch = this.batches[index];
      if (
        !batch
        || batch.key !== key
        || batch.sourceGeometryId !== (mesh.geometry?.uniqueId ?? 0)
        || (batch.sourceMaterial?.uniqueId ?? 0) !== (mesh.material?.uniqueId ?? 0)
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

function meshMap(root: TransformNode): Map<string, AbstractMesh> {
  return meshMapFromArray(root.getChildMeshes(false));
}

function meshMapFromArray(childMeshes: readonly AbstractMesh[]): Map<string, AbstractMesh> {
  const meshes = childMeshes
    .filter(mesh => mesh.getTotalVertices() > 0)
    .sort((left, right) => left.name.localeCompare(right.name));
  return new Map(meshes.map((mesh, index) => [`${index}_${mesh.name}`, mesh]));
}
