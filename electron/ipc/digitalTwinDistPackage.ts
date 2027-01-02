import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  copyDeploymentFiles,
  resolveDeploymentDestination,
  throwIfDeploymentExportAborted,
  type DeploymentCopiedFile,
} from './deploymentExportFileSystem.js';
import {
  assertNoCopyPlanCollisions,
  createViewerTemplateCopyPlan,
  resolveViewerTemplateRoot,
} from './deploymentSharedIpc.ts';
import {
  archiveDirectoryWithSha256,
  collectPrecompressedGlbArchiveStorePaths,
  isPrecompressedArchiveEntryPath,
  pathExists,
  sha256File,
} from './ipcSharedUtils.ts';
import {
  formatDistAssetOptimizationSummary,
  optimizeDistAssetsInDirectory,
  type DistAssetOptimizationOptions,
  type DistAssetOptimizationSummary,
} from './distAssetOptimizationService.ts';
import { createAssetManifestContent, prepareDeploymentExport, type DeploymentSourceAssetContext } from './deploymentExportScene.js';
import { precompressDeploymentFiles, type DeploymentPrecompressionResult } from './deploymentPrecompression.js';
import { writeGeneratedDeploymentCompositions } from './deploymentCompositions.ts';
import { writePrecompiledDeploymentScripts } from './deploymentPrecompiledScripts.js';
import { createDeploymentReleaseCacheManifest, RELEASE_CACHE_MANIFEST_PATH } from './deploymentReleaseCacheManifest.js';
import type { DeploymentSkyboxCacheContext, DeploymentSkyboxValidationCache } from './deploymentSkyboxCache.js';
import { bindSourceResourceIntegrity, type SourceResourceFile } from './digitalTwinSourceResourcePlan.js';
import { assertViewerCoreIntegrity, assertViewerTemplateSupportsScene, selectRuntimeTemplateFiles } from './viewerTemplateCapabilities.js';
import { collectLightingMipArchiveStorePaths, applyLightingMipArchiveStore } from './lightingMipArchiveStore.js';
import { assertHistorySceneHasNoCredentials, readHistoryPublicationSettings } from './historyPublicationScene.js';

const COPY_CONCURRENCY = 6;
const MAX_DIST_PACKAGE_BYTES = 2 * 1024 * 1024 * 1024;
const ZIP_LOCAL_AND_CENTRAL_HEADER_FIXED_BYTES = 76;
const ZIP_EOCD_FIXED_BYTES = 22;
const GZIP_ENVELOPE_OVERHEAD_BYTES = 18;
const GENERATED_TEMPLATE_PATHS = new Set([
  'README.md',
  'runtime-config.json',
  'project/scene.json',
  'project/asset-manifest.json',
  RELEASE_CACHE_MANIFEST_PATH,
]);

export type BuildDigitalTwinDistPackageOptions = {
  projectId: string;
  publishName: string;
  sceneContent: string;
  outputRoot: string;
  signal: AbortSignal;
  skyboxCacheContext?: DeploymentSkyboxCacheContext;
  skyboxValidationCache?: DeploymentSkyboxValidationCache;
  sourceResourceFiles?: readonly SourceResourceFile[];
  sourceAssetContext?: DeploymentSourceAssetContext;
  /** 内部验收开关，默认生成可选传输侧车；不改变原文件或缓存清单。 */
  precompress?: boolean;
  /** 仅允许收紧原有 ZIP 上限，供近上限回退验证使用。 */
  maxPackageBytes?: number;
  /** DIST 场景资产无损优化配置（P0-1）；仅作用于临时 DIST 目录，默认优雅开启并支持显式关闭。 */
  assetOptimization?: DistAssetOptimizationOptions;
  /** 可选 Viewer 默认运行性能档位，写入 runtime-config.json 的 viewer.performanceProfile。 */
  viewerPerformanceProfile?: 'fidelity' | 'balanced' | 'performance';
  onProgress?: (detail: string, percent: number) => void;
};

export type DigitalTwinDistPackageResult = {
  filePath: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  fileCount: number;
  externalAssetCount: number;
  warnings: string[];
  precompression?: { generatedFiles: number; zipBudgetFallback: boolean; budget: DeploymentPrecompressionResult['budget'] };
  assetOptimization?: DistAssetOptimizationSummary;
};

/** 静默生成供数据中台部署的自包含 Viewer ZIP，压缩包根目录直接包含 index.html。 */
export async function buildDigitalTwinDistPackage(
  options: BuildDigitalTwinDistPackageOptions,
): Promise<DigitalTwinDistPackageResult> {
  throwIfDeploymentExportAborted(options.signal);
  if (readHistoryPublicationSettings(options.sceneContent)) {
    assertHistorySceneHasNoCredentials(options.sceneContent);
  }
  const maxPackageBytes = options.maxPackageBytes ?? MAX_DIST_PACKAGE_BYTES;
  if (!Number.isSafeInteger(maxPackageBytes) || maxPackageBytes <= 0 || maxPackageBytes > MAX_DIST_PACKAGE_BYTES) {
    throw new Error('dist ZIP 验收预算无效；不能扩大原有 2 GB 限制。');
  }
  const outputRoot = path.resolve(options.outputRoot);
  await fs.mkdir(outputRoot, { recursive: true });
  const token = randomUUID();
  const stagingRoot = path.join(outputRoot, `.digital-twin-dist-staging-${token}`);
  const fileName = `digital-twin-dist-${options.projectId}.zip`;
  const archivePath = path.join(outputRoot, fileName);
  await fs.mkdir(stagingRoot, { recursive: false });

  try {
    options.onProgress?.('正在检查 Viewer 模板…', 3);
    let templateFiles = await createViewerTemplateCopyPlan(
      resolveViewerTemplateRoot(),
      [stagingRoot, archivePath],
      GENERATED_TEMPLATE_PATHS,
      options.signal,
    );
    await assertViewerCoreIntegrity(templateFiles, options.signal);
    const prepared = await prepareDeploymentExport(
      options.sceneContent,
      options.publishName,
      [stagingRoot, archivePath],
      options.signal,
      (detail) => options.onProgress?.(detail, 8),
      {
        skipCadReferences: true,
        sourceAssetContext: options.sourceAssetContext,
        validateOpeningViewer: content => assertViewerTemplateSupportsScene(content, templateFiles, options.signal),
        skyboxCacheContext: options.skyboxCacheContext,
        skyboxValidationCache: options.skyboxValidationCache,
        ...(options.viewerPerformanceProfile ? { viewerPerformanceProfile: options.viewerPerformanceProfile } : {}),
      },
    );
    templateFiles = await selectRuntimeTemplateFiles(templateFiles, options.signal, {
      sceneContent: prepared.sceneContent,
      skipCadReferences: true,
    });
    if (options.sourceResourceFiles) prepared.assetFiles = bindSourceResourceIntegrity(prepared.assetFiles, options.sourceResourceFiles);
    assertNoCopyPlanCollisions(templateFiles, prepared.assetFiles, 'dist 文件目标冲突');

    options.onProgress?.('正在复制 Viewer 模板…', 12);
    await copyDeploymentFiles(templateFiles, stagingRoot, COPY_CONCURRENCY, options.signal, (progress) => {
      const ratio = progress.totalBytes > 0 ? progress.completedBytes / progress.totalBytes : 1;
      options.onProgress?.('正在复制 Viewer 模板…', 12 + ratio * 22);
    });

    options.onProgress?.('正在复制场景资源并计算哈希…', 36);
    const copiedAssets = await copyDeploymentFiles(
      prepared.assetFiles,
      stagingRoot,
      COPY_CONCURRENCY,
      options.signal,
      (progress) => {
        const ratio = progress.totalBytes > 0 ? progress.completedBytes / progress.totalBytes : 1;
        options.onProgress?.('正在复制场景资源并计算哈希…', 36 + ratio * 42);
      },
    );

    copiedAssets.push(...await writePrecompiledDeploymentScripts(stagingRoot, prepared.precompiledScripts, copiedAssets, options.signal));
    copiedAssets.push(...await writeGeneratedDeploymentCompositions(stagingRoot, prepared.generatedCompositions, copiedAssets, options.signal));
    const assetOptimization = await runDistStagingAssetOptimization(
      stagingRoot,
      copiedAssets,
      options.assetOptimization,
      options.signal,
      options.onProgress,
    );
    options.onProgress?.('正在生成项目级运行配置入口…', 80);
    const cacheRevision = await writeGeneratedFiles(stagingRoot, prepared, copiedAssets, options.projectId, options.signal);
    options.onProgress?.('正在生成发布资源缓存清单…', 83);
    const cacheManifest = await createDeploymentReleaseCacheManifest(stagingRoot, cacheRevision, options.signal);
    await fs.writeFile(resolveDeploymentDestination(stagingRoot, RELEASE_CACHE_MANIFEST_PATH),
      `${JSON.stringify(cacheManifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', signal: options.signal });
    const storedLightmaps = await collectLightingMipArchiveStorePaths(stagingRoot,
      [{ relativePath: 'project/scene.json', content: prepared.sceneContent }], options.signal);
    let precompression: DeploymentPrecompressionResult | undefined;
    if (options.precompress !== false) {
      options.onProgress?.('正在生成可选传输压缩文件…', 84);
      precompression = await precompressDeploymentFiles(stagingRoot, cacheManifest, options.signal, {
        onProgress: progress => options.onProgress?.('正在生成可选传输压缩文件…',
          progress.phase === 'compressing' ? 84 + progress.completed / Math.max(1, progress.total) : 85),
      });
      prepared.warnings.push(...precompression.diagnostics);
    }
    let zipBudgetFallback = false;
    if (precompression?.files.length) {
      const estimate = await estimateDistArchiveLowerBoundBytes(stagingRoot, storedLightmaps, options.signal);
      if (estimate.estimatedMinBytes > maxPackageBytes) {
        // 打包前预估已严格超过 ZIP 上限时，直接清理可选侧车再单次打包，避免先打一遍 2+ GiB 全量 ZIP 再返工。
        for (const file of precompression.files) {
          throwIfDeploymentExportAborted(options.signal);
          await fs.rm(resolveDeploymentDestination(stagingRoot, file.path));
        }
        options.onProgress?.('传输压缩文件触及 ZIP 上限，正在回退原包…', 90);
        throwIfDeploymentExportAborted(options.signal);
        zipBudgetFallback = true;
        precompression.budget.finalBytes = precompression.budget.originalBytes;
        precompression.budget.finalFiles = precompression.budget.originalFiles;
        precompression.budget.finalEntries = precompression.budget.originalEntries;
        prepared.warnings.push('可选传输侧车触及 ZIP 大小预算，已回退原包；原文件与缓存清单未改动。');
      }
    }
    options.onProgress?.('正在压缩 dist ZIP…', 86);
    const archiveOptions = {
      abortMessage: '数字孪生 dist 打包已取消。',
      throwIfAborted: throwIfDeploymentExportAborted,
      entryTransform: storedLightmaps.size
        ? (entry: { name: string; store?: boolean }) => applyLightingMipArchiveStore(entry, storedLightmaps)
        : undefined,
    };
    let archived = await archiveDirectoryWithSha256(stagingRoot, archivePath, options.signal, archiveOptions);
    let stat = await fs.stat(archivePath);
    if (!zipBudgetFallback && stat.size > maxPackageBytes && precompression?.files.length) {
      // ZIP 自身有条目元数据开销；可选侧车不得使原本可发布的包越过既有上传上限。
      for (const file of precompression.files) {
        throwIfDeploymentExportAborted(options.signal);
        await fs.rm(resolveDeploymentDestination(stagingRoot, file.path));
      }
      await fs.rm(archivePath);
      throwIfDeploymentExportAborted(options.signal);
      options.onProgress?.('传输压缩文件触及 ZIP 上限，正在回退原包…', 90);
      archived = await archiveDirectoryWithSha256(stagingRoot, archivePath, options.signal, archiveOptions);
      stat = await fs.stat(archivePath);
      zipBudgetFallback = true;
      precompression.budget.finalBytes = precompression.budget.originalBytes;
      precompression.budget.finalFiles = precompression.budget.originalFiles;
      precompression.budget.finalEntries = precompression.budget.originalEntries;
      prepared.warnings.push('可选传输侧车触及 ZIP 大小预算，已回退原包；原文件与缓存清单未改动。');
    }
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxPackageBytes || stat.size !== archived.bytes) {
      throw new Error('dist ZIP 大小无效或超过 2 GB 限制。');
    }
    options.onProgress?.('dist ZIP 已生成。', 100);
    return {
      filePath: archivePath,
      fileName,
      fileSize: stat.size,
      sha256: archived.sha256,
      fileCount: templateFiles.length + copiedAssets.length + GENERATED_TEMPLATE_PATHS.size
        + (zipBudgetFallback ? 0 : precompression?.files.length ?? 0),
      externalAssetCount: prepared.externalAssetCount,
      warnings: prepared.warnings,
      ...(precompression ? { precompression: { generatedFiles: zipBudgetFallback ? 0 : precompression.files.length,
        zipBudgetFallback, budget: precompression.budget } } : {}),
      ...(assetOptimization ? { assetOptimization } : {}),
    };
  } catch (error) {
    await fs.rm(archivePath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function writeGeneratedFiles(
  stagingRoot: string,
  prepared: Awaited<ReturnType<typeof prepareDeploymentExport>>,
  copiedAssets: DeploymentCopiedFile[],
  projectId: string,
  signal: AbortSignal,
): Promise<string> {
  throwIfDeploymentExportAborted(signal);
  const runtimeConfig = JSON.parse(prepared.runtimeConfigContent) as Record<string, unknown>;
  runtimeConfig.version = 2;
  runtimeConfig.cacheManifest = RELEASE_CACHE_MANIFEST_PATH;
  runtimeConfig.digitalTwin = {
    projectId,
    runtimeConfigEndpoint: '/api/v1/digital-twin/runtime-config/detail',
  };
  const files = [
    { relativePath: 'runtime-config.json', content: `${JSON.stringify(runtimeConfig, null, 2)}\n` },
    { relativePath: 'README.md', content: prepared.readmeContent },
    { relativePath: 'project/scene.json', content: prepared.sceneContent },
    { relativePath: 'project/asset-manifest.json', content: createAssetManifestContent(copiedAssets) },
  ];
  for (const file of files) {
    throwIfDeploymentExportAborted(signal);
    const destination = resolveDeploymentDestination(stagingRoot, file.relativePath);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, file.content, { encoding: 'utf8', flag: 'wx' });
  }
  if (typeof runtimeConfig.cacheRevision !== 'string') throw new Error('发布运行配置缺少缓存版本标识。');
  return runtimeConfig.cacheRevision;
}

function resolveDistAssetOptimizationOptions(
  rawOptions: DistAssetOptimizationOptions | undefined,
): DistAssetOptimizationOptions {
  if (typeof rawOptions?.enabled === 'boolean') return rawOptions;
  const toggleEnv = process.env.ZENDING_DIST_ASSET_OPTIMIZATION?.trim().toLowerCase();
  if (toggleEnv === '0' || toggleEnv === 'false' || toggleEnv === 'off') {
    return { ...rawOptions, enabled: false };
  }
  return rawOptions ?? {};
}

/**
 * 在 DIST 临时暂存区的 `project/assets` 子目录执行 P0-1 无损资产优化，并把优化后的真实大小与 SHA-256
 * 回写到 `copiedAssets`，确保 `asset-manifest.json`、`release-cache-manifest.json` 与 `.br`/`.gz` 侧车
 * 全部基于同一份最终 DIST 产物字节计算；绝不触碰 SOURCE 源工程或 Viewer 模板目录。
 */
async function runDistStagingAssetOptimization(
  stagingRoot: string,
  copiedAssets: DeploymentCopiedFile[],
  rawOptions: DistAssetOptimizationOptions | undefined,
  signal: AbortSignal,
  onProgress?: (detail: string, percent: number) => void,
): Promise<DistAssetOptimizationSummary | undefined> {
  throwIfDeploymentExportAborted(signal);
  const distAssetsRoot = path.join(stagingRoot, 'project', 'assets');
  if (!(await pathExists(distAssetsRoot))) return undefined;

  const resolvedOptions = resolveDistAssetOptimizationOptions(rawOptions);
  if (resolvedOptions.enabled !== false) {
    onProgress?.('正在优化 dist 场景资产…', 78);
  }
  const summary = await optimizeDistAssetsInDirectory(distAssetsRoot, resolvedOptions);
  throwIfDeploymentExportAborted(signal);

  const modifiedReports = summary.files.filter(
    (report) => report.status === 'optimized' || report.status === 'cache-hit',
  );
  if (modifiedReports.length > 0) {
    const copiedByRelativeLower = new Map<string, DeploymentCopiedFile[]>();
    for (const asset of copiedAssets) {
      const key = asset.destinationRelativePath.replace(/\\/g, '/').toLowerCase();
      const bucket = copiedByRelativeLower.get(key);
      if (bucket) bucket.push(asset);
      else copiedByRelativeLower.set(key, [asset]);
    }
    for (const report of modifiedReports) {
      throwIfDeploymentExportAborted(signal);
      const stagedRelative = `project/assets/${report.relativePath.replace(/\\/g, '/')}`;
      const matched = copiedByRelativeLower.get(stagedRelative.toLowerCase());
      if (!matched?.length) continue;
      const filePath = resolveDeploymentDestination(stagingRoot, stagedRelative);
      const [fileStat, updatedSha256] = await Promise.all([
        fs.lstat(filePath),
        sha256File(filePath, signal, throwIfDeploymentExportAborted),
      ]);
      for (const asset of matched) {
        asset.size = fileStat.size;
        asset.sha256 = updatedSha256;
      }
    }
  }
  const summaryText = formatDistAssetOptimizationSummary(summary);
  if (summaryText) {
    console.info(`[digital-twin-dist] ${summaryText}`);
    onProgress?.(summaryText, 79);
  }
  return summary;
}

/**
 * 打包前估算 DIST ZIP 体积的严格数学下界：
 * - STORE 条目精确计入原始字节；
 * - 拥有 `.gz` 侧车的 DEFLATE 条目按 `max(0, gzSize - 18)` 计入原始 DEFLATE 下界；
 * - 全部文件与目录计入 ZIP Local/Central Directory 与 EOCD 固定开销。
 * 因此仅当真实 ZIP 必然超过预算时才会命中预估回退，绝不误删可落入预算内的侧车。
 */
export async function estimateDistArchiveLowerBoundBytes(
  stagingRoot: string,
  storedLightmaps: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<{ estimatedMinBytes: number; precomputedStorePaths: Set<string> }> {
  throwIfDeploymentExportAborted(signal);
  const precomputedStorePaths = await collectPrecompressedGlbArchiveStorePaths(
    stagingRoot,
    signal,
    throwIfDeploymentExportAborted,
  );
  const normalizedRoot = path.resolve(stagingRoot);
  const files: Array<{ relativePath: string; lowerPath: string; size: number }> = [];
  const gzSizeBySourceLower = new Map<string, number>();
  let headerOverheadBytes = ZIP_EOCD_FIXED_BYTES;

  const pending = [normalizedRoot];
  while (pending.length > 0) {
    throwIfDeploymentExportAborted(signal);
    const current = pending.pop()!;
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      throwIfDeploymentExportAborted(signal);
      if (entry.isSymbolicLink()) continue;
      const absolutePath = path.join(current, entry.name);
      const relativePath = path.relative(normalizedRoot, absolutePath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        headerOverheadBytes += ZIP_LOCAL_AND_CENTRAL_HEADER_FIXED_BYTES
          + 2 * Buffer.byteLength(`${relativePath}/`, 'utf8');
        pending.push(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;
      const stat = await fs.lstat(absolutePath);
      const lowerPath = relativePath.toLowerCase();
      headerOverheadBytes += ZIP_LOCAL_AND_CENTRAL_HEADER_FIXED_BYTES
        + 2 * Buffer.byteLength(relativePath, 'utf8');
      files.push({ relativePath, lowerPath, size: stat.size });
      if (lowerPath.endsWith('.gz')) {
        gzSizeBySourceLower.set(lowerPath.slice(0, -3), stat.size);
      }
    }
  }

  let payloadLowerBoundBytes = 0;
  for (const file of files) {
    const isStored = storedLightmaps.has(file.relativePath)
      || isPrecompressedArchiveEntryPath(file.relativePath)
      || precomputedStorePaths.has(file.relativePath)
      || precomputedStorePaths.has(file.lowerPath);
    if (isStored) {
      payloadLowerBoundBytes += file.size;
      continue;
    }
    const gzSidecarSize = gzSizeBySourceLower.get(file.lowerPath);
    if (gzSidecarSize !== undefined) {
      payloadLowerBoundBytes += Math.max(0, gzSidecarSize - GZIP_ENVELOPE_OVERHEAD_BYTES);
    }
  }

  return {
    estimatedMinBytes: headerOverheadBytes + payloadLowerBoundBytes,
    precomputedStorePaths,
  };
}
