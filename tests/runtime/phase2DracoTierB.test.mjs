import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encodeModelGlb } from '../../scripts/lib/phase2AssetSemantics.mjs';
import {
  DRACO_EXTENSION,
  LARGE_SCENE_DRACO_GUARD,
  loadBuiltinDracoCodecs,
  optimizePhase2DracoTierB,
  resolvePrimitiveQuantizationPolicy,
  verifyDracoGlbOutput,
} from '../../scripts/lib/phase2DracoTierB.mjs';
import { optimizeEnvironment, parseOptions } from '../../scripts/optimize-environment-glb.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X8R8AAAAASUVORK5CYII=',
  'base64',
);

/** 生成无退化极点的 3D 圆环面（Torus），确保全部三角形面积 > 0，供严格面数等价回验。 */
function generateTorusGeometry(majorSegments = 32, minorSegments = 64, majorRadius = 2.0, minorRadius = 0.6) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= majorSegments; i += 1) {
    const u = (i * 2 * Math.PI) / majorSegments;
    const cosU = Math.cos(u);
    const sinU = Math.sin(u);
    for (let j = 0; j <= minorSegments; j += 1) {
      const v = (j * 2 * Math.PI) / minorSegments;
      const cosV = Math.cos(v);
      const sinV = Math.sin(v);
      const radial = majorRadius + minorRadius * cosV;
      positions.push(radial * cosU, minorRadius * sinV, radial * sinU);
      normals.push(cosV * cosU, sinV, cosV * sinU);
      uvs.push(i / majorSegments, j / minorSegments);
    }
  }
  const stride = minorSegments + 1;
  for (let i = 0; i < majorSegments; i += 1) {
    for (let j = 0; j < minorSegments; j += 1) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint16Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

/** 生成含南北极零面积退化面的 UV 球体，供退化面安全裁剪边界回归使用。 */
function generateUvSphereGeometry(latSegments = 16, lonSegments = 32, radius = 1.5) {
  const positions = [];
  const indices = [];
  for (let lat = 0; lat <= latSegments; lat += 1) {
    const theta = (lat * Math.PI) / latSegments;
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);
    for (let lon = 0; lon <= lonSegments; lon += 1) {
      const phi = (lon * 2 * Math.PI) / lonSegments;
      positions.push(Math.cos(phi) * sinTheta * radius, cosTheta * radius, Math.sin(phi) * sinTheta * radius);
    }
  }
  const stride = lonSegments + 1;
  for (let lat = 0; lat < latSegments; lat += 1) {
    for (let lon = 0; lon < lonSegments; lon += 1) {
      const a = lat * stride + lon;
      const b = a + stride;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    indices: new Uint16Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

function buildGeometryDominatedSphereGlb({ includeAnimation = true, includeSkinAttrs = false } = {}) {
  const sphere = generateTorusGeometry(32, 64, 2.0, 0.6);
  const posBuf = Buffer.from(sphere.positions.buffer);
  const nrmBuf = Buffer.from(sphere.normals.buffer);
  const uvBuf = Buffer.from(sphere.uvs.buffer);
  const idxBuf = Buffer.from(sphere.indices.buffer);
  const animTimeBuf = Buffer.from(new Float32Array([0, 1]).buffer);
  const animTransBuf = Buffer.from(new Float32Array([0, 0, 0, 0, 1, 0]).buffer);

  const segments = [posBuf, nrmBuf, uvBuf, idxBuf, TINY_PNG];
  if (includeAnimation) segments.push(animTimeBuf, animTransBuf);
  if (includeSkinAttrs) {
    const joints = new Uint16Array(sphere.vertexCount * 4);
    const weights = new Float32Array(sphere.vertexCount * 4);
    for (let i = 0; i < sphere.vertexCount; i += 1) {
      joints[i * 4] = i % 2;
      weights[i * 4] = 1;
    }
    segments.push(Buffer.from(joints.buffer), Buffer.from(weights.buffer));
  }

  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, i) => seg.copy(binary, bufferViews[i].byteOffset));

  const accessors = [
    { bufferView: 0, componentType: 5126, count: sphere.vertexCount, type: 'VEC3', min: [-2.5, -2.5, -2.5], max: [2.5, 2.5, 2.5] },
    { bufferView: 1, componentType: 5126, count: sphere.vertexCount, type: 'VEC3' },
    { bufferView: 2, componentType: 5126, count: sphere.vertexCount, type: 'VEC2' },
    { bufferView: 3, componentType: 5123, count: sphere.indices.length, type: 'SCALAR' },
  ];
  const primitiveAttributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 };
  const animations = [];
  let nextView = 5;
  if (includeAnimation) {
    const timeAcc = accessors.length;
    accessors.push({ bufferView: nextView++, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] });
    const transAcc = accessors.length;
    accessors.push({ bufferView: nextView++, componentType: 5126, count: 2, type: 'VEC3' });
    animations.push({
      name: 'lift-motion',
      samplers: [{ input: timeAcc, output: transAcc, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
    });
  }
  if (includeSkinAttrs) {
    primitiveAttributes.JOINTS_0 = accessors.length;
    accessors.push({ bufferView: nextView, componentType: 5123, count: sphere.vertexCount, type: 'VEC4' });
    primitiveAttributes.WEIGHTS_0 = accessors.length;
    accessors.push({ bufferView: nextView + 1, componentType: 5126, count: sphere.vertexCount, type: 'VEC4' });
  }

  const json = {
    asset: { version: '2.0', generator: 'phase2-draco-sphere-fixture' },
    scene: 0,
    scenes: [{ name: 'SphereScene', nodes: [0] }],
    nodes: [{ name: 'HighPolySphere', mesh: 0, translation: [0, 2.5, 0] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors,
    images: [{ name: 'albedo', bufferView: 4, mimeType: 'image/png' }],
    textures: [{ source: 0 }],
    materials: [{ name: 'metal', pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0.7 } }],
    meshes: [{ name: 'SphereMesh', primitives: [{ attributes: primitiveAttributes, indices: 3, material: 0 }] }],
    ...(animations.length ? { animations } : {}),
  };
  return { bytes: encodeModelGlb(json, binary), sphere };
}

function buildTextureDominatedGlb() {
  const sphere = generateTorusGeometry(12, 24, 1.0, 0.3);
  const posBuf = Buffer.from(sphere.positions.buffer);
  const idxBuf = Buffer.from(sphere.indices.buffer);
  const hugeImage = Buffer.alloc(160 * 1024, 0x55);
  TINY_PNG.copy(hugeImage, 0);

  const segments = [posBuf, idxBuf, hugeImage];
  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, i) => seg.copy(binary, bufferViews[i].byteOffset));

  const json = {
    asset: { version: '2.0', generator: 'phase2-texture-heavy-fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'TextureHeavyNode', mesh: 0 }],
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: sphere.vertexCount, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5123, count: sphere.indices.length, type: 'SCALAR' },
    ],
    images: [{ name: 'huge.png', bufferView: 2, mimeType: 'image/png' }],
    textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
  };
  return encodeModelGlb(json, binary);
}

function buildMixedMorphAndLineGlb() {
  const sphere = generateTorusGeometry(24, 48, 2.0, 0.5);
  const morphPos = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const morphDelta = Buffer.from(new Float32Array([0, 0.5, 0, 0, 0.5, 0, 0, 0.5, 0]).buffer);
  const morphIdx = Buffer.from(new Uint16Array([0, 1, 2]).buffer);
  const linePos = Buffer.from(new Float32Array([0, 0, 0, 2, 0, 0]).buffer);
  const spherePos = Buffer.from(sphere.positions.buffer);
  const sphereIdx = Buffer.from(sphere.indices.buffer);

  const segments = [morphPos, morphDelta, morphIdx, linePos, spherePos, sphereIdx];
  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, i) => seg.copy(binary, bufferViews[i].byteOffset));

  const json = {
    asset: { version: '2.0', generator: 'phase2-morph-line-mixed-fixture' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2] }],
    nodes: [
      { name: 'MorphNode', mesh: 0 },
      { name: 'LineNode', mesh: 1 },
      { name: 'CompressibleNode', mesh: 2 },
    ],
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 3, componentType: 5126, count: 2, type: 'VEC3', min: [0, 0, 0], max: [2, 0, 0] },
      { bufferView: 4, componentType: 5126, count: sphere.vertexCount, type: 'VEC3', min: [-2, -2, -2], max: [2, 2, 2] },
      { bufferView: 5, componentType: 5123, count: sphere.indices.length, type: 'SCALAR' },
    ],
    meshes: [
      {
        name: 'MorphMesh',
        primitives: [{ attributes: { POSITION: 0 }, indices: 2, targets: [{ POSITION: 1 }] }],
        weights: [0],
      },
      {
        name: 'LineMesh',
        primitives: [{ attributes: { POSITION: 3 }, mode: 1 }],
      },
      {
        name: 'CompressibleSphere',
        primitives: [{ attributes: { POSITION: 4 }, indices: 5 }],
      },
    ],
  };
  return { bytes: encodeModelGlb(json, binary), sphere };
}

test('P2 档位 B：高面数几何主导 GLB 真实 Draco WASM 编码 + 产品解码器回验 + Babylon 加载器实测', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'phase2-draco-tierb-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('phase2-draco-tierb-'));
    await rm(root, { recursive: true, force: true });
  });

  const { bytes: sourceBytes, sphere } = buildGeometryDominatedSphereGlb({ includeAnimation: true, includeSkinAttrs: true });
  const inputPath = path.join(root, 'sphere.glb');
  const outputPath = path.join(root, 'sphere.draco.glb');
  await writeFile(inputPath, sourceBytes);
  const beforeHash = sha256(sourceBytes);

  const options = parseOptions([inputPath, outputPath, '--mode', 'model-draco']);
  const report = await optimizeEnvironment(options);

  assert.equal(report.status, 'PASS');
  assert.equal(report.sourceUnchanged, true);
  assert.equal(sha256(await readFile(inputPath)), beforeHash, '源文件必须逐字节不变');

  const outBytes = await readFile(outputPath);
  assert.ok(outBytes.length < sourceBytes.length * 0.4, `Draco 应显著压缩高面数几何：${sourceBytes.length} -> ${outBytes.length}`);
  assert.ok(report.after.geometryReductionRatio > 0.65);
  assert.equal(report.draco.compressedPrimitiveCount, 1);
  assert.equal(report.draco.skippedPrimitiveCount, 0);
  assert.equal(report.draco.compressedPrimitives[0].triangles, sphere.triangleCount);
  assert.equal(report.draco.compressedPrimitives[0].removedDegenerateTriangles, 0);
  assert.ok(report.draco.maxPositionError < 0.002, `14-bit 位置最大误差应极小：${report.draco.maxPositionError}`);
  assert.ok(report.draco.rmsePositionError <= report.draco.maxPositionError);

  // 检查 glTF 2.0 KHR_draco_mesh_compression 结构规范与元数据保留
  const jsonLen = outBytes.readUInt32LE(12);
  const outJson = JSON.parse(outBytes.subarray(20, 20 + jsonLen).toString('utf8'));
  assert.ok(outJson.extensionsUsed.includes(DRACO_EXTENSION));
  assert.ok(outJson.extensionsRequired.includes(DRACO_EXTENSION));
  assert.equal(outJson.nodes[0].name, 'HighPolySphere');
  assert.equal(outJson.materials[0].name, 'metal');
  assert.equal(outJson.images.length, 1);
  assert.equal(outJson.animations.length, 1);
  assert.equal(outJson.animations[0].name, 'lift-motion');
  const prim = outJson.meshes[0].primitives[0];
  assert.ok(prim.extensions?.[DRACO_EXTENSION]);
  for (const accIndex of Object.values(prim.attributes)) {
    assert.equal(Object.hasOwn(outJson.accessors[accIndex], 'bufferView'), false);
  }
  assert.equal(outJson.accessors[prim.attributes.POSITION].min.length, 3);
  assert.equal(outJson.accessors[prim.attributes.POSITION].max.length, 3);

  // 确认报告落盘且二次运行拒绝覆盖
  const diskReport = JSON.parse(await readFile(`${outputPath}.report.json`, 'utf8'));
  assert.equal(diskReport.status, 'PASS');
  await assert.rejects(optimizeEnvironment(options), /拒绝覆盖/);

  // 使用 Babylon 9.12 NullEngine + 官方 glTF Loader + 本仓产品 Draco 解码器真实加载输出 GLB
  const codecs = await loadBuiltinDracoCodecs();
  const { NullEngine } = await import('@babylonjs/core/Engines/nullEngine.js');
  const { Scene } = await import('@babylonjs/core/scene.js');
  const { ImportMeshAsync } = await import('@babylonjs/core/Loading/sceneLoader.js');
  const { DracoDecoder } = await import('@babylonjs/core/Meshes/Compression/dracoDecoder.js');
  await import('@babylonjs/loaders/glTF/index.js');

  const previousConfig = DracoDecoder.DefaultConfiguration;
  DracoDecoder.ResetDefault();
  DracoDecoder.DefaultConfiguration = {
    numWorkers: 0,
    // Babylon 9.12 _IsConfigurationAvailable 尚有 "TODO: Account for jsModule"，需保留 fallbackUrl 占位通过可用性检查
    fallbackUrl: 'in-memory-local-draco-decoder',
    jsModule: () => Promise.resolve(codecs.decoderModule),
  };
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const loaded = await ImportMeshAsync(new Uint8Array(outBytes), scene, { pluginExtension: '.glb' });
    const mesh = loaded.meshes.find((m) => m.name === 'HighPolySphere');
    assert.ok(mesh, 'Babylon glTF Loader 应正常载入 Draco 压缩网格');
    assert.equal(mesh.getTotalIndices(), sphere.triangleCount * 3);
    assert.ok(mesh.getTotalVertices() > 0 && mesh.getTotalVertices() <= sphere.vertexCount);
    assert.ok(mesh.getVerticesData('position')?.length === mesh.getTotalVertices() * 3);
    assert.ok(mesh.getVerticesData('normal')?.length === mesh.getTotalVertices() * 3);
    assert.ok(mesh.getVerticesData('uv')?.length === mesh.getTotalVertices() * 2);
  } finally {
    scene.dispose();
    engine.dispose();
    DracoDecoder.ResetDefault();
    DracoDecoder.DefaultConfiguration = previousConfig;
  }
});

test('几何占比门槛保护：贴图主导 GLB 默认跳过并建议 P1 KTX2，--force-draco 可显式执行', async () => {
  const source = buildTextureDominatedGlb();
  const skipped = await optimizePhase2DracoTierB(source, { minGeometryRatio: 0.3, forceDraco: false });
  assert.equal(skipped.status, 'SKIPPED_THRESHOLD');
  assert.equal(skipped.improved, false);
  assert.equal(skipped.reason, 'geometry-ratio-below-threshold');
  assert.match(skipped.recommendation, /KTX2/);
  assert.deepEqual(skipped.bytes, source, '跳过时必须原样保留源字节');

  const forced = await optimizePhase2DracoTierB(source, { minGeometryRatio: 0.3, forceDraco: true });
  assert.equal(forced.status, 'PASS');
  assert.equal(forced.improved, true);
  assert.ok(forced.bytes.length < source.length);
  assert.equal(forced.compressedPrimitives.length, 1);
});

test('高风险图元豁免：Morph Targets 与非三角图元原样保留，同包普通三角图元正常 Draco 压缩', async () => {
  const { bytes: source, sphere } = buildMixedMorphAndLineGlb();
  const result = await optimizePhase2DracoTierB(source, { minGeometryRatio: 0.3 });
  assert.equal(result.status, 'PASS');
  assert.equal(result.improved, true);
  assert.equal(result.compressedPrimitives.length, 1);
  assert.equal(result.compressedPrimitives[0].meshIndex, 2);
  assert.equal(result.compressedPrimitives[0].triangles, sphere.triangleCount);

  assert.equal(result.skippedPrimitives.length, 2);
  assert.deepEqual(
    result.skippedPrimitives.map(({ meshIndex, reason }) => ({ meshIndex, reason })),
    [
      { meshIndex: 0, reason: 'has-morph-targets' },
      { meshIndex: 1, reason: 'non-triangle-mode-1' },
    ],
  );

  // 确认 MorphMesh 和 LineMesh 的原始顶点数据完整留存且未被写入 KHR_draco_mesh_compression
  const jsonLen = result.bytes.readUInt32LE(12);
  const outJson = JSON.parse(result.bytes.subarray(20, 20 + jsonLen).toString('utf8'));
  assert.equal(outJson.meshes[0].primitives[0].extensions?.[DRACO_EXTENSION], undefined);
  assert.equal(outJson.meshes[0].primitives[0].targets.length, 1);
  assert.equal(outJson.meshes[1].primitives[0].extensions?.[DRACO_EXTENSION], undefined);
  assert.equal(outJson.meshes[1].primitives[0].mode, 1);
  assert.ok(outJson.meshes[2].primitives[0].extensions?.[DRACO_EXTENSION]);
});

test('含极点零面积退化面的网格安全裁剪退化面且非退化有效面零丢失', async () => {
  const uvSphere = generateUvSphereGeometry(16, 32, 1.5);
  const posBuf = Buffer.from(uvSphere.positions.buffer);
  const idxBuf = Buffer.from(uvSphere.indices.buffer);
  const binary = Buffer.concat([posBuf, idxBuf]);
  const glb = encodeModelGlb({
    asset: { version: '2.0', generator: 'phase2-uv-sphere-degenerate-fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'UvSphere', mesh: 0 }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length },
      { buffer: 0, byteOffset: posBuf.length, byteLength: idxBuf.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: uvSphere.vertexCount, type: 'VEC3', min: [-1.5, -1.5, -1.5], max: [1.5, 1.5, 1.5] },
      { bufferView: 1, componentType: 5123, count: uvSphere.indices.length, type: 'SCALAR' },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
  }, binary);

  const result = await optimizePhase2DracoTierB(glb);
  assert.equal(result.status, 'PASS');
  assert.equal(result.improved, true);
  assert.ok(result.bytes.length < glb.length * 0.5);
  assert.ok(result.compressedPrimitives[0].removedDegenerateTriangles > 0);
  assert.ok(result.compressedPrimitives[0].triangles <= uvSphere.triangleCount);
});

test('含 EXT_meshopt_compression 混合容器保守保留原资产，不越界不损坏已有压缩流', async () => {
  const torus = generateTorusGeometry(16, 32, 1.5, 0.4);
  const posBuf = Buffer.from(torus.positions.buffer);
  const idxBuf = Buffer.from(torus.indices.buffer);
  const fakeMeshoptCompressed = Buffer.alloc(64, 0xab);
  const binary = Buffer.concat([fakeMeshoptCompressed, posBuf, idxBuf]);
  const glb = encodeModelGlb({
    asset: { version: '2.0', generator: 'phase2-mixed-meshopt-fixture' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'MeshoptMeshNode', mesh: 0 }, { name: 'RawMeshNode', mesh: 1 }],
    buffers: [
      { byteLength: binary.length },
      { byteLength: 409600, extensions: { EXT_meshopt_compression: { fallback: true } } },
    ],
    bufferViews: [
      {
        buffer: 1,
        byteOffset: 0,
        byteLength: 409600,
        extensions: {
          EXT_meshopt_compression: {
            buffer: 0,
            byteOffset: 0,
            byteLength: fakeMeshoptCompressed.length,
            byteStride: 12,
            count: 34133,
            mode: 'ATTRIBUTES',
            filter: 'NONE',
          },
        },
      },
      { buffer: 0, byteOffset: fakeMeshoptCompressed.length, byteLength: posBuf.length },
      { buffer: 0, byteOffset: fakeMeshoptCompressed.length + posBuf.length, byteLength: idxBuf.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5126, count: torus.vertexCount, type: 'VEC3', min: [-2, -2, -2], max: [2, 2, 2] },
      { bufferView: 2, componentType: 5123, count: torus.indices.length, type: 'SCALAR' },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 } }] },
      { primitives: [{ attributes: { POSITION: 1 }, indices: 2 }] },
    ],
    extensionsUsed: ['EXT_meshopt_compression'],
    extensionsRequired: ['EXT_meshopt_compression'],
  }, binary);

  const result = await optimizePhase2DracoTierB(glb, { forceDraco: true });
  assert.equal(result.status, 'NO_CHANGE');
  assert.equal(result.improved, false);
  assert.equal(result.reason, 'has-meshopt-or-bufferview-extensions');
  assert.deepEqual(result.bytes, glb, '含 EXT_meshopt_compression 的混合 GLB 必须逐字节原样保留');
});

test('精度门禁（Oracle）拦截超阈值误差与损坏 Draco 载荷，非法 CLI 参数明确拒绝', async () => {
  const { bytes: source } = buildGeometryDominatedSphereGlb({ includeAnimation: false });
  await assert.rejects(
    optimizePhase2DracoTierB(source, { positionBits: 6, maxPositionError: 1e-6 }),
    /精度回验失败/,
  );

  const valid = await optimizePhase2DracoTierB(source);
  const codecs = await loadBuiltinDracoCodecs();
  // 精确定位到 KHR_draco_mesh_compression.bufferView 载荷字节并篡改，独立回验必须拒绝
  const corrupted = Buffer.from(valid.bytes);
  const cJsonLen = corrupted.readUInt32LE(12);
  const cJson = JSON.parse(corrupted.subarray(20, 20 + cJsonLen).toString('utf8'));
  const dracoView = cJson.bufferViews[cJson.meshes[0].primitives[0].extensions[DRACO_EXTENSION].bufferView];
  const binStart = 28 + cJsonLen + (dracoView.byteOffset ?? 0);
  corrupted[binStart] ^= 0xff;
  corrupted[binStart + 1] ^= 0xff;
  corrupted[binStart + 2] ^= 0xff;
  assert.throws(() => verifyDracoGlbOutput(source, corrupted, codecs.decoderModule), /解码回验|误差|长度|TRIANGULAR_MESH/);

  for (const badArgs of [
    ['a.glb', 'b.glb', '--mode', 'model-draco', '--draco-position-bits', '2'],
    ['a.glb', 'b.glb', '--mode', 'model-draco', '--min-geometry-ratio', '1.5'],
    ['a.glb', 'b.glb', '--mode', 'model-draco', '--max-position-error', '-0.1'],
    ['a.glb', 'b.glb', '--mode', 'ktx2', '--ktx2-codec', 'invalid'],
  ]) {
    assert.throws(() => parseOptions(badArgs));
  }
});

/** 构造 520m 大跨度合并细立柱与高平铺 UV 网格，并附加一片孤立零面积退化面用于精度门禁回归。 */
function buildLargeSpanSlenderFenceGlb({ uvSpan = 64, extremeUvSpan = 320 } = {}) {
  const buildFencePrimitive = (spanX, spanZ, uvScale, addIsolatedDegenerate) => {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    const postCount = 180;
    const postWidth = 0.028;
    const postHeight = 1.95;

    for (let i = 0; i < postCount; i += 1) {
      const t = i / (postCount - 1);
      const cx = -spanX * 0.5 + t * spanX;
      const cz = i % 2 === 0 ? -spanZ * 0.5 : spanZ * 0.5;
      const x0 = cx - postWidth * 0.5;
      const x1 = cx + postWidth * 0.5;
      const z0 = cz - postWidth * 0.5;
      const z1 = cz + postWidth * 0.5;
      const u0 = t * uvScale;
      const u1 = u0 + 0.05;
      const base = positions.length / 3;
      const verts = [
        [x0, 0, z0, 0, 0, -1, u0, 0],
        [x1, 0, z0, 0, 0, -1, u1, 0],
        [x1, postHeight, z0, 0, 0, -1, u1, 1],
        [x0, postHeight, z0, 0, 0, -1, u0, 1],
        [x0, 0, z1, 0, 0, 1, u0, 0],
        [x1, 0, z1, 0, 0, 1, u1, 0],
        [x1, postHeight, z1, 0, 0, 1, u1, 1],
        [x0, postHeight, z1, 0, 0, 1, u0, 1],
      ];
      for (const v of verts) {
        positions.push(v[0], v[1], v[2]);
        normals.push(v[3], v[4], v[5]);
        uvs.push(v[6], v[7]);
      }
      indices.push(
        base + 0, base + 1, base + 2, base + 0, base + 2, base + 3,
        base + 4, base + 6, base + 5, base + 4, base + 7, base + 6,
        base + 0, base + 4, base + 5, base + 0, base + 5, base + 1,
        base + 3, base + 2, base + 6, base + 3, base + 6, base + 7,
      );
    }

    if (addIsolatedDegenerate) {
      // 模拟远离有效几何 0.25m 的孤立零面积退化废片（两顶点重合，会被 Edgebreaker 裁剪），验证不产生假位置误差
      const base = positions.length / 3;
      positions.push(0, 0.25, 0, 0, 0.25, 0, 0.5, 0.25, 0);
      normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
      uvs.push(0, 0, 0, 0, 1, 0);
      indices.push(base, base + 1, base + 2);
    }

    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      uvs: new Float32Array(uvs),
      indices: new Uint16Array(indices),
      vertexCount: positions.length / 3,
    };
  };

  const p0 = buildFencePrimitive(520, 480, uvSpan, true);
  const p1 = buildFencePrimitive(500, 460, extremeUvSpan, false);
  const segments = [
    Buffer.from(p0.positions.buffer),
    Buffer.from(p0.normals.buffer),
    Buffer.from(p0.uvs.buffer),
    Buffer.from(p0.indices.buffer),
    Buffer.from(p1.positions.buffer),
    Buffer.from(p1.normals.buffer),
    Buffer.from(p1.uvs.buffer),
    Buffer.from(p1.indices.buffer),
  ];

  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, i) => seg.copy(binary, bufferViews[i].byteOffset));

  const json = {
    asset: { version: '2.0', generator: 'phase2-large-span-fence-fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'LargeFactoryFence', mesh: 0 }],
    buffers: [{ byteLength: binary.length }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: p0.vertexCount, type: 'VEC3', min: [-260.02, 0, -240.02], max: [260.02, 1.95, 240.02] },
      { bufferView: 1, componentType: 5126, count: p0.vertexCount, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: p0.vertexCount, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: p0.indices.length, type: 'SCALAR' },
      { bufferView: 4, componentType: 5126, count: p1.vertexCount, type: 'VEC3', min: [-250.02, 0, -230.02], max: [250.02, 1.95, 230.02] },
      { bufferView: 5, componentType: 5126, count: p1.vertexCount, type: 'VEC3' },
      { bufferView: 6, componentType: 5126, count: p1.vertexCount, type: 'VEC2' },
      { bufferView: 7, componentType: 5123, count: p1.indices.length, type: 'SCALAR' },
    ],
    meshes: [
      {
        name: 'LargeFenceMesh',
        primitives: [
          { attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3 },
          { attributes: { POSITION: 4, NORMAL: 5, TEXCOORD_0: 6 }, indices: 7 },
        ],
      },
    ],
  };
  return encodeModelGlb(json, binary);
}

test('大场景自适应精度保护：500m 跨度网格默认自动升级 16-bit 位置 / 12-bit 法线 / 14~16-bit UV，显式传参保持最高优先级', async () => {
  // 策略纯函数边界验证
  const smallPolicy = resolvePrimitiveQuantizationPolicy({}, { maxAxisExtent: 10, maxUvExtent: 1 });
  assert.equal(smallPolicy.positionBits, 14);
  assert.equal(smallPolicy.normalBits, 10);
  assert.equal(smallPolicy.texcoordBits, 12);
  assert.equal(smallPolicy.adaptiveUpgraded, false);
  assert.equal(smallPolicy.effectiveMaxPositionError, null);

  const largePolicy = resolvePrimitiveQuantizationPolicy({}, { maxAxisExtent: 520, maxUvExtent: 64 });
  assert.equal(largePolicy.positionBits, LARGE_SCENE_DRACO_GUARD.upgradedPositionBits);
  assert.equal(largePolicy.normalBits, LARGE_SCENE_DRACO_GUARD.upgradedNormalBits);
  assert.equal(largePolicy.texcoordBits, LARGE_SCENE_DRACO_GUARD.upgradedTexcoordBits);
  assert.equal(largePolicy.adaptiveUpgraded, true);
  assert.equal(largePolicy.largeSpanErrorTightened, true);
  assert.equal(largePolicy.effectiveMaxPositionError, LARGE_SCENE_DRACO_GUARD.maxLargeSpanErrorCap);

  const extremeUvPolicy = resolvePrimitiveQuantizationPolicy({}, { maxAxisExtent: 500, maxUvExtent: 320 });
  assert.equal(extremeUvPolicy.texcoordBits, LARGE_SCENE_DRACO_GUARD.extremeTexcoordBits);

  // CLI 默认解析保留 explicit=false，显式指定则置 true 且拥有最高优先级
  const defaultCli = parseOptions(['in.glb', 'out.glb', '--mode', 'model-draco']);
  assert.equal(defaultCli.draco.positionBitsExplicit, false);
  assert.equal(defaultCli.draco.texcoordBitsExplicit, false);
  const explicitCli = parseOptions([
    'in.glb', 'out.glb', '--mode', 'model-draco',
    '--draco-position-bits', '14', '--draco-texcoord-bits', '12',
  ]);
  assert.equal(explicitCli.draco.positionBitsExplicit, true);
  assert.equal(explicitCli.draco.texcoordBitsExplicit, true);
  const explicitPolicy = resolvePrimitiveQuantizationPolicy(explicitCli.draco, { maxAxisExtent: 520, maxUvExtent: 320 });
  assert.equal(explicitPolicy.positionBits, 14);
  assert.equal(explicitPolicy.texcoordBits, 12);
  assert.equal(explicitPolicy.adaptiveUpgraded, false);

  // 真实编码回验：520m 合并围栏 + 孤立零面积退化面默认自动升 16-bit / 14~16-bit UV
  const source = buildLargeSpanSlenderFenceGlb({ uvSpan: 64, extremeUvSpan: 320 });
  const codecs = await loadBuiltinDracoCodecs();
  const hq = await optimizePhase2DracoTierB(source, defaultCli.draco, codecs);
  assert.equal(hq.status, 'PASS');
  assert.equal(hq.improved, true);
  assert.equal(hq.adaptiveUpgradedPrimitiveCount, 2);
  assert.equal(hq.adaptivePositionUpgradedCount, 2);
  assert.equal(hq.adaptiveTexcoordUpgradedCount, 2);
  assert.equal(hq.compressedPrimitives[0].effectivePositionBits, 16);
  assert.equal(hq.compressedPrimitives[0].effectiveNormalBits, 12);
  assert.equal(hq.compressedPrimitives[0].effectiveTexcoordBits, 14);
  assert.equal(hq.compressedPrimitives[0].removedDegenerateTriangles, 1);
  assert.equal(hq.compressedPrimitives[1].effectiveTexcoordBits, 16);
  assert.ok(
    hq.maxPositionError < 0.008,
    `520m 网格自动 16-bit 量化且忽略已裁剪孤立退化面后，最大位置误差应 < 8mm，实际=${hq.maxPositionError}`,
  );

  // 验证显式 14-bit 压出的 520m 大跨度包会产生厘米级误差，且会被默认大跨度门禁拦截
  const low14 = await optimizePhase2DracoTierB(source, { positionBits: 14, texcoordBits: 12 }, codecs);
  assert.equal(low14.status, 'PASS');
  assert.equal(low14.compressedPrimitives[0].effectivePositionBits, 14);
  assert.ok(low14.maxPositionError > 0.015, `14-bit 在 520m 网格上应暴露厘米级误差，实际=${low14.maxPositionError}`);
  assert.throws(
    () => verifyDracoGlbOutput(source, low14.bytes, codecs.decoderModule),
    /最大位置误差.*超过上限/,
    '默认独立回验必须拦截 520m 大跨度网格的 14-bit 厘米级压扁',
  );
});
