import { app, dialog, shell, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { editorIpc as ipcMain } from './trustedEditorIpc.js';
import { assertTrustedRendererSender } from './deploymentSharedIpc.ts';
import { isPlainRecord } from './ipcSharedUtils.ts';
import { isAuthorizedAssetFile } from './assetRegistry.js';
import { createUe5EngineConfigurationService, type Ue5EngineConfigurationService } from './ue5EngineConfiguration.ts';
import { exportUe5SceneBundle } from './ue5BundleExportService.ts';
import type {
  Ue5BundleExportFormat,
  Ue5BundleExportRequest,
  Ue5BundleExportResult,
  Ue5EngineConfiguration,
  Ue5EngineStatus,
} from '../shared/ue5SceneBundleContract.ts';

export type { Ue5BundleExportFormat, Ue5BundleExportRequest, Ue5BundleExportResult };

const CHANNEL_EXPORT_START = 'ue5-export:start';
const CHANNEL_EXPORT_CANCEL = 'ue5-export:cancel';
const CHANNEL_EXPORT_PROGRESS = 'ue5-export:progress';
const CHANNEL_EXPORT_REVEAL = 'ue5-export:reveal';
const CHANNEL_ENGINE_CONFIG = 'ue5-engine:configuration';
const CHANNEL_ENGINE_SAVE = 'ue5-engine:saveConfiguration';
const CHANNEL_ENGINE_CHOOSE = 'ue5-engine:choosePath';
const CHANNEL_ENGINE_DETECT = 'ue5-engine:detectPath';

const activeTasks = new Map<number, { requestId: string; controller: AbortController }>();
const completedExports = new Map<number, Map<string, string>>();
let engineConfigService: Ue5EngineConfigurationService | null = null;

function getEngineConfigService(): Ue5EngineConfigurationService {
  engineConfigService ??= createUe5EngineConfigurationService({
    userDataDirectory: app.getPath('userData'),
  });
  return engineConfigService;
}

function sanitizeSafeName(raw: string): string {
  const cleaned = raw.trim().replace(/[<>:"/\\|?*]+/g, '_').replace(/[. ]+$/g, '').slice(0, 80);
  return cleaned || 'scene';
}

export function registerUe5ExportIpc(): void {
  ipcMain.handle(CHANNEL_EXPORT_START, handleStartUe5Export);
  ipcMain.handle(CHANNEL_EXPORT_CANCEL, handleCancelUe5Export);
  ipcMain.handle(CHANNEL_EXPORT_REVEAL, handleRevealUe5Export);
  ipcMain.handle(CHANNEL_ENGINE_CONFIG, (event): Promise<Ue5EngineConfiguration> => {
    assertTrustedRendererSender(event, '读取 UE5 引擎配置');
    return getEngineConfigService().getConfiguration();
  });
  ipcMain.handle(CHANNEL_ENGINE_SAVE, (event, candidate: string | null): Promise<Ue5EngineConfiguration> => {
    assertTrustedRendererSender(event, '保存 UE5 引擎配置');
    return getEngineConfigService().saveConfiguration(candidate);
  });
  ipcMain.handle(CHANNEL_ENGINE_DETECT, (event, candidate: string): Promise<Ue5EngineStatus> => {
    assertTrustedRendererSender(event, '检测 UE5 引擎路径');
    return getEngineConfigService().detectPath(candidate);
  });
  ipcMain.handle(CHANNEL_ENGINE_CHOOSE, async (event): Promise<string | null> => {
    const { ownerWindow } = assertTrustedRendererSender(event, '选择 UE5 引擎路径');
    const picked = await dialog.showOpenDialog(ownerWindow, {
      title: '选择 UnrealEditor-Cmd 可执行文件（UE 5.4+）',
      properties: ['openFile'],
      filters: process.platform === 'win32'
        ? [{ name: 'UnrealEditor-Cmd', extensions: ['exe'] }]
        : undefined,
    });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });
}

export function disposeAllUe5ExportTasks(): void {
  for (const task of activeTasks.values()) task.controller.abort();
  activeTasks.clear();
  completedExports.clear();
  for (const channel of [
    CHANNEL_EXPORT_START,
    CHANNEL_EXPORT_CANCEL,
    CHANNEL_EXPORT_REVEAL,
    CHANNEL_ENGINE_CONFIG,
    CHANNEL_ENGINE_SAVE,
    CHANNEL_ENGINE_CHOOSE,
    CHANNEL_ENGINE_DETECT,
  ]) {
    ipcMain.removeHandler(channel);
  }
}

async function handleStartUe5Export(
  event: IpcMainInvokeEvent,
  rawRequest: Ue5BundleExportRequest,
): Promise<Ue5BundleExportResult> {
  const { sender, ownerWindow } = assertTrustedRendererSender(event, 'UE5 场景包导出');
  if (!isPlainRecord(rawRequest) || typeof rawRequest.requestId !== 'string' || !rawRequest.requestId.trim()) {
    throw new Error('UE5 场景包导出请求无效。');
  }
  const format: Ue5BundleExportFormat = rawRequest.format === 'zip' ? 'zip' : 'directory';
  const suggestedName = sanitizeSafeName(typeof rawRequest.suggestedName === 'string' ? rawRequest.suggestedName : 'scene');
  const sceneContent = typeof rawRequest.sceneContent === 'string' ? rawRequest.sceneContent : '';
  if (!sceneContent) throw new Error('场景内容不能为空。');

  if (activeTasks.has(sender.id)) {
    throw new Error('当前窗口已有 UE5 场景包导出任务正在执行。');
  }

  const controller = new AbortController();
  activeTasks.set(sender.id, { requestId: rawRequest.requestId, controller });

  try {
    let targetPath: string | null = null;
    if (format === 'directory') {
      const picked = await dialog.showOpenDialog(ownerWindow, {
        title: '选择 UE5 Scene Bundle 输出父目录',
        buttonLabel: '选择目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return { requestId: rawRequest.requestId, canceled: true, format, outputPath: null, assetCount: 0, totalBytes: 0, warnings: [] };
      }
      targetPath = path.join(picked.filePaths[0], `${suggestedName}-ue5-bundle`);
    } else {
      const picked = await dialog.showSaveDialog(ownerWindow, {
        title: '保存 UE5 Scene Bundle ZIP',
        defaultPath: `${suggestedName}-ue5-bundle.zip`,
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      });
      if (picked.canceled || !picked.filePath) {
        return { requestId: rawRequest.requestId, canceled: true, format, outputPath: null, assetCount: 0, totalBytes: 0, warnings: [] };
      }
      targetPath = picked.filePath.toLowerCase().endsWith('.zip') ? picked.filePath : `${picked.filePath}.zip`;
    }

    const result = await exportUe5SceneBundle({
      sceneContent,
      bundleName: suggestedName,
      outputPath: targetPath,
      format,
      signal: controller.signal,
      isAllowedSourceFile: isAuthorizedAssetFile,
      ...(typeof rawRequest.signalingUrl === 'string' && rawRequest.signalingUrl.trim()
        ? {
            pixelStreaming: {
              signalingUrl: rawRequest.signalingUrl.trim(),
              streamId: suggestedName,
              fallbackBabylonUrl: typeof rawRequest.fallbackBabylonUrl === 'string' ? rawRequest.fallbackBabylonUrl.trim() : './index.html',
              fallbackTimeoutMs: 6000,
              autoFallbackOnCapacityFull: true,
            },
          }
        : {}),
      onProgress: (detail, percent) => {
        if (!sender.isDestroyed()) {
          sender.send(CHANNEL_EXPORT_PROGRESS, {
            requestId: rawRequest.requestId,
            detail,
            percent,
          });
        }
      },
    });

    rememberCompleted(sender, rawRequest.requestId, result.outputPath);
    return {
      requestId: rawRequest.requestId,
      canceled: false,
      format,
      outputPath: result.outputPath,
      assetCount: result.assetCount,
      totalBytes: result.totalBytes,
      warnings: result.warnings,
    };
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return { requestId: rawRequest.requestId, canceled: true, format, outputPath: null, assetCount: 0, totalBytes: 0, warnings: [] };
    }
    throw error;
  } finally {
    if (activeTasks.get(sender.id)?.requestId === rawRequest.requestId) {
      activeTasks.delete(sender.id);
    }
  }
}

function handleCancelUe5Export(event: IpcMainInvokeEvent, request: { requestId?: string }): boolean {
  const { sender } = assertTrustedRendererSender(event, '取消 UE5 场景包导出');
  const task = activeTasks.get(sender.id);
  if (!task || !request?.requestId || task.requestId !== request.requestId) return false;
  task.controller.abort();
  return true;
}

async function handleRevealUe5Export(event: IpcMainInvokeEvent, request: { requestId?: string }): Promise<void> {
  const { sender } = assertTrustedRendererSender(event, '定位 UE5 场景包');
  const outputPath = request?.requestId ? completedExports.get(sender.id)?.get(request.requestId) : undefined;
  if (!outputPath) throw new Error('只能定位当前窗口已完成的 UE5 导出结果。');
  const stat = await fs.lstat(outputPath);
  if (stat.isSymbolicLink()) throw new Error('拒绝定位符号链接目标。');
  shell.showItemInFolder(outputPath);
}

function rememberCompleted(sender: WebContents, requestId: string, outputPath: string): void {
  let map = completedExports.get(sender.id);
  if (!map) {
    map = new Map();
    completedExports.set(sender.id, map);
  }
  map.set(requestId, outputPath);
}
