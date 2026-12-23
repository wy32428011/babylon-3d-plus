import { promises as fs } from 'node:fs';
import path from 'node:path';
import { analyzeGltfJson, DEFAULT_THRESHOLDS } from '../shared/modelDensityAnalysis.js';
import type { SourceModelDensity } from '../shared/modelDensityTypes.js';
import { readGlbModelJsonDocument } from './modelPackageScanner.js';

export type ModelImportGovernanceLevel = 'pass' | 'warn' | 'critical';
export type ModelImportGovernanceMode = 'advisory' | 'strict';

export type ModelImportDensityCompressionInfo = {
  draco: boolean;
  meshopt: boolean;
  ktx2: boolean;
  quantization?: boolean;
  unsupportedKhrMeshopt?: boolean;
};

export type ModelImportDensityStats = {
  totalVertices: number | null;
  uniqueVertices?: number | null;
  totalTriangles: number | null;
  uniqueTriangles?: number | null;
  maxMeshTriangles: number | null;
  maxMeshName?: string | null;
  meshCount: number | null;
  materialCount: number | null;
  textureCount: number | null;
  estimatedTextureVramBytes: number | null;
  textureVramEstimated?: boolean;
  fileSizeBytes?: number | null;
  compression: ModelImportDensityCompressionInfo;
  denseFindingCount?: number;
  sourceScripted?: boolean;
  libraryKind?: 'model' | 'environment';
  sourceDensityStatus?: SourceModelDensity['status'];
};

export type ModelImportDensityThresholds = {
  warnTotalVertices: number;
  criticalTotalVertices: number;
  warnTotalTriangles: number;
  criticalTotalTriangles: number;
  warnMaxMeshTriangles: number;
  criticalMaxMeshTriangles: number;
  warnMaterialCount: number;
  criticalMaterialCount: number;
  warnTextureVramBytes: number;
  criticalTextureVramBytes: number;
  warnDenseFindingCount: number;
};

export type ModelImportGovernanceTriggerCode =
  | 'total-vertices-warn'
  | 'total-vertices-critical'
  | 'total-triangles-warn'
  | 'total-triangles-critical'
  | 'max-mesh-triangles-warn'
  | 'max-mesh-triangles-critical'
  | 'material-count-warn'
  | 'material-count-critical'
  | 'texture-vram-warn'
  | 'texture-vram-critical'
  | 'dense-small-mesh-warn'
  | 'unsupported-khr-meshopt-warn';

export type ModelImportGovernanceTrigger = {
  code: ModelImportGovernanceTriggerCode;
  severity: 'warn' | 'critical';
  metric:
    | 'totalVertices'
    | 'totalTriangles'
    | 'maxMeshTriangles'
    | 'materialCount'
    | 'estimatedTextureVramBytes'
    | 'denseFindingCount'
    | 'compression';
  actual: number;
  threshold: number;
  message: string;
};

export type ModelImportDensityGovernanceReport = {
  schemaVersion: 1;
  /** 纯只读诊断治理报告，绝不静默删面或改写用户源模型文件（红线 R3）。 */
  nonDestructive: true;
  mode: ModelImportGovernanceMode;
  level: ModelImportGovernanceLevel;
  blocked: boolean;
  blockReason: string | null;
  summary: string;
  stats: ModelImportDensityStats;
  thresholds: ModelImportDensityThresholds;
  triggers: ModelImportGovernanceTrigger[];
  recommendations: string[];
  notes: string[];
};

export type ModelImportDensityGovernanceOptions = {
  mode?: ModelImportGovernanceMode;
  thresholds?: Partial<ModelImportDensityThresholds>;
  libraryKind?: 'model' | 'environment';
  unitScaleToMeters?: number;
  sourceScripted?: boolean;
  sourceModelDensity?: SourceModelDensity;
  fileSizeBytes?: number | null;
  imageDimensions?: ReadonlyArray<{ width: number; height: number; isKtx2?: boolean } | null>;
};

const MIB = 1024 * 1024;
const MIPMAP_FACTOR = 1.333;
const FALLBACK_UNKNOWN_UNCOMPRESSED_IMAGE_BYTES = Math.ceil(1024 * 1024 * 4 * MIPMAP_FACTOR);
const FALLBACK_UNKNOWN_KTX2_IMAGE_BYTES = Math.ceil(1024 * 1024 * 1 * MIPMAP_FACTOR);

export const DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS: Readonly<ModelImportDensityThresholds> =
  Object.freeze({
    warnTotalVertices: 2_000_000,
    criticalTotalVertices: 10_000_000,
    warnTotalTriangles: 1_000_000,
    criticalTotalTriangles: 5_000_000,
    warnMaxMeshTriangles: 500_000,
    criticalMaxMeshTriangles: 2_000_000,
    warnMaterialCount: 64,
    criticalMaterialCount: 200,
    warnTextureVramBytes: 128 * MIB,
    criticalTextureVramBytes: 512 * MIB,
    warnDenseFindingCount: 1,
  });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizePositiveThreshold(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}

export function resolveModelImportDensityThresholds(
  overrides?: Partial<ModelImportDensityThresholds>,
): ModelImportDensityThresholds {
  const base = DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS;
  const warnTotalVertices = normalizePositiveThreshold(
    overrides?.warnTotalVertices,
    base.warnTotalVertices,
  );
  const criticalTotalVertices = Math.max(
    warnTotalVertices,
    normalizePositiveThreshold(overrides?.criticalTotalVertices, base.criticalTotalVertices),
  );
  const warnTotalTriangles = normalizePositiveThreshold(
    overrides?.warnTotalTriangles,
    base.warnTotalTriangles,
  );
  const criticalTotalTriangles = Math.max(
    warnTotalTriangles,
    normalizePositiveThreshold(overrides?.criticalTotalTriangles, base.criticalTotalTriangles),
  );
  const warnMaxMeshTriangles = normalizePositiveThreshold(
    overrides?.warnMaxMeshTriangles,
    base.warnMaxMeshTriangles,
  );
  const criticalMaxMeshTriangles = Math.max(
    warnMaxMeshTriangles,
    normalizePositiveThreshold(overrides?.criticalMaxMeshTriangles, base.criticalMaxMeshTriangles),
  );
  const warnMaterialCount = normalizePositiveThreshold(
    overrides?.warnMaterialCount,
    base.warnMaterialCount,
  );
  const criticalMaterialCount = Math.max(
    warnMaterialCount,
    normalizePositiveThreshold(overrides?.criticalMaterialCount, base.criticalMaterialCount),
  );
  const warnTextureVramBytes = normalizePositiveThreshold(
    overrides?.warnTextureVramBytes,
    base.warnTextureVramBytes,
  );
  const criticalTextureVramBytes = Math.max(
    warnTextureVramBytes,
    normalizePositiveThreshold(overrides?.criticalTextureVramBytes, base.criticalTextureVramBytes),
  );
  const warnDenseFindingCount = normalizePositiveThreshold(
    overrides?.warnDenseFindingCount,
    base.warnDenseFindingCount,
  );

  return {
    warnTotalVertices,
    criticalTotalVertices,
    warnTotalTriangles,
    criticalTotalTriangles,
    warnMaxMeshTriangles,
    criticalMaxMeshTriangles,
    warnMaterialCount,
    criticalMaterialCount,
    warnTextureVramBytes,
    criticalTextureVramBytes,
    warnDenseFindingCount,
  };
}

function formatInteger(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

function formatMiB(bytes: number): string {
  return `${(bytes / MIB).toFixed(1)} MiB`;
}

type GltfAccessorLike = {
  count?: unknown;
};

type GltfPrimitiveLike = {
  indices?: unknown;
  attributes?: Record<string, unknown>;
  mode?: unknown;
};

type GltfMeshLike = {
  name?: unknown;
  primitives?: unknown;
};

type GltfNodeLike = {
  mesh?: unknown;
  children?: unknown;
  extensions?: Record<string, unknown>;
};

type GltfBufferViewLike = {
  byteLength?: unknown;
};

type GltfImageLike = {
  mimeType?: unknown;
  uri?: unknown;
  bufferView?: unknown;
  extras?: Record<string, unknown>;
};

function countNodeMeshInstances(
  gltf: Record<string, unknown>,
  meshCount: number,
): number[] {
  const counts = new Array<number>(meshCount).fill(0);
  const nodes = Array.isArray(gltf.nodes) ? (gltf.nodes as GltfNodeLike[]) : [];
  const accessors = Array.isArray(gltf.accessors) ? (gltf.accessors as GltfAccessorLike[]) : [];
  const childSet = new Set<number>();
  for (const node of nodes) {
    if (!isPlainObject(node) || !Array.isArray(node.children)) continue;
    for (const child of node.children) {
      if (isNonNegativeSafeInteger(child)) childSet.add(child);
    }
  }

  let roots: number[] = [];
  if (Array.isArray(gltf.scenes)) {
    const sceneIndex = isNonNegativeSafeInteger(gltf.scene) ? gltf.scene : 0;
    const activeScene = gltf.scenes[sceneIndex];
    if (isPlainObject(activeScene) && Array.isArray(activeScene.nodes)) {
      roots = activeScene.nodes.filter(isNonNegativeSafeInteger);
    }
  }
  if (roots.length === 0) {
    for (let index = 0; index < nodes.length; index += 1) {
      if (!childSet.has(index)) roots.push(index);
    }
  }

  const visit = (nodeIndex: number, ancestors: Set<number>): void => {
    if (ancestors.has(nodeIndex) || ancestors.size > 256) return;
    const node = nodes[nodeIndex];
    if (!isPlainObject(node)) return;
    if (isNonNegativeSafeInteger(node.mesh) && node.mesh < meshCount) {
      let instanceAmount = 1;
      const gpuInstancing = isPlainObject(node.extensions)
        ? node.extensions.EXT_mesh_gpu_instancing
        : undefined;
      if (isPlainObject(gpuInstancing) && isPlainObject(gpuInstancing.attributes)) {
        const attrAccessorCounts = Object.values(gpuInstancing.attributes)
          .filter(isNonNegativeSafeInteger)
          .map((accessorIndex) => accessors[accessorIndex]?.count)
          .filter(isNonNegativeSafeInteger);
        if (attrAccessorCounts.length > 0) {
          instanceAmount = attrAccessorCounts[0];
        }
      }
      counts[node.mesh] += instanceAmount;
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(nodeIndex);
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (isNonNegativeSafeInteger(child)) visit(child, nextAncestors);
      }
    }
  };

  for (const root of roots) visit(root, new Set());
  return counts.map((entry) => (entry > 0 ? entry : 1));
}

function estimateImageVramBytes(
  image: GltfImageLike,
  bufferViews: readonly GltfBufferViewLike[],
  hasKtx2Extension: boolean,
  explicitDimension?: { width: number; height: number; isKtx2?: boolean } | null,
): { bytes: number; estimated: boolean } {
  const mime = typeof image.mimeType === 'string' ? image.mimeType.toLowerCase().trim() : '';
  const uri = typeof image.uri === 'string' ? image.uri.toLowerCase().trim() : '';
  const isKtx2 =
    explicitDimension?.isKtx2 === true
    || mime === 'image/ktx2'
    || uri.endsWith('.ktx2')
    || (hasKtx2Extension && !mime && !uri);

  if (
    explicitDimension
    && Number.isFinite(explicitDimension.width)
    && explicitDimension.width > 0
    && Number.isFinite(explicitDimension.height)
    && explicitDimension.height > 0
  ) {
    const bytesPerPixel = isKtx2 ? 1 : 4;
    return {
      bytes: Math.ceil(explicitDimension.width * explicitDimension.height * bytesPerPixel * MIPMAP_FACTOR),
      estimated: false,
    };
  }

  const extrasWidth = isPlainObject(image.extras) ? image.extras.width : undefined;
  const extrasHeight = isPlainObject(image.extras) ? image.extras.height : undefined;
  if (
    typeof extrasWidth === 'number'
    && Number.isFinite(extrasWidth)
    && extrasWidth > 0
    && typeof extrasHeight === 'number'
    && Number.isFinite(extrasHeight)
    && extrasHeight > 0
  ) {
    const bytesPerPixel = isKtx2 ? 1 : 4;
    return {
      bytes: Math.ceil(extrasWidth * extrasHeight * bytesPerPixel * MIPMAP_FACTOR),
      estimated: false,
    };
  }

  if (isNonNegativeSafeInteger(image.bufferView)) {
    const byteLength = bufferViews[image.bufferView]?.byteLength;
    if (typeof byteLength === 'number' && Number.isFinite(byteLength) && byteLength > 0) {
      if (isKtx2) return { bytes: Math.ceil(byteLength * 1.15), estimated: true };
      if (mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/webp') {
        return { bytes: Math.ceil(byteLength * 12 * MIPMAP_FACTOR), estimated: true };
      }
      if (mime === 'image/png') {
        return { bytes: Math.ceil(byteLength * 4 * MIPMAP_FACTOR), estimated: true };
      }
      return { bytes: Math.ceil(byteLength * 6 * MIPMAP_FACTOR), estimated: true };
    }
  }

  return {
    bytes: isKtx2 ? FALLBACK_UNKNOWN_KTX2_IMAGE_BYTES : FALLBACK_UNKNOWN_UNCOMPRESSED_IMAGE_BYTES,
    estimated: true,
  };
}

/**
 * 仅依据源 glTF/GLB JSON 元数据提取几何、材质、贴图显存与压缩统计（不读取 BIN 主体，不修改源文件）。
 */
export function extractModelImportDensityStatsFromGltfJson(
  gltfJson: unknown,
  options: Pick<
    ModelImportDensityGovernanceOptions,
    'unitScaleToMeters' | 'sourceScripted' | 'libraryKind' | 'fileSizeBytes' | 'imageDimensions'
  > = {},
): ModelImportDensityStats {
  if (!isPlainObject(gltfJson)) {
    throw new Error('源 glTF JSON 不是有效对象。');
  }

  const unitScaleToMeters =
    typeof options.unitScaleToMeters === 'number'
    && Number.isFinite(options.unitScaleToMeters)
    && options.unitScaleToMeters > 0
      ? options.unitScaleToMeters
      : 1;

  const density = analyzeGltfJson(gltfJson, DEFAULT_THRESHOLDS, { unitScaleToMeters });
  const meshes = Array.isArray(gltfJson.meshes) ? (gltfJson.meshes as GltfMeshLike[]) : [];
  const accessors = Array.isArray(gltfJson.accessors)
    ? (gltfJson.accessors as GltfAccessorLike[])
    : [];
  const bufferViews = Array.isArray(gltfJson.bufferViews)
    ? (gltfJson.bufferViews as GltfBufferViewLike[])
    : [];
  const images = Array.isArray(gltfJson.images) ? (gltfJson.images as GltfImageLike[]) : [];
  const extensionsUsed = Array.isArray(gltfJson.extensionsUsed)
    ? gltfJson.extensionsUsed.filter((item): item is string => typeof item === 'string')
    : [];

  const instanceCounts = countNodeMeshInstances(gltfJson, meshes.length);

  let uniqueVertices = 0;
  let totalVertices = 0;
  let allVerticesKnown = true;
  let maxMeshTriangles = 0;
  let maxMeshName: string | null = null;
  let anyMeshTrianglesKnown = meshes.length === 0;

  for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
    const mesh = meshes[meshIndex];
    if (!isPlainObject(mesh)) continue;
    const primitives = Array.isArray(mesh.primitives)
      ? (mesh.primitives as GltfPrimitiveLike[])
      : [];
    let meshTriangles = 0;
    let meshTrianglesKnown = true;
    let meshVertices = 0;
    let meshVerticesKnown = true;

    for (const primitive of primitives) {
      if (!isPlainObject(primitive)) continue;
      const positionAccessorIndex = isPlainObject(primitive.attributes)
        ? primitive.attributes.POSITION
        : undefined;
      const positionAccessor = isNonNegativeSafeInteger(positionAccessorIndex)
        ? accessors[positionAccessorIndex]
        : undefined;
      const positionCount = positionAccessor?.count;
      if (isNonNegativeSafeInteger(positionCount)) {
        meshVertices += positionCount;
      } else {
        meshVerticesKnown = false;
      }

      const mode = typeof primitive.mode === 'number' ? primitive.mode : 4;
      const elementCount = isNonNegativeSafeInteger(primitive.indices)
        ? accessors[primitive.indices]?.count
        : positionCount;
      if (mode >= 0 && mode <= 3) {
        // 点/线图元三角面数为 0。
      } else if (
        !isNonNegativeSafeInteger(elementCount)
        || (mode === 4 && elementCount % 3 !== 0)
        || mode < 0
        || mode > 6
      ) {
        meshTrianglesKnown = false;
      } else {
        meshTriangles += mode === 4 ? elementCount / 3 : Math.max(0, elementCount - 2);
      }
    }

    if (meshVerticesKnown) {
      uniqueVertices += meshVertices;
      totalVertices += meshVertices * (instanceCounts[meshIndex] ?? 1);
    } else {
      allVerticesKnown = false;
    }

    if (meshTrianglesKnown) {
      anyMeshTrianglesKnown = true;
      if (meshTriangles > maxMeshTriangles || (meshTriangles === maxMeshTriangles && maxMeshName === null && meshTriangles > 0)) {
        maxMeshTriangles = meshTriangles;
        maxMeshName = typeof mesh.name === 'string' && mesh.name.trim()
          ? mesh.name.trim().slice(0, 160)
          : `mesh-${meshIndex}`;
      }
    }
  }

  let estimatedTextureVramBytes = 0;
  let textureVramEstimated = false;
  for (let imageIndex = 0; imageIndex < images.length; imageIndex += 1) {
    const image = images[imageIndex];
    if (!isPlainObject(image)) continue;
    const imageEstimate = estimateImageVramBytes(
      image,
      bufferViews,
      density.compression.ktx2,
      options.imageDimensions?.[imageIndex],
    );
    estimatedTextureVramBytes += imageEstimate.bytes;
    if (imageEstimate.estimated) textureVramEstimated = true;
  }

  return {
    totalVertices: allVerticesKnown ? totalVertices : null,
    uniqueVertices: allVerticesKnown ? uniqueVertices : null,
    totalTriangles: density.triangles,
    uniqueTriangles: density.uniqueTriangles,
    maxMeshTriangles: anyMeshTrianglesKnown ? maxMeshTriangles : null,
    maxMeshName,
    meshCount: density.meshCount,
    materialCount: density.materials,
    textureCount: density.textures,
    estimatedTextureVramBytes,
    textureVramEstimated,
    fileSizeBytes: options.fileSizeBytes ?? null,
    compression: {
      draco: density.compression.draco,
      meshopt: density.compression.meshopt,
      ktx2: density.compression.ktx2,
      quantization: extensionsUsed.includes('KHR_mesh_quantization'),
      unsupportedKhrMeshopt: extensionsUsed.includes('KHR_meshopt_compression'),
    },
    denseFindingCount: density.findings.length,
    sourceScripted: Boolean(options.sourceScripted),
    libraryKind: options.libraryKind,
    sourceDensityStatus: density.unknownReasons.length > 0 ? 'partial' : 'computed',
  };
}

/**
 * 纯同步评估源模型密度治理结论，输出分级告警（pass/warn/critical）与精准中文整改建议。
 * 默认 mode='advisory' 零阻断现有导入；仅调用方显式传 mode='strict' 时拦截 critical 资产。
 */
export function evaluateModelImportDensityGovernance(
  stats: ModelImportDensityStats,
  options: Pick<ModelImportDensityGovernanceOptions, 'mode' | 'thresholds'> = {},
): ModelImportDensityGovernanceReport {
  const mode: ModelImportGovernanceMode = options.mode === 'strict' ? 'strict' : 'advisory';
  const thresholds = resolveModelImportDensityThresholds(options.thresholds);
  const triggers: ModelImportGovernanceTrigger[] = [];
  const recommendations: string[] = [];
  const notes: string[] = [];
  const pushRecommendation = (text: string): void => {
    if (!recommendations.includes(text)) recommendations.push(text);
  };

  if (typeof stats.totalVertices === 'number' && Number.isFinite(stats.totalVertices)) {
    if (stats.totalVertices >= thresholds.criticalTotalVertices) {
      triggers.push({
        code: 'total-vertices-critical',
        severity: 'critical',
        metric: 'totalVertices',
        actual: stats.totalVertices,
        threshold: thresholds.criticalTotalVertices,
        message: `源模型总顶点数达到 ${formatInteger(stats.totalVertices)}，超出严重阈值 ${formatInteger(thresholds.criticalTotalVertices)}。`,
      });
    } else if (stats.totalVertices >= thresholds.warnTotalVertices) {
      triggers.push({
        code: 'total-vertices-warn',
        severity: 'warn',
        metric: 'totalVertices',
        actual: stats.totalVertices,
        threshold: thresholds.warnTotalVertices,
        message: `源模型总顶点数达到 ${formatInteger(stats.totalVertices)}，超出告警阈值 ${formatInteger(thresholds.warnTotalVertices)}。`,
      });
    }
  }

  if (typeof stats.totalTriangles === 'number' && Number.isFinite(stats.totalTriangles)) {
    if (stats.totalTriangles >= thresholds.criticalTotalTriangles) {
      triggers.push({
        code: 'total-triangles-critical',
        severity: 'critical',
        metric: 'totalTriangles',
        actual: stats.totalTriangles,
        threshold: thresholds.criticalTotalTriangles,
        message: `源模型总三角面数达到 ${formatInteger(stats.totalTriangles)}，超出严重阈值 ${formatInteger(thresholds.criticalTotalTriangles)}。`,
      });
    } else if (stats.totalTriangles >= thresholds.warnTotalTriangles) {
      triggers.push({
        code: 'total-triangles-warn',
        severity: 'warn',
        metric: 'totalTriangles',
        actual: stats.totalTriangles,
        threshold: thresholds.warnTotalTriangles,
        message: `源模型总三角面数达到 ${formatInteger(stats.totalTriangles)}，超出告警阈值 ${formatInteger(thresholds.warnTotalTriangles)}。`,
      });
    }
  }

  if (typeof stats.maxMeshTriangles === 'number' && Number.isFinite(stats.maxMeshTriangles)) {
    const meshLabel = stats.maxMeshName ? `（${stats.maxMeshName}）` : '';
    if (stats.maxMeshTriangles >= thresholds.criticalMaxMeshTriangles) {
      triggers.push({
        code: 'max-mesh-triangles-critical',
        severity: 'critical',
        metric: 'maxMeshTriangles',
        actual: stats.maxMeshTriangles,
        threshold: thresholds.criticalMaxMeshTriangles,
        message: `单网格${meshLabel}三角面数达到 ${formatInteger(stats.maxMeshTriangles)}，超出严重阈值 ${formatInteger(thresholds.criticalMaxMeshTriangles)}。`,
      });
    } else if (stats.maxMeshTriangles >= thresholds.warnMaxMeshTriangles) {
      triggers.push({
        code: 'max-mesh-triangles-warn',
        severity: 'warn',
        metric: 'maxMeshTriangles',
        actual: stats.maxMeshTriangles,
        threshold: thresholds.warnMaxMeshTriangles,
        message: `单网格${meshLabel}三角面数达到 ${formatInteger(stats.maxMeshTriangles)}，超出告警阈值 ${formatInteger(thresholds.warnMaxMeshTriangles)}。`,
      });
    }
  }

  if (typeof stats.materialCount === 'number' && Number.isFinite(stats.materialCount)) {
    if (stats.materialCount >= thresholds.criticalMaterialCount) {
      triggers.push({
        code: 'material-count-critical',
        severity: 'critical',
        metric: 'materialCount',
        actual: stats.materialCount,
        threshold: thresholds.criticalMaterialCount,
        message: `源模型材质数量达到 ${formatInteger(stats.materialCount)}，超出严重阈值 ${formatInteger(thresholds.criticalMaterialCount)}，将导致大量 Draw Call 与材质切换开销。`,
      });
    } else if (stats.materialCount >= thresholds.warnMaterialCount) {
      triggers.push({
        code: 'material-count-warn',
        severity: 'warn',
        metric: 'materialCount',
        actual: stats.materialCount,
        threshold: thresholds.warnMaterialCount,
        message: `源模型材质数量达到 ${formatInteger(stats.materialCount)}，超出告警阈值 ${formatInteger(thresholds.warnMaterialCount)}。`,
      });
    }
  }

  if (
    typeof stats.estimatedTextureVramBytes === 'number'
    && Number.isFinite(stats.estimatedTextureVramBytes)
  ) {
    if (stats.estimatedTextureVramBytes >= thresholds.criticalTextureVramBytes) {
      triggers.push({
        code: 'texture-vram-critical',
        severity: 'critical',
        metric: 'estimatedTextureVramBytes',
        actual: stats.estimatedTextureVramBytes,
        threshold: thresholds.criticalTextureVramBytes,
        message: `估算贴图显存占用约 ${formatMiB(stats.estimatedTextureVramBytes)}，超出严重阈值 ${formatMiB(thresholds.criticalTextureVramBytes)}。`,
      });
    } else if (stats.estimatedTextureVramBytes >= thresholds.warnTextureVramBytes) {
      triggers.push({
        code: 'texture-vram-warn',
        severity: 'warn',
        metric: 'estimatedTextureVramBytes',
        actual: stats.estimatedTextureVramBytes,
        threshold: thresholds.warnTextureVramBytes,
        message: `估算贴图显存占用约 ${formatMiB(stats.estimatedTextureVramBytes)}，超出告警阈值 ${formatMiB(thresholds.warnTextureVramBytes)}。`,
      });
    }
  }

  const denseFindingCount = stats.denseFindingCount ?? 0;
  if (denseFindingCount >= thresholds.warnDenseFindingCount) {
    triggers.push({
      code: 'dense-small-mesh-warn',
      severity: 'warn',
      metric: 'denseFindingCount',
      actual: denseFindingCount,
      threshold: thresholds.warnDenseFindingCount,
      message: `发现 ${denseFindingCount} 个小尺寸超高密度网格，可能存在未清理的高模装饰件或倒角细节。`,
    });
  }

  if (stats.compression.unsupportedKhrMeshopt) {
    triggers.push({
      code: 'unsupported-khr-meshopt-warn',
      severity: 'warn',
      metric: 'compression',
      actual: 1,
      threshold: 0,
      message: '检测到 KHR_meshopt_compression 扩展；当前 Babylon.js 9.12.0 仅支持 EXT_meshopt_compression。',
    });
  }

  const hasCritical = triggers.some((trigger) => trigger.severity === 'critical');
  const hasWarn = triggers.length > 0;
  const level: ModelImportGovernanceLevel = hasCritical ? 'critical' : hasWarn ? 'warn' : 'pass';

  // 生成精准、可执行的中文整改建议（只建议治理，绝不静默删面或改写源文件）。
  const hasGeometryPressure = triggers.some(
    (trigger) =>
      trigger.metric === 'totalVertices'
      || trigger.metric === 'totalTriangles'
      || trigger.metric === 'maxMeshTriangles',
  );
  const hasMaterialPressure = triggers.some((trigger) => trigger.metric === 'materialCount');
  const hasTexturePressure = triggers.some(
    (trigger) => trigger.metric === 'estimatedTextureVramBytes',
  );

  if (hasGeometryPressure) {
    pushRecommendation(
      '建议在 Blender/DCC 源头排查超高模装饰件、紧固件与非必要倒角，按部件拆分网格或优化源拓扑后再导出（本治理门禁不会静默删面或修改源模型）。',
    );
  }
  if (denseFindingCount >= thresholds.warnDenseFindingCount) {
    pushRecommendation(
      '建议执行 npm run report:model-density 定位小体积超高面数配件，优先清理不可见内部结构或过密装饰件。',
    );
  }
  if (hasMaterialPressure) {
    pushRecommendation(
      '建议在 Blender/DCC 源头合并重复或等价 PBR 材质、清理冗余材质槽，以减少运行时材质绑定与 Draw Call 开销。',
    );
  }
  if (hasTexturePressure || ((stats.textureCount ?? 0) > 0 && !stats.compression.ktx2 && level !== 'pass')) {
    pushRecommendation(
      '建议执行 npm run optimize:environment-glb 或启用 DIST 发布 KTX2（KHR_texture_basisu）纹理压缩与分级（颜色贴图走 ETC1S，法线/ORM 数据贴图走 UASTC，勿压制 Cycles RGBM Lightmap）。',
    );
  }
  if (
    hasGeometryPressure
    && !stats.compression.meshopt
    && !stats.compression.draco
  ) {
    pushRecommendation(
      '建议在离线优化或 DIST 发布链路启用 EXT_meshopt_compression 无损几何压缩（请确保使用 EXT_meshopt_compression，勿产出 KHR_meshopt_compression）。',
    );
  }
  if (stats.compression.unsupportedKhrMeshopt) {
    pushRecommendation(
      '请将离线压缩产物中的 KHR_meshopt_compression 重新导出为 Babylon 9.12.0 原生支持的 EXT_meshopt_compression。',
    );
  }
  if (level === 'critical') {
    pushRecommendation(
      '若确属超大园区/多车间生产资产，建议配合外部空间分块流式加载，并在获得产品侧明确审批后按需使用显式 opt-in 远景原生 LOD 控制器（默认严格关闭）。',
    );
  }

  if (stats.sourceScripted) {
    notes.push('源模型包含外置脚本，统计仅覆盖源 GLB 静态数据，脚本运行时动态生成几何未计入。');
  }
  if (stats.textureVramEstimated && (stats.textureCount ?? 0) > 0) {
    notes.push('贴图显存字节为基于 GLB JSON 块与缓冲长度的只读估算，未将二进制纹理主体载入内存。');
  }

  const blocked = mode === 'strict' && level === 'critical';
  const criticalMessages = triggers
    .filter((trigger) => trigger.severity === 'critical')
    .map((trigger) => trigger.message);
  const blockReason = blocked
    ? `严格导入治理模式拦截：${criticalMessages.join(' ')}`
    : null;

  let summary: string;
  if (level === 'pass') {
    summary = '源模型密度与资源规模符合导入治理基线，无需额外整改。';
  } else if (level === 'warn') {
    summary = `源模型触发 ${triggers.length} 项高模密度告警（仅提醒，不阻断导入），建议按清单优化资产源头或 DIST 压缩配置。`;
  } else if (blocked) {
    summary = `源模型触发 ${criticalMessages.length} 项严重超限指标，已在 strict 模式下拦截导入。`;
  } else {
    summary = `源模型触发 ${criticalMessages.length} 项严重高模/显存超限告警（当前为 advisory 提示模式，未阻断导入），强烈建议源头治理后再发布。`;
  }

  return {
    schemaVersion: 1,
    nonDestructive: true,
    mode,
    level,
    blocked,
    blockReason,
    summary,
    stats,
    thresholds,
    triggers,
    recommendations,
    notes,
  };
}

/**
 * 仅从已有 SourceModelDensity 构建基础治理报告（当无法读取 GLB JSON 时的轻量回退）。
 */
export function evaluateGovernanceFromSourceDensity(
  sourceDensity: SourceModelDensity,
  options: Pick<
    ModelImportDensityGovernanceOptions,
    'mode' | 'thresholds' | 'libraryKind' | 'fileSizeBytes'
  > = {},
): ModelImportDensityGovernanceReport {
  let maxMeshTriangles: number | null = null;
  let maxMeshName: string | null = null;
  for (const finding of sourceDensity.findings) {
    if (maxMeshTriangles === null || finding.triangles > maxMeshTriangles) {
      maxMeshTriangles = finding.triangles;
      maxMeshName = finding.mesh;
    }
  }
  return evaluateModelImportDensityGovernance(
    {
      totalVertices: null,
      uniqueVertices: null,
      totalTriangles: sourceDensity.triangles,
      uniqueTriangles: sourceDensity.uniqueTriangles,
      maxMeshTriangles,
      maxMeshName,
      meshCount: sourceDensity.meshCount,
      materialCount: null,
      textureCount: null,
      estimatedTextureVramBytes: null,
      fileSizeBytes: options.fileSizeBytes ?? sourceDensity.sourceFile?.size ?? null,
      compression: { draco: false, meshopt: false, ktx2: false },
      denseFindingCount: sourceDensity.findingCount,
      sourceScripted: sourceDensity.sourceScripted,
      libraryKind: options.libraryKind,
      sourceDensityStatus: sourceDensity.status,
    },
    options,
  );
}

/**
 * 对磁盘上的模型文件执行只读高模密度治理评估。
 * 仅读取 GLB 头部与 JSON 块，不加载 BIN 数据、不修改或删减用户源文件；非 GLB 或读取失败时优雅降级不阻断既有导入。
 */
export async function inspectModelFileImportDensityGovernance(
  modelFilePath: string,
  options: ModelImportDensityGovernanceOptions = {},
): Promise<ModelImportDensityGovernanceReport> {
  const extension = path.extname(modelFilePath).toLowerCase();
  if (extension !== '.glb') {
    if (options.sourceModelDensity) {
      return evaluateGovernanceFromSourceDensity(options.sourceModelDensity, options);
    }
    return evaluateModelImportDensityGovernance(
      {
        totalVertices: null,
        totalTriangles: null,
        maxMeshTriangles: null,
        meshCount: null,
        materialCount: null,
        textureCount: null,
        estimatedTextureVramBytes: null,
        fileSizeBytes: options.fileSizeBytes ?? null,
        compression: { draco: false, meshopt: false, ktx2: false },
        denseFindingCount: 0,
        sourceScripted: Boolean(options.sourceScripted),
        libraryKind: options.libraryKind,
        sourceDensityStatus: 'unavailable',
      },
      options,
    );
  }

  try {
    const [stat, gltfJson] = await Promise.all([
      fs.lstat(modelFilePath),
      readGlbModelJsonDocument(modelFilePath),
    ]);
    const stats = extractModelImportDensityStatsFromGltfJson(gltfJson, {
      unitScaleToMeters: options.unitScaleToMeters ?? options.sourceModelDensity?.unitScaleToMeters ?? 1,
      sourceScripted: options.sourceScripted ?? options.sourceModelDensity?.sourceScripted ?? false,
      libraryKind: options.libraryKind,
      fileSizeBytes: options.fileSizeBytes ?? stat.size,
      imageDimensions: options.imageDimensions,
    });
    if (options.sourceModelDensity) {
      stats.denseFindingCount = Math.max(
        stats.denseFindingCount ?? 0,
        options.sourceModelDensity.findingCount,
      );
      stats.sourceDensityStatus = options.sourceModelDensity.status;
    }
    return evaluateModelImportDensityGovernance(stats, options);
  } catch {
    if (options.sourceModelDensity) {
      return evaluateGovernanceFromSourceDensity(options.sourceModelDensity, options);
    }
    return evaluateModelImportDensityGovernance(
      {
        totalVertices: null,
        totalTriangles: null,
        maxMeshTriangles: null,
        meshCount: null,
        materialCount: null,
        textureCount: null,
        estimatedTextureVramBytes: null,
        fileSizeBytes: options.fileSizeBytes ?? null,
        compression: { draco: false, meshopt: false, ktx2: false },
        denseFindingCount: 0,
        sourceScripted: Boolean(options.sourceScripted),
        libraryKind: options.libraryKind,
        sourceDensityStatus: 'unavailable',
      },
      options,
    );
  }
}
