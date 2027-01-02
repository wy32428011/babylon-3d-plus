/// <reference types="vite/client" />

type OpeningPackageBinding = import('../electron/shared/openingPackage').OpeningPackageBinding;
type OpeningPackageListResult = { projectRoot: string | null; packages: OpeningPackageBinding[]; warnings: string[] };
type OpeningPackageImportResult = OpeningPackageListResult & { canceled: boolean; package: OpeningPackageBinding | null };
type OpeningPackageExportRequest = Pick<OpeningPackageBinding, 'id' | 'version' | 'contentHash'>;
type OpeningPackageExportResult = { canceled: boolean; filePath: string | null };
type OpeningAssetImportResult = { canceled: boolean; assetUrl: string | null; filePath: string | null; size: number; sha256: string };

declare module '*?raw' {
  const content: string;
  export default content;
}

type SaveSceneRequest = {
  suggestedName: string;
  content: string;
};

type SaveSceneResult = {
  canceled: boolean;
  filePath: string | null;
};

type LoadSceneResult = {
  canceled: boolean;
  filePath: string | null;
  content: string | null;
  sceneOpenToken?: number;
  warning?: string;
};

type ReadTextFileRequest = {
  filePath: string;
};

type ReadTextFileResult = {
  filePath: string;
  content: string;
};

type LoadSceneFileRequest = {
  filePath: string;
};

type OpenRecentProjectRequest = {
  projectRoot: string;
};

type RemoveRecentWorkspaceItemRequest = {
  kind: 'project' | 'scene';
  path: string;
};

type RecentProjectEntry = {
  projectRoot: string;
  displayName: string;
  lastOpenedAt: string;
  exists: boolean;
  assetCount: number;
  lastScenePath?: string;
};

type RecentSceneEntry = {
  filePath: string;
  displayName: string;
  lastOpenedAt: string;
  exists: boolean;
  projectRoot?: string;
};

type RecentWorkspacesResult = {
  projects: RecentProjectEntry[];
  scenes: RecentSceneEntry[];
};

type DataPlatformConfig = {
  baseUrl: string;
  webBaseUrl: string;
  frontendPort: number | null;
  workspaceRoot: string;
  usesDefaultWorkspace: boolean;
};

type DataPlatformWorkspaceSelectionResult = {
  canceled: boolean;
  config: DataPlatformConfig;
};

type SaveDataPlatformConfigRequest = {
  baseUrl: string;
  webBaseUrl?: string;
  frontendPort?: number | null;
};

type DataPlatformProjectEntry = {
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

type OpenDataPlatformProjectRequest = {
  projectId: string;
  trace?: import('../electron/shared/projectOpenTrace').ProjectOpenTraceContext;
};

type DataPlatformBindingSummary = {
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

type DataPlatformProjectOpenResult = {
  projectRoot: string;
  sceneFilePath: string | null;
  source: 'package' | 'generated' | 'local';
  warning: string | null;
  conflictCopyPath: string | null;
  modelSyncStarted: boolean;
  envModelSyncStarted: boolean;
  skyboxSyncStarted: boolean;
  binding: DataPlatformBindingSummary;
  trace?: import('../electron/shared/projectOpenTrace').ProjectOpenTraceSnapshot;
  traceIpc?: import('../electron/types').ProjectOpenIpcTiming;
};

type DataPlatformDeepLink = {
  baseUrl: string;
  webBaseUrl?: string;
  projectId: string;
};

type DigitalTwinPublishContext = {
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

type DigitalTwinPublishContextRequest = {
  projectId: string | null;
};

type DigitalTwinPublishRequest = import('../electron/types').DigitalTwinPublishRequest;

type DigitalTwinPublishProgressPhase =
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

type DigitalTwinPublishProgress = {
  requestId: string;
  phase: DigitalTwinPublishProgressPhase;
  detail: string;
  percent: number;
  uploadedBytes: number;
  totalBytes: number;
};

type DigitalTwinPublishResult = {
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
  optimizationSummary?: string;
};

type DigitalTwinPublishCancelRequest = {
  requestId: string;
};
type DataPlatformModelSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

type DataPlatformModelSyncProgress = {
  download?: import('../electron/shared/remoteDownloadProgress').RemoteDownloadProgress;
  runId: string;
  phase: DataPlatformModelSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
  libraryChanged?: boolean;
  runtimeChangedResourceKeys?: string[];
};

type LocalSceneResourceSyncRequest = import('../electron/types').LocalSceneResourceSyncRequest;

type LocalSceneResourceSyncResult = Omit<import('../electron/types').LocalSceneResourceSyncResult, 'modelAssets' | 'environmentAssets'> & {
  modelAssets: ProjectModelAssetEntry[];
  environmentAssets: ProjectModelAssetEntry[];
};

type DataPlatformEnvironmentSyncRequest = {
  requiredResourceIds?: string[];
  expectedSourceKey?: string;
};

type DataPlatformEnvironmentSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

type DataPlatformEnvironmentSyncProgress = {
  download?: import('../electron/shared/remoteDownloadProgress').RemoteDownloadProgress;
  runId: string;
  contextKey: string;
  phase: DataPlatformEnvironmentSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
};

type DataPlatformSkyboxSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

type DataPlatformSkyboxSyncProgress = {
  runId: string;
  contextKey: string | null;
  phase: DataPlatformSkyboxSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
};

type SyncedImageAssetEntry = {
  id: string;
  iconKey: string;
  name: string;
  category?: string;
  sortOrder?: number;
  updatedAt: string;
  fileName: string;
  filePath: string;
  sourceUrl: string;
  reference: string;
  fileSizeBytes?: number;
};

type SyncedImageReadResult = {
  bytes: Uint8Array;
  contentType: string;
};

type DataPlatformImageSyncPhase =
  | 'querying'
  | 'downloading'
  | 'validating'
  | 'promoting'
  | 'completed'
  | 'failed';

type DataPlatformImageSyncProgress = {
  runId: string;
  phase: DataPlatformImageSyncPhase;
  completed: number;
  total: number;
  message: string;
  error: string | null;
};

type DataPlatformProjectListRequest = {
  projectName: string;
};

type DataPlatformProjectListResult = {
  records: DataPlatformProjectEntry[];
  total: number;
};

type ModelSourceLengthUnit = 'meter' | 'centimeter' | 'millimeter';
type SkyboxAssetFormat = 'hdr' | 'exr';
type ModelAssetLibraryKind = 'model' | 'environment';
type ModelParameterConfig = import('./editor/model/modelParameters').ModelParameterConfig;
type ModelScriptAsset = import('./editor/model/components').ModelScriptAsset;
type ModelDataDrivenConfig = import('./editor/model/telemetryBinding').ModelDataDrivenConfig;
type BuiltInSlotBindingConfig = import('./editor/model/builtInSlotBinding').BuiltInSlotBindingConfig;
type LayerChangePlatformBindingConfig = import('./editor/model/builtInSlotBinding').LayerChangePlatformBindingConfig;
type CargoContactSupport = import('./editor/model/cargoContact').CargoContactSupport;

type AssetEntry = {
  /** 中台设备类型编码，不是显示标签或模型分类。 */
  deviceType?: string;
  id: string;
  name: string;
  path: string;
  sourceUrl: string;
  assetRevision?: string;
  thumbnailPath?: string;
  thumbnailUrl?: string;
  thumbnailRevision?: string;
  kind: 'folder' | 'model' | 'texture' | 'scene' | 'unknown';
  packagePath?: string;
  metadataPath?: string;
  scriptPaths?: string[];
  scriptAssets?: ModelScriptAsset[];
  parameterScriptMetadata?: unknown[];
  animationScriptMetadata?: unknown[];
  defaultAssetCode?: string;
  displayName?: string;
  lengthUnit?: ModelSourceLengthUnit;
  unitScaleToMeters?: number;
  fileSizeBytes?: number;
  sourceModelDensity?: import('../electron/shared/modelDensityTypes').SourceModelDensity;
  parameterConfig?: ModelParameterConfig;
  dataDrivenConfig?: ModelDataDrivenConfig;
  builtInSlotBindingConfig?: BuiltInSlotBindingConfig;
  layerChangePlatformBindingConfig?: LayerChangePlatformBindingConfig;
  cargoContact?: CargoContactSupport[];
  metaExtensions?: import('../electron/shared/modelMetaExtensions').ModelMetaExtensions;
  metadataSchemaVersion?: number;
  libraryKind?: ModelAssetLibraryKind;
  source?: 'project' | 'data-platform';
  availability?: 'active' | 'stale' | 'unavailable' | 'deleted';
  dataPlatformResourceId?: string;
  dataPlatformResourceType?: 'ENV_MODEL';
  dataPlatformSourceKey?: string;
  dataPlatformRevision?: string;
  dataPlatformFileRevision?: string;
  fileSha256?: string;
};

type ProjectModelAssetEntry = AssetEntry & {
  kind: 'model';
  libraryKind: ModelAssetLibraryKind;
};

type ProjectSkyboxAssetEntry = {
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

type ImportModelFolderRequest = {
  libraryKind: 'model';
};

type ImportModelFolderSkippedEntry = {
  packagePath: string;
  reason: string;
};

type ImportModelFolderResult = {
  canceled: boolean;
  rootPath: string | null;
  projectRoot: string | null;
  importedAssets: ProjectModelAssetEntry[];
  projectAssets: ProjectModelAssetEntry[];
  skipped: ImportModelFolderSkippedEntry[];
};

type ImportBuiltinModelPackageResult = {
  canceled: boolean;
  projectRoot: string | null;
  importedAssets: ProjectModelAssetEntry[];
  projectAssets: ProjectModelAssetEntry[];
  skipped: ImportModelFolderSkippedEntry[];
};

type ImportManualRoamAvatarResult = {
  canceled: boolean;
  projectRoot: string | null;
  importedAsset: ProjectModelAssetEntry | null;
};

type ImportEnvironmentModelFileResult = {
  canceled: boolean;
  filePath: string | null;
  projectRoot: string | null;
  importedAsset: ProjectModelAssetEntry | null;
  projectAssets: ProjectModelAssetEntry[];
};

type ImportSkyboxFileResult = {
  canceled: boolean;
  filePath: string | null;
  projectRoot: string | null;
  importedAsset: ProjectSkyboxAssetEntry | null;
  skyboxes: ProjectSkyboxAssetEntry[];
  orphanedSkyboxes: ProjectSkyboxAssetEntry[];
};

type ModelPackageVariant = {
  name: string;
  path: string;
  sourceUrl: string;
};

type ListModelPackageVariantsRequest = {
  packagePath: string;
};

type ImportCadFileResult = {
  canceled: boolean;
  filePath: string | null;
  sourceUrl: string | null;
  fileSizeBytes: number;
};

type ProjectListAssetsResult = {
  dataPlatformSourceKey?: string;
  environmentSyncPending?: boolean;
  projectRoot: string | null;
  skyboxSyncContextKey: string | null;
  environmentSyncContextKey: string | null;
  assets: ProjectModelAssetEntry[];
  /** 实际存在的工程包本地资产，供打开场景时保留发布快照。 */
  localAssets?: ProjectModelAssetEntry[];
  localSkyboxes?: ProjectSkyboxAssetEntry[];
  skyboxes: ProjectSkyboxAssetEntry[];
  orphanedSkyboxes: ProjectSkyboxAssetEntry[];
};

type SelectProjectDirectoryResult = {
  canceled: boolean;
  projectRoot: string | null;
};

type MqttIpcAdapterConfig =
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

type MqttIpcSubscriptionConfig = {
  topic: string;
  qos: 0 | 1 | 2;
  adapter?: MqttIpcAdapterConfig;
};

type MqttIpcConfigureRequest = {
  enabled: boolean;
  address: string;
  subscriptions: MqttIpcSubscriptionConfig[];
};

type MqttConnectionTestRequest = {
  requestId: string;
  address: string;
  subscriptions: MqttIpcSubscriptionConfig[];
  timeoutMs?: number;
};

type MqttConnectionTestCancelRequest = {
  requestId: string;
};

type MqttConnectionTestResult = {
  requestId: string;
  status: 'success' | 'error' | 'canceled';
  message: string;
  durationMs: number;
};

type MqttIpcStatus = {
  state: 'disabled' | 'connecting' | 'connected' | 'disconnected' | 'error';
  address?: string;
  subscriptions: MqttIpcSubscriptionConfig[];
  lastError?: string;
};

type MqttIpcEvent =
  | { type: 'status'; status: MqttIpcStatus }
  | { type: 'log'; message: string; receivedAt: number }
  | {
      type: 'message';
      sourceId: string;
      subscription: MqttIpcSubscriptionConfig;
      topic: string;
      payloadText: string;
      receivedAt: number;
    };

/** Web 部署工程的输出形式。 */
type DeploymentExportFormat = 'directory' | 'zip';

/** Web 部署工程导出的执行阶段。 */
type DeploymentExportPhase =
  | 'preflight'
  | 'copy-template'
  | 'copy-assets'
  | 'write-metadata'
  | 'archive'
  | 'publish';

/** renderer 发起 Web 部署工程导出的请求。 */
type DeploymentExportRequest = {
  requestId: string;
  suggestedName: string;
  format: DeploymentExportFormat;
  sceneContent: string;
  viewerPerformanceProfile?: 'fidelity' | 'balanced' | 'performance';
  optimizeEnvironmentAssets?: boolean;
};

/** 主进程向当前 renderer 广播的 Web 部署工程导出进度。 */
type DeploymentExportProgress = {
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
type DeploymentExportResult = {
  requestId: string;
  canceled: boolean;
  format: DeploymentExportFormat;
  outputPath: string | null;
  fileCount: number;
  totalBytes: number;
  externalAssetCount: number;
  warnings: string[];
  optimizationSummary?: string;
};

/** 取消当前 Web 部署工程导出的请求。 */
type DeploymentExportCancelRequest = {
  requestId: string;
};

/** 在文件管理器中定位已完成导出结果的请求。 */
type DeploymentExportRevealRequest = {
  requestId: string;
};
interface Window {
  editorApi: {
    startLightingBake: (input: import('../electron/shared/sceneLightingBakeContract').LightingBakeInput | import('../electron/shared/sceneLightingBakeBinary').LightingBakeBinaryInput) => Promise<import('../electron/shared/sceneLightingBakeContract').SceneLightingBakeSnapshot>;
    lightingBakeResourceBudget: () => Promise<import('../electron/shared/sceneLightingBakeResources').LightingBakeResourceBudget>;
    lightingBakeStream: (command: import('../electron/shared/sceneLightingBakeStream').LightingBakeStreamCommand) => Promise<import('../electron/shared/sceneLightingBakeStream').LightingBakeStreamReply>;
    preflightLightingBake: (input: import('../electron/shared/sceneLightingBakeContract').LightingBakeInput | import('../electron/shared/sceneLightingBakeBinary').LightingBakeBinaryInput) => Promise<import('../electron/shared/sceneLightingBakePreflight').LightingBakePreflight>;
    readLightingBakeTaskLog: (taskId: string) => Promise<string>;
    getLightingBakeHistory: () => Promise<import('../electron/shared/sceneLightingBakeTasks').LightingBakeTaskHistory>;
    cleanupLightingBakeTasks: (taskIds: string[]) => Promise<{ removedTaskIds: string[]; removedBytes: number }>;
    cancelLightingBake: (jobId: string) => Promise<boolean>;
    getLightingBakeEngineStatus: () => Promise<import('../electron/shared/sceneLightingBakeContract').LightingBakeEngineStatus>;
    getLightingBakeEngineConfiguration: () => Promise<import('../electron/shared/lightingBakeEngineConfiguration').LightingBakeEngineConfiguration>;
    chooseLightingBakeEnginePath: () => Promise<string | null>;
    detectLightingBakeEnginePath: (candidate: string) => Promise<import('../electron/shared/sceneLightingBakeContract').LightingBakeEngineStatus>;
    saveLightingBakeEngineConfiguration: (candidate: string | null) => Promise<import('../electron/shared/lightingBakeEngineConfiguration').LightingBakeEngineConfiguration>;
    onLightingBakeProgress: (handler: (progress: import('../electron/shared/sceneLightingBakeContract').LightingBakeProgress) => void) => (() => void);
    loadComposition: import('../electron/shared/compositionTypes').CompositionLibraryApi['loadComposition'];
    listCompositions: import('../electron/shared/compositionTypes').CompositionLibraryApi['listCompositions'];
    saveComposition: import('../electron/shared/compositionTypes').CompositionLibraryApi['saveComposition'];
    syncCompositions: import('../electron/shared/compositionTypes').CompositionLibraryApi['syncCompositions'];
    cancelCompositionSync: import('../electron/shared/compositionTypes').CompositionLibraryApi['cancelCompositionSync'];
    restoreComposition: import('../electron/shared/compositionTypes').CompositionLibraryApi['restoreComposition'];
    importCompositionPackage: import('../electron/shared/compositionTypes').CompositionLibraryApi['importCompositionPackage'];
    exportCompositionPackage: import('../electron/shared/compositionTypes').CompositionLibraryApi['exportCompositionPackage'];
    version: string;
    onWindowCloseRequest: (handler: (requestId: string) => Promise<void>) => () => void;
    confirmWindowClose: (requestId: string, allowed: boolean) => Promise<void>;
    saveScene: (request: SaveSceneRequest) => Promise<SaveSceneResult>;
    loadScene: () => Promise<LoadSceneResult>;
    loadSceneFile: (request: LoadSceneFileRequest) => Promise<LoadSceneResult>;
    cancelSceneOpen: (request: { sceneOpenToken: number }) => Promise<void>;
    confirmSceneOpen: (request: { sceneOpenToken: number }) => Promise<boolean>;
    readTextFile: (request: ReadTextFileRequest) => Promise<ReadTextFileResult>;
    scanAssets: () => Promise<AssetEntry[]>;
    parsePaintingLineMap: (request: import('../electron/shared/paintingLineMapContract').PaintingLineMapParseRequest) => Promise<import('../electron/shared/paintingLineMapContract').PaintingLineMapParseResult>;
    exportPaintingLineMap: (request: import('../electron/shared/paintingLineMapContract').PaintingLineMapExportRequest) => Promise<import('../electron/shared/paintingLineMapContract').PaintingLineMapExportResult>;
    getRecentWorkspaces: () => Promise<RecentWorkspacesResult>;
    fetchEffectData?: (request: import('../electron/shared/effectDataContract').EffectDataRequest) => Promise<unknown>;
    cancelEffectData?: (requestId: string) => Promise<boolean>;
    getHistoryProjectContext?: () => Promise<import('../electron/shared/historyServiceContract').HistoryProjectContext | null>;
    invokeHistoryService?: (request: import('../electron/shared/historyServiceContract').HistoryServiceRequest) => Promise<import('../electron/shared/historyServiceContract').HistoryServiceResult>;
    cancelHistoryService?: (requestId: string) => Promise<boolean>;
    getDataPlatformConfig: () => Promise<DataPlatformConfig>;
    saveDataPlatformConfig: (request: SaveDataPlatformConfigRequest) => Promise<DataPlatformConfig>;
    selectDataPlatformWorkspace: () => Promise<DataPlatformWorkspaceSelectionResult>;
    resetDataPlatformWorkspace: () => Promise<DataPlatformConfig>;
    listDataPlatformProjects: (request?: DataPlatformProjectListRequest) => Promise<DataPlatformProjectListResult>;
    openDataPlatformProject: (request: OpenDataPlatformProjectRequest) => Promise<DataPlatformProjectOpenResult>;
    getProjectOpenTrace: (request: import('../electron/types').GetProjectOpenTraceRequest) => Promise<import('../electron/shared/projectOpenTrace').ProjectOpenTraceSnapshot | null>;
    closeDataPlatformProject: () => Promise<void>;
    cancelDataPlatformProjectLoading?: () => Promise<boolean>;
    getDataPlatformProject: (request: OpenDataPlatformProjectRequest) => Promise<DataPlatformProjectEntry>;
    listInspectionModels: () => Promise<import('../electron/types').InspectionModelListItem[]>;
    listInspectionModelVersions: (request: import('../electron/types').InspectionModelVersionsRequest) => Promise<import('../electron/types').InspectionModelVersionListItem[]>;
    prepareInspectionModelVersion: (request: import('../electron/types').InspectionModelVersionRequest) => Promise<import('../electron/types').InspectionModelVersionPreparationResult>;
    syncDataPlatformModels: () => Promise<boolean>;
    retryDataPlatformModelSync: () => Promise<boolean>;
    onDataPlatformModelSyncProgress: (handler: (progress: DataPlatformModelSyncProgress) => void) => () => void;
    prepareLocalSceneResources: (request: LocalSceneResourceSyncRequest) => Promise<LocalSceneResourceSyncResult>;
    cancelSceneModelSync: (request: { requestId: string }) => Promise<boolean>;
    syncDataPlatformEnvironments: (request?: DataPlatformEnvironmentSyncRequest) => Promise<boolean>;
    retryDataPlatformEnvironmentSync: () => Promise<boolean>;
    onDataPlatformEnvironmentSyncProgress: (handler: (progress: DataPlatformEnvironmentSyncProgress) => void) => () => void;
    syncDataPlatformSkyboxes: () => Promise<boolean>;
    retryDataPlatformSkyboxSync: () => Promise<boolean>;
    onDataPlatformSkyboxSyncProgress: (handler: (progress: DataPlatformSkyboxSyncProgress) => void) => () => void;
    syncDataPlatformImages: () => Promise<boolean>;
    retryDataPlatformImageSync: () => Promise<boolean>;
    listSyncedImages: () => Promise<SyncedImageAssetEntry[]>;
    readSyncedImage: (reference: string) => Promise<SyncedImageReadResult>;
    onDataPlatformImageSyncProgress: (handler: (progress: DataPlatformImageSyncProgress) => void) => () => void;
    listProjectAssets: () => Promise<ProjectListAssetsResult>;
    listOpeningPackages: () => Promise<OpeningPackageListResult>;
    importOpeningPackage: () => Promise<OpeningPackageImportResult>;
    exportOpeningPackage: (request: OpeningPackageExportRequest) => Promise<OpeningPackageExportResult>;
    importOpeningAsset: () => Promise<OpeningAssetImportResult>;
    openRecentProject: (request: OpenRecentProjectRequest) => Promise<ProjectListAssetsResult>;
    removeRecentWorkspaceItem: (request: RemoveRecentWorkspaceItemRequest) => Promise<void>;
    selectProjectDirectory: () => Promise<SelectProjectDirectoryResult>;
    importCadFile: () => Promise<ImportCadFileResult>;
    importModelFolder: (request: ImportModelFolderRequest) => Promise<ImportModelFolderResult>;
    importBuiltinModelPackage: (request: { packageName: string }) => Promise<ImportBuiltinModelPackageResult>;
    importManualRoamAvatar: () => Promise<ImportManualRoamAvatarResult>;
    importEnvironmentModelFile: () => Promise<ImportEnvironmentModelFileResult>;
    importSkyboxFile: () => Promise<ImportSkyboxFileResult>;
    prepareSkyboxEnvironment: (source: import('../electron/shared/sceneSkyboxContract').SkyboxPreparationSource) => Promise<import('../electron/shared/sceneSkyboxContract').SkyboxPreparationTicket>;
    commitSkyboxEnvironment: (request: { token: string; bytes: Uint8Array }) => Promise<import('../electron/shared/sceneSkyboxContract').SkyboxEnvironmentResource>;
    cancelSkyboxEnvironment: (token: string) => Promise<boolean>;
    listModelPackageVariants: (request: ListModelPackageVariantsRequest) => Promise<ModelPackageVariant[]>;
    getDigitalTwinPublishContext: (request?: DigitalTwinPublishContextRequest) => Promise<DigitalTwinPublishContext>;
    prepareDigitalTwinPublishSceneSnapshots: (request: import('../electron/types').DigitalTwinPublishScenePreparationRequest) => Promise<import('../electron/types').DigitalTwinPublishScenePreparationResult>;
    recoverDigitalTwinModels: (request: import('../electron/types').DigitalTwinModelRecoveryRequest) => Promise<import('../electron/types').DigitalTwinModelRecoveryResult>;
    publishDigitalTwin: (request: DigitalTwinPublishRequest) => Promise<DigitalTwinPublishResult>;
    cancelDigitalTwinPublish: (request: DigitalTwinPublishCancelRequest) => Promise<boolean>;
    onDigitalTwinPublishProgress: (handler: (progress: DigitalTwinPublishProgress) => void) => () => void;
    onDataPlatformDeepLink: (handler: (deepLink: DataPlatformDeepLink) => void) => () => void;
    exportWebProject: (request: DeploymentExportRequest) => Promise<DeploymentExportResult>;
    cancelWebProjectExport: (request: DeploymentExportCancelRequest) => Promise<boolean>;
    onWebProjectExportProgress: (handler: (progress: DeploymentExportProgress) => void) => () => void;
    revealWebProjectExport: (request: DeploymentExportRevealRequest) => Promise<void>;
    exportUe5SceneBundle?: (request: import('../electron/shared/ue5SceneBundleContract').Ue5BundleExportRequest) => Promise<import('../electron/shared/ue5SceneBundleContract').Ue5BundleExportResult>;
    cancelUe5SceneBundleExport?: (request: { requestId: string }) => Promise<boolean>;
    revealUe5SceneBundleExport?: (request: { requestId: string }) => Promise<void>;
    onUe5SceneBundleExportProgress?: (handler: (progress: { requestId: string; detail: string; percent: number }) => void) => () => void;
    getUe5EngineConfiguration?: () => Promise<import('../electron/shared/ue5SceneBundleContract').Ue5EngineConfiguration>;
    saveUe5EngineConfiguration?: (candidate: string | null) => Promise<import('../electron/shared/ue5SceneBundleContract').Ue5EngineConfiguration>;
    chooseUe5EnginePath?: () => Promise<string | null>;
    detectUe5EnginePath?: (candidate: string) => Promise<import('../electron/shared/ue5SceneBundleContract').Ue5EngineStatus>;
    mqttTestConnection?: (request: MqttConnectionTestRequest) => Promise<MqttConnectionTestResult>;
    mqttCancelConnectionTest?: (request: MqttConnectionTestCancelRequest) => Promise<boolean>;
    mqttConfigure?: (request: MqttIpcConfigureRequest) => Promise<MqttIpcStatus>;
    mqttDisconnect?: () => Promise<MqttIpcStatus>;
    mqttGetStatus?: () => Promise<MqttIpcStatus>;
    onMqttEvent?: (handler: (event: MqttIpcEvent) => void) => () => void;
    getAppUpdateState?: () => Promise<import('../electron/shared/appUpdate').AppUpdateState>;
    checkForAppUpdate?: (request?: import('../electron/shared/appUpdate').CheckForAppUpdateRequest) => Promise<import('../electron/shared/appUpdate').AppUpdateState>;
    downloadAppUpdate?: () => Promise<import('../electron/shared/appUpdate').AppUpdateState>;
    installAppUpdate?: () => Promise<boolean>;
    onAppUpdateState?: (handler: (state: import('../electron/shared/appUpdate').AppUpdateState) => void) => () => void;
    getLicenseStatus?: () => Promise<import('../electron/shared/editorLicense').EditorLicenseStatusSnapshot>;
    activateLicense?: (request: import('../electron/shared/editorLicense').EditorLicenseActivateRequest) => Promise<import('../electron/shared/editorLicense').EditorLicenseActivateResult>;
    pickLicenseFileContent?: () => Promise<import('../electron/shared/editorLicense').EditorLicensePickFileResult>;
    selectAndActivateLicenseFile?: () => Promise<import('../electron/shared/editorLicense').EditorLicenseActivateResult>;
    activateLicenseFromFileContent?: (request: import('../electron/shared/editorLicense').EditorLicenseActivateFromFileRequest) => Promise<import('../electron/shared/editorLicense').EditorLicenseActivateResult>;
    deactivateLicense?: () => Promise<import('../electron/shared/editorLicense').EditorLicenseDeactivateResult>;
    onLicenseStatusChanged?: (handler: (status: import('../electron/shared/editorLicense').EditorLicenseStatusSnapshot) => void) => () => void;
    editorAgent?: import('../electron/shared/editorAgent').EditorAgentApi;
    openNewEditorInstance?: () => Promise<import('../electron/types').OpenNewEditorInstanceResult>;
    getGpuProcessMemoryMetrics?: () => Promise<import('../electron/ipc/gpuProcessMemoryIpc').GpuProcessMemoryMetrics>;
    writeEntityClipboard?: (request: import('../electron/types').WriteEntityClipboardRequest) => Promise<import('../electron/types').WriteEntityClipboardResult>;
    hasEntityClipboard?: () => Promise<boolean>;
    readEntityClipboard?: () => Promise<import('../electron/types').ReadEntityClipboardResult>;
    pickGisOfflineTileDirectory?: () => Promise<import('../electron/types').PickGisOfflineTileDirectoryResult>;
    pickGisTilesetFile?: () => Promise<import('../electron/types').PickGisTilesetFileResult>;
    importGisGeoJsonFile?: () => Promise<import('../electron/types').ImportGeoJsonFileResult>;
    listPlatformGisLayers?: (
      request?: import('../electron/types').ListPlatformGisLayersRequest,
    ) => Promise<import('../electron/types').ListPlatformGisLayersResult>;
    statGisLocalGeoJsonFiles?: (
      request: import('../electron/types').StatGisLocalGeoJsonFilesRequest,
    ) => Promise<import('../electron/types').StatGisLocalGeoJsonFilesResult>;
    readGisGeoJsonTexts?: (
      request: import('../electron/types').ReadGisGeoJsonTextsRequest,
    ) => Promise<import('../electron/types').ReadGisGeoJsonTextsResult>;
    inspectGisBlenderToolchain?: () => Promise<import('../electron/shared/gisBlenderModelingContract').GisBlenderToolchainStatus>;
    searchGisModelingSite?: (
      query: string,
    ) => Promise<import('../electron/types').SearchGisModelingSiteResult>;
    pickLocalOvertureGeoJson?: () => Promise<import('../electron/types').PickLocalOvertureGeoJsonResult>;
    readGisModelingWorkspaceImageDataUrl?: (imagePath: string) => Promise<string | null>;
    previewGisBlenderSiteFeed?: (
      config: import('../electron/shared/gisBlenderModelingContract').GisBlenderModelingConfig,
    ) => Promise<import('../electron/shared/gisBlenderModelingContract').GisBlenderPreviewFeedResult>;
    startGisBlenderModeling?: (
      request: import('../electron/types').StartGisBlenderModelingRequest,
    ) => Promise<import('../electron/shared/gisBlenderModelingContract').GisBlenderModelingRunResult>;
    cancelGisBlenderModeling?: (jobId: string) => Promise<boolean>;
    runGisOrthoZeroShiftCheck?: (
      request: import('../electron/types').RunGisOrthoCheckRequest,
    ) => Promise<import('../electron/shared/gisBlenderModelingContract').GisBlenderOrthoCheckResult>;
    runGisBlenderDroneVideo?: (
      request: import('../electron/shared/gisBlenderModelingContract').GisBlenderDroneVideoRequest,
    ) => Promise<import('../electron/shared/gisBlenderModelingContract').GisBlenderDroneVideoResult>;
    importGisBlenderGlbToEnvironment?: (
      request: import('../electron/types').ImportGisModelingGlbRequest,
    ) => Promise<import('../electron/types').ImportGisModelingGlbResult>;
    exportGisModelingWorkspace?: (
      request: import('../electron/types').ExportGisModelingWorkspaceRequest,
    ) => Promise<import('../electron/types').ExportGisModelingWorkspaceResult>;
    openGisModelingWorkspaceFolder?: (workspaceDir: string) => Promise<boolean>;
    onGisBlenderModelingProgress?: (
      handler: (progress: import('../electron/shared/gisBlenderModelingContract').GisBlenderModelingProgress) => void,
    ) => () => void;
  };
}
