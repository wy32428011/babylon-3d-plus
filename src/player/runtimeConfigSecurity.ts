import { applyDataPlatformMountPrefix } from '../../electron/shared/dataPlatformPublishedUrl.ts';

const SENSITIVE_RUNTIME_CONFIG_KEYS = new Set([
  'token', 'accesstoken', 'password', 'username', 'secret', 'apikey', 'authorization', 'cookie',
  'clientsecret', 'credential', 'credentials',
]);

const PLACEHOLDER_RELATIVE_ORIGIN = 'http://placeholder.local';

function normalizeSensitiveKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** 判断运行配置字段名是否可能承载密码、令牌、API Key 或凭据。 */
export function isSensitiveRuntimeConfigKey(value: string): boolean {
  const normalized = normalizeSensitiveKey(value);
  return SENSITIVE_RUNTIME_CONFIG_KEYS.has(normalized)
    || normalized.endsWith('token')
    || normalized.endsWith('password')
    || normalized.endsWith('secret')
    || normalized.endsWith('apikey')
    || normalized.endsWith('apikeys')
    || normalized.endsWith('credential')
    || normalized.endsWith('credentials');
}

/** 递归拒绝会经公开 Viewer 接口下发的敏感扩展配置字段。 */
export function assertNoSensitiveRuntimeConfig(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSensitiveRuntimeConfig(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveRuntimeConfigKey(key)) throw new Error(`${path}.${key} 不能包含密码、令牌、API Key 或凭据。`);
    assertNoSensitiveRuntimeConfig(child, `${path}.${key}`);
  }
}

/** 判断字符串是否包含 ASCII 控制字符（C0 0x00-0x1F 与 DEL 0x7F）。 */
export function containsAsciiControlOrDel(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * 校验并规范化同源根相对路径：
 * - 确认非纯空白后，先在 trim 前拒绝任何 ASCII 控制字符（如首尾 `\r\n`、`\t`）；
 * - 必须以单斜杠 `/` 开头且不能以 `//` 开头（禁止协议相对 URL）；
 * - 禁止反斜杠 `\`、空白字符、ASCII 控制字符与 `#` 片段；
 * - 禁止原始及最多 3 轮 URL 解码后的 `.` / `..` 路径段、`\` 与控制字符；
 * - 查询参数经 `isSensitiveRuntimeConfigKey` 核验。
 */
export function parseSafeRootRelativeRuntimePath(
  value: string,
  path: string | null,
): string | null {
  const reject = (message: string): null => {
    if (path !== null) throw new Error(message);
    return null;
  };
  const trimmed = value.trim();
  if (!trimmed) {
    return reject(`${path} 内容无效。`);
  }
  if (containsAsciiControlOrDel(value)) {
    return reject(`${path} 不能包含控制字符。`);
  }
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return reject(`${path} 必须是单斜杠开头的同源相对路径，不能使用协议相对地址。`);
  }
  if (trimmed.includes('\\') || trimmed.includes('#') || /\s/.test(trimmed)) {
    return reject(`${path} 不能包含反斜杠、空白字符、控制字符或片段标识符。`);
  }

  const queryIndex = trimmed.indexOf('?');
  const rawPath = queryIndex >= 0 ? trimmed.slice(0, queryIndex) : trimmed;
  for (const segment of rawPath.split('/')) {
    if (segment === '.' || segment === '..') {
      return reject(`${path} 不能包含路径穿越段。`);
    }
    let decoded = segment;
    for (let pass = 0; pass < 3; pass += 1) {
      try {
        const nextDecoded = decodeURIComponent(decoded);
        if (nextDecoded === decoded && pass > 0) break;
        decoded = nextDecoded;
      } catch {
        if (pass === 0) return reject(`${path} 包含无效的 URL 编码。`);
        break;
      }
      if (
        decoded === '.'
        || decoded === '..'
        || decoded.includes('\\')
        || decoded.split('/').some((part) => part === '.' || part === '..')
        || containsAsciiControlOrDel(decoded)
      ) {
        return reject(`${path} 不能包含路径穿越段或非法编码字符。`);
      }
    }
  }

  let url: URL;
  try {
    url = new URL(trimmed, PLACEHOLDER_RELATIVE_ORIGIN);
  } catch {
    return reject(`${path} 不是有效 URL。`);
  }
  if (url.origin !== PLACEHOLDER_RELATIVE_ORIGIN || url.hash) {
    return reject(`${path} 不是有效的同源相对路径。`);
  }
  if ([...url.searchParams.keys()].some(isSensitiveRuntimeConfigKey)) {
    return reject(`${path} 不能包含敏感查询参数。`);
  }
  if (url.search) return `${url.pathname}${url.search}`;
  return url.pathname.replace(/\/+$/, '') || '/';
}

/** 校验给定值是否为安全的同源根相对运行路径（不含敏感查询参数与路径穿越）。 */
export function isSafeRootRelativeRuntimePath(value: string): boolean {
  return parseSafeRootRelativeRuntimePath(value, null) !== null;
}

/** 校验浏览器 MQTT 地址为无凭据、无敏感查询参数的 ws(s):// URL 或同源根相对路径。 */
export function isSafeBrowserMqttAddress(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || containsAsciiControlOrDel(address)) return false;
  if (trimmed.startsWith('/')) return isSafeRootRelativeRuntimePath(address);
  try {
    const url = new URL(trimmed);
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash) {
      return false;
    }
    return [...url.searchParams.keys()].every((key) => !isSensitiveRuntimeConfigKey(key));
  } catch {
    return false;
  }
}

/** 读取浏览器默认页面基准地址；纯 Node 测试环境不存在时返回 undefined。 */
function getDefaultBrowserBaseUrl(): string | undefined {
  const documentBaseUri = typeof globalThis.document?.baseURI === 'string'
    ? globalThis.document.baseURI
    : '';
  if (documentBaseUri) return documentBaseUri;
  const locationHref = typeof globalThis.location?.href === 'string'
    ? globalThis.location.href
    : '';
  return locationHref || undefined;
}

/**
 * 将运行配置中的 Fetch 或 MQTT 地址按页面基准解析为浏览器可用地址：
 * - 非 `/` 开头的绝对 URL 原样返回；
 * - 合法同源根相对路径按 `pageBaseUrl`（默认 `document.baseURI ?? location.href`）解析：
 *   - `fetch` → `http(s)://<origin><path[?query]>`；
 *   - `mqtt` → `http:` 转 `ws:`、`https:` 转 `wss:`，输出 `ws(s)://<host[:port]><path[?query]>`；
 * - 无可用 HTTP(S) 页面基准时保留规范化后的根相对路径。
 */
export function resolveRuntimeBrowserUrl(
  rawUrl: string,
  kind: 'fetch' | 'mqtt',
  pageBaseUrl?: string,
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith('/')) return trimmed;

  const normalizedPath = parseSafeRootRelativeRuntimePath(rawUrl, '相对运行地址');
  if (!normalizedPath) return '';

  const effectiveBase = pageBaseUrl?.trim() || getDefaultBrowserBaseUrl();
  if (!effectiveBase) return normalizedPath;

  let base: URL;
  try {
    base = new URL(effectiveBase);
  } catch {
    return normalizedPath;
  }
  if (!['http:', 'https:'].includes(base.protocol) || base.origin === 'null') {
    return normalizedPath;
  }

  const resolved = new URL(applyDataPlatformMountPrefix(normalizedPath, effectiveBase), base);
  if (resolved.origin !== base.origin) {
    throw new Error('相对运行地址不允许跨出当前页面同源。');
  }
  if (kind === 'fetch') return resolved.toString();
  const wsProtocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  return new URL(`${resolved.pathname}${resolved.search}`, `${wsProtocol}//${base.host}`).toString();
}

/** 将浏览器 MQTT 地址中的同源根相对路径解析为同源 ws:// 或 wss:// URL。 */
export function resolveBrowserMqttUrl(address: string, pageBaseUrl?: string): string {
  return resolveRuntimeBrowserUrl(address, 'mqtt', pageBaseUrl);
}

/** 将浏览器 Fetch 地址中的同源根相对路径解析为同源 http:// 或 https:// URL。 */
export function resolveBrowserFetchUrl(url: string, pageBaseUrl?: string): string {
  return resolveRuntimeBrowserUrl(url, 'fetch', pageBaseUrl);
}
