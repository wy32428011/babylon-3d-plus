import { verifySkyboxEnvironmentFile } from './skyboxEnvironmentResources.ts';
import type { SkyboxEnvironmentResource } from '../shared/sceneSkyboxContract.ts';
import { replaceAsciiControlCharacters } from '../shared/asciiControlCharacters.ts';
import { collectSceneResourceReferences, collectSceneSkyboxReferences, collectLightingPolicyResourceModels, type SceneGeneratorCompositionReference, type SceneModelReference } from '../shared/sceneResourceTraversal.js';
import type { CompositionDefinition, CompositionLibraryEntry } from '../shared/compositionTypes.js';
import { validateComposition } from '../shared/compositionValidation.js';
import {
  DEPLOYMENT_COMPOSITION_SCHEMA_VERSION,
  createDeploymentCompositionRelativePath,
  createDeploymentCompositionUrl,
  type DeploymentCompositionDocument,
} from '../shared/deploymentCompositionUrl.ts';
import type { GeneratedDeploymentComposition } from './deploymentCompositions.ts';
import type { PrecompiledDeploymentScript } from './deploymentPrecompiledScripts.js';
import { serializePrecompiledModelScript } from '../shared/modelScriptCompilation.js';
import { precompileModelScriptFile } from './modelScriptCompiler.js';
import { CURRENT_SCENE_FILE_VERSION, isSupportedSceneFileVersion } from '../shared/sceneFileVersion.js';
import { normalizeEffectDeploymentReferences } from '../shared/effectDeploymentReferences.js';
import { createHash, randomUUID } from 'node:crypto';
import { getClickEventModelEffectiveResourceKey, getClickEventModelResourceKey, getLocalModelPathSha256, getPortableLocalModelPathSha256, isCompositionMemberAsset, matchesClickEventModelIdentity, resolveCompositionOriginModelIdentity } from '../shared/clickEventModelIdentity.js';
import { loadCompositionRevisionPackage, resolveLegacyCompositionMemberOriginModels } from './compositionPackage.js';
import { migrateSceneLightingDocument } from '../shared/sceneLightingConfig.js';
import { getSceneLightingBakeError } from '../shared/sceneLightingBakeContract.js';
import { captureSceneLightingBakeRelocation, restoreSceneLightingBakeAfterMappedRewrite, stripLightingPolicyIdentityLocationHints } from '../shared/sceneLightingBakeRelocation.js';
import { resolveSceneLightingBakeAssets } from './sceneLightingBakeResources.js';
import path from 'node:path';
import { readModelResourceDependencies } from './modelResourceDependencies.js';
import { assertInspectionModelSelfContained } from './inspectionModelResource.js';
import { createSourceResourcePlan } from './digitalTwinSourceResourcePlan.js';
import type { ProjectModelAssetEntry } from '../types.js';
import { decodeAssetUrl, isAuthorizedAssetFile, isPathInsideAuthorizedAssetRoot } from './assetRegistry.js';
import { getCurrentProjectRoot, getSharedProjectAssetRoot, readProjectAssetIndex } from './projectAssetStore.js';
import { resolveOpeningPackageResources } from './openingPackageResources.js';
import { createOpeningPublishPlan } from '../shared/openingPublishPlan.js';
import { listIndexedDataPlatformEnvironments } from './dataPlatformEnvironmentIndex.js';
import {
  assertSafeDirectory,
  isPathInsideOrEqual,
  lstatIfExists,
  scanSafeSourceRoot,
  throwIfDeploymentExportAborted,
  toDeploymentPath,
  toLocalPathKey,
  type DeploymentAssetKind,
  type DeploymentCopiedFile,
  type DeploymentCopyFile,
  type SafeSourceFile,
} from './deploymentExportFileSystem.js';
import { stripCadReferencesFromSceneFile } from './sceneCadReferenceSanitizer.js';
import { removeOptionalEditorOnlyUrls } from './deploymentSceneSanitizer.js';
import { isPlainRecord as isPlainObject } from './ipcSharedUtils.ts';
import { findSyncedImageForReference, isPlatformImageReference } from './dataPlatformImageSync.js';
import { getCurrentDataPlatformBinding, resolveDataPlatformBindingSharedResourcesRoot } from './dataPlatformBindingStore.js';
import type { DataPlatformSkyboxIndexEntry } from './dataPlatformSkyboxIndex.js';
import {
  createDataPlatformSkyboxCacheError,
  createDataPlatformSkyboxIntegrityLabel,
  createDataPlatformSkyboxOrphanedWarning,
  createDeploymentSkyboxValidationCache,
  loadDeploymentSkyboxCacheContext,
  resolveDeploymentSkyboxReference,
  readSceneSkyboxDataPlatformResourceId,
  type DeploymentSkyboxCacheContext,
  type DeploymentSkyboxValidationCache,
} from './deploymentSkyboxCache.js';

const EDITOR_ASSET_URL_PREFIX = 'editor-asset://local/';
const MODEL_EXTENSIONS = new Set(['.glb', '.gltf']);
const SCRIPT_EXTENSION = '.ts';
const SCRIPT_DECLARATION_EXTENSION = '.d.ts';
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

type PlainObject = Record<string, unknown>;
type BundleCategory = 'models' | 'environments' | 'skyboxes' | 'cad' | 'scripts' | 'images' | 'openings' | 'opening-assets' | 'lighting-bakes';

type ResourceBundle = {
  key: string;
  category: BundleCategory;
  sourceRoot: string;
  copyCompleteDirectory: boolean;
  explicitRelativePaths: Set<string>;
  gltfDependencyCache: Map<string, Promise<string[]>>;
  destinationRoot: string;
  dataPlatformSkyboxEntry: DataPlatformSkyboxIndexEntry | null;
};

type MutableModelReference = Pick<SceneModelReference, 'asset' | 'target' | 'packageOwner'>;

type ResolvedModelReference = MutableModelReference & {
  sourcePath: string;
  bundle: ResourceBundle;
  scriptPaths: Array<{ script: PlainObject; sourcePath: string }>;
  textureImagePaths: Map<string, string>;
};

type MutableEnvironmentReference = {
  environment: PlainObject;
  variants: PlainObject[];
};

type ResolvedEnvironmentReference = MutableEnvironmentReference & {
  bundle: ResourceBundle;
  variantPaths: Array<{ variant: PlainObject; sourcePath: string; originalSourceUrl: string | null }>;
  originalActiveVariantUrl: string | null;
};

type MutableSkyboxReference = { skybox: PlainObject };

type ResolvedSkyboxReference = MutableSkyboxReference & {
  sourcePath: string;
  environment: SkyboxEnvironmentResource;
  bundle: ResourceBundle;
};

type MutableCadReference = { cad: PlainObject };

type MutableClickEventBindingReference = { deviceType: PlainObject };
type ResolvedClickEventBindingReference = MutableClickEventBindingReference & { sourcePath: string; resourceKey?: string; localPathSha256?: string; portablePathSha256?: string };

type ResolvedCadReference = MutableCadReference & {
  sourcePath: string;
  bundle: ResourceBundle;
};

type ResolvedCompositionMemberModel = {
  modelAsset: PlainObject;
  sourcePath: string;
  bundle: ResourceBundle;
  textureImagePaths: Map<string, string>;
};

type ResolvedGeneratorComposition = {
  entry: CompositionLibraryEntry;
  definition: CompositionDefinition;
  memberModels: ResolvedCompositionMemberModel[];
};

/** 主进程从 SOURCE 快照传入，不随本地场景打开后的全局资源库切换而变化。 */
export type DeploymentSourceAssetContext = {
  projectRoot: string;
  sharedResourcesRoot: string;
  legacyWorkspaceRoot?: string;
  platformImagePaths: ReadonlyMap<string, string>;
};

type ProjectAssetContext = DeploymentSkyboxCacheContext & {
  projectRoot: string;
  projectRootRealPath: string;
  assets: ProjectModelAssetEntry[];
  sharedResourcesRoot: string | null;
  platformImagePaths?: ReadonlyMap<string, string>;
};

/** Web 部署导出预检与场景改写的完整结果。 */
export type PreparedDeploymentExport = {
  sceneContent: string;
  runtimeConfigContent: string;
  readmeContent: string;
  assetFiles: DeploymentCopyFile[];
  precompiledScripts: PrecompiledDeploymentScript[];
  generatedCompositions: GeneratedDeploymentComposition[];
  externalAssetCount: number;
  warnings: string[];
};

export type PrepareDeploymentExportOptions = {
  sourceAssetContext?: DeploymentSourceAssetContext;
  skipCadReferences?: boolean;
  validateOpeningViewer?: (sceneContent: string) => Promise<void>;
  skyboxCacheContext?: DeploymentSkyboxCacheContext;
  skyboxValidationCache?: DeploymentSkyboxValidationCache;
};

/** 资产清单的单条稳定记录。 */
export type DeploymentAssetManifestEntry = {
  logicalUrl: string;
  path: string;
  kind: DeploymentAssetKind;
  size: number;
  sha256: string;
};

/** 校验当前场景格式、解析所有资源引用、预检文件并生成无本机路径的部署快照。 */
export async function prepareDeploymentExport(
  content: string,
  exportName: string,
  forbiddenOutputPaths: string[],
  signal: AbortSignal,
  onStatus: (message: string) => void,
  options: PrepareDeploymentExportOptions = {},
): Promise<PreparedDeploymentExport> {
  throwIfDeploymentExportAborted(signal);
  onStatus('正在解析场景…');
  const sceneFile = parseSceneFile(content);
  // 光照迁移会序列化设置；先以描述符验证天空盒身份，不能先执行其 getter。
  for (const skybox of collectSceneSkyboxReferences(sceneFile.scene)) readSceneSkyboxDataPlatformResourceId(skybox);
  sceneFile.scene = migrateSceneLightingDocument(requirePlainObject(sceneFile.scene, '场景内容'));
  sceneFile.version = CURRENT_SCENE_FILE_VERSION;
  const warnings: string[] = [];
  if (options.skipCadReferences) {
    const skippedCadCount = stripCadReferencesFromSceneFile(sceneFile);
    if (skippedCadCount > 0) warnings.push(`发布包已跳过 ${skippedCadCount} 个 CAD 参考图及其 DXF 文件。`);
  }
  let scene = requirePlainObject(sceneFile.scene, '场景内容');
  stripLightingPolicyIdentityLocationHints(scene);

  const lightingBakeError = getSceneLightingBakeError(scene);
  if (lightingBakeError) throw new Error(lightingBakeError);
  const originalLightingScene = captureSceneLightingBakeRelocation(scene) ? structuredClone(scene) : null;

  const projectContext = await loadProjectAssetContext(signal, warnings, options.skyboxCacheContext, options.sourceAssetContext);
  const bundles = new Map<string, ResourceBundle>();
  const openingPlan = await createOpeningPublishPlan(scene, { mode: 'dist', signal,
    validateViewer: options.validateOpeningViewer ? candidate => options.validateOpeningViewer!(JSON.stringify({ ...sceneFile, scene: candidate })) : undefined,
    resolve: candidate => {
      if (!projectContext) throw new Error('开场包所属工程目录不可用。');
      return resolveOpeningPackageResources(candidate, projectContext.projectRoot, signal);
    } });
  scene = openingPlan.scene; sceneFile.scene = scene;
  warnings.push(...openingPlan.warnings);
  const opening = openingPlan.opening;
  const references = collectSceneResourceReferences(scene, 'strict');
  const openingIntegrity = new Map<string, { size: number; sha256: string }>();
  if (opening) {
    const bundle = getOrCreateBundle(bundles, 'openings', opening.packageRoot, false,
      `project/assets/openings/${opening.binding.id}/${opening.binding.version}-${opening.binding.contentHash}`);
    for (const file of opening.files) {
      addExplicitFileToBundle(bundle, file.sourcePath);
      openingIntegrity.set(toLocalPathKey(file.sourcePath), file);
    }
    for (const { file } of opening.overrides) {
      addExplicitFileToBundle(getOrCreateBundle(bundles, 'opening-assets', path.dirname(file.sourcePath), false, 'project/assets/opening-assets'), file.sourcePath);
      openingIntegrity.set(toLocalPathKey(file.sourcePath), file);
    }
  }

  onStatus('正在解析模型、环境、天空盒、CAD 与脚本资源…');
  const resolvedModels: ResolvedModelReference[] = [];
  for (const reference of references.models) {
    resolvedModels.push(await resolveModelReference(reference, projectContext, bundles, signal));
  }

  const resolvedGeneratorCompositions = await resolveGeneratorCompositionReferences(
    references.generatorCompositions,
    projectContext,
    options.sourceAssetContext,
    bundles,
    signal,
  );

  const resolvedClickEventBindings = await resolveClickEventBindingReferences(
    references.clickEventBindings, resolvedModels, projectContext, bundles, signal,
  );

  // 固定高模与普通模型分开解析，不能作为点击事件的最新模型候选。
  const resolvedInspections: Array<{ reference: ResolvedModelReference; metaPath: string }> = [];
  const inspectionIntegrity = new Map<string, { expectedSize: number; expectedSha256: string }>();
  for (const { model } of references.inspections) {
    const reference = await resolveModelReference({ asset: model }, projectContext, bundles, signal);
    const metaPath = resolveLocalAssetPath(model.metaPath, undefined, '巡检高模元数据');
    const sourceUrlPath = resolveLocalAssetPath(undefined, model.sourceUrl, '巡检高模 URL');
    const metaUrlPath = resolveLocalAssetPath(undefined, model.metaUrl, '巡检高模元数据 URL');
    if (toLocalPathKey(sourceUrlPath) !== toLocalPathKey(reference.sourcePath)
      || toLocalPathKey(metaUrlPath) !== toLocalPathKey(metaPath)
      || !isPathInsideOrEqual(reference.bundle.sourceRoot, metaPath) || !reference.bundle.copyCompleteDirectory) {
      throw new Error('巡检高模模型与元数据必须来自同一授权完整资源包。');
    }
    assertAuthorizedDeploymentSourceFile(metaPath, '巡检高模元数据');
    addExplicitFileToBundle(reference.bundle, metaPath);
    const plan = await createSourceResourcePlan([{ sourcePath: reference.bundle.sourceRoot,
      destinationRelativePath: 'Assets/Models/inspection' }], reference.bundle.sourceRoot, signal);
    if (typeof model.contentSha256 !== 'string' || plan.bundles[0].contentSha256 !== model.contentSha256) {
      throw new Error('巡检高模完整资源包内容摘要不一致。');
    }
    await assertInspectionModelSelfContained(reference.sourcePath, reference.bundle.sourceRoot, signal);
    for (const file of plan.files) inspectionIntegrity.set(toLocalPathKey(file.sourcePath), file);
    resolvedInspections.push({ reference, metaPath });
  }

  const resolvedEnvironments: ResolvedEnvironmentReference[] = [];
  for (const reference of references.environments) {
    resolvedEnvironments.push(await resolveEnvironmentReference(reference, projectContext, bundles, signal));
  }
  const resolvedPolicyReferences: Array<{ model: PlainObject; field: 'sourcePath' | 'sourceUrl'; sourcePath: string }> = [];
  const knownPolicyFiles = new Set([
    ...resolvedModels.map(reference => toLocalPathKey(reference.sourcePath)),
    ...resolvedEnvironments.flatMap(reference => reference.variantPaths.map(variant => toLocalPathKey(variant.sourcePath))),
  ]);
  // 规则可先于实例存在；仅收集明确的资源目标，不把普通参数或展示文字当文件路径。
  for (const model of collectLightingPolicyResourceModels(scene)) {
    for (const field of ['sourcePath', 'sourceUrl'] as const) {
      if (typeof model[field] !== 'string' || !(model[field] as string).trim()) continue;
      const sourcePath = resolveLocalAssetPath(model[field], model[field], '光照规则资源');
      if (!knownPolicyFiles.has(toLocalPathKey(sourcePath))) {
        await resolveModelReference({ asset: { sourcePath, sourceUrl: model[field] } }, projectContext, bundles, signal);
        knownPolicyFiles.add(toLocalPathKey(sourcePath));
      }
      resolvedPolicyReferences.push({ model, field, sourcePath });
    }
  }

  const resolvedSkyboxes: ResolvedSkyboxReference[] = [];
  const warnedOrphanedSkyboxIds = new Set<string>();
  const skyboxValidationCache = options.skyboxValidationCache ?? createDeploymentSkyboxValidationCache();
  for (const reference of references.skyboxes) {
    resolvedSkyboxes.push(await resolveSkyboxReference(
      reference,
      projectContext,
      bundles,
      signal,
      warnings,
      warnedOrphanedSkyboxIds,
      skyboxValidationCache,
    ));
  }

  if (options.validateOpeningViewer) await options.validateOpeningViewer(JSON.stringify(sceneFile));

  const resolvedCadReferences: ResolvedCadReference[] = [];
  for (const reference of references.cadReferences) {
    resolvedCadReferences.push(await resolveCadReference(reference, bundles, signal));
  }

  const lightingAssets = await resolveSceneLightingBakeAssets(scene, { projectRoot: projectContext?.projectRoot,
    isAuthorizedFile: isAuthorizedAssetFile, signal });
  for (const asset of lightingAssets) {
    const bundle = getOrCreateBundle(bundles, 'lighting-bakes', path.dirname(asset.sourcePath), false);
    addExplicitFileToBundle(bundle, asset.sourcePath);
  }

  const externalAssetCount = [...bundles.values()].filter((bundle) => {
    return !projectContext || !isPathInsideOrEqual(projectContext.projectRoot, bundle.sourceRoot);
  }).length;

  onStatus('正在安全扫描资源包…');
  const { assetFiles, sourceUrlMap } = await createAssetCopyPlan(
    [...bundles.values()],
    forbiddenOutputPaths,
    signal,
    onStatus,
    warnings,
  );
  for (const file of assetFiles) {
    const integrity = openingIntegrity.get(toLocalPathKey(file.sourcePath));
    if (integrity) { file.expectedSize = integrity.size; file.expectedSha256 = integrity.sha256; file.integrityLabel = '开场包固定版本资源'; }
    const inspection = inspectionIntegrity.get(toLocalPathKey(file.sourcePath));
    if (inspection) { file.expectedSize = inspection.expectedSize; file.expectedSha256 = inspection.expectedSha256; file.integrityLabel = '巡检高模固定版本资源'; }
  }
  if (opening) {
    opening.binding.manifestUrl = requireMappedUrl(sourceUrlMap, opening.manifestPath, '开场包');
    for (const { value, file } of opening.overrides) value.assetUrl = requireMappedUrl(sourceUrlMap, file.sourcePath, '开场替换图片');
  }

  const lightingReferenceMap = originalLightingScene ? createLightingReferenceRewriteMap(originalLightingScene, sourceUrlMap, [...bundles.values()], projectContext?.projectRoot) : new Map<string, string>();
  for (const model of resolvedModels) for (const [reference, imagePath] of model.textureImagePaths) {
    lightingReferenceMap.set(reference, requireMappedUrl(sourceUrlMap, imagePath, '模型参数图片'));
  }
  const deploymentFileBySource = new Map(assetFiles.map(file => [toLocalPathKey(file.sourcePath), file]));
  for (const skybox of resolvedSkyboxes) {
    const file = deploymentFileBySource.get(toLocalPathKey(skybox.sourcePath));
    if (!file) throw new Error('部署清单遗漏天空 ENV。');
    file.expectedSize = skybox.environment.byteLength;
    file.expectedSha256 = skybox.environment.sha256;
    file.integrityLabel = '天空预过滤 ENV 固定产物';
  }
  for (const asset of lightingAssets) {
    const file = deploymentFileBySource.get(toLocalPathKey(asset.sourcePath));
    if (!file) throw new Error('部署清单遗漏光照资产：' + asset.asset.id);
    file.expectedSize = asset.byteLength; file.expectedSha256 = asset.sha256; file.integrityLabel = '光照烘焙固定产物 ' + asset.asset.id;
    const mapped = requireMappedUrl(sourceUrlMap, asset.sourcePath, '光照烘焙产物');
    lightingReferenceMap.set(asset.asset.url, mapped); asset.asset.url = mapped;
  }
  normalizeEffectDeploymentReferences(scene, sourceUrlMap);
  const precompiledScripts = await rewriteModelReferences([...resolvedModels, ...resolvedInspections.map(item => item.reference)], sourceUrlMap, signal);
  const generatedCompositions = buildGeneratedDeploymentCompositions(resolvedGeneratorCompositions, sourceUrlMap);
  for (const { reference, metaPath } of resolvedInspections) {
    const metaUrl = requireMappedUrl(sourceUrlMap, metaPath, '巡检高模元数据');
    reference.asset.metaPath = metaUrl;
    reference.asset.metaUrl = metaUrl;
  }
  rewriteClickEventBindingReferences(resolvedClickEventBindings, sourceUrlMap);
  rewriteEnvironmentReferences(resolvedEnvironments, sourceUrlMap);
  rewriteSkyboxReferences(resolvedSkyboxes, sourceUrlMap);
  rewriteCadReferences(resolvedCadReferences, sourceUrlMap);
  for (const reference of resolvedPolicyReferences) {
    const mapped = requireMappedUrl(sourceUrlMap, reference.sourcePath, '光照规则资源');
    lightingReferenceMap.set(reference.model[reference.field] as string, mapped);
    reference.model[reference.field] = mapped;
  }

  const originalMqttConfig = isPlainObject(scene.mqttConfig) ? scene.mqttConfig : {};
  scene.mqttConfig = createDisabledSceneMqttConfig();
  const runtimeMqttConfig = createRuntimeMqttConfig(originalMqttConfig, warnings);
  removeOptionalEditorOnlyUrls(scene);
  if (isPlainObject(scene.entities)) for (const entity of Object.values(scene.entities)) {
    if (isPlainObject(entity) && isPlainObject(entity.composition)) delete entity.composition.packagePath;
    if (isPlainObject(entity) && isPlainObject(entity.components) && isPlainObject(entity.components.modelAsset)
      && isPlainObject(entity.components.modelAsset.sourceSnapshot)) delete entity.components.modelAsset.sourceSnapshot.compositionResource;
  }
  // 只迁移已验证结果的签名；资源 URL 换成部署路径不代表几何或布局发生变化。
  if (originalLightingScene && !restoreSceneLightingBakeAfterMappedRewrite(originalLightingScene, scene, lightingReferenceMap)) {
    throw new Error('部署转换改变了光照烘焙的输入或产物身份，已停止导出。');
  }
  assertNoLocalMachinePaths(sceneFile);

  return {
    sceneContent: `${JSON.stringify(sceneFile, null, 2)}\n`,
    runtimeConfigContent: `${JSON.stringify(createRuntimeConfig(exportName, runtimeMqttConfig), null, 2)}\n`,
    readmeContent: createDeploymentReadme(exportName),
    assetFiles,
    precompiledScripts,
    generatedCompositions,
    externalAssetCount,
    warnings,
  };
}

/** 根据已复制文件的真实哈希生成部署资产清单。 */
export function createAssetManifestContent(copiedFiles: DeploymentCopiedFile[]): string {
  const assets: DeploymentAssetManifestEntry[] = copiedFiles
    .filter((file): file is DeploymentCopiedFile & { logicalUrl: string } => typeof file.logicalUrl === 'string')
    .map((file) => ({
      logicalUrl: file.logicalUrl,
      path: createManifestAssetPath(file.destinationRelativePath),
      kind: file.kind,
      size: file.size,
      sha256: file.sha256,
    }))
    .sort((left, right) => left.logicalUrl.localeCompare(right.logicalUrl, 'en'));

  return `${JSON.stringify({ version: 1, assets }, null, 2)}\n`;
}

/** 将 staging 内的部署资源路径转换为相对于 runtime-config assetBase 的清单路径。 */
function createManifestAssetPath(destinationRelativePath: string): string {
  const normalizedPath = toDeploymentPath(destinationRelativePath);
  const assetRootPrefix = 'project/assets/';
  if (!normalizedPath.startsWith(assetRootPrefix)) {
    throw new Error(`部署资源不在 project/assets 下：${normalizedPath}`);
  }
  return `./${normalizedPath.slice(assetRootPrefix.length)}`;
}

/** 解析并确认顶层场景文件为编辑器支持的 version 1/2/3/4/5/6。 */
function parseSceneFile(content: string): PlainObject {
  if (typeof content !== 'string' || content.length === 0) throw new Error('导出场景内容不能为空。');

  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    throw new Error('导出场景不是有效 JSON。');
  }

  const sceneFile = requirePlainObject(parsed, '场景文件');
  if (
    !isSupportedSceneFileVersion(sceneFile.version)
    || !isPlainObject(sceneFile.scene)
  ) {
    throw new Error('仅支持导出 version=1 至 version=6 的场景文件。');
  }
  return sceneFile;
}

/** 加载当前项目资产索引与独立天空盒缓存索引；损坏的天空盒索引必须阻止发布。 */
async function loadProjectAssetContext(
  signal: AbortSignal,
  warnings: string[],
  suppliedSkyboxCacheContext?: DeploymentSkyboxCacheContext,
  sourceAssetContext?: DeploymentSourceAssetContext,
): Promise<ProjectAssetContext | null> {
  throwIfDeploymentExportAborted(signal);
  const projectRoot = sourceAssetContext?.projectRoot ?? getCurrentProjectRoot();
  if (!projectRoot) return null;
  const rootStat = await lstatIfExists(projectRoot);
  if (!rootStat) {
    warnings.push('当前项目目录已不存在，导出将按外部资源引用解析。');
    return null;
  }
  const projectRootRealPath = await assertSafeDirectory(projectRoot, '当前项目目录');
  const index = await readProjectAssetIndex(projectRoot);
  const binding = getCurrentDataPlatformBinding();
  const sharedResourcesRoot = sourceAssetContext?.sharedResourcesRoot ?? (binding && path.resolve(binding.projectRoot) === path.resolve(projectRoot)
    ? resolveDataPlatformBindingSharedResourcesRoot(projectRoot, binding.metadata)
    : binding ? null : getSharedProjectAssetRoot());
  let assets = index.assets;
  if (sharedResourcesRoot) {
    const indexedEnvironments = await listIndexedDataPlatformEnvironments(sharedResourcesRoot);
    if (indexedEnvironments.errors.length > 0) {
      throw new Error(`数据中台环境模型缓存校验失败：${indexedEnvironments.errors.join('；')}`);
    }
    assets = [...assets, ...indexedEnvironments.assets];
  }

  const skyboxCacheContext = suppliedSkyboxCacheContext ?? await loadDeploymentSkyboxCacheContext(signal);
  return {
    projectRoot: path.resolve(projectRoot),
    projectRootRealPath,
    assets,
    sharedResourcesRoot,
    platformImagePaths: sourceAssetContext?.platformImagePaths,
    ...skyboxCacheContext,
  };
}

/** 判断文件路径是否为可执行 TypeScript 模型脚本，声明文件不进入部署包运行时。 */
function isRuntimeModelScriptPath(filePath: string): boolean {
  const normalizedPath = filePath.toLowerCase();
  return normalizedPath.endsWith(SCRIPT_EXTENSION)
    && !normalizedPath.endsWith(SCRIPT_DECLARATION_EXTENSION);
}

/** 解析单个普通模型或模型生成器模板，并登记模型包与外置脚本。 */
async function resolveModelReference(
  reference: MutableModelReference,
  projectContext: ProjectAssetContext | null,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
): Promise<ResolvedModelReference> {
  throwIfDeploymentExportAborted(signal);
  const sourcePath = resolveLocalAssetPath(reference.asset.sourcePath, reference.asset.sourceUrl, '模型资源');
  assertModelFileExtension(sourcePath, '模型资源');
  const packagePathHint = readOptionalLocalPath(reference.target?.packagePath ?? reference.packageOwner?.packagePath, '模型包路径');
  const indexedAsset = findProjectAsset(projectContext?.assets ?? [], sourcePath, packagePathHint, 'model');
  if (!indexedAsset) assertAuthorizedDeploymentSourceFile(sourcePath, '模型资源');
  const bundle = await resolveModelBundle(sourcePath, packagePathHint, indexedAsset, projectContext, bundles, signal);

  await addModelFileAndDependencies(bundle, sourcePath, signal);
  const scriptPaths: Array<{ script: PlainObject; sourcePath: string }> = [];
  if (reference.asset.scriptAssets !== undefined) {
    const scripts = requireObjectArray(reference.asset.scriptAssets, 'modelAsset.scriptAssets');
    for (const script of scripts) {
      const scriptPath = resolveLocalAssetPath(script.path, script.sourceUrl, '模型脚本');
      if (!isRuntimeModelScriptPath(scriptPath)) {
        throw new Error('模型脚本必须使用可执行 .ts 扩展名，且不能是 .d.ts 声明文件。');
      }
      const scriptBundle = isPathInsideOrEqual(bundle.sourceRoot, scriptPath)
        ? bundle
        : getOrCreateBundle(bundles, 'scripts', path.dirname(scriptPath), false);
      if (!scriptBundle.copyCompleteDirectory) assertAuthorizedDeploymentSourceFile(scriptPath, '模型脚本');
      addExplicitFileToBundle(scriptBundle, scriptPath);
      scriptPaths.push({ script, sourcePath: scriptPath });
    }
  }
  const textureImagePaths = await collectModelTextureImagePaths(reference.asset, projectContext, signal);
  for (const imagePath of new Set(textureImagePaths.values())) {
    const imageBundle = getOrCreateBundle(bundles, 'images', path.dirname(imagePath), false);
    if (!isPathInsideOrEqual(imageBundle.sourceRoot, imagePath)) {
      throw new Error(`贴图文件路径逃逸资源根目录：${imagePath}`);
    }
    addExplicitFileToBundle(imageBundle, imagePath);
  }
  return { ...reference, sourcePath, bundle, scriptPaths, textureImagePaths };
}

/** 根据项目索引、显式 packagePath 或相邻 meta.json 选择模型包根。 */
async function resolveModelBundle(
  sourcePath: string,
  packagePathHint: string | null,
  indexedAsset: ProjectModelAssetEntry | null,
  projectContext: ProjectAssetContext | null,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
): Promise<ResourceBundle> {
  throwIfDeploymentExportAborted(signal);
  if (indexedAsset?.packagePath) {
    await assertProjectPackageInsideRoot(indexedAsset.packagePath, projectContext);
    return getOrCreateBundle(bundles, 'models', indexedAsset.packagePath, true);
  }

  if (packagePathHint) {
    if (!isPathInsideOrEqual(packagePathHint, sourcePath)) throw new Error('模型文件不在场景声明的 packagePath 内。');
    if (await isTrustedCompletePackageRoot(packagePathHint)) {
      return getOrCreateBundle(bundles, 'models', packagePathHint, true);
    }
  }

  // 无索引的包内子模型也保留 Model/Combo 资源目录，发布后才能继续匹配同设备的多个快照。
  const platformPackageRoot = /^(.+?[\\/](?:model|combo)-[1-9]\d{0,63}(?:-[^\\/]+)?)[\\/]/i.exec(sourcePath)?.[1];
  const sourceDirectory = platformPackageRoot ?? path.dirname(sourcePath);
  // 库根loose模型在SOURCE中是单文件；目录授权不等于把整个模型库声明为一个包。
  // 显式脚本与glTF依赖仍由下游逐项收集，索引/声明的专属包保留上方完整包路径。
  const looseAtModelsRoot = !platformPackageRoot && path.basename(sourceDirectory).toLowerCase() === 'models'
    && path.basename(path.dirname(sourceDirectory)).toLowerCase() === 'assets';
  return getOrCreateBundle(bundles, 'models', sourceDirectory, !looseAtModelsRoot && await isTrustedCompletePackageRoot(sourceDirectory));
}

/** 解析环境包、环境变体和 activeVariantUrl。 */
async function resolveEnvironmentReference(
  reference: MutableEnvironmentReference,
  projectContext: ProjectAssetContext | null,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
): Promise<ResolvedEnvironmentReference> {
  throwIfDeploymentExportAborted(signal);
  const packagePathHint = readOptionalLocalPath(reference.environment.packagePath, '环境包路径');
  const firstVariantPath = resolveLocalAssetPath(reference.variants[0]?.sourcePath, reference.variants[0]?.sourceUrl, '环境变体');
  const indexedAsset = findProjectAsset(projectContext?.assets ?? [], firstVariantPath, packagePathHint, 'environment');
  if (!indexedAsset) assertAuthorizedDeploymentSourceFile(firstVariantPath, '环境变体');

  let packageRoot: string;
  let copyCompleteDirectory: boolean;
  if (indexedAsset?.packagePath) {
    await assertProjectPackageInsideRoot(indexedAsset.packagePath, projectContext);
    packageRoot = indexedAsset.packagePath;
    copyCompleteDirectory = true;
  } else if (packagePathHint && isPathInsideOrEqual(packagePathHint, firstVariantPath) && await isTrustedCompletePackageRoot(packagePathHint)) {
    packageRoot = packagePathHint;
    copyCompleteDirectory = true;
  } else {
    packageRoot = path.dirname(firstVariantPath);
    copyCompleteDirectory = await isTrustedCompletePackageRoot(packageRoot);
  }
  // 数据中台受管环境缓存目录包含同级缩略图等编辑器副产物，SOURCE 仅收集变体模型本身；
  // DIST 保持同一边界，避免把未进入源工程快照的缩略图扫入发布包。
  if (indexedAsset?.source === 'data-platform'
    || isDataPlatformEnvironmentCachePath(packageRoot)
    || isDataPlatformEnvironmentCachePath(firstVariantPath)) {
    copyCompleteDirectory = false;
  }

  const bundle = getOrCreateBundle(bundles, 'environments', packageRoot, copyCompleteDirectory);
  const variantPaths: ResolvedEnvironmentReference['variantPaths'] = [];
  for (const variant of reference.variants) {
    const sourcePath = resolveLocalAssetPath(variant.sourcePath, variant.sourceUrl, '环境变体');
    assertModelFileExtension(sourcePath, '环境变体');
    if (!indexedAsset && !bundle.copyCompleteDirectory) assertAuthorizedDeploymentSourceFile(sourcePath, '环境变体');
    if (!isPathInsideOrEqual(bundle.sourceRoot, sourcePath)) throw new Error('环境变体路径逃逸环境包根目录。');
    await addModelFileAndDependencies(bundle, sourcePath, signal);
    variantPaths.push({
      variant,
      sourcePath,
      originalSourceUrl: typeof variant.sourceUrl === 'string' ? variant.sourceUrl : null,
    });
  }

  return {
    ...reference,
    bundle,
    variantPaths,
    originalActiveVariantUrl: typeof reference.environment.activeVariantUrl === 'string'
      ? reference.environment.activeVariantUrl
      : null,
  };
}

/** 原图仍按旧授权/中台身份校验，DIST 只收集与该原图匹配的预过滤 ENV。 */
async function resolveSkyboxReference(
  reference: MutableSkyboxReference,
  projectContext: ProjectAssetContext | null,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
  warnings: string[],
  warnedOrphanedSkyboxIds: Set<string>,
  validationCache: DeploymentSkyboxValidationCache,
): Promise<ResolvedSkyboxReference> {
  throwIfDeploymentExportAborted(signal);
  const indexed = reference.skybox.sourceAvailable === false ? null : await resolveDeploymentSkyboxReference(
    reference.skybox, projectContext, validationCache, signal,
  );
  let checkedSource = reference.skybox;
  if (indexed) {
    checkedSource = { ...reference.skybox, sourcePath: indexed.sourcePath };
    if (indexed.entry.status === 'orphaned' && !warnedOrphanedSkyboxIds.has(indexed.entry.resourceId)) {
      warnedOrphanedSkyboxIds.add(indexed.entry.resourceId);
      warnings.push(createDataPlatformSkyboxOrphanedWarning(indexed.entry));
    }
  } else if (reference.skybox.sourceAvailable !== false) {
    const sourcePath = resolveLocalAssetPath(reference.skybox.sourcePath, reference.skybox.sourceUrl, '天空原图');
    assertSkyboxFileExtension(sourcePath, reference.skybox.format);
    const packageRoot = readOptionalLocalPath(reference.skybox.packagePath, '天空盒源包路径') ?? path.dirname(sourcePath);
    if (!isPathInsideOrEqual(packageRoot, sourcePath)) throw new Error('天空原图路径逃逸资源包根目录。');
    if (projectContext && isPathInsideOrEqual(projectContext.projectRoot, packageRoot)) await assertProjectPackageInsideRoot(packageRoot, projectContext);
    else assertAuthorizedDeploymentSourceFile(sourcePath, '天空原图');
    checkedSource = { ...reference.skybox, sourcePath };
  }
  const authorized = (file: string) => isAuthorizedAssetFile(file)
    || Boolean(projectContext && (isPathInsideOrEqual(projectContext.projectRoot, file)
      || projectContext.dataPlatformSkyboxRoot && isPathInsideOrEqual(projectContext.dataPlatformSkyboxRoot, file)));
  const verified = await verifySkyboxEnvironmentFile(checkedSource, signal, authorized);
  const bundle = getOrCreateBundle(bundles, 'skyboxes', path.dirname(verified.sourcePath), false,
    `project/assets/skyboxes/Env-${verified.resource.sha256.slice(0, 16)}`);
  addExplicitFileToBundle(bundle, verified.sourcePath);
  return { ...reference, sourcePath: verified.sourcePath, environment: verified.resource, bundle };
}

/** 解析单个 CAD 文件，并按明确文件模式登记。 */
async function resolveCadReference(
  reference: MutableCadReference,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
): Promise<ResolvedCadReference> {
  throwIfDeploymentExportAborted(signal);
  const sourcePath = resolveLocalAssetPath(reference.cad.sourcePath, reference.cad.sourceUrl, 'CAD 资源');
  assertAuthorizedDeploymentSourceFile(sourcePath, 'CAD 资源');
  const bundle = getOrCreateBundle(bundles, 'cad', path.dirname(sourcePath), false);
  addExplicitFileToBundle(bundle, sourcePath);
  return { ...reference, sourcePath, bundle };
}

/** 为 glTF/GLB 模型登记主文件；同一 glTF 在单次导出中最多解析一次依赖。 */
async function addModelFileAndDependencies(bundle: ResourceBundle, sourcePath: string, signal: AbortSignal): Promise<void> {
  if (!isPathInsideOrEqual(bundle.sourceRoot, sourcePath)) throw new Error('模型文件路径逃逸模型包根目录。');
  addExplicitFileToBundle(bundle, sourcePath);
  const extension = path.extname(sourcePath).toLowerCase();
  if (extension !== '.gltf' && (extension !== '.glb' || bundle.copyCompleteDirectory)) return;

  const sourceKey = toLocalPathKey(sourcePath);
  let dependencyPromise = bundle.gltfDependencyCache.get(sourceKey);
  if (!dependencyPromise) {
    dependencyPromise = readModelResourceDependencies(sourcePath, bundle.sourceRoot, signal);
    bundle.gltfDependencyCache.set(sourceKey, dependencyPromise);
  }

  try {
    for (const dependencyPath of await dependencyPromise) addExplicitFileToBundle(bundle, dependencyPath);
  } catch (error) {
    if (bundle.gltfDependencyCache.get(sourceKey) === dependencyPromise) bundle.gltfDependencyCache.delete(sourceKey);
    throw error;
  }
}

/** 建立或复用同一类别、同一资源根对应的复制包。 */
function getOrCreateBundle(
  bundles: Map<string, ResourceBundle>,
  category: BundleCategory,
  sourceRoot: string,
  copyCompleteDirectory: boolean,
  destinationRootHint?: string,
  dataPlatformSkyboxEntry: DataPlatformSkyboxIndexEntry | null = null,
): ResourceBundle {
  const normalizedRoot = path.resolve(sourceRoot);
  const key = `${category}:${toLocalPathKey(normalizedRoot)}`;
  const existing = bundles.get(key);
  if (existing) {
    if (copyCompleteDirectory) existing.copyCompleteDirectory = true;
    if (destinationRootHint) existing.destinationRoot = destinationRootHint;
    if (dataPlatformSkyboxEntry) existing.dataPlatformSkyboxEntry = dataPlatformSkyboxEntry;
    return existing;
  }

  const hash = createHash('sha256').update(key).digest('hex').slice(0, 10);
  const baseName = createSafePathSegment(path.basename(normalizedRoot) || category.slice(0, -1));
  const bundle: ResourceBundle = {
    key,
    category,
    sourceRoot: normalizedRoot,
    copyCompleteDirectory,
    explicitRelativePaths: new Set<string>(),
    gltfDependencyCache: new Map<string, Promise<string[]>>(),
    destinationRoot: destinationRootHint ?? `project/assets/${category}/${baseName}-${hash}`,
    dataPlatformSkyboxEntry,
  };
  bundles.set(key, bundle);
  return bundle;
}

/** 把明确资源文件登记到包内，并拒绝绝对路径或父目录逃逸。 */
function addExplicitFileToBundle(bundle: ResourceBundle, sourcePath: string): void {
  const normalizedSourcePath = path.resolve(sourcePath);
  const relativePath = path.relative(bundle.sourceRoot, normalizedSourcePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error('明确资源文件不在选定资源根目录内。');
  }
  bundle.explicitRelativePaths.add(relativePath);
}

/** 扫描全部资源包并生成去重、无目标冲突的复制计划和虚拟 URL 映射。 */
async function createAssetCopyPlan(
  bundles: ResourceBundle[],
  forbiddenOutputPaths: string[],
  signal: AbortSignal,
  onStatus: (message: string) => void,
  warnings: string[],
): Promise<{ assetFiles: DeploymentCopyFile[]; sourceUrlMap: Map<string, string> }> {
  const assetFiles: DeploymentCopyFile[] = [];
  const sourceUrlMap = new Map<string, string>();
  const destinationKeys = new Set<string>();

  for (const [index, bundle] of bundles.entries()) {
    throwIfDeploymentExportAborted(signal);
    onStatus(`正在扫描资源包 ${index + 1}/${bundles.length}…`);
    let files: SafeSourceFile[];
    try {
      files = await scanSafeSourceRoot(
        bundle.sourceRoot,
        bundle.copyCompleteDirectory ? null : bundle.explicitRelativePaths,
        forbiddenOutputPaths,
        signal,
      );
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
      if (bundle.dataPlatformSkyboxEntry) throw createDataPlatformSkyboxCacheError(bundle.dataPlatformSkyboxEntry, error);
      throw error;
    }
    auditDeploymentPackageFiles(bundle, files, warnings);

    for (const file of files) {
      const destinationRelativePath = `${bundle.destinationRoot}/${file.relativePath}`;
      const destinationKey = destinationRelativePath.toLowerCase();
      if (destinationKeys.has(destinationKey)) throw new Error(`导出资源目标冲突：${destinationRelativePath}`);
      destinationKeys.add(destinationKey);

      const logicalUrl = createVirtualAssetUrl(destinationRelativePath);
      assetFiles.push({
        ...file,
        destinationRelativePath,
        logicalUrl,
        kind: inferAssetKind(bundle.category, file.relativePath),
        ...(bundle.dataPlatformSkyboxEntry ? {
          expectedSize: bundle.dataPlatformSkyboxEntry.fileSizeBytes,
          expectedSha256: bundle.dataPlatformSkyboxEntry.sha256,
          integrityLabel: createDataPlatformSkyboxIntegrityLabel(bundle.dataPlatformSkyboxEntry),
        } : {}),
      });
      let mappedUrl = logicalUrl;
      if (bundle.category === 'models' && /%[0-9a-f]{2}/i.test(path.posix.basename(file.relativePath))
          && path.posix.extname(file.relativePath).toLowerCase() === '.glb'
          && [...bundle.explicitRelativePaths].some(relative => toDeploymentPath(relative) === file.relativePath)) {
        const name = `model-${createHash('sha256').update(file.relativePath).digest('hex').slice(0, 20)}.glb`;
        const directory = path.posix.dirname(file.relativePath);
        const aliasPath = directory === '.' ? name : `${directory}/${name}`;
        const aliasDestination = `${bundle.destinationRoot}/${aliasPath}`;
        const aliasKey = aliasDestination.toLowerCase();
        if (destinationKeys.has(aliasKey) || files.some(item => item.relativePath.toLowerCase() === aliasPath.toLowerCase())) {
          throw new Error(`导出资源目标冲突：${aliasDestination}`);
        }
        destinationKeys.add(aliasKey);
        mappedUrl = createVirtualAssetUrl(aliasDestination);
        assetFiles.push({ ...file, destinationRelativePath: aliasDestination, logicalUrl: mappedUrl, kind: 'model' });
      }
      sourceUrlMap.set(toLocalPathKey(file.sourcePath), mappedUrl);
      const lexicalSourcePath = path.resolve(bundle.sourceRoot, ...file.relativePath.split('/'));
      sourceUrlMap.set(toLocalPathKey(lexicalSourcePath), mappedUrl);
    }
  }

  assetFiles.sort((left, right) => left.destinationRelativePath.localeCompare(right.destinationRelativePath, 'en'));
  return { assetFiles, sourceUrlMap };
}

/** 审计完整模型/环境包：明确秘密文件阻断导出，非运行时文件仅给出聚合警告。 */
function auditDeploymentPackageFiles(bundle: ResourceBundle, files: SafeSourceFile[], warnings: string[]): void {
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
function isExplicitSecretDeploymentFile(relativePath: string): boolean {
  const normalizedPath = toDeploymentPath(relativePath).toLowerCase();
  const pathSegments = normalizedPath.split('/').filter(Boolean);
  const fileName = pathSegments[pathSegments.length - 1] ?? '';
  if (pathSegments.some((segment) => SECRET_DEPLOYMENT_DIRECTORY_NAMES.has(segment))) return true;
  if (SECRET_DEPLOYMENT_FILE_NAMES.has(fileName) || fileName.startsWith('.env.')) return true;
  if (/^service-account.*\.json$/i.test(fileName)) return true;
  return SECRET_DEPLOYMENT_FILE_EXTENSIONS.has(path.posix.extname(fileName));
}

/** 判断相对路径是否属于常见设计源文件、备份、日志或依赖目录。 */
function isKnownNonRuntimeDeploymentFile(relativePath: string): boolean {
  const normalizedPath = toDeploymentPath(relativePath).toLowerCase();
  const pathSegments = normalizedPath.split('/').filter(Boolean);
  if (pathSegments.some((segment) => NON_RUNTIME_DEPLOYMENT_DIRECTORY_NAMES.has(segment))) return true;
  const fileName = pathSegments[pathSegments.length - 1] ?? '';
  return NON_RUNTIME_DEPLOYMENT_FILE_EXTENSIONS.has(path.posix.extname(fileName));
}

/** 解析模型参数中的贴图引用为本地文件；支持数据中台稳定引用与便携 Assets/Images URL。 */
async function resolveModelTextureImagePath(
  value: string,
  projectContext: ProjectAssetContext | null,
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
    const entry = await findSyncedImageForReference(candidateRoots, value);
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
async function collectModelTextureImagePaths(
  asset: PlainObject,
  projectContext: ProjectAssetContext | null,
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
function replaceParameterValueStrings(value: unknown, original: string, replacement: string): void {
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

/** 解析模型生成器引用的所有组合包，登记成员模型与参数贴图（不打包无关成员脚本）。 */
async function resolveGeneratorCompositionReferences(
  references: readonly SceneGeneratorCompositionReference[],
  projectContext: ProjectAssetContext | null,
  sourceAssetContext: DeploymentSourceAssetContext | undefined,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
): Promise<ResolvedGeneratorComposition[]> {
  if (references.length === 0) return [];
  const candidateRoots = sourceAssetContext
    ? [sourceAssetContext.sharedResourcesRoot, sourceAssetContext.projectRoot, sourceAssetContext.legacyWorkspaceRoot]
    : [projectContext?.sharedResourcesRoot ?? getSharedProjectAssetRoot(), projectContext?.projectRoot];
  const assetIndexRoots = candidateRoots.filter((item): item is string => Boolean(item));
  const seen = new Set<string>();
  const resolved: ResolvedGeneratorComposition[] = [];

  for (const reference of references) {
    throwIfDeploymentExportAborted(signal);
    const dedupeKey = `${reference.libraryId}:${reference.revision}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const entry = await loadCompositionRevisionPackage(
      candidateRoots,
      reference.libraryId,
      reference.revision,
      assetIndexRoots,
    );
    const definition = structuredClone(entry.definition);
    const memberModels: ResolvedCompositionMemberModel[] = [];

    for (const node of definition.nodes) {
      throwIfDeploymentExportAborted(signal);
      const rawModelAsset = node.components.modelAsset;
      if (!isPlainObject(rawModelAsset)) continue;

      const label = `组合「${entry.name}」成员「${node.name}」模型资源`;
      const sourcePath = resolveLocalAssetPath(rawModelAsset.sourcePath, rawModelAsset.sourceUrl, label);
      assertModelFileExtension(sourcePath, label);
      if (!isPathInsideOrEqual(entry.packagePath, sourcePath)) {
        throw new Error(`${label}路径逃逸组合包根目录。`);
      }

      // 组合货物运行时不执行成员脚本，按显式文件模式仅收集模型、glTF 依赖和贴图。
      const bundle = getOrCreateBundle(bundles, 'models', path.dirname(sourcePath), false);
      await addModelFileAndDependencies(bundle, sourcePath, signal);

      const textureImagePaths = await collectModelTextureImagePaths(rawModelAsset, projectContext, signal);
      await collectCompositionMemberPackageTextures(
        rawModelAsset,
        entry.packagePath,
        sourcePath,
        bundle,
        textureImagePaths,
        signal,
      );
      for (const imagePath of new Set(textureImagePaths.values())) {
        const imageBundle = getOrCreateBundle(bundles, 'images', path.dirname(imagePath), false);
        if (!isPathInsideOrEqual(imageBundle.sourceRoot, imagePath)) {
          throw new Error(`贴图文件路径逃逸资源根目录：${imagePath}`);
        }
        addExplicitFileToBundle(imageBundle, imagePath);
      }

      memberModels.push({ modelAsset: rawModelAsset, sourcePath, bundle, textureImagePaths });
    }

    resolved.push({ entry, definition, memberModels });
  }
  return resolved;
}

/** 补充收集组合成员参数中指向组合包内部或模型同目录相对路径的贴图文件。 */
async function collectCompositionMemberPackageTextures(
  modelAsset: PlainObject,
  packagePath: string,
  modelSourcePath: string,
  modelBundle: ResourceBundle,
  textureImagePaths: Map<string, string>,
  signal: AbortSignal,
): Promise<void> {
  const parameterValues = modelAsset.parameterValues;
  if (!isPlainObject(parameterValues)) return;
  const modelDir = path.dirname(modelSourcePath);
  const pending: unknown[] = Object.values(parameterValues);

  while (pending.length > 0) {
    throwIfDeploymentExportAborted(signal);
    const current = pending.pop();
    if (typeof current === 'string') {
      if (textureImagePaths.has(current)) continue;
      const trimmed = current.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith(EDITOR_ASSET_URL_PREFIX)) {
        let decoded: string;
        try {
          decoded = decodeAssetUrl(trimmed);
        } catch {
          continue;
        }
        if (!isPathInsideOrEqual(packagePath, decoded)) continue;
        const stat = await lstatIfExists(decoded);
        if (!stat || stat.isSymbolicLink() || !stat.isFile()) {
          throw new Error(`组合成员参数贴图不存在或不是安全文件：${path.basename(decoded)}`);
        }
        textureImagePaths.set(current, path.resolve(decoded));
        continue;
      }

      if (
        !trimmed.includes('..')
        && !/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(trimmed)
        && /\.(?:png|jpe?g|webp)$/i.test(trimmed)
      ) {
        const candidate = path.resolve(modelDir, trimmed);
        if (!isPathInsideOrEqual(packagePath, candidate) || !isPathInsideOrEqual(modelBundle.sourceRoot, candidate)) {
          continue;
        }
        const stat = await lstatIfExists(candidate);
        if (stat && !stat.isSymbolicLink() && stat.isFile()) {
          addExplicitFileToBundle(modelBundle, candidate);
        }
      }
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
}

/** 改写组合成员资产为部署虚拟 URL、剥离本机路径与成员脚本，并生成脱敏部署组合 JSON。 */
function buildGeneratedDeploymentCompositions(
  resolvedCompositions: readonly ResolvedGeneratorComposition[],
  sourceUrlMap: Map<string, string>,
): GeneratedDeploymentComposition[] {
  const generated: GeneratedDeploymentComposition[] = [];
  for (const { entry, definition, memberModels } of resolvedCompositions) {
    for (const member of memberModels) {
      const modelUrl = requireMappedUrl(sourceUrlMap, member.sourcePath, '组合成员模型');
      member.modelAsset.sourcePath = modelUrl;
      member.modelAsset.sourceUrl = modelUrl;
      delete member.modelAsset.scriptAssets;
      delete member.modelAsset.scriptPaths;
      delete member.modelAsset.inspection;
      delete member.modelAsset.packagePath;
      delete member.modelAsset.metadataPath;
      delete member.modelAsset.metaPath;
      delete member.modelAsset.metaUrl;
      delete member.modelAsset.thumbnailPath;
      delete member.modelAsset.thumbnailUrl;
      delete member.modelAsset.dataPlatformModel;
      if (isPlainObject(member.modelAsset.sourceSnapshot)) {
        delete member.modelAsset.sourceSnapshot.compositionResource;
      }
      for (const [originalValue, imagePath] of member.textureImagePaths) {
        const imageUrl = requireMappedUrl(sourceUrlMap, imagePath, '组合成员贴图资源');
        replaceParameterValueStrings(member.modelAsset.parameterValues, originalValue, imageUrl);
      }
    }

    removeOptionalEditorOnlyUrls(definition);
    const memberCount = typeof entry.memberCount === 'number'
      && Number.isInteger(entry.memberCount)
      && entry.memberCount >= 0
      ? entry.memberCount
      : definition.nodes.filter(
        (node) => !node.isFolder && Boolean(node.components.modelAsset || node.components.meshRenderer),
      ).length;
    const document: DeploymentCompositionDocument = {
      schemaVersion: DEPLOYMENT_COMPOSITION_SCHEMA_VERSION,
      id: entry.id,
      name: entry.name,
      revision: entry.revision,
      memberCount,
      definition,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
      contentSha256: entry.contentSha256,
      ...(typeof entry.resourceId === 'string' && entry.resourceId ? { resourceId: entry.resourceId } : {}),
      ...(entry.resourceType === 'ENV_MODEL' ? { resourceType: 'ENV_MODEL' } : {}),
      ...(typeof entry.remoteRevision === 'string' && entry.remoteRevision ? { remoteRevision: entry.remoteRevision } : {}),
      ...(typeof entry.sourceKey === 'string' && entry.sourceKey ? { sourceKey: entry.sourceKey } : {}),
    };
    validateComposition(document.definition);
    assertNoLocalMachinePaths(document, `composition[${entry.id}@${entry.revision}]`);

    generated.push({
      libraryId: entry.id,
      revision: entry.revision,
      destinationRelativePath: createDeploymentCompositionRelativePath(entry.id, entry.revision),
      logicalUrl: createDeploymentCompositionUrl(entry.id, entry.revision),
      content: `${JSON.stringify(document, null, 2)}\n`,
    });
  }
  generated.sort((left, right) => left.destinationRelativePath.localeCompare(right.destinationRelativePath, 'en'));
  return generated;
}

/** 将普通模型、生成器目标及脚本路径改写为部署虚拟 URL。 */
async function rewriteModelReferences(references: ResolvedModelReference[], sourceUrlMap: Map<string, string>, signal: AbortSignal): Promise<PrecompiledDeploymentScript[]> {
  const precompiledScripts = new Map<string, PrecompiledDeploymentScript>();
  for (const reference of references) {
    const modelUrl = requireMappedUrl(sourceUrlMap, reference.sourcePath, '模型资源');
    reference.asset.sourcePath = modelUrl;
    reference.asset.sourceUrl = modelUrl;

    if (reference.target) {
      reference.target.assetId = `deployment:${createHash('sha256').update(modelUrl).digest('hex').slice(0, 24)}`;
      reference.target.packagePath = createVirtualDirectoryUrl(reference.bundle.destinationRoot);
      delete reference.target.thumbnailUrl;
    }
    if (reference.packageOwner && reference.packageOwner !== reference.target && reference.packageOwner.packagePath !== undefined) {
      reference.packageOwner.packagePath = createVirtualDirectoryUrl(reference.bundle.destinationRoot);
    }

    for (const { script, sourcePath } of reference.scriptPaths) {
      throwIfDeploymentExportAborted(signal);
      const scriptUrl = requireMappedUrl(sourceUrlMap, sourcePath, '模型脚本');
      // 从本次实际源码生成独立资源；不接受场景提供的可执行缓存，也不改写原 TS。
      delete script.precompiled;
      if (!precompiledScripts.has(scriptUrl)) {
        const artifact = await precompileModelScriptFile(sourcePath);
        throwIfDeploymentExportAborted(signal);
        const destinationRelativePath = decodeURIComponent(new URL(scriptUrl).pathname.slice(1)) + '.compiled.json';
        precompiledScripts.set(scriptUrl, { sourcePath, sourceFileSha256: artifact.sourceFileSha256,
          destinationRelativePath, logicalUrl: scriptUrl + '.compiled.json', content: serializePrecompiledModelScript(artifact) });
      }
      script.path = scriptUrl;
      script.sourceUrl = scriptUrl;
    }

    for (const [originalValue, imagePath] of reference.textureImagePaths) {
      const imageUrl = requireMappedUrl(sourceUrlMap, imagePath, '贴图资源');
      replaceParameterValueStrings(reference.asset.parameterValues, originalValue, imageUrl);
    }
  }
  return [...precompiledScripts.values()];
}

/** 在改写 URL 前匹配场景实际快照；只有绑定引用的模型也进入资源计划，不能静默清空配置。 */
async function resolveClickEventBindingReferences(
  references: MutableClickEventBindingReference[],
  models: ResolvedModelReference[],
  projectContext: ProjectAssetContext | null,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
): Promise<ResolvedClickEventBindingReference[]> {
  const byUrl = new Map<unknown, ResolvedModelReference>();
  const byResourceKey = new Map<string, ResolvedModelReference>();
  const indexModel = (model: ResolvedModelReference): void => {
    if (typeof model.asset.sourceUrl === 'string') byUrl.set(model.asset.sourceUrl, model);
    const key = getClickEventModelResourceKey(model.asset.sourceUrl);
    if (key && !byResourceKey.has(key)) byResourceKey.set(key, model);
  };
  models.forEach(indexModel);
  const resolved: ResolvedClickEventBindingReference[] = [];
  if (references.length > 0 && models.some((candidate) => isCompositionMemberAsset(candidate.asset) && !resolveCompositionOriginModelIdentity(candidate.asset))) {
    const pseudoEntities: Record<string, unknown> = {};
    models.forEach((candidate, index) => {
      if (isCompositionMemberAsset(candidate.asset) && !resolveCompositionOriginModelIdentity(candidate.asset)) {
        pseudoEntities[`m_${index}`] = { components: { modelAsset: candidate.asset } };
      }
    });
    const backfills = await resolveLegacyCompositionMemberOriginModels(
      { entities: pseudoEntities },
      { sharedResourcesRoot: projectContext?.sharedResourcesRoot, projectRoot: projectContext?.projectRoot },
    );
    for (const { entityId, originModel } of backfills) {
      const index = Number(entityId.slice(2));
      const asset = models[index]?.asset;
      if (!asset) continue;
      if (isPlainObject(asset.sourceSnapshot)) {
        asset.sourceSnapshot.originModel = originModel;
      }
    }
  }
  for (const reference of references) {
    throwIfDeploymentExportAborted(signal);
    const key = getClickEventModelResourceKey(reference.deviceType.sourceUrl);
    let model = byUrl.get(reference.deviceType.sourceUrl)
      ?? (key ? byResourceKey.get(key) : undefined)
      ?? models.find((candidate) => matchesClickEventModelIdentity(candidate.asset, reference.deviceType));
    if (!model) {
      try {
        model = await resolveModelReference({ asset: reference.deviceType }, projectContext, bundles, signal);
      } catch (error) {
        throwIfDeploymentExportAborted(signal);
        const name = reference.deviceType.displayName ?? '未命名设备类型';
        throw new Error(`点击事件绑定设备类型「${name}」无法完整发布：${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      models.push(model);
      indexModel(model);
    }
    const effectiveResourceKey = getClickEventModelEffectiveResourceKey(reference.deviceType);
    const hasSiblingMatch = models.some((candidate) => candidate.sourcePath !== model!.sourcePath
      && matchesClickEventModelIdentity(candidate.asset, reference.deviceType));
    const resourceKey = effectiveResourceKey !== null && !reference.deviceType.dataPlatformModel && hasSiblingMatch
      ? effectiveResourceKey
      : undefined;
    const localPathSha256 = effectiveResourceKey === null && hasSiblingMatch
      ? (typeof reference.deviceType.localPathSha256 === 'string'
        ? reference.deviceType.localPathSha256
        : getLocalModelPathSha256(reference.deviceType.sourceUrl) ?? undefined)
      : undefined;
    const portablePathSha256 = effectiveResourceKey === null && hasSiblingMatch
      ? (typeof reference.deviceType.portablePathSha256 === 'string'
        ? reference.deviceType.portablePathSha256
        : getPortableLocalModelPathSha256(reference.deviceType.sourceUrl) ?? undefined)
      : undefined;
    resolved.push({
      ...reference,
      sourcePath: model.sourcePath,
      ...(resourceKey ? { resourceKey } : {}),
      ...(localPathSha256 ? { localPathSha256 } : {}),
      ...(portablePathSha256 ? { portablePathSha256 } : {}),
    });
  }
  return resolved;
}

/** 将绑定改写为已打包模型的 URL；不同历史快照仍可通过保留在部署目录中的资源 ID 匹配。 */
function rewriteClickEventBindingReferences(
  references: ResolvedClickEventBindingReference[],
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
function rewriteEnvironmentReferences(references: ResolvedEnvironmentReference[], sourceUrlMap: Map<string, string>): void {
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

/** 将天空盒路径改写为部署虚拟 URL，并保留场景级渲染参数。 */
function rewriteSkyboxReferences(references: ResolvedSkyboxReference[], sourceUrlMap: Map<string, string>): void {
  for (const reference of references) {
    const skyboxUrl = requireMappedUrl(sourceUrlMap, reference.sourcePath, '天空 ENV');
    reference.skybox.environment = { ...reference.environment,
      packagePath: createVirtualDirectoryUrl(reference.bundle.destinationRoot), sourcePath: skyboxUrl, sourceUrl: skyboxUrl };
    // DIST 不伪装成可烘焙源工程，不留下指向未打包 HDR/EXR 的本机地址。
    reference.skybox.packagePath = '';
    reference.skybox.sourcePath = '';
    reference.skybox.sourceUrl = '';
    reference.skybox.sourceAvailable = false;
  }
}

/** 将 CAD sourcePath/sourceUrl 改写为部署虚拟 URL。 */
function rewriteCadReferences(references: ResolvedCadReference[], sourceUrlMap: Map<string, string>): void {
  for (const reference of references) {
    const cadUrl = requireMappedUrl(sourceUrlMap, reference.sourcePath, 'CAD 资源');
    reference.cad.sourcePath = cadUrl;
    reference.cad.sourceUrl = cadUrl;
  }
}

/** 从映射表取得资源虚拟 URL；遗漏表示预检与场景引用不一致。 */
function requireMappedUrl(sourceUrlMap: Map<string, string>, sourcePath: string, label: string): string {
  const logicalUrl = sourceUrlMap.get(toLocalPathKey(sourcePath));
  if (!logicalUrl) throw new Error(`${label}未进入导出资源清单。`);
  return logicalUrl;
}

/** 判断旧 activeVariantUrl 是否指向给定本地文件。 */
function localReferenceMatches(reference: string, sourcePath: string): boolean {
  try {
    return toLocalPathKey(resolveLocalAssetPath(undefined, reference, '环境活动变体')) === toLocalPathKey(sourcePath);
  } catch {
    return false;
  }
}

type IndexedAssetCandidate = {
  asset: ProjectModelAssetEntry;
  packageLength: number;
  index: number;
};

type IndexedPackageAsset = IndexedAssetCandidate & {
  packageKey: string;
  packagePrefix: string;
};

type ProjectAssetKindLookup = {
  byPackageKey: Map<string, IndexedAssetCandidate>;
  bySourceKey: Map<string, IndexedAssetCandidate>;
  withPackageSorted: IndexedPackageAsset[];
};

const projectAssetLookupCache = new WeakMap<ProjectModelAssetEntry[], Map<string, ProjectAssetKindLookup>>();

function isBetterAssetCandidate(next: IndexedAssetCandidate, current: IndexedAssetCandidate | undefined): boolean {
  if (!current) return true;
  return next.packageLength > current.packageLength
    || (next.packageLength === current.packageLength && next.index < current.index);
}

function getOrCreateProjectAssetLookup(
  assets: ProjectModelAssetEntry[],
  libraryKind: ProjectModelAssetEntry['libraryKind'],
): ProjectAssetKindLookup | undefined {
  let byKind = projectAssetLookupCache.get(assets);
  if (!byKind) {
    byKind = new Map();
    const sep = path.sep;
    assets.forEach((asset, index) => {
      let bucket = byKind!.get(asset.libraryKind);
      if (!bucket) {
        bucket = { byPackageKey: new Map(), bySourceKey: new Map(), withPackageSorted: [] };
        byKind!.set(asset.libraryKind, bucket);
      }
      const packageLength = asset.packagePath?.length ?? 0;
      const candidate: IndexedAssetCandidate = { asset, packageLength, index };
      const sourceKey = toLocalPathKey(asset.path);
      if (isBetterAssetCandidate(candidate, bucket.bySourceKey.get(sourceKey))) {
        bucket.bySourceKey.set(sourceKey, candidate);
      }
      if (asset.packagePath) {
        const packageKey = toLocalPathKey(asset.packagePath);
        if (isBetterAssetCandidate(candidate, bucket.byPackageKey.get(packageKey))) {
          bucket.byPackageKey.set(packageKey, candidate);
        }
        const packagePrefix = packageKey.endsWith(sep) ? packageKey : `${packageKey}${sep}`;
        bucket.withPackageSorted.push({ ...candidate, packageKey, packagePrefix });
      }
    });
    for (const bucket of byKind.values()) {
      bucket.withPackageSorted.sort((left, right) => (
        right.packageLength - left.packageLength || left.index - right.index
      ));
    }
    projectAssetLookupCache.set(assets, byKind);
  }
  return byKind.get(libraryKind);
}

/** 使用预建项目资产路径索引 O(1)/早停匹配当前引用，替代大场景 O(E * A) 线性扫描。 */
function findProjectAsset(
  assets: ProjectModelAssetEntry[],
  sourcePath: string,
  packagePathHint: string | null,
  libraryKind: ProjectModelAssetEntry['libraryKind'],
): ProjectModelAssetEntry | null {
  if (assets.length === 0) return null;
  const lookup = getOrCreateProjectAssetLookup(assets, libraryKind);
  if (!lookup) return null;

  const sourceKey = toLocalPathKey(sourcePath);
  const packageKey = packagePathHint ? toLocalPathKey(packagePathHint) : null;
  let best: IndexedAssetCandidate | undefined;

  if (packageKey) {
    const byPackage = lookup.byPackageKey.get(packageKey);
    if (byPackage && isBetterAssetCandidate(byPackage, best)) best = byPackage;
  }
  const bySource = lookup.bySourceKey.get(sourceKey);
  if (bySource && isBetterAssetCandidate(bySource, best)) best = bySource;

  for (const item of lookup.withPackageSorted) {
    if (best && (item.packageLength < best.packageLength
      || (item.packageLength === best.packageLength && item.index >= best.index))) {
      break;
    }
    if (sourceKey === item.packageKey || sourceKey.startsWith(item.packagePrefix)) {
      return item.asset;
    }
  }
  return best?.asset ?? null;
}

/** 校验项目索引中的包 realpath 仍位于当前项目根目录内。 */
async function assertProjectPackageInsideRoot(packagePath: string, projectContext: ProjectAssetContext | null): Promise<void> {
  if (!projectContext) throw new Error('项目资产索引上下文缺失。');
  const allowedRoot = isPathInsideOrEqual(projectContext.projectRoot, packagePath)
    ? projectContext.projectRoot
    : projectContext.sharedResourcesRoot && isPathInsideOrEqual(projectContext.sharedResourcesRoot, packagePath)
      ? projectContext.sharedResourcesRoot
      : null;
  if (!allowedRoot) throw new Error('项目资产包路径逃逸当前项目或受管共享资源目录。');
  const allowedRootRealPath = allowedRoot === projectContext.projectRoot
    ? projectContext.projectRootRealPath
    : await assertSafeDirectory(allowedRoot, '共享资源目录');
  const packageRealPath = await assertSafeDirectory(packagePath, '项目资产包');
  if (!isPathInsideOrEqual(allowedRootRealPath, packageRealPath)) {
    throw new Error('项目资产包 realpath 逃逸允许目录。');
  }
}

/** 校验资源文件已通过项目索引之外的当前会话资产授权。 */
function assertAuthorizedDeploymentSourceFile(filePath: string, label: string): void {
  if (!isAuthorizedAssetFile(filePath)) throw new Error(`${label}未经过当前会话的资产选择或项目授权，已拒绝读取。`);
}

/** 判断路径是否指向数据中台受管环境缓存目录。 */
function isDataPlatformEnvironmentCachePath(targetPath: string): boolean {
  const segments = targetPath.split(/[\\/]+/).filter(Boolean);
  return segments.some((segment, index) => (
    segment.toLowerCase() === '.babylon-editor'
    && segments[index + 1]?.toLowerCase() === 'data-platform-cache'
    && segments[index + 2]?.toLowerCase() === 'environments'
  ));
}

/** 只有用户授权过的目录或带相邻 meta.json 的包根才允许完整复制。 */
async function isTrustedCompletePackageRoot(directoryPath: string): Promise<boolean> {
  return isPathInsideAuthorizedAssetRoot(directoryPath) || await hasAdjacentPackageMetadata(directoryPath);
}

/** 检查目录旁是否存在普通 meta.json，以决定是否可安全复制完整外部包。 */
async function hasAdjacentPackageMetadata(directoryPath: string): Promise<boolean> {
  const metadataPath = path.join(directoryPath, 'meta.json');
  const stat = await lstatIfExists(metadataPath);
  if (!stat) return false;
  if (stat.isSymbolicLink()) throw new Error('模型包 meta.json 不能是符号链接或 Junction。');
  if (!stat.isFile()) throw new Error('模型包 meta.json 不是普通文件。');
  return true;
}

/** 优先从 sourcePath、其次从 sourceUrl 解出受支持的本地绝对路径。 */
function resolveLocalAssetPath(sourcePathValue: unknown, sourceUrlValue: unknown, label: string): string {
  const sourcePath = typeof sourcePathValue === 'string' ? sourcePathValue.trim() : '';
  if (sourcePath) {
    if (sourcePath.startsWith(EDITOR_ASSET_URL_PREFIX)) return decodeAssetUrl(sourcePath);
    if (path.isAbsolute(sourcePath) || path.win32.isAbsolute(sourcePath)) return path.resolve(sourcePath);
  }
  const sourceUrl = typeof sourceUrlValue === 'string' ? sourceUrlValue.trim() : '';
  if (sourceUrl.startsWith(EDITOR_ASSET_URL_PREFIX)) return decodeAssetUrl(sourceUrl);
  throw new Error(`${label}缺少可解析的本地绝对路径。`);
}

/** 读取可选 packagePath；存在时必须能够解析为本地绝对路径。 */
function readOptionalLocalPath(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new Error(`${label}格式不正确。`);
  return resolveLocalAssetPath(value, undefined, label);
}

/** 限定当前部署模型资源为 GLB 或 glTF。 */
function assertModelFileExtension(filePath: string, label: string): void {
  if (!MODEL_EXTENSIONS.has(path.extname(filePath).toLowerCase())) throw new Error(`${label}必须是 .glb 或 .gltf 文件。`);
}

/** 限定天空盒资源扩展名必须与场景声明格式一致。 */
function assertSkyboxFileExtension(filePath: string, formatValue: unknown): void {
  if (formatValue !== 'hdr' && formatValue !== 'exr') throw new Error('天空盒格式必须是 hdr 或 exr。');
  const expectedExtension = formatValue === 'hdr' ? '.hdr' : '.exr';
  if (path.extname(filePath).toLowerCase() !== expectedExtension) {
    throw new Error(`天空盒文件扩展名必须与 ${formatValue.toUpperCase()} 格式一致。`);
  }
}

/** 记录本次文件/目录清单真实执行的地址变换，供光照签名做受控等价校验。 */
function createLightingReferenceRewriteMap(original: unknown, files: ReadonlyMap<string, string>, bundles: readonly ResourceBundle[], projectRoot?: string): Map<string, string> {
  const output = new Map<string, string>();
  const directories = new Map(bundles.map(bundle => [toLocalPathKey(bundle.sourceRoot), createVirtualDirectoryUrl(bundle.destinationRoot)]));
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      let local: string;
      try {
        if (value.startsWith(EDITOR_ASSET_URL_PREFIX)) local = decodeAssetUrl(value);
        else if (path.isAbsolute(value) || path.win32.isAbsolute(value)) local = value;
        else return;
        if (!path.isAbsolute(local) && projectRoot) local = path.resolve(projectRoot, local);
      } catch { return; }
      const mapped = files.get(toLocalPathKey(local)) ?? directories.get(toLocalPathKey(local));
      if (mapped) output.set(value, mapped);
    } else if (value && typeof value === 'object') for (const child of Object.values(value)) visit(child);
  };
  visit(original);
  return output;
}

/** 根据资源类别和扩展名生成资产清单 kind。 */
function inferAssetKind(category: BundleCategory, relativePath: string): DeploymentAssetKind {
  const lowerPath = relativePath.toLowerCase();
  const extension = path.extname(lowerPath);
  if (lowerPath.endsWith(SCRIPT_EXTENSION) || ['.ts', '.js', '.mjs', '.cjs'].includes(extension)) return 'script';
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.dds', '.ktx', '.ktx2', '.hdr', '.env', '.exr'].includes(extension)) return 'texture';
  if (['.bin', '.wasm'].includes(extension)) return 'buffer';
  if (extension === '.json') return 'metadata';
  if (extension === '.dxf' || category === 'cad') return 'cad';
  if (MODEL_EXTENSIONS.has(extension)) return category === 'environments' ? 'environment' : 'model';
  return 'asset';
}

/** 为清单文件生成不含本机路径的 editor-asset 虚拟 URL。 */
function createVirtualAssetUrl(destinationRelativePath: string): string {
  return `${EDITOR_ASSET_URL_PREFIX}${encodeURIComponent(toDeploymentPath(destinationRelativePath))}`;
}

/** 为资源包目录生成带尾斜杠的 editor-asset 虚拟 URL。 */
function createVirtualDirectoryUrl(destinationRoot: string): string {
  return `${EDITOR_ASSET_URL_PREFIX}${encodeURIComponent(`${toDeploymentPath(destinationRoot)}/`)}`;
}

/** 生成兼容 Windows 文件名规则的稳定目录片段。 */
function createSafePathSegment(value: string): string {
  const normalized = replaceAsciiControlCharacters(value
    .normalize('NFKC'), '_').replace(/[<>:"/\\|?*]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 64);
  return normalized || 'asset';
}

/** 从原场景生成默认关闭的浏览器 MQTT 配置，并拒绝不安全地址。 */
function createRuntimeMqttConfig(source: PlainObject, warnings: string[]): PlainObject {
  const address = readBoundedString(source.address, 2048);
  const safeAddress = address && isSafeBrowserMqttAddress(address) ? address : '';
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
function createDisabledSceneMqttConfig(): PlainObject {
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

/** 生成 Viewer 根目录 runtime-config.json。 */
function createRuntimeConfig(exportName: string, mqtt: PlainObject): PlainObject {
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
    viewer: {
      showGrid: false,
      allowCameraControl: true,
      showStatusOverlay: true,
    },
    mqtt,
  };
}

/** 只保留安全的 MQTT 订阅字段，避免把任意对象原样写入部署配置。 */
function sanitizeMqttSubscriptions(value: unknown): PlainObject[] {
  if (!Array.isArray(value)) return [];
  const subscriptions: PlainObject[] = [];
  for (const entry of value.slice(0, 32)) {
    if (!isPlainObject(entry)) continue;
    const topic = readBoundedString(entry.topic, 512);
    if (!topic) continue;
    const adapter = sanitizeMqttAdapter(entry.adapter) ?? { kind: 'epv' };
    const subscription: PlainObject = { topic, qos: entry.qos === 1 ? 1 : 0, adapter };
    subscriptions.push(subscription);
  }
  return subscriptions;
}

/** 只复制 epv/json-path 适配器的公开配置字段。 */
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

/** 只允许不带账号密码和敏感 query 的 ws/wss MQTT 地址。 */
function isSafeBrowserMqttAddress(address: string): boolean {
  try {
    const url = new URL(address);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return false;
    if (url.username || url.password) return false;
    const sensitiveKeys = new Set(['token', 'access_token', 'password', 'username', 'secret', 'apikey', 'api_key']);
    return [...url.searchParams.keys()].every((key) => !sensitiveKeys.has(key.toLowerCase()));
  } catch {
    return false;
  }
}

/** 递归确认 scene.json 中不存在 Windows、UNC、file:// 或绝对 editor-asset 本机路径。 */
function assertNoLocalMachinePaths(value: unknown, location = '$'): void {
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
function createDeploymentReadme(exportName: string): string {
  return `# ${exportName}\n\n此目录是 ZENDING 3D EDITOR 导出的只读 Web 部署工程。\n\n## 使用方式\n\n1. 将整个目录部署到支持静态文件的 HTTP/HTTPS 服务器。\n2. 不要直接双击 index.html；浏览器需要通过 HTTP/HTTPS 加载模型、脚本和 Worker。\n3. 页面、资源路径和 MQTT 配置位于 runtime-config.json，修改后刷新页面即可生效。\n4. MQTT 是否启用取自安全清理后的场景配置；本地模拟器默认关闭，地址必须使用 ws:// 或 wss://，且配置中不得包含账号、密码或长期 Token。\n\n## 目录说明\n\n- index.html / assets：只读 Web Viewer。\n- runtime-config.json：部署期可修改配置。\n- project/scene.json：已移除本机路径的运行时场景。\n- project/asset-manifest.json：资源 URL、相对路径、大小和 SHA-256。\n- project/assets：模型、环境、天空盒、CAD、脚本与贴图资源。\n\n带外置 TypeScript 模型脚本的工程需要部署站点 CSP 允许可信脚本运行链路所需的 unsafe-eval。\n`;
}

/** 读取长度受限的字符串字段。 */
function readBoundedString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/** 要求指定值为普通对象，否则抛出带上下文的导出错误。 */
function requirePlainObject(value: unknown, label: string): PlainObject {
  if (!isPlainObject(value)) throw new Error(`${label}格式不正确。`);
  return value;
}

/** 要求指定值为普通对象数组。 */
function requireObjectArray(value: unknown, label: string): PlainObject[] {
  if (!Array.isArray(value)) throw new Error(`${label}格式不正确。`);
  return value.map((item, index) => requirePlainObject(item, `${label}[${index}]`));
}
