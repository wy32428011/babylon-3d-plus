export type { LightingBakeInput, LightingBakeProgress, LightingBakeEngineStatus, SceneLightingBakeSnapshot } from './shared/sceneLightingBakeContract.js';
import type { OpeningPackageBinding } from './shared/openingPackage.js';
import type { SourceModelDensity } from './shared/modelDensityTypes.js';
import type { ProjectOpenTraceContext, ProjectOpenTraceSnapshot, ProjectOpenIpcOperation, ProjectOpenSpanOutcome } from './shared/projectOpenTrace.js';
export type { ProjectOpenTraceContext, ProjectOpenTraceSnapshot } from './shared/projectOpenTrace.js';

export type OpeningPackageListResult = { projectRoot: string | null; packages: OpeningPackageBinding[]; warnings: string[] };
export type OpeningPackageImportResult = OpeningPackageListResult & { canceled: boolean; package: OpeningPackageBinding | null };
export type OpeningPackageExportRequest = Pick<OpeningPackageBinding, 'id' | 'version' | 'contentHash'>;
export type OpeningPackageExportResult = { canceled: boolean; filePath: string | null };
export type OpeningAssetImportResult = { canceled: boolean; assetUrl: string | null; filePath: string | null; size: number; sha256: string };

export type SceneFilePayload = {
  name: string;
  content: string;
};

export type SaveSceneRequest = {
  suggestedName: string;
  content: string;
};

export type SaveSceneResult = {
  canceled: boolean;
  filePath: string | null;
};

export type LoadSceneResult = {
  canceled: boolean;
  filePath: string | null;
  content: string | null;
  /** 成功读取后由主进程签发，待场景格式校验通过再确认发布归属。 */
  sceneOpenToken?: number;
  warning?: string;
};

export type ReadTextFileRequest = {
  filePath: string;
};

export type ReadTextFileResult = {
  filePath: string;
  content: string;
};

export type LoadSceneFileRequest = {
  filePath: string;
};

export type OpenRecentProjectRequest = {
  projectRoot: string;
};

export type RemoveRecentWorkspaceItemRequest = {
  kind: 'project' | 'scene';
  path: string;
};

export type RecentProjectEntry = {
  projectRoot: string;
  displayName: string;
  lastOpenedAt: string;
  exists: boolean;
  assetCount: number;
  lastScenePath?: string;
};

export type RecentSceneEntry = {
  filePath: string;
  displayName: string;
  lastOpenedAt: string;
  exists: boolean;
  projectRoot?: string;
};

export type RecentWorkspacesResult = {
  projects: RecentProjectEntry[];
  scenes: RecentSceneEntry[];
};

export type DataPlatformConfig = {
  baseUrl: string;
  /** 大屏页面所在的 Web 地址；开发环境可与 API 服务地址不同。 */
  webBaseUrl: string;
  /** 大屏前端端口；为空时按页面地址或 API 地址自动推导。 */
  frontendPort: number | null;
  workspaceRoot: string;
  usesDefaultWorkspace: boolean;
};

export type DataPlatformWorkspaceSelectionResult = {
  canceled: boolean;
  config: DataPlatformConfig;
};

export type SaveDataPlatformConfigRequest = {
  baseUrl: string;
  /** 未提供时兼容旧调用，按 baseUrl 处理或保留同一配置中的页面地址。 */
  webBaseUrl?: string;
  /** 大屏前端端口；提供后优先按 API 主机和该端口生成大屏页面地址。 */
  frontendPort?: number | null;
};

export type DataPlatformProjectEntry = {
  id: string;
  projectName: string;
  sceneCount: number;
  screenCount: number;
  modelCount: number;
  envModelCount: number;
  comboModelCount: number;
  poiCount: number;
  chartCount: number;
  themeCount: number;
  latestEditorProjectId: string | null;
  latestEditorProjectVersionId: string | null;
  latestEditorProjectVersionNumber: number | null;
  latestEditorProjectName: string | null;
  latestEditorProjectPackageUrl: string | null;
  latestEditorProjectPackageFileName: string | null;
  currentResourceRevision: string;
  publishedResourceRevision: string;
  digitalTwinStatus: string | null;
  onlineDigitalTwinVersionId: string | null;
  onlineDigitalTwinVersionNumber: number | null;
  onlineDigitalTwinPublishId: string | null;
  onlineProjectPublishId: string | null;
  digitalTwinStableUrl: string | null;
  digitalTwinReleaseUrl: string | null;
  digitalTwinLastPublishedAt: string | null;
  updatedAt: string | null;
};

export type OpenDataPlatformProjectRequest = {
  projectId: string;
  trace?: ProjectOpenTraceContext;
};
export type GetProjectOpenTraceRequest = { openId: string };
/** 每次handler独立收/返边界，后续getter采样时刻不能代替此包络。 */
export type ProjectOpenIpcTiming = { openId: string; operation: ProjectOpenIpcOperation; receivedMs: number | null;
  returnedMs: number | null; outcome: ProjectOpenSpanOutcome };

export type DataPlatformBindingSummary = {
  baseUrl: string;
  webBaseUrl: string;
  projectId: string;
  projectName: string;
  editorProjectId: string | null;
  latestVersionId: string | null;
  latestVersionNumber: number | null;
  resourceRevision: string;
  entryScenePath: string | null;
  syncedAt: string;
};

export type DataPlatformProjectOpenResult = {
  projectRoot: string;
  sceneFilePath: string | null;
  source: 'package' | 'generated' | 'local';
  warning: string | null;
  conflictCopyPath: string | null;
  modelSyncStarted: boolean;
  envModelSyncStarted: boolean;
  skyboxSyncStarted: boolean;
  binding: DataPlatformBindingSummary;
  trace?: ProjectOpenTraceSnapshot;
  traceIpc?: ProjectOpenIpcTiming;
};

export type DataPlatformDeepLink = {
  baseUrl: string;
  webBaseUrl?: string;
  projectId: string;
};

export type DigitalTwinPublishContext = {
  targetToken?: string;
  available: boolean;
  projectRoot: string | null;
  baseUrl: string | null;
  projectId: string | null;
  projectName: string | null;
  editorProjectId: string | null;
  baseVersionId: string | null;
  baseVersionNumber: number | null;
  resourceRevision: string | null;
  entryScenePath: string | null;
  remoteLatestVersionId: string | null;
  remoteLatestVersionNumber: number | null;
  stableUrl: string | null;
  releaseUrl: string | null;
  dataPlatformOrigin: string | null;
  allowedParentOrigins: string[];
  overwriteConfirmationRequired: boolean;
  versionConflict: boolean;
  publishActive: boolean;
};

/** 高精度模型与版本 ID 保持平台 Long 的十进制字符串。 */
export type InspectionModelListItem = { resourceId: string; displayName: string };
export type InspectionModelVersionListItem = { versionId: string; label?: string };
export type InspectionModelVersionsRequest = { resourceId: string };
export type InspectionModelVersionRequest = InspectionModelVersionsRequest & { versionId: string };
export type InspectionModelVersionPreparationResult = {
  model: {
    dataPlatformModel: import('./shared/sceneModelUpdatePlan.js').DataPlatformModelIdentity & { kind: 'model' };
    versionId: string;
    /** 由主进程根据完整资源包计算。 */
    contentSha256: string;
    sourcePath: string;
    sourceUrl: string;
    metaPath: string;
    metaUrl: string;
    unitScaleToMeters: number;
  };
  /** 经过版本元数据校验的适用配置；无法确认时省略。 */
  configuration?: { id: string; parameters: Record<string, number | string | boolean | { x: number; y: number; z: number }> };
  /** 没有经过验证的零件清单时省略。 */
  parts?: Array<{
    partKey: string;
    name: string;
    nodePath: string;
    parentPartKey?: string;
    axis: { x: number; y: number; z: number };
    distanceMeters: number;
    fixed: boolean;
  }>;
};

export type DigitalTwinPublishContextRequest = {
  projectId: string | null;
};

export type DigitalTwinViewerPerformanceProfile = 'fidelity' | 'balanced' | 'performance';

export type DigitalTwinPublishRequest = {
  targetToken?: string;
  preparationId?: string;
  preparedScenes?: DigitalTwinPreparedScene[];
  requestId: string;
  publishName: string;
  remark: string;
  sceneContent: string;
  projectId: string | null;
  overwriteExisting: boolean;
  forceOverwrite: boolean;
  confirmResourceBindings: boolean;
  allowedParentOrigins: string[];
  /** 可选发布态 Viewer 默认性能档位（新发布默认 balanced）。 */
  viewerPerformanceProfile?: DigitalTwinViewerPerformanceProfile;
  /** 可选是否在 DIST 阶段自动优化静态环境与场景资产（默认 true，绝不修改 SOURCE 源工程）。 */
  optimizeEnvironmentAssets?: boolean;
};

export type DigitalTwinPreparedScene = { sceneId: string; sceneContent: string };
export type DigitalTwinPublishScenePreparationRequest = {
  targetToken: string; projectId?: string | null; sceneContent: string; requestId: string;
};
export type DigitalTwinPublishScenePreparationResult = {
  preparationId: string;
  scenes: Array<DigitalTwinPreparedScene & { name: string; isEntry: boolean }>;
};

export type DigitalTwinPublishProgressPhase =
  | 'saving'
  | 'source-package'
  | 'dist-package'
  | 'prepare'
  | 'upload-source'
  | 'upload-dist'
  | 'commit'
  | 'completed'
  | 'failed'
  | 'canceled';

export type DigitalTwinPublishProgress = {
  requestId: string;
  phase: DigitalTwinPublishProgressPhase;
  detail: string;
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
};

export type DigitalTwinPublishResult = {
  requestId: string;
  status: 'completed' | 'confirmation-required' | 'conflict' | 'canceled';
  errorCode: string | null;
  message: string;
  errorData: unknown;
  conflictCopyPath: string | null;
  editorProjectId: string | null;
  editorProjectVersionId: string | null;
  editorProjectVersionNumber: number | null;
  editorProjectPublishId: string | null;
  projectPublishId: string | null;
  stableUrl: string | null;
  releaseUrl: string | null;
  warnings: string[];
  /** 可选 DIST 资产无损优化与静态环境空间切块摘要（仅在真实优化生效时返回，不污染 warnings）。 */
  optimizationSummary?: string;
};

/** 发布前先恢复模型，结果由 renderer 原子回写场景后再提交同一份快照。 */
export type DigitalTwinModelRecoveryRequest = {
  targetToken?: string;
  requestId: string;
  projectId: string | null;
  sceneContent: string;
};
export type DigitalTwinModelRecoveryResult = {
  replacements: Array<{ sourceUrls: string[]; asset: ProjectModelAssetEntry }>;
  skyboxReplacements?: Array<{ entityId: string | null; sourceUrl: string; skybox: Record<string, unknown> }>;
  compositionOriginBackfills?: Array<{ entityId: string; originModel: import('./shared/clickEventModelIdentity.js').CompositionOriginModelIdentity }>;
};

export type DigitalTwinPublishCancelRequest = {
  requestId: string;
};
export type DataPlatformModelSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

export type DataPlatformModelSyncProgress = {
  download?: import('./shared/remoteDownloadProgress.js').RemoteDownloadProgress;
  runId: string;
  phase: DataPlatformModelSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
  /** 本轮是否实际修改模型资产库；false 时 renderer 不应重复读取资产或刷新场景。 */
  libraryChanged?: boolean;
  /** 仅包含运行时内容 revision 变化的普通/组合模型键，例如 model:12、combo:8。 */
  runtimeChangedResourceKeys?: string[];
};

export type LocalSceneResourceSyncRequest = {
  trace?: ProjectOpenTraceContext;
  mode?: 'data-platform-latest' | 'scene-latest' | 'model-library-latest' | 'local-latest' | 'local-recovery';
  /** 同步调用的取消标识，只能取消同一请求。 */
  requestId?: string;
  /** 首轮同步场景低模、组合模型和环境模型目录。场景编辑导致重试时复用本轮索引。 */
  syncLibrary?: boolean;
  /** 本地打开已定向同步最新版时，后续恢复仅在磁盘上查找模型。 */
  skipModelDownloads?: boolean;
  sceneContent?: string;
  sceneFilePath?: string;
  acceptEnvironmentRevision?: { resourceId: string; fileRevision: string; sha256: string };
  environment?: { resourceId?: string; displayName?: string };
};

export type LocalSceneResourceSyncResult = {
  trace?: ProjectOpenTraceSnapshot;
  traceIpc?: ProjectOpenIpcTiming;
  libraryErrors?: string[];
  /** 可继续应用新版模型的参数或绑定提示，不参与资源失败门控。 */
  warnings?: string[];
  issues?: Array<{ resourceKind: 'model' | 'combo' | 'environment' | 'skybox' | 'other'; resourceId?: string; sourcePath?: string; message: string }>;
  recoveredSceneContent?: string;
  recoveredReferenceCount?: number;
  environmentRecoveryChoice?: { resourceId: string; displayName: string; previousRevision: string;
    availableRevision: string; previousSize: number | null; availableSize: number; sha256: string };
  modelReplacements?: Array<{ sourceUrls: string[]; asset: ProjectModelAssetEntry }>;
  configured: boolean;
  sourceKey: string | null;
  modelAssets: ProjectModelAssetEntry[];
  environmentAssets: ProjectModelAssetEntry[];
};

export type DataPlatformEnvironmentSyncRequest = {
  expectedSourceKey?: string;
  requiredResourceIds?: string[];
};

export type DataPlatformEnvironmentSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

export type DataPlatformEnvironmentSyncProgress = {
  download?: import('./shared/remoteDownloadProgress.js').RemoteDownloadProgress;
  runId: string;
  contextKey: string;
  phase: DataPlatformEnvironmentSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
};

export type DataPlatformSkyboxSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

export type DataPlatformSkyboxSyncProgress = {
  runId: string;
  contextKey: string | null;
  phase: DataPlatformSkyboxSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
};

/** 同步自数据中台大屏图标库的图片资产，仅登记 CUSTOM + ACTIVE 且带 iconUrl 的图标。 */
export type SyncedImageAssetEntry = {
  /** 中台图标资产主键。 */
  id: string;
  /** 组件引用时使用的稳定图标 Key，创建后不可变。 */
  iconKey: string;
  /** 图标展示名称。 */
  name: string;
  /** 图标分类。 */
  category?: string;
  /** 排序号。 */
  sortOrder?: number;
  /** 中台更新时间，用于增量同步判定。 */
  updatedAt: string;
  /** 本地文件名，格式为 <iconKey>.<ext>。 */
  fileName: string;
  /** 本地文件绝对路径。 */
  filePath: string;
  /** 编辑器授权资产 URL。 */
  sourceUrl: string;
  /** 稳定逻辑引用，场景只保存该引用。 */
  reference: string;
  fileSizeBytes?: number;
};

/** 主进程校验登记后返回的图片字节，不暴露新的文件读取权限。 */
export type SyncedImageReadResult = {
  bytes: Uint8Array;
  contentType: string;
};

/** 本地同步图片索引文件结构。 */
export type SyncedImageIndex = {
  version: 1;
  images: SyncedImageAssetEntry[];
};

/** 数据中台图片同步执行阶段。 */
export type DataPlatformImageSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

/** 数据中台图片同步进度，与模型同步进度同构。 */
export type DataPlatformImageSyncProgress = {
  runId: string;
  phase: DataPlatformImageSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
};

export type DataPlatformProjectListRequest = {
  projectName: string;
};

export type DataPlatformProjectListResult = {
  records: DataPlatformProjectEntry[];
  total: number;
};

export type ModelSourceLengthUnit = 'meter' | 'centimeter' | 'millimeter';
export type SkyboxAssetFormat = 'hdr' | 'exr';

export type ModelScriptAsset = {
  path: string;
  sourceUrl: string;
  name: string;
};

/** 模型资产库分类：普通模型与环境模型分别落到不同项目目录。 */
export type ModelAssetLibraryKind = 'model' | 'environment';

export type AssetEntry = {
  /** 中台设备类型编码，不是显示标签或模型分类。 */
  deviceType?: string;
  id: string;
  name: string;
  path: string;
  sourceUrl: string;
  assetRevision?: string;
  thumbnailPath?: string;
  thumbnailUrl?: string;
  /** 展示图片的内容摘要，独立于模型运行修订。 */
  thumbnailRevision?: string;
  kind: 'folder' | 'model' | 'texture' | 'scene' | 'unknown';
  /** 扫描阶段可为空，写入项目索引后必须具备资产库分类。 */
  libraryKind?: ModelAssetLibraryKind;
  packagePath?: string;
  metadataPath?: string;
  scriptPaths?: string[];
  scriptAssets?: ModelScriptAsset[];
  runtimeCapabilities?: import('./shared/modelRuntimeCapabilities.js').ModelRuntimeCapabilities;
  parameterScriptMetadata?: unknown[];
  animationScriptMetadata?: unknown[];
  defaultAssetCode?: string;
  displayName?: string;
  lengthUnit?: ModelSourceLengthUnit;
  unitScaleToMeters?: number;
  fileSizeBytes?: number;
  sourceModelDensity?: SourceModelDensity;
  parameterConfig?: unknown;
  dataDrivenConfig?: unknown;
  builtInSlotBindingConfig?: unknown;
  layerChangePlatformBindingConfig?: unknown;
  cargoContact?: Array<{ id: string; alias: string; nodes: string[] }>;
  metaExtensions?: import('./shared/modelMetaExtensions.js').ModelMetaExtensions;
  metadataSchemaVersion?: number;
  source?: 'project' | 'data-platform';
  availability?: 'active' | 'stale' | 'unavailable' | 'deleted';
  dataPlatformResourceId?: string;
  dataPlatformResourceType?: 'ENV_MODEL';
  dataPlatformSourceKey?: string;
  dataPlatformRevision?: string;
  dataPlatformFileRevision?: string;
  fileSha256?: string;
};

/** 项目索引中的模型资产，必须是模型且带有明确资产库分类。 */
export type ProjectModelAssetEntry = AssetEntry & {
  kind: 'model';
  libraryKind: ModelAssetLibraryKind;
};

/** 项目天空盒资源独立于模型资产索引，直接扫描 Assets/Skyboxes 得到。 */
export type ProjectSkyboxAssetEntry = {
  environment?: import('./shared/sceneSkyboxContract.js').SkyboxEnvironmentResource;
  id: string;
  name: string;
  displayName: string;
  path: string;
  sourceUrl: string;
  assetRevision: string;
  packagePath: string;
  kind: 'skybox';
  libraryKind: 'skybox';
  format: SkyboxAssetFormat;
  fileSizeBytes: number;
  source: 'project' | 'data-platform' | 'builtin';
  availability: 'active' | 'orphaned';
  dataPlatformResourceId?: string;
  dataPlatformRevision?: string;
  fileSha256?: string;
};

export type ModelPackageVariant = {
  name: string;
  path: string;
  sourceUrl: string;
};

export type ListModelPackageVariantsRequest = {
  packagePath: string;
};

export type ImportModelFolderSkippedEntry = {
  packagePath: string;
  reason: string;
};

/** 普通模型文件夹入口固定写入模型库；环境模型使用独立的单 GLB 导入 API。 */
export type ImportModelFolderRequest = {
  libraryKind: 'model';
};

/** 导入模型文件夹返回本次导入、项目完整资产与跳过项。 */
export type ImportModelFolderResult = {
  canceled: boolean;
  rootPath: string | null;
  projectRoot: string | null;
  importedAssets: ProjectModelAssetEntry[];
  projectAssets: ProjectModelAssetEntry[];
  skipped: ImportModelFolderSkippedEntry[];
};

/** 导入编辑器内置模型包（如虚拟输送线）到当前项目模型库。 */
export type ImportBuiltinModelPackageRequest = {
  packageName: string;
};

/** 内置模型包导入结果：未选择项目时 canceled，否则返回本次导入资产与项目完整快照。 */
export type ImportBuiltinModelPackageResult = {
  canceled: boolean;
  projectRoot: string | null;
  importedAssets: ProjectModelAssetEntry[];
  projectAssets: ProjectModelAssetEntry[];
  skipped: ImportModelFolderSkippedEntry[];
};

/** 直接导入单个环境 GLB 后返回项目内资产和完整项目资源快照。 */
export type ImportManualRoamAvatarResult = {
  canceled: boolean;
  projectRoot: string | null;
  importedAsset: ProjectModelAssetEntry | null;
};

export type ImportEnvironmentModelFileResult = {
  canceled: boolean;
  filePath: string | null;
  projectRoot: string | null;
  importedAsset: ProjectModelAssetEntry | null;
  projectAssets: ProjectModelAssetEntry[];
};

export type ImportSkyboxFileResult = {
  canceled: boolean;
  filePath: string | null;
  projectRoot: string | null;
  importedAsset: ProjectSkyboxAssetEntry | null;
  skyboxes: ProjectSkyboxAssetEntry[];
  orphanedSkyboxes: ProjectSkyboxAssetEntry[];
};

export type ImportCadFileResult = {
  canceled: boolean;
  filePath: string | null;
  sourceUrl: string | null;
  fileSizeBytes: number;
};

export type ProjectAssetIndex = {
  version: 2;
  assets: ProjectModelAssetEntry[];
};

export type ProjectListAssetsResult = {
  projectRoot: string | null;
  dataPlatformSourceKey?: string;
  environmentSyncPending?: boolean;
  skyboxSyncContextKey: string | null;
  environmentSyncContextKey: string | null;
  assets: ProjectModelAssetEntry[];
  /** 实际存在的工程包本地资产，供打开场景时保留发布快照。 */
  localAssets?: ProjectModelAssetEntry[];
  localSkyboxes?: ProjectSkyboxAssetEntry[];
  skyboxes: ProjectSkyboxAssetEntry[];
  orphanedSkyboxes: ProjectSkyboxAssetEntry[];
};

export type SelectProjectDirectoryResult = {
  canceled: boolean;
  projectRoot: string | null;
};

export type MqttIpcAdapterConfig =
  | { kind: 'epv'; sourceId?: string; deviceType?: string }
  | {
      kind: 'json-path';
      sourceId?: string;
      deviceTypePath?: string;
      assetCodePath?: string;
      timestampPath?: string;
      sequencePath?: string;
      fields: Record<string, string>;
    };

export type MqttIpcSubscriptionConfig = {
  topic: string;
  qos: 0 | 1 | 2;
  adapter?: MqttIpcAdapterConfig;
};

export type MqttIpcConfigureRequest = {
  enabled: boolean;
  address: string;
  subscriptions: MqttIpcSubscriptionConfig[];
};

export type MqttConnectionTestRequest = {
  requestId: string;
  address: string;
  subscriptions: MqttIpcSubscriptionConfig[];
  timeoutMs?: number;
};

export type MqttConnectionTestCancelRequest = {
  requestId: string;
};

export type MqttConnectionTestResult = {
  requestId: string;
  status: 'success' | 'error' | 'canceled';
  message: string;
  durationMs: number;
};

export type MqttIpcStatus = {
  state: 'disabled' | 'connecting' | 'connected' | 'disconnected' | 'error';
  address?: string;
  subscriptions: MqttIpcSubscriptionConfig[];
  lastError?: string;
};

export type MqttIpcMessageEvent = {
  type: 'message';
  sourceId: string;
  subscription: MqttIpcSubscriptionConfig;
  topic: string;
  payloadText: string;
  receivedAt: number;
};

export type MqttIpcEvent =
  | { type: 'status'; status: MqttIpcStatus }
  | { type: 'log'; message: string; receivedAt: number }
  | MqttIpcMessageEvent
  | { type: 'message-batch'; messages: MqttIpcMessageEvent[] };
/** Web 部署工程的输出形式。 */
export type DeploymentExportFormat = 'directory' | 'zip';

/** Web 部署工程导出的执行阶段。 */
export type DeploymentExportPhase =
  | 'preflight'
  | 'copy-template'
  | 'copy-assets'
  | 'write-metadata'
  | 'archive'
  | 'publish';

/** renderer 发起 Web 部署工程导出的请求。 */
export type DeploymentExportRequest = {
  requestId: string;
  suggestedName: string;
  format: DeploymentExportFormat;
  sceneContent: string;
  /** 可选 Viewer 默认运行性能档位，写入 runtime-config.json。 */
  viewerPerformanceProfile?: DigitalTwinViewerPerformanceProfile;
  /** 可选是否启用导出期 DIST 静态环境合批与无损资产优化（默认 true，不改源工程）。 */
  optimizeEnvironmentAssets?: boolean;
};

/** 主进程向当前 renderer 广播的 Web 部署工程导出进度。 */
export type DeploymentExportProgress = {
  requestId: string;
  phase: DeploymentExportPhase;
  detail: string;
  percent: number;
  completedFiles: number;
  totalFiles: number;
  copiedBytes: number;
  totalBytes: number;
};

/** Web 部署工程导出结果；取消时 outputPath 为 null。 */
export type DeploymentExportResult = {
  requestId: string;
  canceled: boolean;
  format: DeploymentExportFormat;
  outputPath: string | null;
  fileCount: number;
  totalBytes: number;
  externalAssetCount: number;
  warnings: string[];
  /** 可选导出期 DIST 资产无损优化与静态环境空间切块摘要（仅在真实优化生效时返回，不污染 warnings）。 */
  optimizationSummary?: string;
};

/** 取消当前 Web 部署工程导出的请求。 */
export type DeploymentExportCancelRequest = {
  requestId: string;
};

/** 在文件管理器中定位已完成导出结果的请求。 */
export type DeploymentExportRevealRequest = {
  requestId: string;
};

/** 兼容按动作在前命名的取消请求类型。 */
export type CancelDeploymentExportRequest = DeploymentExportCancelRequest;

/** 兼容按动作在前命名的定位请求类型。 */
export type RevealDeploymentExportRequest = DeploymentExportRevealRequest;

export type { OpenNewEditorInstanceResult } from './shared/editorInstanceLaunch.js';
export type {
  ClipboardMissingResourceIssue,
  CrossSceneClipboardSourceContext,
  CrossSceneEntityClipboardEntry,
  CrossSceneEntityClipboardPayload,
  ReadEntityClipboardResult,
  WriteEntityClipboardRequest,
  WriteEntityClipboardResult,
} from './shared/entityClipboardTransfer.js';
export type {
  EditorLicenseActivateFromFileRequest,
  EditorLicenseActivateRequest,
  EditorLicenseActivateResult,
  EditorLicenseBindingMode,
  EditorLicenseDeactivateResult,
  EditorLicenseEdition,
  EditorLicenseErrorCode,
  EditorLicenseFormatCheckResult,
  EditorLicensePickFileResult,
  EditorLicenseSource,
  EditorLicenseStatus,
  EditorLicenseStatusSnapshot,
} from './shared/editorLicense.js';
export type {
  ActionConfirmationCardPayload,
  CadAlignmentAnchor,
  CadAlignmentMode,
  CadAlignmentPreviewCardPayload,
  CadAlignmentPreviewItem,
  CadEnvPlanCardPayload,
  CadEnvPlanPreviewItem,
  CadEquipmentCategory,
  CadEquipmentPlacementCandidateAsset,
  CadEquipmentPlacementGroupSummary,
  CadEquipmentPlacementMode,
  CadEquipmentPlacementPlanCardPayload,
  CadSemanticRole,
  EditorAgentApi,
  EditorAgentAppendExecutionResultRequest,
  EditorAgentCancelChatStreamRequest,
  EditorAgentCancelConfirmationRequest,
  EditorAgentCancelConfirmationResult,
  EditorAgentChatMessage,
  EditorAgentConfirmationPreviewItem,
  EditorAgentConfirmationRecord,
  EditorAgentConfirmationStatus,
  EditorAgentConsumeConfirmationRequest,
  EditorAgentConsumeConfirmationResult,
  EditorAgentCopilotWorkflowId,
  EditorAgentCreateSessionRequest,
  EditorAgentDeleteSessionRequest,
  EditorAgentFeatureCode,
  EditorAgentGetSessionRequest,
  EditorAgentIssueConfirmationRequest,
  EditorAgentIssueConfirmationResult,
  EditorAgentKnowledgeCategory,
  EditorAgentKnowledgeHit,
  EditorAgentKnowledgeSearchRequest,
  EditorAgentKnowledgeSearchResult,
  EditorAgentLicenseActivateFromFileRequest,
  EditorAgentLicenseActivateRequest,
  EditorAgentLicenseActivateResult,
  EditorAgentLicenseBindingMode,
  EditorAgentLicenseDeactivateResult,
  EditorAgentLicenseEdition,
  EditorAgentLicenseErrorCode,
  EditorAgentLicenseFormatCheckResult,
  EditorAgentLicensePickFileResult,
  EditorAgentLicenseSource,
  EditorAgentLicenseStatus,
  EditorAgentLicenseStatusSnapshot,
  EditorAgentModelAuthType,
  EditorAgentModelConfigSaveRequest,
  EditorAgentModelConfigSaveResult,
  EditorAgentModelConfigSnapshot,
  EditorAgentModelConfigTestRequest,
  EditorAgentModelConfigTestResult,
  EditorAgentModelProfileSaveAction,
  EditorAgentModelProfileSnapshot,
  EditorAgentModelProviderType,
  EditorAgentPublicKeySource,
  EditorAgentRegisterRendererToolsRequest,
  EditorAgentRendererToolInvokeRequest,
  EditorAgentRendererToolInvokeResponse,
  EditorAgentRunCopilotWorkflowRequest,
  EditorAgentSceneContextSummary,
  EditorAgentSendChatStreamRequest,
  EditorAgentSendChatStreamResult,
  EditorAgentSessionDetail,
  EditorAgentSessionSummary,
  EditorAgentStreamEvent,
  EditorAgentToolCallTrace,
  EditorAgentToolDefinition,
  EditorAgentToolRiskTier,
  EditorAgentUiCard,
  EditorAgentUiCardType,
  ExecutionResultCardPayload,
  ModelOptimizationReportCardPayload,
  OptimizationFindingItem,
  OptimizationSafeActionDescriptor,
  OptimizationSeverity,
  ParametricAdjustmentPreviewCardPayload,
  ParametricChangePreviewItem,
  ParametricValueType,
  PublishReadinessCheckItem,
  PublishReadinessReportCardPayload,
  SceneOptimizationReportCardPayload,
  SpatialAnomalyItem,
  SpatialAnomalyReportCardPayload,
  TwinWiringPreviewCardPayload,
  ViewportVisionReportCardPayload,
  WorkbenchAuthoringPreviewCardPayload,
  CinematicsPatrolPreviewCardPayload,
  LayoutArrayPreviewCardPayload,
} from './shared/editorAgent.js';

export type PickGisOfflineTileDirectoryResult = {
  canceled: boolean;
  localRootUrl: string | null;
  displayName: string | null;
  minZoom: number;
  maxZoom: number;
  tileExtension: 'png' | 'jpg' | 'webp';
  sampledTileCount: number;
};

export type PickGisTilesetFileResult = {
  canceled: boolean;
  sourceUrl: string | null;
  displayName: string | null;
  assetVersion: string | null;
  boundingVolumeKind: 'region' | 'box' | 'sphere' | 'unknown';
  hasTransform: boolean;
};

export type ImportGeoJsonFileResult = {
  canceled: boolean;
  sourceUrl: string | null;
  fileName: string | null;
  fileSizeBytes: number;
  featureCount: number;
};

export type ListPlatformGisLayersRequest = {
  projectId?: string;
  layerType?: string;
};

export type ListPlatformGisLayersResult = {
  baseUrl: string;
  projectId: string | null;
  layers: import('./shared/gisPlatformLayerContract.js').GisPublicLayerOptionDTO[];
  projectGeo?: import('./shared/gisPlatformLayerContract.js').GisPlatformProjectGeoDTO | null;
};

export type StatGisLocalGeoJsonFilesRequest = {
  urls: string[];
};

export type GisLocalGeoJsonFileStat = {
  exists: boolean;
  sizeBytes?: number;
};

export type StatGisLocalGeoJsonFilesResult = {
  stats: Record<string, GisLocalGeoJsonFileStat>;
};

export type ReadGisGeoJsonTextsRequest = {
  urls: string[];
};

export type ReadGisGeoJsonTextsResult = {
  texts: Record<string, string>;
};

export type StartGisBlenderModelingRequest = {
  jobId: string;
  config: import('./shared/gisBlenderModelingContract.js').GisBlenderModelingConfig;
  scaffoldOnly?: boolean;
};

export type RunGisOrthoCheckRequest = {
  renderPath: string;
  groundMetaPath: string;
};

export type ImportGisModelingGlbRequest = {
  primaryGlbPath: string;
  nightGlbPath?: string | null;
  thumbnailPath?: string | null;
  displayName: string;
  slug: string;
};

export type ImportGisModelingGlbResult = {
  importedAsset: ProjectModelAssetEntry;
  projectAssets: ProjectModelAssetEntry[];
};

export type ExportGisModelingWorkspaceRequest = {
  workspaceDir: string;
  slug: string;
};

export type ExportGisModelingWorkspaceResult = {
  canceled: boolean;
  exportedPath: string | null;
};

export type SearchGisModelingSiteResult = {
  candidates: import('./shared/gisBlenderModelingContract.js').GisBlenderSiteSearchCandidate[];
  warnings: string[];
};

export type PickLocalOvertureGeoJsonResult = {
  canceled: boolean;
  input: import('./shared/gisBlenderModelingContract.js').GisBlenderSceneVectorInput | null;
};
