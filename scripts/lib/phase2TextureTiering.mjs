import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { analyzeEnvironmentSpatialChunkPlan } from './phase2EnvironmentSpatialChunk.mjs';
import { readModelGlb } from './phase2AssetSemantics.mjs';

export const TEXTURE_TIER_MAX_SIZES = Object.freeze({
  high: 2048,
  medium: 1024,
  low: 512,
});

export const KTX2_CODEC_MODES = Object.freeze(['uastc', 'etc1s', 'auto']);

const MIN_MAX_TEXTURE_SIZE = 64;
const MAX_MAX_TEXTURE_SIZE = 16384;
const DEFAULT_GEOMETRY_RATIO_THRESHOLD = 0.3;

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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** 校验显式分辨率上限：正整数、>=64 且为 4 的倍数。 */
export function validateMaxTextureSize(value) {
  const numeric = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  assert.ok(
    Number.isSafeInteger(numeric) && numeric >= MIN_MAX_TEXTURE_SIZE && numeric <= MAX_MAX_TEXTURE_SIZE && numeric % 4 === 0,
    `--max-texture-size 必须为 ${MIN_MAX_TEXTURE_SIZE}..${MAX_MAX_TEXTURE_SIZE} 之间且为 4 的倍数的整数。`,
  );
  return numeric;
}

/** 校验并解析贴图分辨率分级参数（--texture-tier 与 --max-texture-size 不可冲突）。 */
export function resolveTextureTierMaxSize({ textureTier = null, maxTextureSize = null } = {}) {
  let tierSize = null;
  if (textureTier !== null && textureTier !== undefined && textureTier !== '') {
    assert.ok(
      Object.hasOwn(TEXTURE_TIER_MAX_SIZES, textureTier),
      '--texture-tier 必须为 high（2048）、medium（1024）或 low（512）。',
    );
    tierSize = TEXTURE_TIER_MAX_SIZES[textureTier];
  }
  const explicitSize = maxTextureSize !== null && maxTextureSize !== undefined && maxTextureSize !== ''
    ? validateMaxTextureSize(maxTextureSize)
    : null;
  if (tierSize !== null && explicitSize !== null && tierSize !== explicitSize) {
    throw new Error(`--texture-tier=${textureTier}（${tierSize}）与 --max-texture-size=${explicitSize} 冲突，请只指定其中一项或保持一致。`);
  }
  return explicitSize ?? tierSize;
}

/** 校验 KTX2 编码模式参数。 */
export function validateKtx2CodecMode(mode = 'uastc') {
  assert.ok(
    KTX2_CODEC_MODES.includes(mode),
    '--ktx2-codec 必须为 uastc、etc1s 或 auto。',
  );
  return mode;
}

/** 精确模拟 @gltf-transform/cli resize 的 fit: 'inside' 等比缩放行为。 */
export function predictFitInsideDimensions(width, height, maxWidth, maxHeight) {
  if (width <= maxWidth && height <= maxHeight) return [width, height];
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return [
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  ];
}

function largestPowerOfTwoAtMost(value) {
  return 1 << Math.floor(Math.log2(Math.max(4, value)));
}

function nearestPowerOfTwo(value, cap) {
  const clamped = Math.min(cap, Math.max(4, value));
  const lower = largestPowerOfTwoAtMost(clamped);
  const upper = Math.min(cap, lower * 2);
  return (clamped - lower) < (upper - clamped) ? lower : upper;
}

/**
 * 计算与 @gltf-transform/cli 真实 fit:'inside' + --power-of-two 行为严格一致的目标纹理尺寸：
 * - fit:'inside' 后自然满足双维 4 倍数：走常规 resize（不启 --power-of-two）
 * - fit:'inside' 后存在非 4 倍数边：先限制到不超过上限的最大 2 的幂，再由编码器 --power-of-two 对齐至 2 的幂（100% 满足 4 倍数且 <= maxTextureSize）
 */
export function computeTieredTextureDimensions(width, height, maxTextureSize) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    return {
      targetSize: null,
      resizeLimit: null,
      needsResize: false,
      powerOfTwo: false,
      resizeReason: 'unknown-dimensions',
    };
  }
  if (maxTextureSize === null || maxTextureSize === undefined) {
    const aligned = width % 4 === 0 && height % 4 === 0;
    return {
      targetSize: [width, height],
      resizeLimit: null,
      needsResize: false,
      powerOfTwo: false,
      resizeReason: aligned ? null : 'not-multiple-of-four-without-resampling',
    };
  }
  const limit = validateMaxTextureSize(maxTextureSize);
  const [fitWidth, fitHeight] = predictFitInsideDimensions(width, height, limit, limit);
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

  // fit:'inside' 后仍有非 4 倍数边（如 850x644 或 3000x1777 -> 1024x607）：
  // 使用不超过 limit 的最大 2 的幂作为前置 resize 上限，再交由 ktx2 编码步骤的 --power-of-two 对齐至 2 的幂（必为 4 的倍数且 <= limit）
  const maxPot = largestPowerOfTwoAtMost(limit);
  const needsPreResize = width > maxPot || height > maxPot;
  const [preWidth, preHeight] = needsPreResize
    ? predictFitInsideDimensions(width, height, maxPot, maxPot)
    : [width, height];
  const targetWidth = nearestPowerOfTwo(preWidth, maxPot);
  const targetHeight = nearestPowerOfTwo(preHeight, maxPot);
  return {
    targetSize: [targetWidth, targetHeight],
    resizeLimit: needsPreResize ? [maxPot, maxPot] : null,
    needsResize: needsPreResize,
    powerOfTwo: true,
    resizeReason: needsPreResize ? 'exceeds-max-texture-size-with-power-of-two' : 'align-power-of-two-for-multiple-of-four',
  };
}

/** 纯 Node 解析 PNG/JPEG/WebP/KTX2 二进制头，提取宽高与格式，无第三方依赖。 */
export function inspectImageDimensions(bytes, declaredMimeType = '') {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20, big-endian uint32)
  if (
    buffer.length >= 24
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
    && buffer.toString('ascii', 12, 16) === 'IHDR'
  ) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), detectedMimeType: 'image/png' };
  }
  // KTX2: 12-byte identifier + vkFormat(4) + typeSize(4) + pixelWidth(4) + pixelHeight(4)
  if (
    buffer.length >= 28
    && buffer[0] === 0xab && buffer[1] === 0x4b && buffer[2] === 0x54 && buffer[3] === 0x58
    && buffer[4] === 0x20 && buffer[5] === 0x32 && buffer[6] === 0x30 && buffer[7] === 0xbb
  ) {
    return { width: buffer.readUInt32LE(20), height: buffer.readUInt32LE(24), detectedMimeType: 'image/ktx2' };
  }
  // JPEG: 0xFFD8 + scan SOF markers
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
      const isSof = (marker >= 0xc0 && marker <= 0xc3)
        || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb)
        || (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segmentLength >= 7) {
        const height = buffer.readUInt16BE(offset + 3);
        const width = buffer.readUInt16BE(offset + 5);
        return { width, height, detectedMimeType: 'image/jpeg' };
      }
      offset += segmentLength;
    }
    return { width: null, height: null, detectedMimeType: 'image/jpeg' };
  }
  // WebP: RIFF....WEBP + VP8X / VP8L / VP8
  if (
    buffer.length >= 30
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunkType = buffer.toString('ascii', 12, 16);
    if (chunkType === 'VP8X' && buffer.length >= 30) {
      const width = 1 + buffer.readUIntLE(24, 3);
      const height = 1 + buffer.readUIntLE(27, 3);
      return { width, height, detectedMimeType: 'image/webp' };
    }
    if (chunkType === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
      const bits = buffer.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return { width, height, detectedMimeType: 'image/webp' };
    }
    if (chunkType === 'VP8 ' && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      return { width, height, detectedMimeType: 'image/webp' };
    }
    return { width: null, height: null, detectedMimeType: 'image/webp' };
  }
  return { width: null, height: null, detectedMimeType: declaredMimeType || 'application/octet-stream' };
}

function resolveTextureImageIndex(texture) {
  if (!isPlainObject(texture)) return null;
  if (Number.isSafeInteger(texture.source)) return texture.source;
  const extensions = texture.extensions;
  if (isPlainObject(extensions)) {
    for (const key of ['KHR_texture_basisu', 'EXT_texture_webp', 'EXT_texture_avif']) {
      const source = extensions[key]?.source;
      if (Number.isSafeInteger(source)) return source;
    }
  }
  return null;
}

/** 扫描 glTF JSON 的材质纹理槽位，返回每张 image 的槽位归属与推荐 KTX2 编码策略。 */
export function classifyGlbTextureSlots(json) {
  const images = Array.isArray(json?.images) ? json.images : [];
  const textures = Array.isArray(json?.textures) ? json.textures : [];
  const materials = Array.isArray(json?.materials) ? json.materials : [];
  const slotsByImage = images.map(() => new Set());

  const recordTextureRef = (textureInfo, slotName) => {
    if (!isPlainObject(textureInfo) || !Number.isSafeInteger(textureInfo.index)) return;
    const texture = textures[textureInfo.index];
    const imageIndex = resolveTextureImageIndex(texture);
    if (imageIndex === null || imageIndex < 0 || imageIndex >= slotsByImage.length) return;
    slotsByImage[imageIndex].add(slotName);
  };

  for (const material of materials) {
    if (!isPlainObject(material)) continue;
    recordTextureRef(material.normalTexture, 'normalTexture');
    recordTextureRef(material.occlusionTexture, 'occlusionTexture');
    recordTextureRef(material.emissiveTexture, 'emissiveTexture');
    if (isPlainObject(material.pbrMetallicRoughness)) {
      recordTextureRef(material.pbrMetallicRoughness.baseColorTexture, 'baseColorTexture');
      recordTextureRef(material.pbrMetallicRoughness.metallicRoughnessTexture, 'metallicRoughnessTexture');
    }
    if (isPlainObject(material.extensions)) {
      const specGloss = material.extensions.KHR_materials_pbrSpecularGlossiness;
      if (isPlainObject(specGloss)) {
        recordTextureRef(specGloss.diffuseTexture, 'diffuseTexture');
        recordTextureRef(specGloss.specularGlossinessTexture, 'specularGlossinessTexture');
      }
      const clearcoat = material.extensions.KHR_materials_clearcoat;
      if (isPlainObject(clearcoat)) {
        recordTextureRef(clearcoat.clearcoatTexture, 'clearcoatTexture');
        recordTextureRef(clearcoat.clearcoatRoughnessTexture, 'clearcoatRoughnessTexture');
        recordTextureRef(clearcoat.clearcoatNormalTexture, 'clearcoatNormalTexture');
      }
      const sheen = material.extensions.KHR_materials_sheen;
      if (isPlainObject(sheen)) {
        recordTextureRef(sheen.sheenColorTexture, 'sheenColorTexture');
        recordTextureRef(sheen.sheenRoughnessTexture, 'sheenRoughnessTexture');
      }
      const specular = material.extensions.KHR_materials_specular;
      if (isPlainObject(specular)) {
        recordTextureRef(specular.specularTexture, 'specularTexture');
        recordTextureRef(specular.specularColorTexture, 'specularColorTexture');
      }
      const transmission = material.extensions.KHR_materials_transmission;
      if (isPlainObject(transmission)) {
        recordTextureRef(transmission.transmissionTexture, 'transmissionTexture');
      }
      const volume = material.extensions.KHR_materials_volume;
      if (isPlainObject(volume)) {
        recordTextureRef(volume.thicknessTexture, 'thicknessTexture');
      }
      const iridescence = material.extensions.KHR_materials_iridescence;
      if (isPlainObject(iridescence)) {
        recordTextureRef(iridescence.iridescenceTexture, 'iridescenceTexture');
        recordTextureRef(iridescence.iridescenceThicknessTexture, 'iridescenceThicknessTexture');
      }
      const anisotropy = material.extensions.KHR_materials_anisotropy;
      if (isPlainObject(anisotropy)) {
        recordTextureRef(anisotropy.anisotropyTexture, 'anisotropyTexture');
      }
    }
  }

  return slotsByImage.map((slotSet, imageIndex) => {
    const slots = [...slotSet].sort();
    const hasColorSlot = slots.some((slot) => COLOR_SLOT_NAMES.has(slot));
    const hasDataSlot = slots.some((slot) => DATA_SLOT_NAMES.has(slot));
    const isMixedSlot = hasColorSlot && hasDataSlot;
    const slotCategory = isMixedSlot
      ? 'mixed'
      : hasDataSlot
        ? 'data'
        : hasColorSlot
          ? 'color'
          : 'unreferenced';
    return {
      imageIndex,
      slots,
      hasColorSlot,
      hasDataSlot,
      isMixedSlot,
      slotCategory,
    };
  });
}

/** 结合槽位归属和用户编码模式判定单张贴图的 KTX2 目标编解码。 */
export function selectKtx2CodecForSlot(slotInfo, codecMode = 'uastc') {
  validateKtx2CodecMode(codecMode);
  if (codecMode === 'uastc') {
    return { codec: 'uastc', reason: 'explicit-uastc', promotedToUastc: false };
  }
  if (codecMode === 'etc1s') {
    return {
      codec: 'etc1s',
      reason: slotInfo?.hasDataSlot ? 'explicit-etc1s-on-data-slot' : 'explicit-etc1s',
      promotedToUastc: false,
    };
  }
  // auto 智能分槽：数据槽及混合槽一律安全升格为 UASTC，纯颜色槽使用 ETC1S
  if (slotInfo?.isMixedSlot) {
    return { codec: 'uastc', reason: 'mixed-color-and-data-slot-promoted-to-uastc', promotedToUastc: true };
  }
  if (slotInfo?.hasDataSlot) {
    return { codec: 'uastc', reason: 'data-slot-uastc', promotedToUastc: false };
  }
  if (slotInfo?.hasColorSlot) {
    return { codec: 'etc1s', reason: 'color-slot-etc1s', promotedToUastc: false };
  }
  return { codec: 'uastc', reason: 'unreferenced-conservative-uastc', promotedToUastc: false };
}

function formatPattern(codingNames) {
  return codingNames.length === 1 ? codingNames[0] : `{${codingNames.join(',')}}`;
}

/**
 * 为 KTX2 编码和可选贴图分辨率分级生成安全、无 glob 歧义的执行规划。
 * 保持与旧版 createKtxEncodingPlan 的返回字段兼容（selected/skipped/needsAliases/pattern）。
 */
export function createTieredKtx2ExecutionPlan(textures, options = {}) {
  const codecMode = validateKtx2CodecMode(options.ktx2Codec ?? 'uastc');
  const maxTextureSize = resolveTextureTierMaxSize({
    textureTier: options.textureTier ?? null,
    maxTextureSize: options.maxTextureSize ?? null,
  });
  const pixelResampling = maxTextureSize !== null;
  const slotInfos = Array.isArray(options.slotInfos) ? options.slotInfos : [];

  const names = textures.map((texture) => texture.getName());
  const foldedNames = names.map((name) => name.toLowerCase());
  const needsAliases = new Set(foldedNames).size !== names.length
    || names.some((name) => !name || /[*?[\]{}(),!|\\]/.test(name))
    || foldedNames.some((name, index) =>
      foldedNames.some((other, otherIndex) => index !== otherIndex && other.includes(name)));

  const selected = [];
  const skipped = [];
  const warnings = [];

  for (let index = 0; index < textures.length; index += 1) {
    const texture = textures[index];
    const size = texture.getSize();
    const name = texture.getName();
    const codingName = needsAliases ? `__ktx_texture_${index}__` : name;
    const mimeType = texture.getMimeType();
    const imageBytes = texture.getImage() ?? new Uint8Array();
    const slotInfo = slotInfos[index] ?? {
      imageIndex: index,
      slots: [],
      hasColorSlot: false,
      hasDataSlot: false,
      isMixedSlot: false,
      slotCategory: 'unreferenced',
    };
    const codecDecision = selectKtx2CodecForSlot(slotInfo, codecMode);
    if (codecMode === 'etc1s' && slotInfo.hasDataSlot) {
      warnings.push(`图片 "${name || `#${index}`}" 绑定数据槽（${slotInfo.slots.join(', ')}），强制 ETC1S 可能导致法线或 PBR 通道失真，建议使用 --ktx2-codec auto。`);
    }

    let reason = null;
    let dimensionPlan = {
      targetSize: size ?? null,
      resizeLimit: null,
      needsResize: false,
      powerOfTwo: false,
      resizeReason: null,
    };
    if (!['image/png', 'image/jpeg'].includes(mimeType)) {
      reason = 'already-compressed-or-unsupported-format';
    } else if (!size || !Number.isSafeInteger(size[0]) || !Number.isSafeInteger(size[1])) {
      reason = 'unknown-dimensions';
    } else {
      dimensionPlan = computeTieredTextureDimensions(size[0], size[1], maxTextureSize);
      if (!pixelResampling && (size[0] % 4 !== 0 || size[1] % 4 !== 0)) {
        reason = 'dimensions-not-multiple-of-four';
      }
    }

    const entry = {
      index,
      name,
      codingName,
      mimeType,
      size,
      targetSize: dimensionPlan.targetSize,
      resizeLimit: dimensionPlan.resizeLimit,
      needsResize: dimensionPlan.needsResize,
      powerOfTwo: dimensionPlan.powerOfTwo,
      resizeReason: dimensionPlan.resizeReason,
      slots: slotInfo.slots,
      slotCategory: slotInfo.slotCategory,
      isMixedSlot: slotInfo.isMixedSlot,
      codec: codecDecision.codec,
      codecReason: codecDecision.reason,
      promotedToUastc: codecDecision.promotedToUastc,
      sha256: sha256(imageBytes),
    };
    if (reason) skipped.push({ ...entry, reason });
    else selected.push(entry);
  }

  assert.ok(selected.length, '没有可编码为 KTX2 的目标图片。');

  // 按前置 resize 上限分组生成 resize 步骤（严格匹配 @gltf-transform/cli fit:'inside'）
  const resizeGroups = new Map();
  for (const entry of selected) {
    if (!entry.needsResize || !entry.resizeLimit) continue;
    const [reqW, reqH] = entry.resizeLimit;
    const key = `${reqW}x${reqH}`;
    const group = resizeGroups.get(key) ?? { width: reqW, height: reqH, entries: [] };
    group.entries.push(entry);
    resizeGroups.set(key, group);
  }
  const resizeSteps = [...resizeGroups.values()].map((group) => ({
    width: group.width,
    height: group.height,
    pattern: formatPattern(group.entries.map((entry) => entry.codingName)),
    textureIndices: group.entries.map((entry) => entry.index),
    buildArgs: (input, output) => [
      'resize',
      input,
      output,
      '--width',
      String(group.width),
      '--height',
      String(group.height),
      '--pattern',
      formatPattern(group.entries.map((entry) => entry.codingName)),
    ],
  }));

  // 按目标编解码器（uastc / etc1s）与 powerOfTwo 组合分组生成编码步骤
  const encodeSteps = [];
  for (const codec of ['uastc', 'etc1s']) {
    for (const powerOfTwo of [false, true]) {
      const groupEntries = selected.filter((entry) => entry.codec === codec && entry.powerOfTwo === powerOfTwo);
      if (!groupEntries.length) continue;
      const pattern = formatPattern(groupEntries.map((entry) => entry.codingName));
      encodeSteps.push({
        codec,
        powerOfTwo,
        pattern,
        textureIndices: groupEntries.map((entry) => entry.index),
        buildArgs: (input, output) => {
          const base = codec === 'uastc'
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
    codecMode,
    maxTextureSize,
    pixelResampling,
    selected,
    skipped,
    needsAliases,
    pattern: formatPattern(selected.map((entry) => entry.codingName)),
    resizeSteps,
    encodeSteps,
    warnings,
  };
}

function collectGeometryBufferViewIndices(json) {
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  const geometryViews = new Set();
  const addAccessorViews = (accessorIndex) => {
    if (!Number.isSafeInteger(accessorIndex)) return;
    const accessor = accessors[accessorIndex];
    if (!isPlainObject(accessor)) return;
    if (Number.isSafeInteger(accessor.bufferView)) geometryViews.add(accessor.bufferView);
    if (isPlainObject(accessor.sparse)) {
      if (Number.isSafeInteger(accessor.sparse.indices?.bufferView)) geometryViews.add(accessor.sparse.indices.bufferView);
      if (Number.isSafeInteger(accessor.sparse.values?.bufferView)) geometryViews.add(accessor.sparse.values.bufferView);
    }
  };
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      for (const accessorIndex of Object.values(primitive.attributes ?? {})) {
        addAccessorViews(accessorIndex);
      }
      addAccessorViews(primitive.indices);
      for (const target of primitive.targets ?? []) {
        for (const accessorIndex of Object.values(target ?? {})) {
          addAccessorViews(accessorIndex);
        }
      }
      const dracoView = primitive.extensions?.KHR_draco_mesh_compression?.bufferView;
      if (Number.isSafeInteger(dracoView)) geometryViews.add(dracoView);
    }
  }
  return geometryViews;
}

function readViewByteRange(json, binary, viewIndex) {
  const view = json.bufferViews?.[viewIndex];
  if (!isPlainObject(view)) return null;
  if (view.extensions?.EXT_meshopt_compression) {
    const ext = view.extensions.EXT_meshopt_compression;
    const offset = ext.byteOffset ?? 0;
    const length = ext.byteLength ?? 0;
    if (offset >= 0 && length >= 0 && offset + length <= binary.length) {
      return { offset, length, bytes: binary.subarray(offset, offset + length), compressed: true };
    }
    return { offset: 0, length, bytes: Buffer.alloc(0), compressed: true };
  }
  const offset = view.byteOffset ?? 0;
  const length = view.byteLength ?? 0;
  if (offset < 0 || length < 0 || offset + length > binary.length) return null;
  return { offset, length, bytes: binary.subarray(offset, offset + length), compressed: false };
}

function measureUniqueByteSpan(ranges) {
  const valid = ranges
    .filter((range) => range && range.length > 0)
    .map((range) => [range.offset, range.offset + range.length])
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let total = 0;
  let currentStart = -1;
  let currentEnd = -1;
  for (const [start, end] of valid) {
    if (start > currentEnd) {
      if (currentEnd > currentStart) total += currentEnd - currentStart;
      currentStart = start;
      currentEnd = end;
    } else if (end > currentEnd) {
      currentEnd = end;
    }
  }
  if (currentEnd > currentStart) total += currentEnd - currentStart;
  return total;
}

function readGlbForPlanning(input) {
  const bytes = Buffer.from(input);
  // 若有额外扩展/多 buffer（如已 Meshopt 压缩），放宽 readModelGlb 的单 buffer 限制
  assert.ok(bytes.length >= 20 && bytes.readUInt32LE(0) === 0x46546c67, '输入不是完整 GLB。');
  assert.equal(bytes.readUInt32LE(4), 2, '只支持 glTF 2.0 GLB。');
  assert.equal(bytes.readUInt32LE(8), bytes.length, 'GLB 文件长度不匹配。');
  const jsonLength = bytes.readUInt32LE(12);
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a, 'GLB 首块必须为 JSON。');
  assert.ok(20 + jsonLength <= bytes.length, 'GLB JSON 块越界。');
  const json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + jsonLength)));
  let binary = Buffer.alloc(0);
  let binChunkBytes = 0;
  if (20 + jsonLength + 8 <= bytes.length) {
    binChunkBytes = bytes.readUInt32LE(20 + jsonLength);
    const binType = bytes.readUInt32LE(24 + jsonLength);
    if (binType === 0x004e4942 && 28 + jsonLength + binChunkBytes <= bytes.length) {
      binary = bytes.subarray(28 + jsonLength, 28 + jsonLength + binChunkBytes);
    }
  }
  return { bytes, json, binary, jsonChunkBytes: jsonLength, binChunkBytes };
}

/**
 * 零外部依赖只读诊断与优化规划：解析任意 GLB，统计图片/几何占比、贴图分槽与分辨率分级方案，
 * 并输出 P1 KTX2 / P2 Meshopt 无损 / P2 Draco 档位 B 的推荐路线。
 */
export function analyzeGlbOptimizationPlan(input, options = {}) {
  const codecMode = validateKtx2CodecMode(options.ktx2Codec ?? 'auto');
  const maxTextureSize = resolveTextureTierMaxSize({
    textureTier: options.textureTier ?? null,
    maxTextureSize: options.maxTextureSize ?? null,
  });
  const minGeometryRatio = options.minGeometryRatio ?? DEFAULT_GEOMETRY_RATIO_THRESHOLD;
  assert.ok(
    typeof minGeometryRatio === 'number' && Number.isFinite(minGeometryRatio) && minGeometryRatio >= 0 && minGeometryRatio <= 1,
    '--min-geometry-ratio 必须在 0 到 1 之间。',
  );

  let parsed;
  try {
    const strict = readModelGlb(input);
    const bytes = Buffer.from(input);
    const jsonChunkBytes = bytes.readUInt32LE(12);
    parsed = {
      bytes,
      json: strict.json,
      binary: strict.binary,
      jsonChunkBytes,
      binChunkBytes: strict.binary.length,
    };
  } catch {
    parsed = readGlbForPlanning(input);
  }

  const { bytes, json, binary, jsonChunkBytes, binChunkBytes } = parsed;
  const fileBytes = bytes.length;
  const slotInfos = classifyGlbTextureSlots(json);
  const imageViewIndices = new Set();
  const imageRanges = [];
  const textures = [];

  for (let imageIndex = 0; imageIndex < (json.images?.length ?? 0); imageIndex += 1) {
    const image = json.images[imageIndex];
    const slotInfo = slotInfos[imageIndex];
    const codecDecision = selectKtx2CodecForSlot(slotInfo, codecMode);
    let imageBytes = 0;
    let width = null;
    let height = null;
    let mimeType = image?.mimeType ?? '';
    if (Number.isSafeInteger(image?.bufferView)) {
      imageViewIndices.add(image.bufferView);
      const range = readViewByteRange(json, binary, image.bufferView);
      if (range) {
        imageBytes = range.length;
        imageRanges.push(range);
        const dim = inspectImageDimensions(range.bytes, mimeType);
        width = dim.width;
        height = dim.height;
        mimeType = mimeType || dim.detectedMimeType;
      }
    }
    const dimensionPlan = computeTieredTextureDimensions(width, height, maxTextureSize);
    const isPngOrJpeg = ['image/png', 'image/jpeg'].includes(mimeType);
    const targetPixels = dimensionPlan.targetSize ? dimensionPlan.targetSize[0] * dimensionPlan.targetSize[1] : null;
    const originalPixels = width && height ? width * height : null;
    const pixelSavingsRatio = originalPixels && targetPixels
      ? Number((1 - targetPixels / originalPixels).toFixed(4))
      : 0;

    let skipReason = null;
    if (image?.uri && !String(image.uri).startsWith('data:')) {
      skipReason = 'external-uri';
    } else if (!isPngOrJpeg) {
      skipReason = mimeType === 'image/ktx2' ? 'already-ktx2' : 'unsupported-image-format';
    } else if (width === null || height === null) {
      skipReason = 'unknown-dimensions';
    } else if (maxTextureSize === null && (width % 4 !== 0 || height % 4 !== 0)) {
      skipReason = 'dimensions-not-multiple-of-four';
    }

    textures.push({
      imageIndex,
      name: image?.name ?? '',
      mimeType: mimeType || 'unknown',
      bytes: imageBytes,
      width,
      height,
      slots: slotInfo.slots,
      slotCategory: slotInfo.slotCategory,
      isMixedSlot: slotInfo.isMixedSlot,
      recommendedCodec: skipReason ? null : codecDecision.codec,
      codecReason: skipReason ? null : codecDecision.reason,
      promotedToUastc: !skipReason && codecDecision.promotedToUastc,
      targetSize: dimensionPlan.targetSize,
      needsResize: dimensionPlan.needsResize,
      powerOfTwo: dimensionPlan.powerOfTwo,
      resizeReason: dimensionPlan.resizeReason,
      pixelSavingsRatio,
      eligibleForKtx2: skipReason === null,
      skipReason,
    });
  }

  const geometryViewIndices = collectGeometryBufferViewIndices(json);
  const geometryRanges = [...geometryViewIndices]
    .filter((viewIndex) => !imageViewIndices.has(viewIndex))
    .map((viewIndex) => readViewByteRange(json, binary, viewIndex));

  const imageBytesTotal = measureUniqueByteSpan(imageRanges);
  const geometryBytesTotal = measureUniqueByteSpan(geometryRanges);
  const otherBinaryBytes = Math.max(0, binChunkBytes - imageBytesTotal - geometryBytesTotal);
  const ratio = (part) => (fileBytes > 0 ? Number((part / fileBytes).toFixed(4)) : 0);
  const imageRatio = ratio(imageBytesTotal);
  const geometryRatio = ratio(geometryBytesTotal);
  const otherBinaryRatio = ratio(otherBinaryBytes);

  let primitiveCount = 0;
  let triangleCount = 0;
  let dracoPrimitiveCount = 0;
  let morphTargetPrimitiveCount = 0;
  let nonTrianglePrimitiveCount = 0;
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];

  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      primitiveCount += 1;
      const mode = primitive.mode ?? 4;
      if (mode !== 4) nonTrianglePrimitiveCount += 1;
      if (primitive.extensions?.KHR_draco_mesh_compression) dracoPrimitiveCount += 1;
      if (Array.isArray(primitive.targets) && primitive.targets.length > 0) morphTargetPrimitiveCount += 1;
      if (mode === 4) {
        const indexAccessor = Number.isSafeInteger(primitive.indices) ? accessors[primitive.indices] : null;
        const posAccessor = Number.isSafeInteger(primitive.attributes?.POSITION) ? accessors[primitive.attributes.POSITION] : null;
        if (indexAccessor?.count) triangleCount += Math.floor(indexAccessor.count / 3);
        else if (posAccessor?.count) triangleCount += Math.floor(posAccessor.count / 3);
      }
    }
  }
  const meshoptViewCount = (json.bufferViews ?? []).filter((view) => Boolean(view?.extensions?.EXT_meshopt_compression)).length;
  const extensionsUsed = Array.isArray(json.extensionsUsed) ? [...json.extensionsUsed] : [];
  const extensionsRequired = Array.isArray(json.extensionsRequired) ? [...json.extensionsRequired] : [];

  const eligibleKtx2Textures = textures.filter((item) => item.eligibleForKtx2);
  const uastcCount = eligibleKtx2Textures.filter((item) => item.recommendedCodec === 'uastc').length;
  const etc1sCount = eligibleKtx2Textures.filter((item) => item.recommendedCodec === 'etc1s').length;
  const resizeCount = eligibleKtx2Textures.filter((item) => item.needsResize || item.powerOfTwo).length;
  const powerOfTwoCount = eligibleKtx2Textures.filter((item) => item.powerOfTwo).length;
  const hasUncompressedTriangleGeometry = primitiveCount > dracoPrimitiveCount + nonTrianglePrimitiveCount + morphTargetPrimitiveCount
    && meshoptViewCount === 0;

  const p1Applicable = eligibleKtx2Textures.length > 0;
  const p2MeshoptApplicable = geometryBytesTotal > 0 && meshoptViewCount === 0 && dracoPrimitiveCount === 0;
  const p2DracoApplicable = hasUncompressedTriangleGeometry && geometryRatio >= minGeometryRatio;

  let primaryRoute = 'already-optimized-or-minimal';
  if (p1Applicable && imageRatio >= 0.45) {
    primaryRoute = 'p1-ktx2';
  } else if (p2DracoApplicable && triangleCount >= 5000) {
    primaryRoute = 'p2-draco-tier-b';
  } else if (p2MeshoptApplicable && geometryRatio >= 0.2) {
    primaryRoute = 'p2-meshopt-lossless';
  } else if (p1Applicable) {
    primaryRoute = 'p1-ktx2';
  } else if (p2DracoApplicable) {
    primaryRoute = 'p2-draco-tier-b';
  } else if (p2MeshoptApplicable) {
    primaryRoute = 'p2-meshopt-lossless';
  }

  const tierFlag = options.textureTier
    ? ` --texture-tier ${options.textureTier}`
    : maxTextureSize
      ? ` --max-texture-size ${maxTextureSize}`
      : '';

  let spatialChunkRecommendation;
  try {
    const chunkPlan = analyzeEnvironmentSpatialChunkPlan(bytes);
    const { buckets: _buckets, ...summary } = chunkPlan;
    spatialChunkRecommendation = {
      ...summary,
      suggestedCommand: `npm run optimize:environment-glb -- "<input.glb>" "<output.chunked.glb>" --mode env-spatial-chunk --chunk-size ${summary.chunkSizeMeters}`,
    };
  } catch (error) {
    spatialChunkRecommendation = {
      available: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  return {
    status: 'PLAN_ONLY',
    generatedAt: new Date().toISOString(),
    sourceUnchanged: true,
    fileBytes,
    sha256: sha256(bytes),
    jsonChunkBytes,
    binChunkBytes,
    extensionsUsed,
    extensionsRequired,
    byteBreakdown: {
      imageBytes: imageBytesTotal,
      imageRatio,
      geometryBytes: geometryBytesTotal,
      geometryRatio,
      otherBinaryBytes,
      otherBinaryRatio,
    },
    meshSummary: {
      meshCount: (json.meshes ?? []).length,
      primitiveCount,
      triangleCount,
      dracoPrimitiveCount,
      meshoptViewCount,
      morphTargetPrimitiveCount,
      nonTrianglePrimitiveCount,
      hasAnimations: Boolean(json.animations?.length),
      hasSkins: Boolean(json.skins?.length),
    },
    texturePlan: {
      codecMode,
      maxTextureSize,
      pixelResampling: maxTextureSize !== null,
      totalImages: textures.length,
      eligibleForKtx2Count: eligibleKtx2Textures.length,
      uastcCount,
      etc1sCount,
      resizeCount,
      powerOfTwoCount,
      textures,
    },
    recommendations: {
      primaryRoute,
      routes: {
        p1Ktx2: {
          applicable: p1Applicable,
          priority: imageRatio >= 0.45 && p1Applicable ? 'P1-primary' : p1Applicable ? 'P1-secondary' : 'not-needed',
          reason: p1Applicable
            ? `内嵌贴图占总文件 ${(imageRatio * 100).toFixed(1)}%（${eligibleKtx2Textures.length} 张可转 KTX2：UASTC ${uastcCount} / ETC1S ${etc1sCount}，分级缩放 ${resizeCount} 张）。`
            : '没有可编码为 KTX2 的内嵌 PNG/JPEG 贴图。',
          suggestedCommand: `npm run optimize:environment-glb -- "<input.glb>" "<output.ktx2.glb>" --mode ktx2 --ktx2-codec ${codecMode}${tierFlag}`,
        },
        p2MeshoptLossless: {
          applicable: p2MeshoptApplicable,
          priority: p2MeshoptApplicable ? 'P2-lossless' : 'not-needed',
          reason: p2MeshoptApplicable
            ? `几何数据占 ${(geometryRatio * 100).toFixed(1)}%，适合无量化无损 EXT_meshopt_compression（配合 DIST gzip/br 侧车保持精确顶点字节）。`
            : '模型不含未压缩几何或已启用 Draco/Meshopt 压缩。',
          suggestedCommand: 'npm run optimize:environment-glb -- "<input.glb>" "<output.meshopt.glb>" --mode model-meshopt-lossless',
        },
        p2DracoTierB: {
          applicable: p2DracoApplicable,
          priority: p2DracoApplicable ? 'P2-tier-b-opt-in' : 'skipped-by-guard',
          reason: p2DracoApplicable
            ? `几何占 ${(geometryRatio * 100).toFixed(1)}%（>= 门槛 ${(minGeometryRatio * 100).toFixed(0)}%），可按需启用 Draco 档位 B（有损量化，需精度回验与视觉验收）。`
            : geometryRatio < minGeometryRatio
              ? `几何占比仅 ${(geometryRatio * 100).toFixed(1)}%（低于门槛 ${(minGeometryRatio * 100).toFixed(0)}%），贴图主导不建议盲目有损压缩几何，优先走 P1 KTX2。`
              : '没有可安全启用 Draco 的未压缩三角图元（可能已压缩或含 Morph Targets）。',
          suggestedCommand: 'npm run optimize:environment-glb -- "<input.glb>" "<output.draco.glb>" --mode model-draco',
        },
      },
    },
    spatialChunkRecommendation,
  };
}
