import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { assertModelSemanticsUnchanged, optimizeModelBufferViews, readModelGlb } from './lib/phase2AssetSemantics.mjs';
import {
  analyzeGlbOptimizationPlan,
  classifyGlbTextureSlots,
  createTieredKtx2ExecutionPlan,
  resolveTextureTierMaxSize,
  validateKtx2CodecMode,
  validateMaxTextureSize,
} from './lib/phase2TextureTiering.mjs';
import {
  DEFAULT_SPATIAL_CHUNK_SIZE_METERS,
  optimizeEnvironmentSpatialChunks,
  validateSpatialChunkSize,
  verifySpatialChunkOutput,
} from './lib/phase2EnvironmentSpatialChunk.mjs';
import {
  consolidateGlbMaterials,
  verifyMaterialConsolidationOutput,
} from './lib/phase2MaterialConsolidation.mjs';
import {
  DEFAULT_DRACO_OPTIONS,
  loadBuiltinDracoCodecs,
  normalizeDracoOptions,
  optimizePhase2DracoTierB,
  verifyDracoGlbOutput,
} from './lib/phase2DracoTierB.mjs';

const CLI_VERSION = '4.4.2';
const VALID_MODES = ['dedup', 'ktx2', 'model-lossless', 'model-meshopt-lossless', 'model-draco', 'env-spatial-chunk', 'env-material-consolidate'];
const require = createRequire(import.meta.url);

function parseIntegerOption(raw, label) {
  assert.ok(typeof raw === 'string' && /^-?\d+$/.test(raw.trim()), `${label} 必须为整数。`);
  return Number(raw.trim());
}

function parseNumberOption(raw, label) {
  assert.ok(typeof raw === 'string' && raw.trim() !== '', `${label} 必须为数字。`);
  const parsed = Number(raw.trim());
  assert.ok(Number.isFinite(parsed), `${label} 必须为有限数字。`);
  return parsed;
}

export function parseOptions(args) {
  const positional = [];
  let mode = 'dedup';
  let planOnly = false;
  let reportOverride = null;
  let ktx2Codec = null;
  let textureTier = null;
  let maxTextureSize = null;
  let dracoPositionBits = null;
  let dracoNormalBits = null;
  let dracoTexcoordBits = null;
  let dracoColorBits = null;
  let dracoGenericBits = null;
  let dracoEncodeSpeed = null;
  let dracoDecodeSpeed = null;
  let minGeometryRatio = null;
  let maxPositionError = null;
  let forceDraco = false;
  let chunkSizeMeters = DEFAULT_SPATIAL_CHUNK_SIZE_METERS;
  let bakeSolidColors = false;
  let spatialChunk = false;

  const readValue = (argument, index, flag) => {
    if (argument === flag) {
      assert.ok(index + 1 < args.length, `参数 ${flag} 缺少取值。`);
      return { value: args[index + 1], nextIndex: index + 1 };
    }
    return { value: argument.slice(flag.length + 1), nextIndex: index };
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--mode' || argument.startsWith('--mode=')) {
      const read = readValue(argument, index, '--mode');
      mode = read.value;
      index = read.nextIndex;
    } else if (argument === '--plan-only') {
      planOnly = true;
    } else if (argument === '--report' || argument.startsWith('--report=')) {
      const read = readValue(argument, index, '--report');
      reportOverride = path.resolve(read.value);
      index = read.nextIndex;
    } else if (argument === '--ktx2-codec' || argument.startsWith('--ktx2-codec=')) {
      const read = readValue(argument, index, '--ktx2-codec');
      ktx2Codec = validateKtx2CodecMode(read.value);
      index = read.nextIndex;
    } else if (argument === '--texture-tier' || argument.startsWith('--texture-tier=')) {
      const read = readValue(argument, index, '--texture-tier');
      textureTier = read.value;
      index = read.nextIndex;
    } else if (argument === '--max-texture-size' || argument.startsWith('--max-texture-size=')) {
      const read = readValue(argument, index, '--max-texture-size');
      maxTextureSize = validateMaxTextureSize(read.value);
      index = read.nextIndex;
    } else if (argument === '--draco-position-bits' || argument.startsWith('--draco-position-bits=')) {
      const read = readValue(argument, index, '--draco-position-bits');
      dracoPositionBits = parseIntegerOption(read.value, '--draco-position-bits');
      index = read.nextIndex;
    } else if (argument === '--draco-normal-bits' || argument.startsWith('--draco-normal-bits=')) {
      const read = readValue(argument, index, '--draco-normal-bits');
      dracoNormalBits = parseIntegerOption(read.value, '--draco-normal-bits');
      index = read.nextIndex;
    } else if (argument === '--draco-texcoord-bits' || argument.startsWith('--draco-texcoord-bits=')) {
      const read = readValue(argument, index, '--draco-texcoord-bits');
      dracoTexcoordBits = parseIntegerOption(read.value, '--draco-texcoord-bits');
      index = read.nextIndex;
    } else if (argument === '--draco-color-bits' || argument.startsWith('--draco-color-bits=')) {
      const read = readValue(argument, index, '--draco-color-bits');
      dracoColorBits = parseIntegerOption(read.value, '--draco-color-bits');
      index = read.nextIndex;
    } else if (argument === '--draco-generic-bits' || argument.startsWith('--draco-generic-bits=')) {
      const read = readValue(argument, index, '--draco-generic-bits');
      dracoGenericBits = parseIntegerOption(read.value, '--draco-generic-bits');
      index = read.nextIndex;
    } else if (argument === '--draco-encode-speed' || argument.startsWith('--draco-encode-speed=')) {
      const read = readValue(argument, index, '--draco-encode-speed');
      dracoEncodeSpeed = parseIntegerOption(read.value, '--draco-encode-speed');
      index = read.nextIndex;
    } else if (argument === '--draco-decode-speed' || argument.startsWith('--draco-decode-speed=')) {
      const read = readValue(argument, index, '--draco-decode-speed');
      dracoDecodeSpeed = parseIntegerOption(read.value, '--draco-decode-speed');
      index = read.nextIndex;
    } else if (argument === '--min-geometry-ratio' || argument.startsWith('--min-geometry-ratio=')) {
      const read = readValue(argument, index, '--min-geometry-ratio');
      minGeometryRatio = parseNumberOption(read.value, '--min-geometry-ratio');
      index = read.nextIndex;
    } else if (argument === '--max-position-error' || argument.startsWith('--max-position-error=')) {
      const read = readValue(argument, index, '--max-position-error');
      maxPositionError = parseNumberOption(read.value, '--max-position-error');
      index = read.nextIndex;
    } else if (argument === '--force-draco') {
      forceDraco = true;
    } else if (argument === '--chunk-size' || argument.startsWith('--chunk-size=')) {
      const read = readValue(argument, index, '--chunk-size');
      chunkSizeMeters = validateSpatialChunkSize(read.value);
      index = read.nextIndex;
    } else if (argument === '--bake-solid-colors') {
      bakeSolidColors = true;
    } else if (argument === '--spatial-chunk') {
      spatialChunk = true;
    } else if (argument.startsWith('-')) {
      throw new Error(`未知参数：${argument}`);
    } else {
      positional.push(argument);
    }
  }

  assert.ok(
    VALID_MODES.includes(mode),
    '--mode 必须为 dedup、ktx2、model-lossless、model-meshopt-lossless、model-draco、env-spatial-chunk 或 env-material-consolidate。',
  );
  const resolvedMaxTextureSize = resolveTextureTierMaxSize({ textureTier, maxTextureSize });
  const dracoOptions = normalizeDracoOptions({
    positionBits: dracoPositionBits,
    normalBits: dracoNormalBits,
    texcoordBits: dracoTexcoordBits,
    colorBits: dracoColorBits,
    genericBits: dracoGenericBits,
    encodeSpeed: dracoEncodeSpeed,
    decodeSpeed: dracoDecodeSpeed,
    minGeometryRatio,
    maxPositionError,
    forceDraco,
  });

  if (planOnly) {
    assert.ok(
      positional.length === 1 || positional.length === 2,
      '用法：node scripts/optimize-environment-glb.mjs <input.glb> --plan-only [--ktx2-codec auto|uastc|etc1s] [--texture-tier high|medium|low] [--max-texture-size <px>] [--report <plan.json>]',
    );
    const input = path.resolve(positional[0]);
    assert.ok(/\.glb$/i.test(input), '输入必须为 .glb 文件。');
    const output = positional[1] ? path.resolve(positional[1]) : null;
    if (output) assert.notEqual(input.toLowerCase(), output.toLowerCase(), '输入输出不能是同一路径。');
    return {
      input,
      output,
      mode,
      planOnly: true,
      reportPath: reportOverride ?? (output ? `${output}.report.json` : null),
      ktx2Codec: ktx2Codec ?? 'auto',
      textureTier,
      maxTextureSize: resolvedMaxTextureSize,
      draco: dracoOptions,
      chunkSizeMeters,
      bakeSolidColors,
      spatialChunk,
    };
  }

  assert.equal(
    positional.length,
    2,
    '用法：node scripts/optimize-environment-glb.mjs <input.glb> <output.glb> [--mode dedup|ktx2|model-lossless|model-meshopt-lossless|model-draco|env-spatial-chunk|env-material-consolidate]',
  );
  const [input, output] = positional.map((item) => path.resolve(item));
  assert.ok(/\.glb$/i.test(input) && /\.glb$/i.test(output), '输入和输出必须为 .glb 文件。');
  assert.notEqual(input.toLowerCase(), output.toLowerCase(), '输入输出不能是同一路径。');
  return {
    input,
    output,
    mode,
    planOnly: false,
    reportPath: reportOverride ?? `${output}.report.json`,
    ktx2Codec: ktx2Codec ?? 'uastc',
    textureTier,
    maxTextureSize: resolvedMaxTextureSize,
    draco: dracoOptions,
    chunkSizeMeters,
    bakeSolidColors,
    spatialChunk,
  };
}

/** 拒绝任何已存在的输出，包括符号链接和目录；CLI 永远只写专属暂存目录。 */
export async function validatePaths(options) {
  const input = await realpath(options.input);
  assert.ok((await lstat(input)).isFile(), '输入必须是普通 GLB 文件。');
  const destinations = [options.output, options.reportPath].filter(Boolean);
  for (const destination of destinations) {
    try { await lstat(destination); }
    catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    throw new Error(`拒绝覆盖已存在的文件或目录：${destination}`);
  }
  if (options.output) {
    assert.notEqual(input.toLowerCase(), options.output.toLowerCase(), '输入输出不能指向同一文件。');
  }
}

export function conversionArguments(mode, input, output, options = {}) {
  assert.ok(['dedup', 'ktx2'].includes(mode), '转换模式必须为 dedup 或 ktx2。');
  if (mode === 'dedup') {
    return ['dedup', input, output, '--accessors', 'false', '--materials', 'false', '--meshes', 'false', '--skins', 'false', '--textures', 'true'];
  }
  const codec = options.ktx2Codec ?? 'uastc';
  if (codec === 'etc1s') {
    return ['etc1s', input, output, '--quality', '128', '--compression', '1', '--jobs', '2'];
  }
  // 默认 UASTC：不传 --slots 过滤器，覆盖 baseColor、normal、metallicRoughness 及其它材质贴图。
  // 不开启 RDO；保持 quality 2，通过较低 Zstd 级别控制离线处理成本。
  return ['uastc', input, output, '--level', '2', '--zstd', '5', '--jobs', '2'];
}

/** KHR_texture_basisu 要求4倍数尺寸；默认不隐式重采样，显式传 maxTextureSize/textureTier 时按分级对齐。 */
export function createKtxEncodingPlan(textures, options = {}) {
  return createTieredKtx2ExecutionPlan(textures, options);
}

/** 只复用已安装或已缓存的固定版本；不隐式联网下载工具。 */
export async function resolveToolchain(environment = process.env) {
  const explicit = environment.ZENDING_GLTF_TRANSFORM_CLI;
  const candidates = [];
  if (explicit) {
    const resolved = path.resolve(explicit);
    candidates.push((await lstat(resolved)).isDirectory() ? path.join(resolved, 'bin', 'cli.js') : resolved);
  } else {
    try { candidates.push(require.resolve('@gltf-transform/cli')); } catch { /* 本地未安装时检查现有缓存。 */ }
    const cacheRoots = new Set([
      environment.npm_config_cache,
      environment.LOCALAPPDATA && path.join(environment.LOCALAPPDATA, 'npm-cache'),
      path.join(homedir(), '.npm'),
    ].filter(Boolean));
    for (const cache of cacheRoots) {
      const npxRoot = path.join(cache, '_npx');
      const entries = await readdir(npxRoot, { withFileTypes: true }).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of entries.filter((item) => item.isDirectory())) {
        candidates.push(path.join(npxRoot, entry.name, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js'));
      }
    }
  }
  for (const candidate of candidates) {
    const packageRoot = path.resolve(path.dirname(candidate), '..');
    try {
      const metadata = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
      if (metadata.name !== '@gltf-transform/cli' || metadata.version !== CLI_VERSION) {
        if (explicit) throw new Error(`必须使用 @gltf-transform/cli ${CLI_VERSION}，当前为 ${metadata.name}@${metadata.version}。`);
        continue;
      }
      const cliPath = path.join(packageRoot, 'bin', 'cli.js');
      await lstat(cliPath);
      return { packageRoot, cliPath, version: metadata.version };
    } catch (error) {
      if (error.code === 'ENOENT' && !explicit) continue;
      throw error;
    }
  }
  throw new Error(`找不到已安装的 @gltf-transform/cli ${CLI_VERSION}。请显式准备该版本，并用 ZENDING_GLTF_TRANSFORM_CLI 指向其 bin/cli.js 或包目录。`);
}

async function createIO(toolchain) {
  const toolRequire = createRequire(path.join(toolchain.packageRoot, 'package.json'));
  const load = (name) => import(pathToFileURL(toolRequire.resolve(name)).href);
  const [core, extensions, dracoModule, meshopt] = await Promise.all([
    load('@gltf-transform/core'), load('@gltf-transform/extensions'), load('draco3dgltf'), load('meshoptimizer'),
  ]);
  const draco = dracoModule.default ?? dracoModule;
  await Promise.all([meshopt.MeshoptDecoder.ready, meshopt.MeshoptEncoder.ready]);
  const io = new core.NodeIO().registerExtensions(extensions.ALL_EXTENSIONS).registerDependencies({
    'draco3d.decoder': await draco.createDecoderModule(), 'draco3d.encoder': await draco.createEncoderModule(),
    'meshopt.decoder': meshopt.MeshoptDecoder, 'meshopt.encoder': meshopt.MeshoptEncoder,
  });
  return { io, supportedExtensions: new Set(extensions.ALL_EXTENSIONS.map((extension) => extension.EXTENSION_NAME)) };
}

function glbJson(bytes) {
  assert.ok(bytes.length >= 20 && bytes.readUInt32LE(0) === 0x46546c67, '输入不是 GLB。');
  assert.equal(bytes.readUInt32LE(4), 2, '只支持 glTF 2.0 GLB。');
  assert.equal(bytes.readUInt32LE(8), bytes.length, 'GLB 文件长度不匹配。');
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a, 'GLB 首块必须为 JSON。');
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
}

/** 单文件输入禁止外部资源，避免 CLI 读入网络或在输出旁生成意外的附属文件。 */
export function validateDocumentJson(json, supportedExtensions) {
  for (const resource of [...(json.images ?? []), ...(json.buffers ?? [])]) {
    assert.ok(!resource.uri || resource.uri.startsWith('data:'), '只支持资源内嵌的 GLB；请先封装外部图片或 buffer。');
  }
  for (const extension of json.extensionsUsed ?? []) {
    assert.ok(supportedExtensions.has(extension), `不支持的扩展 ${extension}，拒绝可能丢失语义的转换。`);
  }
}

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function without(object, keys) { return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key))); }

/** 在相同 NodeIO 规范化后比较语义，忽略存储偏移与图片别名，保留所有模型及材质参数。 */
export async function semanticSnapshot(io, document, mode, snapshotOptions = {}) {
  const root = document.getRoot();
  const json = (await io.writeJSON(document)).json;
  const ignoreImageDimensions = Boolean(snapshotOptions.ignoreImageDimensions);
  const images = root.listTextures().map((texture) => ({
    ...(ignoreImageDimensions ? {} : { size: texture.getSize() }),
    extras: texture.getExtras(),
    ...(mode === 'dedup' ? { mimeType: texture.getMimeType(), sha256: digest(texture.getImage() ?? new Uint8Array()) } : {}),
  }));
  const textureBindings = (json.textures ?? []).map((texture) => {
    const source = texture.source ?? texture.extensions?.KHR_texture_basisu?.source;
    return {
      ...without(texture, ['source', 'sampler', 'extensions', 'name']),
      image: images[source], sampler: json.samplers?.[texture.sampler] ?? {},
      extensions: without(texture.extensions ?? {}, ['KHR_texture_basisu']),
    };
  });
  const replaceTextureBindings = (value, key = '') => {
    if (Array.isArray(value)) return value.map((item) => replaceTextureBindings(item));
    if (!value || typeof value !== 'object') return value;
    const mapped = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, replaceTextureBindings(item, name)]));
    if (/Texture$/.test(key) && typeof value.index === 'number') mapped.index = textureBindings[value.index];
    return mapped;
  };
  const normalized = replaceTextureBindings(without(json, ['buffers', 'bufferViews', 'images', 'textures', 'samplers', 'accessors']));
  normalized.extensionsUsed = (normalized.extensionsUsed ?? []).filter((name) => name !== 'KHR_texture_basisu');
  normalized.extensionsRequired = (normalized.extensionsRequired ?? []).filter((name) => name !== 'KHR_texture_basisu');
  const accessorSignatures = new Map(root.listAccessors().map((accessor) => {
    const array = accessor.getArray();
    return [accessor, {
      name: accessor.getName(), extras: accessor.getExtras(), type: accessor.getType(),
      componentType: accessor.getComponentType(), normalized: accessor.getNormalized(), count: accessor.getCount(),
      sha256: array ? digest(new Uint8Array(array.buffer, array.byteOffset, array.byteLength)) : null,
    }];
  }));
  // CLI 会按存储用途重排 accessor；必须比较每个实际引用的数据，不能只排序哈希集合。
  const attributes = (primitive) => Object.fromEntries(primitive.listSemantics().map((semantic) => [
    semantic, accessorSignatures.get(primitive.getAttribute(semantic)),
  ]));
  root.listMeshes().forEach((mesh, meshIndex) => mesh.listPrimitives().forEach((primitive, primitiveIndex) => {
    const definition = normalized.meshes[meshIndex].primitives[primitiveIndex];
    definition.attributes = attributes(primitive);
    if (primitive.getIndices()) definition.indices = accessorSignatures.get(primitive.getIndices());
    if (primitive.listTargets().length) definition.targets = primitive.listTargets().map(attributes);
  }));
  root.listSkins().forEach((skin, index) => {
    if (skin.getInverseBindMatrices()) normalized.skins[index].inverseBindMatrices = accessorSignatures.get(skin.getInverseBindMatrices());
  });
  root.listAnimations().forEach((animation, index) => animation.listSamplers().forEach((sampler, samplerIndex) => {
    const definition = normalized.animations[index].samplers[samplerIndex];
    definition.input = accessorSignatures.get(sampler.getInput());
    definition.output = accessorSignatures.get(sampler.getOutput());
  }));
  root.listNodes().forEach((node, index) => {
    const instancing = node.getExtension('EXT_mesh_gpu_instancing');
    if (instancing) normalized.nodes[index].extensions.EXT_mesh_gpu_instancing.attributes = attributes(instancing);
  });
  normalized.accessors = [...accessorSignatures.values()].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  // 编码器可重写压缩块 offsets，但不能改变解码后的顶点、索引或动画数据。
  for (const mesh of normalized.meshes ?? []) for (const primitive of mesh.primitives ?? []) {
    if (primitive.extensions?.KHR_draco_mesh_compression) {
      primitive.extensions = without(primitive.extensions, ['KHR_draco_mesh_compression']);
      if (!Object.keys(primitive.extensions).length) delete primitive.extensions;
    }
  }
  return normalized;
}

export function assertSemanticsUnchanged(before, after) {
  try { assert.deepEqual(after, before); }
  catch {
    const firstDifference = (left, right, location = 'scene') => {
      if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return location;
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (!isDeepStrictEqual(left[key], right[key])) return firstDifference(left[key], right[key], `${location}.${key}`);
      }
      return location;
    };
    throw new Error(`转换改变了几何数据、模型结构、动画或材质纹理参数（首个差异 ${firstDifference(before, after)}），拒绝生成输出；请保留原资产。`);
  }
}

function assetStatistics(bytes, document) {
  const textures = document.getRoot().listTextures();
  let totalPixels = 0;
  let imagesWithUnknownDimensions = 0;
  for (const texture of textures) {
    const size = texture.getSize();
    if (size) totalPixels += size[0] * size[1];
    else imagesWithUnknownDimensions += 1;
  }
  return { bytes: bytes.length, sha256: digest(bytes), imageCount: textures.length, totalPixels, imagesWithUnknownDimensions };
}

async function runCommand(command, args, capture = false) {
  return new Promise((resolve, reject) => {
    // 参数独立传递，禁止 shell=true，路径中的空格或 shell 元字符不作为命令执行。
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let output = '';
    if (capture) {
      const append = (chunk) => { output = (output + chunk.toString()).slice(-8_192); };
      child.stdout.on('data', append);
      child.stderr.on('data', append);
    }
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(output) : reject(new Error(`环境资产工具失败，退出码 ${code}：${output}`)));
  });
}

export async function optimizeEnvironment(options, environment = process.env) {
  await validatePaths(options);
  if (options.planOnly) return runPlanOnlyDiagnosis(options);
  if (options.mode === 'model-lossless') return optimizeLosslessModel(options);
  if (options.mode === 'model-meshopt-lossless') return optimizeMeshoptLosslessModel(options, environment);
  if (options.mode === 'model-draco') return optimizeDracoTierBModel(options);
  if (options.mode === 'env-spatial-chunk') return optimizeSpatialChunkEnvironment(options);
  if (options.mode === 'env-material-consolidate') return optimizeMaterialConsolidationEnvironment(options);
  const startedAt = performance.now();
  const toolchain = await resolveToolchain(environment);
  if (options.mode === 'ktx2') {
    const version = await runCommand('ktx', ['--version'], true).catch((error) => {
      throw new Error(`ktx2 模式需要预先安装 KTX-Software >=4.3.0 并加入 PATH：${error.message}`, { cause: error });
    });
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
    assert.ok(match && (Number(match[1]) > 4 || Number(match[1]) === 4 && Number(match[2]) >= 3), 'ktx2 模式要求 KTX-Software >=4.3.0。');
  }
  const { io, supportedExtensions } = await createIO(toolchain);
  const beforeBytes = await readFile(options.input);
  const beforeJson = glbJson(beforeBytes);
  validateDocumentJson(beforeJson, supportedExtensions);
  const beforeDocument = await io.readBinary(beforeBytes);
  const ktxPlan = options.mode === 'ktx2'
    ? createKtxEncodingPlan(beforeDocument.getRoot().listTextures(), {
      ktx2Codec: options.ktx2Codec ?? 'uastc',
      textureTier: options.textureTier ?? null,
      maxTextureSize: options.maxTextureSize ?? null,
      slotInfos: classifyGlbTextureSlots(beforeJson),
    })
    : null;
  const ignoreImageDimensions = Boolean(ktxPlan?.pixelResampling);
  const beforeSnapshot = await semanticSnapshot(io, beforeDocument, options.mode, { ignoreImageDimensions });
  await mkdir(path.dirname(options.output), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(options.output), '.environment-optimize-'));
  const stagedOutput = path.join(staging, 'converted.glb');
  try {
    let currentInput = options.input;
    if (ktxPlan?.needsAliases) {
      // 别名只用于临时筛选；输出在语义验收前恢复每张原始图片名称。
      const aliasDocument = await io.readBinary(beforeBytes);
      aliasDocument.getRoot().listTextures().forEach((texture, index) => texture.setName(`__ktx_texture_${index}__`).setURI(''));
      currentInput = path.join(staging, 'encoding-input.glb');
      await io.write(currentInput, aliasDocument);
    }
    if (ktxPlan) {
      const steps = [...ktxPlan.resizeSteps, ...ktxPlan.encodeSteps];
      for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
        const isLast = stepIndex === steps.length - 1;
        const stepOutput = isLast ? stagedOutput : path.join(staging, `step-${stepIndex}.glb`);
        const cliArguments = steps[stepIndex].buildArgs(currentInput, stepOutput);
        await runCommand(process.execPath, [toolchain.cliPath, ...cliArguments]);
        currentInput = stepOutput;
      }
    } else {
      const cliArguments = conversionArguments(options.mode, currentInput, stagedOutput);
      await runCommand(process.execPath, [toolchain.cliPath, ...cliArguments]);
    }
    let afterBytes = await readFile(stagedOutput);
    validateDocumentJson(glbJson(afterBytes), supportedExtensions);
    let afterDocument = await io.readBinary(afterBytes);
    if (ktxPlan) {
      const encodedTextures = new Map(afterDocument.getRoot().listTextures().map((texture) => [texture.getName(), texture]));
      for (const entry of ktxPlan.selected) {
        const encoded = encodedTextures.get(entry.codingName);
        assert.equal(encoded?.getMimeType(), 'image/ktx2', `图片未成功编码：${entry.name}`);
        if (ktxPlan.pixelResampling && entry.targetSize) {
          const actualSize = encoded.getSize();
          assert.ok(actualSize && actualSize[0] <= ktxPlan.maxTextureSize && actualSize[1] <= ktxPlan.maxTextureSize,
            `图片缩放后超出 --max-texture-size=${ktxPlan.maxTextureSize}：${entry.name}`);
          assert.ok(actualSize[0] % 4 === 0 && actualSize[1] % 4 === 0, `图片缩放后尺寸非 4 倍数：${entry.name}`);
        }
      }
      for (const entry of ktxPlan.skipped) {
        assert.equal(digest(encodedTextures.get(entry.codingName)?.getImage() ?? new Uint8Array()), entry.sha256, `保留图片被意外改写：${entry.name}`);
      }
      if (ktxPlan.needsAliases) {
        for (const entry of [...ktxPlan.selected, ...ktxPlan.skipped]) encodedTextures.get(entry.codingName).setName(entry.name);
        afterBytes = await io.writeBinary(afterDocument);
        await writeFile(stagedOutput, afterBytes);
        afterDocument = await io.readBinary(afterBytes);
      }
    }
    assertSemanticsUnchanged(beforeSnapshot, await semanticSnapshot(io, afterDocument, options.mode, { ignoreImageDimensions }));
    assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '转换期间输入文件发生改变，拒绝发布转换副本。');
    const report = {
      status: 'PASS', generatedAt: new Date().toISOString(), mode: options.mode,
      tool: `@gltf-transform/cli@${CLI_VERSION}`, input: options.input, output: options.output,
      before: assetStatistics(beforeBytes, beforeDocument), after: assetStatistics(afterBytes, afterDocument),
      durationMs: performance.now() - startedAt,
      semanticValidation: ignoreImageDimensions
        ? 'normalized-nodeio-structure-material-texture-bindings-tiered-dimensions-and-exact-decoded-accessor-sha256'
        : 'normalized-nodeio-structure-material-texture-bindings-and-exact-decoded-accessor-sha256',
      imagePolicy: options.mode === 'dedup'
        ? 'exact-image-bytes-preserved'
        : `lossy-ktx2-${ktxPlan.codecMode}${ktxPlan.pixelResampling ? `-max-${ktxPlan.maxTextureSize}px` : ''}; visual-acceptance-required`,
      ...(ktxPlan
        ? {
          ktx2: {
            codecMode: ktxPlan.codecMode,
            // 保留旧版顶层 UASTC 字段向后兼容，同时提供分编解码器精确参数
            quality: 2,
            rdo: false,
            zstd: 5,
            jobs: 2,
            uastc: { level: 2, rdo: false, zstd: 5, jobs: 2 },
            etc1s: { quality: 128, compression: 1, jobs: 2 },
            maxTextureSize: ktxPlan.maxTextureSize,
            pixelResampling: ktxPlan.pixelResampling,
            encodedImageCount: ktxPlan.selected.length,
            uastcImageCount: ktxPlan.selected.filter((entry) => entry.codec === 'uastc').length,
            etc1sImageCount: ktxPlan.selected.filter((entry) => entry.codec === 'etc1s').length,
            resizedImageCount: ktxPlan.selected.filter((entry) => entry.needsResize || entry.powerOfTwo).length,
            powerOfTwoImageCount: ktxPlan.selected.filter((entry) => entry.powerOfTwo).length,
            warnings: ktxPlan.warnings,
            textures: ktxPlan.selected.map(({
              name, size, targetSize, slots, slotCategory, codec, codecReason,
              promotedToUastc, needsResize, powerOfTwo, resizeReason,
            }) => ({
              name, size, targetSize, slots, slotCategory, codec, codecReason,
              promotedToUastc, needsResize, powerOfTwo, resizeReason,
            })),
            skippedImages: ktxPlan.skipped.map(({ name, size, reason }) => ({ name, size, reason })),
          },
        }
        : {}),
      sourceUnchanged: true,
    };
    // 排他创建防止检查到写入之间出现新文件时被覆盖。
    await copyFile(stagedOutput, options.output, constants.COPYFILE_EXCL);
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
      throw new Error(`优化副本已创建，但报告创建失败；不会覆盖任何已有报告：${options.reportPath}；${error.message}`, { cause: error });
    });
    console.log(JSON.stringify({ status: report.status, mode: report.mode, before: report.before, after: report.after, reportPath: options.reportPath }));
    return report;
  } finally {
    const relative = path.relative(path.dirname(options.output), staging);
    assert.ok(relative.startsWith('.environment-optimize-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
}

/** 离线环境 GLB 静态三角面空间切块合并：按世界空间格子合并同材质静态 Primitive 并验证几何守恒。 */
async function optimizeSpatialChunkEnvironment(options) {
  const startedAt = performance.now();
  const beforeBytes = await readFile(options.input);
  const result = optimizeEnvironmentSpatialChunks(beforeBytes, {
    chunkSizeMeters: options.chunkSizeMeters,
  });
  const report = {
    status: result.status,
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    tool: 'builtin-env-spatial-chunk@1',
    input: options.input,
    output: options.output,
    before: { bytes: beforeBytes.length, sha256: digest(beforeBytes), primitives: result.totalPrimitives, triangles: result.totalTriangles },
    after: {
      bytes: result.bytes.length,
      sha256: digest(result.bytes),
      estimatedDrawCallAfter: result.estimatedDrawCallAfter,
      estimatedDrawCallReduction: result.estimatedDrawCallReduction,
    },
    spatialChunk: {
      chunkSizeMeters: result.chunkSizeMeters,
      staticEligiblePrimitives: result.staticEligiblePrimitives,
      preservedNonStaticPrimitives: result.preservedNonStaticPrimitives,
      spatialCellCount: result.spatialCellCount,
      mergedBucketCount: result.mergedBucketCount,
      mergeableBucketCount: result.mergeableBucketCount,
      estimatedDrawCallBefore: result.estimatedDrawCallBefore,
      estimatedDrawCallAfter: result.estimatedDrawCallAfter,
      estimatedDrawCallReduction: result.estimatedDrawCallReduction,
    },
    sourceUnchanged: true,
    durationMs: performance.now() - startedAt,
    semanticValidation: result.improved
      ? 'triangle-count-image-sha256-material-definition-world-bounds-and-surface-area-invariant'
      : 'source-preserved-unchanged',
  };
  await mkdir(path.dirname(options.output), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(options.output), '.environment-optimize-'));
  try {
    const candidate = path.join(staging, 'chunked.glb');
    await writeFile(candidate, result.bytes);
    const readBack = await readFile(candidate);
    if (result.improved) verifySpatialChunkOutput(beforeBytes, readBack);
    else assert.equal(digest(readBack), digest(beforeBytes), '未触发空间切块合并时回读字节必须与原文件完全一致。');
    assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '转换期间输入改变，保留原资产。');
    await copyFile(candidate, options.output, constants.COPYFILE_EXCL);
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
      throw new Error(`优化副本已创建，但报告创建失败；不会覆盖已有报告：${options.reportPath}；${error.message}`, { cause: error });
    });
  } finally {
    const relative = path.relative(path.dirname(options.output), staging);
    assert.ok(relative.startsWith('.environment-optimize-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ status: report.status, mode: report.mode, before: report.before, after: report.after, reportPath: options.reportPath }));
  return report;
}

/** P1-2：离线 GLB 材质收敛（严格等价去重 + 可选纯色烘焙 + 可选空间切块级联）。 */
async function optimizeMaterialConsolidationEnvironment(options) {
  const startedAt = performance.now();
  const beforeBytes = await readFile(options.input);
  const result = consolidateGlbMaterials(beforeBytes, {
    bakeSolidColors: options.bakeSolidColors,
    spatialChunk: options.spatialChunk,
    chunkSizeMeters: options.chunkSizeMeters,
  });
  const report = {
    status: result.status,
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    tool: 'builtin-env-material-consolidation@1',
    input: options.input,
    output: options.output,
    before: {
      bytes: beforeBytes.length,
      sha256: digest(beforeBytes),
      materials: result.beforeMaterialCount,
      triangles: result.triangleCount,
    },
    after: {
      bytes: result.bytes.length,
      sha256: digest(result.bytes),
      materials: result.afterMaterialCount,
      dedupedMaterials: result.dedupedMaterials,
      bakedSolidMaterials: result.bakedSolidMaterials,
      bakedSolidPrimitives: result.bakedSolidPrimitives,
    },
    materialConsolidation: {
      bakeSolidColors: result.bakeSolidColors,
      dedupedMaterials: result.dedupedMaterials,
      bakedSolidMaterials: result.bakedSolidMaterials,
      bakedSolidPrimitives: result.bakedSolidPrimitives,
      spatialChunk: result.spatialChunk,
    },
    sourceUnchanged: true,
    durationMs: performance.now() - startedAt,
    semanticValidation: result.improved
      ? 'triangle-count-image-sha256-and-material-index-integrity'
      : 'source-preserved-unchanged',
  };
  await mkdir(path.dirname(options.output), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(options.output), '.environment-optimize-'));
  try {
    const candidate = path.join(staging, 'consolidated.glb');
    await writeFile(candidate, result.bytes);
    const readBack = await readFile(candidate);
    if (result.improved) verifyMaterialConsolidationOutput(beforeBytes, readBack);
    else assert.equal(digest(readBack), digest(beforeBytes), '未触发材质收敛时回读字节必须与原文件完全一致。');
    assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '转换期间输入改变，保留原资产。');
    await copyFile(candidate, options.output, constants.COPYFILE_EXCL);
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
      throw new Error(`优化副本已创建，但报告创建失败；不会覆盖已有报告：${options.reportPath}；${error.message}`, { cause: error });
    });
  } finally {
    const relative = path.relative(path.dirname(options.output), staging);
    assert.ok(relative.startsWith('.environment-optimize-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ status: report.status, mode: report.mode, before: report.before, after: report.after, reportPath: options.reportPath }));
  return report;
}

/** 零外部依赖只读诊断与优化规划模式：不写 GLB、不改源文件，输出结构化 JSON 规划报告。 */
async function runPlanOnlyDiagnosis(options) {
  const startedAt = performance.now();
  const beforeBytes = await readFile(options.input);
  const plan = analyzeGlbOptimizationPlan(beforeBytes, {
    ktx2Codec: options.ktx2Codec ?? 'auto',
    textureTier: options.textureTier ?? null,
    maxTextureSize: options.maxTextureSize ?? null,
    minGeometryRatio: options.draco?.minGeometryRatio ?? DEFAULT_DRACO_OPTIONS.minGeometryRatio,
  });
  assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '诊断期间输入文件发生改变。');
  const report = {
    ...plan,
    input: options.input,
    durationMs: performance.now() - startedAt,
  };
  if (options.reportPath) {
    await mkdir(path.dirname(options.reportPath), { recursive: true });
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' });
  }
  console.log(JSON.stringify(report, null, 2));
  return report;
}

/** P2 档位 B（显式 opt-in）：内置 Draco WASM 编码 + 产品 Draco WASM 解码回验，零新增外部依赖。 */
async function optimizeDracoTierBModel(options) {
  const startedAt = performance.now();
  const beforeBytes = await readFile(options.input);
  const codecs = await loadBuiltinDracoCodecs();
  const result = await optimizePhase2DracoTierB(beforeBytes, options.draco, codecs);

  const report = {
    status: result.status,
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    tool: 'builtin-babylon-draco-wasm@9.12.0',
    input: options.input,
    output: options.output,
    before: {
      bytes: beforeBytes.length,
      sha256: digest(beforeBytes),
      geometryBytes: result.geometryBytes,
      geometryRatio: result.geometryRatio,
    },
    after: {
      bytes: result.bytes.length,
      sha256: digest(result.bytes),
      compressedGeometryBeforeBytes: result.compressedGeometryBeforeBytes ?? 0,
      compressedGeometryAfterBytes: result.compressedGeometryAfterBytes ?? 0,
      geometryReductionRatio: result.geometryReductionRatio ?? 0,
    },
    sourceUnchanged: true,
    durationMs: performance.now() - startedAt,
    semanticValidation: result.improved
      ? 'builtin-product-draco-wasm-decoder-oracle-and-bidirectional-position-error-gate'
      : 'source-preserved-unchanged',
    geometryPolicy: 'tier-b-opt-in-lossy-draco-quantization; visual-acceptance-required',
    draco: {
      reason: result.reason,
      recommendation: result.recommendation ?? null,
      options: result.options,
      maxPositionError: result.maxPositionError ?? 0,
      rmsePositionError: result.rmsePositionError ?? 0,
      adaptiveUpgradedPrimitiveCount: result.adaptiveUpgradedPrimitiveCount ?? 0,
      adaptivePositionUpgradedCount: result.adaptivePositionUpgradedCount ?? 0,
      adaptiveTexcoordUpgradedCount: result.adaptiveTexcoordUpgradedCount ?? 0,
      compressedPrimitiveCount: result.compressedPrimitives.length,
      skippedPrimitiveCount: result.skippedPrimitives.length,
      compressedPrimitives: result.compressedPrimitives,
      skippedPrimitives: result.skippedPrimitives,
      codecFiles: result.codecFiles,
    },
    limitations: [
      'Draco quantization is lossy (Tier B) and requires visual acceptance before replacing published assets',
      'Morph targets, non-triangle primitives, sparse accessors, and already-compressed primitives are preserved untouched',
      'Texture-dominated assets below --min-geometry-ratio are skipped unless --force-draco is explicitly passed',
    ],
  };

  await mkdir(path.dirname(options.output), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(options.output), '.environment-optimize-'));
  try {
    const candidate = path.join(staging, 'model.glb');
    await writeFile(candidate, result.bytes);
    const readBack = await readFile(candidate);
    if (result.improved) {
      verifyDracoGlbOutput(beforeBytes, readBack, codecs.decoderModule, result.options);
    } else {
      assert.equal(digest(readBack), digest(beforeBytes), '未触发压缩时回读字节必须与原文件完全一致。');
    }
    assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '转换期间输入改变，保留原资产。');
    await copyFile(candidate, options.output, constants.COPYFILE_EXCL);
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
      throw new Error(`优化副本已创建，但报告创建失败；不会覆盖已有报告：${options.reportPath}；${error.message}`, { cause: error });
    });
  } finally {
    const relative = path.relative(path.dirname(options.output), staging);
    assert.ok(relative.startsWith('.environment-optimize-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ status: report.status, mode: report.mode, before: report.before, after: report.after, reportPath: options.reportPath }));
  return report;
}

/** 普通模型的保守子集不经过 CLI 重写：逻辑索引、名称和引用全部保留，只优化 BIN 存储。 */
async function optimizeLosslessModel(options) {
  const startedAt = performance.now(), beforeBytes = await readFile(options.input);
  const optimized = optimizeModelBufferViews(beforeBytes);
  assertModelSemanticsUnchanged(beforeBytes, optimized.bytes);
  assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '转换期间输入改变，保留原资产。');
  const statistics = bytes => {
    const { json } = readModelGlb(bytes);
    return { bytes: bytes.length, sha256: digest(bytes), imageCount: json.images?.length ?? 0,
      accessorCount: json.accessors?.length ?? 0, bufferViewCount: json.bufferViews?.length ?? 0 };
  };
  const report = { status: optimized.improved ? 'PASS' : 'NO_CHANGE', generatedAt: new Date().toISOString(),
    mode: options.mode, tool: 'builtin-glb-view-packer@1', input: options.input, output: options.output,
    before: statistics(beforeBytes), after: statistics(optimized.bytes), sourceUnchanged: true,
    durationMs: performance.now() - startedAt,
    semanticValidation: 'raw-json-logical-indices-and-all-view-image-sha256-plus-independent-decoded-accessor-sha256',
    imagePolicy: 'exact-image-bytes-and-logical-texture-image-indices-preserved',
    storage: { sharedBufferViews: optimized.sharedViews, beforeBinaryBytes: optimized.beforeBinaryBytes,
      candidateBinaryBytes: optimized.candidateBinaryBytes, retainedLogicalIndices: true },
    limitations: ['retains all logical definitions; only unreferenced BIN bytes are removed',
      'unknown extras/extensions and compressed accessor layouts are refused', 'no meshopt encoder or quantization is used'],
  };
  await mkdir(path.dirname(options.output), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(options.output), '.environment-optimize-'));
  try {
    const candidate = path.join(staging, 'model.glb');
    await writeFile(candidate, optimized.bytes);
    // 磁盘回读也经过独立 oracle；大于原文件的候选会保留原字节副本并报告 NO_CHANGE。
    assertModelSemanticsUnchanged(beforeBytes, await readFile(candidate));
    await copyFile(candidate, options.output, constants.COPYFILE_EXCL);
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' }).catch(error => {
      throw new Error(`优化副本已创建，但报告创建失败；不会覆盖已有报告：${options.reportPath}；${error.message}`);
    });
  } finally {
    const relative = path.relative(path.dirname(options.output), staging);
    assert.ok(relative.startsWith('.environment-optimize-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ status: report.status, mode: report.mode, before: report.before, after: report.after, reportPath: options.reportPath }));
  return report;
}

/** 显式可选meshopt存储；仅此模式加载隔离固定工具链，旧四条入口保持原合同。 */
async function optimizeMeshoptLosslessModel(options, environment) {
  const root = environment.ZENDING_MESHOPT_TOOLCHAIN;
  assert.ok(typeof root === 'string' && path.isAbsolute(root), 'model-meshopt-lossless 必须显式设置绝对路径 ZENDING_MESHOPT_TOOLCHAIN；不搜索/安装项目或全局依赖。');
  const startedAt = performance.now(), beforeBytes = await readFile(options.input);
  const [{ loadPhase2MeshoptToolchain }, { optimizePhase2MeshoptLossless }, { assertPhase2MeshoptLossless }] = await Promise.all([
    import('./lib/phase2MeshoptToolchain.mjs'), import('./lib/phase2MeshoptLossless.mjs'), import('./lib/phase2MeshoptOracle.mjs'),
  ]);
  const productDecoder = fileURLToPath(new URL('../public/babylon-decoders/meshopt/meshopt_decoder.js', import.meta.url));
  const toolchain = await loadPhase2MeshoptToolchain(root, productDecoder);
  const optimized = optimizePhase2MeshoptLossless(beforeBytes, toolchain), { json } = readModelGlb(beforeBytes);
  const counts = { imageCount: json.images?.length ?? 0, accessorCount: json.accessors?.length ?? 0, bufferViewCount: json.bufferViews?.length ?? 0 };
  const report = { status: optimized.improved ? 'PASS' : 'NO_CHANGE', generatedAt: new Date().toISOString(), mode: options.mode,
    tool: 'meshoptimizer@0.23.0', toolchainRoot: path.resolve(root), toolchainFiles: toolchain.files,
    input: options.input, output: options.output,
    before: { bytes: beforeBytes.length, sha256: digest(beforeBytes), ...counts },
    after: { bytes: optimized.bytes.length, sha256: digest(optimized.bytes), ...counts }, sourceUnchanged: true,
    durationMs: performance.now() - startedAt,
    semanticValidation: 'dual-real-decoders-0.23-and-product-0.20-plus-independent-full-view-image-accessor-and-json-structure-sha256',
    imagePolicy: 'exact-image-bytes-and-logical-texture-image-indices-preserved',
    storage: { reason: optimized.reason, compressedViews: optimized.compressedViews, retainedLogicalIndices: true,
      quantization: false, reordering: false, filters: false, triangleCodec: false, rows: optimized.rows },
    decoderProofs: optimized.proofs,
    limitations: ['requires EXT_meshopt_compression when candidate is smaller; missing decoder must fail clearly',
      'unknown extras/extensions and precompressed input are refused; no geometry/material/precision reduction',
      'CPU byte oracle does not establish GPU visual parity or faster total loader time'],
  };
  await mkdir(path.dirname(options.output), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(options.output), '.environment-optimize-'));
  try {
    const candidate = path.join(staging, 'model.glb'); await writeFile(candidate, optimized.bytes);
    if (optimized.improved) assertPhase2MeshoptLossless(beforeBytes, await readFile(candidate), toolchain.decoders);
    else assertModelSemanticsUnchanged(beforeBytes, await readFile(candidate));
    assert.equal(digest(await readFile(options.input)), digest(beforeBytes), '转换期间输入改变，保留原资产。');
    await copyFile(candidate, options.output, constants.COPYFILE_EXCL);
    await writeFile(options.reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', flag: 'wx' }).catch(error => {
      throw new Error(`优化副本已创建，但报告创建失败；不会覆盖已有报告：${options.reportPath}；${error.message}`);
    });
  } finally {
    const relative = path.relative(path.dirname(options.output), staging);
    assert.ok(relative.startsWith('.environment-optimize-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ status: report.status, mode: report.mode, before: report.before, after: report.after, reportPath: options.reportPath }));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  optimizeEnvironment(parseOptions(process.argv.slice(2))).catch((error) => {
    console.error('[optimize-environment-glb] 失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
