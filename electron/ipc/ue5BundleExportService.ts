import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import {
  assertSafeUe5BundleRelativePath,
  buildUe5SceneBundleManifest,
  type Ue5BundleAssetEntry,
  type Ue5BundleExportFormat,
  type Ue5BundlePixelStreamingDefaults,
  type Ue5SceneBundleManifest,
} from '../shared/ue5SceneBundleContract.ts';
import { decodeAssetUrl } from './assetRegistry.js';

export type { Ue5BundleExportFormat };

export type ExportUe5SceneBundleOptions = {
  sceneContent: string;
  bundleName: string;
  outputPath: string;
  format: Ue5BundleExportFormat;
  signal?: AbortSignal;
  /** 可选白名单文件校验器（生产环境走授权资产根目录校验，单测可注入临时根目录）。 */
  isAllowedSourceFile?: (filePath: string) => boolean;
  pixelStreaming?: Ue5BundlePixelStreamingDefaults;
  onProgress?: (detail: string, percent: number) => void;
};

export type ExportUe5SceneBundleResult = {
  outputPath: string;
  format: Ue5BundleExportFormat;
  manifestPath: string;
  manifest: Ue5SceneBundleManifest;
  assetCount: number;
  totalBytes: number;
  warnings: string[];
};

type DiscoveredAssetRef = {
  rawKeys: string[];
  sourcePath: string;
  category: Ue5BundleAssetEntry['category'];
};

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('UE5 场景包导出已取消。', 'AbortError');
  }
}

function sanitizeAssetFileName(name: string): string {
  const cleaned = name
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 96);
  return cleaned || 'asset.bin';
}

function resolveCandidateLocalPath(sourcePath?: unknown, sourceUrl?: unknown): string | null {
  if (typeof sourcePath === 'string' && sourcePath.trim()) {
    const trimmed = sourcePath.trim();
    if (/^(?:[a-zA-Z]:[\\/]|\/)/.test(trimmed)) return path.resolve(trimmed);
  }
  if (typeof sourceUrl === 'string' && sourceUrl.trim().startsWith('editor-asset://')) {
    try {
      const decoded = decodeAssetUrl(sourceUrl.trim());
      if (decoded) return path.resolve(decoded);
    } catch {
      return null;
    }
  }
  return null;
}

function collectBundleAssetRefs(scene: Record<string, unknown>): DiscoveredAssetRef[] {
  const refs: DiscoveredAssetRef[] = [];
  const settings = (scene.sceneSettings && typeof scene.sceneSettings === 'object' && !Array.isArray(scene.sceneSettings))
    ? (scene.sceneSettings as Record<string, unknown>)
    : {};

  const pushRef = (sourcePath: unknown, sourceUrl: unknown, category: Ue5BundleAssetEntry['category']) => {
    const rawKeys = [
      typeof sourcePath === 'string' && sourcePath.trim() ? sourcePath.trim() : '',
      typeof sourceUrl === 'string' && sourceUrl.trim() ? sourceUrl.trim() : '',
    ].filter(Boolean);
    const resolved = resolveCandidateLocalPath(sourcePath, sourceUrl);
    if (rawKeys.length > 0 && resolved) {
      refs.push({ rawKeys, sourcePath: resolved, category });
    }
  };

  // 环境模型
  const env = settings.environment as Record<string, unknown> | undefined;
  if (env && Array.isArray(env.variants)) {
    for (const variant of env.variants) {
      if (variant && typeof variant === 'object') {
        const v = variant as Record<string, unknown>;
        pushRef(v.sourcePath, v.sourceUrl, 'environment');
      }
    }
  }

  // 旧版 sceneSettings 天空盒 HDR/EXR
  const skybox = settings.skybox as Record<string, unknown> | undefined;
  if (skybox && typeof skybox === 'object') {
    pushRef(skybox.sourcePath, skybox.sourceUrl, 'skybox');
  }

  // GIS 本地 GeoJSON（跳过远程 HTTP(S) URL）
  const gis = settings.gis as Record<string, unknown> | undefined;
  if (gis && Array.isArray(gis.vectorLayers)) {
    for (const layer of gis.vectorLayers) {
      if (layer && typeof layer === 'object') {
        const l = layer as Record<string, unknown>;
        if (l.sourceKind !== 'url') {
          pushRef(l.sourcePath, l.sourceUrl, 'gis');
        }
      }
    }
  }

  // 实体模型 + 新版天空盒实体（components.skybox）
  const entities = (scene.entities && typeof scene.entities === 'object' && !Array.isArray(scene.entities))
    ? (scene.entities as Record<string, unknown>)
    : {};
  for (const entityRaw of Object.values(entities)) {
    if (!entityRaw || typeof entityRaw !== 'object') continue;
    const components = (entityRaw as Record<string, unknown>).components as Record<string, unknown> | undefined;
    const modelAsset = components?.modelAsset as Record<string, unknown> | undefined;
    if (modelAsset && typeof modelAsset === 'object') {
      pushRef(modelAsset.sourcePath, modelAsset.sourceUrl, 'model');
    }
    const entitySkybox = components?.skybox as Record<string, unknown> | undefined;
    if (entitySkybox && typeof entitySkybox === 'object') {
      pushRef(entitySkybox.sourcePath, entitySkybox.sourceUrl, 'skybox');
    }
  }

  return refs;
}

async function createZipFromDirectory(sourceDir: string, zipPath: string, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(zipPath, { flags: 'wx' });
    const archive = new ZipArchive({ zlib: { level: 6 } });
    let settled = false;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => {
      void archive.abort();
      out.destroy(new DOMException('UE5 场景包压缩已取消。', 'AbortError'));
      finish(new DOMException('UE5 场景包压缩已取消。', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    out.on('close', () => finish());
    out.on('error', finish);
    archive.on('error', finish);
    archive.pipe(out);
    archive.directory(sourceDir, false);
    void archive.finalize().catch(finish);
  });
}

/**
 * 零 UE5 引擎依赖导出自包含 UE5 Scene Bundle（目录或 ZIP）：
 * - 按内容 SHA-256 去重复制全部 GLB / HDR / GeoJSON 资源至 `assets/<category>/`；
 * - 产出标准 `ue5-scene-manifest.json`、`asset-hashes.json` 与 `README-UE5.md`；
 * - 严格剥离本地绝对路径、MQTT 凭据与 API Key，并验证所有相对路径零 `..` 穿越。
 */
export async function exportUe5SceneBundle(
  options: ExportUe5SceneBundleOptions,
): Promise<ExportUe5SceneBundleResult> {
  throwIfAborted(options.signal);
  options.onProgress?.('正在解析场景文档…', 5);

  let parsedRoot: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(options.sceneContent);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('场景文档顶层必须是 JSON 对象。');
    }
    parsedRoot = parsed as Record<string, unknown>;
  } catch (error) {
    throw new Error(`无法解析场景 JSON：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }

  const scene = (parsedRoot.scene && typeof parsedRoot.scene === 'object' && !Array.isArray(parsedRoot.scene))
    ? (parsedRoot.scene as Record<string, unknown>)
    : parsedRoot;

  const finalOutputPath = path.resolve(options.outputPath);
  const parentDir = path.dirname(finalOutputPath);
  await fs.mkdir(parentDir, { recursive: true });
  const token = randomUUID();
  const stagingDir = path.join(parentDir, `.ue5-bundle-staging-${token}`);
  const tempZipPath = options.format === 'zip' ? path.join(parentDir, `.ue5-bundle-temp-${token}.zip`) : null;
  await fs.mkdir(stagingDir, { recursive: false });

  const warnings: string[] = [];

  try {
    options.onProgress?.('正在收集并去重场景资产…', 15);
    const discovered = collectBundleAssetRefs(scene);
    const relativeByRawKey = new Map<string, string>();
    const copiedBySha256 = new Map<string, Ue5BundleAssetEntry>();
    const assets: Ue5BundleAssetEntry[] = [];
    let totalBytes = 0;

    for (let index = 0; index < discovered.length; index += 1) {
      throwIfAborted(options.signal);
      const ref = discovered[index];
      if (ref.rawKeys.every((k) => relativeByRawKey.has(k))) continue;

      if (options.isAllowedSourceFile && !options.isAllowedSourceFile(ref.sourcePath)) {
        warnings.push(`已跳过未授权路径资源：${path.basename(ref.sourcePath)}`);
        continue;
      }

      let stat;
      try {
        stat = await fs.lstat(ref.sourcePath);
      } catch {
        warnings.push(`未找到本地资源文件，已跳过：${path.basename(ref.sourcePath)}`);
        continue;
      }
      if (!stat.isFile() || stat.isSymbolicLink()) {
        warnings.push(`已跳过非普通文件或符号链接：${path.basename(ref.sourcePath)}`);
        continue;
      }

      const bytes = await fs.readFile(ref.sourcePath);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const existing = copiedBySha256.get(sha256);
      if (existing) {
        for (const key of ref.rawKeys) relativeByRawKey.set(key, existing.relativePath);
        continue;
      }

      const safeFileName = sanitizeAssetFileName(path.basename(ref.sourcePath));
      const relPath = assertSafeUe5BundleRelativePath(`assets/${ref.category}/${sha256.slice(0, 12)}-${safeFileName}`);
      const destPath = path.join(stagingDir, relPath);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, bytes, { flag: 'wx' });

      const entry: Ue5BundleAssetEntry = {
        relativePath: relPath,
        category: ref.category,
        sizeBytes: bytes.length,
        sha256,
      };
      copiedBySha256.set(sha256, entry);
      for (const key of ref.rawKeys) relativeByRawKey.set(key, relPath);
      assets.push(entry);
      totalBytes += bytes.length;

      const pct = 15 + Math.round(((index + 1) / Math.max(1, discovered.length)) * 55);
      options.onProgress?.(`已打包资产 ${assets.length} 个…`, pct);
    }

    options.onProgress?.('正在生成 UE5 场景清单与哈希索引…', 75);
    const manifest = buildUe5SceneBundleManifest(parsedRoot, {
      assetPathResolver: (raw) => relativeByRawKey.get(raw) ?? null,
      assets,
      ...(options.pixelStreaming ? { pixelStreaming: options.pixelStreaming } : {}),
    });

    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    const defaultStreamId = sanitizeAssetFileName(options.pixelStreaming?.streamId || options.bundleName || 'default')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .slice(0, 128) || 'default';
    const rawSignalingUrl = options.pixelStreaming?.signalingUrl?.trim();
    const safeSignalingUrl = rawSignalingUrl && (/^(?:wss?:\/\/|\/(?!\/))/.test(rawSignalingUrl))
      ? rawSignalingUrl
      : 'ws://127.0.0.1:8888';
    const rawFallbackUrl = options.pixelStreaming?.fallbackBabylonUrl?.trim();
    const safeFallbackUrl = rawFallbackUrl && (/^(?:https?:\/\/|\.\.?\/|\/(?!\/))/.test(rawFallbackUrl))
      ? rawFallbackUrl
      : './index.html';
    const runtimeConfig = {
      version: 1,
      title: manifest.sceneName || options.bundleName || 'ZENDING UE5 Pixel Streaming',
      signalingUrl: safeSignalingUrl,
      streamId: defaultStreamId,
      dataChannelProtocol: 'ue5-binary',
      fallbackBabylonUrl: safeFallbackUrl,
      fallbackTimeoutMs: options.pixelStreaming?.fallbackTimeoutMs ?? 6000,
      autoFallbackOnCapacityFull: options.pixelStreaming?.autoFallbackOnCapacityFull !== false,
      maxReconnectAttempts: 2,
      allowedParentOrigins: [],
      showEngineSwitcher: true,
    };
    const runtimeConfigJson = `${JSON.stringify(runtimeConfig, null, 2)}\n`;
    const assetHashesJson = `${JSON.stringify({
      schemaVersion: manifest.schemaVersion,
      algorithm: 'sha256',
      files: assets.map((a) => ({ path: a.relativePath, sha256: a.sha256, sizeBytes: a.sizeBytes })),
    }, null, 2)}\n`;
    const readmeText = [
      `# ${options.bundleName} (UE5 Scene Bundle)`,
      '',
      '本资源包由 ZENDING 3D EDITOR 自动导出，遵循 `ue5-scene-manifest.json` v1 与 `ue5-runtime-config.json` v1 契约。',
      '',
      '## 坐标系说明',
      '- 位置已从 Babylon.js（左手 Y-up 米）无损转换为 UE5（左手 Z-up 厘米）。',
      '- 旋转已通过偶置换相似变换转为 UE5 `FRotator (Pitch, Yaw, Roll)` 与 `FQuat`。',
      '',
      '## 产物文件',
      '- `ue5-scene-manifest.json`：完整场景层级、实体、灯光、相机、GIS 与脱敏遥测清单。',
      '- `ue5-runtime-config.json`：供 `dist-ue5-player` 直接消费的 Pixel Streaming 2 运行配置与 Babylon 回退默认参数。',
      '- `asset-hashes.json`：去重资源 SHA-256 校验索引。',
      '',
      '## 导入方式',
      '使用仓库内 `ue5-runtime/Scripts/import_zending_bundle.py` 一键无头导入 UE 5.4/5.5 模板工程。',
      '',
    ].join('\n');

    await fs.writeFile(path.join(stagingDir, 'ue5-scene-manifest.json'), manifestJson, { encoding: 'utf8', flag: 'wx' });
    await fs.writeFile(path.join(stagingDir, 'ue5-runtime-config.json'), runtimeConfigJson, { encoding: 'utf8', flag: 'wx' });
    await fs.writeFile(path.join(stagingDir, 'asset-hashes.json'), assetHashesJson, { encoding: 'utf8', flag: 'wx' });
    await fs.writeFile(path.join(stagingDir, 'README-UE5.md'), readmeText, { encoding: 'utf8', flag: 'wx' });
    totalBytes += Buffer.byteLength(manifestJson, 'utf8')
      + Buffer.byteLength(runtimeConfigJson, 'utf8')
      + Buffer.byteLength(assetHashesJson, 'utf8')
      + Buffer.byteLength(readmeText, 'utf8');

    if (options.format === 'zip') {
      options.onProgress?.('正在压缩 UE5 Scene Bundle ZIP…', 85);
      await createZipFromDirectory(stagingDir, tempZipPath!, options.signal);
      const zipStat = await fs.stat(tempZipPath!);
      await fs.rm(finalOutputPath, { force: true }).catch(() => undefined);
      await fs.rename(tempZipPath!, finalOutputPath);
      totalBytes = zipStat.size;
    } else {
      options.onProgress?.('正在发布 UE5 Scene Bundle 目录…', 92);
      await fs.rm(finalOutputPath, { recursive: true, force: true }).catch(() => undefined);
      await fs.rename(stagingDir, finalOutputPath);
    }

    options.onProgress?.('UE5 场景包导出完成。', 100);
    return {
      outputPath: finalOutputPath,
      format: options.format,
      manifestPath: options.format === 'directory'
        ? path.join(finalOutputPath, 'ue5-scene-manifest.json')
        : 'ue5-scene-manifest.json',
      manifest,
      assetCount: assets.length,
      totalBytes,
      warnings,
    };
  } finally {
    if (tempZipPath) await fs.rm(tempZipPath, { force: true }).catch(() => undefined);
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
