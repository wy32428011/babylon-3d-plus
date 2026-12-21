import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';

const TMP_INVERSE_PARENT = new Matrix();
const TMP_LOCAL = new Matrix();
const TMP_SCALING = new Vector3();
const TMP_POSITION = new Vector3();
const TMP_ROTATION = Quaternion.Identity();

/** 仅在自身或祖先变换脏时自顶向下增量同步世界矩阵，避免 force=true 递归强算祖先并误杀同级 _childUpdateId。 */
export function ensureSyncedWorldMatrix(node: TransformNode): Matrix {
  if (node.isWorldMatrixFrozen || node.isSynchronized()) return node.getWorldMatrix();
  const parent = node.parent;
  if (parent instanceof TransformNode && !parent.isSynchronized()) {
    ensureSyncedWorldMatrix(parent);
  }
  node.markAsDirty();
  return node.computeWorldMatrix(false);
}

/** 零分配比较两个 4x4 矩阵数组，避免每帧 JSON.stringify / join 构造字符串。 */
export function matrixValuesEqual(left: ArrayLike<number>, right: ArrayLike<number>): boolean {
  for (let index = 0; index < 16; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function copyMatrixValues(source: ArrayLike<number>, target: Float32Array): void {
  for (let index = 0; index < 16; index += 1) {
    target[index] = source[index];
  }
}

export function applyPaintingLineOwnerTransform(
  ownerRoot: TransformNode,
  target: TransformNode,
): string | null {
  const ownerWorld = ensureSyncedWorldMatrix(ownerRoot);
  const targetParent = target.parent;
  let local: Matrix;
  if (targetParent instanceof TransformNode) {
    ensureSyncedWorldMatrix(targetParent).invertToRef(TMP_INVERSE_PARENT);
    ownerWorld.multiplyToRef(TMP_INVERSE_PARENT, TMP_LOCAL);
    local = TMP_LOCAL;
  } else {
    local = ownerWorld;
  }
  local.decompose(TMP_SCALING, TMP_ROTATION, TMP_POSITION);
  if (Math.abs(TMP_SCALING.x - TMP_SCALING.y) > 1e-6 || Math.abs(TMP_SCALING.x - TMP_SCALING.z) > 1e-6) {
    return '涂装线产生器只支持统一缩放，避免连杆发生非均匀拉伸。';
  }
  target.position.copyFrom(TMP_POSITION);
  if (target.rotationQuaternion) target.rotationQuaternion.copyFrom(TMP_ROTATION);
  else target.rotationQuaternion = TMP_ROTATION.clone();
  target.scaling.copyFrom(TMP_SCALING);
  return null;
}
