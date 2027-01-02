import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { replaceAsciiControlCharacters } from '../shared/asciiControlCharacters.ts';
import { getClickEventModelResourceKey } from '../shared/clickEventModelIdentity.ts';
import { decodeAssetUrl } from './assetRegistry.ts';
import {
  throwIfDeploymentExportAborted,
  toDeploymentPath,
  toLocalPathKey,
  type DeploymentAssetKind,
  type SafeSourceFile,
} from './deploymentExportFileSystem.ts';
import { isPlainRecord as isPlainObject } from './ipcSharedUtils.ts';

export const EDITOR_ASSET_URL_PREFIX = 'editor-asset://local/';
export const MODEL_EXTENSIONS = new Set(['.glb', '.gltf']);
export const SCRIPT_EXTENSION = '.ts';
export const SCRIPT_DECLARATION_EXTENSION = '.d.ts';

const PLATFORM_IMAGE_REFERENCE_PREFIX = 'editor-image://platform/';
const PLATFORM_IMAGE_ICON_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

function isPlatformImageReference(value: string): boolean {
  if (!value.startsWith(PLATFORM_IMAGE_REFERENCE_PREFIX)) return false;
  return PLATFORM_IMAGE_ICON_KEY_PATTERN.test(value.slice(PLATFORM_IMAGE_REFERENCE_PREFIX.length));
}

const SECRET_DEPLOYMENT_FILE_EXTENSIONS = new Set(['.pem', '.key', '.pfx', '.p12']);
const SECRET_DEPLOYMENT_FILE_NAMES = new Set([
  '.env',
  '.npmrc',
  '.yarnrc',
  '.netrc',
  'credentials.json',
  'secrets.json',
  'token.json',
  'id_rsa',
  'id_ed25519',
]);
const SECRET_DEPLOYMENT_DIRECTORY_NAMES = new Set(['.git', '.hg', '.svn']);
const NON_RUNTIME_DEPLOYMENT_FILE_EXTENSIONS = new Set([
  '.psd',
  '.blend',
  '.blend1',
  '.fbx',
  '.max',
  '.bak',
  '.log',
  '.tmp',
  '.old',
  '.orig',
  '.zip',
  '.7z',
  '.rar',
]);
const NON_RUNTIME_DEPLOYMENT_DIRECTORY_NAMES = new Set(['node_modules']);

export type PlainObject = Record<string, unknown>;
export type BundleCategory =
  | 'models'
  | 'environments'
  | 'skyboxes'
  | 'cad'
  | 'gis'
  | 'scripts'
  | 'images'
  | 'openings'
  | 'opening-assets'
  | 'lighting-bakes';

export type AuditBundleDescriptor = {
  category: BundleCategory;
  sourceRoot: string;
  copyCompleteDirectory: boolean;
  destinationRoot: string;
};

export type TextureProjectContext = {
  projectRoot: string;
  sharedResourcesRoot: string | null;
  platformImagePaths?: ReadonlyMap<string, string>;
  findSyncedImage?: (
    candidateRoots: readonly string[],
    reference: string,
  ) => Promise<{ filePath: string } | null>;
};

export type RewriteClickEventBindingInput = {
  deviceType: PlainObject;
  sourcePath: string;
  resourceKey?: string;
  localPathSha256?: string;
  portablePathSha256?: string;
};

export type RewriteEnvironmentInput = {
  environment: PlainObject;
  bundle: { destinationRoot: string };
  variantPaths: Array<{ variant: PlainObject; sourcePath: string; originalSourceUrl: string | null }>;
  originalActiveVariantUrl: string | null;
};

export type RewriteCadInput = {
  cad: PlainObject;
  sourcePath: string;
};

export type RewriteGisVectorInput = {
  layer: PlainObject;
  sourcePath: string;
};

/**
 * 有界并发映射执行器：最多保持 `concurrency` 路在途任务，按原数组下标顺序返回结果；
 * 每次领取任务前校验 `checkAbort(signal)`，遇错立即停止领取新任务并在在途任务收敛后按最小失败下标确定性抛出
 * （若存在中止错误则优先抛出中止错误）。
 */
export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  checkAbort: (abortSignal: AbortSignal) => void,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  checkAbort(signal);
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(Math.trunc(concurrency) || 1, items.length));
  let nextIndex = 0;
  let stopDispatching = false;
  let firstErrorIndex = Number.POSITIVE_INFINITY;
  let firstError: unknown;
  let abortError: unknown;
  let hasAbortError = false;

  const runners = Array.from({ length: workerCount }, async () => {
    while (!stopDispatching && nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      try {
        checkAbort(signal);
        results[currentIndex] = await worker(items[currentIndex], currentIndex);
      } catch (error) {
        stopDispatching = true;
        const isAbort = signal.aborted || (error instanceof Error && error.name === 'AbortError');
        if (isAbort && !hasAbortError) {
          hasAbortError = true;
          abortError = error;
        }
        if (currentIndex < firstErrorIndex) {
          firstErrorIndex = currentIndex;
          firstError = error;
        }
      }
    }
  });

  await Promise.all(runners);
  if (hasAbortError) throw abortError;
  if (firstErrorIndex < Number.POSITIVE_INFINITY) throw firstError;
  checkAbort(signal);
  return results;
}

/** 审计完整模型/环境包：明确秘密文件阻断导出，非运行时文件仅给出聚合警告。 */
export function auditDeploymentPackageFiles(
  bundle: Pick<AuditBundleDescriptor, 'copyCompleteDirectory' | 'category'>,
  files: SafeSourceFile[],
  warnings: string[],
): void {
  if (!bundle.copyCompleteDirectory || (bundle.category !== 'models' && bundle.category !== 'environments')) return;

  const secretFile = files.find((file) => isExplicitSecretDeploymentFile(file.relativePath));
  if (secretFile) {
    const packageLabel = bundle.category === 'models' ? '模型' : '环境';
    throw new Error(`完整复制的${packageLabel}包包含疑似凭据或版本控制文件：${toDeploymentPath(secretFile.relativePath)}。请移出或清理后重新导出。`);
  }

  let nonRuntimeFileCount = 0;
  const examples: string[] = [];
  for (const file of files) {
    if (!isKnownNonRuntimeDeploymentFile(file.relativePath)) continue;
    nonRuntimeFileCount += 1;
    if (examples.length < 8) examples.push(toDeploymentPath(file.relativePath));
  }

  if (nonRuntimeFileCount > 0) {
    const packageLabel = bundle.category === 'models' ? '模型' : '环境';
    const omittedCount = nonRuntimeFileCount - examples.length;
    const omittedText = omittedCount > 0 ? `，另有 ${omittedCount} 个` : '';
    warnings.push(`完整复制的${packageLabel}包包含 ${nonRuntimeFileCount} 个可能非运行时文件：${examples.join('、')}${omittedText}。这些文件已按完整包规则保留，请确认部署体积和公开内容。`);
  }
}

/** 判断相对路径是否命中高置信度秘密文件或版本控制目录。 */
export function isExplicitSecretDeploymentFile(relativePath: string): boolean {
  const normalizedPath = toDeploymentPath(relativePath).toLowerCase();
  const pathSegments = normalizedPath.split('/').filter(Boolean);
  const fileName = pathSegments[pathSegments.length - 1] ?? '';
  if (pathSegments.some((segment) => SECRET_DEPLOYMENT_DIRECTORY_NAMES.has(segment))) return true;
  if (SECRET_DEPLOYMENT_FILE_NAMES.has(fileName) || fileName.startsWith('.env.')) return true;
  if (/^service-account.*\.json$/i.test(fileName)) return true;
  return SECRET_DEPLOYMENT_FILE_EXTENSIONS.has(path.posix.extname(fileName));
}

/** 判断相对路径是否属于常见设计源文件、备份、日志或依赖目录。 */
export function isKnownNonRuntimeDeploymentFile(relativePath: string): boolean {
  const normalizedPath = toDeploymentPath(relativePath).toLowerCase();
  const pathSegments = normalizedPath.split('/').filter(Boolean);
  if (pathSegments.some((segment) => NON_RUNTIME_DEPLOYMENT_DIRECTORY_NAMES.has(segment))) return true;
  const fileName = pathSegments[pathSegments.length - 1] ?? '';
  return NON_RUNTIME_DEPLOYMENT_FILE_EXTENSIONS.has(path.posix.extname(fileName));
}

/** 解析模型参数中的贴图引用为本地文件；支持数据中台稳定引用与便携 Assets/Images URL。 */
export async function resolveModelTextureImagePath(
  value: string,
  projectContext: TextureProjectContext | null,
): Promise<string | null> {
  if (isPlatformImageReference(value)) {
    if (!projectContext) throw new Error('数据中台贴图引用缺少项目上下文，无法解析。');
    if (projectContext.platformImagePaths) {
      const imagePath = projectContext.platformImagePaths.get(value);
      if (!imagePath) throw new Error(`模型参数引用的数据中台图片未进入本次源工程快照：${value}`);
      return imagePath;
    }
    const sharedRoot = projectContext.sharedResourcesRoot;
    const legacyRoot = sharedRoot && path.basename(sharedRoot).toLowerCase() === 'sharedresources' ? path.dirname(sharedRoot) : null;
    // 本地场景优先共享缓存，兼容尚未迁移的工作区图片；独立导出不依赖业务项目绑定。
    const candidateRoots = [...new Set([
      ...(legacyRoot && toLocalPathKey(legacyRoot) === toLocalPathKey(projectContext.projectRoot) ? [] : [projectContext.projectRoot]),
      ...(sharedRoot ? [sharedRoot] : []),
      ...(legacyRoot ? [legacyRoot] : []),
    ])];
    if (!projectContext.findSyncedImage) {
      throw new Error(`模型参数引用的数据中台图片缺少同步索引解析器：${value}`);
    }
    const entry = await projectContext.findSyncedImage(candidateRoots, value);
    if (!entry) throw new Error(`模型参数引用的数据中台图片未同步到当前项目：${value}`);
    return entry.filePath;
  }
  const trimmed = value.trim();
  if (!trimmed.startsWith(EDITOR_ASSET_URL_PREFIX)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(new URL(trimmed).pathname.slice(1));
  } catch {
    return null;
  }
  const normalizedDecoded = decoded.replace(/\\/g, '/');
  if (!/^assets\/images\//i.test(normalizedDecoded)) return null;
  if (!projectContext) throw new Error('便携贴图引用缺少项目上下文，无法解析。');
  return path.resolve(projectContext.projectRoot, decoded);
}

/** 递归收集模型参数值中的贴图引用，返回原始引用到本地文件的映射。 */
export async function collectModelTextureImagePaths(
  asset: PlainObject,
  projectContext: TextureProjectContext | null,
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const parameterValues = asset.parameterValues;
  if (!isPlainObject(parameterValues)) return new Map();
  const result = new Map<string, string>();
  const pending: unknown[] = Object.values(parameterValues);
  while (pending.length > 0) {
    throwIfDeploymentExportAborted(signal);
    const current = pending.pop();
    if (typeof current === 'string') {
      const imagePath = await resolveModelTextureImagePath(current, projectContext);
      if (imagePath) result.set(current, imagePath);
      continue;
    }
    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    if (isPlainObject(current)) {
      for (const child of Object.values(current)) pending.push(child);
    }
  }
  return result;
}

/** 递归把模型参数值中匹配的贴图引用替换为部署虚拟 URL。 */
export function replaceParameterValueStrings(value: unknown, original: string, replacement: string): void {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const item = value[index];
      if (item === original) value[index] = replacement;
      else if (typeof item === 'object' && item !== null) replaceParameterValueStrings(item, original, replacement);
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [childKey, child] of Object.entries(value)) {
    if (child === original) value[childKey] = replacement;
    else if (typeof child === 'object' && child !== null) replaceParameterValueStrings(child, original, replacement);
  }
}

/** 将绑定改写为已打包模型的 URL；不同历史快照仍可通过保留在部署目录中的资源 ID 匹配。 */
export function rewriteClickEventBindingReferences(
  references: RewriteClickEventBindingInput[],
  sourceUrlMap: Map<string, string>,
): void {
  for (const reference of references) {
    const mappedUrl = requireMappedUrl(sourceUrlMap, reference.sourcePath, '点击事件绑定设备类型');
    reference.deviceType.sourcePath = mappedUrl;
    reference.deviceType.sourceUrl = mappedUrl;
    if (reference.resourceKey && getClickEventModelResourceKey(mappedUrl) !== reference.resourceKey) {
      reference.deviceType.resourceKey = reference.resourceKey;
    }
    if (reference.localPathSha256) reference.deviceType.localPathSha256 = reference.localPathSha256;
    if (reference.portablePathSha256) reference.deviceType.portablePathSha256 = reference.portablePathSha256;
    delete reference.deviceType.thumbnailUrl;
    // 部分模型库以本机路径作为条目 ID；发布时替换为稳定标识，避免加载器将设备槽位判为空。
    reference.deviceType.assetId = `deployment-model:${createHash('sha256').update(mappedUrl).digest('hex').slice(0, 24)}`;
  }
}

/** 将环境 packagePath、变体 URL 和 activeVariantUrl 改写为部署虚拟 URL。 */
export function rewriteEnvironmentReferences(
  references: RewriteEnvironmentInput[],
  sourceUrlMap: Map<string, string>,
): void {
  for (const reference of references) {
    reference.environment.packagePath = createVirtualDirectoryUrl(reference.bundle.destinationRoot);
    delete reference.environment.thumbnailUrl;

    let activeVariantUrl: string | null = null;
    for (const { variant, sourcePath, originalSourceUrl } of reference.variantPaths) {
      const variantUrl = requireMappedUrl(sourceUrlMap, sourcePath, '环境变体');
      if (reference.originalActiveVariantUrl && (
        reference.originalActiveVariantUrl === originalSourceUrl
        || localReferenceMatches(reference.originalActiveVariantUrl, sourcePath)
      )) {
        activeVariantUrl = variantUrl;
      }
      variant.sourcePath = variantUrl;
      variant.sourceUrl = variantUrl;
    }

    reference.environment.activeVariantUrl = activeVariantUrl
      ?? requireMappedUrl(sourceUrlMap, reference.variantPaths[0]?.sourcePath ?? '', '环境默认变体');
  }
}

/** 将 CAD sourcePath/sourceUrl 改写为部署虚拟 URL。 */
export function rewriteCadReferences(references: RewriteCadInput[], sourceUrlMap: Map<string, string>): void {
  for (const reference of references) {
    const cadUrl = requireMappedUrl(sourceUrlMap, reference.sourcePath, 'CAD 资源');
    reference.cad.sourcePath = cadUrl;
    reference.cad.sourceUrl = cadUrl;
  }
}

/** 将本地 GeoJSON 矢量图层 sourceUrl 改写为部署虚拟 URL，保证 DIST 自包含且无本机路径泄露。 */
export function rewriteGisVectorReferences(
  references: RewriteGisVectorInput[],
  sourceUrlMap: Map<string, string>,
): void {
  for (const reference of references) {
    const vectorUrl = requireMappedUrl(sourceUrlMap, reference.sourcePath, 'GIS GeoJSON 矢量资源');
    reference.layer.sourceUrl = vectorUrl;
  }
}

/** 从映射表取得资源虚拟 URL；遗漏表示预检与场景引用不一致。 */
export function requireMappedUrl(sourceUrlMap: Map<string, string>, sourcePath: string, label: string): string {
  const logicalUrl = sourceUrlMap.get(toLocalPathKey(sourcePath));
  if (!logicalUrl) throw new Error(`${label}未进入导出资源清单。`);
  return logicalUrl;
}

/** 优先从 sourcePath、其次从 sourceUrl 解出受支持的本地绝对路径。 */
export function resolveLocalAssetPath(sourcePathValue: unknown, sourceUrlValue: unknown, label: string): string {
  const sourcePath = typeof sourcePathValue === 'string' ? sourcePathValue.trim() : '';
  if (sourcePath) {
    if (sourcePath.startsWith(EDITOR_ASSET_URL_PREFIX)) return decodeAssetUrl(sourcePath);
    if (path.isAbsolute(sourcePath) || path.win32.isAbsolute(sourcePath)) return path.resolve(sourcePath);
  }
  const sourceUrl = typeof sourceUrlValue === 'string' ? sourceUrlValue.trim() : '';
  if (sourceUrl.startsWith(EDITOR_ASSET_URL_PREFIX)) return decodeAssetUrl(sourceUrl);
  throw new Error(`${label}缺少可解析的本地绝对路径。`);
}

/** 判断旧 activeVariantUrl 是否指向给定本地文件。 */
export function localReferenceMatches(reference: string, sourcePath: string): boolean {
  try {
    return toLocalPathKey(resolveLocalAssetPath(undefined, reference, '环境活动变体')) === toLocalPathKey(sourcePath);
  } catch {
    return false;
  }
}

/** 记录本次文件/目录清单真实执行的地址变换，供光照签名做受控等价校验。 */
export function createLightingReferenceRewriteMap(
  original: unknown,
  files: ReadonlyMap<string, string>,
  bundles: readonly Pick<AuditBundleDescriptor, 'sourceRoot' | 'destinationRoot'>[],
  projectRoot?: string,
): Map<string, string> {
  const output = new Map<string, string>();
  const directories = new Map(
    bundles.map((bundle) => [toLocalPathKey(bundle.sourceRoot), createVirtualDirectoryUrl(bundle.destinationRoot)]),
  );
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      let local: string;
      try {
        if (value.startsWith(EDITOR_ASSET_URL_PREFIX)) local = decodeAssetUrl(value);
        else if (path.isAbsolute(value) || path.win32.isAbsolute(value)) local = value;
        else return;
        if (!path.isAbsolute(local) && projectRoot) local = path.resolve(projectRoot, local);
      } catch {
        return;
      }
      const mapped = files.get(toLocalPathKey(local)) ?? directories.get(toLocalPathKey(local));
      if (mapped) output.set(value, mapped);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) visit(child);
    }
  };
  visit(original);
  return output;
}

/** 根据资源类别和扩展名生成资产清单 kind。 */
export function inferAssetKind(category: BundleCategory, relativePath: string): DeploymentAssetKind {
  const lowerPath = relativePath.toLowerCase();
  const extension = path.extname(lowerPath);
  if (lowerPath.endsWith(SCRIPT_EXTENSION) || ['.ts', '.js', '.mjs', '.cjs'].includes(extension)) return 'script';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.dds', '.ktx', '.ktx2', '.hdr', '.env', '.exr'].includes(extension)) return 'texture';
  if (['.bin', '.wasm'].includes(extension)) return 'buffer';
  if (extension === '.json' || extension === '.geojson') return 'metadata';
  if (extension === '.dxf' || category === 'cad') return 'cad';
  if (MODEL_EXTENSIONS.has(extension)) return category === 'environments' ? 'environment' : 'model';
  return 'asset';
}

/** 为清单文件生成不含本机路径的 editor-asset 虚拟 URL。 */
export function createVirtualAssetUrl(destinationRelativePath: string): string {
  return `${EDITOR_ASSET_URL_PREFIX}${encodeURIComponent(toDeploymentPath(destinationRelativePath))}`;
}

/** 为资源包目录生成带尾斜杠的 editor-asset 虚拟 URL。 */
export function createVirtualDirectoryUrl(destinationRoot: string): string {
  return `${EDITOR_ASSET_URL_PREFIX}${encodeURIComponent(`${toDeploymentPath(destinationRoot)}/`)}`;
}

/** 生成兼容 Windows 文件名规则的稳定目录片段。 */
export function createSafePathSegment(value: string): string {
  const normalized = replaceAsciiControlCharacters(value.normalize('NFKC'), '_')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 64);
  return normalized || 'asset';
}

/** 从原场景生成默认关闭的浏览器 MQTT 配置，并拒绝不安全地址。 */
export function createRuntimeMqttConfig(source: PlainObject, warnings: string[]): PlainObject {
  const rawAddress = typeof source.address === 'string' ? source.address : '';
  const address = readBoundedString(source.address, 2048);
  const safeAddress = address && isSafeBrowserMqttAddress(rawAddress) ? address : '';
  const subscriptions = sanitizeMqttSubscriptions(source.subscriptions);
  const requestedEnabled = source.enabled === true;
  const enabled = requestedEnabled && Boolean(safeAddress) && subscriptions.length > 0;
  if (address && !safeAddress) warnings.push('原场景 MQTT 地址不适合浏览器部署，runtime-config 已清空地址并保持禁用。');
  if (requestedEnabled && !enabled && safeAddress) warnings.push('原场景 MQTT 已启用但缺少有效订阅，runtime-config 已保持禁用。');

  const simulatorScenario = typeof source.simulatorScenario === 'string' && ['cycle', 'target', 'movement', 'fault'].includes(source.simulatorScenario)
    ? source.simulatorScenario
    : 'cycle';
  const sourceInterval = typeof source.simulatorIntervalMs === 'number' ? source.simulatorIntervalMs : Number.NaN;
  const simulatorIntervalMs = Number.isInteger(sourceInterval) && sourceInterval >= 100 ? sourceInterval : 500;

  return {
    enabled,
    ip: readBoundedString(source.ip, 256),
    address: safeAddress,
    topic: readBoundedString(source.topic, 2048),
    subscriptions,
    simulatorEnabled: false,
    simulatorAssetCode: readBoundedString(source.simulatorAssetCode, 128),
    simulatorScenario,
    simulatorIntervalMs,
  };
}

/** 生成 scene.json 内完全禁用且不携带连接地址的 MQTT 占位配置。 */
export function createDisabledSceneMqttConfig(): PlainObject {
  return {
    enabled: false,
    ip: '',
    address: '',
    topic: '',
    subscriptions: [],
    simulatorEnabled: false,
    simulatorAssetCode: '',
    simulatorScenario: 'cycle',
    simulatorIntervalMs: 500,
  };
}

export type RuntimeConfigViewerPerformanceProfile = 'fidelity' | 'balanced' | 'performance';

export type CreateRuntimeConfigOptions = {
  performanceProfile?: RuntimeConfigViewerPerformanceProfile;
};

/** 生成 Viewer 根目录 runtime-config.json；未显式传入 performanceProfile 时保持历史精简结构。 */
export function createRuntimeConfig(
  exportName: string,
  mqtt: PlainObject,
  options?: CreateRuntimeConfigOptions,
): PlainObject {
  const profile = options?.performanceProfile;
  const isValidProfile = profile === 'fidelity' || profile === 'balanced' || profile === 'performance';
  const viewer: PlainObject = {
    showGrid: false,
    allowCameraControl: true,
    showStatusOverlay: true,
  };
  if (isValidProfile) {
    viewer.performanceProfile = profile;
    if (profile === 'balanced' || profile === 'performance') {
      viewer.opaqueCanvas = true;
      viewer.adaptiveResolution = true;
    }
  }
  return {
    version: 1,
    // 每次生成发布包更新；页面刷新只读取这个小配置以确认缓存版本。
    cacheRevision: randomUUID(),
    page: {
      title: exportName,
      loadingText: '场景加载中...',
      backgroundColor: '#141414',
    },
    paths: {
      scene: './project/scene.json',
      assetManifest: './project/asset-manifest.json',
      assetBase: './project/assets/',
    },
    viewer,
    mqtt,
  };
}

function sanitizeMqttSubscriptions(value: unknown): PlainObject[] {
  if (!Array.isArray(value)) return [];
  const subscriptions: PlainObject[] = [];
  for (const entry of value.slice(0, 32)) {
    if (!isPlainObject(entry)) continue;
    const topic = readBoundedString(entry.topic, 512);
    if (!topic) continue;
    const adapter = sanitizeMqttAdapter(entry.adapter) ?? { kind: 'epv' };
    subscriptions.push({ topic, qos: entry.qos === 1 ? 1 : 0, adapter });
  }
  return subscriptions;
}

function sanitizeMqttAdapter(value: unknown): PlainObject | null {
  if (!isPlainObject(value)) return null;
  if (value.kind === 'epv') {
    const sourceId = readBoundedString(value.sourceId, 128);
    const deviceType = readBoundedString(value.deviceType, 128);
    return { kind: 'epv', ...(sourceId ? { sourceId } : {}), ...(deviceType ? { deviceType } : {}) };
  }
  if (value.kind !== 'json-path') return null;

  const fields: Record<string, string> = {};
  if (isPlainObject(value.fields)) {
    for (const [key, fieldPath] of Object.entries(value.fields).slice(0, 128)) {
      if (typeof fieldPath === 'string' && key.length <= 128 && fieldPath.length <= 256) fields[key] = fieldPath;
    }
  }

  const sourceId = readBoundedString(value.sourceId, 256);
  const deviceTypePath = readBoundedString(value.deviceTypePath, 256);
  const assetCodePath = readBoundedString(value.assetCodePath, 256);
  const timestampPath = readBoundedString(value.timestampPath, 256);
  const sequencePath = readBoundedString(value.sequencePath, 256);
  return {
    kind: 'json-path',
    ...(sourceId ? { sourceId } : {}),
    ...(deviceTypePath ? { deviceTypePath } : {}),
    ...(assetCodePath ? { assetCodePath } : {}),
    ...(timestampPath ? { timestampPath } : {}),
    ...(sequencePath ? { sequencePath } : {}),
    fields,
  };
}

const SENSITIVE_RUNTIME_QUERY_KEYS = new Set([
  'token', 'accesstoken', 'password', 'username', 'secret', 'apikey', 'authorization', 'cookie',
  'clientsecret', 'credential', 'credentials',
]);

function isSensitiveRuntimeQueryKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return SENSITIVE_RUNTIME_QUERY_KEYS.has(normalized)
    || normalized.endsWith('token')
    || normalized.endsWith('password')
    || normalized.endsWith('secret')
    || normalized.endsWith('apikey')
    || normalized.endsWith('apikeys')
    || normalized.endsWith('credential')
    || normalized.endsWith('credentials');
}

function containsAsciiControlOrDel(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isSafeRootRelativeMqttPath(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || containsAsciiControlOrDel(address)) return false;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (trimmed.includes('\\') || trimmed.includes('#') || /\s/.test(trimmed)) return false;
  const queryIndex = trimmed.indexOf('?');
  const rawPath = queryIndex >= 0 ? trimmed.slice(0, queryIndex) : trimmed;
  for (const segment of rawPath.split('/')) {
    if (segment === '.' || segment === '..') return false;
    let decoded = segment;
    for (let pass = 0; pass < 3; pass += 1) {
      try {
        const nextDecoded = decodeURIComponent(decoded);
        if (nextDecoded === decoded && pass > 0) break;
        decoded = nextDecoded;
      } catch {
        if (pass === 0) return false;
        break;
      }
      if (
        decoded === '.'
        || decoded === '..'
        || decoded.includes('\\')
        || decoded.split('/').some((part) => part === '.' || part === '..')
        || containsAsciiControlOrDel(decoded)
      ) {
        return false;
      }
    }
  }
  try {
    const url = new URL(trimmed, 'http://placeholder.local');
    if (url.origin !== 'http://placeholder.local' || url.hash) return false;
    return [...url.searchParams.keys()].every((key) => !isSensitiveRuntimeQueryKey(key));
  } catch {
    return false;
  }
}

export function isSafeBrowserMqttAddress(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || containsAsciiControlOrDel(address)) return false;
  if (trimmed.startsWith('/')) return isSafeRootRelativeMqttPath(address);
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return false;
    if (url.username || url.password || url.hash) return false;
    return [...url.searchParams.keys()].every((key) => !isSensitiveRuntimeQueryKey(key));
  } catch {
    return false;
  }
}

/** 递归确认 scene.json 中不存在 Windows、UNC、file:// 或绝对 editor-asset 本机路径。 */
export function assertNoLocalMachinePaths(value: unknown, location = '$'): void {
  if (typeof value === 'string') {
    if (/^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value) || /^file:\/\//i.test(value)) {
      throw new Error(`部署场景仍包含本机路径：${location}`);
    }
    if (value.startsWith(EDITOR_ASSET_URL_PREFIX)) {
      const parsed = new URL(value);
      const decoded = decodeURIComponent(parsed.pathname.slice(1));
      if (path.win32.isAbsolute(decoded) || /^\\\\/.test(decoded)) {
        throw new Error(`部署场景仍包含绝对 editor-asset 路径：${location}`);
      }
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoLocalMachinePaths(item, `${location}[${index}]`));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) assertNoLocalMachinePaths(child, `${location}.${key}`);
  }
}

/** 生成部署包内 README，说明运行方式与安全边界。 */
export function createDeploymentReadme(exportName: string): string {
  return `# ${exportName}\n\n此目录是 ZENDING 3D EDITOR 导出的只读 Web 部署工程。\n\n## 使用方式\n\n1. 将整个目录部署到支持静态文件的 HTTP/HTTPS 服务器。\n2. 不要直接双击 index.html；浏览器需要通过 HTTP/HTTPS 加载模型、脚本和 Worker。\n3. 页面、资源路径和 MQTT 配置位于 runtime-config.json，修改后刷新页面即可生效。\n4. MQTT 是否启用取自安全清理后的场景配置；本地模拟器默认关闭，地址必须使用 ws://、wss:// 或同源相对路径（如 /mqtt），且配置中不得包含账号、密码或长期 Token。\n\n## 目录说明\n\n- index.html / assets：只读 Web Viewer。\n- runtime-config.json：部署期可修改配置。\n- project/scene.json：已移除本机路径的运行时场景。\n- project/asset-manifest.json：资源 URL、相对路径、大小和 SHA-256。\n- project/assets：模型、环境、天空盒、CAD、脚本与贴图资源。\n\n带外置 TypeScript 模型脚本的工程需要部署站点 CSP 允许可信脚本运行链路所需的 unsafe-eval。\n`;
}

/** 读取长度受限的字符串字段。 */
export function readBoundedString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/** 要求指定值为普通对象，否则抛出带上下文的导出错误。 */
export function requirePlainObject(value: unknown, label: string): PlainObject {
  if (!isPlainObject(value)) throw new Error(`${label}格式不正确。`);
  return value;
}

/** 要求指定值为普通对象数组。 */
export function requireObjectArray(value: unknown, label: string): PlainObject[] {
  if (!Array.isArray(value)) throw new Error(`${label}格式不正确。`);
  return value.map((item, index) => requirePlainObject(item, `${label}[${index}]`));
}
