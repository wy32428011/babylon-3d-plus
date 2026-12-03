import { editorIpc as ipcMain } from './trustedEditorIpc.js';
import { getCurrentDataPlatformBinding } from './dataPlatformBindingStore.js';
import { readDataPlatformConfig, isDataPlatformProjectClosing } from './dataPlatformIpc.js';
import { DataPlatformHttpError, requestDataPlatformJson } from './dataPlatformTransfer.js';
import {
  historyServiceEndpoint,
  validateHistoryProjectId,
  validateHistoryServiceRequest,
  type HistoryServiceResult,
} from '../shared/historyServiceContract.js';

type RequestContext = {
  projectId: string;
  baseUrl: string;
  origin: string;
  projectRoot: string;
  key: string;
};
type ActiveRequest = { controller: AbortController; contextKey: string };

let registered = false;
const active = new Map<string, ActiveRequest>();

const PUBLIC_ERRORS: Readonly<Record<string, string>> = {
  HISTORY_INVALID_REQUEST: '请求参数不符合历史服务契约，请检查输入项。',
  HISTORY_CONFIG_INVALID: '录制配置无效，请检查 Broker 地址、主题与留存策略。',
  HISTORY_CREDENTIAL_NOT_READY: '服务端未配置 DATAFLOW_CREDENTIAL_SECRET，无法加密保存凭据。',
  HISTORY_NOT_CONFIGURED: '请先保存当前项目的录制配置后再启动录制。',
  HISTORY_CAPTURE_STATE_CONFLICT: '录制状态已发生变化，请刷新后重试。',
  HISTORY_VERSION_MISMATCH: '发布版本与录制状态不匹配，请刷新后重试。',
  HISTORY_CONTEXT_CHANGED: '当前项目或平台地址已切换，已丢弃旧请求结果。',
  HISTORY_CANCELED: '请求已取消。',
  HISTORY_TIMEOUT: '历史服务请求超时，请检查中台网络连通性后重试。',
  HISTORY_ACCESS_DENIED: '当前平台拒绝访问历史管理接口，请检查中台配置。',
  HISTORY_SERVICE_UNAVAILABLE: '历史录制服务暂不可用，请确认中台已启动且包含 twin-module-history 模块。',
};

function parsePlatformOrigin(rawBaseUrl: string): string {
  const url = new URL(rawBaseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('数据中台地址必须是无内嵌凭据的 HTTP(S) URL。');
  }
  return url.origin;
}

function failure(
  code: unknown,
  fallback = 'HISTORY_SERVICE_UNAVAILABLE',
  serverMessage?: string,
): HistoryServiceResult {
  const safeCode =
    typeof code === 'string' && Object.prototype.hasOwnProperty.call(PUBLIC_ERRORS, code)
      ? code
      : fallback;
  const message =
    serverMessage && serverMessage.trim() && serverMessage.length <= 240
      ? serverMessage.trim()
      : PUBLIC_ERRORS[safeCode] ?? '历史服务请求失败，请刷新状态后重试。';
  return { success: false, code: safeCode, message };
}

async function contextFor(rawProjectId: unknown): Promise<RequestContext> {
  const projectId = validateHistoryProjectId(rawProjectId);
  if (isDataPlatformProjectClosing()) {
    throw new Error('项目正在关闭，不能发起历史服务操作。');
  }
  const binding = getCurrentDataPlatformBinding();
  if (!binding || binding.metadata.projectId !== projectId) {
    throw new Error('历史服务操作仅允许用于当前已绑定项目。');
  }
  const config = await readDataPlatformConfig();
  if (!config.baseUrl) {
    throw new Error('请先配置数据中台地址。');
  }
  const origin = parsePlatformOrigin(config.baseUrl);
  if (parsePlatformOrigin(binding.metadata.baseUrl) !== origin) {
    throw new Error('平台地址与当前项目绑定不一致，请重新绑定项目。');
  }
  const context: RequestContext = {
    projectId,
    baseUrl: config.baseUrl,
    origin,
    projectRoot: binding.projectRoot,
    key: JSON.stringify([origin, projectId, binding.projectRoot]),
  };
  if (!(await isCurrent(context))) {
    throw new Error('项目或平台已切换，请重新打开时光回溯设置。');
  }
  return context;
}

async function isCurrent(context: RequestContext): Promise<boolean> {
  if (isDataPlatformProjectClosing()) return false;
  const config = await readDataPlatformConfig();
  const current = getCurrentDataPlatformBinding();
  if (
    isDataPlatformProjectClosing() ||
    !current ||
    current.projectRoot !== context.projectRoot ||
    current.metadata.projectId !== context.projectId
  ) {
    return false;
  }
  try {
    return (
      parsePlatformOrigin(config.baseUrl) === context.origin &&
      parsePlatformOrigin(current.metadata.baseUrl) === context.origin
    );
  } catch {
    return false;
  }
}

/** 精简历史控制面 IPC：直接复用当前绑定中台地址，仅暴露 5 个受控动作，凭据绝不写回场景。 */
export function registerHistoryIpc(): void {
  if (registered) return;
  registered = true;

  ipcMain.handle('history:context', () => {
    if (isDataPlatformProjectClosing()) return null;
    const binding = getCurrentDataPlatformBinding();
    if (!binding) return null;
    let platformOrigin: string | null = null;
    try {
      platformOrigin = parsePlatformOrigin(binding.metadata.baseUrl);
    } catch {
      // 无有效平台地址时仅提供离线项目身份
    }
    return {
      projectId: binding.metadata.projectId,
      projectName: binding.metadata.projectName,
      platformOrigin,
      latestVersionId: binding.metadata.latestVersionId,
    };
  });

  ipcMain.handle('history:invoke', async (event, input: unknown): Promise<HistoryServiceResult> => {
    const request = validateHistoryServiceRequest(input);
    const prefix = `${event.sender.id}:`;
    const key = prefix + request.requestId;
    if (active.has(key)) {
      throw new Error('此历史请求仍在执行，请等待结果或取消后再试。');
    }
    if (
      active.size >= 32 ||
      [...active.keys()].filter((item) => item.startsWith(prefix)).length >= 8
    ) {
      throw new Error('历史服务请求并发超过上限。');
    }

    const controller = new AbortController();
    const record: ActiveRequest = { controller, contextKey: '' };
    active.set(key, record);
    const cancel = () => controller.abort();
    if (event.sender.isDestroyed()) cancel();
    else event.sender.once('destroyed', cancel);

    let context: RequestContext | null = null;
    try {
      context = await contextFor(request.projectId);
      record.contextKey = context.key;
      if (controller.signal.aborted) return failure('HISTORY_CANCELED');
      if (!(await isCurrent(context))) return failure('HISTORY_CONTEXT_CHANGED');

      const { path, body } = historyServiceEndpoint(request);
      const result = await requestDataPlatformJson({
        baseUrl: context.baseUrl,
        endpointPath: path,
        body,
        signal: controller.signal,
        timeoutMs: request.action === 'probeCapture' ? 60_000 : 30_000,
        context: '历史录制服务',
      });
      if (controller.signal.aborted) return failure('HISTORY_CANCELED');
      if (!(await isCurrent(context))) return failure('HISTORY_CONTEXT_CHANGED');

      if (!result || typeof result !== 'object' || Array.isArray(result)) {
        return failure('HISTORY_SERVICE_UNAVAILABLE');
      }
      const envelope = result as Record<string, unknown>;
      if (envelope.success !== true) {
        const msg = typeof envelope.message === 'string' ? envelope.message : undefined;
        return failure(envelope.code, 'HISTORY_SERVICE_UNAVAILABLE', msg);
      }
      return { success: true, data: envelope.data };
    } catch (error) {
      if (controller.signal.aborted) return failure('HISTORY_CANCELED');
      if (!context) {
        return {
          success: false,
          code: 'HISTORY_CONTEXT_UNAVAILABLE',
          message: '请先绑定数据中台项目并确认平台地址一致，离线草稿仍可在本地编辑。',
        };
      }
      if (error instanceof DataPlatformHttpError) {
        if (error.httpStatus === 401 || error.httpStatus === 403) {
          return failure('HISTORY_ACCESS_DENIED');
        }
        return failure(error.businessCode, 'HISTORY_SERVICE_UNAVAILABLE', error.message);
      }
      if (error instanceof Error && error.message.includes('超时')) {
        return failure('HISTORY_TIMEOUT');
      }
      return failure('HISTORY_SERVICE_UNAVAILABLE');
    } finally {
      active.delete(key);
      if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', cancel);
    }
  });

  ipcMain.handle('history:cancel', (event, requestId: unknown): boolean => {
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(requestId)) return false;
    const request = active.get(`${event.sender.id}:${requestId}`);
    request?.controller.abort();
    return Boolean(request);
  });
}
