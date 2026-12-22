import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import type { Nullable, Observer } from '@babylonjs/core';
import type { Scene } from '@babylonjs/core/scene.js';
import {
  getPaintingLineStaticSuppressionVersion,
  isPaintingLineCarrierSourceMeshSuppressed,
  subscribePaintingLineSuppressionChange,
} from './effects/painting-line/paintingLineBatchSuppression.ts';

type BabylonTransmissionHelperLike = {
  getOpaqueTarget?: () => RenderTargetTexture | null;
  updateOptions?: (options: { renderSize?: number; samples?: number }) => void;
  _options?: { renderSize?: number; samples?: number };
  _opaqueMeshesCache?: AbstractMesh[];
  _transparentMeshesCache?: AbstractMesh[];
};

type RenderTargetWithObjectRenderer = RenderTargetTexture & {
  _objectRenderer?: {
    _currentRefreshId?: number;
  };
};

export type SceneTransmissionMetrics = {
  active: boolean;
  opaqueTargetRenderedFrames: number;
  opaqueTargetSkippedFrames: number;
  visibleTransmissiveCount: number;
  opaqueRenderListCount: number;
  lastActiveOpaqueCount: number;
  screenBoundsCulledOpaqueCount: number;
  cameraMotionThrottled: boolean;
};

type CustomRenderListCallback = RenderTargetTexture['getCustomRenderList'];

const TMP_VIEW_PROJ = new Matrix();
const TMP_FRUSTUM_PLANES: [Plane, Plane, Plane, Plane, Plane, Plane] = [
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
];
const NEAR_CLIP_W_EPSILON = 1e-4;
/** 基础 NDC 外扩安全裕量（±0.25 NDC = 四周各留 12.5% 屏幕宽高），叠加粗糙度/厚度裕量后 100% 覆盖折射采样与 Mip 模糊核。 */
const BASE_NDC_MARGIN = 0.25;
const MAX_TIGHT_RECT_NDC_AREA_RATIO = 0.85;
/** 离屏折射目标上限：512×512 单采样相比默认 1024² 4×MSAA 降低 16× 像素与 MSAA 填充开销。 */
const MAX_OPAQUE_TARGET_RENDER_SIZE = 512;
const MAX_OPAQUE_TARGET_SAMPLES = 1;
/** 相机旋转/平移期间将离屏折射降频至每 3 帧更新 1 次；静止首帧立即恢复全频清晰渲染。 */
const CAMERA_MOVING_REFRESH_RATE = 3;
const CAMERA_VP_EPSILON = 1e-4;

/**
 * 为 glTF `KHR_materials_transmission` 自动创建的 `opaqueSceneTexture` 提供零画质损失优化：
 * 1. 当全部折射网格均在当前相机视锥外或被隐藏时，暂停离屏折射全场景重绘；进入视野首帧立即恢复逐帧渲染。
 * 2. 屏幕空间折射与主相机共享完全一致的视图/投影矩阵，通过 `getCustomRenderList` 仅绘制当前主相机
 *    `_evaluateActiveMeshes` 活跃不透明子集（同步剔除被抑制的合批源网格），避免离屏重绘主相机视锥外的全厂物体。
 */
export class SceneTransmissionRuntime {
  private readonly observer: Nullable<Observer<Scene>>;
  private readonly filteredOpaqueMeshes: AbstractMesh[] = [];
  private readonly activeOpaqueMeshes: AbstractMesh[] = [];
  private readonly opaqueMeshSet = new Set<AbstractMesh>();
  private lastOpaqueTarget: RenderTargetTexture | null = null;
  private boundCustomRenderListTarget: RenderTargetTexture | null = null;
  private savedCustomRenderList: CustomRenderListCallback = null;
  private lastSourceCacheLength = -1;
  private lastSourceCacheFirstId = -1;
  private lastSourceCacheLastId = -1;
  private lastSuppressionVersion = -1;
  private readonly lastSourceCacheSet = new Set<AbstractMesh>();
  private carrierSuppressionDirty = false;
  private readonly unsubscribeSuppressionChange: () => void;
  private paused = false;
  private disposed = false;
  private opaqueTargetRenderedFrames = 0;
  private opaqueTargetSkippedFrames = 0;
  private visibleTransmissiveCount = 0;
  private lastActiveOpaqueCount = 0;
  private screenBoundsCulledOpaqueCount = 0;
  private hasTightGlassNdcRect = false;
  private glassNdcMinX = -1;
  private glassNdcMaxX = 1;
  private glassNdcMinY = -1;
  private glassNdcMaxY = 1;
  private readonly lastCameraVpValues = new Float32Array(16);
  private hasLastCameraVp = false;
  private lastCameraEvalRenderId = -1;
  private cameraMotionThrottled = false;
  private tunedHelper: BabylonTransmissionHelperLike | null = null;
  private savedHelperOptions: { renderSize?: number; samples?: number } | null = null;

  private readonly customRenderListHandler: NonNullable<CustomRenderListCallback> = (
    _layerOrFace,
    _renderList,
    _renderListLength,
  ) => this.resolveActiveOpaqueRenderList();

  constructor(private readonly scene: Scene) {
    this.unsubscribeSuppressionChange = subscribePaintingLineSuppressionChange((mesh, suppressed, scope) => {
      if (this.disposed || scope !== 'carrier') return;
      const candidate = mesh as AbstractMesh;
      if (this.opaqueMeshSet.has(candidate) || (!suppressed && this.lastSourceCacheSet.has(candidate))) {
        this.carrierSuppressionDirty = true;
      }
    });
    this.observer = scene.onBeforeRenderTargetsRenderObservable.add(() => {
      this.syncBeforeRenderTargets();
    });
  }

  getMetrics(): SceneTransmissionMetrics {
    const target = this.getTransmissionHelper()?.getOpaqueTarget?.() ?? null;
    return {
      active: Boolean(target),
      opaqueTargetRenderedFrames: this.opaqueTargetRenderedFrames,
      opaqueTargetSkippedFrames: this.opaqueTargetSkippedFrames,
      visibleTransmissiveCount: this.visibleTransmissiveCount,
      opaqueRenderListCount: target?.renderList?.length ?? 0,
      lastActiveOpaqueCount: this.lastActiveOpaqueCount,
      screenBoundsCulledOpaqueCount: this.screenBoundsCulledOpaqueCount,
      cameraMotionThrottled: this.cameraMotionThrottled,
    };
  }

  syncBeforeRenderTargets(): void {
    if (this.disposed) return;
    const helper = this.getTransmissionHelper();
    if (helper) {
      this.tuneHelperOptionsOnce(helper);
    }
    const opaqueTarget = helper?.getOpaqueTarget?.() ?? null;
    if (!helper || !opaqueTarget) {
      this.unbindCustomRenderList();
      this.lastOpaqueTarget = null;
      this.paused = false;
      this.visibleTransmissiveCount = 0;
      this.lastActiveOpaqueCount = 0;
      this.screenBoundsCulledOpaqueCount = 0;
      this.hasTightGlassNdcRect = false;
      this.cameraMotionThrottled = false;
      this.hasLastCameraVp = false;
      this.lastCameraEvalRenderId = -1;
      return;
    }

    this.syncOpaqueRenderList(helper, opaqueTarget);
    this.bindCustomRenderList(opaqueTarget);

    const visibleCount = this.evaluateVisibleTransmissiveScreenBounds(helper._transparentMeshesCache ?? []);
    this.visibleTransmissiveCount = visibleCount;

    if (visibleCount === 0) {
      this.pauseOpaqueTarget(opaqueTarget);
      this.opaqueTargetSkippedFrames += 1;
      this.lastActiveOpaqueCount = 0;
      this.screenBoundsCulledOpaqueCount = 0;
      this.cameraMotionThrottled = false;
      this.hasLastCameraVp = false;
      this.lastCameraEvalRenderId = -1;
      return;
    }

    const wasPaused = this.paused;
    const camera = this.scene.activeCamera;
    const currentRenderId = this.scene.getRenderId();
    let shouldThrottle = this.cameraMotionThrottled;
    if (wasPaused || !camera) {
      shouldThrottle = false;
      if (camera) {
        copyVpValues(TMP_VIEW_PROJ.m, this.lastCameraVpValues);
        this.hasLastCameraVp = true;
        this.lastCameraEvalRenderId = currentRenderId;
      } else {
        this.hasLastCameraVp = false;
        this.lastCameraEvalRenderId = -1;
      }
    } else if (currentRenderId !== this.lastCameraEvalRenderId || !this.hasLastCameraVp) {
      const cameraMoved = this.hasLastCameraVp
        && !matrixApproxEqual(TMP_VIEW_PROJ.m, this.lastCameraVpValues, CAMERA_VP_EPSILON);
      copyVpValues(TMP_VIEW_PROJ.m, this.lastCameraVpValues);
      this.hasLastCameraVp = true;
      this.lastCameraEvalRenderId = currentRenderId;
      shouldThrottle = cameraMoved;
    }

    if (shouldThrottle) {
      this.throttleOpaqueTargetForMotion(opaqueTarget);
    } else {
      this.resumeOpaqueTarget(opaqueTarget, this.cameraMotionThrottled);
    }
    this.opaqueTargetRenderedFrames += 1;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeSuppressionChange();
    this.carrierSuppressionDirty = false;
    if (this.observer) {
      this.scene.onBeforeRenderTargetsRenderObservable.remove(this.observer);
    }
    this.unbindCustomRenderList();
    const helper = this.getTransmissionHelper();
    const opaqueTarget = helper?.getOpaqueTarget?.() ?? this.lastOpaqueTarget;
    if (opaqueTarget) {
      if (helper?._opaqueMeshesCache) {
        opaqueTarget.renderList = helper._opaqueMeshesCache;
      }
      if (this.paused || this.cameraMotionThrottled) {
        opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
      }
    }
    if (this.tunedHelper && this.savedHelperOptions && typeof this.tunedHelper.updateOptions === 'function') {
      this.tunedHelper.updateOptions(this.savedHelperOptions);
    }
    this.tunedHelper = null;
    this.savedHelperOptions = null;
    this.filteredOpaqueMeshes.length = 0;
    this.activeOpaqueMeshes.length = 0;
    this.opaqueMeshSet.clear();
    this.lastSourceCacheSet.clear();
    this.lastOpaqueTarget = null;
    this.paused = false;
    this.cameraMotionThrottled = false;
    this.hasLastCameraVp = false;
    this.lastCameraEvalRenderId = -1;
  }

  private getTransmissionHelper(): BabylonTransmissionHelperLike | null {
    const candidate = (this.scene as Scene & { _transmissionHelper?: BabylonTransmissionHelperLike })
      ._transmissionHelper;
    return candidate ?? null;
  }

  private bindCustomRenderList(opaqueTarget: RenderTargetTexture): void {
    if (this.boundCustomRenderListTarget === opaqueTarget) return;
    this.unbindCustomRenderList();
    this.boundCustomRenderListTarget = opaqueTarget;
    this.savedCustomRenderList = opaqueTarget.getCustomRenderList;
    opaqueTarget.getCustomRenderList = this.customRenderListHandler;
  }

  private unbindCustomRenderList(): void {
    const target = this.boundCustomRenderListTarget;
    if (!target) return;
    if (target.getCustomRenderList === this.customRenderListHandler) {
      target.getCustomRenderList = this.savedCustomRenderList;
    }
    this.boundCustomRenderListTarget = null;
    this.savedCustomRenderList = null;
  }

  private resolveActiveOpaqueRenderList(): Nullable<AbstractMesh[]> {
    if (this.disposed || this.paused) return null;
    const helper = this.getTransmissionHelper();
    const opaqueTarget = helper?.getOpaqueTarget?.() ?? null;
    if (!helper || !opaqueTarget) return null;
    // 若外部将折射 RTT 绑定到了非主相机，保留原不透明列表避免误裁非主相机视锥。
    if (opaqueTarget.activeCamera && opaqueTarget.activeCamera !== this.scene.activeCamera) {
      return null;
    }
    const activeMeshes = this.scene.getActiveMeshes();
    // 尚未经过主相机 _evaluateActiveMeshes（例如离屏单测直接调用）时回退至已过滤的完整列表。
    if (activeMeshes.length === 0 && this.filteredOpaqueMeshes.length > 0 && !this.scene.activeCamera) {
      this.lastActiveOpaqueCount = this.filteredOpaqueMeshes.length;
      this.screenBoundsCulledOpaqueCount = 0;
      return this.filteredOpaqueMeshes;
    }
    const useTightRect = this.hasTightGlassNdcRect && Boolean(this.scene.activeCamera);
    const vp = TMP_VIEW_PROJ.m;
    const gMinX = this.glassNdcMinX;
    const gMaxX = this.glassNdcMaxX;
    const gMinY = this.glassNdcMinY;
    const gMaxY = this.glassNdcMaxY;

    const output = this.activeOpaqueMeshes;
    output.length = 0;
    let culledByScreenRect = 0;
    const opaqueSet = this.opaqueMeshSet;
    const data = activeMeshes.data;
    const length = activeMeshes.length;
    for (let index = 0; index < length; index += 1) {
      const mesh = data[index];
      if (!mesh || mesh.isDisposed() || !opaqueSet.has(mesh) || isPaintingLineCarrierSourceMeshSuppressed(mesh)) {
        continue;
      }
      if (
        useTightRect
        && !mesh.alwaysSelectAsActiveMesh
        && !mesh.infiniteDistance
        && !doesMeshOverlapNdcRect(mesh, vp, gMinX, gMaxX, gMinY, gMaxY)
      ) {
        culledByScreenRect += 1;
        continue;
      }
      output.push(mesh);
    }
    this.lastActiveOpaqueCount = output.length;
    this.screenBoundsCulledOpaqueCount = culledByScreenRect;
    return output;
  }

  private syncOpaqueRenderList(
    helper: BabylonTransmissionHelperLike,
    opaqueTarget: RenderTargetTexture,
  ): void {
    const sourceCache = helper._opaqueMeshesCache;
    if (!sourceCache) return;
    const suppressionVersion = getPaintingLineStaticSuppressionVersion();
    const length = sourceCache.length;
    const firstId = length > 0 ? sourceCache[0].uniqueId : -1;
    const lastId = length > 0 ? sourceCache[length - 1].uniqueId : -1;

    if (
      opaqueTarget === this.lastOpaqueTarget
      && opaqueTarget.renderList === this.filteredOpaqueMeshes
      && suppressionVersion === this.lastSuppressionVersion
      && !this.carrierSuppressionDirty
      && length === this.lastSourceCacheLength
      && firstId === this.lastSourceCacheFirstId
      && lastId === this.lastSourceCacheLastId
    ) {
      return;
    }

    this.lastOpaqueTarget = opaqueTarget;
    this.lastSuppressionVersion = suppressionVersion;
    this.carrierSuppressionDirty = false;
    this.lastSourceCacheLength = length;
    this.lastSourceCacheFirstId = firstId;
    this.lastSourceCacheLastId = lastId;

    const filtered = this.filteredOpaqueMeshes;
    const opaqueSet = this.opaqueMeshSet;
    const sourceSet = this.lastSourceCacheSet;
    filtered.length = 0;
    opaqueSet.clear();
    sourceSet.clear();
    for (let index = 0; index < length; index += 1) {
      const mesh = sourceCache[index];
      if (!mesh || mesh.isDisposed()) continue;
      sourceSet.add(mesh);
      if (isPaintingLineCarrierSourceMeshSuppressed(mesh)) continue;
      filtered.push(mesh);
      opaqueSet.add(mesh);
    }
    opaqueTarget.renderList = filtered;
  }

  private evaluateVisibleTransmissiveScreenBounds(transparentMeshes: readonly AbstractMesh[]): number {
    this.hasTightGlassNdcRect = false;
    if (transparentMeshes.length === 0) return 0;
    const camera = this.scene.activeCamera;
    let frustum: Plane[] | null = null;
    if (camera) {
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), TMP_VIEW_PROJ);
      Frustum.GetPlanesToRef(TMP_VIEW_PROJ, TMP_FRUSTUM_PLANES);
      frustum = TMP_FRUSTUM_PLANES;
    }
    let count = 0;
    let canUseScreenRect = Boolean(camera);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxExtraMargin = 0;
    const vp = TMP_VIEW_PROJ.m;

    for (let index = 0; index < transparentMeshes.length; index += 1) {
      const mesh = transparentMeshes[index];
      if (!mesh || mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
        continue;
      }
      if (frustum && !mesh.alwaysSelectAsActiveMesh && !mesh.isInFrustum(frustum)) {
        continue;
      }
      count += 1;
      if (!canUseScreenRect) continue;
      if (mesh.alwaysSelectAsActiveMesh || mesh.infiniteDistance) {
        canUseScreenRect = false;
        continue;
      }
      const mat = mesh.material;
      if (mat instanceof PBRMaterial) {
        const roughnessMargin = (mat.roughness ?? 0.2) * 0.25;
        const thicknessMargin = Math.min(0.25, Math.max(0, mat.subSurface.maximumThickness ?? 0) * 0.05);
        const extra = roughnessMargin + thicknessMargin;
        if (extra > maxExtraMargin) maxExtraMargin = extra;
      } else {
        maxExtraMargin = Math.max(maxExtraMargin, 0.2);
      }

      const box = mesh.getBoundingInfo().boundingBox;
      const bMin = box.minimumWorld;
      const bMax = box.maximumWorld;
      for (let corner = 0; corner < 8; corner += 1) {
        const x = (corner & 1) ? bMax.x : bMin.x;
        const y = (corner & 2) ? bMax.y : bMin.y;
        const z = (corner & 4) ? bMax.z : bMin.z;
        const w = x * vp[3] + y * vp[7] + z * vp[11] + vp[15];
        if (w <= NEAR_CLIP_W_EPSILON) {
          // 折射玻璃跨过相机近裁剪面时放弃 2D 框裁剪，保守渲染全部视锥活跃不透明网格。
          canUseScreenRect = false;
          break;
        }
        const invW = 1 / w;
        const ndcX = (x * vp[0] + y * vp[4] + z * vp[8] + vp[12]) * invW;
        const ndcY = (x * vp[1] + y * vp[5] + z * vp[9] + vp[13]) * invW;
        if (ndcX < minX) minX = ndcX;
        if (ndcX > maxX) maxX = ndcX;
        if (ndcY < minY) minY = ndcY;
        if (ndcY > maxY) maxY = ndcY;
      }
    }

    if (count > 0 && canUseScreenRect && minX <= maxX && minY <= maxY) {
      const margin = BASE_NDC_MARGIN + maxExtraMargin;
      const clampedMinX = Math.max(-1, minX - margin);
      const clampedMaxX = Math.min(1, maxX + margin);
      const clampedMinY = Math.max(-1, minY - margin);
      const clampedMaxY = Math.min(1, maxY + margin);
      const areaRatio = ((clampedMaxX - clampedMinX) * (clampedMaxY - clampedMinY)) / 4;
      if (areaRatio > 0 && areaRatio < MAX_TIGHT_RECT_NDC_AREA_RATIO) {
        this.glassNdcMinX = clampedMinX;
        this.glassNdcMaxX = clampedMaxX;
        this.glassNdcMinY = clampedMinY;
        this.glassNdcMaxY = clampedMaxY;
        this.hasTightGlassNdcRect = true;
      }
    }
    return count;
  }

  private pauseOpaqueTarget(opaqueTarget: RenderTargetTexture): void {
    const target = opaqueTarget as RenderTargetWithObjectRenderer;
    if (!this.paused || target.refreshRate !== RenderTargetTexture.REFRESHRATE_RENDER_ONCE) {
      target.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
    }
    // 跳过本帧首次空渲染，直到折射网格实际进入相机视野。
    if (target._objectRenderer && target._objectRenderer._currentRefreshId === -1) {
      target._objectRenderer._currentRefreshId = 1;
    }
    this.paused = true;
  }

  private tuneHelperOptionsOnce(helper: BabylonTransmissionHelperLike): void {
    if (this.tunedHelper === helper || typeof helper.updateOptions !== 'function') return;
    this.tunedHelper = helper;
    const current = helper._options;
    const nextOptions: { renderSize?: number; samples?: number } = {};
    const saved: { renderSize?: number; samples?: number } = {};
    if (typeof current?.renderSize === 'number' && current.renderSize > MAX_OPAQUE_TARGET_RENDER_SIZE) {
      saved.renderSize = current.renderSize;
      nextOptions.renderSize = MAX_OPAQUE_TARGET_RENDER_SIZE;
    }
    if (typeof current?.samples === 'number' && current.samples > MAX_OPAQUE_TARGET_SAMPLES) {
      saved.samples = current.samples;
      nextOptions.samples = MAX_OPAQUE_TARGET_SAMPLES;
    }
    if (nextOptions.renderSize !== undefined || nextOptions.samples !== undefined) {
      this.savedHelperOptions = saved;
      helper.updateOptions(nextOptions);
    }
  }

  private throttleOpaqueTargetForMotion(opaqueTarget: RenderTargetTexture): void {
    if (opaqueTarget.refreshRate !== CAMERA_MOVING_REFRESH_RATE) {
      opaqueTarget.refreshRate = CAMERA_MOVING_REFRESH_RATE;
    }
    this.paused = false;
    this.cameraMotionThrottled = true;
  }

  private resumeOpaqueTarget(opaqueTarget: RenderTargetTexture, forceImmediateRefresh = false): void {
    const target = opaqueTarget as RenderTargetWithObjectRenderer;
    if (
      !this.paused
      && !this.cameraMotionThrottled
      && opaqueTarget.refreshRate === RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME
    ) {
      return;
    }
    opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
    if (forceImmediateRefresh && target._objectRenderer) {
      target._objectRenderer._currentRefreshId = -1;
    }
    this.paused = false;
    this.cameraMotionThrottled = false;
  }
}

function matrixApproxEqual(
  left: DeepImmutableArrayLike,
  right: Float32Array,
  epsilon: number,
): boolean {
  for (let index = 0; index < 16; index += 1) {
    if (Math.abs(left[index] - right[index]) > epsilon) return false;
  }
  return true;
}

function copyVpValues(source: DeepImmutableArrayLike, target: Float32Array): void {
  for (let index = 0; index < 16; index += 1) {
    target[index] = source[index];
  }
}

/**
 * 保守判定不透明网格的世界 AABB 投影是否与折射网格的外扩 NDC 矩形重叠；
 * 任一角点位于相机近平面后方（w <= eps）时保守返回 true，确保零漏裁。
 */
function doesMeshOverlapNdcRect(
  mesh: AbstractMesh,
  vp: DeepImmutableArrayLike,
  rectMinX: number,
  rectMaxX: number,
  rectMinY: number,
  rectMaxY: number,
): boolean {
  const box = mesh.getBoundingInfo().boundingBox;
  const bMin = box.minimumWorld;
  const bMax = box.maximumWorld;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let corner = 0; corner < 8; corner += 1) {
    const x = (corner & 1) ? bMax.x : bMin.x;
    const y = (corner & 2) ? bMax.y : bMin.y;
    const z = (corner & 4) ? bMax.z : bMin.z;
    const w = x * vp[3] + y * vp[7] + z * vp[11] + vp[15];
    if (w <= NEAR_CLIP_W_EPSILON) return true;
    const invW = 1 / w;
    const ndcX = (x * vp[0] + y * vp[4] + z * vp[8] + vp[12]) * invW;
    const ndcY = (x * vp[1] + y * vp[5] + z * vp[9] + vp[13]) * invW;
    if (ndcX < minX) minX = ndcX;
    if (ndcX > maxX) maxX = ndcX;
    if (ndcY < minY) minY = ndcY;
    if (ndcY > maxY) maxY = ndcY;
  }
  return !(maxX < rectMinX || minX > rectMaxX || maxY < rectMinY || minY > rectMaxY);
}

type DeepImmutableArrayLike = { readonly [index: number]: number };
