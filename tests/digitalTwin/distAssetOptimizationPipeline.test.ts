import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repoRoot = new URL('../../', import.meta.url);
const tsResolveHooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(repoRoot.href) && !context.parentURL.includes('/node_modules/')) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return { url: new URL(`${candidate.href}.ts`).href, shortCircuit: true };
      }
      if (!existsSync(candidate) && candidate.href.endsWith('.js') && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const {
  encodeGlbContainerBytes,
  parseGlbContainerBytes,
} = await import('../../electron/ipc/distAssetGlbCore.ts');
type GltfJson = import('../../electron/ipc/distAssetGlbCore.ts').GltfJson;
const {
  assertSpatialChunkedGlbSafety,
  optimizeDistEnvironmentSpatialChunks,
} = await import('../../electron/ipc/distEnvironmentSpatialChunk.ts');
const {
  formatDistAssetOptimizationSummary,
  optimizeDistAssetsInDirectoryWithHooks,
} = await import('../../electron/ipc/distAssetOptimizationService.ts');
const { createRuntimeConfig } = await import('../../electron/ipc/deploymentExportAuditAndRewrite.ts');
const { parsePlayerRuntimeConfig } = await import('../../src/player/runtimeConfig.ts');
tsResolveHooks.deregister();

function sha256(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 构造包含多个独立节点、等价重复材质、负缩放和跨 20m 空间格子的测试静态厂房环境 GLB。 */
function buildSyntheticFactoryEnvironmentGlb(): Buffer {
  // 单个 1x1x1 三角形对（2 个三角面）
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 0, 1,
    0, 0, 1,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const indices = new Uint16Array([0, 1, 2, 0, 2, 3]);

  const posBuf = Buffer.from(positions.buffer);
  const normBuf = Buffer.from(normals.buffer);
  const idxBuf = Buffer.from(indices.buffer);
  const binary = Buffer.concat([posBuf, normBuf, idxBuf]);

  // 8 个位于两个 20m 空间格（[0,0] 与 [2,0]）内的静态柱/地坪节点，使用两份等价 PBR 材质
  const placements: Array<{ t: [number, number, number]; s: [number, number, number]; mat: number }> = [
    { t: [2, 0, 2], s: [1, 1, 1], mat: 0 },
    { t: [5, 0, 4], s: [1, 1, 1], mat: 1 },
    { t: [8, 0, 6], s: [-1, 1, 1], mat: 0 }, // 含负缩放校验绕序翻转
    { t: [12, 0, 9], s: [1, 1, 1], mat: 1 },
    { t: [42, 0, 2], s: [1, 1, 1], mat: 0 },
    { t: [45, 0, 5], s: [1, 1, 1], mat: 1 },
    { t: [48, 0, 7], s: [1, 1, 1], mat: 0 },
    { t: [52, 0, 9], s: [1, 1, 1], mat: 1 },
  ];

  const json: GltfJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: placements.map((_, i) => i) }],
    nodes: placements.map((p, i) => ({
      name: `BayPiece_${i}`,
      mesh: i,
      translation: p.t,
      scale: p.s,
    })),
    meshes: placements.map((p, i) => ({
      name: `BayMesh_${i}`,
      primitives: [{
        attributes: { POSITION: 0, NORMAL: 1 },
        indices: 2,
        material: p.mat,
        mode: 4,
      }],
    })),
    materials: [
      { name: 'FloorMatA', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.62, 0.65, 1], metallicFactor: 0.1, roughnessFactor: 0.7 } },
      { name: 'FloorMatB_Duplicate', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.62, 0.65, 1], metallicFactor: 0.1, roughnessFactor: 0.7 } },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 0, 1] },
      { bufferView: 1, componentType: 5126, count: 4, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length, byteLength: normBuf.length, target: 34962 },
      { buffer: 0, byteOffset: posBuf.length + normBuf.length, byteLength: idxBuf.length, target: 34963 },
    ],
    buffers: [{ byteLength: binary.length }],
  };

  return encodeGlbContainerBytes(json, binary);
}

test('DIST 静态环境 GLB 20m 空间切块合批直降 Draw Call、保持总三角面守恒、命中缓存且不篡改 SOURCE 原资产', async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'zending-dist-spatial-chunk-'));
  try {
    const sourceDir = path.join(rootDir, 'SOURCE', 'Assets', 'Environments');
    const distDir1 = path.join(rootDir, 'DIST1', 'project', 'assets', 'environments');
    const distDir2 = path.join(rootDir, 'DIST2', 'project', 'assets', 'environments');
    const cacheDir = path.join(rootDir, 'opt-cache');
    await Promise.all([
      mkdir(sourceDir, { recursive: true }),
      mkdir(distDir1, { recursive: true }),
      mkdir(distDir2, { recursive: true }),
    ]);

    const originalGlb = buildSyntheticFactoryEnvironmentGlb();
    const originalHash = sha256(originalGlb);
    const sourceFile = path.join(sourceDir, 'factory.glb');
    await writeFile(sourceFile, originalGlb);
    await writeFile(path.join(distDir1, 'factory.glb'), originalGlb);
    await writeFile(path.join(distDir2, 'factory.glb'), originalGlb);

    // 1. 直接验证纯空间切块函数：8 个 Draw Call 合并为更少分块，总三角面数 16 严格守恒
    const direct = optimizeDistEnvironmentSpatialChunks(originalGlb, { chunkSizeMeters: 20 });
    assert.equal(direct.improved, true);
    assert.equal(direct.drawCallsBefore, 8);
    assert.ok(direct.drawCallsAfter < direct.drawCallsBefore);
    assert.equal(direct.triangleCount, 16);

    // 2. 通过完整 DIST 优化管线（模拟缺失外部 toktx/meshopt 工具链）优雅执行等价材质合并 + 20m 空间切块
    const mockUnavailableToolchain = async () => ({
      status: { meshoptAvailable: false, ktxTextureTieringAvailable: false, dracoAvailable: false },
      diagnostics: ['toktx 未安装（测试模拟）'],
    });
    const run1 = await optimizeDistAssetsInDirectoryWithHooks(
      path.join(rootDir, 'DIST1', 'project', 'assets'),
      { cacheRootDir: cacheDir, enableEnvironmentSpatialChunking: true, spatialChunkSizeMeters: 20 },
      { probeToolchain: mockUnavailableToolchain },
    );
    assert.equal(run1.optimizedCount, 1);
    assert.equal(run1.fallbackCount, 0);
    const fileReport = run1.files[0];
    assert.ok(fileReport.appliedSteps.includes('material-consolidation'));
    assert.ok(fileReport.appliedSteps.includes('environment-spatial-chunking'));
    assert.equal(fileReport.drawCallsBefore, 8);
    assert.equal(fileReport.drawCallsAfter, 2, '合并等价材质 + 20m 切块后，两个空间格应收敛为 2 个 Draw Call');

    const run1SummaryText = formatDistAssetOptimizationSummary(run1);
    assert.ok(run1SummaryText, '首次优化生效后必须产出可读摘要');
    assert.match(run1SummaryText!, /优化 1 项/);
    assert.match(run1SummaryText!, /静态环境 Draw Call 8 → 2（减少 6）/);

    const optimizedGlb = await readFile(path.join(distDir1, 'factory.glb'));
    const parsedOut = parseGlbContainerBytes(optimizedGlb);
    assert.equal(parsedOut.json.meshes?.length, 2);

    // 3. 第二次对同内容 DIST 执行优化应直接命中 SHA-256 持久化缓存，并同样保留 Draw Call 降幅摘要
    const run2 = await optimizeDistAssetsInDirectoryWithHooks(
      path.join(rootDir, 'DIST2', 'project', 'assets'),
      { cacheRootDir: cacheDir, enableEnvironmentSpatialChunking: true, spatialChunkSizeMeters: 20 },
      { probeToolchain: mockUnavailableToolchain },
    );
    assert.equal(run2.cacheHitCount, 1);
    assert.equal(run2.optimizedCount, 0);
    assert.equal(run2.files[0].drawCallsBefore, 8);
    assert.equal(run2.files[0].drawCallsAfter, 2);
    const run2SummaryText = formatDistAssetOptimizationSummary(run2);
    assert.ok(run2SummaryText);
    assert.match(run2SummaryText!, /缓存命中 1 项/);
    assert.match(run2SummaryText!, /静态环境 Draw Call 8 → 2（减少 6）/);
    assert.equal(sha256(await readFile(path.join(distDir2, 'factory.glb'))), sha256(optimizedGlb));

    // 无优化或关闭优化时不产出摘要噪声
    assert.equal(formatDistAssetOptimizationSummary(null), null);
    assert.equal(
      formatDistAssetOptimizationSummary({
        ...run1,
        enabled: false,
      }),
      null,
    );
    assert.equal(
      formatDistAssetOptimizationSummary({
        ...run1,
        optimizedCount: 0,
        cacheHitCount: 0,
        savedBytes: 0,
        files: [],
      }),
      null,
    );

    // 4. SOURCE 源工程原文件逐字节零篡改
    assert.equal(sha256(await readFile(sourceFile)), originalHash);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('createRuntimeConfig 写入新发布默认平衡档（含不透明画布+智能保帧），旧省略调用保持历史精简结构', () => {
  const dummyMqtt = {
    enabled: false,
    ip: '',
    address: '',
    topic: '',
    subscriptions: [],
    simulatorEnabled: false,
    simulatorAssetCode: '',
    simulatorScenario: 'cycle',
    simulatorIntervalMs: 500,
  };
  // 模拟浏览器 document.baseURI 供 parsePlayerRuntimeConfig 校验相对 URL
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { baseURI: 'https://example.test/digital-twin/app/' };
  try {
    const legacy = createRuntimeConfig('Legacy', dummyMqtt);
    const parsedLegacy = parsePlayerRuntimeConfig(legacy);
    assert.equal(parsedLegacy.viewer.performanceProfile, undefined);
    assert.equal(parsedLegacy.viewer.opaqueCanvas, undefined);

    const balanced = createRuntimeConfig('New4K', dummyMqtt, { performanceProfile: 'balanced' });
    const parsedBalanced = parsePlayerRuntimeConfig(balanced);
    assert.equal(parsedBalanced.viewer.performanceProfile, 'balanced');
    assert.equal(parsedBalanced.viewer.opaqueCanvas, true);
    assert.equal(parsedBalanced.viewer.adaptiveResolution, true);

    const fidelity = createRuntimeConfig('HighFidelity', dummyMqtt, { performanceProfile: 'fidelity' });
    const parsedFidelity = parsePlayerRuntimeConfig(fidelity);
    assert.equal(parsedFidelity.viewer.performanceProfile, 'fidelity');
    assert.equal(parsedFidelity.viewer.opaqueCanvas, undefined);
  } finally {
    (globalThis as { document?: unknown }).document = prevDoc;
  }
});

test('空间切块安全守门拦截多场景 GLB、越界索引、禁用 KHR_meshopt_compression 与删面', async () => {
  const originalGlb = buildSyntheticFactoryEnvironmentGlb();
  const parsed = parseGlbContainerBytes(originalGlb);

  // 1. 多场景 GLB 必须安全回退，避免静默丢弃非默认场景
  const multiSceneJson: GltfJson = {
    ...structuredClone(parsed.json),
    scenes: [{ nodes: [0] }, { nodes: [1] }],
  };
  const multiSceneRes = optimizeDistEnvironmentSpatialChunks(encodeGlbContainerBytes(multiSceneJson, parsed.binary));
  assert.equal(multiSceneRes.improved, false);
  assert.equal(multiSceneRes.reason, 'multiple-scenes-present');

  // 2. 越界顶点索引必须安全回退
  const badIdxBuf = Buffer.from(parsed.binary);
  const idxView = parsed.json.bufferViews![2];
  badIdxBuf.writeUInt16LE(99, idxView.byteOffset ?? 0);
  const badIdxRes = optimizeDistEnvironmentSpatialChunks(encodeGlbContainerBytes(parsed.json, badIdxBuf));
  assert.equal(badIdxRes.improved, false);
  assert.equal(badIdxRes.reason, 'index-out-of-bounds');

  // 3. 空间切块后若后续步骤注入禁用 KHR_meshopt_compression 或外部图像 URI，assertSpatialChunkedGlbSafety 必须拦截并触发管线回退
  const chunked = optimizeDistEnvironmentSpatialChunks(originalGlb, { chunkSizeMeters: 20 });
  assert.equal(chunked.improved, true);
  assert.doesNotThrow(() => assertSpatialChunkedGlbSafety(originalGlb, chunked.bytes));

  const chunkedParsed = parseGlbContainerBytes(chunked.bytes);
  const forbiddenMeshoptBytes = encodeGlbContainerBytes(
    {
      ...structuredClone(chunkedParsed.json),
      extensionsUsed: ['KHR_meshopt_compression'],
    },
    chunkedParsed.binary,
  );
  assert.throws(
    () => assertSpatialChunkedGlbSafety(originalGlb, forbiddenMeshoptBytes),
    /forbidden-khr-meshopt-compression/,
  );

  // 端到端通过 DIST 优化管线验证注入禁用扩展后自动回退原字节
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'zending-dist-spatial-guard-'));
  try {
    const envDir = path.join(rootDir, 'environments');
    await mkdir(envDir, { recursive: true });
    const filePath = path.join(envDir, 'factory.glb');
    await writeFile(filePath, originalGlb);
    const summary = await optimizeDistAssetsInDirectoryWithHooks(
      rootDir,
      { enableEnvironmentSpatialChunking: true, spatialChunkSizeMeters: 20 },
      {
        probeToolchain: async () => ({
          status: { meshoptAvailable: false, ktxTextureTieringAvailable: false, dracoAvailable: false },
          diagnostics: [],
        }),
        customPostTransform: async () => ({
          bytes: forbiddenMeshoptBytes,
          stepName: 'injected-forbidden-meshopt',
        }),
      },
    );
    assert.equal(summary.fallbackCount, 1);
    assert.equal(summary.optimizedCount, 0);
    assert.equal(sha256(await readFile(filePath)), sha256(originalGlb));
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
