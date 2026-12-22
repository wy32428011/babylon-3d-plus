import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeModelGlb, readModelGlb } from './phase2AssetSemantics.mjs';

export const DEFAULT_SPATIAL_CHUNK_SIZE_METERS = 20;

const COMPONENT_META = new Map([
  [5120, { bytes: 1, read: (view, offset) => view.getInt8(offset), normalizedScale: 127 }],
  [5121, { bytes: 1, read: (view, offset) => view.getUint8(offset), normalizedScale: 255 }],
  [5122, { bytes: 2, read: (view, offset) => view.getInt16(offset, true), normalizedScale: 32767 }],
  [5123, { bytes: 2, read: (view, offset) => view.getUint16(offset, true), normalizedScale: 65535 }],
  [5125, { bytes: 4, read: (view, offset) => view.getUint32(offset, true), normalizedScale: 4294967295 }],
  [5126, { bytes: 4, read: (view, offset) => view.getFloat32(offset, true), normalizedScale: 1 }],
]);

const TYPE_COMPONENTS = new Map([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
  ['MAT2', 4],
  ['MAT3', 9],
  ['MAT4', 16],
]);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const align4 = (size) => Math.ceil(size / 4) * 4;

/** 校验空间切块尺寸（米），拒绝非法或极端数值。 */
export function validateSpatialChunkSize(raw) {
  if (raw === null || raw === undefined) return DEFAULT_SPATIAL_CHUNK_SIZE_METERS;
  const value = typeof raw === 'string' ? Number(raw.trim()) : raw;
  assert.ok(
    typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 500,
    '--chunk-size 必须为 1 至 500 米之间的有限正数。',
  );
  return value;
}

function identityMat4() {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

/** 列主序 4×4 矩阵乘法：out = a * b。 */
function multiplyMat4(a, b) {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col += 1) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function nodeLocalMatrix(node) {
  if (Array.isArray(node?.matrix) && node.matrix.length === 16) {
    return Float64Array.from(node.matrix);
  }
  const t = Array.isArray(node?.translation) ? node.translation : [0, 0, 0];
  const r = Array.isArray(node?.rotation) ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node?.scale) ? node.scale : [1, 1, 1];
  const [x, y, z, w] = r;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const m = new Float64Array(16);
  m[0] = (1 - (yy + zz)) * s[0];
  m[1] = (xy + wz) * s[0];
  m[2] = (xz - wy) * s[0];
  m[3] = 0;
  m[4] = (xy - wz) * s[1];
  m[5] = (1 - (xx + zz)) * s[1];
  m[6] = (yz + wx) * s[1];
  m[7] = 0;
  m[8] = (xz + wy) * s[2];
  m[9] = (yz - wx) * s[2];
  m[10] = (1 - (xx + yy)) * s[2];
  m[11] = 0;
  m[12] = t[0];
  m[13] = t[1];
  m[14] = t[2];
  m[15] = 1;
  return m;
}

function mat3Determinant(m) {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  return a00 * (a11 * a22 - a12 * a21)
    - a01 * (a10 * a22 - a12 * a20)
    + a02 * (a10 * a21 - a11 * a20);
}

/** 计算列主序 4×4 矩阵左上 3×3 的逆转置矩阵，返回 null 表示奇异矩阵。 */
function normalMat3(m) {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  const det = a00 * b01 + a01 * b11 + a02 * b21;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const invDet = 1 / det;
  // 按行存逆转置，方便直接乘法线列向量：n' = invTranspose * n
  return [
    b01 * invDet, b11 * invDet, b21 * invDet,
    (-a22 * a01 + a02 * a21) * invDet,
    (a22 * a00 - a02 * a20) * invDet,
    (-a21 * a00 + a01 * a20) * invDet,
    (a12 * a01 - a02 * a11) * invDet,
    (-a12 * a00 + a02 * a10) * invDet,
    (a11 * a00 - a01 * a10) * invDet,
  ];
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformDirection(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}

function readViewSlice(json, binary, viewIndex) {
  const view = json.bufferViews?.[viewIndex];
  assert.ok(view, `缺少 bufferView ${viewIndex}。`);
  assert.equal(view.buffer ?? 0, 0, '空间切块仅支持内嵌 buffer 0。');
  assert.ok(!view.extensions?.EXT_meshopt_compression, '请先解码 EXT_meshopt_compression 再执行空间切块。');
  const start = view.byteOffset ?? 0;
  const length = view.byteLength;
  assert.ok(start >= 0 && length >= 0 && start + length <= binary.length, `bufferView ${viewIndex} 越界。`);
  return { view, bytes: binary.subarray(start, start + length) };
}

function decodeAccessorToNumbers(json, binary, accessorIndex) {
  const accessor = json.accessors?.[accessorIndex];
  assert.ok(accessor, `缺少 accessor ${accessorIndex}。`);
  assert.ok(!accessor.sparse, '暂不支持对 sparse accessor 执行空间切块。');
  const meta = COMPONENT_META.get(accessor.componentType);
  assert.ok(meta, `不支持 accessor componentType ${accessor.componentType}。`);
  const components = TYPE_COMPONENTS.get(accessor.type);
  assert.ok(components, `不支持 accessor type ${accessor.type}。`);
  const count = accessor.count ?? 0;
  const { view, bytes } = readViewSlice(json, binary, accessor.bufferView);
  const elemBytes = components * meta.bytes;
  const stride = view.byteStride ?? elemBytes;
  const baseOffset = accessor.byteOffset ?? 0;
  assert.ok(stride >= elemBytes, `accessor ${accessorIndex} stride 无效。`);
  assert.ok(!count || baseOffset + (count - 1) * stride + elemBytes <= bytes.length, `accessor ${accessorIndex} 越界。`);
  const dataView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float64Array(count * components);
  for (let i = 0; i < count; i += 1) {
    const rowOffset = baseOffset + i * stride;
    for (let c = 0; c < components; c += 1) {
      let value = meta.read(dataView, rowOffset + c * meta.bytes);
      if (accessor.normalized && accessor.componentType !== 5126) {
        value = Math.max(-1, value / meta.normalizedScale);
      }
      out[i * components + c] = value;
    }
  }
  return { accessor, components, count, values: out };
}

function decodeAccessorRawBytes(json, binary, accessorIndex) {
  const accessor = json.accessors?.[accessorIndex];
  assert.ok(accessor, `缺少 accessor ${accessorIndex}。`);
  assert.ok(!accessor.sparse, '暂不支持对 sparse accessor 执行空间切块。');
  const meta = COMPONENT_META.get(accessor.componentType);
  assert.ok(meta, `不支持 accessor componentType ${accessor.componentType}。`);
  const components = TYPE_COMPONENTS.get(accessor.type);
  assert.ok(components, `不支持 accessor type ${accessor.type}。`);
  const count = accessor.count ?? 0;
  const { view, bytes } = readViewSlice(json, binary, accessor.bufferView);
  const elemBytes = components * meta.bytes;
  const stride = view.byteStride ?? elemBytes;
  const baseOffset = accessor.byteOffset ?? 0;
  assert.ok(!count || baseOffset + (count - 1) * stride + elemBytes <= bytes.length, `accessor ${accessorIndex} 越界。`);
  const out = Buffer.alloc(count * elemBytes);
  if (stride === elemBytes) {
    bytes.copy(out, 0, baseOffset, baseOffset + count * elemBytes);
  } else {
    for (let i = 0; i < count; i += 1) {
      const start = baseOffset + i * stride;
      bytes.copy(out, i * elemBytes, start, start + elemBytes);
    }
  }
  return { accessor, elemBytes, components, count, data: out };
}

function collectNonStaticNodeIndices(json) {
  const nodes = json.nodes ?? [];
  const nonStatic = new Set();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (
      node?.skin !== undefined
      || node?.camera !== undefined
      || node?.light !== undefined
      || node?.extensions?.EXT_mesh_gpu_instancing
      || node?.extensions?.KHR_lights_punctual
      || Array.isArray(node?.weights)
    ) {
      nonStatic.add(i);
    }
  }
  for (const skin of json.skins ?? []) {
    if (Number.isSafeInteger(skin.skeleton)) nonStatic.add(skin.skeleton);
    for (const joint of skin.joints ?? []) {
      if (Number.isSafeInteger(joint)) nonStatic.add(joint);
    }
  }
  for (const animation of json.animations ?? []) {
    for (const channel of animation.channels ?? []) {
      if (Number.isSafeInteger(channel?.target?.node)) nonStatic.add(channel.target.node);
    }
  }
  return nonStatic;
}

function isPrimitiveMergeEligible(json, primitive) {
  if (!primitive || (primitive.mode !== undefined && primitive.mode !== 4)) return false;
  if (Array.isArray(primitive.targets) && primitive.targets.length > 0) return false;
  if (primitive.extensions?.KHR_draco_mesh_compression) return false;
  const posIndex = primitive.attributes?.POSITION;
  if (!Number.isSafeInteger(posIndex)) return false;
  for (const accessorIndex of Object.values(primitive.attributes ?? {})) {
    const accessor = json.accessors?.[accessorIndex];
    if (!accessor || accessor.sparse || accessor.bufferView === undefined) return false;
    const view = json.bufferViews?.[accessor.bufferView];
    if (!view || (view.buffer ?? 0) !== 0 || view.extensions?.EXT_meshopt_compression) return false;
  }
  if (primitive.indices !== undefined) {
    const idxAccessor = json.accessors?.[primitive.indices];
    if (!idxAccessor || idxAccessor.sparse || idxAccessor.bufferView === undefined) return false;
    const view = json.bufferViews?.[idxAccessor.bufferView];
    if (!view || (view.buffer ?? 0) !== 0 || view.extensions?.EXT_meshopt_compression) return false;
  }
  return true;
}

function buildAttributeSignature(json, primitive) {
  return Object.keys(primitive.attributes ?? {})
    .sort()
    .map((semantic) => {
      const acc = json.accessors[primitive.attributes[semantic]];
      const forceFloat32 = semantic === 'POSITION' || semantic === 'NORMAL' || semantic === 'TANGENT';
      const componentType = forceFloat32 ? 5126 : acc.componentType;
      const normalized = forceFloat32 ? false : Boolean(acc.normalized);
      return `${semantic}:${acc.type}:${componentType}:${normalized ? 1 : 0}`;
    })
    .join(',');
}

function traverseSceneGraph(json, nonStaticNodes) {
  const sceneIndex = json.scene ?? 0;
  const scene = json.scenes?.[sceneIndex] ?? { nodes: [] };
  const roots = Array.isArray(scene.nodes) ? scene.nodes : [];
  const entries = [];
  const preservedNodeIndices = new Set();

  const walk = (nodeIndex, parentMatrix, ancestorNonStatic) => {
    const node = json.nodes?.[nodeIndex];
    if (!node) return;
    const worldMatrix = multiplyMat4(parentMatrix, nodeLocalMatrix(node));
    const isSelfNonStatic = ancestorNonStatic || nonStaticNodes.has(nodeIndex);
    if (isSelfNonStatic) preservedNodeIndices.add(nodeIndex);
    if (Number.isSafeInteger(node.mesh) || (node.mesh !== undefined && typeof node.mesh === 'number')) {
      const mesh = json.meshes?.[node.mesh];
      for (let primIndex = 0; primIndex < (mesh?.primitives?.length ?? 0); primIndex += 1) {
        const primitive = mesh.primitives[primIndex];
        entries.push({
          nodeIndex,
          meshIndex: node.mesh,
          primitiveIndex: primIndex,
          primitive,
          worldMatrix,
          eligible: !isSelfNonStatic && isPrimitiveMergeEligible(json, primitive),
        });
      }
    }
    for (const childIndex of node.children ?? []) {
      walk(childIndex, worldMatrix, isSelfNonStatic);
    }
  };

  for (const rootIndex of roots) walk(rootIndex, identityMat4(), false);
  return { sceneIndex, roots, entries, preservedNodeIndices };
}

function computePrimitiveTriangleCount(json, primitive) {
  const mode = primitive.mode ?? 4;
  if (mode !== 4) return 0;
  if (Number.isSafeInteger(primitive.indices)) {
    return Math.floor((json.accessors?.[primitive.indices]?.count ?? 0) / 3);
  }
  if (Number.isSafeInteger(primitive.attributes?.POSITION)) {
    return Math.floor((json.accessors?.[primitive.attributes.POSITION]?.count ?? 0) / 3);
  }
  return 0;
}

function computeWorldBoundsOfPrimitive(json, binary, primitive, worldMatrix) {
  const pos = decodeAccessorToNumbers(json, binary, primitive.attributes.POSITION);
  if (pos.count === 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.count; i += 1) {
    const [wx, wy, wz] = transformPoint(
      worldMatrix,
      pos.values[i * 3],
      pos.values[i * 3 + 1],
      pos.values[i * 3 + 2],
    );
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
  };
}

/** 纯只读空间切块收益规划：零修改输入，返回分桶数量与预计 Draw Call 削减。 */
export function analyzeEnvironmentSpatialChunkPlan(inputBytes, options = {}) {
  const chunkSizeMeters = validateSpatialChunkSize(options.chunkSizeMeters);
  const { json, binary } = readModelGlb(inputBytes);
  const nonStaticNodes = collectNonStaticNodeIndices(json);
  const { entries } = traverseSceneGraph(json, nonStaticNodes);

  let totalPrimitives = 0;
  let staticEligiblePrimitives = 0;
  let preservedNonStaticPrimitives = 0;
  let totalTriangles = 0;
  let staticTriangles = 0;
  const cells = new Set();
  const buckets = new Map();

  for (const entry of entries) {
    totalPrimitives += 1;
    const tris = computePrimitiveTriangleCount(json, entry.primitive);
    totalTriangles += tris;
    if (!entry.eligible) {
      preservedNonStaticPrimitives += 1;
      continue;
    }
    const bounds = computeWorldBoundsOfPrimitive(json, binary, entry.primitive, entry.worldMatrix);
    if (!bounds || tris === 0) {
      preservedNonStaticPrimitives += 1;
      continue;
    }
    staticEligiblePrimitives += 1;
    staticTriangles += tris;
    const ix = Math.floor(bounds.center[0] / chunkSizeMeters);
    const iy = Math.floor(bounds.center[1] / chunkSizeMeters);
    const iz = Math.floor(bounds.center[2] / chunkSizeMeters);
    const cellKey = `${ix},${iy},${iz}`;
    cells.add(cellKey);
    const matKey = entry.primitive.material ?? -1;
    const attrSig = buildAttributeSignature(json, entry.primitive);
    const bucketKey = `${cellKey}|m:${matKey}|attrs:${attrSig}`;
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        key: bucketKey,
        cell: [ix, iy, iz],
        material: entry.primitive.material,
        attrSig,
        entries: [],
      };
      buckets.set(bucketKey, bucket);
    }
    bucket.entries.push(entry);
  }

  const mergedBucketCount = buckets.size;
  const mergeableBucketCount = [...buckets.values()].filter((bucket) => bucket.entries.length >= 2).length;
  const estimatedDrawCallBefore = staticEligiblePrimitives + preservedNonStaticPrimitives;
  const estimatedDrawCallAfter = mergedBucketCount + preservedNonStaticPrimitives;
  const estimatedDrawCallReduction = Math.max(0, estimatedDrawCallBefore - estimatedDrawCallAfter);

  return {
    available: true,
    chunkSizeMeters,
    totalPrimitives,
    staticEligiblePrimitives,
    preservedNonStaticPrimitives,
    totalTriangles,
    staticTriangles,
    spatialCellCount: cells.size,
    mergedBucketCount,
    mergeableBucketCount,
    estimatedDrawCallBefore,
    estimatedDrawCallAfter,
    estimatedDrawCallReduction,
    recommended: estimatedDrawCallReduction > 0,
    buckets,
  };
}

function summarizePlan(plan) {
  const { buckets: _buckets, ...summary } = plan;
  return summary;
}

/** 独立世界空间几何与图像守恒统计（用于验证输出 GLB 与输入严格等价）。 */
function computeGeometryInvariantSnapshot(inputBytes) {
  const { json, binary } = readModelGlb(inputBytes);
  const nonStaticNodes = new Set();
  const { entries } = traverseSceneGraph(json, nonStaticNodes);
  let triangleCount = 0;
  let surfaceArea = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const entry of entries) {
    const primitive = entry.primitive;
    if ((primitive.mode ?? 4) !== 4 || !Number.isSafeInteger(primitive.attributes?.POSITION)) continue;
    const pos = decodeAccessorToNumbers(json, binary, primitive.attributes.POSITION);
    const indices = Number.isSafeInteger(primitive.indices)
      ? decodeAccessorToNumbers(json, binary, primitive.indices).values
      : null;
    const indexCount = indices ? indices.length : pos.count;
    const tris = Math.floor(indexCount / 3);
    triangleCount += tris;

    const worldPos = new Float64Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 1) {
      const [wx, wy, wz] = transformPoint(
        entry.worldMatrix,
        pos.values[i * 3],
        pos.values[i * 3 + 1],
        pos.values[i * 3 + 2],
      );
      worldPos[i * 3] = wx;
      worldPos[i * 3 + 1] = wy;
      worldPos[i * 3 + 2] = wz;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wz < minZ) minZ = wz;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
      if (wz > maxZ) maxZ = wz;
    }

    for (let t = 0; t < tris; t += 1) {
      const i0 = indices ? indices[t * 3] : t * 3;
      const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1;
      const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2;
      const ax = worldPos[i1 * 3] - worldPos[i0 * 3];
      const ay = worldPos[i1 * 3 + 1] - worldPos[i0 * 3 + 1];
      const az = worldPos[i1 * 3 + 2] - worldPos[i0 * 3 + 2];
      const bx = worldPos[i2 * 3] - worldPos[i0 * 3];
      const by = worldPos[i2 * 3 + 1] - worldPos[i0 * 3 + 1];
      const bz = worldPos[i2 * 3 + 2] - worldPos[i0 * 3 + 2];
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      surfaceArea += 0.5 * Math.hypot(cx, cy, cz);
    }
  }

  const imageHashes = (json.images ?? []).map((image) => {
    assert.ok(image.bufferView !== undefined, '空间切块守恒校验要求图片内嵌于 bufferView。');
    const { bytes } = readViewSlice(json, binary, image.bufferView);
    return sha256(bytes);
  });

  return {
    triangleCount,
    surfaceArea,
    bounds: triangleCount > 0 ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null,
    imageHashes,
    materials: structuredClone(json.materials ?? []),
  };
}

/** 独立校验空间切块合并前后：总三角面、图像 SHA、材质定义、世界包围盒与总表面积严格守恒。 */
export function verifySpatialChunkOutput(beforeBytes, afterBytes) {
  const before = computeGeometryInvariantSnapshot(beforeBytes);
  const after = computeGeometryInvariantSnapshot(afterBytes);
  assert.equal(after.triangleCount, before.triangleCount, '空间切块后总三角面数不一致。');
  assert.deepEqual(after.imageHashes, before.imageHashes, '空间切块后图像原始字节发生变化。');
  assert.deepEqual(after.materials, before.materials, '空间切块后材质定义发生变化。');
  if (before.bounds && after.bounds) {
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(
        Math.abs(after.bounds.min[axis] - before.bounds.min[axis]) <= 1e-3,
        `空间切块后世界包围盒 min[${axis}] 误差超限。`,
      );
      assert.ok(
        Math.abs(after.bounds.max[axis] - before.bounds.max[axis]) <= 1e-3,
        `空间切块后世界包围盒 max[${axis}] 误差超限。`,
      );
    }
  } else {
    assert.equal(after.bounds, before.bounds, '空间切块后包围盒存在性不一致。');
  }
  if (before.surfaceArea > 1e-6) {
    const relativeError = Math.abs(after.surfaceArea - before.surfaceArea) / before.surfaceArea;
    assert.ok(relativeError <= 1e-3, `空间切块后世界总表面积相对误差超限：${relativeError}`);
  }
}

/** 执行静态环境 GLB 空间切块合并，保留非静态子树、负缩放绕序及全部图片字节。 */
export function optimizeEnvironmentSpatialChunks(inputBytes, options = {}) {
  const beforeBuffer = Buffer.from(inputBytes);
  const plan = analyzeEnvironmentSpatialChunkPlan(beforeBuffer, options);
  const summary = summarizePlan(plan);
  if (plan.estimatedDrawCallReduction <= 0) {
    return { status: 'NO_CHANGE', improved: false, bytes: beforeBuffer, ...summary };
  }

  const { json, binary } = readModelGlb(beforeBuffer);
  const nonStaticNodes = collectNonStaticNodeIndices(json);
  const { sceneIndex, roots } = traverseSceneGraph(json, nonStaticNodes);

  const binChunks = [];
  let binOffset = 0;
  const newBufferViews = [];
  const newAccessors = [];
  const pushBinary = (chunkBytes, target) => {
    const buf = Buffer.from(chunkBytes);
    const pad = align4(binOffset) - binOffset;
    if (pad > 0) {
      binChunks.push(Buffer.alloc(pad));
      binOffset += pad;
    }
    const byteOffset = binOffset;
    binChunks.push(buf);
    binOffset += buf.length;
    const viewIndex = newBufferViews.length;
    const view = { buffer: 0, byteOffset, byteLength: buf.length };
    if (target !== undefined) view.target = target;
    newBufferViews.push(view);
    return viewIndex;
  };

  // 原样保留所有内嵌图片字节
  const newImages = (json.images ?? []).map((image) => {
    const { bytes } = readViewSlice(json, binary, image.bufferView);
    const copy = { ...image, bufferView: pushBinary(bytes) };
    return copy;
  });

  // 构建保留的非静态节点及合并用静态桶节点
  const mergedNodeSet = new Set();
  for (const bucket of plan.buckets.values()) {
    for (const entry of bucket.entries) mergedNodeSet.add(`${entry.nodeIndex}:${entry.primitiveIndex}`);
  }

  const newMeshes = [];
  const newNodes = [];
  const originalNodes = json.nodes ?? [];
  const originalMeshes = json.meshes ?? [];
  const originalNodeToNew = new Map();

  // 先判定每个原始节点是否包含非静态后代或未合并的 Primitive
  const keepNodeFlags = new Array(originalNodes.length).fill(false);
  const markKeep = (nodeIndex, ancestorNonStatic) => {
    const node = originalNodes[nodeIndex];
    if (!node) return false;
    const selfNonStatic = ancestorNonStatic || nonStaticNodes.has(nodeIndex);
    let keep = selfNonStatic || (
      node.camera !== undefined
      || node.light !== undefined
      || node.skin !== undefined
      || Boolean(node.extensions?.EXT_mesh_gpu_instancing)
      || Boolean(node.extensions?.KHR_lights_punctual)
    );
    if (Number.isSafeInteger(node.mesh)) {
      const mesh = originalMeshes[node.mesh];
      const primitives = mesh?.primitives ?? [];
      for (let p = 0; p < primitives.length; p += 1) {
        if (!mergedNodeSet.has(`${nodeIndex}:${p}`)) keep = true;
      }
    }
    for (const childIndex of node.children ?? []) {
      if (markKeep(childIndex, selfNonStatic)) keep = true;
    }
    keepNodeFlags[nodeIndex] = keep;
    return keep;
  };
  for (const rootIndex of roots) markKeep(rootIndex, false);

  // 为保留节点复制所需未合并几何与属性
  const cloneOriginalAccessor = (accessorIndex) => {
    const accessor = json.accessors[accessorIndex];
    const { bytes } = readViewSlice(json, binary, accessor.bufferView);
    const origView = json.bufferViews[accessor.bufferView];
    const newViewIndex = pushBinary(bytes, origView.target);
    if (origView.byteStride !== undefined) newBufferViews[newViewIndex].byteStride = origView.byteStride;
    const accCopy = { ...structuredClone(accessor), bufferView: newViewIndex };
    const idx = newAccessors.length;
    newAccessors.push(accCopy);
    return idx;
  };
  const accessorCache = new Map();
  const mapAccessor = (accessorIndex) => {
    if (!accessorCache.has(accessorIndex)) {
      accessorCache.set(accessorIndex, cloneOriginalAccessor(accessorIndex));
    }
    return accessorCache.get(accessorIndex);
  };

  const preservedSceneRoots = [];
  const clonePreservedSubtree = (nodeIndex, ancestorNonStatic) => {
    if (!keepNodeFlags[nodeIndex]) return null;
    if (originalNodeToNew.has(nodeIndex)) return originalNodeToNew.get(nodeIndex);
    const node = originalNodes[nodeIndex];
    const selfNonStatic = ancestorNonStatic || nonStaticNodes.has(nodeIndex);
    const nodeCopy = structuredClone(node);
    if (Number.isSafeInteger(node.mesh)) {
      const origMesh = originalMeshes[node.mesh];
      const keptPrimitives = [];
      for (let p = 0; p < (origMesh?.primitives?.length ?? 0); p += 1) {
        if (mergedNodeSet.has(`${nodeIndex}:${p}`)) continue;
        const primCopy = structuredClone(origMesh.primitives[p]);
        for (const [sem, accIdx] of Object.entries(primCopy.attributes ?? {})) {
          primCopy.attributes[sem] = mapAccessor(accIdx);
        }
        if (primCopy.indices !== undefined) primCopy.indices = mapAccessor(primCopy.indices);
        for (const target of primCopy.targets ?? []) {
          for (const [sem, accIdx] of Object.entries(target)) {
            target[sem] = mapAccessor(accIdx);
          }
        }
        keptPrimitives.push(primCopy);
      }
      if (keptPrimitives.length > 0) {
        const meshIndex = newMeshes.length;
        newMeshes.push({ ...structuredClone(origMesh), primitives: keptPrimitives });
        nodeCopy.mesh = meshIndex;
      } else {
        delete nodeCopy.mesh;
      }
    }
    const newIndex = newNodes.length;
    newNodes.push(nodeCopy);
    originalNodeToNew.set(nodeIndex, newIndex);
    if (Array.isArray(node.children)) {
      const keptChildren = [];
      for (const childIndex of node.children) {
        const mapped = clonePreservedSubtree(childIndex, selfNonStatic);
        if (mapped !== null) keptChildren.push(mapped);
      }
      if (keptChildren.length > 0) nodeCopy.children = keptChildren;
      else delete nodeCopy.children;
    }
    return newIndex;
  };
  for (const rootIndex of roots) {
    const mapped = clonePreservedSubtree(rootIndex, false);
    if (mapped !== null) preservedSceneRoots.push(mapped);
  }

  // 重映射 skins 和 animations 引用到新节点索引
  const newSkins = (json.skins ?? []).map((skin) => {
    const copy = structuredClone(skin);
    if (copy.inverseBindMatrices !== undefined) copy.inverseBindMatrices = mapAccessor(copy.inverseBindMatrices);
    if (copy.skeleton !== undefined && originalNodeToNew.has(copy.skeleton)) {
      copy.skeleton = originalNodeToNew.get(copy.skeleton);
    }
    if (Array.isArray(copy.joints)) {
      copy.joints = copy.joints.map((joint) => originalNodeToNew.get(joint) ?? joint);
    }
    return copy;
  });
  const newAnimations = (json.animations ?? []).map((animation) => {
    const copy = structuredClone(animation);
    for (const sampler of copy.samplers ?? []) {
      if (sampler.input !== undefined) sampler.input = mapAccessor(sampler.input);
      if (sampler.output !== undefined) sampler.output = mapAccessor(sampler.output);
    }
    for (const channel of copy.channels ?? []) {
      if (channel?.target?.node !== undefined && originalNodeToNew.has(channel.target.node)) {
        channel.target.node = originalNodeToNew.get(channel.target.node);
      }
    }
    return copy;
  });

  // 按空间桶合并静态几何
  const chunkNodeIndices = [];
  let bucketIdx = 0;
  for (const bucket of plan.buckets.values()) {
    const samplePrim = bucket.entries[0].primitive;
    const semantics = Object.keys(samplePrim.attributes).sort();
    const attributeBuffers = Object.fromEntries(semantics.map((sem) => [sem, []]));
    const mergedIndices = [];
    let vertexCursor = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (const entry of bucket.entries) {
      const prim = entry.primitive;
      const world = entry.worldMatrix;
      const det = mat3Determinant(world);
      const isMirrored = det < 0;
      const nMat = normalMat3(world);
      const pos = decodeAccessorToNumbers(json, binary, prim.attributes.POSITION);
      const vertCount = pos.count;

      for (const sem of semantics) {
        if (sem === 'POSITION') {
          const out = new Float32Array(vertCount * 3);
          for (let i = 0; i < vertCount; i += 1) {
            const [wx, wy, wz] = transformPoint(
              world,
              pos.values[i * 3],
              pos.values[i * 3 + 1],
              pos.values[i * 3 + 2],
            );
            out[i * 3] = wx;
            out[i * 3 + 1] = wy;
            out[i * 3 + 2] = wz;
            if (wx < minX) minX = wx;
            if (wy < minY) minY = wy;
            if (wz < minZ) minZ = wz;
            if (wx > maxX) maxX = wx;
            if (wy > maxY) maxY = wy;
            if (wz > maxZ) maxZ = wz;
          }
          attributeBuffers[sem].push(Buffer.from(out.buffer));
        } else if (sem === 'NORMAL') {
          const norm = decodeAccessorToNumbers(json, binary, prim.attributes.NORMAL);
          const out = new Float32Array(vertCount * 3);
          for (let i = 0; i < vertCount; i += 1) {
            const nx = norm.values[i * 3];
            const ny = norm.values[i * 3 + 1];
            const nz = norm.values[i * 3 + 2];
            let tx = nx, ty = ny, tz = nz;
            if (nMat) {
              tx = nMat[0] * nx + nMat[1] * ny + nMat[2] * nz;
              ty = nMat[3] * nx + nMat[4] * ny + nMat[5] * nz;
              tz = nMat[6] * nx + nMat[7] * ny + nMat[8] * nz;
            }
            const len = Math.hypot(tx, ty, tz);
            if (len > 1e-12) {
              tx /= len;
              ty /= len;
              tz /= len;
            } else {
              tx = nx;
              ty = ny;
              tz = nz;
            }
            out[i * 3] = tx;
            out[i * 3 + 1] = ty;
            out[i * 3 + 2] = tz;
          }
          attributeBuffers[sem].push(Buffer.from(out.buffer));
        } else if (sem === 'TANGENT') {
          const tan = decodeAccessorToNumbers(json, binary, prim.attributes.TANGENT);
          const out = new Float32Array(vertCount * 4);
          for (let i = 0; i < vertCount; i += 1) {
            const [tx0, ty0, tz0] = transformDirection(
              world,
              tan.values[i * 4],
              tan.values[i * 4 + 1],
              tan.values[i * 4 + 2],
            );
            const len = Math.hypot(tx0, ty0, tz0);
            const inv = len > 1e-12 ? 1 / len : 1;
            out[i * 4] = len > 1e-12 ? tx0 * inv : tan.values[i * 4];
            out[i * 4 + 1] = len > 1e-12 ? ty0 * inv : tan.values[i * 4 + 1];
            out[i * 4 + 2] = len > 1e-12 ? tz0 * inv : tan.values[i * 4 + 2];
            out[i * 4 + 3] = isMirrored ? -tan.values[i * 4 + 3] : tan.values[i * 4 + 3];
          }
          attributeBuffers[sem].push(Buffer.from(out.buffer));
        } else {
          const raw = decodeAccessorRawBytes(json, binary, prim.attributes[sem]);
          attributeBuffers[sem].push(raw.data);
        }
      }

      if (Number.isSafeInteger(prim.indices)) {
        const srcIdx = decodeAccessorToNumbers(json, binary, prim.indices).values;
        for (let t = 0; t + 2 < srcIdx.length; t += 3) {
          const i0 = vertexCursor + srcIdx[t];
          const i1 = vertexCursor + srcIdx[t + 1];
          const i2 = vertexCursor + srcIdx[t + 2];
          if (isMirrored) mergedIndices.push(i0, i2, i1);
          else mergedIndices.push(i0, i1, i2);
        }
      } else {
        for (let t = 0; t + 2 < vertCount; t += 3) {
          const i0 = vertexCursor + t;
          const i1 = vertexCursor + t + 1;
          const i2 = vertexCursor + t + 2;
          if (isMirrored) mergedIndices.push(i0, i2, i1);
          else mergedIndices.push(i0, i1, i2);
        }
      }
      vertexCursor += vertCount;
    }

    const attributes = {};
    for (const sem of semantics) {
      const mergedBytes = Buffer.concat(attributeBuffers[sem]);
      const viewIndex = pushBinary(mergedBytes, 34962);
      const origAcc = json.accessors[samplePrim.attributes[sem]];
      const forceFloat32 = sem === 'POSITION' || sem === 'NORMAL' || sem === 'TANGENT';
      const accDef = {
        bufferView: viewIndex,
        componentType: forceFloat32 ? 5126 : origAcc.componentType,
        count: vertexCursor,
        type: origAcc.type,
      };
      if (!forceFloat32 && origAcc.normalized) accDef.normalized = true;
      if (sem === 'POSITION' && vertexCursor > 0) {
        accDef.min = [Math.fround(minX), Math.fround(minY), Math.fround(minZ)];
        accDef.max = [Math.fround(maxX), Math.fround(maxY), Math.fround(maxZ)];
      }
      const accIndex = newAccessors.length;
      newAccessors.push(accDef);
      attributes[sem] = accIndex;
    }

    const useUint16 = vertexCursor <= 65535;
    const indexArray = useUint16 ? Uint16Array.from(mergedIndices) : Uint32Array.from(mergedIndices);
    const indexViewIndex = pushBinary(Buffer.from(indexArray.buffer), 34963);
    const indexAccIndex = newAccessors.length;
    newAccessors.push({
      bufferView: indexViewIndex,
      componentType: useUint16 ? 5123 : 5125,
      count: indexArray.length,
      type: 'SCALAR',
    });

    const primitive = { attributes, indices: indexAccIndex, mode: 4 };
    if (bucket.material !== undefined) primitive.material = bucket.material;
    const meshIndex = newMeshes.length;
    const [ix, iy, iz] = bucket.cell;
    const matLabel = bucket.material !== undefined ? String(bucket.material) : 'default';
    const chunkName = `__env_chunk_${ix}_${iy}_${iz}_m${matLabel}_${bucketIdx}`;
    bucketIdx += 1;
    newMeshes.push({ name: chunkName, primitives: [primitive] });
    const nodeIndex = newNodes.length;
    newNodes.push({ name: chunkName, mesh: meshIndex });
    chunkNodeIndices.push(nodeIndex);
  }

  const finalBinary = Buffer.concat(binChunks);
  const newScenes = (json.scenes ?? [{ nodes: [] }]).map((scene, idx) => (
    idx === sceneIndex
      ? { ...structuredClone(scene), nodes: [...preservedSceneRoots, ...chunkNodeIndices] }
      : structuredClone(scene)
  ));

  const outJson = {
    ...structuredClone(json),
    scenes: newScenes,
    nodes: newNodes,
    meshes: newMeshes,
    accessors: newAccessors,
    bufferViews: newBufferViews,
    buffers: [{ byteLength: finalBinary.length }],
  };
  if (json.images) outJson.images = newImages;
  if (json.skins) outJson.skins = newSkins;
  if (json.animations) outJson.animations = newAnimations;

  const candidateBytes = encodeModelGlb(outJson, finalBinary);
  verifySpatialChunkOutput(beforeBuffer, candidateBytes);
  return { status: 'PASS', improved: true, bytes: candidateBytes, ...summary };
}
