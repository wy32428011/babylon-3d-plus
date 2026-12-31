/**
 * 纯 TypeScript OGC 3D Tiles B3DM（Batched 3D Model）解包器。
 * - 校验 28 字节头（magic = "b3dm", version = 1, byteLength, 4 个表长度）；
 * - 解析 FeatureTableJSON 中的可选 RTC_CENTER（相对中心偏移）与 BATCH_LENGTH；
 * - 精确切片内嵌 GLB 二进制体并校验 glTF 魔数，供 Babylon.js SceneLoader 直接实例化。
 */

export type ParsedB3dmResult = {
  readonly version: 1;
  readonly byteLength: number;
  readonly batchLength: number;
  readonly rtcCenter: readonly [number, number, number] | null;
  readonly featureTableJson: Record<string, unknown>;
  readonly batchTableJson: Record<string, unknown> | null;
  readonly glbBytes: Uint8Array;
};

const B3DM_HEADER_BYTE_LENGTH = 28;
const B3DM_MAGIC = 0x6d643362; // 'b3dm' (little-endian)
const GLB_MAGIC = 0x46546c67; // 'glTF' (little-endian)

function toUint8Array(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return new Uint8Array(input);
}

/** 快速判断二进制流是否以 OGC B3DM 魔数开头。 */
export function isB3dmBuffer(input: ArrayBuffer | ArrayBufferView): boolean {
  const bytes = toUint8Array(input);
  if (bytes.byteLength < B3DM_HEADER_BYTE_LENGTH) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(0, true) === B3DM_MAGIC;
}

function decodeUtf8JsonObject(bytes: Uint8Array, label: string): Record<string, unknown> {
  if (bytes.byteLength === 0) return {};
  const text = new TextDecoder('utf-8').decode(bytes).replace(/\0+$/g, '').trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`解析 B3DM ${label} JSON 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`B3DM ${label} 必须是 JSON 对象。`);
  }
  return parsed as Record<string, unknown>;
}

function parseRtcCenter(featureTableJson: Record<string, unknown>): readonly [number, number, number] | null {
  const candidate = featureTableJson.RTC_CENTER;
  if (!Array.isArray(candidate) || candidate.length !== 3) return null;
  const [x, y, z] = candidate;
  if (
    typeof x === 'number' && Number.isFinite(x)
    && typeof y === 'number' && Number.isFinite(y)
    && typeof z === 'number' && Number.isFinite(z)
  ) {
    return [x, y, z] as const;
  }
  return null;
}

/**
 * 解析标准 OGC B3DM 二进制内容，返回 RTC_CENTER、要素表与内嵌 GLB 切片。
 * 对非法魔数、不支持版本、越界长度或损坏内嵌 GLB 立即抛出可读错误。
 */
export function parseB3dm(input: ArrayBuffer | ArrayBufferView): ParsedB3dmResult {
  const bytes = toUint8Array(input);
  if (bytes.byteLength < B3DM_HEADER_BYTE_LENGTH) {
    throw new Error(`无效的 B3DM 文件：字节长度 ${bytes.byteLength} 小于 28 字节头部要求。`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== B3DM_MAGIC) {
    throw new Error('无效的 B3DM 文件：魔数不是 "b3dm"。');
  }

  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`不支持的 B3DM 版本：${version}（当前仅支持版本 1）。`);
  }

  const declaredByteLength = view.getUint32(8, true);
  const featureTableJsonByteLength = view.getUint32(12, true);
  const featureTableBinaryByteLength = view.getUint32(16, true);
  const batchTableJsonByteLength = view.getUint32(20, true);
  const batchTableBinaryByteLength = view.getUint32(24, true);

  if (declaredByteLength < B3DM_HEADER_BYTE_LENGTH || declaredByteLength > bytes.byteLength) {
    throw new Error(
      `B3DM 头部声明长度（${declaredByteLength}）超出实际缓冲区长度（${bytes.byteLength}）。`,
    );
  }

  const featureJsonStart = B3DM_HEADER_BYTE_LENGTH;
  const featureJsonEnd = featureJsonStart + featureTableJsonByteLength;
  const featureBinEnd = featureJsonEnd + featureTableBinaryByteLength;
  const batchJsonEnd = featureBinEnd + batchTableJsonByteLength;
  const glbStart = batchJsonEnd + batchTableBinaryByteLength;

  if (glbStart > declaredByteLength) {
    throw new Error(
      `B3DM 表长度之和（${glbStart}）超出声明文件长度（${declaredByteLength}），文件可能损坏。`,
    );
  }

  const glbByteLength = declaredByteLength - glbStart;
  if (glbByteLength < 12) {
    throw new Error('B3DM 中未包含有效的内嵌 GLB 数据体。');
  }

  const glbBytes = bytes.subarray(glbStart, declaredByteLength);
  const glbView = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  if (glbView.getUint32(0, true) !== GLB_MAGIC) {
    throw new Error('B3DM 内嵌数据体不是有效的二进制 GLB（缺少 "glTF" 魔数）。');
  }

  const featureTableJson = decodeUtf8JsonObject(
    bytes.subarray(featureJsonStart, featureJsonEnd),
    'FeatureTable',
  );
  const batchTableJson = batchTableJsonByteLength > 0
    ? decodeUtf8JsonObject(bytes.subarray(featureBinEnd, batchJsonEnd), 'BatchTable')
    : null;

  const rawBatchLength = featureTableJson.BATCH_LENGTH;
  const batchLength = typeof rawBatchLength === 'number' && Number.isInteger(rawBatchLength) && rawBatchLength >= 0
    ? rawBatchLength
    : 0;

  return {
    version: 1,
    byteLength: declaredByteLength,
    batchLength,
    rtcCenter: parseRtcCenter(featureTableJson),
    featureTableJson,
    batchTableJson,
    glbBytes,
  };
}
