import type { AbstractMesh, AssetContainer, BaseTexture, Geometry, InternalTexture, Scene } from '@babylonjs/core';

export const MIPMAP_VRAM_MULTIPLIER = 1.333;

export type TextureVramFormat =
  | 'etc1s'
  | 'bc1'
  | 'dxt1'
  | 'etc2-rgb'
  | 'ktx2'
  | 'bc7'
  | 'bc3'
  | 'dxt5'
  | 'uastc'
  | 'astc-4x4'
  | 'etc2-rgba'
  | 'r8'
  | 'rg8'
  | 'rgb565'
  | 'rgba4'
  | 'r16f'
  | 'rgb8'
  | 'rgba8'
  | 'bgra8'
  | 'srgba8'
  | 'uncompressed'
  | 'rgba16f'
  | 'half-float'
  | 'rg32f'
  | 'rgba32f'
  | 'float';

export type TextureVramEstimateInput = {
  width: number;
  height: number;
  depth?: number;
  isCube?: boolean;
  format?: TextureVramFormat | string | number | null;
  textureType?: number | null;
  hasMipmaps?: boolean;
};

export type GeometryAttributeVramStats = {
  byteLength?: number;
  count?: number;
  stride?: number;
  componentBytes?: number;
};

export type GeometryVramStatsInput = {
  vertexCount: number;
  indexCount?: number;
  bytesPerVertex?: number;
  indexBytes?: 2 | 4;
  attributes?: readonly GeometryAttributeVramStats[];
  thinInstanceCount?: number;
  morphTargetCount?: number;
};

type VertexBufferLike = {
  getSize?: (sizeInBytes?: boolean) => number;
  byteStride?: number;
  getWrapperBuffer?: () => { getData?: () => ArrayBufferView | readonly number[] | null } | null;
  getBuffer?: () => { getData?: () => ArrayBufferView | readonly number[] | null } | null;
  getData?: () => ArrayBufferView | readonly number[] | null;
};

type GeometryLike = {
  getTotalVertices?: () => number;
  getTotalIndices?: () => number;
  getVerticesDataKinds?: () => string[];
  getVertexBuffer?: (kind: string) => VertexBufferLike | null | undefined;
  getVerticesData?: (kind: string) => ArrayBufferView | readonly number[] | null | undefined;
  getIndices?: () => ArrayBufferView | readonly number[] | null | undefined;
};

type MorphTargetLike = {
  getPositions?: () => ArrayBufferView | readonly number[] | null;
  getNormals?: () => ArrayBufferView | readonly number[] | null;
  getTangents?: () => ArrayBufferView | readonly number[] | null;
  getUVs?: () => ArrayBufferView | readonly number[] | null;
  getUV2s?: () => ArrayBufferView | readonly number[] | null;
  getColors?: () => ArrayBufferView | readonly number[] | null;
};

type MeshLike = GeometryLike & {
  geometry?: GeometryLike | null;
  thinInstanceCount?: number;
  morphTargetManager?: {
    numTargets: number;
    getTarget: (index: number) => MorphTargetLike | null;
  } | null;
  _thinInstanceDataStorage?: {
    matrixData?: Float32Array | null;
    userBuffers?: Record<string, { getData?: () => ArrayBufferView | null } | null>;
  } | null;
};

export type GeometryVramEstimateInput = GeometryVramStatsInput | GeometryLike | MeshLike | Geometry | AbstractMesh;

export type AssetContainerVramBreakdown = {
  geometryBytes: number;
  textureBytes: number;
  totalBytes: number;
  geometryCount: number;
  textureCount: number;
};

const TEXTURE_TYPE_FLOAT = 1;
const TEXTURE_TYPE_HALF_FLOAT = 2;

const TEXTURE_FORMAT_BYTES_BY_GL_ENUM: ReadonlyMap<number, number> = new Map<number, number>([
  // DXT1 / BC1 / ETC2 RGB / PVRTC 4bpp (~0.5 B/px)
  [0x83f0, 0.5],
  [0x83f1, 0.5],
  [0x8c4c, 0.5],
  [0x8c4d, 0.5],
  [0x9274, 0.5],
  [0x9275, 0.5],
  [0x8c00, 0.5],
  [0x8c02, 0.5],
  // BC3 / DXT5 / BC7 / ASTC 4x4 / ETC2 RGBA (~1 B/px)
  [0x83f2, 1],
  [0x83f3, 1],
  [0x8c4e, 1],
  [0x8c4f, 1],
  [0x8e8c, 1],
  [0x8e8d, 1],
  [0x8e8e, 1],
  [0x8e8f, 1],
  [0x9278, 1],
  [0x9279, 1],
  [0x93b0, 1],
  [0x93d0, 1],
  // Babylon uncompressed small formats
  [0, 1], // ALPHA / LUMINANCE
  [6, 1], // RED
  [7, 2], // RG
]);

function normalizePositiveDimension(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function resolveBytesPerPixel(
  format: TextureVramEstimateInput['format'],
  textureType: TextureVramEstimateInput['textureType'],
): number {
  if (typeof format === 'string') {
    const normalized = format.trim().toLowerCase();
    switch (normalized) {
      case 'etc1s':
      case 'bc1':
      case 'dxt1':
      case 'etc2-rgb':
      case 'etc2_rgb':
      case 'pvrtc-4bpp':
        return 0.5;
      case 'ktx2':
      case 'bc7':
      case 'bc3':
      case 'dxt5':
      case 'uastc':
      case 'astc-4x4':
      case 'astc_4x4':
      case 'etc2-rgba':
      case 'etc2_rgba':
      case 'r8':
      case 'alpha':
      case 'luminance':
        return 1;
      case 'rg8':
      case 'rgb565':
      case 'rgba4':
      case 'r16f':
        return 2;
      case 'rgba16f':
      case 'half-float':
      case 'halffloat':
      case 'rg32f':
        return 8;
      case 'rgba32f':
      case 'float':
        return 16;
      case 'rgb8':
      case 'rgba8':
      case 'bgra8':
      case 'srgba8':
      case 'uncompressed':
      default:
        break;
    }
  } else if (typeof format === 'number' && Number.isFinite(format)) {
    const mapped = TEXTURE_FORMAT_BYTES_BY_GL_ENUM.get(format);
    if (mapped !== undefined) {
      if (mapped <= 1 && format >= 0x8000) return mapped;
      if (textureType === TEXTURE_TYPE_HALF_FLOAT) return mapped * 2;
      if (textureType === TEXTURE_TYPE_FLOAT) return mapped * 4;
      return mapped;
    }
  }

  if (textureType === TEXTURE_TYPE_HALF_FLOAT) return 8;
  if (textureType === TEXTURE_TYPE_FLOAT) return 16;
  return 4;
}

/**
 * 估算单张纹理占用的 GPU VRAM 字节数（参考 CesiumJS cacheBytes 思路）。
 * 区分压缩格式（ETC1S/BC1 ~0.5 B/px、KTX2/BC7/UASTC ~1 B/px）与未压缩 RGBA8 (4 B/px) / RGBA16F (8 B/px)，
 * 开启 Mipmap 时按 1.333 系数折算金字塔总显存。
 */
export function estimateTextureVramBytes(input: TextureVramEstimateInput): number {
  const width = normalizePositiveDimension(input.width);
  const height = normalizePositiveDimension(input.height);
  if (width === 0 || height === 0) return 0;

  const depth = normalizePositiveDimension(input.depth, 1);
  const faces = input.isCube ? 6 : 1;
  const bytesPerPixel = resolveBytesPerPixel(input.format, input.textureType);
  const mipMultiplier = input.hasMipmaps === false ? 1 : MIPMAP_VRAM_MULTIPLIER;
  return Math.ceil(width * height * depth * faces * bytesPerPixel * mipMultiplier);
}

/** 从 Babylon BaseTexture 或 InternalTexture 推断格式与尺寸后估算显存字节数。 */
export function estimateBabylonTextureVramBytes(
  texture: BaseTexture | InternalTexture | null | undefined,
): number {
  if (!texture) return 0;
  const maybeBase = texture as BaseTexture & {
    getInternalTexture?: () => InternalTexture | null;
    getSize?: () => { width: number; height: number };
    url?: string;
    name?: string;
    noMipmap?: boolean;
  };
  const internal = typeof maybeBase.getInternalTexture === 'function'
    ? maybeBase.getInternalTexture()
    : (texture as InternalTexture);
  const size = internal && internal.width > 0 && internal.height > 0
    ? { width: internal.width, height: internal.height }
    : typeof maybeBase.getSize === 'function'
      ? maybeBase.getSize()
      : { width: 0, height: 0 };
  if (size.width <= 0 || size.height <= 0) return 0;

  const urlOrName = `${maybeBase.url ?? ''} ${maybeBase.name ?? ''} ${internal?.url ?? ''}`.toLowerCase();
  let format: TextureVramEstimateInput['format'] = internal?.format ?? null;
  if (format === null || format === undefined || format === 5) {
    if (urlOrName.includes('.ktx2') || urlOrName.includes('basis')) {
      format = urlOrName.includes('etc1s') ? 'etc1s' : 'ktx2';
    } else if (urlOrName.includes('.env')) {
      format = 'rgba16f';
    }
  }
  const hasMipmaps = internal
    ? internal.generateMipMaps !== false
    : maybeBase.noMipmap !== true;
  const isCube = Boolean(internal?.isCube || (maybeBase as BaseTexture).isCube);
  const depth = internal && internal.depth > 1 ? internal.depth : 1;
  return estimateTextureVramBytes({
    width: size.width,
    height: size.height,
    depth,
    isCube,
    format,
    textureType: internal?.type ?? null,
    hasMipmaps,
  });
}

function measureArrayLikeBytes(
  data: ArrayBufferView | readonly number[] | null | undefined,
  fallbackElementBytes = 4,
): number {
  if (!data) return 0;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  return Array.isArray(data) ? data.length * fallbackElementBytes : 0;
}

function isGeometryStatsInput(value: GeometryVramEstimateInput): value is GeometryVramStatsInput {
  return typeof value === 'object'
    && value !== null
    && 'vertexCount' in value
    && typeof (value as GeometryVramStatsInput).vertexCount === 'number';
}

function estimateGeometryObjectBytes(geometry: GeometryLike): number {
  const totalVertices = typeof geometry.getTotalVertices === 'function'
    ? Math.max(0, geometry.getTotalVertices())
    : 0;
  let bytes = 0;

  if (typeof geometry.getVerticesDataKinds === 'function') {
    const kinds = geometry.getVerticesDataKinds();
    const countedBuffers = new Set<object>();
    for (const kind of kinds) {
      const vb = geometry.getVertexBuffer?.(kind);
      const wrapperBuffer = vb?.getWrapperBuffer?.() ?? vb?.getBuffer?.();
      if (wrapperBuffer && typeof wrapperBuffer === 'object') {
        if (countedBuffers.has(wrapperBuffer)) continue;
        countedBuffers.add(wrapperBuffer);
        const rawData = wrapperBuffer.getData?.();
        const rawBytes = measureArrayLikeBytes(rawData, 4);
        if (rawBytes > 0) {
          bytes += rawBytes;
          continue;
        }
      }
      const directData = vb?.getData?.() ?? geometry.getVerticesData?.(kind);
      const directBytes = measureArrayLikeBytes(directData, 4);
      if (directBytes > 0) {
        bytes += directBytes;
        continue;
      }
      // 即使只读 Viewer 清空了 CPU 顶点副本，VertexBuffer 仍保留 GPU 步长用于精确估算。
      const strideBytes = vb?.byteStride && vb.byteStride > 0
        ? vb.byteStride
        : typeof vb?.getSize === 'function'
          ? vb.getSize(true)
          : 0;
      if (strideBytes > 0 && totalVertices > 0) {
        bytes += strideBytes * totalVertices;
      }
    }
  } else if (totalVertices > 0) {
    bytes += totalVertices * 32;
  }

  const indices = geometry.getIndices?.();
  const indicesBytes = measureArrayLikeBytes(indices, totalVertices > 65535 ? 4 : 2);
  if (indicesBytes > 0) {
    bytes += indicesBytes;
  } else if (typeof geometry.getTotalIndices === 'function') {
    const totalIndices = Math.max(0, geometry.getTotalIndices());
    if (totalIndices > 0) {
      bytes += totalIndices * (totalVertices > 65535 ? 4 : 2);
    }
  }

  return bytes;
}

/**
 * 估算几何顶点缓冲、索引缓冲、ThinInstance 矩阵缓冲与 MorphTarget 的显存字节数。
 * 兼容统计对象与 Babylon Mesh / Geometry 运行时对象（CPU 缓存清空后仍可基于步长与计数估算）。
 */
export function estimateGeometryVramBytes(meshOrStats: GeometryVramEstimateInput | null | undefined): number {
  if (!meshOrStats || typeof meshOrStats !== 'object') return 0;

  if (isGeometryStatsInput(meshOrStats)) {
    const vertexCount = Math.max(0, Math.floor(meshOrStats.vertexCount));
    if (vertexCount <= 0 && !meshOrStats.attributes?.length && !meshOrStats.indexCount) return 0;

    let bytes = 0;
    if (meshOrStats.attributes && meshOrStats.attributes.length > 0) {
      for (const attr of meshOrStats.attributes) {
        if (typeof attr.byteLength === 'number' && attr.byteLength > 0) {
          bytes += Math.ceil(attr.byteLength);
        } else {
          const count = normalizePositiveDimension(attr.count, vertexCount);
          const stride = normalizePositiveDimension(attr.stride, 3);
          const componentBytes = normalizePositiveDimension(attr.componentBytes, 4);
          bytes += count * stride * componentBytes;
        }
      }
    } else {
      const bytesPerVertex = normalizePositiveDimension(meshOrStats.bytesPerVertex, 32);
      bytes += vertexCount * bytesPerVertex;
    }

    const indexCount = normalizePositiveDimension(meshOrStats.indexCount);
    if (indexCount > 0) {
      const indexBytes = meshOrStats.indexBytes === 2 || meshOrStats.indexBytes === 4
        ? meshOrStats.indexBytes
        : (vertexCount > 65535 ? 4 : 2);
      bytes += indexCount * indexBytes;
    }

    const thinInstanceCount = normalizePositiveDimension(meshOrStats.thinInstanceCount);
    if (thinInstanceCount > 0) {
      bytes += thinInstanceCount * 64;
    }

    const morphTargetCount = normalizePositiveDimension(meshOrStats.morphTargetCount);
    if (morphTargetCount > 0 && vertexCount > 0) {
      bytes += morphTargetCount * vertexCount * 12;
    }
    return bytes;
  }

  const meshLike = meshOrStats as MeshLike;
  const geometryTarget = meshLike.geometry ?? meshLike;
  let bytes = estimateGeometryObjectBytes(geometryTarget);

  const thinCount = normalizePositiveDimension(meshLike.thinInstanceCount);
  if (thinCount > 0) {
    const storage = meshLike._thinInstanceDataStorage;
    const matrixBytes = storage?.matrixData?.byteLength ?? thinCount * 64;
    bytes += Math.max(matrixBytes, thinCount * 64);
    if (storage?.userBuffers) {
      for (const buffer of Object.values(storage.userBuffers)) {
        bytes += measureArrayLikeBytes(buffer?.getData?.(), 4);
      }
    }
  }

  const morphManager = meshLike.morphTargetManager;
  if (morphManager && morphManager.numTargets > 0) {
    for (let i = 0; i < morphManager.numTargets; i += 1) {
      const target = morphManager.getTarget(i);
      if (!target) continue;
      bytes += measureArrayLikeBytes(target.getPositions?.(), 4);
      bytes += measureArrayLikeBytes(target.getNormals?.(), 4);
      bytes += measureArrayLikeBytes(target.getTangents?.(), 4);
      bytes += measureArrayLikeBytes(target.getUVs?.(), 4);
      bytes += measureArrayLikeBytes(target.getUV2s?.(), 4);
      bytes += measureArrayLikeBytes(target.getColors?.(), 4);
    }
  }

  return bytes;
}

/** 估算单个 AssetContainer 去重后的几何与纹理 VRAM 占用（供环境与模型缓存记账）。 */
export function estimateAssetContainerVramBreakdown(
  container: Pick<AssetContainer, 'geometries' | 'meshes' | 'textures' | 'materials'>,
): AssetContainerVramBreakdown {
  let geometryBytes = 0;
  let geometryCount = 0;
  const countedGeometries = new Set<object>();

  for (const geometry of container.geometries ?? []) {
    if (!geometry || countedGeometries.has(geometry)) continue;
    countedGeometries.add(geometry);
    geometryBytes += estimateGeometryVramBytes(geometry);
    geometryCount += 1;
  }

  for (const mesh of container.meshes ?? []) {
    if (!mesh) continue;
    const meshWithGeometry = mesh as AbstractMesh & { geometry?: Geometry | null };
    if (meshWithGeometry.geometry) {
      if (countedGeometries.has(meshWithGeometry.geometry)) continue;
      countedGeometries.add(meshWithGeometry.geometry);
      geometryBytes += estimateGeometryVramBytes(meshWithGeometry);
      geometryCount += 1;
    } else if (mesh.getTotalVertices() > 0) {
      geometryBytes += estimateGeometryVramBytes(mesh);
      geometryCount += 1;
    }
  }

  let textureBytes = 0;
  let textureCount = 0;
  const countedTextures = new Set<object>();
  const collectTexture = (texture: BaseTexture | null | undefined): void => {
    if (!texture) return;
    const internal = texture.getInternalTexture?.();
    const dedupKey: object = internal ?? texture;
    if (countedTextures.has(dedupKey)) return;
    countedTextures.add(dedupKey);
    textureBytes += estimateBabylonTextureVramBytes(texture);
    textureCount += 1;
  };

  for (const texture of container.textures ?? []) {
    collectTexture(texture);
  }
  for (const material of container.materials ?? []) {
    if (!material || typeof material.getActiveTextures !== 'function') continue;
    for (const texture of material.getActiveTextures()) {
      collectTexture(texture);
    }
  }

  return {
    geometryBytes,
    textureBytes,
    totalBytes: geometryBytes + textureBytes,
    geometryCount,
    textureCount,
  };
}

/** 扫描当前 Babylon Scene 的在场几何与纹理估算值，用于诊断对账。 */
export function estimateSceneActiveVramBreakdown(
  scene: Pick<Scene, 'geometries' | 'meshes' | 'textures' | 'materials'>,
): AssetContainerVramBreakdown {
  return estimateAssetContainerVramBreakdown(scene);
}
