import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  isNodeError,
  isPlainObject,
  replaceFileSafely,
  sha256File,
  toErrorMessage,
} from './ipcSharedUtils.ts';

export { isNodeError, isPlainObject, sha256File, toErrorMessage };

export const SHA256_LOWERCASE_PATTERN = /^[0-9a-f]{64}$/;
export const DECIMAL_POSITIVE_PATTERN = /^[1-9]\d{0,63}$/;
export const DECIMAL_NON_NEGATIVE_PATTERN = /^\d{1,64}$/;

const ISO_DATE_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}T/;
const STRICT_ISO_WITH_TZ_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;
const STRICT_ISO_OPT_TZ_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:(Z)|[+-](\d{2}):(\d{2}))?$/;

export type ReadSidecarIndexOptions<T> = {
  indexPath: string;
  readContext: string;
  normalize: (parsed: unknown) => T;
  createEmpty: () => T;
  corruptJsonError?: (error: SyntaxError) => Error;
  beforeRead?: () => Promise<void>;
};

/** 构造 `.babylon-editor/<fileName>` 下的 Sidecar 索引路径。 */
export function getSidecarIndexPath(editorRoot: string, fileName: string, resolveRoot = false): string {
  return path.join(resolveRoot ? path.resolve(editorRoot) : editorRoot, '.babylon-editor', fileName);
}

/** 严格 UTF-8 读取并规范化 Sidecar JSON 索引；ENOENT 回退空索引。 */
export async function readSidecarIndexFile<T>(options: ReadSidecarIndexOptions<T>): Promise<T> {
  if (options.beforeRead) await options.beforeRead();
  try {
    const content = await readUtf8File(options.indexPath, options.readContext);
    let parsed: unknown;
    try {
      parsed = JSON.parse(content) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError && options.corruptJsonError) throw options.corruptJsonError(error);
      throw error;
    }
    return options.normalize(parsed);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return options.createEmpty();
    throw error;
  }
}

/** 先校验索引合法性，再通过同目录临时文件 + Windows 退避原子替换落盘。 */
export async function writeSidecarIndexFile<T>(
  targetPath: string,
  index: T,
  normalize: (value: T) => T,
  options?: { targetLabel?: string; actionLabel?: string },
): Promise<void> {
  const normalized = normalize(index);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const temporaryPath = `${targetPath}.tmp-${randomUUID()}`;
  let moved = false;
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    await replaceFileSafely(temporaryPath, targetPath, {
      windowsRetry: true,
      includeEisdir: true,
      targetLabel: options?.targetLabel ?? '数据中台 Sidecar 索引文件',
      actionLabel: options?.actionLabel ?? '写入数据中台 Sidecar 索引',
    });
    moved = true;
  } finally {
    if (!moved) await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

export function assertPathInsideOrEqual(root: string, target: string, errorMessage: string): void {
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(errorMessage);
}

export function isPathStrictlyInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function isManagedPosixRelativePath(value: unknown, prefix?: string): value is string {
  if (typeof value !== 'string') return false;
  if (prefix !== undefined && !value.startsWith(prefix)) return false;
  if (value.includes('\\') || path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) return false;
  return !value.split('/').some((segment) => !segment || segment === '.' || segment === '..');
}

export function resolveManagedRelativePath(editorRoot: string, relativePath: string, outOfRootMessage: string): string {
  const root = path.resolve(editorRoot);
  const target = path.resolve(root, ...relativePath.split('/'));
  if (!isPathStrictlyInside(root, target)) throw new Error(outOfRootMessage);
  return target;
}

/** 逐级校验受管路径的全部已存在祖先与目标，拒绝符号链接、Windows junction 和 realpath 越界。 */
export async function assertTrustedSidecarPath(
  editorRoot: string,
  targetPath: string,
  label: string,
  outOfRootMessage = `${label}越过可信根目录。`,
): Promise<void> {
  const root = path.resolve(editorRoot);
  const target = path.resolve(targetPath);
  assertPathInsideOrEqual(root, target, outOfRootMessage);
  const realRoot = await fs.realpath(root);
  const relative = path.relative(root, target);
  if (!relative) return;

  const segments = relative.split(path.sep).filter(Boolean);
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (isNodeError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(`${label}包含符号链接、junction 或 reparse point：${current}`);
    assertPathInsideOrEqual(realRoot, await fs.realpath(current), outOfRootMessage);
    if (index < segments.length - 1 && !stat.isDirectory()) throw new Error(`${label}的父路径不是目录：${current}`);
  }
}

/** 安全创建受管目录，并在创建前后复核祖先与真实路径。 */
export async function ensureTrustedSidecarDirectory(
  editorRoot: string,
  directoryPath: string,
  label: string,
  outOfRootMessage = `${label}越过可信根目录。`,
): Promise<void> {
  await assertTrustedSidecarPath(editorRoot, directoryPath, label, outOfRootMessage);
  await fs.mkdir(directoryPath, { recursive: true });
  await assertTrustedSidecarPath(editorRoot, directoryPath, label, outOfRootMessage);
  const stat = await fs.lstat(directoryPath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label}不是可信目录，可能包含符号链接、junction 或 reparse point。`);
  }
}

/** 逐级检查文件所在祖先目录是否包含符号链接或非目录项。 */
export async function inspectSidecarAncestors(
  editorRoot: string,
  filePath: string,
  options?: { allowMissing?: boolean; checkRoot?: boolean },
): Promise<'symbolic-link' | 'not-file' | 'missing' | null> {
  const root = path.resolve(editorRoot);
  if (options?.checkRoot) {
    try {
      const rootStat = await fs.lstat(root);
      if (rootStat.isSymbolicLink()) return 'symbolic-link';
      if (!rootStat.isDirectory()) return 'not-file';
    } catch (error) {
      if (options.allowMissing && isNodeError(error) && error.code === 'ENOENT') return 'missing';
      throw error;
    }
  }
  const parentRelativePath = path.relative(root, path.dirname(path.resolve(filePath)));
  if (!parentRelativePath) return null;
  let currentPath = root;
  for (const segment of parentRelativePath.split(path.sep).filter(Boolean)) {
    currentPath = path.join(currentPath, segment);
    try {
      const stat = await fs.lstat(currentPath);
      if (stat.isSymbolicLink()) return 'symbolic-link';
      if (!stat.isDirectory()) return 'not-file';
    } catch (error) {
      if (options?.allowMissing && isNodeError(error) && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        return 'missing';
      }
      throw error;
    }
  }
  return null;
}

export function normalizeSha256(value: unknown, errorMessage: string, trim = true): string {
  if (typeof value === 'string') {
    const candidate = trim ? value.trim() : value;
    if (SHA256_LOWERCASE_PATTERN.test(candidate)) return candidate;
  }
  throw new Error(errorMessage);
}

export function normalizeOptionalSha256(value: unknown, errorMessage: string, trim = true): string | null {
  return value === null ? null : normalizeSha256(value, errorMessage, trim);
}

export function normalizeSourceKey(value: unknown, errorMessage: string, trim = true): string {
  return normalizeSha256(value, errorMessage, trim);
}

export function normalizeRequiredString(value: unknown, errorMessage: string): string {
  if (typeof value === 'string' && value.trim()) return value.trim();
  throw new Error(errorMessage);
}

export function normalizeTimestamp(value: unknown, errorMessage: string, mode: 'preserve' | 'iso' = 'preserve'): string {
  if (typeof value !== 'string') throw new Error(errorMessage);
  if (mode === 'iso') {
    if (!ISO_DATE_PREFIX_PATTERN.test(value) || !Number.isFinite(Date.parse(value))) throw new Error(errorMessage);
    return new Date(value).toISOString();
  }
  const trimmed = value.trim();
  if (!trimmed || !Number.isFinite(Date.parse(trimmed))) throw new Error(errorMessage);
  return trimmed;
}

/** 校验严格 ISO-8601 日期时间（含闰年天数与时区偏移边界）；默认要求完整时区且无首尾空白。 */
export function isValidIsoDateTime(value: string, requireTimezone = true): boolean {
  const match = (requireTimezone ? STRICT_ISO_WITH_TZ_PATTERN : STRICT_ISO_OPT_TZ_PATTERN).exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const hour = Number(match[4]), minute = Number(match[5]), second = Number(match[6]);
  const offsetHour = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinute = match[9] === undefined ? 0 : Number(match[9]);
  const maxDay = month === 2 ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28)
    : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return month >= 1 && month <= 12 && day >= 1 && day <= maxDay
    && hour <= 23 && minute <= 59 && second <= 59
    && offsetHour <= 14 && offsetMinute <= 59 && !(offsetHour === 14 && offsetMinute !== 0);
}

export function compareDecimalStrings(left: string, right: string): number {
  return left.length - right.length || (left === right ? 0 : left < right ? -1 : 1);
}

export function assertUniqueKeys<T>(
  values: readonly T[],
  getKey: (item: T) => string,
  formatError: (key: string) => string,
): void {
  const seen = new Set<string>();
  for (const item of values) {
    const key = getKey(item);
    if (seen.has(key)) throw new Error(formatError(key));
    seen.add(key);
  }
}

export function hashTextSha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function stableStringify(value: unknown): string {
  const sortValue = (item: unknown): unknown => Array.isArray(item)
    ? item.map(sortValue)
    : isPlainObject(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sortValue(item[key])]))
      : item;
  return JSON.stringify(sortValue(value));
}

export function isPlainArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype;
}
