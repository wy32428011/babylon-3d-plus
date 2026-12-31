import { dialog, type BrowserWindow } from 'electron';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  EDITOR_LICENSE_IPC_CHANNELS,
  EDITOR_LICENSE_MAX_BYTES,
  isAllowedEditorLicenseFileName,
  type EditorLicenseActivateFromFileRequest,
  type EditorLicenseActivateRequest,
  type EditorLicenseActivateResult,
  type EditorLicenseDeactivateResult,
  type EditorLicensePickFileResult,
  type EditorLicenseStatusSnapshot,
} from '../shared/editorLicense.ts';
import {
  decodeValidatedLicenseFileBytes,
  type EditorLicenseService,
} from '../license/editorLicenseService.ts';
import { editorIpc } from './trustedEditorIpc.ts';

export interface RegisterLicenseIpcOptions {
  service: EditorLicenseService;
  getMainWindow: () => BrowserWindow | null;
}

interface ActivateRequestShape {
  licenseKey?: unknown;
}

interface ActivateFromFileContentShape {
  fileName?: unknown;
  content?: unknown;
}

async function pickLicenseFilePath(mainWindow: BrowserWindow | null): Promise<string | null> {
  const dialogOptions: Electron.OpenDialogOptions = {
    title: '选择离线授权文件',
    properties: ['openFile'],
    filters: [{ name: '离线授权文件 (*.lic, *.txt)', extensions: ['lic', 'txt'] }],
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

function readAndValidateSelectedFile(filePath: string):
  | { ok: true; fileName: string; bytes: Uint8Array; text: string }
  | {
      ok: false;
      fileName: string;
      errorCode: 'EDITOR_LICENSE_FILE_INVALID' | 'EDITOR_LICENSE_FILE_TOO_LARGE';
      errorMessage: string;
    } {
  const fileName = path.basename(filePath);
  if (!isAllowedEditorLicenseFileName(fileName)) {
    return {
      ok: false,
      fileName,
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '仅支持导入 .lic 或 .txt 离线授权文件。',
    };
  }
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      return {
        ok: false,
        fileName,
        errorCode: 'EDITOR_LICENSE_FILE_INVALID',
        errorMessage: '所选路径不是有效文件。',
      };
    }
    if (stat.size > EDITOR_LICENSE_MAX_BYTES) {
      return {
        ok: false,
        fileName,
        errorCode: 'EDITOR_LICENSE_FILE_TOO_LARGE',
        errorMessage: '授权文件大小不能超过 64KB。',
      };
    }
    const bytes = readFileSync(filePath);
    const decoded = decodeValidatedLicenseFileBytes(fileName, bytes);
    if (!decoded.ok) {
      return {
        ok: false,
        fileName,
        errorCode:
          decoded.errorCode === 'EDITOR_LICENSE_FILE_TOO_LARGE'
            ? 'EDITOR_LICENSE_FILE_TOO_LARGE'
            : 'EDITOR_LICENSE_FILE_INVALID',
        errorMessage: decoded.errorMessage,
      };
    }
    return { ok: true, fileName, bytes, text: decoded.text };
  } catch {
    return {
      ok: false,
      fileName,
      errorCode: 'EDITOR_LICENSE_FILE_INVALID',
      errorMessage: '读取离线授权文件失败，请确认文件可读后重试。',
    };
  }
}

/**
 * 注册离线商业授权受控 IPC 通道，并在授权状态变化时向主窗口广播 license:statusChanged。
 */
export function registerLicenseIpc(options: RegisterLicenseIpcOptions): () => void {
  const { service, getMainWindow } = options;

  const unsubscribe = service.subscribe((snapshot: EditorLicenseStatusSnapshot) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send(EDITOR_LICENSE_IPC_CHANNELS.statusChanged, snapshot);
  });

  editorIpc.handle(EDITOR_LICENSE_IPC_CHANNELS.getStatus, (): EditorLicenseStatusSnapshot => {
    return service.getStatus();
  });

  editorIpc.handle(
    EDITOR_LICENSE_IPC_CHANNELS.activate,
    (_event, request?: EditorLicenseActivateRequest): EditorLicenseActivateResult => {
      const shape = (request ?? {}) as ActivateRequestShape;
      const licenseKey = typeof shape.licenseKey === 'string' ? shape.licenseKey : '';
      return service.activate(licenseKey);
    },
  );

  editorIpc.handle(
    EDITOR_LICENSE_IPC_CHANNELS.pickFileContent,
    async (): Promise<EditorLicensePickFileResult> => {
      const selectedPath = await pickLicenseFilePath(getMainWindow());
      if (!selectedPath) {
        return {
          canceled: true,
          fileName: null,
          content: null,
          errorCode: null,
          errorMessage: null,
        };
      }
      const validated = readAndValidateSelectedFile(selectedPath);
      if (!validated.ok) {
        return {
          canceled: false,
          fileName: validated.fileName,
          content: null,
          errorCode: validated.errorCode,
          errorMessage: validated.errorMessage,
        };
      }
      return {
        canceled: false,
        fileName: validated.fileName,
        content: validated.text,
        errorCode: null,
        errorMessage: null,
      };
    },
  );

  editorIpc.handle(
    EDITOR_LICENSE_IPC_CHANNELS.selectAndActivateFile,
    async (): Promise<EditorLicenseActivateResult> => {
      const selectedPath = await pickLicenseFilePath(getMainWindow());
      if (!selectedPath) {
        return {
          ok: false,
          canceled: true,
          errorCode: null,
          errorMessage: null,
          status: service.getStatus(),
        };
      }
      const validated = readAndValidateSelectedFile(selectedPath);
      if (!validated.ok) {
        return {
          ok: false,
          canceled: false,
          errorCode: validated.errorCode,
          errorMessage: validated.errorMessage,
          status: service.getStatus(),
        };
      }
      return service.activateFromFileBytes(validated.fileName, validated.bytes);
    },
  );

  editorIpc.handle(
    EDITOR_LICENSE_IPC_CHANNELS.activateFromFileContent,
    (_event, request?: EditorLicenseActivateFromFileRequest): EditorLicenseActivateResult => {
      const shape = (request ?? {}) as ActivateFromFileContentShape;
      const fileName = typeof shape.fileName === 'string' ? shape.fileName : '';
      const content = typeof shape.content === 'string' ? shape.content : '';
      return service.activateFromFileContent(fileName, content);
    },
  );

  editorIpc.handle(EDITOR_LICENSE_IPC_CHANNELS.deactivate, (): EditorLicenseDeactivateResult => {
    return service.deactivate();
  });

  return () => {
    unsubscribe();
    editorIpc.removeHandler(EDITOR_LICENSE_IPC_CHANNELS.getStatus);
    editorIpc.removeHandler(EDITOR_LICENSE_IPC_CHANNELS.activate);
    editorIpc.removeHandler(EDITOR_LICENSE_IPC_CHANNELS.pickFileContent);
    editorIpc.removeHandler(EDITOR_LICENSE_IPC_CHANNELS.selectAndActivateFile);
    editorIpc.removeHandler(EDITOR_LICENSE_IPC_CHANNELS.activateFromFileContent);
    editorIpc.removeHandler(EDITOR_LICENSE_IPC_CHANNELS.deactivate);
  };
}
