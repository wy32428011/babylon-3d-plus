/**
 * 编辑器受控本地资产路径判定工具（统一模型选型、立库 CAD 复核与发布守门员口径）。
 *
 * 真实 Electron 桌面端中，通过模型库/工程/共享库/平台隔离工程/版本快照/内置包导入的资产，
 * `AssetEntry.path` 与 `.scene.json` 中的 `sourcePath` 普遍存储为本机完整绝对路径
 * （例如 `D:\Projects\Warehouse\Assets\Models\Rack\rack.glb`），不能把所有绝对路径一刀切判为“项目外路径”。
 * 本模块按编辑器真实受控目录结构及可选当前工程根目录区分：
 * - 合法受控资产路径（安全相对路径，或命中受控项目/共享/平台/缓存快照/内置包锚点的本机绝对路径）；
 * - 项目外非受控路径（桌面/交付/临时目录或跨项目绝对路径、Windows 驱动器相对路径、UNC 共享路径或 `file://` URL）；
 * - 不安全/损坏路径（含控制字符、`..` / 非法 `.` 路径穿越段或畸形 `editor-asset://` URL）。
 */

const WINDOWS_DRIVE_ABSOLUTE_REGEX = /^[a-zA-Z]:[\\/]/;
const WINDOWS_DRIVE_RELATIVE_REGEX = /^[a-zA-Z]:(?![\\/])/;
const WINDOWS_DRIVE_NORMALIZED_REGEX = /^[a-zA-Z]:\//;
const HTTP_URL_SCHEME_REGEX = /^https?:/i;
const MULTI_CHAR_URL_SCHEME_REGEX = /^[a-zA-Z][a-zA-Z\d+.-]+:/;
const PLATFORMS_PROJECT_ROOT_REGEX = /^(.*\/platforms\/[a-f0-9]{64}\/projects\/[^/]+)(?:\/|$)/i;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * 编辑器全局共享与随应用分发的内置受控目录锚点（独立于单个打开工程根目录存在）：
 * 1. `SharedResources/{Assets,.babylon-editor}/<...>`
 * 2. `builtin-model-packages/<...>`
 * 3. `builtin-skyboxes/<...>` / `builtin-skybox-environments/<...>`
 */
const GLOBAL_SHARED_MANAGED_ANCHOR_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)sharedresources\/(?:assets|\.babylon-editor)\/[^/]+/i,
];

const BUILTIN_MANAGED_ANCHOR_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)builtin-model-packages\/[^/]+/i,
  /(?:^|\/)builtin-skybox(?:es|-environments)\/[^/]+/i,
];

/**
 * 编辑器项目级受控绝对路径目录锚点（与 `projectAssetStore.ts` / `localSceneResourceRecovery.ts` / `dataPlatformModelIncrementalSync.ts` 对齐）：
 * 1. `Assets/{Models,Compositions,Environments,Skyboxes,Images,Cad,LightingBakes,OpeningPackages,OpeningAssets}/<...>`
 * 2. `.babylon-editor/{scene-model-versions,scene-model-sync,inspection-model-versions,data-platform-cache}/<...>`
 * 3. `Platforms/<64hex>/Projects/<projectId>/{Assets,.babylon-editor,Scenes}/<...>`
 */
const PROJECT_MANAGED_ABSOLUTE_ANCHOR_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)assets\/(?:models|compositions|environments|skyboxes|images|cad|lightingbakes|openingpackages|openingassets)\/[^/]+/i,
  /(?:^|\/)\.babylon-editor\/(?:scene-model-versions|scene-model-sync|inspection-model-versions|data-platform-cache)\/[^/]+/i,
  /(?:^|\/)platforms\/[a-f0-9]{64}\/projects\/[^/]+\/(?:assets|\.babylon-editor|scenes)\/[^/]+/i,
];

export type ManagedAssetPathClassification =
  | 'empty'
  | 'unsafe'
  | 'remote_url'
  | 'managed_relative'
  | 'managed_absolute'
  | 'external_unmanaged';

export interface ManagedAssetPathOptions {
  /** 可选当前已打开工程的本机磁盘根目录；传入时可精确拦截其他无关工程或外部目录的 `Assets/...` 绝对路径。 */
  projectRoot?: string | null;
  /** 可选当前数据中台共享资源根目录；传入时同时约束共享资源路径必须位于该根内。 */
  sharedResourcesRoot?: string | null;
  /** 可选旧版工作区根目录（仅兼容其 `Assets/...` 子树，与 `digitalTwinModelRecovery.ts` 一致）。 */
  legacyWorkspaceRoot?: string | null;
}

export type ManagedAssetReferenceStatus = 'managed' | 'external_unmanaged' | 'broken_or_unsafe';

function normalizeSlashPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+/g, '/');
}

function normalizeRootPath(rawRoot: string | null | undefined): string | null {
  if (!rawRoot || !rawRoot.trim() || hasAsciiControlChar(rawRoot)) return null;
  const normalized = normalizeSlashPath(rawRoot.trim()).replace(/\/+$/, '');
  if (!normalized || normalized.split('/').some((seg) => seg === '..' || seg === '.')) {
    return null;
  }
  const isAbs =
    WINDOWS_DRIVE_NORMALIZED_REGEX.test(normalized) || normalized.startsWith('/');
  return isAbs ? normalized : null;
}

function isNormalizedPathInsideOrEqual(root: string, candidate: string): boolean {
  const isWin =
    WINDOWS_DRIVE_NORMALIZED_REGEX.test(root) || WINDOWS_DRIVE_NORMALIZED_REGEX.test(candidate);
  const normRoot = (isWin ? root.toLowerCase() : root).replace(/\/+$/, '');
  const normCand = (isWin ? candidate.toLowerCase() : candidate).replace(/\/+$/, '');
  if (!normRoot) return false;
  return normCand === normRoot || normCand.startsWith(`${normRoot}/`);
}

function hasUnsafePathSegments(normalizedPath: string, allowLeadingDot: boolean): boolean {
  const segments = normalizedPath.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === '..') return true;
    if (seg === '.') {
      if (!(allowLeadingDot && i === 0)) {
        return true;
      }
    }
  }
  return false;
}

function hasNonEmptyFileOrChildSegmentAfterAnchor(normalizedPath: string): boolean {
  const trimmedTrailing = normalizedPath.replace(/\/+$/, '');
  if (!trimmedTrailing) return false;
  const lastSeg = trimmedTrailing.split('/').pop() ?? '';
  return Boolean(lastSeg && lastSeg !== '.' && lastSeg !== '..');
}

function inferWorkspaceRootFromIsolatedProjectRoot(projectRoot: string): string | null {
  const match = PLATFORMS_PROJECT_ROOT_REGEX.exec(projectRoot);
  if (!match) return null;
  const platformsIdx = projectRoot.toLowerCase().lastIndexOf('/platforms/');
  if (platformsIdx <= 0) return null;
  return projectRoot.slice(0, platformsIdx);
}

function isManagedAbsoluteNormalizedPath(
  normalizedPath: string,
  options?: ManagedAssetPathOptions,
): boolean {
  if (!hasNonEmptyFileOrChildSegmentAfterAnchor(normalizedPath)) {
    return false;
  }

  // 1. 随应用分发的内置资源包目录始终属于受控目录
  if (BUILTIN_MANAGED_ANCHOR_PATTERNS.some((pattern) => pattern.test(normalizedPath))) {
    return true;
  }

  const sharedRoot = normalizeRootPath(options?.sharedResourcesRoot);
  const projectRoot = normalizeRootPath(options?.projectRoot);
  const legacyWorkspaceRoot = normalizeRootPath(options?.legacyWorkspaceRoot);

  // 2. 数据中台共享资源目录：命中 SharedResources/{Assets,.babylon-editor}/...
  const matchesGlobalSharedAnchor = GLOBAL_SHARED_MANAGED_ANCHOR_PATTERNS.some((pattern) =>
    pattern.test(normalizedPath),
  );
  if (matchesGlobalSharedAnchor) {
    if (sharedRoot) {
      return isNormalizedPathInsideOrEqual(sharedRoot, normalizedPath);
    }
    return true;
  }
  if (
    sharedRoot &&
    isNormalizedPathInsideOrEqual(sharedRoot, normalizedPath) &&
    PROJECT_MANAGED_ABSOLUTE_ANCHOR_PATTERNS.some((pattern) => pattern.test(normalizedPath))
  ) {
    return true;
  }

  // 3. 项目级受控锚点
  const matchesProjectAnchor = PROJECT_MANAGED_ABSOLUTE_ANCHOR_PATTERNS.some((pattern) =>
    pattern.test(normalizedPath),
  );
  if (!matchesProjectAnchor) {
    return false;
  }

  // 4. 若已提供当前工程根目录，必须落在当前工程根（或同工作区旧版 Assets 子树）内，精准拦截跨项目路径
  if (projectRoot) {
    if (isNormalizedPathInsideOrEqual(projectRoot, normalizedPath)) {
      return true;
    }
    const allowedLegacyRoots: string[] = [];
    if (legacyWorkspaceRoot) {
      allowedLegacyRoots.push(`${legacyWorkspaceRoot}/Assets`);
    }
    const inferredWorkspace = inferWorkspaceRootFromIsolatedProjectRoot(projectRoot);
    if (inferredWorkspace) {
      allowedLegacyRoots.push(`${inferredWorkspace}/Assets`);
    }
    return allowedLegacyRoots.some((root) => isNormalizedPathInsideOrEqual(root, normalizedPath));
  }

  return true;
}

function classifyPathInternal(
  rawPath: string,
  depth: number,
  options?: ManagedAssetPathOptions,
): ManagedAssetPathClassification {
  const trimmed = rawPath.trim();
  if (!trimmed) return 'empty';
  if (hasAsciiControlChar(trimmed)) return 'unsafe';

  if (/^editor-asset:/i.test(trimmed)) {
    if (depth >= 1) return 'unsafe';
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password || parsed.port) {
        return 'unsafe';
      }
      const host = parsed.hostname.toLowerCase();
      const rawPathname = parsed.pathname.slice(1);
      if (!rawPathname) return 'unsafe';
      const decoded = decodeURIComponent(rawPathname);
      if (!decoded.trim() || hasAsciiControlChar(decoded)) return 'unsafe';
      if (host === 'project') {
        const innerTrimmed = decoded.trim();
        if (
          WINDOWS_DRIVE_ABSOLUTE_REGEX.test(innerTrimmed) ||
          WINDOWS_DRIVE_RELATIVE_REGEX.test(innerTrimmed) ||
          innerTrimmed.startsWith('/') ||
          innerTrimmed.startsWith('\\') ||
          MULTI_CHAR_URL_SCHEME_REGEX.test(innerTrimmed)
        ) {
          return 'unsafe';
        }
        const normalized = normalizeSlashPath(innerTrimmed);
        if (hasUnsafePathSegments(normalized, true)) return 'unsafe';
        return 'managed_relative';
      }
      if (host === 'local') {
        const innerTrimmed = decoded.trim();
        // 禁止嵌套 URL scheme（如 editor-asset://local/editor-asset://... 或 http://...）
        if (
          MULTI_CHAR_URL_SCHEME_REGEX.test(innerTrimmed) &&
          !WINDOWS_DRIVE_ABSOLUTE_REGEX.test(innerTrimmed) &&
          !WINDOWS_DRIVE_RELATIVE_REGEX.test(innerTrimmed)
        ) {
          return 'unsafe';
        }
        return classifyPathInternal(innerTrimmed, depth + 1, options);
      }
      return 'unsafe';
    } catch {
      return 'unsafe';
    }
  }

  if (/^file:/i.test(trimmed)) {
    return 'external_unmanaged';
  }

  // Windows 盘符相对路径（例如 C:Assets\Models\rack.glb）无根斜杠，既非远程 URL 也非受控路径
  if (WINDOWS_DRIVE_RELATIVE_REGEX.test(trimmed)) {
    const normalized = normalizeSlashPath(trimmed);
    if (hasUnsafePathSegments(normalized, false)) return 'unsafe';
    return 'external_unmanaged';
  }

  if (HTTP_URL_SCHEME_REGEX.test(trimmed)) {
    return 'remote_url';
  }

  if (MULTI_CHAR_URL_SCHEME_REGEX.test(trimmed) && !WINDOWS_DRIVE_ABSOLUTE_REGEX.test(trimmed)) {
    return 'unsafe';
  }

  // UNC 跨机共享路径（\\server\share\... 或 //server/share/...）视为非受控外部路径
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    const uncNorm = trimmed.replace(/\\/g, '/');
    if (hasUnsafePathSegments(uncNorm, false)) return 'unsafe';
    return 'external_unmanaged';
  }

  const normalized = normalizeSlashPath(trimmed);
  const isAbsolute =
    WINDOWS_DRIVE_NORMALIZED_REGEX.test(normalized) || normalized.startsWith('/');
  if (hasUnsafePathSegments(normalized, !isAbsolute)) {
    return 'unsafe';
  }

  if (!isAbsolute) {
    return 'managed_relative';
  }

  return isManagedAbsoluteNormalizedPath(normalized, options)
    ? 'managed_absolute'
    : 'external_unmanaged';
}

/** 分类场景或模型库资源路径的受控状态。 */
export function classifyManagedAssetPath(
  rawPath: string | undefined,
  options?: ManagedAssetPathOptions,
): ManagedAssetPathClassification {
  if (!rawPath) return 'empty';
  return classifyPathInternal(rawPath, 0, options);
}

/**
 * 判断路径是否属于编辑器受控的项目/共享/平台/版本快照/内置包资产路径
 * （含安全相对路径与命中受控目录锚点的本机绝对路径）。
 */
export function isProjectManagedAssetPath(
  rawPath: string | undefined,
  options?: ManagedAssetPathOptions,
): boolean {
  const kind = classifyManagedAssetPath(rawPath, options);
  return kind === 'managed_relative' || kind === 'managed_absolute';
}

/**
 * 判断路径是否为真正的项目外非受控本地路径（例如桌面/交付/临时目录或跨项目绝对路径、驱动器相对路径、UNC 路径或 `file://` URL）。
 * 空白与不安全路径穿越由断链/安全校验单独报错，此处返回 `false` 避免重复误归类。
 */
export function isExternalUnmanagedAssetPath(
  rawPath: string | undefined,
  options?: ManagedAssetPathOptions,
): boolean {
  return classifyManagedAssetPath(rawPath, options) === 'external_unmanaged';
}

/**
 * 联合校验资源引用的 `sourcePath` 与 `sourceUrl`，消除二者口径割裂导致的安全/外部路径漏报：
 * - 任一为空白或 `unsafe`（含 URL 编码 `..`、控制字符、畸形 `editor-asset://`）→ `broken_or_unsafe`；
 * - 否则任一指向项目外非受控路径 → `external_unmanaged`；
 * - 否则 → `managed`。
 */
export function inspectManagedAssetReference(
  sourcePath: string | undefined,
  sourceUrl: string | undefined,
  options?: ManagedAssetPathOptions,
): {
  status: ManagedAssetReferenceStatus;
  pathKind: ManagedAssetPathClassification;
  urlKind: ManagedAssetPathClassification;
  externalTarget: string | null;
} {
  const pathKind = classifyManagedAssetPath(sourcePath, options);
  const urlKind = classifyManagedAssetPath(sourceUrl, options);

  if (
    pathKind === 'empty' ||
    pathKind === 'unsafe' ||
    urlKind === 'empty' ||
    urlKind === 'unsafe'
  ) {
    return { status: 'broken_or_unsafe', pathKind, urlKind, externalTarget: null };
  }
  if (pathKind === 'external_unmanaged' || urlKind === 'external_unmanaged') {
    const externalTarget =
      pathKind === 'external_unmanaged'
        ? (sourcePath?.trim() ?? null)
        : (sourceUrl?.trim() ?? null);
    return { status: 'external_unmanaged', pathKind, urlKind, externalTarget };
  }
  return { status: 'managed', pathKind, urlKind, externalTarget: null };
}
