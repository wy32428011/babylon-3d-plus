export type Ue5DataChannelProtocol = 'ue5-binary' | 'json-text';

export type Ue5PlayerRuntimeConfig = {
  readonly version: 1;
  readonly title: string;
  readonly projectId?: string;
  readonly signalingUrl: string;
  readonly streamId: string;
  readonly dataChannelProtocol?: Ue5DataChannelProtocol;
  readonly fallbackBabylonUrl: string | null;
  readonly fallbackTimeoutMs: number;
  readonly autoFallbackOnCapacityFull: boolean;
  readonly maxReconnectAttempts: number;
  readonly allowedParentOrigins: readonly string[];
  readonly showEngineSwitcher: boolean;
};

const DEFAULT_FALLBACK_TIMEOUT_MS = 6000;
const MIN_FALLBACK_TIMEOUT_MS = 1000;
const MAX_FALLBACK_TIMEOUT_MS = 60_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function assertSafeSignalingUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 2048) {
    throw new Error('ue5-runtime-config.signalingUrl 不能为空。');
  }
  const value = raw.trim();
  if (hasControlCharacters(value)) {
    throw new Error('ue5-runtime-config.signalingUrl 不能包含控制字符。');
  }
  if (value.startsWith('/')) {
    if (value.startsWith('//') || value.includes('..') || value.includes('\\')) {
      throw new Error('ue5-runtime-config.signalingUrl 相对路径格式非法。');
    }
    return value;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('ue5-runtime-config.signalingUrl 不是有效 URL。');
  }
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('ue5-runtime-config.signalingUrl 仅支持无凭据的 ws:// 或 wss:// 地址。');
  }
  return url.toString();
}

function parseOptionalFallbackUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || raw.trim().length > 2048) {
    throw new Error('ue5-runtime-config.fallbackBabylonUrl 必须是有效字符串。');
  }
  const value = raw.trim();
  if (hasControlCharacters(value) || value.includes('\\')) {
    throw new Error('ue5-runtime-config.fallbackBabylonUrl 包含非法字符。');
  }
  if (value.startsWith('./') || value.startsWith('../') || value.startsWith('/')) {
    if (value.startsWith('//')) throw new Error('ue5-runtime-config.fallbackBabylonUrl 不允许协议相对地址。');
    return value;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('ue5-runtime-config.fallbackBabylonUrl 不是有效 HTTP(S) URL。');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('ue5-runtime-config.fallbackBabylonUrl 仅支持无凭据的 HTTP(S) 地址或相对路径。');
  }
  return url.toString();
}

function parseAllowedParentOrigins(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 64) {
    throw new Error('ue5-runtime-config.allowedParentOrigins 必须是最多 64 项的数组。');
  }
  const origins: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new Error('ue5-runtime-config.allowedParentOrigins 包含空项。');
    }
    const trimmed = item.trim();
    if (trimmed === '*') {
      if (!seen.has('*')) {
        seen.add('*');
        origins.push('*');
      }
      continue;
    }
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(`ue5-runtime-config.allowedParentOrigins 包含无效 Origin：${trimmed}`);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error(`ue5-runtime-config.allowedParentOrigins 必须为纯 Origin：${trimmed}`);
    }
    if (!seen.has(url.origin)) {
      seen.add(url.origin);
      origins.push(url.origin);
    }
  }
  return origins;
}

function parseDataChannelProtocol(raw: unknown): Ue5DataChannelProtocol {
  if (raw === undefined || raw === null || raw === '') return 'ue5-binary';
  if (raw === 'ue5-binary' || raw === 'json-text') return raw;
  throw new Error('ue5-runtime-config.dataChannelProtocol 仅支持 "ue5-binary" 或 "json-text"。');
}

/** 严格解析 UE5 像素流壳页启动配置（ue5-runtime-config.json）。 */
export function parseUe5PlayerRuntimeConfig(value: unknown): Ue5PlayerRuntimeConfig {
  if (!isPlainObject(value)) throw new Error('ue5-runtime-config 必须是 JSON 对象。');
  if (value.version !== 1) throw new Error('ue5-runtime-config.version 仅支持 1。');
  const title = typeof value.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 256) : 'ZENDING UE5 Pixel Streaming';
  const projectId = typeof value.projectId === 'string' && /^[1-9]\d{0,63}$/.test(value.projectId.trim())
    ? value.projectId.trim()
    : undefined;
  const signalingUrl = assertSafeSignalingUrl(value.signalingUrl);
  const streamId = typeof value.streamId === 'string' && value.streamId.trim()
    ? value.streamId.trim().slice(0, 128)
    : 'default';
  const dataChannelProtocol = parseDataChannelProtocol(value.dataChannelProtocol);
  const fallbackBabylonUrl = parseOptionalFallbackUrl(value.fallbackBabylonUrl);
  const rawTimeout = typeof value.fallbackTimeoutMs === 'number' && Number.isFinite(value.fallbackTimeoutMs)
    ? Math.round(value.fallbackTimeoutMs)
    : DEFAULT_FALLBACK_TIMEOUT_MS;
  const fallbackTimeoutMs = Math.max(MIN_FALLBACK_TIMEOUT_MS, Math.min(MAX_FALLBACK_TIMEOUT_MS, rawTimeout));
  const rawReconnect = typeof value.maxReconnectAttempts === 'number' && Number.isFinite(value.maxReconnectAttempts)
    ? Math.round(value.maxReconnectAttempts)
    : 2;
  return {
    version: 1,
    title,
    ...(projectId ? { projectId } : {}),
    signalingUrl,
    streamId,
    dataChannelProtocol,
    fallbackBabylonUrl,
    fallbackTimeoutMs,
    autoFallbackOnCapacityFull: value.autoFallbackOnCapacityFull !== false,
    maxReconnectAttempts: Math.max(0, Math.min(10, rawReconnect)),
    allowedParentOrigins: parseAllowedParentOrigins(value.allowedParentOrigins),
    showEngineSwitcher: value.showEngineSwitcher !== false,
  };
}

function parseOptionalBooleanParam(raw: string | null): boolean | undefined {
  if (raw === null) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false') return false;
  return undefined;
}

function parseOptionalNumberParam(raw: string | null): number | undefined {
  if (raw === null || !raw.trim()) return undefined;
  const num = Number(raw.trim());
  return Number.isFinite(num) ? num : undefined;
}

/**
 * 将静态 `ue5-runtime-config.json`（可选）与中台双轨调度附加的 URL 查询参数合并并严格校验：
 * - 支持覆盖 `signalingUrl`、`streamId`、`fallbackBabylonUrl`（兼容别名 `fallbackUrl`）、
 *   `fallbackTimeoutMs`、`autoFallbackOnCapacityFull`、`maxReconnectAttempts`、
 *   `showEngineSwitcher`、`title`、`projectId`、`dataChannelProtocol`；
 * - 静态配置文件不存在（404）但查询参数提供有效 `signalingUrl` 时可直接启动；
 * - 出于安全边界，严禁通过 URL 查询参数覆写 `allowedParentOrigins`。
 */
export function mergeUe5PlayerConfigWithSearchParams(
  baseConfig: unknown,
  search: string,
): Ue5PlayerRuntimeConfig {
  const merged: Record<string, unknown> = isPlainObject(baseConfig)
    ? { ...baseConfig }
    : { version: 1 };
  if (merged.version === undefined) {
    merged.version = 1;
  }

  const params = new URLSearchParams(search);
  const signalingUrl = params.get('signalingUrl');
  if (signalingUrl !== null && signalingUrl.trim()) {
    merged.signalingUrl = signalingUrl.trim();
  }
  const streamId = params.get('streamId');
  if (streamId !== null && streamId.trim()) {
    merged.streamId = streamId.trim();
  }
  const fallbackBabylonUrl = params.get('fallbackBabylonUrl') ?? params.get('fallbackUrl');
  if (fallbackBabylonUrl !== null && fallbackBabylonUrl.trim()) {
    merged.fallbackBabylonUrl = fallbackBabylonUrl.trim();
  }
  const fallbackTimeoutMs = parseOptionalNumberParam(params.get('fallbackTimeoutMs'));
  if (fallbackTimeoutMs !== undefined) {
    merged.fallbackTimeoutMs = fallbackTimeoutMs;
  }
  const maxReconnectAttempts = parseOptionalNumberParam(params.get('maxReconnectAttempts'));
  if (maxReconnectAttempts !== undefined) {
    merged.maxReconnectAttempts = maxReconnectAttempts;
  }
  const autoFallback = parseOptionalBooleanParam(params.get('autoFallbackOnCapacityFull'));
  if (autoFallback !== undefined) {
    merged.autoFallbackOnCapacityFull = autoFallback;
  }
  const showSwitcher = parseOptionalBooleanParam(params.get('showEngineSwitcher'));
  if (showSwitcher !== undefined) {
    merged.showEngineSwitcher = showSwitcher;
  }
  const title = params.get('title');
  if (title !== null && title.trim()) {
    merged.title = title.trim();
  }
  const projectId = params.get('projectId');
  if (projectId !== null && projectId.trim()) {
    merged.projectId = projectId.trim();
  }
  const dataChannelProtocol = params.get('dataChannelProtocol');
  if (dataChannelProtocol !== null && dataChannelProtocol.trim()) {
    merged.dataChannelProtocol = dataChannelProtocol.trim();
  }

  return parseUe5PlayerRuntimeConfig(merged);
}
