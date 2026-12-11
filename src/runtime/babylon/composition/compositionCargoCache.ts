import type { CompositionLibraryEntry } from '../../../../electron/shared/compositionTypes';
import { validateComposition } from '../../../../electron/shared/compositionValidation';
import {
  createDeploymentCompositionUrl,
  DEPLOYMENT_COMPOSITION_SCHEMA_VERSION,
  type DeploymentCompositionDocument,
} from '../../../../electron/shared/deploymentCompositionUrl';
import { readUtf8ResponseText } from '../../../shared/text/strictUtf8';
import { isLocalEditorAssetUrl, resolveRuntimeAssetUrl } from '../../assets/editorAssetUrl';
import { fetchRuntimeAsset } from '../../assets/runtimeAssetFetch';
import { isPlainRecord } from '../runtimeValueUtils';

/** 与桌面端组合定义大小上限保持一致（10 MB）。 */
const MAX_DEPLOYMENT_COMPOSITION_BYTES = 10 * 1024 * 1024;

/**
 * 组合库条目的模块级 Promise 缓存：同一 libraryId+revision 并发只发一次 IPC 或一次资产读取，
 * entry 内容不可变（revision 钉死）可跨预览复用；失败不缓存，允许上层重试。
 */
const compositionEntryCache = new Map<string, Promise<CompositionLibraryEntry>>();

/** 按部署清单解析组合定义 URL；未安装清单或清单未命中时明确报错，避免直接 fetch 虚拟协议。 */
function resolveDeploymentCompositionRuntimeUrl(libraryId: string, revision: string): string {
  const virtualUrl = createDeploymentCompositionUrl(libraryId, revision);
  let resolvedUrl: string;
  try {
    resolvedUrl = resolveRuntimeAssetUrl(virtualUrl);
  } catch {
    resolvedUrl = virtualUrl;
  }
  if (isLocalEditorAssetUrl(resolvedUrl)) {
    throw new Error(`部署资源清单缺少组合定义：${libraryId}（revision ${revision}）。`);
  }
  return resolvedUrl;
}

/** 校验并组装部署版组合定义 JSON 为运行时可消费的 CompositionLibraryEntry。 */
function parseDeploymentCompositionDocument(
  raw: unknown,
  expectedLibraryId: string,
  expectedRevision: string,
): CompositionLibraryEntry {
  if (!isPlainRecord(raw)) {
    throw new Error(`组合定义格式无效：${expectedLibraryId}（revision ${expectedRevision}）。`);
  }

  const doc = raw as Partial<DeploymentCompositionDocument>;
  if (doc.schemaVersion !== DEPLOYMENT_COMPOSITION_SCHEMA_VERSION) {
    throw new Error(
      `组合定义 schemaVersion 不受支持：${expectedLibraryId}（revision ${expectedRevision}）。`,
    );
  }
  if (doc.id !== expectedLibraryId || doc.revision !== expectedRevision) {
    throw new Error(
      `组合定义标识与请求不匹配：${expectedLibraryId}（revision ${expectedRevision}）。`,
    );
  }
  if (typeof doc.name !== 'string' || !doc.name.trim()) {
    throw new Error(`组合定义缺少有效名称：${expectedLibraryId}（revision ${expectedRevision}）。`);
  }
  if (
    typeof doc.memberCount !== 'number'
    || !Number.isInteger(doc.memberCount)
    || doc.memberCount < 0
  ) {
    throw new Error(
      `组合定义 memberCount 无效：${expectedLibraryId}（revision ${expectedRevision}）。`,
    );
  }
  if (typeof doc.updatedAt !== 'string' || typeof doc.contentSha256 !== 'string') {
    throw new Error(`组合定义缺少元数据字段：${expectedLibraryId}（revision ${expectedRevision}）。`);
  }
  if (doc.resourceId !== undefined && typeof doc.resourceId !== 'string') {
    throw new Error(`组合定义 resourceId 无效：${expectedLibraryId}（revision ${expectedRevision}）。`);
  }
  if (doc.resourceType !== undefined && doc.resourceType !== 'ENV_MODEL') {
    throw new Error(
      `组合定义 resourceType 无效：${expectedLibraryId}（revision ${expectedRevision}）。`,
    );
  }
  if (doc.remoteRevision !== undefined && typeof doc.remoteRevision !== 'string') {
    throw new Error(
      `组合定义 remoteRevision 无效：${expectedLibraryId}（revision ${expectedRevision}）。`,
    );
  }
  if (doc.sourceKey !== undefined && typeof doc.sourceKey !== 'string') {
    throw new Error(`组合定义 sourceKey 无效：${expectedLibraryId}（revision ${expectedRevision}）。`);
  }

  validateComposition(doc.definition);
  for (const node of doc.definition.nodes) {
    if (node.components.modelAsset === undefined) continue;
    const modelAsset = node.components.modelAsset;
    if (
      !isPlainRecord(modelAsset)
      || typeof modelAsset.sourcePath !== 'string'
      || !modelAsset.sourcePath.trim()
      || typeof modelAsset.sourceUrl !== 'string'
      || !isLocalEditorAssetUrl(modelAsset.sourceUrl)
    ) {
      throw new Error(`组合成员“${node.name}”缺少有效的部署模型地址。`);
    }
  }

  return {
    id: doc.id,
    name: doc.name,
    revision: doc.revision,
    memberCount: doc.memberCount,
    definition: doc.definition,
    packagePath: '',
    updatedAt: doc.updatedAt,
    contentSha256: doc.contentSha256,
    ...(doc.resourceId !== undefined ? { resourceId: doc.resourceId } : {}),
    ...(doc.resourceType !== undefined ? { resourceType: doc.resourceType } : {}),
    ...(doc.remoteRevision !== undefined ? { remoteRevision: doc.remoteRevision } : {}),
    ...(doc.sourceKey !== undefined ? { sourceKey: doc.sourceKey } : {}),
    syncStatus: 'synced',
  };
}

/** Web Viewer 回退路径：通过部署资源清单加载脱敏组合定义 JSON。 */
async function loadCompositionEntryFromDeployment(
  libraryId: string,
  revision: string,
): Promise<CompositionLibraryEntry> {
  const runtimeUrl = resolveDeploymentCompositionRuntimeUrl(libraryId, revision);
  const response = await fetchRuntimeAsset(
    runtimeUrl,
    undefined,
    undefined,
    MAX_DEPLOYMENT_COMPOSITION_BYTES,
  );
  if (!response.ok) {
    throw new Error(
      `读取组合定义失败（HTTP ${response.status}）：${libraryId}（revision ${revision}）。`,
    );
  }

  const rawText = await readUtf8ResponseText(response, `组合定义 ${libraryId}`);
  if (rawText.length > MAX_DEPLOYMENT_COMPOSITION_BYTES) {
    throw new Error(`组合定义超过 10 MB 上限：${libraryId}（revision ${revision}）。`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new Error(`组合定义 JSON 解析失败：${libraryId}（revision ${revision}）。`, {
      cause: error,
    });
  }

  return parseDeploymentCompositionDocument(parsed, libraryId, revision);
}

/** 按 libraryId+revision 加载组合库条目；条目不存在或加载失败时 reject。 */
export function getCompositionLibraryEntry(
  libraryId: string,
  revision: string,
): Promise<CompositionLibraryEntry> {
  const key = `${libraryId}:${revision}`;
  const cached = compositionEntryCache.get(key);
  if (cached) return cached;

  const pending =
    typeof window !== 'undefined' && window.editorApi?.loadComposition
      ? window.editorApi.loadComposition(libraryId, revision).then((entry) => {
        if (!entry) throw new Error(`组合库条目不存在：${libraryId}（revision ${revision}）。`);
        return entry;
      })
      : loadCompositionEntryFromDeployment(libraryId, revision);

  pending.catch(() => {
    if (compositionEntryCache.get(key) === pending) compositionEntryCache.delete(key);
  });
  compositionEntryCache.set(key, pending);
  return pending;
}

/** 预览停止/场景卸载时清空缓存，防止组合库删除后旧 entry 长期驻留。 */
export function clearCompositionCache(): void {
  compositionEntryCache.clear();
}
