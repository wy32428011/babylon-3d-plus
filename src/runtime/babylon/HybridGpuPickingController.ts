import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { readStaticDtxBatchFromMesh } from './StaticGeometryDataTextureBatch.ts';

export type GpuPickerLike = {
  readonly pickingInProgress: boolean;
  setPickingList: (list: AbstractMesh[] | null) => void;
  clearPickingList: () => void;
  pickAsync: (x: number, y: number, disposeWhenDone?: boolean) => Promise<{
    mesh: AbstractMesh;
    thinInstanceIndex?: number;
  } | null>;
  dispose: () => void;
};

export type HybridGpuPickingOptions = {
  minMeshThreshold?: number;
  assumeSupported?: boolean;
  /** 仅供单元测试注入受控桩，生产环境动态加载 Babylon GPUPicker。 */
  createPickerOverride?: () => Promise<GpuPickerLike>;
};

export type HybridGpuPickingMetrics = {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly loaded: boolean;
  readonly pickableMeshCount: number;
  readonly gpuPickCount: number;
  readonly cpuFallbackCount: number;
  readonly lastPickDurationMs: number;
};

type GpuPickerModule = typeof import('@babylonjs/core/Collisions/gpuPicker.js');

let gpuPickerModulePromise: Promise<GpuPickerModule> | null = null;

/** 按需动态加载 Babylon GPUPicker，避免进入首屏主包。 */
function loadGpuPickerModule(): Promise<GpuPickerModule> {
  return (gpuPickerModulePromise ??= import('@babylonjs/core/Collisions/gpuPicker.js'));
}

function isOpaquePickableMesh(mesh: AbstractMesh): boolean {
  if (mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
    return false;
  }
  // 跨形状 DTX 静态合批依赖 faceId 二分反查实体，交由 CPU 射线回退链路处理。
  if (readStaticDtxBatchFromMesh(mesh) !== null) return false;
  const material = mesh.material;
  if (!material) return true;
  if (material.alpha < 1) return false;
  try {
    return !material.needAlphaBlendingForMesh(mesh);
  } catch {
    return false;
  }
}

/**
 * 混合异步 GPUPicker 控制器（默认关闭，不影响既有同步 pickEntityIdAtCanvasPoint）。
 * 严禁调用 Babylon 9.12 的 multiPickAsync（已知会丢弃合法 thinInstanceIndex = 0），
 * 统一走单点 pickAsync 并严格保留 thinInstanceIndex = 0；任意不可用或未命中情况自动回退 CPU 拾取。
 */
export class HybridGpuPickingController {
  private readonly minMeshThreshold: number;
  private readonly assumeSupported?: boolean;
  private readonly createPickerOverride?: () => Promise<GpuPickerLike>;

  private picker: GpuPickerLike | null = null;
  private enabled = false;
  private active = false;
  private loaded = false;
  private listDirty = true;
  private pickableMeshCount = 0;
  private gpuPickCount = 0;
  private cpuFallbackCount = 0;
  private lastPickDurationMs = 0;
  private disposed = false;

  private meshAddedObserver: Observer<AbstractMesh> | null = null;
  private meshRemovedObserver: Observer<AbstractMesh> | null = null;

  constructor(
    private readonly scene: Scene,
    options: HybridGpuPickingOptions = {},
  ) {
    this.minMeshThreshold = options.minMeshThreshold ?? 200;
    this.assumeSupported = options.assumeSupported;
    this.createPickerOverride = options.createPickerOverride;
  }

  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    const nextEnabled = Boolean(enabled);
    if (this.enabled === nextEnabled) return;
    this.enabled = nextEnabled;
    if (!nextEnabled) {
      this.active = false;
      this.detachObservers();
      this.picker?.clearPickingList();
      this.listDirty = true;
      return;
    }
    this.attachObservers();
    this.listDirty = true;
  }

  invalidatePickingList(): void {
    this.listDirty = true;
  }

  /** 执行混合异步拾取：达标且无冲突时尝试 GPU 单点 pickAsync，否则无缝回退 CPU。 */
  async pickAsync<T>(
    x: number,
    y: number,
    params: {
      collectPickableMeshes: () => AbstractMesh[];
      resolveHit: (mesh: AbstractMesh, thinInstanceIndex: number | null) => T | null;
      fallbackCpuPick: () => T | null;
    },
  ): Promise<{ source: 'gpu' | 'cpu'; result: T | null }> {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const recordDuration = () => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.lastPickDurationMs = Math.max(0, now - startedAt);
    };

    const runCpuFallback = (): { source: 'cpu'; result: T | null } => {
      this.cpuFallbackCount += 1;
      const result = params.fallbackCpuPick();
      recordDuration();
      return { source: 'cpu', result };
    };

    if (this.disposed || this.scene.isDisposed || !this.enabled || !this.isSupported()) {
      this.active = false;
      return runCpuFallback();
    }

    const rawCandidates = params.collectPickableMeshes();
    const hasDtxBatch = rawCandidates.some((mesh) => readStaticDtxBatchFromMesh(mesh) !== null);
    const filtered = rawCandidates.filter(isOpaquePickableMesh);
    this.pickableMeshCount = filtered.length;

    if (filtered.length < this.minMeshThreshold) {
      this.active = false;
      return runCpuFallback();
    }

    let picker = this.picker;
    if (!picker) {
      try {
        if (this.createPickerOverride) {
          picker = await this.createPickerOverride();
        } else {
          const mod = await loadGpuPickerModule();
          picker = new mod.GPUPicker() as unknown as GpuPickerLike;
        }
        if (this.disposed || this.scene.isDisposed || !this.enabled) {
          picker.dispose();
          return runCpuFallback();
        }
        this.picker = picker;
        this.loaded = true;
        this.listDirty = true;
      } catch {
        this.active = false;
        return runCpuFallback();
      }
    }

    if (picker.pickingInProgress) {
      return runCpuFallback();
    }

    try {
      if (this.listDirty) {
        picker.setPickingList(filtered);
        this.listDirty = false;
      }
      this.active = true;
      // 严禁调用 multiPickAsync：Babylon 9.12 会丢弃合法 thinInstanceIndex = 0。
      const hit = await picker.pickAsync(x, y);
      if (!hit || !hit.mesh || hit.mesh.isDisposed()) {
        return runCpuFallback();
      }
      const thinInstanceIndex = typeof hit.thinInstanceIndex === 'number' && hit.thinInstanceIndex >= 0
        ? hit.thinInstanceIndex
        : null;
      const resolved = params.resolveHit(hit.mesh, thinInstanceIndex);
      if (resolved === null) {
        return runCpuFallback();
      }
      // 场景中若存在依赖 faceId 的静态 DTX 合批网格，确保未遮挡或需要精确比较时回退 CPU 复核。
      if (hasDtxBatch) {
        const cpuCandidate = params.fallbackCpuPick();
        if (cpuCandidate !== null && cpuCandidate !== resolved) {
          this.cpuFallbackCount += 1;
          recordDuration();
          return { source: 'cpu', result: cpuCandidate };
        }
      }
      this.gpuPickCount += 1;
      recordDuration();
      return { source: 'gpu', result: resolved };
    } catch {
      return runCpuFallback();
    }
  }

  getMetrics(): Readonly<HybridGpuPickingMetrics> {
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      loaded: this.loaded,
      pickableMeshCount: this.pickableMeshCount,
      gpuPickCount: this.gpuPickCount,
      cpuFallbackCount: this.cpuFallbackCount,
      lastPickDurationMs: this.lastPickDurationMs,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.active = false;
    this.detachObservers();
    if (this.picker) {
      this.picker.clearPickingList();
      this.picker.dispose();
      this.picker = null;
    }
  }

  private isSupported(): boolean {
    if (typeof this.assumeSupported === 'boolean') return this.assumeSupported;
    const engine = this.scene.getEngine() as unknown as {
      webGLVersion?: number;
      isWebGPU?: boolean;
    };
    return Boolean(engine?.isWebGPU) || (engine?.webGLVersion ?? 0) >= 2;
  }

  private attachObservers(): void {
    if (this.meshAddedObserver) return;
    this.meshAddedObserver = this.scene.onNewMeshAddedObservable.add(() => {
      this.listDirty = true;
    });
    this.meshRemovedObserver = this.scene.onMeshRemovedObservable.add(() => {
      this.listDirty = true;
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
  }
}
