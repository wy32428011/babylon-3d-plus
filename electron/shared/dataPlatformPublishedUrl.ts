/**
 * 数据中台发布态 URL 规范化、相对路径校验与外网子路径反代适配纯函数模块。
 *
 * 零 DOM 强依赖，供 Electron 打包导出、编辑器模型校验、Web Viewer 运行时与巡检详情页共用。
 */

const PLACEHOLDER_ORIGIN = 'http://placeholder.local';

/** 中台受控 API 资源路径前缀。 */
export const DATA_PLATFORM_CONTROLLED_API_PREFIXES = [
  '/api/v1/files/',
  '/api/v1/videos/',
  '/api/v1/dataflow/',
  '/api/v1/data-sources/',
  '/api/v1/datasets/',
  '/api/v1/digital-twin/',
] as const;

/** 数字孪生独立运行入口路径前缀。 */
export const DATA_PLATFORM_DIGITAL_TWIN_PREFIX = '/digital-twin/';

/** 全部中台受控站内路径前缀。 */
export const DATA_PLATFORM_CONTROLLED_PATH_PREFIXES = [
  ...DATA_PLATFORM_CONTROLLED_API_PREFIXES,
  DATA_PLATFORM_DIGITAL_TWIN_PREFIX,
] as const;

const DEPLOYMENT_MOUNT_MARKERS = [
  '/digital-twin/',
  '/editor/projects/',
] as const;

export type DataPlatformScreenRoute = {
  kind: 'bigscreen' | 'visual-app';
  mode: 'published' | 'preview';
  id: string;
  /** 原始 URL 位于 hash 内的查询串（以 `?` 开头或为空）。 */
  hashQuery: string;
  /** 原始 hash 路由 URL 位于 pathname 后的查询串（以 `?` 开头或为空）。 */
  outerSearch: string;
  /** 原始输入是否为站内相对路径。 */
  isRelative: boolean;
  /** 绝对 URL 的 origin；相对路径为 null。 */
  origin: string | null;
  /** 绝对 URL 的 hostname；相对路径为 null。 */
  hostname: string | null;
  /** 转换后的发布态站内相对地址（`/preview/` 已自动转为 `/published/`）。 */
  publishedRelativeUrl: string;
};

export type ControlledRelativeUrlOptions = {
  allowScreenRoutes?: boolean;
  allowApiPaths?: boolean;
  allowDigitalTwinPaths?: boolean;
};

export type PublishUrlSanitizeOptions = {
  /** 已知编辑期中台源（origin 或完整 baseUrl），用于识别非私网域名的编辑期中台地址。 */
  knownPlatformOrigins?: readonly string[];
  /**
   * 命中中台大屏专属路由（`/bigscreen-designer/(published|preview)/{id}`、`/visual-apps/{id}/published`）时，
   * 是否无条件剥离旧 origin 归一为同源相对地址（默认 true）。
   */
  alwaysRelativizeScreenRoute?: boolean;
  /** 跳过中台大屏路由改写（适用于纯视频或纯 Fetch 数据接口场景）。 */
  skipScreenRouteRewrite?: boolean;
};

export type ResolveRuntimePublishedUrlOptions = {
  /** 是否处于发布态 Web Viewer 运行期（true 时自动兼容旧发布包残留的内网地址与 `/preview/` 路由）。 */
  publishedRuntime?: boolean;
  /** 当前页面基准 URL；默认读取浏览器 `document.baseURI` / `location.href`。 */
  pageBaseUrl?: string;
  /** 跳过中台大屏路由改写（适用于纯视频或纯 Fetch 接口）。 */
  skipScreenRouteRewrite?: boolean;
  /** 已知编辑期中台源（可选）。 */
  knownPlatformOrigins?: readonly string[];
};

function containsControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** 校验路径段不含 `.`、`..`、反斜杠或控制字符（含最多 3 轮 URL 解码）。 */
function hasUnsafePathSegments(rawPath: string): boolean {
  for (const segment of rawPath.split('/')) {
    if (segment === '.' || segment === '..') return true;
    let decoded = segment;
    for (let pass = 0; pass < 3; pass += 1) {
      try {
        const nextDecoded = decodeURIComponent(decoded);
        if (nextDecoded === decoded && pass > 0) break;
        decoded = nextDecoded;
      } catch {
        if (pass === 0) return true;
        break;
      }
      if (
        decoded === '.'
        || decoded === '..'
        || decoded.includes('\\')
        || decoded.split('/').some((part) => part === '.' || part === '..')
        || containsControlChar(decoded)
      ) {
        return true;
      }
    }
  }
  return false;
}

function isPrivateOrLoopbackIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return null;
  const nums = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  if (nums.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

/** 判断主机名是否属于回环、内网 IP（含 RFC1918/CGNAT/链路本地/IPv4-mapped IPv6）或内网主机名。 */
export function isPrivateOrLoopbackHostname(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '::') {
    return true;
  }

  const ipv4 = parseIpv4(host);
  if (ipv4) return isPrivateOrLoopbackIpv4(ipv4);

  const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  if (mappedDotted) {
    const mappedIpv4 = parseIpv4(mappedDotted[1]);
    return mappedIpv4 ? isPrivateOrLoopbackIpv4(mappedIpv4) : false;
  }

  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1], 16);
    const lo = Number.parseInt(mappedHex[2], 16);
    return isPrivateOrLoopbackIpv4([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
  }

  if (host.includes(':')) {
    return /^(?:fc|fd)[0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  }

  if (!host.includes('.')) return true;
  return host.endsWith('.local')
    || host.endsWith('.internal')
    || host.endsWith('.lan')
    || host.endsWith('.home.arpa');
}

function normalizeOriginSet(origins?: readonly string[]): Set<string> {
  const set = new Set<string>();
  if (!origins) return set;
  for (const item of origins) {
    if (typeof item !== 'string' || !item.trim()) continue;
    try {
      const parsed = new URL(item.trim());
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin !== 'null') {
        set.add(parsed.origin.toLowerCase());
      }
    } catch {
      // 忽略无效 origin 项
    }
  }
  return set;
}

function matchScreenRoutePath(
  rawPath: string,
  allowSubpathPrefix: boolean,
): { kind: 'bigscreen' | 'visual-app'; mode: 'published' | 'preview'; id: string } | null {
  if (!rawPath || hasUnsafePathSegments(rawPath)) return null;
  const collapsed = rawPath.replace(/\/+/g, '/');

  const bigscreenPattern = allowSubpathPrefix
    ? /^(?:\/[^/?#]+)*\/bigscreen-designer\/(published|preview)\/([^/?#]+)\/?$/
    : /^\/bigscreen-designer\/(published|preview)\/([^/?#]+)\/?$/;
  const bigscreenMatch = bigscreenPattern.exec(collapsed);
  if (bigscreenMatch) {
    const mode = bigscreenMatch[1] as 'published' | 'preview';
    const id = bigscreenMatch[2];
    if (!id || id === '.' || id === '..') return null;
    return { kind: 'bigscreen', mode, id };
  }

  const visualAppPattern = allowSubpathPrefix
    ? /^(?:\/[^/?#]+)*\/visual-apps\/([^/?#]+)\/published\/?$/
    : /^\/visual-apps\/([^/?#]+)\/published\/?$/;
  const visualAppMatch = visualAppPattern.exec(collapsed);
  if (visualAppMatch) {
    const id = visualAppMatch[1];
    if (!id || id === '.' || id === '..') return null;
    return { kind: 'visual-app', mode: 'published', id };
  }

  return null;
}

function formatPublishedScreenRelativeUrl(
  kind: 'bigscreen' | 'visual-app',
  id: string,
  hashQuery: string,
  outerSearch: string,
): string {
  const routePath = kind === 'bigscreen'
    ? `/bigscreen-designer/published/${id}`
    : `/visual-apps/${id}/published`;
  return outerSearch ? `/${outerSearch}#${routePath}${hashQuery}` : `/#${routePath}${hashQuery}`;
}

/**
 * 解析数据中台大屏 / 可视化应用路由（支持 hash `#/...` 与非 hash 路径、绝对 URL 与站内相对路径）。
 *
 * 自动将 `/bigscreen-designer/preview/{id}` 计算为发布态目标 `/#/bigscreen-designer/published/{id}` 并保留原 query 参数。
 */
export function parseDataPlatformScreenRoute(rawUrl: string): DataPlatformScreenRoute | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || containsControlChar(rawUrl) || trimmed.includes('\\') || /\s/.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith('//')) return null;

  const isRelative = trimmed.startsWith('/');
  let parsed: URL;
  try {
    parsed = isRelative ? new URL(trimmed, PLACEHOLDER_ORIGIN) : new URL(trimmed);
  } catch {
    return null;
  }
  if (isRelative) {
    if (parsed.origin !== PLACEHOLDER_ORIGIN) return null;
  } else if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    || parsed.username
    || parsed.password
  ) {
    return null;
  }

  if (hasUnsafePathSegments(parsed.pathname)) return null;

  const origin = isRelative ? null : parsed.origin;
  const hostname = isRelative ? null : parsed.hostname;

  // 1. 优先识别 Hash 路由（如 /#/bigscreen-designer/published/123?a=1）
  if (parsed.hash.startsWith('#')) {
    const hashBody = parsed.hash.slice(1);
    const queryIndex = hashBody.indexOf('?');
    const hashPath = queryIndex >= 0 ? hashBody.slice(0, queryIndex) : hashBody;
    const hashQuery = queryIndex >= 0 ? hashBody.slice(queryIndex) : '';
    const matched = matchScreenRoutePath(hashPath, false);
    if (matched) {
      return {
        kind: matched.kind,
        mode: matched.mode,
        id: matched.id,
        hashQuery,
        outerSearch: parsed.search,
        isRelative,
        origin,
        hostname,
        publishedRelativeUrl: formatPublishedScreenRelativeUrl(
          matched.kind,
          matched.id,
          hashQuery,
          parsed.search,
        ),
      };
    }
  }

  // 2. 兼容非 Hash 路径（如 /bigscreen-designer/preview/123?a=1 或 /subpath/bigscreen-designer/published/123）
  const matchedPathname = matchScreenRoutePath(parsed.pathname, true);
  if (matchedPathname) {
    return {
      kind: matchedPathname.kind,
      mode: matchedPathname.mode,
      id: matchedPathname.id,
      hashQuery: parsed.search,
      outerSearch: '',
      isRelative,
      origin,
      hostname,
      publishedRelativeUrl: formatPublishedScreenRelativeUrl(
        matchedPathname.kind,
        matchedPathname.id,
        parsed.search,
        '',
      ),
    };
  }

  return null;
}

/** 提取 URL pathname 中的中台受控相对路径（兼容反代子路径前缀）；未命中返回 null。 */
function extractControlledPathname(
  pathname: string,
  options: { allowApiPaths: boolean; allowDigitalTwinPaths: boolean; allowSubpathPrefix: boolean },
): string | null {
  if (!pathname || hasUnsafePathSegments(pathname)) return null;
  const prefixes: string[] = [];
  if (options.allowApiPaths) prefixes.push(...DATA_PLATFORM_CONTROLLED_API_PREFIXES);
  if (options.allowDigitalTwinPaths) prefixes.push(DATA_PLATFORM_DIGITAL_TWIN_PREFIX);

  for (const prefix of prefixes) {
    if (pathname.startsWith(prefix) && pathname.length > prefix.length) {
      return pathname;
    }
    if (options.allowSubpathPrefix) {
      const idx = pathname.indexOf(prefix);
      if (idx > 0 && pathname.length > idx + prefix.length) {
        return pathname.slice(idx);
      }
    }
  }
  return null;
}

/**
 * 校验字符串是否为合法的站内数据中台相对路径：
 * - 允许中台大屏/可视化应用路由（如 `/#/bigscreen-designer/published/123`、`/#/visual-apps/123/published`）；
 * - 允许中台受控 API / 资源路径（`/api/v1/files/...`、`/api/v1/videos/...`、`/api/v1/dataflow/...`、
 *   `/api/v1/data-sources/...`、`/api/v1/datasets/...`、`/api/v1/digital-twin/...`、`/digital-twin/...`）；
 * - 严格拒绝任意非受控相对路径（如 `/relative`、`/a.mp4`）、协议相对地址 `//...`、路径穿越 `..` 与控制字符。
 */
export function isControlledDataPlatformRelativeUrl(
  value: string,
  options: ControlledRelativeUrlOptions = {},
): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || containsControlChar(value) || trimmed.includes('\\') || /\s/.test(trimmed)) {
    return false;
  }
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;

  const allowScreenRoutes = options.allowScreenRoutes !== false;
  const allowApiPaths = options.allowApiPaths !== false;
  const allowDigitalTwinPaths = options.allowDigitalTwinPaths !== false;

  if (allowScreenRoutes && parseDataPlatformScreenRoute(trimmed) !== null) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, PLACEHOLDER_ORIGIN);
  } catch {
    return false;
  }
  if (parsed.origin !== PLACEHOLDER_ORIGIN) return false;

  return extractControlledPathname(parsed.pathname, {
    allowApiPaths,
    allowDigitalTwinPaths,
    allowSubpathPrefix: true,
  }) !== null;
}

/**
 * 发布态 URL 清洗函数（供 DIST 打包与 Web Viewer 运行期旧包兜底共用）：
 * 1. 中台大屏路由（`/bigscreen-designer/published|preview/{id}`、`/visual-apps/{id}/published`）：
 *    自动将 `/preview/` 转为 `/published/`，剥离编辑期/内网/旧 origin，输出同源相对路径 `/#/bigscreen-designer/published/{id}`（保留 query）；
 * 2. 指向中台受控路径（`/api/v1/files/`、`/api/v1/videos/`、`/api/v1/dataflow/`、`/api/v1/data-sources/`、
 *    `/api/v1/datasets/`、`/api/v1/digital-twin/`、`/digital-twin/`）的内网/回环或已知编辑期中台绝对 URL：
 *    剥离旧 origin 归一为同源相对路径；
 * 3. 用户配置的第三方外网 URL 保持原样不变。
 */
export function sanitizeDataPlatformUrlForPublish(
  rawUrl: string,
  options: PublishUrlSanitizeOptions = {},
): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed || containsControlChar(rawUrl)) return trimmed;

  const knownOrigins = normalizeOriginSet(options.knownPlatformOrigins);
  const alwaysRelativizeScreenRoute = options.alwaysRelativizeScreenRoute !== false;

  if (!options.skipScreenRouteRewrite) {
    const screenRoute = parseDataPlatformScreenRoute(trimmed);
    if (screenRoute) {
      const isPlatformOrigin = screenRoute.isRelative
        || alwaysRelativizeScreenRoute
        || (screenRoute.hostname !== null && isPrivateOrLoopbackHostname(screenRoute.hostname))
        || (screenRoute.origin !== null && knownOrigins.has(screenRoute.origin.toLowerCase()));
      if (isPlatformOrigin) {
        return screenRoute.publishedRelativeUrl;
      }
      // 非内网且不强制剥离时，若仍为 preview 路由至少将其升级为 published
      if (screenRoute.mode === 'preview' && screenRoute.origin) {
        return `${screenRoute.origin}${screenRoute.publishedRelativeUrl}`;
      }
      return trimmed;
    }
  }

  if (trimmed.startsWith('/')) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    return trimmed;
  }

  const isIntranetOrKnownPlatform = isPrivateOrLoopbackHostname(parsed.hostname)
    || knownOrigins.has(parsed.origin.toLowerCase());
  if (!isIntranetOrKnownPlatform) {
    return trimmed;
  }

  const controlledPath = extractControlledPathname(parsed.pathname, {
    allowApiPaths: true,
    allowDigitalTwinPaths: true,
    allowSubpathPrefix: true,
  });
  if (!controlledPath) {
    return trimmed;
  }

  return `${controlledPath}${parsed.search}${parsed.hash}`;
}

/** 读取浏览器默认页面基准地址；纯 Node 测试环境不存在时返回 undefined。 */
export function getDefaultBrowserPageBaseUrl(): string | undefined {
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
 * 从当前页面 URL 提取反代子路径前缀：
 * - `https://outer.example.com/subpath/digital-twin/projects/123/` → `'/subpath'`
 * - `https://outer.example.com/a/b/digital-twin/releases/123/4/index.html` → `'/a/b'`
 * - `https://outer.example.com/subpath/editor/projects/123/` → `'/subpath'`
 * - `https://outer.example.com/digital-twin/projects/123/` → `''`
 * - `https://outer.example.com/viewer/index.html` → `''`
 */
export function extractDataPlatformMountPrefix(pageBaseUrl?: string): string {
  const effectiveBase = pageBaseUrl?.trim() || getDefaultBrowserPageBaseUrl();
  if (!effectiveBase) return '';

  let parsed: URL;
  try {
    parsed = new URL(effectiveBase);
  } catch {
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin === 'null') {
    return '';
  }

  const pathname = parsed.pathname;
  let prefix = '';
  for (const marker of DEPLOYMENT_MOUNT_MARKERS) {
    const markerIndex = pathname.indexOf(marker);
    if (markerIndex >= 0) {
      prefix = pathname.slice(0, markerIndex).replace(/\/+$/, '');
      break;
    }
  }
  if (!prefix && pathname.endsWith('/digital-twin')) {
    prefix = pathname.slice(0, -'/digital-twin'.length).replace(/\/+$/, '');
  }

  if (!prefix) return '';
  if (!prefix.startsWith('/') || prefix.startsWith('//') || prefix.includes('\\') || hasUnsafePathSegments(prefix)) {
    return '';
  }
  return prefix;
}

/**
 * 将反代子路径前缀应用到根相对路径（根路径部署或已含该前缀时保持不变）。
 */
export function applyDataPlatformMountPrefix(relativePath: string, pageBaseUrl?: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return trimmed;
  const prefix = extractDataPlatformMountPrefix(pageBaseUrl);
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
 * 解析数字孪生 `runtimeConfigEndpoint` 为完整请求 URL：
 * - 根相对路径（如 `/api/v1/digital-twin/runtime-config/detail`）自动适配外网子路径反代前缀；
 * - 根路径部署下保持 `/api/v1/digital-twin/runtime-config/detail` 不变；
 * - 相对路径（如 `./runtime-fixture`）或绝对 HTTP(S) URL 保持原解析行为。
 */
export function resolveDigitalTwinRuntimeConfigEndpointUrl(
  runtimeConfigEndpoint: string,
  pageBaseUrl?: string,
): URL {
  const effectiveBase = pageBaseUrl?.trim() || getDefaultBrowserPageBaseUrl() || PLACEHOLDER_ORIGIN;
  const trimmed = runtimeConfigEndpoint.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return new URL(applyDataPlatformMountPrefix(trimmed, effectiveBase), effectiveBase);
  }
  return new URL(trimmed, effectiveBase);
}

/**
 * 运行期 URL 解析统一入口：
 * - `publishedRuntime = true`：先对旧发布包可能残留的内网绝对地址或 `/preview/` 路由执行发布态清洗，
 *   再将同源相对路径按当前页面（含外网子路径反代前缀）展开为完整 HTTP(S) URL；
 * - `publishedRuntime = false`（桌面编辑器编辑/预览态）：保留编辑期原始 URL，
 *   仅在输入为站内相对路径且有页面基准时安全展开，避免 `new URL()` 缺 base 报错。
 */
export function resolveRuntimePublishedUrl(
  rawUrl: string,
  options: ResolveRuntimePublishedUrlOptions = {},
): string {
  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  const effectiveUrl = options.publishedRuntime
    ? sanitizeDataPlatformUrlForPublish(trimmed, {
        knownPlatformOrigins: options.knownPlatformOrigins,
        skipScreenRouteRewrite: options.skipScreenRouteRewrite,
      })
    : trimmed;

  if (!effectiveUrl.startsWith('/')) {
    return effectiveUrl;
  }

  const effectiveBase = options.pageBaseUrl?.trim() || getDefaultBrowserPageBaseUrl();
  const prefixed = effectiveBase
    ? applyDataPlatformMountPrefix(effectiveUrl, effectiveBase)
    : effectiveUrl;

  if (!effectiveBase) return prefixed;

  try {
    const base = new URL(effectiveBase);
    if (!['http:', 'https:'].includes(base.protocol) || base.origin === 'null') {
      return prefixed;
    }
    const resolved = new URL(prefixed, base);
    return resolved.origin === base.origin ? resolved.toString() : prefixed;
  } catch {
    return prefixed;
  }
}

/** 安全提取 URL 的 origin，支持站内相对路径（自动使用浏览器页面地址作为 base）。 */
export function resolveUrlOriginSafe(rawUrl: string, pageBaseUrl?: string): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  const effectiveBase = pageBaseUrl?.trim() || getDefaultBrowserPageBaseUrl() || 'http://localhost/';
  try {
    const parsed = new URL(rawUrl.trim(), effectiveBase);
    return parsed.origin === 'null' ? '' : parsed.origin;
  } catch {
    return '';
  }
}
