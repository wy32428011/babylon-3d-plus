import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import * as decoder from '@babylonjs/ktx2decoder';
import { KhronosTextureContainer2 } from '@babylonjs/core/Misc/khronosTextureContainer2.js';
import { DracoCompression } from '@babylonjs/core/Meshes/Compression/dracoCompression.js';
import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
import { MeshoptCompression } from '@babylonjs/core/Meshes/Compression/meshoptCompression.js';
import { BasisToolsOptions } from '@babylonjs/core/Misc/basis.js';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

const localEntries = [
  ['LiteTranscoder_UASTC_ASTC', 'WasmModuleURL', 'uastc_astc.wasm'],
  ['LiteTranscoder_UASTC_BC7', 'WasmModuleURL', 'uastc_bc7.wasm'],
  ['LiteTranscoder_UASTC_RGBA_UNORM', 'WasmModuleURL', 'uastc_rgba8_unorm_v2.wasm'],
  ['LiteTranscoder_UASTC_RGBA_SRGB', 'WasmModuleURL', 'uastc_rgba8_srgb_v2.wasm'],
  ['LiteTranscoder_UASTC_R8_UNORM', 'WasmModuleURL', 'uastc_r8_unorm.wasm'],
  ['LiteTranscoder_UASTC_RG8_UNORM', 'WasmModuleURL', 'uastc_rg8_unorm.wasm'],
  ['MSCTranscoder', 'JSModuleURL', 'msc_basis_transcoder.js'],
  ['MSCTranscoder', 'WasmModuleURL', 'msc_basis_transcoder.wasm'],
  ['ZSTDDecoder', 'WasmModuleURL', 'zstddec.wasm'],
];

const bundledDecoderFiles = [
  'draco/draco_wasm_wrapper_gltf.js',
  'draco/draco_decoder_gltf.wasm',
  'draco/draco_decoder_gltf.js',
  'meshopt/meshopt_decoder.js',
  'basis/basis_transcoder.js',
  'basis/basis_transcoder.wasm',
  ...localEntries.map(([, , file]) => `ktx2/${file}`),
];

function snapshotGlobals() {
  return {
    savedKtx2: localEntries.map(([name, key]) => [name, key, decoder[name][key]]),
    previousWindow: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    previousModule: Object.getOwnPropertyDescriptor(globalThis, 'KTX2DECODER'),
    previousConfig: KhronosTextureContainer2.URLConfig,
    previousWorkers: KhronosTextureContainer2.DefaultNumWorkers,
    previousDraco: DracoCompression.Configuration,
    previousMeshopt: MeshoptCompression.Configuration,
    previousBasisJs: BasisToolsOptions.JSModuleURL,
    previousBasisWasm: BasisToolsOptions.WasmModuleURL,
  };
}

function restoreGlobals(snapshot) {
  for (const [name, key, value] of snapshot.savedKtx2) decoder[name][key] = value;
  KhronosTextureContainer2.URLConfig = snapshot.previousConfig;
  KhronosTextureContainer2.DefaultNumWorkers = snapshot.previousWorkers;
  DracoCompression.Configuration = snapshot.previousDraco;
  MeshoptCompression.Configuration = snapshot.previousMeshopt;
  BasisToolsOptions.JSModuleURL = snapshot.previousBasisJs;
  BasisToolsOptions.WasmModuleURL = snapshot.previousBasisWasm;
  DracoDecoder.ResetDefault(true);
  DracoCompression.ResetDefault(true);
  if (snapshot.previousWindow) Object.defineProperty(globalThis, 'window', snapshot.previousWindow);
  else delete globalThis.window;
  if (snapshot.previousModule) Object.defineProperty(globalThis, 'KTX2DECODER', snapshot.previousModule);
  else delete globalThis.KTX2DECODER;
}

for (const href of [
  'http://127.0.0.1:5173/index.html',
  'https://viewer.example.test/sub/scene/index.html',
  'file:///C:/offline/%E5%85%89%E7%85%A7%20%23%25/index.html',
]) {
  test(`本地解码器全量配置零CDN并保持Draco懒加载：${new URL(href).protocol}`, async (context) => {
    const snapshot = snapshotGlobals();
    const modules = await createP4SsrTestModules(['/src/runtime/babylon/localDecoderConfiguration.ts']);
    context.after(async () => {
      restoreGlobals(snapshot);
      await modules.close();
    });
    DracoDecoder.ResetDefault(true);
    DracoCompression.ResetDefault(true);
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: new URL(href) } });
    // 恢复为远程默认值，确保不是前一用例留下的配置让测试偶然通过。
    for (const [name, key, file] of localEntries) decoder[name][key] = `https://cdn.invalid.test/${file}`;
    const { configureLocalBabylonDecoders } = await modules.ssrLoadModule('/src/runtime/babylon/localDecoderConfiguration.ts');
    configureLocalBabylonDecoders();

    const rootBase = new URL(href).protocol === 'file:'
      ? new URL('./babylon-decoders/', href)
      : new URL('/babylon-decoders/', href);

    assert.equal(DracoDecoder.DefaultConfiguration.wasmUrl, new URL('draco/draco_wasm_wrapper_gltf.js', rootBase).href);
    assert.equal(DracoDecoder.DefaultConfiguration.wasmBinaryUrl, new URL('draco/draco_decoder_gltf.wasm', rootBase).href);
    assert.equal(DracoDecoder.DefaultConfiguration.fallbackUrl, new URL('draco/draco_decoder_gltf.js', rootBase).href);
    assert.deepEqual(DracoCompression.Configuration.decoder, DracoDecoder.DefaultConfiguration);
    assert.equal(DracoDecoder.DefaultConfiguration.numWorkers, undefined, '保持原生多线程 Worker 策略，由 file:// 集成测试实证');
    assert.equal(MeshoptCompression.Configuration.decoder.url, new URL('meshopt/meshopt_decoder.js', rootBase).href);
    assert.equal(BasisToolsOptions.JSModuleURL, new URL('basis/basis_transcoder.js', rootBase).href);
    assert.equal(BasisToolsOptions.WasmModuleURL, new URL('basis/basis_transcoder.wasm', rootBase).href);

    assert.equal(globalThis.KTX2DECODER.KTX2Decoder, decoder.KTX2Decoder);
    const ktx2Base = new URL('ktx2/', rootBase);
    for (const [name, key, file] of localEntries) {
      assert.equal(decoder[name][key], new URL(file, ktx2Base).href, `${name}.${key}`);
    }

    const configuredUrls = [
      DracoDecoder.DefaultConfiguration.wasmUrl,
      DracoDecoder.DefaultConfiguration.wasmBinaryUrl,
      DracoDecoder.DefaultConfiguration.fallbackUrl,
      MeshoptCompression.Configuration.decoder.url,
      BasisToolsOptions.JSModuleURL,
      BasisToolsOptions.WasmModuleURL,
      ...localEntries.map(([name, key]) => decoder[name][key]),
    ];
    for (const url of configuredUrls) {
      assert.equal(url.includes('cdn.babylonjs.com'), false, `不应回退外网 CDN: ${url}`);
      assert.equal(url.includes('cdn.invalid.test'), false, `不应残留远程地址: ${url}`);
    }

    assert.equal(DracoDecoder._Default, null, '仅配置本地路径不应提前实例化 DracoDecoder.Default');
    assert.equal(DracoCompression._Default, null, '仅配置本地路径不应提前实例化 DracoCompression.Default');

    const actualUrls = localEntries.map(([name, key]) => decoder[name][key]);
    configureLocalBabylonDecoders();
    assert.deepEqual(localEntries.map(([name, key]) => decoder[name][key]), actualUrls, '重复配置保持同一套本地地址');
    assert.equal(KhronosTextureContainer2.DefaultNumWorkers, 0, '本用例不提前启用尚未完成缓存兼容的原生pool');
  });
}

test('warmupLocalBabylonDecoders 按需仅预热 DracoDecoder.Default 且不触发 DracoCompression.Default', async (context) => {
  const snapshot = snapshotGlobals();
  const originalDracoDefault = Object.getOwnPropertyDescriptor(DracoDecoder, 'Default');
  const originalCompressionDefault = Object.getOwnPropertyDescriptor(DracoCompression, 'Default');
  const modules = await createP4SsrTestModules(['/src/runtime/babylon/localDecoderConfiguration.ts']);
  context.after(async () => {
    if (originalDracoDefault) Object.defineProperty(DracoDecoder, 'Default', originalDracoDefault);
    if (originalCompressionDefault) Object.defineProperty(DracoCompression, 'Default', originalCompressionDefault);
    restoreGlobals(snapshot);
    await modules.close();
  });

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: new URL('https://viewer.example.test/scene/index.html') },
  });
  let dracoDecoderWarmups = 0;
  let dracoCompressionTouches = 0;
  Object.defineProperty(DracoDecoder, 'Default', {
    configurable: true,
    get() {
      return {
        async whenReadyAsync() {
          dracoDecoderWarmups += 1;
        },
      };
    },
  });
  Object.defineProperty(DracoCompression, 'Default', {
    configurable: true,
    get() {
      dracoCompressionTouches += 1;
      throw new Error('不应预热未使用的 DracoCompression.Default');
    },
  });

  const { warmupLocalBabylonDecoders } = await modules.ssrLoadModule('/src/runtime/babylon/localDecoderConfiguration.ts');
  await warmupLocalBabylonDecoders();
  await warmupLocalBabylonDecoders();
  assert.equal(dracoDecoderWarmups, 1, '重复按需预热复用同一 Promise');
  assert.equal(dracoCompressionTouches, 0, '不应触达 DracoCompression.Default');
});

test('随仓离线解码器资产完整存在且参数化工作台独立入口显式配置本地解码器', async () => {
  for (const relativeFile of bundledDecoderFiles) {
    const fullPath = path.resolve('public/babylon-decoders', relativeFile);
    assert.equal(existsSync(fullPath), true, `缺少随仓离线解码器文件: ${relativeFile}`);
  }
  const viewportSource = await readFile(path.resolve('src/editor/authoring/viewport.ts'), 'utf8');
  assert.match(viewportSource, /import\s*\{\s*configureLocalBabylonDecoders\s*\}\s*from\s*'[^']*localDecoderConfiguration'/);
  assert.match(viewportSource, /configureLocalBabylonDecoders\(\)/);
});
