import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  createDistKtx2Plan,
  encodeGlbContainerBytes,
  FORBIDDEN_MESHOPT_EXTENSION,
  MESHOPT_EXTENSION,
  optimizeGlbMeshoptLossless,
  parseGlbContainerBytes,
  type GltfJson,
  type MeshoptCodecHandles,
} from '../../electron/ipc/distAssetGlbCore.ts';
import {
  computeDistOptimizationRecipeSignature,
  DistAssetOptimizationCache,
} from '../../electron/ipc/distAssetOptimizationCache.ts';
import {
  optimizeDistAssetsInDirectory,
  optimizeDistAssetsInDirectoryWithHooks,
} from '../../electron/ipc/distAssetOptimizationService.ts';
import { probeDistAssetToolchain } from '../../electron/ipc/distAssetToolchain.ts';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

async function makeTempDir(
  t: Parameters<Parameters<typeof test>[1]>[0],
  prefix: string,
): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith(prefix));
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeSyntheticPng(width: number, height: number, payloadBytes = 128): Buffer {
  const buf = Buffer.alloc(33 + payloadBytes, 0x3b);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

/** 构造带重复等价材质与冗余未引用 BIN 字节的可无损优化测试 GLB。 */
function buildOptimizableGlb(options: {
  duplicateMaterials?: boolean;
  redundantBinPaddingBytes?: number;
  duplicateBufferView?: boolean;
  nodeNames?: string[];
  runtimeCapabilities?: Record<string, unknown>;
  includeTextures?: boolean;
  includeLightingTexture?: boolean;
} = {}): Buffer {
  const duplicateMaterials = options.duplicateMaterials ?? true;
  const redundantBinPaddingBytes = options.redundantBinPaddingBytes ?? 4096;
  const duplicateBufferView = options.duplicateBufferView ?? true;
  const nodeNames = options.nodeNames ?? ['Frame_Root', 'Valve_Switch', 'Motor_Body'];

  const positions = Buffer.from(
    new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0, 0, 1, 1, 0, 1, 0, 1, 1,
    ]).buffer,
  );
  const indices = Buffer.from(new Uint16Array([0, 1, 2, 3, 4, 5]).buffer);

  const segments: Buffer[] = [positions, indices];
  if (duplicateBufferView) {
    // 额外塞入一份与 positions 完全一致的重复 bufferView，验证纯 Node bufferview-dedup
    segments.push(Buffer.from(positions));
  }
  const pngAlbedo = options.includeTextures ? makeSyntheticPng(2048, 1024, 512) : null;
  const pngNormal = options.includeTextures ? makeSyntheticPng(1024, 1024, 512) : null;
  const pngLightmap = options.includeLightingTexture ? makeSyntheticPng(1024, 1024, 512) : null;
  if (pngAlbedo) segments.push(pngAlbedo);
  if (pngNormal) segments.push(pngNormal);
  if (pngLightmap) segments.push(pngLightmap);

  let cursor = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: cursor, byteLength: seg.length };
    cursor = Math.ceil((cursor + seg.length) / 4) * 4;
    return view;
  });

  const totalBinLength = cursor + redundantBinPaddingBytes;
  const binary = Buffer.alloc(totalBinLength, 0xaa);
  segments.forEach((seg, idx) => {
    seg.copy(binary, bufferViews[idx].byteOffset);
  });

  const basePbr = {
    pbrMetallicRoughness: {
      baseColorFactor: [0.25, 0.5, 0.75, 1],
      metallicFactor: 0.4,
      roughnessFactor: 0.6,
    },
    alphaMode: 'OPAQUE',
    doubleSided: false,
  };

  const materials: Array<Record<string, unknown> & { name?: string }> = duplicateMaterials
    ? [
        { name: 'Steel_Primary_0', ...structuredClone(basePbr) },
        { name: 'Steel_Primary_1', ...structuredClone(basePbr) },
        { name: 'Steel_Primary_2', ...structuredClone(basePbr) },
      ]
    : [{ name: 'Steel_Only', ...structuredClone(basePbr) }];

  const images: NonNullable<GltfJson['images']> = [];
  const textures: NonNullable<GltfJson['textures']> = [];
  let imageViewCursor = duplicateBufferView ? 3 : 2;
  if (pngAlbedo) {
    images.push({ name: 'wall_albedo.png', bufferView: imageViewCursor, mimeType: 'image/png' });
    textures.push({ source: images.length - 1 });
    imageViewCursor += 1;
  }
  if (pngNormal) {
    images.push({ name: 'wall_normal.png', bufferView: imageViewCursor, mimeType: 'image/png' });
    textures.push({ source: images.length - 1 });
    imageViewCursor += 1;
  }
  if (pngLightmap) {
    images.push({ name: 'hall_lightmap_rgbm.png', bufferView: imageViewCursor, mimeType: 'image/png' });
    textures.push({ source: images.length - 1 });
  }

  if (pngAlbedo && pngNormal) {
    const pbr = materials[0].pbrMetallicRoughness as Record<string, unknown>;
    pbr.baseColorTexture = { index: 0 };
    materials[0].normalTexture = { index: 1 };
  }

  const accessors: NonNullable<GltfJson['accessors']> = [
    { bufferView: 0, componentType: 5126, count: 6, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] },
    { bufferView: 1, componentType: 5123, count: 6, type: 'SCALAR' },
  ];
  if (duplicateBufferView) {
    accessors.push({
      bufferView: 2,
      componentType: 5126,
      count: 6,
      type: 'VEC3',
      min: [0, 0, 0],
      max: [1, 1, 1],
    });
  }

  const json: GltfJson = {
    asset: {
      version: '2.0',
      generator: 'dist-asset-optimization-test',
      ...(options.runtimeCapabilities
        ? { extras: { runtimeCapabilities: options.runtimeCapabilities } }
        : {}),
    },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2] }],
    nodes: [
      { name: nodeNames[0], mesh: 0 },
      { name: nodeNames[1], mesh: 1 },
      { name: nodeNames[2], mesh: 2 },
    ],
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors,
    materials,
    ...(images.length > 0 ? { images, textures } : {}),
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] },
      {
        primitives: [
          {
            attributes: { POSITION: duplicateBufferView ? 2 : 0 },
            indices: 1,
            material: duplicateMaterials ? 1 : 0,
          },
        ],
      },
      {
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            material: duplicateMaterials ? 2 : 0,
          },
        ],
      },
    ],
  };

  return encodeGlbContainerBytes(json, binary);
}

/** 构造紧凑且无优化空间的高熵小 GLB。 */
function buildCompactMinimalGlb(): Buffer {
  const positions = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const indices = Buffer.from(new Uint16Array([0, 1, 2]).buffer);
  const binary = Buffer.concat([positions, Buffer.alloc(0), indices, Buffer.alloc(2)]);
  const json: GltfJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Compact_Node', mesh: 0 }],
    buffers: [{ byteLength: positions.length + indices.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.length },
      { buffer: 0, byteOffset: positions.length, byteLength: indices.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  };
  return encodeGlbContainerBytes(json, binary.subarray(0, positions.length + indices.length));
}

/** 构造大几何重复顶点 GLB 用于验证 EXT_meshopt_compression 无损压缩与双解码器 Oracle。 */
function buildLargeGeometryGlb(vertexCount = 600): Buffer {
  const positions = Buffer.alloc(vertexCount * 12);
  for (let i = 0; i < vertexCount; i += 1) {
    positions.writeFloatLE(i % 10, i * 12);
    positions.writeFloatLE(Math.floor(i / 10) % 10, i * 12 + 4);
    positions.writeFloatLE(0, i * 12 + 8);
  }
  const indices = Buffer.alloc(vertexCount * 2);
  for (let i = 0; i < vertexCount; i += 1) {
    indices.writeUInt16LE(i, i * 2);
  }
  const binary = Buffer.concat([positions, indices]);
  const json: GltfJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Dense_Geometry', mesh: 0 }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.length },
      { buffer: 0, byteOffset: positions.length, byteLength: indices.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3', min: [0, 0, 0], max: [9, 9, 0] },
      { bufferView: 1, componentType: 5123, count: vertexCount, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  };
  return encodeGlbContainerBytes(json, binary);
}

/** 确定性可逆模拟编解码器（用 deflateRaw 模拟 meshopt 字节流压缩/还原）。 */
function createDeterministicMockMeshoptHandles(): MeshoptCodecHandles {
  const decode = (
    target: Uint8Array,
    _count: number,
    _stride: number,
    source: Uint8Array,
  ): void => {
    const raw = zlib.inflateRawSync(Buffer.from(source.buffer, source.byteOffset, source.byteLength));
    assert.equal(raw.length, target.length);
    raw.copy(Buffer.from(target.buffer, target.byteOffset, target.byteLength));
  };
  return {
    encoder: {
      supported: true,
      encodeGltfBuffer: (source) =>
        new Uint8Array(zlib.deflateRawSync(Buffer.from(source.buffer, source.byteOffset, source.byteLength))),
    },
    decoders: [
      { name: 'mock-meshopt-0.23', decoder: { supported: true, decodeGltfBuffer: decode } },
      { name: 'mock-product-0.20', decoder: { supported: true, decodeGltfBuffer: decode } },
    ],
  };
}

test('纯 Node 无损优化（等价材质合并 + BufferView 去重紧缩）与原文件零污染', async (t) => {
  const root = await makeTempDir(t, 'dist-opt-normal-');
  const sourceDir = path.join(root, 'source');
  const distDir = path.join(root, 'dist');
  await fs.mkdir(path.join(sourceDir, 'models'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'project', 'assets', 'models', 'rack'), { recursive: true });

  const glbBytes = buildOptimizableGlb({ duplicateMaterials: true, redundantBinPaddingBytes: 8192 });
  const sourceGlbPath = path.join(sourceDir, 'models', 'rack.glb');
  const distGlbPath = path.join(distDir, 'project', 'assets', 'models', 'rack', 'rack.glb');
  await fs.writeFile(sourceGlbPath, glbBytes);
  await fs.writeFile(distGlbPath, glbBytes);
  const sourceShaBefore = sha256(glbBytes);

  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    {
      enabled: true,
      enableMaterialConsolidation: true,
      enableMeshoptLossless: false,
      enableTextureTiering: false,
    },
    {
      environment: {
        ZENDING_MESHOPT_TOOLCHAIN: '',
        ZENDING_GLTF_TRANSFORM_CLI: '',
        ZENDING_KTX_BIN: '',
      },
    },
  );

  assert.equal(summary.enabled, true);
  assert.equal(summary.optimizedCount, 1);
  assert.equal(summary.cacheHitCount, 0);
  assert.equal(summary.skippedCount, 0);
  assert.equal(summary.fallbackCount, 0);
  assert.ok(summary.savedBytes > 8000);
  assert.equal(summary.totalInputBytes, glbBytes.length);
  assert.equal(summary.totalOutputBytes, summary.totalInputBytes - summary.savedBytes);
  assert.equal(summary.files.length, 1);
  assert.equal(summary.files[0].status, 'optimized');
  assert.ok(summary.files[0].appliedSteps.includes('material-consolidation'));
  assert.ok(summary.files[0].appliedSteps.includes('bufferview-dedup'));

  const optimizedBytes = await fs.readFile(distGlbPath);
  assert.equal(optimizedBytes.length, summary.files[0].outputBytes);
  const parsed = parseGlbContainerBytes(optimizedBytes);
  assert.equal(parsed.json.materials?.length, 1);
  assert.deepEqual(
    (parsed.json.nodes ?? []).map((n) => n.name),
    ['Frame_Root', 'Valve_Switch', 'Motor_Body'],
  );
  // SOURCE 目录绝对不能被修改
  assert.equal(sha256(await fs.readFile(sourceGlbPath)), sourceShaBefore);
});

test('缺失外部 CLI 时零阻塞优雅探测并跳过外部步骤，不阻断纯 Node 优化', async (t) => {
  const env = {
    ZENDING_MESHOPT_TOOLCHAIN: '',
    ZENDING_GLTF_TRANSFORM_CLI: '',
    ZENDING_KTX_BIN: '',
  };
  const probe = await probeDistAssetToolchain(env);
  assert.equal(probe.status.meshoptAvailable, false);
  assert.equal(probe.status.ktxTextureTieringAvailable, false);
  // 本仓内置 node_modules/@babylonjs/core/assets/Draco/draco_encoder.wasm 应被探测为 true
  assert.equal(probe.status.dracoAvailable, true);

  const distDir = await makeTempDir(t, 'dist-opt-missing-cli-');
  const textureOnlyGlb = buildOptimizableGlb({
    duplicateMaterials: false,
    redundantBinPaddingBytes: 0,
    duplicateBufferView: false,
    includeTextures: true,
  });
  const glbPath = path.join(distDir, 'textured.glb');
  await fs.writeFile(glbPath, textureOnlyGlb);

  const logs: string[] = [];
  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    {
      enabled: true,
      enableMaterialConsolidation: true,
      enableMeshoptLossless: true,
      enableTextureTiering: true,
      textureTier: 'medium',
      logger: (msg) => logs.push(msg),
    },
    { environment: env },
  );

  assert.equal(summary.toolchainStatus.meshoptAvailable, false);
  assert.equal(summary.toolchainStatus.ktxTextureTieringAvailable, false);
  assert.equal(summary.toolchainStatus.dracoAvailable, true);
  assert.equal(summary.skippedCount, 1);
  assert.equal(summary.fallbackCount, 0);
  assert.equal(summary.files[0].status, 'skipped');
  assert.match(summary.files[0].reason ?? '', /ktx-toolchain-unavailable/);
  assert.match(summary.files[0].reason ?? '', /meshopt-toolchain-unavailable/);
  assert.equal(sha256(await fs.readFile(glbPath)), sha256(textureOnlyGlb));
  assert.ok(logs.length > 0);
});

test('红线 R7：文件级与 GLB 内嵌级全面跳过 Lightmap / RGBM / GI / .lighting.mip', async (t) => {
  const distDir = await makeTempDir(t, 'dist-opt-lighting-r7-');
  await fs.mkdir(path.join(distDir, 'project', 'assets', 'lighting-bakes', 'bake-1'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'lighting'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'gi'), { recursive: true });

  const mipPath = path.join(distDir, 'project', 'assets', 'lighting-bakes', 'bake-1', 'atlas_0.lighting.mip');
  const lightingGlbPath = path.join(distDir, 'lighting', 'baked_scene.glb');
  const giPngPath = path.join(distDir, 'gi', 'indirect_rgbm.png');
  const rootLightmapPath = path.join(distDir, 'room_lightmap_0.png');
  const embeddedLightGlbPath = path.join(distDir, 'hall_with_embedded_lightmap.glb');

  const mipPayload = Buffer.from('LIGHTING-MIP-RAW-BYTES-DO-NOT-COMPRESS');
  const lightingGlbPayload = buildOptimizableGlb({ duplicateMaterials: true, redundantBinPaddingBytes: 4096 });
  const giPngPayload = makeSyntheticPng(512, 512, 256);
  const embeddedGlbPayload = buildOptimizableGlb({
    duplicateMaterials: false,
    redundantBinPaddingBytes: 0,
    duplicateBufferView: false,
    includeTextures: true,
    includeLightingTexture: true,
  });

  await Promise.all([
    fs.writeFile(mipPath, mipPayload),
    fs.writeFile(lightingGlbPath, lightingGlbPayload),
    fs.writeFile(giPngPath, giPngPayload),
    fs.writeFile(rootLightmapPath, giPngPayload),
    fs.writeFile(embeddedLightGlbPath, embeddedGlbPayload),
  ]);

  // 验证 GLB 内嵌纹理级规划：普通 albedo 走 ETC1S，normal 走 UASTC，RGBM lightmap 强制跳过
  const ktxPlan = createDistKtx2Plan(embeddedGlbPayload, { textureTier: 'medium' });
  assert.equal(ktxPlan.skippedLightingCount, 1);
  assert.equal(ktxPlan.selected.length, 2);
  assert.equal(ktxPlan.selected.find((e) => e.name === 'wall_albedo.png')?.codec, 'etc1s');
  assert.equal(ktxPlan.selected.find((e) => e.name === 'wall_normal.png')?.codec, 'uastc');
  assert.equal(
    ktxPlan.skipped.find((e) => e.name === 'hall_lightmap_rgbm.png')?.skipReason,
    'protected-lighting-texture',
  );

  // 验证文件级扫描严格保护所有光照资产原字节不动
  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    { enabled: true, enableMeshoptLossless: false, enableTextureTiering: false },
    {
      environment: {
        ZENDING_MESHOPT_TOOLCHAIN: '',
        ZENDING_GLTF_TRANSFORM_CLI: '',
        ZENDING_KTX_BIN: '',
      },
    },
  );

  const byPath = new Map(summary.files.map((item) => [item.relativePath, item]));
  for (const rel of [
    'gi/indirect_rgbm.png',
    'lighting/baked_scene.glb',
    'project/assets/lighting-bakes/bake-1/atlas_0.lighting.mip',
    'room_lightmap_0.png',
  ]) {
    const entry = byPath.get(rel);
    assert.ok(entry, `缺少光照保护报告项：${rel}`);
    assert.equal(entry.status, 'skipped');
    assert.equal(entry.reason, 'protected-lighting-asset');
    assert.equal(entry.outputBytes, entry.inputBytes);
  }
  assert.equal(sha256(await fs.readFile(mipPath)), sha256(mipPayload));
  assert.equal(sha256(await fs.readFile(lightingGlbPath)), sha256(lightingGlbPayload));
  assert.equal(sha256(await fs.readFile(giPngPath)), sha256(giPngPayload));
});

test('红线 R6：保护 protectedNodeNames、脚本模型与 runtimeCapabilities，违规产物自动回退', async (t) => {
  const distDir = await makeTempDir(t, 'dist-opt-protect-r6-');
  const staticProtectedDir = path.join(distDir, 'static-node-protect');
  const scriptedModelDir = path.join(distDir, 'scripted-device');
  const capabilityModelDir = path.join(distDir, 'capability-device');
  await Promise.all([
    fs.mkdir(staticProtectedDir, { recursive: true }),
    fs.mkdir(scriptedModelDir, { recursive: true }),
    fs.mkdir(capabilityModelDir, { recursive: true }),
  ]);

  // 1) 普通静态 GLB，但 Valve_Switch 节点受 protectedNodeNames 保护 -> 材质 1 不可合并，材质 0 和 2 可合并
  const staticGlb = buildOptimizableGlb({ duplicateMaterials: true, redundantBinPaddingBytes: 2048 });
  const staticPath = path.join(staticProtectedDir, 'valve.glb');
  await fs.writeFile(staticPath, staticGlb);

  // 2) 带同目录脚本的模型包 -> 严禁合并材质，保留全部 3 个材质
  const scriptedGlb = buildOptimizableGlb({
    duplicateMaterials: true,
    redundantBinPaddingBytes: 0,
    duplicateBufferView: false,
  });
  const scriptedPath = path.join(scriptedModelDir, 'motor.glb');
  await fs.writeFile(scriptedPath, scriptedGlb);
  await fs.writeFile(path.join(scriptedModelDir, 'motor.model.ts'), 'export function onStart() {}\n');

  // 3) 声明 asset.extras.runtimeCapabilities 的模型 -> 禁止合并材质，允许无损 BIN 紧缩且完整保留 runtimeCapabilities
  const capabilities = {
    version: 1,
    geometry: 'shared-readonly',
    materials: 'shared-readonly',
    configurationSha256: 'a'.repeat(64),
    scripts: {},
  };
  const capGlb = buildOptimizableGlb({
    duplicateMaterials: true,
    redundantBinPaddingBytes: 4096,
    duplicateBufferView: true,
    runtimeCapabilities: capabilities,
  });
  const capPath = path.join(capabilityModelDir, 'shelf.glb');
  await fs.writeFile(capPath, capGlb);

  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    {
      enabled: true,
      enableMaterialConsolidation: true,
      enableMeshoptLossless: false,
      enableTextureTiering: false,
      protectedNodeNames: ['Valve_Switch'],
    },
    {
      environment: {
        ZENDING_MESHOPT_TOOLCHAIN: '',
        ZENDING_GLTF_TRANSFORM_CLI: '',
        ZENDING_KTX_BIN: '',
      },
    },
  );

  const byPath = new Map(summary.files.map((item) => [item.relativePath, item]));

  // 静态模型：Valve_Switch 绑定材质 1 保留独立，材质 0 与 2 合并，最终剩 2 个材质
  assert.equal(byPath.get('static-node-protect/valve.glb')?.status, 'optimized');
  const parsedStatic = parseGlbContainerBytes(await fs.readFile(staticPath));
  assert.equal(parsedStatic.json.materials?.length, 2);
  assert.ok((parsedStatic.json.nodes ?? []).some((n) => n.name === 'Valve_Switch'));

  // 脚本模型：材质合并被跳过，原 3 个材质原封不动
  assert.equal(byPath.get('scripted-device/motor.glb')?.status, 'skipped');
  assert.equal(sha256(await fs.readFile(scriptedPath)), sha256(scriptedGlb));

  // runtimeCapabilities 模型：跳过材质合并（保留 3 材质），但通过 bufferview-dedup 无损瘦身且完整保留 runtimeCapabilities
  const capReport = byPath.get('capability-device/shelf.glb');
  assert.equal(capReport?.status, 'optimized');
  assert.deepEqual(capReport?.appliedSteps, ['bufferview-dedup']);
  const parsedCap = parseGlbContainerBytes(await fs.readFile(capPath));
  assert.equal(parsedCap.json.materials?.length, 3);
  assert.deepEqual(
    (parsedCap.json.asset?.extras as Record<string, unknown>)?.runtimeCapabilities,
    capabilities,
  );
});

test('体积未缩小、误产 KHR_meshopt_compression 或破坏节点时自动回退保留原字节', async (t) => {
  const distDir = await makeTempDir(t, 'dist-opt-fallback-');
  const compactGlb = buildCompactMinimalGlb();
  const largeBaseGlb = buildLargeGeometryGlb(200);
  const glbA = path.join(distDir, 'inflate.glb');
  const glbB = path.join(distDir, 'khr-forbidden.glb');
  const glbC = path.join(distDir, 'corrupt.glb');
  const glbD = path.join(distDir, 'mutated-node.glb');
  const corruptBytes = Buffer.from('NOT-A-VALID-GLB-PAYLOAD');
  await Promise.all([
    fs.writeFile(glbA, compactGlb),
    fs.writeFile(glbB, largeBaseGlb),
    fs.writeFile(glbC, corruptBytes),
    fs.writeFile(glbD, largeBaseGlb),
  ]);

  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    { enabled: true, enableMaterialConsolidation: false, enableMeshoptLossless: false, enableTextureTiering: false },
    {
      environment: {
        ZENDING_MESHOPT_TOOLCHAIN: '',
        ZENDING_GLTF_TRANSFORM_CLI: '',
        ZENDING_KTX_BIN: '',
      },
      customPostTransform: async ({ relativePath, sourceBytes }) => {
        if (relativePath === 'inflate.glb') {
          // 返回比输入更大的合法候选，验证体积不降反增回退
          const inflated = Buffer.concat([sourceBytes, Buffer.alloc(1024)]);
          return { bytes: inflated, stepName: 'mock-inflated-step' };
        }
        if (relativePath === 'khr-forbidden.glb') {
          // 伪造一个体积显著更小但声明 KHR_meshopt_compression 的违规 GLB，精准触发红线守门
          const parsed = parseGlbContainerBytes(sourceBytes);
          const badJson = structuredClone(parsed.json);
          badJson.extensionsUsed = [FORBIDDEN_MESHOPT_EXTENSION];
          badJson.extensionsRequired = [FORBIDDEN_MESHOPT_EXTENSION];
          badJson.buffers = [{ byteLength: 0 }];
          const badBytes = encodeGlbContainerBytes(badJson, Buffer.alloc(0));
          assert.ok(badBytes.length < sourceBytes.length);
          return { bytes: badBytes, stepName: 'mock-khr-step' };
        }
        if (relativePath === 'mutated-node.glb') {
          // 伪造一个体积更小但篡改节点名的违规 GLB，验证节点名守门
          const parsed = parseGlbContainerBytes(sourceBytes);
          const badJson = structuredClone(parsed.json);
          badJson.nodes![0].name = 'Tampered_Name';
          badJson.buffers = [{ byteLength: 0 }];
          const badBytes = encodeGlbContainerBytes(badJson, Buffer.alloc(0));
          assert.ok(badBytes.length < sourceBytes.length);
          return { bytes: badBytes, stepName: 'mock-node-mutate' };
        }
        return null;
      },
    },
  );

  assert.equal(summary.fallbackCount, 4);
  assert.equal(summary.optimizedCount, 0);
  assert.equal(summary.savedBytes, 0);
  const byPath = new Map(summary.files.map((item) => [item.relativePath, item]));

  assert.equal(byPath.get('inflate.glb')?.status, 'fallback');
  assert.equal(byPath.get('inflate.glb')?.reason, 'output-not-smaller');
  assert.equal(sha256(await fs.readFile(glbA)), sha256(compactGlb));

  assert.equal(byPath.get('khr-forbidden.glb')?.status, 'fallback');
  assert.match(byPath.get('khr-forbidden.glb')?.reason ?? '', /forbidden-khr-meshopt-compression/);
  assert.equal(sha256(await fs.readFile(glbB)), sha256(largeBaseGlb));

  assert.equal(byPath.get('corrupt.glb')?.status, 'fallback');
  assert.equal(byPath.get('corrupt.glb')?.reason, 'invalid-glb-container');
  assert.equal(sha256(await fs.readFile(glbC)), sha256(corruptBytes));

  assert.equal(byPath.get('mutated-node.glb')?.status, 'fallback');
  assert.match(byPath.get('mutated-node.glb')?.reason ?? '', /node-structure-changed/);
  assert.equal(sha256(await fs.readFile(glbD)), sha256(largeBaseGlb));
});

test('无损 EXT_meshopt_compression 只产 EXT 扩展、绝不产 KHR 且双解码器逐字节一致', async (t) => {
  const handles = createDeterministicMockMeshoptHandles();
  const largeGlb = buildLargeGeometryGlb(800);

  // 直接单元测试内核
  const direct = optimizeGlbMeshoptLossless(largeGlb, handles);
  assert.equal(direct.improved, true);
  assert.ok(direct.bytes.length < largeGlb.length);
  const parsed = parseGlbContainerBytes(direct.bytes);
  assert.ok(parsed.json.extensionsUsed?.includes(MESHOPT_EXTENSION));
  assert.ok(parsed.json.extensionsRequired?.includes(MESHOPT_EXTENSION));
  assert.ok(!parsed.json.extensionsUsed?.includes(FORBIDDEN_MESHOPT_EXTENSION));
  assert.ok(!parsed.json.extensionsRequired?.includes(FORBIDDEN_MESHOPT_EXTENSION));

  // 通过服务层完整管线测试
  const distDir = await makeTempDir(t, 'dist-opt-meshopt-');
  const glbPath = path.join(distDir, 'dense.glb');
  await fs.writeFile(glbPath, largeGlb);

  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    { enabled: true, enableMaterialConsolidation: false, enableTextureTiering: false, enableMeshoptLossless: true },
    {
      probeToolchain: async () => ({
        status: { meshoptAvailable: true, ktxTextureTieringAvailable: false, dracoAvailable: true },
        meshopt: { toolchainRoot: distDir, productDecoderPath: glbPath, version: '0.23.0' },
        diagnostics: [],
      }),
      loadMeshopt: async () => handles,
    },
  );

  assert.equal(summary.optimizedCount, 1);
  assert.deepEqual(summary.files[0].appliedSteps, ['meshopt-lossless']);
  assert.ok(summary.savedBytes > 0);
  const diskParsed = parseGlbContainerBytes(await fs.readFile(glbPath));
  assert.ok(diskParsed.json.extensionsUsed?.includes(MESHOPT_EXTENSION));
  assert.ok(!diskParsed.json.extensionsUsed?.includes(FORBIDDEN_MESHOPT_EXTENSION));
});

test('SHA-256 指纹本地增量缓存：首次写入、二次秒级命中、源改失效、损坏自愈与 LRU 淘汰', async (t) => {
  const root = await makeTempDir(t, 'dist-opt-cache-');
  const cacheRootDir = path.join(root, 'cache');
  const distRun1 = path.join(root, 'dist-run-1');
  const distRun2 = path.join(root, 'dist-run-2');
  const distRun3 = path.join(root, 'dist-run-3');
  await Promise.all([
    fs.mkdir(distRun1, { recursive: true }),
    fs.mkdir(distRun2, { recursive: true }),
    fs.mkdir(distRun3, { recursive: true }),
  ]);

  const glbV1 = buildOptimizableGlb({ duplicateMaterials: true, redundantBinPaddingBytes: 8192 });
  const glbV2 = buildOptimizableGlb({
    duplicateMaterials: true,
    redundantBinPaddingBytes: 6144,
    nodeNames: ['Frame_V2', 'Valve_V2', 'Motor_V2'],
  });

  await fs.writeFile(path.join(distRun1, 'asset.glb'), glbV1);
  await fs.writeFile(path.join(distRun2, 'asset.glb'), glbV1);
  await fs.writeFile(path.join(distRun3, 'asset.glb'), glbV2);

  const isolatedEnv = {
    ZENDING_MESHOPT_TOOLCHAIN: '',
    ZENDING_GLTF_TRANSFORM_CLI: '',
    ZENDING_KTX_BIN: '',
  };

  // 第 1 次发布：冷优化并写入缓存
  const run1 = await optimizeDistAssetsInDirectoryWithHooks(
    distRun1,
    { cacheRootDir, enableMeshoptLossless: false, enableTextureTiering: false },
    { environment: isolatedEnv },
  );
  assert.equal(run1.optimizedCount, 1);
  assert.equal(run1.cacheHitCount, 0);
  const run1Bytes = await fs.readFile(path.join(distRun1, 'asset.glb'));

  // 第 2 次发布（全新临时 DIST 目录，相同源 GLB）：直接 cache-hit 命中并原子替换落盘
  const run2 = await optimizeDistAssetsInDirectoryWithHooks(
    distRun2,
    { cacheRootDir, enableMeshoptLossless: false, enableTextureTiering: false },
    { environment: isolatedEnv },
  );
  assert.equal(run2.cacheHitCount, 1);
  assert.equal(run2.optimizedCount, 0);
  assert.equal(run2.files[0].status, 'cache-hit');
  assert.deepEqual(run2.files[0].appliedSteps, run1.files[0].appliedSteps);
  assert.equal(sha256(await fs.readFile(path.join(distRun2, 'asset.glb'))), sha256(run1Bytes));

  // 第 3 次发布（源 GLB 内容变化）：指纹变化，未命中旧缓存，重新优化
  const run3 = await optimizeDistAssetsInDirectoryWithHooks(
    distRun3,
    { cacheRootDir, enableMeshoptLossless: false, enableTextureTiering: false },
    { environment: isolatedEnv },
  );
  assert.equal(run3.optimizedCount, 1);
  assert.equal(run3.cacheHitCount, 0);

  // 缓存损坏自愈：篡改缓存目录中所有 .glb 后重新执行，自动重建而不报错
  const cacheFiles = await fs.readdir(cacheRootDir);
  for (const name of cacheFiles) {
    if (name.endsWith('.glb')) {
      await fs.writeFile(path.join(cacheRootDir, name), Buffer.from('CORRUPTED-HALF-FILE'));
    }
  }
  const distRun4 = path.join(root, 'dist-run-4');
  await fs.mkdir(distRun4, { recursive: true });
  await fs.writeFile(path.join(distRun4, 'asset.glb'), glbV1);
  const run4 = await optimizeDistAssetsInDirectoryWithHooks(
    distRun4,
    { cacheRootDir, enableMeshoptLossless: false, enableTextureTiering: false },
    { environment: isolatedEnv },
  );
  assert.equal(run4.optimizedCount, 1);
  assert.equal(run4.cacheHitCount, 0);
  assert.equal(sha256(await fs.readFile(path.join(distRun4, 'asset.glb'))), sha256(run1Bytes));

  // LRU 容量上限淘汰验证
  const lruDir = path.join(root, 'lru-cache');
  let fakeNow = 1_700_000_000_000;
  const cache = new DistAssetOptimizationCache(lruDir, {
    maxEntries: 2,
    maxCacheBytes: 1024 * 1024,
    now: () => fakeNow,
  });
  const sig = computeDistOptimizationRecipeSignature({
    enableMaterialConsolidation: true,
    enableMeshoptLossless: false,
    enableTextureTiering: false,
    textureTier: 'high',
    preserveMaterialsStrictly: false,
    matchedProtectedNodeNames: [],
    toolchainFingerprint: 'meshopt:off|ktx:off',
  });
  const sampleOut = buildCompactMinimalGlb();
  const srcA = '1'.repeat(64);
  const srcB = '2'.repeat(64);
  const srcC = '3'.repeat(64);
  fakeNow += 1000;
  assert.equal(await cache.write(srcA, sig, sampleOut, ['bufferview-dedup']), true);
  fakeNow += 1000;
  assert.equal(await cache.write(srcB, sig, sampleOut, ['bufferview-dedup']), true);
  // 访问 srcA 刷新其 LRU 时间戳，使 srcB 成为最旧条目
  fakeNow += 1000;
  assert.ok(await cache.read(srcA, sig, sampleOut.length + 100));
  fakeNow += 1000;
  assert.equal(await cache.write(srcC, sig, sampleOut, ['bufferview-dedup']), true);
  // 超过 maxEntries=2 后，最久未访问的 srcB 应被淘汰，srcA 与 srcC 保留
  assert.equal(await cache.read(srcB, sig, sampleOut.length + 100), null);
  assert.ok(await cache.read(srcA, sig, sampleOut.length + 100));
  assert.ok(await cache.read(srcC, sig, sampleOut.length + 100));
});

test('受控并发度上限（maxConcurrency）、确定性排序与 enabled=false 快速跳过', async (t) => {
  const distDir = await makeTempDir(t, 'dist-opt-concurrency-');
  const names = ['f.glb', 'a.glb', 'd.glb', 'b.glb', 'e.glb', 'c.glb'];
  const sampleGlb = buildOptimizableGlb({ duplicateMaterials: true, redundantBinPaddingBytes: 4096 });
  await Promise.all(names.map((name) => fs.writeFile(path.join(distDir, name), sampleGlb)));

  // 先验证 enabled: false 不修改任何文件
  const disabledSummary = await optimizeDistAssetsInDirectory(distDir, { enabled: false });
  assert.equal(disabledSummary.enabled, false);
  assert.equal(disabledSummary.files.length, 0);
  assert.equal(sha256(await fs.readFile(path.join(distDir, 'a.glb'))), sha256(sampleGlb));

  // 验证 maxConcurrency = 2 时在途并发峰值绝不超过 2，且输出报告严格按路径排序
  let inFlight = 0;
  let peakInFlight = 0;
  const summary = await optimizeDistAssetsInDirectoryWithHooks(
    distDir,
    {
      enabled: true,
      maxConcurrency: 2,
      enableMeshoptLossless: false,
      enableTextureTiering: false,
    },
    {
      environment: {
        ZENDING_MESHOPT_TOOLCHAIN: '',
        ZENDING_GLTF_TRANSFORM_CLI: '',
        ZENDING_KTX_BIN: '',
      },
      onTaskStart: () => {
        inFlight += 1;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
      },
      onTaskEnd: () => {
        inFlight -= 1;
      },
      customPostTransform: async ({ currentBytes }) => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return { bytes: currentBytes, stepName: 'delay-probe' };
      },
    },
  );

  assert.equal(summary.optimizedCount, 6);
  assert.equal(peakInFlight, 2);
  assert.deepEqual(
    summary.files.map((item) => item.relativePath),
    ['a.glb', 'b.glb', 'c.glb', 'd.glb', 'e.glb', 'f.glb'],
  );
});
