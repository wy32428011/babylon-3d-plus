import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encodeModelGlb } from '../../scripts/lib/phase2AssetSemantics.mjs';
import {
  TEXTURE_TIER_MAX_SIZES,
  analyzeGlbOptimizationPlan,
  classifyGlbTextureSlots,
  computeTieredTextureDimensions,
  createTieredKtx2ExecutionPlan,
  inspectImageDimensions,
  resolveTextureTierMaxSize,
  selectKtx2CodecForSlot,
} from '../../scripts/lib/phase2TextureTiering.mjs';
import {
  conversionArguments,
  optimizeEnvironment,
  parseOptions,
} from '../../scripts/optimize-environment-glb.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function makeSyntheticPng(width, height, payloadBytes = 64) {
  const buf = Buffer.alloc(33 + payloadBytes, 0x2a);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function makeSyntheticJpeg(width, height, payloadBytes = 64) {
  const buf = Buffer.alloc(16 + payloadBytes, 0x44);
  buf[0] = 0xff; buf[1] = 0xd8; // SOI
  buf[2] = 0xff; buf[3] = 0xc0; // SOF0
  buf.writeUInt16BE(11, 4);
  buf[6] = 8;
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 3;
  return buf;
}

function makeSyntheticWebpVp8x(width, height) {
  const buf = Buffer.alloc(30, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

function makeSyntheticKtx2(width, height) {
  const buf = Buffer.alloc(32, 0);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32LE(width, 20);
  buf.writeUInt32LE(height, 24);
  return buf;
}

function buildMultiTextureGlb({ largeImages = true } = {}) {
  const pos = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const idx = Buffer.from(new Uint16Array([0, 1, 2]).buffer);
  const pad = largeImages ? 20_000 : 128;
  const imgColor = makeSyntheticPng(4096, 2048, pad);
  const imgNormal = makeSyntheticPng(2048, 2048, pad);
  const imgMr = makeSyntheticJpeg(1024, 1024, pad);
  const imgMixed = makeSyntheticPng(1024, 512, pad);
  const imgOdd = makeSyntheticPng(850, 644, pad);
  const imgOrphan = makeSyntheticPng(512, 512, 128);
  const imgAlreadyKtx2 = makeSyntheticKtx2(512, 512);

  const segments = [pos, idx, imgColor, imgNormal, imgMr, imgMixed, imgOdd, imgOrphan, imgAlreadyKtx2];
  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, i) => seg.copy(binary, bufferViews[i].byteOffset));

  const json = {
    asset: { version: '2.0', generator: 'phase2-texture-tiering-fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'device-node' }],
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    images: [
      { name: 'albedo.png', bufferView: 2, mimeType: 'image/png' },
      { name: 'normal.png', bufferView: 3, mimeType: 'image/png' },
      { name: 'roughness.jpg', bufferView: 4, mimeType: 'image/jpeg' },
      { name: 'shared-mixed.png', bufferView: 5, mimeType: 'image/png' },
      { name: 'odd-size.png', bufferView: 6, mimeType: 'image/png' },
      { name: 'orphan.png', bufferView: 7, mimeType: 'image/png' },
      { name: 'preencoded.ktx2', bufferView: 8, mimeType: 'image/ktx2' },
    ],
    textures: [
      { source: 0 },
      { source: 1 },
      { source: 2 },
      { source: 3 },
      { source: 4 },
      { extensions: { KHR_texture_basisu: { source: 6 } } },
    ],
    materials: [
      {
        name: 'mat-primary',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicRoughnessTexture: { index: 2 },
        },
        normalTexture: { index: 1 },
        emissiveTexture: { index: 4 },
      },
      {
        name: 'mat-mixed-reuse',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 3 },
        },
        normalTexture: { index: 3 },
        occlusionTexture: { index: 5 },
      },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
  };
  return encodeModelGlb(json, binary);
}

function buildGeometryDominatedGlb(triangles = 6000) {
  const vertexCount = triangles + 2;
  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i += 1) {
    positions[i * 3] = (i % 100) * 0.1;
    positions[i * 3 + 1] = Math.floor(i / 100) * 0.1;
    positions[i * 3 + 2] = Math.sin(i * 0.1);
  }
  const indices = new Uint32Array(triangles * 3);
  for (let t = 0; t < triangles; t += 1) {
    indices[t * 3] = 0;
    indices[t * 3 + 1] = t + 1;
    indices[t * 3 + 2] = t + 2;
  }
  const posBuf = Buffer.from(positions.buffer);
  const idxBuf = Buffer.from(indices.buffer);
  const binary = Buffer.concat([posBuf, idxBuf]);
  const json = {
    asset: { version: '2.0', generator: 'phase2-geom-fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'dense-mesh' }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: idxBuf.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: 'VEC3', min: [0, 0, -1], max: [10, 10, 1] },
      { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  };
  return encodeModelGlb(json, binary);
}

test('纯 Node 二进制头解析准确提取 PNG/JPEG/WebP/KTX2 宽高与 MIME', () => {
  assert.deepEqual(inspectImageDimensions(makeSyntheticPng(4096, 2048)), {
    width: 4096, height: 2048, detectedMimeType: 'image/png',
  });
  assert.deepEqual(inspectImageDimensions(makeSyntheticJpeg(1920, 1080)), {
    width: 1920, height: 1080, detectedMimeType: 'image/jpeg',
  });
  assert.deepEqual(inspectImageDimensions(makeSyntheticWebpVp8x(1024, 512)), {
    width: 1024, height: 512, detectedMimeType: 'image/webp',
  });
  assert.deepEqual(inspectImageDimensions(makeSyntheticKtx2(512, 256)), {
    width: 512, height: 256, detectedMimeType: 'image/ktx2',
  });
});

test('材质槽位识别与 auto 分槽：纯颜色槽走 ETC1S，数据槽与颜色+数据混合复用槽安全升格 UASTC', () => {
  const glb = buildMultiTextureGlb();
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  const slots = classifyGlbTextureSlots(json);

  assert.equal(slots[0].slotCategory, 'color');
  assert.deepEqual(slots[0].slots, ['baseColorTexture']);
  assert.equal(selectKtx2CodecForSlot(slots[0], 'auto').codec, 'etc1s');

  assert.equal(slots[1].slotCategory, 'data');
  assert.deepEqual(slots[1].slots, ['normalTexture']);
  assert.equal(selectKtx2CodecForSlot(slots[1], 'auto').codec, 'uastc');

  assert.equal(slots[2].slotCategory, 'data');
  assert.deepEqual(slots[2].slots, ['metallicRoughnessTexture']);
  assert.equal(selectKtx2CodecForSlot(slots[2], 'auto').codec, 'uastc');

  // 图片 3 同时被 baseColorTexture 和 normalTexture 复用 -> 必须安全升格为 UASTC
  assert.equal(slots[3].isMixedSlot, true);
  assert.equal(slots[3].slotCategory, 'mixed');
  assert.deepEqual(slots[3].slots, ['baseColorTexture', 'normalTexture']);
  const mixedDecision = selectKtx2CodecForSlot(slots[3], 'auto');
  assert.equal(mixedDecision.codec, 'uastc');
  assert.equal(mixedDecision.promotedToUastc, true);

  // 图片 4 为 emissiveTexture（颜色槽）-> auto 选 etc1s
  assert.equal(slots[4].slotCategory, 'color');
  assert.equal(selectKtx2CodecForSlot(slots[4], 'auto').codec, 'etc1s');

  // 图片 5 未被引用 -> 保守走 uastc
  assert.equal(slots[5].slotCategory, 'unreferenced');
  assert.equal(selectKtx2CodecForSlot(slots[5], 'auto').codec, 'uastc');

  // 图片 6 通过 KHR_texture_basisu 绑定在 occlusionTexture（数据槽）
  assert.equal(slots[6].slotCategory, 'data');
  assert.deepEqual(slots[6].slots, ['occlusionTexture']);
});

test('贴图分辨率 4 倍数分级计算与参数校验（high=2048, medium=1024, low=512）', () => {
  assert.equal(TEXTURE_TIER_MAX_SIZES.high, 2048);
  assert.equal(TEXTURE_TIER_MAX_SIZES.medium, 1024);
  assert.equal(TEXTURE_TIER_MAX_SIZES.low, 512);
  assert.equal(resolveTextureTierMaxSize({ textureTier: 'high' }), 2048);
  assert.equal(resolveTextureTierMaxSize({ textureTier: 'medium', maxTextureSize: 1024 }), 1024);
  assert.throws(() => resolveTextureTierMaxSize({ textureTier: 'high', maxTextureSize: 1024 }), /冲突/);
  assert.throws(() => resolveTextureTierMaxSize({ maxTextureSize: 1002 }), /4 的倍数/);
  assert.throws(() => resolveTextureTierMaxSize({ maxTextureSize: 32 }), /64/);

  // 4096x2048 -> medium(1024) = 1024x512（fit:'inside' 自然 4 倍数，无需 --power-of-two）
  const down = computeTieredTextureDimensions(4096, 2048, 1024);
  assert.deepEqual(down.targetSize, [1024, 512]);
  assert.deepEqual(down.resizeLimit, [1024, 512]);
  assert.equal(down.needsResize, true);
  assert.equal(down.powerOfTwo, false);
  assert.equal(down.resizeReason, 'exceeds-max-texture-size');

  // 非等比大图 3000x1777 -> 1024：fit:'inside' 会得 1024x607（非 4 倍数），因此前置 resize 至 1024x1024 并开启 --power-of-two -> 1024x512
  const oddRatio = computeTieredTextureDimensions(3000, 1777, 1024);
  assert.deepEqual(oddRatio.resizeLimit, [1024, 1024]);
  assert.deepEqual(oddRatio.targetSize, [1024, 512]);
  assert.equal(oddRatio.needsResize, true);
  assert.equal(oddRatio.powerOfTwo, true);
  assert.equal(oddRatio.targetSize[0] % 4, 0);
  assert.equal(oddRatio.targetSize[1] % 4, 0);
  assert.equal(oddRatio.resizeReason, 'exceeds-max-texture-size-with-power-of-two');

  // 非 2 的幂上限 768 + 非 4 倍数比例 1500x999：前置压至 maxPot=512 再 --power-of-two，确保输出绝不超过 768
  const nonPotLimit = computeTieredTextureDimensions(1500, 999, 768);
  assert.deepEqual(nonPotLimit.resizeLimit, [512, 512]);
  assert.equal(nonPotLimit.powerOfTwo, true);
  assert.ok(nonPotLimit.targetSize[0] <= 768 && nonPotLimit.targetSize[1] <= 768);
  assert.equal(nonPotLimit.targetSize[0] % 4, 0);
  assert.equal(nonPotLimit.targetSize[1] % 4, 0);

  // 未超上限但非 4 倍数 850x644：显式开启分级时通过 --power-of-two 对齐为 2 的幂（1024x512 <= 1024），不前置无效 resize；未开启分级时不重采样
  const aligned = computeTieredTextureDimensions(850, 644, 1024);
  assert.deepEqual(aligned.targetSize, [1024, 512]);
  assert.equal(aligned.resizeLimit, null);
  assert.equal(aligned.needsResize, false);
  assert.equal(aligned.powerOfTwo, true);
  assert.equal(aligned.resizeReason, 'align-power-of-two-for-multiple-of-four');

  const noResample = computeTieredTextureDimensions(850, 644, null);
  assert.deepEqual(noResample.targetSize, [850, 644]);
  assert.equal(noResample.needsResize, false);
  assert.equal(noResample.powerOfTwo, false);
});

test('KTX2 分级 + auto 分槽执行规划正确生成 fit:inside resizeSteps 与带/不带 --power-of-two 的 encodeSteps', () => {
  const mkTex = (name, size, mimeType = 'image/png') => ({
    getName: () => name,
    getSize: () => size,
    getMimeType: () => mimeType,
    getImage: () => new Uint8Array([1, 2, 3, 4]),
  });
  const textures = [
    mkTex('albedo.png', [4096, 2048]),
    mkTex('normal.png', [2048, 2048]),
    mkTex('mixed.png', [1024, 512]),
    mkTex('odd.png', [850, 644]),
    mkTex('done.ktx2', [512, 512], 'image/ktx2'),
  ];
  const slotInfos = [
    { imageIndex: 0, slots: ['baseColorTexture'], hasColorSlot: true, hasDataSlot: false, isMixedSlot: false, slotCategory: 'color' },
    { imageIndex: 1, slots: ['normalTexture'], hasColorSlot: false, hasDataSlot: true, isMixedSlot: false, slotCategory: 'data' },
    { imageIndex: 2, slots: ['baseColorTexture', 'normalTexture'], hasColorSlot: true, hasDataSlot: true, isMixedSlot: true, slotCategory: 'mixed' },
    { imageIndex: 3, slots: ['emissiveTexture'], hasColorSlot: true, hasDataSlot: false, isMixedSlot: false, slotCategory: 'color' },
    { imageIndex: 4, slots: ['occlusionTexture'], hasColorSlot: false, hasDataSlot: true, isMixedSlot: false, slotCategory: 'data' },
  ];

  const plan = createTieredKtx2ExecutionPlan(textures, {
    ktx2Codec: 'auto',
    textureTier: 'medium',
    slotInfos,
  });
  assert.equal(plan.pixelResampling, true);
  assert.equal(plan.maxTextureSize, 1024);
  assert.equal(plan.selected.length, 4);
  assert.equal(plan.skipped.length, 1);
  assert.equal(plan.skipped[0].reason, 'already-compressed-or-unsupported-format');

  // 仅需前置 resize 2 张：albedo(1024x512)、normal(1024x1024)；odd(850x644) 走 --power-of-two 不做会产出 848x642 的无效 resize
  assert.equal(plan.resizeSteps.length, 2);
  const resizeArgs = plan.resizeSteps.map((step) => step.buildArgs('in.glb', 'out.glb'));
  assert.ok(resizeArgs.some((args) => args.includes('--width') && args.includes('1024') && args.includes('512')));
  assert.ok(resizeArgs.some((args) => args.includes('--width') && args.includes('1024') && args.includes('1024')));

  // 编码分为 3 组：uastc(normal+mixed, 非 pot)、etc1s(albedo, 非 pot)、etc1s(odd, --power-of-two)
  assert.equal(plan.encodeSteps.length, 3);
  const uastcStep = plan.encodeSteps.find((step) => step.codec === 'uastc' && !step.powerOfTwo);
  const etc1sPlainStep = plan.encodeSteps.find((step) => step.codec === 'etc1s' && !step.powerOfTwo);
  const etc1sPotStep = plan.encodeSteps.find((step) => step.codec === 'etc1s' && step.powerOfTwo);
  assert.deepEqual(uastcStep.textureIndices, [1, 2]);
  assert.deepEqual(etc1sPlainStep.textureIndices, [0]);
  assert.deepEqual(etc1sPotStep.textureIndices, [3]);
  assert.equal(uastcStep.buildArgs('a.glb', 'b.glb').includes('--power-of-two'), false);
  assert.equal(etc1sPlainStep.buildArgs('a.glb', 'b.glb').includes('--power-of-two'), false);
  assert.equal(etc1sPotStep.buildArgs('a.glb', 'b.glb').includes('--power-of-two'), true);
  assert.deepEqual(uastcStep.buildArgs('a.glb', 'b.glb').slice(0, 7), ['uastc', 'a.glb', 'b.glb', '--level', '2', '--zstd', '5']);
  assert.deepEqual(etc1sPlainStep.buildArgs('a.glb', 'b.glb').slice(0, 7), ['etc1s', 'a.glb', 'b.glb', '--quality', '128', '--compression', '1']);

  // 验证原有默认 conversionArguments 完全向后兼容
  assert.deepEqual(conversionArguments('ktx2', 'a', 'b'), ['uastc', 'a', 'b', '--level', '2', '--zstd', '5', '--jobs', '2']);
  assert.deepEqual(conversionArguments('ktx2', 'a', 'b', { ktx2Codec: 'etc1s' }), ['etc1s', 'a', 'b', '--quality', '128', '--compression', '1', '--jobs', '2']);
});

test('零外部依赖 --plan-only 精确分析贴图主导与几何主导模型，并保证不修改原文件', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'phase2-plan-only-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('phase2-plan-only-'));
    await rm(root, { recursive: true, force: true });
  });

  const textureGlbBytes = buildMultiTextureGlb({ largeImages: true });
  const textureGlbPath = path.join(root, 'texture-heavy.glb');
  const textureReportPath = path.join(root, 'texture-heavy.plan.json');
  await writeFile(textureGlbPath, textureGlbBytes);
  const beforeHash = sha256(textureGlbBytes);

  // 即使禁用外部 CLI 环境变量，--plan-only 仍完全零依赖成功运行
  const options = parseOptions([
    textureGlbPath,
    '--plan-only',
    '--ktx2-codec',
    'auto',
    '--texture-tier',
    'medium',
    '--report',
    textureReportPath,
  ]);
  assert.equal(options.planOnly, true);
  assert.equal(options.maxTextureSize, 1024);

  const report = await optimizeEnvironment(options, {
    ZENDING_GLTF_TRANSFORM_CLI: 'must-not-be-loaded',
    ZENDING_MESHOPT_TOOLCHAIN: 'must-not-be-loaded',
  });
  assert.equal(report.status, 'PLAN_ONLY');
  assert.equal(report.sourceUnchanged, true);
  assert.ok(report.byteBreakdown.imageRatio > 0.9, '贴图占比应大于 90%');
  assert.ok(report.byteBreakdown.geometryRatio < 0.05);
  assert.equal(report.recommendations.primaryRoute, 'p1-ktx2');
  assert.equal(report.recommendations.routes.p2DracoTierB.applicable, false);
  assert.equal(report.texturePlan.totalImages, 7);
  assert.equal(report.texturePlan.eligibleForKtx2Count, 6);
  assert.equal(report.texturePlan.uastcCount, 4); // normal + mr + mixed(promoted) + orphan
  assert.equal(report.texturePlan.etc1sCount, 2); // albedo + odd(emissive)
  assert.equal(report.texturePlan.resizeCount, 3);
  assert.equal(sha256(await readFile(textureGlbPath)), beforeHash);

  const savedPlan = JSON.parse(await readFile(textureReportPath, 'utf8'));
  assert.equal(savedPlan.recommendations.primaryRoute, 'p1-ktx2');
  // 已有报告拒绝覆盖
  await assert.rejects(optimizeEnvironment(options), /拒绝覆盖/);

  // 几何主导高面数模型应推荐 P2 Draco 档位 B
  const geomPlan = analyzeGlbOptimizationPlan(buildGeometryDominatedGlb(6000), {
    ktx2Codec: 'auto',
    minGeometryRatio: 0.3,
  });
  assert.ok(geomPlan.byteBreakdown.geometryRatio > 0.9);
  assert.equal(geomPlan.meshSummary.triangleCount, 6000);
  assert.equal(geomPlan.recommendations.primaryRoute, 'p2-draco-tier-b');
  assert.equal(geomPlan.recommendations.routes.p2DracoTierB.applicable, true);
  assert.equal(geomPlan.recommendations.routes.p1Ktx2.applicable, false);
});
