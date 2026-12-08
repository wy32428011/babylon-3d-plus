import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Vector3Data } from '../../editor/model/math';
import {
  ENTITY_ARRAY_MATRIX_DETERMINANT_EPSILON,
  type EntityArrayMatrixBatch,
  type EntityArrayRotationPreviewBatch,
  type EntityArrayRotationPreviewSession,
  type EntityArrayTransformPreviewBatch,
  type EntityArrayTranslationPreviewBatch,
  type EntityArrayTranslationPreviewSession,
} from './thinInstanceBatchTypes';
import {
  isFiniteMatrix,
  isFiniteMatrixData,
  isRigidTransformMatrix,
} from './thinInstanceMatrixBuilder';
import {
  calculateTransformedExtentToRef,
  cloneBoundingInfo,
  isFiniteVector3Data,
} from './thinInstanceFrustum';

export type EntityArrayTransformPreviewScratch = {
  readonly cullingInstanceMatrix: Matrix;
  readonly cullingWorldMatrix: Matrix;
  readonly cullingCenter: Vector3;
  readonly transformPreviewExtent: Vector3;
  readonly rotationPreviewDeltaMatrix: Matrix;
  readonly rotationPreviewBaselineMatrix: Matrix;
  readonly rotationPreviewResultMatrix: Matrix;
};

function collectSelectedEntityIndexes(
  entityIndexById: ReadonlyMap<string, number>,
  entityIds: ReadonlySet<string>,
): Set<number> {
  const selectedEntityIndexes = new Set<number>();
  for (const entityId of entityIds) {
    const entityIndex = entityIndexById.get(entityId);
    if (entityIndex !== undefined) selectedEntityIndexes.add(entityIndex);
  }
  return selectedEntityIndexes;
}

function collectMatchingSourceIndexes(
  sourceEntityIndexes: Uint32Array,
  selectedEntityIndexes: ReadonlySet<number>,
): Uint32Array | null {
  let matchCount = 0;
  for (let sourceIndex = 0; sourceIndex < sourceEntityIndexes.length; sourceIndex += 1) {
    if (selectedEntityIndexes.has(sourceEntityIndexes[sourceIndex])) matchCount += 1;
  }
  if (matchCount === 0) return null;
  const result = new Uint32Array(matchCount);
  let cursor = 0;
  for (let sourceIndex = 0; sourceIndex < sourceEntityIndexes.length; sourceIndex += 1) {
    if (selectedEntityIndexes.has(sourceEntityIndexes[sourceIndex])) {
      result[cursor] = sourceIndex;
      cursor += 1;
    }
  }
  return result;
}

/** 捕获目标逻辑实体的矩阵平移基线，后续预览始终按绝对 delta 重算。 */
export function createEntityTranslationPreviewSession(
  batches: readonly EntityArrayMatrixBatch[],
  entityIndexById: ReadonlyMap<string, number>,
  entityIds: ReadonlySet<string>,
): EntityArrayTranslationPreviewSession | null {
  const selectedEntityIndexes = collectSelectedEntityIndexes(entityIndexById, entityIds);
  if (selectedEntityIndexes.size === 0) return null;

  const previewBatches: EntityArrayTranslationPreviewBatch[] = [];
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    const sourceMatrices = batch.sourceMatrixBuffer;
    const sourceEntityIndexes = batch.sourceEntityIndexBuffer;
    if (!sourceMatrices || !sourceEntityIndexes) continue;

    const sourceInstanceIndexes = collectMatchingSourceIndexes(sourceEntityIndexes, selectedEntityIndexes);
    if (!sourceInstanceIndexes) continue;

    const baselineTranslations = new Float64Array(sourceInstanceIndexes.length * 3);
    for (let index = 0; index < sourceInstanceIndexes.length; index += 1) {
      const matrixOffset = sourceInstanceIndexes[index] * 16;
      const translationOffset = index * 3;
      baselineTranslations[translationOffset] = sourceMatrices[matrixOffset + 12];
      baselineTranslations[translationOffset + 1] = sourceMatrices[matrixOffset + 13];
      baselineTranslations[translationOffset + 2] = sourceMatrices[matrixOffset + 14];
    }
    previewBatches.push({
      batch,
      sourceInstanceIndexes,
      sourceInstanceIndexSet: new Set(sourceInstanceIndexes),
      baselineTranslations,
      baselineFullBoundingInfo: cloneBoundingInfo(batch.fullBoundingInfo),
    });
  }
  return previewBatches.length > 0 ? { batches: previewBatches } : null;
}

/** 只改写预览目标的平移分量；Geometry、分片、实体映射和选择缓冲保持不变。 */
export function applyEntityTranslationPreview(
  session: EntityArrayTranslationPreviewSession,
  delta: Vector3Data,
  scratch: EntityArrayTransformPreviewScratch,
): boolean {
  if (!isFiniteVector3Data(delta)) return false;

  for (let batchIndex = 0; batchIndex < session.batches.length; batchIndex += 1) {
    const preview = session.batches[batchIndex];
    const sourceMatrices = preview.batch.sourceMatrixBuffer;
    if (!sourceMatrices) continue;
    const orientation = preview.batch.orientation;
    const indexes = preview.sourceInstanceIndexes;
    const baselines = preview.baselineTranslations;
    for (let index = 0; index < indexes.length; index += 1) {
      const matrixOffset = indexes[index] * 16;
      const translationOffset = index * 3;
      // 负 determinant 批次的 Mesh carrier 固定镜像 X；其局部矩阵 X 位移需反向写入，
      // 最终与 carrier 世界矩阵相乘后才能保持同方向的世界 delta。
      sourceMatrices[matrixOffset + 12] = baselines[translationOffset] + delta.x * orientation;
      sourceMatrices[matrixOffset + 13] = baselines[translationOffset + 1] + delta.y;
      sourceMatrices[matrixOffset + 14] = baselines[translationOffset + 2] + delta.z;
    }
    refreshEntityTransformPreviewBatch(preview, scratch);
  }
  return true;
}

/** 取消平移预览时将全部受影响源实例平移分量与分片包围盒恢复至基线。 */
export function restoreEntityTranslationPreview(
  session: EntityArrayTranslationPreviewSession,
): void {
  for (let batchIndex = 0; batchIndex < session.batches.length; batchIndex += 1) {
    const preview = session.batches[batchIndex];
    const sourceMatrices = preview.batch.sourceMatrixBuffer;
    if (!sourceMatrices) continue;
    const indexes = preview.sourceInstanceIndexes;
    const baselines = preview.baselineTranslations;
    for (let index = 0; index < indexes.length; index += 1) {
      const matrixOffset = indexes[index] * 16;
      const translationOffset = index * 3;
      sourceMatrices[matrixOffset + 12] = baselines[translationOffset];
      sourceMatrices[matrixOffset + 13] = baselines[translationOffset + 1];
      sourceMatrices[matrixOffset + 14] = baselines[translationOffset + 2];
    }
    preview.batch.fullBoundingInfo = cloneBoundingInfo(preview.baselineFullBoundingInfo);
    syncEntityTransformPreviewMeshBounds(preview.batch);
  }
}

/** 捕获目标逻辑实体的完整矩阵基线，后续旋转预览始终按绝对世界增量矩阵重算。 */
export function createEntityRotationPreviewSession(
  batches: readonly EntityArrayMatrixBatch[],
  entityIndexById: ReadonlyMap<string, number>,
  entityIds: ReadonlySet<string>,
): EntityArrayRotationPreviewSession | null {
  const selectedEntityIndexes = collectSelectedEntityIndexes(entityIndexById, entityIds);
  if (selectedEntityIndexes.size === 0) return null;

  const previewBatches: EntityArrayRotationPreviewBatch[] = [];
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const batch = batches[batchIndex];
    const sourceMatrices = batch.sourceMatrixBuffer;
    const sourceEntityIndexes = batch.sourceEntityIndexBuffer;
    if (!sourceMatrices || !sourceEntityIndexes) continue;

    const sourceInstanceIndexes = collectMatchingSourceIndexes(sourceEntityIndexes, selectedEntityIndexes);
    if (!sourceInstanceIndexes) continue;

    const baselineMatrices = new Float64Array(sourceInstanceIndexes.length * 16);
    for (let index = 0; index < sourceInstanceIndexes.length; index += 1) {
      const matrixOffset = sourceInstanceIndexes[index] * 16;
      baselineMatrices.set(sourceMatrices.subarray(matrixOffset, matrixOffset + 16), index * 16);
    }
    previewBatches.push({
      batch,
      sourceInstanceIndexes,
      sourceInstanceIndexSet: new Set(sourceInstanceIndexes),
      baselineMatrices,
      baselineFullBoundingInfo: cloneBoundingInfo(batch.fullBoundingInfo),
    });
  }
  return previewBatches.length > 0 ? { batches: previewBatches } : null;
}

/** 将同一刚体世界增量矩阵应用到目标实体的全部源实例，保持 determinant 分片和实体映射不变。 */
export function applyEntityRotationPreview(
  session: EntityArrayRotationPreviewSession,
  deltaMatrixData: readonly number[],
  scratch: EntityArrayTransformPreviewScratch,
): boolean {
  if (!isFiniteMatrixData(deltaMatrixData)) return false;
  Matrix.FromArrayToRef(deltaMatrixData, 0, scratch.rotationPreviewDeltaMatrix);
  if (!isRigidTransformMatrix(scratch.rotationPreviewDeltaMatrix)) return false;

  // 先验证全部 carrier，再统一改写源矩阵，避免后续批次不可逆时留下部分旋转结果。
  const preparedBatches: Array<{
    preview: EntityArrayRotationPreviewBatch;
    sourceMatrices: Float32Array;
    carrierLocalDelta: Matrix;
  }> = [];
  for (let batchIndex = 0; batchIndex < session.batches.length; batchIndex += 1) {
    const preview = session.batches[batchIndex];
    const sourceMatrices = preview.batch.sourceMatrixBuffer;
    if (!sourceMatrices) return false;

    preview.batch.mesh.computeWorldMatrix(true);
    const carrierWorldMatrix = preview.batch.mesh.getWorldMatrix().clone();
    const inverseCarrierWorldMatrix = carrierWorldMatrix.clone();
    const determinant = inverseCarrierWorldMatrix.determinant();
    if (!Number.isFinite(determinant) || Math.abs(determinant) <= ENTITY_ARRAY_MATRIX_DETERMINANT_EPSILON) {
      return false;
    }
    inverseCarrierWorldMatrix.invert();
    const carrierLocalDelta = carrierWorldMatrix
      .multiply(scratch.rotationPreviewDeltaMatrix)
      .multiply(inverseCarrierWorldMatrix);
    if (!isFiniteMatrix(carrierLocalDelta)) return false;
    preparedBatches.push({ preview, sourceMatrices, carrierLocalDelta });
  }

  for (let batchIndex = 0; batchIndex < preparedBatches.length; batchIndex += 1) {
    const { preview, sourceMatrices, carrierLocalDelta } = preparedBatches[batchIndex];
    const indexes = preview.sourceInstanceIndexes;
    for (let index = 0; index < indexes.length; index += 1) {
      Matrix.FromArrayToRef(preview.baselineMatrices, index * 16, scratch.rotationPreviewBaselineMatrix);
      scratch.rotationPreviewBaselineMatrix.multiplyToRef(carrierLocalDelta, scratch.rotationPreviewResultMatrix);
      scratch.rotationPreviewResultMatrix.copyToArray(sourceMatrices, indexes[index] * 16);
    }
    refreshEntityTransformPreviewBatch(preview, scratch);
  }
  return true;
}

/** 取消旋转预览时恢复完整矩阵和分片包围盒基线。 */
export function restoreEntityRotationPreview(
  session: EntityArrayRotationPreviewSession,
): void {
  for (let batchIndex = 0; batchIndex < session.batches.length; batchIndex += 1) {
    const preview = session.batches[batchIndex];
    const sourceMatrices = preview.batch.sourceMatrixBuffer;
    if (!sourceMatrices) continue;
    const indexes = preview.sourceInstanceIndexes;
    for (let index = 0; index < indexes.length; index += 1) {
      sourceMatrices.set(
        preview.baselineMatrices.subarray(index * 16, index * 16 + 16),
        indexes[index] * 16,
      );
    }
    preview.batch.fullBoundingInfo = cloneBoundingInfo(preview.baselineFullBoundingInfo);
    syncEntityTransformPreviewMeshBounds(preview.batch);
  }
}

/** 刷新预览矩阵对应的当前可见 GPU 区间，并扩展完整分片包围盒。 */
function refreshEntityTransformPreviewBatch(
  preview: EntityArrayTransformPreviewBatch,
  scratch: EntityArrayTransformPreviewScratch,
): void {
  const baselineBounds = preview.baselineFullBoundingInfo?.boundingBox;
  if (!baselineBounds) return;

  const minimum = baselineBounds.minimumWorld.clone();
  const maximum = baselineBounds.maximumWorld.clone();
  const rawBounds = preview.batch.mesh.rawBoundingInfo?.boundingBox;
  const sourceMatrices = preview.batch.sourceMatrixBuffer;
  if (rawBounds && sourceMatrices) {
    preview.batch.mesh.computeWorldMatrix(true);
    const batchWorldMatrix = preview.batch.mesh.getWorldMatrix();
    const indexes = preview.sourceInstanceIndexes;
    for (let index = 0; index < indexes.length; index += 1) {
      Matrix.FromArrayToRef(sourceMatrices, indexes[index] * 16, scratch.cullingInstanceMatrix);
      scratch.cullingInstanceMatrix.multiplyToRef(batchWorldMatrix, scratch.cullingWorldMatrix);
      Vector3.TransformCoordinatesToRef(rawBounds.center, scratch.cullingWorldMatrix, scratch.cullingCenter);
      calculateTransformedExtentToRef(rawBounds.extendSize, scratch.cullingWorldMatrix, scratch.transformPreviewExtent);
      minimum.set(
        Math.min(minimum.x, scratch.cullingCenter.x - scratch.transformPreviewExtent.x),
        Math.min(minimum.y, scratch.cullingCenter.y - scratch.transformPreviewExtent.y),
        Math.min(minimum.z, scratch.cullingCenter.z - scratch.transformPreviewExtent.z),
      );
      maximum.set(
        Math.max(maximum.x, scratch.cullingCenter.x + scratch.transformPreviewExtent.x),
        Math.max(maximum.y, scratch.cullingCenter.y + scratch.transformPreviewExtent.y),
        Math.max(maximum.z, scratch.cullingCenter.z + scratch.transformPreviewExtent.z),
      );
    }
  }
  preview.batch.fullBoundingInfo = new BoundingInfo(minimum, maximum);
  preview.batch.lastFrustumContainment = -1;
  syncEntityTransformPreviewMeshBounds(preview.batch);
}

/** 使用完整预览世界包围盒保持 Mesh active，避免视锥进出后沿用旧可见前缀边界。 */
function syncEntityTransformPreviewMeshBounds(batch: EntityArrayMatrixBatch): void {
  const fullBounds = cloneBoundingInfo(batch.fullBoundingInfo);
  if (fullBounds) batch.mesh.setBoundingInfo(fullBounds);
}

/** 当前相机可见前缀保持原布局时，只覆盖受影响的矩阵行。 */
export function syncEntityTransformPreviewRenderBuffer(preview: EntityArrayTransformPreviewBatch): void {
  const batch = preview.batch;
  const sourceMatrices = batch.sourceMatrixBuffer;
  const renderMatrices = batch.matrixBuffer;
  const visibleSourceIndexes = batch.visibleSourceIndexBuffer;
  if (!sourceMatrices || !renderMatrices || !visibleSourceIndexes) return;

  let changed = false;
  for (let visibleIndex = 0; visibleIndex < batch.visibleSourceIndexCount; visibleIndex += 1) {
    const sourceIndex = visibleSourceIndexes[visibleIndex];
    if (!preview.sourceInstanceIndexSet.has(sourceIndex)) continue;
    const sourceOffset = sourceIndex * 16;
    renderMatrices.set(sourceMatrices.subarray(sourceOffset, sourceOffset + 16), visibleIndex * 16);
    changed = true;
  }
  if (!changed) return;

  batch.mesh.thinInstanceBufferUpdated('matrix');
}
