import {
  validateHistoryServiceRequest,
  type HistoryCaptureConfigView,
  type HistoryJsonObject,
  type HistoryProbeResult,
  type HistoryServiceAction,
} from '../../../electron/shared/historyServiceContract';

type Responses = {
  getConfig: HistoryCaptureConfigView;
  saveConfig: HistoryCaptureConfigView;
  startCapture: HistoryCaptureConfigView;
  pauseCapture: HistoryCaptureConfigView;
  probeCapture: HistoryProbeResult;
};

export type HistoryServiceResponse<A extends HistoryServiceAction> = Responses[A];

export class HistoryServiceError extends Error {
  readonly code: string;
  readonly requestId: string;

  constructor(code: string, message: string, requestId: string) {
    super(message);
    this.name = 'HistoryServiceError';
    this.code = code;
    this.requestId = requestId;
  }
}

export function createHistoryRequestId(): string {
  return crypto.randomUUID();
}

export function isHistoryRequestCancelled(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof HistoryServiceError && error.code === 'HISTORY_CANCELED')
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validResponse(action: HistoryServiceAction, value: unknown): boolean {
  if (!isObject(value)) return false;
  if (action === 'probeCapture') {
    return typeof value.mqttOk === 'boolean' && typeof value.inventoryOk === 'boolean';
  }
  return (
    typeof value.projectId === 'string' &&
    typeof value.enabled === 'boolean' &&
    typeof value.status === 'string' &&
    ['STOPPED', 'RUNNING', 'PAUSED', 'ERROR'].includes(value.status)
  );
}

/** 通过受控 Electron IPC 调用中台 5 个历史控制面接口；离线或浏览器模式自动提示仅本地草稿可用。 */
export async function invokeHistoryService<A extends HistoryServiceAction>(
  projectId: string,
  action: A,
  body: HistoryJsonObject = {},
  options: { signal?: AbortSignal; requestId?: string } = {},
): Promise<Responses[A]> {
  const requestId = options.requestId ?? createHistoryRequestId();
  const api = window.editorApi;
  if (!api?.invokeHistoryService) {
    throw new HistoryServiceError(
      'HISTORY_DESKTOP_REQUIRED',
      '服务端录制管理需要桌面编辑器；当前仍可编辑无密钥场景草稿。',
      requestId,
    );
  }
  const request = validateHistoryServiceRequest({ projectId, requestId, action, body });
  if (options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
  const cancel = () => {
    void api.cancelHistoryService?.(requestId).catch(() => undefined);
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await api.invokeHistoryService(request);
    if (options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    if (!result.success) throw new HistoryServiceError(result.code, result.message, requestId);
    if (!validResponse(action, result.data)) {
      throw new HistoryServiceError(
        'HISTORY_RESPONSE_INVALID',
        '历史服务返回的响应结构不兼容，未覆盖当前配置。',
        requestId,
      );
    }
    return result.data as Responses[A];
  } catch (error) {
    if (options.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    if (error instanceof HistoryServiceError) throw error;
    throw new HistoryServiceError(
      'HISTORY_BRIDGE_FAILED',
      '历史管理桥未能完成请求，请确认项目绑定与中台网络连通性。',
      requestId,
    );
  } finally {
    options.signal?.removeEventListener('abort', cancel);
  }
}
