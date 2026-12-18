import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import type { Nullable, Observer } from '@babylonjs/core';
import type { Scene } from '@babylonjs/core/scene.js';
import {
  getPaintingLineCarrierSuppressionVersion,
  isPaintingLineCarrierSourceMeshSuppressed,
} from './effects/painting-line/paintingLineBatchSuppression.ts';

type BabylonTransmissionHelperLike = {
  getOpaqueTarget?: () => RenderTargetTexture | null;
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
};

const TMP_VIEW_PROJ = new Matrix();
const TMP_FRUSTUM_PLANES: [Plane, Plane, Plane, Plane, Plane, Plane] = [
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
  new Plane(0, 0, 0, 0),
];

/**
 * 为 glTF `KHR_materials_transmission` 自动创建的 `opaqueSceneTexture` 提供零画质损失优化：
 * 1. 当全部折射网格均在当前相机视锥外或被隐藏时，暂停离屏折射全场景重绘；进入视野首帧立即恢复逐帧渲染。
 * 2. 同步剔除已被涂装线静态合批或小车薄实例接管隐藏的源网格，避免折射通道重复绘制被抑制的原件。
 */
export class SceneTransmissionRuntime {
  private readonly observer: Nullable<Observer<Scene>>;
  private readonly filteredOpaqueMeshes: AbstractMesh[] = [];
  private lastOpaqueTarget: RenderTargetTexture | null = null;
  private lastSourceCacheLength = -1;
  private lastSourceCacheFirstId = -1;
  private lastSourceCacheLastId = -1;
  private lastSuppressionVersion = -1;
  private paused = false;
  private disposed = false;
  private opaqueTargetRenderedFrames = 0;
  private opaqueTargetSkippedFrames = 0;
  private visibleTransmissiveCount = 0;

  constructor(private readonly scene: Scene) {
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
    };
  }

  syncBeforeRenderTargets(): void {
    if (this.disposed) return;
    const helper = this.getTransmissionHelper();
    const opaqueTarget = helper?.getOpaqueTarget?.() ?? null;
    if (!helper || !opaqueTarget) {
      this.lastOpaqueTarget = null;
      this.paused = false;
      this.visibleTransmissiveCount = 0;
      return;
    }

    this.syncOpaqueRenderList(helper, opaqueTarget);

    const visibleCount = this.countVisibleTransmissiveMeshes(helper._transparentMeshesCache ?? []);
    this.visibleTransmissiveCount = visibleCount;

    if (visibleCount === 0) {
      this.pauseOpaqueTarget(opaqueTarget);
      this.opaqueTargetSkippedFrames += 1;
      return;
    }

    this.resumeOpaqueTarget(opaqueTarget);
    this.opaqueTargetRenderedFrames += 1;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.observer) {
      this.scene.onBeforeRenderTargetsRenderObservable.remove(this.observer);
    }
    const helper = this.getTransmissionHelper();
    const opaqueTarget = helper?.getOpaqueTarget?.() ?? this.lastOpaqueTarget;
    if (opaqueTarget) {
      if (helper?._opaqueMeshesCache) {
        opaqueTarget.renderList = helper._opaqueMeshesCache;
      }
      if (this.paused) {
        opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
      }
    }
    this.filteredOpaqueMeshes.length = 0;
    this.lastOpaqueTarget = null;
    this.paused = false;
  }

  private getTransmissionHelper(): BabylonTransmissionHelperLike | null {
    const candidate = (this.scene as Scene & { _transmissionHelper?: BabylonTransmissionHelperLike })
      ._transmissionHelper;
    return candidate ?? null;
  }

  private syncOpaqueRenderList(
    helper: BabylonTransmissionHelperLike,
    opaqueTarget: RenderTargetTexture,
  ): void {
    const sourceCache = helper._opaqueMeshesCache;
    if (!sourceCache) return;
    const suppressionVersion = getPaintingLineCarrierSuppressionVersion();
    const length = sourceCache.length;
    const firstId = length > 0 ? sourceCache[0].uniqueId : -1;
    const lastId = length > 0 ? sourceCache[length - 1].uniqueId : -1;

    if (
      opaqueTarget === this.lastOpaqueTarget
      && opaqueTarget.renderList === this.filteredOpaqueMeshes
      && suppressionVersion === this.lastSuppressionVersion
      && length === this.lastSourceCacheLength
      && firstId === this.lastSourceCacheFirstId
      && lastId === this.lastSourceCacheLastId
    ) {
      return;
    }

    this.lastOpaqueTarget = opaqueTarget;
    this.lastSuppressionVersion = suppressionVersion;
    this.lastSourceCacheLength = length;
    this.lastSourceCacheFirstId = firstId;
    this.lastSourceCacheLastId = lastId;

    const filtered = this.filteredOpaqueMeshes;
    filtered.length = 0;
    for (let index = 0; index < length; index += 1) {
      const mesh = sourceCache[index];
      if (!mesh || mesh.isDisposed() || isPaintingLineCarrierSourceMeshSuppressed(mesh)) continue;
      filtered.push(mesh);
    }
    opaqueTarget.renderList = filtered;
  }

  private countVisibleTransmissiveMeshes(transparentMeshes: readonly AbstractMesh[]): number {
    if (transparentMeshes.length === 0) return 0;
    const camera = this.scene.activeCamera;
    let frustum: Plane[] | null = null;
    if (camera) {
      camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), TMP_VIEW_PROJ);
      Frustum.GetPlanesToRef(TMP_VIEW_PROJ, TMP_FRUSTUM_PLANES);
      frustum = TMP_FRUSTUM_PLANES;
    }
    let count = 0;
    for (let index = 0; index < transparentMeshes.length; index += 1) {
      const mesh = transparentMeshes[index];
      if (!mesh || mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
        continue;
      }
      if (frustum && !mesh.alwaysSelectAsActiveMesh && !mesh.isInFrustum(frustum)) {
        continue;
      }
      count += 1;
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

  private resumeOpaqueTarget(opaqueTarget: RenderTargetTexture): void {
    if (!this.paused && opaqueTarget.refreshRate === RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME) {
      return;
    }
    opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
    this.paused = false;
  }
}
