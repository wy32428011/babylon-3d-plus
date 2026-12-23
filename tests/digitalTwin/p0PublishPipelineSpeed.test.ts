import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32, gzipSync, inflateRawSync } from 'node:zlib';

const electronRoot = new URL('../../electron/', import.meta.url);
const moduleHooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') {
      return { url: 'virtual:electron-test-stub', shortCircuit: true };
    }
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.startsWith(electronRoot.href)) {
      const target = new URL(specifier, context.parentURL);
      const tsSource = new URL(target.href.slice(0, -3) + '.ts');
      if (tsSource.href.startsWith(electronRoot.href) && !existsSync(target) && existsSync(tsSource)) {
        return nextResolve(tsSource.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'virtual:electron-test-stub') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          let appPath = process.cwd();
          const paths = new Map();
          export const net = { fetch: (...args) => globalThis.fetch(...args) };
          export const app = {
            getPath: (name) => paths.get(name) ?? process.cwd(),
            setPath: (name, value) => { paths.set(name, value); },
            getAppPath: () => appPath,
            __setAppPath: (value) => { appPath = value; },
          };
          export class BrowserWindow {
            static getAllWindows() { return []; }
            static fromWebContents() { return null; }
          }
          export const dialog = {};
          export const ipcMain = { handle() {}, removeHandler() {} };
          export const safeStorage = { isEncryptionAvailable: () => false };
          export const shell = {};
          export const clipboard = {};
        `,
      };
    }
    return nextLoad(url, context);
  },
});

// 顺序动态加载避免 Node 22 在 Promise.all 并发加载含 require(ESM) 模块时触发模块状态竞态。
const electronStub = await import('electron' as string) as {
  app: { setPath: (name: string, value: string) => void; __setAppPath: (value: string) => void };
};
const {
  archiveDirectoryWithSha256,
  collectPrecompressedGlbArchiveStorePaths,
  inspectGlbCompressionHeuristics,
  isPrecompressedArchiveEntryPath,
} = await import('../../electron/ipc/ipcSharedUtils.ts');
const { buildDigitalTwinSourcePackage } = await import('../../electron/ipc/digitalTwinSourcePackage.ts');
const { buildDigitalTwinDistPackage, estimateDistArchiveLowerBoundBytes } = await import('../../electron/ipc/digitalTwinDistPackage.ts');
const { authorizeAssetRoot } = await import('../../electron/ipc/assetRegistry.ts');
const { createViewerTemplateCapabilities, VIEWER_TEMPLATE_CAPABILITIES_PATH } = await import('../../electron/ipc/viewerTemplateCapabilities.ts');
const {
  computeChunkUploadTimeoutMs,
  DEFAULT_UPLOAD_CHUNK_CONCURRENCY,
  DigitalTwinApiError,
  DigitalTwinUploadClient,
  resetUploadConcurrencyFallbacksForTests,
} = await import('../../electron/ipc/digitalTwinUploadClient.ts');
const { normalizeSceneAppearanceConfig, normalizeSceneLightingConfig } = await import('../../electron/shared/sceneLightingConfig.ts');

test.after(() => {
  moduleHooks.deregister();
});

const require = createRequire(import.meta.url);
const unzipper = require('unzipper') as {
  Open: {
    file: (filePath: string) => Promise<{
      files: Array<{
        path: string;
        type: string;
        compressionMethod: number;
        compressedSize: number;
        uncompressedSize: number;
        buffer: () => Promise<Buffer>;
      }>;
    }>;
  };
};

const NO_SKYBOX_CACHE = { getSharedProjectSkyboxRoot: () => null };

function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** 从 ZIP extra 字段中解析 ZIP64 扩展尺寸（若存在）。 */
function parseZip64ExtraSizes(
  extra: Buffer,
  compressedSize32: number,
  uncompressedSize32: number,
): { compressedSize: bigint; uncompressedSize: bigint } {
  let compressedSize = BigInt(compressedSize32);
  let uncompressedSize = BigInt(uncompressedSize32);
  let cursor = 0;
  while (cursor + 4 <= extra.byteLength) {
    const headerId = extra.readUInt16LE(cursor);
    const dataSize = extra.readUInt16LE(cursor + 2);
    const dataStart = cursor + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extra.byteLength) break;
    if (headerId === 0x0001) {
      let fieldCursor = dataStart;
      if (uncompressedSize32 === 0xffffffff && fieldCursor + 8 <= dataEnd) {
        uncompressedSize = extra.readBigUInt64LE(fieldCursor);
        fieldCursor += 8;
      }
      if (compressedSize32 === 0xffffffff && fieldCursor + 8 <= dataEnd) {
        compressedSize = extra.readBigUInt64LE(fieldCursor);
      }
      break;
    }
    cursor = dataEnd;
  }
  return { compressedSize, uncompressedSize };
}

/**
 * 严格按 OpenJDK `java.util.zip.ZipInputStream.readLOC()` 语义顺序遍历原始 ZIP 字节流：
 * 1. 禁止任何非 DEFLATED 条目（含 STORED 文件与目录）设置 bit 3 (DATA_DESCRIPTOR)；
 * 2. STORED 条目必须在 LFH 中直接给出精确 CRC32 与尺寸且后方紧邻下一个 header（无 Data Descriptor）；
 * 3. DEFLATED + DATA_DESCRIPTOR 条目必须携带 PK\x07\x08 且与 inflateRawSync 解压字节/CRC32 一致；
 * 4. 顺序遍历完毕必须精确落在大目录起始偏移 PK\x01\x02，且条目集合与 Central Directory 100% 一致。
 */
async function assertJavaZipInputStreamCompatible(zipFilePath: string): Promise<Map<string, {
  method: number;
  flags: number;
  crc: number;
  compressedSize: bigint;
  uncompressedSize: bigint;
}>> {
  const bytes = await readFile(zipFilePath);
  const eocdMinOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= eocdMinOffset; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, `缺少 EOCD：${zipFilePath}`);
  let cdOffset = BigInt(bytes.readUInt32LE(eocdOffset + 16));
  let cdSize = BigInt(bytes.readUInt32LE(eocdOffset + 12));
  let expectedCount = BigInt(bytes.readUInt16LE(eocdOffset + 10));
  if (eocdOffset >= 20 && bytes.readUInt32LE(eocdOffset - 20) === 0x07064b50) {
    const zip64EocdOffset = Number(bytes.readBigUInt64LE(eocdOffset - 12));
    assert.equal(bytes.readUInt32LE(zip64EocdOffset), 0x06064b50, 'ZIP64 EOCD 签名无效');
    expectedCount = bytes.readBigUInt64LE(zip64EocdOffset + 32);
    cdSize = bytes.readBigUInt64LE(zip64EocdOffset + 40);
    cdOffset = bytes.readBigUInt64LE(zip64EocdOffset + 48);
  }

  // 解析 Central Directory（仅作为 DEFLATED+DD 载荷边界及条目集合对照）
  const cdEntries = new Map<string, {
    method: number;
    flags: number;
    crc: number;
    compressedSize: bigint;
    uncompressedSize: bigint;
  }>();
  let cdCursor = Number(cdOffset);
  const cdEnd = cdCursor + Number(cdSize);
  while (cdCursor < cdEnd) {
    assert.equal(bytes.readUInt32LE(cdCursor), 0x02014b50, `CFH 签名无效（offset=${cdCursor}）`);
    const flags = bytes.readUInt16LE(cdCursor + 8);
    const method = bytes.readUInt16LE(cdCursor + 10);
    const crc = bytes.readUInt32LE(cdCursor + 16);
    const csize32 = bytes.readUInt32LE(cdCursor + 20);
    const usize32 = bytes.readUInt32LE(cdCursor + 24);
    const nameLen = bytes.readUInt16LE(cdCursor + 28);
    const extraLen = bytes.readUInt16LE(cdCursor + 30);
    const commentLen = bytes.readUInt16LE(cdCursor + 32);
    const nameStart = cdCursor + 46;
    const name = bytes.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const extra = bytes.subarray(nameStart + nameLen, nameStart + nameLen + extraLen);
    const sizes = parseZip64ExtraSizes(extra, csize32, usize32);
    cdEntries.set(name, { method, flags, crc, ...sizes });
    cdCursor = nameStart + nameLen + extraLen + commentLen;
  }
  assert.equal(BigInt(cdEntries.size), expectedCount, 'Central Directory 条目数不一致');

  // 严格从偏移 0 顺序解析 Local File Header 流
  const lfhEntries = new Map<string, {
    method: number;
    flags: number;
    crc: number;
    compressedSize: bigint;
    uncompressedSize: bigint;
  }>();
  let cursor = 0;
  const cdStart = Number(cdOffset);
  while (cursor < cdStart) {
    const signature = bytes.readUInt32LE(cursor);
    assert.equal(signature, 0x04034b50, `LFH 流失同步（offset=${cursor}, sig=0x${signature.toString(16)}）`);
    const flags = bytes.readUInt16LE(cursor + 6);
    const method = bytes.readUInt16LE(cursor + 8);
    const lfhCrc = bytes.readUInt32LE(cursor + 14);
    const lfhCsize32 = bytes.readUInt32LE(cursor + 18);
    const lfhUsize32 = bytes.readUInt32LE(cursor + 22);
    const nameLen = bytes.readUInt16LE(cursor + 26);
    const extraLen = bytes.readUInt16LE(cursor + 28);
    const nameStart = cursor + 30;
    const name = bytes.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const extra = bytes.subarray(nameStart + nameLen, nameStart + nameLen + extraLen);
    const dataStart = nameStart + nameLen + extraLen;

    const hasDataDescriptor = (flags & 0x0008) !== 0;
    assert.ok(
      !(hasDataDescriptor && method !== 8),
      `条目 ${name} 触发 OpenJDK ZipInputStream 错误：only DEFLATED entries can have EXT descriptor (method=${method}, flags=0x${flags.toString(16)})`,
    );
    const cd = cdEntries.get(name);
    assert.ok(cd, `LFH 条目未在 Central Directory 中出现：${name}`);

    if (method === 0) {
      assert.equal(hasDataDescriptor, false, `STORED 条目禁止设置 DATA_DESCRIPTOR：${name}`);
      const sizes = parseZip64ExtraSizes(extra, lfhCsize32, lfhUsize32);
      assert.equal(sizes.compressedSize, sizes.uncompressedSize, `STORED 条目尺寸不一致：${name}`);
      const dataEnd = dataStart + Number(sizes.compressedSize);
      const payload = bytes.subarray(dataStart, dataEnd);
      const actualCrc = crc32(payload) >>> 0;
      assert.equal(lfhCrc, actualCrc, `STORED 条目 LFH CRC32 不匹配：${name}`);
      assert.equal(cd.crc, actualCrc, `STORED 条目 CFH CRC32 不匹配：${name}`);
      assert.equal(cd.compressedSize, sizes.compressedSize, `STORED 条目 CFH compressedSize 不匹配：${name}`);
      assert.equal(cd.uncompressedSize, sizes.uncompressedSize, `STORED 条目 CFH uncompressedSize 不匹配：${name}`);
      lfhEntries.set(name, { method, flags, crc: lfhCrc, ...sizes });
      cursor = dataEnd;
    } else if (method === 8) {
      const compressedEnd = dataStart + Number(cd.compressedSize);
      const compressedPayload = bytes.subarray(dataStart, compressedEnd);
      const inflated = inflateRawSync(compressedPayload);
      const actualCrc = crc32(inflated) >>> 0;
      assert.equal(BigInt(inflated.byteLength), cd.uncompressedSize, `DEFLATED 解压大小不匹配：${name}`);
      assert.equal(actualCrc, cd.crc, `DEFLATED CRC32 不匹配：${name}`);
      if (hasDataDescriptor) {
        assert.equal(bytes.readUInt32LE(compressedEnd), 0x08074b50, `DEFLATED 缺少 Data Descriptor 签名：${name}`);
        const ddCrc = bytes.readUInt32LE(compressedEnd + 4);
        const isZip64 = cd.uncompressedSize >= 0xffffffffn || cd.compressedSize >= 0xffffffffn;
        const ddCsize = isZip64
          ? bytes.readBigUInt64LE(compressedEnd + 8)
          : BigInt(bytes.readUInt32LE(compressedEnd + 8));
        const ddUsize = isZip64
          ? bytes.readBigUInt64LE(compressedEnd + 16)
          : BigInt(bytes.readUInt32LE(compressedEnd + 12));
        assert.equal(ddCrc, actualCrc, `Data Descriptor CRC32 不匹配：${name}`);
        assert.equal(ddCsize, cd.compressedSize, `Data Descriptor compressedSize 不匹配：${name}`);
        assert.equal(ddUsize, cd.uncompressedSize, `Data Descriptor uncompressedSize 不匹配：${name}`);
        cursor = compressedEnd + (isZip64 ? 24 : 16);
      } else {
        assert.equal(lfhCrc, actualCrc, `DEFLATED LFH CRC32 不匹配：${name}`);
        cursor = compressedEnd;
      }
      lfhEntries.set(name, {
        method,
        flags,
        crc: actualCrc,
        compressedSize: cd.compressedSize,
        uncompressedSize: cd.uncompressedSize,
      });
    } else {
      assert.fail(`不支持的 ZIP 压缩方式：${name} (method=${method})`);
    }
  }
  assert.equal(cursor, cdStart, '顺序遍历完所有 LFH 后游标必须精确停在 Central Directory 起点');
  assert.equal(lfhEntries.size, cdEntries.size, 'LFH 与 Central Directory 条目数量不一致');
  return lfhEntries;
}

function buildGlbBuffer(json: Record<string, unknown>, binaryPayload: Buffer): Buffer {
  const rawJson = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPadLength = (4 - (rawJson.length % 4)) % 4;
  const jsonChunk = Buffer.concat([rawJson, Buffer.alloc(jsonPadLength, 0x20)]);
  const binPadLength = (4 - (binaryPayload.length % 4)) % 4;
  const binChunk = Buffer.concat([binaryPayload, Buffer.alloc(binPadLength, 0x00)]);
  const totalLength = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
}

function createRealtimeSceneSettings() {
  return {
    lighting: normalizeSceneLightingConfig({ version: 2, bake: { enabled: false } }),
    appearance: normalizeSceneAppearanceConfig({ version: 1 }),
  };
}

/** 构造合法最小 Viewer 模板目录（含 viewer-capabilities.json），供纯 Node 端到端 DIST 打包验证使用。 */
async function createMockViewerTemplate(templateRoot: string, extraFiles: Record<string, Buffer | string> = {}): Promise<void> {
  const indexHtml = '<!doctype html><script type="module" src="./assets/main.js"></script>';
  const mainJs = 'console.log("viewer-shell");\n'.repeat(2048);
  const openingAssets = Array.from({ length: 10 }, (_, index) => ({
    id: `asset-${index + 1}`,
    path: `assets/opening-${index + 1}.webp`,
    content: Buffer.from(`RIFF\x10\x00\x00\x00WEBP${index}`),
  }));
  const capabilities = createViewerTemplateCapabilities(
    [
      { path: 'index.html', content: indexHtml },
      { path: 'assets/main.js', content: mainJs },
    ],
    openingAssets,
  );
  const files: Record<string, Buffer | string> = {
    'index.html': indexHtml,
    'assets/main.js': mainJs,
    'assets/main.css': 'body{margin:0;padding:0;}\n'.repeat(2048),
    'assets/payload.bin': Buffer.alloc(65536, 0x3c),
    'published-cache-worker.js': 'self.addEventListener("fetch",()=>{});',
    'release-cache-manifest.json': 'placeholder',
    'runtime-config.json': 'placeholder',
    'README.md': 'placeholder',
    [VIEWER_TEMPLATE_CAPABILITIES_PATH]: JSON.stringify(capabilities, null, 2),
    ...Object.fromEntries(openingAssets.map((asset) => [asset.path, asset.content])),
    ...extraFiles,
  };
  for (const [rel, content] of Object.entries(files)) {
    const target = path.join(templateRoot, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

/** 构造含等价重复材质与重复顶点 BufferView 的合法 GLB，零外部 CLI 即可触发无损优化瘦身。 */
function createOptimizableTestGlb(): Buffer {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const posBytes = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const padBlock = Buffer.alloc(4096, 0x00);
  const singleBlock = Buffer.concat([posBytes, padBlock]);
  // 两个完全相同的 bufferView 块 + 四个等价重复材质，用于验证无损去重与紧缩
  const binary = Buffer.concat([singleBlock, singleBlock]);
  const duplicatedMaterial = {
    name: 'SteelMat',
    pbrMetallicRoughness: {
      baseColorFactor: [0.5, 0.5, 0.5, 1],
      metallicFactor: 0.2,
      roughnessFactor: 0.8,
    },
  };
  return buildGlbBuffer(
    {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0, 1] }],
      nodes: [
        { name: 'FrameA', mesh: 0 },
        { name: 'FrameB', mesh: 1 },
      ],
      materials: [
        duplicatedMaterial,
        { ...duplicatedMaterial, name: 'SteelMat_Copy1' },
        { ...duplicatedMaterial, name: 'SteelMat_Copy2' },
        { ...duplicatedMaterial, name: 'SteelMat_Copy3' },
      ],
      meshes: [
        { name: 'MeshA', primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
        { name: 'MeshB', primitives: [{ attributes: { POSITION: 1 }, material: 2 }] },
      ],
      buffers: [{ byteLength: binary.length }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: singleBlock.length, target: 34962 },
        { buffer: 0, byteOffset: singleBlock.length, byteLength: singleBlock.length, target: 34962 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
        { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      ],
    },
    binary,
  );
}

test('archiveDirectoryWithSha256 对高熵/已压缩后缀与已压缩 GLB 自动 STORE，文本保持 DEFLATE 且显式 entryTransform 优先', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-p0-zip-smart-store-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const staging = path.join(root, 'staging');
  await mkdir(path.join(staging, 'assets'), { recursive: true });

  const repeatedText = JSON.stringify({ rows: Array.from({ length: 400 }, (_, i) => ({ id: i, name: '工厂设备' })) });
  const pngPayload = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(4096, 0x42),
  ]);
  const plainGlb = buildGlbBuffer(
    { asset: { version: '2.0' }, buffers: [{ byteLength: 4096 }], bufferViews: [{ buffer: 0, byteLength: 4096 }] },
    Buffer.alloc(4096, 0x11),
  );
  const plainGlbWithSidecar = buildGlbBuffer(
    { asset: { version: '2.0' }, buffers: [{ byteLength: 4096 }], bufferViews: [{ buffer: 0, byteLength: 4096 }] },
    Buffer.alloc(4096, 0x22),
  );
  const meshoptGlb = buildGlbBuffer(
    {
      asset: { version: '2.0' },
      extensionsUsed: ['EXT_meshopt_compression'],
      buffers: [{ byteLength: 2048 }],
    },
    Buffer.alloc(2048, 0x33),
  );
  const imageHeavyGlb = buildGlbBuffer(
    {
      asset: { version: '2.0' },
      buffers: [{ byteLength: 4096 }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 3072 }],
      images: [{ bufferView: 0, mimeType: 'image/png' }],
    },
    Buffer.alloc(4096, 0x44),
  );

  const files: Record<string, Buffer | string> = {
    'project/scene.json': repeatedText,
    'assets/main.js': 'export const value = "hello-digital-twin";\n'.repeat(256),
    'assets/style.css': '.panel { display: flex; }\n'.repeat(256),
    'assets/raw.bin': Buffer.alloc(4096, 0x55),
    'assets/photo.png': pngPayload,
    'assets/texture.ktx2': Buffer.alloc(4096, 0x66),
    'assets/decoder.wasm': Buffer.alloc(4096, 0x77),
    'assets/sky.env': Buffer.alloc(4096, 0x88),
    'assets/main.js.gz': gzipSync(Buffer.from('export const value = "hello-digital-twin";\n'.repeat(256))),
    'assets/main.js.br': Buffer.alloc(1024, 0x99),
    'assets/video.mp4': Buffer.alloc(4096, 0xaa),
    'assets/plain.glb': plainGlb,
    'assets/with-sidecar.glb': plainGlbWithSidecar,
    'assets/with-sidecar.glb.gz': gzipSync(plainGlbWithSidecar),
    'assets/meshopt.glb': meshoptGlb,
    'assets/image-heavy.glb': imageHeavyGlb,
  };

  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(staging, relativePath);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, content);
  }

  assert.equal(isPrecompressedArchiveEntryPath('assets/photo.png'), true);
  assert.equal(isPrecompressedArchiveEntryPath('assets/main.js.br'), true);
  assert.equal(isPrecompressedArchiveEntryPath('assets/raw.bin'), false);
  assert.equal(isPrecompressedArchiveEntryPath('project/scene.json'), false);

  assert.equal(await inspectGlbCompressionHeuristics(path.join(staging, 'assets/plain.glb')), false);
  assert.equal(await inspectGlbCompressionHeuristics(path.join(staging, 'assets/meshopt.glb')), true);
  assert.equal(await inspectGlbCompressionHeuristics(path.join(staging, 'assets/image-heavy.glb')), true);

  const detectedGlbStorePaths = await collectPrecompressedGlbArchiveStorePaths(
    staging,
    new AbortController().signal,
  );
  assert.equal(detectedGlbStorePaths.has('assets/plain.glb'), false);
  assert.equal(detectedGlbStorePaths.has('assets/with-sidecar.glb'), true);
  assert.equal(detectedGlbStorePaths.has('assets/meshopt.glb'), true);
  assert.equal(detectedGlbStorePaths.has('assets/image-heavy.glb'), true);

  const defaultZipPath = path.join(root, 'default.zip');
  const archived = await archiveDirectoryWithSha256(staging, defaultZipPath, new AbortController().signal, {
    abortMessage: 'aborted',
    throwIfAborted: (s) => s.throwIfAborted(),
  });
  const actualBytes = await readFile(defaultZipPath);
  assert.equal(archived.bytes, actualBytes.length);
  assert.equal(archived.sha256, sha256(actualBytes));
  await assertJavaZipInputStreamCompatible(defaultZipPath);

  const zip = await unzipper.Open.file(defaultZipPath);
  const byPath = new Map(zip.files.map((entry) => [entry.path.replace(/\\/g, '/'), entry]));

  // 高熵/已压缩后缀与已压缩/带侧车 GLB 均为 STORE (method 0)
  for (const storePath of [
    'assets/photo.png',
    'assets/texture.ktx2',
    'assets/decoder.wasm',
    'assets/sky.env',
    'assets/main.js.gz',
    'assets/main.js.br',
    'assets/video.mp4',
    'assets/with-sidecar.glb',
    'assets/with-sidecar.glb.gz',
    'assets/meshopt.glb',
    'assets/image-heavy.glb',
  ]) {
    const entry = byPath.get(storePath);
    assert.ok(entry, `缺少条目：${storePath}`);
    assert.equal(entry!.compressionMethod, 0, `${storePath} 应为 STORE (0)`);
    assert.equal(entry!.compressedSize, entry!.uncompressedSize);
  }

  // 文本类、普通 .bin 与无侧车未压缩纯几何 .glb 保持 DEFLATE (method 8)
  for (const deflatePath of [
    'project/scene.json',
    'assets/main.js',
    'assets/style.css',
    'assets/raw.bin',
    'assets/plain.glb',
  ]) {
    const entry = byPath.get(deflatePath);
    assert.ok(entry, `缺少条目：${deflatePath}`);
    assert.equal(entry!.compressionMethod, 8, `${deflatePath} 应为 DEFLATE (8)`);
  }

  // 解压字节 100% 完整还原
  for (const [relativePath, expected] of Object.entries(files)) {
    const entry = byPath.get(relativePath);
    assert.ok(entry);
    assert.deepEqual(await entry!.buffer(), Buffer.isBuffer(expected) ? expected : Buffer.from(expected, 'utf8'));
  }

  // 显式 entryTransform 始终优先于默认智能策略
  const overrideZipPath = path.join(root, 'override.zip');
  await archiveDirectoryWithSha256(staging, overrideZipPath, new AbortController().signal, {
    abortMessage: 'aborted',
    throwIfAborted: (s) => s.throwIfAborted(),
    entryTransform: (entry) => {
      if (entry.name === 'assets/raw.bin') return { ...entry, store: true };
      if (entry.name === 'assets/photo.png') return { ...entry, store: false };
      return entry;
    },
  });
  const overrideZip = await unzipper.Open.file(overrideZipPath);
  await assertJavaZipInputStreamCompatible(overrideZipPath);
  const overrideByPath = new Map(overrideZip.files.map((entry) => [entry.path.replace(/\\/g, '/'), entry]));
  assert.equal(overrideByPath.get('assets/raw.bin')!.compressionMethod, 0, '显式 store:true 必须优先生效');
  assert.equal(overrideByPath.get('assets/photo.png')!.compressionMethod, 8, '显式 store:false 必须覆盖默认 STORE');
  assert.equal(overrideByPath.get('assets/texture.ktx2')!.compressionMethod, 0, '未显式指定时仍沿用默认智能 STORE');
});

test('SOURCE 打包受控并发复制多个资源包保持确定性完整性，取消与校验失败均干净清理', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-p0-source-concurrent-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const projectRoot = path.join(root, 'Projects', '88');
  const sharedRoot = path.join(root, 'SharedResources');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  await mkdir(path.dirname(scenePath), { recursive: true });

  const entities: Record<string, unknown> = {};
  const expectedModels: Array<{ relativePath: string; content: Buffer }> = [];
  for (let i = 0; i < 12; i += 1) {
    const folder = `Model-${100 + i}-Unit`;
    const modelDir = path.join(sharedRoot, 'Assets', 'Models', folder);
    await mkdir(modelDir, { recursive: true });
    const glbContent = buildGlbBuffer(
      { asset: { version: '2.0' }, extensionsUsed: ['EXT_meshopt_compression'], buffers: [{ byteLength: 1024 }] },
      Buffer.alloc(1024, i + 1),
    );
    const metaContent = JSON.stringify({ id: i, lengthUnit: 'meter' });
    const glbPath = path.join(modelDir, 'main.glb');
    await writeFile(glbPath, glbContent);
    await writeFile(path.join(modelDir, 'meta.json'), metaContent, 'utf8');
    expectedModels.push({ relativePath: `Assets/Models/${folder}/main.glb`, content: glbContent });
    entities[`e_${i}`] = {
      components: {
        modelAsset: {
          sourcePath: glbPath,
          packagePath: modelDir,
        },
      },
    };
  }

  await writeFile(scenePath, JSON.stringify({
    version: 5,
    scene: {
      name: '并发打包场景',
      entityIds: Object.keys(entities),
      entities,
      sceneSettings: createRealtimeSceneSettings(),
    },
  }), 'utf8');

  const outputRoot = path.join(root, 'output-ok');
  const result = await buildDigitalTwinSourcePackage({
    projectRoot,
    sharedResourcesRoot: sharedRoot,
    entrySceneFilePath: scenePath,
    outputRoot,
    manifest: {
      projectId: '88',
      projectName: '并发工程',
      editorProjectId: null,
      baseVersionId: null,
      resourceRevision: '3',
    },
    copyConcurrency: 6,
    signal: new AbortController().signal,
    isPlatformImageReference: () => false,
    findSyncedImageForReference: async () => null,
    skyboxCacheDependencies: NO_SKYBOX_CACHE,
  });

  assert.equal(result.resourceFileCount, 24);
  await assertJavaZipInputStreamCompatible(result.filePath);
  const archive = await unzipper.Open.file(result.filePath);
  const entryMap = new Map(archive.files.map((entry) => [entry.path.replace(/\\/g, '/'), entry]));
  for (const model of expectedModels) {
    const entry = entryMap.get(model.relativePath);
    assert.ok(entry, `并发复制缺少模型：${model.relativePath}`);
    assert.equal(entry!.compressionMethod, 0, '含 EXT_meshopt_compression 的 GLB 在 SOURCE ZIP 中应直接 STORE');
    assert.deepEqual(await entry!.buffer(), model.content);
  }

  // 取消信号应中止并发队列并彻底清理临时产物
  const cancelOutput = path.join(root, 'output-cancel');
  const cancelController = new AbortController();
  await assert.rejects(
    buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: scenePath,
      outputRoot: cancelOutput,
      manifest: {
        projectId: '88',
        projectName: '并发取消',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '3',
      },
      copyConcurrency: 6,
      signal: cancelController.signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
      onProgress: (detail) => {
        if (detail.startsWith('已复制资源：')) cancelController.abort();
      },
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(await readdir(cancelOutput), [], '取消后 staging 与未完成 ZIP 必须全部清理');
});

test('estimateDistArchiveLowerBoundBytes 精确提供严格下界且避免超限二次打包', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-p0-dist-estimate-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const staging = path.join(root, 'staging');
  await mkdir(path.join(staging, 'project', 'assets'), { recursive: true });

  const scriptText = 'console.log("digital-twin-viewer");\n'.repeat(1024);
  const scriptGz = gzipSync(Buffer.from(scriptText, 'utf8'));
  const meshoptGlb = buildGlbBuffer(
    { asset: { version: '2.0' }, extensionsUsed: ['EXT_meshopt_compression'], buffers: [{ byteLength: 65536 }] },
    Buffer.alloc(65536, 0xab),
  );
  const bigPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(32768, 0xcd)]);

  await writeFile(path.join(staging, 'assets-main.js'), scriptText, 'utf8');
  await writeFile(path.join(staging, 'assets-main.js.gz'), scriptGz);
  await writeFile(path.join(staging, 'assets-main.js.br'), Buffer.alloc(8192, 0xef));
  await writeFile(path.join(staging, 'project', 'assets', 'factory.glb'), meshoptGlb);
  await writeFile(path.join(staging, 'project', 'assets', 'albedo.png'), bigPng);

  const estimate = await estimateDistArchiveLowerBoundBytes(staging, new Set(), new AbortController().signal);
  const actualZipPath = path.join(root, 'actual.zip');
  const archived = await archiveDirectoryWithSha256(staging, actualZipPath, new AbortController().signal, {
    abortMessage: 'aborted',
    throwIfAborted: (s) => s.throwIfAborted(),
  });
  await assertJavaZipInputStreamCompatible(actualZipPath);

  // 严格数学下界：绝不会高于实际 ZIP 体积（零误杀）
  assert.ok(
    estimate.estimatedMinBytes <= archived.bytes,
    `下界预估 ${estimate.estimatedMinBytes} 不得超过真实 ZIP ${archived.bytes}`,
  );
  // 对高熵+有侧车的包，下界应紧贴真实 ZIP 体积（偏差小于 5%）
  assert.ok(
    estimate.estimatedMinBytes >= archived.bytes * 0.95,
    `下界预估 ${estimate.estimatedMinBytes} 应对高熵包保持高精度（真实 ${archived.bytes}）`,
  );

  // 端到端验证 buildDigitalTwinDistPackage 打包前预估命中回退：先清理侧车再单次成包（90% 回退先于 86% 单次打包）
  const distRoot = path.join(root, 'dist-e2e');
  const templateRoot = path.join(distRoot, 'dist-viewer-template');
  const userDataDir = path.join(distRoot, 'user-data');
  await mkdir(userDataDir, { recursive: true });
  // 构造具有真实信息熵的可压缩 JS（生成可观大小的 .br/.gz 侧车，模拟真实大包超 2 GiB 场景）
  const realisticBundleJs = Array.from(
    { length: 2500 },
    (_, i) => `export const equipmentNode_${i}_${sha256(`node-${i}`).slice(0, 12)} = { id: ${i}, x: ${(i * 1.37).toFixed(3)}, label: "设备-${i}" };`,
  ).join('\n');
  await createMockViewerTemplate(templateRoot, {
    'assets/realistic-chunk.js': realisticBundleJs,
  });
  const prevAppPath = process.cwd();
  electronStub.app.__setAppPath(distRoot);
  electronStub.app.setPath('userData', userDataDir);
  t.after(() => {
    electronStub.app.__setAppPath(prevAppPath);
  });

  const sceneContent = JSON.stringify({
    version: 3,
    scene: {
      id: 'dist-budget-e2e',
      name: 'DIST 预估防二次打包',
      entityIds: [],
      entities: {},
      selectedEntityId: null,
      sceneSettings: { camera: { savedPose: null, viewDistance: 5000 }, environment: null },
    },
  });
  const withSidecars = await buildDigitalTwinDistPackage({
    projectId: '501',
    publishName: '预估对照-有侧车',
    sceneContent,
    outputRoot: path.join(distRoot, 'out-with'),
    signal: new AbortController().signal,
  });
  const withoutSidecars = await buildDigitalTwinDistPackage({
    projectId: '501',
    publishName: '预估对照-无侧车',
    sceneContent,
    precompress: false,
    outputRoot: path.join(distRoot, 'out-without'),
    signal: new AbortController().signal,
  });
  assert.ok(withSidecars.fileSize > withoutSidecars.fileSize);
  const tightBudget = Math.floor((withSidecars.fileSize + withoutSidecars.fileSize) / 2);
  const progressEvents: Array<{ detail: string; percent: number }> = [];
  const budgeted = await buildDigitalTwinDistPackage({
    projectId: '501',
    publishName: '预估防二次打包',
    sceneContent,
    maxPackageBytes: tightBudget,
    outputRoot: path.join(distRoot, 'out-budgeted'),
    signal: new AbortController().signal,
    onProgress: (detail, percent) => progressEvents.push({ detail, percent }),
  });

  assert.equal(budgeted.precompression?.zipBudgetFallback, true);
  assert.equal(budgeted.precompression?.generatedFiles, 0);
  assert.ok(budgeted.fileSize <= tightBudget);
  await assertJavaZipInputStreamCompatible(withSidecars.filePath);
  await assertJavaZipInputStreamCompatible(withoutSidecars.filePath);
  await assertJavaZipInputStreamCompatible(budgeted.filePath);
  const fallbackIndex = progressEvents.findIndex((event) => event.percent === 90);
  const archiveIndexes = progressEvents
    .map((event, idx) => (event.percent === 86 ? idx : -1))
    .filter((idx) => idx >= 0);
  assert.ok(fallbackIndex >= 0, '必须发出 90% 回退进度');
  assert.equal(archiveIndexes.length, 1, '打包前预估超限时只应执行一次 ZIP 压缩，消除二次重打');
  assert.ok(fallbackIndex < archiveIndexes[0], '预估命中时应在 ZIP 压缩之前先清理侧车并回退');
});

test('computeChunkUploadTimeoutMs 对大分片自适应放宽超时下限并保留封顶与配置覆盖', () => {
  assert.equal(computeChunkUploadTimeoutMs(1 * 1024 * 1024), 30_000);
  const timeout16MiB = computeChunkUploadTimeoutMs(16 * 1024 * 1024);
  const timeout64MiB = computeChunkUploadTimeoutMs(64 * 1024 * 1024);
  assert.ok(timeout16MiB > 30_000, `16 MiB 超时 ${timeout16MiB} 应大于 30s`);
  assert.ok(timeout64MiB >= 120_000, `64 MiB 超时 ${timeout64MiB} 应至少 120s 防止普通办公网中断`);
  assert.ok(timeout64MiB <= 5 * 60_000, '超大超时必须有合理上限');
  assert.equal(computeChunkUploadTimeoutMs(1024, 45_000), 45_000, '自定义基础超时作为下限生效');
  assert.ok(DEFAULT_UPLOAD_CHUNK_CONCURRENCY >= 3 && DEFAULT_UPLOAD_CHUNK_CONCURRENCY <= 4);
});

test('DigitalTwinUploadClient 支持受控并发分片上传、断点续传、乱序单调进度、单分片重试、首片止损与取消', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-p0-upload-concurrent-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // 构造 10 个分片（每片 4096 字节，末片 1234 字节）的确定性测试文件
  const chunkSize = 4096;
  const totalBytes = chunkSize * 9 + 1234;
  const payload = Buffer.allocUnsafe(totalBytes);
  for (let i = 0; i < totalBytes; i += 1) {
    payload[i] = (i * 31 + 17) & 0xff;
  }
  const filePath = path.join(root, 'package.zip');
  await writeFile(filePath, payload);
  const fileSha256 = sha256(payload);

  type MockUploadState = {
    uploadId: string;
    uploadedChunks: Set<number>;
    receivedBodies: Map<number, Buffer>;
    attempts: Map<number, number>;
    inFlight: number;
    maxInFlight: number;
    failOnceChunk?: number;
    permanentFailChunk?: number;
    delayByChunk?: (chunkIndex: number) => number;
    gateChunk?: { index: number; started?: () => void; release?: () => void; promise?: Promise<void> };
  };

  const sessions = new Map<string, MockUploadState>();
  const makeSessionResponse = (state: MockUploadState, status = 'UPLOADING') => {
    const uploadedChunks = [...state.uploadedChunks].sort((a, b) => a - b);
    const receivedBytes = uploadedChunks.reduce((sum, idx) => sum + Math.min(chunkSize, totalBytes - idx * chunkSize), 0);
    return {
      uploadId: state.uploadId,
      packageType: 'DIST' as const,
      fileName: 'package.zip',
      fileSize: totalBytes,
      sha256: fileSha256,
      chunkSize,
      totalChunks: 10,
      uploadedChunks,
      receivedBytes,
      status,
      completedFileId: status === 'COMPLETED' ? '9001' : null,
      expiresAt: '2026-12-31T00:00:00Z',
    };
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const handle = async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const piece of req) chunks.push(Buffer.from(piece));
      const body = Buffer.concat(chunks);

      const detailMatch = /^\/api\/v1\/digital-twin\/uploads\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && detailMatch) {
        const state = sessions.get(detailMatch[1]);
        assert.ok(state);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, code: 'SUCCESS', message: 'ok', data: makeSessionResponse(state!) }));
        return;
      }

      const chunkMatch = /^\/api\/v1\/digital-twin\/uploads\/(\d+)\/chunks\/(\d+)$/.exec(url.pathname);
      if (req.method === 'PUT' && chunkMatch) {
        const state = sessions.get(chunkMatch[1]);
        assert.ok(state);
        const chunkIndex = Number(chunkMatch[2]);
        state!.inFlight += 1;
        state!.maxInFlight = Math.max(state!.maxInFlight, state!.inFlight);
        const attempt = (state!.attempts.get(chunkIndex) ?? 0) + 1;
        state!.attempts.set(chunkIndex, attempt);
        try {
          if (state!.gateChunk?.index === chunkIndex) {
            state!.gateChunk.started?.();
            await state!.gateChunk.promise;
            if (res.destroyed || res.writableEnded) return;
          }
          const delayMs = state!.delayByChunk?.(chunkIndex) ?? 0;
          if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
          if (state!.permanentFailChunk === chunkIndex) {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ success: false, code: 'PERM_ERR', message: '永久分片故障', data: null }));
            return;
          }
          if (state!.failOnceChunk === chunkIndex && attempt === 1) {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ success: false, code: 'TEMP_ERR', message: '临时分片故障', data: null }));
            return;
          }
          state!.receivedBodies.set(chunkIndex, body);
          state!.uploadedChunks.add(chunkIndex);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true, code: 'SUCCESS', message: 'ok', data: makeSessionResponse(state!) }));
        } finally {
          state!.inFlight -= 1;
        }
        return;
      }

      const completeMatch = /^\/api\/v1\/digital-twin\/uploads\/(\d+)\/complete$/.exec(url.pathname);
      if (req.method === 'POST' && completeMatch) {
        const state = sessions.get(completeMatch[1]);
        assert.ok(state);
        assert.equal(state!.uploadedChunks.size, 10);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, code: 'SUCCESS', message: 'ok', data: makeSessionResponse(state!, 'COMPLETED') }));
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, code: 'NOT_FOUND', message: url.pathname, data: null }));
    };
    void handle();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  // 场景 A：并发度 4 + 断点续传（已上传 0、3）+ 乱序响应延迟 + chunk 5 瞬态重试
  const stateA: MockUploadState = {
    uploadId: '1001',
    uploadedChunks: new Set([0, 3]),
    receivedBodies: new Map([
      [0, payload.subarray(0, chunkSize)],
      [3, payload.subarray(3 * chunkSize, 4 * chunkSize)],
    ]),
    attempts: new Map(),
    inFlight: 0,
    maxInFlight: 0,
    failOnceChunk: 5,
    delayByChunk: (idx) => (idx % 2 === 0 ? 60 : 25),
  };
  sessions.set('1001', stateA);

  const client = new DigitalTwinUploadClient(baseUrl, { chunkConcurrency: 4 });
  const progressLog: number[] = [];
  const completedA = await client.uploadPackage(
    makeSessionResponse(stateA),
    filePath,
    new AbortController().signal,
    (uploaded) => progressLog.push(uploaded),
  );

  assert.equal(completedA.status, 'COMPLETED');
  assert.equal(stateA.maxInFlight, 4, '剩余 7 个待传分片应达到并发度 4');
  assert.equal(stateA.attempts.has(0), false, '已上传分片 0 不得重传');
  assert.equal(stateA.attempts.has(3), false, '已上传分片 3 不得重传');
  assert.equal(stateA.attempts.get(5), 2, '分片 5 瞬态失败后应自动重试一次成功');
  const reassembled = Buffer.concat(Array.from({ length: 10 }, (_, i) => stateA.receivedBodies.get(i)!));
  assert.equal(sha256(reassembled), fileSha256, '并发读取分片重组后的字节必须与源文件 100% 一致');
  for (let i = 1; i < progressLog.length; i += 1) {
    assert.ok(progressLog[i] >= progressLog[i - 1], `上传进度必须单调不减：${progressLog.join(',')}`);
  }
  assert.equal(progressLog[progressLog.length - 1], totalBytes);

  // 场景 B：首片永久失败应直接止损，只发 4 次请求（首次 + 3 次重试），绝不并发浪费后续分片
  const stateB: MockUploadState = {
    uploadId: '1002',
    uploadedChunks: new Set(),
    receivedBodies: new Map(),
    attempts: new Map(),
    inFlight: 0,
    maxInFlight: 0,
    permanentFailChunk: 0,
  };
  sessions.set('1002', stateB);
  await assert.rejects(
    client.uploadPackage(makeSessionResponse(stateB), filePath, new AbortController().signal, () => undefined),
    /永久分片故障/,
  );
  assert.equal(stateB.attempts.get(0), 4);
  assert.equal(stateB.attempts.size, 1, '首片永久失败时不得并发继续上传其他分片');

  // 场景 C：并发上传中途取消应立即中断并返回 AbortError
  let resolveGateStarted: (() => void) | undefined;
  let releaseGate: (() => void) | undefined;
  const gateStarted = new Promise<void>((resolve) => { resolveGateStarted = resolve; });
  const gateHold = new Promise<void>((resolve) => { releaseGate = resolve; });
  const stateC: MockUploadState = {
    uploadId: '1003',
    uploadedChunks: new Set(),
    receivedBodies: new Map(),
    attempts: new Map(),
    inFlight: 0,
    maxInFlight: 0,
    gateChunk: { index: 2, started: resolveGateStarted, promise: gateHold },
  };
  sessions.set('1003', stateC);
  const cancelController = new AbortController();
  const uploadPromise = client.uploadPackage(
    makeSessionResponse(stateC),
    filePath,
    cancelController.signal,
    () => undefined,
  );
  await gateStarted;
  cancelController.abort();
  releaseGate?.();
  await assert.rejects(uploadPromise, { name: 'AbortError' });
});

test('DigitalTwinUploadClient 兼容旧版中台并发丢片：自动查漏串行补传自愈并按 Origin 记忆降级', async (t) => {
  resetUploadConcurrencyFallbacksForTests();
  const root = await mkdtemp(path.join(tmpdir(), 'zending-p0-upload-legacy-fallback-'));
  t.after(async () => {
    resetUploadConcurrencyFallbacksForTests();
    await rm(root, { recursive: true, force: true });
  });

  const chunkSize = 4096;
  const makePayload = (size: number, seed: number): Buffer => {
    const buf = Buffer.allocUnsafe(size);
    for (let i = 0; i < size; i += 1) {
      buf[i] = (i * seed + 23) & 0xff;
    }
    return buf;
  };
  const sourcePayload = makePayload(chunkSize * 9 + 1357, 29);
  const distPayload = makePayload(chunkSize * 7 + 987, 37);
  const sourceFilePath = path.join(root, 'source.zip');
  const distFilePath = path.join(root, 'dist.zip');
  await Promise.all([
    writeFile(sourceFilePath, sourcePayload),
    writeFile(distFilePath, distPayload),
  ]);
  const sourceSha256 = sha256(sourcePayload);
  const distSha256 = sha256(distPayload);

  type LegacyMockUploadState = {
    uploadId: string;
    packageType: 'SOURCE' | 'DIST';
    fileName: string;
    fileSize: number;
    sha256: string;
    totalChunks: number;
    persistedChunks: Set<number>;
    receivedBodies: Map<number, Buffer>;
    droppedChunks: Set<number>;
    repairedChunks: number[];
    inFlight: number;
    maxInFlight: number;
    repairPhase: boolean;
    repairMaxInFlight: number;
    detailCalls: number;
    completeCalls: number;
    completeMissingErrors: number;
    forceCompleteMissingEvenWhenFull?: boolean;
    forceCompleteMissingForever?: boolean;
  };

  const sessions = new Map<string, LegacyMockUploadState>();
  const makeSessionResponse = (
    state: LegacyMockUploadState,
    options: { status?: string; chunksOverride?: ReadonlySet<number> } = {},
  ) => {
    const status = options.status ?? 'UPLOADING';
    const chunkSet = options.chunksOverride ?? state.persistedChunks;
    const uploadedChunks = [...chunkSet].sort((a, b) => a - b);
    const receivedBytes = uploadedChunks.reduce(
      (sum, idx) => sum + Math.min(chunkSize, state.fileSize - idx * chunkSize),
      0,
    );
    return {
      uploadId: state.uploadId,
      packageType: state.packageType,
      fileName: state.fileName,
      fileSize: state.fileSize,
      sha256: state.sha256,
      chunkSize,
      totalChunks: state.totalChunks,
      uploadedChunks,
      receivedBytes,
      status,
      completedFileId: status === 'COMPLETED' ? `file-${state.uploadId}`.replace(/\D/g, '') : null,
      expiresAt: '2026-12-31T00:00:00Z',
    };
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const handle = async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const piece of req) chunks.push(Buffer.from(piece));
      const body = Buffer.concat(chunks);

      const detailMatch = /^\/(?:nested\/)?api\/v1\/digital-twin\/uploads\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && detailMatch) {
        const state = sessions.get(detailMatch[1]);
        assert.ok(state);
        state!.detailCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            code: 'SUCCESS',
            message: 'ok',
            data: makeSessionResponse(state!),
          }),
        );
        return;
      }

      const chunkMatch = /^\/(?:nested\/)?api\/v1\/digital-twin\/uploads\/(\d+)\/chunks\/(\d+)$/.exec(
        url.pathname,
      );
      if (req.method === 'PUT' && chunkMatch) {
        const state = sessions.get(chunkMatch[1]);
        assert.ok(state);
        const chunkIndex = Number(chunkMatch[2]);
        state!.inFlight += 1;
        state!.maxInFlight = Math.max(state!.maxInFlight, state!.inFlight);
        if (state!.repairPhase) {
          state!.repairMaxInFlight = Math.max(state!.repairMaxInFlight, state!.inFlight);
        }
        try {
          const sawConcurrencyAtStart = state!.inFlight > 1;
          await new Promise((resolve) => setTimeout(resolve, 30));
          const isConcurrent = sawConcurrencyAtStart || state!.inFlight > 1;
          // 精确模拟旧版 @Transactional + synchronized 竞态：并发在途时发生 Lost Update 漏记部分分片，串行 100% 准确落库
          const lostUpdate = isConcurrent && chunkIndex % 2 === 1;
          const responseChunks = new Set(state!.persistedChunks);
          responseChunks.add(chunkIndex);
          if (lostUpdate) {
            state!.droppedChunks.add(chunkIndex);
          } else {
            state!.persistedChunks.add(chunkIndex);
            state!.receivedBodies.set(chunkIndex, body);
            if (state!.repairPhase) {
              state!.repairedChunks.push(chunkIndex);
            }
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              code: 'SUCCESS',
              message: 'ok',
              data: makeSessionResponse(state!, { chunksOverride: responseChunks }),
            }),
          );
        } finally {
          state!.inFlight -= 1;
        }
        return;
      }

      const completeMatch = /^\/(?:nested\/)?api\/v1\/digital-twin\/uploads\/(\d+)\/complete$/.exec(
        url.pathname,
      );
      if (req.method === 'POST' && completeMatch) {
        const state = sessions.get(completeMatch[1]);
        assert.ok(state);
        state!.completeCalls += 1;
        const missingFromDb = state!.persistedChunks.size < state!.totalChunks;
        if (
          missingFromDb
          || state!.forceCompleteMissingEvenWhenFull
          || state!.forceCompleteMissingForever
        ) {
          state!.completeMissingErrors += 1;
          state!.repairPhase = true;
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              success: false,
              code: 'DIGITAL_TWIN_UPLOAD_CHUNK_MISSING',
              message: '上传分片尚未完成',
              data: null,
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            code: 'SUCCESS',
            message: 'ok',
            data: makeSessionResponse(state!, { status: 'COMPLETED' }),
          }),
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, code: 'NOT_FOUND', message: url.pathname, data: null }));
    };
    void handle();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  // 1. 第 1 个包（模拟 SOURCE）：4 并发触发旧版后端竞态丢片 -> 自动捕获缺片 -> 查 detail -> 串行补传 -> complete 成功
  const sourceState: LegacyMockUploadState = {
    uploadId: '2001',
    packageType: 'SOURCE',
    fileName: 'source.zip',
    fileSize: sourcePayload.length,
    sha256: sourceSha256,
    totalChunks: 10,
    persistedChunks: new Set(),
    receivedBodies: new Map(),
    droppedChunks: new Set(),
    repairedChunks: [],
    inFlight: 0,
    maxInFlight: 0,
    repairPhase: false,
    repairMaxInFlight: 0,
    detailCalls: 0,
    completeCalls: 0,
    completeMissingErrors: 0,
  };
  sessions.set(sourceState.uploadId, sourceState);

  const sourceClient = new DigitalTwinUploadClient(baseUrl, { chunkConcurrency: 4 });
  const sourceProgressLog: number[] = [];
  const completedSource = await sourceClient.uploadPackage(
    makeSessionResponse(sourceState),
    sourceFilePath,
    new AbortController().signal,
    (uploaded) => sourceProgressLog.push(uploaded),
  );

  assert.equal(completedSource.status, 'COMPLETED');
  assert.ok(sourceState.maxInFlight > 1, `SOURCE 首轮应走多并发（实际 maxInFlight=${sourceState.maxInFlight}）`);
  assert.ok(sourceState.droppedChunks.size > 0, '旧版 mock 后端应在并发期间触发 Lost Update 丢片');
  assert.equal(sourceState.completeMissingErrors, 1, '应仅触发一次 DIGITAL_TWIN_UPLOAD_CHUNK_MISSING 并在补传后成功');
  assert.equal(sourceState.completeCalls, 2);
  assert.equal(sourceState.detailCalls, 2, '仅在初始查询与缺片自愈时各查一次 uploadDetail');
  assert.equal(sourceState.repairMaxInFlight, 1, '缺片补传阶段必须严格串行（并发度 1）');
  assert.deepEqual(
    [...sourceState.repairedChunks].sort((a, b) => a - b),
    [...sourceState.droppedChunks].sort((a, b) => a - b),
    '仅串行补传服务端实际缺失的分片',
  );
  const reassembledSource = Buffer.concat(
    Array.from({ length: sourceState.totalChunks }, (_, i) => sourceState.receivedBodies.get(i)!),
  );
  assert.equal(sha256(reassembledSource), sourceSha256, '自愈补传后重组 SOURCE SHA-256 必须 100% 一致');
  for (let i = 1; i < sourceProgressLog.length; i += 1) {
    assert.ok(
      sourceProgressLog[i] >= sourceProgressLog[i - 1],
      `补传期间进度必须单调不回退：${sourceProgressLog.join(',')}`,
    );
  }
  assert.equal(sourceProgressLog[sourceProgressLog.length - 1], sourcePayload.length);

  // 2. 第 2 个包（模拟同 Origin 紧接着的 DIST，即使新实例化或带子路径）：自动降级为并发度 1 串行上传，0 丢片 0 失败一次成功
  const distState: LegacyMockUploadState = {
    uploadId: '2002',
    packageType: 'DIST',
    fileName: 'dist.zip',
    fileSize: distPayload.length,
    sha256: distSha256,
    totalChunks: 8,
    persistedChunks: new Set(),
    receivedBodies: new Map(),
    droppedChunks: new Set(),
    repairedChunks: [],
    inFlight: 0,
    maxInFlight: 0,
    repairPhase: false,
    repairMaxInFlight: 0,
    detailCalls: 0,
    completeCalls: 0,
    completeMissingErrors: 0,
  };
  sessions.set(distState.uploadId, distState);

  const distClient = new DigitalTwinUploadClient(`${baseUrl}/nested`, { chunkConcurrency: 4 });
  const distProgressLog: number[] = [];
  const completedDist = await distClient.uploadPackage(
    makeSessionResponse(distState),
    distFilePath,
    new AbortController().signal,
    (uploaded) => distProgressLog.push(uploaded),
  );

  assert.equal(completedDist.status, 'COMPLETED');
  assert.equal(distState.maxInFlight, 1, '同 Origin 后续包必须自动降级为严格串行（maxInFlight === 1）');
  assert.equal(distState.droppedChunks.size, 0, '串行降级后应 0 次触发后端并发丢片');
  assert.equal(distState.completeMissingErrors, 0, '串行降级后应 0 次失败');
  assert.equal(distState.detailCalls, 1);
  assert.equal(distState.completeCalls, 1);
  const reassembledDist = Buffer.concat(
    Array.from({ length: distState.totalChunks }, (_, i) => distState.receivedBodies.get(i)!),
  );
  assert.equal(sha256(reassembledDist), distSha256, 'DIST 包重组 SHA-256 必须 100% 一致');
  for (let i = 1; i < distProgressLog.length; i += 1) {
    assert.ok(distProgressLog[i] >= distProgressLog[i - 1], 'DIST 串行上传进度必须单调不回退');
  }
  assert.equal(distProgressLog[distProgressLog.length - 1], distPayload.length);

  // 3. 边界防御：清空记忆后，若服务端补传完仍持续报缺片，绝不死循环且如实抛出 DigitalTwinApiError
  resetUploadConcurrencyFallbacksForTests();
  const stuckState: LegacyMockUploadState = {
    uploadId: '2003',
    packageType: 'DIST',
    fileName: 'dist.zip',
    fileSize: distPayload.length,
    sha256: distSha256,
    totalChunks: 8,
    persistedChunks: new Set(),
    receivedBodies: new Map(),
    droppedChunks: new Set(),
    repairedChunks: [],
    inFlight: 0,
    maxInFlight: 0,
    repairPhase: false,
    repairMaxInFlight: 0,
    detailCalls: 0,
    completeCalls: 0,
    completeMissingErrors: 0,
    forceCompleteMissingForever: true,
  };
  sessions.set(stuckState.uploadId, stuckState);

  const stuckClient = new DigitalTwinUploadClient(baseUrl, { chunkConcurrency: 4 });
  await assert.rejects(
    stuckClient.uploadPackage(
      makeSessionResponse(stuckState),
      distFilePath,
      new AbortController().signal,
      () => undefined,
    ),
    (error: unknown) =>
      error instanceof DigitalTwinApiError
      && error.code === 'DIGITAL_TWIN_UPLOAD_CHUNK_MISSING'
      && error.message.includes('上传分片尚未完成'),
  );
  assert.equal(stuckState.completeCalls, 2, '仅允许一次查漏补传重试，绝不死循环');

  // 4. 边界防御：若 complete 报缺片但 detail 显示无缺失分片，直接抛出原始错误且不误记降级
  resetUploadConcurrencyFallbacksForTests();
  const phantomMissingState: LegacyMockUploadState = {
    uploadId: '2004',
    packageType: 'DIST',
    fileName: 'dist.zip',
    fileSize: distPayload.length,
    sha256: distSha256,
    totalChunks: 8,
    persistedChunks: new Set([1, 3, 5, 7]),
    receivedBodies: new Map([
      [1, distPayload.subarray(chunkSize, 2 * chunkSize)],
      [3, distPayload.subarray(3 * chunkSize, 4 * chunkSize)],
      [5, distPayload.subarray(5 * chunkSize, 6 * chunkSize)],
      [7, distPayload.subarray(7 * chunkSize)],
    ]),
    droppedChunks: new Set(),
    repairedChunks: [],
    inFlight: 0,
    maxInFlight: 0,
    repairPhase: false,
    repairMaxInFlight: 0,
    detailCalls: 0,
    completeCalls: 0,
    completeMissingErrors: 0,
    forceCompleteMissingEvenWhenFull: true,
  };
  sessions.set(phantomMissingState.uploadId, phantomMissingState);
  await assert.rejects(
    stuckClient.uploadPackage(
      makeSessionResponse(phantomMissingState),
      distFilePath,
      new AbortController().signal,
      () => undefined,
    ),
    (error: unknown) =>
      error instanceof DigitalTwinApiError && error.code === 'DIGITAL_TWIN_UPLOAD_CHUNK_MISSING',
  );
  assert.equal(phantomMissingState.completeCalls, 1, '无缺失分片时不重复调用 complete');
  assert.equal(phantomMissingState.repairedChunks.length, 0, '无缺失分片时不重复补传');
});

test('DIST 打包安全接入 P0-1 optimizeDistAssetsInDirectory：清单哈希一致、不污染 SOURCE、支持缓存命中与显式关闭', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-p0-dist-optimizer-wiring-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const projectRoot = path.join(root, 'Projects', '77');
  const sharedRoot = path.join(root, 'SharedResources');
  const templateRoot = path.join(root, 'dist-viewer-template');
  const userDataDir = path.join(root, 'user-data');
  const cacheRootDir = path.join(root, 'dist-opt-cache');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const modelDir = path.join(projectRoot, 'Assets', 'Models', 'Model-77-Frame');
  const modelPath = path.join(modelDir, 'unit.glb');
  const sourceGlb = createOptimizableTestGlb();
  const sourceGlbSha256 = sha256(sourceGlb);

  await Promise.all([
    mkdir(path.dirname(scenePath), { recursive: true }),
    mkdir(modelDir, { recursive: true }),
    mkdir(sharedRoot, { recursive: true }),
    mkdir(userDataDir, { recursive: true }),
    createMockViewerTemplate(templateRoot),
  ]);
  await writeFile(modelPath, sourceGlb);
  await writeFile(path.join(modelDir, 'meta.json'), '{"lengthUnit":"meter"}', 'utf8');

  const rawSceneContent = JSON.stringify({
    version: 5,
    scene: {
      id: 'dist-opt-wiring-scene',
      name: 'P0-1 接线验证场景',
      entityIds: ['frame-1'],
      entities: {
        'frame-1': {
          id: 'frame-1',
          components: {
            modelAsset: {
              sourcePath: modelPath,
              sourceUrl: `editor-asset://local/${encodeURIComponent(modelPath)}`,
            },
          },
        },
      },
      selectedEntityId: null,
      sceneSettings: {
        ...createRealtimeSceneSettings(),
        camera: { savedPose: null, viewDistance: 5000 },
        environment: null,
      },
    },
  });
  await writeFile(scenePath, rawSceneContent, 'utf8');

  const prevAppPath = process.cwd();
  electronStub.app.__setAppPath(root);
  electronStub.app.setPath('userData', userDataDir);
  authorizeAssetRoot(projectRoot);
  t.after(() => {
    electronStub.app.__setAppPath(prevAppPath);
  });

  const sourcePackage = await buildDigitalTwinSourcePackage({
    projectRoot,
    sharedResourcesRoot: sharedRoot,
    entrySceneFilePath: scenePath,
    outputRoot: path.join(root, 'source-out'),
    manifest: {
      projectId: '77',
      projectName: 'P0-1 接线工程',
      editorProjectId: null,
      baseVersionId: null,
      resourceRevision: '1',
    },
    signal: new AbortController().signal,
    isPlatformImageReference: () => false,
    findSyncedImageForReference: async () => null,
    skyboxCacheDependencies: NO_SKYBOX_CACHE,
  });

  // 1. 首次 DIST 打包：开启默认 P0-1 优化并写入指纹缓存
  const distFirst = await buildDigitalTwinDistPackage({
    projectId: '77',
    publishName: 'P0-1 首次发布',
    sceneContent: sourcePackage.entrySceneContent,
    sourceResourceFiles: sourcePackage.resourceFiles,
    sourceAssetContext: sourcePackage.sourceAssetContext,
    outputRoot: path.join(root, 'dist-first'),
    signal: new AbortController().signal,
    assetOptimization: { cacheRootDir },
  });

  assert.equal(distFirst.assetOptimization?.enabled, true);
  assert.equal(distFirst.assetOptimization?.optimizedCount, 1);
  assert.ok((distFirst.assetOptimization?.savedBytes ?? 0) > 0, '无损优化应真实缩小 DIST GLB 体积');
  assert.deepEqual(distFirst.warnings, [], '正常优化不得污染 warnings 列表');

  // SOURCE 原文件必须纹丝不动
  const sourceAfterBytes = await readFile(modelPath);
  assert.equal(sha256(sourceAfterBytes), sourceGlbSha256, 'DIST 优化严禁改写 SOURCE 源文件');

  // 校验 DIST ZIP 内 GLB、asset-manifest.json、release-cache-manifest.json 三方字节与 SHA-256 100% 一致
  await assertJavaZipInputStreamCompatible(distFirst.filePath);
  const firstZip = await unzipper.Open.file(distFirst.filePath);
  const firstEntries = new Map(
    await Promise.all(
      firstZip.files
        .filter((entry) => entry.type === 'File')
        .map(async (entry) => [entry.path.replace(/\\/g, '/'), await entry.buffer()] as const),
    ),
  );
  const glbKey = [...firstEntries.keys()].find((key) => key.endsWith('/unit.glb'));
  assert.ok(glbKey, 'DIST ZIP 应包含优化后的 unit.glb');
  const optimizedGlbBytes = firstEntries.get(glbKey!)!;
  const optimizedGlbSha256 = sha256(optimizedGlbBytes);
  assert.ok(optimizedGlbBytes.length < sourceGlb.length, 'DIST 内的 GLB 体积应严格小于源文件');

  const assetManifest = JSON.parse(firstEntries.get('project/asset-manifest.json')!.toString('utf8')) as {
    assets: Array<{ path: string; size: number; sha256: string }>;
  };
  const assetManifestGlb = assetManifest.assets.find((item) => item.path.endsWith('/unit.glb'));
  assert.ok(assetManifestGlb, 'asset-manifest.json 应登记 unit.glb');
  assert.equal(assetManifestGlb!.size, optimizedGlbBytes.length, 'asset-manifest.json size 必须同步更新为优化后字节数');
  assert.equal(assetManifestGlb!.sha256, optimizedGlbSha256, 'asset-manifest.json sha256 必须同步更新为优化后哈希');

  const releaseManifest = JSON.parse(firstEntries.get('release-cache-manifest.json')!.toString('utf8')) as {
    files: Array<{ path: string; size: number; sha256: string }>;
  };
  const releaseManifestGlb = releaseManifest.files.find((item) => decodeURIComponent(item.path) === glbKey);
  assert.ok(releaseManifestGlb, 'release-cache-manifest.json 应登记 unit.glb');
  assert.equal(releaseManifestGlb!.size, optimizedGlbBytes.length);
  assert.equal(releaseManifestGlb!.sha256, optimizedGlbSha256);

  // 2. 二次 DIST 打包：命中 SHA-256 指纹缓存，毫秒级复用且输出字节完全一致
  const distSecond = await buildDigitalTwinDistPackage({
    projectId: '77',
    publishName: 'P0-1 缓存命中发布',
    sceneContent: sourcePackage.entrySceneContent,
    sourceResourceFiles: sourcePackage.resourceFiles,
    sourceAssetContext: sourcePackage.sourceAssetContext,
    outputRoot: path.join(root, 'dist-second'),
    signal: new AbortController().signal,
    assetOptimization: { cacheRootDir },
  });
  assert.equal(distSecond.assetOptimization?.cacheHitCount, 1);
  assert.equal(distSecond.assetOptimization?.optimizedCount, 0);
  await assertJavaZipInputStreamCompatible(distSecond.filePath);
  const secondZip = await unzipper.Open.file(distSecond.filePath);
  const secondGlbEntry = secondZip.files.find((entry) => entry.path.replace(/\\/g, '/') === glbKey);
  assert.ok(secondGlbEntry);
  assert.equal(sha256(await secondGlbEntry!.buffer()), optimizedGlbSha256);

  // 3. 显式关闭（选项开关 & 环境变量开关）用于 A/B 对比，输出保持原字节
  const distDisabledByOption = await buildDigitalTwinDistPackage({
    projectId: '77',
    publishName: 'P0-1 关闭对比-选项',
    sceneContent: sourcePackage.entrySceneContent,
    sourceResourceFiles: sourcePackage.resourceFiles,
    sourceAssetContext: sourcePackage.sourceAssetContext,
    outputRoot: path.join(root, 'dist-disabled-option'),
    signal: new AbortController().signal,
    assetOptimization: { enabled: false, cacheRootDir },
  });
  assert.equal(distDisabledByOption.assetOptimization?.enabled, false);
  await assertJavaZipInputStreamCompatible(distDisabledByOption.filePath);
  const disabledZip = await unzipper.Open.file(distDisabledByOption.filePath);
  const disabledGlbEntry = disabledZip.files.find((entry) => entry.path.replace(/\\/g, '/') === glbKey);
  assert.ok(disabledGlbEntry);
  assert.equal(sha256(await disabledGlbEntry!.buffer()), sourceGlbSha256, '显式关闭优化时应保留源 GLB 字节');

  const previousToggle = process.env.ZENDING_DIST_ASSET_OPTIMIZATION;
  process.env.ZENDING_DIST_ASSET_OPTIMIZATION = '0';
  try {
    const distDisabledByEnv = await buildDigitalTwinDistPackage({
      projectId: '77',
      publishName: 'P0-1 关闭对比-环境变量',
      sceneContent: sourcePackage.entrySceneContent,
      sourceResourceFiles: sourcePackage.resourceFiles,
      sourceAssetContext: sourcePackage.sourceAssetContext,
      outputRoot: path.join(root, 'dist-disabled-env'),
      signal: new AbortController().signal,
      assetOptimization: { cacheRootDir },
    });
    assert.equal(distDisabledByEnv.assetOptimization?.enabled, false);
    await assertJavaZipInputStreamCompatible(distDisabledByEnv.filePath);
  } finally {
    if (previousToggle === undefined) delete process.env.ZENDING_DIST_ASSET_OPTIMIZATION;
    else process.env.ZENDING_DIST_ASSET_OPTIMIZATION = previousToggle;
  }
});

test('archiveDirectoryWithSha256 流式 ZIP 回归：>4 MiB 大文件 STORED、0 字节、UTF-8 路径、空/隐藏目录、取消与 EEXIST 保护', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-streaming-zip-regression-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const staging = path.join(root, 'staging');
  await Promise.all([
    mkdir(path.join(staging, '资源'), { recursive: true }),
    mkdir(path.join(staging, '.babylon-editor'), { recursive: true }),
    mkdir(path.join(staging, 'empty-dir'), { recursive: true }),
  ]);

  // 构造 > 4 MiB（5 MiB）的确定性高熵 .png 载荷以覆盖两遍流式 STORED 写入分支
  const fiveMiB = 5 * 1024 * 1024;
  const largePng = Buffer.allocUnsafe(fiveMiB);
  largePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  for (let i = 8; i < fiveMiB; i += 1) {
    largePng[i] = (i * 131 + (i >>> 8) * 17) & 0xff;
  }
  const utf8Json = JSON.stringify({ name: '诺力五期-AGV', items: ['货架', '涂装线'] });
  const utf8Png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6]);
  const manifestJson = '{"schema":"zending.digital-twin-source"}';

  await Promise.all([
    writeFile(path.join(staging, 'large.png'), largePng),
    writeFile(path.join(staging, 'empty.png'), Buffer.alloc(0)),
    writeFile(path.join(staging, 'empty.txt'), Buffer.alloc(0)),
    writeFile(path.join(staging, '资源', '贴图.png'), utf8Png),
    writeFile(path.join(staging, '资源', '配置.json'), utf8Json, 'utf8'),
    writeFile(path.join(staging, '.babylon-editor', 'manifest.json'), manifestJson, 'utf8'),
  ]);

  const zipPath = path.join(root, 'regression.zip');
  const archived = await archiveDirectoryWithSha256(staging, zipPath, new AbortController().signal, {
    abortMessage: 'aborted',
    throwIfAborted: (s) => s.throwIfAborted(),
  });
  const rawZip = await readFile(zipPath);
  assert.equal(archived.bytes, rawZip.byteLength);
  assert.equal(archived.sha256, sha256(rawZip));

  const lfhMap = await assertJavaZipInputStreamCompatible(zipPath);
  // 校验所有目录、STORED 文件与 UTF-8 标志
  assert.equal(lfhMap.get('empty-dir/')?.method, 0);
  assert.equal((lfhMap.get('empty-dir/')!.flags & 0x0008), 0);
  assert.equal(lfhMap.get('.babylon-editor/')?.method, 0);
  assert.equal((lfhMap.get('.babylon-editor/')!.flags & 0x0008), 0);
  assert.equal(lfhMap.get('large.png')?.method, 0);
  assert.equal((lfhMap.get('large.png')!.flags & 0x0008), 0);
  assert.equal(lfhMap.get('large.png')?.uncompressedSize, BigInt(fiveMiB));
  assert.equal(lfhMap.get('empty.png')?.method, 0);
  assert.equal((lfhMap.get('empty.png')!.flags & 0x0008), 0);
  assert.equal(lfhMap.get('empty.png')?.uncompressedSize, 0n);
  assert.equal(lfhMap.get('empty.txt')?.method, 8);
  assert.equal(lfhMap.get('资源/贴图.png')?.method, 0);
  assert.equal((lfhMap.get('资源/贴图.png')!.flags & 0x0800), 0x0800, 'UTF-8 文件名必须设置 bit 11');
  assert.equal((lfhMap.get('资源/贴图.png')!.flags & 0x0008), 0);
  assert.equal(lfhMap.get('资源/配置.json')?.method, 8);
  assert.equal((lfhMap.get('资源/配置.json')!.flags & 0x0800), 0x0800, 'UTF-8 文件名必须设置 bit 11');
  assert.equal(lfhMap.get('.babylon-editor/manifest.json')?.method, 8);

  const zip = await unzipper.Open.file(zipPath);
  const byPath = new Map(zip.files.map((entry) => [entry.path.replace(/\\/g, '/'), entry]));
  assert.deepEqual(await byPath.get('large.png')!.buffer(), largePng);
  assert.deepEqual(await byPath.get('empty.png')!.buffer(), Buffer.alloc(0));
  assert.deepEqual(await byPath.get('empty.txt')!.buffer(), Buffer.alloc(0));
  assert.deepEqual(await byPath.get('资源/贴图.png')!.buffer(), utf8Png);
  assert.equal((await byPath.get('资源/配置.json')!.buffer()).toString('utf8'), utf8Json);
  assert.equal((await byPath.get('.babylon-editor/manifest.json')!.buffer()).toString('utf8'), manifestJson);
  assert.equal(byPath.get('empty-dir/')!.type, 'Directory');

  // 预先取消 AbortSignal：抛 AbortError 且不创建文件
  const preAbortedPath = path.join(root, 'pre-aborted.zip');
  const preAbort = new AbortController();
  preAbort.abort();
  await assert.rejects(
    archiveDirectoryWithSha256(staging, preAbortedPath, preAbort.signal, {
      abortMessage: '已取消归档',
      throwIfAborted: (s) => s.throwIfAborted(),
    }),
    { name: 'AbortError' },
  );
  await assert.rejects(readFile(preAbortedPath), { code: 'ENOENT' });

  // 中途取消 AbortSignal：抛 AbortError 且清理残缺 ZIP
  const midAbortedPath = path.join(root, 'mid-aborted.zip');
  const midAbort = new AbortController();
  await assert.rejects(
    archiveDirectoryWithSha256(staging, midAbortedPath, midAbort.signal, {
      abortMessage: '中途取消归档',
      throwIfAborted: (s) => s.throwIfAborted(),
      entryTransform: (entry) => {
        if (entry.name === 'large.png') midAbort.abort();
        return entry;
      },
    }),
    { name: 'AbortError' },
  );
  await assert.rejects(readFile(midAbortedPath), { code: 'ENOENT' });

  // 目标文件已存在时拒绝覆盖（EEXIST），且绝不误删已有文件
  const existingPath = path.join(root, 'existing.zip');
  await writeFile(existingPath, 'keep-existing-content', 'utf8');
  await assert.rejects(
    archiveDirectoryWithSha256(staging, existingPath, new AbortController().signal, {
      abortMessage: 'aborted',
      throwIfAborted: (s) => s.throwIfAborted(),
    }),
    { code: 'EEXIST' },
  );
  assert.equal(await readFile(existingPath, 'utf8'), 'keep-existing-content');
});
