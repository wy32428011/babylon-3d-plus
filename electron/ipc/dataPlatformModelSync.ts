import { replaceAsciiControlCharacters } from '../shared/asciiControlCharacters.ts';
import { BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  DataPlatformModelSyncProgress,
  ProjectAssetIndex,
  ProjectModelAssetEntry,
} from '../types.js';
import { RemoteDownloadTracker } from '../shared/remoteDownloadProgress.js';
import { encodeAssetUrl } from './assetRegistry.js';
import {
  getProjectAssetIndexPath,
  getProjectModelsRoot,
} from './projectAssetStore.js';
import { scanModelPackage } from './modelPackageScanner.js';
import {
  assertPathInside,
  DataPlatformRollbackError,
  downloadRemoteFile,
  requestDataPlatformJson,
} from './dataPlatformTransfer.js';
import {
  isPlainObject,
  pathExists,
  renamePathWithWindowsRetry,
  runWithConcurrency,
  toErrorMessage,
} from './ipcSharedUtils.ts';
import {
  avoidWindowsReservedName,
  broadcastSyncProgressToWindows,
  COMBO_MODEL_QUERY_PATH,
  maxBytesForModelDownloadKind,
  MAX_SYNC_DOWNLOAD_BYTES,
  MODEL_QUERY_PATH,
  modelKindLabel,
  normalizeLocalModelMetadata,
  normalizeModelFileName,
  normalizeOptionalModelString as normalizeOptionalString,
  normalizeOptionalTypeScriptFileName,
  normalizeRequiredModelId as normalizeRequiredId,
  normalizeRequiredModelUrl as normalizeRequiredUrl,
  requireModelRecord as requireRecord,
  splitLegacyScriptField,
  validateDownloadedModelFile as validateModelFile,
} from './dataPlatformModelCommon.ts';

const MODEL_QUERY_PAGE_SIZE = 100;
const MAX_MODEL_QUERY_PAGES = 1_000;
const MAX_MODEL_RECORDS = 100_000;
const MAX_CONCURRENT_DOWNLOADS = 4;
const QUERY_TIMEOUT_MS = 20_000;
const FILE_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const MAX_THUMBNAIL_FILE_BYTES = 20 * 1024 * 1024;
const THUMBNAIL_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

const MIME_THUMBNAIL_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

type ModelSyncContext = {
  baseUrl: string;
  editorRoot: string;
};

type ActiveModelSync = {
  runId: string;
  controller: AbortController;
  promise: Promise<void>;
};

type NormalModelRecord = {
  kind: 'model';
  id: string;
  name: string;
  fileName: string | null;
  fileUrl: string;
  metaFileUrl: string | null;
  thumbnailUrl: string | null;
  scripts: Array<{ fileName: string | null; fileUrl: string }>;
};

type ComboModelRecord = {
  kind: 'combo';
  id: string;
  name: string;
  fileName: string | null;
  fileUrl: string;
  thumbnailUrl: string | null;
};

type SyncModelRecord = NormalModelRecord | ComboModelRecord;

type PreparedPackage = {
  record: SyncModelRecord;
  packagePath: string;
  mainFilePath: string;
  metadataPath: string;
  thumbnailPath: string | null;
  scriptPaths: string[];
};

type DownloadJob = {
  label: string;
  remoteUrl: string;
  destinationPath: string;
  kind: 'model' | 'metadata' | 'script' | 'thumbnail';
  preparedPackage: PreparedPackage;
};

let activeModelSync: ActiveModelSync | null = null;
let latestModelSyncProgress: DataPlatformModelSyncProgress | null = null;
let lastModelSyncContext: ModelSyncContext | null = null;
let modelSyncShuttingDown = false;

/** 启动全局模型同步；已有任务运行时直接复用，不创建并发覆盖任务。 */
export function startDataPlatformModelSync(baseUrl: string, editorRoot: string): boolean {
  if (modelSyncShuttingDown) return false;
  if (activeModelSync) return true;

  const context = { baseUrl, editorRoot };
  lastModelSyncContext = context;
  const runId = randomUUID();
  const controller = new AbortController();
  const promise = runDataPlatformModelSync(runId, context, controller.signal)
    .catch((error: unknown) => {
      if (controller.signal.aborted && modelSyncShuttingDown) return;
      const message = toErrorMessage(error);
      updateModelSyncProgress({
        runId,
        phase: 'failed',
        completed: latestModelSyncProgress?.runId === runId ? latestModelSyncProgress.completed : 0,
        total: latestModelSyncProgress?.runId === runId ? latestModelSyncProgress.total : 0,
        message: '数据中台模型同步失败，已保留原模型库。',
        error: message,
      });
    })
    .finally(() => {
      if (activeModelSync?.runId === runId) activeModelSync = null;
    });

  activeModelSync = { runId, controller, promise };
  return true;
}

/** 失败后按最近一次 Base URL 与编辑器目录重新发起同步。 */
export function retryDataPlatformModelSync(): boolean {
  if (activeModelSync || !lastModelSyncContext || modelSyncShuttingDown) return false;
  return startDataPlatformModelSync(lastModelSyncContext.baseUrl, lastModelSyncContext.editorRoot);
}

/** 返回最近进度快照，供晚于任务启动挂载的 renderer 补读。 */
export function getLatestDataPlatformModelSyncProgress(): DataPlatformModelSyncProgress | null {
  return latestModelSyncProgress ? { ...latestModelSyncProgress } : null;
}

/** 配置地址变化后清除失败任务的重试上下文，运行中的任务不受影响。 */
export function clearDataPlatformModelSyncRetryContext(): void {
  lastModelSyncContext = null;
}

/** 应用退出时取消并等待当前同步任务，避免 staging 残留或推广事务中断。 */
export async function disposeDataPlatformModelSync(): Promise<void> {
  modelSyncShuttingDown = true;
  const active = activeModelSync;
  if (!active) return;
  active.controller.abort();
  await active.promise.catch(() => undefined);
}

async function runDataPlatformModelSync(
  runId: string,
  context: ModelSyncContext,
  signal: AbortSignal,
): Promise<void> {
  updateModelSyncProgress({
    runId,
    phase: 'querying',
    completed: 0,
    total: 0,
    message: '正在查询数据中台普通模型…',
    error: null,
  });

  const normalModels = await queryAllNormalModels(context.baseUrl, signal);
  updateModelSyncProgress({
    runId,
    phase: 'querying',
    completed: 0,
    total: 0,
    message: `已查询 ${normalModels.length} 个普通模型，环境模型由独立同步任务处理，正在查询组合模型…`,
    error: null,
  });
  const comboModels = await queryAllComboModels(context.baseUrl, signal);
  const records: SyncModelRecord[] = [...normalModels, ...comboModels];

  assertUniqueModelRecords(records);

  const stagingRoot = path.join(
    context.editorRoot,
    '.babylon-editor',
    `data-platform-model-sync-${runId}`,
  );
  assertPathInside(context.editorRoot, stagingRoot, '模型同步暂存目录');
  await fs.rm(stagingRoot, { recursive: true, force: true });

  let preserveStaging = false;
  let downloadTracker: RemoteDownloadTracker | null = null;
  try {
    const prepared = await prepareDownloadPlan(stagingRoot, records);
    const jobs = createDownloadJobs(prepared);
    let completedDownloads = 0;
    let downloadedBytes = 0;
    const tracker = new RemoteDownloadTracker(jobs.map((job) => ({ id: job.destinationPath, fileName: job.label })), (download) => {
      updateModelSyncProgress({ runId, phase: 'downloading', completed: completedDownloads, total: jobs.length,
        message: `正在下载 ${completedDownloads}/${jobs.length} 个模型文件…`, error: null, download });
    });
    downloadTracker = tracker;

    updateModelSyncProgress({
      runId,
      phase: 'downloading',
      completed: 0,
      total: jobs.length,
      message: `正在下载 ${records.length} 个模型资源包…`,
      error: null,
      download: jobs.length > 0 ? tracker.snapshot() : undefined,
    });

    await runWithConcurrency(jobs, MAX_CONCURRENT_DOWNLOADS, async (job) => {
      tracker.start(job.destinationPath);
      const result = await downloadRemoteFile({
        baseUrl: context.baseUrl,
        remoteUrl: job.remoteUrl,
        destinationPath: job.destinationPath,
        maxBytes: maxBytesForDownloadKind(job.kind),
        signal,
        timeoutMs: FILE_DOWNLOAD_TIMEOUT_MS,
        context: `下载${job.label}`,
        onProgress: (progress) => tracker.update(job.destinationPath, progress),
        onBytes: (bytes) => {
          downloadedBytes += bytes;
          if (downloadedBytes > MAX_SYNC_DOWNLOAD_BYTES) {
            throw new Error('模型同步下载总量超过 8 GB 限制。');
          }
        },
      });

      if (job.kind === 'thumbnail') {
        job.preparedPackage.thumbnailPath = await finalizeThumbnailPath(
          job.destinationPath,
          result.contentType,
          job.remoteUrl,
        );
      }

      completedDownloads += 1;
      tracker.finish(job.destinationPath, result.bytes);
    });
    tracker.close();

    updateModelSyncProgress({
      runId,
      phase: 'validating',
      completed: completedDownloads,
      total: jobs.length,
      message: '正在校验模型扩展名、文件结构与资产包…',
      error: null,
    });

    const stagedAssets = await validatePreparedPackages(prepared, runId, signal);
    const finalAssets = stagedAssets.map((asset) => relocateAssetEntry(asset, stagingRoot, context.editorRoot));
    const finalIndex: ProjectAssetIndex = { version: 2, assets: finalAssets };
    const stagedIndexPath = path.join(stagingRoot, '.babylon-editor', 'asset-index.json');
    await fs.mkdir(path.dirname(stagedIndexPath), { recursive: true });
    await fs.writeFile(stagedIndexPath, `${JSON.stringify(finalIndex, null, 2)}\n`, 'utf-8');

    updateModelSyncProgress({
      runId,
      phase: 'promoting',
      completed: completedDownloads,
      total: jobs.length,
      message: '正在原子替换全局模型库与资产索引…',
      error: null,
    });

    await promoteModelLibrary({
      editorRoot: context.editorRoot,
      stagingRoot,
      stagedModelsRoot: path.join(stagingRoot, 'Assets', 'Models'),
      stagedIndexPath,
      runId,
    });

    updateModelSyncProgress({
      runId,
      phase: 'completed',
      completed: jobs.length,
      total: jobs.length,
      message: `模型同步完成：普通 ${normalModels.length}、组合 ${comboModels.length}；环境模型由独立任务同步。`,
      error: null,
    });
  } catch (error) {
    preserveStaging = error instanceof DataPlatformRollbackError;
    throw error;
  } finally {
    downloadTracker?.close();
    if (!preserveStaging) {
      await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function queryAllNormalModels(baseUrl: string, signal: AbortSignal): Promise<NormalModelRecord[]> {
  const rawRecords = await queryAllPages(baseUrl, MODEL_QUERY_PATH, '普通模型', 'modelName', signal);
  return rawRecords.map((value, index) => normalizeNormalModelRecord(value, index));
}

async function queryAllComboModels(baseUrl: string, signal: AbortSignal): Promise<ComboModelRecord[]> {
  const rawRecords = await queryAllPages(baseUrl, COMBO_MODEL_QUERY_PATH, '组合模型', 'comboModelName', signal);
  return rawRecords.map((value, index) => normalizeComboModelRecord(value, index));
}

async function queryAllPages(
  baseUrl: string,
  endpointPath: string,
  label: string,
  nameField: 'modelName' | 'comboModelName',
  signal: AbortSignal,
): Promise<unknown[]> {
  const records: unknown[] = [];

  for (let pageNum = 1; pageNum <= MAX_MODEL_QUERY_PAGES; pageNum += 1) {
    const payload = await requestDataPlatformJson({
      baseUrl,
      endpointPath,
      body: {
        pageNum,
        pageSize: MODEL_QUERY_PAGE_SIZE,
        [nameField]: '',
        excludeIds: [],
      },
      signal,
      timeoutMs: QUERY_TIMEOUT_MS,
      context: `查询数据中台${label}`,
    });
    const page = normalizePagedResponse(payload, label);
    records.push(...page.records);

    if (records.length > MAX_MODEL_RECORDS) {
      throw new Error(`数据中台${label}数量超过 ${MAX_MODEL_RECORDS} 项限制。`);
    }
    if (page.records.length === 0 || page.records.length < MODEL_QUERY_PAGE_SIZE || records.length >= page.total) {
      return records;
    }
  }

  throw new Error(`数据中台${label}分页超过 ${MAX_MODEL_QUERY_PAGES} 页限制。`);
}

function normalizePagedResponse(value: unknown, label: string): { records: unknown[]; total: number } {
  if (!isPlainObject(value)) throw new Error(`数据中台${label}响应结构不正确。`);
  if (value.success !== true) {
    const message = normalizeOptionalString(value.message) ?? `数据中台${label}查询失败。`;
    throw new Error(message);
  }
  if (!isPlainObject(value.data) || !Array.isArray(value.data.records)) {
    throw new Error(`数据中台${label}响应缺少 data.records。`);
  }
  return {
    records: value.data.records,
    total: normalizeNonNegativeInteger(value.data.total, value.data.records.length),
  };
}

function normalizeNormalModelRecord(value: unknown, index: number): NormalModelRecord {
  const record = requireRecord(value, '普通模型', index);
  const id = normalizeRequiredId(record.id, '普通模型', index);
  const scripts = normalizeModelScripts(record, index);
  return {
    kind: 'model',
    id,
    name: normalizeOptionalString(record.modelName) ?? `模型-${id}`,
    fileName: normalizeOptionalString(record.fileName),
    fileUrl: normalizeRequiredUrl(record.fileUrl, '普通模型', index),
    metaFileUrl: normalizeOptionalString(record.metaFileUrl),
    thumbnailUrl: normalizeOptionalString(record.thumbnailUrl),
    scripts,
  };
}

function normalizeComboModelRecord(value: unknown, index: number): ComboModelRecord {
  const record = requireRecord(value, '组合模型', index);
  const id = normalizeRequiredId(record.id, '组合模型', index);
  return {
    kind: 'combo',
    id,
    name: normalizeOptionalString(record.comboModelName) ?? `组合-${id}`,
    fileName: normalizeOptionalString(record.fileName),
    fileUrl: normalizeRequiredUrl(record.fileUrl, '组合模型', index),
    thumbnailUrl: normalizeOptionalString(record.thumbnailUrl),
  };
}

function normalizeModelScripts(record: Record<string, unknown>, index: number): Array<{ fileName: string | null; fileUrl: string }> {
  const scripts: Array<{ fileName: string | null; fileUrl: string }> = [];
  const seenUrls = new Set<string>();

  const append = (fileName: unknown, fileUrl: unknown) => {
    const url = normalizeOptionalString(fileUrl);
    if (!url || seenUrls.has(url)) return;
    seenUrls.add(url);
    scripts.push({ fileName: normalizeOptionalString(fileName), fileUrl: url });
  };

  if (Array.isArray(record.scriptFiles)) {
    for (const item of record.scriptFiles) {
      if (!isPlainObject(item)) throw new Error(`数据中台普通模型第 ${index + 1} 项 scriptFiles 无效。`);
      append(item.fileName, item.fileUrl);
    }
  }

  // 新接口的 scriptFiles 为权威列表；仅在列表没有有效项时读取旧单脚本兼容字段。
  if (scripts.length === 0) {
    const legacyNames = splitLegacyScriptField(record.scriptFileName);
    const legacyUrls = splitLegacyScriptField(record.scriptFileUrl);
    if (legacyUrls.length > 1) {
      legacyUrls.forEach((url, legacyIndex) => append(legacyNames[legacyIndex] ?? null, url));
    } else {
      append(legacyNames[0] ?? record.scriptFileName, legacyUrls[0] ?? record.scriptFileUrl);
    }
  }
  return scripts;
}

async function prepareDownloadPlan(
  stagingRoot: string,
  records: SyncModelRecord[],
): Promise<PreparedPackage[]> {
  const modelsRoot = path.join(stagingRoot, 'Assets', 'Models');
  const comboRoot = path.join(modelsRoot, 'ComboModels');
  await Promise.all([
    fs.mkdir(modelsRoot, { recursive: true }),
    fs.mkdir(comboRoot, { recursive: true }),
  ]);

  return records.map((record) => {
    const prefix = record.kind === 'model' ? 'Model' : 'Combo';
    const directoryName = `${prefix}-${record.id}-${sanitizePathSegment(record.name)}`;
    const parentRoot = record.kind === 'combo' ? comboRoot : modelsRoot;
    const packagePath = path.join(parentRoot, directoryName);
    assertPathInside(stagingRoot, packagePath, '模型包暂存路径');
    const mainFileName = normalizeModelFileName(record.fileName, record.fileUrl, record.id);
    return {
      record,
      packagePath,
      mainFilePath: path.join(packagePath, mainFileName),
      metadataPath: path.join(packagePath, 'meta.json'),
      thumbnailPath: null,
      scriptPaths: [],
    };
  });
}

function createDownloadJobs(packages: PreparedPackage[]): DownloadJob[] {
  const jobs: DownloadJob[] = [];

  for (const prepared of packages) {
    const label = `${modelKindLabel(prepared.record.kind)}“${prepared.record.name}”`;
    jobs.push({
      label: `${label}主文件`,
      remoteUrl: prepared.record.fileUrl,
      destinationPath: prepared.mainFilePath,
      kind: 'model',
      preparedPackage: prepared,
    });

    if (prepared.record.kind === 'model' && prepared.record.metaFileUrl) {
      jobs.push({
        label: `${label} meta.json`,
        remoteUrl: prepared.record.metaFileUrl,
        destinationPath: prepared.metadataPath,
        kind: 'metadata',
        preparedPackage: prepared,
      });
    }

    if (prepared.record.kind === 'model') {
      const usedNames = new Set<string>();
      prepared.record.scripts.forEach((script, index) => {
        const fileName = normalizeOptionalTypeScriptFileName(script.fileName, script.fileUrl, index, usedNames);
        if (!fileName) return;
        const destinationPath = path.join(prepared.packagePath, fileName);
        prepared.scriptPaths.push(destinationPath);
        jobs.push({
          label: `${label}脚本 ${fileName}`,
          remoteUrl: script.fileUrl,
          destinationPath,
          kind: 'script',
          preparedPackage: prepared,
        });
      });
    }

    if (prepared.record.thumbnailUrl) {
      const extension = thumbnailExtensionFromUrl(prepared.record.thumbnailUrl);
      jobs.push({
        label: `${label}缩略图`,
        remoteUrl: prepared.record.thumbnailUrl,
        destinationPath: path.join(prepared.packagePath, `thumbnail${extension ?? '.download'}`),
        kind: 'thumbnail',
        preparedPackage: prepared,
      });
    }
  }

  return jobs;
}

async function finalizeThumbnailPath(destinationPath: string, contentType: string, remoteUrl: string): Promise<string> {
  const currentExtension = path.extname(destinationPath).toLowerCase();
  if (THUMBNAIL_EXTENSIONS.has(currentExtension)) return destinationPath;

  const inferredExtension = MIME_THUMBNAIL_EXTENSIONS[contentType] ?? thumbnailExtensionFromUrl(remoteUrl);
  if (!inferredExtension || !THUMBNAIL_EXTENSIONS.has(inferredExtension)) {
    throw new Error('数据中台缩略图扩展名或 Content-Type 不受支持。');
  }

  const finalPath = path.join(path.dirname(destinationPath), `thumbnail${inferredExtension}`);
  await fs.rename(destinationPath, finalPath);
  return finalPath;
}

async function validatePreparedPackages(
  packages: PreparedPackage[],
  runId: string,
  signal: AbortSignal,
): Promise<ProjectModelAssetEntry[]> {
  const assets: ProjectModelAssetEntry[] = [];

  for (const prepared of packages) {
    if (signal.aborted) throw new Error('数据中台任务已取消。');
    await normalizeLocalMetadata(prepared);
    await validateModelFile(prepared.mainFilePath);
    const scanResult = await scanModelPackage(prepared.packagePath);
    if (!scanResult.asset) {
      throw new Error(`${modelKindLabel(prepared.record.kind)}“${prepared.record.name}”校验失败：${scanResult.skipped?.reason ?? '无法扫描模型包。'}`);
    }

    // 数据中台结构化脚本顺序优先；扫描结果只补充 meta 引用或约定命名但未显式返回的脚本。
    const scriptPaths = [...new Set([
      ...prepared.scriptPaths,
      ...(scanResult.asset.scriptPaths ?? []),
    ])];
    assets.push({
      ...scanResult.asset,
      scriptPaths,
      scriptAssets: scriptPaths.map((scriptPath) => ({
        path: scriptPath,
        sourceUrl: encodeAssetUrl(scriptPath),
        name: path.basename(scriptPath),
      })),
      displayName: prepared.record.name,
      assetRevision: `${runId}-${prepared.record.kind}-${prepared.record.id}`,
      kind: 'model',
      libraryKind: 'model',
    });
  }

  return assets;
}

async function normalizeLocalMetadata(prepared: PreparedPackage): Promise<void> {
  await normalizeLocalModelMetadata({
    metadataPath: prepared.metadataPath,
    thumbnailPath: prepared.thumbnailPath,
    kind: prepared.record.kind,
    name: prepared.record.name,
    deleteMissingThumbnail: false,
  });
}

function relocateAssetEntry(asset: ProjectModelAssetEntry, stagingRoot: string, editorRoot: string): ProjectModelAssetEntry {
  const relocate = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const relative = path.relative(stagingRoot, value);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`暂存资产路径无法迁移：${value}`);
    }
    return path.join(editorRoot, relative);
  };

  const finalPath = relocate(asset.path);
  if (!finalPath) throw new Error('暂存资产缺少主模型路径。');
  const finalScriptPaths = asset.scriptPaths?.map((item) => relocate(item)).filter((item): item is string => Boolean(item));

  const finalThumbnailPath = relocate(asset.thumbnailPath);
  return {
    ...asset,
    id: finalPath,
    path: finalPath,
    sourceUrl: encodeAssetUrl(finalPath),
    packagePath: relocate(asset.packagePath),
    metadataPath: relocate(asset.metadataPath),
    thumbnailPath: finalThumbnailPath,
    thumbnailUrl: finalThumbnailPath ? encodeAssetUrl(finalThumbnailPath) : undefined,
    scriptPaths: finalScriptPaths,
    scriptAssets: finalScriptPaths?.map((scriptPath) => ({
      path: scriptPath,
      sourceUrl: encodeAssetUrl(scriptPath),
      name: path.basename(scriptPath),
    })),
  };
}

async function promoteModelLibrary(options: {
  editorRoot: string;
  stagingRoot: string;
  stagedModelsRoot: string;
  stagedIndexPath: string;
  runId: string;
}): Promise<void> {
  const backupRoot = path.join(options.stagingRoot, 'rollback');
  const items = [
    {
      type: 'directory' as const,
      target: getProjectModelsRoot(options.editorRoot),
      staged: options.stagedModelsRoot,
      backup: path.join(backupRoot, 'Models'),
    },
    {
      type: 'file' as const,
      target: getProjectAssetIndexPath(options.editorRoot),
      staged: options.stagedIndexPath,
      backup: path.join(backupRoot, 'asset-index.json'),
    },
  ];
  const states = items.map((item) => ({ item, previousMoved: false, stagedMoved: false }));
  await fs.mkdir(backupRoot, { recursive: true });

  try {
    for (const state of states) {
      assertPathInside(options.editorRoot, state.item.target, '全局模型推广目标');
      await fs.mkdir(path.dirname(state.item.target), { recursive: true });
      if (await pathExists(state.item.target)) {
        await fs.mkdir(path.dirname(state.item.backup), { recursive: true });
        await renamePathWithWindowsRetry(state.item.target, state.item.backup);
        state.previousMoved = true;
      }
      await renamePathWithWindowsRetry(state.item.staged, state.item.target);
      state.stagedMoved = true;
    }
  } catch (error) {
    const rollbackErrors: string[] = [];
    for (const state of [...states].reverse()) {
      try {
        if (state.stagedMoved && await pathExists(state.item.target)) {
          await fs.rm(state.item.target, { recursive: state.item.type === 'directory', force: true });
        }
        if (state.previousMoved && await pathExists(state.item.backup)) {
          await renamePathWithWindowsRetry(state.item.backup, state.item.target);
        }
      } catch (rollbackError) {
        rollbackErrors.push(toErrorMessage(rollbackError));
      }
    }

    const message = toErrorMessage(error);
    if (rollbackErrors.length > 0) {
      throw new DataPlatformRollbackError(
        `${message}；模型库回滚不完整：${rollbackErrors.join('；')}；已保留恢复目录：${backupRoot}`,
      );
    }
    throw error;
  }
}

function updateModelSyncProgress(progress: DataPlatformModelSyncProgress): void {
  latestModelSyncProgress = { ...progress };
  broadcastSyncProgressToWindows(
    () => BrowserWindow.getAllWindows(),
    'data-platform:modelSyncProgress',
    progress,
  );
}

function thumbnailExtensionFromUrl(value: string): string | null {
  try {
    const extension = path.extname(new URL(value, 'http://placeholder.invalid/').pathname).toLowerCase();
    return THUMBNAIL_EXTENSIONS.has(extension) ? extension : null;
  } catch {
    return null;
  }
}

function sanitizePathSegment(value: string): string {
  const normalized = replaceAsciiControlCharacters(value, '_').replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 80);
  return avoidWindowsReservedName(normalized || '未命名');
}

function maxBytesForDownloadKind(kind: DownloadJob['kind']): number {
  return maxBytesForModelDownloadKind(kind, MAX_THUMBNAIL_FILE_BYTES);
}

function assertUniqueModelRecords(records: SyncModelRecord[]): void {
  const keys = new Set<string>();
  for (const record of records) {
    const key = `${record.kind}:${record.id}`;
    if (keys.has(key)) throw new Error(`数据中台${modelKindLabel(record.kind)}存在重复 ID：${record.id}`);
    keys.add(key);
  }
}

function normalizeNonNegativeInteger(value: unknown, fallback: number): number {
  const normalized = toFiniteNumber(value);
  return normalized === null || normalized < 0 ? fallback : Math.trunc(normalized);
}

function toFiniteNumber(value: unknown): number | null {
  const normalized = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value)
      : Number.NaN;
  return Number.isFinite(normalized) ? normalized : null;
}
