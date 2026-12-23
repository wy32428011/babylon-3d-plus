import assert from 'node:assert/strict';
import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';

import { encodeModelGlb } from '../../scripts/lib/phase2AssetSemantics.mjs';
import { OptionalDistanceLodController } from '../../src/runtime/babylon/OptionalDistanceLodController.ts';

const repoRootUrl = new URL('../../', import.meta.url);
let mockElectronUserDataDir = path.join(tmpdir(), 'p2-governance-electron-mock');

const tsHooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') {
      return { url: 'virtual:p2-mock-electron', shortCircuit: true };
    }
    if (specifier.startsWith('@babylonjs/') && !/\.[cm]?js$/i.test(specifier)) {
      try {
        return next(`${specifier}.js`, context);
      } catch {
        return next(specifier, context);
      }
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(repoRootUrl.href)
      && !context.parentURL.includes('/node_modules/')
    ) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return { url: new URL(`${candidate.href}.ts`).href, shortCircuit: true };
      }
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'virtual:p2-mock-electron') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const app = {
            getPath: () => globalThis.__P2_MOCK_ELECTRON_USERDATA__,
            isPackaged: false,
            getAppPath: () => process.cwd(),
          };
          export const dialog = {
            showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
          };
          export const protocol = { handle: () => undefined };
          export const ipcMain = { handle: () => undefined, removeHandler: () => undefined };
        `,
      };
    }
    if (/\.(png|jpg|jpeg|svg|webp|ktx2|bin|glb|gltf|wasm|css|hdr|exr|env|txt)(\?.*)?$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(repoRootUrl.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

const governanceModule = await import('../../electron/ipc/modelImportDensityGovernance.ts');
const {
  DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS,
  evaluateModelImportDensityGovernance,
  extractModelImportDensityStatsFromGltfJson,
  inspectModelFileImportDensityGovernance,
} = governanceModule;
const projectAssetStore = await import('../../electron/ipc/projectAssetStore.ts');
const { scanModelPackage } = await import('../../electron/ipc/modelPackageScanner.ts');

after(() => tsHooks.deregister());

function createSyntheticGlb(options: {
  vertices?: number;
  triangles?: number;
  materials?: number;
  images?: Array<{ mimeType: string; byteLength: number; width?: number; height?: number }>;
  extensionsUsed?: string[];
  size?: number;
}): Buffer {
  const vertices = options.vertices ?? 300;
  const triangles = options.triangles ?? 100;
  const size = options.size ?? 2;
  const half = size / 2;
  const imageDefs = options.images ?? [];

  const positions = new Float32Array([-half, -half, -half, half, -half, half, half, half, -half]);
  const binary = Buffer.from(positions.buffer);
  const bufferViews: Array<{ buffer: number; byteOffset: number; byteLength: number }> = [
    { buffer: 0, byteOffset: 0, byteLength: binary.byteLength },
  ];
  const images = imageDefs.map((img) => {
    const viewIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: 0, byteLength: img.byteLength });
    return {
      mimeType: img.mimeType,
      bufferView: viewIndex,
      ...(img.width && img.height ? { extras: { width: img.width, height: img.height } } : {}),
    };
  });

  const gltfJson = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        name: '高模装饰件主体',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1 }],
      },
    ],
    materials: Array.from({ length: options.materials ?? 1 }, (_, index) => ({
      name: `mat-${index}`,
    })),
    images,
    extensionsUsed: options.extensionsUsed ?? [],
    buffers: [{ byteLength: binary.byteLength }],
    bufferViews,
    accessors: [
      {
        componentType: 5126,
        type: 'VEC3',
        count: vertices,
        bufferView: 0,
        min: [-half, -half, -half],
        max: [half, half, half],
      },
      {
        componentType: 5125,
        type: 'SCALAR',
        count: triangles * 3,
        bufferView: 0,
      },
    ],
  };

  return encodeModelGlb(gltfJson, binary);
}

test('P2-6A: evaluateModelImportDensityGovernance 准确区分 pass / warn / critical 并输出精准中文整改建议', () => {
  assert.equal(DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS.warnTotalVertices, 2_000_000);
  assert.equal(DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS.criticalTotalVertices, 10_000_000);
  assert.equal(DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS.warnMaxMeshTriangles, 500_000);
  assert.equal(DEFAULT_MODEL_IMPORT_DENSITY_THRESHOLDS.criticalTextureVramBytes, 512 * 1024 * 1024);

  const passReport = evaluateModelImportDensityGovernance({
    totalVertices: 120_000,
    totalTriangles: 80_000,
    maxMeshTriangles: 25_000,
    meshCount: 8,
    materialCount: 4,
    textureCount: 2,
    estimatedTextureVramBytes: 16 * 1024 * 1024,
    compression: { draco: false, meshopt: true, ktx2: true },
  });
  assert.equal(passReport.level, 'pass');
  assert.equal(passReport.mode, 'advisory');
  assert.equal(passReport.blocked, false);
  assert.equal(passReport.nonDestructive, true);
  assert.equal(passReport.triggers.length, 0);

  const warnReport = evaluateModelImportDensityGovernance({
    totalVertices: 2_500_000,
    totalTriangles: 900_000,
    maxMeshTriangles: 550_000,
    maxMeshName: 'DecorativePipe',
    meshCount: 12,
    materialCount: 72,
    textureCount: 8,
    estimatedTextureVramBytes: 180 * 1024 * 1024,
    compression: { draco: false, meshopt: false, ktx2: false },
    denseFindingCount: 2,
  });
  assert.equal(warnReport.level, 'warn');
  assert.equal(warnReport.blocked, false);
  assert.ok(warnReport.triggers.some((t) => t.code === 'total-vertices-warn'));
  assert.ok(warnReport.triggers.some((t) => t.code === 'max-mesh-triangles-warn'));
  assert.ok(warnReport.triggers.some((t) => t.code === 'material-count-warn'));
  assert.ok(warnReport.triggers.some((t) => t.code === 'texture-vram-warn'));
  assert.ok(warnReport.triggers.some((t) => t.code === 'dense-small-mesh-warn'));
  assert.ok(warnReport.recommendations.some((item) => item.includes('Blender/DCC')));
  assert.ok(warnReport.recommendations.some((item) => item.includes('npm run optimize:environment-glb')));
  assert.ok(warnReport.recommendations.some((item) => item.includes('EXT_meshopt_compression')));

  // 默认 advisory 模式对 critical 仅告警不阻断；strict 模式精确拦截 critical。
  const criticalStats = {
    totalVertices: 12_000_000,
    totalTriangles: 6_000_000,
    maxMeshTriangles: 2_200_000,
    meshCount: 30,
    materialCount: 240,
    textureCount: 16,
    estimatedTextureVramBytes: 640 * 1024 * 1024,
    compression: { draco: false, meshopt: false, ktx2: false, unsupportedKhrMeshopt: true },
  };
  const advisoryCritical = evaluateModelImportDensityGovernance(criticalStats);
  assert.equal(advisoryCritical.level, 'critical');
  assert.equal(advisoryCritical.mode, 'advisory');
  assert.equal(advisoryCritical.blocked, false);
  assert.equal(advisoryCritical.blockReason, null);
  assert.ok(advisoryCritical.triggers.some((t) => t.code === 'unsupported-khr-meshopt-warn'));

  const strictCritical = evaluateModelImportDensityGovernance(criticalStats, { mode: 'strict' });
  assert.equal(strictCritical.level, 'critical');
  assert.equal(strictCritical.mode, 'strict');
  assert.equal(strictCritical.blocked, true);
  assert.ok(strictCritical.blockReason && strictCritical.blockReason.includes('严格导入治理模式拦截'));

  // 即使在 strict 模式下，warn 级别也不阻断，仅拦截 critical。
  const strictWarn = evaluateModelImportDensityGovernance(
    {
      totalVertices: 2_100_000,
      totalTriangles: 400_000,
      maxMeshTriangles: 100_000,
      meshCount: 4,
      materialCount: 4,
      textureCount: 0,
      estimatedTextureVramBytes: 0,
      compression: { draco: false, meshopt: false, ktx2: false },
    },
    { mode: 'strict' },
  );
  assert.equal(strictWarn.level, 'warn');
  assert.equal(strictWarn.blocked, false);
});

test('P2-6A: 磁盘 GLB 只读密度治理不修改源文件并支持自定义阈值与 strict 判定', async (t) => {
  const workDir = await fs.mkdtemp(path.join(tmpdir(), 'p2-density-governance-'));
  t.after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const glbPath = path.join(workDir, 'factory-highpoly.glb');
  const rawBytes = createSyntheticGlb({
    vertices: 11_000_000,
    triangles: 2_500_000,
    materials: 80,
    images: [
      { mimeType: 'image/png', byteLength: 8 * 1024 * 1024, width: 4096, height: 4096 },
      { mimeType: 'image/png', byteLength: 8 * 1024 * 1024, width: 4096, height: 4096 },
    ],
    extensionsUsed: [],
    size: 0.25,
  });
  await fs.writeFile(glbPath, rawBytes);

  const reportAdvisory = await inspectModelFileImportDensityGovernance(glbPath, {
    libraryKind: 'environment',
  });
  assert.equal(reportAdvisory.level, 'critical');
  assert.equal(reportAdvisory.blocked, false);
  assert.equal(reportAdvisory.stats.totalVertices, 11_000_000);
  assert.equal(reportAdvisory.stats.maxMeshTriangles, 2_500_000);
  assert.equal(reportAdvisory.stats.materialCount, 80);
  assert.ok((reportAdvisory.stats.estimatedTextureVramBytes ?? 0) > 100 * 1024 * 1024);

  const reportStrict = await inspectModelFileImportDensityGovernance(glbPath, {
    mode: 'strict',
    libraryKind: 'environment',
  });
  assert.equal(reportStrict.blocked, true);

  // 红线 R3：源模型文件字节保持 100% 原样未改写。
  const afterBytes = await fs.readFile(glbPath);
  assert.deepEqual(afterBytes, rawBytes, '密度治理严禁改写或静默删面源 GLB');

  // extractModelImportDensityStatsFromGltfJson 单独调用校验。
  const stats = extractModelImportDensityStatsFromGltfJson({
    asset: { version: '2.0' },
    meshes: [],
    nodes: [],
    materials: [],
    images: [],
  });
  assert.equal(stats.totalVertices, 0);
  assert.equal(stats.maxMeshTriangles, 0);
});

test('P2-6A: projectAssetStore 挂接导入密度治理，默认 advisory 零阻断，strict 模式拦截超限包并回滚', async (t) => {
  const workDir = await fs.mkdtemp(path.join(tmpdir(), 'p2-store-governance-'));
  const projectRoot = path.join(workDir, 'project');
  const userDataDir = path.join(workDir, 'userdata');
  await fs.mkdir(projectRoot, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });

  const previousStoreState = projectAssetStore.getProjectAssetStoreStateSnapshot();
  (globalThis as Record<string, unknown>).__P2_MOCK_ELECTRON_USERDATA__ = userDataDir;
  mockElectronUserDataDir = userDataDir;
  projectAssetStore.setCurrentProjectRoot(projectRoot);
  t.after(async () => {
    projectAssetStore.clearProjectAssetStoreSession();
    if (previousStoreState.currentProjectRoot) {
      projectAssetStore.setCurrentProjectRoot(previousStoreState.currentProjectRoot);
    }
    delete (globalThis as Record<string, unknown>).__P2_MOCK_ELECTRON_USERDATA__;
    await fs.rm(workDir, { recursive: true, force: true });
  });

  // 1. 单文件环境 GLB 导入：默认 advisory 对 critical 放行并返回结构化治理报告，strict 模式拦截并回滚。
  const criticalEnvPath = path.join(workDir, 'huge-factory-env.glb');
  const criticalBytes = createSyntheticGlb({
    vertices: 12_500_000,
    triangles: 3_000_000,
    materials: 96,
    images: [{ mimeType: 'image/png', byteLength: 4 * 1024 * 1024, width: 4096, height: 4096 }],
  });
  await fs.writeFile(criticalEnvPath, criticalBytes);

  const combined = await projectAssetStore.inspectSourceModelDensityWithGovernance(
    criticalEnvPath,
    0.01,
    false,
  );
  assert.equal(combined.governance.level, 'critical');
  assert.equal(combined.governance.blocked, false);
  assert.ok(combined.governance.recommendations.length > 0);
  assert.equal(combined.sourceModelDensity.triangles, 3_000_000);

  await assert.rejects(
    () => projectAssetStore.importEnvironmentModelFileIntoProject(criticalEnvPath, { mode: 'strict' }),
    /严格导入治理模式拦截/,
  );
  // 确认 strict 拦截未污染项目资产索引。
  const indexAfterBlocked = await projectAssetStore.readProjectAssetIndex(projectRoot);
  assert.equal(indexAfterBlocked.assets.length, 0);

  // 默认 advisory 零阻断导入并附带治理报告。
  const envImported = await projectAssetStore.importEnvironmentModelFileIntoProject(criticalEnvPath);
  assert.equal(envImported.densityGovernance.level, 'critical');
  assert.equal(envImported.densityGovernance.blocked, false);
  assert.equal(envImported.projectAssets.length, 1);
  // 源环境 GLB 字节未被篡改。
  assert.deepEqual(await fs.readFile(criticalEnvPath), criticalBytes);

  // 2. 批量模型包导入：strict 仅跳过超限包并保留合规包，默认 advisory 全部放行。
  const goodPkgDir = path.join(workDir, 'pkg-good');
  const heavyPkgDir = path.join(workDir, 'pkg-heavy');
  await fs.mkdir(goodPkgDir, { recursive: true });
  await fs.mkdir(heavyPkgDir, { recursive: true });
  await fs.writeFile(path.join(goodPkgDir, 'good.glb'), createSyntheticGlb({ vertices: 12_000, triangles: 6_000 }));
  await fs.writeFile(path.join(heavyPkgDir, 'heavy.glb'), criticalBytes);

  const scannedGood = await scanModelPackage(goodPkgDir);
  const scannedHeavy = await scanModelPackage(heavyPkgDir);
  assert.ok(scannedGood.asset && scannedHeavy.asset);

  const strictBatch = await projectAssetStore.importModelPackagesIntoProject(
    [scannedGood.asset, scannedHeavy.asset],
    'model',
    { mode: 'strict' },
  );
  assert.equal(strictBatch.importedAssets.length, 1);
  assert.equal(strictBatch.importedAssets[0].name, 'good.glb');
  assert.equal(strictBatch.skipped.length, 1);
  assert.match(strictBatch.skipped[0].reason, /严格导入治理模式拦截/);
  assert.equal(strictBatch.densityGovernance?.[scannedHeavy.asset.path]?.blocked, true);

  const advisoryBatch = await projectAssetStore.importModelPackagesIntoProject(
    [scannedHeavy.asset],
    'model',
  );
  assert.equal(advisoryBatch.importedAssets.length, 1);
  assert.equal(advisoryBatch.skipped.length, 0);
  assert.equal(
    advisoryBatch.densityGovernance?.[advisoryBatch.importedAssets[0].id]?.level,
    'critical',
  );
  assert.ok(mockElectronUserDataDir.length > 0);
});

test('P2-6B: OptionalDistanceLodController 默认关闭、严守 explicitProductOptIn、挂载与 100% 无损恢复', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const baseMesh = MeshBuilder.CreateBox('base-equipment', { size: 2 }, scene);
    const lodMid = MeshBuilder.CreateBox('approved-lod-mid', { size: 2 }, scene);
    const lodFar = MeshBuilder.CreateBox('approved-lod-far', { size: 2 }, scene);

    const controller = new OptionalDistanceLodController(scene);
    assert.equal(controller.isEnabled(), false);
    assert.equal(controller.getMetrics().modelArrayProxyEntityCount, 0);
    assert.equal(controller.getMetrics().autoSimplifiedMeshCount, 0);

    // 未显式传入 explicitProductOptIn: true 时必须明确拒绝并累计计数。
    assert.equal(controller.setEnabled(true), false);
    assert.equal(controller.setEnabled(true, { explicitProductOptIn: false }), false);
    assert.equal(controller.isEnabled(), false);
    assert.equal(controller.getMetrics().rejectedWithoutOptInCount, 2);
    assert.ok(controller.getMetrics().lastRejectionReason?.includes('explicitProductOptIn'));

    // 关闭状态下注册只记录，不修改 baseMesh 原生 LOD 列表。
    assert.equal(
      controller.registerMeshLod({
        baseMesh,
        levels: [
          { distanceMeters: 80, lodMesh: lodFar },
          { distanceMeters: 30, lodMesh: lodMid },
          { distanceMeters: 160, lodMesh: null },
        ],
      }),
      true,
    );
    assert.equal(baseMesh.hasLODLevels, false);
    assert.equal(controller.getMetrics().registeredBaseMeshCount, 1);
    assert.equal(controller.getMetrics().attachedLodLevelCount, 0);

    // 显式传入 { explicitProductOptIn: true } 后挂载原生 addLODLevel。
    assert.equal(controller.setEnabled(true, { explicitProductOptIn: true }), true);
    assert.equal(controller.isEnabled(), true);
    assert.equal(baseMesh.hasLODLevels, true);
    assert.equal(baseMesh.getLODLevels().length, 3);
    assert.equal(baseMesh.getLODLevelAtDistance(30), lodMid);
    assert.equal(baseMesh.getLODLevelAtDistance(80), lodFar);
    assert.equal(baseMesh.getLODLevelAtDistance(160), null);
    assert.equal(controller.getMetrics().activeLodBaseMeshCount, 1);
    assert.equal(controller.getMetrics().attachedLodLevelCount, 3);
    assert.equal(controller.getMetrics().modelArrayProxyEntityCount, 0);

    // 禁止将同一个 lodMesh 复用挂载到另一个 baseMesh。
    const otherBase = MeshBuilder.CreateBox('other-equipment', { size: 2 }, scene);
    assert.equal(
      controller.registerMeshLod({
        baseMesh: otherBase,
        levels: [{ distanceMeters: 40, lodMesh: lodMid }],
      }),
      false,
    );

    // 关闭后调用原生 removeLODLevel 100% 无损恢复，且不销毁用户网格资产。
    assert.equal(controller.setEnabled(false), true);
    assert.equal(controller.isEnabled(), false);
    assert.equal(baseMesh.hasLODLevels, false);
    assert.equal(baseMesh.getLODLevels().length, 0);
    assert.equal(baseMesh.isDisposed(), false);
    assert.equal(lodMid.isDisposed(), false);
    assert.equal(lodFar.isDisposed(), false);
    assert.equal(controller.getMetrics().attachedLodLevelCount, 0);

    // 再次显式开启后调用 dispose()，同样 100% 无损卸载且阻止后续操作。
    assert.equal(controller.setEnabled(true, { explicitProductOptIn: true }), true);
    assert.equal(baseMesh.getLODLevels().length, 3);
    controller.dispose();
    assert.equal(baseMesh.hasLODLevels, false);
    assert.equal(baseMesh.getLODLevels().length, 0);
    assert.equal(controller.setEnabled(true, { explicitProductOptIn: true }), false);
    assert.equal(baseMesh.isDisposed(), false);
    assert.equal(lodMid.isDisposed(), false);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('SceneRuntime P2 极薄入口：零分配默认空态、按需汇聚全部 P2-1~P2-6 控制器与 dispose 清理', async () => {
  const { SceneRuntime } = await import('../../src/runtime/babylon/SceneRuntime.ts');
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const originalUseRightHanded = scene.useRightHandedSystem;
  const originalGetActiveMeshCandidates = scene.getActiveMeshCandidates;
  const runtime = new SceneRuntime(scene);
  try {
    const emptyA = runtime.getP2OptimizationMetrics();
    const emptyB = runtime.getP2OptimizationMetrics();
    assert.equal(emptyA, emptyB, '未加载桥接时应返回零分配复用空态对象');
    assert.equal(emptyA.loaded, false);
    assert.equal(emptyA.spatialGridPvs, null);
    assert.equal(emptyA.chunkStreaming, null);
    assert.equal(emptyA.motionMatrixWorker, null);
    assert.equal(emptyA.externalTileset3D, null);
    assert.equal(emptyA.optionalDistanceLod, null);

    const bridge = await runtime.ensureP2Optimizations();
    assert.ok(bridge);
    assert.equal(await runtime.ensureP2Optimizations(), bridge, '重复调用应复用同一桥接实例');
    assert.equal(runtime.getP2OptimizationMetrics().loaded, true);

    // 未显式请求各子模块前，所有子模块指标保持 null（绝不急切加载全部 P2 模块）。
    assert.equal(bridge.getSpatialGridPvs(), null);
    assert.equal(bridge.getChunkStreaming(), null);
    assert.equal(bridge.getMotionMatrixWorker(), null);
    assert.equal(bridge.getExternalTileset3D(), null);
    assert.equal(bridge.getOptionalDistanceLod(), null);

    // 1. P2-1: SpatialGrid2DAndPvsController
    const spatialGrid = await bridge.ensureSpatialGridPvs();
    assert.ok(spatialGrid);
    assert.equal(await bridge.ensureSpatialGridPvs(), spatialGrid);
    assert.equal(spatialGrid.isEnabled(), false);

    // 2. P2-2: SpatialChunkStreamingController（自动关联 VramBudgetLedger，默认关闭）
    const chunkStreaming = await bridge.ensureChunkStreaming();
    assert.ok(chunkStreaming);
    assert.equal(await bridge.ensureChunkStreaming(), chunkStreaming);
    assert.equal(chunkStreaming.isEnabled(), false);

    // 3. P2-3: MotionMatrixWorkerPipeline（Node 下透明同步回退）
    const motionWorker = await bridge.ensureMotionMatrixWorker({ forceSyncFallback: true });
    assert.ok(motionWorker);
    assert.equal(await bridge.ensureMotionMatrixWorker(), motionWorker);
    assert.equal(motionWorker.getMetrics().mode, 'sync-fallback');

    // 4. P2-5: ExternalTileset3DController（默认关闭，绝不篡改左手系）
    const tileset3d = await bridge.ensureExternalTileset3D();
    assert.ok(tileset3d);
    assert.equal(await bridge.ensureExternalTileset3D(), tileset3d);
    assert.equal(tileset3d.getMetrics().enabled, false);
    assert.equal(scene.useRightHandedSystem, originalUseRightHanded);

    // 5. P2-6B: OptionalDistanceLodController（默认关闭且拒绝缺省 opt-in）
    const lodController = await bridge.ensureOptionalDistanceLod();
    assert.ok(lodController);
    assert.equal(await bridge.ensureOptionalDistanceLod(), lodController);
    assert.equal(lodController.isEnabled(), false);
    assert.equal(lodController.setEnabled(true), false);

    // 验证统一 metrics 完整透出全部 5 项子控制器状态。
    const metrics = runtime.getP2OptimizationMetrics();
    assert.equal(metrics.loaded, true);
    assert.equal(metrics.spatialGridPvs?.enabled, false);
    assert.equal(metrics.chunkStreaming?.enabled, false);
    assert.equal(metrics.motionMatrixWorker?.disposed, false);
    assert.equal(metrics.externalTileset3D?.enabled, false);
    assert.equal(metrics.optionalDistanceLod?.enabled, false);
    assert.equal(metrics.optionalDistanceLod?.rejectedWithoutOptInCount, 1);
    assert.equal(metrics.optionalDistanceLod?.modelArrayProxyEntityCount, 0);
  } finally {
    runtime.dispose();
    assert.equal(scene.getActiveMeshCandidates, originalGetActiveMeshCandidates);
    assert.equal(scene.useRightHandedSystem, originalUseRightHanded);
    scene.dispose();
    engine.dispose();
  }

  // dispose 后再次请求应优雅返回 null，且空态指标回落为 loaded=false。
  assert.equal(await runtime.ensureP2Optimizations(), null);
  assert.equal(runtime.getP2OptimizationMetrics().loaded, false);
});

test('AST 静态导入守卫：SceneRuntime.ts 与 sceneP2OptimizationsBridge.ts 严禁静态值导入任何 P2 模块或 @babylonjs/core 根路径', async () => {
  const runtimePath = new URL('../../src/runtime/babylon/SceneRuntime.ts', import.meta.url);
  const bridgePath = new URL('../../src/runtime/babylon/sceneP2OptimizationsBridge.ts', import.meta.url);
  const lodPath = new URL('../../src/runtime/babylon/OptionalDistanceLodController.ts', import.meta.url);

  const [runtimeSource, bridgeSource, lodSource] = await Promise.all([
    fs.readFile(runtimePath, 'utf8'),
    fs.readFile(bridgePath, 'utf8'),
    fs.readFile(lodPath, 'utf8'),
  ]);

  const forbiddenP2Modules = [
    'sceneP2OptimizationsBridge',
    'SpatialGrid2DAndPvsController',
    'SpatialChunkStreamingController',
    'MotionMatrixWorkerPipeline',
    'ExternalTileset3DController',
    'OptionalDistanceLodController',
  ];

  function collectStaticValueImports(sourceText: string, fileName: string): string[] {
    const sourceFile = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.ES2022, true);
    const valueSpecifiers: string[] = [];
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const specifier = ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : '';
      const clause = statement.importClause;
      if (!clause) {
        valueSpecifiers.push(specifier);
        continue;
      }
      if (clause.isTypeOnly) continue;
      if (clause.name) {
        valueSpecifiers.push(specifier);
        continue;
      }
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          valueSpecifiers.push(specifier);
        } else if (ts.isNamedImports(clause.namedBindings)) {
          const hasValueSpecifier = clause.namedBindings.elements.some((el) => !el.isTypeOnly);
          if (hasValueSpecifier) valueSpecifiers.push(specifier);
        }
      }
    }
    return valueSpecifiers;
  }

  const runtimeValueImports = collectStaticValueImports(runtimeSource, 'SceneRuntime.ts');
  for (const forbidden of forbiddenP2Modules) {
    assert.equal(
      runtimeValueImports.some((specifier) => specifier.includes(forbidden)),
      false,
      `SceneRuntime.ts 禁止静态值导入 P2 模块：${forbidden}`,
    );
  }
  assert.equal(runtimeValueImports.includes('@babylonjs/core'), false);

  const bridgeValueImports = collectStaticValueImports(bridgeSource, 'sceneP2OptimizationsBridge.ts');
  for (const forbidden of forbiddenP2Modules) {
    assert.equal(
      bridgeValueImports.some((specifier) => specifier.includes(forbidden)),
      false,
      `sceneP2OptimizationsBridge.ts 内部也禁止静态值导入 P2 子模块：${forbidden}`,
    );
  }
  assert.equal(bridgeValueImports.includes('@babylonjs/core'), false);

  const lodValueImports = collectStaticValueImports(lodSource, 'OptionalDistanceLodController.ts');
  assert.equal(lodValueImports.includes('@babylonjs/core'), false);
});
