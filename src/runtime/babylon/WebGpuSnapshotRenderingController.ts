import { Constants } from '@babylonjs/core/Engines/constants.js';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';
import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { Light } from '@babylonjs/core/Lights/light.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { SnapshotRenderingHelpersOptions } from '@babylonjs/core/Misc/snapshotRenderingHelper.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { WebGpuSnapshotRenderingMode } from './viewportBackend.ts';

type SnapshotCapableEngine = AbstractEngine & {
  isWebGPU?: boolean;
  snapshotRendering?: boolean;
  snapshotRenderingMode?: number;
  snapshotRenderingReset?: () => void;
};

export type SnapshotRenderingHelperLike = {
  readonly isReady?: boolean;
  enableSnapshotRendering?: (debugMessage?: string) => void;
  disableSnapshotRendering?: (debugMessage?: string) => void;
  fixMeshes?: (meshes?: AbstractMesh[]) => void;
  updateMesh: (mesh: AbstractMesh | AbstractMesh[], updateInstancedMeshes?: boolean) => void;
  dispose: () => void;
};

export type WebGpuSnapshotRenderingControllerOptions = {
  helperOptions?: SnapshotRenderingHelpersOptions;
  /** 仅供测试环境注入受控 SnapshotRenderingHelper 桩；生产环境按需动态加载 Babylon 9.12 模块。 */
  createHelperOverride?: (
    scene: Scene,
    options?: SnapshotRenderingHelpersOptions,
  ) => SnapshotRenderingHelperLike | Promise<SnapshotRenderingHelperLike>;
};

export type DynamicMeshChangeOptions = {
  /** 是否同步更新 InstancedMesh 实例缓冲（默认 true）。 */
  updateInstancedMeshes?: boolean;
  /** 若变更影响录制命令拓扑（如 isVisible / setEnabled / 实例数变化），置 true 触发合帧重录。 */
  structural?: boolean;
  reason?: string;
};

export type DynamicMeshChangeResult = {
  readonly updatedCount: number;
  readonly triggeredFullReset: boolean;
  readonly usedHelper: boolean;
};

export type WebGpuSnapshotRenderingMetrics = {
  readonly mode: WebGpuSnapshotRenderingMode;
  readonly active: boolean;
  readonly supported: boolean;
  readonly resetCount: number;
  readonly lastResetReason: string | null;
  readonly helperAttached?: boolean;
  readonly pendingReadyActivation?: boolean;
  readonly dynamicMeshUpdateCount?: number;
  readonly dynamicMeshStructuralResetCount?: number;
};

type SnapshotHelperModule = typeof import('@babylonjs/core/Misc/snapshotRenderingHelper.js');

let snapshotHelperModulePromise: Promise<SnapshotHelperModule> | null = null;

/** 按需动态加载 Babylon 9.12 SnapshotRenderingHelper，避免污染首屏主包。 */
function loadSnapshotRenderingHelperModule(): Promise<SnapshotHelperModule> {
  return (snapshotHelperModulePromise ??= import('@babylonjs/core/Misc/snapshotRenderingHelper.js'));
}

function updateDynamicMeshFallback(mesh: AbstractMesh): boolean {
  if (!mesh || mesh.isDisposed()) return false;
  const matrix = typeof mesh.computeWorldMatrix === 'function' ? mesh.computeWorldMatrix() : null;
  const transferable = mesh as unknown as { transferToEffect?: (world: unknown) => void };
  if (matrix && typeof transferable.transferToEffect === 'function') {
    transferable.transferToEffect(matrix);
  }
  return true;
}

/**
 * WebGPU Snapshot Rendering 控制器（默认 off，不写入场景文件）。
 * - 集成 Babylon 9.12 SnapshotRenderingHelper，支持 Fast/Standard 模式下受控动态网格局部更新
 *   （notifyDynamicMeshesChanged），避免少量动态状态变化整场强刷 Render Bundle；
 * - 支持 executeWhenReady 录制前安全检查（enableWhenReady / waitForSceneReady）；
 * - 在 Node/WebGL2 下无副作用安全降级返回 false / 0。
 */
export class WebGpuSnapshotRenderingController {
  private readonly helperOptions?: SnapshotRenderingHelpersOptions;
  private readonly createHelperOverride?: WebGpuSnapshotRenderingControllerOptions['createHelperOverride'];

  private mode: WebGpuSnapshotRenderingMode = 'off';
  private active = false;
  private pendingReset = false;
  private pendingReadyActivation = false;
  private resetCount = 0;
  private dynamicMeshUpdateCount = 0;
  private dynamicMeshStructuralResetCount = 0;
  private lastResetReason: string | null = null;
  private helper: SnapshotRenderingHelperLike | null = null;
  private helperLoadPromise: Promise<SnapshotRenderingHelperLike | null> | null = null;
  private cancelPendingReadyCallback: (() => void) | null = null;
  private generation = 0;
  private disposed = false;

  private meshAddedObserver: Observer<AbstractMesh> | null = null;
  private meshRemovedObserver: Observer<AbstractMesh> | null = null;
  private materialAddedObserver: Observer<Material> | null = null;
  private materialRemovedObserver: Observer<Material> | null = null;
  private lightAddedObserver: Observer<Light> | null = null;
  private lightRemovedObserver: Observer<Light> | null = null;
  private cameraChangedObserver: Observer<Scene> | null = null;
  private beforeRenderObserver: Observer<Scene> | null = null;

  constructor(
    private readonly scene: Scene,
    options: WebGpuSnapshotRenderingControllerOptions = {},
  ) {
    this.helperOptions = options.helperOptions;
    this.createHelperOverride = options.createHelperOverride;
  }

  private getEngine(): SnapshotCapableEngine {
    return this.scene.getEngine() as SnapshotCapableEngine;
  }

  /** 判断当前引擎是否支持 WebGPU Snapshot Rendering。 */
  isSupported(): boolean {
    const engine = this.getEngine();
    return Boolean(engine?.isWebGPU) && typeof engine.snapshotRenderingReset === 'function';
  }

  /** 按需确保 SnapshotRenderingHelper 就绪（仅 WebGPU + fast 模式需要）。 */
  async ensureHelperAsync(): Promise<SnapshotRenderingHelperLike | null> {
    if (this.disposed || this.scene.isDisposed || !this.isSupported()) return null;
    if (this.helper) return this.helper;
    if (!this.helperLoadPromise) {
      const token = this.generation;
      this.helperLoadPromise = (async () => {
        try {
          let created: SnapshotRenderingHelperLike;
          if (this.createHelperOverride) {
            created = await this.createHelperOverride(this.scene, this.helperOptions);
          } else {
            const mod = await loadSnapshotRenderingHelperModule();
            created = new mod.SnapshotRenderingHelper(this.scene, this.helperOptions);
          }
          if (this.disposed || this.scene.isDisposed || this.mode !== 'fast' || token !== this.generation) {
            created.dispose();
            return null;
          }
          this.helper = created;
          return created;
        } catch {
          return null;
        } finally {
          this.helperLoadPromise = null;
        }
      })();
    }
    return this.helperLoadPromise;
  }

  /** 切换快照渲染模式；非 WebGPU 引擎下启用请求安全返回 false 且不修改引擎状态。 */
  setMode(mode: WebGpuSnapshotRenderingMode): boolean {
    if (this.disposed) return false;
    this.generation += 1;
    this.clearPendingReadyActivation();
    this.mode = mode;

    if (mode === 'off') {
      this.detachObservers();
      this.disposeHelper();
      this.pendingReset = false;
      this.active = false;
      if (this.isSupported()) {
        this.getEngine().snapshotRendering = false;
      }
      return true;
    }

    if (!this.isSupported()) {
      this.detachObservers();
      this.disposeHelper();
      this.pendingReset = false;
      this.active = false;
      return false;
    }

    if (mode === 'standard') {
      // Standard 模式下不保留 Fast SnapshotRenderingHelper，防止构造函数改写 snapshotRenderingMode。
      this.disposeHelper();
    } else {
      // Fast 模式下按需后台挂接 SnapshotRenderingHelper，供后续 notifyDynamicMeshesChanged 局部更新。
      void this.ensureHelperAsync();
    }

    this.applyEngineSnapshotMode(mode, 'mode-changed');
    return true;
  }

  /**
   * 录制前显式等待 scene.executeWhenReady 就绪再激活快照渲染，防止漏录未加载材质/网格；
   * 在 Fast 模式下同时按需挂接 SnapshotRenderingHelper 并执行 fixMeshes。
   * Node / WebGL2 下无副作用安全降级返回 false。
   */
  async enableWhenReady(
    mode: Exclude<WebGpuSnapshotRenderingMode, 'off'>,
    options?: { fixMeshes?: boolean },
  ): Promise<boolean> {
    if (this.disposed || this.scene.isDisposed) return false;
    this.generation += 1;
    const token = this.generation;
    this.clearPendingReadyActivation();
    this.mode = mode;

    if (!this.isSupported()) {
      this.detachObservers();
      this.disposeHelper();
      this.pendingReset = false;
      this.active = false;
      return false;
    }

    this.pendingReadyActivation = true;
    const ready = await this.waitForSceneReady(token);
    if (!ready || this.disposed || this.scene.isDisposed || token !== this.generation || this.mode !== mode) {
      this.pendingReadyActivation = false;
      return false;
    }

    if (mode === 'fast') {
      const helper = await this.ensureHelperAsync();
      if (this.disposed || this.scene.isDisposed || token !== this.generation || this.mode !== mode) {
        this.pendingReadyActivation = false;
        return false;
      }
      if (options?.fixMeshes !== false) {
        if (helper?.fixMeshes) {
          helper.fixMeshes();
        } else {
          this.fixMeshesFallback();
        }
      }
    } else {
      this.disposeHelper();
    }

    this.pendingReadyActivation = false;
    this.applyEngineSnapshotMode(mode, 'ready-activated');
    return true;
  }

  /**
   * 受控动态物体局部更新接口：
   * - 在 Fast 模式下优先通过 Babylon 9.12 SnapshotRenderingHelper.updateMesh（或安全封装）仅更新目标网格 GPU 数据，
   *   避免整场 snapshotRenderingReset()；
   * - 在 Standard 模式下仅同步目标网格世界矩阵，不强刷命令包；
   * - 仅当 structural === true（如增删绘制命令/可见性开关）时合并触发一次全量快照重录；
   * - 在 Node / WebGL2 / 未激活时无副作用安全降级返回 updatedCount=0。
   */
  notifyDynamicMeshesChanged(
    meshes: AbstractMesh | readonly AbstractMesh[],
    options: DynamicMeshChangeOptions = {},
  ): DynamicMeshChangeResult {
    if (this.disposed || !this.active || !this.isSupported()) {
      return { updatedCount: 0, triggeredFullReset: false, usedHelper: false };
    }

    const list = Array.isArray(meshes) ? meshes : [meshes];
    const validMeshes: AbstractMesh[] = [];
    for (const mesh of list) {
      if (mesh && !mesh.isDisposed()) {
        validMeshes.push(mesh);
      }
    }
    if (validMeshes.length === 0) {
      return { updatedCount: 0, triggeredFullReset: false, usedHelper: false };
    }

    if (options.structural === true) {
      this.dynamicMeshStructuralResetCount += 1;
      this.invalidateSnapshot(options.reason ?? 'dynamic-mesh-structural-change');
      return {
        updatedCount: validMeshes.length,
        triggeredFullReset: true,
        usedHelper: false,
      };
    }

    if (this.mode === 'standard') {
      for (const mesh of validMeshes) {
        if (typeof mesh.computeWorldMatrix === 'function') {
          mesh.computeWorldMatrix(true);
        }
      }
      this.dynamicMeshUpdateCount += validMeshes.length;
      return {
        updatedCount: validMeshes.length,
        triggeredFullReset: false,
        usedHelper: false,
      };
    }

    // Fast 模式：走 SnapshotRenderingHelper.updateMesh 或安全封装，避免全量 reset
    if (this.helper) {
      this.helper.updateMesh(validMeshes, options.updateInstancedMeshes ?? true);
      this.dynamicMeshUpdateCount += validMeshes.length;
      return {
        updatedCount: validMeshes.length,
        triggeredFullReset: false,
        usedHelper: true,
      };
    }

    let updated = 0;
    for (const mesh of validMeshes) {
      if (updateDynamicMeshFallback(mesh)) {
        updated += 1;
      }
    }
    this.dynamicMeshUpdateCount += updated;
    return {
      updatedCount: updated,
      triggeredFullReset: false,
      usedHelper: false,
    };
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
      helperAttached: this.helper !== null,
      pendingReadyActivation: this.pendingReadyActivation,
      dynamicMeshUpdateCount: this.dynamicMeshUpdateCount,
      dynamicMeshStructuralResetCount: this.dynamicMeshStructuralResetCount,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.setMode('off');
    this.disposed = true;
  }

  private applyEngineSnapshotMode(
    mode: Exclude<WebGpuSnapshotRenderingMode, 'off'>,
    reason: string,
  ): void {
    const engine = this.getEngine();
    engine.snapshotRenderingMode = mode === 'fast'
      ? Constants.SNAPSHOTRENDERING_FAST
      : Constants.SNAPSHOTRENDERING_STANDARD;
    engine.snapshotRendering = true;
    this.active = true;
    this.attachObservers();
    this.lastResetReason = reason;
    this.pendingReset = false;
    engine.snapshotRenderingReset?.();
    this.resetCount += 1;
  }

  private waitForSceneReady(token: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (this.disposed || this.scene.isDisposed || token !== this.generation) {
        resolve(false);
        return;
      }
      if (typeof this.scene.executeWhenReady !== 'function') {
        resolve(true);
        return;
      }
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        this.cancelPendingReadyCallback = null;
        resolve(ok);
      };
      const readyCallback = (): void => {
        finish(token === this.generation && !this.disposed && !this.scene.isDisposed);
      };
      this.cancelPendingReadyCallback = () => {
        try {
          this.scene.onReadyObservable?.removeCallback?.(readyCallback);
        } catch { /* 场景销毁或观察者已清理时忽略 */ }
        finish(false);
      };
      this.scene.executeWhenReady(readyCallback);
    });
  }

  private clearPendingReadyActivation(): void {
    this.pendingReadyActivation = false;
    const cancel = this.cancelPendingReadyCallback;
    this.cancelPendingReadyCallback = null;
    cancel?.();
  }

  private fixMeshesFallback(): void {
    for (const mesh of this.scene.meshes) {
      if (!mesh || mesh.isDisposed()) continue;
      if ('ignoreCameraMaxZ' in mesh) {
        (mesh as AbstractMesh & { ignoreCameraMaxZ?: boolean }).ignoreCameraMaxZ = false;
      }
    }
  }

  private disposeHelper(): void {
    const helper = this.helper;
    this.helper = null;
    if (helper) {
      try {
        helper.dispose();
      } catch { /* 释放辅助器异常时保持控制器状态一致 */ }
    }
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
