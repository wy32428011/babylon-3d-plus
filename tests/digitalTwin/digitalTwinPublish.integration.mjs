import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { statSync, utimesSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app } from 'electron';
import unzipper from 'unzipper';
import { skyboxEnvironmentFixture } from '../helpers/skyboxEnvironmentFixture.mjs';

const PROJECT_ID = '2054201280000000001';
const EDITOR_PROJECT_ID = '2054201280000000101';
const BASE_VERSION_ID = '2054201280000000201';
const NEW_VERSION_ID = '2054201280000000202';
const RESOURCE_REVISION = '2054201280000000301';
const NEW_RESOURCE_REVISION = '2054201280000000302';
const SUCCESS_REQUEST_ID = 'success-overwrite-resource-confirm';
const MISSING_CONFIRM_REQUEST_ID = 'missing-resource-confirm';
const RESOURCE_CONFLICT_REQUEST_ID = 'resource-revision-conflict';
const COMMIT_CONFLICT_REQUEST_ID = 'commit-version-conflict';
const VERSION_CONFLICT_REQUEST_ID = 'version-conflict';
const FORCE_OVERWRITE_REQUEST_ID = 'force-version-overwrite';
const CANCEL_REQUEST_ID = 'cancel-upload';
const UPLOAD_FAILURE_REQUEST_ID = 'permanent-upload-failure';
const MISMATCHED_PREPARE_REQUEST_ID = 'mismatched-prepare-response';
const RUNTIME_CONFIG_FAILURE_REQUEST_ID = 'runtime-config-save-failure';
const BOUND_PROJECT_SWITCH_REQUEST_ID = 'bound-project-switch';
const UNBOUND_NO_PROJECT_REQUEST_ID = 'unbound-no-project';
const SELECTED_PROJECT_CONFIRM_REQUEST_ID = 'selected-project-confirm';
const SELECTED_PROJECT_REQUEST_ID = 'selected-project-bind';
const INDEXED_SKYBOX_REQUEST_ID = 'skybox-indexed-active';
const ORPHANED_SKYBOX_REQUEST_ID = 'skybox-indexed-orphaned';
const SOURCE_SKYBOX_TOCTOU_REQUEST_ID = 'skybox-source-toctou';
const DIST_SKYBOX_TOCTOU_REQUEST_ID = 'skybox-dist-toctou';
const OTHER_PROJECT_ID = '2054201280000000998';
const PRIMARY_SKYBOX_ID = '2054201280000000401';
const UNUSED_SKYBOX_ID = '2054201280000000402';
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const PUBLISH_PARENT_ORIGINS = ['https://screen.example.com', 'http://127.0.0.1:8001'];
const PUBLISHED_FETCH_CONFIG = Object.freeze({
  url: 'https://fetch.example.test/inventory',
  apiKey: 'integration-test-api-key',
});
const CAD_SOURCE_PATH = 'Assets/CAD/publish-reference.dxf';
const CAD_DXF_CONTENT = [
  '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '2', '21', '1', '31', '0',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function createHdrFixture(comment = 'fixture', baseValue = 32) {
  const header = Buffer.from(`#?RADIANCE\nCOMMENT=${comment}\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n`, 'ascii');
  const scanline = [Buffer.from([2, 2, 0, 8])];
  for (let channel = 0; channel < 4; channel += 1) {
    scanline.push(Buffer.from([8]), Buffer.alloc(8, baseValue + channel));
  }
  return Buffer.concat([header, ...scanline]);
}

function createCorruptHdrFixture() {
  const header = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 8\n', 'ascii');
  return Buffer.concat([header, Buffer.from([2, 2, 0, 8, 137, 10])]);
}

function createDataPlatformSkyboxEntry(resourceId, displayName, data, status = 'active') {
  return {
    resourceId,
    displayName,
    relativePath: `Assets/Skyboxes/DataPlatform/Skybox-${resourceId}/skybox.hdr`,
    format: 'hdr',
    fileSizeBytes: data.length,
    sha256: sha256(data),
    revision: '1',
    status,
    syncedAt: '2026-08-10T08:00:00.000Z',
  };
}

async function writeDataPlatformSkyboxIndex(editorRoot, entries) {
  const indexPath = path.join(editorRoot, '.babylon-editor', 'data-platform-skybox-index.json');
  await mkdir(path.dirname(indexPath), { recursive: true });
  await writeFile(indexPath, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, 'utf8');
}

function createDataPlatformSkyboxSceneContent(resourceId, baseUrl, overrides = {}) {
  const remoteUrl = `${baseUrl}/api/v1/skyboxes/${resourceId}/download`;
  const skybox = {
    packagePath: `${baseUrl}/api/v1/skyboxes/${resourceId}/`,
    sourcePath: remoteUrl,
    sourceUrl: remoteUrl,
    format: 'hdr',
    intensity: 1,
    rotationY: 0,
    dataPlatformResourceId: resourceId,
    ...overrides,
  };
  return `${JSON.stringify({
    version: 3,
    scene: {
      id: `scene_skybox_${resourceId}`,
      name: '数据中台天空盒发布场景',
      entityIds: ['skybox-reference'],
      entities: {
        'skybox-reference': {
          id: 'skybox-reference',
          name: '重复天空盒引用',
          components: { skybox: { ...skybox } },
        },
      },
      selectedEntityId: null,
      sceneSettings: {
        camera: { savedPose: null, viewDistance: 5000 },
        sensitivity: { zoom: 10, pan: 10, rotate: 10 },
        environment: null,
        skybox: { ...skybox },
      },
    },
  }, null, 2)}\n`;
}

function createLocalSkyboxSceneContent(sourcePath, environment) {
  const sourceUrl = `editor-asset://local/${encodeURIComponent(sourcePath)}`;
  return `${JSON.stringify({
    version: 3,
    scene: {
      id: 'scene_local_skybox',
      name: '本地天空盒发布场景',
      entityIds: [],
      entities: {},
      selectedEntityId: null,
      sceneSettings: {
        camera: { savedPose: null, viewDistance: 5000 },
        sensitivity: { zoom: 10, pan: 10, rotate: 10 },
        environment: null,
        skybox: {
          packagePath: path.dirname(sourcePath),
          sourcePath,
          sourceUrl,
          format: 'hdr',
          intensity: 1,
          rotationY: 0,
          ...(environment ? { resolution: environment.faceSize, assetRevision: environment.sourceRevision, environment } : {}),
        },
      },
    },
  }, null, 2)}\n`;
}

async function readZipEntries(buffer) {
  const directory = await unzipper.Open.buffer(buffer);
  const entries = new Map();
  for (const entry of directory.files) {
    if (entry.type !== 'File') continue;
    entries.set(entry.path.replace(/\\/g, '/'), await entry.buffer());
  }
  return entries;
}


async function readZipFileEntries(filePath) {
  const directory = await unzipper.Open.file(filePath);
  const entries = new Map();
  for (const entry of directory.files) {
    if (entry.type !== 'File') continue;
    entries.set(entry.path.replace(/\\/g, '/'), await entry.buffer());
  }
  return entries;
}

function createSceneContent(cadSourcePath) {
  return `${JSON.stringify({
    version: 3,
    scene: {
      id: 'scene_digital_twin_publish_integration',
      name: '数字孪生发布集成场景',
      fetchConfig: { ...PUBLISHED_FETCH_CONFIG },
      entityIds: ['cad-reference'],
      entities: {
        'cad-reference': {
          id: 'cad-reference',
          name: '发布后保留的 CAD',
          parentId: null,
          childrenIds: [],
          components: {
            transform: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0 },
              scale: { x: 1, y: 1, z: 1 },
            },
            cadReference: {
              sourcePath: cadSourcePath,
              sourceUrl: `editor-asset://local/${encodeURIComponent(cadSourcePath)}`,
              sourceFileSizeBytes: Buffer.byteLength(CAD_DXF_CONTENT, 'utf8'),
              importMode: 'exact',
              sourceUnitCode: 6,
              sourceUnitName: 'meter',
              unitDetection: 'insunits',
              unitScaleToMeters: 1,
              originMode: 'center',
              lineColor: '#38bdf8',
              opacity: 0.65,
              layerStats: [{ name: '0', entityCount: 1, polylineCount: 1, pointCount: 2 }],
              bounds: {
                min: { x: -1, y: 0.01, z: -0.5 },
                max: { x: 1, y: 0.01, z: 0.5 },
                size: { x: 2, y: 0, z: 1 },
                center: { x: 0, y: 0.01, z: 0 },
              },
              polylineCount: 1,
              pointCount: 2,
            },
          },
        },
      },
      selectedEntityId: null,
      sceneSettings: {
        camera: { savedPose: null, viewDistance: 5000 },
        sensitivity: { zoom: 10, pan: 10, rotate: 10 },
        environment: null,
      },
    },
  }, null, 2)}\n`;
}

function createRemoteStatus(overrides = {}) {
  const projectId = overrides.projectId ?? PROJECT_ID;
  return {
    projectId,
    editorProjectId: EDITOR_PROJECT_ID,
    latestVersionId: BASE_VERSION_ID,
    latestVersionNumber: 1,
    onlineVersionId: BASE_VERSION_ID,
    onlineVersionNumber: 1,
    status: 'ONLINE',
    stableUrl: `http://127.0.0.1/digital-twin/projects/${PROJECT_ID}/`,
    releaseUrl: `http://127.0.0.1/digital-twin/releases/${PROJECT_ID}/1/`,
    lastPublishedAt: '2026-08-01T08:00:00',
    runtimeConfig: {
      projectId,
      mqttBrokerUrl: 'ws://broker.internal:8083/mqtt',
      apiBaseUrl: 'https://api.internal/runtime',
      runtimeEnabled: false,
      configJson: JSON.stringify({
        telemetryInterval: 1000,
        integration: {
          futureField: true,
          allowedParentOrigins: ['https://existing.example.com'],
        },
      }),
      updatedAt: '2026-08-01T08:00:00',
    },
    ...overrides,
  };
}

function createPublishRequest(requestId, sceneContent, overrides = {}) {
  return {
    requestId,
    publishName: `发布-${requestId}`,
    remark: 'Electron mock API 集成测试',
    sceneContent,
    projectId: null,
    overwriteExisting: true,
    forceOverwrite: false,
    confirmResourceBindings: false,
    allowedParentOrigins: PUBLISH_PARENT_ORIGINS,
    ...overrides,
  };
}

class DigitalTwinMockServer {
  constructor() {
    this.server = null;
    this.baseUrl = '';
    this.requests = [];
    this.sessions = new Map();
    this.tasks = new Map();
    this.remoteStatus = createRemoteStatus();
    this.projectDetailId = PROJECT_ID;
    this.projectDetailOverrides = {};
    this.nextId = 2054201281000000000n;
    this.cancelChunkStarted = null;
    this.resolveCancelChunkStarted = null;
    this.cancelChunkGate = null;
    this.releaseCancelChunkGate = null;
    this.failNextStatus = false;
    this.failNextRuntimeConfigSave = false;
    this.redirectNextStatus = false;
    this.missingResourceIds = new Set();
    this.resourceDetailIdOverride = null;
    this.resourceSnapshotsSupported = false;
    this.resourceSnapshots = new Map();
    this.invalidateNextSnapshotAt = null;
    this.snapshotResourceFixtures = [];
    this.rawRemoteModelData = null;
    this.unquotedLongIds = false;
  }

  allocateId() {
    const result = String(this.nextId);
    this.nextId += 1n;
    return result;
  }

  async start() {
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch((error) => {
        if (response.destroyed || response.writableEnded) return;
        this.sendJson(response, {
          success: false,
          code: 'MOCK_SERVER_ERROR',
          message: error instanceof Error ? error.message : String(error),
          data: null,
        }, 500);
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('mock server address 无效。');
    this.baseUrl = `http://127.0.0.1:${address.port}/platform`;
  }

  async close() {
    this.releaseDelayedCancelChunk();
    if (!this.server) return;
    const closed = new Promise((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()));
    // Electron 网络层可能保留预连接；用例结束后关闭本测试服务器的全部连接。
    this.server.closeAllConnections();
    await closed;
    this.server = null;
  }

  setRemoteStatus(status) {
    this.remoteStatus = { ...status };
  }

  resetRequests() {
    this.requests.length = 0;
  }

  async waitForCancelChunkStart() {
    if (!this.cancelChunkStarted) {
      this.cancelChunkStarted = new Promise((resolve) => {
        this.resolveCancelChunkStarted = resolve;
      });
    }
    await Promise.race([
      this.cancelChunkStarted,
      new Promise((_, reject) => setTimeout(() => reject(new Error('等待取消场景上传分片超时。')), 20000)),
    ]);
  }

  releaseDelayedCancelChunk() {
    this.releaseCancelChunkGate?.();
    this.releaseCancelChunkGate = null;
    this.cancelChunkGate = null;
  }

  async handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const rawBody = await this.readRequestBody(request);
    const contentType = String(request.headers['content-type'] ?? '');
    const body = contentType.includes('application/json') && rawBody.length > 0
      ? JSON.parse(rawBody.toString('utf8'))
      : rawBody;
    this.requests.push({
      method: request.method,
      path: url.pathname,
      body,
      headers: { ...request.headers },
    });

    const snapshotAction = /^\/platform\/api\/v1\/digital-twin\/resource-snapshots\/(capture|validate)$/.exec(url.pathname)?.[1];
    if (request.method === 'POST' && snapshotAction && this.resourceSnapshotsSupported) {
      if (snapshotAction === 'capture') {
        const snapshot = { projectId: body.projectId, resourceSnapshotToken: sha256(this.allocateId()),
          resourceRevision: this.projectDetailOverrides.currentResourceRevision ?? RESOURCE_REVISION, resources: structuredClone(this.snapshotResourceFixtures) };
        assert.deepEqual([body.modelIds, body.comboModelIds, body.envModelIds], [this.snapshotResourceFixtures.filter(item => item.kind === 'model').map(item => item.resourceId), [], []]);
        this.resourceSnapshots.set(snapshot.resourceSnapshotToken, snapshot);
        this.sendSuccess(response, snapshot);
      } else {
        if (this.rejectInvalidSnapshot(response, body, 'validate')) return;
        const snapshot = this.resourceSnapshots.get(body.resourceSnapshotToken);
        assert.ok(snapshot, 'validate只能验证capture得到的token');
        assert.equal(snapshot.projectId, body.projectId);
        this.sendSuccess(response, snapshot);
      }
      return;
    }
    if (request.method === 'GET' && url.pathname.endsWith('/fixture-resource.glb') && this.rawRemoteModelData) {
      response.writeHead(200, { 'content-type': 'model/gltf-binary', 'content-length': this.rawRemoteModelData.length });
      response.end(this.rawRemoteModelData);
      return;
    }

    const resourceDetail = /^\/platform\/api\/v1\/(models|combo-models|env-models)\/detail$/.exec(url.pathname);
    if (request.method === 'POST' && resourceDetail) {
      if (this.missingResourceIds.has(String(body.id))) {
        const code = resourceDetail[1] === 'models' ? 'MODEL_NOT_FOUND' : resourceDetail[1] === 'env-models' ? 'ENV_MODEL_NOT_FOUND' : 'COMBO_MODEL_NOT_FOUND';
        this.sendJson(response, { success: false, code, message: `发布资源 ${body.id} 不存在`, data: null }, 404);
      } else {
        this.sendSuccess(response, { id: this.resourceDetailIdOverride ?? String(body.id), modelName: '已验证模型', comboModelName: '已验证组合', envModelName: '已验证环境',
          fileName: 'model.glb', fileUrl: '/fixture-resource.glb', revision: '1' });
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/platform/api/v1/projects/detail') {
      assert.deepEqual(body, { id: PROJECT_ID });
      this.sendSuccess(response, {
        id: this.projectDetailId,
        projectName: '发布集成测试项目',
        sceneCount: 0,
        screenCount: 0,
        modelCount: 0,
        envModelCount: 0,
        comboModelCount: 0,
        poiCount: 0,
        chartCount: 0,
        themeCount: 0,
        latestEditorProjectId: this.remoteStatus.editorProjectId,
        latestEditorProjectVersionId: this.remoteStatus.latestVersionId,
        latestEditorProjectVersionNumber: this.remoteStatus.latestVersionNumber,
        latestEditorProjectName: '发布集成测试工程',
        latestEditorProjectPackageUrl: null,
        latestEditorProjectPackageFileName: null,
        currentResourceRevision: RESOURCE_REVISION,
        publishedResourceRevision: RESOURCE_REVISION,
        digitalTwinStatus: this.remoteStatus.status,
        onlineDigitalTwinVersionId: this.remoteStatus.onlineVersionId,
        onlineDigitalTwinVersionNumber: this.remoteStatus.onlineVersionNumber,
        onlineDigitalTwinPublishId: null,
        onlineProjectPublishId: null,
        digitalTwinStableUrl: this.remoteStatus.stableUrl,
        digitalTwinReleaseUrl: this.remoteStatus.releaseUrl,
        digitalTwinLastPublishedAt: this.remoteStatus.lastPublishedAt,
        updatedAt: '2026-08-01T08:00:00',
        ...this.projectDetailOverrides,
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/platform/api/v1/digital-twin/projects/status') {
      assert.deepEqual(body, { projectId: PROJECT_ID });
      if (this.redirectNextStatus) {
        this.redirectNextStatus = false;
        response.writeHead(302, { location: `${this.baseUrl}/redirect-target` });
        response.end();
      } else if (this.failNextStatus) {
        this.failNextStatus = false;
        this.sendJson(response, { success: false, code: 'STATUS_REFRESH_UNAVAILABLE', message: '状态刷新暂时不可用', data: null }, 503);
      } else {
        this.sendSuccess(response, this.remoteStatus);
      }
      return;
    }

    if (request.method === 'POST' && url.pathname === '/platform/api/v1/digital-twin/runtime-config/save') {
      assert.equal(body.projectId, PROJECT_ID);
      if (this.failNextRuntimeConfigSave) {
        this.failNextRuntimeConfigSave = false;
        this.sendJson(response, {
          success: false,
          code: 'DIGITAL_TWIN_RUNTIME_CONFIG_SAVE_FAILED',
          message: '模拟运行配置保存失败',
          data: null,
        }, 500);
        return;
      }
      this.remoteStatus.runtimeConfig = {
        projectId: PROJECT_ID,
        mqttBrokerUrl: body.mqttBrokerUrl ?? null,
        apiBaseUrl: body.apiBaseUrl ?? null,
        runtimeEnabled: body.runtimeEnabled !== false,
        configJson: body.configJson ?? null,
        updatedAt: '2026-08-06T17:00:00',
      };
      this.sendSuccess(response, this.remoteStatus.runtimeConfig);
      return;
    }

    if (url.pathname === '/platform/redirect-json' || url.pathname === '/platform/redirect-file') {
      response.writeHead(302, { location: `${this.baseUrl}/redirect-target` });
      response.end();
      return;
    }

    if (url.pathname === '/platform/redirect-target') {
      this.sendSuccess(response, this.remoteStatus);
      return;
    }

    if (request.method === 'POST' && url.pathname === '/platform/api/v1/digital-twin/publish-tasks/prepare') {
      await this.handlePrepare(response, body);
      return;
    }

    const uploadDetailMatch = /^\/platform\/api\/v1\/digital-twin\/uploads\/(\d+)$/.exec(url.pathname);
    if (request.method === 'GET' && uploadDetailMatch) {
      this.sendSuccess(response, this.toSessionResponse(this.getSession(uploadDetailMatch[1])));
      return;
    }

    const uploadChunkMatch = /^\/platform\/api\/v1\/digital-twin\/uploads\/(\d+)\/chunks\/(\d+)$/.exec(url.pathname);
    if (request.method === 'PUT' && uploadChunkMatch) {
      await this.handleChunk(response, uploadChunkMatch[1], Number(uploadChunkMatch[2]), rawBody);
      return;
    }

    const uploadCompleteMatch = /^\/platform\/api\/v1\/digital-twin\/uploads\/(\d+)\/complete$/.exec(url.pathname);
    if (request.method === 'POST' && uploadCompleteMatch) {
      this.handleComplete(response, uploadCompleteMatch[1]);
      return;
    }

    if (request.method === 'POST' && url.pathname === '/platform/api/v1/digital-twin/publish-tasks/commit') {
      this.handleCommit(response, body);
      return;
    }

    if (request.method === 'POST' && url.pathname === '/platform/api/v1/digital-twin/publish-tasks/cancel') {
      this.handleCancel(response, body);
      return;
    }

    this.sendJson(response, { success: false, code: 'NOT_FOUND', message: url.pathname, data: null }, 404);
  }

  async handlePrepare(response, body) {
    assert.equal(typeof body.requestId, 'string');
    assert.equal(body.projectId, PROJECT_ID);
    assert.equal(typeof body.baseVersionId, 'string');
    assert.match(body.sourcePackage.sha256, SHA256_PATTERN);
    assert.match(body.distPackage.sha256, SHA256_PATTERN);
    assert.ok(body.sourcePackage.fileSize > 0);
    assert.ok(body.distPackage.fileSize > 0);
    if (body.resourceSnapshotToken && this.rejectInvalidSnapshot(response, body, 'prepare')) return;

    if (body.requestId === MISSING_CONFIRM_REQUEST_ID && body.confirmResourceBindings !== true) {
      this.sendJson(response, {
        success: false,
        code: 'DIGITAL_TWIN_RESOURCE_BINDING_CONFIRM_REQUIRED',
        message: '项目缺少数字孪生资源关联，请确认补充。',
        data: { missingModelIds: ['101'], missingEnvModelIds: [], missingComboModelIds: [] },
      }, 409);
      return;
    }
    if (body.requestId === RESOURCE_CONFLICT_REQUEST_ID) {
      this.sendJson(response, {
        success: false,
        code: 'DIGITAL_TWIN_RESOURCE_REVISION_CONFLICT',
        message: '项目资源修订已经变化。',
        data: { expectedRevision: body.resourceRevision, actualRevision: NEW_RESOURCE_REVISION },
      }, 409);
      return;
    }

    const taskId = this.allocateId();
    const sourceUpload = this.createSession(body.requestId, 'SOURCE', body.sourcePackage);
    const distUpload = this.createSession(body.requestId, 'DIST', body.distPackage);
    const task = {
      taskId,
      requestId: body.requestId,
      projectId: body.projectId,
      editorProjectId: EDITOR_PROJECT_ID,
      baseVersionId: body.forceOverwrite === true ? this.remoteStatus.latestVersionId : body.baseVersionId,
      projectResourceRevision: body.requestId === SUCCESS_REQUEST_ID && body.confirmResourceBindings === true
        ? NEW_RESOURCE_REVISION
        : body.resourceRevision,
      publishName: body.publishName,
      remark: body.remark,
      entryScenePath: body.entryScenePath,
      entrySceneName: body.entrySceneName,
      status: 'PREPARED',
      stage: 'UPLOADING',
      errorCode: null,
      errorMessage: null,
      sourceUpload: this.toSessionResponse(sourceUpload),
      distUpload: this.toSessionResponse(distUpload),
      editorProjectVersionId: null,
      editorProjectPublishId: null,
      projectPublishId: null,
      stableUrl: null,
      releaseUrl: null,
      createdAt: '2026-08-01T09:00:00',
      updatedAt: '2026-08-01T09:00:00',
    };
    if (body.requestId === MISMATCHED_PREPARE_REQUEST_ID) {
      task.projectId = '2054201280000000999';
    }
    this.tasks.set(taskId, { task, sourceUploadId: sourceUpload.uploadId, distUploadId: distUpload.uploadId });
    if (body.resourceSnapshotToken) this.resourceSnapshots.delete(body.resourceSnapshotToken);
    this.sendSuccess(response, task);
  }

  rejectInvalidSnapshot(response, body, action) {
    if (this.invalidateNextSnapshotAt === action) {
      this.invalidateNextSnapshotAt = null;
      this.resourceSnapshots.delete(body.resourceSnapshotToken);
    }
    const snapshot = this.resourceSnapshots.get(body.resourceSnapshotToken);
    if (snapshot?.projectId === body.projectId) return false;
    this.sendJson(response, { success: false, code: 'DIGITAL_TWIN_RESOURCE_SNAPSHOT_INVALID',
      message: '资源快照无效、已过期或不属于当前项目，请重新同步', data: null }, 409);
    return true;
  }

  createSession(requestId, packageType, descriptor) {
    const uploadId = this.allocateId();
    const chunkSize = Math.max(1, Math.ceil(descriptor.fileSize / 3));
    const totalChunks = Math.ceil(descriptor.fileSize / chunkSize);
    const uploadedChunks = requestId === SUCCESS_REQUEST_ID && totalChunks > 1 ? new Set([0]) : new Set();
    const session = {
      requestId,
      uploadId,
      packageType,
      fileName: descriptor.fileName,
      fileSize: descriptor.fileSize,
      sha256: descriptor.sha256,
      chunkSize,
      totalChunks,
      uploadedChunks,
      completedFileId: null,
      status: 'UPLOADING',
      attempts: new Map(),
      chunkBodies: new Map(),
    };
    this.sessions.set(uploadId, session);
    return session;
  }

  getSession(uploadId) {
    const session = this.sessions.get(uploadId);
    if (!session) throw new Error(`未知 uploadId：${uploadId}`);
    return session;
  }

  async handleChunk(response, uploadId, chunkIndex, rawBody) {
    const session = this.getSession(uploadId);
    assert.ok(chunkIndex >= 0 && chunkIndex < session.totalChunks, '上传分片索引越界。');
    const expectedBytes = Math.min(session.chunkSize, session.fileSize - chunkIndex * session.chunkSize);
    assert.equal(rawBody.length, expectedBytes, `${session.packageType} 分片长度不正确。`);
    const attempt = (session.attempts.get(chunkIndex) ?? 0) + 1;
    session.attempts.set(chunkIndex, attempt);

    if (session.requestId === SUCCESS_REQUEST_ID && session.packageType === 'SOURCE' && chunkIndex === 1 && attempt === 1) {
      this.sendJson(response, { success: false, code: 'TEMPORARY_UPLOAD_FAILURE', message: '临时上传失败', data: null }, 503);
      return;
    }

    if (session.requestId === UPLOAD_FAILURE_REQUEST_ID && session.packageType === 'SOURCE' && chunkIndex === 0) {
      this.sendJson(response, { success: false, code: 'PERMANENT_UPLOAD_FAILURE', message: '永久上传失败', data: null }, 503);
      return;
    }

    if (session.requestId === CANCEL_REQUEST_ID && !this.cancelChunkGate) {
      this.cancelChunkStarted ??= new Promise((resolve) => {
        this.resolveCancelChunkStarted = resolve;
      });
      this.cancelChunkGate = new Promise((resolve) => {
        this.releaseCancelChunkGate = resolve;
      });
      this.resolveCancelChunkStarted?.();
      await this.cancelChunkGate;
      if (response.destroyed || response.writableEnded) return;
    }

    session.chunkBodies ??= new Map();
    session.chunkBodies.set(chunkIndex, Buffer.from(rawBody));
    session.uploadedChunks.add(chunkIndex);
    this.sendSuccess(response, this.toSessionResponse(session));
  }

  handleComplete(response, uploadId) {
    const session = this.getSession(uploadId);
    assert.equal(session.uploadedChunks.size, session.totalChunks, `${session.packageType} 分片尚未完整上传。`);
    session.status = 'COMPLETED';
    session.completedFileId = this.allocateId();
    this.sendSuccess(response, this.toSessionResponse(session));
  }

  handleCommit(response, body) {
    const record = this.tasks.get(String(body.taskId));
    if (!record) throw new Error(`未知 taskId：${body.taskId}`);
    const source = this.getSession(record.sourceUploadId);
    const dist = this.getSession(record.distUploadId);
    assert.equal(source.status, 'COMPLETED');
    assert.equal(dist.status, 'COMPLETED');
    if (record.task.requestId === COMMIT_CONFLICT_REQUEST_ID) {
      this.sendJson(response, {
        success: false,
        code: 'DIGITAL_TWIN_VERSION_CONFLICT',
        message: '上传期间远端数字孪生工程产生了新版本。',
        data: { latestVersionId: NEW_VERSION_ID },
      }, 409);
      return;
    }
    record.task = {
      ...record.task,
      status: 'COMPLETED',
      stage: 'COMPLETED',
      sourceUpload: this.toSessionResponse(source),
      distUpload: this.toSessionResponse(dist),
      editorProjectVersionId: NEW_VERSION_ID,
      editorProjectPublishId: this.allocateId(),
      projectPublishId: this.allocateId(),
      stableUrl: `http://127.0.0.1/digital-twin/projects/${PROJECT_ID}/`,
      releaseUrl: `http://127.0.0.1/digital-twin/releases/${PROJECT_ID}/2/`,
      updatedAt: '2026-08-01T09:10:00',
    };
    this.remoteStatus = createRemoteStatus({
      latestVersionId: NEW_VERSION_ID,
      latestVersionNumber: 2,
      onlineVersionId: NEW_VERSION_ID,
      onlineVersionNumber: 2,
      releaseUrl: record.task.releaseUrl,
      lastPublishedAt: '2026-08-01T09:10:00',
    });
    if (record.task.requestId === SUCCESS_REQUEST_ID) this.failNextStatus = true;
    this.sendSuccess(response, record.task);
  }

  handleCancel(response, body) {
    const record = this.tasks.get(String(body.id));
    if (!record) throw new Error(`未知待取消 taskId：${body.id}`);
    record.task = { ...record.task, status: 'CANCELED', stage: 'CANCELED', updatedAt: '2026-08-01T09:20:00' };
    this.sendSuccess(response, record.task);
  }

  toSessionResponse(session) {
    const uploadedChunks = [...session.uploadedChunks].sort((left, right) => left - right);
    const receivedBytes = uploadedChunks.reduce((total, chunkIndex) => {
      return total + Math.min(session.chunkSize, session.fileSize - chunkIndex * session.chunkSize);
    }, 0);
    assert.ok(Number.isSafeInteger(receivedBytes) && receivedBytes >= 0, JSON.stringify({
      uploadId: session.uploadId,
      fileSize: session.fileSize,
      chunkSize: session.chunkSize,
      uploadedChunks,
      receivedBytes,
    }));
    return {
      uploadId: session.uploadId,
      packageType: session.packageType,
      fileName: session.fileName,
      fileSize: session.fileSize,
      sha256: session.sha256,
      chunkSize: session.chunkSize,
      totalChunks: session.totalChunks,
      uploadedChunks,
      receivedBytes,
      status: session.status,
      completedFileId: session.completedFileId,
      expiresAt: '2026-08-02T09:00:00',
    };
  }

  getUploadedPackage(requestId, packageType) {
    const session = [...this.sessions.values()].find((item) => item.requestId === requestId && item.packageType === packageType);
    assert.ok(session, `${requestId} ${packageType} 上传会话缺失。`);
    assert.equal(session.status, 'COMPLETED');
    const chunks = [];
    for (let chunkIndex = 0; chunkIndex < session.totalChunks; chunkIndex += 1) {
      const chunk = session.chunkBodies?.get(chunkIndex);
      assert.ok(chunk, `${requestId} ${packageType} 分片 ${chunkIndex} 未被测试服务器捕获。`);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async readRequestBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }

  sendSuccess(response, data) {
    this.sendJson(response, { success: true, code: 'SUCCESS', message: 'ok', data });
  }

  sendJson(response, payload, status = 200) {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    const content = JSON.stringify(payload);
    response.end(this.unquotedLongIds
      ? content.replace(/("(?:[A-Za-z]*Id|id)"):"([1-9]\d{15,63})"/g, '$1:$2')
      : content);
  }
}

async function expectFileMissing(filePath) {
  await assert.rejects(stat(filePath), (error) => error && error.code === 'ENOENT');
}

async function run() {
  const configuredTestRoot = process.env.ZENDING_DIGITAL_TWIN_PUBLISH_TEST_ROOT;
  if (!configuredTestRoot || !path.isAbsolute(configuredTestRoot)) {
    throw new Error('数字孪生发布集成测试必须由专用 runner 提供临时目录。');
  }
  const testRoot = path.resolve(configuredTestRoot);
  const userDataRoot = path.join(testRoot, 'user-data');
  const fakeAppRoot = path.join(testRoot, 'fake-app');
  const workspaceRoot = path.join(testRoot, 'workspace');
  const projectRoot = path.join(workspaceRoot, 'Projects', PROJECT_ID);
  const sharedResourcesRoot = path.join(workspaceRoot, 'SharedResources');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const cadSourcePath = path.join(projectRoot, CAD_SOURCE_PATH);
  let sceneContent = createSceneContent(cadSourcePath);
  const mock = new DigitalTwinMockServer();
  let originalGetAppPath = null;
  let clearCurrentDataPlatformBinding = () => undefined;
  let clearSharedProjectSkyboxRoot = () => undefined;

  try {
    await mkdir(userDataRoot, { recursive: true });
    // 场景版本 7 要求 Viewer 模板携带真实能力清单与入口完整性；复制已构建模板（不含编辑器内置天空库），缺失时提示先构建。
    const builtViewerTemplate = path.resolve('dist-viewer-template');
    await stat(path.join(builtViewerTemplate, 'viewer-capabilities.json')).catch(() => { throw new Error('缺少 dist-viewer-template，请先运行 npm run build:viewer。'); });
    await cp(builtViewerTemplate, path.join(fakeAppRoot, 'dist-viewer-template'), { recursive: true,
      filter: source => !/[\/]builtin-skybox(?:-environment)?s(?:[\/]|$)/.test(source) });
    app.setPath('userData', userDataRoot);

    originalGetAppPath = app.getAppPath.bind(app);
    app.getAppPath = () => fakeAppRoot;
    await mock.start();
    await writeFile(
      path.join(userDataRoot, 'data-platform-config.json'),
      `${JSON.stringify({ version: 2, baseUrl: mock.baseUrl, workspaceRoot }, null, 2)}
`,
      'utf8',
    );

    const bindingModule = await import('../../dist-electron/ipc/dataPlatformBindingStore.js');
    const scopeModule = await import('../../dist-electron/ipc/scenePublishScope.js');
    const transferModule = await import('../../dist-electron/ipc/dataPlatformTransfer.js');
    const uploadClientModule = await import('../../dist-electron/ipc/digitalTwinUploadClient.js');
    const projectAssetModule = await import('../../dist-electron/ipc/projectAssetStore.js');
    const { authorizeAssetFile, authorizeAssetRoot } = await import('../../dist-electron/ipc/assetRegistry.js');
    const deploymentSceneModule = await import('../../dist-electron/ipc/deploymentExportScene.js');
    const publishModule = await import('../../dist-electron/ipc/digitalTwinPublishService.js');
    const { prepareLightingSceneSave } = await import('../../dist-electron/ipc/sceneLightingBakeResources.js');
    // 发布稳定性使用正式保存后的当前文档；v3 首次保存必然迁移为 v6 并补齐统一光照。
    const originalFixture = JSON.parse(sceneContent);
    const preparedFixture = await prepareLightingSceneSave(sceneContent, scenePath, { projectRoot });
    sceneContent = `${JSON.stringify(JSON.parse(preparedFixture.content), null, 2)}\n`;
    assert.deepEqual(JSON.parse(sceneContent).scene.entities, originalFixture.scene.entities, '保存规范化不能改变资源与设备数据。');
    assert.deepEqual(JSON.parse(sceneContent).scene.fetchConfig, originalFixture.scene.fetchConfig, '保存规范化不能改变 Fetch 配置。');
    const resavedFixture = await prepareLightingSceneSave(sceneContent, scenePath, { projectRoot });
    assert.equal(`${JSON.stringify(JSON.parse(resavedFixture.content), null, 2)}\n`, sceneContent, '正式当前场景序列化必须幂等。');
    clearCurrentDataPlatformBinding = bindingModule.clearCurrentDataPlatformBinding;
    clearSharedProjectSkyboxRoot = () => projectAssetModule.setSharedProjectSkyboxRoot(null);

    const baseOrigin = new URL(mock.baseUrl).origin;
    assert.equal(
      transferModule.resolveDataPlatformRemoteUrl(mock.baseUrl, 'api/v1/files/1').toString(),
      `${mock.baseUrl}/api/v1/files/1`,
    );
    assert.equal(
      transferModule.resolveDataPlatformRemoteUrl(mock.baseUrl, `${baseOrigin}/files/1.zip#download`).toString(),
      `${baseOrigin}/files/1.zip`,
    );
    assert.throws(
      () => transferModule.resolveDataPlatformRemoteUrl(mock.baseUrl, 'https://example.com/files/1.zip'),
      /必须与已配置服务地址同源/,
    );

    mock.resetRequests();
    await assert.rejects(
      transferModule.requestDataPlatformJson({
        baseUrl: mock.baseUrl,
        endpointPath: 'redirect-json',
        body: {},
        signal: new AbortController().signal,
        timeoutMs: 5_000,
        context: '数据中台 JSON 重定向测试',
      }),
      (error) => error instanceof Error && error.name !== 'AbortError',
    );
    assert.equal(mock.requests.some((request) => request.path.endsWith('/redirect-target')), false, '数据中台 JSON 请求不应跟随重定向。');

    mock.resetRequests();
    const redirectDestination = path.join(testRoot, 'redirect-download.bin');
    await assert.rejects(
      transferModule.downloadRemoteFile({
        baseUrl: mock.baseUrl,
        remoteUrl: 'redirect-file',
        destinationPath: redirectDestination,
        maxBytes: 1024,
        signal: new AbortController().signal,
        timeoutMs: 5_000,
        context: '数据中台文件重定向测试',
      }),
      (error) => error instanceof Error && error.name !== 'AbortError',
    );
    await expectFileMissing(redirectDestination);
    assert.equal(mock.requests.some((request) => request.path.endsWith('/redirect-target')), false, '数据中台文件下载不应跟随重定向。');

    mock.redirectNextStatus = true;
    mock.resetRequests();
    const redirectClient = new uploadClientModule.DigitalTwinUploadClient(mock.baseUrl);
    await assert.rejects(
      redirectClient.projectStatus(PROJECT_ID, new AbortController().signal),
      (error) => error instanceof Error && error.name !== 'AbortError',
    );
    assert.ok(mock.requests.some((request) => request.path.endsWith('/digital-twin/projects/status')));
    assert.equal(mock.requests.some((request) => request.path.endsWith('/redirect-target')), false, '发布 API 不应跟随重定向。');

    mock.unquotedLongIds = true;
    const unquotedLongIdStatus = await redirectClient.projectStatus(PROJECT_ID, new AbortController().signal);
    assert.equal(unquotedLongIdStatus.projectId, PROJECT_ID);
    assert.equal(unquotedLongIdStatus.editorProjectId, EDITOR_PROJECT_ID);
    assert.equal(unquotedLongIdStatus.latestVersionId, BASE_VERSION_ID);
    assert.equal(unquotedLongIdStatus.runtimeConfig.projectId, PROJECT_ID);
    mock.unquotedLongIds = false;

    const oversizedUploadId = mock.allocateId();
    mock.sessions.set(oversizedUploadId, {
      requestId: 'oversized-chunk-session',
      uploadId: oversizedUploadId,
      packageType: 'SOURCE',
      fileName: 'oversized.zip',
      fileSize: 1,
      sha256: 'a'.repeat(64),
      chunkSize: 64 * 1024 * 1024 + 1,
      totalChunks: 1,
      uploadedChunks: new Set(),
      completedFileId: null,
      status: 'UPLOADING',
      attempts: new Map(),
      chunkBodies: new Map(),
    });
    await assert.rejects(
      redirectClient.uploadDetail(oversizedUploadId, new AbortController().signal),
      /chunkSize 超过 64 MiB/,
    );

    const largePackageUploadId = mock.allocateId();
    const largePackageFileSize = 2 * 1024 * 1024 * 1024 + 1;
    const largePackageChunkSize = 64 * 1024 * 1024;
    mock.sessions.set(largePackageUploadId, {
      requestId: 'large-package-session',
      uploadId: largePackageUploadId,
      packageType: 'SOURCE',
      fileName: 'large-package.zip',
      fileSize: largePackageFileSize,
      sha256: 'b'.repeat(64),
      chunkSize: largePackageChunkSize,
      totalChunks: Math.ceil(largePackageFileSize / largePackageChunkSize),
      uploadedChunks: new Set(),
      completedFileId: null,
      status: 'UPLOADING',
      attempts: new Map(),
      chunkBodies: new Map(),
    });
    const largePackageSession = await redirectClient.uploadDetail(
      largePackageUploadId,
      new AbortController().signal,
    );
    assert.equal(largePackageSession.fileSize, largePackageFileSize);

    mock.setRemoteStatus(createRemoteStatus({ projectId: '2054201280000000999' }));
    await assert.rejects(
      redirectClient.projectStatus(PROJECT_ID, new AbortController().signal),
      /状态响应与请求项目不匹配/,
    );
    mock.setRemoteStatus(createRemoteStatus());

    await assert.rejects(
      redirectClient.prepare({
        requestId: MISMATCHED_PREPARE_REQUEST_ID,
        projectId: PROJECT_ID,
        baseVersionId: BASE_VERSION_ID,
        overwriteExisting: true,
        forceOverwrite: false,
        publishName: '身份校验测试',
        remark: null,
        entryScenePath: 'Scenes/main.scene.json',
        entrySceneName: 'main',
        manifestJson: '{}',
        resourceRevision: RESOURCE_REVISION,
        confirmResourceBindings: false,
        modelIds: [],
        envModelIds: [],
        comboModelIds: [],
        sourcePackage: { fileName: 'source.zip', fileSize: 1, sha256: 'a'.repeat(64) },
        distPackage: { fileName: 'dist.zip', fileSize: 1, sha256: 'b'.repeat(64) },
      }, new AbortController().signal),
      /prepare 响应与原发布请求不匹配/,
    );

    await projectAssetModule.ensureProjectDirectories(projectRoot);
    await projectAssetModule.ensureProjectDirectories(sharedResourcesRoot);
    await mkdir(path.dirname(cadSourcePath), { recursive: true });
    await writeFile(cadSourcePath, CAD_DXF_CONTENT, 'utf8');
    // 与 CAD 文件选择/场景加载一致，只授权此 fixture 文件，保留发布资源边界校验。
    authorizeAssetFile(cadSourcePath);
    await mkdir(path.dirname(scenePath), { recursive: true });
    await writeFile(scenePath, sceneContent, 'utf8');
    await writeFile(
      path.join(projectRoot, '.babylon-editor', 'asset-index.json'),
      `${JSON.stringify({ version: 2, assets: [] }, null, 2)}\n`,
      'utf8',
    );
    await writeFile(
      path.join(sharedResourcesRoot, '.babylon-editor', 'asset-index.json'),
      `${JSON.stringify({ version: 2, assets: [] }, null, 2)}\n`,
      'utf8',
    );
    await projectAssetModule.activateProjectRoot(projectRoot, scenePath);
    projectAssetModule.setSharedProjectAssetRoot(sharedResourcesRoot);

    const manualSkyboxRoot = path.join(workspaceRoot, 'ManualSkyboxCache');
    const primarySkyboxData = createHdrFixture('primary-remote', 41);
    const unusedSkyboxData = createHdrFixture('unused-remote', 52);
    const primarySkyboxPath = path.join(manualSkyboxRoot, 'Assets', 'Skyboxes', 'DataPlatform', `Skybox-${PRIMARY_SKYBOX_ID}`, 'skybox.hdr');
    const unusedSkyboxPath = path.join(manualSkyboxRoot, 'Assets', 'Skyboxes', 'DataPlatform', `Skybox-${UNUSED_SKYBOX_ID}`, 'skybox.hdr');
    await mkdir(path.dirname(primarySkyboxPath), { recursive: true });
    await mkdir(path.dirname(unusedSkyboxPath), { recursive: true });
    await writeFile(primarySkyboxPath, primarySkyboxData);
    await writeFile(unusedSkyboxPath, unusedSkyboxData);
    const createSkyboxEntries = (primaryStatus = 'active', primaryData = primarySkyboxData) => [
      createDataPlatformSkyboxEntry(PRIMARY_SKYBOX_ID, '晨曦天空', primaryData, primaryStatus),
      createDataPlatformSkyboxEntry(UNUSED_SKYBOX_ID, '未引用夜空', unusedSkyboxData),
    ];
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries());
    projectAssetModule.setSharedProjectSkyboxRoot(manualSkyboxRoot);

    async function resetBinding(overrides = {}) {
      scopeModule.resetScenePublishScope();
      const metadata = bindingModule.createDataPlatformBinding({
        baseUrl: mock.baseUrl,
        projectId: PROJECT_ID,
        projectName: '发布集成测试项目',
        editorProjectId: EDITOR_PROJECT_ID,
        latestVersionId: BASE_VERSION_ID,
        latestVersionNumber: 1,
        resourceRevision: RESOURCE_REVISION,
        entryScenePath: 'Scenes/main.scene.json',
        syncedAt: '2026-08-01T08:00:00.000Z',
        ...overrides,
      });
      await bindingModule.writeDataPlatformBinding(projectRoot, metadata);
      await projectAssetModule.activateProjectRoot(projectRoot, scenePath);
      bindingModule.setCurrentDataPlatformBinding(projectRoot, metadata);
      projectAssetModule.setSharedProjectSkyboxRoot(manualSkyboxRoot);
      return metadata;
    }

    await resetBinding();
    bindingModule.clearCurrentDataPlatformBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const remoteContext = await publishModule.getDigitalTwinPublishContext();
    assert.equal(remoteContext.dataPlatformOrigin, new URL(mock.baseUrl).origin);
    assert.equal(bindingModule.getCurrentDataPlatformBinding()?.metadata.projectId, PROJECT_ID);
    assert.equal(projectAssetModule.getSharedProjectAssetRoot(), path.resolve(sharedResourcesRoot));
    assert.equal(projectAssetModule.getSharedProjectEnvironmentRoot(), path.resolve(sharedResourcesRoot));
    assert.equal(projectAssetModule.getSharedProjectSkyboxRoot(), path.resolve(sharedResourcesRoot));
    assert.deepEqual(remoteContext.allowedParentOrigins, [
      'https://existing.example.com',
      new URL(mock.baseUrl).origin,
    ]);
    await assert.rejects(
      publishModule.getDigitalTwinPublishContext(OTHER_PROJECT_ID),
      /不能在发布时切换项目/,
    );
    await assert.rejects(
      publishModule.publishDigitalTwin(
        createPublishRequest(BOUND_PROJECT_SWITCH_REQUEST_ID, sceneContent, { projectId: OTHER_PROJECT_ID }),
        new AbortController().signal,
        () => undefined,
      ),
      /不能在发布时切换项目/,
    );
    mock.resetRequests();
    const localActiveContext = publishModule.getLocalDigitalTwinPublishContext(true);
    assert.equal(localActiveContext.publishActive, true);
    assert.equal(localActiveContext.projectId, PROJECT_ID);
    assert.equal(localActiveContext.dataPlatformOrigin, new URL(mock.baseUrl).origin);
    assert.deepEqual(localActiveContext.allowedParentOrigins, [new URL(mock.baseUrl).origin]);
    assert.equal(mock.requests.length, 0, '本地发布活动状态不应访问网络。');

    await rm(bindingModule.getDataPlatformBindingPath(projectRoot), { force: true });
    bindingModule.clearCurrentDataPlatformBinding();
    await assert.rejects(
      publishModule.publishDigitalTwin(
        createPublishRequest(UNBOUND_NO_PROJECT_REQUEST_ID, sceneContent),
        new AbortController().signal,
        () => undefined,
      ),
      /请先选择发布项目|发布预检已失效/,
    );
    mock.projectDetailId = '2054201280000000999';
    mock.setRemoteStatus(createRemoteStatus({ projectId: mock.projectDetailId }));
    mock.resetRequests();
    await assert.rejects(
      publishModule.getDigitalTwinPublishContext(PROJECT_ID),
      /项目详情响应与请求项目不匹配/,
    );
    assert.equal(await bindingModule.readDataPlatformBinding(projectRoot), null);

    mock.projectDetailId = PROJECT_ID;
    mock.projectDetailOverrides = {
      latestEditorProjectId: null,
      latestEditorProjectVersionId: null,
      latestEditorProjectVersionNumber: null,
    };
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const selectedProjectContext = await publishModule.getDigitalTwinPublishContext(PROJECT_ID);
    assert.equal(selectedProjectContext.available, true);
    assert.equal(selectedProjectContext.projectId, PROJECT_ID);
    assert.equal(selectedProjectContext.projectName, '发布集成测试项目');
    assert.equal(selectedProjectContext.editorProjectId, EDITOR_PROJECT_ID);
    assert.equal(selectedProjectContext.baseVersionId, BASE_VERSION_ID);
    assert.equal(selectedProjectContext.versionConflict, false);
    assert.equal(typeof selectedProjectContext.targetToken, 'string');
    assert.notEqual(selectedProjectContext.projectRoot, projectRoot, '独立本地发布不能复用无绑定的活动资产目录');
    const selectedProjectRoot = selectedProjectContext.projectRoot;
    const configPath = path.join(userDataRoot, 'data-platform-config.json');
    const originalConfig = await readFile(configPath, 'utf8');
    try {
      await writeFile(configPath, JSON.stringify({ version: 2, baseUrl: 'http://127.0.0.1:1/platform', workspaceRoot }), 'utf8');
      await assert.rejects(publishModule.resolveDigitalTwinPublishTarget(selectedProjectContext.targetToken, PROJECT_ID), /配置已变化/);
    } finally {
      await writeFile(configPath, originalConfig, 'utf8');
    }
    const sceneInvalidatedContext = await publishModule.getDigitalTwinPublishContext(PROJECT_ID);
    scopeModule.resetScenePublishScope();
    await assert.rejects(publishModule.resolveDigitalTwinPublishTarget(sceneInvalidatedContext.targetToken, PROJECT_ID), /场景或发布目标已变化/);
    const confirmedTarget = await publishModule.getDigitalTwinPublishContext(PROJECT_ID);
    const selectedProjectConfirmation = await publishModule.publishDigitalTwin(
      createPublishRequest(SELECTED_PROJECT_CONFIRM_REQUEST_ID, sceneContent, {
        projectId: PROJECT_ID,
        targetToken: confirmedTarget.targetToken,
        overwriteExisting: false,
      }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(selectedProjectConfirmation.status, 'confirmation-required');
    assert.equal(await bindingModule.readDataPlatformBinding(projectRoot), null, '确认覆盖前不应写入本地绑定。');
    assert.equal(await bindingModule.readDataPlatformBinding(selectedProjectRoot), null, '预检和取消确认不能提前绑定隔离目录。');
    assert.equal(bindingModule.getCurrentDataPlatformBinding(), null, '确认覆盖前不应激活当前绑定。');

    const selectedProjectResult = await publishModule.publishDigitalTwin(
      createPublishRequest(SELECTED_PROJECT_REQUEST_ID, sceneContent, {
        projectId: PROJECT_ID,
        targetToken: confirmedTarget.targetToken,
        overwriteExisting: true,
      }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(selectedProjectResult.status, 'completed');
    const selectedSourceEntries = await readZipEntries(mock.getUploadedPackage(SELECTED_PROJECT_REQUEST_ID, 'SOURCE'));
    const selectedProjectBinding = await bindingModule.readDataPlatformBinding(selectedProjectRoot);
    const selectedSourceScene = JSON.parse(selectedSourceEntries.get(selectedProjectBinding.entryScenePath).toString('utf8'));
    const originalCadEntity = JSON.parse(sceneContent).scene.entities['cad-reference'];
    const expectedPublishedCadEntity = structuredClone(originalCadEntity);
    delete expectedPublishedCadEntity.components.cadReference;
    assert.deepEqual(selectedSourceScene.scene.entities['cad-reference'], expectedPublishedCadEntity, 'SOURCE 只去除 CAD 组件，保留实体其余属性');
    assert.equal([...selectedSourceEntries.keys()].some(file => /\.dxf$/i.test(file)), false, 'SOURCE 不包含 DXF 文件');
    assert.deepEqual(JSON.parse(await readFile(scenePath, 'utf8')).scene.entities['cad-reference'], originalCadEntity,
      '发布不能删除本地场景中的 CAD 参考图');
    assert.deepEqual(selectedSourceScene.scene.fetchConfig, PUBLISHED_FETCH_CONFIG);
    const selectedDistEntries = await readZipEntries(mock.getUploadedPackage(SELECTED_PROJECT_REQUEST_ID, 'DIST'));
    const selectedRuntimeConfig = JSON.parse(selectedDistEntries.get('runtime-config.json').toString('utf8'));
    assert.equal(selectedRuntimeConfig.page.title, '发布集成测试项目');
    assert.match(selectedRuntimeConfig.cacheRevision, /^[0-9a-f-]{36}$/, 'DIST 保留发布时生成的持久缓存版本标识');
    const selectedDistScene = JSON.parse(selectedDistEntries.get('project/scene.json').toString('utf8'));
    const selectedDistManifest = JSON.parse(selectedDistEntries.get('project/asset-manifest.json').toString('utf8'));
    const cadAssets = selectedDistManifest.assets.filter((asset) => asset.kind === 'cad');
    assert.equal(cadAssets.length, 0, 'Viewer DIST 不登记 CAD 资源');
    assert.deepEqual(selectedDistScene.scene.entities['cad-reference'], expectedPublishedCadEntity, 'Viewer DIST 去除 CAD 组件');
    assert.equal([...selectedDistEntries.keys()].some(file => /\.dxf$/i.test(file)), false, 'Viewer DIST 不包含 DXF 文件');
    assert.deepEqual(selectedDistScene.scene.fetchConfig, {
      url: PUBLISHED_FETCH_CONFIG.url,
      apiKey: '',
    });
    assert.equal(selectedProjectBinding?.workspaceRoot, path.resolve(workspaceRoot));
    assert.equal(selectedProjectBinding?.projectId, PROJECT_ID);
    assert.equal(selectedProjectBinding?.projectName, '发布集成测试项目');
    assert.equal(bindingModule.getCurrentDataPlatformBinding()?.metadata.projectId, PROJECT_ID);

    mock.projectDetailOverrides = {};
    await resetBinding({ workspaceRoot });
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();

    // 渲染进程在发布前会完成 ENV 编译并写入场景；集成测试直接以主进程入口运行，因此用合法 ENV 夹具模拟该结果。
    const { SKYBOX_ENVIRONMENT_RECIPE } = await import('../../dist-electron/shared/sceneSkyboxContract.js');
    const writeSkyboxEnvironment = async (sourceData, sourceRevision) => {
      const sourceSha256 = sha256(sourceData), bytes = skyboxEnvironmentFixture(256), environmentSha256 = sha256(bytes);
      const packagePath = path.join(projectRoot, '.babylon-editor', 'skybox-derived', sourceSha256, 'integration-fixture');
      const sourcePath = path.join(packagePath, `${environmentSha256}.env`);
      await mkdir(packagePath, { recursive: true });
      await writeFile(sourcePath, bytes);
      authorizeAssetFile(sourcePath);
      return { version: 1, format: 'env', sourceSha256, sourceRevision, recipeKey: SKYBOX_ENVIRONMENT_RECIPE, sha256: environmentSha256,
        byteLength: bytes.length, faceSize: 256, sourceUrl: `editor-asset://local/${encodeURIComponent(sourcePath)}`, sourcePath, packagePath };
    };
    const primaryEnvironment = await writeSkyboxEnvironment(primarySkyboxData, '1');
    const indexedSkyboxSceneContent = createDataPlatformSkyboxSceneContent(PRIMARY_SKYBOX_ID, mock.baseUrl,
      { resolution: 256, assetRevision: '1', environment: primaryEnvironment });
    const expectedSkyboxPath = `project/assets/skyboxes/Skybox-${PRIMARY_SKYBOX_ID}/skybox.hdr`;
    const expectedSkyboxUrl = `editor-asset://local/${encodeURIComponent(expectedSkyboxPath)}`;
    const expectedSkyboxPackageUrl = `editor-asset://local/${encodeURIComponent(`project/assets/skyboxes/Skybox-${PRIMARY_SKYBOX_ID}/`)}`;
    const expectedSourceSkyboxPath = `Assets/Skyboxes/DataPlatform/Skybox-${PRIMARY_SKYBOX_ID}/skybox.hdr`;
    const expectedSourceSkyboxPackagePath = `Assets/Skyboxes/DataPlatform/Skybox-${PRIMARY_SKYBOX_ID}`;
    const expectedSourceSkyboxUrl = `editor-asset://local/${encodeURIComponent(expectedSourceSkyboxPath)}`;
    const assertOfflineSourceSkyboxPackage = (sourceEntries, label) => {
      const sourceSkyboxPaths = [...sourceEntries.keys()].filter((entryPath) => (
        entryPath.startsWith('Assets/Skyboxes/DataPlatform/') && /\.(?:hdr|exr)$/i.test(entryPath)
      ));
      assert.deepEqual(sourceSkyboxPaths, [expectedSourceSkyboxPath], `${label}只能包含实际引用的 SOURCE 天空盒。`);
      assert.deepEqual(sourceEntries.get(expectedSourceSkyboxPath), primarySkyboxData);
      assert.equal(sourceEntries.has(`Assets/Skyboxes/DataPlatform/Skybox-${UNUSED_SKYBOX_ID}/skybox.hdr`), false);
      const sourceScene = JSON.parse(sourceEntries.get('Scenes/main.scene.json').toString('utf8'));
      const sourceSettingsSkybox = sourceScene.scene.sceneSettings.skybox;
      const sourceEntitySkybox = sourceScene.scene.entities['skybox-reference'].components.skybox;
      for (const sourceSkybox of [sourceSettingsSkybox, sourceEntitySkybox]) {
        assert.equal(sourceSkybox.packagePath, expectedSourceSkyboxPackagePath);
        assert.equal(sourceSkybox.sourcePath, expectedSourceSkyboxPath);
        assert.equal(sourceSkybox.sourceUrl, expectedSourceSkyboxUrl);
        assert.equal(sourceSkybox.dataPlatformResourceId, PRIMARY_SKYBOX_ID);
      }
      assert.equal(JSON.stringify(sourceScene).includes(mock.baseUrl), false, `${label}场景不得保留数据中台天空盒 URL。`);
    };
    const prepareSkyboxScene = (content) => deploymentSceneModule.prepareDeploymentExport(
      content,
      '天空盒发布预检',
      [],
      new AbortController().signal,
      () => undefined,
    );
    const resetSkyboxPublishState = async () => {
      await resetBinding();
      mock.setRemoteStatus(createRemoteStatus());
      mock.resetRequests();
    };
    const assertCacheFailure = async (promise, statusLabel) => {
      await assert.rejects(promise, (error) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          new RegExp(`数据中台天空盒“晨曦天空”（ID ${PRIMARY_SKYBOX_ID}）兼容缓存缺失：`),
          `${statusLabel}缓存失败应携带资源上下文。`,
        );
        assert.equal(error.message.includes(testRoot), false, '缓存错误不得泄漏测试机绝对路径。');
        assert.equal(error.message.includes(manualSkyboxRoot), false, '缓存错误不得泄漏共享缓存绝对路径。');
        return true;
      });
    };

    await resetSkyboxPublishState();
    const indexedSkyboxResult = await publishModule.publishDigitalTwin(
      createPublishRequest(INDEXED_SKYBOX_REQUEST_ID, indexedSkyboxSceneContent),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(indexedSkyboxResult.status, 'completed');
    const indexedSourceEntries = await readZipEntries(mock.getUploadedPackage(INDEXED_SKYBOX_REQUEST_ID, 'SOURCE'));
    assertOfflineSourceSkyboxPackage(indexedSourceEntries, 'SOURCE 发布包');
    const indexedDistEntries = await readZipEntries(mock.getUploadedPackage(INDEXED_SKYBOX_REQUEST_ID, 'DIST'));
    // DIST 只携带 Babylon 原生 ENV：原图字段清空并标记不可用，Viewer 不再接触 HDR/EXR。
    const environmentSha256 = primaryEnvironment.sha256;
    const expectedEnvironmentPath = `project/assets/skyboxes/Env-${environmentSha256.slice(0, 16)}/${environmentSha256}.env`;
    const expectedEnvironmentUrl = `editor-asset://local/${encodeURIComponent(expectedEnvironmentPath)}`;
    const packagedSkyboxPaths = [...indexedDistEntries.keys()].filter((entryPath) => entryPath.startsWith('project/assets/skyboxes/'));
    assert.deepEqual(packagedSkyboxPaths, [expectedEnvironmentPath], '发布包只能包含场景实际引用的天空 ENV，不得携带 HDR/EXR。');
    assert.deepEqual(indexedDistEntries.get(expectedEnvironmentPath), await readFile(primaryEnvironment.sourcePath));
    const packagedSkyboxScene = JSON.parse(indexedDistEntries.get('project/scene.json').toString('utf8'));
    const packagedSettingsSkybox = packagedSkyboxScene.scene.sceneSettings.skybox;
    const packagedEntitySkybox = packagedSkyboxScene.scene.entities['skybox-reference'].components.skybox;
    for (const packagedSkybox of [packagedSettingsSkybox, packagedEntitySkybox]) {
      assert.equal(packagedSkybox.sourceAvailable, false);
      assert.equal(packagedSkybox.packagePath, '');
      assert.equal(packagedSkybox.sourcePath, '');
      assert.equal(packagedSkybox.sourceUrl, '');
      assert.equal(packagedSkybox.dataPlatformResourceId, PRIMARY_SKYBOX_ID);
      assert.equal(packagedSkybox.environment.format, 'env');
      assert.equal(packagedSkybox.environment.sha256, environmentSha256);
      assert.equal(packagedSkybox.environment.sourceSha256, primaryEnvironment.sourceSha256);
      assert.equal(packagedSkybox.environment.sourceUrl, expectedEnvironmentUrl);
      assert.equal(packagedSkybox.environment.sourcePath, expectedEnvironmentUrl);
    }
    const packagedManifest = JSON.parse(indexedDistEntries.get('project/asset-manifest.json').toString('utf8'));
    assert.deepEqual(
      packagedManifest.assets.filter((asset) => asset.path.startsWith('./skyboxes/')).map((asset) => asset.path),
      [`./skyboxes/${expectedEnvironmentPath.slice('project/assets/skyboxes/'.length)}`],
    );
    const viewerText = [...indexedDistEntries.entries()]
      .filter(([entryPath]) => /\.(?:html|js|css|json|md)$/i.test(entryPath))
      .map(([, data]) => data.toString('utf8'))
      .join('\n');
    assert.equal(viewerText.includes(mock.baseUrl), false, 'Viewer 产物不得保留数据中台天空盒 URL。');

    const toctouSkyboxData = createHdrFixture('primary-remote', 63);
    assert.equal(toctouSkyboxData.length, primarySkyboxData.length);
    const createStableSkyboxSnapshot = async () => {
      const fixedTime = new Date(Math.floor(Date.now() / 1000) * 1000);
      utimesSync(primarySkyboxPath, fixedTime, fixedTime);
      return stat(primarySkyboxPath);
    };
    const overwriteSkyboxPreservingSnapshot = (snapshot) => {
      writeFileSync(primarySkyboxPath, toctouSkyboxData);
      utimesSync(primarySkyboxPath, snapshot.atime, snapshot.mtime);
      const replacedStat = statSync(primarySkyboxPath);
      assert.equal(replacedStat.size, snapshot.size);
      assert.equal(replacedStat.mtimeMs, snapshot.mtimeMs, 'TOCTOU 测试必须保持预检 mtime 快照。');
    };

    await writeFile(primarySkyboxPath, primarySkyboxData);
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active'));
    await resetSkyboxPublishState();
    const sourceSnapshot = await createStableSkyboxSnapshot();
    const sourceToctouPhases = [];
    let sourceReplaced = false;
    await assert.rejects(
      publishModule.publishDigitalTwin(
        createPublishRequest(SOURCE_SKYBOX_TOCTOU_REQUEST_ID, indexedSkyboxSceneContent),
        new AbortController().signal,
        (progress) => {
          sourceToctouPhases.push(progress.phase);
          if (!sourceReplaced && progress.phase === 'source-package' && progress.detail === '正在复制源工程场景…') {
            sourceReplaced = true;
            overwriteSkyboxPreservingSnapshot(sourceSnapshot);
          }
        },
      ),
      /SHA-256|完整性|最终复制/,
    );
    assert.equal(sourceReplaced, true);
    assert.equal(sourceToctouPhases.includes('dist-package'), false, 'SOURCE 最终复制校验必须先于 DIST 构建失败。');
    assert.equal(mock.requests.some((request) => request.path.endsWith('/publish-tasks/prepare')), false);
    await expectFileMissing(path.join(app.getPath('temp'), 'zending-digital-twin-publish', SOURCE_SKYBOX_TOCTOU_REQUEST_ID));

    await writeFile(primarySkyboxPath, primarySkyboxData);
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active'));
    await resetSkyboxPublishState();
    // DIST 不再复制 HDR/EXR，最终复制绑定的是 ENV：在复制阶段原地替换同尺寸、同 mtime 的 ENV 必须被 SHA-256 拒绝。
    const environmentFile = primaryEnvironment.sourcePath;
    const environmentBytes = await readFile(environmentFile);
    const fixedEnvironmentTime = new Date(Math.floor(Date.now() / 1000) * 1000);
    utimesSync(environmentFile, fixedEnvironmentTime, fixedEnvironmentTime);
    const distSnapshot = await stat(environmentFile);
    let distReplaced = false;
    await assert.rejects(
      publishModule.publishDigitalTwin(
        createPublishRequest(DIST_SKYBOX_TOCTOU_REQUEST_ID, indexedSkyboxSceneContent),
        new AbortController().signal,
        (progress) => {
          if (!distReplaced && progress.phase === 'dist-package' && progress.detail === '正在复制场景资源并计算哈希…') {
            distReplaced = true;
            const tamperedEnvironment = Buffer.from(environmentBytes);
            tamperedEnvironment[tamperedEnvironment.length - 1] ^= 1;
            writeFileSync(environmentFile, tamperedEnvironment);
            utimesSync(environmentFile, distSnapshot.atime, distSnapshot.mtime);
            assert.equal(statSync(environmentFile).mtimeMs, distSnapshot.mtimeMs, 'TOCTOU 测试必须保持预检 mtime 快照。');
          }
        },
      ),
      /SHA-256|完整性|最终复制/,
    );
    assert.equal(distReplaced, true);
    await writeFile(environmentFile, environmentBytes);
    assert.equal(mock.requests.some((request) => request.path.endsWith('/publish-tasks/prepare')), false);
    await expectFileMissing(path.join(app.getPath('temp'), 'zending-digital-twin-publish', DIST_SKYBOX_TOCTOU_REQUEST_ID));

    await writeFile(primarySkyboxPath, primarySkyboxData);
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('orphaned'));
    await resetSkyboxPublishState();
    const orphanedSkyboxResult = await publishModule.publishDigitalTwin(
      createPublishRequest(ORPHANED_SKYBOX_REQUEST_ID, indexedSkyboxSceneContent),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(orphanedSkyboxResult.status, 'completed');
    const orphanedSkyboxWarning = `数据中台天空盒“晨曦天空”（ID ${PRIMARY_SKYBOX_ID}）已删除，发布包将使用本地兼容缓存。`;
    assert.ok(orphanedSkyboxResult.warnings.includes(orphanedSkyboxWarning));
    assert.equal(
      orphanedSkyboxResult.warnings.filter((warning) => warning === orphanedSkyboxWarning).length,
      1,
      '同一天空盒重复引用只能产生一条 orphaned 警告。',
    );

    await rm(primarySkyboxPath, { force: true });
    await assertCacheFailure(prepareSkyboxScene(indexedSkyboxSceneContent), 'orphaned');

    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active'));
    await assertCacheFailure(prepareSkyboxScene(indexedSkyboxSceneContent), 'active');

    await writeFile(primarySkyboxPath, primarySkyboxData);
    await writeFile(
      path.join(manualSkyboxRoot, '.babylon-editor', 'data-platform-skybox-index.json'),
      '{"version":1,"entries":[',
      'utf8',
    );
    await assert.rejects(prepareSkyboxScene(indexedSkyboxSceneContent), /天空盒索引 JSON 已损坏/);

    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active'));
    await assert.rejects(
      prepareSkyboxScene(createDataPlatformSkyboxSceneContent('01', mock.baseUrl)),
      /dataPlatformResourceId.*1-64/,
    );

    const corruptSkyboxData = createCorruptHdrFixture();
    await writeFile(primarySkyboxPath, corruptSkyboxData);
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active', corruptSkyboxData));
    await assertCacheFailure(prepareSkyboxScene(indexedSkyboxSceneContent), '损坏');

    const mismatchedSkyboxData = createHdrFixture('primary-remote', 61);
    assert.equal(mismatchedSkyboxData.length, primarySkyboxData.length);
    await writeFile(primarySkyboxPath, mismatchedSkyboxData);
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active'));
    await assertCacheFailure(prepareSkyboxScene(indexedSkyboxSceneContent), 'SHA-256 不一致');

    await writeFile(primarySkyboxPath, primarySkyboxData);
    await writeDataPlatformSkyboxIndex(manualSkyboxRoot, createSkyboxEntries('active'));
    const localSkyboxPath = path.join(projectRoot, 'Assets', 'Skyboxes', 'LocalCompatibility', 'skybox.hdr');
    await mkdir(path.dirname(localSkyboxPath), { recursive: true });
    const localSkyboxData = createHdrFixture('local-compatibility', 35);
    await writeFile(localSkyboxPath, localSkyboxData);
    const localEnvironment = await writeSkyboxEnvironment(localSkyboxData, 'local-fixture');
    const localPrepared = await prepareSkyboxScene(createLocalSkyboxSceneContent(localSkyboxPath, localEnvironment));
    const localSkyboxFiles = localPrepared.assetFiles.filter((file) => /\.(?:hdr|exr|env)$/i.test(file.destinationRelativePath));
    assert.deepEqual(localSkyboxFiles.map((file) => path.extname(file.destinationRelativePath).toLowerCase()), ['.env'],
      'DIST 预检只携带天空 ENV，不携带 HDR/EXR 原图。');

    const originalJsonParse = JSON.parse;
    try {
      let accessorGetterCalls = 0;
      const accessorScene = originalJsonParse(indexedSkyboxSceneContent);
      const accessorSkybox = accessorScene.scene.sceneSettings.skybox;
      delete accessorSkybox.dataPlatformResourceId;
      Object.defineProperty(accessorSkybox, 'dataPlatformResourceId', {
        enumerable: true,
        configurable: true,
        get() {
          accessorGetterCalls += 1;
          return PRIMARY_SKYBOX_ID;
        },
      });
      JSON.parse = (content, ...args) => content === '__ACCESSOR_SKYBOX_SCENE__'
        ? accessorScene
        : originalJsonParse(content, ...args);
      await assert.rejects(prepareSkyboxScene('__ACCESSOR_SKYBOX_SCENE__'), /dataPlatformResourceId/);
      assert.equal(accessorGetterCalls, 0, '发布预检不得执行 dataPlatformResourceId getter。');

      let inheritedGetterCalls = 0;
      const inheritedScene = originalJsonParse(indexedSkyboxSceneContent);
      const inheritedSource = inheritedScene.scene.sceneSettings.skybox;
      const inheritedPrototype = {};
      Object.defineProperty(inheritedPrototype, 'dataPlatformResourceId', {
        enumerable: true,
        configurable: true,
        get() {
          inheritedGetterCalls += 1;
          return PRIMARY_SKYBOX_ID;
        },
      });
      delete inheritedSource.dataPlatformResourceId;
      const inheritedSkybox = Object.assign(Object.create(inheritedPrototype), inheritedSource);
      inheritedScene.scene.sceneSettings.skybox = inheritedSkybox;
      JSON.parse = (content, ...args) => content === '__INHERITED_SKYBOX_SCENE__'
        ? inheritedScene
        : originalJsonParse(content, ...args);
      await assert.rejects(prepareSkyboxScene('__INHERITED_SKYBOX_SCENE__'), /dataPlatformResourceId/);
      assert.equal(inheritedGetterCalls, 0, '发布预检不得执行继承的 dataPlatformResourceId getter。');
    } finally {
      JSON.parse = originalJsonParse;
    }

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const overwriteResult = await publishModule.publishDigitalTwin(
      createPublishRequest('overwrite-confirm-required', sceneContent, { overwriteExisting: false }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(overwriteResult.status, 'confirmation-required');
    assert.equal(overwriteResult.errorCode, 'DIGITAL_TWIN_OVERWRITE_CONFIRM_REQUIRED');
    assert.match(overwriteResult.message, /已经有当前数字孪生工程/);
    assert.equal(mock.requests.some((request) => request.path.endsWith('/publish-tasks/prepare')), false);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.failNextRuntimeConfigSave = true;
    mock.resetRequests();
    await assert.rejects(
      publishModule.publishDigitalTwin(
        createPublishRequest(RUNTIME_CONFIG_FAILURE_REQUEST_ID, sceneContent),
        new AbortController().signal,
        () => undefined,
      ),
      /模拟运行配置保存失败/,
    );
    assert.equal(mock.requests.some((request) => request.path.endsWith('/publish-tasks/prepare')), false);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const successProgress = [];
    await writeFile(path.join(projectRoot, 'Scenes', 'external-resource.scene.json'), JSON.stringify({
      version: 3,
      scene: {
        name: '保留旧机器资源引用的备用场景',
        // 本例验证 SOURCE 资源完备性，显式关闭无关烘焙门控以进入原资源失败路径。
        sceneSettings: { lighting: { bake: { enabled: false } } },
        entities: {
          model: { components: { modelAsset: {
            sourcePath: path.join(testRoot, 'old-project', 'Assets', 'Models', 'OldChain', 'main.glb'),
          } } },
        },
      },
    }));
    await assert.rejects(publishModule.publishDigitalTwin(
      createPublishRequest('incomplete-source-must-stop', sceneContent, { confirmResourceBindings: true }),
      new AbortController().signal,
      () => undefined,
    ), /无法完整保留编辑内容/);
    assert.equal(mock.requests.some(request => request.path.endsWith('/publish-tasks/prepare')), false,
      '无法完整打包的工程必须在上传前停止');
    await rm(path.join(projectRoot, 'Scenes', 'external-resource.scene.json'));
    await rm(cadSourcePath); // 原图已删除，数字孪生发布仍应成功。
    const successResult = await publishModule.publishDigitalTwin(
      createPublishRequest(SUCCESS_REQUEST_ID, sceneContent, { confirmResourceBindings: true }),
      new AbortController().signal,
      (progress) => successProgress.push(progress),
    );
    assert.equal(successResult.status, 'completed');
    assert.equal(successResult.editorProjectId, EDITOR_PROJECT_ID);
    assert.equal(successResult.editorProjectVersionId, NEW_VERSION_ID);
    assert.equal(successResult.editorProjectVersionNumber, 2);
    assert.match(successResult.stableUrl, /\/digital-twin\/projects\//);
    assert.match(successResult.releaseUrl, /\/digital-twin\/releases\//);
    assert.ok(successResult.warnings.some((warning) => warning.includes('刷新远端项目状态失败')));
    for (const phase of ['saving', 'source-package', 'dist-package', 'prepare', 'upload-source', 'upload-dist', 'commit', 'completed']) {
      assert.ok(successProgress.some((progress) => progress.phase === phase), `缺少发布进度阶段：${phase}`);
    }
    const runtimeConfigSave = mock.requests.find((request) => request.path.endsWith('/runtime-config/save'));
    assert.ok(runtimeConfigSave, '发布前应保存父页面 Origin。');
    assert.equal(runtimeConfigSave.body.projectId, PROJECT_ID);
    assert.equal(runtimeConfigSave.body.mqttBrokerUrl, 'ws://broker.internal:8083/mqtt');
    assert.equal(runtimeConfigSave.body.apiBaseUrl, 'https://api.internal/runtime');
    assert.equal(runtimeConfigSave.body.runtimeEnabled, false);
    assert.deepEqual(JSON.parse(runtimeConfigSave.body.configJson), {
      telemetryInterval: 1000,
      integration: {
        futureField: true,
        allowedParentOrigins: PUBLISH_PARENT_ORIGINS,
      },
    });
    const runtimeConfigSaveIndex = mock.requests.indexOf(runtimeConfigSave);
    const prepareIndex = mock.requests.findIndex((request) => (
      request.path.endsWith('/publish-tasks/prepare') && request.body.requestId === SUCCESS_REQUEST_ID
    ));
    assert.ok(runtimeConfigSaveIndex >= 0 && runtimeConfigSaveIndex < prepareIndex, '运行配置必须先于发布任务保存。');

    const successPrepare = mock.requests.find((request) => (
      request.path.endsWith('/publish-tasks/prepare') && request.body.requestId === SUCCESS_REQUEST_ID
    ));
    assert.ok(successPrepare);
    assert.equal(successPrepare.body.overwriteExisting, true);
    assert.equal(successPrepare.body.forceOverwrite, false);
    assert.equal(successPrepare.body.confirmResourceBindings, true);
    assert.equal(successPrepare.body.projectId, PROJECT_ID);
    assert.equal(successPrepare.body.baseVersionId, BASE_VERSION_ID);
    assert.equal(successPrepare.body.resourceRevision, RESOURCE_REVISION);
    assert.deepEqual(successPrepare.body.modelIds, []);
    assert.deepEqual(successPrepare.body.envModelIds, []);
    assert.deepEqual(successPrepare.body.comboModelIds, []);
    assert.ok(successPrepare.body.sourcePackage.fileName.endsWith('.zip'));
    assert.ok(successPrepare.body.distPackage.fileName.endsWith('.zip'));
    assert.equal(mock.requests.some((request) => request.headers.authorization), false, '可信内网发布不应附带鉴权头。');
    for (const packageType of ['SOURCE', 'DIST']) {
      const session = [...mock.sessions.values()].find((item) => item.requestId === SUCCESS_REQUEST_ID && item.packageType === packageType);
      assert.ok(session, `${packageType} 上传会话缺失。`);
      const putRequests = mock.requests.filter((request) => request.path.includes(`/uploads/${session.uploadId}/chunks/`));
      assert.ok(putRequests.length > 0, `${packageType} 未上传任何待续传分片。`);
      assert.equal(putRequests.some((request) => request.path.endsWith('/chunks/0')), false, `${packageType} 已上传分片 0 不应重复发送。`);
      assert.ok(mock.requests.some((request) => request.path.endsWith(`/uploads/${session.uploadId}/complete`)), `${packageType} 未调用 complete。`);
      assert.equal(session.status, 'COMPLETED');
    }
    const successSource = [...mock.sessions.values()].find((item) => item.requestId === SUCCESS_REQUEST_ID && item.packageType === 'SOURCE');
    assert.equal(successSource.attempts.get(1), 2, 'SOURCE 临时失败分片应有限重试一次后成功。');
    const commitRequest = mock.requests.find((request) => request.path.endsWith('/publish-tasks/commit'));
    assert.ok(commitRequest);
    assert.equal(typeof commitRequest.body.taskId, 'string');
    const persistedAfterSuccess = await bindingModule.readDataPlatformBinding(projectRoot);
    assert.equal(persistedAfterSuccess.latestVersionId, NEW_VERSION_ID);
    assert.equal(persistedAfterSuccess.latestVersionNumber, 2);
    assert.equal(persistedAfterSuccess.resourceRevision, NEW_RESOURCE_REVISION);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const missingContext = await publishModule.getDigitalTwinPublishContext();
    const missingResult = await publishModule.publishDigitalTwin(
      createPublishRequest(MISSING_CONFIRM_REQUEST_ID, sceneContent, { targetToken: missingContext.targetToken }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(missingResult.status, 'confirmation-required');
    assert.equal(missingResult.errorCode, 'DIGITAL_TWIN_RESOURCE_BINDING_CONFIRM_REQUIRED');
    assert.deepEqual(missingResult.errorData, {
      missingModelIds: ['101'],
      missingEnvModelIds: [],
      missingComboModelIds: [],
    });
    const missingPrepare = mock.requests.find((request) => request.path.endsWith('/publish-tasks/prepare'));
    assert.equal(missingPrepare.body.confirmResourceBindings, false);
    assert.equal(mock.requests.some((request) => request.path.includes('/chunks/')), false);
    const confirmedMissingResult = await publishModule.publishDigitalTwin(
      createPublishRequest(MISSING_CONFIRM_REQUEST_ID, sceneContent, {
        targetToken: missingContext.targetToken, confirmResourceBindings: true,
      }), new AbortController().signal, () => undefined,
    );
    assert.equal(confirmedMissingResult.status, 'completed', '同一目标票据必须支持资源确认后的重试');

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    const beforeRemoteAdvance = await publishModule.getDigitalTwinPublishContext();
    mock.setRemoteStatus(createRemoteStatus({ latestVersionId: NEW_VERSION_ID, latestVersionNumber: 2 }));
    mock.resetRequests();
    const versionConflictResult = await publishModule.publishDigitalTwin(
      createPublishRequest(VERSION_CONFLICT_REQUEST_ID, indexedSkyboxSceneContent, { targetToken: beforeRemoteAdvance.targetToken }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(versionConflictResult.status, 'conflict');
    assert.equal(versionConflictResult.errorCode, 'DIGITAL_TWIN_VERSION_CONFLICT');
    assert.equal(beforeRemoteAdvance.baseVersionId, BASE_VERSION_ID, '远端新增版本不能刷新掉用户预检时确认的基线');
    assert.ok(versionConflictResult.conflictCopyPath);
    assert.ok(versionConflictResult.conflictCopyPath.startsWith(path.join(workspaceRoot, 'Conflicts', PROJECT_ID)));
    assert.equal((await readFile(versionConflictResult.conflictCopyPath)).subarray(0, 2).toString('ascii'), 'PK');
    const versionConflictEntries = await readZipFileEntries(versionConflictResult.conflictCopyPath);
    assertOfflineSourceSkyboxPackage(versionConflictEntries, '版本冲突副本');
    assert.equal(mock.requests.some((request) => request.path.endsWith('/runtime-config/save')), false);
    assert.equal(mock.requests.some((request) => request.path.endsWith('/publish-tasks/prepare')), false);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus({ latestVersionId: NEW_VERSION_ID, latestVersionNumber: 2 }));
    mock.resetRequests();
    const forceOverwriteResult = await publishModule.publishDigitalTwin(
      createPublishRequest(FORCE_OVERWRITE_REQUEST_ID, sceneContent, { forceOverwrite: true }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(forceOverwriteResult.status, 'completed');
    const forceOverwritePrepare = mock.requests.find((request) => (
      request.path.endsWith('/publish-tasks/prepare') && request.body.requestId === FORCE_OVERWRITE_REQUEST_ID
    ));
    assert.ok(forceOverwritePrepare);
    assert.equal(forceOverwritePrepare.body.forceOverwrite, true);
    assert.equal(forceOverwritePrepare.body.baseVersionId, BASE_VERSION_ID);
    const forceOverwriteTask = [...mock.tasks.values()].find((record) => (
      record.task.requestId === FORCE_OVERWRITE_REQUEST_ID
    ));
    assert.equal(forceOverwriteTask.task.baseVersionId, NEW_VERSION_ID);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const resourceConflictResult = await publishModule.publishDigitalTwin(
      createPublishRequest(RESOURCE_CONFLICT_REQUEST_ID, sceneContent, { forceOverwrite: true }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(resourceConflictResult.status, 'conflict');
    assert.equal(resourceConflictResult.errorCode, 'DIGITAL_TWIN_RESOURCE_REVISION_CONFLICT');
    assert.deepEqual(resourceConflictResult.errorData, {
      expectedRevision: RESOURCE_REVISION,
      actualRevision: NEW_RESOURCE_REVISION,
    });
    assert.ok(resourceConflictResult.conflictCopyPath);
    assert.equal((await readFile(resourceConflictResult.conflictCopyPath)).subarray(0, 2).toString('ascii'), 'PK');
    const resourceConflictPrepare = mock.requests.find((request) => request.path.endsWith('/publish-tasks/prepare'));
    assert.equal(resourceConflictPrepare.body.forceOverwrite, true);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const commitConflictResult = await publishModule.publishDigitalTwin(
      createPublishRequest(COMMIT_CONFLICT_REQUEST_ID, sceneContent, { forceOverwrite: true }),
      new AbortController().signal,
      () => undefined,
    );
    assert.equal(commitConflictResult.status, 'conflict');
    assert.equal(commitConflictResult.errorCode, 'DIGITAL_TWIN_VERSION_CONFLICT');
    assert.deepEqual(commitConflictResult.errorData, { latestVersionId: NEW_VERSION_ID });
    assert.ok(commitConflictResult.conflictCopyPath);
    assert.equal((await readFile(commitConflictResult.conflictCopyPath)).subarray(0, 2).toString('ascii'), 'PK');
    assert.ok(mock.requests.some((request) => request.path.endsWith('/publish-tasks/commit')));
    const commitConflictPrepare = mock.requests.find((request) => request.path.endsWith('/publish-tasks/prepare'));
    assert.equal(commitConflictPrepare.body.forceOverwrite, true);

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    await assert.rejects(
      publishModule.publishDigitalTwin(
        createPublishRequest(UPLOAD_FAILURE_REQUEST_ID, sceneContent),
        new AbortController().signal,
        () => undefined,
      ),
      /永久上传失败/,
    );
    const failedChunkRequests = mock.requests.filter((request) => request.path.includes('/chunks/'));
    assert.equal(failedChunkRequests.length, 4, '永久分片错误应在有限重试后停止。');
    assert.ok(mock.requests.some((request) => request.path.endsWith('/publish-tasks/cancel')));
    await expectFileMissing(path.join(app.getPath('temp'), 'zending-digital-twin-publish', UPLOAD_FAILURE_REQUEST_ID));

    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const cancelController = new AbortController();
    const cancelProgress = [];
    const cancelPromise = publishModule.publishDigitalTwin(
      createPublishRequest(CANCEL_REQUEST_ID, sceneContent),
      cancelController.signal,
      (progress) => cancelProgress.push(progress),
    );
    await mock.waitForCancelChunkStart();
    cancelController.abort();
    const cancelResult = await cancelPromise;
    mock.releaseDelayedCancelChunk();
    assert.equal(cancelResult.status, 'canceled');
    assert.ok(cancelProgress.some((progress) => progress.phase === 'canceled'));
    const cancelRequest = mock.requests.find((request) => request.path.endsWith('/publish-tasks/cancel'));
    assert.ok(cancelRequest);
    assert.equal(typeof cancelRequest.body.id, 'string');
    await expectFileMissing(path.join(app.getPath('temp'), 'zending-digital-twin-publish', CANCEL_REQUEST_ID));

    assert.equal(sha256(await readFile(scenePath)), sha256(Buffer.from(sceneContent)), '发布保存后的入口场景内容应稳定。');
    // 本地场景发布保留旧工作区模型，忽略已丢失且未授权的外部 CAD 原图。
    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    const legacyModelRoot = path.join(workspaceRoot, 'Assets', 'Models', 'Model-1001-Legacy');
    await mkdir(legacyModelRoot, { recursive: true });
    const legacyModelPath = path.join(legacyModelRoot, 'legacy.glb');
    const modelJson = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0,
      scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }] }));
    const jsonSize = Math.ceil(modelJson.length / 4) * 4;
    const modelBytes = Buffer.alloc(28 + jsonSize + 36);
    modelBytes.write('glTF'); modelBytes.writeUInt32LE(2, 4); modelBytes.writeUInt32LE(modelBytes.length, 8);
    modelBytes.writeUInt32LE(jsonSize, 12); modelBytes.writeUInt32LE(0x4e4f534a, 16);
    modelBytes.fill(32, 20, 20 + jsonSize); modelJson.copy(modelBytes, 20);
    modelBytes.writeUInt32LE(36, 20 + jsonSize); modelBytes.writeUInt32LE(0x004e4942, 24 + jsonSize);
    Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer).copy(modelBytes, 28 + jsonSize);
    await writeFile(legacyModelPath, modelBytes);
    await writeFile(path.join(legacyModelRoot, 'meta.json'), '{"displayName":"Legacy","lengthUnit":"meter"}');
    authorizeAssetFile(legacyModelPath);
    const externalCadPath = path.join(testRoot, 'ExternalCad', 'publish-reference.dxf');
    // 不创建也不授权原图，用真实缺失路径验证发布不读取 CAD。
    const localPublishScene = JSON.parse(createSceneContent(externalCadPath));
    // 此用例验证旧模型资源身份和缺失 CAD 策略，使用无需烘焙的实时照明。
    localPublishScene.scene.sceneSettings.lighting = { version: 2, bake: { enabled: false } };
    localPublishScene.scene.entityIds.push('legacy-device');
    localPublishScene.scene.entities['legacy-device'] = { id: 'legacy-device', name: '本地同步模型', visible: true,
      components: { transform: { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        modelAsset: { sourcePath: legacyModelPath, sourceUrl: `editor-asset://local/${encodeURIComponent(legacyModelPath)}`,
          lengthUnit: 'meter', unitScaleToMeters: 1, assetCode: 'LOCAL-SYNC-1' } } };
    const localRequestId = 'legacy-local-scene-publish';
    const beforeMissingResourceScene = await readFile(scenePath);
    mock.missingResourceIds.add('1001');
    await assert.rejects(publishModule.publishDigitalTwin(createPublishRequest('missing-target-resource-preflight', JSON.stringify(localPublishScene)),
      new AbortController().signal, () => undefined), /资源.*不存在|身份|缺失|NOT_FOUND/);
    assert.equal(mock.requests.some(request => request.path.endsWith('/runtime-config/save')), false,
      '目标资源不存在时必须在运行配置保存之前阻断');
    assert.equal(mock.requests.some(request => request.path.endsWith('/publish-tasks/prepare') || request.path.includes('/uploads/')), false,
      '目标资源不存在时不得准备或上传发布包');
    assert.deepEqual(await readFile(scenePath), beforeMissingResourceScene, '身份预检失败不保存入口场景');
    await expectFileMissing(path.join(app.getPath('temp'), 'zending-digital-twin-publish', 'missing-target-resource-preflight'));
    mock.missingResourceIds.clear();
    mock.resetRequests();
    mock.resourceDetailIdOverride = '1002';
    await assert.rejects(publishModule.publishDigitalTwin(createPublishRequest('mismatched-resource-identity', JSON.stringify(localPublishScene)),
      new AbortController().signal, () => undefined), /1001/);
    assert.equal(mock.requests.some(request => request.path.endsWith('/runtime-config/save') || request.path.endsWith('/publish-tasks/prepare')), false,
      '详情返回其他资源ID时不得保存运行配置或准备发布包');
    assert.deepEqual(await readFile(scenePath), beforeMissingResourceScene);
    mock.resourceDetailIdOverride = null;
    mock.resetRequests();
    const localPublished = await publishModule.publishDigitalTwin(createPublishRequest(localRequestId, JSON.stringify(localPublishScene)),
      new AbortController().signal, () => undefined);
    assert.equal(localPublished.status, 'completed');
    const localSource = await readZipEntries(mock.getUploadedPackage(localRequestId, 'SOURCE'));
    assert.deepEqual(localSource.get('Assets/Models/Model-1001-Legacy/legacy.glb'), modelBytes);
    assert.equal([...localSource.keys()].some(file => /\.dxf$/i.test(file)), false);
    const localDist = await readZipEntries(mock.getUploadedPackage(localRequestId, 'DIST'));
    assert.ok([...localDist.values()].some(bytes => bytes.equals(modelBytes)), 'DIST 同样保留旧工作区的模型字节');
    assert.equal([...localDist.keys()].some(file => /\.dxf$/i.test(file)), false, 'DIST 同样忽略缺失 CAD');
    assert.equal(JSON.parse(await readFile(scenePath, 'utf8')).scene.entities['cad-reference'].components.cadReference.sourcePath, externalCadPath);

    // 返回首页再打开本地场景：workspace 没有绑定，目标 Projects 目录仍保留旧基线。
    await resetBinding();
    await bindingModule.writeDataPlatformBinding(selectedProjectRoot, bindingModule.createDataPlatformBinding({
      ...selectedProjectBinding, latestVersionId: BASE_VERSION_ID, latestVersionNumber: 1,
      resourceRevision: RESOURCE_REVISION,
    }));
    mock.setRemoteStatus(createRemoteStatus({ latestVersionId: NEW_VERSION_ID, latestVersionNumber: 2, resourceRevision: NEW_RESOURCE_REVISION }));
    mock.resetRequests();
    bindingModule.clearCurrentDataPlatformBinding();
    await projectAssetModule.activateProjectRoot(workspaceRoot);
    const restoredPreview = await publishModule.getDigitalTwinPublishContext(PROJECT_ID);
    assert.equal(restoredPreview.projectRoot, selectedProjectRoot);
    assert.equal(restoredPreview.baseVersionId, BASE_VERSION_ID);
    assert.equal(restoredPreview.resourceRevision, RESOURCE_REVISION);
    assert.equal(restoredPreview.versionConflict, true, '预检应显示磁盘旧基线与远端最新版本的冲突');
    assert.equal(bindingModule.getCurrentDataPlatformBinding(), null, '预检只读，不提前建立当前绑定');
    const reopenedConflict = await publishModule.publishDigitalTwin(createPublishRequest('persisted-binding-retry-conflict', sceneContent,
      { projectId: PROJECT_ID }), new AbortController().signal, () => undefined);
    assert.equal(reopenedConflict.status, 'conflict');
    assert.equal(reopenedConflict.errorCode, 'DIGITAL_TWIN_VERSION_CONFLICT');
    const preservedBinding = await bindingModule.readDataPlatformBinding(selectedProjectRoot);
    assert.equal(preservedBinding.latestVersionId, BASE_VERSION_ID);
    assert.equal(preservedBinding.resourceRevision, RESOURCE_REVISION);
    assert.equal(mock.requests.some(request => request.path.endsWith('/publish-tasks/prepare')), false,
      '恢复绑定不能绕过版本冲突直接上传');
    mock.setRemoteStatus(createRemoteStatus());
    mock.resetRequests();
    bindingModule.clearCurrentDataPlatformBinding();
    await projectAssetModule.activateProjectRoot(workspaceRoot);
    const reopenedSuccess = await publishModule.publishDigitalTwin(createPublishRequest('persisted-binding-retry-success', sceneContent,
      { projectId: PROJECT_ID }), new AbortController().signal, () => undefined);
    assert.equal(reopenedSuccess.status, 'completed', '磁盘已绑定的同项目可以重新打开并完整发布');

    // 通过真实 Electron net.fetch、主进程准备服务、双包生成和分片上传覆盖新快照路径。
    await resetBinding();
    mock.setRemoteStatus(createRemoteStatus());
    mock.projectDetailOverrides = {};
    const preparedOldRoot = path.join(projectRoot, 'Assets', 'Models', 'SnapshotPumpOld');
    const preparedNewRoot = path.join(projectRoot, 'Assets', 'Models', 'SnapshotPumpNew');
    for (const root of [preparedOldRoot, preparedNewRoot]) {
      await mkdir(root, { recursive: true });
      await writeFile(path.join(root, 'pump.glb'), modelBytes);
      await writeFile(path.join(root, 'meta.json'), '{"displayName":"Pump","lengthUnit":"meter"}');
      authorizeAssetFile(path.join(root, 'pump.glb'));
    }
    const createPreparedFixture = (name, code) => ({ version: 5, scene: {
      id: code, name, entityIds: ['pump'], selectedEntityId: null,
      entities: { pump: { id: 'pump', name: '保留实例', parentId: null, childrenIds: [], components: {
        transform: { position: { x: 5, y: 0, z: 6 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        modelAsset: { sourcePath: path.join(preparedOldRoot, 'pump.glb'),
          sourceUrl: `editor-asset://local/${encodeURIComponent(path.join(preparedOldRoot, 'pump.glb'))}`,
          lengthUnit: 'meter', unitScaleToMeters: 1, assetCode: code,
          parameterConfig: { schema: 'babylon-editor.model-parameters', version: 1,
            parameters: [{ key: 'length', label: '长度', type: 'number', defaultValue: 1 }], bindings: [] },
          parameterValues: { length: 9 } },
        telemetryBinding: { field: 'speed' },
      } } }, sceneSettings: { environment: null, skybox: null, lighting: { version: 2, bake: { enabled: false } } },
    } });
    const preparedEntryContent = JSON.stringify(createPreparedFixture('准备入口', 'ENTRY-9'));
    const secondaryPath = path.join(projectRoot, 'Scenes', 'prepared-secondary.scene.json');
    const secondaryOriginal = JSON.stringify(createPreparedFixture('准备第二场景', 'SECOND-9'));
    await writeFile(scenePath, preparedEntryContent);
    await writeFile(secondaryPath, secondaryOriginal);
    const updatePreparedScenes = snapshot => snapshot.scenes.map(item => {
      const document = JSON.parse(item.sceneContent);
      document.scene.entities.pump.components.modelAsset.sourcePath = path.join(preparedNewRoot, 'pump.glb');
      document.scene.entities.pump.components.modelAsset.sourceUrl = `editor-asset://local/${encodeURIComponent(path.join(preparedNewRoot, 'pump.glb'))}`;
      document.scene.preparedProof = snapshot.preparationId;
      return { sceneId: item.sceneId, sceneContent: JSON.stringify(document) };
    });
    const prepareNewAttempt = async (requestId, targetToken) => {
      const snapshot = await publishModule.prepareDigitalTwinPublishSceneSnapshots({ requestId, targetToken,
        projectId: PROJECT_ID, sceneContent: preparedEntryContent }, new AbortController().signal);
      assert.equal(snapshot.scenes.length, 2, '必须准备入口和额外场景');
      const preparedScenes = updatePreparedScenes(snapshot);
      const entryContent = preparedScenes.find(item => item.sceneId === snapshot.scenes.find(item => item.isEntry).sceneId).sceneContent;
      return { snapshot, request: createPublishRequest(requestId, entryContent,
        { targetToken, preparationId: snapshot.preparationId, preparedScenes }) };
    };
    mock.resetRequests();
    const preparationContext = await publishModule.getDigitalTwinPublishContext();
    const conflictedAttempt = await prepareNewAttempt('prepared-snapshot-attempt-1', preparationContext.targetToken);
    assert.ok(mock.requests.some(item => item.path.endsWith('/resource-snapshots/capture')), '旧后端也先探测snapshot能力');
    mock.projectDetailOverrides.currentResourceRevision = NEW_RESOURCE_REVISION;
    const preparedConflict = await publishModule.publishDigitalTwin(conflictedAttempt.request, new AbortController().signal, () => {});
    assert.equal(preparedConflict.errorCode, 'DIGITAL_TWIN_RESOURCE_REVISION_CONFLICT');
    assert.equal(mock.requests.some(item => item.path.endsWith('/publish-tasks/prepare')), false, 'R0/R1冲突必须在上传前返回');
    assert.equal(await readFile(secondaryPath, 'utf8'), secondaryOriginal);

    const successfulAttempt = await prepareNewAttempt('prepared-snapshot-attempt-2', preparationContext.targetToken);
    assert.notEqual(successfulAttempt.request.requestId, conflictedAttempt.request.requestId);
    assert.notEqual(successfulAttempt.snapshot.preparationId, conflictedAttempt.snapshot.preparationId);
    const preparedSuccess = await publishModule.publishDigitalTwin(successfulAttempt.request, new AbortController().signal, () => {});
    assert.equal(preparedSuccess.status, 'completed');
    const preparedPayload = mock.requests.find(item => item.path.endsWith('/publish-tasks/prepare')).body;
    assert.equal(preparedPayload.resourceRevision, NEW_RESOURCE_REVISION, '验证R1后推进资源基线');
    assert.equal(preparedPayload.baseVersionId, BASE_VERSION_ID, '不改变工程基线');
    assert.equal(preparedPayload.resourceSnapshotToken, undefined, '旧服务器走revision保护而非伪造token');
    assert.equal(await readFile(secondaryPath, 'utf8'), secondaryOriginal, '额外场景不写回磁盘');
    const preparedSourceZip = await readZipEntries(mock.getUploadedPackage(successfulAttempt.request.requestId, 'SOURCE'));
    const preparedDistZip = await readZipEntries(mock.getUploadedPackage(successfulAttempt.request.requestId, 'DIST'));
    const preparedSourceEntry = JSON.parse(preparedSourceZip.get('Scenes/main.scene.json').toString('utf8'));
    const preparedSourceSecond = JSON.parse(preparedSourceZip.get('Scenes/prepared-secondary.scene.json').toString('utf8'));
    const preparedDistEntry = JSON.parse(preparedDistZip.get('project/scene.json').toString('utf8'));
    assert.equal(preparedSourceSecond.scene.preparedProof, successfulAttempt.snapshot.preparationId);
    assert.equal(preparedSourceEntry.scene.preparedProof, preparedDistEntry.scene.preparedProof, 'SOURCE/DIST使用相同准备快照');
    for (const document of [preparedSourceEntry, preparedSourceSecond, preparedDistEntry]) {
      assert.equal(document.scene.entities.pump.components.modelAsset.parameterValues.length, 9);
      assert.equal(document.scene.entities.pump.components.telemetryBinding.field, 'speed');
    }
    assert.ok([...preparedSourceZip.keys()].some(file => file.includes('SnapshotPumpNew')));
    assert.equal([...preparedSourceZip.keys()].some(file => file.includes('SnapshotPumpOld')), false);

    await resetBinding(); mock.setRemoteStatus(createRemoteStatus()); mock.projectDetailOverrides = {};
    mock.resourceSnapshotsSupported = true; mock.resetRequests();
    const tokenContext = await publishModule.getDigitalTwinPublishContext();
    const tokenAttempt = await prepareNewAttempt('prepared-snapshot-token', tokenContext.targetToken);
    const tokenResult = await publishModule.publishDigitalTwin(tokenAttempt.request, new AbortController().signal, () => {});
    assert.equal(tokenResult.status, 'completed');
    const validateSnapshotCall = mock.requests.find(item => item.path.endsWith('/resource-snapshots/validate'));
    const tokenPrepareCall = mock.requests.find(item => item.path.endsWith('/publish-tasks/prepare'));
    assert.match(validateSnapshotCall.body.resourceSnapshotToken, SHA256_PATTERN);
    assert.equal(tokenPrepareCall.body.resourceSnapshotToken, validateSnapshotCall.body.resourceSnapshotToken);
    assert.equal(await readFile(secondaryPath, 'utf8'), secondaryOriginal);

    // 服务端元数据和URL均保持不变：新token不能替旧下载字节提供证明。
    await resetBinding(); mock.setRemoteStatus(createRemoteStatus()); mock.projectDetailOverrides = {};
    const syncModule = await import('../../dist-electron/ipc/dataPlatformModelIncrementalSync.js');
    mock.rawRemoteModelData = modelBytes;
    const managedResources = [{ kind: 'model', resourceId: '1001' }];
    const [oldManaged] = await syncModule.syncSceneDataPlatformModelAssets({ baseUrl: mock.baseUrl, sharedResourcesRoot, resources: managedResources });
    authorizeAssetFile(oldManaged.path);
    const managedScene = createPreparedFixture('中台摘要证明', 'MANAGED-1');
    Object.assign(managedScene.scene.entities.pump.components.modelAsset, { sourcePath: oldManaged.path,
      sourceUrl: oldManaged.sourceUrl, assetRevision: oldManaged.assetRevision });
    delete managedScene.scene.entities.pump.components.modelAsset.parameterConfig;
    delete managedScene.scene.entities.pump.components.modelAsset.parameterValues;
    const managedContent = JSON.stringify(managedScene);
    await writeFile(scenePath, managedContent);
    const newRemoteBytes = Buffer.from(modelBytes);
    newRemoteBytes.writeFloatLE(2, newRemoteBytes.length - 24);
    mock.snapshotResourceFixtures = [{ kind: 'model', resourceId: '1001', revision: 'trusted-new-byte-revision',
      files: [{ role: 'model', fileName: 'model.glb', fileUrl: '/fixture-resource.glb', fileId: '9001', sha256: sha256(newRemoteBytes), size: String(newRemoteBytes.length) }] }];
    mock.resetRequests();
    const managedContext = await publishModule.getDigitalTwinPublishContext();
    await assert.rejects(publishModule.prepareDigitalTwinPublishSceneSnapshots({ requestId: 'snapshot-stale-http-bytes',
      targetToken: managedContext.targetToken, sceneContent: managedContent }, new AbortController().signal), /快照.*摘要/);
    assert.equal(mock.requests.some(item => item.path.endsWith('/publish-tasks/prepare')), false);
    assert.deepEqual(await readFile(oldManaged.path), modelBytes, '摘要失败保留旧固定版本');
    mock.rawRemoteModelData = newRemoteBytes;
    const managedSnapshot = await publishModule.prepareDigitalTwinPublishSceneSnapshots({ requestId: 'snapshot-fresh-http-bytes',
      targetToken: managedContext.targetToken, sceneContent: managedContent }, new AbortController().signal);
    const [newManaged] = await syncModule.syncSceneDataPlatformModelAssets({ baseUrl: mock.baseUrl, sharedResourcesRoot, resources: managedResources });
    authorizeAssetFile(newManaged.path);
    assert.notEqual(newManaged.assetRevision, oldManaged.assetRevision);
    const managedPrepared = managedSnapshot.scenes.map(item => {
      const document = JSON.parse(item.sceneContent);
      if (item.isEntry) Object.assign(document.scene.entities.pump.components.modelAsset,
        { sourcePath: newManaged.path, sourceUrl: newManaged.sourceUrl, assetRevision: newManaged.assetRevision });
      return { sceneId: item.sceneId, sceneContent: JSON.stringify(document) };
    });
    const managedRequestId = 'snapshot-proven-managed-publish';
    const managedResult = await publishModule.publishDigitalTwin(createPublishRequest(managedRequestId,
      managedPrepared.find(item => item.sceneId === managedSnapshot.scenes.find(item => item.isEntry).sceneId).sceneContent,
      { targetToken: managedContext.targetToken, preparationId: managedSnapshot.preparationId, preparedScenes: managedPrepared }), new AbortController().signal, () => {});
    assert.equal(managedResult.status, 'completed');
    const managedZip = await readZipEntries(mock.getUploadedPackage(managedRequestId, 'SOURCE'));
    const managedGlb = [...managedZip.entries()].find(([name]) => name.includes('Model-1001') && name.endsWith('.glb'));
    assert.ok(managedGlb);
    assert.equal(sha256(managedGlb[1]), sha256(newRemoteBytes), '实际发布字节必须等于服务端快照摘要');
    assert.equal(await readFile(secondaryPath, 'utf8'), secondaryOriginal);
    await resetBinding(); mock.setRemoteStatus(createRemoteStatus());
    const casContext = await publishModule.getDigitalTwinPublishContext();
    const casContent = await readFile(scenePath, 'utf8');
    const casSnapshot = await publishModule.prepareDigitalTwinPublishSceneSnapshots({ requestId: 'snapshot-late-save-prepare',
      targetToken: casContext.targetToken, sceneContent: casContent }, new AbortController().signal);
    const casScenes = casSnapshot.scenes.map(item => ({ sceneId: item.sceneId, sceneContent: item.sceneContent }));
    const concurrentSave = JSON.parse(casContent); concurrentSave.scene.name = '下载完成后用户新保存的内容';
    const concurrentContent = JSON.stringify(concurrentSave);
    mock.resetRequests();
    await assert.rejects(publishModule.publishDigitalTwin(createPublishRequest('snapshot-late-save-protected', casContent,
      { targetToken: casContext.targetToken, preparationId: casSnapshot.preparationId, preparedScenes: casScenes }), new AbortController().signal,
      progress => { if (progress.phase === 'saving' && progress.percent === 2) writeFileSync(scenePath, concurrentContent); }), /发生变化/);
    assert.equal(await readFile(scenePath, 'utf8'), concurrentContent, '长时间资源校验后的并发保存不能被发布旧快照覆盖');
    assert.equal(mock.requests.some(item => item.path.endsWith('/publish-tasks/prepare')), false);

    // 使用实际内置 HDR 和 renderer 编排，覆盖空模型集合、凭据失效和完整双包上传。
    {
      // 同一真实源码入口由 Node runner 完整编译；Electron 主进程不再持有 Vite/Rolldown 的原生线程。
      const { publishWithResourceRetry, createEmptySceneDocument, createSkyboxEntity, serializeScene, repairPublishSceneSkyboxes }
        = await import(pathToFileURL(path.join(testRoot, 'renderer', 'publish-renderer.mjs')).href);
      const { recoverPublishSceneResources } = await import('../../dist-electron/ipc/digitalTwinPublishResourceRecovery.js');
      const { listBuiltinSkyboxAssets, getBuiltinSkyboxEnvironment } = await import('../../dist-electron/ipc/builtinSkyboxAssets.js');
      const [builtin] = await listBuiltinSkyboxAssets();
      const builtinEnvironment = await getBuiltinSkyboxEnvironment(256);
      const builtinScene = createEmptySceneDocument('内置天空盒快照发布');
      builtinScene.sceneSettings.lighting.shadows.enabled = false;
      const skybox = createSkyboxEntity({ packagePath: builtin.packagePath, sourcePath: builtin.path,
        sourceUrl: builtin.sourceUrl, format: builtin.format, assetRevision: builtin.assetRevision,
        rotationDegrees: 37, intensity: 0.8, resolution: 256 });
      builtinScene.entityIds.push(skybox.id);
      builtinScene.entities[skybox.id] = skybox;
      Object.assign(skybox.components.skybox, { assetRevision: 'a'.repeat(64), dataPlatformResourceId: PRIMARY_SKYBOX_ID });
      const builtinContent = serializeScene(builtinScene);
      mock.snapshotResourceFixtures = [];
      mock.rawRemoteModelData = null;
      for (const failureAt of ['validate', 'prepare', null]) {
        await resetBinding(); mock.setRemoteStatus(createRemoteStatus()); mock.resetRequests();
        await writeFile(scenePath, builtinContent);
        await writeFile(secondaryPath, builtinContent);
        mock.invalidateNextSnapshotAt = failureAt;
        const builtinContext = await publishModule.getDigitalTwinPublishContext();
        let attempt = 0;
        let preparation;
        let preparedScenes;
        const outcome = await publishWithResourceRetry({
          createRequestId: () => `builtin-snapshot-${failureAt ?? 'valid'}-${++attempt}`,
          assertCurrent: () => {},
          prepare: async requestId => {
            preparation = await publishModule.prepareDigitalTwinPublishSceneSnapshots({ requestId,
              targetToken: builtinContext.targetToken, projectId: PROJECT_ID, sceneContent: builtinContent }, new AbortController().signal);
            preparedScenes = [];
            for (const item of preparation.scenes) {
              const recovery = await recoverPublishSceneResources(item.sceneContent, { baseUrl: mock.baseUrl,
                projectRoot, sharedResourcesRoot, legacyWorkspaceRoot: workspaceRoot }, new AbortController().signal, () => {});
              const repaired = repairPublishSceneSkyboxes(JSON.parse(item.sceneContent).scene, recovery);
              assert.equal(repaired.restoredCount, 1, '旧天空盒身份及摘要应直接替换为当前本地发布副本');
              // 真实渲染进程在恢复后会准备 ENV；内置天空盒直接复用随编辑器分发的 256 面 ENV。
              repaired.scene.entities[skybox.id].components.skybox.environment = builtinEnvironment;
              preparedScenes.push({ sceneId: item.sceneId, sceneContent: serializeScene(repaired.scene) });
            }
            return preparedScenes.find(item => item.sceneId === preparation.scenes.find(scene => scene.isEntry).sceneId).sceneContent;
          },
          publish: (requestId, content) => publishModule.publishDigitalTwin(createPublishRequest(requestId, content,
            { targetToken: builtinContext.targetToken, preparationId: preparation.preparationId, preparedScenes }), new AbortController().signal, () => {}),
        });
        assert.equal(outcome.result.status, 'completed');
        assert.equal(attempt, failureAt ? 2 : 1, '失效凭据必须以新requestId重新准备，正常凭据只发布一次');
        const captures = mock.requests.filter(item => item.path.endsWith('/resource-snapshots/capture'));
        assert.equal(captures.length, attempt);
        assert.equal(new Set(captures.map(item => JSON.stringify(item.body))).size, 1, '重试仍限定原项目和空资源集合');
        assert.deepEqual([captures[0].body.modelIds, captures[0].body.envModelIds, captures[0].body.comboModelIds], [[], [], []]);
        const successfulRequestId = `builtin-snapshot-${failureAt ?? 'valid'}-${attempt}`;
        const uploadedRequestIds = [...new Set(mock.requests.filter(item => item.path.includes('/chunks/'))
          .map(item => mock.getSession(/\/uploads\/(\d+)\//.exec(item.path)[1]).requestId))];
        assert.ok([...mock.tasks.values()].filter(item => item.task.requestId.startsWith(`builtin-snapshot-${failureAt ?? 'valid'}-`))
          .every(item => item.task.requestId === successfulRequestId), '失效凭据不能创建发布任务');
        assert.deepEqual(uploadedRequestIds, [successfulRequestId], '仅新凭据允许上传');
        for (const type of ['SOURCE', 'DIST']) {
          const entries = await readZipEntries(mock.getUploadedPackage(successfulRequestId, type));
          const hdrs = [...entries].filter(([name]) => /\.hdr$/i.test(name));
          const envs = [...entries].filter(([name]) => /\.env$/i.test(name) && /skyboxes\//i.test(name));
          // SOURCE 保留原图以便继续编辑；DIST 只携带运行时 ENV。
          assert.equal(hdrs.length, type === 'SOURCE' ? 1 : 0, `${type}天空盒原图数量`);
          if (type === 'SOURCE') assert.equal(sha256(hdrs[0][1]), builtin.assetRevision);
          assert.equal(envs.length, 1, `${type}只包含一份实际引用的内置天空 ENV`);
          assert.equal(sha256(envs[0][1]), builtinEnvironment.sha256);
          const packed = JSON.parse(entries.get(type === 'SOURCE' ? 'Scenes/main.scene.json' : 'project/scene.json').toString('utf8'));
          const packedSkybox = packed.scene.entities[skybox.id];
          assert.equal(packedSkybox.components.skybox.intensity, 0.8);
          assert.equal(packedSkybox.components.skybox.resolution, 256);
          assert.equal(Object.hasOwn(packedSkybox.components.skybox, 'dataPlatformResourceId'), false);
          assert.equal(packedSkybox.components.skybox.assetRevision, builtin.assetRevision);
          assert.deepEqual(packedSkybox.components.transform.rotation, skybox.components.transform.rotation);
        }
        assert.equal(await readFile(secondaryPath, 'utf8'), builtinContent, '重试不写回其他场景');
        assert.equal(mock.requests.some(item => item.path.endsWith('/skyboxes/query')), false, '本地文件有效时不因旧中台资源匹配阻断');
      }
    }

    // 同时跨过旧的字节和节点阈值，覆盖当前入口及非入口场景的完整发布链路。
    {
      await resetBinding(); mock.setRemoteStatus(createRemoteStatus()); mock.resetRequests();
      const { recoverPublishSceneResources } = await import('../../dist-electron/ipc/digitalTwinPublishResourceRecovery.js');
      const { prepareLocalSceneResources } = await import('../../dist-electron/ipc/dataPlatformProjectService.js');
      const largeScene = JSON.parse(sceneContent).scene;
      largeScene.name = '大场景发布回归';
      delete largeScene.entities['cad-reference'].components.cadReference;
      largeScene.largeSceneFixture = {
        values: Array.from({ length: 1_000_001 }, () => 0),
        payload: '场'.repeat(22 * 1024 * 1024),
        tail: 'large-scene-scan-complete',
      };
      const largeContent = JSON.stringify({ version: 5, scene: largeScene });
      const inputBytes = Buffer.byteLength(largeContent);
      assert.ok(inputBytes > 64 * 1024 * 1024);
      const payloadHash = sha256(largeScene.largeSceneFixture.payload);
      const originalHash = sha256(largeContent);
      await writeFile(scenePath, largeContent);
      await writeFile(secondaryPath, largeContent);
      const resources = await prepareLocalSceneResources(mock.baseUrl, workspaceRoot, {
        requestId: 'large-scene-sync', mode: 'scene-latest', sceneContent: largeContent,
      });
      assert.deepEqual(resources.issues ?? [], []);
      const recovery = await recoverPublishSceneResources(largeContent, {
        baseUrl: mock.baseUrl, projectRoot, sharedResourcesRoot, legacyWorkspaceRoot: workspaceRoot,
      }, new AbortController().signal, () => {});
      assert.deepEqual(recovery.replacements, []);
      const context = await publishModule.getDigitalTwinPublishContext();
      const preparation = await publishModule.prepareDigitalTwinPublishSceneSnapshots({
        requestId: 'large-scene-prepare', targetToken: context.targetToken,
        projectId: PROJECT_ID, sceneContent: largeContent,
      }, new AbortController().signal);
      assert.equal(preparation.scenes.length, 2);
      const result = await publishModule.publishDigitalTwin(createPublishRequest('large-scene-publish', largeContent, {
        targetToken: context.targetToken, preparationId: preparation.preparationId,
        preparedScenes: preparation.scenes.map(({ sceneId, sceneContent }) => ({ sceneId, sceneContent })),
      }), new AbortController().signal, () => {});
      assert.equal(result.status, 'completed');
      for (const type of ['SOURCE', 'DIST']) {
        const entries = await readZipEntries(mock.getUploadedPackage('large-scene-publish', type));
        const scenes = [...entries].filter(([name]) => type === 'SOURCE'
          ? name.endsWith('.scene.json') : name === 'project/scene.json');
        assert.equal(scenes.length, type === 'SOURCE' ? 2 : 1);
        for (const [name, bytes] of scenes) {
          assert.ok(bytes.length > 64 * 1024 * 1024, `${type} ${name} 仍大于旧上限`);
          const fixture = JSON.parse(bytes.toString('utf8')).scene.largeSceneFixture;
          assert.equal(fixture.values.length, 1_000_001);
          assert.ok(fixture.values.every(value => value === 0));
          assert.equal(sha256(fixture.payload), payloadHash, `${type} ${name} 场景内容不能截断`);
          assert.equal(fixture.tail, 'large-scene-scan-complete');
        }
      }
      assert.equal(sha256(await readFile(secondaryPath)), originalHash, '发布不能写回非入口大场景');
      largeScene.largeSceneFixture.tail = 'C:/private/secret.scene.json';
      await assert.rejects(deploymentSceneModule.prepareDeploymentExport(
        JSON.stringify({ version: 5, scene: largeScene }), '大场景路径校验', [], new AbortController().signal, () => {},
      ), /仍包含本机路径.*largeSceneFixture.tail/, '超过旧节点阈值后仍必须完整审计本机路径');
      console.log(JSON.stringify({ largeScenePublish: 'PASS', inputBytes, sceneValueCount: 1_000_001 }));
    }
    // 数据中台环境缓存目录包含同级缩略图时，SOURCE 与 DIST 必须保持同一收集边界，不得因缩略图触发快照一致性失败。
    {
      await resetBinding(); mock.setRemoteStatus(createRemoteStatus()); mock.resetRequests();
      await writeFile(secondaryPath, sceneContent);
      const envSourceKey = sha256(mock.baseUrl);
      const envResourceId = '2054201280000000501';
      const envFileRevision = '1';
      const envRuntimeRevision = '2054201280000000502';
      const envPackageRoot = path.join(
        sharedResourcesRoot, '.babylon-editor', 'data-platform-cache', 'environments',
        envSourceKey, envResourceId, envFileRevision,
      );
      const envModelPath = path.join(envPackageRoot, 'model.glb');
      const { deploymentGlbFixture } = await import('../helpers/deploymentGlbFixture.mjs');
      const envModelBytes = deploymentGlbFixture('env-thumbnail-regression');
      const envThumbnailBytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x00]);
      const envThumbnailSha256 = sha256(envThumbnailBytes);
      const envThumbnailName = `thumbnail-${envThumbnailSha256}.png`;
      const envThumbnailPath = path.join(envPackageRoot, envThumbnailName);
      const envIndexPath = path.join(sharedResourcesRoot, '.babylon-editor', 'data-platform-environment-index.json');
      await mkdir(envPackageRoot, { recursive: true });
      await writeFile(envModelPath, envModelBytes);
      await writeFile(envThumbnailPath, envThumbnailBytes);
      await writeFile(envIndexPath, `${JSON.stringify({
        version: 1,
        protocolVersion: '1',
        sourceKey: envSourceKey,
        manifestRevision: envRuntimeRevision,
        entries: [{
          sourceKey: envSourceKey,
          resourceId: envResourceId,
          displayName: '中台园区环境',
          relativePath: `.babylon-editor/data-platform-cache/environments/${envSourceKey}/${envResourceId}/${envFileRevision}/model.glb`,
          fileName: 'model.glb',
          fileSizeBytes: envModelBytes.length,
          fileSha256: sha256(envModelBytes),
          fileRevision: envFileRevision,
          runtimeRevision: envRuntimeRevision,
          lengthUnit: 'meter',
          status: 'active',
          syncedAt: '2026-11-20T00:00:00.000Z',
          lastUsedAt: '2026-11-20T00:00:00.000Z',
          warning: null,
          thumbnail: {
            updatedAt: '2026-11-20T00:00:00.000Z',
            file: {
              sha256: envThumbnailSha256,
              extension: '.png',
              sizeBytes: envThumbnailBytes.length,
            },
          },
        }],
      }, null, 2)}\n`, 'utf8');
      try {
        const envModelUrl = `editor-asset://local/${encodeURIComponent(envModelPath)}?assetRevision=${envRuntimeRevision}`;
        const envThumbnailUrl = `editor-asset://local/${encodeURIComponent(envThumbnailPath)}`;
        const envScene = JSON.parse(sceneContent).scene;
        envScene.name = '中台环境缩略图发布回归';
        envScene.sceneSettings.environment = {
          name: '中台园区环境',
          packagePath: envPackageRoot,
          activeVariantUrl: envModelUrl,
          thumbnailUrl: envThumbnailUrl,
          variants: [{ name: '默认变体', sourcePath: envModelPath, sourceUrl: envModelUrl }],
          source: 'data-platform',
          resourceType: 'ENV_MODEL',
          dataPlatformResourceId: envResourceId,
          dataPlatformSourceKey: envSourceKey,
          dataPlatformRevision: envRuntimeRevision,
        };
        const envSceneContent = JSON.stringify({ version: 5, scene: envScene });
        await writeFile(scenePath, envSceneContent);
        const envPublishRequestId = 'data-platform-environment-thumbnail-publish';
        const envPublishResult = await publishModule.publishDigitalTwin(
          createPublishRequest(envPublishRequestId, envSceneContent),
          new AbortController().signal,
          () => undefined,
        );
        assert.equal(envPublishResult.status, 'completed');

        const envSourceEntries = await readZipEntries(mock.getUploadedPackage(envPublishRequestId, 'SOURCE'));
        assert.deepEqual(
          envSourceEntries.get(`Assets/Environments/Env-${envResourceId}/model.glb`),
          envModelBytes,
          'SOURCE 发布包必须包含数据中台环境 model.glb。',
        );
        assert.equal(
          [...envSourceEntries.keys()].some((entryPath) => entryPath.includes(envThumbnailName)),
          false,
          'SOURCE 发布包不得包含受管环境同级缩略图。',
        );

        const envDistEntries = await readZipEntries(mock.getUploadedPackage(envPublishRequestId, 'DIST'));
        const distEnvEntries = [...envDistEntries.keys()].filter((entryPath) => entryPath.startsWith('project/assets/environments/'));
        assert.equal(distEnvEntries.some((entryPath) => entryPath.endsWith('/model.glb')), true, 'DIST 发布包必须包含环境 model.glb。');
        assert.equal(distEnvEntries.some((entryPath) => entryPath.includes(envThumbnailName)), false, 'DIST 发布包不得包含环境同级缩略图。');
        const distEnvScene = JSON.parse(envDistEntries.get('project/scene.json').toString('utf8'));
        assert.equal(distEnvScene.scene.sceneSettings.environment.thumbnailUrl, undefined, 'DIST 场景不得保留环境 thumbnailUrl。');

        // 未命中环境 Sidecar 索引的回退分支同样不得整目录扫入受管缓存中的缩略图。
        await rm(envIndexPath, { force: true });
        authorizeAssetRoot(envPackageRoot);
        const fallbackPrepared = await deploymentSceneModule.prepareDeploymentExport(
          envSceneContent,
          '中台环境回退分支预检',
          [],
          new AbortController().signal,
          () => undefined,
        );
        assert.equal(
          fallbackPrepared.assetFiles.some((file) => file.destinationRelativePath.includes(envThumbnailName)),
          false,
          '未命中环境索引的回退分支同样不得把受管环境缩略图扫入 DIST。',
        );
      } finally {
        await rm(envIndexPath, { force: true });
        await rm(envPackageRoot, { recursive: true, force: true });
      }
    }
    console.log(JSON.stringify({
      status: 'PASS',
      verified: [
        'data-platform-environment-thumbnail-excluded-from-source-and-dist',
        'large-scenes-over-64mib-and-million-values-source-dist-complete',
        'large-non-entry-scene-prepared-and-original-preserved',
        'large-scene-resource-sync-and-recovery',
        'large-scene-tail-local-path-rejected',
        'prepared-source-multiple-scenes-and-original-files-preserved',
        'prepared-source-dist-entry-snapshot-consistent',
        'snapshot-404-fallback-revision-conflict-and-new-attempt',
        'snapshot-capture-validate-token-forwarded-to-prepare',
        'snapshot-rejects-stale-http-bytes-with-unchanged-url-and-metadata',
        'snapshot-proves-uploaded-managed-model-payload-sha256',
        'snapshot-late-scene-save-cas-preserves-user-edit',
        'builtin-skybox-empty-resource-snapshot-full-publish',
        'builtin-skybox-invalid-validate-snapshot-recaptured',
        'builtin-skybox-invalid-prepare-snapshot-new-request',
        'builtin-skybox-source-dist-sha256-parameters-preserved',
        'builtin-skybox-stale-platform-id-and-revision-replaced-by-local-file',
        'missing-target-resource-blocks-scene-save-runtime-config-package-and-upload',
        'mismatched-target-resource-id-rejected-before-save',
        'publish-target-token-same-target-confirmation-retry',
        'publish-target-token-config-and-scene-invalidation',
        'publish-target-token-preserves-preflight-version-baseline',
        'selected-project-uses-source-isolated-directory',
        'publish-context-restores-persisted-binding',
        'publish-context-default-parent-origin',
        'bound-scene-project-switch-rejected',
        'unbound-scene-project-required',
        'unbound-scene-uses-current-remote-version',
        'unbound-scene-project-detail-identity',
        'unbound-scene-overwrite-confirmation-before-binding',
        'unbound-scene-project-selection-and-binding',
        'persisted-target-binding-preflight-retains-version-conflict',
        'persisted-binding-reopen-and-complete-publish',
        'fetch-config-published-with-public-dist-api-key-stripped',
        'dist-page-title-uses-project-name',
        'runtime-config-save-before-publish',
        'runtime-config-save-failure-blocks-publish',
        'version-conflict-does-not-change-runtime-config',
        'local-active-state-without-network',
        'overwrite-confirmation',
        'prepare-source-dist',
        'source-and-dist-skip-cad-local-scene-preserved',
        'legacy-workspace-model-and-missing-cad-publish',
        'incomplete-source-blocked-before-upload',
        'resume-uploaded-chunks',
        'transient-chunk-retry',
        'permanent-upload-failure-cancel',
        'complete-source-dist',
        'commit-and-binding-refresh',
        'post-commit-status-refresh-fallback',
        'missing-resource-binding-confirmation',
        'version-conflict-copy',
        'force-version-overwrite',
        'force-overwrite-resource-revision-conflict',
        'force-overwrite-commit-version-conflict',
        'resource-revision-conflict-copy',
        'commit-version-conflict-copy',
        'cancel-remote-task',
        'no-auth-header',
        'lossless-long-identifiers',
        'same-origin-remote-url',
        'data-platform-json-redirect-rejected',
        'data-platform-download-redirect-rejected',
        'publish-api-redirect-rejected',
        'oversized-upload-chunk-rejected',
        'large-upload-package-over-2gib-accepted',
        'project-status-identity-mismatch-rejected',
        'prepare-task-identity-mismatch-rejected',
        'indexed-skybox-offline-package',
        'indexed-skybox-source-offline-package',
        'indexed-skybox-conflict-copy-offline',
        'source-skybox-final-copy-integrity',
        'dist-skybox-final-copy-integrity',
        'indexed-skybox-reference-deduplication',
        'unreferenced-indexed-skybox-excluded',
        'orphaned-skybox-cache-warning',
        'indexed-skybox-cache-context-errors',
        'corrupt-skybox-index-rejected',
        'stable-skybox-id-own-data-validation',
        'local-skybox-publish-regression',
      ],
    }, null, 2));
  } finally {
    clearSharedProjectSkyboxRoot();
    clearCurrentDataPlatformBinding();
    await mock.close().catch(() => undefined);
    if (originalGetAppPath) app.getAppPath = originalGetAppPath;
  }
}

app.whenReady().then(run).then(
  () => app.exit(0),
  (error) => {
    console.error('[digital-twin-publish-integration]', error);
    app.exit(1);
  },
);
