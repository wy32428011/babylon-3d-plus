import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ProjectModelAssetEntry } from '../types.js';
import { DEFAULT_ENVIRONMENT_MODEL_LENGTH_UNIT_INFO } from '../modelUnits.js';
import type { DataPlatformEnvironmentRecord } from './dataPlatformEnvironmentContract.js';
import { MAX_GLB_FILE_BYTES } from '../shared/glbFilePolicy.js';
import { validateEnvironmentFile } from './environmentFileValidation.js';
import { getDataPlatformThumbnailExtension, MAX_THUMBNAIL_FILE_BYTES } from './dataPlatformModelThumbnail.js';
import {
  assertTrustedSidecarPath,
  compareDecimalStrings,
  DECIMAL_NON_NEGATIVE_PATTERN,
  DECIMAL_POSITIVE_PATTERN,
  ensureTrustedSidecarDirectory,
  getSidecarIndexPath,
  isManagedPosixRelativePath,
  isPlainObject,
  normalizeRequiredString,
  normalizeSourceKey,
  normalizeTimestamp,
  readSidecarIndexFile,
  resolveManagedRelativePath,
  SHA256_LOWERCASE_PATTERN,
  sha256File,
  toErrorMessage,
  writeSidecarIndexFile,
} from './dataPlatformSidecarIndexCore.ts';

const require = createRequire(import.meta.url);
type AssetRegistryModule = typeof import('./assetRegistry.js');
const runtimeExtension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
const { encodeAssetUrl } = require(`./assetRegistry${runtimeExtension}`) as AssetRegistryModule;

export const DATA_PLATFORM_ENVIRONMENT_INDEX_VERSION = 1 as const;
const INDEX_FILE_NAME = 'data-platform-environment-index.json';
const MANAGED_CACHE_PREFIX = '.babylon-editor/data-platform-cache/environments/';

export type EnvironmentThumbnailFile = { sha256: string; extension: string; sizeBytes: number };
export type EnvironmentThumbnail = {
  /** 最近确认的目录记录时间。null 表示下次定向同步也要重新查询。 */
  updatedAt: string | null;
  /** null 表示目录已确认没有配图，旧索引没有 thumbnail 则表示尚未查询。 */
  file: EnvironmentThumbnailFile | null;
};

export type DataPlatformEnvironmentIndexEntry = {
  sourceKey: string;
  resourceId: string;
  displayName: string;
  relativePath: string;
  fileName: string;
  fileSizeBytes: number;
  fileSha256: string;
  fileRevision: string;
  runtimeRevision: string;
  lengthUnit: DataPlatformEnvironmentRecord['lengthUnit'];
  status: 'active' | 'stale' | 'deleted';
  syncedAt: string;
  lastUsedAt: string;
  warning: string | null;
  thumbnail?: EnvironmentThumbnail;
};

export type DataPlatformEnvironmentIndex = {
  version: typeof DATA_PLATFORM_ENVIRONMENT_INDEX_VERSION;
  protocolVersion: string;
  sourceKey: string;
  manifestRevision: string;
  entries: DataPlatformEnvironmentIndexEntry[];
};

export type DataPlatformEnvironmentDownloadPlan = { record: DataPlatformEnvironmentRecord; relativePath: string };
export type DataPlatformEnvironmentPlan = {
  downloads: DataPlatformEnvironmentDownloadPlan[];
  nextIndex: DataPlatformEnvironmentIndex;
  changedResourceIds: string[];
  deletedResourceIds: string[];
};
export type IndexedDataPlatformEnvironmentsResult = {
  sourceKey: string | null;
  assets: ProjectModelAssetEntry[];
  staleAssets: ProjectModelAssetEntry[];
  errors: string[];
};

export function getDataPlatformEnvironmentIndexPath(editorRoot: string): string {
  return getSidecarIndexPath(editorRoot, INDEX_FILE_NAME, true);
}

export function getDataPlatformEnvironmentRelativePath(sourceKey: string, resourceId: string, fileRevision: string): string {
  normalizeSourceKey(sourceKey, '数据中台 sourceKey 必须是 SHA-256。', false);
  assertDecimal(resourceId, '环境模型资源 ID');
  assertDecimal(fileRevision, '环境模型文件修订');
  return `${MANAGED_CACHE_PREFIX}${sourceKey}/${resourceId}/${fileRevision}/model.glb`;
}

export function getEnvironmentThumbnailRelativePath(entry: DataPlatformEnvironmentIndexEntry, file: EnvironmentThumbnailFile): string {
  if (!SHA256_LOWERCASE_PATTERN.test(file.sha256) || !isThumbnailExtension(file.extension)) {
    throw new Error('环境缩略图文件身份无效。');
  }
  const modelPath = getDataPlatformEnvironmentRelativePath(entry.sourceKey, entry.resourceId, entry.fileRevision);
  return path.posix.join(path.posix.dirname(modelPath), `thumbnail-${file.sha256}${file.extension}`);
}

/** 仅暴露当前模型包内可读取且内容与索引一致的图片。 */
export async function getCachedEnvironmentThumbnailPath(
  editorRoot: string,
  entry: DataPlatformEnvironmentIndexEntry,
  file: EnvironmentThumbnailFile,
): Promise<string | undefined> {
  try {
    const target = resolveEnvironmentIndexEntryPath(editorRoot, getEnvironmentThumbnailRelativePath(entry, file));
    await assertTrustedEnvironmentPath(editorRoot, target, '环境缩略图缓存');
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.size !== file.sizeBytes || stat.size <= 0 || stat.size > MAX_THUMBNAIL_FILE_BYTES) return undefined;
    return await sha256File(target) === file.sha256 ? target : undefined;
  } catch {
    return undefined;
  }
}

export function resolveEnvironmentIndexEntryPath(editorRoot: string, relativePath: string): string {
  if (!isManagedPosixRelativePath(relativePath, MANAGED_CACHE_PREFIX)) throw new Error('环境模型缓存相对路径不受管理。');
  return resolveManagedRelativePath(editorRoot, relativePath, '环境模型缓存路径越界。');
}

/** 校验环境模型受管路径的所有已存在父级，拒绝符号链接、Windows junction 和越界 realpath。 */
export async function assertTrustedEnvironmentPath(editorRoot: string, targetPath: string, label: string): Promise<void> {
  await assertTrustedSidecarPath(editorRoot, targetPath, label, `${label}越过可信环境模型根目录。`);
}

/** 创建环境模型受管目录，并在创建前后复核真实路径。 */
export async function ensureTrustedEnvironmentDirectory(editorRoot: string, directoryPath: string, label: string): Promise<void> {
  await ensureTrustedSidecarDirectory(editorRoot, directoryPath, label, `${label}越过可信环境模型根目录。`);
}

export async function readDataPlatformEnvironmentIndex(editorRoot: string): Promise<DataPlatformEnvironmentIndex> {
  const indexPath = getDataPlatformEnvironmentIndexPath(editorRoot);
  return readSidecarIndexFile({
    indexPath,
    readContext: '数据中台环境资源索引',
    beforeRead: () => assertTrustedEnvironmentPath(editorRoot, indexPath, '环境模型 Sidecar 索引'),
    normalize: normalizeDataPlatformEnvironmentIndex,
    createEmpty: () => ({ version: DATA_PLATFORM_ENVIRONMENT_INDEX_VERSION, protocolVersion: '1', sourceKey: '', manifestRevision: '0', entries: [] }),
  });
}

export async function writeDataPlatformEnvironmentIndexFile(targetPath: string, index: DataPlatformEnvironmentIndex): Promise<void> {
  await writeSidecarIndexFile(targetPath, index, normalizeDataPlatformEnvironmentIndex, {
    targetLabel: '环境模型 Sidecar 索引',
    actionLabel: '写入环境模型 Sidecar 索引',
  });
}

export async function listIndexedDataPlatformEnvironments(
  editorRoot: string,
  index?: DataPlatformEnvironmentIndex,
): Promise<IndexedDataPlatformEnvironmentsResult> {
  const normalized = index ?? await readDataPlatformEnvironmentIndex(editorRoot);
  const assets: ProjectModelAssetEntry[] = [];
  const staleAssets: ProjectModelAssetEntry[] = [];
  const errors: string[] = [];
  for (const entry of normalized.entries) {
    if (entry.status === 'deleted') continue;
    const filePath = resolveEnvironmentIndexEntryPath(editorRoot, entry.relativePath);
    try {
      await assertTrustedEnvironmentPath(editorRoot, filePath, `数据中台环境模型 ${entry.resourceId} 缓存文件`);
      const stat = await fs.lstat(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('缓存路径不是普通文件。');
      if (stat.size !== entry.fileSizeBytes) throw new Error('缓存文件大小与索引不一致。');
      await validateEnvironmentFile(filePath, { expectedSize: entry.fileSizeBytes, expectedSha256: entry.fileSha256 });
      const asset = createEnvironmentAsset(entry, filePath);
      const thumbnail = entry.thumbnail?.file;
      if (thumbnail) {
        const thumbnailPath = await getCachedEnvironmentThumbnailPath(editorRoot, entry, thumbnail);
        if (thumbnailPath) {
          asset.thumbnailPath = thumbnailPath;
          asset.thumbnailUrl = encodeAssetUrl(thumbnailPath);
          asset.thumbnailRevision = thumbnail.sha256;
        }
      }
      (entry.status === 'active' ? assets : staleAssets).push(asset);
    } catch (error) {
      errors.push(`数据中台环境模型 ${entry.resourceId}：${toErrorMessage(error)}`);
    }
  }
  const compareAssets = (a: ProjectModelAssetEntry, b: ProjectModelAssetEntry) => (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name, 'zh-CN');
  assets.sort(compareAssets);
  staleAssets.sort(compareAssets);
  return { sourceKey: normalized.sourceKey || null, assets, staleAssets, errors };
}

export function buildDataPlatformEnvironmentPlan(options: {
  sourceKey: string;
  protocolVersion: string;
  manifestRevision: string;
  records: readonly DataPlatformEnvironmentRecord[];
  current: DataPlatformEnvironmentIndex;
  existingPaths: ReadonlySet<string>;
  requiredResourceIds?: ReadonlySet<string>;
  syncedAt?: string;
}): DataPlatformEnvironmentPlan {
  const sourceKey = normalizeSourceKey(options.sourceKey, '数据中台 sourceKey 必须是 SHA-256。', false);
  const syncedAt = normalizeTimestamp(options.syncedAt ?? new Date().toISOString(), '环境模型索引时间无效。', 'iso');
  const current = normalizeDataPlatformEnvironmentIndex(options.current);
  const currentEntries = current.sourceKey === sourceKey ? current.entries : [];
  const currentById = new Map(currentEntries.map((entry) => [entry.resourceId, entry]));
  const remoteIds = new Set(options.records.map((record) => record.id));
  const downloads: DataPlatformEnvironmentDownloadPlan[] = [];
  const entries: DataPlatformEnvironmentIndexEntry[] = [];
  const changedResourceIds: string[] = [];
  const deletedResourceIds: string[] = [];

  for (const record of [...options.records].sort((a, b) => compareDecimalStrings(a.id, b.id))) {
    const previous = currentById.get(record.id);
    if (options.requiredResourceIds && !options.requiredResourceIds.has(record.id)) {
      if (previous) entries.push({ ...previous });
      continue;
    }
    if (record.fileStatus !== 'GLB_READY') {
      if (previous) {
        entries.push({ ...previous, status: 'stale', syncedAt, warning: record.warning ?? `远端状态：${record.fileStatus}` });
        if (previous.status !== 'stale' || previous.warning !== record.warning) changedResourceIds.push(record.id);
      }
      continue;
    }
    const relativePath = getDataPlatformEnvironmentRelativePath(sourceKey, record.id, record.fileRevision!);
    const next: DataPlatformEnvironmentIndexEntry = {
      sourceKey, resourceId: record.id, displayName: record.displayName, relativePath,
      fileName: record.fileName!, fileSizeBytes: record.fileSizeBytes!, fileSha256: record.fileSha256!,
      fileRevision: record.fileRevision!, runtimeRevision: record.runtimeRevision!,
      lengthUnit: record.lengthUnit, status: 'active', syncedAt, lastUsedAt: previous?.lastUsedAt ?? syncedAt,
      warning: record.warning,
      ...(previous?.relativePath === relativePath && previous.thumbnail ? { thumbnail: previous.thumbnail } : {}),
    };
    const hasContent = previous && previous.fileSha256 === next.fileSha256 && previous.fileSizeBytes === next.fileSizeBytes
      && previous.relativePath === relativePath && options.existingPaths.has(relativePath);
    if (!hasContent) downloads.push({ record: { ...record }, relativePath });
    if (!previous || !hasSameSemanticState(previous, next)) changedResourceIds.push(record.id);
    entries.push(next);
  }

  for (const previous of currentEntries) {
    if (remoteIds.has(previous.resourceId)) continue;
    if (options.requiredResourceIds && !options.requiredResourceIds.has(previous.resourceId)) {
      entries.push({ ...previous });
      continue;
    }
    entries.push({ ...previous, status: 'deleted', syncedAt, warning: '远端资源已删除。' });
    deletedResourceIds.push(previous.resourceId);
    if (previous.status !== 'deleted') changedResourceIds.push(previous.resourceId);
  }
  entries.sort((a, b) => compareDecimalStrings(a.resourceId, b.resourceId));
  changedResourceIds.sort(compareDecimalStrings);
  deletedResourceIds.sort(compareDecimalStrings);
  return {
    downloads,
    nextIndex: normalizeDataPlatformEnvironmentIndex({
      version: DATA_PLATFORM_ENVIRONMENT_INDEX_VERSION, protocolVersion: options.protocolVersion,
      sourceKey, manifestRevision: options.manifestRevision, entries,
    }),
    changedResourceIds,
    deletedResourceIds,
  };
}

export async function hashFileSha256(filePath: string): Promise<string> {
  return sha256File(filePath);
}

function createEnvironmentAsset(entry: DataPlatformEnvironmentIndexEntry, filePath: string): ProjectModelAssetEntry {
  return {
    id: `data-platform-environment:${entry.sourceKey}:${entry.resourceId}`,
    name: entry.fileName, displayName: entry.displayName, path: filePath, sourceUrl: encodeAssetUrl(filePath),
    assetRevision: entry.runtimeRevision, packagePath: path.dirname(filePath), kind: 'model', libraryKind: 'environment',
    lengthUnit: entry.lengthUnit ?? DEFAULT_ENVIRONMENT_MODEL_LENGTH_UNIT_INFO.lengthUnit,
    unitScaleToMeters: entry.lengthUnit === 'meter' ? 1 : entry.lengthUnit === 'centimeter' ? 0.01 : 0.001,
    fileSizeBytes: entry.fileSizeBytes, source: 'data-platform', availability: entry.status === 'active' ? 'active' : 'stale',
    dataPlatformResourceId: entry.resourceId, dataPlatformResourceType: 'ENV_MODEL', dataPlatformSourceKey: entry.sourceKey,
    dataPlatformRevision: entry.runtimeRevision, dataPlatformFileRevision: entry.fileRevision, fileSha256: entry.fileSha256,
  };
}

function normalizeDataPlatformEnvironmentIndex(value: unknown): DataPlatformEnvironmentIndex {
  if (!isPlainObject(value) || value.version !== DATA_PLATFORM_ENVIRONMENT_INDEX_VERSION || !Array.isArray(value.entries)) {
    throw new Error('数据中台环境模型索引格式无效。');
  }
  const sourceKey = value.sourceKey === '' ? '' : readSourceKey(value.sourceKey);
  const protocolVersion = normalizeRequiredString(value.protocolVersion, 'protocolVersion不能为空。');
  if (typeof value.manifestRevision !== 'string' || !DECIMAL_NON_NEGATIVE_PATTERN.test(value.manifestRevision)) {
    throw new Error('manifestRevision无效。');
  }
  const manifestRevision = value.manifestRevision.replace(/^0+(?=\d)/, '');
  const entries = value.entries.map(normalizeIndexEntry);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (sourceKey && entry.sourceKey !== sourceKey) throw new Error('环境模型索引 entry sourceKey 与根节点不一致。');
    if (seen.has(entry.resourceId)) throw new Error(`环境模型索引存在重复资源 ID：${entry.resourceId}`);
    seen.add(entry.resourceId);
  }
  entries.sort((a, b) => compareDecimalStrings(a.resourceId, b.resourceId));
  return { version: DATA_PLATFORM_ENVIRONMENT_INDEX_VERSION, protocolVersion, sourceKey, manifestRevision, entries };
}

function normalizeIndexEntry(value: unknown): DataPlatformEnvironmentIndexEntry {
  if (!isPlainObject(value)) throw new Error('环境模型索引项格式无效。');
  const sourceKey = readSourceKey(value.sourceKey);
  const resourceId = readDecimal(value.resourceId, 'resourceId');
  const fileRevision = readDecimal(value.fileRevision, 'fileRevision');
  const relativePath = normalizeRequiredString(value.relativePath, 'relativePath不能为空。');
  if (relativePath !== getDataPlatformEnvironmentRelativePath(sourceKey, resourceId, fileRevision)) {
    throw new Error('环境模型索引 relativePath 与资源身份不一致。');
  }
  const status = value.status;
  if (status !== 'active' && status !== 'stale' && status !== 'deleted') throw new Error('环境模型索引 status 无效。');
  const fileSizeBytes = value.fileSizeBytes;
  if (typeof fileSizeBytes !== 'number' || !Number.isSafeInteger(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_GLB_FILE_BYTES) {
    throw new Error('环境模型索引文件大小无效。');
  }
  if (typeof value.fileSha256 !== 'string' || !SHA256_LOWERCASE_PATTERN.test(value.fileSha256)) {
    throw new Error('环境模型索引 SHA-256 无效。');
  }
  const lengthUnit = value.lengthUnit;
  if (lengthUnit !== 'meter' && lengthUnit !== 'centimeter' && lengthUnit !== 'millimeter') throw new Error('环境模型索引单位无效。');
  const thumbnail = normalizeEnvironmentThumbnail(value.thumbnail);
  return {
    ...(thumbnail && { thumbnail }),
    sourceKey, resourceId, relativePath, fileSizeBytes, fileSha256: value.fileSha256, fileRevision, lengthUnit, status,
    displayName: normalizeRequiredString(value.displayName, 'displayName不能为空。'),
    fileName: normalizeRequiredString(value.fileName, 'fileName不能为空。'),
    runtimeRevision: readDecimal(value.runtimeRevision, 'runtimeRevision'),
    syncedAt: normalizeTimestamp(value.syncedAt, '环境模型索引时间无效。', 'iso'),
    lastUsedAt: normalizeTimestamp(value.lastUsedAt, '环境模型索引时间无效。', 'iso'),
    warning: value.warning === null ? null : normalizeRequiredString(value.warning, 'warning不能为空。'),
  };
}

function isThumbnailExtension(value: unknown): value is string {
  return typeof value === 'string' && getDataPlatformThumbnailExtension(`thumbnail${value}`) === value;
}

function normalizeEnvironmentThumbnail(value: unknown): EnvironmentThumbnail | undefined {
  if (!isPlainObject(value)) return undefined;
  const { updatedAt, file } = value;
  if (updatedAt !== null && (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)))) return undefined;
  if (file === null) return { updatedAt, file: null };
  if (!isPlainObject(file) || typeof file.sha256 !== 'string' || !SHA256_LOWERCASE_PATTERN.test(file.sha256) || !isThumbnailExtension(file.extension)
    || typeof file.sizeBytes !== 'number' || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes <= 0
    || file.sizeBytes > MAX_THUMBNAIL_FILE_BYTES) return undefined;
  return { updatedAt, file: { sha256: file.sha256, extension: file.extension, sizeBytes: file.sizeBytes } };
}

function hasSameSemanticState(a: DataPlatformEnvironmentIndexEntry, b: DataPlatformEnvironmentIndexEntry): boolean {
  return a.displayName === b.displayName && a.relativePath === b.relativePath && a.fileName === b.fileName
    && a.fileSizeBytes === b.fileSizeBytes && a.fileSha256 === b.fileSha256
    && a.fileRevision === b.fileRevision && a.runtimeRevision === b.runtimeRevision
    && a.lengthUnit === b.lengthUnit && a.status === b.status && a.warning === b.warning;
}

function readSourceKey(value: unknown): string {
  if (typeof value !== 'string') throw new Error('sourceKey 无效。');
  return normalizeSourceKey(value, '数据中台 sourceKey 必须是 SHA-256。', false);
}
function assertDecimal(value: string, label: string): void {
  if (!DECIMAL_POSITIVE_PATTERN.test(value)) throw new Error(`${label}必须是正十进制字符串。`);
}
function readDecimal(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label}无效。`);
  assertDecimal(value, label);
  return value;
}
