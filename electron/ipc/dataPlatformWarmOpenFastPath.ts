import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DataPlatformProjectEntry } from '../types.js';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  isNodeError,
  isPlainObject,
  isSameFilePath,
  replaceFileSafely,
  sha256File,
} from './ipcSharedUtils.ts';
import {
  isPathInside,
  normalizeStrongEtag,
  probeRemoteFileMetadata,
  resolveDataPlatformRemoteUrl,
  type ProbeRemoteFileMetadataOptions,
  type RemoteFileHeadMetadata,
} from './dataPlatformTransfer.ts';

export const WARM_OPEN_MANIFEST_VERSION = 1 as const;
export const WARM_OPEN_MANIFEST_FILE_NAME = 'data-platform-warm-open.json';
const MAX_COMPARED_PROJECT_FILES = 200_000;
const WORKSPACE_STAT_CONCURRENCY = 8;
const CONTENT_COMPARE_CONCURRENCY = 6;
const SMALL_FILE_HASH_THRESHOLD_BYTES = 64 * 1024;
const CONTENT_COMPARE_CHUNK_BYTES = 256 * 1024;
const SHA256_LOWERCASE_PATTERN = /^[0-9a-f]{64}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const MANAGED_PROJECT_DIRECTORIES = ['Scenes', 'Assets'] as const;
const PROJECT_METADATA_PACKAGE_SHA256_FIELDS = [
  'latestEditorProjectPackageSha256',
  'sourcePackageSha256',
  'packageSha256',
] as const;

export type WarmOpenFileSnapshotEntry = {
  relativePath: string;
  size: number;
  mtimeMs: number;
  mtimeNs: string;
  sha256?: string;
};

export type WarmOpenRemotePackageRecord = {
  packageSha256: string;
  packageBytes: number;
  etag: string | null;
  contentSha256Header: string | null;
};

export type DataPlatformWarmOpenManifest = {
  version: typeof WARM_OPEN_MANIFEST_VERSION;
  projectRoot: string;
  baseUrl: string;
  projectId: string;
  editorProjectId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  packageUrl: string;
  remote: WarmOpenRemotePackageRecord;
  entrySceneRelativePath: string;
  materializeWarning: string | null;
  assetIndex: {
    size: number;
    mtimeMs: number;
    mtimeNs: string;
    sha256: string;
  };
  files: WarmOpenFileSnapshotEntry[];
  materializedAt: string;
};

export type WarmOpenFastPathDecision =
  | {
      hit: true;
      sceneFilePath: string;
      warning: string | null;
      matchedBy: 'metadata-sha256' | 'head-sha256' | 'head-strong-etag';
    }
  | {
      hit: false;
      reason:
        | 'no-manifest'
        | 'invalid-manifest'
        | 'identity-mismatch'
        | 'remote-probe-unavailable'
        | 'no-trusted-remote-validator'
        | 'remote-digest-mismatch'
        | 'remote-etag-mismatch'
        | 'remote-length-mismatch'
        | 'local-entry-scene-missing'
        | 'local-asset-index-modified'
        | 'local-workspace-modified';
    };

export type WarmOpenProjectIdentity = Pick<
  DataPlatformProjectEntry,
  | 'id'
  | 'latestEditorProjectId'
  | 'latestEditorProjectVersionId'
  | 'latestEditorProjectVersionNumber'
> & Partial<Record<typeof PROJECT_METADATA_PACKAGE_SHA256_FIELDS[number], string | null>>;

export type TryWarmOpenOptions = {
  projectRoot: string;
  baseUrl: string;
  project: WarmOpenProjectIdentity;
  packageUrl: string;
  signal: AbortSignal;
  probeRemoteMetadata?: (options: ProbeRemoteFileMetadataOptions) => Promise<RemoteFileHeadMetadata | null>;
};

export type WriteWarmOpenManifestOptions = {
  projectRoot: string;
  baseUrl: string;
  project: WarmOpenProjectIdentity;
  packageUrl: string;
  remote: WarmOpenRemotePackageRecord;
  entrySceneFilePath: string;
  materializeWarning: string | null;
  signal: AbortSignal;
};

export function getDataPlatformWarmOpenManifestPath(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), '.babylon-editor', WARM_OPEN_MANIFEST_FILE_NAME);
}

/** 受控并发映射：按输入索引保持确定性顺序，遇错立即停止派发新任务并抛出首个错误。 */
export async function mapWithBoundedConcurrency<TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  worker: (item: TInput, index: number) => Promise<TOutput>,
  signal?: AbortSignal,
): Promise<TOutput[]> {
  if (items.length === 0) return [];
  const results = new Array<TOutput>(items.length);
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown = null;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError && nextIndex < items.length) {
      if (signal?.aborted) {
        signal.throwIfAborted();
      }
      const currentIndex = nextIndex;
      nextIndex += 1;
      try {
        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
  });

  await Promise.all(runners);
  if (signal?.aborted) signal.throwIfAborted();
  if (hasError) throw firstError;
  return results;
}

/**
 * 清理暖打开清单（空项目或失效时调用）。
 */
export async function clearDataPlatformWarmOpenManifest(projectRoot: string): Promise<void> {
  await fs.rm(getDataPlatformWarmOpenManifestPath(projectRoot), { force: true }).catch(() => undefined);
}

/**
 * 物化完成后持久化暖打开校验清单：
 * - 记录远端可信内容指纹（下载流式 SHA-256、字节大小、强 ETag、服务端 SHA-256 头）
 * - 记录本地 Scenes/、Assets/ 全部文件的精确 size/mtimeNs（以及所有 .scene.json 和 <=64 KiB 文件的 SHA-256）
 * - 记录 .babylon-editor/asset-index.json 的精确哈希
 * - 写入临时文件并执行单次 handle.sync() + 原子替换，确保事务落盘一致性。
 */
export async function writeDataPlatformWarmOpenManifest(
  options: WriteWarmOpenManifestOptions,
): Promise<DataPlatformWarmOpenManifest> {
  options.signal.throwIfAborted();
  const normalizedProjectRoot = path.resolve(options.projectRoot);
  const normalizedBaseUrl = normalizeWarmOpenBaseUrl(options.baseUrl);
  const resolvedPackageUrl = resolveDataPlatformRemoteUrl(normalizedBaseUrl, options.packageUrl).toString();
  const entrySceneRelativePath = toManagedRelativePath(normalizedProjectRoot, options.entrySceneFilePath);
  const packageSha256 = normalizeRequiredSha256(options.remote.packageSha256, '工程包 SHA-256');
  const assetIndexPath = path.join(normalizedProjectRoot, '.babylon-editor', 'asset-index.json');

  const [assetIndexSnapshot, fileSnapshots] = await Promise.all([
    snapshotAssetIndexFile(assetIndexPath, options.signal),
    captureWorkspaceFileSnapshots(normalizedProjectRoot, options.signal),
  ]);

  const manifest: DataPlatformWarmOpenManifest = {
    version: WARM_OPEN_MANIFEST_VERSION,
    projectRoot: normalizedProjectRoot,
    baseUrl: normalizedBaseUrl,
    projectId: options.project.id.trim(),
    editorProjectId: options.project.latestEditorProjectId ?? null,
    versionId: options.project.latestEditorProjectVersionId ?? null,
    versionNumber: options.project.latestEditorProjectVersionNumber ?? null,
    packageUrl: resolvedPackageUrl,
    remote: {
      packageSha256,
      packageBytes: options.remote.packageBytes,
      etag: normalizeStrongEtag(options.remote.etag),
      contentSha256Header: normalizeOptionalSha256(options.remote.contentSha256Header),
    },
    entrySceneRelativePath,
    materializeWarning: options.materializeWarning ?? null,
    assetIndex: assetIndexSnapshot,
    files: fileSnapshots,
    materializedAt: new Date().toISOString(),
  };

  const manifestPath = getDataPlatformWarmOpenManifestPath(normalizedProjectRoot);
  const parentDir = path.dirname(manifestPath);
  await fs.mkdir(parentDir, { recursive: true });
  const tempPath = path.join(parentDir, `.${WARM_OPEN_MANIFEST_FILE_NAME}.tmp-${randomUUID()}`);
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  let moved = false;

  try {
    handle = await fs.open(tempPath, 'wx');
    await handle.writeFile(serialized, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    await replaceFileSafely(tempPath, manifestPath, {
      windowsRetry: true,
      includeEisdir: true,
      targetLabel: '数据中台暖打开清单',
      actionLabel: '写入数据中台暖打开清单',
    });
    moved = true;
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    if (!moved) await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }

  return manifest;
}

/**
 * 读取并校验本地暖打开清单；缺失返回 null，损坏或格式不合法同样按失效处理并返回 { invalid: true }。
 */
export async function readDataPlatformWarmOpenManifest(
  projectRoot: string,
): Promise<{ status: 'ok'; manifest: DataPlatformWarmOpenManifest } | { status: 'missing' } | { status: 'invalid' }> {
  const manifestPath = getDataPlatformWarmOpenManifestPath(projectRoot);
  let rawText: string;
  try {
    rawText = await readUtf8File(manifestPath, '数据中台暖打开清单');
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return { status: 'missing' };
    return { status: 'invalid' };
  }

  try {
    const parsed = JSON.parse(rawText) as unknown;
    const normalized = parseWarmOpenManifest(parsed);
    return normalized ? { status: 'ok', manifest: normalized } : { status: 'invalid' };
  } catch {
    return { status: 'invalid' };
  }
}

/**
 * 判定是否可以安全命中中台项目暖打开快路（跳过全量重下 SOURCE ZIP 与整包解压）：
 * 1. 本地暖打开清单完整有效，且 projectRoot/baseUrl/projectId/editorProjectId/versionId/versionNumber/packageUrl 全部精确匹配；
 * 2. 服务端返回可信强内容指纹（64 位 SHA-256 摘要或强 ETag，拒绝弱 ETag 与仅 Content-Length），且与上次落盘完全一致；
 * 3. 本地工作区入口场景、asset-index.json 与 Scenes/Assets 全部文件完整且无任何本地未保存修改。
 * 任一条件不满足均安全返回 hit: false，回退原有完整下载与差异比对流程。
 */
export async function tryWarmOpenDataPlatformProject(
  options: TryWarmOpenOptions,
): Promise<WarmOpenFastPathDecision> {
  options.signal.throwIfAborted();
  const normalizedProjectRoot = path.resolve(options.projectRoot);
  const loaded = await readDataPlatformWarmOpenManifest(normalizedProjectRoot);
  if (loaded.status === 'missing') return { hit: false, reason: 'no-manifest' };
  if (loaded.status === 'invalid') return { hit: false, reason: 'invalid-manifest' };
  const { manifest } = loaded;

  let normalizedBaseUrl: string;
  let resolvedPackageUrl: string;
  try {
    normalizedBaseUrl = normalizeWarmOpenBaseUrl(options.baseUrl);
    resolvedPackageUrl = resolveDataPlatformRemoteUrl(normalizedBaseUrl, options.packageUrl).toString();
  } catch {
    return { hit: false, reason: 'identity-mismatch' };
  }

  if (
    !isSameFilePath(manifest.projectRoot, normalizedProjectRoot)
    || manifest.baseUrl !== normalizedBaseUrl
    || manifest.projectId !== options.project.id.trim()
    || manifest.editorProjectId !== (options.project.latestEditorProjectId ?? null)
    || manifest.versionId !== (options.project.latestEditorProjectVersionId ?? null)
    || manifest.versionNumber !== (options.project.latestEditorProjectVersionNumber ?? null)
    || manifest.packageUrl !== resolvedPackageUrl
  ) {
    return { hit: false, reason: 'identity-mismatch' };
  }

  const metadataSha256 = extractProjectMetadataPackageSha256(options.project);
  if (metadataSha256 !== null) {
    if (metadataSha256 !== manifest.remote.packageSha256) {
      return { hit: false, reason: 'remote-digest-mismatch' };
    }
  } else if (manifest.remote.etag === null && manifest.remote.contentSha256Header === null) {
    // 上次下载时服务端既未返回强 ETag 也未提供可信 SHA-256 头，且无项目元数据摘要，
    // 发起 HEAD 必然无法完成强校验，直接零网络请求短路回退。
    return { hit: false, reason: 'no-trusted-remote-validator' };
  }

  // 在发起网络 HEAD 探测前先完成本地工作区完整性校验，避免本地已有未保存修改时产生无谓网络 RTT。
  const entryScenePath = path.resolve(normalizedProjectRoot, ...manifest.entrySceneRelativePath.split('/'));
  if (!isPathInside(normalizedProjectRoot, entryScenePath)) {
    return { hit: false, reason: 'local-entry-scene-missing' };
  }
  const entryInSnapshot = manifest.files.some((entry) => entry.relativePath === manifest.entrySceneRelativePath);
  if (!entryInSnapshot) {
    return { hit: false, reason: 'local-entry-scene-missing' };
  }

  // 校验 .babylon-editor/asset-index.json 未被删除或篡改。
  const assetIndexPath = path.join(normalizedProjectRoot, '.babylon-editor', 'asset-index.json');
  const assetIndexValid = await verifyAssetIndexSnapshot(assetIndexPath, manifest.assetIndex, options.signal);
  if (!assetIndexValid) {
    return { hit: false, reason: 'local-asset-index-modified' };
  }

  // 校验本地 Scenes/ 与 Assets/ 工作区文件完整且无未保存修改。
  const workspaceIntact = await verifyWorkspaceFileSnapshots(normalizedProjectRoot, manifest.files, options.signal);
  if (!workspaceIntact) {
    return { hit: false, reason: 'local-workspace-modified' };
  }

  let matchedBy: 'metadata-sha256' | 'head-sha256' | 'head-strong-etag';
  if (metadataSha256 !== null) {
    matchedBy = 'metadata-sha256';
  } else {
    const probe = options.probeRemoteMetadata ?? probeRemoteFileMetadata;
    const head = await probe({
      baseUrl: normalizedBaseUrl,
      remoteUrl: options.packageUrl,
      signal: options.signal,
    });
    options.signal.throwIfAborted();
    if (!head) return { hit: false, reason: 'remote-probe-unavailable' };

    if (head.contentLength !== null && head.contentLength !== manifest.remote.packageBytes) {
      return { hit: false, reason: 'remote-length-mismatch' };
    }

    if (head.contentSha256 !== null) {
      if (head.contentSha256 !== manifest.remote.packageSha256) {
        return { hit: false, reason: 'remote-digest-mismatch' };
      }
      if (head.etag !== null && manifest.remote.etag !== null && head.etag !== manifest.remote.etag) {
        return { hit: false, reason: 'remote-etag-mismatch' };
      }
      matchedBy = 'head-sha256';
    } else if (head.etag !== null) {
      if (manifest.remote.etag === null || head.etag !== manifest.remote.etag) {
        return { hit: false, reason: 'remote-etag-mismatch' };
      }
      matchedBy = 'head-strong-etag';
    } else {
      return { hit: false, reason: 'no-trusted-remote-validator' };
    }
  }

  return {
    hit: true,
    sceneFilePath: entryScenePath,
    warning: manifest.materializeWarning,
    matchedBy,
  };
}

/**
 * 极速比对本地工程与已重定位暂存目录（Scenes/ 与 Assets/）是否存在内容差异：
 * 1. 先比对规范化相对路径集合（任一增删即刻返回 true，空本地目录直接返回 false）；
 * 2. 受控并发比对文件类型与字节大小 size（任一不等即刻短路返回 true，零内容读盘）；
 * 3. 对路径和大小一致的文件按 size 升序排列（小文件如 .scene.json 优先），受控并发双流分块字节比对；
 * 4. 发现首个字节差异后立即通过内部 AbortController 中止其余在途读取并短路返回 true。
 */
export async function hasDifferentProjectDirectoryContent(
  projectRoot: string,
  stagedRoot: string,
  signal: AbortSignal,
): Promise<boolean> {
  const local = await collectManagedProjectFiles(projectRoot, signal);
  if (local.size === 0) return false;
  const remote = await collectManagedProjectFiles(stagedRoot, signal);
  if (local.size !== remote.size) return true;

  const pairs: Array<{ relativePath: string; localPath: string; remotePath: string }> = [];
  for (const [relativePath, localPath] of local) {
    const remotePath = remote.get(relativePath);
    if (!remotePath) return true;
    pairs.push({ relativePath, localPath, remotePath });
  }

  // 阶段 2：并发 lstat 核验文件类型与 size，任一不匹配立刻短路退出。
  let statDifferenceFound = false;
  const sizedPairs: Array<{ localPath: string; remotePath: string; size: number }> = [];
  await runInterruptiblePool(
    pairs,
    WORKSPACE_STAT_CONCURRENCY,
    signal,
    () => statDifferenceFound,
    async (pair) => {
      const [localStat, remoteStat] = await Promise.all([
        fs.lstat(pair.localPath),
        fs.lstat(pair.remotePath),
      ]);
      if (
        !localStat.isFile()
        || localStat.isSymbolicLink()
        || !remoteStat.isFile()
        || remoteStat.isSymbolicLink()
        || localStat.size !== remoteStat.size
      ) {
        statDifferenceFound = true;
        return;
      }
      if (localStat.size > 0) {
        sizedPairs.push({ localPath: pair.localPath, remotePath: pair.remotePath, size: localStat.size });
      }
    },
  );
  if (signal.aborted) signal.throwIfAborted();
  if (statDifferenceFound) return true;
  if (sizedPairs.length === 0) return false;

  // 阶段 3：小文件优先比对（场景 JSON / meta / 脚本通常远小于大 GLB，能最快触发短路）。
  sizedPairs.sort((left, right) => left.size - right.size);

  // 阶段 4：受控并发双句柄流式分块比对，首个差异即刻中止全部在途任务。
  let contentDifferenceFound = false;
  const compareController = new AbortController();
  const abortFromParent = () => compareController.abort();
  signal.addEventListener('abort', abortFromParent, { once: true });

  try {
    await runInterruptiblePool(
      sizedPairs,
      CONTENT_COMPARE_CONCURRENCY,
      signal,
      () => contentDifferenceFound,
      async (pair) => {
        const different = await filesHaveDifferentBytes(
          pair.localPath,
          pair.remotePath,
          signal,
          compareController.signal,
        );
        if (different) {
          contentDifferenceFound = true;
          compareController.abort();
        }
      },
    );
  } finally {
    signal.removeEventListener('abort', abortFromParent);
  }

  if (signal.aborted) signal.throwIfAborted();
  return contentDifferenceFound;
}

/**
 * 基于模型/环境资产包内的全部普通文件内容与相对路径计算确定性 64 位小写 SHA-256 修订号：
 * - 不受扫描时间、UUID 或文件 mtime 抖动影响；
 * - 任意模型、贴图、meta.json、脚本或缩略图内容发生 1 字节变化或文件增删即产生新修订号；
 * - 64 位小写 hex 格式原生兼容 clickEventModelIdentity、SharedModelAssetCache 与 editor-asset:// 缓存协商。
 */
export async function computeDeterministicAssetPackageRevision(
  packagePath: string,
  libraryKind: 'model' | 'environment',
  signal?: AbortSignal,
): Promise<string> {
  const normalizedPackagePath = path.resolve(packagePath);
  const fileEntries: Array<{ relativePath: string; absolutePath: string }> = [];
  const pendingDirectories = [normalizedPackagePath];

  while (pendingDirectories.length > 0) {
    signal?.throwIfAborted();
    const currentDirectory = pendingDirectories.pop()!;
    const entries = await fs.readdir(currentDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.tmp-') || entry.name === '.babylon-editor') continue;
      const absolutePath = path.join(currentDirectory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        pendingDirectories.push(absolutePath);
      } else if (entry.isFile()) {
        const relativePath = path.relative(normalizedPackagePath, absolutePath).replace(/\\/g, '/');
        fileEntries.push({ relativePath, absolutePath });
      }
    }
  }

  fileEntries.sort((left, right) => compareCodePoints(left.relativePath, right.relativePath));

  const digest = createHash('sha256');
  digest.update('zending-project-asset-revision-v1\0');
  digest.update(libraryKind).update('\0');

  for (const entry of fileEntries) {
    signal?.throwIfAborted();
    const stat = await fs.lstat(entry.absolutePath);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    const fileSha256 = await sha256File(entry.absolutePath, signal);
    digest.update(entry.relativePath).update('\0');
    digest.update(String(stat.size)).update('\0');
    digest.update(fileSha256).update('\0');
  }

  return digest.digest('hex');
}

function extractProjectMetadataPackageSha256(project: WarmOpenProjectIdentity): string | null {
  for (const field of PROJECT_METADATA_PACKAGE_SHA256_FIELDS) {
    const value = project[field];
    const normalized = normalizeOptionalSha256(value);
    if (normalized) return normalized;
  }
  return null;
}

async function collectManagedProjectFiles(
  root: string,
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const normalizedRoot = path.resolve(root);
  const files = new Map<string, string>();
  for (const directory of MANAGED_PROJECT_DIRECTORIES) {
    const directoryRoot = path.join(normalizedRoot, directory);
    const pending = [directoryRoot];
    while (pending.length > 0) {
      signal.throwIfAborted();
      const current = pending.pop()!;
      const entries = await fs.readdir(current, { withFileTypes: true }).catch((error) => {
        if (isNodeError(error) && error.code === 'ENOENT' && current === directoryRoot) return [];
        throw error;
      });
      for (const entry of entries) {
        const filePath = path.join(current, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          pending.push(filePath);
        } else {
          files.set(path.relative(normalizedRoot, filePath).replace(/\\/g, '/'), filePath);
        }
        if (files.size + pending.length > MAX_COMPARED_PROJECT_FILES) {
          throw new Error('本地工程文件数量过大，无法安全比较并保留副本。');
        }
      }
    }
  }
  return files;
}

async function captureWorkspaceFileSnapshots(
  projectRoot: string,
  signal: AbortSignal,
): Promise<WarmOpenFileSnapshotEntry[]> {
  const collected = await collectManagedProjectFiles(projectRoot, signal);
  const sortedEntries = [...collected.entries()].sort((left, right) => compareCodePoints(left[0], right[0]));
  return mapWithBoundedConcurrency(
    sortedEntries,
    WORKSPACE_STAT_CONCURRENCY,
    async ([relativePath, filePath]): Promise<WarmOpenFileSnapshotEntry> => {
      signal.throwIfAborted();
      const stat = await fs.lstat(filePath, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`工程文件类型不受支持，无法生成暖打开快照：${relativePath}`);
      }
      const size = Number(stat.size);
      const needsStrongHash = shouldHashSnapshotFile(relativePath, size);
      const fileSha256 = needsStrongHash ? await sha256File(filePath, signal) : undefined;
      return {
        relativePath,
        size,
        mtimeMs: Number(stat.mtimeMs),
        mtimeNs: stat.mtimeNs.toString(),
        ...(fileSha256 ? { sha256: fileSha256 } : {}),
      };
    },
    signal,
  );
}

async function snapshotAssetIndexFile(
  assetIndexPath: string,
  signal: AbortSignal,
): Promise<DataPlatformWarmOpenManifest['assetIndex']> {
  signal.throwIfAborted();
  const stat = await fs.lstat(assetIndexPath, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('工程资产索引不是普通文件，无法生成暖打开快照。');
  }
  const digest = await sha256File(assetIndexPath, signal);
  return {
    size: Number(stat.size),
    mtimeMs: Number(stat.mtimeMs),
    mtimeNs: stat.mtimeNs.toString(),
    sha256: digest,
  };
}

async function verifyAssetIndexSnapshot(
  assetIndexPath: string,
  expected: DataPlatformWarmOpenManifest['assetIndex'],
  signal: AbortSignal,
): Promise<boolean> {
  signal.throwIfAborted();
  try {
    const stat = await fs.lstat(assetIndexPath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || Number(stat.size) !== expected.size) {
      return false;
    }
    const actualSha256 = await sha256File(assetIndexPath, signal);
    return actualSha256 === expected.sha256;
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  }
}

async function verifyWorkspaceFileSnapshots(
  projectRoot: string,
  expectedFiles: readonly WarmOpenFileSnapshotEntry[],
  signal: AbortSignal,
): Promise<boolean> {
  let currentFiles: Map<string, string>;
  try {
    currentFiles = await collectManagedProjectFiles(projectRoot, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  }

  if (currentFiles.size !== expectedFiles.length) return false;
  for (const entry of expectedFiles) {
    if (!currentFiles.has(entry.relativePath)) return false;
  }

  let modified = false;
  await runInterruptiblePool(
    expectedFiles,
    WORKSPACE_STAT_CONCURRENCY,
    signal,
    () => modified,
    async (expected) => {
      const filePath = currentFiles.get(expected.relativePath);
      if (!filePath) {
        modified = true;
        return;
      }
      try {
        const stat = await fs.lstat(filePath, { bigint: true });
        if (!stat.isFile() || stat.isSymbolicLink() || Number(stat.size) !== expected.size) {
          modified = true;
          return;
        }
        if (expected.sha256 !== undefined) {
          const actualSha256 = await sha256File(filePath, signal);
          if (actualSha256 !== expected.sha256) modified = true;
          return;
        }
        if (stat.mtimeNs.toString() !== expected.mtimeNs) {
          modified = true;
        }
      } catch (error) {
        if (signal.aborted) throw error;
        modified = true;
      }
    },
  );
  if (signal.aborted) signal.throwIfAborted();
  return !modified;
}

async function filesHaveDifferentBytes(
  leftPath: string,
  rightPath: string,
  externalSignal: AbortSignal,
  internalSignal: AbortSignal,
): Promise<boolean> {
  if (externalSignal.aborted) externalSignal.throwIfAborted();
  if (internalSignal.aborted) return false;

  let leftHandle: Awaited<ReturnType<typeof fs.open>> | null = null;
  let rightHandle: Awaited<ReturnType<typeof fs.open>> | null = null;
  const leftBuffer = Buffer.allocUnsafe(CONTENT_COMPARE_CHUNK_BYTES);
  const rightBuffer = Buffer.allocUnsafe(CONTENT_COMPARE_CHUNK_BYTES);

  try {
    [leftHandle, rightHandle] = await Promise.all([fs.open(leftPath, 'r'), fs.open(rightPath, 'r')]);
    let offset = 0;
    while (true) {
      if (externalSignal.aborted) externalSignal.throwIfAborted();
      if (internalSignal.aborted) return false;

      const [leftBytes, rightBytes] = await Promise.all([
        readChunkUntilFullOrEof(leftHandle, leftBuffer, offset),
        readChunkUntilFullOrEof(rightHandle, rightBuffer, offset),
      ]);
      if (leftBytes !== rightBytes) return true;
      if (leftBytes === 0) return false;
      if (!leftBuffer.subarray(0, leftBytes).equals(rightBuffer.subarray(0, rightBytes))) {
        return true;
      }
      offset += leftBytes;
    }
  } finally {
    await Promise.all([
      leftHandle?.close().catch(() => undefined),
      rightHandle?.close().catch(() => undefined),
    ]);
  }
}

async function readChunkUntilFullOrEof(
  handle: Awaited<ReturnType<typeof fs.open>>,
  buffer: Buffer,
  fileOffset: number,
): Promise<number> {
  let totalRead = 0;
  while (totalRead < buffer.byteLength) {
    const result = await handle.read(
      buffer,
      totalRead,
      buffer.byteLength - totalRead,
      fileOffset + totalRead,
    );
    if (result.bytesRead <= 0) break;
    totalRead += result.bytesRead;
  }
  return totalRead;
}

async function runInterruptiblePool<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  shouldStop: () => boolean,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  let hasError = false;
  let firstError: unknown = null;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (!hasError && !shouldStop() && !signal.aborted && nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      try {
        await worker(items[currentIndex]);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
  });

  await Promise.all(runners);
  if (signal.aborted) signal.throwIfAborted();
  if (hasError) throw firstError;
}

function shouldHashSnapshotFile(relativePath: string, size: number): boolean {
  return relativePath.toLowerCase().endsWith('.scene.json') || size <= SMALL_FILE_HASH_THRESHOLD_BYTES;
}

function toManagedRelativePath(projectRoot: string, filePath: string): string {
  const relative = path.relative(path.resolve(projectRoot), path.resolve(filePath));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('暖打开快照路径不在项目根目录内。');
  }
  return relative.replace(/\\/g, '/');
}

function normalizeWarmOpenBaseUrl(value: string): string {
  const url = new URL(value.trim());
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    throw new Error('数据中台地址无效。');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

function normalizeRequiredSha256(value: unknown, label: string): string {
  const normalized = normalizeOptionalSha256(value);
  if (!normalized) throw new Error(`${label}必须是 64 位十六进制 SHA-256。`);
  return normalized;
}

function normalizeOptionalSha256(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SHA256_HEX_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

function parseWarmOpenManifest(value: unknown): DataPlatformWarmOpenManifest | null {
  if (!isPlainObject(value) || value.version !== WARM_OPEN_MANIFEST_VERSION) return null;
  if (
    typeof value.projectRoot !== 'string'
    || !path.isAbsolute(value.projectRoot)
    || typeof value.baseUrl !== 'string'
    || typeof value.projectId !== 'string'
    || !value.projectId.trim()
    || (value.editorProjectId !== null && typeof value.editorProjectId !== 'string')
    || (value.versionId !== null && typeof value.versionId !== 'string')
    || (value.versionNumber !== null && (typeof value.versionNumber !== 'number' || !Number.isInteger(value.versionNumber) || value.versionNumber <= 0))
    || typeof value.packageUrl !== 'string'
    || !value.packageUrl
    || typeof value.entrySceneRelativePath !== 'string'
    || !isSafeManagedRelativePath(value.entrySceneRelativePath)
    || !value.entrySceneRelativePath.toLowerCase().endsWith('.scene.json')
    || (value.materializeWarning !== null && typeof value.materializeWarning !== 'string')
    || typeof value.materializedAt !== 'string'
    || !Number.isFinite(Date.parse(value.materializedAt))
  ) {
    return null;
  }

  if (!isPlainObject(value.remote)) return null;
  const packageSha256 = normalizeOptionalSha256(value.remote.packageSha256);
  const packageBytes = value.remote.packageBytes;
  const etag = value.remote.etag === null ? null : normalizeStrongEtag(value.remote.etag);
  const contentSha256Header = value.remote.contentSha256Header === null
    ? null
    : normalizeOptionalSha256(value.remote.contentSha256Header);
  if (
    !packageSha256
    || typeof packageBytes !== 'number'
    || !Number.isSafeInteger(packageBytes)
    || packageBytes < 0
    || (value.remote.etag !== null && etag === null)
    || (value.remote.contentSha256Header !== null && contentSha256Header === null)
  ) {
    return null;
  }

  if (!isPlainObject(value.assetIndex)) return null;
  const assetIndexSha = normalizeOptionalSha256(value.assetIndex.sha256);
  if (
    typeof value.assetIndex.size !== 'number'
    || !Number.isSafeInteger(value.assetIndex.size)
    || value.assetIndex.size < 0
    || typeof value.assetIndex.mtimeMs !== 'number'
    || !Number.isFinite(value.assetIndex.mtimeMs)
    || typeof value.assetIndex.mtimeNs !== 'string'
    || !/^\d+$/.test(value.assetIndex.mtimeNs)
    || !assetIndexSha
  ) {
    return null;
  }

  if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > MAX_COMPARED_PROJECT_FILES) {
    return null;
  }
  const seenPaths = new Set<string>();
  const files: WarmOpenFileSnapshotEntry[] = [];
  for (const item of value.files) {
    if (!isPlainObject(item)) return null;
    if (
      typeof item.relativePath !== 'string'
      || !isSafeManagedRelativePath(item.relativePath)
      || typeof item.size !== 'number'
      || !Number.isSafeInteger(item.size)
      || item.size < 0
      || typeof item.mtimeMs !== 'number'
      || !Number.isFinite(item.mtimeMs)
      || typeof item.mtimeNs !== 'string'
      || !/^\d+$/.test(item.mtimeNs)
    ) {
      return null;
    }
    if (seenPaths.has(item.relativePath)) return null;
    seenPaths.add(item.relativePath);
    let fileSha256: string | undefined;
    if (item.sha256 !== undefined) {
      if (typeof item.sha256 !== 'string' || !SHA256_LOWERCASE_PATTERN.test(item.sha256)) return null;
      fileSha256 = item.sha256;
    } else if (shouldHashSnapshotFile(item.relativePath, item.size)) {
      // 场景文件和小文件必须具备强哈希，否则视为快照无效并安全回退。
      return null;
    }
    files.push({
      relativePath: item.relativePath,
      size: item.size,
      mtimeMs: item.mtimeMs,
      mtimeNs: item.mtimeNs,
      ...(fileSha256 ? { sha256: fileSha256 } : {}),
    });
  }

  return {
    version: WARM_OPEN_MANIFEST_VERSION,
    projectRoot: path.resolve(value.projectRoot),
    baseUrl: value.baseUrl,
    projectId: value.projectId.trim(),
    editorProjectId: value.editorProjectId,
    versionId: value.versionId,
    versionNumber: value.versionNumber,
    packageUrl: value.packageUrl,
    remote: {
      packageSha256,
      packageBytes,
      etag,
      contentSha256Header,
    },
    entrySceneRelativePath: value.entrySceneRelativePath,
    materializeWarning: value.materializeWarning,
    assetIndex: {
      size: value.assetIndex.size,
      mtimeMs: value.assetIndex.mtimeMs,
      mtimeNs: value.assetIndex.mtimeNs,
      sha256: assetIndexSha,
    },
    files,
    materializedAt: value.materializedAt,
  };
}

function isSafeManagedRelativePath(value: string): boolean {
  if (!value || value.includes('\\') || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false;
  if (!value.startsWith('Scenes/') && !value.startsWith('Assets/')) return false;
  const segments = value.split('/');
  return !segments.some((segment) => !segment || segment === '.' || segment === '..');
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
