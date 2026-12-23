import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import type { AbstractMesh, Observer, Scene, TransformNode } from '@babylonjs/core';
import type { ModelRuntimeEntry } from './scene-runtime/sceneRuntimeTypes.ts';
import { isMobileEquipmentDeviceType } from './warehouseShadowFilters.ts';

type BlobFootprint = {
  meshCount: number;
  localCenter: Vector3;
  width: number;
  depth: number;
};

type BlobEntry = {
  footprint: BlobFootprint;
  lastRootMatrix: Float32Array;
  blobMatrix: Float32Array;
  hasCachedTransform: boolean;
};

const BLOB_TEXTURE_SIZE = 128;
const BLOB_Y_OFFSET_METERS = 0.012;
const BLOB_FOOTPRINT_PADDING = 1.18;
const INITIAL_BLOB_CAPACITY = 16;
const _blobInvRoot = new Matrix();
const _blobLocalCorner = new Vector3();
const _blobWorldCenter = new Vector3();
const _blobForward = new Vector3();
const _blobForwardAxis = Vector3.Forward();
const _blobPosition = new Vector3();
const _blobScale = new Vector3();
const _blobQuaternion = new Quaternion();
const _blobInstanceMatrix = new Matrix();

function readSynchronizedWorldMatrix(node: TransformNode): Matrix {
  if (node.isSynchronized() && !(node as unknown as { _isDirty?: boolean })._isDirty) {
    return node.getWorldMatrix();
  }
  return node.computeWorldMatrix(true);
}

function matrixArrayChanged(cached: Float32Array, next: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i += 1) {
    if (cached[i] !== Math.fround(next[i])) return true;
  }
  return false;
}

function copyMatrixToFloat32(target: Float32Array, source: ArrayLike<number>): void {
  for (let i = 0; i < 16; i += 1) {
    target[i] = Math.fround(source[i]);
  }
}

function writeBlobMatrixIfChanged(target: Float32Array, offset: number, source: Float32Array): boolean {
  let changed = false;
  for (let i = 0; i < 16; i += 1) {
    const next = source[i];
    if (target[offset + i] !== next) {
      target[offset + i] = next;
      changed = true;
    }
  }
  return changed;
}

function sampleRadialShadowAlpha(normalizedRadius: number): number {
  if (normalizedRadius <= 0.15) return 0.72;
  if (normalizedRadius <= 0.55) {
    return 0.72 + ((normalizedRadius - 0.15) / (0.55 - 0.15)) * (0.42 - 0.72);
  }
  if (normalizedRadius <= 0.84) {
    return 0.42 + ((normalizedRadius - 0.55) / (0.84 - 0.55)) * (0.12 - 0.42);
  }
  if (normalizedRadius < 0.96) {
    return 0.12 * (1 - (normalizedRadius - 0.84) / (0.96 - 0.84));
  }
  return 0;
}

function buildRadialShadowPixels(size: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    const dy = (y + 0.5 - half) / half;
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - half) / half;
      const alpha = Math.round(sampleRadialShadowAlpha(Math.hypot(dx, dy)) * 255);
      pixels[(y * size + x) * 4 + 3] = alpha;
    }
  }
  return pixels;
}

function isModelMobileEquipment(model: ModelRuntimeEntry): boolean {
  if (model.rgvCapable || model.stackerCapable) return true;
  const dataDevType = model.entitySnapshot?.components?.modelAsset?.dataDrivenConfig?.device?.devType;
  const devType = dataDevType ?? model.telemetryBinding?.deviceType;
  return isMobileEquipmentDeviceType(devType);
}

function isVisibleBlobMesh(mesh: AbstractMesh): boolean {
  return !mesh.isDisposed() && mesh.isEnabled() && mesh.isVisible
    && (mesh.layerMask & 0x0fffffff) !== 0 && mesh.getTotalVertices() > 0;
}

function countVisibleMeshes(model: ModelRuntimeEntry): number {
  let count = 0;
  for (const mesh of model.meshes) if (isVisibleBlobMesh(mesh)) count += 1;
  return count;
}

function computeLocalFootprint(model: ModelRuntimeEntry, visibleCount: number): BlobFootprint {
  const rootWorld = model.root.computeWorldMatrix(true);
  const det = rootWorld.determinant();
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) {
    return { meshCount: visibleCount, localCenter: new Vector3(0, 0, 0), width: 1.2, depth: 1.4 };
  }
  rootWorld.invertToRef(_blobInvRoot);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;

  for (const mesh of model.meshes) {
    if (!isVisibleBlobMesh(mesh)) continue;
    mesh.computeWorldMatrix(true);
    const boundingBox = mesh.getBoundingInfo()?.boundingBox;
    if (!boundingBox) continue;
    for (const corner of boundingBox.vectorsWorld) {
      Vector3.TransformCoordinatesToRef(corner, _blobInvRoot, _blobLocalCorner);
      if (_blobLocalCorner.x < minX) minX = _blobLocalCorner.x;
      if (_blobLocalCorner.y < minY) minY = _blobLocalCorner.y;
      if (_blobLocalCorner.z < minZ) minZ = _blobLocalCorner.z;
      if (_blobLocalCorner.x > maxX) maxX = _blobLocalCorner.x;
      if (_blobLocalCorner.z > maxZ) maxZ = _blobLocalCorner.z;
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { meshCount: visibleCount, localCenter: new Vector3(0, 0, 0), width: 1.2, depth: 1.4 };
  }
  const clampSpan = (span: number) => Math.min(25, Math.max(0.45, span * BLOB_FOOTPRINT_PADDING));
  return {
    meshCount: visibleCount,
    localCenter: new Vector3((minX + maxX) * 0.5, minY, (minZ + maxZ) * 0.5),
    width: clampSpan(maxX - minX),
    depth: clampSpan(maxZ - minZ),
  };
}

export type MobileBlobShadowAppearance = {
  color?: string;
  opacityScale?: number;
};

/**
 * 为 AGV、RGV、穿梭车、叉车、堆垛机等移动设备提供极轻量的地面底盘接触软影贴片。
 * 关闭时不保留任何网格、贴图、材质或帧监听。
 */
export class MobileBlobShadowRuntime {
  private readonly scene: Scene;
  private enabled = false;
  private disposed = false;
  private getModels: () => Iterable<ModelRuntimeEntry> = () => [];
  private texture: RawTexture | null = null;
  private material: StandardMaterial | null = null;
  private batchMesh: Mesh | null = null;
  private matrixCapacity = INITIAL_BLOB_CAPACITY;
  private matrixBuffer = new Float32Array(INITIAL_BLOB_CAPACITY * 16);
  private matrixBufferBound = false;
  private committedBlobCount = 0;
  private activeBlobCount = 0;
  private appliedColor = '#000000';
  private appliedOpacityScale = 1;
  private readonly entries = new Map<ModelRuntimeEntry, BlobEntry>();
  private readonly seenModels = new Set<ModelRuntimeEntry>();
  private observer: Observer<Scene> | null = null;

  constructor(scene: Scene) {
    this.scene = scene;
  }

  sync(
    enabled: boolean,
    getModels: () => Iterable<ModelRuntimeEntry>,
    appearance?: MobileBlobShadowAppearance,
  ): void {
    if (this.disposed) return;
    this.getModels = getModels;
    this.enabled = enabled;
    if (!enabled) {
      this.clearAll();
      return;
    }
    this.ensureSharedResources();
    this.applyAppearance(appearance);
    if (!this.observer) {
      this.observer = this.scene.onBeforeRenderObservable.add(() => this.updateFrame());
    }
    this.updateFrame();
  }

  getActiveBlobCount(): number {
    return this.activeBlobCount;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.clearAll();
  }

  private ensureSharedResources(): void {
    if (!this.texture) {
      const texture = RawTexture.CreateRGBATexture(
        buildRadialShadowPixels(BLOB_TEXTURE_SIZE),
        BLOB_TEXTURE_SIZE,
        BLOB_TEXTURE_SIZE,
        this.scene,
        false,
        false,
        Texture.BILINEAR_SAMPLINGMODE,
      );
      texture.name = '__MobileBlobShadowTexture';
      texture.hasAlpha = true;
      texture.wrapU = Texture.CLAMP_ADDRESSMODE;
      texture.wrapV = Texture.CLAMP_ADDRESSMODE;
      this.texture = texture;
    }
    if (!this.material) {
      const material = new StandardMaterial('__MobileBlobShadowMaterial', this.scene);
      material.diffuseTexture = this.texture;
      material.opacityTexture = this.texture;
      material.useAlphaFromDiffuseTexture = true;
      material.disableLighting = true;
      material.diffuseColor = Color3.Black();
      material.emissiveColor = Color3.Black();
      material.specularColor = Color3.Black();
      material.ambientColor = Color3.Black();
      material.backFaceCulling = false;
      material.zOffset = -2;
      material.freeze();
      this.material = material;
      this.appliedColor = '#000000';
      this.appliedOpacityScale = 1;
    }
  }

  private applyAppearance(appearance?: MobileBlobShadowAppearance): void {
    if (!this.material) return;
    const nextColor = typeof appearance?.color === 'string' && /^#[a-f\d]{6}$/i.test(appearance.color)
      ? appearance.color.toLowerCase()
      : '#000000';
    const nextScale = typeof appearance?.opacityScale === 'number' && Number.isFinite(appearance.opacityScale)
      ? Math.max(0.15, Math.min(1, appearance.opacityScale))
      : 1;
    if (nextColor === this.appliedColor && Math.abs(nextScale - this.appliedOpacityScale) < 1e-4) return;
    this.appliedColor = nextColor;
    this.appliedOpacityScale = nextScale;
    const wasFrozen = this.material.isFrozen;
    if (wasFrozen) this.material.unfreeze();
    this.material.emissiveColor = Color3.FromHexString(nextColor);
    this.material.alpha = nextScale;
    if (wasFrozen) {
      this.material.freeze();
      this.material.markDirty(true);
    }
  }

  private ensureBatchMesh(): Mesh {
    if (this.batchMesh && !this.batchMesh.isDisposed()) return this.batchMesh;
    const mesh = MeshBuilder.CreateGround('__MobileBlobShadow', { width: 1, height: 1, subdivisions: 1 }, this.scene);
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.receiveShadows = false;
    mesh.material = this.material;
    mesh.metadata = { editorShadowCatcher: true, lightingDerived: true };
    mesh.freezeWorldMatrix(Matrix.Identity());
    mesh.setEnabled(false);
    this.batchMesh = mesh;
    this.matrixBufferBound = false;
    this.committedBlobCount = 0;
    return mesh;
  }

  private ensureMatrixCapacity(required: number): void {
    if (required <= this.matrixCapacity) return;
    let nextCapacity = this.matrixCapacity;
    while (nextCapacity < required) nextCapacity *= 2;
    const nextBuffer = new Float32Array(nextCapacity * 16);
    nextBuffer.set(this.matrixBuffer);
    this.matrixBuffer = nextBuffer;
    this.matrixCapacity = nextCapacity;
    this.matrixBufferBound = false;
  }

  private updateFrame(): void {
    if (this.disposed || !this.enabled || !this.material) return;
    this.seenModels.clear();
    let activeCount = 0;
    let bufferDirty = false;

    for (const model of this.getModels()) {
      if (model.root.isDisposed() || !isModelMobileEquipment(model)) continue;
      this.seenModels.add(model);

      const visibleCount = model.root.isEnabled() ? countVisibleMeshes(model) : 0;
      let entry = this.entries.get(model);
      if (visibleCount === 0) {
        continue;
      }

      if (!entry) {
        entry = {
          footprint: computeLocalFootprint(model, visibleCount),
          lastRootMatrix: new Float32Array(16),
          blobMatrix: new Float32Array(16),
          hasCachedTransform: false,
        };
        this.entries.set(model, entry);
      } else if (entry.footprint.meshCount !== visibleCount) {
        entry.footprint = computeLocalFootprint(model, visibleCount);
        entry.hasCachedTransform = false;
      }

      const worldMatrix = readSynchronizedWorldMatrix(model.root);
      if (!entry.hasCachedTransform || matrixArrayChanged(entry.lastRootMatrix, worldMatrix.m)) {
        copyMatrixToFloat32(entry.lastRootMatrix, worldMatrix.m);
        Vector3.TransformCoordinatesToRef(entry.footprint.localCenter, worldMatrix, _blobWorldCenter);
        Vector3.TransformNormalToRef(_blobForwardAxis, worldMatrix, _blobForward);
        const yaw = Math.hypot(_blobForward.x, _blobForward.z) > 1e-5 ? Math.atan2(_blobForward.x, _blobForward.z) : 0;
        _blobPosition.set(_blobWorldCenter.x, _blobWorldCenter.y + BLOB_Y_OFFSET_METERS, _blobWorldCenter.z);
        Quaternion.RotationYawPitchRollToRef(yaw, 0, 0, _blobQuaternion);
        _blobScale.set(entry.footprint.width, 1, entry.footprint.depth);
        Matrix.ComposeToRef(_blobScale, _blobQuaternion, _blobPosition, _blobInstanceMatrix);
        copyMatrixToFloat32(entry.blobMatrix, _blobInstanceMatrix.m);
        entry.hasCachedTransform = true;
      }

      this.ensureMatrixCapacity(activeCount + 1);
      if (writeBlobMatrixIfChanged(this.matrixBuffer, activeCount * 16, entry.blobMatrix)) {
        bufferDirty = true;
      }
      activeCount += 1;
    }

    for (const model of this.entries.keys()) {
      if (!this.seenModels.has(model)) {
        this.entries.delete(model);
      }
    }

    this.activeBlobCount = activeCount;
    if (activeCount === 0) {
      if (this.batchMesh && !this.batchMesh.isDisposed()) {
        if (this.batchMesh.thinInstanceCount !== 0) this.batchMesh.thinInstanceCount = 0;
        if (this.batchMesh.isEnabled()) this.batchMesh.setEnabled(false);
      }
      this.committedBlobCount = 0;
      return;
    }

    const batchMesh = this.ensureBatchMesh();
    const countChanged = activeCount !== this.committedBlobCount;
    const countExpanded = activeCount > this.committedBlobCount;
    if (!this.matrixBufferBound) {
      batchMesh.thinInstanceSetBuffer('matrix', this.matrixBuffer, 16, false);
      batchMesh.thinInstanceCount = activeCount;
      batchMesh.thinInstanceRefreshBoundingInfo(false);
      this.matrixBufferBound = true;
    } else if (bufferDirty || countChanged) {
      if (countChanged) batchMesh.thinInstanceCount = activeCount;
      if (bufferDirty || countExpanded) batchMesh.thinInstanceBufferUpdated('matrix');
      if (batchMesh._thinInstanceDataStorage) {
        batchMesh._thinInstanceDataStorage.worldMatrices = null;
      }
      batchMesh.thinInstanceRefreshBoundingInfo(false);
    }
    this.committedBlobCount = activeCount;
    if (!batchMesh.isEnabled()) batchMesh.setEnabled(true);
  }

  private clearAll(): void {
    if (this.observer) {
      this.observer.remove();
      this.observer = null;
    }
    this.entries.clear();
    this.seenModels.clear();
    this.activeBlobCount = 0;
    this.committedBlobCount = 0;
    this.matrixBufferBound = false;
    if (this.batchMesh) {
      if (!this.batchMesh.isDisposed()) {
        this.batchMesh.thinInstanceSetBuffer('matrix', null);
        this.batchMesh.dispose(false, false);
      }
      this.batchMesh = null;
    }
    if (this.material) {
      this.material.dispose(true, false);
      this.material = null;
    }
    if (this.texture) {
      this.texture.dispose();
      this.texture = null;
    }
  }
}
