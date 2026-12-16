import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

type DracoStatus = { ok: () => boolean; error_msg?: () => string };
type DracoBuffer = { Init: (bytes: Int8Array, length: number) => void };
type DracoAttribute = { num_components: () => number };
type DracoMesh = { num_points: () => number; num_faces: () => number };
type DracoDecoder = {
  GetEncodedGeometryType: (buffer: DracoBuffer) => number;
  DecodeBufferToMesh: (buffer: DracoBuffer, mesh: DracoMesh) => DracoStatus;
  GetTrianglesUInt32Array: (mesh: DracoMesh, byteLength: number, pointer: number) => boolean;
  GetAttributeByUniqueId: (mesh: DracoMesh, id: number) => DracoAttribute | null;
  GetAttributeDataArrayForAllPoints: (
    mesh: DracoMesh,
    attribute: DracoAttribute,
    dataType: number,
    byteLength: number,
    pointer: number,
  ) => boolean;
};
type DracoModule = {
  Decoder: new () => DracoDecoder;
  DecoderBuffer: new () => DracoBuffer;
  Mesh: new () => DracoMesh;
  TRIANGULAR_MESH: number;
  DT_FLOAT32: number;
  HEAPF32: Float32Array;
  HEAPU32: Uint32Array;
  _malloc: (byteLength: number) => number;
  _free: (pointer: number) => void;
  destroy: (value: object) => void;
};
type DracoFactory = (options: { wasmBinary: Uint8Array }) => Promise<DracoModule>;

const MAX_DECODE_ARRAY_BYTES = 256 * 1024 * 1024;
let cachedModule: Promise<DracoModule> | null = null;

function instantiateDecoderFactory(source: string, filename: string): DracoFactory {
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
    module: { exports: {} as unknown },
    exports: {} as Record<string, unknown>,
    self: undefined as unknown,
    globalThis: undefined as unknown,
    DracoDecoderModule: undefined as unknown,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  new vm.Script(source, { filename }).runInContext(vm.createContext(sandbox), { timeout: 15000 });
  const moduleExports = sandbox.module.exports;
  const factory = sandbox.DracoDecoderModule
    ?? (typeof moduleExports === 'function' ? moduleExports : sandbox.exports.DracoDecoderModule);
  if (typeof factory !== 'function') throw new Error(`无法从 ${filename} 加载 DracoDecoderModule。`);
  return factory as DracoFactory;
}

async function loadDecoderModule(): Promise<DracoModule> {
  const directories = [
    new URL('../../dist/babylon-decoders/draco/', import.meta.url),
    new URL('../../public/babylon-decoders/draco/', import.meta.url),
  ];
  let lastError: unknown;
  for (const directory of directories) {
    const wrapperUrl = new URL('draco_wasm_wrapper_gltf.js', directory);
    const wasmUrl = new URL('draco_decoder_gltf.wasm', directory);
    try {
      const [source, wasmBinary] = await Promise.all([
        readFile(wrapperUrl, 'utf8'),
        readFile(wasmUrl),
      ]);
      const factory = instantiateDecoderFactory(source, wrapperUrl.href);
      return await factory({ wasmBinary: new Uint8Array(wasmBinary) });
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error('无法加载本地 Draco 解码器，请检查 babylon-decoders/draco 资源。', { cause: lastError });
}

function getDecoderModule(): Promise<DracoModule> {
  if (!cachedModule) {
    cachedModule = loadDecoderModule().catch(error => {
      cachedModule = null;
      throw error;
    });
  }
  return cachedModule;
}

export async function decodePaintingLineDracoMesh(
  encodedBytes: Uint8Array,
  positionAttributeId: number,
): Promise<{ positions: Float32Array; indices: Uint32Array }> {
  const module = await getDecoderModule();
  const decoder = new module.Decoder();
  const buffer = new module.DecoderBuffer();
  const mesh = new module.Mesh();
  try {
    buffer.Init(new Int8Array(encodedBytes.buffer, encodedBytes.byteOffset, encodedBytes.byteLength), encodedBytes.byteLength);
    if (decoder.GetEncodedGeometryType(buffer) !== module.TRIANGULAR_MESH) {
      throw new Error('Draco 轨道数据不是三角网格。');
    }
    const status = decoder.DecodeBufferToMesh(buffer, mesh);
    if (!status.ok()) throw new Error(`Draco 轨道解码失败：${status.error_msg?.() ?? '未知错误'}`);
    const pointCount = mesh.num_points();
    const faceCount = mesh.num_faces();
    const positionByteLength = pointCount * 3 * Float32Array.BYTES_PER_ELEMENT;
    const indexByteLength = faceCount * 3 * Uint32Array.BYTES_PER_ELEMENT;
    if (pointCount <= 0 || faceCount <= 0
      || positionByteLength > MAX_DECODE_ARRAY_BYTES || indexByteLength > MAX_DECODE_ARRAY_BYTES) {
      throw new Error('Draco 轨道顶点或索引数量无效。');
    }

    const indexPointer = module._malloc(indexByteLength);
    let indices: Uint32Array;
    try {
      if (!decoder.GetTrianglesUInt32Array(mesh, indexByteLength, indexPointer)) {
        throw new Error('Draco 轨道索引读取失败。');
      }
      indices = new Uint32Array(module.HEAPU32.buffer, indexPointer, faceCount * 3).slice();
    } finally {
      module._free(indexPointer);
    }

    const attribute = decoder.GetAttributeByUniqueId(mesh, positionAttributeId);
    if (!attribute || attribute.num_components() !== 3) {
      throw new Error(`Draco 轨道缺少三维 POSITION 属性（ID ${positionAttributeId}）。`);
    }
    const positionPointer = module._malloc(positionByteLength);
    let positions: Float32Array;
    try {
      if (!decoder.GetAttributeDataArrayForAllPoints(
        mesh, attribute, module.DT_FLOAT32, positionByteLength, positionPointer,
      )) {
        throw new Error('Draco 轨道 POSITION 读取失败。');
      }
      positions = new Float32Array(module.HEAPF32.buffer, positionPointer, pointCount * 3).slice();
    } finally {
      module._free(positionPointer);
    }
    return { positions, indices };
  } finally {
    module.destroy(mesh);
    module.destroy(buffer);
    module.destroy(decoder);
  }
}
