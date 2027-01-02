import { createHash } from 'node:crypto';
import {
  encodeGlbContainerBytes,
  FORBIDDEN_MESHOPT_EXTENSION,
  MESHOPT_EXTENSION,
  parseGlbContainerBytes,
  readStrictSingleBufferGlb,
  type GltfAccessor,
  type GltfBufferView,
  type GltfJson,
  type GltfNode,
  type GltfPrimitive,
} from './distAssetGlbCore.ts';

export const DEFAULT_DIST_SPATIAL_CHUNK_SIZE_METERS = 20;

export interface DistEnvironmentSpatialChunkOptions {
  /** 空间分块尺寸（米），默认 20m；限制在 4m–200m 避免退化。 */
  chunkSizeMeters?: number;
}

export interface DistEnvironmentSpatialChunkResult {
  bytes: Buffer;
  improved: boolean;
  reason: string;
  drawCallsBefore: number;
  drawCallsAfter: number;
  chunkCount: number;
  triangleCount: number;
}

interface ComponentMeta {
  bytes: number;
  read: (view: DataView, offset: number) => number;
  normalizedScale: number;
}

const COMPONENT_META = new Map<number, ComponentMeta>([
  [5120, { bytes: 1, read: (v, o) => v.getInt8(o), normalizedScale: 127 }],
  [5121, { bytes: 1, read: (v, o) => v.getUint8(o), normalizedScale: 255 }],
  [5122, { bytes: 2, read: (v, o) => v.getInt16(o, true), normalizedScale: 32767 }],
  [5123, { bytes: 2, read: (v, o) => v.getUint16(o, true), normalizedScale: 65535 }],
  [5125, { bytes: 4, read: (v, o) => v.getUint32(o, true), normalizedScale: 4294967295 }],
  [5126, { bytes: 4, read: (v, o) => v.getFloat32(o, true), normalizedScale: 1 }],
]);

const TYPE_COMPONENTS = new Map<string, number>([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
]);

const SUPPORTED_ATTRIBUTES = new Set([
  'POSITION',
  'NORMAL',
  'TANGENT',
  'TEXCOORD_0',
  'TEXCOORD_1',
  'COLOR_0',
]);

const ALLOWED_SAFE_EXTENSIONS = new Set([
  'KHR_materials_unlit',
  'KHR_materials_pbrSpecularGlossiness',
  'KHR_materials_ior',
  'KHR_materials_specular',
  'KHR_materials_clearcoat',
  'KHR_materials_sheen',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_emissive_strength',
  'KHR_texture_transform',
  'KHR_texture_basisu',
]);

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const align4 = (size: number): number => Math.ceil(size / 4) * 4;

/** 校验空间切块尺寸（米）。 */
export function normalizeDistSpatialChunkSize(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_DIST_SPATIAL_CHUNK_SIZE_METERS;
  return Math.max(4, Math.min(200, Math.round(raw * 10) / 10));
}

function identityMat4(): Float64Array {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function multiplyMat4(a: Float64Array, b: Float64Array): Float64Array {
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

function nodeLocalMatrix(node: GltfNode): Float64Array {
  const rawMatrix = node.matrix;
  if (Array.isArray(rawMatrix) && rawMatrix.length === 16) {
    return Float64Array.from(rawMatrix as number[]);
  }
  const t = Array.isArray(node.translation) ? (node.translation as number[]) : [0, 0, 0];
  const r = Array.isArray(node.rotation) ? (node.rotation as number[]) : [0, 0, 0, 1];
  const s = Array.isArray(node.scale) ? (node.scale as number[]) : [1, 1, 1];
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

function mat3Determinant(m: Float64Array): number {
  return (
    m[0] * (m[5] * m[10] - m[9] * m[6])
    - m[4] * (m[1] * m[10] - m[9] * m[2])
    + m[8] * (m[1] * m[6] - m[5] * m[2])
  );
}

function computeNormalMat3(m: Float64Array): number[] | null {
  const a00 = m[0], a01 = m[4], a02 = m[8];
  const a10 = m[1], a11 = m[5], a12 = m[9];
  const a20 = m[2], a21 = m[6], a22 = m[10];
  const b01 = a22 * a11 - a12 * a21;
  const b11 = -a22 * a10 + a12 * a20;
  const b21 = a21 * a10 - a11 * a20;
  const det = a00 * b01 + a01 * b11 + a02 * b21;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const inv = 1 / det;
  return [
    b01 * inv, b11 * inv, b21 * inv,
    (-a22 * a01 + a02 * a21) * inv, (a22 * a00 - a02 * a20) * inv, (-a21 * a00 + a01 * a20) * inv,
    (a12 * a01 - a02 * a11) * inv, (-a12 * a00 + a02 * a10) * inv, (a11 * a00 - a01 * a10) * inv,
  ];
}

function readAccessorValues(
  json: GltfJson,
  binary: Uint8Array,
  accessorIndex: number,
): { count: number; components: number; values: Float32Array } | null {
  const accessor = json.accessors?.[accessorIndex] as GltfAccessor | undefined;
  if (!accessor || accessor.sparse !== undefined || typeof accessor.bufferView !== 'number') return null;
  const viewMeta = json.bufferViews?.[accessor.bufferView] as GltfBufferView | undefined;
  if (!viewMeta || viewMeta.extensions?.[MESHOPT_EXTENSION]) return null;
  const compMeta = COMPONENT_META.get(accessor.componentType);
  const components = TYPE_COMPONENTS.get(accessor.type);
  if (!compMeta || !components) return null;

  const baseOffset = (viewMeta.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const elementSize = compMeta.bytes * components;
  const stride = viewMeta.byteStride ?? elementSize;
  if (stride < elementSize || baseOffset < 0 || baseOffset + Math.max(0, accessor.count - 1) * stride + elementSize > binary.byteLength) {
    return null;
  }

  const dataView = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  const values = new Float32Array(accessor.count * components);
  const normalized = accessor.normalized === true && accessor.componentType !== 5126;
  for (let i = 0; i < accessor.count; i += 1) {
    const rowOffset = baseOffset + i * stride;
    for (let c = 0; c < components; c += 1) {
      const raw = compMeta.read(dataView, rowOffset + c * compMeta.bytes);
      values[i * components + c] = normalized ? Math.max(-1, raw / compMeta.normalizedScale) : raw;
    }
  }
  return { count: accessor.count, components, values };
}

function readIndexValues(json: GltfJson, binary: Uint8Array, accessorIndex: number): Uint32Array | null {
  const accessor = json.accessors?.[accessorIndex] as GltfAccessor | undefined;
  if (!accessor || accessor.sparse !== undefined || typeof accessor.bufferView !== 'number' || accessor.type !== 'SCALAR') {
    return null;
  }
  const viewMeta = json.bufferViews?.[accessor.bufferView] as GltfBufferView | undefined;
  if (!viewMeta || viewMeta.extensions?.[MESHOPT_EXTENSION]) return null;
  const compMeta = COMPONENT_META.get(accessor.componentType);
  if (!compMeta || accessor.componentType === 5126) return null;
  const baseOffset = (viewMeta.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = viewMeta.byteStride ?? compMeta.bytes;
  if (baseOffset < 0 || baseOffset + Math.max(0, accessor.count - 1) * stride + compMeta.bytes > binary.byteLength) {
    return null;
  }
  const dataView = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  const out = new Uint32Array(accessor.count);
  for (let i = 0; i < accessor.count; i += 1) {
    out[i] = compMeta.read(dataView, baseOffset + i * stride);
  }
  return out;
}

interface ExtractedPrimitive {
  materialIndex: number | null;
  signature: string;
  chunkKey: string;
  cx: number;
  cz: number;
  vertexCount: number;
  positions: Float32Array;
  normals: Float32Array | null;
  tangents: Float32Array | null;
  uv0: Float32Array | null;
  uv1: Float32Array | null;
  color0: Float32Array | null;
  color0Components: number;
  indices: Uint32Array;
  triangleCount: number;
}

interface GeometryInvariant {
  triangleCount: number;
  min: [number, number, number] | null;
  max: [number, number, number] | null;
  imageHashes: string[];
  materialCount: number;
}

function collectWorldMeshInstances(json: GltfJson): Array<{ meshIndex: number; worldMatrix: Float64Array }> | null {
  const scenes = json.scenes ?? [];
  const sceneIndex = typeof json.scene === 'number' ? json.scene : 0;
  const rootScene = scenes[sceneIndex];
  const nodes = json.nodes ?? [];
  if (!rootScene || !Array.isArray(rootScene.nodes)) return null;

  const instances: Array<{ meshIndex: number; worldMatrix: Float64Array }> = [];
  const visit = (nodeIndex: number, parentWorld: Float64Array, depth: number): boolean => {
    if (depth > 256) return false;
    const node = nodes[nodeIndex];
    if (!node) return false;
    if (node.skin !== undefined || node.camera !== undefined || node.weights !== undefined) return false;
    if (node.extensions && Object.keys(node.extensions).length > 0) return false;
    const world = multiplyMat4(parentWorld, nodeLocalMatrix(node));
    if (typeof node.mesh === 'number') {
      instances.push({ meshIndex: node.mesh, worldMatrix: world });
    }
    if (Array.isArray(node.children)) {
      for (const childIdx of node.children) {
        if (!visit(childIdx, world, depth + 1)) return false;
      }
    }
    return true;
  };

  const identity = identityMat4();
  for (const rootIdx of rootScene.nodes) {
    if (!visit(rootIdx, identity, 0)) return null;
  }
  return instances;
}

function computeImageHashes(json: GltfJson, binary: Uint8Array): string[] {
  const hashes: string[] = [];
  for (const img of json.images ?? []) {
    if (typeof img.bufferView !== 'number') {
      hashes.push(img.uri ?? '');
      continue;
    }
    const bv = json.bufferViews?.[img.bufferView];
    if (!bv) {
      hashes.push('');
      continue;
    }
    const start = bv.byteOffset ?? 0;
    const end = start + (bv.byteLength ?? 0);
    hashes.push(sha256Hex(binary.subarray(start, end)));
  }
  return hashes;
}

function computeInvariantFromParsed(json: GltfJson, binary: Uint8Array): GeometryInvariant | null {
  const instances = collectWorldMeshInstances(json);
  if (!instances) return null;
  let triangleCount = 0;
  let min: [number, number, number] | null = null;
  let max: [number, number, number] | null = null;
  for (const inst of instances) {
    const mesh = json.meshes?.[inst.meshIndex];
    if (!mesh || !Array.isArray(mesh.primitives)) return null;
    for (const prim of mesh.primitives) {
      const mode = prim.mode ?? 4;
      if (mode !== 4) return null;
      const posIdx = prim.attributes?.POSITION;
      if (typeof posIdx !== 'number') return null;
      const pos = readAccessorValues(json, binary, posIdx);
      if (!pos || pos.components !== 3) return null;
      const idxCount = typeof prim.indices === 'number'
        ? (json.accessors?.[prim.indices]?.count ?? 0)
        : pos.count;
      if (idxCount % 3 !== 0) return null;
      triangleCount += idxCount / 3;
      const m = inst.worldMatrix;
      for (let i = 0; i < pos.count; i += 1) {
        const px = pos.values[i * 3];
        const py = pos.values[i * 3 + 1];
        const pz = pos.values[i * 3 + 2];
        const wx = m[0] * px + m[4] * py + m[8] * pz + m[12];
        const wy = m[1] * px + m[5] * py + m[9] * pz + m[13];
        const wz = m[2] * px + m[6] * py + m[10] * pz + m[14];
        if (!min || !max) {
          min = [wx, wy, wz];
          max = [wx, wy, wz];
        } else {
          if (wx < min[0]) min[0] = wx;
          if (wy < min[1]) min[1] = wy;
          if (wz < min[2]) min[2] = wz;
          if (wx > max[0]) max[0] = wx;
          if (wy > max[1]) max[1] = wy;
          if (wz > max[2]) max[2] = wz;
        }
      }
    }
  }
  return {
    triangleCount,
    min,
    max,
    imageHashes: computeImageHashes(json, binary),
    materialCount: json.materials?.length ?? 0,
  };
}

/**
 * 面向 DIST 临时产物的静态环境 GLB 20m 空间切块合批优化器（纯 TS、零外部 CLI 依赖）：
 * - 将静态厂房/建筑环境按 20m XZ 空间网格 + 材质 + 顶点属性签名合并，直降 Draw Call 同时保留空间视锥裁剪；
 * - 严格跳过含动画、骨骼、Morph、灯光、未知扩展、非三角形图元、受保护光照纹理的环境；
 * - 合并后执行总三角面数、世界包围盒（<=1e-3m）、图片 SHA-256、材质定义守恒校验，任意偏差自动回退。
 */
export function optimizeDistEnvironmentSpatialChunks(
  inputBytes: Buffer,
  options: DistEnvironmentSpatialChunkOptions = {},
): DistEnvironmentSpatialChunkResult {
  const chunkSize = normalizeDistSpatialChunkSize(options.chunkSizeMeters);
  let parsed;
  try {
    parsed = readStrictSingleBufferGlb(inputBytes);
  } catch {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'non-single-buffer-glb',
      drawCallsBefore: 0,
      drawCallsAfter: 0,
      chunkCount: 0,
      triangleCount: 0,
    };
  }

  const { json, binary } = parsed;
  if ((json.scenes?.length ?? 0) > 1) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'multiple-scenes-present',
      drawCallsBefore: 0,
      drawCallsAfter: 0,
      chunkCount: 0,
      triangleCount: 0,
    };
  }
  if ((json.animations?.length ?? 0) > 0 || (json.skins?.length ?? 0) > 0 || (json.cameras?.length ?? 0) > 0) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'non-static-scene-features',
      drawCallsBefore: 0,
      drawCallsAfter: 0,
      chunkCount: 0,
      triangleCount: 0,
    };
  }

  const allExtensions = new Set([
    ...(json.extensionsUsed ?? []),
    ...(json.extensionsRequired ?? []),
  ]);
  for (const ext of allExtensions) {
    if (!ALLOWED_SAFE_EXTENSIONS.has(ext)) {
      return {
        bytes: inputBytes,
        improved: false,
        reason: `unsupported-extension:${ext}`,
        drawCallsBefore: 0,
        drawCallsAfter: 0,
        chunkCount: 0,
        triangleCount: 0,
      };
    }
  }
  if (json.extensions && Object.keys(json.extensions).length > 0) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'top-level-extensions-present',
      drawCallsBefore: 0,
      drawCallsAfter: 0,
      chunkCount: 0,
      triangleCount: 0,
    };
  }

  const instances = collectWorldMeshInstances(json);
  if (!instances || instances.length === 0) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'no-eligible-static-instances',
      drawCallsBefore: 0,
      drawCallsAfter: 0,
      chunkCount: 0,
      triangleCount: 0,
    };
  }

  const extracted: ExtractedPrimitive[] = [];
  let totalTriangles = 0;

  for (const inst of instances) {
    const mesh = json.meshes?.[inst.meshIndex];
    if (!mesh || !Array.isArray(mesh.primitives) || mesh.weights !== undefined) {
      return {
        bytes: inputBytes,
        improved: false,
        reason: 'unsupported-mesh-structure',
        drawCallsBefore: 0,
        drawCallsAfter: 0,
        chunkCount: 0,
        triangleCount: 0,
      };
    }
    const det = mat3Determinant(inst.worldMatrix);
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
      return {
        bytes: inputBytes,
        improved: false,
        reason: 'degenerate-transform',
        drawCallsBefore: 0,
        drawCallsAfter: 0,
        chunkCount: 0,
        triangleCount: 0,
      };
    }
    const nMat = computeNormalMat3(inst.worldMatrix);
    const flipWinding = det < 0;

    for (const prim of mesh.primitives as GltfPrimitive[]) {
      if ((prim.mode ?? 4) !== 4 || prim.targets !== undefined || (prim.extensions && Object.keys(prim.extensions).length > 0)) {
        return {
          bytes: inputBytes,
          improved: false,
          reason: 'unsupported-primitive-feature',
          drawCallsBefore: 0,
          drawCallsAfter: 0,
          chunkCount: 0,
          triangleCount: 0,
        };
      }
      const attrs = prim.attributes ?? {};
      for (const attrKey of Object.keys(attrs)) {
        if (!SUPPORTED_ATTRIBUTES.has(attrKey)) {
          return {
            bytes: inputBytes,
            improved: false,
            reason: `unsupported-attribute:${attrKey}`,
            drawCallsBefore: 0,
            drawCallsAfter: 0,
            chunkCount: 0,
            triangleCount: 0,
          };
        }
      }

      if (typeof attrs.POSITION !== 'number') {
        return {
          bytes: inputBytes,
          improved: false,
          reason: 'missing-position',
          drawCallsBefore: 0,
          drawCallsAfter: 0,
          chunkCount: 0,
          triangleCount: 0,
        };
      }
      const posData = readAccessorValues(json, binary, attrs.POSITION);
      if (!posData || posData.components !== 3 || posData.count === 0) {
        return {
          bytes: inputBytes,
          improved: false,
          reason: 'unreadable-position',
          drawCallsBefore: 0,
          drawCallsAfter: 0,
          chunkCount: 0,
          triangleCount: 0,
        };
      }

      const normalData = typeof attrs.NORMAL === 'number' ? readAccessorValues(json, binary, attrs.NORMAL) : null;
      const tangentData = typeof attrs.TANGENT === 'number' ? readAccessorValues(json, binary, attrs.TANGENT) : null;
      const uv0Data = typeof attrs.TEXCOORD_0 === 'number' ? readAccessorValues(json, binary, attrs.TEXCOORD_0) : null;
      const uv1Data = typeof attrs.TEXCOORD_1 === 'number' ? readAccessorValues(json, binary, attrs.TEXCOORD_1) : null;
      const color0Data = typeof attrs.COLOR_0 === 'number' ? readAccessorValues(json, binary, attrs.COLOR_0) : null;
      if (
        (typeof attrs.NORMAL === 'number' && (!normalData || normalData.components !== 3 || normalData.count !== posData.count))
        || (typeof attrs.TANGENT === 'number' && (!tangentData || tangentData.components !== 4 || tangentData.count !== posData.count))
        || (typeof attrs.TEXCOORD_0 === 'number' && (!uv0Data || uv0Data.components !== 2 || uv0Data.count !== posData.count))
        || (typeof attrs.TEXCOORD_1 === 'number' && (!uv1Data || uv1Data.components !== 2 || uv1Data.count !== posData.count))
        || (typeof attrs.COLOR_0 === 'number' && (!color0Data || (color0Data.components !== 3 && color0Data.components !== 4) || color0Data.count !== posData.count))
      ) {
        return {
          bytes: inputBytes,
          improved: false,
          reason: 'unreadable-vertex-attribute',
          drawCallsBefore: 0,
          drawCallsAfter: 0,
          chunkCount: 0,
          triangleCount: 0,
        };
      }

      let indices: Uint32Array;
      if (typeof prim.indices === 'number') {
        const readIdx = readIndexValues(json, binary, prim.indices);
        if (!readIdx || readIdx.length === 0 || readIdx.length % 3 !== 0) {
          return {
            bytes: inputBytes,
            improved: false,
            reason: 'unreadable-indices',
            drawCallsBefore: 0,
            drawCallsAfter: 0,
            chunkCount: 0,
            triangleCount: 0,
          };
        }
        for (let k = 0; k < readIdx.length; k += 1) {
          if (readIdx[k] >= posData.count) {
            return {
              bytes: inputBytes,
              improved: false,
              reason: 'index-out-of-bounds',
              drawCallsBefore: 0,
              drawCallsAfter: 0,
              chunkCount: 0,
              triangleCount: 0,
            };
          }
        }
        indices = readIdx;
      } else {
        if (posData.count % 3 !== 0) {
          return {
            bytes: inputBytes,
            improved: false,
            reason: 'non-triangle-vertex-count',
            drawCallsBefore: 0,
            drawCallsAfter: 0,
            chunkCount: 0,
            triangleCount: 0,
          };
        }
        indices = new Uint32Array(posData.count);
        for (let i = 0; i < posData.count; i += 1) indices[i] = i;
      }

      if (flipWinding) {
        const flipped = new Uint32Array(indices.length);
        for (let i = 0; i < indices.length; i += 3) {
          flipped[i] = indices[i];
          flipped[i + 1] = indices[i + 2];
          flipped[i + 2] = indices[i + 1];
        }
        indices = flipped;
      }

      const m = inst.worldMatrix;
      const worldPos = new Float32Array(posData.count * 3);
      let minX = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < posData.count; i += 1) {
        const px = posData.values[i * 3];
        const py = posData.values[i * 3 + 1];
        const pz = posData.values[i * 3 + 2];
        const wx = m[0] * px + m[4] * py + m[8] * pz + m[12];
        const wy = m[1] * px + m[5] * py + m[9] * pz + m[13];
        const wz = m[2] * px + m[6] * py + m[10] * pz + m[14];
        worldPos[i * 3] = wx;
        worldPos[i * 3 + 1] = wy;
        worldPos[i * 3 + 2] = wz;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }

      let worldNormals: Float32Array | null = null;
      if (normalData && nMat) {
        worldNormals = new Float32Array(posData.count * 3);
        for (let i = 0; i < posData.count; i += 1) {
          const nx = normalData.values[i * 3];
          const ny = normalData.values[i * 3 + 1];
          const nz = normalData.values[i * 3 + 2];
          const tx = nMat[0] * nx + nMat[1] * ny + nMat[2] * nz;
          const ty = nMat[3] * nx + nMat[4] * ny + nMat[5] * nz;
          const tz = nMat[6] * nx + nMat[7] * ny + nMat[8] * nz;
          const len = Math.hypot(tx, ty, tz);
          if (len > 1e-12) {
            worldNormals[i * 3] = tx / len;
            worldNormals[i * 3 + 1] = ty / len;
            worldNormals[i * 3 + 2] = tz / len;
          } else {
            worldNormals[i * 3 + 1] = 1;
          }
        }
      }

      let worldTangents: Float32Array | null = null;
      if (tangentData) {
        worldTangents = new Float32Array(posData.count * 4);
        for (let i = 0; i < posData.count; i += 1) {
          const tx0 = tangentData.values[i * 4];
          const ty0 = tangentData.values[i * 4 + 1];
          const tz0 = tangentData.values[i * 4 + 2];
          const tw0 = tangentData.values[i * 4 + 3];
          const tx = m[0] * tx0 + m[4] * ty0 + m[8] * tz0;
          const ty = m[1] * tx0 + m[5] * ty0 + m[9] * tz0;
          const tz = m[2] * tx0 + m[6] * ty0 + m[10] * tz0;
          const len = Math.hypot(tx, ty, tz);
          if (len > 1e-12) {
            worldTangents[i * 4] = tx / len;
            worldTangents[i * 4 + 1] = ty / len;
            worldTangents[i * 4 + 2] = tz / len;
          } else {
            worldTangents[i * 4] = 1;
          }
          worldTangents[i * 4 + 3] = flipWinding ? -tw0 : tw0;
        }
      }

      const centerX = (minX + maxX) * 0.5;
      const centerZ = (minZ + maxZ) * 0.5;
      const cx = Math.floor(centerX / chunkSize);
      const cz = Math.floor(centerZ / chunkSize);
      const materialIndex = typeof prim.material === 'number' ? prim.material : null;
      const colorComp = color0Data ? color0Data.components : 0;
      const signature = [
        materialIndex ?? 'default',
        worldNormals ? 'N' : '-',
        worldTangents ? 'T' : '-',
        uv0Data ? 'U0' : '-',
        uv1Data ? 'U1' : '-',
        colorComp > 0 ? `C${colorComp}` : '-',
      ].join('|');

      const triCount = indices.length / 3;
      totalTriangles += triCount;
      extracted.push({
        materialIndex,
        signature,
        chunkKey: `${cx},${cz}`,
        cx,
        cz,
        vertexCount: posData.count,
        positions: worldPos,
        normals: worldNormals,
        tangents: worldTangents,
        uv0: uv0Data ? uv0Data.values : null,
        uv1: uv1Data ? uv1Data.values : null,
        color0: color0Data ? color0Data.values : null,
        color0Components: colorComp,
        indices,
        triangleCount: triCount,
      });
    }
  }

  const drawCallsBefore = extracted.length;
  // 按 (cx, cz) 空间分块 + (material + attribute signature) 归桶
  const chunkBuckets = new Map<string, Map<string, ExtractedPrimitive[]>>();
  for (const item of extracted) {
    let bySig = chunkBuckets.get(item.chunkKey);
    if (!bySig) {
      bySig = new Map();
      chunkBuckets.set(item.chunkKey, bySig);
    }
    let list = bySig.get(item.signature);
    if (!list) {
      list = [];
      bySig.set(item.signature, list);
    }
    list.push(item);
  }

  let drawCallsAfter = 0;
  for (const bySig of chunkBuckets.values()) {
    drawCallsAfter += bySig.size;
  }

  if (drawCallsAfter >= drawCallsBefore) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'no-drawcall-reduction',
      drawCallsBefore,
      drawCallsAfter,
      chunkCount: chunkBuckets.size,
      triangleCount: totalTriangles,
    };
  }

  // 构建合并后的新 GLB（严格保留原始图片、采样器、纹理与材质定义）
  const binChunks: Buffer[] = [];
  let binOffset = 0;
  const newBufferViews: GltfBufferView[] = [];
  const newAccessors: GltfAccessor[] = [];

  const pushBinary = (chunkBytes: Uint8Array, target?: number): number => {
    const buf = Buffer.from(chunkBytes.buffer, chunkBytes.byteOffset, chunkBytes.byteLength);
    const pad = align4(binOffset) - binOffset;
    if (pad > 0) {
      binChunks.push(Buffer.alloc(pad));
      binOffset += pad;
    }
    const byteOffset = binOffset;
    binChunks.push(buf);
    binOffset += buf.length;
    const viewIndex = newBufferViews.length;
    newBufferViews.push({
      buffer: 0,
      byteOffset,
      byteLength: buf.length,
      ...(target !== undefined ? { target } : {}),
    });
    return viewIndex;
  };

  const newImages = (json.images ?? []).map((img) => {
    if (typeof img.bufferView !== 'number') return structuredClone(img);
    const bv = json.bufferViews?.[img.bufferView];
    if (!bv) return structuredClone(img);
    const start = bv.byteOffset ?? 0;
    const end = start + (bv.byteLength ?? 0);
    const slice = binary.subarray(start, end);
    return {
      ...structuredClone(img),
      bufferView: pushBinary(slice),
    };
  });

  const newMeshes: NonNullable<GltfJson['meshes']> = [];
  const newNodes: GltfNode[] = [];
  const rootNodeIndices: number[] = [];

  const sortedChunkKeys = [...chunkBuckets.keys()].sort((a, b) => a.localeCompare(b, 'en'));
  for (const chunkKey of sortedChunkKeys) {
    const bySig = chunkBuckets.get(chunkKey)!;
    const primitives: GltfPrimitive[] = [];
    const sortedSigs = [...bySig.keys()].sort((a, b) => a.localeCompare(b, 'en'));

    for (const sig of sortedSigs) {
      const items = bySig.get(sig)!;
      const sample = items[0];
      let totalVerts = 0;
      let totalIdx = 0;
      for (const item of items) {
        totalVerts += item.vertexCount;
        totalIdx += item.indices.length;
      }

      const mergedPos = new Float32Array(totalVerts * 3);
      const mergedNorm = sample.normals ? new Float32Array(totalVerts * 3) : null;
      const mergedTang = sample.tangents ? new Float32Array(totalVerts * 4) : null;
      const mergedUv0 = sample.uv0 ? new Float32Array(totalVerts * 2) : null;
      const mergedUv1 = sample.uv1 ? new Float32Array(totalVerts * 2) : null;
      const mergedColor0 = sample.color0 ? new Float32Array(totalVerts * sample.color0Components) : null;
      const useUint16 = totalVerts <= 65535;
      const mergedIdx = useUint16 ? new Uint16Array(totalIdx) : new Uint32Array(totalIdx);

      let vCursor = 0;
      let iCursor = 0;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

      for (const item of items) {
        mergedPos.set(item.positions, vCursor * 3);
        for (let v = 0; v < item.vertexCount; v += 1) {
          const x = item.positions[v * 3];
          const y = item.positions[v * 3 + 1];
          const z = item.positions[v * 3 + 2];
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
        if (mergedNorm && item.normals) mergedNorm.set(item.normals, vCursor * 3);
        if (mergedTang && item.tangents) mergedTang.set(item.tangents, vCursor * 4);
        if (mergedUv0 && item.uv0) mergedUv0.set(item.uv0, vCursor * 2);
        if (mergedUv1 && item.uv1) mergedUv1.set(item.uv1, vCursor * 2);
        if (mergedColor0 && item.color0) mergedColor0.set(item.color0, vCursor * sample.color0Components);

        for (let k = 0; k < item.indices.length; k += 1) {
          mergedIdx[iCursor + k] = item.indices[k] + vCursor;
        }
        vCursor += item.vertexCount;
        iCursor += item.indices.length;
      }

      const attributes: Record<string, number> = {};
      const posView = pushBinary(new Uint8Array(mergedPos.buffer, mergedPos.byteOffset, mergedPos.byteLength), 34962);
      attributes.POSITION = newAccessors.length;
      newAccessors.push({
        bufferView: posView,
        componentType: 5126,
        count: totalVerts,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      });

      if (mergedNorm) {
        const view = pushBinary(new Uint8Array(mergedNorm.buffer, mergedNorm.byteOffset, mergedNorm.byteLength), 34962);
        attributes.NORMAL = newAccessors.length;
        newAccessors.push({ bufferView: view, componentType: 5126, count: totalVerts, type: 'VEC3' });
      }
      if (mergedTang) {
        const view = pushBinary(new Uint8Array(mergedTang.buffer, mergedTang.byteOffset, mergedTang.byteLength), 34962);
        attributes.TANGENT = newAccessors.length;
        newAccessors.push({ bufferView: view, componentType: 5126, count: totalVerts, type: 'VEC4' });
      }
      if (mergedUv0) {
        const view = pushBinary(new Uint8Array(mergedUv0.buffer, mergedUv0.byteOffset, mergedUv0.byteLength), 34962);
        attributes.TEXCOORD_0 = newAccessors.length;
        newAccessors.push({ bufferView: view, componentType: 5126, count: totalVerts, type: 'VEC2' });
      }
      if (mergedUv1) {
        const view = pushBinary(new Uint8Array(mergedUv1.buffer, mergedUv1.byteOffset, mergedUv1.byteLength), 34962);
        attributes.TEXCOORD_1 = newAccessors.length;
        newAccessors.push({ bufferView: view, componentType: 5126, count: totalVerts, type: 'VEC2' });
      }
      if (mergedColor0) {
        const view = pushBinary(new Uint8Array(mergedColor0.buffer, mergedColor0.byteOffset, mergedColor0.byteLength), 34962);
        attributes.COLOR_0 = newAccessors.length;
        newAccessors.push({
          bufferView: view,
          componentType: 5126,
          count: totalVerts,
          type: sample.color0Components === 4 ? 'VEC4' : 'VEC3',
        });
      }

      const idxView = pushBinary(new Uint8Array(mergedIdx.buffer, mergedIdx.byteOffset, mergedIdx.byteLength), 34963);
      const idxAccessor = newAccessors.length;
      newAccessors.push({
        bufferView: idxView,
        componentType: useUint16 ? 5123 : 5125,
        count: totalIdx,
        type: 'SCALAR',
      });

      primitives.push({
        attributes,
        indices: idxAccessor,
        mode: 4,
        ...(sample.materialIndex !== null ? { material: sample.materialIndex } : {}),
      });
    }

    const meshIndex = newMeshes.length;
    newMeshes.push({ name: `EnvChunk_${chunkKey.replace(',', '_')}`, primitives });
    const nodeIndex = newNodes.length;
    newNodes.push({ name: `EnvChunk_${chunkKey.replace(',', '_')}`, mesh: meshIndex });
    rootNodeIndices.push(nodeIndex);
  }

  const finalBinary = Buffer.concat(binChunks);
  const nextJson: GltfJson = {
    asset: { ...(json.asset ?? { version: '2.0' }), version: '2.0' },
    scene: 0,
    scenes: [{ name: json.scenes?.[json.scene ?? 0]?.name ?? 'EnvironmentChunks', nodes: rootNodeIndices }],
    nodes: newNodes,
    meshes: newMeshes,
    accessors: newAccessors,
    bufferViews: newBufferViews,
    buffers: [{ byteLength: finalBinary.length }],
    ...(json.materials?.length ? { materials: structuredClone(json.materials) } : {}),
    ...(json.textures?.length ? { textures: structuredClone(json.textures) } : {}),
    ...(json.samplers?.length ? { samplers: structuredClone(json.samplers) } : {}),
    ...(newImages.length ? { images: newImages } : {}),
    ...(json.extensionsUsed?.length ? { extensionsUsed: [...json.extensionsUsed] } : {}),
    ...(json.extensionsRequired?.length ? { extensionsRequired: [...json.extensionsRequired] } : {}),
  };

  const outputBytes = encodeGlbContainerBytes(nextJson, finalBinary);

  // 独立不变量守恒校验：禁止出现 KHR_meshopt、总三角面/包围盒/图片哈希/材质数量必须严格守恒
  const beforeInv = computeInvariantFromParsed(json, binary);
  const parsedAfter = parseGlbContainerBytes(outputBytes);
  const afterExts = new Set([
    ...(parsedAfter.json.extensionsUsed ?? []),
    ...(parsedAfter.json.extensionsRequired ?? []),
  ]);
  if (afterExts.has(FORBIDDEN_MESHOPT_EXTENSION)) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'forbidden-extension-detected',
      drawCallsBefore,
      drawCallsAfter,
      chunkCount: chunkBuckets.size,
      triangleCount: totalTriangles,
    };
  }
  const afterInv = computeInvariantFromParsed(parsedAfter.json, parsedAfter.binary);
  if (!beforeInv || !afterInv || beforeInv.triangleCount !== afterInv.triangleCount) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'invariant-triangle-mismatch',
      drawCallsBefore,
      drawCallsAfter,
      chunkCount: chunkBuckets.size,
      triangleCount: totalTriangles,
    };
  }
  if (beforeInv.materialCount !== afterInv.materialCount || JSON.stringify(beforeInv.imageHashes) !== JSON.stringify(afterInv.imageHashes)) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: 'invariant-material-or-image-mismatch',
      drawCallsBefore,
      drawCallsAfter,
      chunkCount: chunkBuckets.size,
      triangleCount: totalTriangles,
    };
  }
  if (beforeInv.min && beforeInv.max && afterInv.min && afterInv.max) {
    for (let axis = 0; axis < 3; axis += 1) {
      if (
        Math.abs(beforeInv.min[axis] - afterInv.min[axis]) > 1e-3
        || Math.abs(beforeInv.max[axis] - afterInv.max[axis]) > 1e-3
      ) {
        return {
          bytes: inputBytes,
          improved: false,
          reason: 'invariant-bounds-mismatch',
          drawCallsBefore,
          drawCallsAfter,
          chunkCount: chunkBuckets.size,
          triangleCount: totalTriangles,
        };
      }
    }
  }

  return {
    bytes: outputBytes,
    improved: true,
    reason: 'environment-spatial-chunked',
    drawCallsBefore,
    drawCallsAfter,
    chunkCount: chunkBuckets.size,
    triangleCount: totalTriangles,
  };
}

function countRawGlbTriangles(json: GltfJson): number {
  let triangles = 0;
  const instances = collectWorldMeshInstances(json);
  if (!instances) return -1;
  for (const inst of instances) {
    const mesh = json.meshes?.[inst.meshIndex];
    if (!mesh || !Array.isArray(mesh.primitives)) return -1;
    for (const prim of mesh.primitives) {
      if ((prim.mode ?? 4) !== 4) return -1;
      const idxCount = typeof prim.indices === 'number'
        ? (json.accessors?.[prim.indices]?.count ?? 0)
        : (typeof prim.attributes?.POSITION === 'number' ? (json.accessors?.[prim.attributes.POSITION]?.count ?? 0) : 0);
      if (idxCount % 3 !== 0) return -1;
      triangles += idxCount / 3;
    }
  }
  return triangles;
}

/**
 * 面向已完成静态环境 20m 空间切块合批产物的红线复检门禁（供缓存命中、KTX2、Meshopt 与最终验收共用）：
 * - 严禁出现不被 Babylon 9.12 支持的 KHR_meshopt_compression 扩展（含顶层与 bufferView 级别）；
 * - 严禁外部 URI 泄露（所有图像必须内嵌 bufferView）；
 * - 严格校验总三角面数 100% 守恒（红线 R3：零删面）。
 */
export function assertSpatialChunkedGlbSafety(beforeBytes: Buffer, afterBytes: Buffer): void {
  const before = parseGlbContainerBytes(beforeBytes);
  const after = parseGlbContainerBytes(afterBytes);

  const afterExtensions = new Set([
    ...(after.json.extensionsUsed ?? []),
    ...(after.json.extensionsRequired ?? []),
  ]);
  if (afterExtensions.has(FORBIDDEN_MESHOPT_EXTENSION)) {
    throw new Error(`forbidden-khr-meshopt-compression: 空间切块产物包含不支持的 ${FORBIDDEN_MESHOPT_EXTENSION}`);
  }
  for (const view of after.json.bufferViews ?? []) {
    if (view.extensions && Object.hasOwn(view.extensions, FORBIDDEN_MESHOPT_EXTENSION)) {
      throw new Error(`forbidden-khr-meshopt-compression: bufferView 包含 ${FORBIDDEN_MESHOPT_EXTENSION}`);
    }
  }
  for (const img of after.json.images ?? []) {
    if (typeof img.uri === 'string' && img.uri.trim().length > 0) {
      throw new Error('external-image-uri-detected: 空间切块产物禁止包含外部图像 URI');
    }
  }

  const beforeTris = countRawGlbTriangles(before.json);
  const afterTris = countRawGlbTriangles(after.json);
  if (beforeTris < 0 || afterTris < 0 || beforeTris !== afterTris) {
    throw new Error(`triangle-count-changed: 空间切块优化前后三角面数不一致（${beforeTris} -> ${afterTris}）`);
  }
}
