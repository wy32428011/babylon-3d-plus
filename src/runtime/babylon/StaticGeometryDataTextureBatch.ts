import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import type { AbstractMesh, Material, Observer, Scene } from '@babylonjs/core';
import {
  STATIC_BATCH_MAX_SLOT_LIMIT,
  STATIC_BATCH_MAX_SLOTS,
  STATIC_BATCH_SLOT_ATTRIBUTE,
  StaticBatchDataTexturePlugin,
} from './StaticBatchDataTexturePlugin.ts';
import {
  STATIC_MERGE_MAX_INDICES,
  STATIC_MERGE_MAX_VERTICES,
  STATIC_MERGE_VERTEX_KINDS,
} from './thinInstanceBatchTypes.ts';
import { transformVertexDataPreservingNormals } from './thinInstanceStaticGeometry.ts';
import { withNewMaterialDirtyGuard } from './withNewMaterialDirtyGuard.ts';

export type StaticDtxBatchPart = {
  entityId: string;
  mesh: Mesh;
};

export type StaticDtxFaceRange = {
  faceStart: number;
  faceEnd: number;
  entityId: string;
  slot: number;
  sourceMesh: Mesh;
};

export type StaticDtxPickResult = {
  entityId: string;
  slot: number;
  sourceMesh: Mesh;
};

export type StaticGeometryDataTextureBatchOptions = {
  namePrefix?: string;
  maxVertices?: number;
  maxIndices?: number;
  maxSlots?: number;
  metadata?: Record<string, unknown>;
};

type BatchChunk = {
  mesh: Mesh;
  material: PBRMaterial | StandardMaterial;
  plugin: StaticBatchDataTexturePlugin;
  faceRanges: StaticDtxFaceRange[];
  entitySlots: Map<string, number>;
  entitySources: Map<string, Mesh>;
  entityPickable: Map<string, boolean>;
};

const EXCLUDED_STATIC_ATTRIBUTES = new Set([
  'world0',
  'world1',
  'world2',
  'world3',
  'instanceSelectionId',
  STATIC_BATCH_SLOT_ATTRIBUTE,
]);

/** 从 mesh.metadata 安全读取挂载的 StaticGeometryDataTextureBatch。 */
export function readStaticDtxBatchFromMesh(
  mesh: AbstractMesh | null | undefined,
): StaticGeometryDataTextureBatch | null {
  const candidate: unknown = mesh?.metadata?.staticDtxBatch;
  return candidate instanceof StaticGeometryDataTextureBatch ? candidate : null;
}

/**
 * 将同材质但几何形状不同的静态单例 Mesh 烘焙至世界空间并合并为 VBO 大网格，
 * 配合片元着色器 Data Texture 实现零重建的逐实体显隐、色调与高亮切换，
 * 并通过连续三角区间二分查找支持 faceId -> entityId 精确反查。
 */
export class StaticGeometryDataTextureBatch {
  public readonly meshes: Mesh[];
  private readonly chunks: BatchChunk[];
  private readonly allEntityIds: string[];
  private disposed = false;

  private constructor(chunks: BatchChunk[]) {
    this.chunks = chunks;
    this.meshes = chunks.map((chunk) => chunk.mesh);
    const idSet = new Set<string>();
    for (const chunk of chunks) {
      for (const entityId of chunk.entitySlots.keys()) idSet.add(entityId);
    }
    this.allEntityIds = [...idSet];
  }

  /** 根据输入静态部件构建一个或多个合批载体；合法部件少于 2 个时返回 null。 */
  static create(
    scene: Scene,
    parts: readonly StaticDtxBatchPart[],
    options: StaticGeometryDataTextureBatchOptions = {},
  ): StaticGeometryDataTextureBatch | null {
    if (scene.isDisposed || parts.length < 2) return null;
    const maxVertices = Math.max(3, Math.min(STATIC_MERGE_MAX_VERTICES, options.maxVertices ?? STATIC_MERGE_MAX_VERTICES));
    const maxIndices = Math.max(3, Math.min(STATIC_MERGE_MAX_INDICES, options.maxIndices ?? STATIC_MERGE_MAX_INDICES));
    const maxSlots = Math.max(1, Math.min(STATIC_BATCH_MAX_SLOT_LIMIT, options.maxSlots ?? STATIC_BATCH_MAX_SLOTS));
    const namePrefix = options.namePrefix ?? '__staticDtxBatch';

    const validParts = parts.filter((part) => isValidStaticDtxPart(part.mesh));
    if (validParts.length < 2) return null;

    const firstMaterial = validParts[0].mesh.material;
    if (!(firstMaterial instanceof PBRMaterial) && !(firstMaterial instanceof StandardMaterial)) {
      return null;
    }

    const baseKinds = getStaticAttributeKinds(validParts[0].mesh);
    if (!baseKinds.includes('position')) return null;
    const baseKey = baseKinds.join(',');
    const homogeneousParts = validParts.filter(
      (part) => getStaticAttributeKinds(part.mesh).join(',') === baseKey,
    );
    if (homogeneousParts.length < 2) return null;

    const buckets: StaticDtxBatchPart[][] = [];
    let currentBucket: StaticDtxBatchPart[] = [];
    let currentEntitySet = new Set<string>();
    let currentVertices = 0;
    let currentIndices = 0;

    const flushBucket = (): void => {
      if (currentBucket.length > 0) buckets.push(currentBucket);
      currentBucket = [];
      currentEntitySet = new Set<string>();
      currentVertices = 0;
      currentIndices = 0;
    };

    for (const part of homogeneousParts) {
      const vertCount = part.mesh.getTotalVertices();
      const idxCount = part.mesh.getTotalIndices() > 0 ? part.mesh.getTotalIndices() : vertCount;
      if (vertCount > maxVertices || idxCount > maxIndices) continue;
      const wouldAddNewEntity = !currentEntitySet.has(part.entityId);
      if (
        currentBucket.length > 0 &&
        (currentVertices + vertCount > maxVertices ||
          currentIndices + idxCount > maxIndices ||
          (wouldAddNewEntity && currentEntitySet.size >= maxSlots))
      ) {
        flushBucket();
      }
      currentBucket.push(part);
      currentEntitySet.add(part.entityId);
      currentVertices += vertCount;
      currentIndices += idxCount;
    }
    flushBucket();

    const chunks: BatchChunk[] = [];
    const createdMeshes: Mesh[] = [];
    const createdMaterials: Array<PBRMaterial | StandardMaterial> = [];
    const createdPlugins: StaticBatchDataTexturePlugin[] = [];

    try {
      for (let bucketIndex = 0; bucketIndex < buckets.length; bucketIndex += 1) {
        const bucket = buckets[bucketIndex];
        if (bucket.length < 2) continue;

        const vertexDatas: VertexData[] = [];
        const slotValues: number[] = [];
        const faceRanges: StaticDtxFaceRange[] = [];
        const entitySlots = new Map<string, number>();
        const entitySources = new Map<string, Mesh>();
        const entityPickable = new Map<string, boolean>();
        let faceCursor = 0;
        let nextSlot = 0;

        for (const part of bucket) {
          const vertexData = VertexData.ExtractFromMesh(part.mesh, true, true);
          if (!vertexData.positions || vertexData.positions.length === 0) {
            throw new Error(`静态部件缺少 position 数据：${part.mesh.name}`);
          }
          // 清理可能残留的实例属性，保证合批几何只含静态顶点属性。
          const vertexDataRecord = vertexData as unknown as Record<string, unknown>;
          for (const excluded of EXCLUDED_STATIC_ATTRIBUTES) {
            if (excluded in vertexDataRecord) delete vertexDataRecord[excluded];
          }
          part.mesh.computeWorldMatrix(true);
          const worldMatrix = part.mesh.getWorldMatrix();
          if (!transformVertexDataPreservingNormals(vertexData, worldMatrix)) {
            throw new Error(`静态部件矩阵不可逆或退化：${part.mesh.name}`);
          }
          // Babylon 9.12 的 VertexData.transform 已对负行列式有索引三角面翻转绕序，
          // transformVertexDataPreservingNormals 补齐了无索引情况，此处不得重复翻转。

          let slot = entitySlots.get(part.entityId);
          if (slot === undefined) {
            slot = nextSlot;
            nextSlot += 1;
            entitySlots.set(part.entityId, slot);
            entitySources.set(part.entityId, part.mesh);
            entityPickable.set(part.entityId, part.mesh.isPickable);
          }

          const vertCount = vertexData.positions.length / 3;
          const indexCount = vertexData.indices?.length ?? 0;
          const faceCount = indexCount > 0 ? Math.floor(indexCount / 3) : Math.floor(vertCount / 3);
          if (faceCount <= 0) continue;

          for (let i = 0; i < vertCount; i += 1) {
            slotValues.push(slot);
          }
          faceRanges.push({
            faceStart: faceCursor,
            faceEnd: faceCursor + faceCount,
            entityId: part.entityId,
            slot,
            sourceMesh: part.mesh,
          });
          faceCursor += faceCount;
          vertexDatas.push(vertexData);
        }

        if (vertexDatas.length < 2 || faceRanges.length < 2) continue;

        const mergedVertexData = vertexDatas[0];
        mergedVertexData.merge(vertexDatas.slice(1), true, false, false, false);

        const carrierMesh = new Mesh(`${namePrefix}_${bucketIndex}`, scene);
        createdMeshes.push(carrierMesh);
        mergedVertexData.applyToMesh(carrierMesh, false);
        carrierMesh.setVerticesData(
          STATIC_BATCH_SLOT_ATTRIBUTE,
          new Float32Array(slotValues),
          false,
          1,
        );

        const sourceMesh = bucket[0].mesh;
        carrierMesh.layerMask = sourceMesh.layerMask;
        carrierMesh.renderingGroupId = sourceMesh.renderingGroupId;
        carrierMesh.alphaIndex = sourceMesh.alphaIndex;
        carrierMesh.receiveShadows = sourceMesh.receiveShadows;
        carrierMesh.applyFog = sourceMesh.applyFog;
        carrierMesh.hasVertexAlpha = sourceMesh.hasVertexAlpha;
        carrierMesh.useVertexColors = sourceMesh.useVertexColors;
        carrierMesh.overrideRenderingFillMode = sourceMesh.overrideRenderingFillMode;
        carrierMesh.sideOrientation = sourceMesh.sideOrientation;
        carrierMesh.isPickable = true;

        const slotCount = Math.max(1, nextSlot);
        const { material: clonedMaterial, plugin } = withNewMaterialDirtyGuard(scene, () => {
          const cloned: Material | null = firstMaterial.clone(`${namePrefix}_mat_${bucketIndex}`);
          if (!(cloned instanceof PBRMaterial) && !(cloned instanceof StandardMaterial)) {
            cloned?.dispose();
            throw new Error('克隆静态合批材质失败。');
          }
          const createdPlugin = new StaticBatchDataTexturePlugin(cloned, scene, slotCount);
          return { material: cloned, plugin: createdPlugin };
        });
        // markDirty 必须在退出 withNewMaterialDirtyGuard 之后统一触发。
        clonedMaterial.markDirty(true);
        createdMaterials.push(clonedMaterial);
        createdPlugins.push(plugin);
        carrierMesh.material = clonedMaterial;
        carrierMesh.refreshBoundingInfo(true);

        chunks.push({
          mesh: carrierMesh,
          material: clonedMaterial,
          plugin,
          faceRanges,
          entitySlots,
          entitySources,
          entityPickable,
        });
      }

      if (chunks.length === 0) {
        for (const mesh of createdMeshes) mesh.dispose();
        for (const plugin of createdPlugins) plugin.dispose();
        for (const material of createdMaterials) material.dispose();
        return null;
      }

      const batch = new StaticGeometryDataTextureBatch(chunks);
      for (const chunk of chunks) {
        chunk.mesh.metadata = {
          ...(options.metadata ?? {}),
          motionStaticDtxBatch: true,
          staticDtxBatch: batch,
        };
      }
      return batch;
    } catch {
      for (const mesh of createdMeshes) {
        if (!mesh.isDisposed()) mesh.dispose();
      }
      for (const plugin of createdPlugins) plugin.dispose();
      for (const material of createdMaterials) {
        if (material) material.dispose();
      }
      return null;
    }
  }

  getEntityIds(): readonly string[] {
    return this.allEntityIds;
  }

  hasEntity(entityId: string): boolean {
    return this.chunks.some((chunk) => chunk.entitySlots.has(entityId));
  }

  hasPickableEntities(): boolean {
    return this.chunks.some((chunk) => {
      for (const pickable of chunk.entityPickable.values()) {
        if (pickable) return true;
      }
      return false;
    });
  }

  setEntityPickable(entityId: string, pickable: boolean): void {
    if (this.disposed) return;
    for (const chunk of this.chunks) {
      if (chunk.entityPickable.has(entityId)) {
        chunk.entityPickable.set(entityId, pickable);
      }
    }
  }

  getSourceMeshForEntity(entityId: string): Mesh | null {
    for (const chunk of this.chunks) {
      const source = chunk.entitySources.get(entityId);
      if (source) return source;
    }
    return null;
  }

  getFaceRanges(meshIndex = 0): readonly StaticDtxFaceRange[] {
    return this.chunks[meshIndex]?.faceRanges ?? [];
  }

  getSlotForEntity(entityId: string): number | null {
    for (const chunk of this.chunks) {
      const slot = chunk.entitySlots.get(entityId);
      if (slot !== undefined) return slot;
    }
    return null;
  }

  getPlugin(meshIndex = 0): StaticBatchDataTexturePlugin | null {
    return this.chunks[meshIndex]?.plugin ?? null;
  }

  getControlledSceneObservers(): readonly Observer<Scene>[] {
    return [];
  }

  setEntityVisible(entityId: string, visible: boolean): void {
    if (this.disposed) return;
    for (const chunk of this.chunks) {
      const slot = chunk.entitySlots.get(entityId);
      if (slot !== undefined) chunk.plugin.setSlotVisible(slot, visible);
    }
  }

  setEntityTint(entityId: string, r: number, g: number, b: number): void {
    if (this.disposed) return;
    for (const chunk of this.chunks) {
      const slot = chunk.entitySlots.get(entityId);
      if (slot !== undefined) chunk.plugin.setSlotTint(slot, r, g, b);
    }
  }

  setEntityHighlight(entityId: string, r: number, g: number, b: number, strength: number): void {
    if (this.disposed) return;
    for (const chunk of this.chunks) {
      const slot = chunk.entitySlots.get(entityId);
      if (slot !== undefined) chunk.plugin.setSlotHighlight(slot, r, g, b, strength);
    }
  }

  flushStateTexture(): boolean {
    if (this.disposed) return false;
    let flushed = false;
    for (const chunk of this.chunks) {
      if (chunk.plugin.flush()) flushed = true;
    }
    return flushed;
  }

  /** 通过三角形 faceId 二分查找对应的逻辑实体与槽位；默认查询首个分片或指定载体网格。 */
  resolvePickByFaceId(faceId: number, mesh?: AbstractMesh | null): StaticDtxPickResult | null {
    if (this.disposed || !Number.isInteger(faceId) || faceId < 0) return null;
    const chunk = mesh ? this.chunks.find((entry) => entry.mesh === mesh) : this.chunks[0];
    if (!chunk) return null;
    const ranges = chunk.faceRanges;
    let low = 0;
    let high = ranges.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const entry = ranges[mid];
      if (faceId < entry.faceStart) {
        high = mid - 1;
      } else if (faceId >= entry.faceEnd) {
        low = mid + 1;
      } else {
        return {
          entityId: entry.entityId,
          slot: entry.slot,
          sourceMesh: entry.sourceMesh,
        };
      }
    }
    return null;
  }

  /** 仅释放自身创建的载体网格、克隆材质与状态纹理，绝不释放源 Mesh 与源材质。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const chunk of this.chunks) {
      if (!chunk.mesh.isDisposed()) {
        chunk.mesh.metadata = null;
        chunk.mesh.dispose(false, false);
      }
      chunk.plugin.dispose();
      chunk.material.dispose(true, false);
    }
  }
}

function isValidStaticDtxPart(mesh: Mesh): boolean {
  if (mesh.isDisposed() || !mesh.geometry || mesh.getTotalVertices() <= 0) return false;
  if (mesh.skeleton || mesh.morphTargetManager?.numTargets || mesh.bakedVertexAnimationManager) {
    return false;
  }
  const indexCount = mesh.getTotalIndices();
  if (indexCount > 0) return indexCount % 3 === 0;
  return mesh.getTotalVertices() % 3 === 0;
}

function getStaticAttributeKinds(mesh: Mesh): string[] {
  return mesh
    .getVerticesDataKinds()
    .filter((kind) => STATIC_MERGE_VERTEX_KINDS.has(kind) && !EXCLUDED_STATIC_ATTRIBUTES.has(kind))
    .sort();
}
