import { ipcMain, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from 'electron';

const trustedWindows = new WeakMap<Electron.WebContents, { window: BrowserWindow; entryUrl: string }>();

/**
 * 未授权状态下仍必须放行的系统级 IPC 白名单：
 * 1. 商业离线授权自身管理通道；
 * 2. 主窗口关闭确认生命周期通道；
 * 3. 软件版本更新通道。
 * 其余所有业务通道一律由主进程授权守卫拦截。
 */
export const LICENSE_EXEMPT_IPC_CHANNELS: ReadonlySet<string> = new Set([
  'license:getStatus',
  'license:activate',
  'license:pickFileContent',
  'license:selectAndActivateFile',
  'license:activateFromFileContent',
  'license:deactivate',
  'editor:closeReady',
  'editor:confirmClose',
  'app-update:getState',
  'app-update:check',
  'app-update:download',
  'app-update:install',
]);

export type EditorLicenseGuard = (channel: string) => void;

const LICENSE_ERROR_CODE_PREFIX = /^\[EDITOR_LICENSE_[A-Z0-9_]+\]/;
let editorLicenseGuard: EditorLicenseGuard | null = null;

/** 注册或清除主进程授权纵深守卫；主进程启动时在注册业务 IPC 前完成挂载。 */
export function setEditorLicenseGuard(guard: EditorLicenseGuard | null): void {
  editorLicenseGuard = guard;
}

/** 查询 IPC 通道是否属于未授权放行的系统白名单。 */
export function isLicenseExemptIpcChannel(channel: string): boolean {
  return LICENSE_EXEMPT_IPC_CHANNELS.has(channel);
}

function readErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return '';
}

/** 校验当前通道是否允许在授权状态下执行；未授权时同步抛出带错误码的中文错误。 */
export function assertEditorLicenseAllowed(channel: string): void {
  if (LICENSE_EXEMPT_IPC_CHANNELS.has(channel) || !editorLicenseGuard) return;
  try {
    editorLicenseGuard(channel);
  } catch (error) {
    const message = readErrorMessage(error).trim();
    if (LICENSE_ERROR_CODE_PREFIX.test(message)) {
      throw error;
    }
    const detail = message || '当前软件尚未激活有效离线商业授权，禁止执行此操作。';
    throw new Error(`[EDITOR_LICENSE_REQUIRED] ${detail}`, { cause: error });
  }
}

/** 查询与锚点不扩大入口路径权限；开发态也不信任同源的任意页面。 */
export function isTrustedEditorUrl(value: string, entryUrl: string): boolean {
  try {
    const actual = new URL(value), expected = new URL(entryUrl);
    if (actual.username || actual.password || actual.protocol !== expected.protocol || actual.host !== expected.host) return false;
    return actual.pathname === expected.pathname
      || (expected.pathname === '/' && actual.pathname === '/index.html');
  } catch { return false; }
}

export function trustEditorWindow(window: BrowserWindow, entryUrl: string): void {
  trustedWindows.set(window.webContents, { window, entryUrl });
}

export function assertTrustedEditorSender(event: IpcMainInvokeEvent): void {
  const trusted = trustedWindows.get(event.sender);
  if (!trusted || trusted.window.isDestroyed() || event.sender.isDestroyed()
    || !event.senderFrame || event.senderFrame !== event.sender.mainFrame
    || !isTrustedEditorUrl(event.senderFrame.url, trusted.entryUrl)
    || !isTrustedEditorUrl(event.sender.getURL(), trusted.entryUrl)) {
    throw new Error('此操作只允许由可信编辑器主页面发起。');
  }
}

/** 所有桌面调用共用来源检查与主进程授权纵深守卫，业务处理器继续负责参数和任务归属校验。 */
export const editorIpc: Pick<IpcMain, 'handle' | 'removeHandler'> = {
  handle(channel, listener) {
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedEditorSender(event);
      assertEditorLicenseAllowed(channel);
      return listener(event, ...args);
    });
  },
  removeHandler(channel) { ipcMain.removeHandler(channel); },
};
