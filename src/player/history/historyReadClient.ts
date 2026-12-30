import { parseDataPlatformJson } from '../../../electron/shared/dataPlatformJson.ts';
import { applyDataPlatformMountPrefix } from '../../../electron/shared/dataPlatformPublishedUrl.ts';
import type {
  HistoryCoverageRequest,
  HistoryCoverageResponse,
  HistoryEventsStreamRequest,
  HistoryEventsStreamResponse,
  HistoryKeyframeRequest,
  HistoryKeyframeResponse,
  HistoryReadApi,
} from './historyReadContract';

const DEFAULT_PREFIX = '/api/v1/twin-history';
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export class HistoryReadServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message?: string,
  ) {
    super(message || `历史查询服务请求失败（HTTP ${status}${code ? `，${code}` : ''}）。`);
    this.name = 'HistoryReadServiceError';
  }
}

export function buildHistoryReadEndpointUrl(
  apiBaseUrl: string | null | undefined,
  actionPath: string,
  pageBaseUrl?: string,
): string {
  const base = (apiBaseUrl ?? '').trim().replace(/\/+$/u, '');
  if (!base) return `${applyDataPlatformMountPrefix(DEFAULT_PREFIX, pageBaseUrl)}${actionPath}`;
  if (base.endsWith('/api/v1/twin-history')) return `${base}${actionPath}`;
  if (base.endsWith('/api/v1')) return `${base}/twin-history${actionPath}`;
  if (base.endsWith('/api')) return `${base}/v1/twin-history${actionPath}`;
  return `${base}${DEFAULT_PREFIX}${actionPath}`;
}

/** 受控只读历史客户端：仅调用中台固定 3 个只读查询动作，带响应字节上限保护。 */
export class TwinHistoryReadApi implements HistoryReadApi {
  readonly #apiBaseUrl: string | null;

  constructor(options: { apiBaseUrl?: string | null } = {}) {
    this.#apiBaseUrl = options.apiBaseUrl ?? null;
  }

  async #post<T>(path: string, body: object, signal: AbortSignal): Promise<T> {
    const url = buildHistoryReadEndpointUrl(this.#apiBaseUrl, path);
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(body),
    });

    const contentLength = response.headers.get('content-length');
    if (contentLength && (!/^\d+$/u.test(contentLength) || Number(contentLength) > MAX_RESPONSE_BYTES)) {
      throw new Error('历史查询响应超出客户端大小限制。');
    }

    const buffer = await this.#readBounded(response);
    let parsed: unknown;
    try {
      parsed = parseDataPlatformJson(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    } catch {
      if (!response.ok) throw new HistoryReadServiceError(response.status, null);
      throw new Error('历史查询响应 JSON 格式无效。');
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (!response.ok) throw new HistoryReadServiceError(response.status, null);
      throw new Error('历史查询响应结构无效。');
    }
    const envelope = parsed as { success?: unknown; code?: unknown; message?: unknown; data?: unknown };
    if (!response.ok || envelope.success !== true) {
      const code = typeof envelope.code === 'string' ? envelope.code : null;
      const msg = typeof envelope.message === 'string' && envelope.message.trim() ? envelope.message.trim() : undefined;
      throw new HistoryReadServiceError(response.status, code, msg);
    }
    if (!envelope.data || typeof envelope.data !== 'object') {
      throw new Error('历史服务未返回有效数据体。');
    }
    return envelope.data as T;
  }

  async #readBounded(response: Response): Promise<Uint8Array> {
    if (!response.body) {
      const text = await response.text();
      const bytes = new TextEncoder().encode(text);
      if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new Error('历史查询响应超出客户端大小限制。');
      return bytes;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          throw new Error('历史查询响应超出客户端大小限制。');
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  coverage(request: HistoryCoverageRequest, signal: AbortSignal): Promise<HistoryCoverageResponse> {
    return this.#post('/coverage', request, signal);
  }

  keyframe(request: HistoryKeyframeRequest, signal: AbortSignal): Promise<HistoryKeyframeResponse> {
    return this.#post('/keyframe', request, signal);
  }

  streamEvents(
    request: HistoryEventsStreamRequest,
    signal: AbortSignal,
  ): Promise<HistoryEventsStreamResponse> {
    return this.#post('/events/stream', request, signal);
  }
}
