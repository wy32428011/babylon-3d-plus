import { ZipArchive } from 'archiver';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { ProjectOpenTraceRecorder } from '../../electron/shared/projectOpenTrace.ts';
import * as transfer from '../../electron/ipc/dataPlatformTransfer.ts';
import * as fastPath from '../../electron/ipc/dataPlatformWarmOpenFastPath.ts';

async function createZipFromEntries(
  archivePath: string,
  entries: ReadonlyArray<{ name: string; content?: Buffer | string; isDirectory?: boolean; mode?: number }>,
): Promise<Buffer> {
  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(archivePath, { flags: 'wx' });
    const archive = new ZipArchive({ zlib: { level: 1 } });
    output.once('close', resolve);
    output.once('error', reject);
    archive.once('error', reject);
    archive.pipe(output);
    for (const entry of entries) {
      if (entry.isDirectory) {
        archive.append('', { name: entry.name.endsWith('/') ? entry.name : `${entry.name}/` });
      } else {
        archive.append(entry.content ?? '', {
          name: entry.name,
          ...(entry.mode !== undefined ? { mode: entry.mode } : {}),
        });
      }
    }
    void archive.finalize().catch(reject);
  });
  return readFile(archivePath);
}

/** 构造原始 STORE ZIP，用于精确测试 archiver 会自动清洗的恶意路径（../）、符号链接与加密位。 */
async function createRawStoredZip(
  archivePath: string,
  entries: ReadonlyArray<{
    name: string;
    content?: Buffer | string;
    flags?: number;
    externalAttributes?: number;
    declaredUncompressedSize?: number;
  }>,
): Promise<void> {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const item of entries) {
    const nameBytes = Buffer.from(item.name, 'utf8');
    const dataBytes = Buffer.isBuffer(item.content) ? item.content : Buffer.from(item.content ?? '', 'utf8');
    const flags = item.flags ?? 0;
    const externalAttributes = item.externalAttributes ?? 0;
    const uncompressedSize = item.declaredUncompressedSize ?? dataBytes.byteLength;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(0, 8); // STORE
    localHeader.writeUInt32LE(0, 14); // crc32 (unzipper Open.file 不强制校验)
    localHeader.writeUInt32LE(dataBytes.byteLength, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);
    localChunks.push(localHeader, nameBytes, dataBytes);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x031e, 4); // Unix made-by
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt32LE(0, 16);
    centralHeader.writeUInt32LE(dataBytes.byteLength, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(nameBytes.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(externalAttributes >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralChunks.push(centralHeader, nameBytes);

    offset += localHeader.byteLength + nameBytes.byteLength + dataBytes.byteLength;
  }

  const centralDirectory = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  await writeFile(archivePath, Buffer.concat([...localChunks, centralDirectory, eocd]));
}

async function seedMaterializedProject(projectRoot: string): Promise<{
  entrySceneFilePath: string;
  largeAssetPath: string;
  assetIndexPath: string;
  packageSha256: string;
  packageBytes: number;
}> {
  const entrySceneFilePath = path.join(projectRoot, 'Scenes', '工厂.scene.json');
  const smallMetaPath = path.join(projectRoot, 'Assets', 'Models', 'Pump', 'meta.json');
  const largeAssetPath = path.join(projectRoot, 'Assets', 'Environments', 'Hall', 'hall.glb');
  const assetIndexPath = path.join(projectRoot, '.babylon-editor', 'asset-index.json');

  await mkdir(path.dirname(entrySceneFilePath), { recursive: true });
  await mkdir(path.dirname(smallMetaPath), { recursive: true });
  await mkdir(path.dirname(largeAssetPath), { recursive: true });
  await mkdir(path.dirname(assetIndexPath), { recursive: true });

  await writeFile(entrySceneFilePath, JSON.stringify({ version: 7, scene: { name: '车间A', entities: {} } }, null, 2), 'utf8');
  await writeFile(smallMetaPath, JSON.stringify({ displayName: '水泵' }), 'utf8');
  // 写入 > 64 KiB 的二进制资产，覆盖大文件元数据快照校验分支。
  const largePayload = Buffer.alloc(96 * 1024, 0x5a);
  await writeFile(largeAssetPath, largePayload);
  await writeFile(assetIndexPath, JSON.stringify({ version: 2, assets: [] }, null, 2), 'utf8');

  const packagePayload = Buffer.from('synthetic-source-zip-content-v1');
  const packageSha256 = createHash('sha256').update(packagePayload).digest('hex');
  return {
    entrySceneFilePath,
    largeAssetPath,
    assetIndexPath,
    packageSha256,
    packageBytes: packagePayload.byteLength,
  };
}

test('probeRemoteFileMetadata 与 extractTrustedRemoteSha256 严格区分强校验头与弱/不可信响应', async () => {
  const digestHex = 'a'.repeat(64);
  const digestBase64 = Buffer.from(digestHex, 'hex').toString('base64');

  // 1. 强 ETag + x-content-sha256 + Content-Length
  const head1 = await transfer.probeRemoteFileMetadata({
    baseUrl: 'https://platform.example.test',
    remoteUrl: '/api/v1/editor/projects/1/versions/2/package/export',
    signal: new AbortController().signal,
    fetchImpl: async (_url, init) => {
      assert.equal(init?.method, 'HEAD');
      return new Response(null, {
        status: 200,
        headers: {
          etag: '"strong-v2"',
          'x-content-sha256': digestHex.toUpperCase(),
          'content-length': '4096',
        },
      });
    },
  });
  assert.deepEqual(head1, {
    etag: '"strong-v2"',
    contentSha256: digestHex,
    contentLength: 4096,
    finalUrl: 'https://platform.example.test/api/v1/editor/projects/1/versions/2/package/export',
  });

  // 2. 拒绝弱 ETag，解析 RFC 9530 Repr-Digest
  const head2 = await transfer.probeRemoteFileMetadata({
    baseUrl: 'https://platform.example.test',
    remoteUrl: '/pkg.zip',
    signal: new AbortController().signal,
    fetchImpl: async () => new Response(null, {
      status: 200,
      headers: {
        etag: 'W/"weak-etag"',
        'repr-digest': `sha-256=:${digestBase64}:`,
      },
    }),
  });
  assert.equal(head2?.etag, null);
  assert.equal(head2?.contentSha256, digestHex);

  // 3. 冲突的多个 SHA-256 头必须判定不可信（返回 null）
  const conflicting = transfer.extractTrustedRemoteSha256(new Headers({
    'x-content-sha256': 'a'.repeat(64),
    'x-file-sha256': 'b'.repeat(64),
  }));
  assert.equal(conflicting, null);

  // 4. HEAD 返回 405 / 503 或网络故障时安全返回 null（交由 GET 路径处理）
  for (const status of [405, 501, 503]) {
    const unsupported = await transfer.probeRemoteFileMetadata({
      baseUrl: 'https://platform.example.test',
      remoteUrl: '/pkg.zip',
      signal: new AbortController().signal,
      fetchImpl: async () => new Response(null, { status }),
    });
    assert.equal(unsupported, null);
  }
  const networkFailed = await transfer.probeRemoteFileMetadata({
    baseUrl: 'https://platform.example.test',
    remoteUrl: '/pkg.zip',
    signal: new AbortController().signal,
    fetchImpl: async () => { throw new Error('ECONNRESET'); },
  });
  assert.equal(networkFailed, null);

  // 5. 外部主动取消必须抛出取消错误
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(transfer.probeRemoteFileMetadata({
    baseUrl: 'https://platform.example.test',
    remoteUrl: '/pkg.zip',
    signal: aborted.signal,
    fetchImpl: async () => new Response(null, { status: 200 }),
  }), /取消/);
});

test('downloadRemoteFile 开启 computeSha256 时在整包下载与断点续传路径下均输出准确 SHA-256', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'warm-open-download-sha-'));
  const payload = Buffer.from('0123456789abcdef'.repeat(256));
  const expectedSha256 = createHash('sha256').update(payload).digest('hex');

  try {
    // 整包下载（单遍流式计算，无额外读盘）
    const fullPath = path.join(root, 'full.zip');
    const fullResult = await transfer.downloadRemoteFile({
      baseUrl: 'https://platform.example.test',
      remoteUrl: '/full.zip',
      destinationPath: fullPath,
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      context: '测试整包下载',
      computeSha256: true,
      fetchImpl: async () => new Response(payload, {
        status: 200,
        headers: {
          etag: '"etag-full"',
          'x-content-sha256': expectedSha256,
          'content-length': String(payload.byteLength),
        },
      }),
    });
    assert.equal(fullResult.sha256, expectedSha256);
    assert.equal(fullResult.etag, '"etag-full"');
    assert.equal(fullResult.contentSha256, expectedSha256);

    // 断点续传（分段落盘后补算完整文件 SHA-256）
    const resumePath = path.join(root, 'resume.zip');
    const partialDir = path.join(root, 'partials');
    const abortController = new AbortController();
    await assert.rejects(transfer.downloadRemoteFile({
      baseUrl: 'https://platform.example.test',
      remoteUrl: '/resume.zip',
      destinationPath: resumePath,
      partialDirectoryPath: partialDir,
      resumeKey: 'pkg-resume',
      signal: abortController.signal,
      timeoutMs: 5_000,
      context: '测试中断下载',
      computeSha256: true,
      onBytes: () => abortController.abort(),
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(payload.subarray(0, 1024));
          controller.enqueue(payload.subarray(1024));
          controller.close();
        },
      }), {
        status: 200,
        headers: { etag: '"etag-resume"', 'content-length': String(payload.byteLength) },
      }),
    }), /取消/);

    const resumedResult = await transfer.downloadRemoteFile({
      baseUrl: 'https://platform.example.test',
      remoteUrl: '/resume.zip',
      destinationPath: resumePath,
      partialDirectoryPath: partialDir,
      resumeKey: 'pkg-resume',
      signal: new AbortController().signal,
      timeoutMs: 5_000,
      context: '测试续传下载',
      computeSha256: true,
      fetchImpl: async () => new Response(payload.subarray(1024), {
        status: 206,
        headers: {
          etag: '"etag-resume"',
          'content-range': `bytes 1024-${payload.byteLength - 1}/${payload.byteLength}`,
          'content-length': String(payload.byteLength - 1024),
        },
      }),
    });
    assert.equal(resumedResult.resumedBytes, 1024);
    assert.equal(resumedResult.sha256, expectedSha256);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('暖打开快路：仅当远端强校验匹配且本地无修改时命中；任何弱校验/远端变更/本地修改均安全回退', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'warm-open-fast-path-'));
  const projectRoot = path.join(root, 'project-1');
  const baseUrl = 'https://platform.example.test';
  const packageUrl = 'api/v1/editor/projects/10/versions/200/package/export';
  const project = {
    id: '1',
    latestEditorProjectId: '10',
    latestEditorProjectVersionId: '200',
    latestEditorProjectVersionNumber: 2,
  };

  try {
    const seeded = await seedMaterializedProject(projectRoot);
    await fastPath.writeDataPlatformWarmOpenManifest({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      remote: {
        packageSha256: seeded.packageSha256,
        packageBytes: seeded.packageBytes,
        etag: '"strong-v200"',
        contentSha256Header: seeded.packageSha256,
      },
      entrySceneFilePath: seeded.entrySceneFilePath,
      materializeWarning: null,
      signal: new AbortController().signal,
    });

    // 1. 强 ETag 匹配命中快路
    const hitByEtag = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => ({
        etag: '"strong-v200"',
        contentSha256: null,
        contentLength: seeded.packageBytes,
        finalUrl: `${baseUrl}/${packageUrl}`,
      }),
    });
    assert.equal(hitByEtag.hit, true);
    if (hitByEtag.hit) {
      assert.equal(hitByEtag.matchedBy, 'head-strong-etag');
      assert.equal(hitByEtag.sceneFilePath, seeded.entrySceneFilePath);
    }

    // 2. HEAD SHA-256 匹配命中快路
    const hitByHeadSha = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => ({
        etag: null,
        contentSha256: seeded.packageSha256,
        contentLength: seeded.packageBytes,
        finalUrl: `${baseUrl}/${packageUrl}`,
      }),
    });
    assert.equal(hitByHeadSha.hit, true);
    if (hitByHeadSha.hit) assert.equal(hitByHeadSha.matchedBy, 'head-sha256');

    // 3. 项目元数据内嵌 SHA-256 直接命中（无需发 HEAD 请求）
    let headCalled = false;
    const hitByMetadata = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project: { ...project, latestEditorProjectPackageSha256: seeded.packageSha256 },
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => { headCalled = true; return null; },
    });
    assert.equal(headCalled, false);
    assert.equal(hitByMetadata.hit, true);
    if (hitByMetadata.hit) assert.equal(hitByMetadata.matchedBy, 'metadata-sha256');

    // 4. 服务端无强验证器（仅 Content-Length、无强 ETag/SHA-256）必须回退
    const noValidator = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => ({
        etag: null,
        contentSha256: null,
        contentLength: seeded.packageBytes,
        finalUrl: `${baseUrl}/${packageUrl}`,
      }),
    });
    assert.deepEqual(noValidator, { hit: false, reason: 'no-trusted-remote-validator' });

    // 5. 服务端 HEAD 不可用必须回退
    const noHead = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => null,
    });
    assert.deepEqual(noHead, { hit: false, reason: 'remote-probe-unavailable' });

    // 6. 远端 ETag / SHA-256 / Content-Length 任一变化必须回退
    const etagChanged = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => ({
        etag: '"strong-v200-replaced"',
        contentSha256: null,
        contentLength: seeded.packageBytes,
        finalUrl: `${baseUrl}/${packageUrl}`,
      }),
    });
    assert.deepEqual(etagChanged, { hit: false, reason: 'remote-etag-mismatch' });

    const digestChanged = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => ({
        etag: '"strong-v200"',
        contentSha256: 'f'.repeat(64),
        contentLength: seeded.packageBytes,
        finalUrl: `${baseUrl}/${packageUrl}`,
      }),
    });
    assert.deepEqual(digestChanged, { hit: false, reason: 'remote-digest-mismatch' });

    const lengthChanged = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => ({
        etag: '"strong-v200"',
        contentSha256: seeded.packageSha256,
        contentLength: seeded.packageBytes + 1,
        finalUrl: `${baseUrl}/${packageUrl}`,
      }),
    });
    assert.deepEqual(lengthChanged, { hit: false, reason: 'remote-length-mismatch' });

    // 7. 版本变更/回滚立即判定身份不匹配且不发 HEAD 请求
    let rollbackHeadCalled = false;
    const rolledBack = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project: { ...project, latestEditorProjectVersionId: '100', latestEditorProjectVersionNumber: 1 },
      packageUrl: 'api/v1/editor/projects/10/versions/100/package/export',
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => { rollbackHeadCalled = true; return null; },
    });
    assert.equal(rollbackHeadCalled, false);
    assert.deepEqual(rolledBack, { hit: false, reason: 'identity-mismatch' });

    // 8. 本地同长度修改场景文件（即使保持等长和时间戳接近）必须检出并回退，且不发 HEAD 请求
    const originalSceneText = await readFile(seeded.entrySceneFilePath, 'utf8');
    const sameLengthEdited = originalSceneText.replace('车间A', '车间B');
    assert.equal(Buffer.byteLength(sameLengthEdited, 'utf8'), Buffer.byteLength(originalSceneText, 'utf8'));
    await writeFile(seeded.entrySceneFilePath, sameLengthEdited, 'utf8');
    let localModifiedHeadCalls = 0;
    const countHead = async () => {
      localModifiedHeadCalls += 1;
      return {
        etag: '"strong-v200"',
        contentSha256: seeded.packageSha256,
        contentLength: seeded.packageBytes,
        finalUrl: `${baseUrl}/${packageUrl}`,
      };
    };
    const sceneModified = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: countHead,
    });
    assert.deepEqual(sceneModified, { hit: false, reason: 'local-workspace-modified' });
    assert.equal(localModifiedHeadCalls, 0, '本地场景已修改时应在发 HEAD 前直接短路回退');
    await writeFile(seeded.entrySceneFilePath, originalSceneText, 'utf8');

    // 9. 本地新增未发布文件必须检出并零 HEAD 回退
    const extraDraft = path.join(projectRoot, 'Scenes', '未发布草稿.scene.json');
    await writeFile(extraDraft, '{}', 'utf8');
    const extraFileDetected = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: countHead,
    });
    assert.deepEqual(extraFileDetected, { hit: false, reason: 'local-workspace-modified' });
    assert.equal(localModifiedHeadCalls, 0, '本地新增文件时应在发 HEAD 前直接短路回退');
    await rm(extraDraft, { force: true });

    // 10. 本地大文件（> 64 KiB）被修改（mtime 变化）必须检出并零 HEAD 回退
    const futureTime = new Date(Date.now() + 5_000);
    await utimes(seeded.largeAssetPath, futureTime, futureTime);
    const largeModified = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: countHead,
    });
    assert.deepEqual(largeModified, { hit: false, reason: 'local-workspace-modified' });
    assert.equal(localModifiedHeadCalls, 0, '本地大文件已修改时应在发 HEAD 前直接短路回退');

    // 11. 资产索引篡改必须检出并零 HEAD 回退
    await writeFile(seeded.assetIndexPath, JSON.stringify({ version: 2, assets: [{ tampered: true }] }), 'utf8');
    const indexModified = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: countHead,
    });
    assert.deepEqual(indexModified, { hit: false, reason: 'local-asset-index-modified' });
    assert.equal(localModifiedHeadCalls, 0, '本地资产索引被篡改时应在发 HEAD 前直接短路回退');

    // 12. 清单损坏或被清理后安全回退
    await writeFile(fastPath.getDataPlatformWarmOpenManifestPath(projectRoot), '{bad json', 'utf8');
    const invalidManifest = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
    });
    assert.deepEqual(invalidManifest, { hit: false, reason: 'invalid-manifest' });

    await fastPath.clearDataPlatformWarmOpenManifest(projectRoot);
    const missingManifest = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
    });
    assert.deepEqual(missingManifest, { hit: false, reason: 'no-manifest' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('暖打开快路：上次下载服务端无强验证头且无元数据 SHA-256 时零 HEAD 短路回退；有元数据 SHA-256 时仍可命中', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'warm-open-no-remote-validator-'));
  const projectRoot = path.join(root, 'project-no-etag');
  const baseUrl = 'https://platform.example.test';
  const packageUrl = '/v7.zip';
  const project = {
    id: '7',
    latestEditorProjectId: '100',
    latestEditorProjectVersionId: '7',
    latestEditorProjectVersionNumber: 7,
  };

  try {
    const seeded = await seedMaterializedProject(projectRoot);
    await fastPath.writeDataPlatformWarmOpenManifest({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      remote: {
        packageSha256: seeded.packageSha256,
        packageBytes: seeded.packageBytes,
        etag: null,
        contentSha256Header: null,
      },
      entrySceneFilePath: seeded.entrySceneFilePath,
      materializeWarning: null,
      signal: new AbortController().signal,
    });

    // 1. 无强 ETag / SHA-256 头且无元数据 SHA-256 → 零 HEAD 请求直接回退
    let headRequests = 0;
    const skippedHead = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project,
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => {
        headRequests += 1;
        return {
          etag: '"unexpected"',
          contentSha256: seeded.packageSha256,
          contentLength: seeded.packageBytes,
          finalUrl: `${baseUrl}${packageUrl}`,
        };
      },
    });
    assert.deepEqual(skippedHead, { hit: false, reason: 'no-trusted-remote-validator' });
    assert.equal(headRequests, 0, '上次下载无强验证头时不得发多余 HEAD 请求');

    // 2. 若项目元数据自带匹配 SHA-256，本地干净时仍可在零 HEAD 下命中快路
    const metadataHit = await fastPath.tryWarmOpenDataPlatformProject({
      projectRoot,
      baseUrl,
      project: { ...project, latestEditorProjectPackageSha256: seeded.packageSha256 },
      packageUrl,
      signal: new AbortController().signal,
      probeRemoteMetadata: async () => {
        headRequests += 1;
        return null;
      },
    });
    assert.equal(headRequests, 0);
    assert.equal(metadataHit.hit, true);
    if (metadataHit.hit) assert.equal(metadataHit.matchedBy, 'metadata-sha256');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('openDataPlatformProjectInternal 命中暖打开快路时零下载且 trace 标记 cache-hit 完整覆盖', async () => {
  const serviceSource = await readFile(
    new URL('../../electron/ipc/dataPlatformProjectService.ts', import.meta.url),
    'utf8',
  );
  const ast = ts.createSourceFile('dataPlatformProjectService.ts', serviceSource, ts.ScriptTarget.Latest, true);
  const extractFn = (name: string): string => {
    const found = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(found, `缺少函数：${name}`);
    return found.getText(ast).replace(/^export\s+/, '');
  };
  const code = ['observeProjectTrace', 'endProjectTracePhase', 'measureProjectTracePhase', 'openDataPlatformProjectInternal']
    .map(extractFn)
    .join('\n');
  const js = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  let now = 100;
  let downloads = 0;
  let extracts = 0;
  let materializes = 0;
  const trace = new ProjectOpenTraceRecorder(
    { version: 1, openId: '11111111-1111-4111-8111-111111111111', detail: 'assets' },
    { clockDomain: 'main', now: () => { now += 2; return now; } },
  );
  const resolveToken = trace.beginPhase('projectResolve');
  const scope: Record<string, unknown> = {
    path,
    AbortController,
    randomUUID: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    PROJECT_DOWNLOAD_TIMEOUT_MS: 600_000,
    DataPlatformRollbackError: class extends Error {},
    ensureWritableEditorRoot: async () => {},
    resolveDataPlatformProjectLocation: async () => ({ projectRoot: '/virtual/project' }),
    resolveDataPlatformSharedResourcesRoot: () => '/virtual/shared',
    ensureProjectDirectories: async () => {},
    setSharedProjectAssetRoot: () => {},
    setSharedProjectEnvironmentRoot: () => {},
    setSharedProjectSkyboxRoot: () => {},
    createDataPlatformSourceKey: () => 'source-key',
    readDataPlatformBinding: async () => ({ latestVersionId: '200' }),
    tryWarmOpenDataPlatformProject: async () => ({
      hit: true,
      sceneFilePath: '/virtual/project/Scenes/工厂.scene.json',
      warning: null,
      matchedBy: 'head-strong-etag',
    }),
    downloadRemoteFile: async () => { downloads += 1; },
    extractZipSecurely: async () => { extracts += 1; },
    materializeCurrentProjectPackage: async () => { materializes += 1; return { sceneFilePath: null, warning: null }; },
    hasDifferentLocalProjectContent: async () => false,
    createLocalConflictCopy: async () => '/virtual/conflict',
    assertPathInside: () => {},
    fs: { rm: async () => {}, mkdir: async () => {} },
    activateProjectRoot: async () => {},
    rememberRecentSceneFile: async () => {},
    toProjectRelativePath: () => 'Scenes/工厂.scene.json',
    createDataPlatformBinding: (value: unknown) => value,
    writeDataPlatformBinding: async () => {},
    setCurrentDataPlatformBinding: () => {},
    setBoundScenePublishScope: () => {},
    invalidateDataPlatformSkyboxSyncPrepareContext: () => {},
    getRequiredEnvironmentResourceIds: () => [],
    readProjectPackageJson: async () => ({}),
    startDataPlatformModelSync: () => false,
    startDataPlatformEnvironmentSync: () => false,
    createDataPlatformEnvironmentSyncContextKey: () => 'env-key',
    createDataPlatformSkyboxSyncContextKey: () => 'skybox-key',
    startDataPlatformSkyboxSync: () => true,
  };
  runInNewContext(js, scope);

  const openInternal = scope.openDataPlatformProjectInternal as (...args: unknown[]) => Promise<{
    source: string;
    sceneFilePath: string | null;
    conflictCopyPath: string | null;
  }>;
  const result = await openInternal(
    {
      id: '1',
      projectName: '暖打开测试工程',
      latestEditorProjectId: '10',
      latestEditorProjectVersionId: '200',
      latestEditorProjectVersionNumber: 2,
      latestEditorProjectPackageUrl: 'api/v1/editor/projects/10/versions/200/package/export',
      currentResourceRevision: '1',
    },
    'https://platform.example.test',
    '/virtual/workspace',
    'https://platform.example.test',
    new AbortController().signal,
    trace,
    resolveToken,
  );
  trace.finish('ready');
  const snapshot = trace.snapshot();

  assert.equal(downloads, 0, '暖打开命中快路不得触发 SOURCE ZIP 下载');
  assert.equal(extracts, 0, '暖打开命中快路不得触发 ZIP 解压');
  assert.equal(materializes, 0, '暖打开命中快路不得触发全量物化与扫描');
  assert.equal(result.source, 'package');
  assert.equal(result.sceneFilePath, '/virtual/project/Scenes/工厂.scene.json');
  assert.equal(result.conflictCopyPath, null);
  for (const phase of ['sourceDownload', 'sourceExtractValidate'] as const) {
    const span = snapshot.spans.find((item) => item.stage === phase);
    assert.equal(span?.status, 'skipped');
    assert.equal(span?.code, 'cache-hit');
  }
  assert.equal(snapshot.spans.find((item) => item.stage === 'projectMaterialize')?.status, 'ok');
  assert.equal(snapshot.recording.phaseCoverageComplete, true);

  // 冷打开回退：暖打开判定本地有未保存修改时，必须完整走下载、解压与物化并透传远端强校验元数据
  let fallbackDownloads = 0;
  let fallbackExtracts = 0;
  let receivedWarmOpenRemote: unknown = null;
  const fallbackTrace = new ProjectOpenTraceRecorder(
    { version: 1, openId: '22222222-2222-4222-8222-222222222222', detail: 'assets' },
    { clockDomain: 'main', now: () => { now += 2; return now; } },
  );
  const fallbackResolveToken = fallbackTrace.beginPhase('projectResolve');
  const fallbackScope: Record<string, unknown> = {
    ...scope,
    tryWarmOpenDataPlatformProject: async () => ({ hit: false, reason: 'local-workspace-modified' }),
    downloadRemoteFile: async (request: { computeSha256?: boolean }) => {
      assert.equal(request.computeSha256, true);
      fallbackDownloads += 1;
      return {
        bytes: 4096,
        contentType: 'application/zip',
        finalUrl: 'https://platform.example.test/api/v1/editor/projects/10/versions/200/package/export',
        etag: '"strong-v200"',
        contentSha256: 'c'.repeat(64),
        sha256: 'c'.repeat(64),
        resumedBytes: 0,
      };
    },
    extractZipSecurely: async () => { fallbackExtracts += 1; },
    detectCurrentProjectPackage: async () => ({
      kind: 'current',
      packageRoot: '/virtual/package',
      sceneFilePaths: ['/virtual/package/Scenes/工厂.scene.json'],
      sceneFilePath: '/virtual/package/Scenes/工厂.scene.json',
      entrySceneRelativePath: 'Scenes/工厂.scene.json',
    }),
    materializeCurrentProjectPackage: async (request: { warmOpenRemote?: unknown }) => {
      receivedWarmOpenRemote = request.warmOpenRemote;
      return { sceneFilePath: '/virtual/project/Scenes/工厂.scene.json', warning: null };
    },
  };
  runInNewContext(js, fallbackScope);
  const openFallback = fallbackScope.openDataPlatformProjectInternal as typeof openInternal;
  const fallbackResult = await openFallback(
    {
      id: '1',
      projectName: '冷打开回退工程',
      latestEditorProjectId: '10',
      latestEditorProjectVersionId: '200',
      latestEditorProjectVersionNumber: 2,
      latestEditorProjectPackageUrl: 'api/v1/editor/projects/10/versions/200/package/export',
      currentResourceRevision: '1',
    },
    'https://platform.example.test',
    '/virtual/workspace',
    'https://platform.example.test',
    new AbortController().signal,
    fallbackTrace,
    fallbackResolveToken,
  );
  fallbackTrace.finish('ready');
  const fallbackSnapshot = fallbackTrace.snapshot();

  assert.equal(fallbackDownloads, 1);
  assert.equal(fallbackExtracts, 1);
  assert.equal(fallbackResult.source, 'package');
  assert.deepEqual(structuredClone(receivedWarmOpenRemote), {
    baseUrl: 'https://platform.example.test',
    packageUrl: 'api/v1/editor/projects/10/versions/200/package/export',
    remote: {
      packageSha256: 'c'.repeat(64),
      packageBytes: 4096,
      etag: '"strong-v200"',
      contentSha256Header: 'c'.repeat(64),
    },
  });
  assert.equal(fallbackSnapshot.spans.find((item) => item.stage === 'sourceDownload')?.status, 'ok');
  assert.equal(fallbackSnapshot.spans.find((item) => item.stage === 'sourceExtractValidate')?.status, 'ok');
  assert.equal(fallbackSnapshot.spans.find((item) => item.stage === 'projectMaterialize')?.status, 'ok');
  assert.equal(fallbackSnapshot.recording.phaseCoverageComplete, true);
});

test('extractZipSecurely 支持受控并发解压大量文件、移除逐文件 fsync 且完整保留安全防线', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'warm-open-extract-'));
  try {
    // 1. 构造 160 个嵌套目录与文件（含空文件、中文名与二进制数据）并发解压验证
    const entries: Array<{ name: string; content?: Buffer | string; isDirectory?: boolean }> = [
      { name: '.babylon-editor/', isDirectory: true },
      { name: 'Scenes/', isDirectory: true },
      { name: 'Assets/Models/', isDirectory: true },
      { name: 'Assets/Environments/', isDirectory: true },
      { name: 'Assets/Models/empty.txt', content: '' },
    ];
    const expectedContents = new Map<string, Buffer>([['Assets/Models/empty.txt', Buffer.alloc(0)]]);
    for (let i = 0; i < 160; i += 1) {
      const group = `group-${i % 12}`;
      const relative = `Assets/Models/${group}/item-${i}.bin`;
      const content = Buffer.from(`payload-${i}-${'x'.repeat((i % 17) * 64)}`);
      entries.push({ name: relative, content });
      expectedContents.set(relative, content);
    }
    const archivePath = path.join(root, 'many-files.zip');
    const extractedRoot = path.join(root, 'extracted');
    await createZipFromEntries(archivePath, entries);
    await transfer.extractZipSecurely(archivePath, extractedRoot, new AbortController().signal);

    for (const [relative, expected] of expectedContents) {
      const actual = await readFile(path.join(extractedRoot, ...relative.split('/')));
      assert.deepEqual(actual, expected, `并发解压文件内容不一致：${relative}`);
    }

    // 2. 拒绝 Zip-Slip 路径穿越（使用原始 ZIP 保留未经清洗的 ../ 路径）
    const traversalZip = path.join(root, 'traversal.zip');
    await createRawStoredZip(traversalZip, [{ name: '../escape.txt', content: 'bad' }]);
    await assert.rejects(
      transfer.extractZipSecurely(traversalZip, path.join(root, 'out-traversal'), new AbortController().signal),
      /越界路径/,
    );

    // 3. 拒绝符号链接（Unix symlink externalAttributes = 0o120777 << 16）
    const symlinkZip = path.join(root, 'symlink.zip');
    await createRawStoredZip(symlinkZip, [{
      name: 'Assets/link.txt',
      content: 'target',
      externalAttributes: (0o120777 << 16) >>> 0,
    }]);
    await assert.rejects(
      transfer.extractZipSecurely(symlinkZip, path.join(root, 'out-symlink'), new AbortController().signal),
      /符号链接/,
    );

    // 4. 拒绝加密条目（flags & 0x1）
    const encryptedZip = path.join(root, 'encrypted.zip');
    await createRawStoredZip(encryptedZip, [{
      name: 'Assets/secret.txt',
      content: 'cipher',
      flags: 0x1,
    }]);
    await assert.rejects(
      transfer.extractZipSecurely(encryptedZip, path.join(root, 'out-encrypted'), new AbortController().signal),
      /不支持加密文件/,
    );

    // 5. 拒绝文件与目录祖先冲突
    const conflictZip = path.join(root, 'conflict.zip');
    await createRawStoredZip(conflictZip, [
      { name: 'Assets/Models/foo', content: 'as-file' },
      { name: 'Assets/Models/foo/bar.txt', content: 'nested' },
    ]);
    await assert.rejects(
      transfer.extractZipSecurely(conflictZip, path.join(root, 'out-conflict'), new AbortController().signal),
      /路径冲突/,
    );

    // 6. 外部取消立即中断
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      transfer.extractZipSecurely(archivePath, path.join(root, 'out-aborted'), aborted.signal),
      /取消/,
    );

    // 7. 源码验证：extractZipSecurely 内部不再执行逐文件 handle.sync()
    const transferSource = await readFile(
      new URL('../../electron/ipc/dataPlatformTransfer.ts', import.meta.url),
      'utf8',
    );
    const extractFnStart = transferSource.indexOf('export async function extractZipSecurely');
    const extractFnEnd = transferSource.indexOf('function normalizeArchiveEntryPath', extractFnStart);
    assert.ok(extractFnStart >= 0 && extractFnEnd > extractFnStart);
    const extractBody = transferSource.slice(extractFnStart, extractFnEnd);
    assert.doesNotMatch(extractBody, /handle\.sync\(/, 'extractZipSecurely 不应再对每个普通文件逐个 fsync');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('hasDifferentProjectDirectoryContent 通过路径/size短路与小文件优先并发流式比对准确检测差异', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'warm-open-diff-'));
  const localRoot = path.join(root, 'local');
  const stagedRoot = path.join(root, 'staged');

  try {
    await mkdir(path.join(localRoot, 'Scenes'), { recursive: true });
    await mkdir(path.join(localRoot, 'Assets', 'Models', 'M1'), { recursive: true });
    await mkdir(path.join(stagedRoot, 'Scenes'), { recursive: true });
    await mkdir(path.join(stagedRoot, 'Assets', 'Models', 'M1'), { recursive: true });

    // 1. 本地空目录始终返回 false（保持原契约）
    await writeFile(path.join(stagedRoot, 'Scenes', 'a.scene.json'), '{"v":1}', 'utf8');
    assert.equal(await fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, new AbortController().signal), false);

    // 2. 完全一致（含空文件、场景文件、大二进制文件）返回 false
    const largeBuffer = Buffer.alloc(1024 * 1024, 0x33);
    await writeFile(path.join(localRoot, 'Scenes', 'a.scene.json'), '{"v":1}', 'utf8');
    await writeFile(path.join(localRoot, 'Assets', 'Models', 'M1', 'empty.dat'), '');
    await writeFile(path.join(stagedRoot, 'Assets', 'Models', 'M1', 'empty.dat'), '');
    await writeFile(path.join(localRoot, 'Assets', 'Models', 'M1', 'big.glb'), largeBuffer);
    await writeFile(path.join(stagedRoot, 'Assets', 'Models', 'M1', 'big.glb'), largeBuffer);
    assert.equal(await fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, new AbortController().signal), false);

    // 3. 路径集合不同立刻返回 true
    await writeFile(path.join(localRoot, 'Scenes', 'extra.scene.json'), '{}', 'utf8');
    assert.equal(await fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, new AbortController().signal), true);
    await rm(path.join(localRoot, 'Scenes', 'extra.scene.json'));

    // 4. 文件字节大小 size 不同立刻短路返回 true
    await writeFile(path.join(localRoot, 'Scenes', 'a.scene.json'), '{"v":12345}', 'utf8');
    assert.equal(await fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, new AbortController().signal), true);

    // 5. 同大小但小文件内容不同，快速检出返回 true
    await writeFile(path.join(localRoot, 'Scenes', 'a.scene.json'), '{"v":2}', 'utf8');
    assert.equal(await fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, new AbortController().signal), true);
    await writeFile(path.join(localRoot, 'Scenes', 'a.scene.json'), '{"v":1}', 'utf8');

    // 6. 同大小仅大文件最后一个字节不同，流式分块比对仍精准检出返回 true
    const mutatedLarge = Buffer.from(largeBuffer);
    mutatedLarge[mutatedLarge.byteLength - 1] ^= 0xff;
    await writeFile(path.join(localRoot, 'Assets', 'Models', 'M1', 'big.glb'), mutatedLarge);
    assert.equal(await fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, new AbortController().signal), true);

    // 7. 外部信号取消抛出 AbortError
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      fastPath.hasDifferentProjectDirectoryContent(localRoot, stagedRoot, aborted.signal),
      (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('确定性 assetRevision 在重扫/mtime 变动/换目录后保持稳定，真实内容变更必变；并发扫描保持顺序确定', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'warm-open-asset-rev-'));
  const pkgA = path.join(root, 'pkg-a');
  const pkgACopy = path.join(root, 'another-dir', 'pkg-a');

  try {
    await mkdir(path.join(pkgA, 'textures'), { recursive: true });
    await mkdir(path.join(pkgACopy, 'textures'), { recursive: true });

    await writeFile(path.join(pkgA, 'model.glb'), Buffer.from('glb-binary-content'));
    await writeFile(path.join(pkgA, 'meta.json'), JSON.stringify({ displayName: '设备A' }));
    await writeFile(path.join(pkgA, 'runtime.ts'), 'export class Demo {}');
    await writeFile(path.join(pkgA, 'textures', 'albedo.png'), Buffer.from([1, 2, 3, 4]));

    await writeFile(path.join(pkgACopy, 'model.glb'), Buffer.from('glb-binary-content'));
    await writeFile(path.join(pkgACopy, 'meta.json'), JSON.stringify({ displayName: '设备A' }));
    await writeFile(path.join(pkgACopy, 'runtime.ts'), 'export class Demo {}');
    await writeFile(path.join(pkgACopy, 'textures', 'albedo.png'), Buffer.from([1, 2, 3, 4]));

    const rev1 = await fastPath.computeDeterministicAssetPackageRevision(pkgA, 'model');
    assert.match(rev1, /^[0-9a-f]{64}$/, 'assetRevision 应为 64 位小写 hex SHA-256');

    // 修改文件 mtime（模拟重新解压）后修订号必须完全不变
    const shifted = new Date(Date.now() + 60_000);
    await utimes(path.join(pkgA, 'model.glb'), shifted, shifted);
    const revAfterUtimes = await fastPath.computeDeterministicAssetPackageRevision(pkgA, 'model');
    assert.equal(revAfterUtimes, rev1);

    // 复制到另一目录后修订号完全不变
    const revFromCopy = await fastPath.computeDeterministicAssetPackageRevision(pkgACopy, 'model');
    assert.equal(revFromCopy, rev1);

    // 不同 libraryKind 相互隔离
    const revAsEnv = await fastPath.computeDeterministicAssetPackageRevision(pkgA, 'environment');
    assert.notEqual(revAsEnv, rev1);

    // 修改任一核心文件 1 字节，修订号必然变化
    await writeFile(path.join(pkgA, 'meta.json'), JSON.stringify({ displayName: '设备B' }));
    const revAfterMetaChange = await fastPath.computeDeterministicAssetPackageRevision(pkgA, 'model');
    assert.notEqual(revAfterMetaChange, rev1);

    await writeFile(path.join(pkgA, 'runtime.ts'), 'export class Demo { version = 2; }');
    const revAfterScriptChange = await fastPath.computeDeterministicAssetPackageRevision(pkgA, 'model');
    assert.notEqual(revAfterScriptChange, revAfterMetaChange);

    // 受控并发映射：即使靠后项完成更快，返回顺序严格确定且最大并发不超限
    let active = 0;
    let maxActive = 0;
    const inputs = [40, 10, 30, 5, 25, 15, 20, 1];
    const mapped = await fastPath.mapWithBoundedConcurrency(inputs, 3, async (delayMs, index) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      active -= 1;
      return `${index}:${delayMs}`;
    });
    assert.ok(maxActive <= 3 && maxActive >= 2, `并发度应受控且确实并发，实际峰值：${maxActive}`);
    assert.deepEqual(mapped, inputs.map((delayMs, index) => `${index}:${delayMs}`));

    // 源码契约：scanCurrentModelLibrary 不再使用随机时间戳 + UUID 生成 assetRevision
    const serviceSource = await readFile(
      new URL('../../electron/ipc/dataPlatformProjectService.ts', import.meta.url),
      'utf8',
    );
    const scanStart = serviceSource.indexOf('async function scanCurrentModelLibrary');
    const scanEnd = serviceSource.indexOf('async function assertModelPackageScanCapacity', scanStart);
    assert.ok(scanStart >= 0 && scanEnd > scanStart);
    const scanBody = serviceSource.slice(scanStart, scanEnd);
    assert.doesNotMatch(scanBody, /Date\.now\(\)\.toString\(36\)/);
    assert.doesNotMatch(scanBody, /randomUUID\(\)/);
    assert.match(scanBody, /computeDeterministicAssetPackageRevision/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
