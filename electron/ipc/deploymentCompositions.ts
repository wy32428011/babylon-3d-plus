import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createDeploymentCompositionRelativePath,
  createDeploymentCompositionUrl,
} from '../shared/deploymentCompositionUrl.ts';
import {
  resolveDeploymentDestination,
  throwIfDeploymentExportAborted,
  toLocalPathKey,
  type DeploymentCopiedFile,
} from './deploymentExportFileSystem.ts';

/** 预检阶段生成的脱敏部署组合定义 JSON，供 Web Viewer 按虚拟 URL 从资产清单加载。 */
export type GeneratedDeploymentComposition = {
  libraryId: string;
  revision: string;
  destinationRelativePath: string;
  logicalUrl: string;
  content: string;
};

/** 写入所有脱敏部署组合定义 JSON，并返回可并入 asset-manifest.json 的真实字节与哈希记录。 */
export async function writeGeneratedDeploymentCompositions(
  stagingRoot: string,
  compositions: readonly GeneratedDeploymentComposition[],
  copiedAssets: readonly DeploymentCopiedFile[],
  signal: AbortSignal,
): Promise<DeploymentCopiedFile[]> {
  throwIfDeploymentExportAborted(signal);
  if (compositions.length === 0) return [];

  const occupiedDestinations = new Set<string>();
  const occupiedUrls = new Set<string>();
  for (const file of copiedAssets) {
    occupiedDestinations.add(
      toLocalPathKey(resolveDeploymentDestination(stagingRoot, file.destinationRelativePath)),
    );
    if (file.logicalUrl) occupiedUrls.add(file.logicalUrl);
  }

  const plans = new Map<
    string,
    { composition: GeneratedDeploymentComposition; destination: string }
  >();
  const plannedUrls = new Set<string>();
  // 先校验整组计划，避免路径冲突或标识不匹配时留下部分写入文件。
  for (const composition of compositions) {
    throwIfDeploymentExportAborted(signal);
    const expectedPath = createDeploymentCompositionRelativePath(
      composition.libraryId,
      composition.revision,
    );
    const expectedUrl = createDeploymentCompositionUrl(
      composition.libraryId,
      composition.revision,
    );
    if (
      composition.destinationRelativePath !== expectedPath
      || composition.logicalUrl !== expectedUrl
    ) {
      throw new Error('部署组合定义路径或 logicalUrl 与约定契约不匹配。');
    }
    const destination = resolveDeploymentDestination(stagingRoot, composition.destinationRelativePath);
    const destinationKey = toLocalPathKey(destination);
    if (occupiedDestinations.has(destinationKey) || occupiedUrls.has(composition.logicalUrl)) {
      throw new Error('部署组合定义与现有部署资源冲突。');
    }
    const previous = plans.get(destinationKey);
    if (previous) {
      if (
        previous.composition.libraryId !== composition.libraryId
        || previous.composition.revision !== composition.revision
        || previous.composition.logicalUrl !== composition.logicalUrl
        || previous.composition.content !== composition.content
      ) {
        throw new Error('部署组合定义重复但内容或标识冲突。');
      }
      continue;
    }
    if (plannedUrls.has(composition.logicalUrl)) {
      throw new Error('部署组合定义 logicalUrl 冲突。');
    }
    plannedUrls.add(composition.logicalUrl);
    plans.set(destinationKey, { composition, destination });
  }

  const written: DeploymentCopiedFile[] = [];
  for (const { composition, destination } of plans.values()) {
    throwIfDeploymentExportAborted(signal);
    const bytes = Buffer.from(composition.content, 'utf8');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, bytes, { flag: 'wx', signal });
    const stat = await fs.stat(destination);
    throwIfDeploymentExportAborted(signal);
    if (stat.size !== bytes.byteLength) {
      throw new Error('部署组合定义最终字节数与写入内容不一致。');
    }
    written.push({
      sourcePath: destination,
      relativePath: composition.destinationRelativePath,
      destinationRelativePath: composition.destinationRelativePath,
      logicalUrl: composition.logicalUrl,
      kind: 'metadata',
      size: bytes.byteLength,
      mtimeMs: stat.mtimeMs,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
  }
  return written;
}
