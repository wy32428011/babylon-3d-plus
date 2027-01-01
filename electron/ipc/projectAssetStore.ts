import { modelDeviceTypeField } from '../shared/modelDeviceType.ts';
import { modelMetaExtensionsField } from '../shared/modelMetaExtensions.ts';
import { modelRuntimeCapabilitiesField } from '../shared/modelRuntimeCapabilities.ts';
import { app, dialog } from 'electron';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  AssetEntry,
  ImportModelFolderSkippedEntry,
  ModelAssetLibraryKind,
  ProjectAssetIndex,
  ProjectModelAssetEntry,
  ProjectSkyboxAssetEntry,
  ProjectListAssetsResult,
  RecentProjectEntry,
  RecentSceneEntry,
  RecentWorkspacesResult,
} from '../types.js';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  DEFAULT_ENVIRONMENT_MODEL_LENGTH_UNIT_INFO,
  DEFAULT_MODEL_LENGTH_UNIT_INFO,
  normalizeModelLengthUnit,
} from '../modelUnits.js';
import {
  authorizeAssetFile,
  authorizeAssetRoot,
  encodeAssetUrl,
  normalizeFilePath,
} from './assetRegistry.js';
import { scanModelPackage, validateEnvironmentGlbFile, inspectSourceModelDensity } from './modelPackageScanner.js';
import {
  inspectModelFileImportDensityGovernance,
  type ModelImportDensityGovernanceOptions,
  type ModelImportDensityGovernanceReport,
} from './modelImportDensityGovernance.js';
import { isSourceModelDensity } from '../shared/modelDensityTypes.js';
import {
  listIndexedDataPlatformSkyboxes,
  mergeSkyboxAssets,
  type DataPlatformSkyboxAssetDiagnostic,
} from './dataPlatformSkyboxIndex.js';
import { listBuiltinSkyboxAssets } from './builtinSkyboxAssets.js';
import { importSkyboxFileIntoRoot, listSkyboxAssetsInRoot } from './skyboxAssetStore.js';
import { listIndexedDataPlatformEnvironments } from './dataPlatformEnvironmentIndex.js';
import { getCurrentDataPlatformBinding } from './dataPlatformBindingStore.js';
import { getSceneModelLibraryAssets, resetSceneModelLibrary } from './dataPlatformModelIncrementalSync.js';
import { createDataPlatformSourceKey, isDataPlatformEnvironmentSyncPending } from './dataPlatformEnvironmentSync.js';

const PROJECT_METADATA_DIRECTORY = '.babylon-editor';
const PROJECT_ASSET_INDEX_FILE = 'asset-index.json';
const PROJECT_ASSETS_DIRECTORY = 'Assets';
const PROJECT_MODELS_DIRECTORY = 'Models';
const PROJECT_ENVIRONMENTS_DIRECTORY = 'Environments';
const PROJECT_SKYBOXES_DIRECTORY = 'Skyboxes';
const PROJECT_IMAGES_DIRECTORY = 'Images';
const RECENT_PROJECT_FILE = 'recent-project.json';
const RECENT_WORKSPACES_FILE = 'recent-workspaces.json';
const MAX_RECENT_WORKSPACE_ITEMS = 12;
const PROJECT_ASSET_INDEX_ERROR = '项目资产索引格式不正确。';

let currentProjectRoot: string | null = null;
let projectSessionGeneration = 0;

/** 后台任务绑定工程会话，关闭后重开同一路径也不允许旧任务提交。 */
export function getProjectSessionGeneration(): number { return projectSessionGeneration; }

let sharedProjectAssetRoot: string | null = null;
let sharedProjectSkyboxRoot: string | null = null;
let sharedProjectEnvironmentRoot: string | null = null;
let hasLoadedRecentProjectRoot = false;

type PersistedRecentProjectEntry = {
  projectRoot: string;
  lastOpenedAt: string;
  lastScenePath?: string;
};

type PersistedRecentSceneEntry = {
  filePath: string;
  lastOpenedAt: string;
  projectRoot?: string;
};

type RecentWorkspaceIndex = {
  version: 1;
  projects: PersistedRecentProjectEntry[];
  scenes: PersistedRecentSceneEntry[];
};

type ImportModelPackagesIntoProjectResult = {
  importedAssets: ProjectModelAssetEntry[];
  projectAssets: ProjectModelAssetEntry[];
  skipped: ImportModelFolderSkippedEntry[];
  densityGovernance?: Record<string, ModelImportDensityGovernanceReport>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function getRecentProjectFilePath(): string {
  return path.join(app.getPath('userData'), RECENT_PROJECT_FILE);
}

function getRecentWorkspacesFilePath(): string {
  return path.join(app.getPath('userData'), RECENT_WORKSPACES_FILE);
}

function createEmptyRecentWorkspaceIndex(): RecentWorkspaceIndex {
  return {
    version: 1,
    projects: [],
    scenes: [],
  };
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    return new Date().toISOString();
  }

  return value;
}

function normalizeRecentProjectEntry(value: unknown): PersistedRecentProjectEntry | null {
  if (!isPlainObject(value) || typeof value.projectRoot !== 'string' || !value.projectRoot.trim()) {
    return null;
  }

  const projectRoot = normalizeFilePath(value.projectRoot);
  const lastScenePath = typeof value.lastScenePath === 'string' && value.lastScenePath.trim()
    ? normalizeFilePath(value.lastScenePath)
    : undefined;

  return {
    projectRoot,
    lastOpenedAt: normalizeTimestamp(value.lastOpenedAt),
    lastScenePath,
  };
}

function normalizeRecentSceneEntry(value: unknown): PersistedRecentSceneEntry | null {
  if (!isPlainObject(value) || typeof value.filePath !== 'string' || !value.filePath.trim()) {
    return null;
  }

  const filePath = normalizeFilePath(value.filePath);
  const projectRoot = typeof value.projectRoot === 'string' && value.projectRoot.trim()
    ? normalizeFilePath(value.projectRoot)
    : undefined;

  return {
    filePath,
    lastOpenedAt: normalizeTimestamp(value.lastOpenedAt),
    projectRoot,
  };
}

function normalizeRecentWorkspaceIndex(value: unknown): RecentWorkspaceIndex {
  if (!isPlainObject(value) || value.version !== 1) {
    return createEmptyRecentWorkspaceIndex();
  }

  return {
    version: 1,
    projects: Array.isArray(value.projects)
      ? value.projects.map(normalizeRecentProjectEntry).filter((entry): entry is PersistedRecentProjectEntry => entry !== null)
      : [],
    scenes: Array.isArray(value.scenes)
      ? value.scenes.map(normalizeRecentSceneEntry).filter((entry): entry is PersistedRecentSceneEntry => entry !== null)
      : [],
  };
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectoryPath(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}

async function isFilePath(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

async function readLegacyRecentProjectIndex(): Promise<RecentWorkspaceIndex> {
  try {
    const content = await readUtf8File(getRecentProjectFilePath(), '最近项目文件');
    const parsed = JSON.parse(content) as unknown;
    if (!isPlainObject(parsed) || typeof parsed.projectRoot !== 'string' || !parsed.projectRoot.trim()) {
      return createEmptyRecentWorkspaceIndex();
    }

    return {
      version: 1,
      projects: [{
        projectRoot: normalizeFilePath(parsed.projectRoot),
        lastOpenedAt: new Date().toISOString(),
      }],
      scenes: [],
    };
  } catch {
    return createEmptyRecentWorkspaceIndex();
  }
}

async function readRecentWorkspaceIndex(): Promise<RecentWorkspaceIndex> {
  try {
    const content = await readUtf8File(getRecentWorkspacesFilePath(), '最近工作区文件');
    return normalizeRecentWorkspaceIndex(JSON.parse(content) as unknown);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return readLegacyRecentProjectIndex();
    }

    if (error instanceof SyntaxError) {
      return createEmptyRecentWorkspaceIndex();
    }

    throw error;
  }
}

const RECENT_WRITE_RETRY_DELAYS_MS = [20, 40, 60, 80, 120] as const;
const TRANSIENT_WRITE_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EEXIST']);
let recentWorkspaceWriteQueue: Promise<void> = Promise.resolve();

export async function writeJsonFileAtomically(filePath: string, content: string): Promise<void> {
  const normalizedPath = normalizeFilePath(filePath);
  const directory = path.dirname(normalizedPath);
  await fs.mkdir(directory, { recursive: true });

  for (let attempt = 0; attempt <= RECENT_WRITE_RETRY_DELAYS_MS.length; attempt += 1) {
    const temporaryPath = path.join(directory, `.${path.basename(normalizedPath)}.tmp-${randomUUID()}`);
    try {
      await fs.writeFile(temporaryPath, content, { encoding: 'utf8', flag: 'wx' });
      await fs.rename(temporaryPath, normalizedPath);
      return;
    } catch (error) {
      await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
      const code = isNodeError(error) ? error.code : undefined;
      if (code && TRANSIENT_WRITE_CODES.has(code) && attempt < RECENT_WRITE_RETRY_DELAYS_MS.length) {
        await delay(RECENT_WRITE_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }
  }
}

/** 原子写入最近工作区索引，防止双开编辑器同时保存时写坏或竞争锁失败。 */
export async function writeRecentWorkspaceIndexFile(filePath: string, index: RecentWorkspaceIndex): Promise<void> {
  const task = recentWorkspaceWriteQueue.catch(() => undefined).then(() =>
    writeJsonFileAtomically(filePath, `${JSON.stringify(index, null, 2)}\n`),
  );
  recentWorkspaceWriteQueue = task.catch(() => undefined);
  await task;
}

async function writeRecentWorkspaceIndex(index: RecentWorkspaceIndex): Promise<void> {
  await writeRecentWorkspaceIndexFile(getRecentWorkspacesFilePath(), index);
}

function sortRecentEntries<T extends { lastOpenedAt: string }>(entries: T[]): T[] {
  return [...entries]
    .sort((left, right) => Date.parse(right.lastOpenedAt) - Date.parse(left.lastOpenedAt))
    .slice(0, MAX_RECENT_WORKSPACE_ITEMS);
}

function upsertRecentProject(
  index: RecentWorkspaceIndex,
  projectRoot: string,
  lastScenePath?: string,
): RecentWorkspaceIndex {
  const normalizedProjectRoot = normalizeFilePath(projectRoot);
  const existing = index.projects.find((entry) => entry.projectRoot === normalizedProjectRoot);
  const nextEntry: PersistedRecentProjectEntry = {
    projectRoot: normalizedProjectRoot,
    lastOpenedAt: new Date().toISOString(),
    lastScenePath: lastScenePath ? normalizeFilePath(lastScenePath) : existing?.lastScenePath,
  };

  return {
    version: 1,
    projects: sortRecentEntries([
      nextEntry,
      ...index.projects.filter((entry) => entry.projectRoot !== normalizedProjectRoot),
    ]),
    scenes: index.scenes,
  };
}

function upsertRecentScene(
  index: RecentWorkspaceIndex,
  filePath: string,
  projectRoot?: string | null,
): RecentWorkspaceIndex {
  const normalizedFilePath = normalizeFilePath(filePath);
  const existing = index.scenes.find((entry) => entry.filePath === normalizedFilePath);
  const normalizedProjectRoot = projectRoot ? normalizeFilePath(projectRoot) : existing?.projectRoot;
  const nextEntry: PersistedRecentSceneEntry = {
    filePath: normalizedFilePath,
    lastOpenedAt: new Date().toISOString(),
    projectRoot: normalizedProjectRoot,
  };

  return {
    version: 1,
    projects: normalizedProjectRoot
      ? upsertRecentProject(index, normalizedProjectRoot, normalizedFilePath).projects
      : index.projects,
    scenes: sortRecentEntries([
      nextEntry,
      ...index.scenes.filter((entry) => entry.filePath !== normalizedFilePath),
    ]),
  };
}

async function toRecentProjectEntry(entry: PersistedRecentProjectEntry): Promise<RecentProjectEntry> {
  const exists = await pathExists(entry.projectRoot);
  let assetCount = 0;

  if (exists) {
    try {
      assetCount = (await readProjectAssetIndex(entry.projectRoot)).assets.length;
    } catch {
      assetCount = 0;
    }
  }

  return {
    projectRoot: entry.projectRoot,
    displayName: path.basename(entry.projectRoot) || entry.projectRoot,
    lastOpenedAt: entry.lastOpenedAt,
    exists,
    assetCount,
    lastScenePath: entry.lastScenePath,
  };
}

async function toRecentSceneEntry(entry: PersistedRecentSceneEntry): Promise<RecentSceneEntry> {
  return {
    filePath: entry.filePath,
    displayName: path.basename(entry.filePath) || entry.filePath,
    lastOpenedAt: entry.lastOpenedAt,
    exists: await pathExists(entry.filePath),
    projectRoot: entry.projectRoot,
  };
}

async function loadRecentProjectRoot(): Promise<string | null> {
  if (currentProjectRoot) return currentProjectRoot;
  if (hasLoadedRecentProjectRoot) return null;

  hasLoadedRecentProjectRoot = true;
  const generation = projectSessionGeneration;

  const recentWorkspaces = await readRecentWorkspaceIndex();
  for (const project of sortRecentEntries(recentWorkspaces.projects)) {
    if (!(await pathExists(project.projectRoot))) continue;

    if (generation !== projectSessionGeneration) return currentProjectRoot;
    setCurrentProjectRoot(project.projectRoot);
    await ensureProjectDirectories(project.projectRoot);
    authorizeProjectAssetRoots(project.projectRoot);
    return project.projectRoot;
  }

  return null;
}

async function persistCurrentProjectRoot(projectRoot: string): Promise<void> {
  await writeJsonFileAtomically(getRecentProjectFilePath(), JSON.stringify({ projectRoot }, null, 2));
}

function assertString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(PROJECT_ASSET_INDEX_ERROR);
  }

  return value;
}

/** 校验项目资产库分类，避免 v2 索引写入未知目录类型。 */
function isModelAssetLibraryKind(value: unknown): value is ModelAssetLibraryKind {
  return value === 'model' || value === 'environment';
}

/** 读取索引分类：v1 缺省归普通模型，v2 必须显式合法。 */
function normalizeIndexedLibraryKind(asset: Record<string, unknown>, version: 1 | 2): ModelAssetLibraryKind {
  if (version === 1 && asset.libraryKind === undefined) {
    return 'model';
  }

  if (!isModelAssetLibraryKind(asset.libraryKind)) {
    throw new Error(PROJECT_ASSET_INDEX_ERROR);
  }

  return asset.libraryKind;
}

function normalizeOptionalPath(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return normalizeFilePath(assertString(value));
}

function normalizeOptionalTrimmedString(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const trimmedValue = assertString(value).trim();
  return trimmedValue || undefined;
}

function normalizeOptionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(PROJECT_ASSET_INDEX_ERROR);
  }

  return value.map((item) => normalizeFilePath(item));
}

function normalizeOptionalScriptAssets(value: unknown): NonNullable<AssetEntry['scriptAssets']> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(PROJECT_ASSET_INDEX_ERROR);

  return value.map((item) => {
    if (!isPlainObject(item) || typeof item.path !== 'string') {
      throw new Error(PROJECT_ASSET_INDEX_ERROR);
    }

    const scriptPath = normalizeFilePath(item.path);
    return {
      path: scriptPath,
      sourceUrl: encodeAssetUrl(scriptPath),
      name: typeof item.name === 'string' && item.name.trim() ? item.name : path.basename(scriptPath),
    };
  });
}

function normalizeOptionalMetadataArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function createScriptAssetsFromPaths(scriptPaths: string[] | undefined): NonNullable<AssetEntry['scriptAssets']> | undefined {
  if (!scriptPaths?.length) return undefined;

  return scriptPaths.map((scriptPath) => ({
    path: scriptPath,
    sourceUrl: encodeAssetUrl(scriptPath),
    name: path.basename(scriptPath),
  }));
}

/** 归一化项目索引中的模型资产，并补齐 sourceUrl、缩略图与脚本授权路径。 */
function normalizeIndexedAsset(value: unknown, version: 1 | 2): ProjectModelAssetEntry | null {
  const asset = isPlainObject(value) ? value : null;
  if (!asset) throw new Error(PROJECT_ASSET_INDEX_ERROR);

  if (asset.kind !== 'model') return null;

  const libraryKind = normalizeIndexedLibraryKind(asset, version);
  const modelPath = normalizeFilePath(assertString(asset.path));
  const name = assertString(asset.name);
  const assetRevision = normalizeOptionalTrimmedString(asset.assetRevision);
  const packagePath = normalizeOptionalPath(asset.packagePath);
  const metadataPath = normalizeOptionalPath(asset.metadataPath);
  const thumbnailPath = normalizeOptionalPath(asset.thumbnailPath);
  const defaultAssetCode = normalizeOptionalTrimmedString(asset.defaultAssetCode);
  const scriptPaths = normalizeOptionalStringArray(asset.scriptPaths);
  const scriptAssets = normalizeOptionalScriptAssets(asset.scriptAssets) ?? createScriptAssetsFromPaths(scriptPaths);
  const unitInfo = normalizeModelLengthUnit(asset.lengthUnit) ?? DEFAULT_MODEL_LENGTH_UNIT_INFO;
  const source = asset.source === 'data-platform' ? 'data-platform' : asset.source === 'project' ? 'project' : undefined;
  const availability = asset.availability === 'active' || asset.availability === 'stale'
    || asset.availability === 'unavailable' || asset.availability === 'deleted'
      ? asset.availability
      : undefined;
  const dataPlatformResourceId = normalizeOptionalTrimmedString(asset.dataPlatformResourceId);
  const dataPlatformResourceType = asset.dataPlatformResourceType === 'ENV_MODEL' ? 'ENV_MODEL' : undefined;
  const dataPlatformSourceKey = normalizeOptionalTrimmedString(asset.dataPlatformSourceKey);
  const dataPlatformRevision = normalizeOptionalTrimmedString(asset.dataPlatformRevision);
  const dataPlatformFileRevision = normalizeOptionalTrimmedString(asset.dataPlatformFileRevision);
  const fileSha256 = normalizeOptionalTrimmedString(asset.fileSha256);
  const fileSizeBytes = typeof asset.fileSizeBytes === 'number'
    && Number.isFinite(asset.fileSizeBytes)
    && asset.fileSizeBytes > 0
      ? Math.floor(asset.fileSizeBytes)
      : undefined;

  return {
    id: modelPath,
    name,
    path: modelPath,
    sourceUrl: encodeAssetUrl(modelPath),
    assetRevision,
    ...modelDeviceTypeField(asset.deviceType),
    kind: 'model',
    libraryKind,
    packagePath,
    metadataPath,
    thumbnailPath,
    thumbnailUrl: thumbnailPath ? encodeAssetUrl(thumbnailPath) : undefined,
    thumbnailRevision: normalizeOptionalTrimmedString(asset.thumbnailRevision),
    scriptPaths,
    scriptAssets,
    parameterScriptMetadata: normalizeOptionalMetadataArray(asset.parameterScriptMetadata),
    ...modelRuntimeCapabilitiesField(asset.runtimeCapabilities),
    animationScriptMetadata: normalizeOptionalMetadataArray(asset.animationScriptMetadata),
    defaultAssetCode,
    displayName: typeof asset.displayName === 'string' ? asset.displayName : undefined,
    lengthUnit: unitInfo.lengthUnit,
    unitScaleToMeters: unitInfo.unitScaleToMeters,
    fileSizeBytes,
    sourceModelDensity: isSourceModelDensity(asset.sourceModelDensity)
      && asset.sourceModelDensity.unitScaleToMeters === unitInfo.unitScaleToMeters ? asset.sourceModelDensity : undefined,
    parameterConfig: isPlainObject(asset.parameterConfig) ? asset.parameterConfig : undefined,
    dataDrivenConfig: isPlainObject(asset.dataDrivenConfig) ? asset.dataDrivenConfig : undefined,
    builtInSlotBindingConfig: isPlainObject(asset.builtInSlotBindingConfig) ? asset.builtInSlotBindingConfig : undefined,
    layerChangePlatformBindingConfig: isPlainObject(asset.layerChangePlatformBindingConfig) ? asset.layerChangePlatformBindingConfig : undefined,
    cargoContact: Array.isArray(asset.cargoContact) ? asset.cargoContact : undefined,
    ...modelMetaExtensionsField(asset.metaExtensions),
    ...(typeof asset.metadataSchemaVersion === 'number'
      && Number.isSafeInteger(asset.metadataSchemaVersion)
      && asset.metadataSchemaVersion > 0
      ? { metadataSchemaVersion: asset.metadataSchemaVersion }
      : {}),
    source,
    availability,
    dataPlatformResourceId,
    dataPlatformResourceType,
    dataPlatformSourceKey,
    dataPlatformRevision,
    dataPlatformFileRevision,
    fileSha256,
  };
}

/** 读取兼容 v1/v2 索引；纯读取只返回内存结构，不主动改写磁盘文件。 */
function normalizeProjectAssetIndex(value: unknown): ProjectAssetIndex {
  if (!isPlainObject(value) || (value.version !== 1 && value.version !== 2) || !Array.isArray(value.assets)) {
    throw new Error(PROJECT_ASSET_INDEX_ERROR);
  }

  const version = value.version;

  return {
    version: 2,
    assets: value.assets
      .map((asset) => normalizeIndexedAsset(asset, version))
      .filter((asset): asset is ProjectModelAssetEntry => asset !== null),
  };
}

/** 仅清理会话挂载；最近记录和磁盘工程保留，但本会话不再自动恢复旧项目。 */
export function clearProjectAssetStoreSession(): void {
  projectSessionGeneration += 1;
  hasLoadedRecentProjectRoot = true;
  currentProjectRoot = null;
  setSharedProjectAssetRoot(null);
  setSharedProjectSkyboxRoot(null);
  setSharedProjectEnvironmentRoot(null);
}

export function getCurrentProjectRoot(): string | null {
  return currentProjectRoot;
}

export function setCurrentProjectRoot(projectRoot: string): void {
  projectSessionGeneration += 1;
  hasLoadedRecentProjectRoot = true;
  currentProjectRoot = normalizeFilePath(projectRoot);
}

/** 为当前业务工程挂载数据中台共享资源缓存；null 表示普通本地项目。 */
export function setSharedProjectAssetRoot(projectRoot: string | null, sourceKey?: string): void {
  sharedProjectAssetRoot = projectRoot ? normalizeFilePath(projectRoot) : null;
  resetSceneModelLibrary(sharedProjectAssetRoot, sourceKey);
  if (sharedProjectAssetRoot) authorizeSharedProjectAssetRoots(sharedProjectAssetRoot);
}

export function getSharedProjectAssetRoot(): string | null {
  return sharedProjectAssetRoot;
}

/** 为当前业务工程挂载独立的数据中台共享天空盒缓存；null 表示使用项目本地天空盒。 */
export function setSharedProjectSkyboxRoot(projectRoot: string | null): void {
  sharedProjectSkyboxRoot = projectRoot ? normalizeFilePath(projectRoot) : null;
}

export function getSharedProjectSkyboxRoot(): string | null {
  return sharedProjectSkyboxRoot;
}

/** 为当前工程挂载独立的数据中台环境模型 Sidecar 缓存。 */
export function setSharedProjectEnvironmentRoot(projectRoot: string | null): void {
  sharedProjectEnvironmentRoot = projectRoot ? normalizeFilePath(projectRoot) : null;
  if (sharedProjectEnvironmentRoot) authorizeAssetRoot(path.join(sharedProjectEnvironmentRoot, '.babylon-editor', 'data-platform-cache', 'environments'));
}

export function getSharedProjectEnvironmentRoot(): string | null {
  return sharedProjectEnvironmentRoot;
}

export type ProjectAssetStoreStateSnapshot = {
  currentProjectRoot: string | null;
  sharedProjectAssetRoot: string | null;
  sharedProjectSkyboxRoot: string | null;
  sharedProjectEnvironmentRoot: string | null;
};

export function getProjectAssetStoreStateSnapshot(): ProjectAssetStoreStateSnapshot {
  return { currentProjectRoot, sharedProjectAssetRoot, sharedProjectSkyboxRoot, sharedProjectEnvironmentRoot };
}

export async function restoreProjectAssetStoreState(snapshot: ProjectAssetStoreStateSnapshot): Promise<void> {
  currentProjectRoot = snapshot.currentProjectRoot;
  setSharedProjectAssetRoot(snapshot.sharedProjectAssetRoot);
  setSharedProjectSkyboxRoot(snapshot.sharedProjectSkyboxRoot);
  setSharedProjectEnvironmentRoot(snapshot.sharedProjectEnvironmentRoot);
  if (snapshot.currentProjectRoot) await persistCurrentProjectRoot(snapshot.currentProjectRoot);
  else await fs.rm(getRecentProjectFilePath(), { force: true });
}

/** 生成项目内模型包导入版本，用于同一路径被覆盖后通知 renderer 和运行时重载资源。 */
function createProjectAssetRevision(): string {
  return `${Date.now().toString(36)}-${randomUUID()}`;
}

export async function getRecentWorkspaces(): Promise<RecentWorkspacesResult> {
  const index = await readRecentWorkspaceIndex();

  return {
    projects: await Promise.all(sortRecentEntries(index.projects).map(toRecentProjectEntry)),
    scenes: await Promise.all(sortRecentEntries(index.scenes).map(toRecentSceneEntry)),
  };
}

export type RecentWorkspaceStateSnapshot = RecentWorkspaceIndex;

export async function getRecentWorkspaceStateSnapshot(): Promise<RecentWorkspaceStateSnapshot> {
  return normalizeRecentWorkspaceIndex(await readRecentWorkspaceIndex());
}

export async function restoreRecentWorkspaceStateSnapshot(snapshot: RecentWorkspaceStateSnapshot): Promise<void> {
  await writeRecentWorkspaceIndex(normalizeRecentWorkspaceIndex(snapshot));
}

export async function rememberRecentProjectRoot(projectRoot: string, lastScenePath?: string): Promise<void> {
  const index = await readRecentWorkspaceIndex();
  await writeRecentWorkspaceIndex(upsertRecentProject(index, projectRoot, lastScenePath));
}

export async function rememberRecentSceneFile(filePath: string, projectRoot = currentProjectRoot): Promise<void> {
  const index = await readRecentWorkspaceIndex();
  await writeRecentWorkspaceIndex(upsertRecentScene(index, filePath, projectRoot));
}

export async function assertRecentSceneFile(filePath: string): Promise<string> {
  const normalizedFilePath = normalizeFilePath(filePath);
  const index = await readRecentWorkspaceIndex();
  const isKnownRecentScene = index.scenes.some((entry) => entry.filePath === normalizedFilePath);

  if (!isKnownRecentScene) {
    throw new Error('只能打开最近记录中的场景文件。');
  }

  if (!(await isFilePath(normalizedFilePath))) {
    throw new Error('最近场景文件不存在或不是文件。');
  }

  return normalizedFilePath;
}

export async function removeRecentWorkspaceItem(kind: 'project' | 'scene', itemPath: string): Promise<void> {
  const normalizedPath = normalizeFilePath(itemPath);
  const index = await readRecentWorkspaceIndex();

  await writeRecentWorkspaceIndex({
    version: 1,
    projects: kind === 'project'
      ? index.projects.filter((entry) => entry.projectRoot !== normalizedPath)
      : index.projects,
    scenes: kind === 'scene'
      ? index.scenes.filter((entry) => entry.filePath !== normalizedPath)
      : index.scenes,
  });
}

export async function commitRecentProjectActivation(projectRoot: string, assertCanActivate?: () => void): Promise<void> {
  assertCanActivate?.();
  const normalizedProjectRoot = normalizeFilePath(projectRoot);
  await ensureProjectDirectories(normalizedProjectRoot);
  assertCanActivate?.();
  authorizeProjectAssetRoots(normalizedProjectRoot);
  await persistCurrentProjectRoot(normalizedProjectRoot);
  assertCanActivate?.();
  setCurrentProjectRoot(normalizedProjectRoot);
}

export async function activateProjectRoot(
  projectRoot: string,
  lastScenePath?: string,
): Promise<ProjectListAssetsResult> {
  const normalizedProjectRoot = normalizeFilePath(projectRoot);
  if (!(await isDirectoryPath(normalizedProjectRoot))) {
    throw new Error('项目路径不存在或不是目录。');
  }

  await ensureProjectDirectories(normalizedProjectRoot);
  authorizeProjectAssetRoots(normalizedProjectRoot);
  await persistCurrentProjectRoot(normalizedProjectRoot);
  await rememberRecentProjectRoot(normalizedProjectRoot, lastScenePath);
  setCurrentProjectRoot(normalizedProjectRoot);
  return listProjectAssets();
}

export async function validateRecentProjectRoot(projectRoot: string): Promise<string> {
  const normalizedProjectRoot = normalizeFilePath(projectRoot);
  const index = await readRecentWorkspaceIndex();
  if (!index.projects.some((entry) => entry.projectRoot === normalizedProjectRoot)) {
    throw new Error('只能打开最近记录中的项目目录。');
  }
  if (!(await isDirectoryPath(normalizedProjectRoot))) {
    throw new Error('项目路径不存在或不是目录。');
  }
  return normalizedProjectRoot;
}

export async function openRecentProject(projectRoot: string): Promise<ProjectListAssetsResult> {
  const normalizedProjectRoot = await validateRecentProjectRoot(projectRoot);
  const snapshot = getProjectAssetStoreStateSnapshot();
  const recentSnapshot = await getRecentWorkspaceStateSnapshot();
  setSharedProjectAssetRoot(null);
  setSharedProjectSkyboxRoot(null);
  setSharedProjectEnvironmentRoot(null);
  try {
    await commitRecentProjectActivation(normalizedProjectRoot);
    const result = await listProjectAssets();
    await rememberRecentProjectRoot(normalizedProjectRoot);
    return result;
  } catch (error) {
    try {
      await restoreProjectAssetStoreState(snapshot);
    } finally {
      await restoreRecentWorkspaceStateSnapshot(recentSnapshot);
    }
    throw error;
  }
}

export function getProjectModelsRoot(projectRoot: string): string {
  return path.join(normalizeFilePath(projectRoot), PROJECT_ASSETS_DIRECTORY, PROJECT_MODELS_DIRECTORY);
}

/** 返回项目环境模型目录 Assets/Environments。 */
export function getProjectEnvironmentsRoot(projectRoot: string): string {
  return path.join(normalizeFilePath(projectRoot), PROJECT_ASSETS_DIRECTORY, PROJECT_ENVIRONMENTS_DIRECTORY);
}

/** 返回项目天空盒目录 Assets/Skyboxes。 */
export function getProjectSkyboxesRoot(projectRoot: string): string {
  return path.join(normalizeFilePath(projectRoot), PROJECT_ASSETS_DIRECTORY, PROJECT_SKYBOXES_DIRECTORY);
}

/** 返回项目同步图片目录 Assets/Images，存放从数据中台图标库同步的图片。 */
export function getProjectImagesRoot(projectRoot: string): string {
  return path.join(normalizeFilePath(projectRoot), PROJECT_ASSETS_DIRECTORY, PROJECT_IMAGES_DIRECTORY);
}

/** 根据资产库分类选择实际复制目标目录。 */
function getProjectAssetLibraryRoot(projectRoot: string, libraryKind: ModelAssetLibraryKind): string {
  return libraryKind === 'environment' ? getProjectEnvironmentsRoot(projectRoot) : getProjectModelsRoot(projectRoot);
}

/** 授权普通模型、环境模型与天空盒三个项目资产目录。 */
function authorizeProjectAssetRoots(projectRoot: string): void {
  authorizeAssetRoot(path.join(projectRoot, 'Assets', 'LightingBakes'));
  authorizeAssetRoot(path.join(projectRoot, 'Assets', 'OpeningPackages'));
  authorizeAssetRoot(path.join(projectRoot, 'Assets', 'OpeningAssets'));
  authorizeAssetRoot(path.join(projectRoot, 'Assets', 'Compositions'));
  authorizeAssetRoot(getProjectModelsRoot(projectRoot));
  authorizeAssetRoot(getProjectEnvironmentsRoot(projectRoot));
  authorizeAssetRoot(getProjectSkyboxesRoot(projectRoot));
  authorizeAssetRoot(getProjectImagesRoot(projectRoot));
}

function authorizeSharedProjectAssetRoots(projectRoot: string): void {
  authorizeAssetRoot(path.join(projectRoot, 'Assets', 'Compositions'));
  authorizeAssetRoot(getProjectModelsRoot(projectRoot));
  authorizeAssetRoot(getProjectEnvironmentsRoot(projectRoot));
  authorizeAssetRoot(getProjectImagesRoot(projectRoot));
}

export function getProjectAssetIndexPath(projectRoot: string): string {
  return path.join(normalizeFilePath(projectRoot), PROJECT_METADATA_DIRECTORY, PROJECT_ASSET_INDEX_FILE);
}

/** 确保项目元数据、模型、环境模型与天空盒目录都已创建。 */
export async function ensureProjectDirectories(projectRoot: string): Promise<void> {
  const normalizedProjectRoot = normalizeFilePath(projectRoot);
  await fs.mkdir(path.join(normalizedProjectRoot, PROJECT_METADATA_DIRECTORY), { recursive: true });
  await fs.mkdir(getProjectModelsRoot(normalizedProjectRoot), { recursive: true });
  await fs.mkdir(getProjectEnvironmentsRoot(normalizedProjectRoot), { recursive: true });
  await fs.mkdir(getProjectSkyboxesRoot(normalizedProjectRoot), { recursive: true });
  await fs.mkdir(getProjectImagesRoot(normalizedProjectRoot), { recursive: true });
}

/** 读取项目资产索引，兼容 v1 并返回 v2 内存结构，不在读取时写回。 */
export async function readProjectAssetIndex(projectRoot: string): Promise<ProjectAssetIndex> {
  try {
    const content = await readUtf8File(getProjectAssetIndexPath(projectRoot), '项目资源索引');
    return normalizeProjectAssetIndex(JSON.parse(content) as unknown);
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return { version: 2, assets: [] };
    }

    if (error instanceof SyntaxError) {
      throw new Error(PROJECT_ASSET_INDEX_ERROR, { cause: error });
    }

    throw error;
  }
}

/** 写入 v2 项目资产索引，调用方需传入已分类的项目模型资产。 */
export async function writeProjectAssetIndex(projectRoot: string, index: ProjectAssetIndex): Promise<void> {
  const normalizedIndex = normalizeProjectAssetIndex(index);
  await ensureProjectDirectories(projectRoot);
  await writeJsonFileAtomically(
    getProjectAssetIndexPath(projectRoot),
    `${JSON.stringify(normalizedIndex, null, 2)}\n`,
  );
}

export function toSafePackageDirectoryName(name: string): string {
  const safeName = name.replace(/[<>:"/\\|?*]/g, '_').trim().replace(/[. ]+$/g, '');
  return safeName || 'model-package';
}

export async function copyDirectory(source: string, target: string): Promise<void> {
  const normalizedSource = normalizeFilePath(source);
  const normalizedTarget = normalizeFilePath(target);

  if (normalizedSource === normalizedTarget) return;

  await fs.rm(normalizedTarget, { recursive: true, force: true });
  await fs.cp(normalizedSource, normalizedTarget, { recursive: true });
}

/** 比较两个本地路径是否指向同一位置；Windows 下忽略盘符和目录名大小写。 */
function isSameLocalPath(left: string, right: string): boolean {
  const normalizedLeft = normalizeFilePath(left);
  const normalizedRight = normalizeFilePath(right);
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

/**
 * 在正式环境包旁创建已校验的暂存副本。
 * 返回 null 表示源文件已经位于正式目标中，此时只更新索引版本，不移动文件。
 */
async function prepareEnvironmentPackageWithGlb(
  sourceFilePath: string,
  targetPackagePath: string,
): Promise<string | null> {
  const normalizedSourceFilePath = normalizeFilePath(sourceFilePath);
  const normalizedTargetPackagePath = normalizeFilePath(targetPackagePath);
  const targetFilePath = path.join(normalizedTargetPackagePath, path.basename(normalizedSourceFilePath));

  if (!(await validateEnvironmentGlbFile(normalizedSourceFilePath))) {
    throw new Error('环境 GLB 文件结构无效或已损坏。');
  }

  if (isSameLocalPath(normalizedSourceFilePath, targetFilePath)) {
    await fs.mkdir(normalizedTargetPackagePath, { recursive: true });
    return null;
  }

  const stagingPackagePath = `${normalizedTargetPackagePath}.import-${randomUUID()}`;
  const stagedFilePath = path.join(stagingPackagePath, path.basename(normalizedSourceFilePath));
  await fs.rm(stagingPackagePath, { recursive: true, force: true });

  try {
    await fs.mkdir(stagingPackagePath, { recursive: true });
    await fs.copyFile(normalizedSourceFilePath, stagedFilePath);

    if (!(await validateEnvironmentGlbFile(stagedFilePath))) {
      throw new Error('项目内环境 GLB 暂存副本校验失败。');
    }

    const stagedPackage = await scanModelPackage(stagingPackagePath);
    if (!stagedPackage.asset) {
      throw new Error(stagedPackage.skipped?.reason ?? '项目内环境 GLB 暂存扫描失败。');
    }

    return stagingPackagePath;
  } catch (error) {
    await fs.rm(stagingPackagePath, { recursive: true, force: true });
    throw error;
  }
}

export async function ensureCurrentProjectRootWithDialog(): Promise<string | null> {
  const recentProjectRoot = await loadRecentProjectRoot();
  if (recentProjectRoot) return recentProjectRoot;

  return selectCurrentProjectRootWithDialog();
}

export async function selectCurrentProjectRootWithDialog(assertCanActivate?: () => void): Promise<string | null> {
  assertCanActivate?.();
  const result = await dialog.showOpenDialog({
    title: '选择项目目录',
    properties: ['openDirectory', 'createDirectory'],
  });

  const [projectRoot] = result.filePaths;
  assertCanActivate?.();

  if (result.canceled || !projectRoot) {
    return null;
  }

  const selectedProjectRoot = normalizeFilePath(projectRoot);
  await ensureProjectDirectories(selectedProjectRoot);
  assertCanActivate?.();
  authorizeProjectAssetRoots(selectedProjectRoot);
  await persistCurrentProjectRoot(selectedProjectRoot);
  assertCanActivate?.();
  await rememberRecentProjectRoot(selectedProjectRoot);
  assertCanActivate?.();
  setSharedProjectAssetRoot(null);
  setSharedProjectSkyboxRoot(null);
  setSharedProjectEnvironmentRoot(null);
  setCurrentProjectRoot(selectedProjectRoot);

  return selectedProjectRoot;
}

export async function listProjectAssets(): Promise<ProjectListAssetsResult> {
  const projectRoot = await loadRecentProjectRoot();

  const sharedAssetRoot = sharedProjectAssetRoot;
  let indexedLocalAssets: ProjectModelAssetEntry[] = [];
  if (projectRoot) {
    await ensureProjectDirectories(projectRoot);
    authorizeProjectAssetRoots(projectRoot);
    indexedLocalAssets = (await readProjectAssetIndex(projectRoot)).assets;
  }

  // 共享库仍用于显式更新；单独返回存在的本地文件，避免首次打开用最新共享元数据覆盖发布快照。
  const localAssets: ProjectModelAssetEntry[] = [];
  for (const asset of indexedLocalAssets) {
    try {
      if ((await fs.stat(asset.path)).isFile()) localAssets.push(asset);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  let assets = indexedLocalAssets;
  if (sharedAssetRoot) {
    if (sharedAssetRoot !== projectRoot) {
      await ensureProjectDirectories(sharedAssetRoot);
      authorizeSharedProjectAssetRoots(sharedAssetRoot);
      const sharedIndex = await readProjectAssetIndex(sharedAssetRoot);
      assets = mergeProjectAssets(assets, sharedIndex.assets);
    }
    const preparedAssets = getSceneModelLibraryAssets(sharedAssetRoot);
    if (preparedAssets.length > 0) assets = mergeProjectAssets(assets, preparedAssets);
  }

  let environmentSyncContextKey: string | null = null;
  if (sharedProjectEnvironmentRoot) {
    const indexedEnvironments = await listIndexedDataPlatformEnvironments(sharedProjectEnvironmentRoot);
    assets = mergeProjectAssets(assets, indexedEnvironments.assets);
    environmentSyncContextKey = indexedEnvironments.sourceKey;
    for (const error of indexedEnvironments.errors) console.warn(`[data-platform-environment] ${error}`);
  }

  // 老索引没有该可选字段也能显示提示；只在资源卡列表请求时检查源文件，摘要按文件身份/单位缓存。
  // 不把诊断放进工程打开和同步事务的所有索引读取，避免增加关键路径的全库 JSON 扫描。
  for (const asset of new Set([...assets, ...localAssets])) {
    asset.sourceModelDensity = await inspectSourceModelDensity(asset.path, asset.unitScaleToMeters ?? 1,
      Boolean(asset.scriptPaths?.length || asset.scriptAssets?.length));
  }

  for (const asset of assets) {
    authorizeAssetFile(asset.path);
    if (asset.thumbnailPath) authorizeAssetFile(asset.thumbnailPath);
    for (const scriptAsset of asset.scriptAssets ?? []) authorizeAssetFile(scriptAsset.path);
  }

  const { skyboxes, orphanedSkyboxes, localSkyboxes } = projectRoot
    ? await loadProjectSkyboxAssets(projectRoot)
    : { skyboxes: await listBuiltinSkyboxAssets(), orphanedSkyboxes: [], localSkyboxes: [] };
  const binding = getCurrentDataPlatformBinding();
  const dataPlatformSourceKey = projectRoot && binding && normalizeFilePath(binding.projectRoot).toLowerCase() === normalizeFilePath(projectRoot).toLowerCase()
    ? createDataPlatformSourceKey(binding.metadata.baseUrl) : undefined;
  const environmentSyncPending = Boolean(dataPlatformSourceKey && sharedProjectEnvironmentRoot
    && isDataPlatformEnvironmentSyncPending(`${dataPlatformSourceKey}:${path.resolve(sharedProjectEnvironmentRoot).toLowerCase()}`));
  return { projectRoot, dataPlatformSourceKey, environmentSyncPending,
    skyboxSyncContextKey: null, environmentSyncContextKey, assets, localAssets, skyboxes, localSkyboxes, orphanedSkyboxes };
}

async function loadProjectSkyboxAssets(
  projectRoot: string,
): Promise<Pick<ProjectListAssetsResult, 'skyboxes' | 'orphanedSkyboxes' | 'localSkyboxes'>> {
  const localSkyboxes = await listSkyboxAssetsInRoot(getProjectSkyboxesRoot(projectRoot));
  let skyboxes = localSkyboxes;
  let orphanedSkyboxes: ProjectSkyboxAssetEntry[] = [];
  if (sharedProjectSkyboxRoot) {
    const indexed = await listIndexedDataPlatformSkyboxes(sharedProjectSkyboxRoot);
    const mergeErrors: DataPlatformSkyboxAssetDiagnostic[] = [];
    skyboxes = mergeSkyboxAssets(localSkyboxes, indexed.skyboxes, (error) => mergeErrors.push(error));
    orphanedSkyboxes = indexed.orphanedSkyboxes;
    reportDataPlatformSkyboxDiagnostics([...indexed.errors, ...mergeErrors]);
  }

  for (const skybox of [...skyboxes, ...orphanedSkyboxes]) authorizeAssetFile(skybox.path);
  return { skyboxes: [...await listBuiltinSkyboxAssets(), ...skyboxes], orphanedSkyboxes, localSkyboxes };
}

function reportDataPlatformSkyboxDiagnostics(errors: readonly DataPlatformSkyboxAssetDiagnostic[]): void {
  for (const error of errors) console.warn(`[data-platform-skybox] ${error.message}`);
}

/** 共享缓存按稳定资源 ID 覆盖工程包内旧快照，普通本地资产仍完整保留。 */
function mergeProjectAssets(
  localAssets: ProjectModelAssetEntry[],
  sharedAssets: ProjectModelAssetEntry[],
): ProjectModelAssetEntry[] {
  const merged = new Map<string, ProjectModelAssetEntry>();
  for (const asset of localAssets) merged.set(createProjectAssetMergeKey(asset), asset);
  for (const asset of sharedAssets) merged.set(createProjectAssetMergeKey(asset), asset);
  return [...merged.values()].sort((left, right) => {
    return (left.displayName ?? left.name).localeCompare(right.displayName ?? right.name, 'zh-CN');
  });
}

function createProjectAssetMergeKey(asset: ProjectModelAssetEntry): string {
  if (asset.libraryKind === 'environment' && asset.source === 'data-platform' && asset.dataPlatformSourceKey && asset.dataPlatformResourceId) {
    return `data-platform:${asset.dataPlatformSourceKey}:environment:${asset.dataPlatformResourceId}`;
  }
  const packageName = path.basename(asset.packagePath ?? path.dirname(asset.path));
  const dataPlatformMatch = /^(model|env|combo)-(\d+)(?:-|$)/i.exec(packageName);
  if (dataPlatformMatch) return 'data-platform:' + dataPlatformMatch[1].toLowerCase() + ':' + dataPlatformMatch[2];
  return 'local:' + normalizeFilePath(asset.path).toLowerCase();
}
/** 把用户选择的 HDR/EXR 导入项目天空盒库，并返回刷新后的资源快照。 */
export async function importSkyboxFileIntoProject(
  sourceFilePath: string,
): Promise<{
  importedAsset: ProjectSkyboxAssetEntry;
  skyboxes: ProjectSkyboxAssetEntry[];
  orphanedSkyboxes: ProjectSkyboxAssetEntry[];
}> {
  const projectRoot = await loadRecentProjectRoot();
  if (!projectRoot) throw new Error('导入天空盒前需要先选择项目目录。');

  await ensureProjectDirectories(projectRoot);
  authorizeProjectAssetRoots(projectRoot);
  const importedAsset = await importSkyboxFileIntoRoot(
    sourceFilePath,
    getProjectSkyboxesRoot(projectRoot),
  );
  const { skyboxes, orphanedSkyboxes } = await loadProjectSkyboxAssets(projectRoot);
  return { importedAsset, skyboxes, orphanedSkyboxes };
}

/**
 * 同时执行源模型密度只读扫描与导入治理门禁评估（返回分级告警与中文整改建议，绝不修改源文件）。
 */
export async function inspectSourceModelDensityWithGovernance(
  modelFilePath: string,
  unitScaleToMeters: number,
  sourceScripted = false,
  governanceOptions?: ModelImportDensityGovernanceOptions,
): Promise<{
  sourceModelDensity: Awaited<ReturnType<typeof inspectSourceModelDensity>>;
  governance: ModelImportDensityGovernanceReport;
}> {
  const sourceModelDensity = await inspectSourceModelDensity(
    modelFilePath,
    unitScaleToMeters,
    sourceScripted,
  );
  const governance = await inspectModelFileImportDensityGovernance(modelFilePath, {
    ...governanceOptions,
    unitScaleToMeters,
    sourceScripted,
    sourceModelDensity,
  });
  return { sourceModelDensity, governance };
}

/**
 * 将用户选择的单个环境 GLB 保存为项目内独立单文件包，并写入环境分库索引。
 * 旧环境模型包仍保留原有索引结构；只有同目标包或同资产路径的环境记录会被替换。
 */
export async function importEnvironmentModelFileIntoProject(
  sourceFilePath: string,
  governanceOptions?: ModelImportDensityGovernanceOptions,
): Promise<{
  importedAsset: ProjectModelAssetEntry;
  projectAssets: ProjectModelAssetEntry[];
  densityGovernance: ModelImportDensityGovernanceReport;
}> {
  const projectRoot = await loadRecentProjectRoot();

  if (!projectRoot) {
    throw new Error('导入环境模型前需要先选择项目目录。');
  }

  const normalizedSourceFilePath = normalizeFilePath(sourceFilePath);
  if (path.extname(normalizedSourceFilePath).toLowerCase() !== '.glb') {
    throw new Error('环境模型仅支持直接导入 .glb 文件。');
  }

  if (!(await isFilePath(normalizedSourceFilePath))) {
    throw new Error('请选择有效的环境 GLB 文件。');
  }

  await ensureProjectDirectories(projectRoot);
  authorizeProjectAssetRoots(projectRoot);

  const packageDirectoryName = toSafePackageDirectoryName(path.parse(normalizedSourceFilePath).name);
  const targetPackagePath = path.join(getProjectEnvironmentsRoot(projectRoot), packageDirectoryName);
  const currentIndex = await readProjectAssetIndex(projectRoot);
  const stagingPackagePath = await prepareEnvironmentPackageWithGlb(normalizedSourceFilePath, targetPackagePath);
  const backupPackagePath = stagingPackagePath ? `${targetPackagePath}.backup-${randomUUID()}` : null;
  let previousPackageMoved = false;
  let stagedPackagePromoted = false;
  let indexWriteStarted = false;
  let importCommitted = false;

  try {
    if (stagingPackagePath && backupPackagePath) {
      await fs.rm(backupPackagePath, { recursive: true, force: true });
      if (await pathExists(targetPackagePath)) {
        await fs.rename(targetPackagePath, backupPackagePath);
        previousPackageMoved = true;
      }

      await fs.rename(stagingPackagePath, targetPackagePath);
      stagedPackagePromoted = true;
    }

    const copiedPackage = await scanModelPackage(targetPackagePath);
    if (!copiedPackage.asset) {
      throw new Error(copiedPackage.skipped?.reason ?? '项目内环境 GLB 扫描失败。');
    }

    const importedAsset: ProjectModelAssetEntry = {
      ...copiedPackage.asset,
      assetRevision: createProjectAssetRevision(),
      kind: 'model',
      libraryKind: 'environment',
      // 单文件环境 GLB 默认按厘米登记，避免普通模型的米制兜底覆盖环境模型导入语义。
      lengthUnit: DEFAULT_ENVIRONMENT_MODEL_LENGTH_UNIT_INFO.lengthUnit,
      unitScaleToMeters: DEFAULT_ENVIRONMENT_MODEL_LENGTH_UNIT_INFO.unitScaleToMeters,
    };
    const { sourceModelDensity, governance: densityGovernance } =
      await inspectSourceModelDensityWithGovernance(
        importedAsset.path,
        importedAsset.unitScaleToMeters!,
        Boolean(importedAsset.scriptPaths?.length || importedAsset.scriptAssets?.length),
        { ...governanceOptions, libraryKind: 'environment' },
      );
    importedAsset.sourceModelDensity = sourceModelDensity;

    if (densityGovernance.blocked) {
      const recommendationsText = densityGovernance.recommendations.length > 0
        ? `建议：${densityGovernance.recommendations.join('；')}`
        : '';
      throw new Error(
        [densityGovernance.blockReason ?? '环境模型超过严格高模密度治理阈值，已阻止导入。', recommendationsText]
          .filter(Boolean)
          .join(' '),
      );
    }

    authorizeAssetFile(importedAsset.path);
    const projectAssets = [
      ...currentIndex.assets.filter(
        (asset) => asset.libraryKind !== 'environment'
          || (asset.id !== importedAsset.id && asset.packagePath !== importedAsset.packagePath),
      ),
      importedAsset,
    ];

    indexWriteStarted = true;
    await writeProjectAssetIndex(projectRoot, {
      version: 2,
      assets: projectAssets,
    });
    importCommitted = true;

    if (previousPackageMoved && backupPackagePath) {
      try {
        await fs.rm(backupPackagePath, { recursive: true, force: true });
      } catch {
        // 索引和正式包已经提交成功；备份清理失败不应把一次成功导入误报为失败。
      }
    }

    return { importedAsset, projectAssets, densityGovernance };
  } catch (error) {
    const rollbackErrors: string[] = [];

    if (stagedPackagePromoted && await pathExists(targetPackagePath)) {
      try {
        await fs.rm(targetPackagePath, { recursive: true, force: true });
      } catch (rollbackError) {
        rollbackErrors.push(`移除失败的新环境包：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }

    if (previousPackageMoved && backupPackagePath && await pathExists(backupPackagePath)) {
      try {
        await fs.rename(backupPackagePath, targetPackagePath);
      } catch (rollbackError) {
        rollbackErrors.push(`恢复旧环境包：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }

    if (indexWriteStarted) {
      try {
        await writeProjectAssetIndex(projectRoot, currentIndex);
      } catch (rollbackError) {
        rollbackErrors.push(`恢复旧资产索引：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    }

    if (rollbackErrors.length > 0) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}；环境导入回滚不完整：${rollbackErrors.join('；')}`, { cause: error });
    }

    throw error;
  } finally {
    if (stagingPackagePath) {
      await fs.rm(stagingPackagePath, { recursive: true, force: true });
    }

    if (importCommitted && backupPackagePath) {
      try {
        await fs.rm(backupPackagePath, { recursive: true, force: true });
      } catch {
        // 已提交导入只保留孤立备份，不破坏正式包和索引的一致性。
      }
    }
  }
}

export type ImportGisBlenderEnvironmentPackageOptions = {
  primaryGlbPath: string;
  nightGlbPath?: string | null;
  thumbnailPath?: string | null;
  displayName: string;
  slug: string;
  /** 仅用于测试或显式指定项目目录；默认使用当前打开的工程目录。 */
  projectRoot?: string;
  governanceOptions?: ModelImportDensityGovernanceOptions;
};

/**
 * 将 GIS + Blender 1:1 真实地理环境建模生成的米制 GLB（含可选蓝调夜景变体与缩略图）
 * 导入工程环境分库，强制登记为 `lengthUnit: 'meter'`、`unitScaleToMeters: 1`。
 * 绝不改变原有 `importEnvironmentModelFileIntoProject` 的厘米默认契约。
 */
export async function importGisBlenderEnvironmentPackageIntoProject(
  options: ImportGisBlenderEnvironmentPackageOptions,
): Promise<{
  importedAsset: ProjectModelAssetEntry;
  projectAssets: ProjectModelAssetEntry[];
  densityGovernance: ModelImportDensityGovernanceReport;
}> {
  const projectRoot = options.projectRoot
    ? normalizeFilePath(options.projectRoot)
    : await loadRecentProjectRoot();
  if (!projectRoot) {
    throw new Error('导入 GIS 1:1 环境模型前需要先打开或选择项目目录。');
  }

  const primaryPath = normalizeFilePath(options.primaryGlbPath);
  if (path.extname(primaryPath).toLowerCase() !== '.glb' || !(await isFilePath(primaryPath))) {
    throw new Error('GIS 环境主模型必须是有效的 .glb 文件。');
  }
  if (!(await validateEnvironmentGlbFile(primaryPath))) {
    throw new Error('GIS 环境主 GLB 文件校验失败或已损坏。');
  }

  const nightPath = options.nightGlbPath ? normalizeFilePath(options.nightGlbPath) : null;
  if (nightPath) {
    if (path.extname(nightPath).toLowerCase() !== '.glb' || !(await isFilePath(nightPath))) {
      throw new Error('GIS 蓝调夜景变体模型必须是有效的 .glb 文件。');
    }
    if (!(await validateEnvironmentGlbFile(nightPath))) {
      throw new Error('GIS 蓝调夜景变体 GLB 文件校验失败或已损坏。');
    }
  }

  const thumbPath = options.thumbnailPath ? normalizeFilePath(options.thumbnailPath) : null;
  const validThumb = thumbPath && (await isFilePath(thumbPath)) ? thumbPath : null;

  await ensureProjectDirectories(projectRoot);
  authorizeProjectAssetRoots(projectRoot);

  const safeSlug = toSafePackageDirectoryName(`gis_${options.slug || path.parse(primaryPath).name}`);
  const targetPackagePath = path.join(getProjectEnvironmentsRoot(projectRoot), safeSlug);
  const stagingRootPath = `${targetPackagePath}.import-${randomUUID()}`;
  const stagingPackagePath = path.join(stagingRootPath, safeSlug);
  const backupPackagePath = `${targetPackagePath}.backup-${randomUUID()}`;
  const currentIndex = await readProjectAssetIndex(projectRoot);

  let previousPackageMoved = false;
  let stagedPackagePromoted = false;
  let indexWriteStarted = false;
  let importCommitted = false;

  try {
    await fs.rm(stagingRootPath, { recursive: true, force: true });
    await fs.mkdir(stagingPackagePath, { recursive: true });

    const primaryFileName = `${safeSlug}.glb`;
    await fs.copyFile(primaryPath, path.join(stagingPackagePath, primaryFileName));

    let nightFileName: string | null = null;
    if (nightPath) {
      nightFileName = `${safeSlug}_night.glb`;
      await fs.copyFile(nightPath, path.join(stagingPackagePath, nightFileName));
    }

    let thumbFileName: string | null = null;
    if (validThumb) {
      const thumbExt = path.extname(validThumb).toLowerCase() || '.png';
      thumbFileName = `thumbnail${thumbExt}`;
      await fs.copyFile(validThumb, path.join(stagingPackagePath, thumbFileName));
    }

    // 显式写入符合 modelPackageScanner 契约的 meta.json，保证缩略图、米制比例与重扫完全一致。
    await fs.writeFile(
      path.join(stagingPackagePath, 'meta.json'),
      `${JSON.stringify(
        {
          displayName: options.displayName.trim() || safeSlug,
          lengthUnit: 'meter',
          unitScaleToMeters: 1,
          source: 'gis-blender-1to1-modeling',
          ...(thumbFileName ? { thumbnail: thumbFileName } : {}),
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    const stagedPackage = await scanModelPackage(stagingPackagePath);
    if (!stagedPackage.asset) {
      throw new Error(stagedPackage.skipped?.reason ?? 'GIS 1:1 环境包暂存扫描失败。');
    }

    await fs.rm(backupPackagePath, { recursive: true, force: true });
    if (await pathExists(targetPackagePath)) {
      await fs.rename(targetPackagePath, backupPackagePath);
      previousPackageMoved = true;
    }

    await fs.rename(stagingPackagePath, targetPackagePath);
    stagedPackagePromoted = true;

    const copiedPackage = await scanModelPackage(targetPackagePath);
    if (!copiedPackage.asset) {
      throw new Error(copiedPackage.skipped?.reason ?? 'GIS 1:1 环境包扫描失败。');
    }

    const importedAsset: ProjectModelAssetEntry = {
      ...copiedPackage.asset,
      assetRevision: createProjectAssetRevision(),
      kind: 'model',
      libraryKind: 'environment',
      displayName: options.displayName.trim() || copiedPackage.asset.displayName || safeSlug,
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
    };

    const { sourceModelDensity, governance: densityGovernance } =
      await inspectSourceModelDensityWithGovernance(
        importedAsset.path,
        1,
        Boolean(importedAsset.scriptPaths?.length || importedAsset.scriptAssets?.length),
        { ...options.governanceOptions, libraryKind: 'environment' },
      );
    importedAsset.sourceModelDensity = sourceModelDensity;

    if (densityGovernance.blocked) {
      const recommendationsText = densityGovernance.recommendations.length > 0
        ? `建议：${densityGovernance.recommendations.join('；')}`
        : '';
      throw new Error(
        [densityGovernance.blockReason ?? 'GIS 环境模型超过严格高模密度治理阈值，已阻止导入。', recommendationsText]
          .filter(Boolean)
          .join(' '),
      );
    }

    authorizeAssetFile(importedAsset.path);
    if (nightFileName) {
      authorizeAssetFile(path.join(targetPackagePath, nightFileName));
    }
    if (importedAsset.thumbnailPath) {
      authorizeAssetFile(importedAsset.thumbnailPath);
    }

    const projectAssets = [
      ...currentIndex.assets.filter(
        (asset) => asset.libraryKind !== 'environment'
          || (asset.id !== importedAsset.id && asset.packagePath !== importedAsset.packagePath),
      ),
      importedAsset,
    ];

    indexWriteStarted = true;
    await writeProjectAssetIndex(projectRoot, {
      version: 2,
      assets: projectAssets,
    });
    importCommitted = true;

    if (previousPackageMoved) {
      await fs.rm(backupPackagePath, { recursive: true, force: true }).catch(() => undefined);
    }

    return { importedAsset, projectAssets, densityGovernance };
  } catch (error) {
    if (stagedPackagePromoted && (await pathExists(targetPackagePath))) {
      await fs.rm(targetPackagePath, { recursive: true, force: true }).catch(() => undefined);
    }
    if (previousPackageMoved && (await pathExists(backupPackagePath))) {
      await fs.rename(backupPackagePath, targetPackagePath).catch(() => undefined);
    }
    if (indexWriteStarted) {
      await writeProjectAssetIndex(projectRoot, currentIndex).catch(() => undefined);
    }
    throw error;
  } finally {
    await fs.rm(stagingRootPath, { recursive: true, force: true }).catch(() => undefined);
    if (importCommitted) {
      await fs.rm(backupPackagePath, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** 将扫描到的模型包复制进指定项目资产库，并只替换目标库中的同名记录。 */
export async function importModelPackagesIntoProject(
  scannedAssets: AssetEntry[],
  libraryKind: ModelAssetLibraryKind,
  governanceOptions?: ModelImportDensityGovernanceOptions,
): Promise<ImportModelPackagesIntoProjectResult> {
  const projectRoot = await loadRecentProjectRoot();

  if (!projectRoot) {
    throw new Error('导入模型前需要先选择项目目录。');
  }

  await ensureProjectDirectories(projectRoot);
  authorizeProjectAssetRoots(projectRoot);

  const importedAssets: ProjectModelAssetEntry[] = [];
  const skipped: ImportModelFolderSkippedEntry[] = [];
  const densityGovernance: Record<string, ModelImportDensityGovernanceReport> = {};
  const targetLibraryRoot = getProjectAssetLibraryRoot(projectRoot, libraryKind);

  for (const scannedAsset of scannedAssets) {
    if (!scannedAsset.packagePath) {
      skipped.push({ packagePath: scannedAsset.path, reason: '模型包路径缺失，无法复制到项目。' });
      continue;
    }

    const sourcePackagePath = normalizeFilePath(scannedAsset.packagePath);
    const packageDirectoryName = toSafePackageDirectoryName(path.basename(sourcePackagePath));
    const targetPackagePath = path.join(targetLibraryRoot, packageDirectoryName);

    try {
      const preGovernance = await inspectModelFileImportDensityGovernance(scannedAsset.path, {
        ...governanceOptions,
        libraryKind,
        unitScaleToMeters: scannedAsset.unitScaleToMeters ?? 1,
        sourceScripted: Boolean(scannedAsset.scriptPaths?.length || scannedAsset.scriptAssets?.length),
        sourceModelDensity: scannedAsset.sourceModelDensity,
        fileSizeBytes: scannedAsset.fileSizeBytes ?? null,
      });

      if (preGovernance.blocked) {
        densityGovernance[scannedAsset.path] = preGovernance;
        const recommendationsText = preGovernance.recommendations.length > 0
          ? `建议：${preGovernance.recommendations.join('；')}`
          : '';
        skipped.push({
          packagePath: sourcePackagePath,
          reason: [
            preGovernance.blockReason ?? '模型包超过严格高模密度治理阈值，已阻止导入。',
            recommendationsText,
          ]
            .filter(Boolean)
            .join(' '),
        });
        continue;
      }

      await copyDirectory(sourcePackagePath, targetPackagePath);
      const copiedPackage = await scanModelPackage(targetPackagePath, scannedAsset);

      if (copiedPackage.asset) {
        const importedAsset: ProjectModelAssetEntry = {
          ...copiedPackage.asset,
          assetRevision: createProjectAssetRevision(),
          kind: 'model',
          libraryKind,
        };
        importedAssets.push(importedAsset);
        densityGovernance[importedAsset.id] = preGovernance;
        authorizeAssetFile(importedAsset.path);
        if (importedAsset.thumbnailPath) {
          authorizeAssetFile(importedAsset.thumbnailPath);
        }

        for (const scriptAsset of importedAsset.scriptAssets ?? []) {
          authorizeAssetFile(scriptAsset.path);
        }
      }

      if (copiedPackage.skipped) {
        skipped.push(copiedPackage.skipped);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skipped.push({ packagePath: sourcePackagePath, reason: `复制到项目失败：${message}` });
    }
  }

  const currentIndex = await readProjectAssetIndex(projectRoot);
  const importedIds = new Set(importedAssets.map((asset) => asset.id));
  const importedPackagePaths = new Set(importedAssets.map((asset) => asset.packagePath).filter(Boolean));
  const preservedAssets = currentIndex.assets.filter(
    (asset) => asset.libraryKind !== libraryKind
      || (!importedIds.has(asset.id) && (!asset.packagePath || !importedPackagePaths.has(asset.packagePath))),
  );
  const projectAssets = [...preservedAssets, ...importedAssets];

  await writeProjectAssetIndex(projectRoot, {
    version: 2,
    assets: projectAssets,
  });

  return { importedAssets, projectAssets, skipped, densityGovernance };
}

/** 将跨项目复制进目标项目的模型包扫描并原子写入项目资产索引，已存在的包或主模型跳过。 */
export async function registerModelPackagesInProjectIndex(
  projectRoot: string,
  packageDirs: readonly string[],
): Promise<number> {
  if (packageDirs.length === 0) return 0;

  const normalizedProjectRoot = normalizeFilePath(projectRoot);
  await ensureProjectDirectories(normalizedProjectRoot);
  authorizeProjectAssetRoots(normalizedProjectRoot);

  const uniquePackageDirs: string[] = [];
  for (const dir of packageDirs) {
    const normalizedDir = normalizeFilePath(dir);
    if (!uniquePackageDirs.some((existing) => isSameLocalPath(existing, normalizedDir))) {
      uniquePackageDirs.push(normalizedDir);
    }
  }
  if (uniquePackageDirs.length === 0) return 0;

  const currentIndex = await readProjectAssetIndex(normalizedProjectRoot);
  const nextAssets = [...currentIndex.assets];
  let addedCount = 0;

  for (const packageDir of uniquePackageDirs) {
    const alreadyIndexedByPackage = nextAssets.some(
      (asset) => asset.packagePath && isSameLocalPath(asset.packagePath, packageDir),
    );
    if (alreadyIndexedByPackage) continue;

    const scanned = await scanModelPackage(packageDir);
    if (!scanned.asset) continue;

    if (nextAssets.some((asset) => isSameLocalPath(asset.path, scanned.asset!.path))) {
      continue;
    }

    const entry: ProjectModelAssetEntry = {
      ...scanned.asset,
      assetRevision: createProjectAssetRevision(),
      kind: 'model',
      libraryKind: 'model',
    };
    nextAssets.push(entry);
    addedCount += 1;

    authorizeAssetFile(entry.path);
    if (entry.thumbnailPath) authorizeAssetFile(entry.thumbnailPath);
    for (const scriptAsset of entry.scriptAssets ?? []) {
      authorizeAssetFile(scriptAsset.path);
    }
  }

  if (addedCount > 0) {
    await writeProjectAssetIndex(normalizedProjectRoot, {
      version: 2,
      assets: nextAssets,
    });
  }

  return addedCount;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}
