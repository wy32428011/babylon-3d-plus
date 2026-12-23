import { configureLocalBabylonDecoders } from '../runtime/babylon/localDecoderConfiguration';
import { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { IOfflineProvider } from '@babylonjs/core/Offline/IOfflineProvider.js';
import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
import type { MeshData } from '@babylonjs/core/Meshes/Compression/dracoDecoder.types.js';
import { MeshoptCompression } from '@babylonjs/core/Meshes/Compression/meshoptCompression.js';
import { KTX2Decoder } from '@babylonjs/ktx2decoder';
import type { IDecodedData } from '@babylonjs/core/Materials/Textures/ktx2decoderTypes.js';
import { PublishedAssetCache } from '../runtime/assets/publishedAssetCache.ts';
import { hashPublishedBytes } from '../runtime/assets/publishedBlobHash.ts';
import type { PublishedOpfsStore } from '../runtime/assets/publishedOpfsStore.ts';
import { installPublishedAssetCache } from '../runtime/assets/runtimeAssetFetch.ts';
import type { PlayerRuntimeConfig } from './runtimeConfig';
import { preparePublishedReleaseCache } from './publishedReleaseCache';
import type { PublishedReleaseCacheState } from './publishedReleasePrefetch';
import { isImmutablePublishedReleaseBaseUrl, loadPublishedCacheVersion, verifyPublishedCacheVersion } from './publishedCacheVersion';

export type BabylonDecodeKind = 'draco' | 'meshopt' | 'ktx2';

export type BabylonDecodeCacheRunner = <T>(
  kind: BabylonDecodeKind,
  signature: string,
  source: ArrayBuffer | ArrayBufferView,
  decode: () => Promise<T>,
  validate: (value: unknown) => value is T,
  byteLength: (value: T) => number,
) => Promise<T>;

export type BabylonDecodeCacheWrappersOptions = {
  run: BabylonDecodeCacheRunner;
  decoderVersion?: string;
  /** 可选启用属性排序的确定性签名序列化（编辑器用于避免能力对象键序抖动）。 */
  stableSignatures?: boolean;
  /** 可选显式传入调用方已捕获的原生原型方法，保持包装层序清晰。 */
  originals?: {
    draco?: typeof DracoDecoder.prototype.decodeMeshToMeshDataAsync;
    meshopt?: typeof MeshoptCompression.prototype.decodeGltfBufferAsync;
    ktx?: typeof KTX2Decoder.prototype.decode;
  };
};

export type BabylonDecodeCacheWrappersHandle = {
  dispose(): void;
};

let installedCache: PublishedAssetCache | null = null;

/** 发布资源阶段按缓存会话累计，并行阶段不能相加作为场景总耗时。 */
export function getPublishedAssetLoadDiagnostics() {
  return installedCache?.getLoadDiagnostics() ?? null;
}

export function isDecodedMeshData(value: unknown): value is MeshData {
  if (!value || typeof value !== 'object') return false;
  const mesh = value as MeshData;
  return Number.isSafeInteger(mesh.totalVertices) && mesh.totalVertices >= 0
    && (mesh.indices === null || mesh.indices instanceof Uint16Array || mesh.indices instanceof Uint32Array)
    && Array.isArray(mesh.attributes) && mesh.attributes.length > 0 && mesh.attributes.every((attribute) =>
      typeof attribute.kind === 'string' && ArrayBuffer.isView(attribute.data)
      && Number.isInteger(attribute.size) && attribute.size > 0 && attribute.size <= 4
      && Number.isInteger(attribute.byteOffset) && attribute.byteOffset >= 0
      && Number.isInteger(attribute.byteStride) && attribute.byteStride >= 0 && typeof attribute.normalized === 'boolean');
}

export function isDecodedKtx2TextureData(value: unknown): value is IDecodedData {
  if (!value || typeof value !== 'object') return false;
  const texture = value as IDecodedData;
  return !texture.errors && Number.isInteger(texture.width) && texture.width > 0
    && Number.isInteger(texture.height) && texture.height > 0 && Number.isInteger(texture.transcodedFormat)
    && typeof texture.isInGammaSpace === 'boolean' && typeof texture.hasAlpha === 'boolean'
    && Array.isArray(texture.mipmaps) && texture.mipmaps.length > 0 && texture.mipmaps.every((mipmap) =>
      mipmap.data instanceof Uint8Array && mipmap.data.byteLength > 0
      && Number.isInteger(mipmap.width) && mipmap.width > 0 && Number.isInteger(mipmap.height) && mipmap.height > 0);
}

export function measureDecodedMeshDataBytes(mesh: MeshData): number {
  return (mesh.indices?.byteLength ?? 0)
    + mesh.attributes.reduce((sum, attribute) => sum + attribute.data.byteLength, 0);
}

export function measureDecodedKtx2TextureBytes(texture: IDecodedData): number {
  return texture.mipmaps.reduce((sum, mipmap) => sum + (mipmap.data?.byteLength ?? 0), 0);
}

function canonicalizeSignatureValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeSignatureValue(item, seen));
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeSignatureValue(entry, seen);
    }
  }
  return sorted;
}

/** 确定性 JSON 序列化：对象按键排序，避免 GPU 能力/解码选项属性顺序抖动造成误失效。 */
export function stableDecodeSignatureStringify(value: unknown): string {
  return JSON.stringify(canonicalizeSignatureValue(value));
}

function isBinarySource(value: unknown): value is ArrayBuffer | ArrayBufferView {
  return value instanceof ArrayBuffer || ArrayBuffer.isView(value);
}

/**
 * 复用 Draco / Meshopt / KTX2 三类解码器的原型持久化缓存拦截：
 * 持久化纯 CPU 解码数组；场景、Geometry、材质、动画与 GPU 资源仍归调用方独立所有。
 */
export function installBabylonDecodeCacheWrappers(
  options: BabylonDecodeCacheWrappersOptions,
): BabylonDecodeCacheWrappersHandle {
  const version = options.decoderVersion ?? AbstractEngine.Version;
  const stringify = options.stableSignatures ? stableDecodeSignatureStringify : JSON.stringify;

  const originalDraco = options.originals?.draco ?? DracoDecoder.prototype.decodeMeshToMeshDataAsync;
  const draco: typeof originalDraco = function (this: DracoDecoder, data, attributes, normalized) {
    if (!isBinarySource(data)) {
      return originalDraco.call(this, data, attributes, normalized);
    }
    return options.run(
      'draco',
      stringify(['draco-v1', version, attributes, normalized]),
      data,
      () => originalDraco.call(this, data, attributes, normalized),
      isDecodedMeshData,
      measureDecodedMeshDataBytes,
    );
  };
  DracoDecoder.prototype.decodeMeshToMeshDataAsync = draco;

  const originalMeshopt = options.originals?.meshopt ?? MeshoptCompression.prototype.decodeGltfBufferAsync;
  const meshopt: typeof originalMeshopt = function (this: MeshoptCompression, source, count, stride, mode, filter) {
    if (!isBinarySource(source)) {
      return originalMeshopt.call(this, source, count, stride, mode, filter);
    }
    return options.run(
      'meshopt',
      stringify(['meshopt-v1', version, count, stride, mode, filter]),
      source,
      () => originalMeshopt.call(this, source, count, stride, mode, filter),
      (value): value is Uint8Array => value instanceof Uint8Array && value.byteLength === count * stride,
      (value) => value.byteLength,
    );
  };
  MeshoptCompression.prototype.decodeGltfBufferAsync = meshopt;

  const originalKtx = options.originals?.ktx ?? KTX2Decoder.prototype.decode;
  const ktx: typeof originalKtx = function (this: KTX2Decoder, source, capabilities, decodeOptions) {
    if (!isBinarySource(source)) {
      return originalKtx.call(this, source, capabilities, decodeOptions);
    }
    // 转码输出依赖 GPU 支持的格式和解码选项，切换显卡/浏览器后不能误用旧数组。
    return options.run(
      'ktx2',
      stringify(['ktx2-v1', version, capabilities, decodeOptions, KTX2Decoder.DefaultDecoderOptions]),
      source,
      () => originalKtx.call(this, source, capabilities, decodeOptions),
      isDecodedKtx2TextureData,
      measureDecodedKtx2TextureBytes,
    );
  };
  KTX2Decoder.prototype.decode = ktx;

  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      if (DracoDecoder.prototype.decodeMeshToMeshDataAsync === draco) {
        DracoDecoder.prototype.decodeMeshToMeshDataAsync = originalDraco;
      }
      if (MeshoptCompression.prototype.decodeGltfBufferAsync === meshopt) {
        MeshoptCompression.prototype.decodeGltfBufferAsync = originalMeshopt;
      }
      if (KTX2Decoder.prototype.decode === ktx) {
        KTX2Decoder.prototype.decode = originalKtx;
      }
    },
  };
}

function isViewerOpfsCacheDisabled(): boolean {
  try {
    const raw = globalThis.localStorage?.getItem('zending:viewer:opfsCache')?.trim().toLowerCase();
    return raw === '0' || raw === 'false' || raw === 'off' || raw === 'disabled';
  } catch {
    return false;
  }
}

async function createViewerOpfsStoreIfSupported(
  baseUrl: string,
  revision: string,
  signal: AbortSignal,
): Promise<PublishedOpfsStore | null> {
  if (isViewerOpfsCacheDisabled()) return null;
  if (typeof globalThis.navigator?.storage?.getDirectory !== 'function') return null;
  try {
    const canonicalBase = new URL(baseUrl).href;
    const [releaseHash, { PublishedOpfsStore }] = await Promise.all([
      hashPublishedBytes(new TextEncoder().encode(JSON.stringify([canonicalBase, revision])), signal),
      import('../runtime/assets/publishedOpfsStore.ts'),
    ]);
    signal.throwIfAborted();
    return new PublishedOpfsStore({ releaseId: `release-${releaseHash}` });
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

/** 使用 Babylon 的离线资源接口覆盖 GLB/glTF 外链、贴图及普通纹理，不改全局 fetch/XHR。 */
class PublishedOfflineProvider implements IOfflineProvider {
  enableSceneOffline = true;
  enableTexturesOffline = true;
  private readonly objectUrls = new Set<string>();
  private disposed = false;
  constructor(private readonly cache: PublishedAssetCache) {}
  open(success: () => void): void { success(); }
  loadFile(url: string, loaded: (data: string | ArrayBuffer) => void,
    progress?: (event: ProgressEvent) => void, error?: (failure?: { status: number; message: string }) => void, useArrayBuffer?: boolean): void {
    if (!this.cache.accepts(url)) { error?.(); return; }
    void this.cache.fetch(url, {}, (received, total) => progress?.(new ProgressEvent('progress', {
      loaded: received, total: total ?? 0, lengthComputable: total !== null,
    }))).then(async (response) => {
      if (!response.ok) throw new Error(`发布资源加载失败：HTTP ${response.status}。`);
      const data = useArrayBuffer ? await response.arrayBuffer() : await response.text();
      if (!this.disposed) loaded(data);
    }).catch((cause) => {
      if (this.disposed) return;
      console.warn('[Viewer cache] Babylon 资源读取失败，交由加载器报告。', cause);
      // Babylon 离线接口收到 HTTP 错误对象会走正常失败路径，避免版本冲突后回退下载新版同名文件。
      error?.({ status: 409, message: cause instanceof Error ? cause.message : String(cause) });
    });
  }
  loadImage(url: string, image: HTMLImageElement): void {
    if (!this.cache.accepts(url)) { image.src = url; return; }
    void this.cache.fetch(url).then(async (response) => {
      if (!response.ok) throw new Error(`发布图片加载失败：HTTP ${response.status}。`);
      const blob = await response.blob();
      if (this.disposed) return;
      const objectUrl = URL.createObjectURL(blob);
      this.objectUrls.add(objectUrl);
      const release = () => {
        URL.revokeObjectURL(objectUrl); this.objectUrls.delete(objectUrl);
        image.removeEventListener('load', release); image.removeEventListener('error', release);
      };
      image.addEventListener('load', release, { once: true }); image.addEventListener('error', release, { once: true });
      image.src = objectUrl;
    }).catch((cause) => {
      if (this.disposed) return;
      console.warn('[Viewer cache] 发布图片读取失败，交由加载器报告。', cause);
      image.dispatchEvent(new Event('error'));
    });
  }
  dispose(): void {
    this.disposed = true;
    for (const url of this.objectUrls) URL.revokeObjectURL(url);
    this.objectUrls.clear();
  }
}

export async function installPublishedViewerCache(config: PlayerRuntimeConfig, baseUrl: string, signal: AbortSignal = new AbortController().signal,
  onState?: (state: PublishedReleaseCacheState) => void): Promise<{
  cache: PublishedAssetCache; assetManifest?: unknown; verifyDocuments(): Promise<void>; prefetch(): void; attach(scene: Scene): void; dispose(): void;
} | null> {
  // Viewer先装缓存、后建Engine；解码执行器先就位，缓存必须始终包在最外层。
  configureLocalBabylonDecoders();
  const version = await loadPublishedCacheVersion(config, baseUrl, signal);
  if (!version) return null;
  signal.throwIfAborted();
  const revisionController = new AbortController();
  let verifying: Promise<void> | null = null;
  const verifyRevision = () => {
    verifying ??= verifyPublishedCacheVersion(config, baseUrl, version, revisionController.signal)
      .finally(() => { verifying = null; });
    return verifying;
  };
  const [release, opfsStore] = await Promise.all([
    preparePublishedReleaseCache(config, baseUrl, signal, onState),
    createViewerOpfsStoreIfSupported(baseUrl, version.revision, signal),
  ]);
  if (signal.aborted) { release?.dispose(); opfsStore?.close(); signal.throwIfAborted(); }
  const cache = new PublishedAssetCache({
    baseUrl,
    revision: version.revision,
    resources: release?.resources ?? version.resources,
    rawStore: release?.rawStore,
    opfsStore,
    assetBase: new URL(config.paths.assetBase, baseUrl).href,
    documentUrls: version.resources ? [] : [config.paths.scene, config.paths.assetManifest].map((url) => new URL(url, baseUrl).href),
    verifyRevision: version.resources ? undefined : verifyRevision,
  });
  const restoreFetch = installPublishedAssetCache(cache);
  installedCache = cache;
  const provider = new PublishedOfflineProvider(cache);
  const previousFactory = AbstractEngine.OfflineProviderFactory;
  const factory: typeof previousFactory = (_url, checked) => { queueMicrotask(() => checked(true)); return provider; };
  AbstractEngine.OfflineProviderFactory = factory;

  // 在 configureLocalBabylonDecoders() 之后显式捕获当前 KTX2 原型，保证缓存永远位于本地 Worker 池最外层。
  const originalKtx = KTX2Decoder.prototype.decode;
  const decodeWrappers = installBabylonDecodeCacheWrappers({
    originals: { ktx: originalKtx },
    run: (_kind, signature, source, decode, validate, byteLength) =>
      cache.decode(signature, source, decode, validate, byteLength),
  });
  const skipInitialVerify = Boolean(config.cacheRevision) && isImmutablePublishedReleaseBaseUrl(baseUrl);
  return {
    cache,
    assetManifest: version.assetManifest,
    verifyDocuments: skipInitialVerify ? async () => {} : verifyRevision,
    prefetch() {
      release?.prefetch(cache, verifyRevision);
      if (opfsStore) {
        void opfsStore.cleanupExpiredReleases({ signal }).catch(() => undefined);
      }
    },
    attach(scene) { scene.getEngine().enableOfflineSupport = true; scene.offlineProvider = provider; },
    dispose() {
      if (installedCache === cache) installedCache = null;
      revisionController.abort();
      if (AbstractEngine.OfflineProviderFactory === factory) AbstractEngine.OfflineProviderFactory = previousFactory;
      decodeWrappers.dispose();
      restoreFetch();
      provider.dispose();
      cache.dispose();
      release?.dispose();
    },
  };
}
