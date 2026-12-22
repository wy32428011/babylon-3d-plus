import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type EnvironmentSelectionOctreeOptions = {
  minStaticMeshCount?: number;
  capacity?: number;
  maxDepth?: number;
};

export type EnvironmentSelectionOctreeMetrics = {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly staticMeshCount: number;
  readonly dynamicMeshCount: number;
  readonly blockCount: number;
};

type OctreeLike = {
  dynamicContent: AbstractMesh[];
  blocks?: readonly unknown[];
  update: (worldMin: Vector3, worldMax: Vector3, entries: AbstractMesh[]) => void;
};

type OctreeModuleBundle = {
  Octree: typeof import('@babylonjs/core/Culling/Octrees/octree.js').Octree;
};

let octreeBundlePromise: Promise<OctreeModuleBundle> | null = null;

/** 按需动态加载 Babylon Selection Octree 组件，避免将 Octree 打入 Editor/Viewer 首屏 chunk。 */
function ensureOctreeComponentLoaded(): Promise<OctreeModuleBundle> {
  return (octreeBundlePromise ??= Promise.all([
    import('@babylonjs/core/Culling/Octrees/octreeSceneComponent.js'),
    import('@babylonjs/core/Culling/Octrees/octree.js'),
  ]).then(([, octreeModule]) => ({ Octree: octreeModule.Octree })));
}

/**
 * 仅对已冻结静态环境叶网格构建 Selection Octree，其余场景网格与运行期新增网格均维护在 dynamicContent 中。
 * 不改动任何网格的 doNotSyncBoundingInfo 或世界矩阵冻结状态，避免影响原生阴影缓存契约。
 */
export class EnvironmentSelectionOctreeController {
  private readonly minStaticMeshCount: number;
  private readonly capacity: number;
  private readonly maxDepth: number;
  private readonly staticMeshes = new Set<AbstractMesh>();
  private generation = 0;
  private enabled = false;
  private active = false;
  private disposed = false;
  private octree: OctreeLike | null = null;
  private meshAddedObserver: Observer<AbstractMesh> | null = null;
  private meshRemovedObserver: Observer<AbstractMesh> | null = null;
  private originalGetActiveMeshCandidates: Scene['getActiveMeshCandidates'] | null = null;
  private installedCandidateOverride: Scene['getActiveMeshCandidates'] | null = null;

  constructor(
    private readonly scene: Scene,
    options: EnvironmentSelectionOctreeOptions = {},
  ) {
    this.minStaticMeshCount = options.minStaticMeshCount ?? 64;
    this.capacity = options.capacity ?? 64;
    this.maxDepth = options.maxDepth ?? 2;
  }

  /** 为指定静态环境叶网格构建并启用 Selection Octree；数量不足门槛时安全停用。 */
  async activate(staticMeshes: readonly AbstractMesh[]): Promise<boolean> {
    if (this.disposed || this.scene.isDisposed) return false;
    this.enabled = true;
    const candidates = staticMeshes.filter((mesh) => !mesh.isDisposed() && mesh.getTotalVertices() > 0);
    if (candidates.length < this.minStaticMeshCount) {
      this.disable(false);
      return false;
    }

    const token = ++this.generation;
    const { Octree } = await ensureOctreeComponentLoaded();
    if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
      return false;
    }

    this.detachHooks();
    this.staticMeshes.clear();

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const validMeshes: AbstractMesh[] = [];
    for (const mesh of candidates) {
      if (mesh.isDisposed()) continue;
      const box = mesh.getBoundingInfo()?.boundingBox;
      if (!box) continue;
      const minW = box.minimumWorld;
      const maxW = box.maximumWorld;
      if (
        !Number.isFinite(minW.x) || !Number.isFinite(minW.y) || !Number.isFinite(minW.z)
        || !Number.isFinite(maxW.x) || !Number.isFinite(maxW.y) || !Number.isFinite(maxW.z)
      ) continue;
      validMeshes.push(mesh);
      this.staticMeshes.add(mesh);
      if (minW.x < minX) minX = minW.x;
      if (minW.y < minY) minY = minW.y;
      if (minW.z < minZ) minZ = minW.z;
      if (maxW.x > maxX) maxX = maxW.x;
      if (maxW.y > maxY) maxY = maxW.y;
      if (maxW.z > maxZ) maxZ = maxW.z;
    }

    if (validMeshes.length < this.minStaticMeshCount) {
      this.staticMeshes.clear();
      return false;
    }

    const octree = new Octree(Octree.CreationFuncForMeshes, this.capacity, this.maxDepth);
    octree.update(new Vector3(minX, minY, minZ), new Vector3(maxX, maxY, maxZ), validMeshes);
    for (const mesh of this.scene.meshes) {
      if (!mesh.isDisposed() && !this.staticMeshes.has(mesh)) {
        octree.dynamicContent.push(mesh);
      }
    }

    this.octree = octree;
    this.active = true;
    const sceneInternal = this.scene as unknown as { _selectionOctree?: OctreeLike };
    sceneInternal._selectionOctree = octree;

    // 避免与外部自定义 getActiveMeshCandidates（如 MotionStaticBatchRuntime）互相覆盖。
    const currentProvider = this.scene.getActiveMeshCandidates;
    const octreeProvider: Scene['getActiveMeshCandidates'] = () => {
      if (this.octree && this.scene.frustumPlanes) {
        this.syncDynamicContentWithScene();
        return (this.octree as unknown as { select: (planes: unknown) => ReturnType<Scene['getActiveMeshCandidates']> })
          .select(this.scene.frustumPlanes);
      }
      return this.scene._getDefaultMeshCandidates();
    };
    this.originalGetActiveMeshCandidates = currentProvider;
    this.installedCandidateOverride = octreeProvider;
    this.scene.getActiveMeshCandidates = octreeProvider;

    this.meshAddedObserver = this.scene.onNewMeshAddedObservable.add((mesh) => {
      if (!this.octree || mesh.isDisposed() || this.staticMeshes.has(mesh)) return;
      if (!this.octree.dynamicContent.includes(mesh)) {
        this.octree.dynamicContent.push(mesh);
      }
    });
    this.meshRemovedObserver = this.scene.onMeshRemovedObservable.add((mesh) => {
      if (!this.octree) return;
      const index = this.octree.dynamicContent.indexOf(mesh);
      if (index !== -1) this.octree.dynamicContent.splice(index, 1);
      if (this.staticMeshes.delete(mesh)) {
        (this.octree as unknown as { removeMesh?: (entry: AbstractMesh) => void }).removeMesh?.(mesh);
      }
    });

    return true;
  }

  /** 停用并完整还原场景候选网格入口与观察者。 */
  disable(clearEnabled = true): void {
    this.generation += 1;
    if (clearEnabled) this.enabled = false;
    this.detachHooks();
    this.staticMeshes.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable(true);
  }

  getMetrics(): Readonly<EnvironmentSelectionOctreeMetrics> {
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      staticMeshCount: this.staticMeshes.size,
      dynamicMeshCount: this.octree?.dynamicContent.length ?? 0,
      blockCount: this.octree?.blocks?.length ?? 0,
    });
  }

  private lastKnownSceneMeshCount = -1;

  /** 兜底同步 TimingTools.SetImmediate 尚未投递的同帧新增网格，避免动态网格漏画。 */
  private syncDynamicContentWithScene(): void {
    if (!this.octree) return;
    if (this.scene.meshes.length === this.lastKnownSceneMeshCount) return;
    this.lastKnownSceneMeshCount = this.scene.meshes.length;
    const dynamic = this.octree.dynamicContent;
    for (let i = dynamic.length - 1; i >= 0; i -= 1) {
      if (dynamic[i].isDisposed()) dynamic.splice(i, 1);
    }
    for (const mesh of this.scene.meshes) {
      if (!mesh.isDisposed() && !this.staticMeshes.has(mesh) && !dynamic.includes(mesh)) {
        dynamic.push(mesh);
      }
    }
  }

  private detachHooks(): void {
    if (this.meshAddedObserver) {
      this.scene.onNewMeshAddedObservable.remove(this.meshAddedObserver);
      this.meshAddedObserver = null;
    }
    if (this.meshRemovedObserver) {
      this.scene.onMeshRemovedObservable.remove(this.meshRemovedObserver);
      this.meshRemovedObserver = null;
    }
    if (
      this.installedCandidateOverride
      && this.originalGetActiveMeshCandidates
      && this.scene.getActiveMeshCandidates === this.installedCandidateOverride
    ) {
      this.scene.getActiveMeshCandidates = this.originalGetActiveMeshCandidates;
    }
    this.installedCandidateOverride = null;
    this.originalGetActiveMeshCandidates = null;
    if (this.octree) {
      const sceneInternal = this.scene as unknown as { _selectionOctree?: OctreeLike };
      if (sceneInternal._selectionOctree === this.octree) {
        sceneInternal._selectionOctree = undefined;
      }
      this.octree = null;
    }
    this.lastKnownSceneMeshCount = -1;
    this.active = false;
  }
}
