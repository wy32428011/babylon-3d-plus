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

export type ArchiveDirectoryWithSha256Options = {
  abortMessage: string;
  throwIfAborted: (signal: AbortSignal) => void;
  entryTransform?: (entry: { name: string; store?: boolean }) => { name: string; store?: boolean };
};

/**
 * 将暂存目录压缩为 ZIP 并在写盘流经 PassThrough 时同步计算 SHA-256 与字节数，
 * 避免大工程包落盘后再整包从磁盘重读一遍计算哈希。
 */
export async function archiveDirectoryWithSha256(
  stagingRoot: string,
  archivePath: string,
  signal: AbortSignal,
  options: ArchiveDirectoryWithSha256Options,
): Promise<{ sha256: string; bytes: number }> {
  options.throwIfAborted(signal);
  const hash = createHash('sha256');
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(archivePath, { flags: 'wx' });
    const hasher = new PassThrough();
    const archive = new ZipArchive({ zlib: { level: 9 } });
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
    if (options.entryTransform) archive.directory(stagingRoot, false, options.entryTransform);
    else archive.directory(stagingRoot, false);
    void archive.finalize().catch(settle);
  });
  options.throwIfAborted(signal);
  return { sha256: hash.digest('hex'), bytes };
}
