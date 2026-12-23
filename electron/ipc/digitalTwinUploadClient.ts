import { formatDigitalTwinPublishErrorMessage } from '../shared/digitalTwinPublishErrorMessage.js';
import { net } from 'electron';
import { promises as fs } from 'node:fs';
import { createPendingChunkIndexes } from './digitalTwinPublishProtocol.js';
import { resolveDataPlatformRemoteUrl } from './dataPlatformTransfer.js';
import type { DigitalTwinRuntimeConfigSavePayload } from '../shared/digitalTwinRuntimeConfig.js';
import { decodeUtf8Text } from '../shared/strictUtf8.js';
import { parseDataPlatformJson } from '../shared/dataPlatformJson.js';
import { isPlainRecord as isPlainObject } from './ipcSharedUtils.ts';

const REQUEST_TIMEOUT_MS = 30_000;
const COMMIT_TIMEOUT_MS = 10 * 60_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_CHUNK_BYTES = 64 * 1024 * 1024;
const RETRY_DELAYS_MS = [500, 1_000, 2_000] as const;
const MIN_EXPECTED_UPLOAD_BYTES_PER_SEC = 512 * 1024;
const CHUNK_TIMEOUT_OVERHEAD_MS = 15_000;
const MAX_CHUNK_UPLOAD_TIMEOUT_MS = 5 * 60_000;
export const DEFAULT_UPLOAD_CHUNK_CONCURRENCY = 4;
const MAX_UPLOAD_CHUNK_CONCURRENCY = 8;
const MAX_LEGACY_SERIAL_UPLOAD_ORIGINS = 64;
const UPLOAD_CHUNK_MISSING_ERROR_CODE = 'DIGITAL_TWIN_UPLOAD_CHUNK_MISSING';
const legacySerialUploadOrigins = new Set<string>();

/** 仅用于测试隔离：清空进程内旧版中台串行上传降级记忆。 */
export function resetUploadConcurrencyFallbacksForTests(): void {
  legacySerialUploadOrigins.clear();
}

export type DigitalTwinUploadClientOptions = {
  /** 分片上传受控并发度（默认 4，范围 1-8）。 */
  chunkConcurrency?: number;
  /** 基础请求超时（毫秒，默认 30_000）；分片上传将按分片字节数动态上浮下限。 */
  requestTimeoutMs?: number;
};

/**
 * 按分片字节数自适应计算上传请求超时下限：
 * 避免 64 MiB 等大分片在普通办公网被固定 30s 超时打断并反复重传，同时限制上限以防死连接长期挂起。
 */
export function computeChunkUploadTimeoutMs(
  chunkBytes: number,
  baseTimeoutMs = REQUEST_TIMEOUT_MS,
): number {
  const safeBase = Number.isFinite(baseTimeoutMs) && baseTimeoutMs > 0
    ? Math.floor(baseTimeoutMs)
    : REQUEST_TIMEOUT_MS;
  const safeBytes = Number.isFinite(chunkBytes) && chunkBytes > 0 ? chunkBytes : 0;
  const estimatedTransferMs = Math.ceil((safeBytes / MIN_EXPECTED_UPLOAD_BYTES_PER_SEC) * 1000)
    + CHUNK_TIMEOUT_OVERHEAD_MS;
  const ceiling = Math.max(safeBase, MAX_CHUNK_UPLOAD_TIMEOUT_MS);
  return Math.min(ceiling, Math.max(safeBase, estimatedTransferMs));
}

export type DigitalTwinUploadSession = {
  uploadId: string;
  packageType: 'SOURCE' | 'DIST';
  fileName: string;
  fileSize: number;
  sha256: string;
  chunkSize: number;
  totalChunks: number;
  uploadedChunks: number[];
  receivedBytes: number;
  status: string;
  completedFileId: string | null;
  expiresAt: string | null;
};

export type DigitalTwinPublishTask = {
  taskId: string;
  requestId: string;
  projectId: string;
  editorProjectId: string | null;
  baseVersionId: string | null;
  projectResourceRevision: string;
  publishName: string;
  remark: string | null;
  entryScenePath: string;
  entrySceneName: string;
  status: string;
  stage: string;
  errorCode: string | null;
  errorMessage: string | null;
  sourceUpload: DigitalTwinUploadSession | null;
  distUpload: DigitalTwinUploadSession | null;
  editorProjectVersionId: string | null;
  editorProjectPublishId: string | null;
  projectPublishId: string | null;
  stableUrl: string | null;
  releaseUrl: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export type DigitalTwinRuntimeConfig = {
  projectId: string;
  mqttBrokerUrl: string | null;
  apiBaseUrl: string | null;
  runtimeEnabled: boolean;
  configJson: string | null;
  updatedAt: string | null;
};

export type DigitalTwinProjectStatus = {
  projectId: string;
  editorProjectId: string | null;
  latestVersionId: string | null;
  latestVersionNumber: number | null;
  onlineVersionId: string | null;
  onlineVersionNumber: number | null;
  status: string;
  stableUrl: string | null;
  releaseUrl: string | null;
  lastPublishedAt: string | null;
  runtimeConfig: DigitalTwinRuntimeConfig;
};

export type DigitalTwinPreparePayload = {
  requestId: string;
  projectId: string;
  baseVersionId: string | null;
  overwriteExisting: boolean;
  forceOverwrite: boolean;
  publishName: string;
  remark: string | null;
  entryScenePath: string;
  entrySceneName: string;
  manifestJson: string;
  resourceRevision: string;
  resourceSnapshotToken?: string;
  confirmResourceBindings: boolean;
  modelIds: string[];
  modelVersions?: Array<{ modelId: string; versionId: string }>;
  envModelIds: string[];
  comboModelIds: string[];
  sourcePackage: { fileName: string; fileSize: number; sha256: string };
  distPackage: { fileName: string; fileSize: number; sha256: string };
};

export type DigitalTwinResourceSnapshot = {
  resourceSnapshotToken: string; resourceRevision: string; modelVersionsSupported?: boolean;
  resources: Array<{ kind: 'model' | 'modelVersion' | 'combo' | 'environment' | 'composition'; resourceId: string; versionId?: string; revision: string;
    files: Array<{ role: string; fileName: string; fileUrl: string; fileId: string; sha256: string; size: string }> }>;
};

export class DigitalTwinApiError extends Error {
  readonly code: string;
  readonly data: unknown;
  readonly httpStatus: number;

  constructor(code: string, message: string, data: unknown, httpStatus: number) {
    // Electron invoke只保留message；自动重试仍需识别资源冲突，不能依赖自定义Error字段。
    super(formatDigitalTwinPublishErrorMessage(code,
      /^DIGITAL_TWIN_RESOURCE_(?:(?:REVISION|SNAPSHOT)_CONFLICT|SNAPSHOT_INVALID)$/.test(code) ? `${code}: ${message}` : message, data));
    this.name = 'DigitalTwinApiError';
    this.code = code;
    this.data = data;
    this.httpStatus = httpStatus;
  }
}

/** 数据中台数字孪生发布 API 客户端，Long 主键始终以字符串传输和解析。 */
export class DigitalTwinUploadClient {
  private readonly chunkConcurrency: number;
  private readonly requestTimeoutMs: number;

  constructor(
    private readonly baseUrl: string,
    options: DigitalTwinUploadClientOptions = {},
  ) {
    const requestedConcurrency = options.chunkConcurrency ?? DEFAULT_UPLOAD_CHUNK_CONCURRENCY;
    this.chunkConcurrency = Math.max(
      1,
      Math.min(
        MAX_UPLOAD_CHUNK_CONCURRENCY,
        Number.isFinite(requestedConcurrency) ? Math.floor(requestedConcurrency) : DEFAULT_UPLOAD_CHUNK_CONCURRENCY,
      ),
    );
    this.requestTimeoutMs = Number.isFinite(options.requestTimeoutMs) && (options.requestTimeoutMs ?? 0) > 0
      ? Math.floor(options.requestTimeoutMs!)
      : REQUEST_TIMEOUT_MS;
  }

  async captureResourceSnapshot(projectId: string, resources: { modelIds: string[]; comboModelIds: string[]; envModelIds: string[]; modelVersions?: Array<{ modelId: string; versionId: string }> }, signal: AbortSignal): Promise<DigitalTwinResourceSnapshot> {
    return this.resourceSnapshot('capture', { projectId, ...resources }, signal);
  }

  async validateResourceSnapshot(projectId: string, resourceSnapshotToken: string, signal: AbortSignal): Promise<DigitalTwinResourceSnapshot> {
    return this.resourceSnapshot('validate', { projectId, resourceSnapshotToken }, signal);
  }

  private async resourceSnapshot(action: 'capture' | 'validate', payload: object, signal: AbortSignal): Promise<DigitalTwinResourceSnapshot> {
    const result = await this.requestJson(`api/v1/digital-twin/resource-snapshots/${action}`, 'POST', payload, signal, COMMIT_TIMEOUT_MS);
    if (!result || typeof result !== 'object' || typeof (result as DigitalTwinResourceSnapshot).resourceSnapshotToken !== 'string'
      || !(result as DigitalTwinResourceSnapshot).resourceSnapshotToken || typeof (result as DigitalTwinResourceSnapshot).resourceRevision !== 'string'
      || !Array.isArray((result as DigitalTwinResourceSnapshot).resources)) throw new Error('数据中台资源快照响应无效。');
    return result as DigitalTwinResourceSnapshot;
  }

  async prepare(payload: DigitalTwinPreparePayload, signal: AbortSignal): Promise<DigitalTwinPublishTask> {
    if (payload.modelVersions?.length && !payload.resourceSnapshotToken) throw new Error('巡检高模固定版本发布必须提供资源快照令牌。');
    const task = normalizePublishTask(await this.requestJson(
      'api/v1/digital-twin/publish-tasks/prepare',
      'POST',
      payload,
      signal,
    ));
    assertPreparedPublishTask(payload, task);
    return task;
  }

  async uploadPackage(
    session: DigitalTwinUploadSession,
    filePath: string,
    signal: AbortSignal,
    onProgress: (uploadedBytes: number, totalBytes: number) => void,
  ): Promise<DigitalTwinUploadSession> {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size !== session.fileSize) {
      throw new Error(`待上传 ${session.packageType} 工程包大小已变化。`);
    }
    const originKey = resolveUploadOriginKey(this.baseUrl);
    const effectiveConcurrency = originKey && legacySerialUploadOrigins.has(originKey)
      ? 1
      : this.chunkConcurrency;
    const initialDetail = await this.uploadDetail(session.uploadId, signal);
    assertMatchingUploadSession(session, initialDetail);
    const { uploadId, chunkSize } = initialDetail;
    const pending = createPendingChunkIndexes(stat.size, chunkSize, initialDetail.uploadedChunks);
    const uploadedChunkSet = new Set<number>(initialDetail.uploadedChunks);
    let uploadedBytes = Math.min(
      Math.max(
        initialDetail.receivedBytes,
        sumUploadedChunkBytes(uploadedChunkSet, stat.size, chunkSize),
      ),
      stat.size,
    );
    onProgress(uploadedBytes, stat.size);

    const uploadOneChunk = async (
      handle: Awaited<ReturnType<typeof fs.open>>,
      chunkIndex: number,
      activeSignal: AbortSignal,
    ): Promise<void> => {
      throwIfAborted(activeSignal);
      const offset = chunkIndex * chunkSize;
      const expectedBytes = Math.min(chunkSize, stat.size - offset);
      const buffer = Buffer.allocUnsafe(expectedBytes);
      const read = await handle.read(buffer, 0, expectedBytes, offset);
      if (read.bytesRead !== expectedBytes) throw new Error(`读取上传分片 ${chunkIndex} 不完整。`);
      const updated = await retryTransient(
        () => this.uploadChunk(uploadId, chunkIndex, buffer, activeSignal),
        activeSignal,
      );
      assertMatchingUploadSession(session, updated);
      uploadedChunkSet.add(chunkIndex);
      for (const serverChunk of updated.uploadedChunks) uploadedChunkSet.add(serverChunk);
      const localReceived = sumUploadedChunkBytes(uploadedChunkSet, stat.size, chunkSize);
      const nextUploaded = Math.min(
        Math.max(uploadedBytes, updated.receivedBytes, localReceived),
        stat.size,
      );
      if (nextUploaded >= uploadedBytes) {
        uploadedBytes = nextUploaded;
        onProgress(uploadedBytes, stat.size);
      }
    };

    let usedParallelUpload = false;
    const handle = await fs.open(filePath, 'r');
    try {
      if (pending.length > 0) {
        // 先上传首片探测会话可用性，避免服务端故障或立即取消时并发发送多片大块载荷。
        await uploadOneChunk(handle, pending[0], signal);
      }
      if (pending.length > 1) {
        const remaining = pending.slice(1);
        const workerCount = Math.min(effectiveConcurrency, remaining.length);
        if (workerCount <= 1) {
          for (const chunkIndex of remaining) {
            await uploadOneChunk(handle, chunkIndex, signal);
          }
        } else {
          usedParallelUpload = true;
          const batchController = new AbortController();
          const onParentAbort = (): void => batchController.abort();
          if (signal.aborted) batchController.abort();
          else signal.addEventListener('abort', onParentAbort, { once: true });
          let nextCursor = 0;
          let failed = false;
          let firstError: unknown;
          try {
            await Promise.all(
              Array.from({ length: workerCount }, async () => {
                while (!failed && !batchController.signal.aborted) {
                  const currentIndex = nextCursor;
                  nextCursor += 1;
                  if (currentIndex >= remaining.length) return;
                  try {
                    await uploadOneChunk(handle, remaining[currentIndex], batchController.signal);
                  } catch (error) {
                    if (!failed) {
                      failed = true;
                      firstError = error;
                      batchController.abort();
                    }
                    return;
                  }
                }
              }),
            );
          } finally {
            signal.removeEventListener('abort', onParentAbort);
            batchController.abort();
          }
          if (failed) {
            if (signal.aborted) throw createAbortError();
            throw firstError;
          }
        }
      }
    } finally {
      await handle.close();
    }

    try {
      const completed = await this.completeUpload(uploadId, signal);
      assertMatchingUploadSession(session, completed);
      return completed;
    } catch (error) {
      if (!usedParallelUpload || !isUploadChunkMissingError(error)) {
        throw error;
      }
      const detail = await this.uploadDetail(uploadId, signal);
      assertMatchingUploadSession(session, detail);
      const missing = createPendingChunkIndexes(stat.size, detail.chunkSize, detail.uploadedChunks);
      if (missing.length === 0) {
        throw error;
      }
      // 确认该中台存在旧版并发丢片行为：记住 Origin，使紧接着的 DIST 与后续发布直接串行上传。
      rememberLegacySerialUploadOrigin(originKey);
      const repairHandle = await fs.open(filePath, 'r');
      try {
        for (const chunkIndex of missing) {
          await uploadOneChunk(repairHandle, chunkIndex, signal);
        }
      } finally {
        await repairHandle.close();
      }
      const completedAfterRepair = await this.completeUpload(uploadId, signal);
      assertMatchingUploadSession(session, completedAfterRepair);
      return completedAfterRepair;
    }
  }

  async uploadDetail(uploadId: string, signal: AbortSignal): Promise<DigitalTwinUploadSession> {
    return normalizeUploadSession(await this.requestJson(`api/v1/digital-twin/uploads/${uploadId}`, 'GET', undefined, signal));
  }

  async completeUpload(uploadId: string, signal: AbortSignal): Promise<DigitalTwinUploadSession> {
    return normalizeUploadSession(await this.requestJson(`api/v1/digital-twin/uploads/${uploadId}/complete`, 'POST', {}, signal));
  }

  async commit(expectedTask: DigitalTwinPublishTask, signal: AbortSignal): Promise<DigitalTwinPublishTask> {
    const task = normalizePublishTask(await this.requestJson(
      'api/v1/digital-twin/publish-tasks/commit',
      'POST',
      { taskId: expectedTask.taskId },
      signal,
      COMMIT_TIMEOUT_MS,
    ));
    assertMatchingPublishTaskIdentity(expectedTask, task);
    if (task.status !== 'COMPLETED') throw new Error('数字孪生提交响应未处于 COMPLETED 状态。');
    return task;
  }

  async cancel(taskId: string, signal: AbortSignal): Promise<void> {
    await this.requestJson('api/v1/digital-twin/publish-tasks/cancel', 'POST', { id: taskId }, signal);
  }

  async projectStatus(projectId: string, signal: AbortSignal): Promise<DigitalTwinProjectStatus> {
    const status = normalizeProjectStatus(await this.requestJson(
      'api/v1/digital-twin/projects/status',
      'POST',
      { projectId },
      signal,
    ));
    if (status.projectId !== projectId) throw new Error('数字孪生项目状态响应与请求项目不匹配。');
    return status;
  }

  async saveRuntimeConfig(
    payload: DigitalTwinRuntimeConfigSavePayload,
    signal: AbortSignal,
  ): Promise<DigitalTwinRuntimeConfig> {
    const config = normalizeRuntimeConfig(await this.requestJson(
      'api/v1/digital-twin/runtime-config/save',
      'POST',
      payload,
      signal,
    ));
    if (config.projectId !== payload.projectId) throw new Error('数字孪生运行配置响应与请求项目不匹配。');
    return config;
  }

  private async uploadChunk(
    uploadId: string,
    chunkIndex: number,
    body: Buffer,
    signal: AbortSignal,
  ): Promise<DigitalTwinUploadSession> {
    return normalizeUploadSession(await this.requestJson(
      `api/v1/digital-twin/uploads/${uploadId}/chunks/${chunkIndex}`,
      'PUT',
      new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
      signal,
      computeChunkUploadTimeoutMs(body.byteLength, this.requestTimeoutMs),
    ));
  }

  private async requestJson(
    endpointPath: string,
    method: 'GET' | 'POST' | 'PUT',
    body: unknown,
    signal: AbortSignal,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<unknown> {
    throwIfAborted(signal);
    const endpoint = resolveDataPlatformRemoteUrl(this.baseUrl, endpointPath);
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const binaryBody = body instanceof Uint8Array;
      const requestBody: BodyInit | undefined = method === 'GET'
        ? undefined
        : binaryBody
          ? (body.byteOffset === 0
            && body.byteLength === body.buffer.byteLength
            && body.buffer instanceof ArrayBuffer
            ? body.buffer
            : body.slice().buffer)
          : JSON.stringify(body ?? {});
      const response = await net.fetch(endpoint.toString(), {
        method,
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-store',
          ...(binaryBody ? { 'Content-Type': 'application/octet-stream' } : method === 'GET' ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
        },
        ...(requestBody === undefined ? {} : { body: requestBody }),
        signal: controller.signal,
      });
      const responseText = await readResponseText(response, MAX_RESPONSE_BYTES);
      let envelope: unknown;
      try {
        envelope = responseText ? parseDataPlatformJson(responseText) : null;
      } catch {
        throw new Error(`数字孪生接口响应不是有效 JSON：${endpoint.pathname}`);
      }
      if (!isPlainObject(envelope)) throw new Error(`数字孪生接口响应结构无效：${endpoint.pathname}`);
      if (!response.ok || envelope.success !== true) {
        const code = typeof envelope.code === 'string' && envelope.code ? envelope.code : `HTTP_${response.status}`;
        const message = typeof envelope.message === 'string' && envelope.message ? envelope.message : `数字孪生接口返回 HTTP ${response.status}`;
        throw new DigitalTwinApiError(code, message, envelope.data, response.status);
      }
      return envelope.data;
    } catch (error) {
      if (timedOut) throw new Error(`数字孪生接口请求超时：${endpoint.pathname}`, { cause: error });
      if (signal.aborted) throw createAbortError();
      throw error;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    }
  }
}

function isUploadChunkMissingError(error: unknown): error is DigitalTwinApiError {
  return error instanceof DigitalTwinApiError && error.code === UPLOAD_CHUNK_MISSING_ERROR_CODE;
}

function resolveUploadOriginKey(baseUrl: string): string | null {
  try {
    const origin = new URL(baseUrl).origin;
    return origin && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

function rememberLegacySerialUploadOrigin(originKey: string | null): void {
  if (!originKey) return;
  if (legacySerialUploadOrigins.has(originKey)) {
    legacySerialUploadOrigins.delete(originKey);
  } else if (legacySerialUploadOrigins.size >= MAX_LEGACY_SERIAL_UPLOAD_ORIGINS) {
    const oldest = legacySerialUploadOrigins.values().next().value;
    if (oldest !== undefined) legacySerialUploadOrigins.delete(oldest);
  }
  legacySerialUploadOrigins.add(originKey);
}

function sumUploadedChunkBytes(
  uploadedChunks: ReadonlySet<number>,
  fileSize: number,
  chunkSize: number,
): number {
  let total = 0;
  for (const chunkIndex of uploadedChunks) {
    const offset = chunkIndex * chunkSize;
    if (offset >= fileSize) continue;
    total += Math.min(chunkSize, fileSize - offset);
  }
  return Math.min(total, fileSize);
}

async function retryTransient<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    throwIfAborted(signal);
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isTransientError(error) || attempt >= RETRY_DELAYS_MS.length) throw error;
      await wait(RETRY_DELAYS_MS[attempt], signal);
    }
  }
  throw lastError;
}

function isTransientError(error: unknown): boolean {
  if (error instanceof DigitalTwinApiError) return error.httpStatus === 408 || error.httpStatus === 429 || error.httpStatus >= 500;
  return error instanceof Error && error.name !== 'AbortError';
}

async function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw createAbortError();
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timeout);
      reject(createAbortError());
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function readResponseText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const rawChunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    total += chunk.byteLength;
    if (total > maxBytes) throw new Error('数字孪生接口响应过大，已停止读取。');
    chunks.push(chunk);
  }
  return decodeUtf8Text(Buffer.concat(chunks), '数字孪生接口响应');
}

function normalizePublishTask(value: unknown): DigitalTwinPublishTask {
  const task = requireObject(value, '数字孪生发布任务');
  return {
    taskId: requiredId(task.taskId, 'taskId'),
    requestId: requiredString(task.requestId, 'requestId'),
    projectId: requiredId(task.projectId, 'projectId'),
    editorProjectId: optionalId(task.editorProjectId),
    baseVersionId: optionalId(task.baseVersionId),
    projectResourceRevision: nonNegativeIntegerString(task.projectResourceRevision, 'projectResourceRevision'),
    publishName: requiredString(task.publishName, 'publishName'),
    remark: optionalString(task.remark),
    entryScenePath: requiredString(task.entryScenePath, 'entryScenePath'),
    entrySceneName: requiredString(task.entrySceneName, 'entrySceneName'),
    status: requiredString(task.status, 'status'),
    stage: requiredString(task.stage, 'stage'),
    errorCode: optionalString(task.errorCode),
    errorMessage: optionalString(task.errorMessage),
    sourceUpload: task.sourceUpload ? normalizeUploadSession(task.sourceUpload) : null,
    distUpload: task.distUpload ? normalizeUploadSession(task.distUpload) : null,
    editorProjectVersionId: optionalId(task.editorProjectVersionId),
    editorProjectPublishId: optionalId(task.editorProjectPublishId),
    projectPublishId: optionalId(task.projectPublishId),
    stableUrl: optionalString(task.stableUrl),
    releaseUrl: optionalString(task.releaseUrl),
    createdAt: optionalString(task.createdAt),
    updatedAt: optionalString(task.updatedAt),
  };
}

function assertPreparedPublishTask(payload: DigitalTwinPreparePayload, task: DigitalTwinPublishTask): void {
  if (task.requestId !== payload.requestId || task.projectId !== payload.projectId) {
    throw new Error('数字孪生 prepare 响应与原发布请求不匹配。');
  }
  if (!payload.forceOverwrite && payload.baseVersionId !== null && task.baseVersionId !== payload.baseVersionId) {
    throw new Error('数字孪生 prepare 响应基础版本不匹配。');
  }
  if (!payload.forceOverwrite && payload.baseVersionId === null && !payload.overwriteExisting && task.baseVersionId !== null) {
    throw new Error('数字孪生 prepare 响应包含意外的基础版本。');
  }
  if (payload.forceOverwrite && task.baseVersionId === null) {
    throw new Error('数字孪生强制覆盖 prepare 响应缺少实际基础版本。');
  }
  if (
    task.publishName !== payload.publishName.trim()
    || task.entryScenePath !== payload.entryScenePath.trim()
    || task.entrySceneName !== payload.entrySceneName.trim()
  ) {
    throw new Error('数字孪生 prepare 响应工程描述不匹配。');
  }

  const expectedRevision = normalizeDecimalString(payload.resourceRevision, 'resourceRevision');
  const revisionComparison = compareDecimalStrings(task.projectResourceRevision, expectedRevision);
  if ((!payload.confirmResourceBindings && revisionComparison !== 0) || (payload.confirmResourceBindings && revisionComparison < 0)) {
    throw new Error('数字孪生 prepare 响应资源修订不匹配。');
  }
  if (!task.sourceUpload || !task.distUpload) throw new Error('数字孪生 prepare 响应缺少 SOURCE 或 DIST 上传会话。');
  assertPreparedUpload(payload.sourcePackage, 'SOURCE', task.sourceUpload);
  assertPreparedUpload(payload.distPackage, 'DIST', task.distUpload);
}

function assertPreparedUpload(
  descriptor: DigitalTwinPreparePayload['sourcePackage'],
  packageType: DigitalTwinUploadSession['packageType'],
  session: DigitalTwinUploadSession,
): void {
  if (
    session.packageType !== packageType
    || session.fileName !== descriptor.fileName.trim()
    || session.fileSize !== descriptor.fileSize
    || session.sha256 !== descriptor.sha256.toLowerCase()
  ) {
    throw new Error(`数字孪生 prepare 响应 ${packageType} 上传会话与本地工程包不匹配。`);
  }
}

function assertMatchingPublishTaskIdentity(expected: DigitalTwinPublishTask, actual: DigitalTwinPublishTask): void {
  if (
    expected.taskId !== actual.taskId
    || expected.requestId !== actual.requestId
    || expected.projectId !== actual.projectId
    || expected.baseVersionId !== actual.baseVersionId
    || expected.projectResourceRevision !== actual.projectResourceRevision
    || expected.publishName !== actual.publishName
    || expected.entryScenePath !== actual.entryScenePath
    || expected.entrySceneName !== actual.entrySceneName
    || (expected.editorProjectId !== null && expected.editorProjectId !== actual.editorProjectId)
  ) {
    throw new Error('数字孪生提交响应与原发布任务不匹配。');
  }
}

function normalizeDecimalString(value: string, label: string): string {
  if (!/^\d{1,64}$/.test(value.trim())) throw new Error(`数字孪生请求 ${label} 无效。`);
  return value.trim().replace(/^0+(?=\d)/, '');
}

function compareDecimalStrings(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/, '');
  const normalizedRight = right.replace(/^0+(?=\d)/, '');
  return normalizedLeft.length - normalizedRight.length || normalizedLeft.localeCompare(normalizedRight, 'en');
}

function assertMatchingUploadSession(expected: DigitalTwinUploadSession, actual: DigitalTwinUploadSession): void {
  if (
    expected.uploadId !== actual.uploadId
    || expected.packageType !== actual.packageType
    || expected.fileName !== actual.fileName
    || expected.fileSize !== actual.fileSize
    || expected.sha256 !== actual.sha256
    || expected.chunkSize !== actual.chunkSize
    || expected.totalChunks !== actual.totalChunks
  ) {
    throw new Error('数字孪生上传会话在上传过程中发生变化。');
  }
}

function normalizeUploadSession(value: unknown): DigitalTwinUploadSession {
  const session = requireObject(value, '数字孪生上传会话');
  const packageType = session.packageType;
  if (packageType !== 'SOURCE' && packageType !== 'DIST') throw new Error('数字孪生上传会话 packageType 无效。');
  const fileSize = safeNonNegativeInteger(session.fileSize, 'fileSize');
  const chunkSize = positiveSafeInteger(session.chunkSize, 'chunkSize');
  if (chunkSize > MAX_UPLOAD_CHUNK_BYTES) throw new Error('数字孪生上传会话 chunkSize 超过 64 MiB 限制。');
  const totalChunks = safeNonNegativeInteger(session.totalChunks, 'totalChunks');
  const expectedTotalChunks = fileSize === 0 ? 0 : Math.ceil(fileSize / chunkSize);
  if (totalChunks !== expectedTotalChunks) throw new Error('数字孪生上传会话 totalChunks 与文件大小不一致。');
  if (!Array.isArray(session.uploadedChunks)) throw new Error('数字孪生上传会话 uploadedChunks 无效。');
  const uploadedChunks = session.uploadedChunks.map((item) => {
    if (!Number.isInteger(item) || Number(item) < 0 || Number(item) >= totalChunks) {
      throw new Error('数字孪生上传会话 uploadedChunks 包含越界分片。');
    }
    return Number(item);
  });
  const uniqueUploadedChunks = [...new Set(uploadedChunks)].sort((left, right) => left - right);
  if (uniqueUploadedChunks.length !== uploadedChunks.length) {
    throw new Error('数字孪生上传会话 uploadedChunks 包含重复分片。');
  }
  const receivedBytes = safeNonNegativeInteger(session.receivedBytes, 'receivedBytes');
  if (receivedBytes > fileSize) throw new Error('数字孪生上传会话 receivedBytes 超过文件大小。');
  return {
    uploadId: requiredId(session.uploadId, 'uploadId'),
    packageType,
    fileName: requiredString(session.fileName, 'fileName'),
    fileSize,
    sha256: requiredHash(session.sha256),
    chunkSize,
    totalChunks,
    uploadedChunks: uniqueUploadedChunks,
    receivedBytes,
    status: requiredString(session.status, 'status'),
    completedFileId: optionalId(session.completedFileId),
    expiresAt: optionalString(session.expiresAt),
  };
}

function normalizeProjectStatus(value: unknown): DigitalTwinProjectStatus {
  const status = requireObject(value, '数字孪生项目状态');
  const projectId = requiredId(status.projectId, 'projectId');
  const runtimeConfig = normalizeRuntimeConfig(status.runtimeConfig);
  if (runtimeConfig.projectId !== projectId) throw new Error('数字孪生项目状态中的运行配置项目不匹配。');
  return {
    projectId,
    editorProjectId: optionalId(status.editorProjectId),
    latestVersionId: optionalId(status.latestVersionId),
    latestVersionNumber: optionalPositiveInteger(status.latestVersionNumber),
    onlineVersionId: optionalId(status.onlineVersionId),
    onlineVersionNumber: optionalPositiveInteger(status.onlineVersionNumber),
    status: requiredString(status.status, 'status'),
    stableUrl: optionalString(status.stableUrl),
    releaseUrl: optionalString(status.releaseUrl),
    lastPublishedAt: optionalString(status.lastPublishedAt),
    runtimeConfig,
  };
}

function normalizeRuntimeConfig(value: unknown): DigitalTwinRuntimeConfig {
  const config = requireObject(value, '数字孪生运行配置');
  if (typeof config.runtimeEnabled !== 'boolean') throw new Error('数字孪生响应 runtimeEnabled 无效。');
  return {
    projectId: requiredId(config.projectId, 'projectId'),
    mqttBrokerUrl: optionalString(config.mqttBrokerUrl),
    apiBaseUrl: optionalString(config.apiBaseUrl),
    runtimeEnabled: config.runtimeEnabled,
    configJson: optionalString(config.configJson),
    updatedAt: optionalString(config.updatedAt),
  };
}

function requiredId(value: unknown, label: string): string {
  const normalized = optionalId(value);
  if (!normalized) throw new Error(`数字孪生响应 ${label} 无效。`);
  return normalized;
}

function optionalId(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string' && /^[1-9]\d{0,63}$/.test(value.trim())) return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  throw new Error('数字孪生响应包含无效 Long ID。');
}

function nonNegativeIntegerString(value: unknown, label: string): string {
  if (typeof value === 'string' && /^\d{1,64}$/.test(value.trim())) return value.trim().replace(/^0+(?=\d)/, '');
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  throw new Error(`数字孪生响应 ${label} 无效。`);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`数字孪生响应 ${label} 无效。`);
  return value.trim();
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function safeNonNegativeInteger(value: unknown, label: string): number {
  const normalized = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof normalized !== 'number' || !Number.isSafeInteger(normalized) || normalized < 0) {
    throw new Error(`数字孪生响应 ${label} 无效。`);
  }
  return normalized;
}

function positiveSafeInteger(value: unknown, label: string): number {
  const normalized = safeNonNegativeInteger(value, label);
  if (normalized <= 0) throw new Error(`数字孪生响应 ${label} 必须大于 0。`);
  return normalized;
}

function optionalPositiveInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const normalized = safeNonNegativeInteger(value, '版本号');
  return normalized > 0 ? normalized : null;
}

function requiredHash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) throw new Error('数字孪生响应 SHA-256 无效。');
  return value.toLowerCase();
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) throw new Error(`${label}响应结构无效。`);
  return value;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw createAbortError();
}

function createAbortError(): Error {
  const error = new Error('数字孪生发布已取消。');
  error.name = 'AbortError';
  return error;
}
