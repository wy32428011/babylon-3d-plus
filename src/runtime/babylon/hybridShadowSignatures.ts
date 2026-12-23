import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight.js';
import { PointLight } from '@babylonjs/core/Lights/pointLight.js';
import { SpotLight } from '@babylonjs/core/Lights/spotLight.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type {
  AbstractEngine,
  AbstractMesh,
  Camera,
  Geometry,
  Material,
  Matrix,
  Plane,
  RenderTargetTexture,
  Scene,
  ShadowGenerator,
  SubMesh,
  Texture,
} from '@babylonjs/core';

type Scalar = number | boolean | null | undefined;

// Array.join 将 null/undefined 都写成空字段，NaN 和 -0 也须保留旧签名的比较语义。
const sameScalar = (left: Scalar, right: Scalar): boolean => left === right
  || (left == null && right == null) || (typeof left === 'number' && typeof right === 'number' && Number.isNaN(left) && Number.isNaN(right));

const sameStringOrNull = (left: string | null | undefined, right: string | null | undefined): boolean =>
  left === right || (left == null && right == null);

/** 识别由 LocatorFetchRuntime 管理且带单调版本戳的静态货箱 ThinInstance 批次。 */
export function isVersionedStaticFetchBatch(mesh: AbstractMesh): boolean {
  const metadata = mesh.metadata as { locatorFetchBatch?: unknown; locatorFetchBatchVersion?: unknown } | null | undefined;
  return metadata?.locatorFetchBatch === true
    && typeof metadata.locatorFetchBatchVersion === 'number'
    && Number.isFinite(metadata.locatorFetchBatchVersion);
}

/** 读取静态货箱批次版本戳；普通网格恒返回 0。 */
export function readStaticFetchBatchVersion(mesh: AbstractMesh): number {
  const metadata = mesh.metadata as { locatorFetchBatchVersion?: unknown } | null | undefined;
  return typeof metadata?.locatorFetchBatchVersion === 'number' && Number.isFinite(metadata.locatorFetchBatchVersion)
    ? metadata.locatorFetchBatchVersion
    : 0;
}

/** 矩阵快照保留 JS number 精度，兼容 Babylon 的 64 位矩阵配置。 */
export class HybridShadowMatrixSnapshot {
  private readonly values = new Float64Array(16);
  private matrix: Matrix | null = null;
  private updateFlag = -1;

  update(matrix: Matrix | null | undefined): boolean {
    if (!matrix) {
      const changed = this.matrix !== null;
      this.matrix = null;
      return changed;
    }
    const values = matrix.asArray(), previous = this.values;
    // updateFlag 不变时展开常见稳定路径；仍逐项核对，以兼容直接修改 matrix.m 的调用者。
    const stable = this.matrix === matrix && this.updateFlag === matrix.updateFlag;
    let changed = this.matrix === null;
    if (!changed && stable) {
      changed = !(sameScalar(values[0], previous[0]) && sameScalar(values[1], previous[1])
        && sameScalar(values[2], previous[2]) && sameScalar(values[3], previous[3])
        && sameScalar(values[4], previous[4]) && sameScalar(values[5], previous[5])
        && sameScalar(values[6], previous[6]) && sameScalar(values[7], previous[7])
        && sameScalar(values[8], previous[8]) && sameScalar(values[9], previous[9])
        && sameScalar(values[10], previous[10]) && sameScalar(values[11], previous[11])
        && sameScalar(values[12], previous[12]) && sameScalar(values[13], previous[13])
        && sameScalar(values[14], previous[14]) && sameScalar(values[15], previous[15]));
    } else if (!changed) {
      for (let index = 0; index < 16; index++) if (!sameScalar(values[index], previous[index])) { changed = true; break; }
    }
    if (changed) for (let index = 0; index < 16; index++) previous[index] = values[index];
    this.matrix = matrix;
    this.updateFlag = matrix.updateFlag;
    return changed;
  }
}

class SubMeshSnapshot {
  private valid = false;
  private materialIndex = 0;
  private verticesStart = 0;
  private verticesCount = 0;
  private indexStart = 0;
  private indexCount = 0;
  private materialId?: number;
  private alpha?: number;
  private backFaceCulling?: boolean;
  private cullBackFaces?: boolean;
  private transparencyMode?: number | null;
  private fillMode?: number;
  private sideOrientation?: number | null;
  private alphaTest = false;
  private alphaBlend = false;
  private alphaCutOff?: number;
  private textureId?: number;
  private textureReady?: boolean;
  private coordinatesIndex?: number;
  private dynamicFrame = 0;
  private readonly textureMatrix = new HybridShadowMatrixSnapshot();

  update(subMesh: SubMesh, frame: number): boolean {
    const material = subMesh.getMaterial(), renderingMesh = subMesh.getMesh();
    const alphaTest = material?.needAlphaTestingForMesh(renderingMesh) ?? false;
    const alphaBlend = material?.needAlphaBlendingForMesh(renderingMesh) ?? false;
    const texture = alphaTest || alphaBlend ? material?.getAlphaTestTexture() : null;
    const alphaCutOff = (material as Material & { alphaCutOff?: number } | null)?.alphaCutOff;
    const textureReady = texture?.isReady();
    const matrixChanged = this.textureMatrix.update(texture?.getTextureMatrix());
    const dynamicFrame = texture?.getClassName() === 'DynamicTexture' ? frame : 0;
    const changed = !this.valid || this.materialIndex !== subMesh.materialIndex || this.verticesStart !== subMesh.verticesStart
      || this.verticesCount !== subMesh.verticesCount || this.indexStart !== subMesh.indexStart || this.indexCount !== subMesh.indexCount
      || this.materialId !== material?.uniqueId || !sameScalar(this.alpha, material?.alpha)
      || this.backFaceCulling !== material?.backFaceCulling || this.cullBackFaces !== material?.cullBackFaces
      || !sameScalar(this.transparencyMode, material?.transparencyMode) || !sameScalar(this.fillMode, material?.fillMode)
      || !sameScalar(this.sideOrientation, material?.sideOrientation) || this.alphaTest !== alphaTest || this.alphaBlend !== alphaBlend
      || !sameScalar(this.alphaCutOff, alphaCutOff) || this.textureId !== texture?.uniqueId || this.textureReady !== textureReady
      || !sameScalar(this.coordinatesIndex, texture?.coordinatesIndex) || this.dynamicFrame !== dynamicFrame || matrixChanged;
    if (changed) {
      this.valid = true;
      this.materialIndex = subMesh.materialIndex; this.verticesStart = subMesh.verticesStart; this.verticesCount = subMesh.verticesCount;
      this.indexStart = subMesh.indexStart; this.indexCount = subMesh.indexCount;
      this.materialId = material?.uniqueId; this.alpha = material?.alpha; this.backFaceCulling = material?.backFaceCulling;
      this.cullBackFaces = material?.cullBackFaces; this.transparencyMode = material?.transparencyMode;
      this.fillMode = material?.fillMode; this.sideOrientation = material?.sideOrientation;
      this.alphaTest = alphaTest; this.alphaBlend = alphaBlend; this.alphaCutOff = alphaCutOff;
      this.textureId = texture?.uniqueId; this.textureReady = textureReady; this.coordinatesIndex = texture?.coordinatesIndex;
      this.dynamicFrame = dynamicFrame;
    }
    return changed;
  }
}

/** 静态投射物每帧只读标量和矩阵；稳定帧不再拼接或分配签名数组/字符串。 */
export class HybridShadowNumericSignature {
  private valid = false;
  private disposed = false;
  private enabled = false;
  private visible = false;
  private visibility = 0;
  private renderingGroupId = 0;
  private geometryId?: number;
  private geometryVersion = 0;
  private fetchBatchVersion = 0;
  private vertices?: number;
  private indices?: number;
  private materialId?: number;
  private readonly world = new HybridShadowMatrixSnapshot();
  private readonly subMeshes: SubMeshSnapshot[] = [];

  update(mesh: AbstractMesh, source: Mesh | null, geometry: Geometry | null | undefined, version: number, world: Matrix): boolean {
    const disposed = mesh.isDisposed(), enabled = mesh.isEnabled();
    const vertices = source?.getTotalVertices(), indices = source?.getTotalIndices(), materialId = mesh.material?.uniqueId;
    const fetchBatchVersion = isVersionedStaticFetchBatch(mesh) ? readStaticFetchBatchVersion(mesh) : 0;
    let changed = !this.valid || this.disposed !== disposed || this.enabled !== enabled || this.visible !== mesh.isVisible
      || !sameScalar(this.visibility, mesh.visibility) || this.renderingGroupId !== mesh.renderingGroupId
      || this.geometryId !== geometry?.uniqueId || this.geometryVersion !== version
      || this.fetchBatchVersion !== fetchBatchVersion
      || this.vertices !== vertices || this.indices !== indices || this.materialId !== materialId;
    if (changed) {
      this.valid = true; this.disposed = disposed; this.enabled = enabled; this.visible = mesh.isVisible;
      this.visibility = mesh.visibility; this.renderingGroupId = mesh.renderingGroupId;
      this.geometryId = geometry?.uniqueId; this.geometryVersion = version; this.fetchBatchVersion = fetchBatchVersion;
      this.vertices = vertices; this.indices = indices; this.materialId = materialId;
    }
    // 已判定失效时仍同步快照，避免下一稳定帧再次失效。
    if (this.world.update(world)) changed = true;
    const subMeshes = mesh.subMeshes, count = subMeshes?.length ?? 0, frame = mesh.getScene().getFrameId();
    if (this.subMeshes.length !== count) { this.subMeshes.length = count; changed = true; }
    for (let index = 0; index < count; index++) {
      const snapshot = this.subMeshes[index] ??= new SubMeshSnapshot();
      if (snapshot.update(subMeshes![index], frame)) changed = true;
    }
    return changed;
  }
}

/** @internal 旧实现用于逐帧等价性核对与性能 A/B；保持原字段和 join 顺序。 */
export function legacyHybridShadowSignature(mesh: AbstractMesh, source: Mesh | null,
  geometry: Geometry | null | undefined, version: number, world: Matrix): string {
  const materialSignatures = (mesh.subMeshes ?? []).map(subMesh => {
    const material = subMesh.getMaterial(), renderingMesh = subMesh.getMesh();
    const alphaTest = material?.needAlphaTestingForMesh(renderingMesh) ?? false;
    const alphaBlend = material?.needAlphaBlendingForMesh(renderingMesh) ?? false;
    const texture = alphaTest || alphaBlend ? material?.getAlphaTestTexture() : null;
    return [subMesh.materialIndex, subMesh.verticesStart, subMesh.verticesCount, subMesh.indexStart, subMesh.indexCount,
      material?.uniqueId, material?.alpha, material?.backFaceCulling, material?.cullBackFaces,
      material?.transparencyMode, material?.fillMode, material?.sideOrientation,
      alphaTest, alphaBlend, (material as Material & { alphaCutOff?: number } | null)?.alphaCutOff,
      texture?.uniqueId, texture?.isReady(), texture?.coordinatesIndex, ...(texture?.getTextureMatrix().asArray() ?? []),
      texture?.getClassName() === 'DynamicTexture' ? mesh.getScene().getFrameId() : 0].join(',');
  });
  const fetchBatchVersion = isVersionedStaticFetchBatch(mesh) ? readStaticFetchBatchVersion(mesh) : 0;
  return [mesh.isDisposed(), mesh.isEnabled(), mesh.isVisible, mesh.visibility, mesh.renderingGroupId, ...world.asArray(),
    geometry?.uniqueId, version, fetchBatchVersion, source?.getTotalVertices(), source?.getTotalIndices(), mesh.material?.uniqueId, ...materialSignatures].join(',');
}

type ClipPlaneHolder = {
  clipPlane?: Plane | null;
  clipPlane2?: Plane | null;
  clipPlane3?: Plane | null;
  clipPlane4?: Plane | null;
  clipPlane5?: Plane | null;
  clipPlane6?: Plane | null;
};

const CLIP_PLANE_KEYS = ['clipPlane', 'clipPlane2', 'clipPlane3', 'clipPlane4', 'clipPlane5', 'clipPlane6'] as const;

function syncVal(slots: Scalar[], index: number, value: Scalar, write: boolean): boolean {
  if (write) {
    slots[index] = value;
    return true;
  }
  return sameScalar(slots[index], value);
}

function syncMatrix(buf: Float64Array, offset: number, values: ArrayLike<number>, write: boolean): boolean {
  if (write) {
    for (let i = 0; i < 16; i += 1) buf[offset + i] = values[i];
    return true;
  }
  for (let i = 0; i < 16; i += 1) {
    if (!sameScalar(buf[offset + i], values[i])) return false;
  }
  return true;
}

function syncClipPlanes(buf: Float64Array, holder: ClipPlaneHolder | null | undefined, write: boolean): boolean {
  for (let i = 0; i < 6; i += 1) {
    const plane = holder ? holder[CLIP_PLANE_KEYS[i]] : null;
    const base = i * 5;
    if (write) {
      if (!plane) {
        buf[base] = 0;
        buf[base + 1] = 0;
        buf[base + 2] = 0;
        buf[base + 3] = 0;
        buf[base + 4] = 0;
      } else {
        buf[base] = 1;
        buf[base + 1] = plane.normal.x;
        buf[base + 2] = plane.normal.y;
        buf[base + 3] = plane.normal.z;
        buf[base + 4] = plane.d;
      }
    } else if (!plane) {
      if (buf[base] !== 0) return false;
    } else if (
      buf[base] !== 1
      || !sameScalar(buf[base + 1], plane.normal.x)
      || !sameScalar(buf[base + 2], plane.normal.y)
      || !sameScalar(buf[base + 3], plane.normal.z)
      || !sameScalar(buf[base + 4], plane.d)
    ) {
      return false;
    }
  }
  return true;
}

class ShadowCameraSnapshot {
  private present = false;
  private readonly scalars: Scalar[] = [undefined, undefined, undefined, undefined];
  private readonly matrices = new Float64Array(32);

  sync(camera: Camera | null | undefined, write: boolean): boolean {
    if (!camera) {
      if (write) {
        this.present = false;
        return true;
      }
      return !this.present;
    }
    if (!write && !this.present) return false;
    if (write) this.present = true;
    const s = this.scalars;
    return syncVal(s, 0, camera.uniqueId, write)
      && syncVal(s, 1, camera.minZ, write)
      && syncVal(s, 2, camera.maxZ, write)
      && syncVal(s, 3, camera.layerMask, write)
      && syncMatrix(this.matrices, 0, camera.getViewMatrix().asArray(), write)
      && syncMatrix(this.matrices, 16, camera.getProjectionMatrix().asArray(), write);
  }
}

class ShadowRenderSubMeshSnapshot {
  private textureUrl: string | null | undefined = undefined;
  private readonly scalars: Scalar[] = new Array<Scalar>(12);
  private readonly clips = new Float64Array(30);

  sync(subMesh: SubMesh, write: boolean): boolean {
    const material = subMesh.getMaterial();
    const texture = material?.getAlphaTestTexture() ?? null;
    const textureUrl = (texture as Texture | null)?.url;
    if (write) {
      this.textureUrl = textureUrl;
    } else if (!sameStringOrNull(this.textureUrl, textureUrl)) {
      return false;
    }
    const s = this.scalars;
    return syncVal(s, 0, material?.uniqueId, write)
      && syncVal(s, 1, material?.disableDepthWrite, write)
      && syncVal(s, 2, material?.disableColorWrite, write)
      && syncVal(s, 3, material?.needDepthPrePass, write)
      && syncVal(s, 4, material?.useLogarithmicDepth, write)
      && syncVal(s, 5, texture?.getInternalTexture()?.uniqueId, write)
      && syncVal(s, 6, texture?.hasAlpha, write)
      && syncVal(s, 7, texture?.getAlphaFromRGB, write)
      && syncVal(s, 8, texture?.level, write)
      && syncVal(s, 9, texture?.wrapU, write)
      && syncVal(s, 10, texture?.wrapV, write)
      && syncVal(s, 11, texture?.samplingMode, write)
      && syncClipPlanes(this.clips, material, write);
  }
}

class ShadowRenderMeshSnapshot {
  private readonly scalars: Scalar[] = new Array<Scalar>(8);
  private readonly subMeshes: ShadowRenderSubMeshSnapshot[] = [];

  sync(mesh: AbstractMesh, write: boolean): boolean {
    const source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh instanceof Mesh ? mesh : null;
    const fetchVer = isVersionedStaticFetchBatch(mesh) ? readStaticFetchBatchVersion(mesh) : 0;
    const subMeshes = mesh.subMeshes;
    const subCount = subMeshes?.length ?? 0;
    const s = this.scalars;
    if (!(
      syncVal(s, 0, mesh.uniqueId, write)
      && syncVal(s, 1, mesh.isBlocked, write)
      && syncVal(s, 2, mesh.layerMask, write)
      && syncVal(s, 3, fetchVer, write)
      && syncVal(s, 4, source?.overrideMaterialSideOrientation, write)
      && syncVal(s, 5, source?.useVertexColors, write)
      && syncVal(s, 6, source?.hasVertexAlpha, write)
      && syncVal(s, 7, subCount, write)
    )) {
      return false;
    }
    for (let i = 0; i < subCount; i += 1) {
      let entry = this.subMeshes[i];
      if (!entry) {
        if (!write) return false;
        entry = new ShadowRenderSubMeshSnapshot();
        this.subMeshes[i] = entry;
      }
      if (!entry.sync(subMeshes![i], write)) return false;
    }
    return true;
  }

  clear(): void {
    this.scalars[7] = 0;
    this.subMeshes.length = 0;
  }
}

export type HybridShadowMapSnapshotInput = {
  readonly cacheRevision: number;
  readonly stateRevision: number;
  readonly generator: ShadowGenerator;
  readonly map: RenderTargetTexture;
  readonly scene: Scene;
  readonly engine: AbstractEngine;
};

/**
 * 阴影图整图级零分配数值/结构快照：
 * 精确替代原先每帧遍历 map.renderList 拼接长字符串的签名比对，
 * 稳态帧零数组、零 Set、零字符串分配，且完整覆盖灯光/相机/矩阵/材质/贴图/clipPlane/renderList 任意变动。
 */
export class HybridShadowMapStateSnapshot {
  private valid = false;
  private cameraCount = 0;
  private renderListCount = 0;
  private readonly scalars: Scalar[] = new Array<Scalar>(50);
  private readonly matrices = new Float64Array(32);
  private readonly sceneClips = new Float64Array(30);
  private readonly cameras = [new ShadowCameraSnapshot(), new ShadowCameraSnapshot(), new ShadowCameraSnapshot()];
  private readonly scratchCameras: Array<Camera | null | undefined> = [null, null, null];
  private readonly renderMeshes: ShadowRenderMeshSnapshot[] = [];

  isValid(): boolean {
    return this.valid;
  }

  invalidate(): void {
    this.valid = false;
  }

  dispose(): void {
    this.valid = false;
    this.renderListCount = 0;
    for (let i = 0; i < this.renderMeshes.length; i += 1) this.renderMeshes[i].clear();
    this.renderMeshes.length = 0;
    this.scratchCameras[0] = null;
    this.scratchCameras[1] = null;
    this.scratchCameras[2] = null;
  }

  /** 只读零分配比对当前阴影图状态与已缓存快照是否完全一致。 */
  matches(input: HybridShadowMapSnapshotInput): 'match' | 'changed' | 'non-finite' {
    return this.syncState(input, false);
  }

  /** 原地捕获当前阴影图完整状态；若投影矩阵含非有限值则返回 false 并置为无效。 */
  capture(input: HybridShadowMapSnapshotInput): boolean {
    return this.syncState(input, true) === 'match';
  }

  private syncState(input: HybridShadowMapSnapshotInput, write: boolean): 'match' | 'changed' | 'non-finite' {
    const { cacheRevision, stateRevision, generator, map, scene, engine } = input;
    const light = generator.getLight();
    light.parent?.computeWorldMatrix(true);
    const world = light.computeWorldMatrix(true);
    const matrix = generator.getTransformMatrix().asArray();
    for (let i = 0; i < 16; i += 1) {
      if (!Number.isFinite(matrix[i])) {
        if (write) this.valid = false;
        return 'non-finite';
      }
    }
    if (!write && !this.valid) return 'changed';

    const size = map.getSize();
    const rendered = generator.getShadowMapForRendering();
    const pos = light.position;
    const dir = (light as { direction?: { x: number; y: number; z: number } | null }).direction ?? null;
    const floatingOffset = scene.floatingOriginOffset;
    const lightKind = light instanceof DirectionalLight ? 1 : light instanceof PointLight ? 2 : light instanceof SpotLight ? 3 : 0;
    const s = this.scalars;

    if (!(
      syncVal(s, 0, cacheRevision, write)
      && syncVal(s, 1, stateRevision, write)
      && syncVal(s, 2, map.uniqueId, write)
      && syncVal(s, 3, map.getInternalTexture()?.uniqueId, write)
      && syncVal(s, 4, rendered?.uniqueId, write)
      && syncVal(s, 5, rendered?.getInternalTexture()?.uniqueId, write)
      && syncVal(s, 6, size.width, write)
      && syncVal(s, 7, size.height, write)
      && syncVal(s, 8, map.samples, write)
      && syncMatrix(this.matrices, 0, matrix, write)
      && syncVal(s, 9, light.uniqueId, write)
      && syncMatrix(this.matrices, 16, world.asArray(), write)
      && syncVal(s, 10, pos.x, write)
      && syncVal(s, 11, pos.y, write)
      && syncVal(s, 12, pos.z, write)
      && syncVal(s, 13, Boolean(dir), write)
      && (!dir || (
        syncVal(s, 14, dir.x, write)
        && syncVal(s, 15, dir.y, write)
        && syncVal(s, 16, dir.z, write)
      ))
      && syncVal(s, 17, light.range, write)
      && syncVal(s, 18, light.shadowMinZ, write)
      && syncVal(s, 19, light.shadowMaxZ, write)
      && syncVal(s, 20, light.getDepthMinZ(scene.activeCamera), write)
      && syncVal(s, 21, light.getDepthMaxZ(scene.activeCamera), write)
      && syncVal(s, 22, lightKind, write)
      && (lightKind === 1
        ? (
          syncVal(s, 23, (light as DirectionalLight).shadowFrustumSize, write)
          && syncVal(s, 24, (light as DirectionalLight).shadowOrthoScale, write)
          && syncVal(s, 25, (light as DirectionalLight).autoUpdateExtends, write)
          && syncVal(s, 26, (light as DirectionalLight).autoCalcShadowZBounds, write)
          && syncVal(s, 27, (light as DirectionalLight).orthoLeft, write)
          && syncVal(s, 28, (light as DirectionalLight).orthoRight, write)
          && syncVal(s, 29, (light as DirectionalLight).orthoTop, write)
          && syncVal(s, 30, (light as DirectionalLight).orthoBottom, write)
        )
        : lightKind === 2
          ? syncVal(s, 23, (light as PointLight).shadowAngle, write)
          : lightKind === 3
            ? (
              syncVal(s, 23, (light as SpotLight).angle, write)
              && syncVal(s, 24, (light as SpotLight).shadowAngleScale, write)
            )
            : true)
      && syncVal(s, 31, generator.bias, write)
      && syncVal(s, 32, generator.normalBias, write)
      && syncVal(s, 33, generator.filter, write)
      && syncVal(s, 34, generator.filteringQuality, write)
      && syncVal(s, 35, generator.transparencyShadow, write)
      && syncVal(s, 36, generator.forceBackFacesOnly, write)
      && syncVal(s, 37, generator.depthScale, write)
      && syncVal(s, 38, generator.enableSoftTransparentShadow, write)
      && syncVal(s, 39, generator.useKernelBlur, write)
      && syncVal(s, 40, generator.blurScale, write)
      && syncVal(s, 41, generator.blurKernel, write)
      && syncVal(s, 42, generator.blurBoxOffset, write)
      && syncVal(s, 43, generator.contactHardeningLightSizeUVRatio, write)
      && syncVal(s, 44, engine.useReverseDepthBuffer, write)
      && syncVal(s, 45, engine.isNDCHalfZRange, write)
      && syncVal(s, 46, scene.useRightHandedSystem, write)
      && syncVal(s, 47, floatingOffset.x, write)
      && syncVal(s, 48, floatingOffset.y, write)
      && syncVal(s, 49, floatingOffset.z, write)
      && syncClipPlanes(this.sceneClips, scene, write)
    )) {
      return 'changed';
    }

    const c0 = scene.activeCamera;
    const c1 = (generator as unknown as { camera?: Camera | null }).camera;
    const c2 = map.activeCamera;
    let camCount = 0;
    this.scratchCameras[camCount++] = c0;
    if (c1 !== c0) this.scratchCameras[camCount++] = c1;
    if (c2 !== c0 && c2 !== c1) this.scratchCameras[camCount++] = c2;
    if (write) {
      this.cameraCount = camCount;
      for (let i = 0; i < 3; i += 1) this.cameras[i].sync(i < camCount ? this.scratchCameras[i] : null, true);
    } else {
      if (camCount !== this.cameraCount) return 'changed';
      for (let i = 0; i < camCount; i += 1) {
        if (!this.cameras[i].sync(this.scratchCameras[i], false)) return 'changed';
      }
    }

    const renderList = map.renderList;
    const renderCount = renderList?.length ?? 0;
    if (write) {
      this.renderListCount = renderCount;
      for (let i = 0; i < renderCount; i += 1) {
        let entry = this.renderMeshes[i];
        if (!entry) {
          entry = new ShadowRenderMeshSnapshot();
          this.renderMeshes[i] = entry;
        }
        entry.sync(renderList![i], true);
      }
      if (this.renderMeshes.length > renderCount * 2 + 64) {
        for (let i = renderCount; i < this.renderMeshes.length; i += 1) this.renderMeshes[i].clear();
        this.renderMeshes.length = renderCount;
      }
      this.valid = true;
      return 'match';
    }
    if (this.renderListCount !== renderCount) return 'changed';
    for (let i = 0; i < renderCount; i += 1) {
      if (!this.renderMeshes[i].sync(renderList![i], false)) return 'changed';
    }
    return 'match';
  }
}
