import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** 使用仓库内置 Draco WASM 编码器构造最小合法 KHR_draco_mesh_compression GLB 夹具，不依赖真实工程资产。 */
async function createDracoQuadGlbFixture() {
  const wrapperPath = path.join(repoRoot, 'node_modules/@babylonjs/core/assets/Draco/draco_encoder_wasm_wrapper.js');
  const wasmPath = path.join(repoRoot, 'node_modules/@babylonjs/core/assets/Draco/draco_encoder.wasm');
  const [wrapperSource, wasmBytes] = await Promise.all([readFile(wrapperPath, 'utf8'), readFile(wasmPath)]);

  const sandbox = {
    WebAssembly,
    Int8Array,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Float32Array,
    ArrayBuffer,
    DataView,
    Math,
    console,
    setTimeout,
    clearTimeout,
    performance,
  };
  sandbox.self = sandbox;
  vm.runInNewContext(wrapperSource, sandbox);
  const encoderModule = await sandbox.DracoEncoderModule({
    wasmBinary: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
  });

  const encoder = new encoderModule.Encoder();
  const builder = new encoderModule.MeshBuilder();
  const mesh = new encoderModule.Mesh();
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const indices = new Uint16Array([0, 1, 2, 2, 1, 3]);
  builder.AddFacesToMesh(mesh, 2, indices);
  const positionId = builder.AddFloatAttribute(mesh, encoderModule.POSITION, 4, 3, positions);
  encoder.SetAttributeQuantization(encoderModule.POSITION, 14);
  encoder.SetEncodingMethod(encoderModule.MESH_EDGEBREAKER_ENCODING);
  encoder.SetSpeedOptions(5, 5);
  const encoded = new encoderModule.DracoInt8Array();
  const encodedLength = encoder.EncodeMeshToDracoBuffer(mesh, encoded);
  assert.ok(encodedLength > 0, 'Draco 夹具编码失败');
  const dracoBytes = Buffer.alloc(encodedLength);
  for (let index = 0; index < encodedLength; index += 1) {
    dracoBytes[index] = encoded.GetValue(index) & 0xff;
  }
  encoderModule.destroy(encoded);
  encoderModule.destroy(mesh);
  encoderModule.destroy(builder);
  encoderModule.destroy(encoder);

  const align4 = (size) => Math.ceil(size / 4) * 4;
  const binaryLength = align4(dracoBytes.length);
  const binaryChunk = Buffer.alloc(binaryLength);
  dracoBytes.copy(binaryChunk, 0);

  const gltfJson = {
    asset: { version: '2.0', generator: 'local-draco-file-protocol-fixture' },
    extensionsUsed: ['KHR_draco_mesh_compression'],
    extensionsRequired: ['KHR_draco_mesh_compression'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'DracoQuad' }],
    meshes: [
      {
        name: 'DracoQuad',
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            mode: 4,
            extensions: {
              KHR_draco_mesh_compression: {
                bufferView: 0,
                attributes: { POSITION: positionId },
              },
            },
          },
        ],
      },
    ],
    accessors: [
      { componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { componentType: 5123, count: 6, type: 'SCALAR' },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: dracoBytes.length }],
    buffers: [{ byteLength: dracoBytes.length }],
  };
  const jsonBytes = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jsonLength = align4(jsonBytes.length);
  const glb = Buffer.alloc(20 + jsonLength + 8 + binaryLength);
  glb.write('glTF', 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(jsonLength, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  glb.fill(0x20, 20, 20 + jsonLength);
  jsonBytes.copy(glb, 20);
  glb.writeUInt32LE(binaryLength, 20 + jsonLength);
  glb.writeUInt32LE(0x004e4942, 24 + jsonLength);
  binaryChunk.copy(glb, 28 + jsonLength);
  return glb;
}

async function copyDracoDecoderAssets(siteRoot) {
  const targetDir = path.join(siteRoot, 'babylon-decoders', 'draco');
  await mkdir(targetDir, { recursive: true });
  for (const fileName of ['draco_wasm_wrapper_gltf.js', 'draco_decoder_gltf.wasm', 'draco_decoder_gltf.js']) {
    await copyFile(
      path.join(repoRoot, 'public/babylon-decoders/draco', fileName),
      path.join(targetDir, fileName),
    );
  }
}

async function run() {
  const glbBase64 = (await createDracoQuadGlbFixture()).toString('base64');
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'zending-draco-file-protocol-'));
  try {
    // 故意使用含中文、空格与 # 的目录验证 Electron file:// URL 编码与解码兼容性。
    const siteRoot = path.join(tempRoot, '离线 目录 #1');
    await copyDracoDecoderAssets(siteRoot);

    const virtualEntryId = path.join(repoRoot, '__virtual_local_draco_file_probe__.ts').replaceAll('\\', '/');
    const entrySource = `
      let workerCreations = 0;
      const NativeWorker = globalThis.Worker;
      globalThis.Worker = class extends NativeWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          workerCreations += 1;
          super(url, options);
        }
      };

      import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
      import { Scene } from '@babylonjs/core/scene.js';
      import { ImportMeshAsync } from '@babylonjs/core/Loading/sceneLoader.js';
      import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
      import { DracoCompression } from '@babylonjs/core/Meshes/Compression/dracoCompression.js';
      import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
      import './src/runtime/babylon/babylonGltfLoader.ts';
      import {
        configureLocalBabylonDecoders,
        warmupLocalBabylonDecoders,
      } from './src/runtime/babylon/localDecoderConfiguration.ts';

      const mode = new URLSearchParams(globalThis.location.search).get('mode') ?? 'decode-worker';
      const glbBytes = Uint8Array.from(atob(${JSON.stringify(glbBase64)}), (char) => char.charCodeAt(0));

      (async () => {
        try {
          configureLocalBabylonDecoders();
          if (mode === 'lazy-no-draco') {
            (globalThis as Record<string, unknown>).__DRACO_FILE_RESULT__ = {
              ok: true,
              mode,
              protocol: globalThis.location.protocol,
              workerCreations,
              dracoDecoderInitialized: Boolean((DracoDecoder as unknown as { _Default?: unknown })._Default),
              dracoCompressionInitialized: Boolean((DracoCompression as unknown as { _Default?: unknown })._Default),
              wasmUrl: DracoDecoder.DefaultConfiguration.wasmUrl,
              wasmBinaryUrl: DracoDecoder.DefaultConfiguration.wasmBinaryUrl,
            };
            return;
          }

          if (mode === 'warmup-and-main-thread') {
            await warmupLocalBabylonDecoders();
            const warmedDecoder = Boolean((DracoDecoder as unknown as { _Default?: unknown })._Default);
            const warmedCompression = Boolean((DracoCompression as unknown as { _Default?: unknown })._Default);
            DracoDecoder.ResetDefault();
            DracoCompression.Configuration = {
              decoder: { ...DracoDecoder.DefaultConfiguration, numWorkers: 0 },
            };
            const engine = new NullEngine();
            const scene = new Scene(engine);
            try {
              const loaded = await ImportMeshAsync(glbBytes, scene, { pluginExtension: '.glb' });
              const mesh = loaded.meshes.find((item) => item.getTotalVertices() > 0);
              (globalThis as Record<string, unknown>).__DRACO_FILE_RESULT__ = {
                ok: true,
                mode,
                protocol: globalThis.location.protocol,
                warmedDecoder,
                warmedCompression,
                hasMainModule: Boolean((DracoDecoder.Default as unknown as { _modulePromise?: unknown })._modulePromise),
                vertices: mesh?.getTotalVertices() ?? 0,
                indices: mesh?.getTotalIndices() ?? 0,
                positions: Array.from(mesh?.getVerticesData(VertexBuffer.PositionKind) ?? []),
              };
            } finally {
              scene.dispose();
              engine.dispose();
            }
            return;
          }

          const engine = new NullEngine();
          const scene = new Scene(engine);
          try {
            const loaded = await ImportMeshAsync(glbBytes, scene, { pluginExtension: '.glb' });
            const mesh = loaded.meshes.find((item) => item.getTotalVertices() > 0);
            (globalThis as Record<string, unknown>).__DRACO_FILE_RESULT__ = {
              ok: true,
              mode,
              protocol: globalThis.location.protocol,
              workerCreations,
              hasWorkerPool: Boolean((DracoDecoder.Default as unknown as { _workerPoolPromise?: unknown })._workerPoolPromise),
              dracoCompressionInitialized: Boolean((DracoCompression as unknown as { _Default?: unknown })._Default),
              vertices: mesh?.getTotalVertices() ?? 0,
              indices: mesh?.getTotalIndices() ?? 0,
              positions: Array.from(mesh?.getVerticesData(VertexBuffer.PositionKind) ?? []),
              wasmUrl: DracoDecoder.DefaultConfiguration.wasmUrl,
            };
          } finally {
            scene.dispose();
            engine.dispose();
          }
        } catch (error) {
          (globalThis as Record<string, unknown>).__DRACO_FILE_RESULT__ = {
            ok: false,
            mode,
            protocol: globalThis.location.protocol,
            error: error instanceof Error ? (error.stack ?? error.message) : String(error),
          };
        }
      })();
    `;

    await build({
      root: repoRoot,
      configFile: false,
      base: './',
      publicDir: false,
      logLevel: 'error',
      plugins: [
        {
          name: 'virtual-local-draco-file-probe',
          resolveId(id) {
            return id === virtualEntryId ? virtualEntryId : null;
          },
          load(id) {
            return id === virtualEntryId ? entrySource : null;
          },
        },
      ],
      build: {
        outDir: siteRoot,
        emptyOutDir: false,
        rolldownOptions: {
          input: virtualEntryId,
          output: { entryFileNames: 'probe.js', format: 'es' },
        },
      },
    });

    const htmlPath = path.join(siteRoot, 'index.html');
    await writeFile(htmlPath, '<!doctype html><html><body><script type="module" src="./probe.js"></script></body></html>', 'utf8');

    const mainScriptPath = path.join(tempRoot, 'electron-main.mjs');
    const userDataDir = path.join(tempRoot, 'user-data');
    await writeFile(
      mainScriptPath,
      `
        import { app, BrowserWindow, session } from 'electron';
        app.setPath('userData', ${JSON.stringify(userDataDir)});
        app.on('window-all-closed', () => {});
        const blockedExternalRequests = [];
        const fileRequests = [];
        app.whenReady().then(async () => {
          try {
            session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
              if (/^https?:\\/\\//i.test(details.url)) {
                blockedExternalRequests.push(details.url);
                callback({ cancel: true });
                return;
              }
              if (details.url.startsWith('file://')) fileRequests.push(details.url);
              callback({});
            });
            const cases = [];
            for (const mode of ['lazy-no-draco', 'decode-worker', 'warmup-and-main-thread']) {
              const beforeFileCount = fileRequests.length;
              const win = new BrowserWindow({
                show: false,
                webPreferences: {
                  contextIsolation: true,
                  nodeIntegration: false,
                  sandbox: true,
                  webSecurity: true,
                },
              });
              const consoleErrors = [];
              win.webContents.on('console-message', (event) => {
                if (event.level === 'error') consoleErrors.push(event.message);
              });
              await win.loadFile(${JSON.stringify(htmlPath)}, { query: { mode } });
              const started = Date.now();
              let result = null;
              while (Date.now() - started < 15000) {
                result = await win.webContents.executeJavaScript('globalThis.__DRACO_FILE_RESULT__');
                if (result) break;
                await new Promise((resolve) => setTimeout(resolve, 100));
              }
              cases.push({
                mode,
                result,
                consoleErrors,
                fileRequests: fileRequests.slice(beforeFileCount),
              });
              win.destroy();
            }
            console.log('DRACO_FILE_PROTOCOL_RESULT=' + JSON.stringify({ cases, blockedExternalRequests }));
          } catch (error) {
            console.error(error);
            process.exitCode = 1;
          } finally {
            app.quit();
          }
        });
      `,
      'utf8',
    );

    const electronBinary = path.join(repoRoot, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
    const output = await new Promise((resolve, reject) => {
      const child = spawn(electronBinary, [mainScriptPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout, stderr }));
    });

    assert.equal(output.code, 0, `Electron 进程退出码异常(${output.code}): ${output.stderr}`);
    const marker = 'DRACO_FILE_PROTOCOL_RESULT=';
    const markerIndex = output.stdout.indexOf(marker);
    assert.notEqual(markerIndex, -1, `未收到 Electron 实测输出: ${output.stdout}\n${output.stderr}`);
    const payload = JSON.parse(output.stdout.slice(markerIndex + marker.length).trim());

    assert.deepEqual(payload.blockedExternalRequests, [], '离线 Electron file:// 流程绝不允许发起外网 HTTP(S) 请求');
    const byMode = new Map(payload.cases.map((entry) => [entry.mode, entry]));

    const lazy = byMode.get('lazy-no-draco');
    assert.ok(lazy?.result?.ok, `lazy-no-draco 失败: ${JSON.stringify(lazy)}`);
    assert.equal(lazy.result.protocol, 'file:');
    assert.equal(lazy.result.workerCreations, 0, '非 Draco 场景不应启动 Worker');
    assert.equal(lazy.result.dracoDecoderInitialized, false, '非 Draco 场景不应提前实例化 DracoDecoder.Default');
    assert.equal(lazy.result.dracoCompressionInitialized, false, '非 Draco 场景不应提前实例化 DracoCompression.Default');
    assert.equal(
      lazy.fileRequests.some((url) => url.includes('draco_decoder_gltf.wasm')),
      false,
      '非 Draco 场景不应预加载 draco_decoder_gltf.wasm',
    );
    assert.deepEqual(lazy.consoleErrors, []);

    const workerCase = byMode.get('decode-worker');
    assert.ok(workerCase?.result?.ok, `decode-worker 失败: ${JSON.stringify(workerCase)}`);
    assert.equal(workerCase.result.protocol, 'file:');
    assert.ok(workerCase.result.workerCreations >= 1, 'file:// 下应通过本地 Worker 完成 Draco 解码');
    assert.equal(workerCase.result.hasWorkerPool, true);
    assert.equal(workerCase.result.dracoCompressionInitialized, false);
    assert.equal(workerCase.result.vertices, 4);
    assert.equal(workerCase.result.indices, 6);
    assert.equal(workerCase.result.positions.length, 12);
    assert.ok(
      workerCase.fileRequests.some((url) => url.startsWith('file://') && url.endsWith('/babylon-decoders/draco/draco_decoder_gltf.wasm')),
      '应从本地 file:// 路径加载 draco_decoder_gltf.wasm',
    );
    assert.deepEqual(workerCase.consoleErrors, []);

    const warmupMain = byMode.get('warmup-and-main-thread');
    assert.ok(warmupMain?.result?.ok, `warmup-and-main-thread 失败: ${JSON.stringify(warmupMain)}`);
    assert.equal(warmupMain.result.warmedDecoder, true, 'warmupLocalBabylonDecoders 应预热 DracoDecoder.Default');
    assert.equal(warmupMain.result.warmedCompression, false, 'warmupLocalBabylonDecoders 不应触达 DracoCompression.Default');
    assert.equal(warmupMain.result.hasMainModule, true, 'numWorkers=0 回退路径应使用主线程解码器');
    assert.equal(warmupMain.result.vertices, 4);
    assert.equal(warmupMain.result.indices, 6);
    assert.deepEqual(warmupMain.consoleErrors, []);

    console.log(JSON.stringify({
      status: 'PASS',
      blockedExternalRequests: payload.blockedExternalRequests.length,
      lazyWorkerCreations: lazy.result.workerCreations,
      decodeWorkerCreations: workerCase.result.workerCreations,
      decodedVertices: workerCase.result.vertices,
      decodedIndices: workerCase.result.indices,
      mainThreadFallbackOk: warmupMain.result.hasMainModule,
    }));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

await run();
