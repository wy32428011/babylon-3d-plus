import { app, dialog } from 'electron';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { editorIpc } from './trustedEditorIpc.js';
import { isPathInsideAuthorizedAssetRoot, normalizeFilePath } from './assetRegistry.js';
import { scanModelPackage } from './modelPackageScanner.js';
import { normalizeModelLengthUnit } from '../modelUnits.js';
import { normalizeModelMetaExtensions } from '../shared/modelMetaExtensions.js';
import { readUtf8File } from '../shared/strictUtf8.js';
import type {
  PaintingLineMapDeclaration,
  PaintingLineMapExportRequest,
  PaintingLineMapParseRequest,
  PaintingLineMapParseResult,
  PaintingLineMapRouteSelection,
} from '../shared/paintingLineMapContract.js';
import { readProjectAssetIndex, writeJsonFileAtomically, writeProjectAssetIndex } from './projectAssetStore.js';

type WorkerResult = {
  ok: boolean;
  result?: { declaration: PaintingLineMapDeclaration; warnings: string[] };
  message?: string;
};

function sanitizeRoute(value: PaintingLineMapRouteSelection): PaintingLineMapRouteSelection {
  if (!value || typeof value.start !== 'string' || typeof value.end !== 'string'
    || !value.start.trim() || !value.end.trim() || !value.branches || typeof value.branches !== 'object'
    || Array.isArray(value.branches)) throw new Error('请提供有效的路线起止点和岔路方向。');
  const branches: Record<string, 'FB' | 'FS'> = {};
  for (const [node, branch] of Object.entries(value.branches)) {
    if (!/^DC\d+$/.test(node) || (branch !== 'FB' && branch !== 'FS')) throw new Error('岔路方向配置无效。');
    branches[node] = branch;
  }
  return { start: value.start.trim(), end: value.end.trim(), branches };
}

async function analyzeInWorker(
  modelFilePath: string,
  unitScaleToMeters: number,
  route: PaintingLineMapRouteSelection,
): Promise<{ declaration: PaintingLineMapDeclaration; warnings: string[] }> {
  const worker = new Worker(new URL('./paintingLineMapAnalysis.worker.js', import.meta.url), {
    workerData: { modelFilePath, unitScaleToMeters, route },
  });
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        action();
      };
      const timer = setTimeout(() => finish(() => reject(new Error('轨道解析线程超时。'))), 120000);
      worker.once('message', (message: WorkerResult) => finish(() => {
        if (message.ok && message.result) resolve(message.result);
        else reject(new Error(message.message || '轨道解析线程返回无效结果。'));
      }));
      worker.once('error', error => finish(() => reject(error)));
      worker.once('exit', code => finish(() => reject(new Error(`轨道解析线程提前退出（退出码 ${code}）。`))));
    });
  } finally {
    await worker.terminate();
  }
}

async function readMetadata(packagePath: string): Promise<Record<string, unknown>> {
  const parsed = JSON.parse(await readUtf8File(path.join(packagePath, 'meta.json'), '模型包元数据')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型包 meta.json 必须是对象。');
  return parsed as Record<string, unknown>;
}

async function updateContainingAssetIndex(packagePath: string, asset: PaintingLineMapParseResult['asset']): Promise<void> {
  const projectRoot = path.resolve(packagePath, '../../..');
  const indexPath = path.join(projectRoot, '.babylon-editor', 'asset-index.json');
  try {
    if (!(await fs.stat(indexPath)).isFile()) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const index = await readProjectAssetIndex(projectRoot);
  if (asset.kind !== 'model' || !asset.libraryKind) return;
  const assetIndex = index.assets.findIndex(candidate => candidate.id === asset.id
    || normalizeFilePath(candidate.path) === normalizeFilePath(asset.path));
  if (assetIndex < 0) return;
  const assets = [...index.assets];
  assets[assetIndex] = { ...assets[assetIndex], ...asset, kind: 'model', libraryKind: asset.libraryKind };
  await writeProjectAssetIndex(projectRoot, { ...index, assets });
}

async function resolveAuthorizedPackagePath(value: string): Promise<string> {
  const packagePath = normalizeFilePath(value);
  if (!isPathInsideAuthorizedAssetRoot(packagePath)) throw new Error('模型包不在已授权的资产目录中。');
  const realPackagePath = await fs.realpath(packagePath);
  if (realPackagePath !== packagePath || !(await fs.lstat(packagePath)).isDirectory()) {
    throw new Error('模型包路径不能是链接或联接重定向。');
  }
  return packagePath;
}

export async function parsePaintingLineMapPackage(request: PaintingLineMapParseRequest): Promise<PaintingLineMapParseResult> {
  if (!request || typeof request.packagePath !== 'string') throw new Error('请选择有效的涂装线模型包。');
  const packagePath = await resolveAuthorizedPackagePath(request.packagePath);
  const route = sanitizeRoute(request.route);
  const metadata = await readMetadata(packagePath);
  const unit = normalizeModelLengthUnit(metadata.lengthUnit);
  if (!unit) throw new Error('模型包 lengthUnit 无效。');
  const scanned = await scanModelPackage(packagePath);
  if (!scanned.asset) throw new Error(scanned.skipped?.reason ?? '模型包扫描失败。');
  const result = await analyzeInWorker(scanned.asset.path, unit.unitScaleToMeters, route);
  if (!normalizeModelMetaExtensions({ paintingLineMap: result.declaration })) {
    throw new Error('解析结果超过模型包元数据安全限制。');
  }
  const currentHash = createHash('sha256').update(await fs.readFile(scanned.asset.path)).digest('hex');
  if (currentHash !== result.declaration.sourceGlbSha256) throw new Error('GLB 在提交前发生变化，未写入旧解析结果。');
  const refreshed = JSON.stringify(metadata.paintingLineMap) !== JSON.stringify(result.declaration);
  if (refreshed) {
    await writeJsonFileAtomically(path.join(packagePath, 'meta.json'), `${JSON.stringify({
      ...metadata,
      paintingLineMap: result.declaration,
    }, null, 2)}\n`);
  }
  const finalScan = refreshed ? await scanModelPackage(packagePath) : scanned;
  if (!finalScan.asset) throw new Error(finalScan.skipped?.reason ?? '刷新后的模型包扫描失败。');
  const asset: PaintingLineMapParseResult['asset'] = { ...finalScan.asset, kind: 'model', libraryKind: 'model' };
  if (refreshed) await updateContainingAssetIndex(packagePath, asset);
  return { asset, declaration: result.declaration, warnings: result.warnings, refreshed };
}

export async function exportPaintingLineMapMetadataToFile(
  request: PaintingLineMapExportRequest,
  targetPath: string,
): Promise<void> {
  if (!request || typeof request.packagePath !== 'string' || !/^[0-9a-f]{64}$/.test(request.expectedSourceGlbSha256)) {
    throw new Error('导出请求缺少有效的模型包或 GLB 哈希。');
  }
  const packagePath = await resolveAuthorizedPackagePath(request.packagePath);
  const metadata = await readMetadata(packagePath);
  const declaration = metadata.paintingLineMap as Partial<PaintingLineMapDeclaration> | undefined;
  if (!declaration || declaration.version !== 2 || declaration.kind !== 'carry-track-business-graph'
    || declaration.sourceGlbSha256 !== request.expectedSourceGlbSha256
    || !normalizeModelMetaExtensions({ paintingLineMap: declaration })) {
    throw new Error('模型包中的轨道声明已变化或无效，请刷新场景后重试。');
  }
  const scanned = await scanModelPackage(packagePath);
  if (!scanned.asset) throw new Error(scanned.skipped?.reason ?? '模型包扫描失败。');
  const currentHash = createHash('sha256').update(await fs.readFile(scanned.asset.path)).digest('hex');
  if (currentHash !== request.expectedSourceGlbSha256) {
    throw new Error('GLB 已在轨道解析后发生变化，请重新解析后再导出。');
  }
  const outputPath = normalizeFilePath(targetPath);
  if (!path.isAbsolute(targetPath) || path.extname(outputPath).toLowerCase() !== '.json') {
    throw new Error('导出目标必须是 .json 文件。');
  }
  if (outputPath === normalizeFilePath(path.join(packagePath, 'meta.json'))) {
    throw new Error('导出不能覆盖模型包原始 meta.json。');
  }
  await writeJsonFileAtomically(outputPath, `${JSON.stringify(metadata, null, 2)}\n`);
}

export function registerPaintingLineMapIpc(): void {
  editorIpc.handle('painting-line:parseMap', (_event, request: PaintingLineMapParseRequest) => parsePaintingLineMapPackage(request));
  editorIpc.handle('painting-line:exportMeta', async (_event, request: PaintingLineMapExportRequest) => {
    if (!request || typeof request.packagePath !== 'string') throw new Error('请选择有效的涂装线模型包。');
    const packagePath = await resolveAuthorizedPackagePath(request.packagePath);
    const result = await dialog.showSaveDialog({
      title: '导出涂装线模型包元数据',
      defaultPath: path.join(app.getPath('documents'), `${path.basename(packagePath)}-meta.json`),
      filters: [{ name: '模型包元数据', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true, filePath: null };
    await exportPaintingLineMapMetadataToFile(request, result.filePath);
    return { canceled: false, filePath: result.filePath };
  });
}
