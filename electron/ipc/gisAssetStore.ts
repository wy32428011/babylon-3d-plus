import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import {
  GIS_GEOJSON_MAX_BYTES,
  type GisTileExtension,
} from '../shared/sceneGisContract.ts';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  authorizeAssetFile,
  authorizeAssetRoot,
  decodeAssetUrl,
  encodeAssetUrl,
  openAuthorizedAssetFile,
} from './assetRegistry.js';
import { assertTrustedPathWithinRoot } from './digitalTwinSourceEnvironmentRelink.js';

export type OfflineTileDirectoryInspection = {
  readonly directoryPath: string;
  readonly localRootUrl: string;
  readonly displayName: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly tileExtension: GisTileExtension;
  readonly sampledTileCount: number;
};

export type TilesetFileInspection = {
  readonly filePath: string;
  readonly sourceUrl: string;
  readonly displayName: string;
  readonly assetVersion: string;
  readonly boundingVolumeKind: 'region' | 'box' | 'sphere' | 'unknown';
  readonly hasTransform: boolean;
  readonly geometricError: number;
};

export type ImportedGeoJsonFile = {
  readonly filePath: string;
  readonly sourceUrl: string;
  readonly fileName: string;
  readonly fileSizeBytes: number;
  readonly featureCount: number;
};

const TILESET_JSON_MAX_BYTES = 64 * 1024 * 1024;
const ALLOWED_GEOJSON_TYPES = new Set([
  'FeatureCollection',
  'Feature',
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'GeometryCollection',
]);

function mapTileExtension(ext: string): GisTileExtension | null {
  const lower = ext.toLowerCase();
  if (lower === '.png') return 'png';
  if (lower === '.jpg' || lower === '.jpeg') return 'jpg';
  if (lower === '.webp') return 'webp';
  return null;
}

/**
 * 扫描并预检本地离线 XYZ 瓦片根目录（预期结构 `{z}/{x}/{y}.{png|jpg|webp}`），
 * 校验目录安全性并授权注册为 `editor-asset://local/...`。
 */
export async function inspectAndAuthorizeOfflineTileDirectory(
  directoryPath: string,
): Promise<OfflineTileDirectoryInspection> {
  if (!path.isAbsolute(directoryPath)) {
    throw new Error('本地离线瓦片目录必须是绝对路径。');
  }
  const resolved = path.resolve(directoryPath);
  await assertTrustedPathWithinRoot(path.parse(resolved).root, resolved, '本地离线瓦片目录');
  const stat = await fs.lstat(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error('请选择有效的普通目录作为离线瓦片根目录。');
  }

  const topEntries = await fs.readdir(resolved, { withFileTypes: true });
  const zoomDirs: number[] = [];
  for (const entry of topEntries) {
    if (!entry.isDirectory() || !/^\d{1,2}$/.test(entry.name)) continue;
    const z = Number(entry.name);
    if (Number.isInteger(z) && z >= 0 && z <= 20) zoomDirs.push(z);
  }
  zoomDirs.sort((a, b) => a - b);

  let detectedExt: GisTileExtension | null = null;
  let sampledTileCount = 0;

  for (const z of zoomDirs) {
    if (sampledTileCount >= 200) break;
    const zDir = path.join(resolved, String(z));
    const xEntries = await fs.readdir(zDir, { withFileTypes: true }).catch(() => []);
    for (const xEntry of xEntries.slice(0, 16)) {
      if (!xEntry.isDirectory() || !/^\d+$/.test(xEntry.name)) continue;
      const xDir = path.join(zDir, xEntry.name);
      const yEntries = await fs.readdir(xDir, { withFileTypes: true }).catch(() => []);
      for (const yEntry of yEntries.slice(0, 32)) {
        if (!yEntry.isFile()) continue;
        const mapped = mapTileExtension(path.extname(yEntry.name));
        if (!mapped) continue;
        if (!detectedExt) detectedExt = mapped;
        sampledTileCount += 1;
      }
    }
  }

  if (zoomDirs.length === 0 || !detectedExt) {
    throw new Error('所选目录未检测到标准的 {z}/{x}/{y}.png|jpg|webp 离线瓦片结构。');
  }

  authorizeAssetRoot(resolved);
  return {
    directoryPath: resolved,
    localRootUrl: encodeAssetUrl(resolved),
    displayName: path.basename(resolved) || 'offline-tiles',
    minZoom: zoomDirs[0],
    maxZoom: zoomDirs[zoomDirs.length - 1],
    tileExtension: detectedExt,
    sampledTileCount,
  };
}

/**
 * 预检本地 OGC 3D Tiles `tileset.json`，校验基础字段并授权其所在目录。
 */
export async function inspectAndAuthorizeTilesetFile(
  filePath: string,
): Promise<TilesetFileInspection> {
  if (!path.isAbsolute(filePath)) {
    throw new Error('3D Tiles 清单必须是绝对文件路径。');
  }
  const resolved = path.resolve(filePath);
  if (path.extname(resolved).toLowerCase() !== '.json') {
    throw new Error('仅支持选择 .json 格式的 3D Tiles tileset 清单文件。');
  }
  await assertTrustedPathWithinRoot(path.parse(resolved).root, resolved, '3D Tiles 清单文件');
  const stat = await fs.lstat(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('3D Tiles 清单必须是普通文件。');
  }
  if (stat.size <= 0 || stat.size > TILESET_JSON_MAX_BYTES) {
    throw new Error('3D Tiles 清单文件体积无效或超过 64 MiB 安全上限。');
  }

  const rawText = await readUtf8File(resolved, '3D Tiles 清单文件');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(`解析 tileset.json 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('无效的 tileset.json：根节点必须是 JSON 对象。');
  }
  const record = parsed as Record<string, unknown>;
  const asset = record.asset && typeof record.asset === 'object'
    ? (record.asset as Record<string, unknown>)
    : null;
  const root = record.root && typeof record.root === 'object'
    ? (record.root as Record<string, unknown>)
    : null;
  const boundingVolume = root?.boundingVolume && typeof root.boundingVolume === 'object'
    ? (root.boundingVolume as Record<string, unknown>)
    : null;

  if (!asset || typeof asset.version !== 'string' || !root || !boundingVolume) {
    throw new Error('无效的 3D Tiles tileset.json：缺少 asset.version 或 root.boundingVolume。');
  }

  const boundingVolumeKind: 'region' | 'box' | 'sphere' | 'unknown' =
    Array.isArray(boundingVolume.region)
      ? 'region'
      : Array.isArray(boundingVolume.box)
        ? 'box'
        : Array.isArray(boundingVolume.sphere)
          ? 'sphere'
          : 'unknown';

  const hasTransform = Array.isArray(root.transform) && root.transform.length === 16;
  const geometricError = typeof record.geometricError === 'number' && Number.isFinite(record.geometricError)
    ? record.geometricError
    : 0;

  authorizeAssetRoot(path.dirname(resolved));
  authorizeAssetFile(resolved);

  return {
    filePath: resolved,
    sourceUrl: encodeAssetUrl(resolved),
    displayName: `${path.basename(path.dirname(resolved))}/${path.basename(resolved)}`,
    assetVersion: asset.version,
    boundingVolumeKind,
    hasTransform,
    geometricError,
  };
}

/**
 * 校验并复制本地 `.geojson` / `.json` 到当前工程受控目录 `<projectRoot>/Assets/Gis/Import-xxx/`，
 * 授权并返回 `editor-asset://local/...`。
 */
export async function importGeoJsonFileIntoProject(
  projectRoot: string,
  sourceFilePath: string,
): Promise<ImportedGeoJsonFile> {
  if (!path.isAbsolute(projectRoot) || !path.isAbsolute(sourceFilePath)) {
    throw new Error('导入 GeoJSON 需要已打开的工程目录和完整源文件路径。');
  }
  const sourcePath = path.resolve(sourceFilePath);
  const ext = path.extname(sourcePath).toLowerCase();
  if (ext !== '.geojson' && ext !== '.json') {
    throw new Error('仅支持导入 .geojson 或 .json 格式的矢量文件。');
  }
  await assertTrustedPathWithinRoot(path.parse(sourcePath).root, sourcePath, 'GeoJSON 源文件');
  const sourceStat = await fs.lstat(sourcePath);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error('GeoJSON 源文件必须是普通文件。');
  }
  if (sourceStat.size <= 0 || sourceStat.size > GIS_GEOJSON_MAX_BYTES) {
    throw new Error(`GeoJSON 文件体积超过安全上限（最大 ${Math.round(GIS_GEOJSON_MAX_BYTES / (1024 * 1024))} MiB）。`);
  }

  const rawText = await readUtf8File(sourcePath, 'GeoJSON 源文件');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(`GeoJSON JSON 语法无效：${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('GeoJSON 根节点必须是 JSON 对象。');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.type !== 'string' || !ALLOWED_GEOJSON_TYPES.has(obj.type)) {
    throw new Error(`无效的 GeoJSON 类型：${String(obj.type ?? '缺失')}`);
  }
  const featureCount = obj.type === 'FeatureCollection' && Array.isArray(obj.features)
    ? obj.features.length
    : 1;

  const root = path.resolve(projectRoot);
  await assertTrustedPathWithinRoot(root, root, 'GIS 工程目录');
  const assetsRoot = path.join(root, 'Assets');
  const gisRoot = path.join(assetsRoot, 'Gis');
  for (const directory of [assetsRoot, gisRoot]) {
    await fs.mkdir(directory).catch((error: unknown) => {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
    });
    await assertTrustedPathWithinRoot(root, directory, 'GIS 保存目录');
    if (!(await fs.lstat(directory)).isDirectory()) {
      throw new Error('GIS 保存路径必须是目录。');
    }
  }

  const packagePath = await fs.mkdtemp(path.join(gisRoot, 'Import-'));
  const targetFileName = ext === '.geojson'
    ? path.basename(sourcePath)
    : `${path.basename(sourcePath, ext)}.geojson`;
  const targetPath = path.join(packagePath, targetFileName);

  try {
    await assertTrustedPathWithinRoot(root, packagePath, 'GIS 保存目录');
    await fs.copyFile(sourcePath, targetPath, constants.COPYFILE_EXCL);
    await assertTrustedPathWithinRoot(root, targetPath, 'GeoJSON 项目副本');
    const [copiedStat, currentSourceStat] = await Promise.all([
      fs.lstat(targetPath),
      fs.lstat(sourcePath),
    ]);
    if (
      !copiedStat.isFile() || copiedStat.isSymbolicLink() || copiedStat.size !== sourceStat.size
      || !currentSourceStat.isFile() || currentSourceStat.isSymbolicLink()
      || currentSourceStat.size !== sourceStat.size || currentSourceStat.mtimeMs !== sourceStat.mtimeMs
      || currentSourceStat.ino !== sourceStat.ino
    ) {
      throw new Error('GeoJSON 源文件在复制过程中发生变化，请重新导入。');
    }
    authorizeAssetFile(targetPath);
    return {
      filePath: targetPath,
      sourceUrl: encodeAssetUrl(targetPath),
      fileName: targetFileName,
      fileSizeBytes: copiedStat.size,
      featureCount,
    };
  } catch (error) {
    try {
      if (path.dirname(packagePath) === gisRoot) {
        await assertTrustedPathWithinRoot(root, packagePath, 'GIS 临时目录');
        await fs.rm(packagePath, { recursive: true, force: true });
      }
    } catch { /* ignore cleanup error */ }
    throw error;
  }
}

function hasUnsafeRelativeSegment(rawPath: string): boolean {
  for (let i = 0; i < rawPath.length; i += 1) {
    const code = rawPath.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  const normalized = rawPath.replace(/\\/g, '/');
  for (const seg of normalized.split('/')) {
    if (seg === '..' || seg === '.') return true;
  }
  return false;
}

/**
 * 将 `editor-asset://local/...`（绝对路径或工程相对路径）或 `editor-asset://project/...` 解析为本机绝对路径：
 * - 修复 `decodeAssetUrl` 对相对路径（如 `editor-asset://local/Assets/Gis/...`）默认相对于 `process.cwd()` 解析导致的假死链；
 * - 严格校验 `.geojson` / `.json` 扩展名并拒绝控制字符、盘符相对路径与 `..` 路径穿越。
 */
export function resolveControlledLocalGeoJsonPath(
  rawUrl: string,
  projectRoot?: string | null,
): { filePath: string; resolvedViaProjectRoot: boolean } | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'editor-asset:' ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'local' && host !== 'project') {
    return null;
  }
  const rawPathname = parsed.pathname.slice(1);
  if (!rawPathname) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname).trim();
  } catch {
    return null;
  }
  if (!decoded) return null;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }

  // 拦截 Windows 盘符相对路径（如 C:Assets\foo.geojson）与嵌套 URL scheme
  if (/^[a-zA-Z]:(?![\\/])/.test(decoded)) return null;
  if (/^[a-zA-Z][a-zA-Z\d+.-]+:/.test(decoded) && !/^[a-zA-Z]:[\\/]/.test(decoded)) {
    return null;
  }

  const isAbs = path.isAbsolute(decoded) || /^[a-zA-Z]:[\\/]/.test(decoded);
  const cleanRoot =
    typeof projectRoot === 'string' && projectRoot.trim() && path.isAbsolute(projectRoot.trim())
      ? path.resolve(projectRoot.trim())
      : null;

  let filePath: string;
  let resolvedViaProjectRoot = false;

  if (host === 'project') {
    if (isAbs || decoded.startsWith('/') || decoded.startsWith('\\') || !cleanRoot) {
      return null;
    }
    const cleanRel = decoded.replace(/^[./\\]+/, '');
    if (!cleanRel || hasUnsafeRelativeSegment(cleanRel)) return null;
    filePath = path.resolve(cleanRoot, cleanRel);
    resolvedViaProjectRoot = true;
  } else if (isAbs) {
    const normSlash = decoded.replace(/\\/g, '/');
    if (normSlash.split('/').some((seg) => seg === '..' || seg === '.')) {
      return null;
    }
    try {
      filePath = isAbs && trimmed.startsWith('editor-asset://local/')
        ? path.resolve(decoded)
        : decodeAssetUrl(trimmed);
    } catch {
      return null;
    }
  } else {
    if (!cleanRoot || hasUnsafeRelativeSegment(decoded)) {
      return null;
    }
    filePath = path.resolve(cleanRoot, decoded);
    resolvedViaProjectRoot = true;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (ext !== '.geojson' && ext !== '.json') {
    return null;
  }
  return { filePath, resolvedViaProjectRoot };
}

async function openOrStatControlledLocalGeoJson(
  rawUrl: string,
  projectRoot?: string | null,
): Promise<{ exists: true; filePath: string; sizeBytes: number } | { exists: false }> {
  const resolved = resolveControlledLocalGeoJsonPath(rawUrl, projectRoot);
  if (!resolved) return { exists: false };

  const cleanRoot =
    typeof projectRoot === 'string' && projectRoot.trim() && path.isAbsolute(projectRoot.trim())
      ? path.resolve(projectRoot.trim())
      : null;

  // 若已打开工程，优先校验文件位于当前工程目录内（拒绝符号链接与跨工程残留路径）；
  // 若不在当前工程根下但也不是相对路径，则仅放行显式登记的共享受控资产（openAuthorizedAssetFile）。
  if (cleanRoot) {
    let withinProject: boolean;
    try {
      await assertTrustedPathWithinRoot(cleanRoot, resolved.filePath, 'GeoJSON 项目文件');
      withinProject = true;
    } catch {
      withinProject = false;
    }
    if (withinProject) {
      try {
        const lstat = await fs.lstat(resolved.filePath);
        if (!lstat.isFile() || lstat.isSymbolicLink()) {
          return { exists: false };
        }
        return { exists: true, filePath: resolved.filePath, sizeBytes: lstat.size };
      } catch {
        return { exists: false };
      }
    }
    if (resolved.resolvedViaProjectRoot) {
      return { exists: false };
    }
  }

  try {
    const opened = await openAuthorizedAssetFile(resolved.filePath);
    try {
      return { exists: true, filePath: resolved.filePath, sizeBytes: opened.stat.size };
    } finally {
      await opened.handle.close();
    }
  } catch {
    return { exists: false };
  }
}

/** 批量只读探测受控本地 GeoJSON 资产是否存在及字节大小（不把文件内容读入内存）。 */
export async function statLocalGeoJsonAssetUrls(
  urls: readonly string[],
  options?: { projectRoot?: string | null },
): Promise<Record<string, { exists: boolean; sizeBytes?: number }>> {
  const rawUrls = Array.isArray(urls) ? urls.slice(0, 64) : [];
  const stats: Record<string, { exists: boolean; sizeBytes?: number }> = {};
  await Promise.all(
    rawUrls.map(async (entry) => {
      if (typeof entry !== 'string') return;
      const trimmed = entry.trim();
      if (!trimmed || Object.prototype.hasOwnProperty.call(stats, trimmed)) return;
      const probed = await openOrStatControlledLocalGeoJson(trimmed, options?.projectRoot);
      stats[trimmed] = probed.exists
        ? { exists: true, sizeBytes: probed.sizeBytes }
        : { exists: false };
    }),
  );
  return stats;
}

/** 批量只读读取受控本地 GeoJSON 文本（严格执行 `<= 16 MiB` 体积门禁与无符号链接校验）。 */
export async function readLocalGeoJsonAssetTexts(
  urls: readonly string[],
  options?: { projectRoot?: string | null; maxBytes?: number },
): Promise<Record<string, string>> {
  const maxBytes =
    typeof options?.maxBytes === 'number' && options.maxBytes > 0
      ? Math.min(GIS_GEOJSON_MAX_BYTES, Math.trunc(options.maxBytes))
      : GIS_GEOJSON_MAX_BYTES;
  const rawUrls = Array.isArray(urls) ? urls.slice(0, 32) : [];
  const texts: Record<string, string> = {};
  await Promise.all(
    rawUrls.map(async (entry) => {
      if (typeof entry !== 'string') return;
      const trimmed = entry.trim();
      if (!trimmed || Object.prototype.hasOwnProperty.call(texts, trimmed)) return;
      const probed = await openOrStatControlledLocalGeoJson(trimmed, options?.projectRoot);
      if (!probed.exists || probed.sizeBytes <= 0 || probed.sizeBytes > maxBytes) {
        return;
      }
      try {
        const text = await readUtf8File(probed.filePath, '本地 GeoJSON 矢量文件');
        if (Buffer.byteLength(text, 'utf8') <= maxBytes && text.trim()) {
          texts[entry] = text;
          texts[trimmed] = text;
        }
      } catch {
        // 读取或 UTF-8 校验失败静默跳过
      }
    }),
  );
  return texts;
}
