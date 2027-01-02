import { verifySkyboxEnvironmentFile } from './skyboxEnvironmentResources.ts';
import type { SkyboxEnvironmentResource } from '../shared/sceneSkyboxContract.ts';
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
import {
  collectSceneGisReferences,
  GIS_GEOJSON_MAX_BYTES,
  isSafeGisUrl,
} from '../shared/sceneGisContract.js';
import { createHash } from 'node:crypto';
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
import { findSyncedImageForReference } from './dataPlatformImageSync.js';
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
} from './deploymentExportFileSystem.js';
import { stripCadReferencesFromSceneFile } from './sceneCadReferenceSanitizer.js';
import { removeOptionalEditorOnlyUrls, sanitizeDeploymentSceneUrls } from './deploymentSceneSanitizer.js';
import { isPlainRecord as isPlainObject } from './ipcSharedUtils.ts';
import { getCurrentDataPlatformBinding, inferDataPlatformWebBaseUrl, resolveDataPlatformBindingSharedResourcesRoot } from './dataPlatformBindingStore.js';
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
import {
  assertNoLocalMachinePaths,
  auditDeploymentPackageFiles,
  collectModelTextureImagePaths,
  createDeploymentReadme,
  createDisabledSceneMqttConfig,
  createLightingReferenceRewriteMap,
  createRuntimeConfig,
  createRuntimeMqttConfig,
  createSafePathSegment,
  createVirtualAssetUrl,
  createVirtualDirectoryUrl,
  EDITOR_ASSET_URL_PREFIX,
  inferAssetKind,
  mapWithBoundedConcurrency,
  MODEL_EXTENSIONS,
  replaceParameterValueStrings,
  requireMappedUrl,
  requireObjectArray,
  requirePlainObject,
  resolveLocalAssetPath,
  rewriteCadReferences,
  rewriteClickEventBindingReferences,
  rewriteEnvironmentReferences,
  rewriteGisVectorReferences,
  SCRIPT_DECLARATION_EXTENSION,
  SCRIPT_EXTENSION,
  type BundleCategory,
  type PlainObject,
} from './deploymentExportAuditAndRewrite.ts';

const ASSET_BUNDLE_SCAN_CONCURRENCY = 8;

type TrustedPackageRootChecker = (directoryPath: string) => Promise<boolean>;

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
  findSyncedImage: typeof findSyncedImageForReference;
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
  viewerPerformanceProfile?: 'fidelity' | 'balanced' | 'performance';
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
  const trustedPackageRootCache = new Map<string, Promise<boolean>>();
  const checkTrustedPackageRoot: TrustedPackageRootChecker = (directoryPath) => {
    const key = toLocalPathKey(path.resolve(directoryPath));
    let cached = trustedPackageRootCache.get(key);
    if (!cached) {
      cached = isTrustedCompletePackageRoot(directoryPath);
      trustedPackageRootCache.set(key, cached);
    }
    return cached;
  };
  const resolvedModels: ResolvedModelReference[] = [];
  for (const reference of references.models) {
    resolvedModels.push(await resolveModelReference(reference, projectContext, bundles, signal, checkTrustedPackageRoot));
  }

  const resolvedGeneratorCompositions = await resolveGeneratorCompositionReferences(
    references.generatorCompositions,
    projectContext,
    options.sourceAssetContext,
    bundles,
    signal,
  );

  const resolvedClickEventBindings = await resolveClickEventBindingReferences(
    references.clickEventBindings, resolvedModels, projectContext, bundles, signal, checkTrustedPackageRoot,
  );

  // 固定高模与普通模型分开解析，不能作为点击事件的最新模型候选。
  const resolvedInspections: Array<{ reference: ResolvedModelReference; metaPath: string }> = [];
  const inspectionIntegrity = new Map<string, { expectedSize: number; expectedSha256: string }>();
  for (const { model } of references.inspections) {
    const reference = await resolveModelReference({ asset: model }, projectContext, bundles, signal, checkTrustedPackageRoot);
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
    resolvedEnvironments.push(await resolveEnvironmentReference(reference, projectContext, bundles, signal, checkTrustedPackageRoot));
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
        await resolveModelReference({ asset: { sourcePath, sourceUrl: model[field] } }, projectContext, bundles, signal, checkTrustedPackageRoot);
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

  const resolvedGisVectorReferences = await resolveGisExportReferences(
    scene,
    bundles,
    warnings,
    signal,
  );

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
  rewriteGisVectorReferences(resolvedGisVectorReferences, sourceUrlMap);
  for (const reference of resolvedPolicyReferences) {
    const mapped = requireMappedUrl(sourceUrlMap, reference.sourcePath, '光照规则资源');
    lightingReferenceMap.set(reference.model[reference.field] as string, mapped);
    reference.model[reference.field] = mapped;
  }

  const originalMqttConfig = isPlainObject(scene.mqttConfig) ? scene.mqttConfig : {};
  scene.mqttConfig = createDisabledSceneMqttConfig();
  const runtimeMqttConfig = createRuntimeMqttConfig(originalMqttConfig, warnings);
  removeOptionalEditorOnlyUrls(scene);
  const currentBinding = getCurrentDataPlatformBinding();
  const knownPlatformOrigins: string[] = [];
  if (currentBinding?.metadata.baseUrl) {
    knownPlatformOrigins.push(currentBinding.metadata.baseUrl);
    knownPlatformOrigins.push(
      currentBinding.metadata.webBaseUrl ?? inferDataPlatformWebBaseUrl(currentBinding.metadata.baseUrl),
    );
  }
  const sanitizedUrls = sanitizeDeploymentSceneUrls(scene, {
    knownPlatformOrigins,
    referenceMap: lightingReferenceMap,
  });
  if (sanitizedUrls.convertedPreviewScreenCount > 0) {
    warnings.push(
      `已自动将 ${sanitizedUrls.convertedPreviewScreenCount} 个编辑预览态大屏地址转换为发布态同源地址，请确认对应大屏已在数据中台发布。`,
    );
  }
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
    runtimeConfigContent: `${JSON.stringify(createRuntimeConfig(exportName, runtimeMqttConfig, {
      ...(options.viewerPerformanceProfile ? { performanceProfile: options.viewerPerformanceProfile } : {}),
    }), null, 2)}\n`,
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
    findSyncedImage: findSyncedImageForReference,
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
  checkTrustedPackageRoot: TrustedPackageRootChecker,
): Promise<ResolvedModelReference> {
  throwIfDeploymentExportAborted(signal);
  const sourcePath = resolveLocalAssetPath(reference.asset.sourcePath, reference.asset.sourceUrl, '模型资源');
  assertModelFileExtension(sourcePath, '模型资源');
  const packagePathHint = readOptionalLocalPath(reference.target?.packagePath ?? reference.packageOwner?.packagePath, '模型包路径');
  const indexedAsset = findProjectAsset(projectContext?.assets ?? [], sourcePath, packagePathHint, 'model');
  if (!indexedAsset) assertAuthorizedDeploymentSourceFile(sourcePath, '模型资源');
  const bundle = await resolveModelBundle(
    sourcePath,
    packagePathHint,
    indexedAsset,
    projectContext,
    bundles,
    signal,
    checkTrustedPackageRoot,
  );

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
  checkTrustedPackageRoot: TrustedPackageRootChecker,
): Promise<ResourceBundle> {
  throwIfDeploymentExportAborted(signal);
  if (indexedAsset?.packagePath) {
    await assertProjectPackageInsideRoot(indexedAsset.packagePath, projectContext);
    return getOrCreateBundle(bundles, 'models', indexedAsset.packagePath, true);
  }

  if (packagePathHint) {
    if (!isPathInsideOrEqual(packagePathHint, sourcePath)) throw new Error('模型文件不在场景声明的 packagePath 内。');
    if (await checkTrustedPackageRoot(packagePathHint)) {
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
  return getOrCreateBundle(bundles, 'models', sourceDirectory, !looseAtModelsRoot && await checkTrustedPackageRoot(sourceDirectory));
}

/** 解析环境包、环境变体和 activeVariantUrl。 */
async function resolveEnvironmentReference(
  reference: MutableEnvironmentReference,
  projectContext: ProjectAssetContext | null,
  bundles: Map<string, ResourceBundle>,
  signal: AbortSignal,
  checkTrustedPackageRoot: TrustedPackageRootChecker,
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
  } else if (packagePathHint && isPathInsideOrEqual(packagePathHint, firstVariantPath) && await checkTrustedPackageRoot(packagePathHint)) {
    packageRoot = packagePathHint;
    copyCompleteDirectory = true;
  } else {
    packageRoot = path.dirname(firstVariantPath);
    copyCompleteDirectory = await checkTrustedPackageRoot(packageRoot);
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

/**
 * 解析并处理场景 GIS 配置中的资产引用：
 * - 本地 GeoJSON（<= 16 MiB）打包进 `project/assets/gis/` 并重写为受控虚拟路径；
 * - 在线/相对路径 XYZ 底图与 3D Tiles 原样保留，不塞入大体积瓦片；
 * - 本地离线瓦片目录与本地 tileset.json 优先使用已填 `publishedUrlTemplate` / `publishedUrl`，
 *   未填写时发出明确告警并剥离本机路径以防止泄露。
 */
async function resolveGisExportReferences(
  scene: PlainObject,
  bundles: Map<string, ResourceBundle>,
  warnings: string[],
  signal: AbortSignal,
): Promise<Array<{ layer: PlainObject; sourcePath: string }>> {
  const gisRefs = collectSceneGisReferences(scene);
  if (!gisRefs) return [];
  const isEnabled = gisRefs.gis.enabled === true;

  // 1. 瓦片底图发布态 URL 处理
  if (gisRefs.basemap) {
    const basemap = gisRefs.basemap;
    const providerKind = basemap.providerKind;
    const publishedTemplate = typeof basemap.publishedUrlTemplate === 'string'
      ? basemap.publishedUrlTemplate.trim()
      : '';

    if (providerKind === 'offline-local-xyz') {
      if (publishedTemplate && isSafeGisUrl(publishedTemplate, { allowEditorAsset: false })) {
        basemap.providerKind = publishedTemplate.startsWith('/') || publishedTemplate.startsWith('./')
          ? 'platform-relative-xyz'
          : 'online-xyz';
        basemap.urlTemplate = publishedTemplate;
        delete basemap.localRootUrl;
        delete basemap.publishedUrlTemplate;
      } else {
        if (isEnabled && basemap.visible !== false) {
          warnings.push(
            'GIS 瓦片底图当前绑定桌面端本机离线目录且未配置发布态托管 URL，导出包已清除本机目录引用并隐藏底图；请在 GIS 面板补充「发布态 URL 模板」后重新导出。',
          );
        }
        delete basemap.localRootUrl;
        delete basemap.publishedUrlTemplate;
        basemap.providerKind = 'online-xyz';
        basemap.urlTemplate = '';
        basemap.visible = false;
      }
    } else {
      delete basemap.localRootUrl;
      delete basemap.publishedUrlTemplate;
      if (typeof basemap.urlTemplate === 'string' && !isSafeGisUrl(basemap.urlTemplate, { allowEditorAsset: false, allowEmpty: true })) {
        warnings.push('GIS 瓦片底图 URL 模板包含不支持的协议或本机路径，已在导出包中清空。');
        basemap.urlTemplate = '';
        basemap.visible = false;
      }
    }
  }

  // 2. 3D Tiles 倾斜摄影图层发布态 URL 处理
  for (const layer of gisRefs.tilesetLayers) {
    const layerName = typeof layer.name === 'string' && layer.name.trim() ? layer.name.trim() : '倾斜摄影图层';
    const publishedUrl = typeof layer.publishedUrl === 'string' ? layer.publishedUrl.trim() : '';
    if (layer.sourceKind === 'local-file') {
      if (publishedUrl && isSafeGisUrl(publishedUrl, { allowEditorAsset: false })) {
        layer.sourceKind = 'url';
        layer.url = publishedUrl;
        delete layer.publishedUrl;
      } else {
        if (isEnabled && layer.visible !== false) {
          warnings.push(
            `GIS 倾斜摄影图层「${layerName}」当前引用桌面端本地 tileset.json 且未配置发布态 URL，大体积倾斜摄影不打包进 DIST，导出包已清空本机路径并隐藏该图层。`,
          );
        }
        layer.sourceKind = 'url';
        layer.url = '';
        layer.visible = false;
        delete layer.publishedUrl;
      }
    } else {
      delete layer.publishedUrl;
      if (typeof layer.url === 'string' && !isSafeGisUrl(layer.url, { allowEditorAsset: false, allowEmpty: true })) {
        warnings.push(`GIS 倾斜摄影图层「${layerName}」URL 不适合 Web 发布，已在导出包中清空。`);
        layer.url = '';
        layer.visible = false;
      }
    }
  }

  // 3. GeoJSON 矢量图层：本地文件随包复制并重写为虚拟部署路径
  const resolvedVectors: Array<{ layer: PlainObject; sourcePath: string }> = [];
  for (const layer of gisRefs.vectorLayers) {
    throwIfDeploymentExportAborted(signal);
    const layerName = typeof layer.name === 'string' && layer.name.trim() ? layer.name.trim() : '矢量图层';
    if (layer.sourceKind === 'local-file') {
      const rawUrl = typeof layer.sourceUrl === 'string' ? layer.sourceUrl.trim() : '';
      if (!rawUrl) continue;
      const sourcePath = resolveLocalAssetPath(undefined, rawUrl, `GIS 矢量图层「${layerName}」`);
      assertAuthorizedDeploymentSourceFile(sourcePath, `GIS 矢量图层「${layerName}」`);
      const stat = await lstatIfExists(sourcePath);
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`GIS 矢量图层「${layerName}」引用的本地 GeoJSON 文件不存在或不可读。`);
      }
      if (stat.size > GIS_GEOJSON_MAX_BYTES) {
        throw new Error(
          `GIS 矢量图层「${layerName}」体积超过 ${Math.round(GIS_GEOJSON_MAX_BYTES / (1024 * 1024))} MiB 导出上限，请精简或改用 URL 托管。`,
        );
      }
      const bundle = getOrCreateBundle(bundles, 'gis', path.dirname(sourcePath), false);
      addExplicitFileToBundle(bundle, sourcePath);
      resolvedVectors.push({ layer, sourcePath });
    } else if (layer.sourceKind === 'url') {
      if (typeof layer.sourceUrl === 'string' && !isSafeGisUrl(layer.sourceUrl, { allowEditorAsset: false, allowEmpty: true })) {
        warnings.push(`GIS 矢量图层「${layerName}」URL 不适合 Web 发布，已在导出包中清空。`);
        layer.sourceUrl = '';
        layer.visible = false;
      }
    }
  }

  return resolvedVectors;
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

/** 并发扫描全部只读资源包，再按原下标确定性顺序审计、查重并生成复制计划和虚拟 URL 映射。 */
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
  let scannedCount = 0;

  const scannedFilesByBundle = await mapWithBoundedConcurrency(
    bundles,
    ASSET_BUNDLE_SCAN_CONCURRENCY,
    signal,
    throwIfDeploymentExportAborted,
    async (bundle) => {
      try {
        const files = await scanSafeSourceRoot(
          bundle.sourceRoot,
          bundle.copyCompleteDirectory ? null : bundle.explicitRelativePaths,
          forbiddenOutputPaths,
          signal,
        );
        scannedCount += 1;
        onStatus(`正在扫描资源包 ${scannedCount}/${bundles.length}…`);
        return files;
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
        if (bundle.dataPlatformSkyboxEntry) throw createDataPlatformSkyboxCacheError(bundle.dataPlatformSkyboxEntry, error);
        throw error;
      }
    },
  );

  for (let index = 0; index < bundles.length; index += 1) {
    throwIfDeploymentExportAborted(signal);
    const bundle = bundles[index];
    const files = scannedFilesByBundle[index];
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
  checkTrustedPackageRoot: TrustedPackageRootChecker,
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
        model = await resolveModelReference(
          { asset: reference.deviceType },
          projectContext,
          bundles,
          signal,
          checkTrustedPackageRoot,
        );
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
