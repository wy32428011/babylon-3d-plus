import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { removeMeshesFromSceneFast } from './paintingLineBatchSuppression';

export type RigidMergePartInput = {
  cloneSource: Mesh;
  localToJoint: Float32Array;
};

const TMP_MATRIX = new Matrix();
const TMP_NORMAL_MATRIX = new Matrix();
const TMP_POS = new Vector3();
const TMP_NORMAL = new Vector3();

/**
 * 将挂在同一刚性关节下的多个同材质子网格，一次性烘焙为关节局部空间中的单一静态网格模板。
 * 保留全部顶点属性（position / normal / uv / uv2 / color / tangent）与三角形手性，总三角面数 100% 守恒。
 */
export function buildRigidCompositeTemplateMesh(
  scene: Scene,
  name: string,
  parts: readonly RigidMergePartInput[],
): Mesh | null {
  if (parts.length < 2) return null;

  const firstSource = parts[0].cloneSource;
  const hasNormal = firstSource.isVerticesDataPresent('normal');
  const hasUv = firstSource.isVerticesDataPresent('uv');
  const hasUv2 = firstSource.isVerticesDataPresent('uv2');
  const hasColor = firstSource.isVerticesDataPresent('color');
  const hasTangent = firstSource.isVerticesDataPresent('tangent');

  let totalVertices = 0;
  let totalIndices = 0;
  const partMeta: Array<{
    positions: ArrayLike<number>;
    normals: ArrayLike<number> | null;
    uvs: ArrayLike<number> | null;
    uv2s: ArrayLike<number> | null;
    colors: ArrayLike<number> | null;
    tangents: ArrayLike<number> | null;
    indices: ArrayLike<number> | null;
    vertexCount: number;
    localToJoint: Float32Array;
  }> = [];

  for (let index = 0; index < parts.length; index += 1) {
    const { cloneSource, localToJoint } = parts[index];
    if (
      cloneSource.isVerticesDataPresent('normal') !== hasNormal
      || cloneSource.isVerticesDataPresent('uv') !== hasUv
      || cloneSource.isVerticesDataPresent('uv2') !== hasUv2
      || cloneSource.isVerticesDataPresent('color') !== hasColor
      || cloneSource.isVerticesDataPresent('tangent') !== hasTangent
    ) {
      return null;
    }
    const positions = cloneSource.getVerticesData('position');
    if (!positions || positions.length < 9) return null;
    const vertexCount = Math.floor(positions.length / 3);
    const indices = cloneSource.getIndices();
    const indexCount = indices ? indices.length : vertexCount;
    if (indexCount < 3 || indexCount % 3 !== 0) return null;

    const normals = hasNormal ? cloneSource.getVerticesData('normal') : null;
    const uvs = hasUv ? cloneSource.getVerticesData('uv') : null;
    const uv2s = hasUv2 ? cloneSource.getVerticesData('uv2') : null;
    const colors = hasColor ? cloneSource.getVerticesData('color') : null;
    const tangents = hasTangent ? cloneSource.getVerticesData('tangent') : null;
    if (
      (hasNormal && !normals)
      || (hasUv && !uvs)
      || (hasUv2 && !uv2s)
      || (hasColor && !colors)
      || (hasTangent && !tangents)
    ) {
      return null;
    }

    partMeta.push({
      positions,
      normals,
      uvs,
      uv2s,
      colors,
      tangents,
      indices,
      vertexCount,
      localToJoint,
    });
    totalVertices += vertexCount;
    totalIndices += indexCount;
  }

  const outPositions = new Float32Array(totalVertices * 3);
  const outNormals = hasNormal ? new Float32Array(totalVertices * 3) : null;
  const outUvs = hasUv ? new Float32Array(totalVertices * 2) : null;
  const outUv2s = hasUv2 ? new Float32Array(totalVertices * 2) : null;
  const outColors = hasColor ? new Float32Array(totalVertices * 4) : null;
  const outTangents = hasTangent ? new Float32Array(totalVertices * 4) : null;
  const outIndices = totalVertices > 65535
    ? new Uint32Array(totalIndices)
    : new Uint16Array(totalIndices);

  let vertexCursor = 0;
  let indexCursor = 0;

  for (let pIndex = 0; pIndex < partMeta.length; pIndex += 1) {
    const part = partMeta[pIndex];
    Matrix.FromArrayToRef(part.localToJoint, 0, TMP_MATRIX);
    const det = TMP_MATRIX.determinant();
    if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) return null;
    const flipWinding = det < 0;

    if (hasNormal) {
      TMP_MATRIX.invertToRef(TMP_NORMAL_MATRIX);
      TMP_NORMAL_MATRIX.transposeToRef(TMP_NORMAL_MATRIX);
    }

    const vCount = part.vertexCount;
    const srcPos = part.positions;
    for (let v = 0; v < vCount; v += 1) {
      const s3 = v * 3;
      const d3 = (vertexCursor + v) * 3;
      TMP_POS.set(srcPos[s3], srcPos[s3 + 1], srcPos[s3 + 2]);
      Vector3.TransformCoordinatesToRef(TMP_POS, TMP_MATRIX, TMP_POS);
      outPositions[d3] = TMP_POS.x;
      outPositions[d3 + 1] = TMP_POS.y;
      outPositions[d3 + 2] = TMP_POS.z;
    }

    if (outNormals && part.normals) {
      const srcNorm = part.normals;
      for (let v = 0; v < vCount; v += 1) {
        const s3 = v * 3;
        const d3 = (vertexCursor + v) * 3;
        TMP_NORMAL.set(srcNorm[s3], srcNorm[s3 + 1], srcNorm[s3 + 2]);
        Vector3.TransformNormalToRef(TMP_NORMAL, TMP_NORMAL_MATRIX, TMP_NORMAL);
        const lenSq = TMP_NORMAL.lengthSquared();
        if (lenSq > 1e-12) {
          const invLen = 1 / Math.sqrt(lenSq);
          outNormals[d3] = TMP_NORMAL.x * invLen;
          outNormals[d3 + 1] = TMP_NORMAL.y * invLen;
          outNormals[d3 + 2] = TMP_NORMAL.z * invLen;
        } else {
          outNormals[d3] = 0;
          outNormals[d3 + 1] = 1;
          outNormals[d3 + 2] = 0;
        }
      }
    }

    if (outUvs && part.uvs) {
      const srcUv = part.uvs;
      const dBase = vertexCursor * 2;
      for (let i = 0; i < vCount * 2; i += 1) outUvs[dBase + i] = srcUv[i];
    }

    if (outUv2s && part.uv2s) {
      const srcUv2 = part.uv2s;
      const dBase = vertexCursor * 2;
      for (let i = 0; i < vCount * 2; i += 1) outUv2s[dBase + i] = srcUv2[i];
    }

    if (outColors && part.colors) {
      const srcCol = part.colors;
      const dBase = vertexCursor * 4;
      for (let i = 0; i < vCount * 4; i += 1) outColors[dBase + i] = srcCol[i];
    }

    if (outTangents && part.tangents) {
      const srcTan = part.tangents;
      for (let v = 0; v < vCount; v += 1) {
        const s4 = v * 4;
        const d4 = (vertexCursor + v) * 4;
        TMP_NORMAL.set(srcTan[s4], srcTan[s4 + 1], srcTan[s4 + 2]);
        Vector3.TransformNormalToRef(TMP_NORMAL, TMP_MATRIX, TMP_NORMAL);
        const lenSq = TMP_NORMAL.lengthSquared();
        if (lenSq > 1e-12) {
          const invLen = 1 / Math.sqrt(lenSq);
          outTangents[d4] = TMP_NORMAL.x * invLen;
          outTangents[d4 + 1] = TMP_NORMAL.y * invLen;
          outTangents[d4 + 2] = TMP_NORMAL.z * invLen;
        } else {
          outTangents[d4] = 1;
          outTangents[d4 + 1] = 0;
          outTangents[d4 + 2] = 0;
        }
        outTangents[d4 + 3] = flipWinding ? -srcTan[s4 + 3] : srcTan[s4 + 3];
      }
    }

    const srcIdx = part.indices;
    const count = srcIdx ? srcIdx.length : vCount;
    for (let i = 0; i < count; i += 3) {
      const i0 = (srcIdx ? srcIdx[i] : i) + vertexCursor;
      const i1 = (srcIdx ? srcIdx[i + 1] : i + 1) + vertexCursor;
      const i2 = (srcIdx ? srcIdx[i + 2] : i + 2) + vertexCursor;
      outIndices[indexCursor] = i0;
      if (flipWinding) {
        outIndices[indexCursor + 1] = i2;
        outIndices[indexCursor + 2] = i1;
      } else {
        outIndices[indexCursor + 1] = i1;
        outIndices[indexCursor + 2] = i2;
      }
      indexCursor += 3;
    }

    vertexCursor += vCount;
  }

  const mesh = new Mesh(name, scene);
  const vertexData = new VertexData();
  vertexData.positions = outPositions;
  vertexData.indices = outIndices;
  if (outNormals) vertexData.normals = outNormals;
  if (outUvs) vertexData.uvs = outUvs;
  if (outUv2s) vertexData.uvs2 = outUv2s;
  if (outColors) vertexData.colors = outColors;
  if (outTangents) vertexData.tangents = outTangents;
  vertexData.applyToMesh(mesh, false);

  mesh.sideOrientation = firstSource.sideOrientation;
  mesh.material = firstSource.material;
  mesh.overrideRenderingFillMode = firstSource.overrideRenderingFillMode;
  mesh.setEnabled(false);
  mesh.isVisible = false;
  mesh.isPickable = false;
  mesh.doNotSerialize = true;
  mesh.refreshBoundingInfo();
  // 隐藏模板网格立即移出 scene.meshes，避免污染场景激活遍历与折射缓存。
  removeMeshesFromSceneFast(scene, new Set([mesh]));
  return mesh;
}

/** 零分配行主序 4x4 矩阵乘法：out[outOffset..+16] = left * right（Babylon.js 行向量约定）。 */
export function multiplyMatrixArrayToBuffer(
  left: ArrayLike<number>,
  right: ArrayLike<number>,
  out: Float32Array,
  outOffset: number,
): void {
  const l0 = left[0]; const l1 = left[1]; const l2 = left[2]; const l3 = left[3];
  const l4 = left[4]; const l5 = left[5]; const l6 = left[6]; const l7 = left[7];
  const l8 = left[8]; const l9 = left[9]; const l10 = left[10]; const l11 = left[11];
  const l12 = left[12]; const l13 = left[13]; const l14 = left[14]; const l15 = left[15];

  const r0 = right[0]; const r1 = right[1]; const r2 = right[2]; const r3 = right[3];
  const r4 = right[4]; const r5 = right[5]; const r6 = right[6]; const r7 = right[7];
  const r8 = right[8]; const r9 = right[9]; const r10 = right[10]; const r11 = right[11];
  const r12 = right[12]; const r13 = right[13]; const r14 = right[14]; const r15 = right[15];

  out[outOffset] = l0 * r0 + l1 * r4 + l2 * r8 + l3 * r12;
  out[outOffset + 1] = l0 * r1 + l1 * r5 + l2 * r9 + l3 * r13;
  out[outOffset + 2] = l0 * r2 + l1 * r6 + l2 * r10 + l3 * r14;
  out[outOffset + 3] = l0 * r3 + l1 * r7 + l2 * r11 + l3 * r15;

  out[outOffset + 4] = l4 * r0 + l5 * r4 + l6 * r8 + l7 * r12;
  out[outOffset + 5] = l4 * r1 + l5 * r5 + l6 * r9 + l7 * r13;
  out[outOffset + 6] = l4 * r2 + l5 * r6 + l6 * r10 + l7 * r14;
  out[outOffset + 7] = l4 * r3 + l5 * r7 + l6 * r11 + l7 * r15;

  out[outOffset + 8] = l8 * r0 + l9 * r4 + l10 * r8 + l11 * r12;
  out[outOffset + 9] = l8 * r1 + l9 * r5 + l10 * r9 + l11 * r13;
  out[outOffset + 10] = l8 * r2 + l9 * r6 + l10 * r10 + l11 * r14;
  out[outOffset + 11] = l8 * r3 + l9 * r7 + l10 * r11 + l11 * r15;

  out[outOffset + 12] = l12 * r0 + l13 * r4 + l14 * r8 + l15 * r12;
  out[outOffset + 13] = l12 * r1 + l13 * r5 + l14 * r9 + l15 * r13;
  out[outOffset + 14] = l12 * r2 + l13 * r6 + l14 * r10 + l15 * r14;
  out[outOffset + 15] = l12 * r3 + l13 * r7 + l14 * r11 + l15 * r15;
}
