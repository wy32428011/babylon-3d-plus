import type { CompositionDefinition } from './compositionTypes.ts';

const EDITOR_ASSET_URL_PREFIX = 'editor-asset://local/';
const COMPOSITION_SEGMENT_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

export const DEPLOYMENT_COMPOSITION_SCHEMA_VERSION = 1 as const;

/**
 * DIST / 独立 Web 导出写入 `project/assets/compositions/<libraryId>/<revision>/composition.json` 的脱敏组合文档。
 * 不包含任何本机路径或编辑器专有字段，成员 modelAsset 的 sourcePath/sourceUrl 与贴图均已改写为部署虚拟 URL。
 */
export type DeploymentCompositionDocument = {
  schemaVersion: typeof DEPLOYMENT_COMPOSITION_SCHEMA_VERSION;
  id: string;
  name: string;
  revision: string;
  memberCount: number;
  definition: CompositionDefinition;
  updatedAt: string;
  contentSha256: string;
  resourceId?: string;
  resourceType?: 'ENV_MODEL';
  remoteRevision?: string;
  sourceKey?: string;
};

/** 判断组合 libraryId 或 revision 是否为可用于部署相对路径的安全标识片段。 */
export function isValidDeploymentCompositionSegment(value: unknown): value is string {
  return typeof value === 'string'
    && COMPOSITION_SEGMENT_PATTERN.test(value)
    && value !== '.'
    && value !== '..';
}

function assertValidDeploymentCompositionSegment(value: string, label: string): string {
  if (!isValidDeploymentCompositionSegment(value)) {
    throw new Error(`${label}格式无效：${String(value)}`);
  }
  return value;
}

/** 生成部署包内脱敏组合定义 JSON 的稳定相对路径（位于 project/assets 下）。 */
export function createDeploymentCompositionRelativePath(libraryId: string, revision: string): string {
  const safeLibraryId = assertValidDeploymentCompositionSegment(libraryId, '组合 libraryId');
  const safeRevision = assertValidDeploymentCompositionSegment(revision, '组合 revision');
  return `project/assets/compositions/${encodeURIComponent(safeLibraryId)}/${encodeURIComponent(safeRevision)}/composition.json`;
}

/** 生成部署版组合定义 JSON 的虚拟 editor-asset URL，与 asset-manifest.json 的 logicalUrl 编码保持严格一致。 */
export function createDeploymentCompositionUrl(libraryId: string, revision: string): string {
  const relativePath = createDeploymentCompositionRelativePath(libraryId, revision);
  return `${EDITOR_ASSET_URL_PREFIX}${encodeURIComponent(relativePath)}`;
}
