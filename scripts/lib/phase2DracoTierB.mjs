import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { encodeModelGlb } from './phase2AssetSemantics.mjs';

export const DRACO_EXTENSION = 'KHR_draco_mesh_compression';

export const DEFAULT_DRACO_OPTIONS = Object.freeze({
  positionBits: 14,
  normalBits: 10,
  texcoordBits: 12,
  colorBits: 8,
  genericBits: 12,
  encodeSpeed: 5,
  decodeSpeed: 5,
  minGeometryRatio: 0.3,
  maxPositionError: null,
  maxRelativePositionError: 0.005,
  forceDraco: false,
});

/**
 * 大跨度场景（如数百米合并厂区/高平铺建筑）的 Draco 自适应精度保护参数：
 * - 当默认 14-bit 位置单步量化误差超过 2mm（跨度 > ~32.8m）时，自动升档至 16-bit 位置与 12-bit 法线，
 *   并收紧默认绝对位置误差门禁（<= 10mm），防止细栏杆被压扁退化或贴地标线塌陷。
 * - 当默认 12-bit UV 单步量化误差超过 0.002 纹理周期（UV 跨度 > ~8.2）时，自动升档至 14-bit；
 *   超高平铺（14-bit 单步仍 > 0.01，UV 跨度 > ~164）进一步升至 16-bit。
 * - 用户显式传入的量化位数与误差阈值始终拥有最高优先级。
 */
export const LARGE_SCENE_DRACO_GUARD = Object.freeze({
  maxDefaultPositionStep: 0.002,
  upgradedPositionBits: 16,
  upgradedNormalBits: 12,
  maxDefaultTexcoordStep: 0.002,
  upgradedTexcoordBits: 14,
  extremeTexcoordStepAt14Bits: 0.01,
  extremeTexcoordBits: 16,
  largeSpanRelativeErrorFactor: 0.00002,
  minLargeSpanErrorCap: 0.002,
  maxLargeSpanErrorCap: 0.01,
});

const COMPONENT_INFO = new Map([
  [5120, { bytes: 1, ArrayType: Int8Array, addMethod: 'AddInt8Attribute', decodeType: 'DT_INT8' }],
  [5121, { bytes: 1, ArrayType: Uint8Array, addMethod: 'AddUInt8Attribute', decodeType: 'DT_UINT8' }],
  [5122, { bytes: 2, ArrayType: Int16Array, addMethod: 'AddInt16Attribute', decodeType: 'DT_INT16' }],
  [5123, { bytes: 2, ArrayType: Uint16Array, addMethod: 'AddUInt16Attribute', decodeType: 'DT_UINT16' }],
  [5125, { bytes: 4, ArrayType: Uint32Array, addMethod: 'AddUInt32Attribute', decodeType: 'DT_UINT32' }],
  [5126, { bytes: 4, ArrayType: Float32Array, addMethod: 'AddFloatAttribute', decodeType: 'DT_FLOAT32' }],
]);

const VECTOR_COMPONENTS = new Map([
  ['SCALAR', 1],
  ['VEC2', 2],
  ['VEC3', 3],
  ['VEC4', 4],
]);

const MAX_DECODE_ARRAY_BYTES = 256 * 1024 * 1024;
const align4 = (value) => Math.ceil(value / 4) * 4;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const DEFAULT_ENCODER_JS = path.join(REPO_ROOT, 'node_modules', '@babylonjs', 'core', 'assets', 'Draco', 'draco_encoder_wasm_wrapper.js');
const DEFAULT_ENCODER_WASM = path.join(REPO_ROOT, 'node_modules', '@babylonjs', 'core', 'assets', 'Draco', 'draco_encoder.wasm');
const DEFAULT_DECODER_JS = path.join(REPO_ROOT, 'public', 'babylon-decoders', 'draco', 'draco_wasm_wrapper_gltf.js');
const DEFAULT_DECODER_WASM = path.join(REPO_ROOT, 'public', 'babylon-decoders', 'draco', 'draco_decoder_gltf.wasm');

let cachedCodecsPromise = null;

function instantiateEmscriptenFactory(jsSource, filename, globalName) {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    WebAssembly,
    Uint8Array,
    Int8Array,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    Math,
    Date,
    Object,
    Array,
    Error,
    TypeError,
    RangeError,
    Promise,
    TextDecoder,
    TextEncoder,
    performance,
    Buffer,
    process: { versions: {}, env: {} },
    module: { exports: {} },
    exports: {},
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  new vm.Script(jsSource, { filename }).runInContext(context, { timeout: 15_000 });
  const factory = sandbox[globalName]
    ?? (typeof sandbox.module.exports === 'function' ? sandbox.module.exports : sandbox.exports?.[globalName]);
  assert.equal(typeof factory, 'function', `无法从 ${filename} 加载 ${globalName} 工厂函数。`);
  return factory;
}

/** 加载本仓内置 Draco WASM 编码器与产品 Draco WASM 解码器（零外部联网/新增依赖）。 */
export async function loadBuiltinDracoCodecs(paths = {}) {
  const isDefault = !paths.encoderJs && !paths.encoderWasm && !paths.decoderJs && !paths.decoderWasm;
  if (isDefault && cachedCodecsPromise) return cachedCodecsPromise;
  const load = async () => {
    const encoderJsPath = path.resolve(paths.encoderJs ?? DEFAULT_ENCODER_JS);
    const encoderWasmPath = path.resolve(paths.encoderWasm ?? DEFAULT_ENCODER_WASM);
    const decoderJsPath = path.resolve(paths.decoderJs ?? DEFAULT_DECODER_JS);
    const decoderWasmPath = path.resolve(paths.decoderWasm ?? DEFAULT_DECODER_WASM);
    const [encoderJs, encoderWasm, decoderJs, decoderWasm] = await Promise.all([
      readFile(encoderJsPath, 'utf8'),
      readFile(encoderWasmPath),
      readFile(decoderJsPath, 'utf8'),
      readFile(decoderWasmPath),
    ]);
    const DracoEncoderModule = instantiateEmscriptenFactory(encoderJs, encoderJsPath, 'DracoEncoderModule');
    const DracoDecoderModule = instantiateEmscriptenFactory(decoderJs, decoderJsPath, 'DracoDecoderModule');
    const [encoderModule, decoderModule] = await Promise.all([
      DracoEncoderModule({ wasmBinary: new Uint8Array(encoderWasm) }),
      DracoDecoderModule({ wasmBinary: new Uint8Array(decoderWasm) }),
    ]);
    return {
      encoderModule,
      decoderModule,
      files: {
        encoderJs: { path: encoderJsPath, sha256: sha256(Buffer.from(encoderJs)) },
        encoderWasm: { path: encoderWasmPath, sha256: sha256(encoderWasm) },
        decoderJs: { path: decoderJsPath, sha256: sha256(Buffer.from(decoderJs)) },
        decoderWasm: { path: decoderWasmPath, sha256: sha256(decoderWasm) },
      },
    };
  };
  if (isDefault) {
    cachedCodecsPromise = load().catch((error) => {
      cachedCodecsPromise = null;
      throw error;
    });
    return cachedCodecsPromise;
  }
  return load();
}

export function normalizeDracoOptions(raw = {}) {
  const intInRange = (value, fallback, min, max, label) => {
    const chosen = value ?? fallback;
    assert.ok(Number.isSafeInteger(chosen) && chosen >= min && chosen <= max, `${label} 必须为 ${min}..${max} 的整数。`);
    return chosen;
  };
  const minGeometryRatio = raw.minGeometryRatio ?? DEFAULT_DRACO_OPTIONS.minGeometryRatio;
  assert.ok(
    typeof minGeometryRatio === 'number' && Number.isFinite(minGeometryRatio) && minGeometryRatio >= 0 && minGeometryRatio <= 1,
    '--min-geometry-ratio 必须在 0 到 1 之间。',
  );
  const maxPositionError = raw.maxPositionError ?? DEFAULT_DRACO_OPTIONS.maxPositionError;
  if (maxPositionError !== null) {
    assert.ok(
      typeof maxPositionError === 'number' && Number.isFinite(maxPositionError) && maxPositionError > 0,
      '--max-position-error 必须为正数。',
    );
  }
  const maxRelativePositionError = raw.maxRelativePositionError ?? DEFAULT_DRACO_OPTIONS.maxRelativePositionError;
  assert.ok(
    typeof maxRelativePositionError === 'number' && Number.isFinite(maxRelativePositionError) && maxRelativePositionError > 0,
    'maxRelativePositionError 必须为正数。',
  );
  const hasExplicit = (explicitFlag, value) => (
    typeof explicitFlag === 'boolean'
      ? explicitFlag
      : value !== undefined && value !== null
  );
  return {
    positionBits: intInRange(raw.positionBits, DEFAULT_DRACO_OPTIONS.positionBits, 4, 30, '--draco-position-bits'),
    normalBits: intInRange(raw.normalBits, DEFAULT_DRACO_OPTIONS.normalBits, 4, 30, '--draco-normal-bits'),
    texcoordBits: intInRange(raw.texcoordBits, DEFAULT_DRACO_OPTIONS.texcoordBits, 4, 30, '--draco-texcoord-bits'),
    colorBits: intInRange(raw.colorBits, DEFAULT_DRACO_OPTIONS.colorBits, 4, 30, '--draco-color-bits'),
    genericBits: intInRange(raw.genericBits, DEFAULT_DRACO_OPTIONS.genericBits, 4, 30, '--draco-generic-bits'),
    encodeSpeed: intInRange(raw.encodeSpeed, DEFAULT_DRACO_OPTIONS.encodeSpeed, 0, 10, '--draco-encode-speed'),
    decodeSpeed: intInRange(raw.decodeSpeed, DEFAULT_DRACO_OPTIONS.decodeSpeed, 0, 10, '--draco-decode-speed'),
    minGeometryRatio,
    maxPositionError,
    maxRelativePositionError,
    forceDraco: Boolean(raw.forceDraco),
    positionBitsExplicit: hasExplicit(raw.positionBitsExplicit, raw.positionBits),
    normalBitsExplicit: hasExplicit(raw.normalBitsExplicit, raw.normalBits),
    texcoordBitsExplicit: hasExplicit(raw.texcoordBitsExplicit, raw.texcoordBits),
  };
}

/** 按图元包围盒跨度与 UV 平铺跨度计算实际 Draco 量化位数与误差门禁，显式参数始终优先。 */
export function resolvePrimitiveQuantizationPolicy(options, { maxAxisExtent = 0, maxUvExtent = 0 } = {}) {
  const normalized = normalizeDracoOptions(options);
  const basePosStep = maxAxisExtent > 0
    ? maxAxisExtent / Math.max(1, (1 << normalized.positionBits) - 1)
    : 0;
  const default14Step = maxAxisExtent > 0
    ? maxAxisExtent / ((1 << DEFAULT_DRACO_OPTIONS.positionBits) - 1)
    : 0;
  const positionUpgraded = !normalized.positionBitsExplicit
    && basePosStep > LARGE_SCENE_DRACO_GUARD.maxDefaultPositionStep;
  const positionBits = positionUpgraded
    ? Math.max(normalized.positionBits, LARGE_SCENE_DRACO_GUARD.upgradedPositionBits)
    : normalized.positionBits;
  const normalUpgraded = positionUpgraded && !normalized.normalBitsExplicit;
  const normalBits = normalUpgraded
    ? Math.max(normalized.normalBits, LARGE_SCENE_DRACO_GUARD.upgradedNormalBits)
    : normalized.normalBits;

  const baseUvStep = maxUvExtent > 0
    ? maxUvExtent / Math.max(1, (1 << normalized.texcoordBits) - 1)
    : 0;
  let texcoordBits = normalized.texcoordBits;
  let texcoordUpgraded = false;
  if (!normalized.texcoordBitsExplicit && baseUvStep > LARGE_SCENE_DRACO_GUARD.maxDefaultTexcoordStep) {
    texcoordBits = Math.max(texcoordBits, LARGE_SCENE_DRACO_GUARD.upgradedTexcoordBits);
    texcoordUpgraded = texcoordBits > normalized.texcoordBits;
    const stepAtUpgraded = maxUvExtent / Math.max(1, (1 << texcoordBits) - 1);
    if (stepAtUpgraded > LARGE_SCENE_DRACO_GUARD.extremeTexcoordStepAt14Bits) {
      texcoordBits = Math.max(texcoordBits, LARGE_SCENE_DRACO_GUARD.extremeTexcoordBits);
      texcoordUpgraded = texcoordBits > normalized.texcoordBits;
    }
  }

  let effectiveMaxPositionError = normalized.maxPositionError;
  let largeSpanErrorTightened = false;
  if (
    effectiveMaxPositionError === null
    && !normalized.positionBitsExplicit
    && default14Step > LARGE_SCENE_DRACO_GUARD.maxDefaultPositionStep
  ) {
    effectiveMaxPositionError = Math.max(
      LARGE_SCENE_DRACO_GUARD.minLargeSpanErrorCap,
      Math.min(
        LARGE_SCENE_DRACO_GUARD.maxLargeSpanErrorCap,
        maxAxisExtent * LARGE_SCENE_DRACO_GUARD.largeSpanRelativeErrorFactor,
      ),
    );
    largeSpanErrorTightened = true;
  }

  return {
    positionBits,
    normalBits,
    texcoordBits,
    colorBits: normalized.colorBits,
    genericBits: normalized.genericBits,
    positionUpgraded,
    normalUpgraded,
    texcoordUpgraded,
    adaptiveUpgraded: positionUpgraded || normalUpgraded || texcoordUpgraded,
    effectiveMaxPositionError,
    largeSpanErrorTightened,
    maxAxisExtent,
    maxUvExtent,
  };
}

function parseSingleBufferGlb(input) {
  const bytes = Buffer.from(input);
  assert.ok(bytes.length >= 20 && bytes.readUInt32LE(0) === 0x46546c67, '输入不是有效 GLB。');
  assert.equal(bytes.readUInt32LE(4), 2, '只支持 glTF 2.0 GLB。');
  assert.equal(bytes.readUInt32LE(8), bytes.length, 'GLB 长度头与实际字节不符。');
  const jsonLength = bytes.readUInt32LE(12);
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a, 'GLB 首块必须为 JSON。');
  assert.ok(jsonLength % 4 === 0 && 20 + jsonLength <= bytes.length, 'GLB JSON 块无效。');
  const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + jsonLength)));
  assert.equal(json.asset?.version, '2.0', '只支持 glTF 2.0。');
  let binary = Buffer.alloc(0);
  if (20 + jsonLength < bytes.length) {
    assert.ok(20 + jsonLength + 8 <= bytes.length, 'GLB BIN 块头截断。');
    const binLength = bytes.readUInt32LE(20 + jsonLength);
    assert.equal(bytes.readUInt32LE(24 + jsonLength), 0x004e4942, 'GLB 第二块必须为 BIN。');
    assert.equal(28 + jsonLength + binLength, bytes.length, '存在未知额外 GLB 块或长度不匹配。');
    binary = bytes.subarray(28 + jsonLength, 28 + jsonLength + binLength);
  }
  for (const buffer of json.buffers ?? []) {
    assert.ok(!Object.hasOwn(buffer, 'uri'), 'Draco 档位 B 仅处理单文件内嵌 GLB，不支持外部 buffer URI。');
  }
  for (const image of json.images ?? []) {
    assert.ok(!Object.hasOwn(image, 'uri') || String(image.uri).startsWith('data:'), '不支持外部图片 URI。');
  }
  return { bytes, json, binary };
}

/** 检测输入是否包含 EXT_meshopt_compression 或非空 bufferView.extensions/多 buffer，防止重写 BIN 时损坏已有压缩流。 */
function detectUnsupportedContainerExtensions(json) {
  const reasons = [];
  if ((json.buffers?.length ?? 0) > 1) {
    reasons.push(`multi-buffer-container(${json.buffers.length})`);
  }
  const declared = new Set([...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])]);
  if (declared.has('EXT_meshopt_compression')) {
    reasons.push('EXT_meshopt_compression');
  }
  for (let i = 0; i < (json.bufferViews ?? []).length; i += 1) {
    const ext = json.bufferViews[i]?.extensions;
    if (ext && typeof ext === 'object' && Object.keys(ext).length > 0) {
      reasons.push(`bufferView[${i}].extensions(${Object.keys(ext).join(',')})`);
    }
  }
  return reasons;
}

function readAccessorTypedArray(json, binary, accessorIndex) {
  const accessor = json.accessors?.[accessorIndex];
  assert.ok(accessor, `缺少 accessor ${accessorIndex}。`);
  assert.ok(!accessor.sparse, `accessor ${accessorIndex} 为稀疏存储，暂不直接 Draco 编码。`);
  assert.ok(Number.isSafeInteger(accessor.bufferView), `accessor ${accessorIndex} 缺少 bufferView。`);
  const view = json.bufferViews?.[accessor.bufferView];
  assert.ok(view, `缺少 bufferView ${accessor.bufferView}。`);
  assert.equal(view.buffer ?? 0, 0, '仅支持内嵌 buffer 0。');
  const compInfo = COMPONENT_INFO.get(accessor.componentType);
  const numComponents = VECTOR_COMPONENTS.get(accessor.type);
  assert.ok(compInfo && numComponents, `不支持的 accessor 类型：${accessor.type}/${accessor.componentType}`);
  const count = accessor.count;
  assert.ok(Number.isSafeInteger(count) && count > 0, `accessor ${accessorIndex} count 无效。`);
  const elementBytes = compInfo.bytes * numComponents;
  const totalBytes = count * elementBytes;
  assert.ok(totalBytes <= MAX_DECODE_ARRAY_BYTES, 'accessor 体积超过安全上限。');

  const viewOffset = view.byteOffset ?? 0;
  const viewLength = view.byteLength;
  assert.ok(viewOffset >= 0 && viewOffset + viewLength <= binary.length, `bufferView ${accessor.bufferView} 越界。`);
  const accOffset = accessor.byteOffset ?? 0;
  const stride = view.byteStride ?? elementBytes;
  assert.ok(stride >= elementBytes && accOffset + (count - 1) * stride + elementBytes <= viewLength, `accessor ${accessorIndex} 数据越界。`);

  const packed = Buffer.alloc(totalBytes);
  if (stride === elementBytes) {
    binary.copy(packed, 0, viewOffset + accOffset, viewOffset + accOffset + totalBytes);
  } else {
    for (let i = 0; i < count; i += 1) {
      const src = viewOffset + accOffset + i * stride;
      binary.copy(packed, i * elementBytes, src, src + elementBytes);
    }
  }
  const typed = new compInfo.ArrayType(packed.buffer, packed.byteOffset, count * numComponents);
  return { accessor, view, compInfo, numComponents, count, elementBytes, typed };
}

function dracoAttributeType(encoderModule, semantic) {
  if (semantic === 'POSITION') return encoderModule.POSITION;
  if (semantic === 'NORMAL') return encoderModule.NORMAL;
  if (semantic.startsWith('TEXCOORD_')) return encoderModule.TEX_COORD;
  if (semantic.startsWith('COLOR_')) return encoderModule.COLOR;
  return encoderModule.GENERIC;
}

function computeBoundingBox(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  const dx = max[0] - min[0];
  const dy = max[1] - min[1];
  const dz = max[2] - min[2];
  return { min, max, diagonal: Math.hypot(dx, dy, dz), maxAxisExtent: Math.max(dx, dy, dz) };
}

/** 计算图元全部 TEXCOORD_* 通道的最大 UV 轴跨度（用于高平铺大场景自动升级 UV 量化位数）。 */
function computeMaxTexcoordExtent(attributeInfos) {
  let maxUvExtent = 0;
  for (const [semantic, info] of Object.entries(attributeInfos)) {
    if (!semantic.startsWith('TEXCOORD_') || info.numComponents < 2) continue;
    const data = info.typed;
    const stride = info.numComponents;
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (let i = 0; i < data.length; i += stride) {
      const u = data[i];
      const v = data[i + 1];
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
    if (Number.isFinite(uMin) && Number.isFinite(uMax)) {
      maxUvExtent = Math.max(maxUvExtent, uMax - uMin);
    }
    if (Number.isFinite(vMin) && Number.isFinite(vMax)) {
      maxUvExtent = Math.max(maxUvExtent, vMax - vMin);
    }
  }
  return maxUvExtent;
}

/** 统计原网格中的零面积退化三角形数量（Edgebreaker 编码会自动裁剪零面积退化面，但绝不可丢失有效非退化面）。 */
function countDegenerateTriangles(positions, indices) {
  const totalFaces = Math.floor(indices.length / 3);
  let degenerateFaces = 0;
  const nonDegenerateVertexIndices = new Set();
  for (let f = 0; f < totalFaces; f += 1) {
    const a = indices[f * 3];
    const b = indices[f * 3 + 1];
    const c = indices[f * 3 + 2];
    if (a === b || b === c || a === c) {
      degenerateFaces += 1;
      continue;
    }
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const ux = positions[b * 3] - ax, uy = positions[b * 3 + 1] - ay, uz = positions[b * 3 + 2] - az;
    const vx = positions[c * 3] - ax, vy = positions[c * 3 + 1] - ay, vz = positions[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz <= 1e-18) {
      degenerateFaces += 1;
    } else {
      nonDegenerateVertexIndices.add(a);
      nonDegenerateVertexIndices.add(b);
      nonDegenerateVertexIndices.add(c);
    }
  }
  return {
    totalFaces,
    degenerateFaces,
    nonDegenerateFaces: totalFaces - degenerateFaces,
    nonDegenerateVertexIndices,
  };
}

/** 基于三维网格空间哈希的双向点集最近邻误差评估（兼容 Draco Edgebreaker 顶点重排与合法零面积退化面裁剪）。 */
function measurePointSetAccuracy(
  originalPositions,
  referencedVertexIndices,
  decodedPositions,
  diagonal,
  nonDegenerateVertexIndices = referencedVertexIndices,
) {
  const originalPoints = [];
  for (const vertexIndex of referencedVertexIndices) {
    const base = vertexIndex * 3;
    originalPoints.push(originalPositions[base], originalPositions[base + 1], originalPositions[base + 2]);
  }
  const activeOriginalPoints = nonDegenerateVertexIndices.size > 0 && nonDegenerateVertexIndices !== referencedVertexIndices
    ? []
    : originalPoints;
  if (activeOriginalPoints !== originalPoints) {
    for (const vertexIndex of nonDegenerateVertexIndices) {
      const base = vertexIndex * 3;
      activeOriginalPoints.push(originalPositions[base], originalPositions[base + 1], originalPositions[base + 2]);
    }
  }
  const origCount = originalPoints.length / 3;
  const decCount = decodedPositions.length / 3;
  assert.ok(origCount > 0 && decCount > 0, '待校验顶点数不能为 0。');

  const buildSpatialGrid = (coords, cellSize) => {
    const grid = new Map();
    const inv = 1 / cellSize;
    for (let i = 0; i < coords.length; i += 3) {
      const cx = Math.floor(coords[i] * inv);
      const cy = Math.floor(coords[i + 1] * inv);
      const cz = Math.floor(coords[i + 2] * inv);
      const key = `${cx},${cy},${cz}`;
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(i);
    }
    return { grid, inv };
  };

  const nearestDistSq = (px, py, pz, coords, indexStruct) => {
    const cx = Math.floor(px * indexStruct.inv);
    const cy = Math.floor(py * indexStruct.inv);
    const cz = Math.floor(pz * indexStruct.inv);
    let best = Infinity;
    // 必须完整检查 3x3x3（27 个邻格），避免点落在格子边界时误命中同格内较远顶点而漏掉邻格中的真正对应顶点
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = indexStruct.grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const idx of bucket) {
            const ex = px - coords[idx];
            const ey = py - coords[idx + 1];
            const ez = pz - coords[idx + 2];
            const d2 = ex * ex + ey * ey + ez * ez;
            if (d2 < best) best = d2;
          }
        }
      }
    }
    if (best < Infinity) return best;
    // 极端大误差（超出 1 个网格步长）时线性扫描兜底，确保绝不漏报异常误差
    for (let i = 0; i < coords.length; i += 3) {
      const ex = px - coords[i];
      const ey = py - coords[i + 1];
      const ez = pz - coords[i + 2];
      const d2 = ex * ex + ey * ey + ez * ez;
      if (d2 < best) best = d2;
    }
    return best;
  };

  const cellSize = Math.max(Math.min(diagonal * 0.02, 2.0), diagonal * 0.004, 1e-3);
  const origGrid = buildSpatialGrid(originalPoints, cellSize);
  const decGrid = buildSpatialGrid(decodedPositions, cellSize);

  let maxErrSq = 0;
  let sumErrSq = 0;
  let sampleCount = 0;

  for (let i = 0; i < decodedPositions.length; i += 3) {
    const d2 = nearestDistSq(decodedPositions[i], decodedPositions[i + 1], decodedPositions[i + 2], originalPoints, origGrid);
    if (d2 > maxErrSq) maxErrSq = d2;
    sumErrSq += d2;
    sampleCount += 1;
  }
  for (let i = 0; i < activeOriginalPoints.length; i += 3) {
    const d2 = nearestDistSq(
      activeOriginalPoints[i],
      activeOriginalPoints[i + 1],
      activeOriginalPoints[i + 2],
      decodedPositions,
      decGrid,
    );
    if (d2 > maxErrSq) maxErrSq = d2;
    sumErrSq += d2;
    sampleCount += 1;
  }

  const maxPositionError = Math.sqrt(maxErrSq);
  const rmsePositionError = Math.sqrt(sumErrSq / Math.max(1, sampleCount));
  const relativeMaxPositionError = diagonal > 0 ? maxPositionError / diagonal : maxPositionError;
  return { maxPositionError, rmsePositionError, relativeMaxPositionError };
}

function decodeDracoPayload(decoderModule, encodedBytes, expectedAttributes) {
  const decoder = new decoderModule.Decoder();
  const buffer = new decoderModule.DecoderBuffer();
  const mesh = new decoderModule.Mesh();
  try {
    const int8View = new Int8Array(encodedBytes.buffer, encodedBytes.byteOffset, encodedBytes.byteLength);
    buffer.Init(int8View, encodedBytes.byteLength);
    const geometryType = decoder.GetEncodedGeometryType(buffer);
    assert.equal(geometryType, decoderModule.TRIANGULAR_MESH, 'Draco 解码回验：编码几何类型必须为 TRIANGULAR_MESH。');
    const status = decoder.DecodeBufferToMesh(buffer, mesh);
    assert.ok(status.ok(), `Draco 解码回验失败：${status.error_msg?.() ?? 'unknown error'}`);
    const numPoints = mesh.num_points();
    const numFaces = mesh.num_faces();
    assert.ok(numPoints > 0 && numFaces > 0, 'Draco 解码回验：顶点数或面数为 0。');

    const numIndices = numFaces * 3;
    const indexBytes = numIndices * 4;
    const indexPtr = decoderModule._malloc(indexBytes);
    let decodedIndices;
    try {
      const ok = decoder.GetTrianglesUInt32Array(mesh, indexBytes, indexPtr);
      assert.ok(ok, 'Draco 解码回验：读取三角形索引失败。');
      decodedIndices = new Uint32Array(decoderModule.HEAPU32.buffer, indexPtr, numIndices).slice();
    } finally {
      decoderModule._free(indexPtr);
    }

    let decodedPositions = null;
    for (const [semantic, meta] of Object.entries(expectedAttributes)) {
      const attr = decoder.GetAttributeByUniqueId(mesh, meta.uniqueId);
      assert.ok(attr, `Draco 解码回验：缺少属性 ${semantic}（uniqueId=${meta.uniqueId}）。`);
      assert.equal(attr.num_components(), meta.numComponents, `Draco 解码回验：属性 ${semantic} 分量数不匹配。`);
      if (semantic === 'POSITION') {
        const posBytes = numPoints * 3 * 4;
        const posPtr = decoderModule._malloc(posBytes);
        try {
          const ok = decoder.GetAttributeDataArrayForAllPoints(mesh, attr, decoderModule.DT_FLOAT32, posBytes, posPtr);
          assert.ok(ok, 'Draco 解码回验：读取 POSITION 失败。');
          decodedPositions = new Float32Array(decoderModule.HEAPF32.buffer, posPtr, numPoints * 3).slice();
        } finally {
          decoderModule._free(posPtr);
        }
      }
    }
    assert.ok(decodedPositions, 'Draco 解码回验：未读到 POSITION 属性。');
    return { numPoints, numFaces, decodedIndices, decodedPositions };
  } finally {
    decoderModule.destroy(mesh);
    decoderModule.destroy(buffer);
    decoderModule.destroy(decoder);
  }
}

function classifyPrimitiveEligibility(json, primitive) {
  if (primitive.extensions?.KHR_draco_mesh_compression) return { eligible: false, reason: 'already-draco-compressed' };
  const mode = primitive.mode ?? 4;
  if (mode !== 4) return { eligible: false, reason: `non-triangle-mode-${mode}` };
  if (Array.isArray(primitive.targets) && primitive.targets.length > 0) return { eligible: false, reason: 'has-morph-targets' };
  const attrs = primitive.attributes;
  if (!attrs || !Number.isSafeInteger(attrs.POSITION)) return { eligible: false, reason: 'missing-position' };

  const allAccessorIndices = [...Object.values(attrs)];
  if (Number.isSafeInteger(primitive.indices)) allAccessorIndices.push(primitive.indices);
  for (const accessorIndex of allAccessorIndices) {
    const accessor = json.accessors?.[accessorIndex];
    if (!accessor) return { eligible: false, reason: `missing-accessor-${accessorIndex}` };
    if (accessor.sparse) return { eligible: false, reason: 'has-sparse-accessor' };
    if (!Number.isSafeInteger(accessor.bufferView)) return { eligible: false, reason: 'accessor-without-bufferView' };
    const view = json.bufferViews?.[accessor.bufferView];
    if (!view) return { eligible: false, reason: `missing-bufferView-${accessor.bufferView}` };
    if (view.extensions?.EXT_meshopt_compression) return { eligible: false, reason: 'already-meshopt-compressed' };
    if (!COMPONENT_INFO.has(accessor.componentType) || !VECTOR_COMPONENTS.has(accessor.type)) {
      return { eligible: false, reason: `unsupported-accessor-format-${accessor.type}-${accessor.componentType}` };
    }
    if (!Number.isSafeInteger(accessor.count) || accessor.count <= 0) {
      return { eligible: false, reason: 'empty-accessor' };
    }
  }
  const positionAccessor = json.accessors[attrs.POSITION];
  if (positionAccessor.componentType !== 5126 || positionAccessor.type !== 'VEC3') {
    return { eligible: false, reason: 'non-float-vec3-position' };
  }
  if (!Number.isSafeInteger(primitive.indices) && positionAccessor.count % 3 !== 0) {
    return { eligible: false, reason: 'unindexed-vertex-count-not-multiple-of-3' };
  }
  if (Number.isSafeInteger(primitive.indices)) {
    const idxAccessor = json.accessors[primitive.indices];
    if (idxAccessor.type !== 'SCALAR' || idxAccessor.count % 3 !== 0 || idxAccessor.count < 3) {
      return { eligible: false, reason: 'invalid-triangle-indices' };
    }
  }
  return { eligible: true, reason: null };
}

function encodePrimitiveWithDraco(encoderModule, json, binary, primitive, options) {
  const positionInfo = readAccessorTypedArray(json, binary, primitive.attributes.POSITION);
  const vertexCount = positionInfo.count;
  let indices;
  let rawBytes = 0;

  if (Number.isSafeInteger(primitive.indices)) {
    const indexInfo = readAccessorTypedArray(json, binary, primitive.indices);
    indices = indexInfo.typed instanceof Uint32Array ? indexInfo.typed : Uint32Array.from(indexInfo.typed);
    rawBytes += indexInfo.count * indexInfo.elementBytes;
  } else {
    indices = new Uint32Array(vertexCount);
    for (let i = 0; i < vertexCount; i += 1) indices[i] = i;
  }
  const faceCount = indices.length / 3;
  assert.ok(Number.isInteger(faceCount) && faceCount > 0, '三角面数量无效。');

  const referencedVertexIndices = new Set();
  for (let i = 0; i < indices.length; i += 1) {
    assert.ok(indices[i] < vertexCount, `索引越界：${indices[i]} >= ${vertexCount}。`);
    referencedVertexIndices.add(indices[i]);
  }

  const encoder = new encoderModule.Encoder();
  const builder = new encoderModule.MeshBuilder();
  const mesh = new encoderModule.Mesh();
  const outBuffer = new encoderModule.DracoInt8Array();
  try {
    const addedFaces = builder.AddFacesToMesh(mesh, faceCount, indices);
    assert.ok(addedFaces, 'Draco MeshBuilder.AddFacesToMesh 失败。');

    const dracoAttributes = {};
    const attributeMeta = {};
    const loadedAttributes = {};
    // 固定语义排序，确保编码结果确定性
    const semantics = Object.keys(primitive.attributes).sort((a, b) => (a === 'POSITION' ? -1 : b === 'POSITION' ? 1 : a.localeCompare(b)));
    for (const semantic of semantics) {
      const accessorIndex = primitive.attributes[semantic];
      const info = semantic === 'POSITION' ? positionInfo : readAccessorTypedArray(json, binary, accessorIndex);
      assert.equal(info.count, vertexCount, `属性 ${semantic} 顶点数与 POSITION 不一致。`);
      loadedAttributes[semantic] = info;
      rawBytes += info.count * info.elementBytes;
      const dracoType = dracoAttributeType(encoderModule, semantic);
      const addFn = builder[info.compInfo.addMethod];
      assert.equal(typeof addFn, 'function', `Draco MeshBuilder 缺少 ${info.compInfo.addMethod}。`);
      const uniqueId = addFn.call(builder, mesh, dracoType, vertexCount, info.numComponents, info.typed);
      assert.ok(Number.isSafeInteger(uniqueId) && uniqueId >= 0, `Draco 添加属性 ${semantic} 失败。`);
      dracoAttributes[semantic] = uniqueId;
      attributeMeta[semantic] = {
        uniqueId,
        numComponents: info.numComponents,
        componentType: info.accessor.componentType,
        type: info.accessor.type,
        normalized: info.accessor.normalized,
        originalAccessorIndex: accessorIndex,
      };
    }

    const originalBox = computeBoundingBox(positionInfo.typed);
    const maxUvExtent = computeMaxTexcoordExtent(loadedAttributes);
    const quantizationPolicy = resolvePrimitiveQuantizationPolicy(options, {
      maxAxisExtent: originalBox.maxAxisExtent,
      maxUvExtent,
    });

    encoder.SetEncodingMethod(encoderModule.MESH_EDGEBREAKER_ENCODING);
    encoder.SetSpeedOptions(options.encodeSpeed, options.decodeSpeed);
    encoder.SetAttributeQuantization(encoderModule.POSITION, quantizationPolicy.positionBits);
    encoder.SetAttributeQuantization(encoderModule.NORMAL, quantizationPolicy.normalBits);
    encoder.SetAttributeQuantization(encoderModule.TEX_COORD, quantizationPolicy.texcoordBits);
    encoder.SetAttributeQuantization(encoderModule.COLOR, quantizationPolicy.colorBits);
    encoder.SetAttributeQuantization(encoderModule.GENERIC, quantizationPolicy.genericBits);

    const encodedLength = encoder.EncodeMeshToDracoBuffer(mesh, outBuffer);
    assert.ok(encodedLength > 0, 'Draco EncodeMeshToDracoBuffer 返回空缓冲。');
    const encodedBytes = Buffer.alloc(encodedLength);
    for (let i = 0; i < encodedLength; i += 1) encodedBytes[i] = outBuffer.GetValue(i) & 0xff;

    return {
      encodedBytes,
      rawBytes,
      vertexCount,
      faceCount,
      ...countDegenerateTriangles(positionInfo.typed, indices),
      referencedVertexIndices,
      originalPositions: positionInfo.typed,
      originalBox,
      quantizationPolicy,
      dracoAttributes,
      attributeMeta,
    };
  } finally {
    encoderModule.destroy(outBuffer);
    encoderModule.destroy(mesh);
    encoderModule.destroy(builder);
    encoderModule.destroy(encoder);
  }
}

function collectActiveAccessorIndices(json) {
  const active = new Set();
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      for (const accIdx of Object.values(primitive.attributes ?? {})) {
        if (Number.isSafeInteger(accIdx)) active.add(accIdx);
      }
      if (Number.isSafeInteger(primitive.indices)) active.add(primitive.indices);
      for (const target of primitive.targets ?? []) {
        for (const accIdx of Object.values(target ?? {})) {
          if (Number.isSafeInteger(accIdx)) active.add(accIdx);
        }
      }
    }
  }
  for (const skin of json.skins ?? []) {
    if (Number.isSafeInteger(skin?.inverseBindMatrices)) active.add(skin.inverseBindMatrices);
  }
  for (const animation of json.animations ?? []) {
    for (const sampler of animation.samplers ?? []) {
      if (Number.isSafeInteger(sampler?.input)) active.add(sampler.input);
      if (Number.isSafeInteger(sampler?.output)) active.add(sampler.output);
    }
  }
  for (const node of json.nodes ?? []) {
    const instancingAttrs = node?.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (instancingAttrs && typeof instancingAttrs === 'object') {
      for (const accIdx of Object.values(instancingAttrs)) {
        if (Number.isSafeInteger(accIdx)) active.add(accIdx);
      }
    }
  }
  return active;
}

function collectReferencedBufferViews(json, activeAccessors) {
  const used = new Set();
  for (const [accIndex, accessor] of (json.accessors ?? []).entries()) {
    if (!activeAccessors.has(accIndex)) continue;
    if (Number.isSafeInteger(accessor?.bufferView)) used.add(accessor.bufferView);
    if (Number.isSafeInteger(accessor?.sparse?.indices?.bufferView)) used.add(accessor.sparse.indices.bufferView);
    if (Number.isSafeInteger(accessor?.sparse?.values?.bufferView)) used.add(accessor.sparse.values.bufferView);
  }
  for (const image of json.images ?? []) {
    if (Number.isSafeInteger(image?.bufferView)) used.add(image.bufferView);
  }
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const dracoView = primitive?.extensions?.KHR_draco_mesh_compression?.bufferView;
      if (Number.isSafeInteger(dracoView)) used.add(dracoView);
    }
  }
  return used;
}

function remapBufferViewReferences(json, indexMap, activeAccessors) {
  const remap = (idx) => {
    assert.ok(indexMap.has(idx), `缺失 bufferView 重映射：${idx}。`);
    return indexMap.get(idx);
  };
  for (const [accIndex, accessor] of (json.accessors ?? []).entries()) {
    if (!activeAccessors.has(accIndex)) {
      if (accessor && typeof accessor === 'object') {
        delete accessor.bufferView;
        delete accessor.byteOffset;
        delete accessor.sparse;
      }
      continue;
    }
    if (Number.isSafeInteger(accessor?.bufferView)) accessor.bufferView = remap(accessor.bufferView);
    if (Number.isSafeInteger(accessor?.sparse?.indices?.bufferView)) {
      accessor.sparse.indices.bufferView = remap(accessor.sparse.indices.bufferView);
    }
    if (Number.isSafeInteger(accessor?.sparse?.values?.bufferView)) {
      accessor.sparse.values.bufferView = remap(accessor.sparse.values.bufferView);
    }
  }
  for (const image of json.images ?? []) {
    if (Number.isSafeInteger(image?.bufferView)) image.bufferView = remap(image.bufferView);
  }
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const ext = primitive?.extensions?.KHR_draco_mesh_compression;
      if (ext && Number.isSafeInteger(ext.bufferView)) ext.bufferView = remap(ext.bufferView);
    }
  }
}

function computeModelGeometryRatio(json, binary, totalBytes) {
  const imageViews = new Set((json.images ?? []).map((img) => img?.bufferView).filter(Number.isSafeInteger));
  const geomViews = new Set();
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      for (const accIdx of Object.values(primitive.attributes ?? {})) {
        const bv = json.accessors?.[accIdx]?.bufferView;
        if (Number.isSafeInteger(bv) && !imageViews.has(bv)) geomViews.add(bv);
      }
      if (Number.isSafeInteger(primitive.indices)) {
        const bv = json.accessors?.[primitive.indices]?.bufferView;
        if (Number.isSafeInteger(bv) && !imageViews.has(bv)) geomViews.add(bv);
      }
      const dracoBv = primitive.extensions?.KHR_draco_mesh_compression?.bufferView;
      if (Number.isSafeInteger(dracoBv)) geomViews.add(dracoBv);
    }
  }
  const intervals = [];
  for (const idx of geomViews) {
    const view = json.bufferViews?.[idx];
    if (!view || view.byteLength <= 0) continue;
    const start = view.byteOffset ?? 0;
    const end = Math.min(binary.length, start + view.byteLength);
    if (end > start) intervals.push([start, end]);
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let geometryBytes = 0;
  let curStart = -1;
  let curEnd = -1;
  for (const [start, end] of intervals) {
    if (start > curEnd) {
      if (curEnd > curStart) geometryBytes += curEnd - curStart;
      curStart = start;
      curEnd = end;
    } else if (end > curEnd) {
      curEnd = end;
    }
  }
  if (curEnd > curStart) geometryBytes += curEnd - curStart;
  return {
    geometryBytes,
    geometryRatio: totalBytes > 0 ? Number((geometryBytes / totalBytes).toFixed(4)) : 0,
  };
}

/** 独立对已生成的 Draco GLB 二进制进行二次解码回验（Oracle），确认整包可被产品解码器无误解析。 */
export function verifyDracoGlbOutput(originalBytes, candidateBytes, decoderModule, options = {}) {
  const normalizedOptions = normalizeDracoOptions(options);
  const original = parseSingleBufferGlb(originalBytes);
  const candidate = parseSingleBufferGlb(candidateBytes);
  assert.equal((candidate.json.nodes ?? []).length, (original.json.nodes ?? []).length, '节点数发生改变。');
  assert.equal((candidate.json.meshes ?? []).length, (original.json.meshes ?? []).length, '网格数发生改变。');
  assert.equal((candidate.json.materials ?? []).length, (original.json.materials ?? []).length, '材质数发生改变。');
  assert.equal((candidate.json.images ?? []).length, (original.json.images ?? []).length, '图片数发生改变。');
  assert.equal((candidate.json.animations ?? []).length, (original.json.animations ?? []).length, '动画数发生改变。');
  assert.equal((candidate.json.skins ?? []).length, (original.json.skins ?? []).length, '骨骼数发生改变。');

  const verifiedPrimitives = [];
  for (let meshIndex = 0; meshIndex < (candidate.json.meshes ?? []).length; meshIndex += 1) {
    const origMesh = original.json.meshes[meshIndex];
    const candMesh = candidate.json.meshes[meshIndex];
    assert.equal((candMesh.primitives ?? []).length, (origMesh.primitives ?? []).length, `mesh[${meshIndex}] 图元数变化。`);
    for (let primIndex = 0; primIndex < (candMesh.primitives ?? []).length; primIndex += 1) {
      const origPrim = origMesh.primitives[primIndex];
      const candPrim = candMesh.primitives[primIndex];
      const ext = candPrim.extensions?.[DRACO_EXTENSION];
      if (!ext || origPrim.extensions?.[DRACO_EXTENSION]) continue;
      const view = candidate.json.bufferViews?.[ext.bufferView];
      assert.ok(view, `mesh[${meshIndex}].primitive[${primIndex}] 缺少 Draco bufferView。`);
      const payload = candidate.binary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
      const expectedAttrs = {};
      for (const [semantic, uniqueId] of Object.entries(ext.attributes ?? {})) {
        const acc = candidate.json.accessors?.[candPrim.attributes?.[semantic]];
        assert.ok(acc && !Object.hasOwn(acc, 'bufferView'), `Draco 压缩属性 ${semantic} accessor 不应再引用 bufferView。`);
        expectedAttrs[semantic] = { uniqueId, numComponents: VECTOR_COMPONENTS.get(acc.type) };
      }
      const decoded = decodeDracoPayload(decoderModule, payload, expectedAttrs);
      const origPosInfo = readAccessorTypedArray(original.json, original.binary, origPrim.attributes.POSITION);
      const origIndices = Number.isSafeInteger(origPrim.indices)
        ? readAccessorTypedArray(original.json, original.binary, origPrim.indices).typed
        : Uint32Array.from({ length: origPosInfo.count }, (_, idx) => idx);
      const faceStats = countDegenerateTriangles(origPosInfo.typed, origIndices);
      assert.ok(
        decoded.numFaces >= faceStats.nonDegenerateFaces && decoded.numFaces <= faceStats.totalFaces,
        `独立回验：mesh[${meshIndex}].primitive[${primIndex}] 有效三角面丢失（decoded=${decoded.numFaces}，nonDegenerate=${faceStats.nonDegenerateFaces}，total=${faceStats.totalFaces}）。`,
      );
      assert.equal(candidate.json.accessors[candPrim.attributes.POSITION].count, decoded.numPoints, 'POSITION accessor count 与解码点数不符。');
      assert.equal(candidate.json.accessors[candPrim.indices].count, decoded.numFaces * 3, '索引 accessor count 与解码索引数不符。');

      const refIndices = new Set();
      for (let i = 0; i < origIndices.length; i += 1) refIndices.add(origIndices[i]);
      const bbox = computeBoundingBox(origPosInfo.typed);
      const policy = resolvePrimitiveQuantizationPolicy(normalizedOptions, {
        maxAxisExtent: bbox.maxAxisExtent,
      });
      const accuracy = measurePointSetAccuracy(
        origPosInfo.typed,
        refIndices,
        decoded.decodedPositions,
        bbox.diagonal,
        faceStats.nonDegenerateVertexIndices,
      );
      if (policy.effectiveMaxPositionError !== null) {
        assert.ok(
          accuracy.maxPositionError <= policy.effectiveMaxPositionError,
          `独立回验：mesh[${meshIndex}].primitive[${primIndex}] 最大位置误差 ${accuracy.maxPositionError} 超过上限 ${policy.effectiveMaxPositionError}。`,
        );
      }
      assert.ok(
        accuracy.relativeMaxPositionError <= normalizedOptions.maxRelativePositionError,
        `独立回验：mesh[${meshIndex}].primitive[${primIndex}] 相对位置误差 ${accuracy.relativeMaxPositionError} 超过上限 ${normalizedOptions.maxRelativePositionError}。`,
      );
      verifiedPrimitives.push({
        meshIndex,
        primitiveIndex: primIndex,
        decodedVertices: decoded.numPoints,
        decodedTriangles: decoded.numFaces,
        ...accuracy,
      });
    }
  }
  assert.ok(verifiedPrimitives.length > 0, '独立回验：输出 GLB 中未检测到新编码的 Draco 图元。');
  return verifiedPrimitives;
}

/**
 * P2 档位 B（显式 opt-in）真实 Draco 编码 + 强解码回验（Oracle）。
 * 不修改输入 buffer；几何占比不足门槛或压缩无收益时安全返回原字节。
 */
export async function optimizePhase2DracoTierB(input, rawOptions = {}, codecsOverride = null) {
  const options = normalizeDracoOptions(rawOptions);
  const { bytes: beforeBytes, json: originalJson, binary: originalBinary } = parseSingleBufferGlb(input);
  const unsupportedContainerReasons = detectUnsupportedContainerExtensions(originalJson);
  if (unsupportedContainerReasons.length > 0) {
    return {
      status: 'NO_CHANGE',
      improved: false,
      reason: 'has-meshopt-or-bufferview-extensions',
      recommendation: `输入 GLB 包含已有压缩或扩展容器特征（${unsupportedContainerReasons.join('; ')}），为避免重建 BIN 时损坏既有压缩流，Draco 档位 B 保守保留原资产。`,
      bytes: Buffer.from(beforeBytes),
      originalBytes: beforeBytes.length,
      candidateBytes: beforeBytes.length,
      geometryBytes: 0,
      geometryRatio: 0,
      compressedPrimitives: [],
      skippedPrimitives: [],
      unsupportedContainerReasons,
      codecFiles: null,
      options,
    };
  }
  const { geometryBytes, geometryRatio } = computeModelGeometryRatio(originalJson, originalBinary, beforeBytes.length);

  if (!options.forceDraco && geometryRatio < options.minGeometryRatio) {
    return {
      status: 'SKIPPED_THRESHOLD',
      improved: false,
      reason: 'geometry-ratio-below-threshold',
      recommendation: '该模型以贴图体积为主（几何占比低于门槛），建议优先使用 P1 KTX2（--mode ktx2 --ktx2-codec auto）；如确需强行启用 Draco 档位 B，请显式附加 --force-draco。',
      bytes: Buffer.from(beforeBytes),
      originalBytes: beforeBytes.length,
      candidateBytes: beforeBytes.length,
      geometryBytes,
      geometryRatio,
      compressedPrimitives: [],
      skippedPrimitives: [],
      codecFiles: null,
      options,
    };
  }

  const codecs = codecsOverride ?? await loadBuiltinDracoCodecs();
  const json = structuredClone(originalJson);
  json.accessors = Array.isArray(json.accessors) ? json.accessors : [];
  json.bufferViews = Array.isArray(json.bufferViews) ? json.bufferViews : [];

  const compressedPrimitives = [];
  const skippedPrimitives = [];
  const newDracoPayloads = new Map();

  for (let meshIndex = 0; meshIndex < (json.meshes ?? []).length; meshIndex += 1) {
    const mesh = json.meshes[meshIndex];
    for (let primitiveIndex = 0; primitiveIndex < (mesh.primitives ?? []).length; primitiveIndex += 1) {
      const primitive = mesh.primitives[primitiveIndex];
      const check = classifyPrimitiveEligibility(originalJson, primitive);
      if (!check.eligible) {
        skippedPrimitives.push({ meshIndex, primitiveIndex, reason: check.reason });
        continue;
      }

      const encoded = encodePrimitiveWithDraco(codecs.encoderModule, originalJson, originalBinary, primitive, options);
      if (encoded.encodedBytes.length >= encoded.rawBytes) {
        skippedPrimitives.push({
          meshIndex,
          primitiveIndex,
          reason: 'draco-payload-not-smaller',
          rawBytes: encoded.rawBytes,
          encodedBytes: encoded.encodedBytes.length,
        });
        continue;
      }

      // 立即使用产品 Draco WASM 解码器执行强精度回验
      const decoded = decodeDracoPayload(codecs.decoderModule, encoded.encodedBytes, encoded.attributeMeta);
      assert.ok(
        decoded.numFaces >= encoded.nonDegenerateFaces && decoded.numFaces <= encoded.faceCount,
        `mesh[${meshIndex}].primitive[${primitiveIndex}] 有效三角面丢失（decoded=${decoded.numFaces}，nonDegenerate=${encoded.nonDegenerateFaces}，total=${encoded.faceCount}）。`,
      );
      const originalBox = encoded.originalBox;
      const decodedBox = computeBoundingBox(decoded.decodedPositions);
      const policy = encoded.quantizationPolicy;
      const accuracy = measurePointSetAccuracy(
        encoded.originalPositions,
        encoded.referencedVertexIndices,
        decoded.decodedPositions,
        originalBox.diagonal,
        encoded.nonDegenerateVertexIndices,
      );

      if (policy.effectiveMaxPositionError !== null && accuracy.maxPositionError > policy.effectiveMaxPositionError) {
        const limitLabel = policy.largeSpanErrorTightened
          ? `大跨度默认收紧上限 ${policy.effectiveMaxPositionError.toFixed(4)}m`
          : `--max-position-error=${policy.effectiveMaxPositionError}`;
        throw new Error(
          `Draco 精度回验失败：mesh[${meshIndex}].primitive[${primitiveIndex}] maxPositionError=${accuracy.maxPositionError.toExponential(3)} 超过 ${limitLabel}，拒绝输出损坏模型。`,
        );
      }
      if (accuracy.relativeMaxPositionError > options.maxRelativePositionError) {
        throw new Error(
          `Draco 精度回验失败：mesh[${meshIndex}].primitive[${primitiveIndex}] relativeMaxPositionError=${accuracy.relativeMaxPositionError.toExponential(3)} 超过上限 ${options.maxRelativePositionError}，请提高 --draco-position-bits。`,
        );
      }

      // 为该图元创建专用无 bufferView 的属性与索引 accessor，绝不破坏其他图元/动画对原 accessor 的引用
      const newAttributes = {};
      for (const [semantic, meta] of Object.entries(encoded.attributeMeta)) {
        const origAcc = originalJson.accessors[meta.originalAccessorIndex];
        const nextAcc = {
          componentType: meta.componentType,
          count: decoded.numPoints,
          type: meta.type,
        };
        if (origAcc.normalized) nextAcc.normalized = true;
        if (origAcc.name) nextAcc.name = origAcc.name;
        if (semantic === 'POSITION') {
          nextAcc.min = decodedBox.min;
          nextAcc.max = decodedBox.max;
        }
        const newAccessorIndex = json.accessors.length;
        json.accessors.push(nextAcc);
        newAttributes[semantic] = newAccessorIndex;
      }

      const indexAccessor = {
        componentType: decoded.numPoints > 65535 ? 5125 : 5123,
        count: decoded.numFaces * 3,
        type: 'SCALAR',
      };
      const newIndexAccessorIndex = json.accessors.length;
      json.accessors.push(indexAccessor);

      const dracoBufferViewIndex = json.bufferViews.length;
      json.bufferViews.push({
        buffer: 0,
        byteOffset: 0,
        byteLength: encoded.encodedBytes.length,
      });
      newDracoPayloads.set(dracoBufferViewIndex, encoded.encodedBytes);

      primitive.attributes = newAttributes;
      primitive.indices = newIndexAccessorIndex;
      primitive.extensions = {
        ...(primitive.extensions ?? {}),
        [DRACO_EXTENSION]: {
          bufferView: dracoBufferViewIndex,
          attributes: encoded.dracoAttributes,
        },
      };

      compressedPrimitives.push({
        meshIndex,
        primitiveIndex,
        originalVertices: encoded.vertexCount,
        decodedVertices: decoded.numPoints,
        originalTriangles: encoded.faceCount,
        triangles: decoded.numFaces,
        removedDegenerateTriangles: encoded.faceCount - decoded.numFaces,
        rawGeometryBytes: encoded.rawBytes,
        dracoBytes: encoded.encodedBytes.length,
        geometryReductionRatio: Number((1 - encoded.encodedBytes.length / encoded.rawBytes).toFixed(4)),
        boundingDiagonal: originalBox.diagonal,
        maxAxisExtent: originalBox.maxAxisExtent,
        maxUvExtent: policy.maxUvExtent,
        effectivePositionBits: policy.positionBits,
        effectiveNormalBits: policy.normalBits,
        effectiveTexcoordBits: policy.texcoordBits,
        adaptiveUpgraded: policy.adaptiveUpgraded,
        positionUpgraded: policy.positionUpgraded,
        texcoordUpgraded: policy.texcoordUpgraded,
        effectiveMaxPositionError: policy.effectiveMaxPositionError,
        maxPositionError: accuracy.maxPositionError,
        rmsePositionError: accuracy.rmsePositionError,
        relativeMaxPositionError: accuracy.relativeMaxPositionError,
      });
    }
  }

  if (!compressedPrimitives.length) {
    return {
      status: 'NO_CHANGE',
      improved: false,
      reason: 'no-eligible-smaller-primitive',
      bytes: Buffer.from(beforeBytes),
      originalBytes: beforeBytes.length,
      candidateBytes: beforeBytes.length,
      geometryBytes,
      geometryRatio,
      compressedPrimitives,
      skippedPrimitives,
      codecFiles: codecs.files,
      options,
    };
  }

  // 重建紧凑新 BIN chunk：仅保留仍被活跃对象引用的 bufferViews（图片、动画、骨骼、未压缩图元与新 Draco 流）
  const activeAccessors = collectActiveAccessorIndices(json);
  const activeViews = [...collectReferencedBufferViews(json, activeAccessors)].sort((a, b) => a - b);
  const indexMap = new Map();
  const nextBufferViews = [];
  const segments = [];
  let packedOffset = 0;

  for (const oldIndex of activeViews) {
    const view = json.bufferViews[oldIndex];
    const data = newDracoPayloads.has(oldIndex)
      ? newDracoPayloads.get(oldIndex)
      : originalBinary.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    const nextView = { ...view, buffer: 0, byteOffset: packedOffset, byteLength: data.length };
    const nextIndex = nextBufferViews.length;
    indexMap.set(oldIndex, nextIndex);
    nextBufferViews.push(nextView);
    segments.push({ offset: packedOffset, data });
    packedOffset = align4(packedOffset + data.length);
  }

  json.bufferViews = nextBufferViews;
  remapBufferViewReferences(json, indexMap, activeAccessors);
  json.buffers = [{ ...(json.buffers?.[0] ?? {}), byteLength: packedOffset }];
  delete json.buffers[0].uri;

  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const existing = Array.isArray(json[key]) ? json[key] : [];
    if (!existing.includes(DRACO_EXTENSION)) json[key] = [...existing, DRACO_EXTENSION];
  }

  const nextBinary = Buffer.alloc(packedOffset);
  for (const segment of segments) segment.data.copy(nextBinary, segment.offset);
  const candidateBytes = encodeModelGlb(json, nextBinary);

  // 独立整包二次解码回验
  verifyDracoGlbOutput(beforeBytes, candidateBytes, codecs.decoderModule, options);

  const improved = candidateBytes.length < beforeBytes.length;
  const totalRawGeom = compressedPrimitives.reduce((sum, item) => sum + item.rawGeometryBytes, 0);
  const totalDracoGeom = compressedPrimitives.reduce((sum, item) => sum + item.dracoBytes, 0);
  const maxPositionError = Math.max(...compressedPrimitives.map((item) => item.maxPositionError));
  const rmsePositionError = Math.sqrt(
    compressedPrimitives.reduce((sum, item) => sum + item.rmsePositionError ** 2, 0) / compressedPrimitives.length,
  );

  return {
    status: improved ? 'PASS' : 'NO_CHANGE',
    improved,
    reason: improved ? 'draco-encoded-and-verified' : 'whole-glb-not-smaller',
    bytes: improved ? candidateBytes : Buffer.from(beforeBytes),
    originalBytes: beforeBytes.length,
    candidateBytes: candidateBytes.length,
    finalBytes: improved ? candidateBytes.length : beforeBytes.length,
    geometryBytes,
    geometryRatio,
    compressedGeometryBeforeBytes: totalRawGeom,
    compressedGeometryAfterBytes: totalDracoGeom,
    geometryReductionRatio: totalRawGeom > 0 ? Number((1 - totalDracoGeom / totalRawGeom).toFixed(4)) : 0,
    maxPositionError,
    rmsePositionError,
    adaptiveUpgradedPrimitiveCount: compressedPrimitives.filter((item) => item.adaptiveUpgraded).length,
    adaptivePositionUpgradedCount: compressedPrimitives.filter((item) => item.positionUpgraded).length,
    adaptiveTexcoordUpgradedCount: compressedPrimitives.filter((item) => item.texcoordUpgraded).length,
    compressedPrimitives,
    skippedPrimitives,
    codecFiles: codecs.files,
    options,
  };
}
