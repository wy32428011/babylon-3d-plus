import { replaceAsciiControlCharacters } from '../shared/asciiControlCharacters.ts';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';
import { DEFAULT_MODEL_LENGTH_UNIT_INFO } from '../modelUnits.ts';
import { validateGlbModelFile } from './modelPackageScanner.ts';
import { isNodeError, isPlainObject, toErrorMessage } from './ipcSharedUtils.ts';

export const MODEL_QUERY_PATH = 'api/v1/models/query';
export const COMBO_MODEL_QUERY_PATH = 'api/v1/combo-models/query';
export const MAX_MODEL_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_METADATA_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SCRIPT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SYNC_DOWNLOAD_BYTES = 8 * 1024 * 1024 * 1024;
export const MODEL_EXTENSIONS = new Set(['.glb', '.gltf']);

export type ModelDownloadKind = 'model' | 'metadata' | 'script' | 'thumbnail';

export function splitLegacyScriptField(value: unknown): string[] {
  const normalized = normalizeOptionalModelString(value);
  return normalized
    ? normalized.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
    : [];
}

export function normalizeModelFileName(fileName: string | null, fileUrl: string, id: string): string {
  const fromField = fileName ? sanitizeModelFileName(fileName) : '';
  const fromUrl = sanitizeModelFileName(fileNameFromUrl(fileUrl));
  const candidate = fromField || fromUrl || `model-${id}.glb`;
  const extension = path.extname(candidate).toLowerCase();
  if (!MODEL_EXTENSIONS.has(extension)) {
    throw new Error(`数据中台模型主文件扩展名不受支持：${candidate}`);
  }
  return candidate;
}

/** 判断文件名是否为可执行 TypeScript 模型脚本，声明文件不会下载或进入运行时。 */
export function isRuntimeTypeScriptFileName(fileName: string): boolean {
  const normalized = fileName.toLowerCase();
  return normalized.endsWith('.ts') && !normalized.endsWith('.d.ts');
}

export function normalizeOptionalTypeScriptFileName(
  fileName: string | null,
  fileUrl: string,
  index: number,
  usedNames: Set<string>,
): string | null {
  const fromField = fileName ? sanitizeModelFileName(fileName) : '';
  const fromUrl = sanitizeModelFileName(fileNameFromUrl(fileUrl));
  const candidate = [fromField, fromUrl].find(isRuntimeTypeScriptFileName);
  if (!candidate) return null;
  const base = path.parse(candidate).name || `script-${index + 1}`;
  let uniqueName = `${base}.ts`;
  let suffix = 2;
  while (usedNames.has(uniqueName.toLowerCase())) {
    uniqueName = `${base}-${suffix}.ts`;
    suffix += 1;
  }
  usedNames.add(uniqueName.toLowerCase());
  return uniqueName;
}

export function fileNameFromUrl(value: string): string {
  try {
    return decodeURIComponent(path.posix.basename(new URL(value, 'http://placeholder.invalid/').pathname));
  } catch {
    return '';
  }
}

export function sanitizeModelFileName(value: string): string {
  const baseName = path.posix.basename(value.replace(/\\/g, '/'));
  const normalized = replaceAsciiControlCharacters(baseName, '_')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 180);
  return avoidWindowsReservedName(normalized);
}

export function avoidWindowsReservedName(value: string): string {
  const stem = value.split('.', 1)[0]?.toUpperCase() ?? '';
  return /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem) ? `_${value}` : value;
}

export function maxBytesForModelDownloadKind(kind: ModelDownloadKind, thumbnailMaxBytes: number): number {
  if (kind === 'model') return MAX_MODEL_FILE_BYTES;
  if (kind === 'metadata') return MAX_METADATA_FILE_BYTES;
  if (kind === 'script') return MAX_SCRIPT_FILE_BYTES;
  return thumbnailMaxBytes;
}

export function modelKindLabel(kind: 'model' | 'combo'): string {
  return kind === 'model' ? '普通模型' : '组合模型';
}

export function requireModelRecord(value: unknown, label: string, index: number): Record<string, unknown> {
  if (!isPlainObject(value)) throw new Error(`数据中台${label}第 ${index + 1} 项不是对象。`);
  return value;
}

export function normalizeRequiredModelId(value: unknown, label: string, index: number): string {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (/^\d{1,64}$/.test(normalized)) return normalized;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  throw new Error(`数据中台${label}第 ${index + 1} 项 id 无效。`);
}

export function normalizeRequiredModelUrl(value: unknown, label: string, index: number): string {
  const normalized = normalizeOptionalModelString(value);
  if (!normalized) throw new Error(`数据中台${label}第 ${index + 1} 项 fileUrl 为空。`);
  return normalized;
}

export function normalizeOptionalModelString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** 校验下载或暂存的 GLB / glTF 模型文件完整性。 */
export async function validateDownloadedModelFile(filePath: string): Promise<void> {
  const extension = path.extname(filePath).toLowerCase();
  if (!MODEL_EXTENSIONS.has(extension)) throw new Error(`模型扩展名不受支持：${extension || '无扩展名'}`);
  if (extension === '.glb') {
    if (!await validateGlbModelFile(filePath)) {
      throw new Error(`GLB 文件结构无效或已损坏：${path.basename(filePath)}`);
    }
    return;
  }
  try {
    const parsed = JSON.parse(await readUtf8File(filePath, '模型资源元数据')) as unknown;
    if (!isPlainObject(parsed) || !isPlainObject(parsed.asset)) throw new Error('缺少 glTF asset 节点。');
  } catch (error) {
    throw new Error(`glTF 文件无效：${path.basename(filePath)}（${toErrorMessage(error)}）`, { cause: error });
  }
}

/** 规整模型包本地 meta.json（补齐默认米制单位并按需同步/清理缩略图字段）。 */
export async function normalizeLocalModelMetadata(options: {
  metadataPath: string;
  thumbnailPath: string | null;
  kind: 'model' | 'combo';
  name: string;
  deleteMissingThumbnail: boolean;
  ensureDir?: boolean;
}): Promise<void> {
  let metadata: Record<string, unknown> = {};
  try {
    const content = await readUtf8File(options.metadataPath, '模型资源断点元数据');
    const parsed = JSON.parse(content) as unknown;
    if (!isPlainObject(parsed)) throw new Error('meta.json 根节点必须是对象。');
    metadata = parsed;
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') {
      throw new Error(
        `${modelKindLabel(options.kind)}“${options.name}” meta.json 无效：${toErrorMessage(error)}`,
        { cause: error },
      );
    }
  }
  const metadataLengthUnit = metadata.lengthUnit;
  if (
    metadataLengthUnit === undefined
    || metadataLengthUnit === null
    || (typeof metadataLengthUnit === 'string' && !metadataLengthUnit.trim())
  ) {
    metadata.lengthUnit = DEFAULT_MODEL_LENGTH_UNIT_INFO.lengthUnit;
  }
  if (options.thumbnailPath) metadata.thumbnail = path.basename(options.thumbnailPath);
  else if (options.deleteMissingThumbnail) delete metadata.thumbnail;
  if (options.ensureDir) await fs.mkdir(path.dirname(options.metadataPath), { recursive: true });
  await fs.writeFile(options.metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
}

/** 向全部未销毁窗口安全广播同步进度，隔离单个窗口关闭竞态异常。 */
export function broadcastSyncProgressToWindows(
  getAllWindows: () => Array<{ isDestroyed: () => boolean; webContents: { send: (ch: string, data: unknown) => void } }>,
  channel: string,
  payload: unknown,
): void {
  for (const window of getAllWindows()) {
    if (window.isDestroyed()) continue;
    try {
      window.webContents.send(channel, payload);
    } catch {
      // 单个窗口处于销毁竞态时，不应中断同步事务或阻止其余窗口接收进度。
    }
  }
}
