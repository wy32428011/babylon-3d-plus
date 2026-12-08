import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  scanSafeSourceRoot,
  toDeploymentPath,
  type DeploymentCopyFile,
} from './deploymentExportFileSystem.ts';

export type TrustedRendererSender = {
  sender: WebContents;
  ownerWindow: BrowserWindow;
};

/** 校验 IPC sender 来自主窗口 main frame，并限制为当前开发或生产 renderer URL。 */
export function assertTrustedRendererSender(
  event: IpcMainInvokeEvent,
  label: string,
): TrustedRendererSender {
  const sender = event.sender;
  const ownerWindow = BrowserWindow.fromWebContents(sender);
  if (!ownerWindow || ownerWindow.isDestroyed() || sender.isDestroyed()) {
    throw new Error(`${label} sender 无效。`);
  }
  if (!event.senderFrame || event.senderFrame !== sender.mainFrame) {
    throw new Error(`${label}只能由主 frame 发起。`);
  }
  if (!isAllowedRendererUrl(sender.getURL())) {
    throw new Error(`${label}来自未授权的 renderer URL。`);
  }
  return { sender, ownerWindow };
}

/** 判断 renderer URL 是否精确属于当前 Vite 入口或打包后的 dist/index.html。 */
export function isAllowedRendererUrl(rendererUrl: string): boolean {
  try {
    const url = new URL(rendererUrl);
    url.hash = '';
    url.search = '';
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) {
      const allowed = new URL(devServerUrl);
      allowed.hash = '';
      allowed.search = '';
      return url.origin === allowed.origin && url.pathname === allowed.pathname;
    }
    return url.href === pathToFileURL(path.join(app.getAppPath(), 'dist', 'index.html')).href;
  } catch {
    return false;
  }
}

/** 按开发态和安装态约定解析只读 Viewer 模板目录。 */
export function resolveViewerTemplateRoot(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'export-viewer')
    : path.join(app.getAppPath(), 'dist-viewer-template');
}

/** 安全扫描 Viewer 模板并排除由主进程重新生成的配置文件。 */
export async function createViewerTemplateCopyPlan(
  templateRoot: string,
  forbiddenOutputPaths: string[],
  generatedPaths: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<DeploymentCopyFile[]> {
  const templateFiles = await scanSafeSourceRoot(templateRoot, null, forbiddenOutputPaths, signal);
  const plans: DeploymentCopyFile[] = [];
  for (const file of templateFiles) {
    const relativePath = toDeploymentPath(file.relativePath);
    if (generatedPaths.has(relativePath)) continue;
    if (relativePath === 'project/assets' || relativePath.startsWith('project/assets/')) {
      throw new Error('Viewer 模板不能预置 project/assets 文件。');
    }
    plans.push({ ...file, destinationRelativePath: relativePath, kind: 'asset' });
  }
  return plans;
}

/** 在创建 staging 前检查模板与场景资产的目标路径不会碰撞。 */
export function assertNoCopyPlanCollisions(
  templateFiles: readonly DeploymentCopyFile[],
  assetFiles: readonly DeploymentCopyFile[],
  conflictPrefix: string,
): void {
  const destinations = new Set<string>();
  for (const file of [...templateFiles, ...assetFiles]) {
    const key = toDeploymentPath(file.destinationRelativePath).toLowerCase();
    if (destinations.has(key)) throw new Error(`${conflictPrefix}：${file.destinationRelativePath}`);
    destinations.add(key);
  }
}
