/**
 * GIS + Blender 1:1 真实地理环境建模受控 IPC 通道注册。
 *
 * 安全约束：
 * - 全部通道仅接受受信任的编辑器主窗口调用（`editorIpc`）；
 * - 工作区严格限制在当前打开工程的 `.babylon-editor/gis-modeling/` 目录内，防越界读写；
 * - 任务句柄与窗口和工程会话代次绑定，窗口关闭、切换工程或退出应用时自动终止 Blender 子进程。
 */

import { app, BrowserWindow, dialog, shell } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  GisBlenderDroneVideoRequest,
  GisBlenderDroneVideoResult,
  GisBlenderModelingProgress,
  GisBlenderModelingRunResult,
  GisBlenderOrthoCheckResult,
  GisBlenderPreviewFeedResult,
  GisBlenderSceneVectorInput,
  GisBlenderToolchainStatus,
} from '../shared/gisBlenderModelingContract.ts';
import { sanitizeGisModelingSlug } from '../shared/gisBlenderModelingContract.ts';
import { readUtf8File } from '../shared/strictUtf8.js';
import type {
  ExportGisModelingWorkspaceRequest,
  ExportGisModelingWorkspaceResult,
  ImportGisModelingGlbRequest,
  ImportGisModelingGlbResult,
  PickLocalOvertureGeoJsonResult,
  SearchGisModelingSiteResult,
  StartGisBlenderModelingRequest,
} from '../types.js';
import {
  exportGisModelingWorkspace,
  inspectGisBlenderToolchain,
  previewGisBlenderSiteFeed,
  runGisBlenderDroneVideoJob,
  runGisBlenderModelingJob,
  runGisOrthoZeroShiftCheck,
} from './gisBlenderModelingService.ts';
import { searchGisModelingSiteAnchor } from './gisBlenderTileFetcher.ts';
import { getSharedLightingBakeEngineConfigurationService } from './lightingBakeService.js';
import {
  getCurrentProjectRoot,
  getProjectSessionGeneration,
  importGisBlenderEnvironmentPackageIntoProject,
} from './projectAssetStore.js';
import { editorIpc } from './trustedEditorIpc.js';

let registered = false;
const activeJobs = new Map<string, AbortController>();

function assertPathInsideProjectGisWorkspace(projectRoot: string, candidatePath: string): string {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    throw new Error('目标路径不能为空。');
  }
  const base = path.resolve(projectRoot, '.babylon-editor', 'gis-modeling');
  const resolved = path.resolve(candidatePath);
  const rel = path.relative(base, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('目标路径超出当前工程 GIS 建模受控工作区。');
  }
  return resolved;
}

export function disposeGisBlenderModelingJobs(): void {
  for (const controller of activeJobs.values()) {
    controller.abort();
  }
  activeJobs.clear();
}

export function registerGisBlenderModelingIpc(): void {
  if (registered) return;
  registered = true;
  const userDataDir = app.getPath('userData');
  const sharedEngineConfiguration = getSharedLightingBakeEngineConfigurationService(userDataDir);

  editorIpc.handle(
    'gis-modeling:inspectToolchain',
    async (): Promise<GisBlenderToolchainStatus> => {
      return inspectGisBlenderToolchain(userDataDir, sharedEngineConfiguration);
    },
  );

  editorIpc.handle(
    'gis-modeling:searchSite',
    async (event, rawQuery: unknown): Promise<SearchGisModelingSiteResult> => {
      const controller = new AbortController();
      const onDestroyed = () => controller.abort();
      event.sender.once('destroyed', onDestroyed);
      try {
        return await searchGisModelingSiteAnchor(typeof rawQuery === 'string' ? rawQuery : '', {
          signal: controller.signal,
        });
      } finally {
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener('destroyed', onDestroyed);
        }
      }
    },
  );

  editorIpc.handle(
    'gis-modeling:pickLocalGeoJson',
    async (event): Promise<PickLocalOvertureGeoJsonResult> => {
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const dialogOpts = {
        title: '选择本地 Overture / 外部 GeoJSON 矢量文件（≤ 16 MiB）',
        properties: ['openFile'] as Array<'openFile'>,
        filters: [{ name: 'GeoJSON / JSON', extensions: ['geojson', 'json'] }],
      };
      const selection = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, input: null };
      }
      const filePath = selection.filePaths[0];
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > 16 * 1024 * 1024) {
        throw new Error('所选 GeoJSON 文件无效或超过 16 MiB 体积上限。');
      }
      const text = await readUtf8File(filePath, 'Overture/外部 GeoJSON 矢量文件');
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('所选文件不是有效的 GeoJSON 对象。');
      }
      const input: GisBlenderSceneVectorInput = {
        id: `local_ovt_${Date.now()}`,
        name: path.basename(filePath),
        crs: 'WGS84',
        geoJsonText: text,
      };
      return { canceled: false, input };
    },
  );

  editorIpc.handle(
    'gis-modeling:readWorkspaceImageDataUrl',
    async (_event, candidatePath: unknown): Promise<string | null> => {
      const projectRoot = getCurrentProjectRoot();
      if (!projectRoot || typeof candidatePath !== 'string') return null;
      const safeFile = assertPathInsideProjectGisWorkspace(projectRoot, candidatePath);
      const ext = path.extname(safeFile).toLowerCase();
      if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg') {
        throw new Error('仅支持预览 PNG/JPG 图像文件。');
      }
      const stat = await fs.lstat(safeFile).catch(() => null);
      if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > 12 * 1024 * 1024) {
        return null;
      }
      const realBase = await fs
        .realpath(path.resolve(projectRoot, '.babylon-editor', 'gis-modeling'))
        .catch(() => null);
      const realFile = await fs.realpath(safeFile).catch(() => null);
      if (!realBase || !realFile) return null;
      const realRel = path.relative(realBase, realFile);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new Error('目标图像路径超出受控工作区。');
      }
      const bytes = await fs.readFile(realFile);
      const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
      return `data:${mime};base64,${bytes.toString('base64')}`;
    },
  );

  editorIpc.handle(
    'gis-modeling:previewSiteFeed',
    async (event, rawConfig: unknown): Promise<GisBlenderPreviewFeedResult> => {
      const controller = new AbortController();
      const onDestroyed = () => controller.abort();
      event.sender.once('destroyed', onDestroyed);
      try {
        return await previewGisBlenderSiteFeed(rawConfig, {
          signal: controller.signal,
          userDataDirectory: userDataDir,
          engineConfiguration: sharedEngineConfiguration,
        });
      } finally {
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener('destroyed', onDestroyed);
        }
      }
    },
  );

  editorIpc.handle(
    'gis-modeling:startBuild',
    async (
      event,
      request: StartGisBlenderModelingRequest,
    ): Promise<GisBlenderModelingRunResult> => {
      const projectRoot = getCurrentProjectRoot();
      const generation = getProjectSessionGeneration();
      if (!projectRoot) {
        throw new Error('请先打开或选择项目目录，再执行 GIS + Blender 1:1 环境建模。');
      }
      const jobId =
        typeof request?.jobId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(request.jobId)
          ? request.jobId
          : `gis_job_${Date.now()}`;
      const key = `${event.sender.id}:${jobId}`;
      if (activeJobs.has(key)) {
        throw new Error('该 GIS 建模任务已在运行中。');
      }

      const controller = new AbortController();
      activeJobs.set(key, controller);
      const cancel = () => controller.abort();
      event.sender.once('destroyed', cancel);
      event.sender.once('render-process-gone', cancel);

      const emitProgress = (payload: GisBlenderModelingProgress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('gis-modeling:progress', payload);
        }
      };

      try {
        return await runGisBlenderModelingJob({
          jobId,
          rawConfig: request?.config,
          projectRoot,
          userDataDirectory: userDataDir,
          engineConfiguration: sharedEngineConfiguration,
          signal: controller.signal,
          isProjectCurrent: () =>
            !event.sender.isDestroyed()
            && getCurrentProjectRoot() === projectRoot
            && getProjectSessionGeneration() === generation,
          onProgress: emitProgress,
          scaffoldOnly: Boolean(request?.scaffoldOnly),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        emitProgress({
          jobId,
          phase: controller.signal.aborted ? 'cancelled' : 'error',
          progress: 0,
          message,
        });
        throw error;
      } finally {
        activeJobs.delete(key);
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener('destroyed', cancel);
          event.sender.removeListener('render-process-gone', cancel);
        }
      }
    },
  );

  editorIpc.handle('gis-modeling:cancel', (event, jobId: unknown): boolean => {
    if (typeof jobId !== 'string') return false;
    const key = `${event.sender.id}:${jobId}`;
    const controller = activeJobs.get(key);
    if (!controller) return false;
    controller.abort();
    return true;
  });

  editorIpc.handle(
    'gis-modeling:runOrthoCheck',
    async (
      _event,
      request: { renderPath: string; groundMetaPath: string },
    ): Promise<GisBlenderOrthoCheckResult> => {
      const projectRoot = getCurrentProjectRoot();
      if (!projectRoot) throw new Error('请先打开工程。');
      const renderPath = assertPathInsideProjectGisWorkspace(projectRoot, request.renderPath);
      const groundMetaPath = assertPathInsideProjectGisWorkspace(projectRoot, request.groundMetaPath);
      return runGisOrthoZeroShiftCheck({ renderPath, groundMetaPath });
    },
  );

  editorIpc.handle(
    'gis-modeling:runDroneVideo',
    async (
      event,
      request: GisBlenderDroneVideoRequest,
    ): Promise<GisBlenderDroneVideoResult> => {
      const projectRoot = getCurrentProjectRoot();
      const generation = getProjectSessionGeneration();
      if (!projectRoot) throw new Error('请先打开工程。');
      const workspaceDir = assertPathInsideProjectGisWorkspace(projectRoot, request.workspaceDir);
      const blendPath = assertPathInsideProjectGisWorkspace(projectRoot, request.blendPath);
      const jobId =
        typeof request?.jobId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(request.jobId)
          ? request.jobId
          : `gis_drone_${Date.now()}`;
      const key = `${event.sender.id}:${jobId}`;
      if (activeJobs.has(key)) {
        throw new Error('该无人机航拍任务已在运行中。');
      }
      const controller = new AbortController();
      activeJobs.set(key, controller);
      const cancel = () => controller.abort();
      event.sender.once('destroyed', cancel);
      event.sender.once('render-process-gone', cancel);

      const isCurrent = () =>
        !event.sender.isDestroyed()
        && getCurrentProjectRoot() === projectRoot
        && getProjectSessionGeneration() === generation;

      const emitProgress = (payload: GisBlenderModelingProgress) => {
        if (!isCurrent()) {
          controller.abort();
          return;
        }
        event.sender.send('gis-modeling:progress', payload);
      };

      try {
        return await runGisBlenderDroneVideoJob({
          request: {
            ...request,
            jobId,
            workspaceDir,
            blendPath,
            slug: sanitizeGisModelingSlug(request.slug),
          },
          userDataDirectory: userDataDir,
          engineConfiguration: sharedEngineConfiguration,
          signal: controller.signal,
          isProjectCurrent: isCurrent,
          onProgress: emitProgress,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!event.sender.isDestroyed()) {
          event.sender.send('gis-modeling:progress', {
            jobId,
            phase: controller.signal.aborted ? 'cancelled' : 'error',
            progress: 0,
            message,
          });
        }
        throw error;
      } finally {
        activeJobs.delete(key);
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener('destroyed', cancel);
          event.sender.removeListener('render-process-gone', cancel);
        }
      }
    },
  );

  editorIpc.handle(
    'gis-modeling:importGlbToEnvironment',
    async (_event, request: ImportGisModelingGlbRequest): Promise<ImportGisModelingGlbResult> => {
      const projectRoot = getCurrentProjectRoot();
      if (!projectRoot) throw new Error('请先打开工程。');
      const primaryGlbPath = assertPathInsideProjectGisWorkspace(projectRoot, request.primaryGlbPath);
      const nightGlbPath = request.nightGlbPath
        ? assertPathInsideProjectGisWorkspace(projectRoot, request.nightGlbPath)
        : null;
      const thumbnailPath = request.thumbnailPath
        ? assertPathInsideProjectGisWorkspace(projectRoot, request.thumbnailPath)
        : null;
      const result = await importGisBlenderEnvironmentPackageIntoProject({
        primaryGlbPath,
        nightGlbPath,
        thumbnailPath,
        displayName: request.displayName,
        slug: sanitizeGisModelingSlug(request.slug),
        projectRoot,
      });
      return {
        importedAsset: result.importedAsset,
        projectAssets: result.projectAssets,
      };
    },
  );

  editorIpc.handle(
    'gis-modeling:exportWorkspace',
    async (
      event,
      request: ExportGisModelingWorkspaceRequest,
    ): Promise<ExportGisModelingWorkspaceResult> => {
      const projectRoot = getCurrentProjectRoot();
      if (!projectRoot) throw new Error('请先打开工程。');
      const safeSource = assertPathInsideProjectGisWorkspace(projectRoot, request.workspaceDir);
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const dialogOpts = {
        title: '选择 GIS + Blender 1:1 标准项目包导出目录',
        properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
      };
      const selection = win
        ? await dialog.showOpenDialog(win, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (selection.canceled || selection.filePaths.length === 0) {
        return { canceled: true, exportedPath: null };
      }
      const exportedPath = await exportGisModelingWorkspace(
        safeSource,
        selection.filePaths[0],
        sanitizeGisModelingSlug(request.slug),
      );
      return { canceled: false, exportedPath };
    },
  );

  editorIpc.handle(
    'gis-modeling:openWorkspaceFolder',
    async (_event, workspaceDir: unknown): Promise<boolean> => {
      const projectRoot = getCurrentProjectRoot();
      if (!projectRoot || typeof workspaceDir !== 'string') return false;
      const safeDir = assertPathInsideProjectGisWorkspace(projectRoot, workspaceDir);
      const err = await shell.openPath(safeDir);
      return !err;
    },
  );
}
