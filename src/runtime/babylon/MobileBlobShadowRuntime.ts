import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import type { AbstractMesh, Observer, Scene } from '@babylonjs/core';
import type { ModelRuntimeEntry } from './scene-runtime/sceneRuntimeTypes.ts';
import { isMobileEquipmentDeviceType } from './warehouseShadowFilters.ts';

type BlobFootprint = {
  meshCount: number;
  localCenter: Vector3;
  width: number;
  depth: number;
};

type BlobEntry = {
  mesh: Mesh;
  footprint: BlobFootprint;
};

const BLOB_TEXTURE_SIZE = 128;
const BLOB_Y_OFFSET_METERS = 0.012;
const BLOB_FOOTPRINT_PADDING = 1.18;
const _blobInvRoot = new Matrix();
const _blobLocalCorner = new Vector3();
const _blobWorldCenter = new Vector3();
const _blobForward = new Vector3();
const _blobForwardAxis = Vector3.Forward();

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
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.mesh.isEnabled() && entry.mesh.isVisible) count++;
    }
    return count;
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

  private updateFrame(): void {
    if (this.disposed || !this.enabled || !this.material) return;
    this.seenModels.clear();

    for (const model of this.getModels()) {
      if (model.root.isDisposed() || !isModelMobileEquipment(model)) continue;
      this.seenModels.add(model);

      const visibleCount = model.root.isEnabled() ? countVisibleMeshes(model) : 0;
      let entry = this.entries.get(model);
      if (visibleCount === 0) {
        if (entry) entry.mesh.isVisible = false;
        continue;
      }

      if (!entry) {
        const mesh = MeshBuilder.CreateGround('__MobileBlobShadow', { width: 1, height: 1, subdivisions: 1 }, this.scene);
        mesh.isPickable = false;
        mesh.checkCollisions = false;
        mesh.receiveShadows = false;
        mesh.material = this.material;
        mesh.metadata = { editorShadowCatcher: true, lightingDerived: true };
        entry = { mesh, footprint: computeLocalFootprint(model, visibleCount) };
        this.entries.set(model, entry);
      } else if (entry.footprint.meshCount !== visibleCount) {
        entry.footprint = computeLocalFootprint(model, visibleCount);
      }

      const worldMatrix = model.root.computeWorldMatrix(true);
      Vector3.TransformCoordinatesToRef(entry.footprint.localCenter, worldMatrix, _blobWorldCenter);
      Vector3.TransformNormalToRef(_blobForwardAxis, worldMatrix, _blobForward);
      const yaw = Math.hypot(_blobForward.x, _blobForward.z) > 1e-5 ? Math.atan2(_blobForward.x, _blobForward.z) : 0;

      entry.mesh.isVisible = true;
      entry.mesh.position.set(_blobWorldCenter.x, _blobWorldCenter.y + BLOB_Y_OFFSET_METERS, _blobWorldCenter.z);
      entry.mesh.rotation.set(0, yaw, 0);
      entry.mesh.scaling.set(entry.footprint.width, 1, entry.footprint.depth);
    }

    for (const [model, entry] of this.entries) {
      if (this.seenModels.has(model)) continue;
      entry.mesh.dispose(false, false);
      this.entries.delete(model);
    }
  }

  private clearAll(): void {
    if (this.observer) {
      this.observer.remove();
      this.observer = null;
    }
    for (const entry of this.entries.values()) {
      entry.mesh.dispose(false, false);
    }
    this.entries.clear();
    this.seenModels.clear();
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
