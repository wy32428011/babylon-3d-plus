import { AssetContainer } from '@babylonjs/core/assetContainer.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Light } from '@babylonjs/core/Lights/light.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene, Node } from '@babylonjs/core';
import { beginSceneAssetTrace, type SceneAssetTrace } from './SceneLoadDiagnostics.ts';
import type { AssetCloneTiming } from './SharedModelAssetCache.ts';
import type { ProjectOpenSpanRef } from '../../../electron/shared/projectOpenTrace.ts';
import type { VramBudgetLedger } from '../assets/vramBudgetLedger.ts';

type VramEstimatorModule = typeof import('../assets/vramBudgetEstimator.ts');
let vramEstimatorModulePromise: Promise<VramEstimatorModule> | null = null;

function loadVramEstimatorModule(): Promise<VramEstimatorModule> {
  return (vramEstimatorModulePromise ??= import('../assets/vramBudgetEstimator.ts'));
}

export const DEFAULT_ENVIRONMENT_MAX_IDLE_ENTRIES = 3;
export const DEFAULT_ENVIRONMENT_MAX_IDLE_BYTES = 384 * 1024 * 1024;

export type EnvironmentAssetContainerCacheOptions = {
  /** 空闲队列允许驻留的最大环境源条目数（默认 3）。 */
  maxIdleEntries?: number;
  /** 空闲队列允许驻留的最大估算显存字节数（默认 384 MiB）。 */
  maxIdleBytes?: number;
  /** 可选全局 VRAM 预算账本；绑定后自动记账并响应内存压力回调。 */
  vramLedger?: VramBudgetLedger | null;
  /** 写入账本时的资源键前缀。 */
  ledgerKeyPrefix?: string;
  /** 可选自定义容器显存估算函数（默认估算容器内几何 + 纹理总显存）。 */
  estimateContainerBytes?: (container: AssetContainer) => number;
};

export type EnvironmentCacheEvictOptions = {
  maxIdleEntries?: number;
  maxIdleBytes?: number;
  /** 内存压力触发时额外要求至少释放的空闲字节数。 */
  targetBytesToFree?: number;
};

export type EnvironmentCacheEvictionResult = {
  evictedCount: number;
  evictedBytes: number;
  evictedKeys: string[];
  remainingIdleEntries: number;
  remainingIdleBytes: number;
};

export type AcquireEnvironmentWorkingContainerOptions = {
  cacheKey: string;
  scene: Scene;
  loadSource: () => Promise<AssetContainer>;
  onClone?: (durationMs: number, failed: boolean, timing?: AssetCloneTiming) => void;
  trace?: SceneAssetTrace;
};

type CachedEnvironmentSource = {
  cacheKey: string;
  promise: Promise<AssetContainer>;
  container: AssetContainer | null;
  referenceCount: number;
  estimatedBytes: number;
  geometryBytes: number;
  textureBytes: number;
  idleOrder: number;
  lastUsedAt: number;
  disposed: boolean;
  sourceRef: ProjectOpenSpanRef | null;
};

/**
 * 会话级环境源容器缓存。
 * 源 GLB 只解析一次，每次应用场景时克隆工作副本；工作副本按引用租约持有源容器，
 * 仅当 referenceCount === 0 回到空闲队列后才按 LRU 容量/字节预算或 VRAM 压力安全淘汰。
 */
export class EnvironmentAssetContainerCache {
  private readonly entries = new Map<string, CachedEnvironmentSource>();
  private readonly ledgerKeyPrefix: string;
  private readonly customEstimator?: (container: AssetContainer) => number;
  private maxIdleEntries: number;
  private maxIdleBytes: number;
  private vramLedger: VramBudgetLedger | null = null;
  private unsubscribeVramPressure: (() => void) | null = null;
  private disposed = false;
  private hits = 0;
  private misses = 0;
  private cloneCount = 0;
  private cloneMs = 0;
  private evictedCount = 0;
  private evictedBytes = 0;
  private idleOrder = 0;

  constructor(options: EnvironmentAssetContainerCacheOptions = {}) {
    this.maxIdleEntries = DEFAULT_ENVIRONMENT_MAX_IDLE_ENTRIES;
    this.maxIdleBytes = DEFAULT_ENVIRONMENT_MAX_IDLE_BYTES;
    this.ledgerKeyPrefix = options.ledgerKeyPrefix ?? 'env-source:';
    this.customEstimator = options.estimateContainerBytes;
    this.configureBudget({
      maxIdleEntries: options.maxIdleEntries ?? DEFAULT_ENVIRONMENT_MAX_IDLE_ENTRIES,
      maxIdleBytes: options.maxIdleBytes ?? DEFAULT_ENVIRONMENT_MAX_IDLE_BYTES,
    });
    if (options.vramLedger) {
      this.attachVramBudgetLedger(options.vramLedger);
    }
  }

  /** 动态调整空闲条目与空闲字节预算，必要时立即按 LRU 淘汰空闲源容器。 */
  configureBudget(options: { maxIdleEntries?: number; maxIdleBytes?: number }): void {
    const nextEntries = options.maxIdleEntries ?? this.maxIdleEntries;
    const nextBytes = options.maxIdleBytes ?? this.maxIdleBytes;
    if (!Number.isInteger(nextEntries) || nextEntries < 0 || !Number.isFinite(nextBytes) || nextBytes < 0) {
      throw new RangeError('环境源缓存预算必须为有限非负数，条目数必须为整数。');
    }
    this.maxIdleEntries = nextEntries;
    this.maxIdleBytes = Math.floor(nextBytes);
    if (!this.disposed) {
      this.evictIdleToBudget();
    }
  }

  /** 绑定或解绑全局 VRAM 预算账本，并自动订阅超限压力回调以回收空闲环境容器。 */
  attachVramBudgetLedger(ledger: VramBudgetLedger | null): void {
    if (this.vramLedger === ledger) return;
    if (this.unsubscribeVramPressure) {
      this.unsubscribeVramPressure();
      this.unsubscribeVramPressure = null;
    }
    if (this.vramLedger) {
      for (const key of this.entries.keys()) {
        this.vramLedger.remove(this.toLedgerKey(key));
      }
    }
    this.vramLedger = ledger;
    if (!ledger || this.disposed) return;

    for (const entry of this.entries.values()) {
      if (entry.container && !entry.disposed) {
        this.syncEntryToLedger(entry);
      }
    }
    this.unsubscribeVramPressure = ledger.onPressure((event) => {
      if (this.disposed) return;
      const targetBytesToFree = Math.max(event.excessHardBytes, event.excessSoftBytes);
      if (targetBytesToFree > 0) {
        this.evictIdleToBudget({ targetBytesToFree });
      }
    });
  }

  getMetrics() {
    let activeEntries = 0;
    let idleEntries = 0;
    let estimatedBytes = 0;
    let activeBytes = 0;
    let activeGeometryBytes = 0;
    let activeTextureBytes = 0;
    let idleBytes = 0;
    for (const entry of this.entries.values()) {
      if (entry.disposed) continue;
      estimatedBytes += entry.estimatedBytes;
      if (entry.referenceCount > 0) {
        activeEntries += 1;
        activeBytes += entry.estimatedBytes;
        activeGeometryBytes += entry.geometryBytes;
        activeTextureBytes += entry.textureBytes;
      } else if (entry.container) {
        idleEntries += 1;
        idleBytes += entry.estimatedBytes;
      }
    }
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.entries.size,
      cloneCount: this.cloneCount,
      cloneMs: this.cloneMs,
      activeEntries,
      idleEntries,
      estimatedBytes,
      activeBytes,
      activeGeometryBytes,
      activeTextureBytes,
      idleBytes,
      maxIdleEntries: this.maxIdleEntries,
      maxIdleBytes: this.maxIdleBytes,
      evictedCount: this.evictedCount,
      evictedBytes: this.evictedBytes,
    };
  }

  /**
   * 仅按 LRU 顺序淘汰 referenceCount === 0 的空闲环境源容器。
   * 严格遵守租约守门：绝不销毁任何正在被工作副本使用的源容器。
   */
  evictIdleToBudget(options: EnvironmentCacheEvictOptions = {}): EnvironmentCacheEvictionResult {
    const entryLimit = options.maxIdleEntries !== undefined
      ? Math.max(0, Math.floor(options.maxIdleEntries))
      : this.maxIdleEntries;
    const byteLimit = options.maxIdleBytes !== undefined
      ? Math.max(0, Math.floor(options.maxIdleBytes))
      : this.maxIdleBytes;
    const targetBytesToFree = options.targetBytesToFree !== undefined && Number.isFinite(options.targetBytesToFree)
      ? Math.max(0, Math.ceil(options.targetBytesToFree))
      : 0;

    const idleEntries = [...this.entries.entries()]
      .filter(([, entry]) => entry.referenceCount === 0 && !entry.disposed && entry.container !== null)
      .sort((left, right) => left[1].idleOrder - right[1].idleOrder);

    let remainingIdleEntries = idleEntries.length;
    let remainingIdleBytes = idleEntries.reduce((total, [, entry]) => total + entry.estimatedBytes, 0);
    let evictedCount = 0;
    let evictedBytes = 0;
    const evictedKeys: string[] = [];

    for (const [key, entry] of idleEntries) {
      const needsPressureTrim = targetBytesToFree > 0 && evictedBytes < targetBytesToFree;
      const exceedsBudget = remainingIdleEntries > entryLimit || remainingIdleBytes > byteLimit;
      if (!needsPressureTrim && !exceedsBudget) break;

      this.entries.delete(key);
      const freedBytes = entry.estimatedBytes;
      this.disposeSourceEntry(key, entry);
      evictedCount += 1;
      evictedBytes += freedBytes;
      evictedKeys.push(key);
      remainingIdleEntries -= 1;
      remainingIdleBytes = Math.max(0, remainingIdleBytes - freedBytes);
    }

    this.evictedCount += evictedCount;
    this.evictedBytes += evictedBytes;

    return {
      evictedCount,
      evictedBytes,
      evictedKeys,
      remainingIdleEntries,
      remainingIdleBytes,
    };
  }

  /**
   * 取得可加入场景的环境工作容器。
   * 同源并发请求共享一次解析；工作副本持有源容器租约，直到工作副本 dispose 后源容器才进入空闲池。
   */
  async acquireWorkingContainer(
    options: AcquireEnvironmentWorkingContainerOptions,
  ): Promise<AssetContainer> {
    if (this.disposed) throw new Error('环境资源缓存已释放，无法加载环境模型。');
    const entry = this.acquireSource(options);
    const waitToken = beginSceneAssetTrace(
      options.trace,
      'templateWait',
      entry.sourceRef ? { links: [entry.sourceRef] } : undefined,
    );
    let source: AssetContainer;
    try {
      source = await entry.promise;
      waitToken?.end();
    } catch (error) {
      waitToken?.end('error', 'operation-failed');
      this.releaseSourceReference(options.cacheKey, entry);
      throw error;
    }

    if (this.disposed || entry.disposed) {
      this.releaseSourceReference(options.cacheKey, entry);
      throw new Error('环境源容器在创建工作副本前已失效。');
    }

    const cloneToken = beginSceneAssetTrace(options.trace, 'environmentClone');
    const startedAt = performance.now();
    let failed = true;
    try {
      const working = createWorkingContainer(options.scene, source);
      this.cloneCount += 1;
      this.cloneMs += performance.now() - startedAt;
      failed = false;

      // 将源租约归还绑定到工作副本 dispose，不改变调用方接口契约并严格守门 referenceCount === 0。
      const originalDispose = working.dispose.bind(working);
      let leaseReleased = false;
      working.dispose = () => {
        try {
          originalDispose();
        } finally {
          if (!leaseReleased) {
            leaseReleased = true;
            this.releaseSourceReference(options.cacheKey, entry);
          }
        }
      };
      return working;
    } catch (error) {
      this.releaseSourceReference(options.cacheKey, entry);
      throw error;
    } finally {
      const endedAtMs = performance.now();
      cloneToken?.end(failed ? 'error' : 'ok', failed ? 'operation-failed' : undefined);
      try {
        options.onClone?.(endedAtMs - startedAt, failed, { startedAtMs: startedAt, endedAtMs });
      } catch (error) {
        console.warn('[Scene load] 环境克隆计时观察器失败。', error);
      }
    }
  }

  /**
   * 释放缓存入口。
   * 空闲源容器立即释放；仍被活跃工作副本租用的源容器延迟到最后一个工作副本 dispose 时释放（守门 R6）。
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.unsubscribeVramPressure) {
      this.unsubscribeVramPressure();
      this.unsubscribeVramPressure = null;
    }
    for (const [key, entry] of this.entries) {
      if (!entry.container || entry.referenceCount === 0) {
        this.disposeSourceEntry(key, entry);
      } else {
        this.vramLedger?.remove(this.toLedgerKey(key));
      }
    }
    this.entries.clear();
    this.vramLedger = null;
  }

  private acquireSource(
    options: AcquireEnvironmentWorkingContainerOptions,
  ): CachedEnvironmentSource {
    const cached = this.entries.get(options.cacheKey);
    if (cached && !cached.disposed) {
      this.hits += 1;
      cached.referenceCount += 1;
      cached.lastUsedAt = Date.now();
      if (cached.container) {
        this.syncEntryToLedger(cached);
      }
      return cached;
    }

    this.misses += 1;
    const sourceToken = beginSceneAssetTrace(options.trace, 'modelAcquire');
    const entry: CachedEnvironmentSource = {
      cacheKey: options.cacheKey,
      promise: Promise.resolve(null as unknown as AssetContainer),
      container: null,
      referenceCount: 1,
      estimatedBytes: 0,
      geometryBytes: 0,
      textureBytes: 0,
      idleOrder: 0,
      lastUsedAt: Date.now(),
      disposed: false,
      sourceRef: sourceToken?.ref ?? null,
    };

    entry.promise = Promise.resolve().then(async () => {
      try {
        const container = await options.loadSource();
        if (this.disposed || entry.disposed || this.entries.get(options.cacheKey) !== entry) {
          container.dispose();
          throw new Error('环境源容器在解析完成前已失效。');
        }
        if (this.customEstimator) {
          const customBytes = this.customEstimator(container);
          entry.estimatedBytes = Number.isFinite(customBytes) && customBytes >= 0
            ? Math.ceil(customBytes)
            : 0;
          entry.geometryBytes = entry.estimatedBytes;
          entry.textureBytes = 0;
        } else {
          const { estimateAssetContainerVramBreakdown } = await loadVramEstimatorModule();
          if (this.disposed || entry.disposed || this.entries.get(options.cacheKey) !== entry) {
            container.dispose();
            throw new Error('环境源容器在解析完成前已失效。');
          }
          const breakdown = estimateAssetContainerVramBreakdown(container);
          entry.geometryBytes = breakdown.geometryBytes;
          entry.textureBytes = breakdown.textureBytes;
          entry.estimatedBytes = breakdown.totalBytes;
        }
        entry.container = container;
        this.syncEntryToLedger(entry);
        if (entry.referenceCount === 0) {
          entry.idleOrder = ++this.idleOrder;
          this.evictIdleToBudget();
        }
        sourceToken?.end();
        return container;
      } catch (error) {
        sourceToken?.end('error', 'operation-failed');
        if (this.entries.get(options.cacheKey) === entry) {
          this.entries.delete(options.cacheKey);
        }
        this.vramLedger?.remove(this.toLedgerKey(options.cacheKey));
        throw error;
      }
    });

    this.entries.set(options.cacheKey, entry);
    return entry;
  }

  private releaseSourceReference(cacheKey: string, entry: CachedEnvironmentSource): void {
    if (entry.referenceCount > 0) {
      entry.referenceCount -= 1;
    }
    if (entry.disposed) return;

    if (entry.referenceCount > 0) {
      if (entry.container) {
        this.syncEntryToLedger(entry);
      }
      return;
    }

    if (this.disposed || !entry.container || this.entries.get(cacheKey) !== entry) {
      if (this.entries.get(cacheKey) === entry) {
        this.entries.delete(cacheKey);
      }
      this.disposeSourceEntry(cacheKey, entry);
      return;
    }

    entry.idleOrder = ++this.idleOrder;
    entry.lastUsedAt = Date.now();
    this.syncEntryToLedger(entry);
    this.evictIdleToBudget();
  }

  private disposeSourceEntry(cacheKey: string, entry: CachedEnvironmentSource): void {
    if (entry.disposed) return;
    entry.disposed = true;
    this.vramLedger?.remove(this.toLedgerKey(cacheKey));
    const container = entry.container;
    entry.container = null;
    container?.dispose();
  }

  private toLedgerKey(cacheKey: string): string {
    return `${this.ledgerKeyPrefix}${cacheKey}`;
  }

  private syncEntryToLedger(entry: CachedEnvironmentSource): void {
    if (!this.vramLedger || entry.disposed) return;
    this.vramLedger.record({
      resourceKey: this.toLedgerKey(entry.cacheKey),
      category: 'environment',
      label: entry.cacheKey,
      bytes: entry.estimatedBytes,
      referenceCount: entry.referenceCount,
    });
  }
}

/** 从源容器克隆一套独立节点和材质，并移出场景，交给现有 addToScene 事务。 */
function createWorkingContainer(scene: Scene, source: AssetContainer): AssetContainer {
  const sourceMeshes = [...source.meshes];
  const removeCloneObservers: Array<() => void> = [];
  try {
    for (const mesh of new Set(sourceMeshes)) {
      if (!(mesh instanceof Mesh) || hasVertexDeformation(mesh)) continue;
      const observer = mesh.onClonedObservable.add((clone) => {
        if (!(clone instanceof Mesh) || clone === mesh || hasVertexDeformation(clone)) return;
        // Babylon clone 已计算好包围盒，但会为完整 POSITION 再保留 Vector3[]。
        // 静态环境按每个 clone 立即释放这份可重建缓存，避免共享 VB 被大量 primitive 展开占满主堆。
        if (clone._internalAbstractMeshDataInfo !== mesh._internalAbstractMeshDataInfo) {
          clone._internalAbstractMeshDataInfo._positions = null;
        }
      });
      removeCloneObservers.push(() => {
        mesh.onClonedObservable.remove(observer);
      });
    }
    try {
      const instantiated = source.instantiateModelsToScene(
        (sourceName) => sourceName,
        true,
        { doNotInstantiate: true },
      );
      const working = harvestInstantiatedEntries(scene, instantiated);
      const sourceMeshSet = new Set(sourceMeshes);
      const harvestedSourceMeshes = working.meshes.some((mesh) => sourceMeshSet.has(mesh));
      if (working.meshes.length > 0 && !harvestedSourceMeshes) {
        working.removeAllFromScene();
        return working;
      }
      if (!harvestedSourceMeshes) instantiated.dispose();
    } catch {
      // NullEngine 或手搓测试容器可能无法实例化，回退到逐网格克隆。
    }
    return cloneSourceMeshes(scene, sourceMeshes);
  } finally {
    for (const remove of removeCloneObservers) remove();
  }
}

/** 骨骼、形变及顶点烘焙动画仍保留 Babylon 原本的位置缓存行为。 */
function hasVertexDeformation(mesh: Mesh): boolean {
  return Boolean(mesh.skeleton || mesh.morphTargetManager || mesh.bakedVertexAnimationManager);
}

/** 把 instantiateModelsToScene 产生的克隆节点收进独立 AssetContainer。 */
function harvestInstantiatedEntries(
  scene: Scene,
  instantiated: {
    rootNodes: Node[];
    skeletons: AssetContainer['skeletons'];
    animationGroups: AssetContainer['animationGroups'];
  },
): AssetContainer {
  const working = new AssetContainer(scene);
  const visited = new Set<Node>();

  const visit = (node: Node): void => {
    if (visited.has(node)) return;
    visited.add(node);
    if (node instanceof AbstractMesh) working.meshes.push(node);
    else if (node instanceof TransformNode) working.transformNodes.push(node);
    else if (node instanceof Camera) working.cameras.push(node);
    else if (node instanceof Light) working.lights.push(node);
    for (const child of node.getChildren()) visit(child);
  };

  for (const root of instantiated.rootNodes) {
    working.rootNodes.push(root);
    visit(root);
  }

  const materials = new Set<Material>();
  for (const mesh of working.meshes) {
    if (mesh.material) collectMaterials(mesh.material, materials);
    if (mesh.skeleton && !working.skeletons.includes(mesh.skeleton)) {
      working.skeletons.push(mesh.skeleton);
    }
  }
  for (const skeleton of instantiated.skeletons) {
    if (!working.skeletons.includes(skeleton)) working.skeletons.push(skeleton);
  }
  working.materials.push(...materials);
  working.animationGroups.push(...instantiated.animationGroups);
  return working;
}

/** NullEngine 测试容器可能无法走 instantiateModelsToScene，回退到逐网格克隆。 */
function cloneSourceMeshes(scene: Scene, sourceMeshes: readonly AbstractMesh[]): AssetContainer {
  const working = new AssetContainer(scene);
  for (const mesh of sourceMeshes) {
    const cloned = mesh.clone(mesh.name, null, false);
    if (!cloned) continue;
    if (mesh.material) {
      const clonedMaterial = mesh.material.clone(`${mesh.material.name}-clone`);
      if (clonedMaterial) cloned.material = clonedMaterial;
    }
    if (cloned.getScene() === scene) scene.removeMesh(cloned, true);
    if (cloned.material && cloned.material.getScene() === scene) {
      scene.removeMaterial(cloned.material);
    }
    working.meshes.push(cloned);
    working.rootNodes.push(cloned);
    if (cloned.material) working.materials.push(cloned.material);
  }
  if (working.meshes.length === 0) {
    throw new Error('环境源容器克隆失败：没有可渲染网格。');
  }
  return working;
}

/** 收集网格材质及其子材质，供工作副本独立幽灵显示。 */
function collectMaterials(material: Material, materials: Set<Material>): void {
  materials.add(material);
  const subMaterials = (material as Material & { subMaterials?: Array<Material | null> }).subMaterials;
  if (!Array.isArray(subMaterials)) return;
  for (const subMaterial of subMaterials) {
    if (subMaterial) materials.add(subMaterial);
  }
}
