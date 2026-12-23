import type { Net } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { decodeUtf8Text, readUtf8File } from '../shared/strictUtf8.js';
import { parseDataPlatformJson } from '../shared/dataPlatformJson.ts';
import type { FileDownloadProgress } from '../shared/remoteDownloadProgress.js';
import { isPlainObject, replaceFileSafely, sha256File } from './ipcSharedUtils.ts';

const require = createRequire(import.meta.url);

const MAX_ERROR_RESPONSE_BYTES = 32 * 1024;
const MAX_JSON_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_ARCHIVE_ENTRY_COUNT = 100_000;
const EXTRACT_ZIP_CONCURRENCY = 10;
const PROBE_METADATA_DEFAULT_TIMEOUT_MS = 15_000;
const MIN_FREE_DISK_RESERVE_BYTES = 64n * 1024n * 1024n;
const FILE_SYSTEM_ENTRY_OVERHEAD_BYTES = 16n * 1024n;
const SHA256_HEX_HEADER_PATTERN = /^[0-9a-f]{64}$/i;
const DIRECT_SHA256_HEADER_NAMES = [
  'x-content-sha256',
  'x-package-sha256',
  'x-file-sha256',
  'x-checksum-sha256',
  'content-sha256',
] as const;

export type DownloadRemoteFileOptions = {
  baseUrl: string;
  remoteUrl: string;
  destinationPath: string;
  maxBytes?: number;
  signal: AbortSignal;
  timeoutMs: number;
  context: string;
  resumeKey?: string;
  partialDirectoryPath?: string;
  partialTtlMs?: number;
  onChunk?: (chunk: Uint8Array) => void;
  onBytes?: (bytes: number) => void;
  /** 写入完成后的文件绝对字节进度，包含续传前缀；总大小未知时为null。 */
  onProgress?: (progress: FileDownloadProgress) => void;
  /** 开启后在流式落盘期间顺带计算完整文件 SHA-256（断点续传场景下对落盘完整文件补算）。 */
  computeSha256?: boolean;
  fetchImpl?: typeof globalThis.fetch;
};

export type DownloadRemoteFileResult = {
  bytes: number;
  contentType: string;
  finalUrl: string;
  etag: string | null;
  contentSha256: string | null;
  sha256?: string;
  resumedBytes: number;
};

export type ProbeRemoteFileMetadataOptions = {
  baseUrl: string;
  remoteUrl: string;
  signal: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof globalThis.fetch;
};

export type RemoteFileHeadMetadata = {
  etag: string | null;
  contentSha256: string | null;
  contentLength: number | null;
  finalUrl: string;
};

type UnzipEntry = {
  path: string;
  type: 'Directory' | 'File';
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  externalFileAttributes: number;
  stream: () => Readable;
};

type UnzipDirectory = {
  files: UnzipEntry[];
};

type UnzipperModule = {
  Open: {
    file: (archivePath: string) => Promise<UnzipDirectory>;
  };
};

let unzipperModule: UnzipperModule | null = null;

function getUnzipper(): UnzipperModule {
  unzipperModule ??= require('unzipper') as UnzipperModule;
  return unzipperModule;
}

/** 回滚不完整时要求调用方保留 staging/backup，避免清理掉唯一可恢复副本。 */
export class DataPlatformRollbackError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DataPlatformRollbackError';
  }
}

/** JSON 请求的 HTTP 错误保留现有消息，同时提供无需解析文案的状态与业务错误码。 */
export class DataPlatformHttpError extends Error {
  readonly httpStatus: number;
  readonly businessCode: string | null;
  constructor(message: string, httpStatus: number, businessCode: string | null) {
    super(message);
    this.name = 'DataPlatformHttpError';
    this.httpStatus = httpStatus;
    this.businessCode = businessCode;
  }
}

/** 按数据中台 Base URL 解析相对下载地址，并拒绝危险协议与内嵌凭据。 */
export function resolveDataPlatformRemoteUrl(baseUrl: string, value: string): URL {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('数据中台返回了空的文件地址。');
  }

  let base: URL;
  let resolved: URL;
  try {
    base = new URL(baseUrl);
    const normalizedBase = new URL(base.toString());
    normalizedBase.search = '';
    normalizedBase.hash = '';
    normalizedBase.pathname = `${normalizedBase.pathname.replace(/\/+$/, '')}/`;
    resolved = new URL(value.trim(), normalizedBase);
  } catch {
    throw new Error('数据中台文件地址格式不正确。');
  }

  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    throw new Error(`数据中台文件地址仅支持 HTTP/HTTPS：${resolved.protocol}`);
  }
  if (resolved.username || resolved.password) {
    throw new Error('数据中台文件地址不能包含账号或密码。');
  }
  if (resolved.origin !== base.origin) {
    throw new Error('数据中台文件地址必须与已配置服务地址同源。');
  }

  resolved.hash = '';
  return resolved;
}

/** 判断 candidate 是否严格位于 root 内部。 */
export function isPathInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** 校验待操作路径位于预期根目录，防止计算路径越界。 */
export function assertPathInside(root: string, candidate: string, label: string): void {
  if (!isPathInside(root, candidate)) {
    throw new Error(`${label} 超出允许目录。`);
  }
}

/** 发起有大小上限和超时控制的 JSON POST 请求。 */
export async function requestDataPlatformJson(options: {
  baseUrl: string;
  endpointPath: string;
  body: unknown;
  signal: AbortSignal;
  timeoutMs: number;
  context: string;
  /** 仅由主进程受控调用方提供，不从 renderer 转发任意请求头。 */
  authorization?: string;
  fetchImpl?: typeof globalThis.fetch;
}): Promise<unknown> {
  const endpoint = resolveDataPlatformRemoteUrl(options.baseUrl, options.endpointPath);
  const fetchImpl = options.fetchImpl ?? await resolveElectronFetch();
  const requestController = new AbortController();
  let timedOut = false;
  const abortFromParent = () => requestController.abort();
  options.signal.addEventListener('abort', abortFromParent, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    requestController.abort();
  }, options.timeoutMs);

  try {
    if (options.signal.aborted) throw createCanceledError();

    const response = await fetchImpl(endpoint.toString(), {
      method: 'POST',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json; charset=utf-8',
        ...(options.authorization ? { Authorization: options.authorization } : {}),
      },
      body: JSON.stringify(options.body),
      signal: requestController.signal,
    });
    const responseText = await readResponseTextWithLimit(response, MAX_JSON_RESPONSE_BYTES, options.context);

    if (!response.ok) {
      const detail = readResponseMessage(responseText);
      throw new DataPlatformHttpError(`${options.context}返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`,
        response.status, readResponseBusinessCode(responseText));
    }

    try {
      return parseDataPlatformJson(responseText);
    } catch {
      throw new Error(`${options.context}响应不是有效 JSON。`);
    }
  } catch (error) {
    if (timedOut) throw new Error(`${options.context}超时，请稍后重试。`, { cause: error });
    if (options.signal.aborted) throw createCanceledError();
    if (error instanceof Error && error.message.startsWith(options.context)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${options.context}失败：${message}`, { cause: error });
  } finally {
    clearTimeout(timeout);
    options.signal.removeEventListener('abort', abortFromParent);
  }
}

/** 以稳定 partial 文件承接远程响应；服务端支持 Range/强 ETag 时可在 24 小时内安全续传。 */
export async function downloadRemoteFile(options: DownloadRemoteFileOptions): Promise<DownloadRemoteFileResult> {
  if (options.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0)) {
    throw new Error(`${options.context}文件大小上限无效。`);
  }

  const remoteUrl = resolveDataPlatformRemoteUrl(options.baseUrl, options.remoteUrl);
  const fetchImpl = options.fetchImpl ?? await resolveElectronFetch();
  const requestController = new AbortController();
  let timedOut = false;
  const abortFromParent = () => requestController.abort();
  options.signal.addEventListener('abort', abortFromParent, { once: true });
  const timeout = setTimeout(() => { timedOut = true; requestController.abort(); }, options.timeoutMs);
  const partialFileName = options.resumeKey
    ? `${sanitizeResumeKey(options.resumeKey)}.partial`
    : `${path.basename(options.destinationPath)}.partial-${randomUUID()}`;
  const partialRoot = options.partialDirectoryPath
    ? path.resolve(options.partialDirectoryPath)
    : path.dirname(options.destinationPath);
  const partialPath = path.join(partialRoot, partialFileName);
  const metadataPath = `${partialPath}.json`;
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  let responseEtag: string | null = null;
  let activeResponseBody: ReadableStream<Uint8Array> | null = null;
  let bodyConsumed = false;

  try {
    if (options.signal.aborted) throw createCanceledError();
    await fs.mkdir(path.dirname(options.destinationPath), { recursive: true });
    await fs.mkdir(partialRoot, { recursive: true });
    const resume = options.resumeKey
      ? await readResumeMetadata(partialPath, metadataPath, remoteUrl.toString(), options.partialTtlMs ?? 24 * 60 * 60_000)
      : null;
    const baseHeaders: Record<string, string> = { Accept: '*/*', 'Cache-Control': 'no-store' };
    const resumeHeaders = resume && resume.bytes > 0
      ? { ...baseHeaders, Range: `bytes=${resume.bytes}-`, 'If-Range': resume.etag }
      : baseHeaders;
    let response = await fetchImpl(remoteUrl.toString(), {
      method: 'GET', redirect: 'error', headers: resumeHeaders, signal: requestController.signal,
    });
    await assertDownloadResponse(response, options.context);

    responseEtag = normalizeStrongEtag(response.headers.get('etag'));
    let resumed = Boolean(
      resume
      && response.status === 206
      && responseEtag === resume.etag
      && isMatchingContentRange(response.headers.get('content-range'), resume.bytes),
    );

    if (response.status === 206 && !resumed) {
      await response.body?.cancel().catch(() => undefined);
      if (!resume) throw new Error(`${options.context}在未请求 Range 时返回了 206。`);
      await fs.rm(partialPath, { force: true });
      await fs.rm(metadataPath, { force: true });
      response = await fetchImpl(remoteUrl.toString(), {
        method: 'GET', redirect: 'error', headers: baseHeaders, signal: requestController.signal,
      });
      await assertDownloadResponse(response, options.context);
      if (response.status === 206) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`${options.context}无法从文件起点重新下载。`);
      }
      responseEtag = normalizeStrongEtag(response.headers.get('etag'));
      resumed = false;
    } else if (resume && !resumed) {
      await fs.rm(partialPath, { force: true });
      await fs.rm(metadataPath, { force: true });
    }

    if (!response.body) throw new Error(`${options.context}响应没有文件内容。`);
    activeResponseBody = response.body;
    const diskWriteBudget = await resolveDiskWriteBudget(partialRoot, options.context);
    const resumedBytes = resumed ? resume!.bytes : 0;
    const declaredLengthHeader = response.headers.get('content-length');
    let expectedTotalBytes: number | null = null;
    if (declaredLengthHeader !== null) {
      const declaredLength = Number(declaredLengthHeader);
      if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
        throw new Error(`${options.context}响应 Content-Length 无效。`);
      }
      if (options.maxBytes !== undefined && resumedBytes + declaredLength > options.maxBytes) {
        throw new Error(`${options.context}超过允许大小。`);
      }
      assertWithinDiskWriteBudget(BigInt(declaredLength), diskWriteBudget, options.context);
      const encoding = response.headers.get('content-encoding');
      if (!encoding || encoding.toLowerCase() === 'identity') expectedTotalBytes = resumedBytes + declaredLength;
    }
    if (options.maxBytes !== undefined && resumedBytes >= options.maxBytes && response.status === 206) {
      throw new Error(`${options.context}续传起点已达到文件大小上限。`);
    }
    const rangeTotal = response.status === 206 ? response.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] : undefined;
    const contentEncoding = response.headers.get('content-encoding');
    if (rangeTotal && (!contentEncoding || contentEncoding.toLowerCase() === 'identity')) {
      const total = Number(rangeTotal);
      if (Number.isSafeInteger(total) && total >= resumedBytes) expectedTotalBytes = total;
    }

    handle = await fs.open(partialPath, resumed ? 'a' : 'wx');
    let totalBytes = resumedBytes;
    let streamedBytes = 0n;
    const responseContentSha256 = extractTrustedRemoteSha256(response.headers);
    const streamHasher = options.computeSha256 && resumedBytes === 0 ? createHash('sha256') : null;
    options.onProgress?.({ downloadedBytes: totalBytes, totalBytes: expectedTotalBytes });
    bodyConsumed = true;
    for await (const rawChunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      if (options.signal.aborted) throw createCanceledError();
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalBytes += chunk.byteLength;
      if (options.maxBytes !== undefined && totalBytes > options.maxBytes) {
        throw new Error(`${options.context}超过允许大小。`);
      }
      streamedBytes += BigInt(chunk.byteLength);
      assertWithinDiskWriteBudget(streamedBytes, diskWriteBudget, options.context);
      await writeBufferFully(handle, chunk);
      streamHasher?.update(chunk);
      options.onChunk?.(chunk);
      options.onBytes?.(chunk.byteLength);
      options.onProgress?.({ downloadedBytes: totalBytes,
        totalBytes: expectedTotalBytes !== null && totalBytes <= expectedTotalBytes ? expectedTotalBytes : null });
    }
    activeResponseBody = null;
    await handle.sync();
    await handle.close();
    handle = null;
    await replaceFileSafely(partialPath, options.destinationPath, { windowsRetry: true });
    await fs.rm(metadataPath, { force: true });
    const computedSha256 = options.computeSha256
      ? (streamHasher
        ? streamHasher.digest('hex')
        : await sha256File(options.destinationPath, options.signal, () => {
          if (options.signal.aborted) throw createCanceledError();
        }))
      : undefined;
    options.onProgress?.({ downloadedBytes: totalBytes, totalBytes });
    return {
      bytes: totalBytes,
      contentType: response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '',
      finalUrl: response.url || remoteUrl.toString(),
      etag: responseEtag,
      contentSha256: responseContentSha256,
      ...(computedSha256 ? { sha256: computedSha256 } : {}),
      resumedBytes,
    };
  } catch (error) {
    if (activeResponseBody && !bodyConsumed) {
      await activeResponseBody.cancel(error).catch(() => undefined);
    }
    if (handle) await handle.close().catch(() => undefined);
    if (!options.resumeKey) {
      await fs.rm(partialPath, { force: true }).catch(() => undefined);
      await fs.rm(metadataPath, { force: true }).catch(() => undefined);
    } else {
      const stat = await fs.stat(partialPath).catch(() => null);
      if (stat?.isFile() && responseEtag) {
        const metadata = { url: remoteUrl.toString(), etag: responseEtag, bytes: stat.size, updatedAt: new Date().toISOString() };
        await fs.writeFile(metadataPath, JSON.stringify(metadata), 'utf8').catch(() => undefined);
      } else {
        await fs.rm(partialPath, { force: true }).catch(() => undefined);
        await fs.rm(metadataPath, { force: true }).catch(() => undefined);
      }
    }
    if (timedOut) throw new Error(`${options.context}超时，请稍后重试。`, { cause: error });
    if (options.signal.aborted) throw createCanceledError();
    throw error;
  } finally {
    clearTimeout(timeout);
    options.signal.removeEventListener('abort', abortFromParent);
  }
}

async function assertDownloadResponse(response: Response, context: string): Promise<void> {
  if (response.ok) return;
  const errorText = await readResponseTextWithLimit(response, MAX_ERROR_RESPONSE_BYTES, context);
  const detail = readResponseMessage(errorText);
  throw new Error(`${context}返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`);
}

/**
 * 发起轻量 HEAD 探测，仅提取强 ETag、可信 SHA-256 头与 Content-Length。
 * 服务端不支持 HEAD、返回非 2xx 或网络超时时安全返回 null，由调用方回退完整 GET 下载；
 * 仅在外部 signal 主动取消时抛出取消错误。
 */
export async function probeRemoteFileMetadata(
  options: ProbeRemoteFileMetadataOptions,
): Promise<RemoteFileHeadMetadata | null> {
  if (options.signal.aborted) throw createCanceledError();
  const remoteUrl = resolveDataPlatformRemoteUrl(options.baseUrl, options.remoteUrl);
  const fetchImpl = options.fetchImpl ?? await resolveElectronFetch();
  const requestController = new AbortController();
  const abortFromParent = () => requestController.abort();
  options.signal.addEventListener('abort', abortFromParent, { once: true });
  const timeout = setTimeout(
    () => requestController.abort(),
    options.timeoutMs ?? PROBE_METADATA_DEFAULT_TIMEOUT_MS,
  );

  try {
    if (options.signal.aborted) throw createCanceledError();
    const response = await fetchImpl(remoteUrl.toString(), {
      method: 'HEAD',
      redirect: 'error',
      headers: { Accept: '*/*', 'Cache-Control': 'no-store' },
      signal: requestController.signal,
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) return null;

    const encoding = response.headers.get('content-encoding');
    const contentLengthHeader = response.headers.get('content-length');
    let contentLength: number | null = null;
    if (contentLengthHeader !== null && (!encoding || encoding.toLowerCase() === 'identity')) {
      const parsed = Number(contentLengthHeader);
      if (Number.isSafeInteger(parsed) && parsed >= 0) contentLength = parsed;
    }

    return {
      etag: normalizeStrongEtag(response.headers.get('etag')),
      contentSha256: extractTrustedRemoteSha256(response.headers),
      contentLength,
      finalUrl: response.url || remoteUrl.toString(),
    };
  } catch {
    if (options.signal.aborted) throw createCanceledError();
    return null;
  } finally {
    clearTimeout(timeout);
    options.signal.removeEventListener('abort', abortFromParent);
  }
}

/** 安全展开 ZIP：预检目录项、路径和符号链接，去重创建目录后受控并发流式写入（临时目录内不做逐文件 fsync）。 */
export async function extractZipSecurely(archivePath: string, destinationRoot: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw createCanceledError();
  const archiveStat = await fs.stat(archivePath);
  if (!archiveStat.isFile()) throw new Error('下载的工程包不是文件。');

  let directory: UnzipDirectory;
  try {
    directory = await getUnzipper().Open.file(archivePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`工程包 ZIP 损坏或无法读取：${message}`, { cause: error });
  }

  if (directory.files.length > MAX_ARCHIVE_ENTRY_COUNT) {
    throw new Error('工程包文件数量超过 100000 项限制。');
  }

  const normalizedEntries: Array<{ entry: UnzipEntry; relativePath: string }> = [];
  const seenPaths = new Set<string>();
  const filePathKeys = new Set<string>();
  const requiredDirectoryPaths = new Set<string>();
  let declaredTotal = 0n;

  for (const entry of directory.files) {
    const relativePath = normalizeArchiveEntryPath(entry.path);
    const collisionKey = process.platform === 'win32' ? relativePath.toLowerCase() : relativePath;
    if (seenPaths.has(collisionKey)) {
      throw new Error(`工程包包含重复路径：${relativePath}`);
    }
    seenPaths.add(collisionKey);

    if (isZipSymbolicLink(entry.externalFileAttributes)) {
      throw new Error(`工程包不允许包含符号链接：${relativePath}`);
    }
    if ((entry.flags & 0x1) !== 0) {
      throw new Error(`工程包不支持加密文件：${relativePath}`);
    }
    if (entry.type !== 'Directory' && entry.type !== 'File') {
      throw new Error(`工程包包含不支持的条目类型：${relativePath}`);
    }
    if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0) {
      throw new Error(`工程包条目大小无效：${relativePath}`);
    }
    if (entry.type === 'File') filePathKeys.add(collisionKey);
    declaredTotal += BigInt(entry.uncompressedSize);
    normalizedEntries.push({ entry, relativePath });
  }

  // 预检文件与目录祖先冲突，并按需去重待创建目录（避免并发写盘时数千次冗余 mkdir 与竞争）。
  const fileEntries: Array<{ entry: UnzipEntry; relativePath: string; targetPath: string }> = [];
  const normalizedDestinationRoot = path.resolve(destinationRoot);
  for (const { entry, relativePath } of normalizedEntries) {
    const segments = relativePath.split('/');
    for (let depth = 1; depth < segments.length; depth += 1) {
      const ancestor = segments.slice(0, depth).join('/');
      const ancestorKey = process.platform === 'win32' ? ancestor.toLowerCase() : ancestor;
      if (filePathKeys.has(ancestorKey)) {
        throw new Error(`工程包包含路径冲突：${relativePath}`);
      }
    }
    const targetPath = path.resolve(normalizedDestinationRoot, ...segments);
    assertPathInside(normalizedDestinationRoot, targetPath, '工程包条目路径');
    if (entry.type === 'Directory') {
      requiredDirectoryPaths.add(targetPath);
    } else {
      const parentDirectory = path.dirname(targetPath);
      if (parentDirectory !== normalizedDestinationRoot) requiredDirectoryPaths.add(parentDirectory);
      fileEntries.push({ entry, relativePath, targetPath });
    }
  }

  await fs.mkdir(normalizedDestinationRoot, { recursive: true });
  const estimatedExtractedBytes = declaredTotal
    + BigInt(normalizedEntries.length) * FILE_SYSTEM_ENTRY_OVERHEAD_BYTES;
  await assertDiskWriteCapacity(normalizedDestinationRoot, estimatedExtractedBytes, '展开工程包');

  const orderedDirectories = [...requiredDirectoryPaths].sort((left, right) => left.length - right.length);
  for (const directoryPath of orderedDirectories) {
    if (signal.aborted) throw createCanceledError();
    await fs.mkdir(directoryPath, { recursive: true });
  }

  if (fileEntries.length === 0) return;

  const extractController = new AbortController();
  const abortExtraction = () => extractController.abort();
  signal.addEventListener('abort', abortExtraction, { once: true });

  let nextIndex = 0;
  let firstError: unknown = null;
  let hasError = false;
  const workerCount = Math.min(EXTRACT_ZIP_CONCURRENCY, fileEntries.length);

  const extractSingleFile = async (
    item: { entry: UnzipEntry; relativePath: string; targetPath: string },
  ): Promise<void> => {
    if (signal.aborted) throw createCanceledError();
    if (extractController.signal.aborted) return;

    let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
    let entryBytes = 0;
    const stream = item.entry.stream();

    try {
      handle = await fs.open(item.targetPath, 'wx');
      for await (const rawChunk of stream as unknown as AsyncIterable<Uint8Array>) {
        if (signal.aborted) {
          stream.destroy(createCanceledError());
          throw createCanceledError();
        }
        if (extractController.signal.aborted) {
          stream.destroy();
          throw new Error('同批次工程包解压任务已中止。');
        }
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        entryBytes += chunk.byteLength;
        if (entryBytes > item.entry.uncompressedSize) {
          throw new Error(`工程包条目实际大小与目录记录不一致：${item.relativePath}`);
        }
        await writeBufferFully(handle, chunk);
      }
      if (entryBytes !== item.entry.uncompressedSize) {
        throw new Error(`工程包条目实际大小与目录记录不一致：${item.relativePath}`);
      }
      // 解压目标位于独立暂存目录，完成后经原子目录 promote 与关键事务清单落盘保证一致性，无需逐文件 fsync。
      await handle.close();
      handle = null;
    } catch (error) {
      stream.destroy();
      if (handle) await handle.close().catch(() => undefined);
      await fs.rm(item.targetPath, { force: true }).catch(() => undefined);
      throw error;
    }
  };

  try {
    const workers = Array.from({ length: workerCount }, async () => {
      while (!hasError && !extractController.signal.aborted && nextIndex < fileEntries.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        try {
          await extractSingleFile(fileEntries[currentIndex]);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
            extractController.abort();
          }
        }
      }
    });
    await Promise.all(workers);
    if (signal.aborted) throw createCanceledError();
    if (hasError) throw firstError;
  } finally {
    signal.removeEventListener('abort', abortExtraction);
  }
}

function normalizeArchiveEntryPath(value: string): string {
  if (typeof value !== 'string' || !value || value.includes('\0')) {
    throw new Error('工程包包含无效文件路径。');
  }

  const slashPath = value.replace(/\\/g, '/');
  if (slashPath.startsWith('/') || slashPath.startsWith('//') || /^[a-zA-Z]:/.test(slashPath)) {
    throw new Error(`工程包包含绝对路径：${value}`);
  }

  const normalized = path.posix.normalize(slashPath).replace(/\/$/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`工程包包含越界路径：${value}`);
  }
  if (normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error(`工程包包含无效路径片段：${value}`);
  }

  return normalized;
}

function isZipSymbolicLink(externalFileAttributes: number): boolean {
  const unixMode = (externalFileAttributes >>> 16) & 0xffff;
  return (unixMode & 0o170000) === 0o120000;
}

async function readResponseTextWithLimit(response: Response, maxBytes: number, context: string): Promise<string> {
  if (!response.body) return '';
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const rawChunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += chunk.byteLength;
    if (total > maxBytes) throw new Error(`${context}响应过大，已停止读取。`);
    chunks.push(chunk);
  }

  return decodeUtf8Text(Buffer.concat(chunks), `${context}响应`);
}

function readResponseMessage(responseText: string): string {
  if (!responseText.trim()) return '';
  try {
    const parsed = JSON.parse(responseText) as unknown;
    if (isPlainObject(parsed) && typeof parsed.message === 'string') {
      return parsed.message.trim().slice(0, 300);
    }
  } catch {
    return responseText.trim().slice(0, 300);
  }
  return '';
}

function readResponseBusinessCode(responseText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(responseText);
    if (!isPlainObject(parsed)) return null;
    const code = parsed.code ?? parsed.errorCode ?? (isPlainObject(parsed.error) ? parsed.error.code : undefined);
    return typeof code === 'string' && /^[a-z][a-z\d_]{0,95}$/i.test(code.trim()) ? code.trim().toUpperCase() : null;
  } catch { return null; }
}

function sanitizeResumeKey(value: string): string {
  const normalized = value.trim();
  if (!/^[a-zA-Z0-9._-]{1,160}$/.test(normalized)) throw new Error('下载续传键格式无效。');
  return normalized;
}

async function readResumeMetadata(
  partialPath: string,
  metadataPath: string,
  expectedUrl: string,
  ttlMs: number,
): Promise<{ bytes: number; etag: string } | null> {
  try {
    const [stat, parsed] = await Promise.all([
      fs.stat(partialPath),
      readUtf8File(metadataPath, '下载续传元数据').then((content) => JSON.parse(content) as unknown),
    ]);
    const etag = isPlainObject(parsed) ? normalizeStrongEtag(parsed.etag) : null;
    if (!stat.isFile() || !isPlainObject(parsed) || parsed.url !== expectedUrl || typeof parsed.updatedAt !== 'string' || !etag) {
      throw new Error('续传元数据无效。');
    }
    const age = Date.now() - Date.parse(parsed.updatedAt);
    if (!Number.isFinite(age) || age < 0 || age > ttlMs || parsed.bytes !== stat.size) {
      throw new Error('续传文件已过期或大小不一致。');
    }
    return { bytes: stat.size, etag };
  } catch {
    await fs.rm(partialPath, { force: true }).catch(() => undefined);
    await fs.rm(metadataPath, { force: true }).catch(() => undefined);
    return null;
  }
}

/** 仅接受标准强 ETag（带双引号、非 W/ 弱前缀），拒绝弱 ETag 与非法格式。 */
export function normalizeStrongEtag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!normalized || /^W\//i.test(normalized) || !/^"[^"\r\n]+"$/.test(normalized)) return null;
  return normalized;
}

/** 从 HTTP 响应头提取受控 64 位小写 SHA-256 摘要；若多个摘要头互相冲突则返回 null。 */
export function extractTrustedRemoteSha256(headers: Pick<Headers, 'get'>): string | null {
  const candidates = new Set<string>();
  for (const headerName of DIRECT_SHA256_HEADER_NAMES) {
    const raw = headers.get(headerName)?.trim();
    if (!raw) continue;
    if (SHA256_HEX_HEADER_PATTERN.test(raw)) {
      candidates.add(raw.toLowerCase());
    }
  }

  const reprDigest = headers.get('repr-digest');
  if (reprDigest) {
    for (const part of reprDigest.split(',')) {
      const match = /^sha-256=:([A-Za-z0-9+/=]+):$/i.exec(part.trim());
      if (!match) continue;
      const decoded = decodeBase64Sha256(match[1]);
      if (decoded) candidates.add(decoded);
    }
  }

  const legacyDigest = headers.get('digest');
  if (legacyDigest) {
    for (const part of legacyDigest.split(',')) {
      const match = /^sha-256=([A-Za-z0-9+/=]+)$/i.exec(part.trim());
      if (!match) continue;
      const decoded = decodeBase64Sha256(match[1]);
      if (decoded) candidates.add(decoded);
    }
  }

  if (candidates.size !== 1) return null;
  return [...candidates][0] ?? null;
}

function decodeBase64Sha256(value: string): string | null {
  try {
    const buffer = Buffer.from(value, 'base64');
    if (buffer.byteLength !== 32) return null;
    if (buffer.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) return null;
    return buffer.toString('hex');
  } catch {
    return null;
  }
}

function isMatchingContentRange(value: string | null, expectedStart: number): boolean {
  if (!value) return false;
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim());
  return Boolean(match && Number(match[1]) === expectedStart && Number(match[2]) >= expectedStart);
}

/** 按目标文件系统的实时余量检查写入容量，不施加固定文件大小上限。 */
export async function assertDiskWriteCapacity(rootPath: string, requiredBytes: bigint, context: string): Promise<void> {
  if (requiredBytes < 0n) {
    throw new Error(`${context}所需磁盘空间无效。`);
  }

  const diskWriteBudget = await resolveDiskWriteBudget(rootPath, context);
  assertWithinDiskWriteBudget(
    requiredBytes + FILE_SYSTEM_ENTRY_OVERHEAD_BYTES,
    diskWriteBudget,
    context,
  );
}

async function resolveDiskWriteBudget(rootPath: string, context: string): Promise<bigint> {
  let fileSystem: Awaited<ReturnType<typeof fs.statfs>>;
  try {
    fileSystem = await fs.statfs(rootPath, { bigint: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${context}无法检查磁盘可用空间：${message}`, { cause: error });
  }

  const availableBytes = fileSystem.bavail * fileSystem.bsize;
  return availableBytes > MIN_FREE_DISK_RESERVE_BYTES
    ? availableBytes - MIN_FREE_DISK_RESERVE_BYTES
    : 0n;
}

function assertWithinDiskWriteBudget(requiredBytes: bigint, diskWriteBudget: bigint, context: string): void {
  if (requiredBytes > diskWriteBudget) {
    throw new Error(`${context}所需磁盘空间不足。`);
  }
}

async function writeBufferFully(handle: Awaited<ReturnType<typeof fs.open>>, buffer: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buffer.byteLength) {
    const result = await handle.write(buffer, offset, buffer.byteLength - offset, null);
    if (result.bytesWritten <= 0) throw new Error('写入文件时未产生进度。');
    offset += result.bytesWritten;
  }
}

async function resolveElectronFetch(): Promise<typeof globalThis.fetch> {
  const electron = await import('electron');
  const electronNet = (electron as unknown as { net?: Net }).net;
  if (!electronNet?.fetch) throw new Error('Electron net.fetch 不可用。');
  return electronNet.fetch.bind(electronNet) as typeof globalThis.fetch;
}

function createCanceledError(): Error {
  return new Error('数据中台任务已取消。');
}
