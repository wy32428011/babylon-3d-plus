import { registerSkyboxPreparationIpc } from './skyboxPreparationIpc.ts';
import { app, dialog } from 'electron';
import { editorIpc as ipcMain } from './trustedEditorIpc.js';
import { importManualRoamAvatarIntoProject } from './manualRoamAvatarStore.js';
import { importCadFileIntoProject } from './projectCadAssetStore.js';
import type { ImportManualRoamAvatarResult } from '../types.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AssetEntry,
  ImportBuiltinModelPackageRequest,
  ImportBuiltinModelPackageResult,
  ImportCadFileResult,
  ImportEnvironmentModelFileResult,
  ImportModelFolderRequest,
  ImportModelFolderResult,
  ImportSkyboxFileResult,
  ListModelPackageVariantsRequest,
  ModelPackageVariant,
} from '../types.js';
import { authorizeAssetRoot, authorizeSceneFile, encodeAssetUrl, isPathInsideAuthorizedAssetRoot } from './assetRegistry.js';
import { listModelPackageVariants, scanModelFolder, scanModelPackage } from './modelPackageScanner.js';
import {
  ensureCurrentProjectRootWithDialog,
  getCurrentProjectRoot,
  importEnvironmentModelFileIntoProject,
  importModelPackagesIntoProject,
  importSkyboxFileIntoProject,
} from './projectAssetStore.js';

function getAssetKind(filePath: string, isDirectory: boolean): AssetEntry['kind'] {
  if (isDirectory) {
    return 'folder';
  }

  const normalizedPath = filePath.toLowerCase();

  if (normalizedPath.endsWith('.scene.json')) {
    return 'scene';
  }

  const extension = path.extname(normalizedPath);

  if (extension === '.glb' || extension === '.gltf') {
    return 'model';
  }

  if (extension === '.png' || extension === '.jpg' || extension === '.jpeg' || extension === '.webp') {
    return 'texture';
  }

  return 'unknown';
}

/** 普通模型文件夹入口只允许写入模型库，环境模型必须改走单 GLB 文件入口。 */
function normalizeImportModelLibraryKind(request: ImportModelFolderRequest | undefined): 'model' {
  const libraryKind = (request as { libraryKind?: unknown } | undefined)?.libraryKind;

  if (libraryKind === 'model') return libraryKind;
  if (libraryKind === 'environment') throw new Error('环境模型请直接选择 GLB 文件导入。');

  throw new Error('请选择有效的模型资产库分类。');
}

export function registerAssetIpc(): void {
  registerSkyboxPreparationIpc();
  ipcMain.handle('assets:scan', async (): Promise<AssetEntry[]> => {
    const result = await dialog.showOpenDialog({
      title: '选择 Assets 目录',
      properties: ['openDirectory'],
    });

    const [root] = result.filePaths;

    if (result.canceled || !root) {
      return [];
    }

    authorizeAssetRoot(root);
    const entries = await fs.readdir(root, { withFileTypes: true });

    return entries.map((entry) => {
      const fullPath = path.join(root, entry.name);
      const kind = getAssetKind(fullPath, entry.isDirectory());

      if (kind === 'scene') {
        authorizeSceneFile(fullPath);
      }

      return {
        id: fullPath,
        name: entry.name,
        path: fullPath,
        sourceUrl: kind === 'model' ? encodeAssetUrl(fullPath) : '',
        kind,
      };
    });
  });

  ipcMain.handle('assets:importCadFile', async (): Promise<ImportCadFileResult> => {
    const projectRoot = await ensureCurrentProjectRootWithDialog();
    if (!projectRoot) return { canceled: true, filePath: null, sourceUrl: null, fileSizeBytes: 0 };
    const result = await dialog.showOpenDialog({
      title: '选择 CAD DXF 图纸',
      properties: ['openFile'],
      filters: [{ name: 'CAD DXF', extensions: ['dxf'] }],
    });

    const [filePath] = result.filePaths;

    if (result.canceled || !filePath) {
      return { canceled: true, filePath: null, sourceUrl: null, fileSizeBytes: 0 };
    }

    if (getCurrentProjectRoot() !== projectRoot) throw new Error('项目已切换，请在当前项目重新导入 CAD。');
    return { canceled: false, ...await importCadFileIntoProject(projectRoot, filePath) };
  });

  /** 主进程选择并持久化人物 GLB，渲染进程不能提交任意文件路径。 */
  ipcMain.handle('assets:importManualRoamAvatar', async (): Promise<ImportManualRoamAvatarResult> => {
    const projectRoot = await ensureCurrentProjectRootWithDialog();
    if (!projectRoot) return { canceled: true, projectRoot: null, importedAsset: null };
    const result = await dialog.showOpenDialog({
      title: '上传漫游人物模型', properties: ['openFile'],
      filters: [{ name: 'GLB 人物模型', extensions: ['glb'] }],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) return { canceled: true, projectRoot, importedAsset: null };
    if (getCurrentProjectRoot() !== projectRoot) throw new Error('项目已切换，请在当前项目重新上传人物。');
    const importedAsset = await importManualRoamAvatarIntoProject(projectRoot, filePath);
    return { canceled: false, projectRoot, importedAsset };
  });

  ipcMain.handle('assets:importEnvironmentModelFile', async (): Promise<ImportEnvironmentModelFileResult> => {
    const projectRoot = await ensureCurrentProjectRootWithDialog();

    if (!projectRoot) {
      return { canceled: true, filePath: null, projectRoot: null, importedAsset: null, projectAssets: [] };
    }

    const result = await dialog.showOpenDialog({
      title: '选择环境 GLB 模型',
      properties: ['openFile'],
      filters: [{ name: 'GLB 环境模型', extensions: ['glb'] }],
    });
    const [filePath] = result.filePaths;

    if (result.canceled || !filePath) {
      return { canceled: true, filePath: null, projectRoot, importedAsset: null, projectAssets: [] };
    }

    if (path.extname(filePath).toLowerCase() !== '.glb') {
      throw new Error('环境模型仅支持直接导入 .glb 文件。');
    }

    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw new Error('请选择有效的环境 GLB 文件。');
    }

    if (getCurrentProjectRoot() !== projectRoot) {
      throw new Error('项目已切换，请在当前项目重新导入环境模型。');
    }
    const { importedAsset, projectAssets } = await importEnvironmentModelFileIntoProject(filePath);
    return {
      canceled: false,
      filePath,
      projectRoot: getCurrentProjectRoot(),
      importedAsset,
      projectAssets,
    };
  });

  /** 导入单个 HDR/EXR 天空盒，文件复制与同名替换由项目存储层原子完成。 */
  ipcMain.handle('assets:importSkyboxFile', async (): Promise<ImportSkyboxFileResult> => {
    const projectRoot = await ensureCurrentProjectRootWithDialog();
    if (!projectRoot) {
      return { canceled: true, filePath: null, projectRoot: null, importedAsset: null, skyboxes: [], orphanedSkyboxes: [] };
    }

    const result = await dialog.showOpenDialog({
      title: '选择 HDR/EXR 天空盒',
      properties: ['openFile'],
      filters: [{ name: 'HDR/EXR 天空盒', extensions: ['hdr', 'exr'] }],
    });
    const [filePath] = result.filePaths;
    if (result.canceled || !filePath) {
      return { canceled: true, filePath: null, projectRoot, importedAsset: null, skyboxes: [], orphanedSkyboxes: [] };
    }

    const extension = path.extname(filePath).toLowerCase();
    if (extension !== '.hdr' && extension !== '.exr') {
      throw new Error('天空盒仅支持直接导入 .hdr 或 .exr 文件。');
    }

    if (getCurrentProjectRoot() !== projectRoot) {
      throw new Error('项目已切换，请在当前项目重新导入天空盒。');
    }
    const { importedAsset, skyboxes, orphanedSkyboxes } = await importSkyboxFileIntoProject(filePath);
    return {
      canceled: false,
      filePath,
      projectRoot: getCurrentProjectRoot(),
      importedAsset,
      skyboxes,
      orphanedSkyboxes,
    };
  });

  /** 导入普通模型文件夹；环境模型文件夹请求会在边界处被拒绝。 */
  ipcMain.handle('assets:importModelFolder', async (_event, request?: ImportModelFolderRequest): Promise<ImportModelFolderResult> => {
    const libraryKind = normalizeImportModelLibraryKind(request);
    const projectRoot = await ensureCurrentProjectRootWithDialog();

    if (!projectRoot) {
      return { canceled: true, rootPath: null, projectRoot: null, importedAssets: [], projectAssets: [], skipped: [] };
    }

    const result = await dialog.showOpenDialog({
      title: '选择模型文件夹',
      properties: ['openDirectory'],
    });

    const [rootPath] = result.filePaths;

    if (result.canceled || !rootPath) {
      return { canceled: true, rootPath: null, projectRoot, importedAssets: [], projectAssets: [], skipped: [] };
    }

    if (getCurrentProjectRoot() !== projectRoot) {
      throw new Error('项目已切换，请在当前项目重新导入模型文件夹。');
    }
    authorizeAssetRoot(rootPath);
    const { assets: scannedAssets, skipped: scanSkipped } = await scanModelFolder(rootPath);
    const { importedAssets, projectAssets, skipped: copySkipped } = await importModelPackagesIntoProject(scannedAssets, libraryKind);

    return {
      canceled: false,
      rootPath,
      projectRoot: getCurrentProjectRoot(),
      importedAssets,
      projectAssets,
      skipped: [...scanSkipped, ...copySkipped],
    };
  });

  /**
   * 导入编辑器内置模型包（随应用分发的 builtin-model-packages）到当前项目模型库。
   * 来源目录由主进程解析，不接受渲染进程任意路径。
   */
  ipcMain.handle(
    'assets:importBuiltinModelPackage',
    async (_event, request: ImportBuiltinModelPackageRequest): Promise<ImportBuiltinModelPackageResult> => {
      const emptyResult: ImportBuiltinModelPackageResult = {
        canceled: true,
        projectRoot: null,
        importedAssets: [],
        projectAssets: [],
        skipped: [],
      };
      const packageName = typeof request?.packageName === 'string' ? path.basename(request.packageName.trim()) : '';
      if (!packageName || packageName !== request?.packageName?.trim()) {
        throw new Error('内置模型包名称不合法。');
      }

      const builtinRoot = app.isPackaged
        ? path.join(process.resourcesPath, 'builtin-model-packages')
        : path.resolve('public', 'builtin-model-packages');
      const sourcePackagePath = path.join(builtinRoot, packageName);
      const stat = await fs.stat(sourcePackagePath).catch(() => null);
      if (!stat?.isDirectory()) {
        throw new Error(`未找到内置模型包：${packageName}`);
      }

      const projectRoot = await ensureCurrentProjectRootWithDialog();
      if (!projectRoot) {
        return emptyResult;
      }

      const scanned = await scanModelPackage(sourcePackagePath);
      if (!scanned.asset) {
        return {
          ...emptyResult,
          canceled: false,
          projectRoot,
          skipped: [scanned.skipped].filter((item): item is NonNullable<typeof item> => Boolean(item)),
        };
      }

      const { importedAssets, projectAssets, skipped } = await importModelPackagesIntoProject([scanned.asset], 'model');
      return {
        canceled: false,
        projectRoot: getCurrentProjectRoot(),
        importedAssets,
        projectAssets,
        skipped,
      };
    },
  );

  /** 只允许枚举已由用户选择或项目加载授权过的模型包目录。 */
  ipcMain.handle(
    'assets:listModelPackageVariants',
    async (_event, request: ListModelPackageVariantsRequest): Promise<ModelPackageVariant[]> => {
      const packagePath = path.resolve(request.packagePath);
      if (!isPathInsideAuthorizedAssetRoot(packagePath)) {
        throw new Error('模型包目录未经过当前会话授权，拒绝枚举。');
      }
      const stat = await fs.stat(packagePath);

      if (!stat.isDirectory()) {
        throw new Error('请选择有效的模型包目录。');
      }

      return listModelPackageVariants(packagePath);
    },
  );
}
