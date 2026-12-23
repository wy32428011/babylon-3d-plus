import { ZipArchive } from 'archiver';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';

const WINDOWS_FS_RETRY_DELAYS_MS = [50, 100, 200, 400, 800, 1_200, 1_600] as const;
const WINDOWS_FS_RETRY_ERROR_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** 判断值是否为严格普通对象（原型为 Object.prototype）。 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

/** 判断值是否为非数组对象记录（兼容 JSON/跨 realm 对象）。 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 判断错误是否为携带字符串错误码的 Node.js 系统错误。 */
export function isNodeError(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error && typeof (value as NodeJS.ErrnoException).code === 'string';
}

/** 统一将未知异常转为可读错误文本。 */
export function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 检查路径是否可访问（不区分符号链接类型）。 */
export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

/** 通过 lstat 检查路径是否存在，非缺失类错误原样抛出。 */
export async function pathLstatExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch (error) {
    if (isNodeError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
    throw error;
  }
}

/** 判断两个本地路径经 resolve 后是否指向同一位置（Windows 忽略大小写）。 */
export function isSameFilePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left);
  const normalizedRight = path.resolve(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

/** 判断 candidate 是否等于或位于 root 目录内部。 */
export function isPathInsideOrEqual(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** 有界并发执行器：任一任务失败后立即停止拉取新任务，并在全部在途任务结束后抛出首个错误。 */
export async function runWithConcurrency<T>(
  values: readonly T[],
  concurrency: number,
  worker: (value: T) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown;
  const workerCount = Math.max(0, Math.min(concurrency, values.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (!hasError && nextIndex < values.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      try {
        await worker(values[currentIndex]);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
  });
  await Promise.all(workers);
  if (hasError) throw firstError;
}

/** 在 Windows 遇短暂文件占用（杀毒/索引器）时按固定退避序列重试文件系统操作。 */
export async function runWithWindowsFsRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let retryIndex = 0; ; retryIndex += 1) {
    try {
      return await operation();
    } catch (error) {
      const retryDelayMs = WINDOWS_FS_RETRY_DELAYS_MS[retryIndex];
      if (
        process.platform !== 'win32'
        || retryDelayMs === undefined
        || !isNodeError(error)
        || !WINDOWS_FS_RETRY_ERROR_CODES.has(error.code ?? '')
      ) {
        throw error;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

/** 带 Windows 短暂占用退避重试的原子重命名。 */
export async function renamePathWithWindowsRetry(sourcePath: string, targetPath: string): Promise<void> {
  await runWithWindowsFsRetry(() => fs.rename(sourcePath, targetPath));
}

export type ReplaceFileSafelyOptions = {
  targetLabel?: string;
  actionLabel?: string;
  windowsRetry?: boolean;
  includeEisdir?: boolean;
};

/**
 * 安全原子替换普通目标文件：先尝试直接 rename，遇目标冲突时校验非符号链接/非目录后
 * 备份旧文件、移入新文件，并在失败时回滚旧文件，防止半失败丢失原文件。
 */
export async function replaceFileSafely(
  sourcePath: string,
  targetPath: string,
  options: ReplaceFileSafelyOptions = {},
): Promise<void> {
  const rename = options.windowsRetry
    ? renamePathWithWindowsRetry
    : (from: string, to: string) => fs.rename(from, to);
  const conflictCodes = options.includeEisdir
    ? new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY', 'EISDIR'])
    : new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);
  let initialError: unknown;
  try {
    await rename(sourcePath, targetPath);
    return;
  } catch (error) {
    if (!isNodeError(error) || !conflictCodes.has(error.code ?? '')) throw error;
    initialError = error;
  }

  let targetStat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    targetStat = await fs.lstat(targetPath);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') throw initialError;
    throw error;
  }
  const targetLabel = options.targetLabel ?? '目标路径';
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new Error(`${targetLabel}不是安全普通文件，拒绝替换：${targetPath}`, { cause: initialError });
  }

  const backupPath = `${targetPath}.backup-${randomUUID()}`;
  let backupMoved = false;
  try {
    await rename(targetPath, backupPath);
    backupMoved = true;
    await rename(sourcePath, targetPath);
  } catch (error) {
    if (backupMoved) {
      try {
        await rename(backupPath, targetPath);
        backupMoved = false;
      } catch (rollbackError) {
        const actionLabel = options.actionLabel ?? '替换文件';
        throw new Error(
          `${actionLabel}失败且旧文件回滚失败：${toErrorMessage(error)}；旧文件保留在 ${backupPath}；回滚错误：${toErrorMessage(rollbackError)}`,
          { cause: rollbackError },
        );
      }
    }
    throw error;
  }
  if (backupMoved) {
    await fs.rm(backupPath, { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}

/** 流式计算本地文件的 SHA-256 摘要，支持在读取期间响应中止信号。 */
export async function sha256File(
  filePath: string,
  signal?: AbortSignal,
  throwIfAborted?: (abortSignal: AbortSignal) => void,
): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  for await (const chunk of stream) {
    if (signal) {
      if (throwIfAborted) throwIfAborted(signal);
      else signal.throwIfAborted();
    }
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

export const DEFAULT_ARCHIVE_ZLIB_LEVEL = 6;

/** 高熵或已预压缩的文件后缀：ZIP 打包直接采用 STORE (method 0)，避免无意义的 DEFLATE 暴力重压。 */
export const PRECOMPRESSED_ARCHIVE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.br',
  '.gz',
  '.zip',
  '.zst',
  '.ktx2',
  '.basis',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
  '.gif',
  '.env',
  '.wasm',
  '.mp4',
  '.webm',
  '.mp3',
  '.ogg',
  '.hdr',
  '.woff2',
]);

const GLB_MAGIC_UINT32 = 0x46546c67;
const GLB_VERSION_2 = 2;
const GLB_CHUNK_TYPE_JSON = 0x4e4f534a;
const MAX_GLB_INSPECT_JSON_BYTES = 4 * 1024 * 1024;
const GLB_COMPRESSED_EXTENSIONS = new Set([
  'KHR_draco_mesh_compression',
  'EXT_meshopt_compression',
  'KHR_texture_basisu',
  'EXT_texture_webp',
  'EXT_texture_avif',
]);
const GLB_COMPRESSED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/ktx2',
  'image/avif',
]);

/** 判断归档相对路径是否属于默认应以 STORE 写入的高熵/已压缩后缀。 */
export function isPrecompressedArchiveEntryPath(entryName: string): boolean {
  const normalized = entryName.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  const basename = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const dotIndex = basename.lastIndexOf('.');
  if (dotIndex <= 0) return false;
  return PRECOMPRESSED_ARCHIVE_EXTENSIONS.has(basename.slice(dotIndex).toLowerCase());
}

/**
 * 快速只读探测 GLB 头部 JSON chunk：
 * 若声明了 Draco/Meshopt/KTX2/WebP/AVIF 压缩扩展，或内嵌已压缩图片载荷占比 >= 50%，
 * 则判定为高熵二进制，ZIP 归档时可安全跳过 DEFLATE 直接 STORE。
 */
export async function inspectGlbCompressionHeuristics(filePath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(filePath, 'r');
    const header = Buffer.allocUnsafe(20);
    const headerRead = await handle.read(header, 0, 20, 0);
    if (headerRead.bytesRead < 20) return false;
    if (header.readUInt32LE(0) !== GLB_MAGIC_UINT32 || header.readUInt32LE(4) !== GLB_VERSION_2) {
      return false;
    }
    const totalLength = header.readUInt32LE(8);
    const jsonChunkLength = header.readUInt32LE(12);
    const jsonChunkType = header.readUInt32LE(16);
    if (
      jsonChunkType !== GLB_CHUNK_TYPE_JSON
      || jsonChunkLength <= 0
      || jsonChunkLength > MAX_GLB_INSPECT_JSON_BYTES
      || 20 + jsonChunkLength > totalLength
    ) {
      return false;
    }
    const jsonBuffer = Buffer.allocUnsafe(jsonChunkLength);
    const jsonRead = await handle.read(jsonBuffer, 0, jsonChunkLength, 20);
    if (jsonRead.bytesRead < jsonChunkLength) return false;
    const parsed = JSON.parse(jsonBuffer.toString('utf8')) as unknown;
    if (!isPlainRecord(parsed)) return false;

    const extensions = [
      ...(Array.isArray(parsed.extensionsUsed) ? parsed.extensionsUsed : []),
      ...(Array.isArray(parsed.extensionsRequired) ? parsed.extensionsRequired : []),
    ];
    if (extensions.some((ext) => typeof ext === 'string' && GLB_COMPRESSED_EXTENSIONS.has(ext))) {
      return true;
    }

    const binaryPayloadBytes = Math.max(0, totalLength - 20 - jsonChunkLength);
    if (binaryPayloadBytes <= 0 || !Array.isArray(parsed.images) || !Array.isArray(parsed.bufferViews)) {
      return false;
    }
    const bufferViews = parsed.bufferViews;
    const countedViews = new Set<number>();
    let compressedImageBytes = 0;
    for (const image of parsed.images) {
      if (!isPlainRecord(image)) continue;
      if (typeof image.mimeType !== 'string' || !GLB_COMPRESSED_IMAGE_MIME_TYPES.has(image.mimeType.toLowerCase())) {
        continue;
      }
      const viewIndex = image.bufferView;
      if (typeof viewIndex !== 'number' || !Number.isInteger(viewIndex) || countedViews.has(viewIndex)) {
        continue;
      }
      const view = bufferViews[viewIndex];
      if (!isPlainRecord(view) || typeof view.byteLength !== 'number' || view.byteLength <= 0) {
        continue;
      }
      countedViews.add(viewIndex);
      compressedImageBytes += view.byteLength;
    }
    return compressedImageBytes * 2 >= binaryPayloadBytes;
  } catch {
    return false;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
  }
}

/**
 * 扫描暂存目录中适合直接 STORE 的 `.glb` 文件：
 * 1. 同目录已存在 `.glb.br` 或 `.glb.gz` 传输侧车；
 * 2. 头部 JSON chunk 表明已含 Draco/Meshopt/KTX2 等压缩扩展或高占比已压缩图片。
 */
export async function collectPrecompressedGlbArchiveStorePaths(
  stagingRoot: string,
  signal: AbortSignal,
  throwIfAborted?: (abortSignal: AbortSignal) => void,
): Promise<Set<string>> {
  const checkAborted = (): void => {
    if (throwIfAborted) throwIfAborted(signal);
    else signal.throwIfAborted();
  };
  checkAborted();
  const normalizedRoot = path.resolve(stagingRoot);
  const allRelativePathsLower = new Set<string>();
  const glbCandidates: Array<{ absolutePath: string; relativePath: string }> = [];
  const pending = [normalizedRoot];
  while (pending.length > 0) {
    checkAborted();
    const current = pending.pop()!;
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      checkAborted();
      if (entry.isSymbolicLink()) continue;
      const absolutePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;
      const relativePath = path.relative(normalizedRoot, absolutePath).replace(/\\/g, '/');
      allRelativePathsLower.add(relativePath.toLowerCase());
      if (relativePath.toLowerCase().endsWith('.glb')) {
        glbCandidates.push({ absolutePath, relativePath });
      }
    }
  }

  const storePaths = new Set<string>();
  const probeCandidates: Array<{ absolutePath: string; relativePath: string }> = [];
  for (const candidate of glbCandidates) {
    const lower = candidate.relativePath.toLowerCase();
    if (allRelativePathsLower.has(`${lower}.br`) || allRelativePathsLower.has(`${lower}.gz`)) {
      storePaths.add(candidate.relativePath);
      storePaths.add(lower);
    } else {
      probeCandidates.push(candidate);
    }
  }

  if (probeCandidates.length > 0) {
    await runWithConcurrency(probeCandidates, 8, async (candidate) => {
      checkAborted();
      if (await inspectGlbCompressionHeuristics(candidate.absolutePath)) {
        storePaths.add(candidate.relativePath);
        storePaths.add(candidate.relativePath.toLowerCase());
      }
    });
  }
  return storePaths;
}

export type ArchiveEntryTransformInput = {
  name: string;
  type?: 'directory' | 'file' | 'symlink';
  store?: boolean;
};

export type ArchiveDirectoryWithSha256Options = {
  abortMessage: string;
  throwIfAborted: (signal: AbortSignal) => void;
  entryTransform?: (entry: ArchiveEntryTransformInput) => ArchiveEntryTransformInput;
  /** DEFLATE 压缩级别（0-9），默认 6，避免高熵或大文本在 level 9 上过度耗时。 */
  zlibLevel?: number;
  /** 默认对高熵/已压缩后缀及已压缩 GLB 启用 STORE，调用方显式返回的 boolean 始终优先。 */
  smartStore?: boolean;
  /** 调用方预扫描好的额外 STORE 相对路径集合（POSIX 分隔），传入时可跳过重复扫描。 */
  precomputedStorePaths?: ReadonlySet<string>;
};

/**
 * 将暂存目录压缩为 ZIP 并在写盘流经 PassThrough 时同步计算 SHA-256 与字节数，
 * 避免大工程包落盘后再整包从磁盘重读一遍计算哈希。
 * 默认使用 zlib level 6，并对高熵/已压缩二进制（图片、音视频、.ktx2/.br/.gz/.wasm/已压缩 .glb 等）自动 STORE；
 * 调用方显式 entryTransform 返回的 store 布尔值始终优先生效。
 */
export async function archiveDirectoryWithSha256(
  stagingRoot: string,
  archivePath: string,
  signal: AbortSignal,
  options: ArchiveDirectoryWithSha256Options,
): Promise<{ sha256: string; bytes: number }> {
  options.throwIfAborted(signal);
  const zlibLevel = typeof options.zlibLevel === 'number'
    && Number.isInteger(options.zlibLevel)
    && options.zlibLevel >= 0
    && options.zlibLevel <= 9
    ? options.zlibLevel
    : 6;
  const smartStore = options.smartStore !== false;
  const precompressedGlbPaths = smartStore
    ? options.precomputedStorePaths ?? (
      typeof collectPrecompressedGlbArchiveStorePaths === 'function'
        ? await collectPrecompressedGlbArchiveStorePaths(stagingRoot, signal, options.throwIfAborted)
        : undefined
    )
    : undefined;
  options.throwIfAborted(signal);
  const precompressedExtensionPattern = /\.(?:br|gz|zip|zst|ktx2|basis|png|jpe?g|webp|avif|gif|env|wasm|mp4|webm|mp3|ogg|hdr|woff2)$/i;
  const resolvedEntryTransform = smartStore
    ? (entry: ArchiveEntryTransformInput): ArchiveEntryTransformInput => {
      const transformed = options.entryTransform ? options.entryTransform(entry) : entry;
      const entryStats = (transformed as { stats?: { isDirectory?: () => boolean } }).stats;
      if (
        transformed.type === 'directory'
        || entryStats?.isDirectory?.()
        || typeof transformed.store === 'boolean'
      ) {
        return transformed;
      }
      const normalizedName = transformed.name.replace(/\\/g, '/');
      const shouldStore = precompressedExtensionPattern.test(normalizedName)
        || Boolean(
          precompressedGlbPaths
          && (precompressedGlbPaths.has(normalizedName) || precompressedGlbPaths.has(normalizedName.toLowerCase())),
        );
      return shouldStore ? { ...transformed, store: true } : transformed;
    }
    : options.entryTransform;
  const hash = createHash('sha256');
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(archivePath, { flags: 'wx' });
    const hasher = new PassThrough();
    const archive = new ZipArchive({ zlib: { level: zlibLevel } });
    let settled = false;
    const settle = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = (): void => {
      const abortError = new Error(options.abortMessage);
      abortError.name = 'AbortError';
      void archive.abort();
      hasher.destroy(abortError);
      output.destroy(abortError);
      settle(abortError);
    };
    hasher.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      bytes += chunk.byteLength;
    });
    signal.addEventListener('abort', abort, { once: true });
    output.once('close', () => settle());
    output.once('error', settle);
    hasher.once('error', settle);
    archive.once('error', settle);
    archive.once('warning', settle);
    archive.pipe(hasher).pipe(output);
    if (resolvedEntryTransform) archive.directory(stagingRoot, false, resolvedEntryTransform);
    else archive.directory(stagingRoot, false);
    void archive.finalize().catch(settle);
  });
  options.throwIfAborted(signal);
  return { sha256: hash.digest('hex'), bytes };
}
