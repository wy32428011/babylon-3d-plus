/**
 * 发布态 GIS 相对路径反代子路径挂载前缀适配纯函数模块。
 *
 * 适用场景：
 * - 当 Web Viewer 或中台子应用运行在外网反代子路径下（如 `/subpath/digital-twin/projects/123/`、
 *   `/a/b/digital-twin/releases/123/4/` 或 `/subpath/editor/projects/123/`）时，
 *   自动为底图（`platform-relative-xyz`）、3D Tiles 与 GeoJSON 中以单 `/` 开头的站内相对路径
 *   （如 `/api/v1/gis/...`、`/tiles/{z}/{x}/{y}.png`）补齐挂载前缀；
 * - 根路径部署（`/digital-twin/...`、`/editor/projects/...` 或普通路径）保持原样不变；
 * - 已包含同一挂载前缀的路径不重复拼接；
 * - 绝对 URL（`http(s)://`、`editor-asset://`）、开发代理 `/__editor_asset__/`、相对当前目录 `./` 与协议相对 `//` 保持原样。
 */

const GIS_DEPLOYMENT_MOUNT_MARKERS = [
  '/digital-twin/',
  '/editor/projects/',
] as const;

const GIS_DEPLOYMENT_MOUNT_TRAILING_SEGMENTS = [
  '/digital-twin',
  '/editor/projects',
] as const;

const DEV_LOCAL_ASSET_PREFIX = '/__editor_asset__/';

function containsAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasUnsafeMountPrefixSegments(rawPrefix: string): boolean {
  for (const segment of rawPrefix.split('/')) {
    if (segment === '.' || segment === '..') return true;
    let decoded = segment;
    for (let pass = 0; pass < 3; pass += 1) {
      try {
        const next = decodeURIComponent(decoded);
        if (next === decoded && pass > 0) break;
        decoded = next;
      } catch {
        return true;
      }
      if (
        decoded === '.'
        || decoded === '..'
        || decoded.includes('\\')
        || decoded.split('/').some((part) => part === '.' || part === '..')
        || containsAsciiControlChar(decoded)
      ) {
        return true;
      }
    }
  }
  return false;
}

/** 读取浏览器默认页面基准地址；纯 Node 测试环境不存在时返回 undefined。 */
export function getDefaultGisPageBaseUrl(): string | undefined {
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
 * 从当前页面 URL 提取 `/digital-twin/` 或 `/editor/projects/` 之前的反代挂载前缀：
 * - `https://outer.example.com/subpath/digital-twin/projects/123/` -> `'/subpath'`
 * - `https://outer.example.com/a/b/digital-twin/releases/123/4/index.html` -> `'/a/b'`
 * - `https://outer.example.com/subpath/editor/projects/123/` -> `'/subpath'`
 * - `https://outer.example.com/digital-twin/projects/123/` -> `''`
 * - `https://outer.example.com/viewer/index.html` -> `''`
 */
export function extractGisDeploymentMountPrefix(pageBaseUrl?: string): string {
  const effectiveBase = pageBaseUrl?.trim() || getDefaultGisPageBaseUrl();
  if (!effectiveBase) return '';

  let parsed: URL;
  try {
    parsed = new URL(effectiveBase);
  } catch {
    return '';
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.origin === 'null') {
    return '';
  }

  const pathname = parsed.pathname;
  let prefix = '';
  let matched = false;
  let earliestMarkerIndex = Number.POSITIVE_INFINITY;
  for (const marker of GIS_DEPLOYMENT_MOUNT_MARKERS) {
    const markerIndex = pathname.indexOf(marker);
    if (markerIndex >= 0 && markerIndex < earliestMarkerIndex) {
      earliestMarkerIndex = markerIndex;
      prefix = pathname.slice(0, markerIndex).replace(/\/+$/, '');
      matched = true;
    }
  }

  if (!matched) {
    for (const trailing of GIS_DEPLOYMENT_MOUNT_TRAILING_SEGMENTS) {
      if (pathname.endsWith(trailing)) {
        prefix = pathname.slice(0, -trailing.length).replace(/\/+$/, '');
        break;
      }
    }
  }

  if (!prefix) return '';
  if (
    !prefix.startsWith('/')
    || prefix.startsWith('//')
    || prefix.includes('//')
    || prefix.includes('\\')
    || containsAsciiControlChar(prefix)
    || hasUnsafeMountPrefixSegments(prefix)
  ) {
    return '';
  }
  return prefix;
}

/**
 * 判断候选绝对 URL（`http(s)://`）是否与当前页面同源；用于 3D Tiles 根相对子瓦片决定
 * 是否应用当前部署站点的反代子路径前缀，防止误污染第三方跨源 CDN 资产地址。
 */
export function isSameOriginAsGisPage(
  candidateUrl: string,
  pageBaseUrl?: string,
): boolean {
  const effectiveBase = pageBaseUrl?.trim() || getDefaultGisPageBaseUrl();
  if (!effectiveBase) return false;
  try {
    const pageParsed = new URL(effectiveBase);
    const candidateParsed = new URL(candidateUrl);
    if (
      (pageParsed.protocol !== 'http:' && pageParsed.protocol !== 'https:')
      || pageParsed.origin === 'null'
      || (candidateParsed.protocol !== 'http:' && candidateParsed.protocol !== 'https:')
      || candidateParsed.origin === 'null'
    ) {
      return false;
    }
    return candidateParsed.origin === pageParsed.origin;
  } catch {
    return false;
  }
}

/**
 * 为以单 `/` 开头的站内相对路径补齐外网反代子路径前缀：
 * - 根路径部署（无前缀）保持原样；
 * - 已含同一前缀（按完整路径段边界判断）不重复拼接；
 * - 绝对 URL、`//` 协议相对 URL、`./` 相对路径及 `/__editor_asset__/` 开发代理路径原样返回。
 */
export function applyGisDeploymentMountPrefix(
  relativePath: string,
  pageBaseUrl?: string,
): string {
  const trimmed = relativePath.trim();
  if (
    !trimmed.startsWith('/')
    || trimmed.startsWith('//')
    || trimmed.startsWith(DEV_LOCAL_ASSET_PREFIX)
  ) {
    return trimmed;
  }

  const prefix = extractGisDeploymentMountPrefix(pageBaseUrl);
  if (!prefix) return trimmed;

  if (
    trimmed === prefix
    || trimmed.startsWith(`${prefix}/`)
    || trimmed.startsWith(`${prefix}?`)
    || trimmed.startsWith(`${prefix}#`)
  ) {
    return trimmed;
  }
  return `${prefix}${trimmed}`;
}

/**
 * 校验并规范化桌面预览态使用的数据中台服务基址（仅接受不含凭据的 http/https 源）。
 */
export function normalizeGisPlatformBaseUrl(baseUrl?: string | null): string {
  if (typeof baseUrl !== 'string') return '';
  const trimmed = baseUrl.trim();
  if (!trimmed || containsAsciiControlChar(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      || parsed.origin === 'null'
      || parsed.username
      || parsed.password
    ) {
      return '';
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
  } catch {
    return '';
  }
}

/**
 * 解析运行期 GIS 资源地址（底图瓦片、3D Tiles 清单与 GeoJSON 矢量）：
 * - 桌面编辑器预览态若显式传入 `platformBaseUrl`（数据中台服务地址），将单 `/` 开头的站内相对路径
 *   （如 `/api/v1/gis/...`）拼接为绝对中台地址供本地预览加载，场景文件自身仍保持站内相对路径；
 * - 发布态 Web Viewer（不传 `platformBaseUrl`）自动适配外网反代子路径前缀；
 * - 对 `http(s)://`、`editor-asset://`、`./` 相对路径、开发代理 `/__editor_asset__/` 与已含前缀路径保持不变。
 */
export function resolveGisRuntimeUrl(
  rawUrl: string,
  pageBaseUrl?: string,
  platformBaseUrl?: string | null,
): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('/')
    && !trimmed.startsWith('//')
    && !trimmed.startsWith(DEV_LOCAL_ASSET_PREFIX)
  ) {
    const normalizedPlatform = normalizeGisPlatformBaseUrl(platformBaseUrl);
    if (normalizedPlatform) {
      return `${normalizedPlatform}${trimmed}`;
    }
  }
  return applyGisDeploymentMountPrefix(trimmed, pageBaseUrl);
}
