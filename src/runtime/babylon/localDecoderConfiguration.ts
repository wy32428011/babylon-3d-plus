import { BasisToolsOptions } from '@babylonjs/core/Misc/basis.js';
import { DracoCompression } from '@babylonjs/core/Meshes/Compression/dracoCompression.js';
import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
import { MeshoptCompression } from '@babylonjs/core/Meshes/Compression/meshoptCompression.js';
import { KhronosTextureContainer2 } from '@babylonjs/core/Misc/khronosTextureContainer2.js';
import * as KTX2DecoderModule from '@babylonjs/ktx2decoder';
import { configureKtx2DecoderModule } from './ktx2DecoderConfiguration';
import { installLocalKtx2WorkerDecoder } from './ktx2WorkerDecoder';

let configured = false;

function hasBrowserWindowLocation(): boolean {
  return typeof window !== 'undefined' && typeof window.location?.href === 'string';
}

function hasBrowserDomHead(): boolean {
  return hasBrowserWindowLocation() && typeof document !== 'undefined' && Boolean(document.head);
}

function resolveDecoderUrl(relativePath: string): string {
  const normalized = relativePath.replace(/^\/+/, '');
  if (typeof window !== 'undefined' && window.location.protocol === 'file:') {
    return new URL(`./babylon-decoders/${normalized}`, window.location.href).toString();
  }
  const baseUrl = import.meta.env.BASE_URL || '/';
  return new URL(`babylon-decoders/${normalized}`, new URL(baseUrl, window.location.href)).toString();
}

/** 把 Babylon 压缩资源解码器固定到随应用打包的本地文件，禁止运行时回退公共 CDN。 */
export function configureLocalBabylonDecoders(): void {
  if (configured || !hasBrowserWindowLocation()) return;
  configured = true;

  // DracoCompression.Configuration.decoder 与 DracoDecoder.DefaultConfiguration 共用同一配置对象；
  // 实测 Electron 42 file://（webSecurity: true）与 Web HTTP(S) 均支持本地 WASM + Worker 解码，保持按需懒加载。
  DracoCompression.Configuration = {
    decoder: {
      wasmUrl: resolveDecoderUrl('draco/draco_wasm_wrapper_gltf.js'),
      wasmBinaryUrl: resolveDecoderUrl('draco/draco_decoder_gltf.wasm'),
      fallbackUrl: resolveDecoderUrl('draco/draco_decoder_gltf.js'),
    },
  };
  MeshoptCompression.Configuration = {
    decoder: { url: resolveDecoderUrl('meshopt/meshopt_decoder.js') },
  };
  BasisToolsOptions.JSModuleURL = resolveDecoderUrl('basis/basis_transcoder.js');
  BasisToolsOptions.WasmModuleURL = resolveDecoderUrl('basis/basis_transcoder.wasm');
  KhronosTextureContainer2.DefaultNumWorkers = 0;
  const ktx2Urls = {
    jsDecoderModule: '',
    wasmUASTCToASTC: resolveDecoderUrl('ktx2/uastc_astc.wasm'),
    wasmUASTCToBC7: resolveDecoderUrl('ktx2/uastc_bc7.wasm'),
    wasmUASTCToRGBA_UNORM: resolveDecoderUrl('ktx2/uastc_rgba8_unorm_v2.wasm'),
    wasmUASTCToRGBA_SRGB: resolveDecoderUrl('ktx2/uastc_rgba8_srgb_v2.wasm'),
    wasmUASTCToR8_UNORM: resolveDecoderUrl('ktx2/uastc_r8_unorm.wasm'),
    wasmUASTCToRG8_UNORM: resolveDecoderUrl('ktx2/uastc_rg8_unorm.wasm'),
    jsMSCTranscoder: resolveDecoderUrl('ktx2/msc_basis_transcoder.js'),
    wasmMSCTranscoder: resolveDecoderUrl('ktx2/msc_basis_transcoder.wasm'),
    wasmZSTDDecoder: resolveDecoderUrl('ktx2/zstddec.wasm'),
  };
  KhronosTextureContainer2.URLConfig = ktx2Urls;
  configureKtx2DecoderModule(KTX2DecoderModule, ktx2Urls);
  installLocalKtx2WorkerDecoder(ktx2Urls);
  (globalThis as typeof globalThis & { KTX2DECODER?: typeof KTX2DecoderModule }).KTX2DECODER = KTX2DecoderModule;
}

let decoderWarmup: Promise<void> | null = null;
let decoderWarmed = false;
let meshoptWarmup: Promise<void> | null = null;
let meshoptWarmed = false;

export type LocalBabylonDecoderWarmupOptions = {
  /** 是否在真实浏览器 DOM 环境下同步预热本地 Meshopt 解码器（默认 false，保持 Draco 单独预热契约）。 */
  includeMeshopt?: boolean;
};

/** 读取本地解码器配置与预热状态快照（仅只读诊断，不触发任何懒初始化）。 */
export function getLocalBabylonDecoderWarmupState(): Readonly<{
  configured: boolean;
  dracoWarmed: boolean;
  dracoPending: boolean;
  meshoptWarmed: boolean;
  meshoptPending: boolean;
}> {
  return Object.freeze({
    configured,
    dracoWarmed: decoderWarmed,
    dracoPending: decoderWarmup !== null && !decoderWarmed,
    meshoptWarmed,
    meshoptPending: meshoptWarmup !== null && !meshoptWarmed,
  });
}

/**
 * 幂等预热本地 Meshopt 解码器；仅在真实浏览器 DOM 环境下运行。
 * Node/NullEngine 环境静默跳过；失败时清理残余 _Default 避免污染后续按需解码。
 */
export function warmupLocalMeshoptDecoder(): Promise<void> {
  configureLocalBabylonDecoders();
  if (!hasBrowserDomHead() || !MeshoptCompression.Configuration?.decoder?.url) {
    return Promise.resolve();
  }
  if (!meshoptWarmup) {
    try {
      const instance = MeshoptCompression.Default;
      const readyPromise = (
        instance as unknown as { _decoderModulePromise?: Promise<unknown> }
      )._decoderModulePromise;
      meshoptWarmup = Promise.resolve(readyPromise)
        .then(() => {
          meshoptWarmed = true;
        })
        .catch((error) => {
          meshoptWarmup = null;
          const ctor = MeshoptCompression as unknown as { _Default?: MeshoptCompression | null };
          if (ctor._Default === instance) {
            instance.dispose();
            ctor._Default = null;
          }
          console.warn('[Babylon] Meshopt 解码器预热失败。', error);
        });
    } catch (error) {
      meshoptWarmup = null;
      console.warn('[Babylon] Meshopt 解码器预热失败。', error);
      return Promise.resolve();
    }
  }
  return meshoptWarmup;
}

/**
 * 幂等预编译 glTF 加载器实际消费的 DracoDecoder.Default WASM（不触达 DracoCompression.Default）。
 * 可选在真实浏览器 DOM 环境下同步预热 Meshopt；KTX2 解码器继续通过本地 Worker 池按需拉起以控制闲置内存。
 * NullEngine/Node 环境下静默回退不报错；预热失败只记日志，不阻断后续按需解码。
 */
export function warmupLocalBabylonDecoders(
  options: LocalBabylonDecoderWarmupOptions = {},
): Promise<void> {
  configureLocalBabylonDecoders();
  if (!hasBrowserWindowLocation()) return Promise.resolve();
  if (!decoderWarmup) {
    try {
      decoderWarmup = DracoDecoder.Default.whenReadyAsync()
        .then(() => {
          decoderWarmed = true;
        })
        .catch((error) => {
          decoderWarmup = null;
          console.warn('[Babylon] Draco 解码器预热失败。', error);
        });
    } catch (error) {
      decoderWarmup = null;
      console.warn('[Babylon] Draco 解码器预热失败。', error);
      return Promise.resolve();
    }
  }
  if (options.includeMeshopt) {
    return Promise.all([decoderWarmup, warmupLocalMeshoptDecoder()]).then(() => undefined);
  }
  return decoderWarmup;
}

/**
 * 在场景运行时启动后的非阻塞空隙触发幂等本地解码器预热，返回取消句柄供 dispose 清理。
 * Node/无浏览器环境下直接返回空取消函数，不产生未收束定时器。
 */
export function scheduleLocalBabylonDecoderWarmup(
  options: LocalBabylonDecoderWarmupOptions = {},
): () => void {
  if (!hasBrowserWindowLocation()) return () => undefined;
  let cancelled = false;
  const run = (): void => {
    if (cancelled) return;
    void warmupLocalBabylonDecoders(options);
  };
  const globalWithIdle = globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof globalWithIdle.requestIdleCallback === 'function') {
    const idleHandle = globalWithIdle.requestIdleCallback(run, { timeout: 1_500 });
    return () => {
      cancelled = true;
      globalWithIdle.cancelIdleCallback?.(idleHandle);
    };
  }
  const timer = setTimeout(run, 0);
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
