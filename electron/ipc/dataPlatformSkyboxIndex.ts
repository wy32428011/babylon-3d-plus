import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ProjectSkyboxAssetEntry } from '../types.js';
import type { DataPlatformSkyboxRecord } from './dataPlatformSkyboxContract.js';
// 静态依赖交由 ESM 排序初始化；构建器会将 .ts 重写为 .js，避免同步 require 提前读取未初始化导出。
import {
  assertUniqueSkyboxRecords,
  MAX_SKYBOX_FILE_BYTES,
  normalizePositiveIdentifier,
} from './dataPlatformSkyboxContract.ts';
import { encodeAssetUrl } from './assetRegistry.ts';
import { inspectSkyboxAssetFile } from './skyboxAssetStore.ts';
import {
  compareDecimalStrings,
  DECIMAL_POSITIVE_PATTERN,
  getSidecarIndexPath,
  inspectSidecarAncestors,
  isManagedPosixRelativePath,
  isNodeError,
  isPlainArray,
  isPlainObject,
  isValidIsoDateTime,
  normalizeSha256,
  readSidecarIndexFile,
  resolveManagedRelativePath,
  SHA256_LOWERCASE_PATTERN,
  writeSidecarIndexFile,
} from './dataPlatformSidecarIndexCore.ts';

export const DATA_PLATFORM_SKYBOX_INDEX_VERSION = 1 as const;
export const MAX_SKYBOX_SYNC_DOWNLOAD_BYTES = 8 * 1024 ** 3;

const INDEX_FILE_NAME = 'data-platform-skybox-index.json';
const INDEX_ROOT_KEYS = new Set(['version', 'entries']);
const INDEX_ENTRY_KEYS = new Set([
  'resourceId', 'displayName', 'relativePath', 'format', 'fileSizeBytes', 'sha256', 'revision', 'status', 'syncedAt',
]);
const STABLE_RELATIVE_PATH_PATTERN = /^Assets\/Skyboxes\/DataPlatform\/Skybox-([1-9]\d{0,63})\/skybox\.(hdr|exr)$/;
const POSITIVE_REVISION_PATTERN = /^[1-9]\d*$/;
const STRICT_ISO_SHAPE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const DIAGNOSTIC_REASON_BY_CODE: Record<DataPlatformSkyboxAssetDiagnosticCode, string> = {
  missing: '缓存文件缺失',
  'symbolic-link': '缓存路径是 symbolic link',
  'not-file': '缓存路径不是普通文件',
  'invalid-file': '缓存文件格式校验失败',
  'format-mismatch': '缓存文件格式与索引不一致',
  'size-mismatch': '缓存文件大小与索引不一致',
  'io-error': '缓存文件读取失败',
  'invalid-remote-entry': '远端候选元数据无效',
  'duplicate-resource-id': '远端候选 resourceId 重复',
};
const SKYBOX_ASSET_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base', usage: 'sort' });

export type DataPlatformSkyboxIndexEntry = {
  resourceId: string;
  displayName: string;
  relativePath: string;
  format: DataPlatformSkyboxRecord['format'];
  fileSizeBytes: number;
  sha256: string;
  revision: string;
  status: 'active' | 'orphaned';
  syncedAt: string;
};
export type DataPlatformSkyboxIndex = { version: typeof DATA_PLATFORM_SKYBOX_INDEX_VERSION; entries: DataPlatformSkyboxIndexEntry[] };
export type DataPlatformSkyboxDownloadPlan = { record: DataPlatformSkyboxRecord; relativePath: string };
export type DataPlatformSkyboxPlan = {
  downloads: DataPlatformSkyboxDownloadPlan[];
  nextIndex: DataPlatformSkyboxIndex;
  changedResourceIds: string[];
  orphanedResourceIds: string[];
};
export type Index = DataPlatformSkyboxIndex;
export type DownloadPlan = DataPlatformSkyboxDownloadPlan;
export type Plan = DataPlatformSkyboxPlan;
export type DataPlatformSkyboxAssetDiagnosticCode =
  | 'missing' | 'symbolic-link' | 'not-file' | 'invalid-file'
  | 'format-mismatch' | 'size-mismatch' | 'io-error' | 'invalid-remote-entry' | 'duplicate-resource-id';
export type DataPlatformSkyboxAssetDiagnostic = {
  resourceId: string;
  availability: 'active' | 'orphaned';
  code: DataPlatformSkyboxAssetDiagnosticCode;
  message: string;
};
export type IndexedDataPlatformSkyboxesResult = {
  skyboxes: ProjectSkyboxAssetEntry[];
  orphanedSkyboxes: ProjectSkyboxAssetEntry[];
  errors: DataPlatformSkyboxAssetDiagnostic[];
};
export type SkyboxAssetDiagnosticReporter = (error: DataPlatformSkyboxAssetDiagnostic) => void;
export type DataPlatformSkyboxInspectionDependencies = { inspectSkyboxAssetFile: typeof inspectSkyboxAssetFile };

export function getDataPlatformSkyboxIndexPath(editorRoot: string): string {
  return getSidecarIndexPath(editorRoot, INDEX_FILE_NAME);
}

export function getDataPlatformSkyboxRelativePath(id: string, format: DataPlatformSkyboxRecord['format']): string {
  if (normalizePositiveIdentifier(id, '天空盒资源 ID') !== id) throw new Error('天空盒资源 ID 必须是规范正十进制字符串。');
  if (format !== 'hdr' && format !== 'exr') throw new Error('天空盒 format 仅支持 hdr 或 exr。');
  return `Assets/Skyboxes/DataPlatform/Skybox-${id}/skybox.${format}`;
}

export function resolveSkyboxIndexEntryPath(editorRoot: string, relativePath: string): string {
  parseStableRelativePath(relativePath);
  return resolveManagedRelativePath(editorRoot, relativePath, '天空盒索引 relativePath 超出 editorRoot 允许目录。');
}

export async function readDataPlatformSkyboxIndex(editorRoot: string): Promise<DataPlatformSkyboxIndex> {
  return readSidecarIndexFile({
    indexPath: getDataPlatformSkyboxIndexPath(editorRoot),
    readContext: '数据中台天空盒索引',
    normalize: normalizeDataPlatformSkyboxIndex,
    createEmpty: () => ({ version: DATA_PLATFORM_SKYBOX_INDEX_VERSION, entries: [] }),
    corruptJsonError: (error) => new Error(`天空盒索引 JSON 已损坏：${error.message}`, { cause: error }),
  });
}

/** 将索引中的缓存文件转换为编辑器天空盒资产。索引整体损坏直接失败；单条缓存损坏只进入 errors。 */
export async function listIndexedDataPlatformSkyboxes(
  editorRoot: string,
  index?: DataPlatformSkyboxIndex,
  dependencies: Partial<DataPlatformSkyboxInspectionDependencies> = {},
): Promise<IndexedDataPlatformSkyboxesResult> {
  const inspectAssetFile = dependencies.inspectSkyboxAssetFile ?? inspectSkyboxAssetFile;
  const normalizedIndex = index === undefined ? await readDataPlatformSkyboxIndex(editorRoot) : normalizeDataPlatformSkyboxIndex(index);
  const skyboxes: ProjectSkyboxAssetEntry[] = [];
  const orphanedSkyboxes: ProjectSkyboxAssetEntry[] = [];
  const errors: DataPlatformSkyboxAssetDiagnostic[] = [];
  const entries = [...normalizedIndex.entries].sort((left, right) => compareDecimalStrings(left.resourceId, right.resourceId));

  for (const entry of entries) {
    const filePath = resolveSkyboxIndexEntryPath(editorRoot, entry.relativePath);
    let stat;
    try {
      const ancestorIssue = await inspectSidecarAncestors(editorRoot, filePath);
      if (ancestorIssue) {
        errors.push(createAssetDiagnostic(entry, ancestorIssue));
        continue;
      }
      stat = await fs.lstat(filePath);
    } catch (error) {
      errors.push(createAssetDiagnostic(entry, isNodeError(error) && error.code === 'ENOENT' ? 'missing' : 'io-error'));
      continue;
    }

    if (stat.isSymbolicLink() || !stat.isFile()) {
      errors.push(createAssetDiagnostic(entry, stat.isSymbolicLink() ? 'symbolic-link' : 'not-file'));
      continue;
    }
    let inspection;
    try {
      inspection = await inspectAssetFile(filePath);
    } catch (error) {
      const isFsError = isNodeError(error) && /^E[A-Z0-9]+$/.test(error.code ?? '');
      errors.push(createAssetDiagnostic(entry, isFsError ? 'io-error' : 'invalid-file'));
      continue;
    }
    if (inspection.format !== entry.format) {
      errors.push(createAssetDiagnostic(entry, 'format-mismatch'));
      continue;
    }
    if (inspection.fileSizeBytes !== entry.fileSizeBytes) {
      errors.push(createAssetDiagnostic(entry, 'size-mismatch'));
      continue;
    }
    (entry.status === 'active' ? skyboxes : orphanedSkyboxes).push({
      id: `data-platform-skybox:${entry.resourceId}`, name: path.basename(filePath), displayName: entry.displayName,
      path: filePath, sourceUrl: encodeAssetUrl(filePath), assetRevision: entry.sha256, packagePath: path.dirname(filePath),
      kind: 'skybox', libraryKind: 'skybox', format: entry.format, fileSizeBytes: entry.fileSizeBytes,
      source: 'data-platform', availability: entry.status,
      dataPlatformResourceId: entry.resourceId, dataPlatformRevision: entry.revision, fileSha256: entry.sha256,
    });
  }
  return { skyboxes, orphanedSkyboxes, errors };
}

/** 合并项目本地与 active 数据中台天空盒。重复远端 resourceId 的全部候选都会被剔除并报告诊断。 */
export function mergeSkyboxAssets(
  local: readonly ProjectSkyboxAssetEntry[],
  remoteActive: readonly ProjectSkyboxAssetEntry[],
  reportError: SkyboxAssetDiagnosticReporter = () => undefined,
): ProjectSkyboxAssetEntry[] {
  const remoteByResourceId = new Map<string, ProjectSkyboxAssetEntry[]>();
  for (const asset of remoteActive) {
    const resourceId = asset.dataPlatformResourceId;
    if (typeof resourceId !== 'string' || !DECIMAL_POSITIVE_PATTERN.test(resourceId)) {
      reportError(createMergeDiagnostic('unknown', 'invalid-remote-entry'));
      continue;
    }
    const candidates = remoteByResourceId.get(resourceId);
    if (candidates) candidates.push(asset);
    else remoteByResourceId.set(resourceId, [asset]);
  }

  const uniqueRemote: ProjectSkyboxAssetEntry[] = [];
  for (const [resourceId, candidates] of remoteByResourceId) {
    if (candidates.length !== 1) {
      reportError(createMergeDiagnostic(resourceId, 'duplicate-resource-id'));
      continue;
    }
    const asset = candidates[0];
    const trusted = asset.source === 'data-platform' && asset.availability === 'active'
      && asset.id === `data-platform-skybox:${resourceId}`
      && typeof asset.dataPlatformRevision === 'string' && POSITIVE_REVISION_PATTERN.test(asset.dataPlatformRevision)
      && typeof asset.fileSha256 === 'string' && SHA256_LOWERCASE_PATTERN.test(asset.fileSha256)
      && asset.assetRevision === asset.fileSha256;
    if (!trusted) {
      reportError(createMergeDiagnostic(resourceId, 'invalid-remote-entry'));
      continue;
    }
    uniqueRemote.push(asset);
  }
  return [...local, ...uniqueRemote].sort(compareSkyboxAssets);
}

export async function writeDataPlatformSkyboxIndexFile(targetPath: string, index: DataPlatformSkyboxIndex): Promise<void> {
  await writeSidecarIndexFile(targetPath, index, normalizeDataPlatformSkyboxIndex, {
    targetLabel: '数据中台天空盒索引',
    actionLabel: '写入数据中台天空盒索引',
  });
}

export function buildDataPlatformSkyboxPlan(
  remote: readonly DataPlatformSkyboxRecord[],
  current: DataPlatformSkyboxIndex,
  existingPaths: ReadonlySet<string>,
  syncedAt = new Date().toISOString(),
): DataPlatformSkyboxPlan {
  const normalizedSyncedAt = normalizeIsoTimestamp(syncedAt, 'syncedAt');
  assertUniqueSkyboxRecords(remote);
  const normalizedCurrent = normalizeDataPlatformSkyboxIndex(current);
  const currentById = new Map(normalizedCurrent.entries.map((entry) => [entry.resourceId, entry]));
  const remoteIds = new Set(remote.map((record) => record.id));
  const sortedRemote = [...remote].sort((left, right) => compareDecimalStrings(left.id, right.id));
  const downloads: DataPlatformSkyboxDownloadPlan[] = [];
  const nextEntries: DataPlatformSkyboxIndexEntry[] = [];
  const changedResourceIds: string[] = [];
  const orphanedResourceIds: string[] = [];

  for (const record of sortedRemote) {
    const relativePath = getDataPlatformSkyboxRelativePath(record.id, record.format);
    const existing = currentById.get(record.id);
    const nextEntry: DataPlatformSkyboxIndexEntry = {
      resourceId: record.id, displayName: record.displayName, relativePath, format: record.format,
      fileSizeBytes: record.fileSizeBytes, sha256: record.sha256, revision: record.revision,
      status: 'active', syncedAt: normalizedSyncedAt,
    };
    const contentMatches = existing !== undefined && existing.sha256 === record.sha256
      && existing.format === record.format && existing.fileSizeBytes === record.fileSizeBytes;
    if (!existing || !contentMatches || !existingPaths.has(existing.relativePath)) {
      downloads.push({ record: { ...record }, relativePath });
    }
    if (!existing || !hasSameSemanticState(existing, nextEntry)) changedResourceIds.push(record.id);
    nextEntries.push(nextEntry);
  }

  for (const entry of normalizedCurrent.entries) {
    if (remoteIds.has(entry.resourceId)) continue;
    const orphanedEntry: DataPlatformSkyboxIndexEntry = { ...entry, status: 'orphaned', syncedAt: normalizedSyncedAt };
    if (!hasSameSemanticState(entry, orphanedEntry)) changedResourceIds.push(entry.resourceId);
    orphanedResourceIds.push(entry.resourceId);
    nextEntries.push(orphanedEntry);
  }

  nextEntries.sort((left, right) => compareDecimalStrings(left.resourceId, right.resourceId));
  changedResourceIds.sort(compareDecimalStrings);
  orphanedResourceIds.sort(compareDecimalStrings);
  const nextIndex = normalizeDataPlatformSkyboxIndex({ version: DATA_PLATFORM_SKYBOX_INDEX_VERSION, entries: nextEntries });

  const maximum = BigInt(MAX_SKYBOX_SYNC_DOWNLOAD_BYTES);
  let total = 0n;
  for (const download of downloads) {
    total += BigInt(download.record.fileSizeBytes);
    if (total > maximum) throw new Error('数据中台天空盒本轮下载总量超过 8 GiB 上限。');
  }
  return { downloads, nextIndex, changedResourceIds, orphanedResourceIds };
}

function createAssetDiagnostic(entry: DataPlatformSkyboxIndexEntry, code: DataPlatformSkyboxAssetDiagnosticCode): DataPlatformSkyboxAssetDiagnostic {
  return { resourceId: entry.resourceId, availability: entry.status, code, message: `数据中台天空盒 ${entry.resourceId}：${DIAGNOSTIC_REASON_BY_CODE[code]}。` };
}

function createMergeDiagnostic(resourceId: string, code: 'invalid-remote-entry' | 'duplicate-resource-id'): DataPlatformSkyboxAssetDiagnostic {
  const message = code === 'duplicate-resource-id'
    ? '远端候选 resourceId 重复，已保守剔除全部重复候选。'
    : '远端候选缺少可信的 active 数据中台来源元数据，已剔除。';
  return { resourceId, availability: 'active', code, message: `数据中台天空盒 ${resourceId}：${message}` };
}

function compareSkyboxAssets(left: ProjectSkyboxAssetEntry, right: ProjectSkyboxAssetEntry): number {
  const norm = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  return SKYBOX_ASSET_COLLATOR.compare(norm(left.displayName), norm(right.displayName))
    || ((left.source === 'project' ? 0 : 1) - (right.source === 'project' ? 0 : 1))
    || SKYBOX_ASSET_COLLATOR.compare(norm(left.id), norm(right.id))
    || SKYBOX_ASSET_COLLATOR.compare(norm(left.path), norm(right.path));
}

function normalizeDataPlatformSkyboxIndex(value: unknown): DataPlatformSkyboxIndex {
  if (!isPlainObject(value)) throw new Error('数据中台天空盒索引必须是普通对象。');
  assertExactOwnKeys(value, INDEX_ROOT_KEYS, '数据中台天空盒索引');
  if (readOwnDataField(value, 'version', '数据中台天空盒索引') !== DATA_PLATFORM_SKYBOX_INDEX_VERSION) {
    throw new Error('数据中台天空盒索引版本不受支持。');
  }
  const rawEntries = readOwnDataField(value, 'entries', '数据中台天空盒索引');
  if (!isPlainArray(rawEntries)) throw new Error('数据中台天空盒索引 entries 必须是普通数组。');

  const entries: DataPlatformSkyboxIndexEntry[] = [];
  const resourceIds = new Set<string>();
  const relativePaths = new Set<string>();
  for (let index = 0; index < rawEntries.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(rawEntries, index);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) {
      throw new Error(`数据中台天空盒索引 entries 第 ${index + 1} 项必须是自有 data property。`);
    }
    const entry = normalizeIndexEntry(descriptor.value, index);
    if (resourceIds.has(entry.resourceId)) throw new Error(`数据中台天空盒索引存在重复 resourceId：${entry.resourceId}`);
    if (relativePaths.has(entry.relativePath)) throw new Error(`数据中台天空盒索引存在重复 relativePath：${entry.relativePath}`);
    resourceIds.add(entry.resourceId);
    relativePaths.add(entry.relativePath);
    if (entry.relativePath !== getDataPlatformSkyboxRelativePath(entry.resourceId, entry.format)) {
      throw new Error(`数据中台天空盒索引 relativePath 与 resourceId/format 不一致：${entry.relativePath}`);
    }
    entries.push(entry);
  }
  for (const key of Reflect.ownKeys(rawEntries)) {
    if (key === 'length') continue;
    const idx = typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1;
    if (idx < 0 || idx >= rawEntries.length || String(idx) !== key) {
      throw new Error(`数据中台天空盒索引 entries 包含未知字段：${String(key)}`);
    }
  }
  return { version: DATA_PLATFORM_SKYBOX_INDEX_VERSION, entries };
}

function normalizeIndexEntry(value: unknown, index: number): DataPlatformSkyboxIndexEntry {
  const label = `数据中台天空盒索引第 ${index + 1} 个条目`;
  if (!isPlainObject(value)) throw new Error(`${label}必须是普通对象。`);
  assertExactOwnKeys(value, INDEX_ENTRY_KEYS, label);
  const field = (key: string) => readOwnDataField(value, key, label);

  const resourceIdValue = field('resourceId');
  const resourceId = normalizePositiveIdentifier(resourceIdValue, `${label} resourceId`);
  if (resourceIdValue !== resourceId) throw new Error(`${label} resourceId 必须是规范正十进制字符串。`);
  const displayName = field('displayName');
  if (typeof displayName !== 'string' || !displayName.trim() || displayName.trim() !== displayName) {
    throw new Error(`${label} displayName 必须是规范非空字符串。`);
  }
  const relativePath = field('relativePath');
  if (typeof relativePath !== 'string') throw new Error(`${label} relativePath 必须是字符串。`);
  parseStableRelativePath(relativePath);
  const format = field('format');
  if (format !== 'hdr' && format !== 'exr') throw new Error(`${label} format 仅支持 hdr 或 exr。`);
  const fileSizeBytes = field('fileSizeBytes');
  if (!Number.isSafeInteger(fileSizeBytes) || (fileSizeBytes as number) < 1 || (fileSizeBytes as number) > MAX_SKYBOX_FILE_BYTES) {
    throw new Error(`${label} fileSizeBytes 必须在 1 到 ${MAX_SKYBOX_FILE_BYTES} 之间。`);
  }
  const sha256 = normalizeSha256(field('sha256'), `${label} sha256 必须是 64 位小写十六进制字符串。`, false);
  const revision = field('revision');
  if (typeof revision !== 'string' || !POSITIVE_REVISION_PATTERN.test(revision)) {
    throw new Error(`${label} revision 必须是正十进制字符串。`);
  }
  const status = field('status');
  if (status !== 'active' && status !== 'orphaned') throw new Error(`${label} status 仅支持 active 或 orphaned。`);
  return {
    resourceId, displayName, relativePath, format, fileSizeBytes: fileSizeBytes as number,
    sha256, revision, status, syncedAt: normalizeIsoTimestamp(field('syncedAt'), `${label} syncedAt`),
  };
}

function hasSameSemanticState(left: DataPlatformSkyboxIndexEntry, right: DataPlatformSkyboxIndexEntry): boolean {
  return left.resourceId === right.resourceId && left.displayName === right.displayName
    && left.relativePath === right.relativePath && left.format === right.format
    && left.fileSizeBytes === right.fileSizeBytes && left.sha256 === right.sha256
    && left.revision === right.revision && left.status === right.status;
}

function parseStableRelativePath(relativePath: unknown): void {
  if (!isManagedPosixRelativePath(relativePath)) throw new Error('天空盒索引 relativePath 不是允许的稳定相对路径。');
  const match = STABLE_RELATIVE_PATH_PATTERN.exec(relativePath);
  if (!match || relativePath !== getDataPlatformSkyboxRelativePath(match[1], match[2] as DataPlatformSkyboxRecord['format'])) {
    throw new Error('天空盒索引 relativePath 不是允许的稳定相对路径。');
  }
}

function normalizeIsoTimestamp(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() !== value || !STRICT_ISO_SHAPE_PATTERN.test(value)) {
    throw new Error(`${label} 必须是完整 ISO timestamp。`);
  }
  if (!isValidIsoDateTime(value, true)) throw new Error(`${label} 必须是完整且有效的 ISO timestamp。`);
  return value;
}

function assertExactOwnKeys(value: Record<string, unknown>, expected: ReadonlySet<string>, label: string): void {
  for (const key of expected) if (!Object.hasOwn(value, key)) throw new Error(`${label}缺少字段：${key}`);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !expected.has(key)) throw new Error(`${label}包含未知字段：${String(key)}`);
  }
}

function readOwnDataField(value: Record<string, unknown>, key: string, label: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error(`${label}字段必须是自有数据属性：${key}`);
  return descriptor.value;
}
