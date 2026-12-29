import { dialog, type BrowserWindow } from 'electron';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { AgentConfirmationService } from '../editor-agent/agentConfirmationService.ts';
import { AgentKnowledgeBase } from '../editor-agent/agentKnowledgeBase.ts';
import {
  decodeValidatedAgentLicenseFileBytes,
  type AgentLicenseService,
} from '../editor-agent/agentLicenseService.ts';
import type { AgentSafeStorageCipher } from '../editor-agent/agentLicenseStore.ts';
import { AgentModelConfigStore } from '../editor-agent/agentModelConfigStore.ts';
import { AgentOrchestratorService } from '../editor-agent/agentOrchestratorService.ts';
import { readAndValidateReferenceSceneFile } from '../editor-agent/referenceSceneFileValidator.ts';
import {
  EDITOR_AGENT_IPC_CHANNELS,
  EDITOR_AGENT_LICENSE_MAX_BYTES,
  isAllowedEditorAgentLicenseFileName,
  type EditorAgentAppendExecutionResultRequest,
  type EditorAgentCancelChatStreamRequest,
  type EditorAgentCancelConfirmationRequest,
  type EditorAgentCancelConfirmationResult,
  type EditorAgentChatMessage,
  type EditorAgentConsumeConfirmationRequest,
  type EditorAgentConsumeConfirmationResult,
  type EditorAgentCreateSessionRequest,
  type EditorAgentDeleteSessionRequest,
  type EditorAgentGetSessionRequest,
  type EditorAgentIssueConfirmationRequest,
  type EditorAgentIssueConfirmationResult,
  type EditorAgentKnowledgeListDocsRequest,
  type EditorAgentKnowledgeListDocsResult,
  type EditorAgentKnowledgeSearchRequest,
  type EditorAgentKnowledgeSearchResult,
  type EditorAgentPrivateKnowledgeDocDeleteRequest,
  type EditorAgentPrivateKnowledgeDocSaveRequest,
  type EditorAgentPrivateKnowledgeDocSaveResult,
  type EditorAgentLicenseActivateFromFileRequest,
  type EditorAgentLicenseActivateRequest,
  type EditorAgentLicenseActivateResult,
  type EditorAgentLicenseDeactivateResult,
  type EditorAgentLicensePickFileResult,
  type EditorAgentLicenseStatusSnapshot,
  type EditorAgentModelConfigSaveRequest,
  type EditorAgentModelConfigSaveResult,
  type EditorAgentModelConfigSnapshot,
  type EditorAgentModelConfigTestRequest,
  type EditorAgentModelConfigTestResult,
  type EditorAgentPickReferenceSceneFileResult,
  type EditorAgentRegisterRendererToolsRequest,
  type EditorAgentRendererToolInvokeRequest,
  type EditorAgentRendererToolInvokeResponse,
  type EditorAgentRunCopilotWorkflowRequest,
  type EditorAgentSendChatStreamRequest,
  type EditorAgentSendChatStreamResult,
  type EditorAgentSessionDetail,
  type EditorAgentSessionSummary,
  type EditorAgentStreamEvent,
} from '../shared/editorAgent.ts';
import { editorIpc } from './trustedEditorIpc.ts';

export interface EditorAgentRuntimeBundle {
  licenseService: AgentLicenseService;
  modelConfigStore: AgentModelConfigStore;
  knowledgeBase: AgentKnowledgeBase;
  confirmationService: AgentConfirmationService;
  orchestratorService: AgentOrchestratorService;
}

export interface CreateEditorAgentRuntimeOptions {
  userDataDir: string;
  safeStorage?: AgentSafeStorageCipher | null;
  licenseService: AgentLicenseService;
}

export interface RegisterEditorAgentIpcOptions {
  runtime: EditorAgentRuntimeBundle;
  getMainWindow: () => BrowserWindow | null;
}

export function createEditorAgentRuntime(
  options: CreateEditorAgentRuntimeOptions,
): EditorAgentRuntimeBundle {
  const modelConfigStore = new AgentModelConfigStore({
    userDataDir: options.userDataDir,
    safeStorage: options.safeStorage,
  });
  const knowledgeBase = new AgentKnowledgeBase(options.licenseService, {
    userDataDir: options.userDataDir,
    modelConfigStore,
  });
  const confirmationService = new AgentConfirmationService({
    licenseService: options.licenseService,
  });
  const orchestratorService = new AgentOrchestratorService({
    userDataDir: options.userDataDir,
    licenseService: options.licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
  });
  return {
    licenseService: options.licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
    orchestratorService,
  };
}

async function pickAgentLicenseFilePath(mainWindow: BrowserWindow | null): Promise<string | null> {
  const dialogOptions: Electron.OpenDialogOptions = {
    title: '选择 3D 编辑器智能体离线授权文件',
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

async function pickReferenceSceneFilePath(mainWindow: BrowserWindow | null): Promise<string | null> {
  const dialogOptions: Electron.OpenDialogOptions = {
    title: '选择 CAD 参考样板场景文件 (.scene.json)',
    properties: ['openFile'],
    filters: [{ name: '场景样板文件 (*.scene.json, *.json)', extensions: ['json'] }],
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
}

function readAndValidateSelectedAgentLicenseFile(filePath: string):
  | { ok: true; fileName: string; bytes: Uint8Array; text: string }
  | {
      ok: false;
      fileName: string;
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID' | 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE';
      errorMessage: string;
    } {
  const fileName = path.basename(filePath);
  if (!isAllowedEditorAgentLicenseFileName(fileName)) {
    return {
      ok: false,
      fileName,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '仅支持导入 .lic 或 .txt 智能体离线授权文件。',
    };
  }
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      return {
        ok: false,
        fileName,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
        errorMessage: '所选路径不是有效文件。',
      };
    }
    if (stat.size > EDITOR_AGENT_LICENSE_MAX_BYTES) {
      return {
        ok: false,
        fileName,
        errorCode: 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE',
        errorMessage: '智能体授权文件大小不能超过 64KB。',
      };
    }
    const bytes = readFileSync(filePath);
    const decoded = decodeValidatedAgentLicenseFileBytes(fileName, bytes);
    if (!decoded.ok) {
      return {
        ok: false,
        fileName,
        errorCode:
          decoded.errorCode === 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE'
            ? 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE'
            : 'EDITOR_AGENT_LICENSE_FILE_INVALID',
        errorMessage: decoded.errorMessage,
      };
    }
    return { ok: true, fileName, bytes, text: decoded.text };
  } catch {
    return {
      ok: false,
      fileName,
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '读取智能体离线授权文件失败，请确认文件可读后重试。',
    };
  }
}

/**
 * 注册 3D 编辑器智能体全部受控 IPC 通道：
 * - 所有通道均经由 trustedEditorIpc 校验可信主窗口来源与基础编辑器商业授权；
 * - 所有非授权管理的智能体业务通道均在主进程严格门控于有效智能体授权（zending-3d-editor-agent）与对应功能码。
 */
export function registerEditorAgentIpc(options: RegisterEditorAgentIpcOptions): () => void {
  const { runtime, getMainWindow } = options;
  const {
    licenseService,
    modelConfigStore,
    knowledgeBase,
    confirmationService,
    orchestratorService,
  } = runtime;

  const sendToMainWindow = (channel: string, payload: unknown): boolean => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
      return false;
    }
    window.webContents.send(channel, payload);
    return true;
  };

  orchestratorService.setStreamEventHandler((event: EditorAgentStreamEvent) => {
    sendToMainWindow(EDITOR_AGENT_IPC_CHANNELS.chatStreamEvent, event);
  });

  orchestratorService.setRendererToolDispatcher(
    (request: EditorAgentRendererToolInvokeRequest): boolean => {
      return sendToMainWindow(EDITOR_AGENT_IPC_CHANNELS.toolInvokeRequest, request);
    },
  );

  const unsubscribeLicense = licenseService.subscribe(
    (snapshot: EditorAgentLicenseStatusSnapshot) => {
      sendToMainWindow(EDITOR_AGENT_IPC_CHANNELS.licenseStatusChanged, snapshot);
    },
  );

  const registeredChannels: string[] = [];
  const registerHandle = <TArgs extends unknown[], TResult>(
    channel: string,
    handler: (event: Electron.IpcMainInvokeEvent, ...args: TArgs) => TResult,
  ): void => {
    registeredChannels.push(channel);
    editorIpc.handle(channel, (event, ...args) => handler(event, ...(args as TArgs)));
  };

  // 1. 智能体离线商业授权管理通道
  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.getLicenseStatus,
    (): EditorAgentLicenseStatusSnapshot => licenseService.getStatus(),
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.activateLicense,
    (_event, request?: EditorAgentLicenseActivateRequest): EditorAgentLicenseActivateResult => {
      const licenseKey = typeof request?.licenseKey === 'string' ? request.licenseKey : '';
      return licenseService.activate(licenseKey);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.pickLicenseFileContent,
    async (): Promise<EditorAgentLicensePickFileResult> => {
      const selectedPath = await pickAgentLicenseFilePath(getMainWindow());
      if (!selectedPath) {
        return {
          canceled: true,
          fileName: null,
          content: null,
          errorCode: null,
          errorMessage: null,
        };
      }
      const validated = readAndValidateSelectedAgentLicenseFile(selectedPath);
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

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.selectAndActivateLicenseFile,
    async (): Promise<EditorAgentLicenseActivateResult> => {
      const selectedPath = await pickAgentLicenseFilePath(getMainWindow());
      if (!selectedPath) {
        return {
          ok: false,
          canceled: true,
          errorCode: null,
          errorMessage: null,
          status: licenseService.getStatus(),
        };
      }
      const validated = readAndValidateSelectedAgentLicenseFile(selectedPath);
      if (!validated.ok) {
        return {
          ok: false,
          canceled: false,
          errorCode: validated.errorCode,
          errorMessage: validated.errorMessage,
          status: licenseService.getStatus(),
        };
      }
      return licenseService.activateFromFileBytes(validated.fileName, validated.bytes);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.activateLicenseFromFileContent,
    (
      _event,
      request?: EditorAgentLicenseActivateFromFileRequest,
    ): EditorAgentLicenseActivateResult => {
      const fileName = typeof request?.fileName === 'string' ? request.fileName : '';
      const content = typeof request?.content === 'string' ? request.content : '';
      return licenseService.activateFromFileContent(fileName, content);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.deactivateLicense,
    (): EditorAgentLicenseDeactivateResult => licenseService.deactivate(),
  );

  // 2. OpenAI 兼容模型配置通道（门控：智能体已授权 + agent.chat）
  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.getModelConfig,
    (): EditorAgentModelConfigSnapshot => {
      licenseService.assertFeatures(['agent.chat']);
      return modelConfigStore.getSnapshot();
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.saveModelConfig,
    (_event, request: EditorAgentModelConfigSaveRequest): EditorAgentModelConfigSaveResult => {
      licenseService.assertFeatures(['agent.chat']);
      return modelConfigStore.saveConfig(request ?? ({} as EditorAgentModelConfigSaveRequest));
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.testModelConfig,
    async (
      _event,
      request?: EditorAgentModelConfigTestRequest,
    ): Promise<EditorAgentModelConfigTestResult> => {
      licenseService.assertFeatures(['agent.chat']);
      return modelConfigStore.testConnection(request ?? {});
    },
  );

  // 3. 双层领域知识库检索与私有知识台账管理通道（门控：智能体已授权 + agent.knowledge）
  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.searchKnowledge,
    async (
      _event,
      request: EditorAgentKnowledgeSearchRequest,
    ): Promise<EditorAgentKnowledgeSearchResult> => {
      return knowledgeBase.searchHybrid(request ?? { query: '' });
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.listKnowledgeDocs,
    (_event, request?: EditorAgentKnowledgeListDocsRequest): EditorAgentKnowledgeListDocsResult => {
      return knowledgeBase.listDocs(request ?? {});
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.saveKnowledgeDoc,
    async (
      _event,
      request: EditorAgentPrivateKnowledgeDocSaveRequest,
    ): Promise<EditorAgentPrivateKnowledgeDocSaveResult> => {
      return knowledgeBase.savePrivateDoc(
        request ?? ({} as EditorAgentPrivateKnowledgeDocSaveRequest),
      );
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.deleteKnowledgeDoc,
    (_event, request: EditorAgentPrivateKnowledgeDocDeleteRequest): boolean => {
      const docId = typeof request?.docId === 'string' ? request.docId : '';
      return knowledgeBase.deletePrivateDoc(docId);
    },
  );

  // 4. 会话管理与流式对话/快捷工作流编排通道
  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.listSessions,
    (): EditorAgentSessionSummary[] => orchestratorService.listSessions(),
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.getSession,
    (_event, request: EditorAgentGetSessionRequest): EditorAgentSessionDetail | null => {
      const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : '';
      return orchestratorService.getSession(sessionId);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.createSession,
    (_event, request?: EditorAgentCreateSessionRequest): EditorAgentSessionDetail => {
      return orchestratorService.createSession(request?.title);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.deleteSession,
    (_event, request: EditorAgentDeleteSessionRequest): boolean => {
      const sessionId = typeof request?.sessionId === 'string' ? request.sessionId : '';
      return orchestratorService.deleteSession(sessionId);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.appendExecutionResult,
    (_event, request: EditorAgentAppendExecutionResultRequest): EditorAgentChatMessage | null => {
      return orchestratorService.appendExecutionResult(request);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.sendChatStream,
    (_event, request: EditorAgentSendChatStreamRequest): EditorAgentSendChatStreamResult => {
      return orchestratorService.sendChatStream(request);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.cancelChatStream,
    (_event, request: EditorAgentCancelChatStreamRequest): boolean => {
      licenseService.assertLicensed();
      const streamId = typeof request?.streamId === 'string' ? request.streamId : '';
      return orchestratorService.cancelStream(streamId);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.runCopilotWorkflow,
    (_event, request: EditorAgentRunCopilotWorkflowRequest): EditorAgentSendChatStreamResult => {
      return orchestratorService.runCopilotWorkflow(request);
    },
  );

  // 5. Renderer 工具桥与 L2 一次性 confirmToken 确认执行通道
  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.registerRendererTools,
    (_event, request: EditorAgentRegisterRendererToolsRequest): boolean => {
      orchestratorService.registerRendererTools(
        Array.isArray(request?.tools) ? request.tools : [],
      );
      return true;
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.toolInvokeResponse,
    (_event, response: EditorAgentRendererToolInvokeResponse): boolean => {
      licenseService.assertLicensed();
      return orchestratorService.handleRendererToolResponse(response);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.issueConfirmation,
    (_event, request: EditorAgentIssueConfirmationRequest): EditorAgentIssueConfirmationResult => {
      return confirmationService.issue(request);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.consumeConfirmation,
    (
      _event,
      request: EditorAgentConsumeConfirmationRequest,
    ): EditorAgentConsumeConfirmationResult => {
      const token = typeof request?.confirmToken === 'string' ? request.confirmToken : '';
      return confirmationService.consume(token);
    },
  );

  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.cancelConfirmation,
    (
      _event,
      request: EditorAgentCancelConfirmationRequest,
    ): EditorAgentCancelConfirmationResult => {
      licenseService.assertLicensed();
      const token = typeof request?.confirmToken === 'string' ? request.confirmToken : '';
      return confirmationService.cancel(token);
    },
  );

  // 6. CAD 参考样板场景只读文件选择通道（绝不切换当前编辑场景或写入样板原文件）
  registerHandle(
    EDITOR_AGENT_IPC_CHANNELS.pickReferenceSceneFile,
    async (): Promise<EditorAgentPickReferenceSceneFileResult> => {
      licenseService.assertFeatures(['agent.chat', 'agent.cad.build']);
      const selectedPath = await pickReferenceSceneFilePath(getMainWindow());
      if (!selectedPath) {
        return {
          canceled: true,
          fileName: null,
          content: null,
          errorMessage: null,
        };
      }
      return readAndValidateReferenceSceneFile(selectedPath);
    },
  );

  return () => {
    unsubscribeLicense();
    orchestratorService.setStreamEventHandler(undefined);
    orchestratorService.setRendererToolDispatcher(undefined);
    orchestratorService.dispose();
    for (const channel of registeredChannels) {
      editorIpc.removeHandler(channel);
    }
  };
}
