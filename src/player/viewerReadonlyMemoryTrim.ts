import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { AbstractMesh, Geometry, Scene } from '@babylonjs/core';

export type TrimReadonlyViewerStaticCpuBuffersOptions = {
  /** 仅当明确处于只读发布 Web Viewer 时允许执行；传入 false 立即跳过。 */
  readonlyViewer?: boolean;
  /** 若场景开启了棱镜开场回放、手动漫游碰撞或离线 GI 探针遮挡等需读环境顶点的能力，跳过顶点释放。 */
  preserveEnvironmentVertexData?: boolean;
  /** 保留原因说明（供诊断日志展示）。 */
  preserveVertexDataReason?: string | null;
  /** 可选调用 Babylon 原生 scene.cleanCachedTextureBuffer() 释放纹理 CPU 缓存（默认 false）。 */
  cleanCachedTextureBuffer?: boolean;
  /** 额外的网格保护过滤器，返回 true 时跳过该网格及其共享几何。 */
  shouldPreserveMesh?: (mesh: AbstractMesh) => boolean;
};

export type ReadonlyViewerCpuBufferTrimResult = {
  applied: boolean;
  skippedReason: string | null;
  inspectedMeshCount: number;
  eligibleMeshCount: number;
  trimmedMeshCount: number;
  trimmedGeometryCount: number;
  skippedPickableOrDynamicCount: number;
  skippedSharedGeometryCount: number;
  estimatedFreedVertexBytes: number;
  textureBufferCleaned: boolean;
  clearedTextureBufferCount: number;
  estimatedFreedTextureBufferBytes: number;
  totalEstimatedFreedBytes: number;
};

type GeometryWithCacheInternals = Geometry & {
  clearCachedData?: () => void;
};

type MeshWithOptionalClear = AbstractMesh & {
  geometry?: GeometryWithCacheInternals | null;
  clearCachedVertexData?: () => void;
  _internalAbstractMeshDataInfo?: { _positions?: unknown[] | null } | null;
};

type TextureWithBufferInternal = {
  _buffer?: unknown;
};

function isStaticReadonlyEnvironmentShellMesh(
  mesh: AbstractMesh,
  shouldPreserveMesh?: (mesh: AbstractMesh) => boolean,
): boolean {
  if (mesh.isDisposed()) return false;
  if (mesh instanceof InstancedMesh) return false;
  if (mesh.isPickable) return false;
  if (mesh.checkCollisions) return false;

  const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
  if (metadata?.editorEnvironmentMesh !== true) return false;
  if (
    metadata.editorEntityId
    || metadata.lightingDerived
    || metadata.digitalTwinEffectProxy
    || metadata.manualRoamCollider
    || metadata.manualRoamCollisionProxy
    || metadata.editorOverlay
    || metadata.editorHelper
  ) {
    return false;
  }

  if (mesh instanceof Mesh) {
    if (mesh.skeleton || mesh.morphTargetManager || mesh.bakedVertexAnimationManager) {
      return false;
    }
    if (mesh.thinInstanceCount > 0) return false;
  } else {
    const maybeDeforming = mesh as AbstractMesh & {
      skeleton?: unknown;
      morphTargetManager?: unknown;
      bakedVertexAnimationManager?: unknown;
    };
    if (maybeDeforming.skeleton || maybeDeforming.morphTargetManager || maybeDeforming.bakedVertexAnimationManager) {
      return false;
    }
  }

  if (shouldPreserveMesh?.(mesh)) return false;
  return true;
}

function measureCachedGeometryCpuBytes(geometry: Geometry): number {
  let bytes = 0;
  const countedBuffers = new Set<object>();
  for (const kind of geometry.getVerticesDataKinds()) {
    const vb = geometry.getVertexBuffer(kind);
    if (!vb) continue;
    const wrapper = typeof vb.getWrapperBuffer === 'function' ? vb.getWrapperBuffer() : null;
    if (wrapper && typeof wrapper === 'object') {
      if (countedBuffers.has(wrapper)) continue;
      countedBuffers.add(wrapper);
    }
    const data = wrapper?.getData?.() ?? vb.getData();
    if (data) {
      if (ArrayBuffer.isView(data)) {
        bytes += data.byteLength;
      } else if (Array.isArray(data)) {
        bytes += data.length * 4;
      } else if (typeof (data as ArrayBufferLike).byteLength === 'number') {
        bytes += (data as ArrayBufferLike).byteLength;
      }
    }
  }
  const indices = geometry.getIndices(false, true);
  if (indices) {
    bytes += ArrayBuffer.isView(indices) ? indices.byteLength : indices.length * 4;
  }
  return bytes;
}

function measureTextureBufferBytes(buffer: unknown): number {
  if (!buffer) return 0;
  if (ArrayBuffer.isView(buffer)) return buffer.byteLength;
  if (buffer instanceof ArrayBuffer) return buffer.byteLength;
  if (typeof buffer === 'string') return buffer.length;
  return 0;
}

/**
 * 只读发布 Web Viewer 静态环境 CPU 缓冲释放助手。
 *
 * 严格安全守门：
 * - 绝对不在编辑器态调用；
 * - 仅针对 `metadata.editorEnvironmentMesh === true` 且 `isPickable === false`、无形变、无碰撞的静态环境壳体；
 * - 若同一 Geometry 被任意可拾取/动态/非环境网格共享，整份 Geometry 跳过释放；
 * - 释放前估算 CPU 顶点/索引字节，释放后返回清晰计数诊断。
 */
export function trimReadonlyViewerStaticCpuBuffers(
  scene: Scene,
  options: TrimReadonlyViewerStaticCpuBuffersOptions = {},
): ReadonlyViewerCpuBufferTrimResult {
  const result: ReadonlyViewerCpuBufferTrimResult = {
    applied: false,
    skippedReason: null,
    inspectedMeshCount: scene.meshes.length,
    eligibleMeshCount: 0,
    trimmedMeshCount: 0,
    trimmedGeometryCount: 0,
    skippedPickableOrDynamicCount: 0,
    skippedSharedGeometryCount: 0,
    estimatedFreedVertexBytes: 0,
    textureBufferCleaned: false,
    clearedTextureBufferCount: 0,
    estimatedFreedTextureBufferBytes: 0,
    totalEstimatedFreedBytes: 0,
  };

  if (options.readonlyViewer === false) {
    result.skippedReason = 'non-readonly-context';
    return result;
  }

  if (options.preserveEnvironmentVertexData) {
    result.skippedReason = options.preserveVertexDataReason ?? 'environment-vertex-data-preserved';
  } else {
    const geometryUsers = new Map<GeometryWithCacheInternals, MeshWithOptionalClear[]>();
    const eligibleSet = new Set<MeshWithOptionalClear>();
    const standaloneClearableMeshes: MeshWithOptionalClear[] = [];

    for (const rawMesh of scene.meshes) {
      const mesh = rawMesh as MeshWithOptionalClear;
      const eligible = isStaticReadonlyEnvironmentShellMesh(mesh, options.shouldPreserveMesh);
      if (eligible) {
        eligibleSet.add(mesh);
      } else {
        result.skippedPickableOrDynamicCount += 1;
      }

      const geometry = mesh instanceof InstancedMesh
        ? (mesh.sourceMesh as MeshWithOptionalClear | null)?.geometry ?? null
        : mesh.geometry ?? null;
      if (geometry) {
        let users = geometryUsers.get(geometry);
        if (!users) {
          users = [];
          geometryUsers.set(geometry, users);
        }
        users.push(mesh);
      } else if (eligible && typeof mesh.clearCachedVertexData === 'function') {
        standaloneClearableMeshes.push(mesh);
      }
    }

    result.eligibleMeshCount = eligibleSet.size;

    for (const [geometry, users] of geometryUsers) {
      const eligibleUsers = users.filter((mesh) => eligibleSet.has(mesh));
      if (eligibleUsers.length === 0) continue;

      if (eligibleUsers.length !== users.length) {
        result.skippedSharedGeometryCount += 1;
        continue;
      }

      const freedBytes = measureCachedGeometryCpuBytes(geometry);
      let cleared = false;
      const customClearMesh = eligibleUsers.find((mesh) => typeof mesh.clearCachedVertexData === 'function');
      if (customClearMesh?.clearCachedVertexData) {
        customClearMesh.clearCachedVertexData();
        cleared = true;
      } else if (typeof geometry.clearCachedData === 'function') {
        geometry.clearCachedData();
        cleared = true;
      }

      if (!cleared) continue;

      for (const mesh of eligibleUsers) {
        if (mesh._internalAbstractMeshDataInfo && mesh._internalAbstractMeshDataInfo._positions) {
          mesh._internalAbstractMeshDataInfo._positions = null;
        }
      }

      result.trimmedGeometryCount += 1;
      result.trimmedMeshCount += eligibleUsers.length;
      result.estimatedFreedVertexBytes += freedBytes;
    }

    for (const mesh of standaloneClearableMeshes) {
      mesh.clearCachedVertexData?.();
      result.trimmedMeshCount += 1;
    }
  }

  if (options.cleanCachedTextureBuffer === true) {
    let bufferedCount = 0;
    let bufferedBytes = 0;
    for (const texture of scene.textures) {
      const buffer = (texture as unknown as TextureWithBufferInternal)._buffer;
      if (buffer) {
        bufferedCount += 1;
        bufferedBytes += measureTextureBufferBytes(buffer);
      }
    }
    if (typeof scene.cleanCachedTextureBuffer === 'function') {
      scene.cleanCachedTextureBuffer();
      result.textureBufferCleaned = true;
      result.clearedTextureBufferCount = bufferedCount;
      result.estimatedFreedTextureBufferBytes = bufferedBytes;
    }
  }

  result.totalEstimatedFreedBytes = result.estimatedFreedVertexBytes + result.estimatedFreedTextureBufferBytes;
  result.applied = result.trimmedMeshCount > 0 || result.textureBufferCleaned;
  return result;
}
