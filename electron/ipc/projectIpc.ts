import path from 'node:path';
import { isSupportedSceneFileVersion } from '../shared/sceneFileVersion.js';
import { dialog } from 'electron';
import { editorIpc as ipcMain } from './trustedEditorIpc.js';
import { withSceneSaveLock, writeSceneFileAtomically } from './sceneFileSave.js';

import type {
  LoadSceneFileRequest,
  LoadSceneResult,
  OpenRecentProjectRequest,
  ProjectListAssetsResult,
  ReadTextFileRequest,
  ReadTextFileResult,
  RecentWorkspacesResult,
  RemoveRecentWorkspaceItemRequest,
  SaveSceneRequest,
  SaveSceneResult,
  SelectProjectDirectoryResult,
} from '../types.js';
import { authorizeAssetFile, authorizeAssetRoot, authorizeSceneFile, decodeAssetUrl, isAuthorizedAssetFile, isAuthorizedSceneFile, normalizeFilePath } from './assetRegistry.js';
import { isSupportedSceneFilePath } from './sceneFilePath.js';
import { readUtf8File } from '../shared/strictUtf8.js';
import { registerOpeningPackageIpc } from './openingPackageIpc.js';
import { prepareOpeningSceneContent } from './openingPackageResources.js';
import { prepareLightingSceneSave, prepareLightingSceneContent } from './sceneLightingBakeResources.js';
import { captureSceneLightingBakeRelocation } from '../shared/sceneLightingBakeRelocation.js';
import { resolveLegacyCompositionMemberOriginModels } from './compositionPackage.js';
import { preserveLegacyLightingSceneBeforeWrite } from './sceneLightingMigrationSave.js';
import { beginScenePublishScopeUpdate, cancelScenePublishScopeFile, confirmScenePublishScopeFile, getScenePublishScope, stageScenePublishScopeFile } from './scenePublishScope.js';
import { isDigitalTwinPublishActive } from './digitalTwinPublishIpc.js';
import {
  assertRecentSceneFile,
  commitRecentProjectActivation,
  getProjectAssetStoreStateSnapshot,
  getCurrentProjectRoot,
  getSharedProjectAssetRoot,
  getRecentWorkspaceStateSnapshot,
  getRecentWorkspaces,
  listProjectAssets,
  rememberRecentProjectRoot,
  rememberRecentSceneFile,
  restoreProjectAssetStoreState,
  restoreRecentWorkspaceStateSnapshot,
  removeRecentWorkspaceItem,
  selectCurrentProjectRootWithDialog,
  setSharedProjectAssetRoot,
  setSharedProjectEnvironmentRoot,
  setSharedProjectSkyboxRoot,
  validateRecentProjectRoot,
} from './projectAssetStore.js';
import {
  clearCurrentDataPlatformBinding,
  getCurrentDataPlatformBinding,
  readDataPlatformBinding,
  resolveDataPlatformBindingSharedResourcesRoot,
  resolveDataPlatformBindingWorkspaceRoot,
  setCurrentDataPlatformBinding,
} from './dataPlatformBindingStore.js';
import {
  getCurrentDataPlatformSkyboxSyncContextKey,
  invalidateDataPlatformSkyboxSyncPrepareContext,
  syncDataPlatformSkyboxesForWorkspace,
} from './dataPlatformProjectService.js';

type SaveSceneRequestShape = {
  suggestedName?: unknown;
  content?: unknown;
};

type ReadTextFileRequestShape = {
  filePath?: unknown;
};

type OpenRecentProjectRequestShape = {
  projectRoot?: unknown;
};

type RemoveRecentWorkspaceItemRequestShape = {
  kind?: unknown;
  path?: unknown;
};

type SceneModelAssetShape = {
  sourcePath?: unknown;
  scriptAssets?: unknown;
};

type SceneCadReferenceShape = {
  sourcePath?: unknown;
};

function assertSceneSwitchAllowed(): void {
  if (isDigitalTwinPublishActive()) throw new Error('数字孪生发布或资源恢复正在进行，完成或取消后才能切换场景和项目。');
}

export function registerProjectIpc(): void {
  registerOpeningPackageIpc();
  ipcMain.handle('project:getRecentWorkspaces', async (): Promise<RecentWorkspacesResult> => {
    return getRecentWorkspaces();
  });

  ipcMain.handle('project:listAssets', async (): Promise<ProjectListAssetsResult> => {
    const result = await listProjectAssets();
    return {
      ...result,
      skyboxSyncContextKey: getCurrentDataPlatformSkyboxSyncContextKey(),
    };
  });

  ipcMain.handle('project:openRecent', async (_event, request: OpenRecentProjectRequest): Promise<ProjectListAssetsResult> => {
    assertSceneSwitchAllowed();
    const openRequest = validateOpenRecentProjectRequest(request);
    const projectRoot = await validateRecentProjectRoot(openRequest.projectRoot);
    const projectStateSnapshot = getProjectAssetStoreStateSnapshot();
    const recentWorkspaceSnapshot = await getRecentWorkspaceStateSnapshot();
    assertSceneSwitchAllowed();
    const bindingSnapshot = getCurrentDataPlatformBinding();
    invalidateDataPlatformSkyboxSyncPrepareContext();
    setSharedProjectAssetRoot(null);
    setSharedProjectEnvironmentRoot(null);
    setSharedProjectSkyboxRoot(null);
    clearCurrentDataPlatformBinding();

    try {
      await commitRecentProjectActivation(projectRoot, assertSceneSwitchAllowed);
      const binding = await readDataPlatformBinding(projectRoot);
      assertSceneSwitchAllowed();
      let workspaceRoot: string | null = null;
      if (binding) {
        workspaceRoot = resolveDataPlatformBindingWorkspaceRoot(projectRoot, binding);
        const sharedResourcesRoot = resolveDataPlatformBindingSharedResourcesRoot(projectRoot, binding);
        setSharedProjectAssetRoot(sharedResourcesRoot);
        setSharedProjectEnvironmentRoot(sharedResourcesRoot);
        setSharedProjectSkyboxRoot(sharedResourcesRoot);
      }

      const result = await listProjectAssets();
      assertSceneSwitchAllowed();
      await rememberRecentProjectRoot(projectRoot);
      assertSceneSwitchAllowed();
      if (binding && workspaceRoot) {
        setCurrentDataPlatformBinding(projectRoot, binding);
        void syncDataPlatformSkyboxesForWorkspace(binding.baseUrl, workspaceRoot).catch((error) => {
          console.error('[electron] 最近数据中台项目天空盒同步启动失败。', error);
        });
      }
      return {
        ...result,
        skyboxSyncContextKey: getCurrentDataPlatformSkyboxSyncContextKey(),
      };
    } catch (error) {
      try {
        await restoreProjectAssetStoreState(projectStateSnapshot);
      } finally {
        try {
          await restoreRecentWorkspaceStateSnapshot(recentWorkspaceSnapshot);
        } finally {
          if (bindingSnapshot) {
            setCurrentDataPlatformBinding(bindingSnapshot.projectRoot, bindingSnapshot.metadata);
          } else {
            clearCurrentDataPlatformBinding();
          }
        }
      }
      throw error;
    }
  });

  ipcMain.handle('project:removeRecentWorkspaceItem', async (_event, request: RemoveRecentWorkspaceItemRequest): Promise<void> => {
    const removeRequest = validateRemoveRecentWorkspaceItemRequest(request);
    await removeRecentWorkspaceItem(removeRequest.kind, removeRequest.path);
  });

  ipcMain.handle('project:selectDirectory', async (): Promise<SelectProjectDirectoryResult> => {
    assertSceneSwitchAllowed();
    const projectRoot = await selectCurrentProjectRootWithDialog(assertSceneSwitchAllowed);
    assertSceneSwitchAllowed();
    if (projectRoot) {
      invalidateDataPlatformSkyboxSyncPrepareContext();
      setSharedProjectAssetRoot(null);
      setSharedProjectEnvironmentRoot(null);
      setSharedProjectSkyboxRoot(null);
      clearCurrentDataPlatformBinding();
    }
    return { canceled: projectRoot === null, projectRoot };
  });

  ipcMain.handle('scene:save', async (_event, request: SaveSceneRequest): Promise<SaveSceneResult> => {
    const saveRequest = validateSaveSceneRequest(request);
    const result = await dialog.showSaveDialog({
      defaultPath: saveRequest.suggestedName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });

    if (result.canceled || !result.filePath) {
      return { canceled: true, filePath: null };
    }

    const filePath = result.filePath;
    const projectRoot = getCurrentProjectRoot();
    return withSceneSaveLock(filePath, async () => {
      const saved = await prepareLightingSceneSave(saveRequest.content, filePath, { projectRoot, isAuthorizedFile: isAuthorizedAssetFile });
      await preserveLegacyLightingSceneBeforeWrite(filePath, saved.content);
      await writeSceneFileAtomically(filePath, saved.content);
      for (const file of saved.files) authorizeAssetFile(file);
      authorizeSceneFile(filePath);
      authorizeModelAssetsFromSceneContent(saved.content);
      await rememberRecentSceneFile(filePath);
      return { canceled: false, filePath };
    });
  });

  ipcMain.handle('scene:load', async (): Promise<LoadSceneResult> => {
    assertSceneSwitchAllowed();
    const sceneOpenToken = beginScenePublishScopeUpdate();
    const sceneScopeGeneration = getScenePublishScope().generation;
    const canCommitSceneOpen = (): boolean => {
      assertSceneSwitchAllowed();
      return getScenePublishScope().generation === sceneScopeGeneration;
    };
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });

    const [filePath] = result.filePaths;
    assertSceneSwitchAllowed();

    if (result.canceled || !filePath) {
      return { canceled: true, filePath: null, content: null };
    }

    const warnings: string[] = [];
    const content = await prepareSceneResourceContent(await readUtf8File(filePath, '场景文件'), filePath, canCommitSceneOpen, warnings);
    if (!canCommitSceneOpen()) throw new Error('场景打开请求已失效，请重试。');
    authorizeSceneFile(filePath);
    authorizeModelAssetsFromSceneContent(content);
    await rememberRecentSceneFile(filePath);

    assertSceneSwitchAllowed();
    if (!stageScenePublishScopeFile(sceneOpenToken, filePath)) throw new Error('场景打开请求已失效，请重试。');
    return { canceled: false, filePath, content, sceneOpenToken, ...(warnings.length ? { warning: warnings.join('；') } : {}) };
  });

  ipcMain.handle('scene:loadFile', async (_event, request: LoadSceneFileRequest): Promise<LoadSceneResult> => {
    assertSceneSwitchAllowed();
    const loadRequest = validateLoadSceneFileRequest(request);
    const sceneOpenToken = beginScenePublishScopeUpdate();
    const sceneScopeGeneration = getScenePublishScope().generation;
    const canCommitSceneOpen = (): boolean => {
      assertSceneSwitchAllowed();
      return getScenePublishScope().generation === sceneScopeGeneration;
    };
    const filePath = await assertRecentSceneFile(loadRequest.filePath);
    assertSceneSwitchAllowed();
    const warnings: string[] = [];
    const content = await prepareSceneResourceContent(await readUtf8File(filePath, '场景文件'), filePath, canCommitSceneOpen, warnings);
    if (!canCommitSceneOpen()) throw new Error('场景打开请求已失效，请重试。');
    authorizeSceneFile(filePath);
    authorizeModelAssetsFromSceneContent(content);
    await rememberRecentSceneFile(filePath);

    assertSceneSwitchAllowed();
    if (!stageScenePublishScopeFile(sceneOpenToken, filePath)) throw new Error('场景打开请求已失效，请重试。');
    return { canceled: false, filePath, content, sceneOpenToken, ...(warnings.length ? { warning: warnings.join('；') } : {}) };
  });

  ipcMain.handle('scene:confirmOpen', async (_event, request: { sceneOpenToken?: unknown }): Promise<boolean> => {
    assertSceneSwitchAllowed();
    if (!request || !Number.isSafeInteger(request.sceneOpenToken) || Number(request.sceneOpenToken) < 1) {
      throw new Error('确认场景打开请求格式不正确。');
    }
    const confirmed = await confirmScenePublishScopeFile(request.sceneOpenToken as number, assertSceneSwitchAllowed);
    assertSceneSwitchAllowed();
    return confirmed;
  });

  ipcMain.handle('scene:cancelOpen', (_event, request: { sceneOpenToken?: unknown }): void => {
    if (!request || !Number.isSafeInteger(request.sceneOpenToken) || Number(request.sceneOpenToken) < 1) {
      throw new Error('取消场景打开请求格式不正确。');
    }
    cancelScenePublishScopeFile(request.sceneOpenToken as number);
  });

  ipcMain.handle('file:readText', async (_event, request: ReadTextFileRequest): Promise<ReadTextFileResult> => {
    const readRequest = validateReadTextFileRequest(request);
    const content = await prepareSceneResourceContent(await readUtf8File(readRequest.filePath, '文本文件'), readRequest.filePath);
    authorizeModelAssetsFromSceneContent(content);
    await rememberRecentSceneFile(readRequest.filePath);

    return { filePath: readRequest.filePath, content };
  });
}


/** 完整校验场景伴随资产后再授权；仅移动地址不改变有效烘焙内容。 */
async function backfillLegacyCompositionOriginsOnSceneLoad(content: string): Promise<string> {
  try {
    const parsed = JSON.parse(content) as { version?: unknown; scene?: Record<string, unknown> };
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return content;
    if (!isSupportedSceneFileVersion(parsed.version) || !parsed.scene || typeof parsed.scene !== 'object' || Array.isArray(parsed.scene)) {
      return content;
    }
    const backfills = await resolveLegacyCompositionMemberOriginModels(parsed.scene, {
      sharedResourcesRoot: getSharedProjectAssetRoot(),
      projectRoot: getCurrentProjectRoot(),
    });
    if (backfills.length === 0) return content;
    const restoreLighting = captureSceneLightingBakeRelocation(parsed.scene);
    const entities = parsed.scene.entities as Record<string, { components?: { modelAsset?: { sourceSnapshot?: Record<string, unknown> } } }> | undefined;
    if (!entities || typeof entities !== 'object' || Array.isArray(entities)) return content;
    let changed = false;
    for (const { entityId, originModel } of backfills) {
      const snapshot = entities[entityId]?.components?.modelAsset?.sourceSnapshot;
      if (snapshot && snapshot.composition === true && !snapshot.originModel) {
        snapshot.originModel = originModel;
        changed = true;
      }
    }
    if (!changed) return content;
    restoreLighting?.(parsed.scene);
    return `${JSON.stringify(parsed, null, 2)}\n`;
  } catch {
    return content;
  }
}

async function prepareSceneResourceContent(content: string, filePath: string, canCommit?: () => boolean, warnings?: string[]): Promise<string> {
  const opening = await prepareOpeningSceneContent(content, filePath);
  // 打开准备跨越异步边界后再次校验；发布开始或会话关闭时不能授权迟到的光照资源。
  if (canCommit && !canCommit()) return opening;
  const prepared = await prepareLightingSceneContent(opening, filePath, { projectRoot: getCurrentProjectRoot(), isAuthorizedFile: isAuthorizedAssetFile, allowMissingDisabled: Boolean(warnings) });
  if (canCommit && !canCommit()) return prepared.content;
  for (const file of prepared.files) authorizeAssetFile(file);
  if (prepared.warning) warnings?.push(prepared.warning);
  const backfilled = await backfillLegacyCompositionOriginsOnSceneLoad(prepared.content);
  if (canCommit && !canCommit()) return prepared.content;
  return backfilled;
}

function validateSaveSceneRequest(request: SaveSceneRequest): SaveSceneRequest {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new Error('保存场景请求格式不正确。');
  }

  const candidate = request as SaveSceneRequestShape;

  if (typeof candidate.suggestedName !== 'string' || typeof candidate.content !== 'string') {
    throw new Error('保存场景请求格式不正确。');
  }

  return {
    suggestedName: candidate.suggestedName,
    content: candidate.content,
  };
}

function validateLoadSceneFileRequest(request: LoadSceneFileRequest): LoadSceneFileRequest {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new Error('加载场景文件请求格式不正确。');
  }

  const candidate = request as ReadTextFileRequestShape;

  if (typeof candidate.filePath !== 'string') {
    throw new Error('加载场景文件请求格式不正确。');
  }

  const filePath = normalizeFilePath(candidate.filePath);
  if (!isSupportedSceneFilePath(filePath)) {
    throw new Error('仅支持加载 .json 场景文件。');
  }

  return { filePath };
}

function validateReadTextFileRequest(request: ReadTextFileRequest): ReadTextFileRequest {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new Error('读取文件请求格式不正确。');
  }

  const candidate = request as ReadTextFileRequestShape;

  if (typeof candidate.filePath !== 'string') {
    throw new Error('读取文件请求格式不正确。');
  }

  const filePath = normalizeFilePath(candidate.filePath);
  if (!filePath.toLowerCase().endsWith('.scene.json') || !isAuthorizedSceneFile(filePath)) {
    throw new Error('仅支持读取已授权的 .scene.json 场景文件。');
  }

  return { filePath };
}

function validateOpenRecentProjectRequest(request: OpenRecentProjectRequest): OpenRecentProjectRequest {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new Error('打开最近项目请求格式不正确。');
  }

  const candidate = request as OpenRecentProjectRequestShape;
  if (typeof candidate.projectRoot !== 'string' || !candidate.projectRoot.trim()) {
    throw new Error('打开最近项目请求格式不正确。');
  }

  return { projectRoot: normalizeFilePath(candidate.projectRoot) };
}

function validateRemoveRecentWorkspaceItemRequest(
  request: RemoveRecentWorkspaceItemRequest,
): RemoveRecentWorkspaceItemRequest {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) {
    throw new Error('移除最近记录请求格式不正确。');
  }

  const candidate = request as RemoveRecentWorkspaceItemRequestShape;
  if ((candidate.kind !== 'project' && candidate.kind !== 'scene') || typeof candidate.path !== 'string') {
    throw new Error('移除最近记录请求格式不正确。');
  }

  return {
    kind: candidate.kind,
    path: normalizeFilePath(candidate.path),
  };
}

/** 从用户明确保存或打开的场景中登记模型、生成器、环境、天空盒、脚本和 CAD 文件授权。 */
function authorizeModelAssetsFromSceneContent(content: string): void {
  try {
    const parsed = JSON.parse(content) as unknown;
    if (!isPlainObject(parsed) || !isSupportedSceneFileVersion(parsed.version) || !isPlainObject(parsed.scene)) return;

    if (isPlainObject(parsed.scene.entities)) {
      for (const entity of Object.values(parsed.scene.entities)) {
        if (!isPlainObject(entity) || !isPlainObject(entity.components)) continue;
        authorizeSceneModelAsset(entity.components.modelAsset);
        authorizeSceneModelGenerator(entity.components.modelGenerator);
        if (isPlainObject(entity.components.paintingLineGenerator)) {
          authorizeSceneModelGeneratorTarget(entity.components.paintingLineGenerator.defaultTarget);
          const skidTypeRules = entity.components.paintingLineGenerator.skidTypeRules;
          if (Array.isArray(skidTypeRules)) {
            for (const rule of skidTypeRules) {
              if (isPlainObject(rule)) authorizeSceneModelGeneratorTarget(rule.target);
            }
          }
        }
        const alarm = entity.components.alarmManager;
        if (isPlainObject(alarm)) {
          authorizeSceneModelGeneratorTarget(alarm.appearanceModel);
          if (Array.isArray(alarm.targets)) for (const slot of alarm.targets) if (isPlainObject(slot)) authorizeSceneModelGeneratorTarget(slot.model);
        }
        authorizeSceneSkyboxFile(entity.components.skybox);
        authorizeSceneClickEventBinding(entity.components.clickEventBinding);

        const cadReference = entity.components.cadReference as SceneCadReferenceShape | undefined;
        if (!isPlainObject(cadReference) || typeof cadReference.sourcePath !== 'string') continue;
        const cadPath = normalizeFilePath(cadReference.sourcePath);
        if (cadPath.toLowerCase().endsWith('.dxf')) authorizeAssetFile(cadPath);
      }
    }

    if (isPlainObject(parsed.scene.sceneSettings)) {
      if (isPlainObject(parsed.scene.sceneSettings.environment)) {
        const variants = parsed.scene.sceneSettings.environment.variants;
        if (Array.isArray(variants)) {
          for (const variant of variants) {
            if (!isPlainObject(variant) || typeof variant.sourcePath !== 'string') continue;
            authorizeSceneModelFile(variant.sourcePath);
          }
        }
      }

      authorizeSceneSkyboxFile(parsed.scene.sceneSettings.skybox);
      authorizeSceneGisAssets(parsed.scene.sceneSettings.gis);
    }
  } catch {
    // 场景内容的完整格式校验由 renderer 的 SceneSerializer 负责；这里失败时只是不额外授权资源文件。
  }
}

/** 登记场景 GIS 配置引用的受控本地离线瓦片目录、本地 tileset 目录与本地 GeoJSON 文件。 */
function authorizeSceneGisAssets(value: unknown): void {
  if (!isPlainObject(value)) return;
  const basemap = value.basemap;
  if (isPlainObject(basemap) && basemap.providerKind === 'offline-local-xyz' && typeof basemap.localRootUrl === 'string') {
    try {
      const dirPath = decodeAssetUrl(basemap.localRootUrl);
      authorizeAssetRoot(dirPath);
    } catch { /* 非 editor-asset://local/ 不予授权 */ }
  }
  if (Array.isArray(value.tilesetLayers)) {
    for (const layer of value.tilesetLayers) {
      if (!isPlainObject(layer) || layer.sourceKind !== 'local-file' || typeof layer.url !== 'string') continue;
      try {
        const filePath = decodeAssetUrl(layer.url);
        if (filePath.toLowerCase().endsWith('.json')) {
          authorizeAssetRoot(path.dirname(filePath));
          authorizeAssetFile(filePath);
        }
      } catch { /* ignore */ }
    }
  }
  if (Array.isArray(value.vectorLayers)) {
    for (const layer of value.vectorLayers) {
      if (!isPlainObject(layer) || layer.sourceKind !== 'local-file' || typeof layer.sourceUrl !== 'string') continue;
      try {
        const filePath = decodeAssetUrl(layer.sourceUrl);
        const lower = filePath.toLowerCase();
        if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
          authorizeAssetFile(filePath);
        }
      } catch { /* ignore */ }
    }
  }
}

/** 登记点击事件绑定设备类型的模型文件与缩略图；缩略图以 editor-asset://local/ URL 存储，需解码回本地路径。 */
function authorizeSceneClickEventBinding(value: unknown): void {
  if (!isPlainObject(value) || !Array.isArray(value.deviceSlots)) return;
  for (const slot of value.deviceSlots) {
    if (!isPlainObject(slot) || !isPlainObject(slot.deviceType)) continue;
    const deviceType = slot.deviceType;
    if (typeof deviceType.sourcePath === 'string') authorizeSceneModelFile(deviceType.sourcePath);
    if (typeof deviceType.thumbnailUrl !== 'string') continue;
    try {
      authorizeAssetFile(decodeAssetUrl(deviceType.thumbnailUrl));
    } catch {
      // 非 editor-asset://local/ 的缩略图 URL 不予授权。
    }
  }
}

/** 判断文件路径是否为可执行 TypeScript 模型脚本，声明文件不会获得运行时读取授权。 */
function isRuntimeModelScriptPath(filePath: string): boolean {
  const normalizedPath = filePath.toLowerCase();
  return normalizedPath.endsWith('.ts') && !normalizedPath.endsWith('.d.ts');
}

/** 登记普通模型资产及其外置 TypeScript 脚本。 */
function authorizeSceneModelAsset(value: unknown): void {
  const modelAsset = value as SceneModelAssetShape | undefined;
  if (!isPlainObject(modelAsset)) return;
  if (typeof modelAsset.sourcePath === 'string') authorizeSceneModelFile(modelAsset.sourcePath);
  if (!Array.isArray(modelAsset.scriptAssets)) return;

  for (const scriptAsset of modelAsset.scriptAssets) {
    if (!isPlainObject(scriptAsset) || typeof scriptAsset.path !== 'string') continue;
    const scriptPath = normalizeFilePath(scriptAsset.path);
    if (isRuntimeModelScriptPath(scriptPath)) authorizeAssetFile(scriptPath);
  }
}

/** 登记模型生成器默认目标和全部规则目标中的模型资产。 */
function authorizeSceneModelGenerator(value: unknown): void {
  if (!isPlainObject(value)) return;
  authorizeSceneModelGeneratorTarget(value.defaultTarget);
  if (!Array.isArray(value.rules)) return;
  for (const rule of value.rules) {
    if (isPlainObject(rule)) authorizeSceneModelGeneratorTarget(rule.target);
  }
}

/** 登记单个模型生成器 model 目标；基础 mesh 目标无需本地文件授权。 */
function authorizeSceneModelGeneratorTarget(value: unknown): void {
  if (!isPlainObject(value) || value.kind !== 'model') return;
  authorizeSceneModelAsset(value.modelAsset);
}

/** 按模型/环境允许的扩展名登记单个本地文件。 */
function authorizeSceneModelFile(value: string): void {
  const sourcePath = normalizeFilePath(value);
  const extension = sourcePath.toLowerCase();
  if (extension.endsWith('.gltf') || extension.endsWith('.glb')) authorizeAssetFile(sourcePath);
}

/** 只授权格式声明与扩展名一致的本地 HDR/EXR 天空盒文件。 */
function authorizeSceneSkyboxFile(value: unknown): void {
  if (!isPlainObject(value) || typeof value.sourcePath !== 'string') return;
  if (value.format !== 'hdr' && value.format !== 'exr') return;
  const sourcePath = normalizeFilePath(value.sourcePath);
  const expectedExtension = value.format === 'hdr' ? '.hdr' : '.exr';
  if (sourcePath.toLowerCase().endsWith(expectedExtension)) authorizeAssetFile(sourcePath);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}
