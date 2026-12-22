import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { PaintingLineMapDeclaration } from '../../../../editor/model/paintingLineMap';
import { resolvePaintingLineSourceSegmentId } from '../../../../editor/model/paintingLineSourceSelection';
import { LIGHTING_UV_ATTRIBUTE } from '../../BakedLightingMaterialPlugin';
import {
  markPaintingLineCarrierSourceMeshSuppressed,
  registerPaintingLineStaticHighlightHandler,
  removeMeshesFromSceneFast,
  restoreMeshesToScene,
  unregisterPaintingLineStaticHighlightHandler,
} from './paintingLineBatchSuppression';

export type PaintingLineSegmentFaceRange = {
  startFace: number;
  endFace: number;
  segmentId: string;
};

export type PaintingLineStaticBatchMetrics = {
  sourceMeshCount: number;
  batchedSourceMeshCount: number;
  mergedMeshCount: number;
  skippedMeshCount: number;
  finalDrawCallCount: number;
};

type BatchRole = 'carryTrack' | 'centerlines' | 'static';

type SupportedAttributeKind = 'position' | 'normal' | 'uv' | 'uv2' | 'color' | 'tangent';

const SUPPORTED_ATTRIBUTE_KINDS = new Set<string>([
  VertexBuffer.PositionKind,
  VertexBuffer.NormalKind,
  VertexBuffer.UVKind,
  VertexBuffer.UV2Kind,
  VertexBuffer.ColorKind,
  VertexBuffer.TangentKind,
]);

const ATTRIBUTE_STRIDES: Record<SupportedAttributeKind, number> = {
  position: 3,
  normal: 3,
  uv: 2,
  uv2: 2,
  color: 4,
  tangent: 4,
};

/** 单批次顶点上限保持在 16-bit 索引边界内，兼顾极少 Draw Call 与更小显存索引缓冲。 */
const MAX_BATCH_VERTICES = 65_000;
/** 只有跨度与顶点数同时达到阈值的大片网格才启用 80m 空间分块，兼顾远景合批与近景视锥/CSM 裁剪。 */
const SPATIAL_SPLIT_MIN_SPAN_METERS = 120;
const SPATIAL_SPLIT_MIN_VERTICES = 25_000;
const SPATIAL_CELL_METERS = 80;
const MIN_POSITIVE_DETERMINANT = 1e-9;

type MergeCandidate = {
  source: AbstractMesh;
  geometrySource: Mesh;
  role: BatchRole;
  segmentId: string | null;
  fillMode: number;
  material: Material | null;
  kinds: SupportedAttributeKind[];
  vertexCount: number;
  indexCount: number;
  relativeMatrix: Matrix;
  flipWinding: boolean;
  centerX: number;
  centerZ: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  groupKey: string;
};

type SavedSourceState = {
  enabled: boolean;
  visible: boolean;
  pickable: boolean;
  removedFromScene: boolean;
};

export class PaintingLineStaticMeshBatch {
  private readonly savedStates: Map<AbstractMesh, SavedSourceState>;
  private readonly suppressedSourceSet: Set<AbstractMesh>;
  private readonly highlightedSources = new Set<AbstractMesh>();
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly mapRoot: TransformNode,
    public readonly batchMeshes: readonly Mesh[],
    savedStates: Map<AbstractMesh, SavedSourceState>,
    private readonly metrics: PaintingLineStaticBatchMetrics,
  ) {
    this.savedStates = savedStates;
    this.suppressedSourceSet = new Set(savedStates.keys());
    registerPaintingLineStaticHighlightHandler(mapRoot, (meshes) => this.setHighlightOverride(meshes as readonly AbstractMesh[]));
  }

  get suppressedSources(): ReadonlySet<AbstractMesh> {
    return this.suppressedSourceSet;
  }

  getMetrics(): PaintingLineStaticBatchMetrics {
    return { ...this.metrics };
  }

  /** 仅临时唤醒当前选中的单段源网格供 SelectionOutlineLayer 描边，取消选段立即重新隐藏并移出场景评估列表。 */
  setHighlightOverride(meshes: readonly AbstractMesh[]): void {
    if (this.disposed) return;
    const next = new Set<AbstractMesh>();
    for (const mesh of meshes) {
      if (this.savedStates.has(mesh) && !mesh.isDisposed()) next.add(mesh);
    }
    const toRemove = new Set<AbstractMesh>();
    for (const previous of this.highlightedSources) {
      if (next.has(previous)) continue;
      if (!previous.isDisposed()) {
        previous.isVisible = false;
        previous.isPickable = false;
        previous.setEnabled(false);
        if (this.savedStates.get(previous)?.removedFromScene) {
          toRemove.add(previous);
        }
      }
      this.highlightedSources.delete(previous);
    }
    if (toRemove.size > 0) {
      removeMeshesFromSceneFast(this.scene, toRemove);
    }
    const toRestore: AbstractMesh[] = [];
    for (const mesh of next) {
      if (this.highlightedSources.has(mesh)) continue;
      if (this.savedStates.get(mesh)?.removedFromScene) {
        toRestore.push(mesh);
      }
      mesh.setEnabled(true);
      mesh.isVisible = true;
      mesh.isPickable = false;
      this.highlightedSources.add(mesh);
    }
    if (toRestore.length > 0) {
      restoreMeshesToScene(this.scene, toRestore);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    unregisterPaintingLineStaticHighlightHandler(this.mapRoot);
    this.highlightedSources.clear();
    for (const mesh of this.batchMeshes) {
      if (!mesh.isDisposed()) {
        // 共享源材质与纹理，仅释放合批新创建的几何体。
        mesh.dispose(false, false);
      }
    }
    const toRestore: AbstractMesh[] = [];
    for (const [source, state] of this.savedStates) {
      markPaintingLineCarrierSourceMeshSuppressed(source, false, 'static');
      if (source.isDisposed()) continue;
      source.setEnabled(state.enabled);
      source.isVisible = state.visible;
      source.isPickable = state.pickable;
      if (state.removedFromScene) toRestore.push(source);
    }
    if (toRestore.length > 0) {
      restoreMeshesToScene(this.scene, toRestore);
    }
    this.savedStates.clear();
    this.suppressedSourceSet.clear();
  }
}

export type CreatePaintingLineStaticMeshBatchOptions = {
  scene: Scene;
  mapRoot: TransformNode;
  contentRoot: TransformNode;
  declaration: PaintingLineMapDeclaration;
  entityId?: string;
};

/**
 * 在不改动源节点树、不改材质参数、不降画质的前提下，将涂装线静态碎片按材质与空间分块无损合并。
 */
export function createPaintingLineStaticMeshBatch(
  options: CreatePaintingLineStaticMeshBatchOptions,
): PaintingLineStaticMeshBatch | null {
  const { scene, mapRoot, contentRoot, declaration, entityId } = options;
  if (declaration.version !== 2 || contentRoot.isDisposed()) return null;

  contentRoot.computeWorldMatrix(true);
  const contentWorld = contentRoot.getWorldMatrix();
  const det = contentWorld.determinant();
  if (!Number.isFinite(det) || Math.abs(det) <= MIN_POSITIVE_DETERMINANT) return null;
  const inverseContentWorld = contentWorld.clone().invert();

  const allSourceMeshes = contentRoot
    .getChildMeshes(false)
    .filter((mesh) => (
      !mesh.isDisposed()
      && !mesh.metadata?.paintingLineStaticBatch
      && !mesh.metadata?.lightingDerived
      && !mesh.metadata?.digitalTwinEffectProxy
    ));

  const candidates: MergeCandidate[] = [];
  let renderableSourceCount = 0;

  for (const mesh of allSourceMeshes) {
    const geometrySource = resolveGeometrySource(mesh);
    if (!geometrySource || geometrySource.getTotalVertices() <= 0) continue;
    renderableSourceCount += 1;
    const candidate = inspectCandidate(mesh, geometrySource, contentRoot, inverseContentWorld, declaration);
    if (candidate) candidates.push(candidate);
  }

  if (candidates.length < 2) return null;

  const grouped = new Map<string, MergeCandidate[]>();
  for (const candidate of candidates) {
    const list = grouped.get(candidate.groupKey);
    if (list) list.push(candidate);
    else grouped.set(candidate.groupKey, [candidate]);
  }

  const batchMeshes: Mesh[] = [];
  const savedStates = new Map<AbstractMesh, SavedSourceState>();
  let batchOrdinal = 0;

  for (const group of grouped.values()) {
    if (group.length < 2) continue;
    const subBuckets = splitSpatialBuckets(group);
    for (const bucket of subBuckets) {
      if (bucket.length < 2) continue;
      const chunks = splitVertexChunks(bucket);
      for (const chunk of chunks) {
        if (chunk.length < 2) continue;
        const merged = buildMergedMesh(scene, contentRoot, chunk, batchOrdinal, entityId);
        if (!merged) continue;
        batchOrdinal += 1;
        batchMeshes.push(merged);
        for (const item of chunk) {
          const source = item.source;
          if (!savedStates.has(source)) {
            savedStates.set(source, {
              enabled: source.isEnabled(false),
              visible: source.isVisible,
              pickable: source.isPickable,
              removedFromScene: false,
            });
          }
          markPaintingLineCarrierSourceMeshSuppressed(source, true, 'static');
          source.isVisible = false;
          source.isPickable = false;
          source.setEnabled(false);
        }
      }
    }
  }

  if (batchMeshes.length === 0) return null;

  const removedFromScene = removeMeshesFromSceneFast(scene, new Set(savedStates.keys()));
  for (const source of removedFromScene) {
    const state = savedStates.get(source);
    if (state) state.removedFromScene = true;
  }

  const batchedSourceMeshCount = savedStates.size;
  const skippedMeshCount = Math.max(0, renderableSourceCount - batchedSourceMeshCount);
  const metrics: PaintingLineStaticBatchMetrics = {
    sourceMeshCount: renderableSourceCount,
    batchedSourceMeshCount,
    mergedMeshCount: batchMeshes.length,
    skippedMeshCount,
    finalDrawCallCount: skippedMeshCount + batchMeshes.length,
  };
  return new PaintingLineStaticMeshBatch(scene, mapRoot, batchMeshes, savedStates, metrics);
}

function resolveGeometrySource(mesh: AbstractMesh): Mesh | null {
  if (mesh instanceof InstancedMesh) {
    const source = mesh.sourceMesh;
    return source && !source.isDisposed() && Object.getPrototypeOf(source) === Mesh.prototype
      ? source
      : null;
  }
  return Object.getPrototypeOf(mesh) === Mesh.prototype ? (mesh as Mesh) : null;
}

function hasDisabledNodeBetween(mesh: AbstractMesh, stopAt: TransformNode): boolean {
  let current = mesh.parent;
  while (current && current !== stopAt) {
    if (current instanceof TransformNode && !current.isEnabled(false)) return true;
    current = current.parent;
  }
  return false;
}

function inspectCandidate(
  source: AbstractMesh,
  geometrySource: Mesh,
  contentRoot: TransformNode,
  inverseContentWorld: Matrix,
  declaration: PaintingLineMapDeclaration,
): MergeCandidate | null {
  if (
    !source.isEnabled(false)
    || !source.isVisible
    || source.visibility !== 1
    || hasDisabledNodeBetween(source, contentRoot)
    || source.hasVertexAlpha
    || source.skeleton
    || source.morphTargetManager
    || source.bakedVertexAnimationManager
    || source.billboardMode !== 0
    || source.infiniteDistance
    || source.renderOutline
    || source.renderOverlay
    || geometrySource.hasThinInstances
    || geometrySource.skeleton
    || geometrySource.morphTargetManager
    || geometrySource.bakedVertexAnimationManager
    || !geometrySource.geometry
    || geometrySource.subMeshes.length !== 1
  ) {
    return null;
  }

  const totalVertices = geometrySource.getTotalVertices();
  const totalIndices = geometrySource.getTotalIndices();
  if (totalVertices <= 0 || totalVertices > MAX_BATCH_VERTICES) return null;
  const subMesh = geometrySource.subMeshes[0];
  if (
    subMesh.verticesStart !== 0
    || subMesh.verticesCount !== totalVertices
    || (totalIndices > 0 && (subMesh.indexStart !== 0 || subMesh.indexCount !== totalIndices))
  ) {
    return null;
  }

  const material = source.material;
  if (!isMergeableMaterial(material, source)) return null;

  const fillMode = geometrySource.overrideRenderingFillMode
    ?? material?.fillMode
    ?? Constants.MATERIAL_TriangleFillMode;
  if (fillMode === Constants.MATERIAL_TriangleFillMode) {
    const effectiveIndices = totalIndices > 0 ? totalIndices : totalVertices;
    if (effectiveIndices % 3 !== 0) return null;
  } else if (fillMode === Constants.MATERIAL_LineListDrawMode) {
    const effectiveIndices = totalIndices > 0 ? totalIndices : totalVertices;
    if (effectiveIndices % 2 !== 0) return null;
  } else {
    return null;
  }

  const rawKinds = geometrySource.getVerticesDataKinds();
  if (!rawKinds.includes(VertexBuffer.PositionKind)) return null;
  if (rawKinds.includes(LIGHTING_UV_ATTRIBUTE)) return null;
  if (rawKinds.some((kind) => !SUPPORTED_ATTRIBUTE_KINDS.has(kind))) return null;
  const kinds = rawKinds.slice().sort() as SupportedAttributeKind[];
  if (!geometrySource.getVerticesData(VertexBuffer.PositionKind)) return null;

  source.computeWorldMatrix(true);
  const relativeMatrix = source.getWorldMatrix().multiply(inverseContentWorld);
  const determinant = relativeMatrix.determinant();
  if (!Number.isFinite(determinant) || Math.abs(determinant) <= MIN_POSITIVE_DETERMINANT) return null;
  const flipWinding = determinant < 0;
  for (let i = 0; i < 16; i += 1) {
    if (!Number.isFinite(relativeMatrix.m[i])) return null;
  }

  const localBox = geometrySource.getBoundingInfo().boundingBox;
  const minVec = localBox.minimum;
  const maxVec = localBox.maximum;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const corner = new Vector3();
  const transformed = new Vector3();
  for (let mask = 0; mask < 8; mask += 1) {
    corner.set(
      (mask & 1) ? maxVec.x : minVec.x,
      (mask & 2) ? maxVec.y : minVec.y,
      (mask & 4) ? maxVec.z : minVec.z,
    );
    Vector3.TransformCoordinatesToRef(corner, relativeMatrix, transformed);
    if (transformed.x < minX) minX = transformed.x;
    if (transformed.x > maxX) maxX = transformed.x;
    if (transformed.z < minZ) minZ = transformed.z;
    if (transformed.z > maxZ) maxZ = transformed.z;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return null;

  const segmentId = fillMode === Constants.MATERIAL_TriangleFillMode
    ? resolvePaintingLineSourceSegmentId(source, declaration)
    : null;
  const role: BatchRole = segmentId
    ? 'carryTrack'
    : fillMode === Constants.MATERIAL_LineListDrawMode
      ? 'centerlines'
      : 'static';

  const effectiveReceiveShadows = fillMode === Constants.MATERIAL_TriangleFillMode
    ? (source.receiveShadows ? 1 : 0)
    : 0;
  const groupKey = [
    role,
    fillMode,
    material?.uniqueId ?? -1,
    source.layerMask,
    source.renderingGroupId,
    source.alphaIndex,
    source.useVertexColors ? 1 : 0,
    source.applyFog ? 1 : 0,
    geometrySource.sideOrientation,
    geometrySource.overrideRenderingFillMode ?? -1,
    effectiveReceiveShadows,
    kinds.join(','),
  ].join('|');

  return {
    source,
    geometrySource,
    role,
    segmentId,
    fillMode,
    material,
    kinds,
    vertexCount: totalVertices,
    indexCount: totalIndices > 0 ? totalIndices : totalVertices,
    relativeMatrix,
    flipWinding,
    centerX: (minX + maxX) * 0.5,
    centerZ: (minZ + maxZ) * 0.5,
    minX,
    maxX,
    minZ,
    maxZ,
    groupKey,
  };
}

function isMergeableMaterial(material: Material | null, mesh: AbstractMesh): boolean {
  if (!material) return true;
  if (material instanceof MultiMaterial) return false;
  if (
    Boolean(material.customShaderNameResolve)
    || Boolean(material.shadowDepthWrapper)
    || material.stencil.enabled
    || (material.animations?.length ?? 0) > 0
  ) {
    return false;
  }
  try {
    if (material.needAlphaBlendingForMesh(mesh)) return false;
  } catch {
    return false;
  }
  if (material instanceof PBRMaterial) {
    if (
      material.subSurface.isRefractionEnabled
      || material.subSurface.isTranslucencyEnabled
      || material.subSurface.isScatteringEnabled
    ) {
      return false;
    }
  }
  return true;
}

function splitSpatialBuckets(group: readonly MergeCandidate[]): MergeCandidate[][] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let totalVertices = 0;
  for (const item of group) {
    if (item.minX < minX) minX = item.minX;
    if (item.maxX > maxX) maxX = item.maxX;
    if (item.minZ < minZ) minZ = item.minZ;
    if (item.maxZ > maxZ) maxZ = item.maxZ;
    totalVertices += item.vertexCount;
  }
  const span = Math.max(maxX - minX, maxZ - minZ);
  if (span <= SPATIAL_SPLIT_MIN_SPAN_METERS || totalVertices <= SPATIAL_SPLIT_MIN_VERTICES) {
    return [[...group]];
  }
  const byCell = new Map<string, MergeCandidate[]>();
  for (const item of group) {
    const cx = Math.floor(item.centerX / SPATIAL_CELL_METERS);
    const cz = Math.floor(item.centerZ / SPATIAL_CELL_METERS);
    const key = `${cx},${cz}`;
    const list = byCell.get(key);
    if (list) list.push(item);
    else byCell.set(key, [item]);
  }
  return [...byCell.values()];
}

function splitVertexChunks(bucket: readonly MergeCandidate[]): MergeCandidate[][] {
  const chunks: MergeCandidate[][] = [];
  let current: MergeCandidate[] = [];
  let currentVertices = 0;
  for (const item of bucket) {
    if (current.length > 0 && currentVertices + item.vertexCount > MAX_BATCH_VERTICES) {
      chunks.push(current);
      current = [];
      currentVertices = 0;
    }
    current.push(item);
    currentVertices += item.vertexCount;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function buildMergedMesh(
  scene: Scene,
  contentRoot: TransformNode,
  chunk: readonly MergeCandidate[],
  ordinal: number,
  entityId?: string,
): Mesh | null {
  const sample = chunk[0];
  let totalVertices = 0;
  let totalIndices = 0;
  for (const item of chunk) {
    totalVertices += item.vertexCount;
    totalIndices += item.indexCount;
  }

  const positions = new Float32Array(totalVertices * 3);
  const kindSet = new Set<string>(sample.kinds);
  const normals = kindSet.has(VertexBuffer.NormalKind) ? new Float32Array(totalVertices * 3) : null;
  const uvs = kindSet.has(VertexBuffer.UVKind) ? new Float32Array(totalVertices * 2) : null;
  const uv2s = kindSet.has(VertexBuffer.UV2Kind) ? new Float32Array(totalVertices * 2) : null;
  const colors = kindSet.has(VertexBuffer.ColorKind) ? new Float32Array(totalVertices * 4) : null;
  const tangents = kindSet.has(VertexBuffer.TangentKind) ? new Float32Array(totalVertices * 4) : null;
  const indices = totalVertices <= 65_535 ? new Uint16Array(totalIndices) : new Uint32Array(totalIndices);
  const faceRanges: PaintingLineSegmentFaceRange[] | null = sample.role === 'carryTrack' ? [] : null;

  let vertexOffset = 0;
  let indexOffset = 0;
  const tmpVec = new Vector3();
  const normalMatrix = new Matrix();

  for (const item of chunk) {
    const geo = item.geometrySource;
    const srcPos = geo.getVerticesData(VertexBuffer.PositionKind);
    if (!srcPos || srcPos.length < item.vertexCount * 3) return null;

    const m = item.relativeMatrix.m;
    const posStart = vertexOffset * 3;
    for (let v = 0; v < item.vertexCount; v += 1) {
      const i = v * 3;
      const x = srcPos[i];
      const y = srcPos[i + 1];
      const z = srcPos[i + 2];
      positions[posStart + i] = x * m[0] + y * m[4] + z * m[8] + m[12];
      positions[posStart + i + 1] = x * m[1] + y * m[5] + z * m[9] + m[13];
      positions[posStart + i + 2] = x * m[2] + y * m[6] + z * m[10] + m[14];
    }

    if (normals) {
      const srcNorm = geo.getVerticesData(VertexBuffer.NormalKind);
      if (!srcNorm || srcNorm.length < item.vertexCount * 3) return null;
      item.relativeMatrix.invertToRef(normalMatrix);
      normalMatrix.transposeToRef(normalMatrix);
      const nm = normalMatrix.m;
      for (let v = 0; v < item.vertexCount; v += 1) {
        const i = v * 3;
        const nx = srcNorm[i];
        const ny = srcNorm[i + 1];
        const nz = srcNorm[i + 2];
        const tx = nx * nm[0] + ny * nm[4] + nz * nm[8];
        const ty = nx * nm[1] + ny * nm[5] + nz * nm[9];
        const tz = nx * nm[2] + ny * nm[6] + nz * nm[10];
        const len = Math.hypot(tx, ty, tz);
        if (len > 1e-12) {
          normals[posStart + i] = tx / len;
          normals[posStart + i + 1] = ty / len;
          normals[posStart + i + 2] = tz / len;
        } else {
          normals[posStart + i] = 0;
          normals[posStart + i + 1] = 1;
          normals[posStart + i + 2] = 0;
        }
      }
    }

    if (tangents) {
      const srcTan = geo.getVerticesData(VertexBuffer.TangentKind);
      if (!srcTan || srcTan.length < item.vertexCount * 4) return null;
      const tanStart = vertexOffset * 4;
      for (let v = 0; v < item.vertexCount; v += 1) {
        const i = v * 4;
        Vector3.TransformNormalFromFloatsToRef(
          srcTan[i],
          srcTan[i + 1],
          srcTan[i + 2],
          item.relativeMatrix,
          tmpVec,
        );
        const len = tmpVec.length();
        if (len > 1e-12) {
          tangents[tanStart + i] = tmpVec.x / len;
          tangents[tanStart + i + 1] = tmpVec.y / len;
          tangents[tanStart + i + 2] = tmpVec.z / len;
        } else {
          tangents[tanStart + i] = 1;
          tangents[tanStart + i + 1] = 0;
          tangents[tanStart + i + 2] = 0;
        }
        tangents[tanStart + i + 3] = item.flipWinding ? -srcTan[i + 3] : srcTan[i + 3];
      }
    }

    if (uvs) {
      const srcUv = geo.getVerticesData(VertexBuffer.UVKind);
      if (!srcUv || srcUv.length < item.vertexCount * ATTRIBUTE_STRIDES.uv) return null;
      const count = item.vertexCount * 2;
      uvs.set(srcUv instanceof Float32Array ? srcUv.subarray(0, count) : srcUv.slice(0, count), vertexOffset * 2);
    }

    if (uv2s) {
      const srcUv2 = geo.getVerticesData(VertexBuffer.UV2Kind);
      if (!srcUv2 || srcUv2.length < item.vertexCount * ATTRIBUTE_STRIDES.uv2) return null;
      const count = item.vertexCount * 2;
      uv2s.set(srcUv2 instanceof Float32Array ? srcUv2.subarray(0, count) : srcUv2.slice(0, count), vertexOffset * 2);
    }

    if (colors) {
      const srcCol = geo.getVerticesData(VertexBuffer.ColorKind);
      if (!srcCol || srcCol.length < item.vertexCount * ATTRIBUTE_STRIDES.color) return null;
      const count = item.vertexCount * 4;
      colors.set(srcCol instanceof Float32Array ? srcCol.subarray(0, count) : srcCol.slice(0, count), vertexOffset * 4);
    }

    const srcIndices = geo.getIndices();
    const itemIndexStart = indexOffset;
    const startFace = indexOffset / 3;
    if (srcIndices && srcIndices.length > 0) {
      for (let i = 0; i < srcIndices.length; i += 1) {
        indices[indexOffset + i] = srcIndices[i] + vertexOffset;
      }
      indexOffset += srcIndices.length;
    } else {
      for (let v = 0; v < item.vertexCount; v += 1) {
        indices[indexOffset + v] = vertexOffset + v;
      }
      indexOffset += item.vertexCount;
    }
    // 真实 glTF 资产经 __root__ (scale 1,1,-1) 进入 contentRoot 正空间时，需按 VertexData.transform 规则翻转三角形绕序，
    // 再保留源 sideOrientation (CW) 抵消，使单面裁剪与原网格完全等价；线段无正反面不得翻转。
    if (item.flipWinding && item.fillMode === Constants.MATERIAL_TriangleFillMode) {
      for (let i = itemIndexStart; i + 2 < indexOffset; i += 3) {
        const tmp = indices[i + 1];
        indices[i + 1] = indices[i + 2];
        indices[i + 2] = tmp;
      }
    }
    if (faceRanges && item.segmentId) {
      const endFace = indexOffset / 3 - 1;
      if (endFace >= startFace) {
        faceRanges.push({ startFace, endFace, segmentId: item.segmentId });
      }
    }
    vertexOffset += item.vertexCount;
  }

  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.indices = indices;
  if (normals) vertexData.normals = normals;
  if (uvs) vertexData.uvs = uvs;
  if (uv2s) vertexData.uvs2 = uv2s;
  if (colors) vertexData.colors = colors;
  if (tangents) vertexData.tangents = tangents;

  const mesh = new Mesh(
    `${entityId ?? contentRoot.name}_paintingLineStaticBatch_${sample.role}_${ordinal}`,
    scene,
  );
  vertexData.applyToMesh(mesh, false);
  mesh.parent = contentRoot;
  mesh.position.setAll(0);
  mesh.rotation.setAll(0);
  mesh.scaling.setAll(1);
  mesh.material = sample.material;
  mesh.sideOrientation = sample.geometrySource.sideOrientation;
  const overrideFillMode = sample.geometrySource.overrideRenderingFillMode;
  if (overrideFillMode !== null && overrideFillMode !== undefined) {
    mesh.overrideRenderingFillMode = overrideFillMode;
  }
  mesh.layerMask = sample.source.layerMask;
  mesh.renderingGroupId = sample.source.renderingGroupId;
  mesh.alphaIndex = sample.source.alphaIndex;
  mesh.useVertexColors = sample.source.useVertexColors;
  mesh.applyFog = sample.source.applyFog;
  mesh.receiveShadows = sample.fillMode === Constants.MATERIAL_TriangleFillMode
    ? sample.source.receiveShadows
    : false;
  mesh.isPickable = sample.source.isPickable;
  mesh.metadata = {
    ...(entityId ? { editorEntityId: entityId } : {}),
    paintingLineStaticBatch: true,
    ...(faceRanges ? { paintingLineSegmentFaceRanges: faceRanges } : {}),
  };
  mesh.refreshBoundingInfo();
  return mesh;
}
