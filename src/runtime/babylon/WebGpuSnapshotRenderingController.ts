import { Constants } from '@babylonjs/core/Engines/constants.js';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';
import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { Light } from '@babylonjs/core/Lights/light.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { WebGpuSnapshotRenderingMode } from './viewportBackend.ts';

type SnapshotCapableEngine = AbstractEngine & {
  isWebGPU?: boolean;
  snapshotRendering?: boolean;
  snapshotRenderingMode?: number;
  snapshotRenderingReset?: () => void;
};

export type WebGpuSnapshotRenderingMetrics = {
  readonly mode: WebGpuSnapshotRenderingMode;
  readonly active: boolean;
  readonly supported: boolean;
  readonly resetCount: number;
  readonly lastResetReason: string | null;
};

/**
 * WebGPU Snapshot Rendering 控制器（默认 off，不写入场景文件）。
 * 在场景结构变动时通过防抖合并为每帧至多一次 snapshotRenderingReset()，
 * 避免连续增删多个网格触发多次 Render Bundle 重录；WebGL 引擎下静默降级返回 false。
 */
export class WebGpuSnapshotRenderingController {
  private mode: WebGpuSnapshotRenderingMode = 'off';
  private active = false;
  private pendingReset = false;
  private resetCount = 0;
  private lastResetReason: string | null = null;
  private disposed = false;

  private meshAddedObserver: Observer<AbstractMesh> | null = null;
  private meshRemovedObserver: Observer<AbstractMesh> | null = null;
  private materialAddedObserver: Observer<Material> | null = null;
  private materialRemovedObserver: Observer<Material> | null = null;
  private lightAddedObserver: Observer<Light> | null = null;
  private lightRemovedObserver: Observer<Light> | null = null;
  private cameraChangedObserver: Observer<Scene> | null = null;
  private beforeRenderObserver: Observer<Scene> | null = null;

  constructor(private readonly scene: Scene) {}

  private getEngine(): SnapshotCapableEngine {
    return this.scene.getEngine() as SnapshotCapableEngine;
  }

  /** 判断当前引擎是否支持 WebGPU Snapshot Rendering。 */
  isSupported(): boolean {
    const engine = this.getEngine();
    return Boolean(engine?.isWebGPU) && typeof engine.snapshotRenderingReset === 'function';
  }

  /** 切换快照渲染模式；非 WebGPU 引擎下启用请求安全返回 false 且不修改引擎状态。 */
  setMode(mode: WebGpuSnapshotRenderingMode): boolean {
    if (this.disposed) return false;
    this.mode = mode;

    if (mode === 'off') {
      this.detachObservers();
      this.pendingReset = false;
      this.active = false;
      if (this.isSupported()) {
        this.getEngine().snapshotRendering = false;
      }
      return true;
    }

    if (!this.isSupported()) {
      this.detachObservers();
      this.pendingReset = false;
      this.active = false;
      return false;
    }

    const engine = this.getEngine();
    engine.snapshotRenderingMode = mode === 'fast'
      ? Constants.SNAPSHOTRENDERING_FAST
      : Constants.SNAPSHOTRENDERING_STANDARD;
    engine.snapshotRendering = true;
    this.active = true;
    this.attachObservers();
    this.lastResetReason = 'mode-changed';
    this.pendingReset = false;
    engine.snapshotRenderingReset?.();
    this.resetCount += 1;
    return true;
  }

  /** 标记快照需要重建；默认合并至下一帧渲染前统一执行一次。 */
  invalidateSnapshot(reason = 'manual', immediate = false): void {
    if (this.disposed || !this.active || !this.isSupported()) return;
    this.lastResetReason = reason;
    if (immediate) {
      this.pendingReset = false;
      this.getEngine().snapshotRenderingReset?.();
      this.resetCount += 1;
      return;
    }
    this.pendingReset = true;
  }

  getMetrics(): Readonly<WebGpuSnapshotRenderingMetrics> {
    return Object.freeze({
      mode: this.mode,
      active: this.active,
      supported: this.isSupported(),
      resetCount: this.resetCount,
      lastResetReason: this.lastResetReason,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.setMode('off');
    this.disposed = true;
  }

  private attachObservers(): void {
    if (this.beforeRenderObserver) return;
    this.meshAddedObserver = this.scene.onNewMeshAddedObservable.add(() => {
      this.invalidateSnapshot('mesh-added');
    });
    this.meshRemovedObserver = this.scene.onMeshRemovedObservable.add(() => {
      this.invalidateSnapshot('mesh-removed');
    });
    this.materialAddedObserver = this.scene.onNewMaterialAddedObservable.add(() => {
      this.invalidateSnapshot('material-added');
    });
    this.materialRemovedObserver = this.scene.onMaterialRemovedObservable.add(() => {
      this.invalidateSnapshot('material-removed');
    });
    this.lightAddedObserver = this.scene.onNewLightAddedObservable.add(() => {
      this.invalidateSnapshot('light-added');
    });
    this.lightRemovedObserver = this.scene.onLightRemovedObservable.add(() => {
      this.invalidateSnapshot('light-removed');
    });
    this.cameraChangedObserver = this.scene.onActiveCameraChanged.add(() => {
      // 保留类型引用检查同时兼容 Scene/Camera observable
      const _camera: Camera | null = this.scene.activeCamera;
      void _camera;
      this.invalidateSnapshot('active-camera-changed');
    });
    this.beforeRenderObserver = this.scene.onBeforeRenderObservable.add(() => {
      if (!this.active || !this.pendingReset) return;
      this.pendingReset = false;
      this.getEngine().snapshotRenderingReset?.();
      this.resetCount += 1;
    });
  }

  private detachObservers(): void {
    if (this.meshAddedObserver) {
      this.scene.onNewMeshAddedObservable.remove(this.meshAddedObserver);
      this.meshAddedObserver = null;
    }
    if (this.meshRemovedObserver) {
      this.scene.onMeshRemovedObservable.remove(this.meshRemovedObserver);
      this.meshRemovedObserver = null;
    }
    if (this.materialAddedObserver) {
      this.scene.onNewMaterialAddedObservable.remove(this.materialAddedObserver);
      this.materialAddedObserver = null;
    }
    if (this.materialRemovedObserver) {
      this.scene.onMaterialRemovedObservable.remove(this.materialRemovedObserver);
      this.materialRemovedObserver = null;
    }
    if (this.lightAddedObserver) {
      this.scene.onNewLightAddedObservable.remove(this.lightAddedObserver);
      this.lightAddedObserver = null;
    }
    if (this.lightRemovedObserver) {
      this.scene.onLightRemovedObservable.remove(this.lightRemovedObserver);
      this.lightRemovedObserver = null;
    }
    if (this.cameraChangedObserver) {
      this.scene.onActiveCameraChanged.remove(this.cameraChangedObserver);
      this.cameraChangedObserver = null;
    }
    if (this.beforeRenderObserver) {
      this.scene.onBeforeRenderObservable.remove(this.beforeRenderObserver);
      this.beforeRenderObserver = null;
    }
  }
}
