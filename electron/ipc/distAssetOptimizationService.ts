import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  assertDistOptimizedGlbSafety,
  consolidateEquivalentMaterialsLossless,
  createDistKtx2Plan,
  inspectGlbProtection,
  isPlainObject,
  isProtectedBuiltinDistPath,
  isProtectedLightingAssetPath,
  optimizeGlbBufferViewsLossless,
  optimizeGlbMeshoptLossless,
  parseGlbContainerBytes,
  type MeshoptCodecHandles,
} from './distAssetGlbCore.ts';
import {
  computeDistOptimizationRecipeSignature,
  DistAssetOptimizationCache,
  type DistAssetOptimizationCacheOptions,
} from './distAssetOptimizationCache.ts';
import {
  buildToolchainFingerprint,
  loadMeshoptCodecHandles,
  probeDistAssetToolchain,
  runKtx2TieringWithCli,
  type DistAssetKtxToolchainInfo,
  type DistAssetMeshoptToolchainInfo,
  type DistAssetToolchainProbeResult,
  type Ktx2TieringExecutionResult,
} from './distAssetToolchain.ts';

export interface DistAssetOptimizationOptions {
  enabled?: boolean;
  cacheRootDir?: string;
  enableMeshoptLossless?: boolean;
  enableTextureTiering?: boolean;
  enableMaterialConsolidation?: boolean;
  textureTier?: 'high' | 'medium' | 'low';
  maxConcurrency?: number;
  protectedNodeNames?: readonly string[];
  logger?: (message: string) => void;
}

export interface DistAssetOptimizationFileReport {
  relativePath: string;
  status: 'optimized' | 'cache-hit' | 'skipped' | 'fallback';
  reason?: string;
  inputBytes: number;
  outputBytes: number;
  appliedSteps: string[];
}

export interface DistAssetOptimizationSummary {
  enabled: boolean;
  optimizedCount: number;
  cacheHitCount: number;
  skippedCount: number;
  fallbackCount: number;
  totalInputBytes: number;
  totalOutputBytes: number;
  savedBytes: number;
  toolchainStatus: {
    meshoptAvailable: boolean;
    ktxTextureTieringAvailable: boolean;
    dracoAvailable: boolean;
  };
  files: DistAssetOptimizationFileReport[];
}

/** 仅供单元测试注入的内部依赖钩子，不改变对外公开函数签名与契约。 */
export interface DistAssetOptimizationInternalHooks {
  environment?: NodeJS.ProcessEnv;
  probeToolchain?: (env: NodeJS.ProcessEnv) => Promise<DistAssetToolchainProbeResult>;
  loadMeshopt?: (info: DistAssetMeshoptToolchainInfo) => Promise<MeshoptCodecHandles>;
  runKtx2?: (
    inputBytes: Buffer,
    ktxInfo: DistAssetKtxToolchainInfo,
    options: { textureTier: 'high' | 'medium' | 'low'; logger?: (message: string) => void },
  ) => Promise<Ktx2TieringExecutionResult>;
  cacheOptions?: DistAssetOptimizationCacheOptions;
  customPostTransform?: (context: {
    relativePath: string;
    sourceBytes: Buffer;
    currentBytes: Buffer;
  }) => Promise<{ bytes: Buffer; stepName: string } | null>;
  onTaskStart?: (relativePath: string) => void;
  onTaskEnd?: (relativePath: string) => void;
}

interface DirectorySensitivityInfo {
  hasScripts: boolean;
  hasSensitiveMetadata: boolean;
}

interface ScannedDistAssetTask {
  kind: 'glb' | 'protected-lighting' | 'protected-builtin';
  relativePath: string;
  fullPath: string;
  size: number;
  directorySensitivity: DirectorySensitivityInfo;
}

const VALID_TEXTURE_TIERS = new Set<'high' | 'medium' | 'low'>(['high', 'medium', 'low']);
const DEFAULT_MAX_CONCURRENCY = 4;
const MAX_ALLOWED_CONCURRENCY = 16;
const SENSITIVE_META_KEYS = [
  'runtimeCapabilities',
  'parameterScripts',
  'animationScripts',
  'modelParameters',
  'dataDriven',
  'builtInSlotBinding',
  'layerChangePlatformBinding',
  'cargoContact',
] as const;

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function toPosixRelative(rootDir: string, fullPath: string): string {
  return path.relative(rootDir, fullPath).replace(/\\/g, '/');
}

function clampConcurrency(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENCY;
  return Math.max(1, Math.min(MAX_ALLOWED_CONCURRENCY, Math.trunc(value)));
}

function resolveEnabledFlag(
  explicitEnabled: boolean | undefined,
  env: NodeJS.ProcessEnv,
): boolean {
  if (typeof explicitEnabled === 'boolean') return explicitEnabled;
  const disabledEnv = env.ZENDING_DISABLE_DIST_ASSET_OPTIMIZATION?.trim().toLowerCase();
  return disabledEnv !== '1' && disabledEnv !== 'true';
}

function resolveTextureTier(
  tier: DistAssetOptimizationOptions['textureTier'],
  logger?: (message: string) => void,
): 'high' | 'medium' | 'low' {
  if (tier && VALID_TEXTURE_TIERS.has(tier)) return tier;
  if (tier !== undefined) {
    logger?.(`[dist-optimizer] 忽略无效 textureTier="${String(tier)}"，回退默认 high。`);
  }
  return 'high';
}

async function renameWithRetry(fromPath: string, toPath: string): Promise<void> {
  const retryCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await fs.rename(fromPath, toPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (!code || !retryCodes.has(code) || attempt === 3) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
    }
  }
}

/** 在 distRootDir 内部执行原子文件替换（.tmp -> rename），严禁截断写或越界写。 */
async function atomicReplaceDistFile(
  distRootDir: string,
  targetPath: string,
  nextBytes: Buffer,
): Promise<void> {
  if (!isInsideRoot(distRootDir, targetPath)) {
    throw new Error(`拒绝写入 DIST 目录外部路径：${targetPath}`);
  }
  const targetStat = await fs.lstat(targetPath);
  if (!targetStat.isFile() || targetStat.isSymbolicLink()) {
    throw new Error(`拒绝覆盖非普通文件或符号链接：${targetPath}`);
  }
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.distopt-${randomBytes(12).toString('hex')}.tmp`);
  try {
    await fs.writeFile(tmpPath, nextBytes, { flag: 'wx' });
    const tmpStat = await fs.lstat(tmpPath);
    if (tmpStat.size !== nextBytes.length) {
      throw new Error('优化产物暂存写入长度不完整。');
    }
    await renameWithRetry(tmpPath, targetPath);
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
  }
}

async function inspectMetaJsonSensitivity(metaPath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(metaPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024) return false;
    const parsed: unknown = JSON.parse(await readUtf8File(metaPath, '模型包 meta.json'));
    if (!isPlainObject(parsed)) return false;
    return SENSITIVE_META_KEYS.some((key) => {
      const value = parsed[key];
      if (value === undefined || value === null) return false;
      if (Array.isArray(value)) return value.length > 0;
      if (isPlainObject(value)) return Object.keys(value).length > 0;
      return true;
    });
  } catch {
    return false;
  }
}

async function scanDistAssets(resolvedRoot: string): Promise<ScannedDistAssetTask[]> {
  const tasks: ScannedDistAssetTask[] = [];
  const pendingDirs = [resolvedRoot];

  while (pendingDirs.length > 0) {
    const currentDir = pendingDirs.pop()!;
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    let hasScripts = false;
    let metaJsonPath: string | null = null;
    const filesInDir: Array<{ name: string; fullPath: string }> = [];

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        pendingDirs.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith('.tmp')) continue;
      if ((lower.endsWith('.ts') && !lower.endsWith('.d.ts')) || lower.endsWith('.compiled.json')) {
        hasScripts = true;
      } else if (lower === 'meta.json') {
        metaJsonPath = fullPath;
      }
      filesInDir.push({ name: entry.name, fullPath });
    }

    const hasSensitiveMetadata = metaJsonPath ? await inspectMetaJsonSensitivity(metaJsonPath) : false;
    const directorySensitivity: DirectorySensitivityInfo = { hasScripts, hasSensitiveMetadata };

    for (const file of filesInDir) {
      const relativePath = toPosixRelative(resolvedRoot, file.fullPath);
      const isLighting = isProtectedLightingAssetPath(relativePath);
      const isGlb = file.name.toLowerCase().endsWith('.glb');

      if (isLighting) {
        const stat = await fs.lstat(file.fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        tasks.push({
          kind: 'protected-lighting',
          relativePath,
          fullPath: file.fullPath,
          size: stat.size,
          directorySensitivity,
        });
      } else if (isGlb) {
        const stat = await fs.lstat(file.fullPath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        tasks.push({
          kind: isProtectedBuiltinDistPath(relativePath) ? 'protected-builtin' : 'glb',
          relativePath,
          fullPath: file.fullPath,
          size: stat.size,
          directorySensitivity,
        });
      }
    }
  }

  tasks.sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'en'));
  return tasks;
}

function summarizeReports(
  enabled: boolean,
  toolchainStatus: DistAssetOptimizationSummary['toolchainStatus'],
  files: DistAssetOptimizationFileReport[],
): DistAssetOptimizationSummary {
  let optimizedCount = 0;
  let cacheHitCount = 0;
  let skippedCount = 0;
  let fallbackCount = 0;
  let totalInputBytes = 0;
  let totalOutputBytes = 0;

  for (const report of files) {
    if (report.status === 'optimized') optimizedCount += 1;
    else if (report.status === 'cache-hit') cacheHitCount += 1;
    else if (report.status === 'skipped') skippedCount += 1;
    else fallbackCount += 1;
    totalInputBytes += report.inputBytes;
    totalOutputBytes += report.outputBytes;
  }

  return {
    enabled,
    optimizedCount,
    cacheHitCount,
    skippedCount,
    fallbackCount,
    totalInputBytes,
    totalOutputBytes,
    savedBytes: Math.max(0, totalInputBytes - totalOutputBytes),
    toolchainStatus,
    files,
  };
}

/**
 * 面向 DIST 发布目录的资产优化引擎（仅作用于 distRootDir 临时产物，绝不改写 SOURCE 源文件）：
 * - 红线 R7：自动跳过 lighting / lightmap / gi / .lighting.mip 与内嵌 RGBM 光照贴图；
 * - 红线 R3/R6：零删面、保留全部节点名与 runtimeCapabilities、保护脚本/动态绑定模型材质结构；
 * - 只产 EXT_meshopt_compression，严禁产出 @babylonjs/loaders@9.12.0 不支持的 KHR_meshopt_compression；
 * - 跨机器优雅探测外部 CLI，缺失时不阻断发布并照常执行纯 Node 无损优化与 SHA-256 指纹增量缓存；
 * - 若优化后体积未缩小或任意红线/语义校验失败，自动回退保留原字节。
 */
export async function optimizeDistAssetsInDirectory(
  distRootDir: string,
  options?: DistAssetOptimizationOptions,
): Promise<DistAssetOptimizationSummary> {
  return optimizeDistAssetsInDirectoryWithHooks(distRootDir, options);
}

/** 带可注入依赖钩子的完整实现入口（对外默认通过 optimizeDistAssetsInDirectory 调用）。 */
export async function optimizeDistAssetsInDirectoryWithHooks(
  distRootDir: string,
  options: DistAssetOptimizationOptions = {},
  hooks: DistAssetOptimizationInternalHooks = {},
): Promise<DistAssetOptimizationSummary> {
  const env = hooks.environment ?? process.env;
  const logger = options.logger;
  const probeFn = hooks.probeToolchain ?? probeDistAssetToolchain;
  const toolchain = await probeFn(env);

  const enabled = resolveEnabledFlag(options.enabled, env);
  if (!enabled) {
    return summarizeReports(false, toolchain.status, []);
  }

  const resolvedRoot = path.resolve(distRootDir);
  const rootStat = await fs.lstat(resolvedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`DIST 优化目标不是有效普通目录：${resolvedRoot}`);
  }

  for (const diag of toolchain.diagnostics) {
    logger?.(`[dist-optimizer] ${diag}`);
  }

  const enableMaterialConsolidation = options.enableMaterialConsolidation ?? true;
  const enableMeshoptLossless = options.enableMeshoptLossless ?? true;
  const enableTextureTiering = options.enableTextureTiering ?? true;
  const textureTier = resolveTextureTier(options.textureTier, logger);
  const maxConcurrency = clampConcurrency(options.maxConcurrency);
  const protectedNodeNames = [
    ...new Set(
      (options.protectedNodeNames ?? []).filter(
        (name): name is string => typeof name === 'string' && name.length > 0,
      ),
    ),
  ].sort();

  const cache = options.cacheRootDir
    ? new DistAssetOptimizationCache(options.cacheRootDir, hooks.cacheOptions)
    : null;
  const toolchainFingerprint = buildToolchainFingerprint(toolchain);

  const tasks = await scanDistAssets(resolvedRoot);
  if (tasks.length === 0) {
    return summarizeReports(true, toolchain.status, []);
  }

  let meshoptHandlesPromise: Promise<MeshoptCodecHandles> | null = null;
  const getMeshoptHandles = (): Promise<MeshoptCodecHandles> => {
    if (!meshoptHandlesPromise) {
      if (!toolchain.meshopt) {
        return Promise.reject(new Error('meshopt 工具链不可用。'));
      }
      const loadFn = hooks.loadMeshopt ?? loadMeshoptCodecHandles;
      meshoptHandlesPromise = loadFn(toolchain.meshopt);
    }
    return meshoptHandlesPromise;
  };

  const runKtx2Fn = hooks.runKtx2 ?? runKtx2TieringWithCli;

  const processTask = async (task: ScannedDistAssetTask): Promise<DistAssetOptimizationFileReport> => {
    hooks.onTaskStart?.(task.relativePath);
    try {
      if (task.kind === 'protected-lighting') {
        return {
          relativePath: task.relativePath,
          status: 'skipped',
          reason: 'protected-lighting-asset',
          inputBytes: task.size,
          outputBytes: task.size,
          appliedSteps: [],
        };
      }
      if (task.kind === 'protected-builtin') {
        return {
          relativePath: task.relativePath,
          status: 'skipped',
          reason: 'protected-builtin-asset',
          inputBytes: task.size,
          outputBytes: task.size,
          appliedSteps: [],
        };
      }

      const sourceBytes = await fs.readFile(task.fullPath);
      const inputBytes = sourceBytes.length;

      let parsedSource;
      try {
        parsedSource = parseGlbContainerBytes(sourceBytes);
      } catch (error) {
        logger?.(
          `[dist-optimizer] 无法解析 GLB 容器，回退原文件 ${task.relativePath}：${error instanceof Error ? error.message : String(error)}`,
        );
        return {
          relativePath: task.relativePath,
          status: 'fallback',
          reason: 'invalid-glb-container',
          inputBytes,
          outputBytes: inputBytes,
          appliedSteps: [],
        };
      }

      const protection = inspectGlbProtection(parsedSource.json, protectedNodeNames);
      if (protection.hasKhrMeshopt) {
        logger?.(
          `[dist-optimizer] 检测到 Babylon 9.12 不支持的 KHR_meshopt_compression，已跳过 ${task.relativePath}`,
        );
        return {
          relativePath: task.relativePath,
          status: 'skipped',
          reason: 'unsupported-khr-meshopt-compression',
          inputBytes,
          outputBytes: inputBytes,
          appliedSteps: [],
        };
      }

      const preserveMaterialsStrictly =
        task.directorySensitivity.hasScripts
        || task.directorySensitivity.hasSensitiveMetadata
        || protection.hasRuntimeCapabilities
        || protection.hasAnimations
        || protection.hasSkins
        || protection.hasMorphTargets
        || protection.hasUnknownNodeOrMaterialExtras;

      const sourceSha256 = sha256Hex(sourceBytes);
      const recipeSignature = computeDistOptimizationRecipeSignature({
        enableMaterialConsolidation,
        enableMeshoptLossless,
        enableTextureTiering,
        textureTier,
        preserveMaterialsStrictly,
        matchedProtectedNodeNames: protection.matchedProtectedNodeNames,
        toolchainFingerprint,
      });

      // 优先命中基于源 GLB SHA-256 + 配方签名的本地内容寻址缓存
      if (cache) {
        const cached = await cache.read(sourceSha256, recipeSignature, inputBytes);
        if (cached) {
          try {
            assertDistOptimizedGlbSafety(sourceBytes, cached.bytes, {
              protectedNodeNames,
              preserveMaterialsStrictly,
              expectedRuntimeCapabilities: protection.runtimeCapabilities,
            });
            await atomicReplaceDistFile(resolvedRoot, task.fullPath, cached.bytes);
            return {
              relativePath: task.relativePath,
              status: 'cache-hit',
              inputBytes,
              outputBytes: cached.bytes.length,
              appliedSteps: cached.meta.appliedSteps,
            };
          } catch (error) {
            logger?.(
              `[dist-optimizer] 缓存产物红线复检未通过，将重新优化 ${task.relativePath}：${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }

      let currentBytes: Buffer = sourceBytes;
      const appliedSteps: string[] = [];
      const skippedReasons: string[] = [];
      let hadFallback = false;
      let fallbackReason: string | undefined;

      // 步骤 1：纯 Node 严格等价材质去重（对脚本/runtimeCapabilities/动画/骨骼模型严格跳过）
      if (enableMaterialConsolidation) {
        if (preserveMaterialsStrictly) {
          skippedReasons.push('material-consolidation-skipped-sensitive-model');
        } else if (!protection.hasExtMeshopt) {
          try {
            const matResult = consolidateEquivalentMaterialsLossless(currentBytes, {
              protectedMaterialIndices: protection.protectedMaterialIndices,
            });
            if (matResult.improved) {
              currentBytes = matResult.bytes;
              appliedSteps.push('material-consolidation');
            }
          } catch (error) {
            logger?.(
              `[dist-optimizer] 等价材质合并回退 ${task.relativePath}：${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }

      // 步骤 2：纯 Node 无损 BIN BufferView 去重紧缩（零外部 CLI 依赖，完整保留逻辑索引与 runtimeCapabilities）
      if (!protection.hasExtMeshopt && !protection.hasDraco) {
        try {
          const bvResult = optimizeGlbBufferViewsLossless(currentBytes);
          if (bvResult.improved) {
            currentBytes = bvResult.bytes;
            appliedSteps.push('bufferview-dedup');
          }
        } catch {
          // 含未知扩展/非严格单 buffer 结构时保守跳过，继续后续步骤
        }
      }

      // 步骤 3：可选 KTX2 纹理槽位分级转码（跳过红线 R7 光照贴图；缺失外部 CLI 优雅跳过）
      if (enableTextureTiering) {
        let ktxPlan;
        try {
          ktxPlan = createDistKtx2Plan(currentBytes, { textureTier });
        } catch {
          ktxPlan = null;
        }
        if (ktxPlan && ktxPlan.selected.length > 0) {
          if (!toolchain.status.ktxTextureTieringAvailable || !toolchain.ktx) {
            skippedReasons.push('ktx-toolchain-unavailable');
          } else {
            try {
              const ktxResult = await runKtx2Fn(currentBytes, toolchain.ktx, { textureTier, logger });
              if (ktxResult.improved && ktxResult.bytes.length < currentBytes.length) {
                assertDistOptimizedGlbSafety(sourceBytes, ktxResult.bytes, {
                  protectedNodeNames,
                  preserveMaterialsStrictly,
                  expectedRuntimeCapabilities: protection.runtimeCapabilities,
                });
                currentBytes = ktxResult.bytes;
                appliedSteps.push('ktx2-texture-tiering');
              } else if (ktxResult.reason === 'ktx2-not-smaller') {
                skippedReasons.push('ktx2-not-smaller');
              }
            } catch (error) {
              hadFallback = true;
              fallbackReason = error instanceof Error ? error.message : String(error);
              logger?.(`[dist-optimizer] KTX2 转码回退 ${task.relativePath}：${fallbackReason}`);
            }
          }
        } else if (ktxPlan && ktxPlan.skippedLightingCount > 0) {
          skippedReasons.push('protected-lighting-texture');
        }
      }

      // 步骤 4：可选无损 EXT_meshopt_compression（只产 EXT，严禁产 KHR；缺失工具链优雅跳过）
      if (enableMeshoptLossless && !protection.hasExtMeshopt && !protection.hasDraco) {
        const hasGeometryBuffers = (parsedSource.json.meshes?.length ?? 0) > 0;
        if (hasGeometryBuffers) {
          if (!toolchain.status.meshoptAvailable || !toolchain.meshopt) {
            skippedReasons.push('meshopt-toolchain-unavailable');
          } else {
            try {
              const handles = await getMeshoptHandles();
              const meshoptResult = optimizeGlbMeshoptLossless(currentBytes, handles);
              if (meshoptResult.improved && meshoptResult.bytes.length < currentBytes.length) {
                assertDistOptimizedGlbSafety(sourceBytes, meshoptResult.bytes, {
                  protectedNodeNames,
                  preserveMaterialsStrictly,
                  expectedRuntimeCapabilities: protection.runtimeCapabilities,
                });
                currentBytes = meshoptResult.bytes;
                appliedSteps.push('meshopt-lossless');
              } else if (meshoptResult.reason === 'whole-glb-not-smaller') {
                hadFallback = true;
                fallbackReason = 'output-not-smaller';
              }
            } catch (error) {
              const reasonText = error instanceof Error ? error.message : String(error);
              // 未知 extras/扩展属于保守策略跳过，其它编码/校验失败记录回退
              if (reasonText.includes('保留原资产')) {
                skippedReasons.push('meshopt-conservative-skip');
              } else {
                hadFallback = true;
                fallbackReason = reasonText;
                logger?.(`[dist-optimizer] meshopt 无损压缩回退 ${task.relativePath}：${reasonText}`);
              }
            }
          }
        }
      }

      // 可选测试扩展钩子（用于验证体积膨胀回退、红线校验拦截等边界场景）
      if (hooks.customPostTransform) {
        const custom = await hooks.customPostTransform({
          relativePath: task.relativePath,
          sourceBytes,
          currentBytes,
        });
        if (custom) {
          currentBytes = custom.bytes;
          appliedSteps.push(custom.stepName);
        }
      }

      // 最终红线与体积门禁：必须严格缩小且通过全部红线校验，否则回退保留原字节
      if (appliedSteps.length > 0) {
        if (currentBytes.length >= inputBytes) {
          return {
            relativePath: task.relativePath,
            status: 'fallback',
            reason: 'output-not-smaller',
            inputBytes,
            outputBytes: inputBytes,
            appliedSteps: [],
          };
        }
        try {
          assertDistOptimizedGlbSafety(sourceBytes, currentBytes, {
            protectedNodeNames,
            preserveMaterialsStrictly,
            expectedRuntimeCapabilities: protection.runtimeCapabilities,
          });
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          logger?.(`[dist-optimizer] 最终红线校验失败，已回退原字节 ${task.relativePath}：${reason}`);
          return {
            relativePath: task.relativePath,
            status: 'fallback',
            reason,
            inputBytes,
            outputBytes: inputBytes,
            appliedSteps: [],
          };
        }

        await atomicReplaceDistFile(resolvedRoot, task.fullPath, currentBytes);
        if (cache) {
          await cache.write(sourceSha256, recipeSignature, currentBytes, appliedSteps);
        }
        return {
          relativePath: task.relativePath,
          status: 'optimized',
          inputBytes,
          outputBytes: currentBytes.length,
          appliedSteps,
        };
      }

      if (hadFallback) {
        return {
          relativePath: task.relativePath,
          status: 'fallback',
          reason: fallbackReason ?? 'optimization-fallback',
          inputBytes,
          outputBytes: inputBytes,
          appliedSteps: [],
        };
      }

      return {
        relativePath: task.relativePath,
        status: 'skipped',
        reason: skippedReasons.length > 0 ? skippedReasons.join(';') : 'no-optimization-applicable',
        inputBytes,
        outputBytes: inputBytes,
        appliedSteps: [],
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger?.(`[dist-optimizer] 文件处理异常，安全回退原文件 ${task.relativePath}：${reason}`);
      return {
        relativePath: task.relativePath,
        status: 'fallback',
        reason,
        inputBytes: task.size,
        outputBytes: task.size,
        appliedSteps: [],
      };
    } finally {
      hooks.onTaskEnd?.(task.relativePath);
    }
  };

  const reports: DistAssetOptimizationFileReport[] = new Array(tasks.length);
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < tasks.length) {
      const current = nextIndex;
      nextIndex += 1;
      reports[current] = await processTask(tasks[current]);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(maxConcurrency, tasks.length) }, () => worker()),
  );

  return summarizeReports(true, toolchain.status, reports);
}
