import { containsAsciiControlCharacters } from '../shared/asciiControlCharacters.ts';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  isNodeError,
  isPlainRecord as isPlainObject,
  replaceFileSafely,
} from './ipcSharedUtils.ts';

const INDEX_FILE_NAME = 'data-platform-charts.json';
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
const MAX_QUERY_PAGES = 100;
const MAX_SCREEN_RECORDS = 10_000;
const POSITIVE_IDENTIFIER_PATTERN = /^[1-9]\d{0,63}$/;
const SCREEN_ID_PREFIX = 'data-platform-screen:';

export type DataPlatformChartType = 'SCREEN';

export type SyncedDataPlatformChart = {
  id: string;
  projectId: string;
  screenId: string;
  screenName: string;
  screenCode?: string;
  screenUrl?: string;
  thumbnailUrl?: string;
  name: string;
  chartType: DataPlatformChartType;
};

export type DataPlatformChartIndex = {
  version: 1;
  baseUrl?: string;
  /** 大屏页面地址；开发环境可与 API 服务地址不同。 */
  webBaseUrl?: string;
  projectId: string;
  syncedAt: string;
  charts: SyncedDataPlatformChart[];
};

export type ExecuteDataPlatformChartSyncOptions = {
  baseUrl?: string;
  webBaseUrl?: string;
  projectId: string;
  projectRoot: string;
  syncedAt?: string;
  pageSize?: number;
  requestPage: (pageNum: number, pageSize: number) => Promise<unknown>;
};

type NormalizedScreenPage = {
  records: Record<string, unknown>[];
  total: number;
};

/** 图表索引固定存放在当前业务项目目录内，避免不同项目共享同一份列表。 */
export function getDataPlatformChartIndexPath(projectRoot: string): string {
  return path.join(normalizeProjectRoot(projectRoot), '.babylon-editor', INDEX_FILE_NAME);
}

/**
 * 拉取当前项目已绑定的大屏元数据。所有分页均成功后才替换本地索引。
 */
export async function executeDataPlatformChartSync(
  options: ExecuteDataPlatformChartSyncOptions,
): Promise<DataPlatformChartIndex> {
  if (!isPlainObject(options)) throw new Error('数据中台图表同步参数无效。');
  if (typeof options.requestPage !== 'function') throw new Error('数据中台图表分页请求函数无效。');

  const projectId = normalizePositiveIdentifier(options.projectId, '数据中台项目 ID');
  const projectRoot = normalizeProjectRoot(options.projectRoot);
  const baseUrl = options.baseUrl === undefined ? undefined : normalizeBaseUrl(options.baseUrl);
  const webBaseUrl = options.webBaseUrl === undefined
    ? (baseUrl ? inferDataPlatformWebBaseUrl(baseUrl) : undefined)
    : normalizeBaseUrl(options.webBaseUrl);
  const syncedAt = normalizeTimestamp(options.syncedAt ?? new Date().toISOString());
  const pageSize = normalizePageSize(options.pageSize ?? DEFAULT_PAGE_SIZE);
  const charts: SyncedDataPlatformChart[] = [];
  const chartIds = new Set<string>();
  let receivedScreenCount = 0;
  let expectedTotal: number | null = null;
  let completed = false;

  for (let pageNum = 1; pageNum <= MAX_QUERY_PAGES; pageNum += 1) {
    const payload = await options.requestPage(pageNum, pageSize);
    const page = normalizeScreenPage(payload, pageNum, pageSize);
    if (expectedTotal === null) expectedTotal = page.total;
    else if (page.total !== expectedTotal) {
      throw new Error(`项目大屏分页 total 不一致：期望 ${expectedTotal}，实际 ${page.total}。`);
    }
    receivedScreenCount += page.records.length;
    if (receivedScreenCount > MAX_SCREEN_RECORDS || page.total > MAX_SCREEN_RECORDS) {
      throw new Error(`项目已绑定大屏数量超过 ${MAX_SCREEN_RECORDS} 项限制。`);
    }
    if (receivedScreenCount > page.total) {
      throw new Error(`项目大屏分页记录数 ${receivedScreenCount} 超过响应 total ${page.total}。`);
    }

    page.records.forEach((screen, index) => {
      const chart = createScreenEntry(
        screen,
        projectId,
        receivedScreenCount - page.records.length + index,
        baseUrl,
        webBaseUrl,
      );
      if (chartIds.has(chart.id)) {
        throw new Error(`项目大屏稳定 ID 重复或冲突：${chart.id}`);
      }
      chartIds.add(chart.id);
      charts.push(chart);
    });

    if (receivedScreenCount === page.total) {
      completed = true;
      break;
    }
    if (page.records.length === 0 || page.records.length < pageSize) {
      throw new Error(`项目大屏分页未取完 total：已获取 ${receivedScreenCount}，应获取 ${page.total}。`);
    }
  }

  if (!completed) throw new Error(`项目大屏分页超过 ${MAX_QUERY_PAGES} 页限制。`);

  const index = normalizeDataPlatformChartIndex({
    version: 1,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(webBaseUrl === undefined ? {} : { webBaseUrl }),
    projectId,
    syncedAt,
    charts,
  });
  await writeDataPlatformChartIndex(projectRoot, index);
  return index;
}

/** 原子写入图表索引，失败时不会留下半份 JSON 或覆盖可用旧索引。 */
export async function writeDataPlatformChartIndex(
  projectRoot: string,
  index: DataPlatformChartIndex,
): Promise<DataPlatformChartIndex> {
  const normalized = normalizeDataPlatformChartIndex(index);
  const indexPath = getDataPlatformChartIndexPath(projectRoot);
  const parentRoot = path.dirname(indexPath);
  const temporaryPath = path.join(parentRoot, `.${INDEX_FILE_NAME}.tmp-${randomUUID()}`);

  await fs.mkdir(parentRoot, { recursive: true });
  await fs.writeFile(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  try {
    await replaceFile(temporaryPath, indexPath);
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
  return normalized;
}

/** 读取当前项目图表索引，并可同时校验绑定项目和数据中台地址。 */
export async function readDataPlatformChartIndex(
  projectRoot: string,
  expectedProjectId: string,
  expectedBaseUrl?: string,
  expectedWebBaseUrl?: string,
): Promise<DataPlatformChartIndex> {
  const projectId = normalizePositiveIdentifier(expectedProjectId, '数据中台项目 ID');
  const baseUrl = expectedBaseUrl === undefined ? undefined : normalizeBaseUrl(expectedBaseUrl);
  const webBaseUrl = expectedWebBaseUrl === undefined
    ? (baseUrl ? inferDataPlatformWebBaseUrl(baseUrl) : undefined)
    : normalizeBaseUrl(expectedWebBaseUrl);
  try {
    const parsed = JSON.parse(await readUtf8File(getDataPlatformChartIndexPath(projectRoot), '数据中台大屏索引')) as unknown;
    const normalized = rebaseLegacyScreenUrls(
      normalizeDataPlatformChartIndex(parsed),
      baseUrl,
      webBaseUrl,
    );
    if (normalized.projectId !== projectId) {
      throw new Error(`图表索引项目不匹配：期望 ${projectId}，实际 ${normalized.projectId}。`);
    }
    if (baseUrl !== undefined && normalized.baseUrl !== baseUrl) {
      throw new Error('图表索引数据中台地址与当前项目绑定不匹配。');
    }
    if (webBaseUrl !== undefined && normalized.webBaseUrl !== undefined && normalized.webBaseUrl !== webBaseUrl) {
      return createStaleDataPlatformChartIndex(projectId, baseUrl, webBaseUrl);
    }
    return normalized;
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return {
        version: 1,
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(webBaseUrl === undefined ? {} : { webBaseUrl }),
        projectId,
        syncedAt: new Date(0).toISOString(),
        charts: [],
      };
    }
    throw error;
  }
}

/** 校验磁盘格式并保持可选字段不被无意义补齐。 */
export function normalizeDataPlatformChartIndex(value: unknown): DataPlatformChartIndex {
  if (!isPlainObject(value) || value.version !== 1 || !Array.isArray(value.charts)) {
    throw new Error('数据中台图表索引版本或结构无效。');
  }

  const projectId = normalizePositiveIdentifier(value.projectId, '图表索引 projectId');
  const baseUrl = value.baseUrl === undefined ? undefined : normalizeBaseUrl(value.baseUrl);
  const webBaseUrl = value.webBaseUrl === undefined
    ? (baseUrl ? inferDataPlatformWebBaseUrl(baseUrl) : undefined)
    : normalizeBaseUrl(value.webBaseUrl);
  const chartIds = new Set<string>();
  const charts: SyncedDataPlatformChart[] = [];
  value.charts.forEach((chart, index) => {
    if (isPlainObject(chart) && isLegacyWidgetChartType(chart.chartType)) return;
    const normalized = normalizeChartEntry(chart, projectId, index, baseUrl, webBaseUrl);
    if (chartIds.has(normalized.id)) throw new Error(`图表索引存在重复稳定 ID：${normalized.id}`);
    chartIds.add(normalized.id);
    charts.push(normalized);
  });
  if (charts.length > MAX_SCREEN_RECORDS) throw new Error(`项目大屏数量超过 ${MAX_SCREEN_RECORDS} 项限制。`);

  return {
    version: 1,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(webBaseUrl === undefined ? {} : { webBaseUrl }),
    projectId,
    syncedAt: normalizeTimestamp(value.syncedAt),
    charts,
  };
}

function normalizeScreenPage(value: unknown, expectedPageNum: number, expectedPageSize: number): NormalizedScreenPage {
  if (!isPlainObject(value)) throw new Error('数据中台项目大屏响应结构不正确。');
  if (value.success !== true) {
    throw new Error(normalizeOptionalText(value.message) ?? '数据中台项目大屏查询失败。');
  }
  if (!isPlainObject(value.data) || !Array.isArray(value.data.records)) {
    throw new Error('数据中台项目大屏响应缺少 data.records。');
  }

  const pageNum = normalizeOptionalPageEcho(
    value.data.pageNum ?? value.data.current,
    expectedPageNum,
    '项目大屏响应 pageNum',
  );
  const pageSize = normalizeOptionalPageEcho(
    value.data.pageSize ?? value.data.size,
    expectedPageSize,
    '项目大屏响应 pageSize',
  );
  if (pageNum !== expectedPageNum) {
    throw new Error(`项目大屏响应页码 pageNum 不一致：期望 ${expectedPageNum}，实际 ${pageNum}。`);
  }
  if (pageSize !== expectedPageSize) {
    throw new Error(`项目大屏响应 pageSize 不一致：期望 ${expectedPageSize}，实际 ${pageSize}。`);
  }

  return {
    records: value.data.records.map((record, index) => {
      if (!isPlainObject(record)) throw new Error(`项目大屏响应第 ${index + 1} 项不是对象。`);
      return record;
    }),
    total: normalizeNonNegativeInteger(value.data.total, '项目大屏响应 total'),
  };
}

function createScreenEntry(
  screen: Record<string, unknown>,
  projectId: string,
  screenIndex: number,
  baseUrl?: string,
  webBaseUrl?: string,
): SyncedDataPlatformChart {
  const screenId = normalizePositiveIdentifier(screen.screenId, `第 ${screenIndex + 1} 项 screenId（大屏 ID）`);
  const screenName = normalizeRequiredText(screen.screenName, `第 ${screenIndex + 1} 项大屏名称`, 256);
  const screenCode = normalizeOptionalText(screen.screenCode, 256);
  const preferredScreenUrl = resolveRawScreenUrlFromRecord(screen);
  const preferPublishedRoute = isPublishedScreenRecord(screen);
  const screenUrl = normalizeScreenUrlOrDefault(
    preferredScreenUrl,
    screenId,
    baseUrl,
    webBaseUrl,
    preferPublishedRoute,
  );
  const thumbnailUrl = normalizeOptionalHttpUrl(screen.thumbnailUrl, baseUrl);
  return {
    id: `${SCREEN_ID_PREFIX}${projectId}:${screenId}`,
    projectId,
    screenId,
    screenName,
    ...(screenCode === undefined ? {} : { screenCode }),
    ...(screenUrl === undefined ? {} : { screenUrl }),
    ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
    name: screenName,
    chartType: 'SCREEN',
  };
}

/** 优先读取已发布大屏地址字段，避免已发布大屏被误回退到需登录的预览地址。 */
function resolveRawScreenUrlFromRecord(screen: Record<string, unknown>): unknown {
  if (typeof screen.screenUrl === 'string' && screen.screenUrl.trim()) return screen.screenUrl;
  if (typeof screen.publishedUrl === 'string' && screen.publishedUrl.trim()) return screen.publishedUrl;
  if (typeof screen.publishedScreenUrl === 'string' && screen.publishedScreenUrl.trim()) return screen.publishedScreenUrl;
  return screen.screenUrl;
}

/** 识别中台大屏元数据中的已发布状态标记；无发布标记时编辑态继续兼容预览兜底。 */
function isPublishedScreenRecord(screen: Record<string, unknown>): boolean {
  if (screen.published === true || screen.isPublished === true) return true;
  const status = typeof screen.publishStatus === 'string'
    ? screen.publishStatus.trim().toUpperCase()
    : typeof screen.status === 'string'
      ? screen.status.trim().toUpperCase()
      : '';
  if (status === 'PUBLISHED' || status === 'ONLINE') return true;
  const publishedVersion = screen.publishedVersionId ?? screen.currentPublishedVersionId ?? screen.latestPublishedVersionId;
  if (typeof publishedVersion === 'string' && POSITIVE_IDENTIFIER_PATTERN.test(publishedVersion.trim())) return true;
  if (typeof publishedVersion === 'number' && Number.isSafeInteger(publishedVersion) && publishedVersion > 0) return true;
  return false;
}

function normalizeChartEntry(
  value: unknown,
  projectId: string,
  index: number,
  baseUrl?: string,
  webBaseUrl?: string,
): SyncedDataPlatformChart {
  if (!isPlainObject(value)) throw new Error(`图表索引第 ${index + 1} 项不是对象。`);
  const entryProjectId = normalizePositiveIdentifier(value.projectId, `图表索引第 ${index + 1} 项 projectId`);
  if (entryProjectId !== projectId) throw new Error(`图表索引第 ${index + 1} 项所属项目不匹配。`);
  const screenId = normalizePositiveIdentifier(value.screenId, `图表索引第 ${index + 1} 项 screenId`);
  if (value.chartType !== 'SCREEN') throw new Error(`图表索引第 ${index + 1} 项 chartType 无效。`);
  if (value.widgetId !== undefined || value.pageKey !== undefined) {
    throw new Error(`图表索引第 ${index + 1} 项大屏不能包含 widgetId 或 pageKey。`);
  }
  const expectedId = `${SCREEN_ID_PREFIX}${projectId}:${screenId}`;
  if (value.id !== expectedId) throw new Error(`图表索引第 ${index + 1} 项稳定 ID 无效。`);
  const screenCode = normalizeOptionalText(value.screenCode, 256);
  const screenUrl = normalizeScreenUrlOrDefault(value.screenUrl, screenId, baseUrl, webBaseUrl);
  const thumbnailUrl = normalizeOptionalHttpUrl(value.thumbnailUrl, baseUrl);

  return {
    id: expectedId,
    projectId,
    screenId,
    screenName: normalizeRequiredText(value.screenName, `图表索引第 ${index + 1} 项 screenName`, 256),
    ...(screenCode === undefined ? {} : { screenCode }),
    ...(screenUrl === undefined ? {} : { screenUrl }),
    ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }),
    name: normalizeRequiredText(value.name, `图表索引第 ${index + 1} 项 name`, 256),
    chartType: 'SCREEN',
  };
}

/**
 * 旧版本已把 hash-only 大屏地址错误地固化到 API 根地址；读取时按当前绑定的页面地址即时修正，
 * 让用户无需等待网络同步完成即可拖拽历史卡片。只有 URL 的路径、来源与旧根地址完全一致且仅携带
 * `#/...` 片段时才迁移，避免改写用户明确填写的外部完整地址。
 */
function rebaseLegacyScreenUrls(
  index: DataPlatformChartIndex,
  expectedBaseUrl?: string,
  expectedWebBaseUrl?: string,
): DataPlatformChartIndex {
  if (!expectedWebBaseUrl) return index;
  if (index.webBaseUrl === expectedWebBaseUrl) return index;

  const sourceBaseUrl = index.webBaseUrl ?? index.baseUrl ?? expectedBaseUrl;
  const charts = index.charts.map((chart) => {
    if (!sourceBaseUrl) return chart;
    const rebasedUrl = rebaseLegacyHashScreenUrl(chart.screenUrl, sourceBaseUrl, expectedWebBaseUrl);
    if (!rebasedUrl || rebasedUrl === chart.screenUrl) return chart;
    return { ...chart, screenUrl: rebasedUrl };
  });
  const staleScreenUrl = charts.some((chart, indexInCharts) => {
    const originalUrl = index.charts[indexInCharts]?.screenUrl;
    if (!originalUrl) return false;
    return chart.screenUrl === originalUrl && !isHashScreenUrlOnBase(originalUrl, expectedWebBaseUrl);
  });
  if (staleScreenUrl) {
    return createStaleDataPlatformChartIndex(index.projectId, expectedBaseUrl ?? index.baseUrl, expectedWebBaseUrl);
  }

  return {
    ...index,
    webBaseUrl: expectedWebBaseUrl,
    charts,
  };
}

function createStaleDataPlatformChartIndex(
  projectId: string,
  baseUrl: string | undefined,
  webBaseUrl: string,
): DataPlatformChartIndex {
  return {
    version: 1,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    webBaseUrl,
    projectId,
    syncedAt: new Date(0).toISOString(),
    charts: [],
  };
}

/** 判断大屏地址是否只是指定根地址上的 hash-only 页面，用于识别可安全迁移的历史 URL。 */
function isHashScreenUrlOnBase(screenUrl: string, baseUrl: string): boolean {
  try {
    const parsed = new URL(screenUrl);
    const root = new URL(`${baseUrl.replace(/\/+$/, '')}/`);
    const normalizePath = (value: string): string => value.replace(/\/+$/, '') || '/';
    return parsed.origin === root.origin
      && normalizePath(parsed.pathname) === normalizePath(root.pathname)
      && !parsed.search
      && parsed.hash.startsWith('#/');
  } catch {
    return false;
  }
}

function rebaseLegacyHashScreenUrl(
  screenUrl: string | undefined,
  sourceBaseUrl: string,
  targetBaseUrl: string,
): string | undefined {
  if (!screenUrl) return undefined;

  try {
    const source = new URL(screenUrl);
    const sourceRoot = new URL(`${sourceBaseUrl.replace(/\/+$/, '')}/`);
    const targetRoot = new URL(`${targetBaseUrl.replace(/\/+$/, '')}/`);
    const normalizePath = (value: string): string => value.replace(/\/+$/, '') || '/';

    if (
      source.origin !== sourceRoot.origin
      || normalizePath(source.pathname) !== normalizePath(sourceRoot.pathname)
      || source.search
      || !source.hash.startsWith('#/')
    ) return undefined;

    targetRoot.hash = source.hash;
    return targetRoot.toString();
  } catch {
    return undefined;
  }
}

function isLegacyWidgetChartType(value: unknown): boolean {
  return value === 'LINE_CHART' || value === 'BAR_CHART' || value === 'PIE_CHART';
}

function normalizePositiveIdentifier(value: unknown, label: string): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error(`${label} 必须是字符串，数字值超出 JavaScript 安全整数范围。`);
    value = String(value);
  }
  if (typeof value !== 'string' || !POSITIVE_IDENTIFIER_PATTERN.test(value.trim())) {
    throw new Error(`${label} 必须是规范正十进制字符串。`);
  }
  return value.trim();
}

function normalizeProjectRoot(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || !path.isAbsolute(value.trim())) {
    throw new Error('图表索引项目根目录必须是绝对路径。');
  }
  return path.resolve(value.trim());
}

function normalizeBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('数据中台地址不能为空。');
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('数据中台地址格式无效。');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('数据中台地址仅支持不含凭据的 HTTP/HTTPS URL。');
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

/** 源码单测会直接加载本模块，因此在此保持无本地模块依赖的兼容推导。 */
function inferDataPlatformWebBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl.trim());
    if (isPrivateOrLocalHostname(url.hostname) && (url.port === '8086' || url.port === '18087')) {
      url.port = '8001';
    }
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return baseUrl.trim().replace(/\/+$/, '');
  }
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (normalized === 'localhost' || normalized === '::1' || normalized === '[::1]') return true;
  if (/^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (/^10\.(?:\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (/^192\.168\.(?:\d{1,3}\.)\d{1,3}$/.test(normalized)) return true;
  const private172 = normalized.match(/^172\.(\d{1,3})\.(?:\d{1,3}\.)\d{1,3}$/);
  if (!private172) return false;
  const secondOctet = Number(private172[1]);
  return secondOctet >= 16 && secondOctet <= 31;
}

function normalizeTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('图表同步时间无效。');
  return new Date(value).toISOString();
}

function normalizePageSize(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_PAGE_SIZE) {
    throw new Error(`图表同步 pageSize 必须是 1-${MAX_PAGE_SIZE} 的整数。`);
  }
  return value as number;
}

function normalizeNonNegativeInteger(value: unknown, label: string): number {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (!/^\d+$/.test(normalized)) throw new Error(`${label} 必须是非负安全整数。`);
    value = Number(normalized);
  }
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} 必须是非负安全整数。`);
  return value as number;
}

/** 兼容旧版项目关系接口不回显分页字段，以及 MyBatis Page 的 current/size 字段。 */
function normalizeOptionalPageEcho(value: unknown, fallback: number, label: string): number {
  return value === undefined || value === null
    ? fallback
    : normalizeNonNegativeInteger(value, label);
}

/** 将中台返回的相对地址固化为绝对 HTTP(S) URL，非法地址只降级为无预览元数据。 */
function normalizeOptionalHttpUrl(value: unknown, baseUrl?: string): string | undefined {
  const normalized = normalizeOptionalText(value, 2048);
  if (!normalized) return undefined;

  let parsed: URL;
  try {
    parsed = baseUrl
      ? new URL(normalized, `${baseUrl.replace(/\/+$/, '')}/`)
      : new URL(normalized);
  } catch {
    return undefined;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    return undefined;
  }
  return parsed.toString();
}

/** 将大屏页面地址解析到 Web 根；若历史数据把 hash 页面写成 API 根地址，则迁移到页面根。 */
function normalizeScreenUrl(
  value: unknown,
  apiBaseUrl?: string,
  webBaseUrl?: string,
): string | undefined {
  const normalized = normalizeOptionalText(value, 2048);
  if (!normalized) return undefined;

  let parsed: URL;
  try {
    parsed = webBaseUrl
      ? new URL(normalized, `${webBaseUrl.replace(/\/+$/, '')}/`)
      : apiBaseUrl
        ? new URL(normalized, `${apiBaseUrl.replace(/\/+$/, '')}/`)
        : new URL(normalized);
  } catch {
    return undefined;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    return undefined;
  }

  const resolved = parsed.toString();
  if (!apiBaseUrl || !webBaseUrl || apiBaseUrl === webBaseUrl || !parsed.hash.startsWith('#/')) {
    return resolved;
  }

  return rebaseLegacyHashScreenUrl(resolved, apiBaseUrl, webBaseUrl) ?? resolved;
}

/** 中台未回显页面地址时，已发布大屏优先指向发布页，未发布大屏编辑态回退预览页；显式非法地址保持无预览。 */
function normalizeScreenUrlOrDefault(
  value: unknown,
  screenId: string,
  apiBaseUrl?: string,
  webBaseUrl?: string,
  preferPublished = false,
): string | undefined {
  const normalized = normalizeScreenUrl(value, apiBaseUrl, webBaseUrl);
  if (normalized !== undefined) return normalized;
  if (value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== '')) return undefined;

  const pageBaseUrl = webBaseUrl ?? apiBaseUrl;
  if (!pageBaseUrl) return undefined;
  const routeSegment = preferPublished ? 'published' : 'preview';
  try {
    const generated = new URL(
      `${pageBaseUrl.replace(/\/+$/, '')}/#/bigscreen-designer/${routeSegment}/${screenId}`,
    );
    return (generated.protocol === 'http:' || generated.protocol === 'https:')
      && !generated.username
      && !generated.password
      ? generated.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeRequiredText(value: unknown, label: string, maxLength: number): string {
  const normalized = normalizeOptionalText(value, maxLength);
  if (!normalized) throw new Error(`${label} 不能为空或格式无效。`);
  return normalized;
}

function normalizeOptionalText(value: unknown, maxLength = 1024): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength || containsAsciiControlCharacters(normalized)) return undefined;
  return normalized;
}

async function replaceFile(sourcePath: string, targetPath: string): Promise<void> {
  await replaceFileSafely(sourcePath, targetPath, {
    targetLabel: '图表索引目标路径',
    actionLabel: '替换图表索引',
    windowsRetry: true,
  });
}
