import { modelDeviceTypeField } from '../shared/modelDeviceType.ts';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  assertUniqueKeys,
  DECIMAL_NON_NEGATIVE_PATTERN,
  getSidecarIndexPath,
  hashTextSha256,
  isPlainObject,
  normalizeOptionalSha256,
  normalizeRequiredString,
  normalizeSha256,
  normalizeSourceKey,
  normalizeTimestamp,
  readSidecarIndexFile,
  sha256File,
  stableStringify,
  writeSidecarIndexFile,
} from './dataPlatformSidecarIndexCore.ts';

export const DATA_PLATFORM_MODEL_INDEX_VERSION = 1 as const;
const INDEX_FILE_NAME = 'data-platform-model-index.json';
const MODEL_PACKAGE_PATH_PATTERN = /^Assets\/Models\/Model-(\d{1,64})(?:-[^/]+)?$/;
const COMBO_PACKAGE_PATH_PATTERN = /^Assets\/Models\/ComboModels\/Combo-(\d{1,64})(?:-[^/]+)?$/;

export type DataPlatformModelKind = 'model' | 'combo';

export type DataPlatformModelSyncDescriptor = {
  kind: DataPlatformModelKind;
  resourceId: string;
  displayName: string;
  deviceType?: string;
  packageRelativePath: string;
  /** 远端为运行时资源提供的稳定版本指纹；null 表示旧接口，必须下载后比较内容哈希。 */
  contentFingerprint: string | null;
  /** 缩略图版本指纹；无缩略图时由调用方传入稳定的“无资源”指纹。 */
  thumbnailFingerprint: string | null;
};

export type DataPlatformModelIndexEntry = DataPlatformModelSyncDescriptor & {
  runtimeRevision: string;
  fileRevision: string;
  metadataRevision: string;
  scriptRevision: string;
  thumbnailRevision: string;
  syncedAt: string;
};

export type DataPlatformModelIndex = {
  version: typeof DATA_PLATFORM_MODEL_INDEX_VERSION;
  sourceKey: string;
  entries: DataPlatformModelIndexEntry[];
};

export type DataPlatformModelPlanReuse = {
  descriptor: DataPlatformModelSyncDescriptor;
  currentEntry: DataPlatformModelIndexEntry;
  nextEntry: DataPlatformModelIndexEntry;
};

export type DataPlatformModelPlan = {
  downloads: DataPlatformModelSyncDescriptor[];
  reused: DataPlatformModelPlanReuse[];
  removed: DataPlatformModelIndexEntry[];
  nextEntries: DataPlatformModelIndexEntry[];
  runtimeChangedResourceKeys: string[];
  metadataChangedResourceKeys: string[];
};

export type DataPlatformModelRuntimeRevision = {
  runtimeRevision: string;
  fileRevision: string;
  metadataRevision: string;
  scriptRevision: string;
  thumbnailRevision: string;
};

export function getDataPlatformModelIndexPath(editorRoot: string): string {
  return getSidecarIndexPath(editorRoot, INDEX_FILE_NAME);
}

/** 固定包旁记录 TS 顺序，保持资源包内容和既有运行修订不变。 */
export function getPinnedModelScriptOrderPath(packageRoot: string): string {
  return `${packageRoot}.scripts.json`;
}

export function createDataPlatformModelResourceKey(kind: DataPlatformModelKind, resourceId: string): string {
  return `${kind}:${normalizeResourceId(resourceId)}`;
}

export async function readDataPlatformModelIndex(editorRoot: string): Promise<DataPlatformModelIndex> {
  return readSidecarIndexFile({
    indexPath: getDataPlatformModelIndexPath(editorRoot),
    readContext: '数据中台模型索引',
    normalize: normalizeDataPlatformModelIndex,
    createEmpty: () => ({ version: DATA_PLATFORM_MODEL_INDEX_VERSION, sourceKey: '', entries: [] }),
    corruptJsonError: (error) => new Error(`数据中台模型同步索引 JSON 已损坏：${error.message}`, { cause: error }),
  });
}

export async function writeDataPlatformModelIndexFile(targetPath: string, index: DataPlatformModelIndex): Promise<void> {
  await writeSidecarIndexFile(targetPath, index, normalizeDataPlatformModelIndex, {
    targetLabel: '数据中台模型同步索引',
    actionLabel: '写入数据中台模型同步索引',
  });
}

/**
 * 只把内容指纹变化、缓存缺失或资产索引缺失的包列入运行时变化。
 * 展示名称变化只更新 Sidecar，避免无意义地销毁 Babylon 模型和批次。
 */
export function buildDataPlatformModelPlan(options: {
  sourceKey: string;
  remote: readonly DataPlatformModelSyncDescriptor[];
  current: DataPlatformModelIndex;
  existingPackagePaths: ReadonlySet<string>;
  existingAssetKeys: ReadonlySet<string>;
  existingThumbnailKeys?: ReadonlySet<string>;
  syncedAt?: string;
}): DataPlatformModelPlan {
  const sourceKey = normalizeSourceKey(options.sourceKey, '数据中台模型 sourceKey 必须是 64 位小写 SHA-256。');
  const syncedAt = normalizeTimestamp(options.syncedAt ?? new Date().toISOString(), '数据中台模型 syncedAt 必须是有效时间。');
  const current = normalizeDataPlatformModelIndex(options.current);
  const remote = options.remote.map(normalizeDescriptor);
  assertUniqueKeys(remote, resourceKey, (key) => `数据中台模型同步清单存在重复资源：${key}`);

  const currentEntries = current.sourceKey === sourceKey ? current.entries : [];
  const currentByKey = new Map(currentEntries.map((entry) => [resourceKey(entry), entry]));
  const remoteKeys = new Set(remote.map(resourceKey));
  const downloads: DataPlatformModelSyncDescriptor[] = [];
  const reused: DataPlatformModelPlanReuse[] = [];
  const removed: DataPlatformModelIndexEntry[] = [];
  const nextEntries: DataPlatformModelIndexEntry[] = [];
  const runtimeChanged = new Set<string>();
  const metadataChanged = new Set<string>();

  for (const descriptor of remote) {
    const key = resourceKey(descriptor);
    const existing = currentByKey.get(key);
    const packageExists = existing !== undefined && options.existingPackagePaths.has(existing.packageRelativePath);
    const assetExists = options.existingAssetKeys.has(key);
    const thumbnailExists = options.existingThumbnailKeys?.has(key) ?? assetExists;
    const contentMatches = descriptor.contentFingerprint !== null && existing?.contentFingerprint === descriptor.contentFingerprint;
    const thumbnailMatches = descriptor.thumbnailFingerprint !== null && existing?.thumbnailFingerprint === descriptor.thumbnailFingerprint;
    const canReuseRuntime = Boolean(existing && packageExists && assetExists && contentMatches);
    const canReusePackage = canReuseRuntime && thumbnailMatches && thumbnailExists;

    if (!canReusePackage) downloads.push(descriptor);
    if (!canReuseRuntime) runtimeChanged.add(key);
    if (!existing) continue;
    if (existing.displayName !== descriptor.displayName || existing.deviceType !== descriptor.deviceType || !thumbnailMatches) {
      metadataChanged.add(key);
    }
    if (!canReusePackage) continue;

    const changed = existing.displayName !== descriptor.displayName
      || existing.deviceType !== descriptor.deviceType
      || existing.contentFingerprint !== descriptor.contentFingerprint
      || existing.thumbnailFingerprint !== descriptor.thumbnailFingerprint;
    const nextEntry: DataPlatformModelIndexEntry = changed
      ? { ...existing, displayName: descriptor.displayName, deviceType: descriptor.deviceType,
          contentFingerprint: descriptor.contentFingerprint, thumbnailFingerprint: descriptor.thumbnailFingerprint, syncedAt }
      : existing;
    reused.push({ descriptor, currentEntry: existing, nextEntry });
    nextEntries.push(nextEntry);
  }

  for (const entry of currentEntries) {
    const key = resourceKey(entry);
    if (remoteKeys.has(key)) continue;
    removed.push(entry);
    runtimeChanged.add(key);
  }

  downloads.sort(compareDescriptors);
  reused.sort((left, right) => compareDescriptors(left.descriptor, right.descriptor));
  removed.sort(compareDescriptors);
  nextEntries.sort(compareDescriptors);
  return {
    downloads, reused, removed, nextEntries,
    runtimeChangedResourceKeys: [...runtimeChanged].sort(compareResourceKeys),
    metadataChangedResourceKeys: [...metadataChanged].sort(compareResourceKeys),
  };
}

/** 流式计算模型运行时内容版本；缩略图不参与，meta 对象键顺序也不影响结果。 */
export async function createDataPlatformModelRuntimeRevision(options: {
  modelPath: string;
  metadataPath: string;
  scriptPaths: readonly string[];
  thumbnailPath?: string | null;
}): Promise<DataPlatformModelRuntimeRevision> {
  const fileRevision = await sha256File(options.modelPath);
  const parsedMetadata = JSON.parse(await readUtf8File(options.metadataPath, '模型包元数据')) as unknown;
  if (!isPlainObject(parsedMetadata)) throw new Error('数据中台模型 meta.json 根节点必须是对象。');
  const runtimeMetadata = { ...parsedMetadata };
  delete runtimeMetadata.thumbnail;
  const metadataRevision = hashTextSha256(stableStringify(runtimeMetadata));

  const scriptHash = createHash('sha256').update('data-platform-model-scripts-v1\0');
  for (const scriptPath of options.scriptPaths) {
    scriptHash.update(path.basename(scriptPath)).update('\0').update(await sha256File(scriptPath)).update('\0');
  }
  const scriptRevision = scriptHash.digest('hex');
  const thumbnailRevision = options.thumbnailPath
    ? await sha256File(options.thumbnailPath)
    : hashTextSha256('data-platform-model-thumbnail:none');
  const runtimeRevision = hashTextSha256(['data-platform-model-runtime-v1', fileRevision, metadataRevision, scriptRevision].join('\0'));
  return { runtimeRevision, fileRevision, metadataRevision, scriptRevision, thumbnailRevision };
}

function normalizeDataPlatformModelIndex(value: unknown): DataPlatformModelIndex {
  if (!isPlainObject(value) || value.version !== DATA_PLATFORM_MODEL_INDEX_VERSION || !Array.isArray(value.entries)) {
    throw new Error('数据中台模型同步索引格式不正确。');
  }
  const entries = value.entries.map(normalizeIndexEntry);
  const sourceKey = value.sourceKey === '' ? '' : normalizeSourceKey(value.sourceKey, '数据中台模型 sourceKey 必须是 64 位小写 SHA-256。');
  assertUniqueKeys(entries, resourceKey, (key) => `数据中台模型同步索引存在重复资源：${key}`);
  entries.sort(compareDescriptors);
  return { version: DATA_PLATFORM_MODEL_INDEX_VERSION, sourceKey, entries };
}

function normalizeIndexEntry(value: unknown): DataPlatformModelIndexEntry {
  if (!isPlainObject(value)) throw new Error('数据中台模型同步索引条目格式不正确。');
  return {
    ...normalizeDescriptor(value),
    runtimeRevision: normalizeSha256(value.runtimeRevision, '数据中台模型 runtimeRevision 必须是 64 位小写 SHA-256。'),
    fileRevision: normalizeSha256(value.fileRevision, '数据中台模型 fileRevision 必须是 64 位小写 SHA-256。'),
    metadataRevision: normalizeSha256(value.metadataRevision, '数据中台模型 metadataRevision 必须是 64 位小写 SHA-256。'),
    scriptRevision: normalizeSha256(value.scriptRevision, '数据中台模型 scriptRevision 必须是 64 位小写 SHA-256。'),
    thumbnailRevision: normalizeSha256(value.thumbnailRevision, '数据中台模型 thumbnailRevision 必须是 64 位小写 SHA-256。'),
    syncedAt: normalizeTimestamp(value.syncedAt, '数据中台模型 syncedAt 必须是有效时间。'),
  };
}

function normalizeDescriptor(value: DataPlatformModelSyncDescriptor | Record<string, unknown>): DataPlatformModelSyncDescriptor {
  if (!isPlainObject(value)) throw new Error('数据中台模型同步描述格式不正确。');
  const kind = value.kind;
  if (kind !== 'model' && kind !== 'combo') throw new Error('数据中台模型 kind 仅支持 model 或 combo。');
  const resourceId = normalizeResourceId(value.resourceId);
  const displayName = normalizeRequiredString(value.displayName, '数据中台模型 displayName 不能为空。');
  const relativePath = normalizeRequiredString(value.packageRelativePath, '数据中台模型 packageRelativePath 不能为空。');
  if (relativePath.includes('\\') || path.posix.isAbsolute(relativePath)) {
    throw new Error('数据中台模型 packageRelativePath 必须是规范相对路径。');
  }
  const match = (kind === 'model' ? MODEL_PACKAGE_PATH_PATTERN : COMBO_PACKAGE_PATH_PATTERN).exec(relativePath);
  if (!match || match[1] !== resourceId) throw new Error('数据中台模型 packageRelativePath 与资源类型或 ID 不一致。');
  return {
    kind, resourceId, displayName, ...modelDeviceTypeField(value.deviceType), packageRelativePath: relativePath,
    contentFingerprint: normalizeOptionalSha256(value.contentFingerprint, '数据中台模型 contentFingerprint 必须是 64 位小写 SHA-256。'),
    thumbnailFingerprint: normalizeOptionalSha256(value.thumbnailFingerprint, '数据中台模型 thumbnailFingerprint 必须是 64 位小写 SHA-256。'),
  };
}

function normalizeResourceId(value: unknown): string {
  if (typeof value === 'string' && DECIMAL_NON_NEGATIVE_PATTERN.test(value.trim())) return value.trim();
  throw new Error('数据中台模型资源 ID 必须是最多 64 位非负十进制字符串。');
}

function resourceKey(value: Pick<DataPlatformModelSyncDescriptor, 'kind' | 'resourceId'>): string {
  return createDataPlatformModelResourceKey(value.kind, value.resourceId);
}

function compareDescriptors(
  left: Pick<DataPlatformModelSyncDescriptor, 'kind' | 'resourceId'>,
  right: Pick<DataPlatformModelSyncDescriptor, 'kind' | 'resourceId'>,
): number {
  return compareResourceKeys(resourceKey(left), resourceKey(right));
}

function compareResourceKeys(left: string, right: string): number {
  const [leftKind, leftId] = left.split(':');
  const [rightKind, rightId] = right.split(':');
  if (leftKind !== rightKind) return leftKind.localeCompare(rightKind);
  const leftNumber = BigInt(leftId), rightNumber = BigInt(rightId);
  return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
}
