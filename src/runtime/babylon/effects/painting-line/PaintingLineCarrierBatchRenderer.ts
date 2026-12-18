import { BoundingSphere } from '@babylonjs/core/Culling/boundingSphere.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';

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
  matrices: Float32Array;
  entries: BatchEntry[];
};

type OriginalMeshState = {
  layerMask: number;
  isPickable: boolean;
  enabled: boolean;
};

export class PaintingLineCarrierBatchRenderer {
  private readonly batches: CarrierBatch[] = [];
  private readonly originalStates = new Map<AbstractMesh, OriginalMeshState>();
  private readonly originalRoots = new Map<string, { root: TransformNode; meshes: Set<AbstractMesh> }>();
  private layoutSignature = '';

  constructor(private readonly scene: Scene) {}

  sync(entries: readonly PaintingLineCarrierBatchEntry[]): void {
    const ready = entries.filter(entry => this.hasRenderableGeometry(entry));
    const readyByKey = new Map(ready.map(entry => [entry.key, entry.root!]));
    for (const [key, record] of this.originalRoots) {
      if (readyByKey.get(key) === record.root) continue;
      this.restoreOriginalRoot(key, record.meshes);
    }
    for (const entry of ready) {
      if (this.originalRoots.get(entry.key)?.root === entry.root) continue;
      this.hideOriginalMeshes(entry);
    }
    const frustum = this.scene.activeCamera
      ? Frustum.GetPlanes(this.scene.activeCamera.getViewMatrix().multiply(this.scene.activeCamera.getProjectionMatrix()))
      : null;
    const visible = ready.filter(entry => !frustum
      || new BoundingSphere(entry.minimumWorld, entry.maximumWorld).isInFrustum(frustum));
    const layoutSignature = visible.map(entry => `${entry.key}:${entry.root!.uniqueId}`).join('|');
    const templateSignature = this.templateSignature(visible[0]);
    if (layoutSignature !== this.layoutSignature || templateSignature !== this.currentBatchSignature()) {
      this.rebuild(visible);
      this.layoutSignature = layoutSignature;
    } else {
      for (const batch of this.batches) {
        let updated = false;
        for (const entry of batch.entries) updated = this.updateInstance(batch, entry) || updated;
        if (!updated) continue;
        batch.mesh.thinInstanceBufferUpdated('matrix');
        batch.mesh.thinInstanceRefreshBoundingInfo(true);
      }
    }
    for (const entry of entries) entry.dirty = false;
  }

  private hasRenderableGeometry(entry: PaintingLineCarrierBatchEntry): boolean {
    if (!entry.root || entry.root.isDisposed()) return false;
    const original = this.originalRoots.get(entry.key);
    if (original?.root === entry.root) {
      for (const mesh of original.meshes) if (mesh.getTotalVertices() > 0) return true;
      return false;
    }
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
    this.originalStates.clear();
    this.originalRoots.clear();
    this.layoutSignature = '';
  }

  private rebuild(entries: readonly PaintingLineCarrierBatchEntry[]): void {
    const previous = new Map(this.batches.map(batch => [batch.key, batch]));
    this.batches.length = 0;
    if (entries.length > 0) {
      const batchEntries = entries.map(owner => ({ owner, meshes: meshMap(owner.root!), instanceIndex: 0 }));
      const template = batchEntries[0].meshes;
      for (const [key, source] of template) {
        const cloneSource = source instanceof InstancedMesh ? source.sourceMesh : source instanceof Mesh ? source : null;
        if (!cloneSource) continue;
        let batch = previous.get(key);
        if (batch) previous.delete(key);
        if (batch?.mesh.geometry !== cloneSource.geometry || batch?.mesh.material !== cloneSource.material) {
          batch?.mesh.dispose(false, false);
          batch = undefined;
        }
        if (batch) {
          batch.entries = [];
          batch.mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
        } else {
          batch = this.createBatch(key, cloneSource, batchEntries.length);
        }
        for (const entry of batchEntries) {
          const sourceMesh = entry.meshes.get(key);
          if (!sourceMesh) continue;
          entry.instanceIndex = batch.entries.length;
          batch.entries.push(entry);
          this.updateInstance(batch, entry, true);
        }
        if (batch.matrices.length !== batch.entries.length * 16) {
          batch.matrices = new Float32Array(batch.entries.length * 16);
          for (const entry of batch.entries) this.updateInstance(batch, entry, true);
          batch.mesh.thinInstanceSetBuffer('matrix', batch.matrices, 16, false);
        } else {
          batch.mesh.thinInstanceBufferUpdated('matrix');
        }
        batch.mesh.thinInstanceCount = batch.entries.length;
        batch.mesh.thinInstanceRefreshBoundingInfo(true);
        this.batches.push(batch);
      }
    }
    for (const batch of previous.values()) batch.mesh.dispose(false, false);
  }

  private createBatch(key: string, source: Mesh, instanceCount: number): CarrierBatch {
    const mesh = source.clone(`painting_line_carrier_batch_${key}`, null, false, false);
    mesh.parent = null;
    mesh.position.setAll(0);
    mesh.scaling.setAll(1);
    mesh.rotationQuaternion = Quaternion.Identity();
    mesh.isVisible = true;
    mesh.setEnabled(true);
    mesh.isPickable = true;
    mesh.thinInstanceEnablePicking = true;
    mesh.metadata = { paintingLineCarrierBatch: true, generatedUnitInstances: [] };
    const batch: CarrierBatch = {
      key,
      mesh,
      matrices: new Float32Array(instanceCount * 16),
      entries: [],
    };
    mesh.thinInstanceSetBuffer('matrix', batch.matrices, 16, false);
    return batch;
  }

  private updateInstance(batch: CarrierBatch, entry: BatchEntry, force = false): boolean {
    if (!force && !entry.owner.dirty) return false;
    const source = entry.meshes.get(batch.key);
    if (!source || source.isDisposed()) return false;
    source.computeWorldMatrix();
    source.getWorldMatrix().copyToArray(batch.matrices, entry.instanceIndex * 16);
    const metadata = batch.mesh.metadata as { generatedUnitInstances?: unknown[] };
    metadata.generatedUnitInstances![entry.instanceIndex] = source.metadata;
    return true;
  }

  private hideOriginalMeshes(entry: PaintingLineCarrierBatchEntry): void {
    const meshes = new Set(entry.root!.getChildMeshes(false));
    this.originalRoots.set(entry.key, { root: entry.root!, meshes });
    for (const mesh of meshes) {
      if (mesh.getTotalVertices() <= 0 || requiresNativeInstance(mesh)) continue;
      if (!this.originalStates.has(mesh)) {
        this.originalStates.set(mesh, {
          layerMask: mesh.layerMask,
          isPickable: mesh.isPickable,
          enabled: mesh.isEnabled(),
        });
      }
      mesh.layerMask = 0;
      mesh.isPickable = false;
      mesh.setEnabled(false);
    }
  }

  private restoreOriginalMesh(mesh: AbstractMesh, state: OriginalMeshState): void {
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

  private templateSignature(entry: PaintingLineCarrierBatchEntry | undefined): string {
    if (!entry?.root) return '';
    return [...meshMap(entry.root)]
      .map(([key, mesh]) => `${key}:${mesh.geometry?.uniqueId ?? 0}:${mesh.material?.uniqueId ?? 0}`)
      .join('|');
  }

  private currentBatchSignature(): string {
    if (this.batches.length === 0) return '';
    return this.batches.map(batch => `${batch.key}:${batch.mesh.geometry?.uniqueId ?? 0}:${batch.mesh.material?.uniqueId ?? 0}`)
      .join('|');
  }
}

function meshMap(root: TransformNode): Map<string, AbstractMesh> {
  const meshes = root.getChildMeshes(false)
    .filter(mesh => mesh.getTotalVertices() > 0 && !requiresNativeInstance(mesh))
    .sort((left, right) => left.name.localeCompare(right.name));
  return new Map(meshes.map((mesh, index) => [`${index}_${mesh.name}`, mesh]));
}

function requiresNativeInstance(mesh: AbstractMesh): boolean {
  return mesh instanceof InstancedMesh && mesh.material?.backFaceCulling === true
    && mesh.getWorldMatrix().determinant() < 0;
}
