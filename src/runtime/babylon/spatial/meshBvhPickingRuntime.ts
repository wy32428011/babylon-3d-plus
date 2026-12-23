import { Ray } from '@babylonjs/core/Culling/ray.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { Vector3Data } from '../../../editor/model/math.ts';
import {
  HybridGpuPickingController,
  type HybridGpuPickingMetrics,
  type HybridGpuPickingOptions,
  type StaticBatchPickResolver,
} from '../HybridGpuPickingController.ts';
import {
  MeshBvhCache,
  createMeshBvhRaycastHit,
  extractMeshTriangleGeometry,
  isMeshEligibleForBvh,
  type MeshBvhCacheMetrics,
} from './MeshBvh.ts';
import { MeshBvhWorkerClient } from './meshBvhWorkerClient.ts';

export type DetailedScenePickHit = {
  readonly entityId: string;
  readonly distance: number;
  readonly precise: boolean;
  readonly source: 'gpu' | 'cpu';
  readonly pickedPoint: Vector3Data | null;
  readonly faceId: number | null;
  readonly thinInstanceIndex: number | null;
  readonly pickedMesh: AbstractMesh | null;
};

export type MeshBvhPickingMetrics = {
  readonly enabled: boolean;
  readonly minTriangles: number;
  readonly singleMeshRaycastCount: number;
  readonly cpuAcceleratedMeshCount: number;
  readonly cache: MeshBvhCacheMetrics;
};

export type SingleMeshLocalRaycastResult = {
  readonly distance: number;
  readonly faceId: number | null;
  readonly pickedPoint: Vector3Data;
  readonly usedBvh: boolean;
};

export type MeshBvhPickingHost = {
  readonly scene: Scene;
  readonly collectPickableMeshes: (
    mode: 'editable' | 'runtime-model',
    isCandidate: (entityId: string) => boolean,
  ) => AbstractMesh[];
  readonly createCandidatePredicate: (
    mode: 'editable' | 'runtime-model',
  ) => (entityId: string) => boolean;
  readonly readEntityIdFromMesh: (
    mesh: AbstractMesh | null,
    thinInstanceIndex?: number | null,
    faceId?: number | null,
  ) => string | null;
  readonly resolveStaticBatchEntityId: (mesh: AbstractMesh, faceId: number) => string | null;
  readonly fallbackCpuPickDetailed: (
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
    mode: 'editable' | 'runtime-model',
  ) => DetailedScenePickHit | null;
};

export type MeshBvhPickingRuntimeInit = {
  readonly hybridGpuPickingOptions?: HybridGpuPickingOptions;
  readonly hybridGpuPickingEnabled: boolean;
  readonly meshBvhPickingEnabled: boolean;
  readonly meshBvhMinTriangles: number;
};

/**
 * 动态按需加载的 GPU + MeshBvh 交互拾取运行时（随 MeshBvh 拆出 Viewer 首屏主包）：
 * - 统一托管 HybridGpuPickingController、MeshBvhCache、MeshBvhWorkerClient 与零 GC 临时工作区；
 * - 仅在启用 GPU Picking / MeshBvh 或调用异步精确拾取/预热接口时由主控制器按需加载；
 * - 释放时彻底清理 BVH 缓存、GPU 拾取器与 Worker。
 */
export class MeshBvhPickingRuntime {
  private readonly host: MeshBvhPickingHost;
  private readonly hybridGpuPicking: HybridGpuPickingController;
  private readonly meshBvhCache: MeshBvhCache;
  private meshBvhWorkerClient: MeshBvhWorkerClient | null = null;

  private meshBvhPickingEnabled: boolean;
  private meshBvhMinTriangles: number;
  private singleMeshRaycastCount = 0;
  private cpuAcceleratedMeshCount = 0;
  private disposed = false;

  private readonly reusableBvhHit = createMeshBvhRaycastHit();
  private readonly reusableLocalRay = new Ray(Vector3.Zero(), Vector3.Forward(), 0);
  private readonly reusableThinMatrix = Matrix.Identity();
  private readonly reusableCombinedWorld = Matrix.Identity();
  private readonly reusableInverseWorld = Matrix.Identity();
  private readonly reusableLocalHitPoint = Vector3.Zero();
  private readonly reusableWorldHitPoint = Vector3.Zero();

  constructor(host: MeshBvhPickingHost, init: MeshBvhPickingRuntimeInit) {
    this.host = host;
    this.meshBvhPickingEnabled = init.meshBvhPickingEnabled;
    this.meshBvhMinTriangles = Math.max(1, Math.floor(init.meshBvhMinTriangles));
    this.meshBvhCache = new MeshBvhCache({ minTriangles: this.meshBvhMinTriangles });
    this.hybridGpuPicking = new HybridGpuPickingController(host.scene, {
      ...init.hybridGpuPickingOptions,
      staticBatchPickResolver: (mesh, faceId) => this.host.resolveStaticBatchEntityId(mesh, faceId),
      raycastStaticBatchFaceId: (mesh, x, y) => this.raycastSingleMeshAtCanvasCoords(mesh, x, y, null, 1)?.faceId ?? null,
    });
    this.hybridGpuPicking.setEnabled(init.hybridGpuPickingEnabled);
  }

  setHybridGpuPickingEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.hybridGpuPicking.setEnabled(enabled);
  }

  getHybridGpuPickingMetrics(): Readonly<HybridGpuPickingMetrics> {
    return this.hybridGpuPicking.getMetrics();
  }

  invalidateGpuPickingList(): void {
    this.hybridGpuPicking.invalidatePickingList();
  }

  setStaticBatchPickResolver(_resolver: StaticBatchPickResolver | null): void {
    this.hybridGpuPicking.invalidatePickingList();
  }

  setMeshBvhPickingEnabled(enabled: boolean, minTriangles?: number): void {
    if (this.disposed) return;
    this.meshBvhPickingEnabled = Boolean(enabled);
    if (typeof minTriangles === 'number' && Number.isFinite(minTriangles)) {
      this.meshBvhMinTriangles = Math.max(1, Math.floor(minTriangles));
    }
  }

  getMeshBvhPickingMetrics(): MeshBvhPickingMetrics {
    return {
      enabled: this.meshBvhPickingEnabled,
      minTriangles: this.meshBvhMinTriangles,
      singleMeshRaycastCount: this.singleMeshRaycastCount,
      cpuAcceleratedMeshCount: this.cpuAcceleratedMeshCount,
      cache: this.meshBvhCache.getMetrics(),
    };
  }

  async prewarmMeshBvhAsync(
    meshes?: readonly AbstractMesh[],
    signal?: AbortSignal,
  ): Promise<{ built: number; skipped: number }> {
    if (this.disposed || signal?.aborted) return { built: 0, skipped: 0 };
    if (!this.meshBvhWorkerClient) {
      this.meshBvhWorkerClient = new MeshBvhWorkerClient();
    }
    const targets = meshes ?? this.host.scene.meshes;
    let built = 0;
    let skipped = 0;

    for (const mesh of targets) {
      if (this.disposed || signal?.aborted) break;
      if (!isMeshEligibleForBvh(mesh) || this.meshBvhCache.getCached(mesh)) {
        skipped += 1;
        continue;
      }
      const extracted = extractMeshTriangleGeometry(mesh);
      if (!extracted || extracted.triangleCount < this.meshBvhMinTriangles) {
        skipped += 1;
        continue;
      }
      try {
        const bvh = await this.meshBvhWorkerClient.buildAsync(
          extracted.positions,
          extracted.indices,
          { signal },
        );
        if (this.meshBvhCache.setBuilt(mesh, bvh, extracted.signature, true)) {
          built += 1;
        } else {
          skipped += 1;
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') break;
        skipped += 1;
      }
    }

    return { built, skipped };
  }

  async pickEntityIdAtCanvasPointAsync(
    point: { x: number; y: number },
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
    mode: 'editable' | 'runtime-model',
  ): Promise<string | null> {
    const isCandidate = this.host.createCandidatePredicate(mode);
    const { result } = await this.hybridGpuPicking.pickAsync(point.x, point.y, {
      collectPickableMeshes: () => this.host.collectPickableMeshes(mode, isCandidate),
      resolveHit: (mesh, thinInstanceIndex, faceId = null, staticBatchEntityId = null) => {
        const entityId = staticBatchEntityId ?? this.host.readEntityIdFromMesh(mesh, thinInstanceIndex, faceId);
        return entityId && isCandidate(entityId) ? entityId : null;
      },
      resolveStaticBatchHit: (_mesh, entityId) => (isCandidate(entityId) ? entityId : null),
      fallbackCpuPick: () => this.host.fallbackCpuPickDetailed(clientX, clientY, canvas, mode)?.entityId ?? null,
    });
    return result;
  }

  async pickDetailedAtCanvasPointAsync(
    point: { x: number; y: number },
    clientX: number,
    clientY: number,
    canvas: HTMLCanvasElement,
    mode: 'editable' | 'runtime-model',
  ): Promise<DetailedScenePickHit | null> {
    const isCandidate = this.host.createCandidatePredicate(mode);
    let cachedSingleMeshHit: {
      mesh: AbstractMesh;
      thinInstanceIndex: number | null;
      hit: SingleMeshLocalRaycastResult;
    } | null = null;

    const raycastTargetMesh = (
      mesh: AbstractMesh,
      x: number,
      y: number,
      thinInstanceIndex: number | null,
    ): SingleMeshLocalRaycastResult | null => {
      if (
        cachedSingleMeshHit
        && cachedSingleMeshHit.mesh === mesh
        && cachedSingleMeshHit.thinInstanceIndex === thinInstanceIndex
      ) {
        return cachedSingleMeshHit.hit;
      }
      const hit = this.raycastSingleMeshAtCanvasCoords(mesh, x, y, thinInstanceIndex, 1);
      if (hit) {
        cachedSingleMeshHit = { mesh, thinInstanceIndex, hit };
      }
      return hit;
    };

    const { result } = await this.hybridGpuPicking.pickAsync<DetailedScenePickHit>(point.x, point.y, {
      collectPickableMeshes: () => this.host.collectPickableMeshes(mode, isCandidate),
      raycastStaticBatchFaceId: (mesh, x, y) => raycastTargetMesh(mesh, x, y, null)?.faceId ?? null,
      resolveStaticBatchHit: (mesh, entityId, faceId) => {
        if (!isCandidate(entityId)) return null;
        const localHit = raycastTargetMesh(mesh, point.x, point.y, null);
        if (!localHit) return null;
        return {
          entityId,
          distance: localHit.distance,
          precise: true,
          source: 'gpu',
          pickedPoint: localHit.pickedPoint,
          faceId: localHit.faceId ?? faceId,
          thinInstanceIndex: null,
          pickedMesh: mesh,
        };
      },
      resolveHit: (mesh, thinInstanceIndex, faceId = null, staticBatchEntityId = null) => {
        const entityId = staticBatchEntityId ?? this.host.readEntityIdFromMesh(mesh, thinInstanceIndex, faceId);
        if (!entityId || !isCandidate(entityId)) return null;
        const localHit = raycastTargetMesh(mesh, point.x, point.y, thinInstanceIndex);
        if (!localHit) return null;
        return {
          entityId,
          distance: localHit.distance,
          precise: true,
          source: 'gpu',
          pickedPoint: localHit.pickedPoint,
          faceId: localHit.faceId ?? faceId,
          thinInstanceIndex,
          pickedMesh: mesh,
        };
      },
      fallbackCpuPick: () => this.host.fallbackCpuPickDetailed(clientX, clientY, canvas, mode),
    });

    return result;
  }

  /** 对静态高模候选执行世界 AABB 粗筛 + MeshBvh 局部求交，返回被 BVH 接管的网格 ID 集与最近命中。 */
  pickHighPolyBvhMeshes(
    point: { x: number; y: number },
    mode: 'editable' | 'runtime-model',
    isCandidate: (entityId: string) => boolean,
  ): { acceleratedMeshIds: Set<number>; bestHit: DetailedScenePickHit | null } {
    const acceleratedMeshIds = new Set<number>();
    const camera = this.host.scene.cameraToUseForPointers ?? this.host.scene.activeCamera;
    if (this.disposed || !this.meshBvhPickingEnabled || !camera) {
      return { acceleratedMeshIds, bestHit: null };
    }

    const worldRay = this.host.scene.createPickingRay(point.x, point.y, Matrix.Identity(), camera);
    const candidates = this.host.collectPickableMeshes(mode, isCandidate);
    let bestHit: DetailedScenePickHit | null = null;

    for (const mesh of candidates) {
      if (mesh.hasThinInstances || !isMeshEligibleForBvh(mesh)) continue;
      const totalIndices = mesh.getTotalIndices();
      const triCount = totalIndices > 0
        ? Math.floor(totalIndices / 3)
        : Math.floor(mesh.getTotalVertices() / 3);
      if (triCount < this.meshBvhMinTriangles) continue;
      acceleratedMeshIds.add(mesh.uniqueId);

      mesh.computeWorldMatrix(false);
      const boundingInfo = mesh.getBoundingInfo();
      if (!worldRay.intersectsBox(boundingInfo.boundingBox)) continue;

      const localHit = this.raycastSingleMeshWithWorldRay(
        mesh,
        worldRay,
        null,
        this.meshBvhMinTriangles,
      );
      if (!localHit) continue;
      if (localHit.usedBvh) this.cpuAcceleratedMeshCount += 1;

      const entityId = this.host.readEntityIdFromMesh(mesh, null, localHit.faceId);
      if (!entityId || !isCandidate(entityId)) continue;
      if (!bestHit || localHit.distance < bestHit.distance) {
        bestHit = {
          entityId,
          distance: localHit.distance,
          precise: true,
          source: 'cpu',
          pickedPoint: localHit.pickedPoint,
          faceId: localHit.faceId,
          thinInstanceIndex: null,
          pickedMesh: mesh,
        };
      }
    }

    return { acceleratedMeshIds, bestHit };
  }

  /** 仅对指定单个网格执行局部射线求交（优先走 MeshBvh，不适合 BVH 时回退该单网格原生 intersects）。 */
  raycastSingleMeshWithWorldRay(
    mesh: AbstractMesh,
    worldRay: Ray,
    thinInstanceIndex: number | null = null,
    bvhMinTriangles = 1,
  ): SingleMeshLocalRaycastResult | null {
    if (this.disposed || mesh.isDisposed()) return null;
    const worldMatrix = this.resolveMeshWorldMatrixForRaycast(mesh, thinInstanceIndex);
    if (!worldMatrix) return null;

    this.singleMeshRaycastCount += 1;
    worldMatrix.invertToRef(this.reusableInverseWorld);
    Ray.TransformToRef(worldRay, this.reusableInverseWorld, this.reusableLocalRay);

    const lo = this.reusableLocalRay.origin;
    const ld = this.reusableLocalRay.direction;
    if (
      !Number.isFinite(lo.x)
      || !Number.isFinite(lo.y)
      || !Number.isFinite(lo.z)
      || !Number.isFinite(ld.x)
      || !Number.isFinite(ld.y)
      || !Number.isFinite(ld.z)
      || (ld.x === 0 && ld.y === 0 && ld.z === 0)
    ) {
      return null;
    }

    const bvh = this.meshBvhCache.getOrBuild(mesh, bvhMinTriangles);
    if (bvh) {
      const hit = bvh.raycastFirst(
        lo.x,
        lo.y,
        lo.z,
        ld.x,
        ld.y,
        ld.z,
        this.reusableLocalRay.length,
        this.reusableBvhHit,
        { epsilon: this.reusableLocalRay.epsilon },
      );
      if (!hit) return null;
      this.reusableLocalHitPoint.set(hit.pointX, hit.pointY, hit.pointZ);
      Vector3.TransformCoordinatesToRef(
        this.reusableLocalHitPoint,
        worldMatrix,
        this.reusableWorldHitPoint,
      );
      const distance = Vector3.Distance(worldRay.origin, this.reusableWorldHitPoint);
      return {
        distance,
        faceId: hit.faceId,
        pickedPoint: {
          x: this.reusableWorldHitPoint.x,
          y: this.reusableWorldHitPoint.y,
          z: this.reusableWorldHitPoint.z,
        },
        usedBvh: true,
      };
    }

    const nativeHit = mesh.intersects(
      this.reusableLocalRay,
      false,
      undefined,
      false,
      worldMatrix,
      true,
    );
    if (!nativeHit?.hit || !nativeHit.pickedPoint) return null;
    return {
      distance: nativeHit.distance,
      faceId: typeof nativeHit.faceId === 'number' && nativeHit.faceId >= 0 ? nativeHit.faceId : null,
      pickedPoint: {
        x: nativeHit.pickedPoint.x,
        y: nativeHit.pickedPoint.y,
        z: nativeHit.pickedPoint.z,
      },
      usedBvh: false,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.meshBvhPickingEnabled = false;
    this.hybridGpuPicking.dispose();
    this.meshBvhCache.dispose();
    if (this.meshBvhWorkerClient) {
      this.meshBvhWorkerClient.dispose();
      this.meshBvhWorkerClient = null;
    }
  }

  private raycastSingleMeshAtCanvasCoords(
    mesh: AbstractMesh,
    canvasX: number,
    canvasY: number,
    thinInstanceIndex: number | null = null,
    bvhMinTriangles = 1,
  ): SingleMeshLocalRaycastResult | null {
    const camera = this.host.scene.cameraToUseForPointers ?? this.host.scene.activeCamera;
    if (!camera || mesh.isDisposed()) return null;
    const worldRay = this.host.scene.createPickingRay(canvasX, canvasY, Matrix.Identity(), camera);
    return this.raycastSingleMeshWithWorldRay(mesh, worldRay, thinInstanceIndex, bvhMinTriangles);
  }

  private resolveMeshWorldMatrixForRaycast(
    mesh: AbstractMesh,
    thinInstanceIndex: number | null,
  ): Matrix | null {
    const meshWorld = mesh.getWorldMatrix();
    if (thinInstanceIndex === null || thinInstanceIndex < 0 || !mesh.hasThinInstances) {
      return meshWorld;
    }
    const thinStorage = (mesh as unknown as {
      _thinInstanceDataStorage?: { matrixData?: Float32Array | null };
    })._thinInstanceDataStorage;
    const matrixData = thinStorage?.matrixData;
    const offset = thinInstanceIndex * 16;
    if (matrixData && offset + 16 <= matrixData.length) {
      Matrix.FromArrayToRef(matrixData, offset, this.reusableThinMatrix);
      this.reusableThinMatrix.multiplyToRef(meshWorld, this.reusableCombinedWorld);
      return this.reusableCombinedWorld;
    }
    const getMatrices = (mesh as unknown as {
      thinInstanceGetWorldMatrices?: () => Matrix[];
    }).thinInstanceGetWorldMatrices;
    if (typeof getMatrices === 'function') {
      const instanceMatrix = getMatrices.call(mesh)[thinInstanceIndex];
      if (instanceMatrix) {
        instanceMatrix.multiplyToRef(meshWorld, this.reusableCombinedWorld);
        return this.reusableCombinedWorld;
      }
    }
    return null;
  }
}
