import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';

export function applyPaintingLineOwnerTransform(
  ownerRoot: TransformNode,
  target: TransformNode,
): string | null {
  ownerRoot.computeWorldMatrix(true);
  const parentWorld = target.parent?.getWorldMatrix() ?? Matrix.Identity();
  const local = ownerRoot.getWorldMatrix().multiply(parentWorld.clone().invert());
  const scaling = new Vector3();
  const rotation = Quaternion.Identity();
  const position = new Vector3();
  local.decompose(scaling, rotation, position);
  if (Math.abs(scaling.x - scaling.y) > 1e-6 || Math.abs(scaling.x - scaling.z) > 1e-6) {
    return '涂装线产生器只支持统一缩放，避免连杆发生非均匀拉伸。';
  }
  target.position.copyFrom(position);
  target.rotationQuaternion = rotation;
  target.scaling.copyFrom(scaling);
  return null;
}
