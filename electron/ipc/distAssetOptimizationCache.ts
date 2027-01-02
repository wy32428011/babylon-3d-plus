import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';
import { parseGlbContainerBytes } from './distAssetGlbCore.ts';

export const DIST_ASSET_OPTIMIZATION_RECIPE_VERSION = 1;

const DEFAULT_MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024;
const DEFAULT_MAX_CACHE_ENTRIES = 1024;
const STALE_TEMP_AGE_MS = 60 * 60 * 1000;
const CACHE_KEY_PATTERN = /^[a-f0-9]{64}$/;
const META_FILE_PATTERN = /^([a-f0-9]{64})\.meta\.json$/;
const GLB_FILE_PATTERN = /^([a-f0-9]{64})\.glb$/;
const TEMP_FILE_PATTERN = /^[a-f0-9]{64}\.[a-f0-9]{16,32}\.(?:glb|meta\.json)\.tmp$/;

const sha256Hex = (input: string | Uint8Array): string =>
  createHash('sha256').update(input).digest('hex');

export interface DistAssetCacheRecipeParams {
  enableMaterialConsolidation: boolean;
  enableMeshoptLossless: boolean;
  enableTextureTiering: boolean;
  textureTier: 'high' | 'medium' | 'low';
  preserveMaterialsStrictly: boolean;
  matchedProtectedNodeNames: readonly string[];
  toolchainFingerprint: string;
  enableEnvironmentSpatialChunking?: boolean;
  spatialChunkSizeMeters?: number;
}

export interface DistAssetCacheEntryMeta {
  version: number;
  sourceSha256: string;
  recipeSignature: string;
  outputSha256: string;
  outputBytes: number;
  appliedSteps: string[];
  createdAt: string;
  drawCallsBefore?: number;
  drawCallsAfter?: number;
}

export interface DistAssetCacheReadResult {
  bytes: Buffer;
  meta: DistAssetCacheEntryMeta;
}

export interface DistAssetOptimizationCacheOptions {
  maxCacheBytes?: number;
  maxEntries?: number;
  now?: () => number;
}

/** 计算包含配方版本、开关、分级、保护配置与工具链状态的确定性签名。 */
export function computeDistOptimizationRecipeSignature(params: DistAssetCacheRecipeParams): string {
  const payload = JSON.stringify({
    version: DIST_ASSET_OPTIMIZATION_RECIPE_VERSION,
    enableMaterialConsolidation: params.enableMaterialConsolidation,
    enableMeshoptLossless: params.enableMeshoptLossless,
    enableTextureTiering: params.enableTextureTiering,
    textureTier: params.textureTier,
    preserveMaterialsStrictly: params.preserveMaterialsStrictly,
    matchedProtectedNodeNames: [...params.matchedProtectedNodeNames].sort(),
    toolchainFingerprint: params.toolchainFingerprint,
    ...(params.enableEnvironmentSpatialChunking
      ? {
          enableEnvironmentSpatialChunking: true,
          spatialChunkSizeMeters: params.spatialChunkSizeMeters ?? 20,
        }
      : {}),
  });
  return sha256Hex(payload);
}

function isInsideRoot(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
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

/**
 * 源资产内容寻址增量优化缓存：
 * - 基于 SHA-256(源 GLB) + 优化配方签名寻址；
 * - 原子写 (.tmp -> rename) 防止并发或中断导致半文件损坏；
 * - 读取时校验大小、SHA-256 与 GLB 容器头，损坏自动失效并重建；
 * - 带容量字节上限与条目上限 LRU 淘汰。
 */
export class DistAssetOptimizationCache {
  private readonly rootDir: string;
  private readonly maxCacheBytes: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private trimQueue: Promise<void> = Promise.resolve();

  constructor(rootDir: string, options: DistAssetOptimizationCacheOptions = {}) {
    this.rootDir = path.resolve(rootDir);
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    this.now = options.now ?? Date.now;
  }

  private buildCacheKey(sourceSha256: string, recipeSignature: string): string {
    return sha256Hex(`${sourceSha256}\0${recipeSignature}`);
  }

  private resolveEntryPaths(cacheKey: string): { glbPath: string; metaPath: string } {
    if (!CACHE_KEY_PATTERN.test(cacheKey)) {
      throw new Error('无效的优化缓存键。');
    }
    const glbPath = path.join(this.rootDir, `${cacheKey}.glb`);
    const metaPath = path.join(this.rootDir, `${cacheKey}.meta.json`);
    if (!isInsideRoot(this.rootDir, glbPath) || !isInsideRoot(this.rootDir, metaPath)) {
      throw new Error('缓存文件路径越界。');
    }
    return { glbPath, metaPath };
  }

  private async ensureSafeRootDir(createIfMissing: boolean): Promise<boolean> {
    try {
      const stat = await fs.lstat(this.rootDir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return false;
      if (!createIfMissing) return false;
      await fs.mkdir(this.rootDir, { recursive: true });
      const createdStat = await fs.lstat(this.rootDir);
      return !createdStat.isSymbolicLink() && createdStat.isDirectory();
    }
  }

  async read(
    sourceSha256: string,
    recipeSignature: string,
    sourceBytesLength: number,
  ): Promise<DistAssetCacheReadResult | null> {
    if (!(await this.ensureSafeRootDir(false))) return null;
    const cacheKey = this.buildCacheKey(sourceSha256, recipeSignature);
    const { glbPath, metaPath } = this.resolveEntryPaths(cacheKey);

    try {
      const metaStat = await fs.lstat(metaPath);
      if (!metaStat.isFile() || metaStat.isSymbolicLink() || metaStat.size > 64 * 1024) {
        return null;
      }
      const rawMeta: unknown = JSON.parse(await readUtf8File(metaPath, 'DIST 资产优化缓存元数据'));
      if (!this.isValidMeta(rawMeta, sourceSha256, recipeSignature, sourceBytesLength)) {
        await this.removeCorruptedEntry(glbPath, metaPath);
        return null;
      }

      const glbStat = await fs.lstat(glbPath);
      if (!glbStat.isFile() || glbStat.isSymbolicLink() || glbStat.size !== rawMeta.outputBytes) {
        await this.removeCorruptedEntry(glbPath, metaPath);
        return null;
      }

      const bytes = await fs.readFile(glbPath);
      if (bytes.length !== rawMeta.outputBytes || sha256Hex(bytes) !== rawMeta.outputSha256) {
        await this.removeCorruptedEntry(glbPath, metaPath);
        return null;
      }
      // 校验 GLB 容器头完好，避免损坏字节流污染 DIST 包
      parseGlbContainerBytes(bytes);

      // 刷新 mtime 支持 LRU
      const touch = new Date(this.now());
      await Promise.all([
        fs.utimes(glbPath, touch, touch).catch(() => undefined),
        fs.utimes(metaPath, touch, touch).catch(() => undefined),
      ]);
      return { bytes, meta: rawMeta };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        await this.removeCorruptedEntry(glbPath, metaPath);
      }
      return null;
    }
  }

  async write(
    sourceSha256: string,
    recipeSignature: string,
    outputBytes: Buffer,
    appliedSteps: readonly string[],
    metrics?: { drawCallsBefore?: number; drawCallsAfter?: number },
  ): Promise<boolean> {
    if (
      this.maxEntries <= 0
      || this.maxCacheBytes <= 0
      || outputBytes.length <= 0
      || outputBytes.length > this.maxCacheBytes
    ) {
      return false;
    }
    if (!(await this.ensureSafeRootDir(true))) return false;

    const cacheKey = this.buildCacheKey(sourceSha256, recipeSignature);
    const { glbPath, metaPath } = this.resolveEntryPaths(cacheKey);
    const token = randomBytes(12).toString('hex');
    const tmpGlbPath = path.join(this.rootDir, `${cacheKey}.${token}.glb.tmp`);
    const tmpMetaPath = path.join(this.rootDir, `${cacheKey}.${token}.meta.json.tmp`);

    const hasValidDrawCallMetrics =
      typeof metrics?.drawCallsBefore === 'number'
      && typeof metrics?.drawCallsAfter === 'number'
      && Number.isSafeInteger(metrics.drawCallsBefore)
      && Number.isSafeInteger(metrics.drawCallsAfter)
      && metrics.drawCallsBefore > 0
      && metrics.drawCallsAfter >= 0;

    const meta: DistAssetCacheEntryMeta = {
      version: DIST_ASSET_OPTIMIZATION_RECIPE_VERSION,
      sourceSha256,
      recipeSignature,
      outputSha256: sha256Hex(outputBytes),
      outputBytes: outputBytes.length,
      appliedSteps: [...appliedSteps],
      createdAt: new Date(this.now()).toISOString(),
      ...(hasValidDrawCallMetrics
        ? { drawCallsBefore: metrics!.drawCallsBefore, drawCallsAfter: metrics!.drawCallsAfter }
        : {}),
    };

    try {
      await fs.writeFile(tmpGlbPath, outputBytes, { flag: 'wx' });
      const writtenStat = await fs.lstat(tmpGlbPath);
      if (writtenStat.size !== outputBytes.length) {
        throw new Error('缓存 GLB 暂存写入长度不完整。');
      }
      await renameWithRetry(tmpGlbPath, glbPath);

      await fs.writeFile(tmpMetaPath, `${JSON.stringify(meta, null, 2)}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });
      await renameWithRetry(tmpMetaPath, metaPath);

      const touch = new Date(this.now());
      await Promise.all([
        fs.utimes(glbPath, touch, touch).catch(() => undefined),
        fs.utimes(metaPath, touch, touch).catch(() => undefined),
      ]);

      await this.trim();
      return true;
    } catch {
      return false;
    } finally {
      await Promise.all([
        fs.rm(tmpGlbPath, { force: true }).catch(() => undefined),
        fs.rm(tmpMetaPath, { force: true }).catch(() => undefined),
      ]);
    }
  }

  trim(): Promise<void> {
    const next = this.trimQueue.then(() => this.trimExclusive()).catch(() => undefined);
    this.trimQueue = next;
    return next;
  }

  private async trimExclusive(): Promise<void> {
    if (!(await this.ensureSafeRootDir(false))) return;
    const names = await fs.readdir(this.rootDir).catch(() => [] as string[]);
    const nowMs = this.now();
    const glbEntries = new Map<string, { size: number; mtimeMs: number }>();
    const metaKeys = new Set<string>();

    for (const name of names) {
      const fullPath = path.join(this.rootDir, name);
      if (TEMP_FILE_PATTERN.test(name)) {
        const stat = await fs.lstat(fullPath).catch(() => null);
        if (stat?.isFile() && !stat.isSymbolicLink() && nowMs - stat.mtimeMs > STALE_TEMP_AGE_MS) {
          await fs.rm(fullPath, { force: true }).catch(() => undefined);
        }
        continue;
      }
      const glbMatch = GLB_FILE_PATTERN.exec(name);
      if (glbMatch) {
        const stat = await fs.lstat(fullPath).catch(() => null);
        if (stat?.isFile() && !stat.isSymbolicLink()) {
          glbEntries.set(glbMatch[1], { size: stat.size, mtimeMs: stat.mtimeMs });
        }
        continue;
      }
      const metaMatch = META_FILE_PATTERN.exec(name);
      if (metaMatch) {
        metaKeys.add(metaMatch[1]);
      }
    }

    // 清理缺失配对文件的孤立缓存条目
    for (const key of metaKeys) {
      if (!glbEntries.has(key)) {
        await fs.rm(path.join(this.rootDir, `${key}.meta.json`), { force: true }).catch(() => undefined);
      }
    }

    const ordered = [...glbEntries.entries()]
      .map(([key, info]) => ({ key, size: info.size, mtimeMs: info.mtimeMs }))
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.key.localeCompare(b.key));

    let totalBytes = ordered.reduce((sum, item) => sum + item.size, 0);
    let count = ordered.length;

    for (const entry of ordered) {
      if (count <= this.maxEntries && totalBytes <= this.maxCacheBytes) break;
      await Promise.all([
        fs.rm(path.join(this.rootDir, `${entry.key}.glb`), { force: true }).catch(() => undefined),
        fs.rm(path.join(this.rootDir, `${entry.key}.meta.json`), { force: true }).catch(() => undefined),
      ]);
      totalBytes -= entry.size;
      count -= 1;
    }
  }

  private async removeCorruptedEntry(glbPath: string, metaPath: string): Promise<void> {
    await Promise.all([
      fs.rm(glbPath, { force: true }).catch(() => undefined),
      fs.rm(metaPath, { force: true }).catch(() => undefined),
    ]);
  }

  private isValidMeta(
    value: unknown,
    sourceSha256: string,
    recipeSignature: string,
    sourceBytesLength: number,
  ): value is DistAssetCacheEntryMeta {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return (
      record.version === DIST_ASSET_OPTIMIZATION_RECIPE_VERSION
      && record.sourceSha256 === sourceSha256
      && record.recipeSignature === recipeSignature
      && typeof record.outputSha256 === 'string'
      && CACHE_KEY_PATTERN.test(record.outputSha256)
      && typeof record.outputBytes === 'number'
      && Number.isSafeInteger(record.outputBytes)
      && record.outputBytes > 0
      && Array.isArray(record.appliedSteps)
      && record.appliedSteps.length > 0
      && record.appliedSteps.every((step) => typeof step === 'string' && step.length > 0)
      && (record.appliedSteps.includes('environment-spatial-chunking')
        ? record.outputBytes <= Math.ceil(sourceBytesLength * 1.15)
        : record.outputBytes < sourceBytesLength)
    );
  }
}
