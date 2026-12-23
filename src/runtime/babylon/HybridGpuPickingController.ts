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

/** 兼容 P1-2 独立 DTX 静态批次的 faceId -> entityId 反查器。 */
export type StaticBatchPickResolver = (mesh: AbstractMesh, faceId: number) => string | null;

/** 单网格局部射线反查 faceId（仅在 GPU 命中 DTX 载体时调用，通常由 MeshBvh 提供）。 */
export type StaticBatchFaceIdRaycaster = (mesh: AbstractMesh, x: number, y: number) => number | null;

export type HybridGpuPickingOptions = {
  minMeshThreshold?: number;
  assumeSupported?: boolean;
  /** 可选静态 DTX 批次解析器；提供时可配合单网格局部射线避免退回全场景 CPU 扫描。 */
  staticBatchPickResolver?: StaticBatchPickResolver | null;
  /** 可选单网格局部 faceId 射线求交器，配合 staticBatchPickResolver 解析 GPU 命中的 DTX 载体。 */
  raycastStaticBatchFaceId?: StaticBatchFaceIdRaycaster | null;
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
  readonly staticBatchGpuHitCount: number;
  readonly staticBatchLocalRaycastCount: number;
  readonly lastPickDurationMs: number;
};

type GpuPickerModule = typeof import('@babylonjs/core/Collisions/gpuPicker.js');

let gpuPickerModulePromise: Promise<GpuPickerModule> | null = null;

/** 按需动态加载 Babylon GPUPicker，避免进入首屏主包。 */
function loadGpuPickerModule(): Promise<GpuPickerModule> {
  return (gpuPickerModulePromise ??= import('@babylonjs/core/Collisions/gpuPicker.js'));
}

export function isStaticDtxBatchMesh(mesh: AbstractMesh | null | undefined): boolean {
  if (!mesh) return false;
  if (readStaticDtxBatchFromMesh(mesh) !== null) return true;
  const meta = mesh.metadata as Record<string, unknown> | null | undefined;
  return Boolean(meta?.staticDeviceDtxBatch === true || meta?.motionStaticDtxBatch === true);
}

function isOpaqueVisibleMesh(mesh: AbstractMesh): boolean {
  if (mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility <= 0) {
    return false;
  }
  const material = mesh.material;
  if (!material) return true;
  if (material.alpha < 1) return false;
  try {
    return !material.needAlphaBlendingForMesh(mesh);
  } catch {
    return false;
  }
}

function isOpaquePickableMesh(mesh: AbstractMesh, includeStaticDtxBatch: boolean): boolean {
  if (!includeStaticDtxBatch && isStaticDtxBatchMesh(mesh)) return false;
  return isOpaqueVisibleMesh(mesh);
}

/**
 * 混合异步 GPUPicker 控制器（默认关闭，不影响既有同步 pickEntityIdAtCanvasPoint）。
 * 严禁调用 Babylon 9.12 的 multiPickAsync（已知会丢弃合法 thinInstanceIndex = 0），
 * 统一走单点 pickAsync 并严格保留 thinInstanceIndex = 0；任意不可用或未命中情况自动回退 CPU 拾取。
 */
export class HybridGpuPickingController {
  private readonly scene: Scene;
  private readonly minMeshThreshold: number;
  private readonly assumeSupported?: boolean;
  private readonly createPickerOverride?: () => Promise<GpuPickerLike>;

  private staticBatchPickResolver: StaticBatchPickResolver | null;
  private raycastStaticBatchFaceId: StaticBatchFaceIdRaycaster | null;

  private picker: GpuPickerLike | null = null;
  private enabled = false;
  private active = false;
  private loaded = false;
  private listDirty = true;
  private lastIncludeDtxInList = false;
  private pickableMeshCount = 0;
  private gpuPickCount = 0;
  private cpuFallbackCount = 0;
  private staticBatchGpuHitCount = 0;
  private staticBatchLocalRaycastCount = 0;
  private lastPickDurationMs = 0;
  private disposed = false;

  private meshAddedObserver: Observer<AbstractMesh> | null = null;
  private meshRemovedObserver: Observer<AbstractMesh> | null = null;

  constructor(
    scene: Scene,
    options: HybridGpuPickingOptions = {},
  ) {
    this.scene = scene;
    this.minMeshThreshold = options.minMeshThreshold ?? 200;
    this.assumeSupported = options.assumeSupported;
    this.createPickerOverride = options.createPickerOverride;
    this.staticBatchPickResolver = options.staticBatchPickResolver ?? null;
    this.raycastStaticBatchFaceId = options.raycastStaticBatchFaceId ?? null;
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

  /** 注册或清除独立静态 DTX 批次 faceId 解析器（供 P1-2 独立批次控制器无缝接入）。 */
  setStaticBatchPickResolver(resolver: StaticBatchPickResolver | null): void {
    if (this.staticBatchPickResolver === resolver) return;
    this.staticBatchPickResolver = resolver;
    this.listDirty = true;
  }

  /** 注册或清除单网格局部 faceId 射线求交器。 */
  setStaticBatchFaceIdRaycaster(raycaster: StaticBatchFaceIdRaycaster | null): void {
    if (this.raycastStaticBatchFaceId === raycaster) return;
    this.raycastStaticBatchFaceId = raycaster;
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
      resolveHit: (
        mesh: AbstractMesh,
        thinInstanceIndex: number | null,
        faceId?: number | null,
        staticBatchEntityId?: string | null,
      ) => T | null;
      fallbackCpuPick: () => T | null;
      staticBatchPickResolver?: StaticBatchPickResolver | null;
      raycastStaticBatchFaceId?: StaticBatchFaceIdRaycaster | null;
      resolveStaticBatchHit?: (mesh: AbstractMesh, entityId: string, faceId: number) => T | null;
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

    const staticBatchResolver = params.staticBatchPickResolver !== undefined
      ? params.staticBatchPickResolver
      : this.staticBatchPickResolver;
    const faceIdRaycaster = params.raycastStaticBatchFaceId !== undefined
      ? params.raycastStaticBatchFaceId
      : this.raycastStaticBatchFaceId;
    const canGpuResolveDtx = Boolean(staticBatchResolver && faceIdRaycaster);

    const rawCandidates = params.collectPickableMeshes();
    const hasDtxBatch = rawCandidates.some((mesh) => isStaticDtxBatchMesh(mesh));
    const filtered = rawCandidates.filter((mesh) => isOpaquePickableMesh(mesh, canGpuResolveDtx));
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
      if (this.listDirty || this.lastIncludeDtxInList !== canGpuResolveDtx) {
        picker.setPickingList(filtered);
        this.listDirty = false;
        this.lastIncludeDtxInList = canGpuResolveDtx;
      }
      this.active = true;
      // 严禁调用 multiPickAsync：Babylon 9.12 会丢弃合法 thinInstanceIndex = 0。
      const hit = await picker.pickAsync(x, y);
      if (!hit || !hit.mesh || hit.mesh.isDisposed()) {
        return runCpuFallback();
      }

      if (isStaticDtxBatchMesh(hit.mesh)) {
        if (!canGpuResolveDtx || !staticBatchResolver || !faceIdRaycaster) {
          return runCpuFallback();
        }
        this.staticBatchLocalRaycastCount += 1;
        const faceId = faceIdRaycaster(hit.mesh, x, y);
        if (faceId === null || !Number.isInteger(faceId) || faceId < 0) {
          return runCpuFallback();
        }
        const entityId = staticBatchResolver(hit.mesh, faceId);
        if (!entityId) {
          return runCpuFallback();
        }
        const resolved = params.resolveStaticBatchHit
          ? params.resolveStaticBatchHit(hit.mesh, entityId, faceId)
          : params.resolveHit(hit.mesh, null, faceId, entityId);
        if (resolved === null) {
          return runCpuFallback();
        }
        this.staticBatchGpuHitCount += 1;
        this.gpuPickCount += 1;
        recordDuration();
        return { source: 'gpu', result: resolved };
      }

      const thinInstanceIndex = typeof hit.thinInstanceIndex === 'number' && hit.thinInstanceIndex >= 0
        ? hit.thinInstanceIndex
        : null;
      const resolved = params.resolveHit(hit.mesh, thinInstanceIndex);
      if (resolved === null) {
        return runCpuFallback();
      }
      // 未配置 DTX 单网格解析器时，DTX 载体未入 GPU picking list，需要 CPU 复核前后遮挡；
      // 配置后 DTX 已参与 GPU 深度测试，GPU 命中非 DTX 网格即表示无前置遮挡，不再触发全场景 CPU 扫描。
      if (hasDtxBatch && !canGpuResolveDtx) {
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
      staticBatchGpuHitCount: this.staticBatchGpuHitCount,
      staticBatchLocalRaycastCount: this.staticBatchLocalRaycastCount,
      lastPickDurationMs: this.lastPickDurationMs,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.active = false;
    this.staticBatchPickResolver = null;
    this.raycastStaticBatchFaceId = null;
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
