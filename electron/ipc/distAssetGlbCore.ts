import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeModelRuntimeCapabilities } from '../shared/modelRuntimeCapabilities.ts';

export const MESHOPT_EXTENSION = 'EXT_meshopt_compression';
export const FORBIDDEN_MESHOPT_EXTENSION = 'KHR_meshopt_compression';
export const KTX2_EXTENSION = 'KHR_texture_basisu';

export const TEXTURE_TIER_MAX_SIZES: Readonly<Record<'high' | 'medium' | 'low', number>> = Object.freeze({
  high: 2048,
  medium: 1024,
  low: 512,
});

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const GLB_MAGIC = 0x46546c67;
const MAX_ACCESSOR_BYTES = 128 * 1024 * 1024;
const MAX_MESHOPT_DECODED_BYTES = 512 * 1024 * 1024;
const MIN_MAX_TEXTURE_SIZE = 64;
const MAX_MAX_TEXTURE_SIZE = 16384;

const COMPONENT_BYTES = new Map<number, number>([
  [5120, 1],
  [5121, 1],
  [5122, 2],
  [5123, 2],
  [5125, 4],
  [5126, 4],
]);
const VECTOR_COMPONENTS = new Map<string, number>([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
]);
const MATRIX_DIMENSIONS = new Map<string, number>([
  ['MAT2', 2],
  ['MAT3', 3],
  ['MAT4', 4],
]);
const ELEMENT_COMPONENTS = new Map<string, number>([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
  ['MAT2', 4],
  ['MAT3', 9],
  ['MAT4', 16],
]);

const KNOWN_LOSSLESS_EXTENSIONS = new Set([
  'KHR_lights_punctual',
  'KHR_materials_unlit',
  'KHR_materials_pbrSpecularGlossiness',
  'KHR_materials_clearcoat',
  'KHR_materials_emissive_strength',
  'KHR_materials_ior',
  'KHR_materials_sheen',
  'KHR_materials_specular',
  'KHR_materials_transmission',
  'KHR_materials_volume',
  'KHR_materials_iridescence',
  'KHR_materials_anisotropy',
  'KHR_materials_dispersion',
  'KHR_texture_transform',
  'KHR_texture_basisu',
  'EXT_texture_webp',
  'EXT_texture_avif',
  'EXT_mesh_gpu_instancing',
]);

const COLOR_SLOT_NAMES = new Set([
  'baseColorTexture',
  'emissiveTexture',
  'diffuseTexture',
  'sheenColorTexture',
  'specularColorTexture',
]);

const DATA_SLOT_NAMES = new Set([
  'normalTexture',
  'metallicRoughnessTexture',
  'occlusionTexture',
  'specularGlossinessTexture',
  'clearcoatTexture',
  'clearcoatRoughnessTexture',
  'clearcoatNormalTexture',
  'sheenRoughnessTexture',
  'specularTexture',
  'transmissionTexture',
  'thicknessTexture',
  'iridescenceTexture',
  'iridescenceThicknessTexture',
  'anisotropyTexture',
]);

const PROTECTED_LIGHTING_SEGMENTS = new Set([
  'lighting',
  'lighting-bakes',
  'lighting_bakes',
  'lightmap',
  'lightmaps',
  'gi',
  'baked-gi',
  'baked_gi',
  'gi-bakes',
  'gi_bakes',
]);

const PROTECTED_LIGHTING_EXTENSIONS = new Set([
  '.glb',
  '.gltf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ktx2',
  '.mip',
  '.exr',
  '.hdr',
  '.bin',
]);

const PROTECTED_BUILTIN_PREFIXES = ['manual-roam/'];

export type JsonRecord = Record<string, unknown>;

export interface GltfBufferView extends JsonRecord {
  buffer?: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
  name?: string;
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfAccessor extends JsonRecord {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  sparse?: {
    count: number;
    indices: { bufferView: number; byteOffset?: number; componentType: number };
    values: { bufferView: number; byteOffset?: number };
  };
  name?: string;
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfImage extends JsonRecord {
  bufferView?: number;
  mimeType?: string;
  uri?: string;
  name?: string;
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfTexture extends JsonRecord {
  sampler?: number;
  source?: number;
  name?: string;
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfPrimitive extends JsonRecord {
  attributes?: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
  targets?: Array<Record<string, number>>;
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfMesh extends JsonRecord {
  primitives?: GltfPrimitive[];
  weights?: number[];
  name?: string;
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfNode extends JsonRecord {
  name?: string;
  mesh?: number;
  skin?: number;
  children?: number[];
  camera?: number;
  matrix?: number[];
  rotation?: number[];
  scale?: number[];
  translation?: number[];
  weights?: number[];
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface GltfJson extends JsonRecord {
  asset?: {
    version?: string;
    minVersion?: string;
    generator?: string;
    copyright?: string;
    extensions?: Record<string, unknown>;
    extras?: unknown;
  };
  scene?: number;
  scenes?: Array<JsonRecord & { nodes?: number[]; name?: string }>;
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  skins?: Array<JsonRecord>;
  animations?: Array<JsonRecord>;
  cameras?: Array<JsonRecord>;
  materials?: Array<JsonRecord & { name?: string }>;
  samplers?: Array<JsonRecord>;
  textures?: GltfTexture[];
  images?: GltfImage[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: Array<JsonRecord & { byteLength?: number; uri?: string; extensions?: Record<string, unknown> }>;
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  extensions?: Record<string, unknown>;
  extras?: unknown;
}

export interface ParsedGlbDocument {
  json: GltfJson;
  binary: Buffer;
}

export interface GlbProtectionAnalysis {
  hasRuntimeCapabilities: boolean;
  runtimeCapabilities: unknown;
  hasAnimations: boolean;
  hasSkins: boolean;
  hasMorphTargets: boolean;
  hasKhrMeshopt: boolean;
  hasExtMeshopt: boolean;
  hasDraco: boolean;
  matchedProtectedNodeNames: string[];
  protectedMaterialIndices: Set<number>;
  protectedLightingImageIndices: Set<number>;
  hasUnknownNodeOrMaterialExtras: boolean;
}

export interface TextureSlotInfo {
  imageIndex: number;
  slots: string[];
  hasColorSlot: boolean;
  hasDataSlot: boolean;
  isMixedSlot: boolean;
  slotCategory: 'color' | 'data' | 'mixed' | 'unreferenced';
}

export interface TieredDimensionPlan {
  targetSize: [number, number] | null;
  resizeLimit: [number, number] | null;
  needsResize: boolean;
  powerOfTwo: boolean;
  resizeReason: string | null;
}

export interface DistKtx2TextureEntry {
  index: number;
  name: string;
  codingName: string;
  mimeType: string;
  size: [number, number] | null;
  targetSize: [number, number] | null;
  resizeLimit: [number, number] | null;
  needsResize: boolean;
  powerOfTwo: boolean;
  codec: 'uastc' | 'etc1s';
  sha256: string;
  skipReason: string | null;
}

export interface DistKtx2ExecutionPlan {
  textureTier: 'high' | 'medium' | 'low';
  maxTextureSize: number;
  selected: DistKtx2TextureEntry[];
  skipped: DistKtx2TextureEntry[];
  skippedLightingCount: number;
  needsAliases: boolean;
  resizeSteps: Array<{
    width: number;
    height: number;
    buildArgs: (input: string, output: string) => string[];
  }>;
  encodeSteps: Array<{
    codec: 'uastc' | 'etc1s';
    powerOfTwo: boolean;
    buildArgs: (input: string, output: string) => string[];
  }>;
}

export interface MeshoptEncoderLike {
  supported: boolean;
  encodeGltfBuffer: (
    source: Uint8Array,
    count: number,
    stride: number,
    mode: 'ATTRIBUTES' | 'INDICES',
  ) => Uint8Array;
}

export interface MeshoptDecoderLike {
  supported: boolean;
  decodeGltfBuffer: (
    target: Uint8Array,
    count: number,
    stride: number,
    source: Uint8Array,
    mode: 'ATTRIBUTES' | 'INDICES',
    filter?: string,
  ) => void;
}

export interface MeshoptCodecHandles {
  encoder: MeshoptEncoderLike;
  decoders: Array<{ name: string; decoder: MeshoptDecoderLike }>;
}

const align4 = (value: number): number => Math.ceil(value / 4) * 4;
const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function isPlainObject(value: unknown): value is JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function requireNonNegativeInt(value: unknown, label: string, positive = false): number {
  assertCondition(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= (positive ? 1 : 0),
    `${label} 必须为${positive ? '正' : '非负'}安全整数。`,
  );
  return value;
}

/** 识别红线 R7 保护的光照烘焙/RGBM/Lightmap 路径（不压缩、不降档）。 */
export function isProtectedLightingAssetPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return false;
  const basename = segments[segments.length - 1];
  if (basename.endsWith('.lighting.mip')) return true;
  const dotIndex = basename.lastIndexOf('.');
  const ext = dotIndex >= 0 ? basename.slice(dotIndex) : '';
  if (!PROTECTED_LIGHTING_EXTENSIONS.has(ext)) return false;
  if (ext === '.mip') return true;
  if (segments.slice(0, -1).some((segment) => PROTECTED_LIGHTING_SEGMENTS.has(segment))) {
    return true;
  }
  return (
    basename.includes('lightmap')
    || basename.includes('rgbm')
    || basename.includes('.lighting.')
    || basename.includes('gi_atlas')
    || basename.includes('gi-atlas')
    || basename.includes('baked_gi')
    || basename.includes('baked-gi')
  );
}

/** 识别 Viewer 模板内置受保护资产路径（如内置人物与骨骼动作）。 */
export function isProtectedBuiltinDistPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
  return PROTECTED_BUILTIN_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** 识别 GLB 内嵌光照贴图/RGBM 纹理元数据，防止对光图执行有损 ETC1S 或降档。 */
export function isProtectedLightingImageMetadata(
  name: string,
  uri?: string,
  extras?: unknown,
): boolean {
  const candidate = `${name ?? ''} ${uri ?? ''}`.toLowerCase();
  if (
    candidate.includes('lightmap')
    || candidate.includes('rgbm')
    || candidate.includes('gi_atlas')
    || candidate.includes('gi-atlas')
    || candidate.includes('baked_gi')
    || candidate.includes('baked-gi')
    || candidate.includes('indirect_light')
    || candidate.includes('lighting.mip')
  ) {
    return true;
  }
  if (isPlainObject(extras)) {
    const keys = Object.keys(extras).map((k) => k.toLowerCase());
    if (
      keys.some(
        (key) =>
          key.includes('lightmap')
          || key.includes('rgbm')
          || key.includes('lightingbake')
          || key.includes('indirectlight'),
      )
    ) {
      return true;
    }
  }
  return false;
}

/** 解析通用 glTF 2.0 GLB 容器（允许含 EXT_meshopt_compression 等多 buffer 声明）。 */
export function parseGlbContainerBytes(input: Uint8Array): ParsedGlbDocument {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  assertCondition(bytes.length >= 20 && bytes.readUInt32LE(0) === GLB_MAGIC, '输入不是有效 GLB。');
  assertCondition(bytes.readUInt32LE(4) === 2, '只支持 glTF 2.0 GLB。');
  assertCondition(bytes.readUInt32LE(8) === bytes.length, 'GLB 声明长度与实际字节不符。');
  const chunks: Array<{ type: number; bytes: Buffer }> = [];
  for (let offset = 12; offset < bytes.length;) {
    assertCondition(offset + 8 <= bytes.length, 'GLB 块头截断。');
    const length = bytes.readUInt32LE(offset);
    const type = bytes.readUInt32LE(offset + 4);
    assertCondition(length % 4 === 0 && offset + 8 + length <= bytes.length, 'GLB 块边界无效。');
    chunks.push({ type, bytes: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += 8 + length;
  }
  assertCondition(
    chunks.length >= 1
      && chunks.length <= 2
      && chunks[0].type === JSON_CHUNK
      && (chunks.length === 1 || chunks[1].type === BIN_CHUNK),
    '存在未知或重复 GLB 块，拒绝改写。',
  );
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(chunks[0].bytes));
  assertCondition(isPlainObject(parsed), 'GLB JSON 根节点必须是对象。');
  const json = parsed as GltfJson;
  assertCondition(json.asset?.version === '2.0', '只支持 glTF 2.0。');
  const binary = chunks[1]?.bytes ?? Buffer.alloc(0);
  return { json, binary };
}

/** 解析严格单内嵌 buffer GLB（供材质合并、BufferView 去重与无损 Meshopt 输入校验）。 */
export function readStrictSingleBufferGlb(input: Uint8Array): ParsedGlbDocument {
  const doc = parseGlbContainerBytes(input);
  assertCondition((doc.json.buffers?.length ?? 0) <= 1, '严格单 buffer 模式不支持多个 buffer。');
  if (doc.json.buffers?.length) {
    assertCondition(!Object.hasOwn(doc.json.buffers[0], 'uri'), '严格模式不支持外部或 data URI buffer。');
    const declaredLen = requireNonNegativeInt(doc.json.buffers[0].byteLength, 'buffer.byteLength');
    assertCondition(
      declaredLen <= doc.binary.length && doc.binary.length - declaredLen <= 3,
      'BIN 与 buffer.byteLength 不符。',
    );
  } else {
    assertCondition(doc.binary.length === 0, '存在 BIN 块但缺少 buffer 定义。');
  }
  return doc;
}

function stringifyModelJson(value: unknown): string {
  if (typeof value === 'number') {
    assertCondition(Number.isFinite(value), '模型 JSON 数值必须有限。');
    return Object.is(value, -0) ? '-0' : JSON.stringify(value);
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stringifyModelJson).join(',')}]`;
  }
  assertCondition(isPlainObject(value), '模型 JSON 必须为普通对象。');
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => `${JSON.stringify(key)}:${stringifyModelJson(item)}`);
  return `{${entries.join(',')}}`;
}

/** 序列化 glTF 2.0 GLB，保留 -0 浮点语义与标准 4 字节对齐填充。 */
export function encodeGlbContainerBytes(json: GltfJson, binary: Uint8Array): Buffer {
  const jsonSource = Buffer.from(stringifyModelJson(json), 'utf8');
  const jsonLength = align4(jsonSource.length);
  const binLength = align4(binary.length);
  const totalBytes = 20 + jsonLength + (binLength > 0 ? 8 + binLength : 0);
  const output = Buffer.alloc(totalBytes);
  output.write('glTF', 0, 'ascii');
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(totalBytes, 8);
  output.writeUInt32LE(jsonLength, 12);
  output.writeUInt32LE(JSON_CHUNK, 16);
  output.fill(0x20, 20, 20 + jsonLength);
  jsonSource.copy(output, 20);
  if (binLength > 0) {
    output.writeUInt32LE(binLength, 20 + jsonLength);
    output.writeUInt32LE(BIN_CHUNK, 24 + jsonLength);
    Buffer.from(binary.buffer, binary.byteOffset, binary.byteLength).copy(output, 28 + jsonLength);
  }
  return output;
}

function stableStringify(value: unknown): string {
  if (typeof value === 'number') {
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as JsonRecord;
  const entries = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(',')}}`;
}

/** 扫描 GLB 内的保护特征：runtimeCapabilities、脚本/受保护节点关联材质、光照贴图、动画/骨骼等。 */
export function inspectGlbProtection(
  json: GltfJson,
  protectedNodeNames: readonly string[] = [],
): GlbProtectionAnalysis {
  const assetExtras = isPlainObject(json.asset?.extras) ? json.asset.extras : null;
  const rootExtras = isPlainObject(json.extras) ? json.extras : null;
  const rawCapabilities = assetExtras?.runtimeCapabilities ?? rootExtras?.runtimeCapabilities;
  const hasRuntimeCapabilities = rawCapabilities !== undefined;

  const extensions = new Set([...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])]);
  const hasKhrMeshopt = extensions.has(FORBIDDEN_MESHOPT_EXTENSION);
  const hasExtMeshopt = extensions.has(MESHOPT_EXTENSION)
    || (json.bufferViews ?? []).some((view) => Boolean(view?.extensions?.[MESHOPT_EXTENSION]));
  const hasDraco = extensions.has('KHR_draco_mesh_compression')
    || (json.meshes ?? []).some((mesh) =>
      (mesh.primitives ?? []).some((prim) => Boolean(prim.extensions?.KHR_draco_mesh_compression)),
    );

  const hasAnimations = (json.animations?.length ?? 0) > 0;
  const hasSkins = (json.skins?.length ?? 0) > 0;
  const hasMorphTargets = (json.meshes ?? []).some(
    (mesh) =>
      (mesh.weights?.length ?? 0) > 0
      || (mesh.primitives ?? []).some((prim) => (prim.targets?.length ?? 0) > 0),
  );

  const protectedSet = new Set(protectedNodeNames);
  const matchedProtectedNodeNames: string[] = [];
  const protectedNodeIndices = new Set<number>();
  const nodes = json.nodes ?? [];

  for (let idx = 0; idx < nodes.length; idx += 1) {
    const name = nodes[idx]?.name;
    if (typeof name === 'string' && protectedSet.has(name)) {
      matchedProtectedNodeNames.push(name);
      protectedNodeIndices.add(idx);
    }
  }

  // 向下传播保护到受保护节点的所有子孙节点
  const queue = [...protectedNodeIndices];
  while (queue.length > 0) {
    const current = queue.pop()!;
    const children = nodes[current]?.children ?? [];
    for (const childIndex of children) {
      if (Number.isSafeInteger(childIndex) && !protectedNodeIndices.has(childIndex)) {
        protectedNodeIndices.add(childIndex);
        queue.push(childIndex);
      }
    }
  }

  const protectedMaterialIndices = new Set<number>();
  for (const nodeIdx of protectedNodeIndices) {
    const meshIndex = nodes[nodeIdx]?.mesh;
    if (typeof meshIndex !== 'number') continue;
    const mesh = json.meshes?.[meshIndex];
    for (const prim of mesh?.primitives ?? []) {
      if (typeof prim.material === 'number') {
        protectedMaterialIndices.add(prim.material);
      }
    }
  }

  const protectedLightingImageIndices = new Set<number>();
  for (let idx = 0; idx < (json.images?.length ?? 0); idx += 1) {
    const image = json.images![idx];
    if (isProtectedLightingImageMetadata(image?.name ?? '', image?.uri, image?.extras)) {
      protectedLightingImageIndices.add(idx);
    }
  }

  const hasUnknownNodeOrMaterialExtras =
    (json.nodes ?? []).some((n) => n.extras != null && (!isPlainObject(n.extras) || Object.keys(n.extras).length > 0))
    || (json.materials ?? []).some(
      (m) => m.extras != null && (!isPlainObject(m.extras) || Object.keys(m.extras).length > 0),
    );

  return {
    hasRuntimeCapabilities,
    runtimeCapabilities: rawCapabilities,
    hasAnimations,
    hasSkins,
    hasMorphTargets,
    hasKhrMeshopt,
    hasExtMeshopt,
    hasDraco,
    matchedProtectedNodeNames: [...new Set(matchedProtectedNodeNames)].sort(),
    protectedMaterialIndices,
    protectedLightingImageIndices,
    hasUnknownNodeOrMaterialExtras,
  };
}

function collectPrimitiveStats(json: GltfJson): { primitives: number; triangles: number } {
  let primitives = 0;
  let triangles = 0;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      primitives += 1;
      const mode = prim.mode ?? 4;
      if (mode !== 4) continue;
      if (typeof prim.indices === 'number') {
        triangles += Math.floor((json.accessors?.[prim.indices]?.count ?? 0) / 3);
      } else if (typeof prim.attributes?.POSITION === 'number') {
        triangles += Math.floor((json.accessors?.[prim.attributes.POSITION]?.count ?? 0) / 3);
      }
    }
  }
  return { primitives, triangles };
}

function collectImageDigests(json: GltfJson, binary: Buffer): string[] {
  const digests: string[] = [];
  for (const image of json.images ?? []) {
    if (typeof image.bufferView !== 'number') {
      digests.push(stableStringify(image));
      continue;
    }
    const view = json.bufferViews?.[image.bufferView];
    if (!view) {
      digests.push('missing-view');
      continue;
    }
    const start = view.byteOffset ?? 0;
    const end = start + (view.byteLength ?? 0);
    digests.push(sha256Hex(binary.subarray(start, end)));
  }
  return digests.sort();
}

function materialDedupSignature(material: JsonRecord): string | null {
  if (!isPlainObject(material)) return null;
  const copy = structuredClone(material);
  delete copy.name;
  return stableStringify(copy);
}

/**
 * 纯 Node 无损等价材质去重（仅对应 phase2MaterialConsolidation 的 Stage A）：
 * - 绝不删面、绝不改节点名、绝不烘焙纯色顶点属性或改动几何拓扑；
 * - 跳过 protectedMaterialIndices 关联的材质以保护业务/脚本指定节点。
 */
export function consolidateEquivalentMaterialsLossless(
  inputBytes: Buffer,
  options: { protectedMaterialIndices?: ReadonlySet<number> } = {},
): {
  improved: boolean;
  bytes: Buffer;
  beforeMaterialCount: number;
  afterMaterialCount: number;
  dedupedMaterials: number;
} {
  const beforeDoc = readStrictSingleBufferGlb(inputBytes);
  const materials = beforeDoc.json.materials ?? [];
  const beforeMaterialCount = materials.length;
  if (beforeMaterialCount < 2) {
    return {
      improved: false,
      bytes: inputBytes,
      beforeMaterialCount,
      afterMaterialCount: beforeMaterialCount,
      dedupedMaterials: 0,
    };
  }

  const protectedMaterials = options.protectedMaterialIndices ?? new Set<number>();
  const workingJson = structuredClone(beforeDoc.json);
  const workingMaterials = workingJson.materials ?? [];

  const canonicalBySig = new Map<string, number>();
  const remap = new Map<number, number>();
  let duplicates = 0;

  for (let idx = 0; idx < workingMaterials.length; idx += 1) {
    if (protectedMaterials.has(idx)) continue;
    const sig = materialDedupSignature(workingMaterials[idx]);
    if (!sig) continue;
    const canonical = canonicalBySig.get(sig);
    if (canonical !== undefined) {
      remap.set(idx, canonical);
      duplicates += 1;
    } else {
      canonicalBySig.set(sig, idx);
    }
  }

  if (duplicates === 0) {
    return {
      improved: false,
      bytes: inputBytes,
      beforeMaterialCount,
      afterMaterialCount: beforeMaterialCount,
      dedupedMaterials: 0,
    };
  }

  for (const mesh of workingJson.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (typeof prim.material === 'number' && remap.has(prim.material)) {
        prim.material = remap.get(prim.material)!;
      }
    }
  }

  // 压缩未再被引用的材质槽位（保留受保护材质槽位，即使未直接引用也不误删）
  const refCounts = new Map<number, number>();
  for (const mesh of workingJson.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (typeof prim.material === 'number') {
        refCounts.set(prim.material, (refCounts.get(prim.material) ?? 0) + 1);
      }
    }
  }

  const keptMaterials: Array<JsonRecord & { name?: string }> = [];
  const compactRemap = new Map<number, number>();
  for (let idx = 0; idx < workingMaterials.length; idx += 1) {
    if (!refCounts.has(idx) && !protectedMaterials.has(idx)) continue;
    compactRemap.set(idx, keptMaterials.length);
    keptMaterials.push(workingMaterials[idx]);
  }

  const dedupedMaterials = workingMaterials.length - keptMaterials.length;
  if (dedupedMaterials <= 0) {
    return {
      improved: false,
      bytes: inputBytes,
      beforeMaterialCount,
      afterMaterialCount: beforeMaterialCount,
      dedupedMaterials: 0,
    };
  }

  workingJson.materials = keptMaterials;
  for (const mesh of workingJson.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (typeof prim.material === 'number') {
        const mapped = compactRemap.get(prim.material);
        assertCondition(mapped !== undefined, `材质索引重映射失败：${prim.material}`);
        prim.material = mapped;
      }
    }
  }

  const candidateBytes = encodeGlbContainerBytes(workingJson, beforeDoc.binary);
  const afterDoc = readStrictSingleBufferGlb(candidateBytes);
  const beforeStats = collectPrimitiveStats(beforeDoc.json);
  const afterStats = collectPrimitiveStats(afterDoc.json);
  assertCondition(afterStats.triangles === beforeStats.triangles, '材质去重后三角面总数不守恒。');
  assertCondition(
    isDeepStrictEqual(
      collectImageDigests(afterDoc.json, afterDoc.binary),
      collectImageDigests(beforeDoc.json, beforeDoc.binary),
    ),
    '材质去重后内嵌图片字节不守恒。',
  );
  const afterMaterialCount = afterDoc.json.materials?.length ?? 0;
  assertCondition(afterMaterialCount < beforeMaterialCount, '材质去重后材质数未减少。');

  const improved = candidateBytes.length < inputBytes.length;
  return {
    improved,
    bytes: improved ? candidateBytes : inputBytes,
    beforeMaterialCount,
    afterMaterialCount: improved ? afterMaterialCount : beforeMaterialCount,
    dedupedMaterials: improved ? dedupedMaterials : 0,
  };
}

/** 校验严格无损策略（兼容合法的 asset.extras.runtimeCapabilities，拒绝其它未知 extras/扩展）。 */
export function validateModelLosslessPolicy(json: GltfJson): void {
  const checkKeys = (object: unknown, allowed: readonly string[], location: string): void => {
    if (!isPlainObject(object)) return;
    for (const key of Object.keys(object)) {
      assertCondition(allowed.includes(key), `${location}.${key} 为未知属性，保留原资产。`);
    }
  };
  checkKeys(
    json,
    [
      'asset',
      'scene',
      'scenes',
      'nodes',
      'meshes',
      'skins',
      'animations',
      'cameras',
      'materials',
      'samplers',
      'textures',
      'images',
      'accessors',
      'bufferViews',
      'buffers',
      'extensionsUsed',
      'extensionsRequired',
      'extensions',
      'extras',
    ],
    'glTF',
  );
  checkKeys(json.asset, ['copyright', 'generator', 'version', 'minVersion', 'extensions', 'extras'], 'asset');

  const tables: Record<string, readonly string[]> = {
    scenes: ['nodes', 'name'],
    nodes: ['camera', 'children', 'skin', 'matrix', 'mesh', 'rotation', 'scale', 'translation', 'weights', 'name'],
    meshes: ['primitives', 'weights', 'name'],
    skins: ['inverseBindMatrices', 'skeleton', 'joints', 'name'],
    animations: ['channels', 'samplers', 'name'],
    cameras: ['orthographic', 'perspective', 'type', 'name'],
    materials: [
      'pbrMetallicRoughness',
      'normalTexture',
      'occlusionTexture',
      'emissiveTexture',
      'emissiveFactor',
      'alphaMode',
      'alphaCutoff',
      'doubleSided',
      'name',
    ],
    samplers: ['magFilter', 'minFilter', 'wrapS', 'wrapT', 'name'],
    textures: ['sampler', 'source', 'name'],
    images: ['bufferView', 'mimeType', 'uri', 'name'],
    accessors: ['bufferView', 'byteOffset', 'componentType', 'normalized', 'count', 'type', 'max', 'min', 'sparse', 'name'],
    bufferViews: ['buffer', 'byteOffset', 'byteLength', 'byteStride', 'target', 'name'],
    buffers: ['uri', 'byteLength', 'name'],
  };

  for (const [table, allowed] of Object.entries(tables)) {
    const items = json[table];
    if (!Array.isArray(items)) continue;
    for (let idx = 0; idx < items.length; idx += 1) {
      checkKeys(items[idx], [...allowed, 'extensions', 'extras'], `${table}[${idx}]`);
    }
  }

  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      checkKeys(primitive, ['attributes', 'indices', 'material', 'mode', 'targets', 'extensions', 'extras'], 'primitive');
    }
  }

  for (const name of [...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])]) {
    assertCondition(KNOWN_LOSSLESS_EXTENSIONS.has(name), `扩展 ${name} 缺少严格无损支持，保留原资产。`);
  }

  const visit = (value: unknown, location: string, inExtension = false): void => {
    if (!value || typeof value !== 'object') return;
    if (!Array.isArray(value)) {
      const record = value as JsonRecord;
      if (Object.hasOwn(record, 'uri')) {
        throw new Error(`${location}.uri 依赖不在内嵌 bufferView 内，保留原资产。`);
      }
      if (record.extras != null) {
        const isKnownAssetCapabilities =
          location === 'glTF.asset'
          && isPlainObject(record.extras)
          && Object.keys(record.extras).every((key) => key === 'runtimeCapabilities')
          && normalizeModelRuntimeCapabilities(record.extras.runtimeCapabilities) !== undefined;
        const isEmptyExtras = isPlainObject(record.extras) && Object.keys(record.extras).length === 0;
        if (!isKnownAssetCapabilities && !isEmptyExtras) {
          throw new Error(`${location}.extras 的自定义语义未知，保留原资产。`);
        }
      }
      if (isPlainObject(record.extensions)) {
        for (const extName of Object.keys(record.extensions)) {
          assertCondition(KNOWN_LOSSLESS_EXTENSIONS.has(extName), `扩展 ${extName} 未证明严格无损安全。`);
        }
      }
      if (inExtension) {
        for (const forbiddenKey of ['buffer', 'bufferView', 'byteOffset', 'byteLength']) {
          assertCondition(!Object.hasOwn(record, forbiddenKey), `${location}.${forbiddenKey} 是未经支持的扩展二进制地址。`);
        }
      }
    }
    for (const [key, child] of Object.entries(value as JsonRecord)) {
      if (location === 'glTF.asset' && key === 'extras') continue;
      visit(child, `${location}.${key}`, inExtension || key === 'extensions');
    }
  };

  visit(json, 'glTF');
}

function readSingleBufferViewBytes(doc: ParsedGlbDocument, index: number): Buffer {
  requireNonNegativeInt(index, 'bufferView 索引');
  const view = doc.json.bufferViews?.[index];
  assertCondition(view !== undefined, `缺少 bufferView ${index}。`);
  assertCondition((view.buffer ?? 0) === 0, 'bufferView 只能引用内嵌 buffer 0。');
  const start = requireNonNegativeInt(view.byteOffset ?? 0, 'bufferView.byteOffset');
  const length = requireNonNegativeInt(view.byteLength, 'bufferView.byteLength');
  assertCondition(start + length <= (doc.json.buffers?.[0]?.byteLength ?? 0), 'bufferView 数据越界。');
  return doc.binary.subarray(start, start + length);
}

function accessorElementLayout(accessor: GltfAccessor): { bytes: number; offsets: number[]; span: number } {
  const bytes = COMPONENT_BYTES.get(accessor.componentType);
  assertCondition(bytes !== undefined, `不支持 accessor componentType ${accessor.componentType}。`);
  const dimension = MATRIX_DIMENSIONS.get(accessor.type);
  const components = VECTOR_COMPONENTS.get(accessor.type);
  assertCondition(dimension !== undefined || components !== undefined, `不支持 accessor type ${accessor.type}。`);
  if (!dimension) {
    const count = components!;
    return {
      bytes,
      offsets: Array.from({ length: count }, (_, idx) => idx * bytes),
      span: count * bytes,
    };
  }
  const columnStride = align4(dimension * bytes);
  return {
    bytes,
    offsets: Array.from(
      { length: dimension * dimension },
      (_, idx) => Math.floor(idx / dimension) * columnStride + (idx % dimension) * bytes,
    ),
    span: dimension * columnStride,
  };
}

function accessorDecodedSignature(doc: ParsedGlbDocument, accessor: GltfAccessor) {
  const { bytes, offsets, span } = accessorElementLayout(accessor);
  const count = requireNonNegativeInt(accessor.count, 'accessor.count');
  const logicalStride = offsets.length * bytes;
  const extent = offsets[offsets.length - 1] + bytes;
  const size = count * logicalStride;
  assertCondition(Number.isSafeInteger(size) && size <= MAX_ACCESSOR_BYTES, 'accessor 超过 128 MiB 解包预算。');

  let base: { source: Buffer; stride: number; offset: number } | null = null;
  if (accessor.bufferView !== undefined) {
    const source = readSingleBufferViewBytes(doc, accessor.bufferView);
    const view = doc.json.bufferViews![accessor.bufferView];
    const stride = requireNonNegativeInt(view.byteStride ?? span, 'bufferView.byteStride');
    const offset = requireNonNegativeInt(accessor.byteOffset ?? 0, 'accessor.byteOffset');
    assertCondition(
      stride >= span && (!count || offset + (count - 1) * stride + extent <= source.length),
      'accessor 数据越界或 stride 无效。',
    );
    if (!accessor.sparse && stride === logicalStride && span === logicalStride) {
      return {
        count,
        components: offsets.length,
        componentType: accessor.componentType,
        sha256: sha256Hex(source.subarray(offset, offset + size)),
      };
    }
    base = { source, stride, offset };
  } else {
    assertCondition((accessor.byteOffset ?? 0) === 0, '无 bufferView 的 accessor 不能含 byteOffset。');
  }

  const decoded = Buffer.alloc(size);
  const copyElement = (source: Buffer, sourceOffset: number, destinationIndex: number) => {
    if (span === logicalStride) {
      source.copy(decoded, destinationIndex * logicalStride, sourceOffset, sourceOffset + logicalStride);
    } else {
      for (let component = 0; component < offsets.length; component += 1) {
        const compOffset = offsets[component];
        source.copy(
          decoded,
          destinationIndex * logicalStride + component * bytes,
          sourceOffset + compOffset,
          sourceOffset + compOffset + bytes,
        );
      }
    }
  };
  if (base) {
    for (let idx = 0; idx < count; idx += 1) {
      copyElement(base.source, base.offset + idx * base.stride, idx);
    }
  }
  if (accessor.sparse) {
    const sparse = accessor.sparse;
    const sparseCount = requireNonNegativeInt(sparse.count, 'sparse.count');
    assertCondition(sparseCount <= count, 'sparse.count 越界。');
    const indexSize = COMPONENT_BYTES.get(sparse.indices.componentType);
    assertCondition(
      indexSize !== undefined && [5121, 5123, 5125].includes(sparse.indices.componentType),
      'sparse 索引类型无效。',
    );
    const indices = readSingleBufferViewBytes(doc, sparse.indices.bufferView);
    const values = readSingleBufferViewBytes(doc, sparse.values.bufferView);
    const indexOffset = requireNonNegativeInt(sparse.indices.byteOffset ?? 0, 'sparse.indices.byteOffset');
    const valueOffset = requireNonNegativeInt(sparse.values.byteOffset ?? 0, 'sparse.values.byteOffset');
    assertCondition(
      indexOffset + sparseCount * indexSize <= indices.length
        && (!sparseCount || valueOffset + (sparseCount - 1) * span + extent <= values.length),
      'sparse 数据越界。',
    );
    let previous = -1;
    for (let idx = 0; idx < sparseCount; idx += 1) {
      const target = indices.readUIntLE(indexOffset + idx * indexSize, indexSize);
      assertCondition(target > previous && target < count, 'sparse 索引必须严格递增且位于 accessor 内。');
      copyElement(values, valueOffset + idx * span, target);
      previous = target;
    }
  }

  return {
    count,
    components: offsets.length,
    componentType: accessor.componentType,
    sha256: sha256Hex(decoded),
  };
}

export function buildLosslessOracleSnapshot(inputBytes: Buffer) {
  const doc = readStrictSingleBufferGlb(inputBytes);
  const structure = structuredClone(doc.json);
  for (const buffer of structure.buffers ?? []) buffer.byteLength = 0;
  for (const view of structure.bufferViews ?? []) view.byteOffset = 0;
  return {
    structure,
    bufferViews: (doc.json.bufferViews ?? []).map((_, index) => sha256Hex(readSingleBufferViewBytes(doc, index))),
    accessors: (doc.json.accessors ?? []).map((accessor) => accessorDecodedSignature(doc, accessor)),
    images: (doc.json.images ?? []).map((image) => {
      assertCondition(image.bufferView !== undefined && image.uri === undefined, '图片必须通过 bufferView 内嵌。');
      return sha256Hex(readSingleBufferViewBytes(doc, image.bufferView));
    }),
  };
}

/**
 * 纯 Node 无损 BIN BufferView 去重与空洞紧缩（零外部 CLI 依赖）：
 * 保留所有逻辑节点/材质/accessor/image/bufferView 索引与 runtimeCapabilities，仅合并完全一致的 view 存储并移除未引用字节。
 */
export function optimizeGlbBufferViewsLossless(inputBytes: Buffer): {
  improved: boolean;
  bytes: Buffer;
  sharedViews: number;
} {
  const beforeDoc = readStrictSingleBufferGlb(inputBytes);
  validateModelLosslessPolicy(beforeDoc.json);
  const beforeSnapshot = buildLosslessOracleSnapshot(inputBytes);
  const json = structuredClone(beforeDoc.json);
  const unique = new Map<string, Array<{ offset: number; data: Buffer }>>();
  const segments: Array<{ offset: number; data: Buffer }> = [];
  let packedBytes = 0;
  let sharedViews = 0;

  for (let index = 0; index < (json.bufferViews?.length ?? 0); index += 1) {
    const data = readSingleBufferViewBytes(beforeDoc, index);
    const sig = `${data.length}:${sha256Hex(data)}`;
    const bucket = unique.get(sig);
    let existing = bucket?.find((entry) => entry.data.equals(data));
    if (!existing) {
      existing = { offset: packedBytes, data };
      segments.push(existing);
      if (bucket) bucket.push(existing);
      else unique.set(sig, [existing]);
      packedBytes = align4(packedBytes + data.length);
    } else {
      sharedViews += 1;
    }
    json.bufferViews![index].byteOffset = existing.offset;
  }

  const binary = Buffer.alloc(packedBytes);
  for (const segment of segments) {
    segment.data.copy(binary, segment.offset);
  }
  if (json.buffers?.length) {
    json.buffers[0].byteLength = binary.length;
  }

  const candidate = encodeGlbContainerBytes(json, binary);
  assertCondition(
    isDeepStrictEqual(buildLosslessOracleSnapshot(candidate), beforeSnapshot),
    'BufferView 紧缩候选未通过独立无损 Oracle 验证。',
  );
  const improved = candidate.length < inputBytes.length;
  return {
    improved,
    bytes: improved ? candidate : inputBytes,
    sharedViews: improved ? sharedViews : 0,
  };
}

function attributeStrideForMeshopt(json: GltfJson, viewIndex: number, length: number): number | null {
  const declared = json.bufferViews?.[viewIndex]?.byteStride;
  if (declared !== undefined) {
    return Number.isInteger(declared) && declared > 0 && declared <= 256 && declared % 4 === 0 && length % declared === 0
      ? declared
      : null;
  }
  const layouts = (json.accessors ?? [])
    .filter((accessor) => accessor.bufferView === viewIndex)
    .map((accessor) => {
      const compBytes = COMPONENT_BYTES.get(accessor.componentType);
      const elems = ELEMENT_COMPONENTS.get(accessor.type);
      return compBytes && elems ? compBytes * elems : 0;
    });
  const natural = layouts[0];
  if (
    layouts.length > 0
    && layouts.every((value) => value === natural)
    && natural > 0
    && natural <= 256
    && natural % 4 === 0
    && length % natural === 0
  ) {
    return natural;
  }
  return length % 4 === 0 ? 4 : null;
}

function exactIndexStrideForMeshopt(json: GltfJson, viewIndex: number, length: number): number | null {
  const view = json.bufferViews?.[viewIndex];
  if (!view || view.byteStride !== undefined) return null;
  const users = (json.accessors ?? [])
    .map((accessor, index) => ({ accessor, index }))
    .filter(({ accessor }) => accessor.bufferView === viewIndex);
  if (users.length === 0) return null;
  const indexAccessors = new Set(
    (json.meshes ?? [])
      .flatMap((mesh) => mesh.primitives ?? [])
      .map((prim) => prim.indices)
      .filter((idx): idx is number => typeof idx === 'number'),
  );
  const firstType = users[0].accessor.componentType;
  for (const { accessor, index } of users) {
    const compSize = COMPONENT_BYTES.get(accessor.componentType);
    if (
      accessor.type !== 'SCALAR'
      || ![5123, 5125].includes(accessor.componentType)
      || accessor.sparse
      || (accessor.byteOffset ?? 0) !== 0
      || !compSize
      || accessor.count * compSize !== length
      || !indexAccessors.has(index)
      || accessor.componentType !== firstType
    ) {
      return null;
    }
  }
  return COMPONENT_BYTES.get(firstType) ?? null;
}

function decodeMeshoptGlbForOracle(
  compressedBytes: Buffer,
  decoder: MeshoptDecoderLike,
  originalJson: GltfJson,
): { bytes: Buffer; viewSha256: string[] } {
  assertCondition(
    Boolean(decoder?.supported && typeof decoder.decodeGltfBuffer === 'function'),
    '缺少实际 meshopt decoder。',
  );
  const doc = parseGlbContainerBytes(compressedBytes);
  const json = structuredClone(doc.json);
  assertCondition(
    (json.buffers?.length ?? 0) === 2,
    'EXT_meshopt_compression 容器必须包含 1 个物理 BIN 和 1 个 fallback buffer。',
  );
  assertCondition(!Object.hasOwn(json.buffers![0], 'uri'), '物理 BIN 不能含 uri。');
  const actualLength = requireNonNegativeInt(json.buffers![0].byteLength, 'BIN buffer.byteLength');
  assertCondition(actualLength <= doc.binary.length && doc.binary.length - actualLength <= 3, 'BIN 长度无效。');
  const fallbackBuffer = json.buffers![1];
  const fallbackExt = isPlainObject(fallbackBuffer.extensions) ? fallbackBuffer.extensions : null;
  assertCondition(
    fallbackExt !== null
      && isDeepStrictEqual(fallbackExt[MESHOPT_EXTENSION], { fallback: true })
      && Object.keys(fallbackExt).length === 1,
    'fallback buffer 扩展格式无效。',
  );
  const fallbackLength = requireNonNegativeInt(fallbackBuffer.byteLength, 'fallback.byteLength', true);
  assertCondition(fallbackLength <= MAX_MESHOPT_DECODED_BYTES, 'fallback 超过 512 MiB 解码预算。');

  for (const key of ['extensionsUsed', 'extensionsRequired'] as const) {
    const list = json[key];
    assertCondition(
      Array.isArray(list)
        && list.includes(MESHOPT_EXTENSION)
        && !list.includes(FORBIDDEN_MESHOPT_EXTENSION),
      `必须仅声明 ${MESHOPT_EXTENSION}，严禁使用 ${FORBIDDEN_MESHOPT_EXTENSION}。`,
    );
  }

  const physicalBinary = doc.binary.subarray(0, actualLength);
  const decodedViews: Array<{ offset: number; bytes: Buffer }> = [];
  let packedBytes = 0;
  let compressedViews = 0;

  assertCondition(
    (json.bufferViews?.length ?? 0) === (originalJson.bufferViews?.length ?? 0),
    '逻辑 bufferView 数量不可改变。',
  );

  for (let index = 0; index < (json.bufferViews?.length ?? 0); index += 1) {
    const view = json.bufferViews![index];
    const length = requireNonNegativeInt(view.byteLength, 'bufferView.byteLength');
    assertCondition(length <= MAX_MESHOPT_DECODED_BYTES - packedBytes, '总解码体积超出 512 MiB 预算。');
    const extRaw = isPlainObject(view.extensions) ? view.extensions[MESHOPT_EXTENSION] : undefined;
    let decoded: Buffer;
    if (extRaw !== undefined) {
      assertCondition(isPlainObject(extRaw), 'meshopt bufferView 扩展必须是对象。');
      assertCondition(view.buffer === 1 && extRaw.buffer === 0, 'meshopt buffer 引用关系无效。');
      const viewOffset = requireNonNegativeInt(view.byteOffset ?? 0, 'fallback view.byteOffset');
      assertCondition(viewOffset + length <= fallbackLength, 'fallback view 越界。');
      const count = requireNonNegativeInt(extRaw.count, 'meshopt.count', true);
      const stride = requireNonNegativeInt(extRaw.byteStride, 'meshopt.byteStride', true);
      assertCondition(length === count * stride, 'meshopt view 字节长度与 count * byteStride 不一致。');
      if (view.byteStride !== undefined) {
        assertCondition(view.byteStride === stride, '原交错 byteStride 不可改变。');
      }
      assertCondition((extRaw.filter ?? 'NONE') === 'NONE', '无损模式禁止任何量化 filter。');
      assertCondition(
        extRaw.mode === 'ATTRIBUTES' || extRaw.mode === 'INDICES',
        '无损模式禁止使用 TRIANGLES 或未知 mode。',
      );
      const encOffset = requireNonNegativeInt(extRaw.byteOffset ?? 0, 'meshopt.byteOffset');
      const encLength = requireNonNegativeInt(extRaw.byteLength, 'meshopt.byteLength', true);
      assertCondition(encOffset + encLength <= physicalBinary.length, 'meshopt 压缩数据越界。');
      decoded = Buffer.alloc(length);
      decoder.decodeGltfBuffer(
        decoded,
        count,
        stride,
        physicalBinary.subarray(encOffset, encOffset + encLength),
        extRaw.mode,
        'NONE',
      );
      delete view.extensions![MESHOPT_EXTENSION];
      if (
        Object.keys(view.extensions!).length === 0
        && !Object.hasOwn(originalJson.bufferViews![index], 'extensions')
      ) {
        delete view.extensions;
      }
      compressedViews += 1;
    } else {
      assertCondition(view.buffer === 0, '未压缩 view 不可指向 fallback buffer。');
      const rawOffset = requireNonNegativeInt(view.byteOffset ?? 0, 'raw view.byteOffset');
      assertCondition(rawOffset + length <= physicalBinary.length, 'raw view 越界。');
      decoded = physicalBinary.subarray(rawOffset, rawOffset + length);
    }

    decodedViews.push({ offset: packedBytes, bytes: decoded });
    view.buffer = 0;
    view.byteOffset = packedBytes;
    packedBytes = align4(packedBytes + length);
  }

  assertCondition(compressedViews > 0, '候选未包含任何已压缩 bufferView。');

  for (const key of ['extensionsUsed', 'extensionsRequired'] as const) {
    json[key] = (json[key] ?? []).filter((name) => name !== MESHOPT_EXTENSION);
    if (json[key]!.length === 0 && !Object.hasOwn(originalJson, key)) {
      delete json[key];
    }
  }
  json.buffers!.pop();
  json.buffers![0].byteLength = packedBytes;

  const rebuiltBinary = Buffer.alloc(packedBytes);
  for (const item of decodedViews) {
    item.bytes.copy(rebuiltBinary, item.offset);
  }
  validateModelLosslessPolicy(json);
  return {
    bytes: encodeGlbContainerBytes(json, rebuiltBinary),
    viewSha256: decodedViews.map((item) => sha256Hex(item.bytes)),
  };
}

/**
 * 纯无损 EXT_meshopt_compression 压缩（零量化、零顶点重排、绝不产出 KHR_meshopt_compression），
 * 并经全部可用解码器还原后执行完整字节级 Oracle 验收。
 */
export function optimizeGlbMeshoptLossless(
  inputBytes: Buffer,
  handles: MeshoptCodecHandles,
): {
  improved: boolean;
  bytes: Buffer;
  reason: string;
  compressedViews: number;
} {
  const beforeDoc = readStrictSingleBufferGlb(inputBytes);
  validateModelLosslessPolicy(beforeDoc.json);
  const beforeSnapshot = buildLosslessOracleSnapshot(inputBytes);
  assertCondition(
    Boolean(handles.encoder?.supported && typeof handles.encoder.encodeGltfBuffer === 'function'),
    '缺少可用的 meshopt encoder。',
  );
  assertCondition(handles.decoders.length >= 1, '缺少可用的 meshopt decoder 校验器。');

  const json = structuredClone(beforeDoc.json);
  const segments: Array<{ offset: number; bytes: Buffer }> = [];
  let actualBytes = 0;
  let fallbackBytes = 0;
  let compressedViews = 0;

  for (let index = 0; index < (json.bufferViews?.length ?? 0); index += 1) {
    const view = json.bufferViews![index];
    assertCondition((view.buffer ?? 0) === 0, 'bufferView 必须属于 buffer 0。');
    const original = beforeDoc.binary.subarray(
      view.byteOffset ?? 0,
      (view.byteOffset ?? 0) + view.byteLength,
    );
    const isImageView = (json.images ?? []).some((image) => image.bufferView === index);

    let bestEncoded: Buffer | null = null;
    let bestLayout: { mode: 'ATTRIBUTES' | 'INDICES'; stride: number } | null = null;

    if (original.length > 0 && !isImageView) {
      const candidates: Array<{ mode: 'ATTRIBUTES' | 'INDICES'; stride: number }> = [];
      const indexStride = exactIndexStrideForMeshopt(json, index, original.length);
      const attrStride = attributeStrideForMeshopt(json, index, original.length);
      if (indexStride) candidates.push({ mode: 'INDICES', stride: indexStride });
      if (attrStride) candidates.push({ mode: 'ATTRIBUTES', stride: attrStride });

      for (const candidate of candidates) {
        const encoded = handles.encoder.encodeGltfBuffer(
          new Uint8Array(original),
          original.length / candidate.stride,
          candidate.stride,
          candidate.mode,
        );
        assertCondition(encoded instanceof Uint8Array && encoded.length > 0, 'meshopt encoder 返回空数据。');
        if (!bestEncoded || encoded.length < bestEncoded.length) {
          bestEncoded = Buffer.from(encoded);
          bestLayout = candidate;
        }
      }
    }

    let storedBytes: Buffer;
    if (bestEncoded && bestLayout && bestEncoded.length < original.length) {
      view.buffer = 1;
      view.byteOffset = fallbackBytes;
      fallbackBytes = align4(fallbackBytes + original.length);
      view.extensions = {
        ...(view.extensions ?? {}),
        [MESHOPT_EXTENSION]: {
          buffer: 0,
          byteOffset: actualBytes,
          byteLength: bestEncoded.length,
          byteStride: bestLayout.stride,
          count: original.length / bestLayout.stride,
          mode: bestLayout.mode,
          filter: 'NONE',
        },
      };
      storedBytes = bestEncoded;
      compressedViews += 1;
    } else {
      storedBytes = original;
      view.byteOffset = actualBytes;
    }

    segments.push({ offset: actualBytes, bytes: storedBytes });
    actualBytes = align4(actualBytes + storedBytes.length);
  }

  if (compressedViews === 0) {
    return { improved: false, bytes: inputBytes, reason: 'no-eligible-smaller-view', compressedViews: 0 };
  }

  json.buffers![0].byteLength = actualBytes;
  json.buffers!.push({
    byteLength: fallbackBytes,
    extensions: { [MESHOPT_EXTENSION]: { fallback: true } },
  });
  for (const key of ['extensionsUsed', 'extensionsRequired'] as const) {
    const existing = json[key] ?? [];
    json[key] = existing.includes(MESHOPT_EXTENSION) ? [...existing] : [...existing, MESHOPT_EXTENSION];
  }

  const binary = Buffer.alloc(actualBytes);
  for (const entry of segments) {
    entry.bytes.copy(binary, entry.offset);
  }
  const candidate = encodeGlbContainerBytes(json, binary);

  // 全量独立解码器字节级回验（工具链 decoder + 产品内置 0.20 decoder）
  let firstViewShas: string[] | null = null;
  for (const { decoder } of handles.decoders) {
    const decoded = decodeMeshoptGlbForOracle(candidate, decoder, beforeDoc.json);
    assertCondition(
      isDeepStrictEqual(buildLosslessOracleSnapshot(decoded.bytes), beforeSnapshot),
      'EXT_meshopt_compression 解码回验与原模型语义或字节不一致。',
    );
    if (firstViewShas) {
      assertCondition(
        isDeepStrictEqual(decoded.viewSha256, firstViewShas),
        '多解码器逐 view 还原字节不一致。',
      );
    } else {
      firstViewShas = decoded.viewSha256;
    }
  }

  const improved = candidate.length < inputBytes.length;
  return {
    improved,
    bytes: improved ? candidate : inputBytes,
    reason: improved ? 'byte-exact-ext-meshopt-lossless' : 'whole-glb-not-smaller',
    compressedViews: improved ? compressedViews : 0,
  };
}

/** 纯 Node 解析 PNG/JPEG/WebP/KTX2 二进制头提取宽高与 MIME，零第三方依赖。 */
export function inspectImageDimensions(
  bytes: Uint8Array,
  declaredMimeType = '',
): { width: number | null; height: number | null; detectedMimeType: string } {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (
    buffer.length >= 24
    && buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
    && buffer.toString('ascii', 12, 16) === 'IHDR'
  ) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), detectedMimeType: 'image/png' };
  }
  if (
    buffer.length >= 28
    && buffer[0] === 0xab
    && buffer[1] === 0x4b
    && buffer[2] === 0x54
    && buffer[3] === 0x58
    && buffer[4] === 0x20
    && buffer[5] === 0x32
    && buffer[6] === 0x30
    && buffer[7] === 0xbb
  ) {
    return { width: buffer.readUInt32LE(20), height: buffer.readUInt32LE(24), detectedMimeType: 'image/ktx2' };
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) break;
      while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
      if (offset >= buffer.length) break;
      const marker = buffer[offset];
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
      if (offset + 2 > buffer.length) break;
      const segmentLength = buffer.readUInt16BE(offset);
      if (segmentLength < 2 || offset + segmentLength > buffer.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segmentLength >= 7) {
        return {
          width: buffer.readUInt16BE(offset + 5),
          height: buffer.readUInt16BE(offset + 3),
          detectedMimeType: 'image/jpeg',
        };
      }
      offset += segmentLength;
    }
    return { width: null, height: null, detectedMimeType: 'image/jpeg' };
  }
  if (
    buffer.length >= 30
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunkType = buffer.toString('ascii', 12, 16);
    if (chunkType === 'VP8X') {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
        detectedMimeType: 'image/webp',
      };
    }
    if (chunkType === 'VP8L' && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
        detectedMimeType: 'image/webp',
      };
    }
    if (chunkType === 'VP8 ' && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
        detectedMimeType: 'image/webp',
      };
    }
    return { width: null, height: null, detectedMimeType: 'image/webp' };
  }
  return { width: null, height: null, detectedMimeType: declaredMimeType || 'application/octet-stream' };
}

function resolveTextureImageIndex(texture: GltfTexture | undefined): number | null {
  if (!texture || !isPlainObject(texture)) return null;
  if (typeof texture.source === 'number' && Number.isSafeInteger(texture.source)) return texture.source;
  if (isPlainObject(texture.extensions)) {
    for (const key of [KTX2_EXTENSION, 'EXT_texture_webp', 'EXT_texture_avif']) {
      const extObj = texture.extensions[key];
      if (isPlainObject(extObj) && typeof extObj.source === 'number' && Number.isSafeInteger(extObj.source)) {
        return extObj.source;
      }
    }
  }
  return null;
}

/** 扫描 glTF JSON 的材质纹理槽位，区分纯颜色槽（ETC1S）与法线/数据/混合槽（UASTC）。 */
export function classifyGlbTextureSlots(json: GltfJson): TextureSlotInfo[] {
  const images = Array.isArray(json.images) ? json.images : [];
  const textures = Array.isArray(json.textures) ? json.textures : [];
  const materials = Array.isArray(json.materials) ? json.materials : [];
  const slotsByImage = images.map(() => new Set<string>());

  const recordRef = (textureInfo: unknown, slotName: string) => {
    if (!isPlainObject(textureInfo) || typeof textureInfo.index !== 'number') return;
    const imageIndex = resolveTextureImageIndex(textures[textureInfo.index]);
    if (imageIndex === null || imageIndex < 0 || imageIndex >= slotsByImage.length) return;
    slotsByImage[imageIndex].add(slotName);
  };

  for (const material of materials) {
    if (!isPlainObject(material)) continue;
    recordRef(material.normalTexture, 'normalTexture');
    recordRef(material.occlusionTexture, 'occlusionTexture');
    recordRef(material.emissiveTexture, 'emissiveTexture');
    if (isPlainObject(material.pbrMetallicRoughness)) {
      recordRef(material.pbrMetallicRoughness.baseColorTexture, 'baseColorTexture');
      recordRef(material.pbrMetallicRoughness.metallicRoughnessTexture, 'metallicRoughnessTexture');
    }
    if (isPlainObject(material.extensions)) {
      const extensionSlots: Array<[string, string[]]> = [
        ['KHR_materials_pbrSpecularGlossiness', ['diffuseTexture', 'specularGlossinessTexture']],
        ['KHR_materials_clearcoat', ['clearcoatTexture', 'clearcoatRoughnessTexture', 'clearcoatNormalTexture']],
        ['KHR_materials_sheen', ['sheenColorTexture', 'sheenRoughnessTexture']],
        ['KHR_materials_specular', ['specularTexture', 'specularColorTexture']],
        ['KHR_materials_transmission', ['transmissionTexture']],
        ['KHR_materials_volume', ['thicknessTexture']],
        ['KHR_materials_iridescence', ['iridescenceTexture', 'iridescenceThicknessTexture']],
        ['KHR_materials_anisotropy', ['anisotropyTexture']],
      ];
      for (const [extName, slotNames] of extensionSlots) {
        const ext = material.extensions[extName];
        if (!isPlainObject(ext)) continue;
        for (const slotName of slotNames) recordRef(ext[slotName], slotName);
      }
    }
  }

  return slotsByImage.map((slotSet, imageIndex) => {
    const slots = [...slotSet].sort();
    const hasColorSlot = slots.some((slot) => COLOR_SLOT_NAMES.has(slot));
    const hasDataSlot = slots.some((slot) => DATA_SLOT_NAMES.has(slot));
    const isMixedSlot = hasColorSlot && hasDataSlot;
    const slotCategory: TextureSlotInfo['slotCategory'] = isMixedSlot
      ? 'mixed'
      : hasDataSlot
        ? 'data'
        : hasColorSlot
          ? 'color'
          : 'unreferenced';
    return { imageIndex, slots, hasColorSlot, hasDataSlot, isMixedSlot, slotCategory };
  });
}

function predictFitInsideDimensions(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): [number, number] {
  if (width <= maxWidth && height <= maxHeight) return [width, height];
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

function largestPowerOfTwoAtMost(value: number): number {
  return 1 << Math.floor(Math.log2(Math.max(4, value)));
}

function nearestPowerOfTwo(value: number, cap: number): number {
  const clamped = Math.min(cap, Math.max(4, value));
  const lower = largestPowerOfTwoAtMost(clamped);
  const upper = Math.min(cap, lower * 2);
  return clamped - lower < upper - clamped ? lower : upper;
}

export function computeTieredTextureDimensions(
  width: number | null,
  height: number | null,
  maxTextureSize: number,
): TieredDimensionPlan {
  if (
    width === null
    || height === null
    || !Number.isSafeInteger(width)
    || !Number.isSafeInteger(height)
    || width <= 0
    || height <= 0
  ) {
    return {
      targetSize: null,
      resizeLimit: null,
      needsResize: false,
      powerOfTwo: false,
      resizeReason: 'unknown-dimensions',
    };
  }
  assertCondition(
    Number.isSafeInteger(maxTextureSize)
      && maxTextureSize >= MIN_MAX_TEXTURE_SIZE
      && maxTextureSize <= MAX_MAX_TEXTURE_SIZE
      && maxTextureSize % 4 === 0,
    'maxTextureSize 无效。',
  );
  const [fitWidth, fitHeight] = predictFitInsideDimensions(width, height, maxTextureSize, maxTextureSize);
  if (fitWidth % 4 === 0 && fitHeight % 4 === 0) {
    const needsResize = fitWidth !== width || fitHeight !== height;
    return {
      targetSize: [fitWidth, fitHeight],
      resizeLimit: needsResize ? [fitWidth, fitHeight] : null,
      needsResize,
      powerOfTwo: false,
      resizeReason: needsResize ? 'exceeds-max-texture-size' : null,
    };
  }
  const maxPot = largestPowerOfTwoAtMost(maxTextureSize);
  const needsPreResize = width > maxPot || height > maxPot;
  const [preWidth, preHeight] = needsPreResize
    ? predictFitInsideDimensions(width, height, maxPot, maxPot)
    : [width, height];
  return {
    targetSize: [nearestPowerOfTwo(preWidth, maxPot), nearestPowerOfTwo(preHeight, maxPot)],
    resizeLimit: needsPreResize ? [maxPot, maxPot] : null,
    needsResize: needsPreResize,
    powerOfTwo: true,
    resizeReason: needsPreResize
      ? 'exceeds-max-texture-size-with-power-of-two'
      : 'align-power-of-two-for-multiple-of-four',
  };
}

function formatGlobPattern(codingNames: readonly string[]): string {
  return codingNames.length === 1 ? codingNames[0] : `{${codingNames.join(',')}}`;
}

/**
 * 为 DIST 静态 GLB 构建 KTX2 分槽转码计划（自动跳过含 RGBM/Lightmap 特征的内嵌图）。
 */
export function createDistKtx2Plan(
  inputBytes: Buffer,
  options: { textureTier: 'high' | 'medium' | 'low' },
): DistKtx2ExecutionPlan {
  const doc = parseGlbContainerBytes(inputBytes);
  const maxTextureSize = TEXTURE_TIER_MAX_SIZES[options.textureTier];
  const images = doc.json.images ?? [];
  const slotInfos = classifyGlbTextureSlots(doc.json);

  const names = images.map((img) => img.name ?? '');
  const folded = names.map((name) => name.toLowerCase());
  const needsAliases =
    new Set(folded).size !== names.length
    || names.some((name) => !name || /[*?[\]{}(),!|\\]/.test(name))
    || folded.some((name, idx) =>
      folded.some((other, otherIdx) => idx !== otherIdx && other.includes(name)),
    );

  const selected: DistKtx2TextureEntry[] = [];
  const skipped: DistKtx2TextureEntry[] = [];
  let skippedLightingCount = 0;

  for (let idx = 0; idx < images.length; idx += 1) {
    const image = images[idx];
    const name = image.name ?? '';
    const codingName = needsAliases ? `__ktx_texture_${idx}__` : name;
    const slotInfo = slotInfos[idx] ?? {
      imageIndex: idx,
      slots: [],
      hasColorSlot: false,
      hasDataSlot: false,
      isMixedSlot: false,
      slotCategory: 'unreferenced' as const,
    };
    // auto 分槽策略：纯颜色槽 ETC1S；法线/ORM/混合/未引用一律保守 UASTC
    const codec: 'uastc' | 'etc1s' = slotInfo.slotCategory === 'color' ? 'etc1s' : 'uastc';

    let imageBytes: Buffer = Buffer.alloc(0);
    let width: number | null = null;
    let height: number | null = null;
    let mimeType = image.mimeType ?? '';

    if (typeof image.bufferView === 'number') {
      const view = doc.json.bufferViews?.[image.bufferView];
      if (view && !view.extensions?.[MESHOPT_EXTENSION]) {
        const offset = view.byteOffset ?? 0;
        const length = view.byteLength ?? 0;
        if (offset >= 0 && length >= 0 && offset + length <= doc.binary.length) {
          imageBytes = doc.binary.subarray(offset, offset + length);
          const dim = inspectImageDimensions(imageBytes, mimeType);
          width = dim.width;
          height = dim.height;
          mimeType = mimeType || dim.detectedMimeType;
        }
      }
    }

    let skipReason: string | null = null;
    if (isProtectedLightingImageMetadata(name, image.uri, image.extras)) {
      skipReason = 'protected-lighting-texture';
      skippedLightingCount += 1;
    } else if (image.uri && !image.uri.startsWith('data:')) {
      skipReason = 'external-uri';
    } else if (!['image/png', 'image/jpeg'].includes(mimeType)) {
      skipReason = mimeType === 'image/ktx2' ? 'already-ktx2' : 'unsupported-image-format';
    } else if (width === null || height === null) {
      skipReason = 'unknown-dimensions';
    }

    const dimPlan =
      skipReason === null
        ? computeTieredTextureDimensions(width, height, maxTextureSize)
        : {
            targetSize: width !== null && height !== null ? ([width, height] as [number, number]) : null,
            resizeLimit: null,
            needsResize: false,
            powerOfTwo: false,
            resizeReason: null,
          };

    const entry: DistKtx2TextureEntry = {
      index: idx,
      name,
      codingName,
      mimeType,
      size: width !== null && height !== null ? [width, height] : null,
      targetSize: dimPlan.targetSize,
      resizeLimit: dimPlan.resizeLimit,
      needsResize: dimPlan.needsResize,
      powerOfTwo: dimPlan.powerOfTwo,
      codec,
      sha256: sha256Hex(imageBytes),
      skipReason,
    };

    if (skipReason) skipped.push(entry);
    else selected.push(entry);
  }

  const resizeGroups = new Map<string, { width: number; height: number; names: string[] }>();
  for (const entry of selected) {
    if (!entry.needsResize || !entry.resizeLimit) continue;
    const [reqW, reqH] = entry.resizeLimit;
    const key = `${reqW}x${reqH}`;
    const group = resizeGroups.get(key) ?? { width: reqW, height: reqH, names: [] };
    group.names.push(entry.codingName);
    resizeGroups.set(key, group);
  }

  const resizeSteps = [...resizeGroups.values()].map((group) => ({
    width: group.width,
    height: group.height,
    buildArgs: (input: string, output: string) => [
      'resize',
      input,
      output,
      '--width',
      String(group.width),
      '--height',
      String(group.height),
      '--pattern',
      formatGlobPattern(group.names),
    ],
  }));

  const encodeSteps: DistKtx2ExecutionPlan['encodeSteps'] = [];
  for (const codec of ['uastc', 'etc1s'] as const) {
    for (const powerOfTwo of [false, true]) {
      const entries = selected.filter((entry) => entry.codec === codec && entry.powerOfTwo === powerOfTwo);
      if (entries.length === 0) continue;
      const pattern = formatGlobPattern(entries.map((entry) => entry.codingName));
      encodeSteps.push({
        codec,
        powerOfTwo,
        buildArgs: (input: string, output: string) => {
          const base =
            codec === 'uastc'
              ? ['uastc', input, output, '--level', '2', '--zstd', '5', '--jobs', '2']
              : ['etc1s', input, output, '--quality', '128', '--compression', '1', '--jobs', '2'];
          if (powerOfTwo) base.push('--power-of-two');
          base.push('--pattern', pattern);
          return base;
        },
      });
    }
  }

  return {
    textureTier: options.textureTier,
    maxTextureSize,
    selected,
    skipped,
    skippedLightingCount,
    needsAliases,
    resizeSteps,
    encodeSteps,
  };
}

/**
 * 最终安全红线守门：校验优化产物满足全部 DIST 红线，任一违背即抛错触发自动回退原字节。
 */
export function assertDistOptimizedGlbSafety(
  beforeBytes: Buffer,
  afterBytes: Buffer,
  options: {
    protectedNodeNames: readonly string[];
    preserveMaterialsStrictly: boolean;
    expectedRuntimeCapabilities: unknown;
  },
): void {
  const before = parseGlbContainerBytes(beforeBytes);
  const after = parseGlbContainerBytes(afterBytes);

  // 红线：严禁产 KHR_meshopt_compression（@babylonjs/loaders@9.12.0 不支持）
  const afterExtensions = new Set([
    ...(after.json.extensionsUsed ?? []),
    ...(after.json.extensionsRequired ?? []),
  ]);
  assertCondition(
    !afterExtensions.has(FORBIDDEN_MESHOPT_EXTENSION),
    `forbidden-khr-meshopt-compression: 产物包含不支持的 ${FORBIDDEN_MESHOPT_EXTENSION}`,
  );
  for (const view of after.json.bufferViews ?? []) {
    assertCondition(
      !view.extensions || !Object.hasOwn(view.extensions, FORBIDDEN_MESHOPT_EXTENSION),
      `forbidden-khr-meshopt-compression: bufferView 包含 ${FORBIDDEN_MESHOPT_EXTENSION}`,
    );
  }

  // 红线 R3：严禁删面（三角面总数必须 100% 守恒）
  const beforeStats = collectPrimitiveStats(before.json);
  const afterStats = collectPrimitiveStats(after.json);
  assertCondition(
    afterStats.triangles === beforeStats.triangles,
    `triangle-count-changed: 优化前后三角面数不一致（${beforeStats.triangles} -> ${afterStats.triangles}）`,
  );

  // 红线 R6：全部节点数量与节点名称严格保留
  const beforeNodeNames = (before.json.nodes ?? []).map((node) => node.name ?? null);
  const afterNodeNames = (after.json.nodes ?? []).map((node) => node.name ?? null);
  assertCondition(
    isDeepStrictEqual(afterNodeNames, beforeNodeNames),
    'node-structure-changed: 优化前后节点列表或节点名称发生变化',
  );

  if (options.protectedNodeNames.length > 0) {
    const afterNameSet = new Set(afterNodeNames.filter((n): n is string => typeof n === 'string'));
    for (const protectedName of options.protectedNodeNames) {
      if (beforeNodeNames.includes(protectedName)) {
        assertCondition(
          afterNameSet.has(protectedName),
          `protected-node-missing: 受保护节点 ${protectedName} 丢失`,
        );
      }
    }
  }

  // 红线 R6：若声明了 runtimeCapabilities，必须深度完全保留
  if (options.expectedRuntimeCapabilities !== undefined) {
    const afterAssetExtras = isPlainObject(after.json.asset?.extras) ? after.json.asset.extras : null;
    const afterRootExtras = isPlainObject(after.json.extras) ? after.json.extras : null;
    const afterCapabilities = afterAssetExtras?.runtimeCapabilities ?? afterRootExtras?.runtimeCapabilities;
    assertCondition(
      isDeepStrictEqual(afterCapabilities, options.expectedRuntimeCapabilities),
      'runtime-capabilities-mutated: asset.extras.runtimeCapabilities 被改写或丢失',
    );
  }

  // 红线 R6：脚本/敏感模型严禁改动材质数量与材质名称
  if (options.preserveMaterialsStrictly) {
    const beforeMatNames = (before.json.materials ?? []).map((mat) => mat.name ?? null);
    const afterMatNames = (after.json.materials ?? []).map((mat) => mat.name ?? null);
    assertCondition(
      isDeepStrictEqual(afterMatNames, beforeMatNames),
      'sensitive-materials-mutated: 敏感模型的材质结构或名称被改动',
    );
  }
}
