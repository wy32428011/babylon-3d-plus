import type {
  AssetEntry,
  OpeningPackageListResult,
  OpeningPackageImportResult,
  OpeningPackageExportRequest,
  OpeningPackageExportResult,
  OpeningAssetImportResult,
  DeploymentExportCancelRequest,
  DeploymentExportProgress,
  DeploymentExportRequest,
  DeploymentExportResult,
  DataPlatformConfig,
  DataPlatformEnvironmentSyncProgress,
  DataPlatformEnvironmentSyncRequest,
  LocalSceneResourceSyncRequest,
  LocalSceneResourceSyncResult,
  DataPlatformImageSyncProgress,
  DataPlatformModelSyncProgress,
  DataPlatformSkyboxSyncProgress,
  SyncedImageAssetEntry,
  SyncedImageReadResult,
  DataPlatformProjectListRequest,
  DataPlatformProjectEntry,
  DataPlatformProjectListResult,
  DataPlatformProjectOpenResult,
  DataPlatformWorkspaceSelectionResult,
  DataPlatformDeepLink,
  DeploymentExportRevealRequest,
  DigitalTwinPublishCancelRequest,
  DigitalTwinPublishContext,
  DigitalTwinPublishContextRequest,
  DigitalTwinPublishProgress,
  DigitalTwinPublishRequest,
  DigitalTwinPublishResult,
  ImportCadFileResult,
  ImportBuiltinModelPackageRequest,
  ImportBuiltinModelPackageResult,
  ImportEnvironmentModelFileResult,
  ImportManualRoamAvatarResult,
  ImportModelFolderRequest,
  ImportModelFolderResult,
  ImportSkyboxFileResult,
  ListModelPackageVariantsRequest,
  LoadSceneFileRequest,
  LoadSceneResult,
  ModelPackageVariant,
  MqttConnectionTestCancelRequest,
  MqttConnectionTestRequest,
  MqttConnectionTestResult,
  MqttIpcConfigureRequest,
  MqttIpcEvent,
  MqttIpcStatus,
  OpenDataPlatformProjectRequest,
  OpenNewEditorInstanceResult,
  GetProjectOpenTraceRequest,
  ProjectOpenTraceSnapshot,
  OpenRecentProjectRequest,
  ProjectListAssetsResult,
  ReadEntityClipboardResult,
  ReadTextFileRequest,
  ReadTextFileResult,
  RecentWorkspacesResult,
  RemoveRecentWorkspaceItemRequest,
  SaveDataPlatformConfigRequest,
  SaveSceneRequest,
  SaveSceneResult,
  SelectProjectDirectoryResult,
  WriteEntityClipboardRequest,
  WriteEntityClipboardResult,
  PickGisOfflineTileDirectoryResult,
  PickGisTilesetFileResult,
  ImportGeoJsonFileResult,
  ListPlatformGisLayersRequest,
  ListPlatformGisLayersResult,
  ReadGisGeoJsonTextsRequest,
  ReadGisGeoJsonTextsResult,
  StatGisLocalGeoJsonFilesRequest,
  StatGisLocalGeoJsonFilesResult,
  StartGisBlenderModelingRequest,
  RunGisOrthoCheckRequest,
  ImportGisModelingGlbRequest,
  ImportGisModelingGlbResult,
  ExportGisModelingWorkspaceRequest,
  ExportGisModelingWorkspaceResult,
  SearchGisModelingSiteResult,
  PickLocalOvertureGeoJsonResult,
} from './types.js';
import type {
  GisBlenderDroneVideoRequest,
  GisBlenderDroneVideoResult,
  GisBlenderModelingConfig,
  GisBlenderModelingProgress,
  GisBlenderModelingRunResult,
  GisBlenderOrthoCheckResult,
  GisBlenderPreviewFeedResult,
  GisBlenderToolchainStatus,
} from './shared/gisBlenderModelingContract.js';
import type {
  DataPlatformChartLibrarySnapshot,
  DataPlatformChartSyncProgress,
} from './ipc/dataPlatformChartSync.js';
import type {
  EditorLicenseActivateFromFileRequest,
  EditorLicenseActivateRequest,
  EditorLicenseActivateResult,
  EditorLicenseDeactivateResult,
  EditorLicensePickFileResult,
  EditorLicenseStatusSnapshot,
} from './shared/editorLicense.js';
import type {
  EditorAgentApi,
  EditorAgentAppendExecutionResultRequest,
  EditorAgentCancelChatStreamRequest,
  EditorAgentCancelConfirmationRequest,
  EditorAgentConsumeConfirmationRequest,
  EditorAgentCreateSessionRequest,
  EditorAgentDeleteSessionRequest,
  EditorAgentGetSessionRequest,
  EditorAgentIssueConfirmationRequest,
  EditorAgentKnowledgeListDocsRequest,
  EditorAgentKnowledgeSearchRequest,
  EditorAgentLicenseActivateFromFileRequest,
  EditorAgentLicenseActivateRequest,
  EditorAgentLicenseStatusSnapshot,
  EditorAgentModelConfigSaveRequest,
  EditorAgentModelConfigTestRequest,
  EditorAgentPrivateKnowledgeDocDeleteRequest,
  EditorAgentPrivateKnowledgeDocSaveRequest,
  EditorAgentRegisterRendererToolsRequest,
  EditorAgentRendererToolInvokeRequest,
  EditorAgentRendererToolInvokeResponse,
  EditorAgentRunCopilotWorkflowRequest,
  EditorAgentSendChatStreamRequest,
  EditorAgentStreamEvent,
} from './shared/editorAgent.js';

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

/** sandbox preload 不能加载相对模块，因此实时优先 gate 必须在入口内联。 */
function createRealtimeFirstProgressGate<T>(handler: (payload: T) => void) {
  let active = true;
  let receivedRealtime = false;
  return {
    handleRealtime(payload: T): void {
      if (!active) return;
      receivedRealtime = true;
      handler(payload);
    },
    handleSnapshot(payload: T | null): void {
      if (!active || receivedRealtime || payload === null) return;
      handler(payload);
    },
    dispose(): void {
      active = false;
    },
  };
}

const dataPlatformDeepLinkHandlers = new Set<(deepLink: DataPlatformDeepLink) => void>();
let pendingDataPlatformDeepLink: DataPlatformDeepLink | null = null;
ipcRenderer.on('data-platform:deepLinkOpen', (_event: IpcRendererEvent, payload: DataPlatformDeepLink) => {
  if (dataPlatformDeepLinkHandlers.size === 0) {
    pendingDataPlatformDeepLink = payload;
    return;
  }
  for (const handler of dataPlatformDeepLinkHandlers) handler(payload);
});

/** sandbox preload 无法加载相对模块；入口地址由主进程参数传入，不信任网页自报来源。 */
function isTrustedPreloadPage(): boolean {
  try {
    const argument = process.argv.find(value => value.startsWith('--editor-entry-url='));
    if (!process.isMainFrame || !argument) return false;
    const expected = new URL(decodeURIComponent(argument.slice('--editor-entry-url='.length)));
    const actual = new URL(location.href);
    return !actual.username && !actual.password && actual.protocol === expected.protocol && actual.host === expected.host
      && (actual.pathname === expected.pathname || (expected.pathname === '/' && actual.pathname === '/index.html'));
  } catch { return false; }
}

if (isTrustedPreloadPage()) contextBridge.exposeInMainWorld('editorApi', {
  startLightingBake: (input: import('./shared/sceneLightingBakeContract.js').LightingBakeInput | import('./shared/sceneLightingBakeBinary.js').LightingBakeBinaryInput): Promise<import('./shared/sceneLightingBakeContract.js').SceneLightingBakeSnapshot> => ipcRenderer.invoke('lighting-bake:start', input),
  preflightLightingBake: (input: import('./shared/sceneLightingBakeContract.js').LightingBakeInput | import('./shared/sceneLightingBakeBinary.js').LightingBakeBinaryInput): Promise<import('./shared/sceneLightingBakePreflight.js').LightingBakePreflight> => ipcRenderer.invoke('lighting-bake:preflight', input),
  lightingBakeResourceBudget: (): Promise<import('./shared/sceneLightingBakeResources.js').LightingBakeResourceBudget> => ipcRenderer.invoke('lighting-bake:resourceBudget'),
  lightingBakeStream: (command: import('./shared/sceneLightingBakeStream.js').LightingBakeStreamCommand): Promise<import('./shared/sceneLightingBakeStream.js').LightingBakeStreamReply> => ipcRenderer.invoke('lighting-bake:stream', command),
  readLightingBakeTaskLog: (taskId: string): Promise<string> => ipcRenderer.invoke('lighting-bake:log', taskId),
  getLightingBakeHistory: (): Promise<import('./shared/sceneLightingBakeTasks.js').LightingBakeTaskHistory> => ipcRenderer.invoke('lighting-bake:history'),
  cleanupLightingBakeTasks: (taskIds: string[]): Promise<{ removedTaskIds: string[]; removedBytes: number }> => ipcRenderer.invoke('lighting-bake:cleanup', taskIds),
  cancelLightingBake: (jobId: string): Promise<boolean> => ipcRenderer.invoke('lighting-bake:cancel', jobId),
  getLightingBakeEngineStatus: (): Promise<import('./shared/sceneLightingBakeContract.js').LightingBakeEngineStatus> => ipcRenderer.invoke('lighting-bake:engineStatus'),
  getLightingBakeEngineConfiguration: (): Promise<import('./shared/lightingBakeEngineConfiguration.js').LightingBakeEngineConfiguration> => ipcRenderer.invoke('lighting-bake:engineConfiguration'),
  chooseLightingBakeEnginePath: (): Promise<string | null> => ipcRenderer.invoke('lighting-bake:chooseEnginePath'),
  detectLightingBakeEnginePath: (candidate: string): Promise<import('./shared/sceneLightingBakeContract.js').LightingBakeEngineStatus> => ipcRenderer.invoke('lighting-bake:detectEnginePath', candidate),
  saveLightingBakeEngineConfiguration: (candidate: string | null): Promise<import('./shared/lightingBakeEngineConfiguration.js').LightingBakeEngineConfiguration> => ipcRenderer.invoke('lighting-bake:saveEngineConfiguration', candidate),
  onLightingBakeProgress: (handler: (progress: import('./shared/sceneLightingBakeContract.js').LightingBakeProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: import('./shared/sceneLightingBakeContract.js').LightingBakeProgress) => handler(payload);
    ipcRenderer.on('lighting-bake:progress', listener);
    return () => ipcRenderer.removeListener('lighting-bake:progress', listener);
  },
  importCompositionPackage: () => ipcRenderer.invoke('composition:import'),
  exportCompositionPackage: (id: string) => ipcRenderer.invoke('composition:export', id),
  loadComposition: (id: string, revision?: string) => ipcRenderer.invoke('composition:load', id, revision),
  listCompositions: () => ipcRenderer.invoke('composition:list'),
  saveComposition: (request: import('./shared/compositionTypes.js').CompositionSaveRequest) => ipcRenderer.invoke('composition:save', request),
  cancelCompositionSync: () => ipcRenderer.invoke('composition:cancel'),
  syncCompositions: () => ipcRenderer.invoke('composition:sync'),
  restoreComposition: (id: string, revision: string) => ipcRenderer.invoke('composition:restore', id, revision),
  version: '0.1.0',
  onWindowCloseRequest: (handler: (requestId: string) => Promise<void>): (() => void) => {
    const listener = (_event: IpcRendererEvent, requestId: string) => {
      void handler(requestId).catch(error => {
        console.error('关闭窗口前检查失败。', error);
        void ipcRenderer.invoke('editor:confirmClose', requestId, false).catch(() => undefined);
      });
    };
    ipcRenderer.on('editor:requestClose', listener);
    void ipcRenderer.invoke('editor:closeReady', true).catch(() => undefined);
    return () => {
      ipcRenderer.removeListener('editor:requestClose', listener);
      void ipcRenderer.invoke('editor:closeReady', false).catch(() => undefined);
    };
  },
  confirmWindowClose: (requestId: string, allowed: boolean): Promise<void> => ipcRenderer.invoke('editor:confirmClose', requestId, allowed),
  saveScene: (request: SaveSceneRequest): Promise<SaveSceneResult> => ipcRenderer.invoke('scene:save', request),
  loadScene: (): Promise<LoadSceneResult> => ipcRenderer.invoke('scene:load'),
  loadSceneFile: (request: LoadSceneFileRequest): Promise<LoadSceneResult> => ipcRenderer.invoke('scene:loadFile', request),
  cancelSceneOpen: (request: { sceneOpenToken: number }): Promise<void> => ipcRenderer.invoke('scene:cancelOpen', request),
  confirmSceneOpen: (request: { sceneOpenToken: number }): Promise<boolean> => ipcRenderer.invoke('scene:confirmOpen', request),
  readTextFile: (request: ReadTextFileRequest): Promise<ReadTextFileResult> => ipcRenderer.invoke('file:readText', request),
  scanAssets: (): Promise<AssetEntry[]> => ipcRenderer.invoke('assets:scan'),
  parsePaintingLineMap: (request: import('./shared/paintingLineMapContract.js').PaintingLineMapParseRequest): Promise<import('./shared/paintingLineMapContract.js').PaintingLineMapParseResult> =>
    ipcRenderer.invoke('painting-line:parseMap', request),
  exportPaintingLineMap: (request: import('./shared/paintingLineMapContract.js').PaintingLineMapExportRequest): Promise<import('./shared/paintingLineMapContract.js').PaintingLineMapExportResult> =>
    ipcRenderer.invoke('painting-line:exportMeta', request),
  getRecentWorkspaces: (): Promise<RecentWorkspacesResult> => ipcRenderer.invoke('project:getRecentWorkspaces'),
  fetchEffectData: (request: import('./shared/effectDataContract.js').EffectDataRequest): Promise<unknown> => ipcRenderer.invoke('effect-data:fetch', request),
  cancelEffectData: (requestId: string): Promise<boolean> => ipcRenderer.invoke('effect-data:cancel', requestId),
  getHistoryProjectContext: (): Promise<import('./shared/historyServiceContract.js').HistoryProjectContext | null> => ipcRenderer.invoke('history:context'),
  invokeHistoryService: (request: import('./shared/historyServiceContract.js').HistoryServiceRequest): Promise<import('./shared/historyServiceContract.js').HistoryServiceResult> => ipcRenderer.invoke('history:invoke', request),
  cancelHistoryService: (requestId: string): Promise<boolean> => ipcRenderer.invoke('history:cancel', requestId),
  getDataPlatformConfig: (): Promise<DataPlatformConfig> => ipcRenderer.invoke('data-platform:getConfig'),
  saveDataPlatformConfig: (request: SaveDataPlatformConfigRequest): Promise<DataPlatformConfig> =>
    ipcRenderer.invoke('data-platform:saveConfig', request),
  selectDataPlatformWorkspace: (): Promise<DataPlatformWorkspaceSelectionResult> =>
    ipcRenderer.invoke('data-platform:selectWorkspace'),
  resetDataPlatformWorkspace: (): Promise<DataPlatformConfig> =>
    ipcRenderer.invoke('data-platform:resetWorkspace'),
  listDataPlatformProjects: (request?: DataPlatformProjectListRequest): Promise<DataPlatformProjectListResult> =>
    ipcRenderer.invoke('data-platform:listProjects', request),
  openDataPlatformProject: (request: OpenDataPlatformProjectRequest): Promise<DataPlatformProjectOpenResult> =>
    ipcRenderer.invoke('data-platform:openProject', request),
  getProjectOpenTrace: (request: GetProjectOpenTraceRequest): Promise<ProjectOpenTraceSnapshot | null> =>
    ipcRenderer.invoke('data-platform:getProjectOpenTrace', request),
  getDataPlatformProject: (request: OpenDataPlatformProjectRequest): Promise<DataPlatformProjectEntry> =>
    ipcRenderer.invoke('data-platform:getProject', request),
  listInspectionModels: (): Promise<import('./types.js').InspectionModelListItem[]> =>
    ipcRenderer.invoke('inspection:list-models'),
  listInspectionModelVersions: (request: import('./types.js').InspectionModelVersionsRequest): Promise<import('./types.js').InspectionModelVersionListItem[]> =>
    ipcRenderer.invoke('inspection:list-model-versions', request),
  prepareInspectionModelVersion: (request: import('./types.js').InspectionModelVersionRequest): Promise<import('./types.js').InspectionModelVersionPreparationResult> =>
    ipcRenderer.invoke('inspection:prepare-model-version', request),
  syncDataPlatformModels: (): Promise<boolean> => ipcRenderer.invoke('data-platform:syncModels'),
  retryDataPlatformModelSync: (): Promise<boolean> => ipcRenderer.invoke('data-platform:retryModelSync'),
  onDataPlatformModelSyncProgress: (handler: (progress: DataPlatformModelSyncProgress) => void): (() => void) => {
    const progressGate = createRealtimeFirstProgressGate(handler);
    const listener = (_event: IpcRendererEvent, payload: DataPlatformModelSyncProgress) => progressGate.handleRealtime(payload);
    ipcRenderer.on('data-platform:modelSyncProgress', listener);
    void ipcRenderer.invoke('data-platform:getModelSyncProgress').then((payload: DataPlatformModelSyncProgress | null) => {
      progressGate.handleSnapshot(payload);
    }).catch(() => undefined);
    return () => {
      progressGate.dispose();
      ipcRenderer.removeListener('data-platform:modelSyncProgress', listener);
    };
  },
  prepareLocalSceneResources: (request: LocalSceneResourceSyncRequest): Promise<LocalSceneResourceSyncResult> => ipcRenderer.invoke('data-platform:prepareLocalSceneResources', request),
  cancelSceneModelSync: (request: { requestId: string }): Promise<boolean> => ipcRenderer.invoke('data-platform:cancelSceneModelSync', request),
  syncDataPlatformEnvironments: (request?: DataPlatformEnvironmentSyncRequest): Promise<boolean> => ipcRenderer.invoke('data-platform:syncEnvironments', request),
  retryDataPlatformEnvironmentSync: (): Promise<boolean> => ipcRenderer.invoke('data-platform:retryEnvironmentSync'),
  closeDataPlatformProject: (): Promise<void> => ipcRenderer.invoke('data-platform:closeProject'),
  cancelDataPlatformProjectLoading: (): Promise<boolean> => ipcRenderer.invoke('data-platform:cancelProjectLoading'),
  onDataPlatformEnvironmentSyncProgress: (handler: (progress: DataPlatformEnvironmentSyncProgress) => void): (() => void) => {
    let active = true;
    const progressGate = createRealtimeFirstProgressGate(handler);
    const listener = (_event: IpcRendererEvent, payload: DataPlatformEnvironmentSyncProgress) => progressGate.handleRealtime(payload);
    ipcRenderer.on('data-platform:environmentSyncProgress', listener);
    void ipcRenderer.invoke('data-platform:getEnvironmentSyncProgress').then((payload: DataPlatformEnvironmentSyncProgress | null) => {
      if (active) progressGate.handleSnapshot(payload);
    }).catch(() => undefined);
    return () => {
      active = false;
      progressGate.dispose();
      ipcRenderer.removeListener('data-platform:environmentSyncProgress', listener);
    };
  },
  syncDataPlatformSkyboxes: (): Promise<boolean> => ipcRenderer.invoke('data-platform:syncSkyboxes'),
  retryDataPlatformSkyboxSync: (): Promise<boolean> => ipcRenderer.invoke('data-platform:retrySkyboxSync'),
  onDataPlatformSkyboxSyncProgress: (onProgress: (progress: DataPlatformSkyboxSyncProgress) => void): (() => void) => {
    let active = true;
    const progressGate = createRealtimeFirstProgressGate(onProgress);
    const handler = (payload: DataPlatformSkyboxSyncProgress) => progressGate.handleSnapshot(payload);
    const listener = (_event: IpcRendererEvent, payload: DataPlatformSkyboxSyncProgress) => progressGate.handleRealtime(payload);
    ipcRenderer.on('data-platform:skyboxSyncProgress', listener);
    void ipcRenderer.invoke('data-platform:getSkyboxSyncProgress').then((payload: DataPlatformSkyboxSyncProgress | null) => {
      if (active && payload) handler(payload);
    }).catch(() => undefined);
    return () => {
      active = false;
      progressGate.dispose();
      ipcRenderer.removeListener('data-platform:skyboxSyncProgress', listener);
    };
  },
  syncDataPlatformImages: (): Promise<boolean> => ipcRenderer.invoke('data-platform:syncImages'),
  retryDataPlatformImageSync: (): Promise<boolean> => ipcRenderer.invoke('data-platform:retryImageSync'),
  listSyncedImages: (): Promise<SyncedImageAssetEntry[]> => ipcRenderer.invoke('data-platform:listSyncedImages'),
  readSyncedImage: (reference: string): Promise<SyncedImageReadResult> => ipcRenderer.invoke('data-platform:readSyncedImage', reference),
  onDataPlatformImageSyncProgress: (handler: (progress: DataPlatformImageSyncProgress) => void): (() => void) => {
    let active = true;
    const listener = (_event: IpcRendererEvent, payload: DataPlatformImageSyncProgress) => handler(payload);
    ipcRenderer.on('data-platform:imageSyncProgress', listener);
    void ipcRenderer.invoke('data-platform:getImageSyncProgress').then((payload: DataPlatformImageSyncProgress | null) => {
      if (active && payload) handler(payload);
    }).catch(() => undefined);
    return () => {
      active = false;
      ipcRenderer.removeListener('data-platform:imageSyncProgress', listener);
    };
  },
  syncDataPlatformCharts: (): Promise<boolean> => ipcRenderer.invoke('data-platform:syncCharts'),
  retryDataPlatformChartSync: (): Promise<boolean> => ipcRenderer.invoke('data-platform:retryChartSync'),
  listDataPlatformCharts: (): Promise<DataPlatformChartLibrarySnapshot> => ipcRenderer.invoke('data-platform:getChartLibrary'),
  onDataPlatformChartSyncProgress: (handler: (progress: DataPlatformChartSyncProgress) => void): (() => void) => {
    const progressGate = createRealtimeFirstProgressGate(handler);
    const listener = (_event: IpcRendererEvent, payload: DataPlatformChartSyncProgress) => progressGate.handleRealtime(payload);
    ipcRenderer.on('data-platform:chartSyncProgress', listener);
    void ipcRenderer.invoke('data-platform:getChartSyncProgress').then((payload: DataPlatformChartSyncProgress | null) => {
      progressGate.handleSnapshot(payload);
    }).catch(() => undefined);
    return () => {
      progressGate.dispose();
      ipcRenderer.removeListener('data-platform:chartSyncProgress', listener);
    };
  },
  listProjectAssets: (): Promise<ProjectListAssetsResult> => ipcRenderer.invoke('project:listAssets'),
  listOpeningPackages: (): Promise<OpeningPackageListResult> => ipcRenderer.invoke('opening:listPackages'),
  importOpeningPackage: (): Promise<OpeningPackageImportResult> => ipcRenderer.invoke('opening:importPackage'),
  exportOpeningPackage: (request: OpeningPackageExportRequest): Promise<OpeningPackageExportResult> => ipcRenderer.invoke('opening:exportPackage', request),
  importOpeningAsset: (): Promise<OpeningAssetImportResult> => ipcRenderer.invoke('opening:importAsset'),
  openRecentProject: (request: OpenRecentProjectRequest): Promise<ProjectListAssetsResult> => ipcRenderer.invoke('project:openRecent', request),
  removeRecentWorkspaceItem: (request: RemoveRecentWorkspaceItemRequest): Promise<void> => ipcRenderer.invoke('project:removeRecentWorkspaceItem', request),
  selectProjectDirectory: (): Promise<SelectProjectDirectoryResult> => ipcRenderer.invoke('project:selectDirectory'),
  importCadFile: (): Promise<ImportCadFileResult> => ipcRenderer.invoke('assets:importCadFile'),
  /** 透传普通模型文件夹导入请求。 */
  importModelFolder: (request: ImportModelFolderRequest): Promise<ImportModelFolderResult> => ipcRenderer.invoke('assets:importModelFolder', request),
  /** 透传编辑器内置模型包导入请求（如虚拟输送线）。 */
  importBuiltinModelPackage: (request: ImportBuiltinModelPackageRequest): Promise<ImportBuiltinModelPackageResult> =>
    ipcRenderer.invoke('assets:importBuiltinModelPackage', request),
  /** 透传人物单 GLB 文件导入请求。 */
  importManualRoamAvatar: (): Promise<ImportManualRoamAvatarResult> => ipcRenderer.invoke('assets:importManualRoamAvatar'),
  /** 透传环境模型单 GLB 文件导入请求。 */
  importEnvironmentModelFile: (): Promise<ImportEnvironmentModelFileResult> => ipcRenderer.invoke('assets:importEnvironmentModelFile'),
  /** 透传项目级 HDR/EXR 天空盒导入请求。 */
  importSkyboxFile: (): Promise<ImportSkyboxFileResult> => ipcRenderer.invoke('assets:importSkyboxFile'),
  prepareSkyboxEnvironment: (source: import('./shared/sceneSkyboxContract.js').SkyboxPreparationSource): Promise<import('./shared/sceneSkyboxContract.js').SkyboxPreparationTicket> => ipcRenderer.invoke('assets:prepareSkyboxEnvironment', source),
  commitSkyboxEnvironment: (request: { token: string; bytes: Uint8Array }): Promise<import('./shared/sceneSkyboxContract.js').SkyboxEnvironmentResource> => ipcRenderer.invoke('assets:commitSkyboxEnvironment', request),
  cancelSkyboxEnvironment: (token: string): Promise<boolean> => ipcRenderer.invoke('assets:cancelSkyboxEnvironment', token),
  listModelPackageVariants: (request: ListModelPackageVariantsRequest): Promise<ModelPackageVariant[]> =>
    ipcRenderer.invoke('assets:listModelPackageVariants', request),
  getDigitalTwinPublishContext: (request?: DigitalTwinPublishContextRequest): Promise<DigitalTwinPublishContext> =>
    ipcRenderer.invoke('digital-twin-publish:getContext', request),
  prepareDigitalTwinPublishSceneSnapshots: (request: import('./types.js').DigitalTwinPublishScenePreparationRequest): Promise<import('./types.js').DigitalTwinPublishScenePreparationResult> =>
    ipcRenderer.invoke('digital-twin-publish:prepareScenes', request),
  recoverDigitalTwinModels: (request: import('./types.js').DigitalTwinModelRecoveryRequest): Promise<import('./types.js').DigitalTwinModelRecoveryResult> =>
    ipcRenderer.invoke('digital-twin-publish:recoverModels', request),
  publishDigitalTwin: (request: DigitalTwinPublishRequest): Promise<DigitalTwinPublishResult> =>
    ipcRenderer.invoke('digital-twin-publish:start', request),
  cancelDigitalTwinPublish: (request: DigitalTwinPublishCancelRequest): Promise<boolean> =>
    ipcRenderer.invoke('digital-twin-publish:cancel', request),
  onDigitalTwinPublishProgress: (handler: (progress: DigitalTwinPublishProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: DigitalTwinPublishProgress) => handler(payload);
    ipcRenderer.on('digital-twin-publish:progress', listener);
    return () => ipcRenderer.removeListener('digital-twin-publish:progress', listener);
  },
  onDataPlatformDeepLink: (handler: (deepLink: DataPlatformDeepLink) => void): (() => void) => {
    dataPlatformDeepLinkHandlers.add(handler);
    if (pendingDataPlatformDeepLink) {
      const pending = pendingDataPlatformDeepLink;
      pendingDataPlatformDeepLink = null;
      queueMicrotask(() => {
        if (dataPlatformDeepLinkHandlers.has(handler)) handler(pending);
      });
    }
    return () => dataPlatformDeepLinkHandlers.delete(handler);
  },
  /** 发起当前场景的 Web 部署工程导出。 */
  exportWebProject: (request: DeploymentExportRequest): Promise<DeploymentExportResult> =>
    ipcRenderer.invoke('deployment-export:start', request),
  /** 取消当前窗口中 requestId 对应的导出任务。 */
  cancelWebProjectExport: (request: DeploymentExportCancelRequest): Promise<boolean> =>
    ipcRenderer.invoke('deployment-export:cancel', request),
  /** 订阅当前窗口的 Web 部署工程导出进度。 */
  onWebProjectExportProgress: (handler: (progress: DeploymentExportProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: DeploymentExportProgress) => handler(payload);
    ipcRenderer.on('deployment-export:progress', listener);
    return () => ipcRenderer.removeListener('deployment-export:progress', listener);
  },
  /** 在文件管理器中定位已经成功发布的导出结果。 */
  revealWebProjectExport: (request: DeploymentExportRevealRequest): Promise<void> =>
    ipcRenderer.invoke('deployment-export:reveal', request),
  /** 导出零引擎依赖的 UE5 Scene Bundle（目录或 ZIP）。 */
  exportUe5SceneBundle: (request: import('./ipc/ue5ExportIpc.js').Ue5BundleExportRequest): Promise<import('./ipc/ue5ExportIpc.js').Ue5BundleExportResult> =>
    ipcRenderer.invoke('ue5-export:start', request),
  cancelUe5SceneBundleExport: (request: { requestId: string }): Promise<boolean> =>
    ipcRenderer.invoke('ue5-export:cancel', request),
  revealUe5SceneBundleExport: (request: { requestId: string }): Promise<void> =>
    ipcRenderer.invoke('ue5-export:reveal', request),
  onUe5SceneBundleExportProgress: (handler: (progress: { requestId: string; detail: string; percent: number }) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: { requestId: string; detail: string; percent: number }) => handler(payload);
    ipcRenderer.on('ue5-export:progress', listener);
    return () => ipcRenderer.removeListener('ue5-export:progress', listener);
  },
  getUe5EngineConfiguration: (): Promise<import('./shared/ue5SceneBundleContract.js').Ue5EngineConfiguration> =>
    ipcRenderer.invoke('ue5-engine:configuration'),
  saveUe5EngineConfiguration: (candidate: string | null): Promise<import('./shared/ue5SceneBundleContract.js').Ue5EngineConfiguration> =>
    ipcRenderer.invoke('ue5-engine:saveConfiguration', candidate),
  chooseUe5EnginePath: (): Promise<string | null> =>
    ipcRenderer.invoke('ue5-engine:choosePath'),
  detectUe5EnginePath: (candidate: string): Promise<import('./shared/ue5SceneBundleContract.js').Ue5EngineStatus> =>
    ipcRenderer.invoke('ue5-engine:detectPath', candidate),
  mqttTestConnection: (request: MqttConnectionTestRequest): Promise<MqttConnectionTestResult> =>
    ipcRenderer.invoke('mqtt:testConnection', request),
  mqttCancelConnectionTest: (request: MqttConnectionTestCancelRequest): Promise<boolean> =>
    ipcRenderer.invoke('mqtt:cancelConnectionTest', request),
  mqttConfigure: (request: MqttIpcConfigureRequest): Promise<MqttIpcStatus> => ipcRenderer.invoke('mqtt:configure', request),
  mqttDisconnect: (): Promise<MqttIpcStatus> => ipcRenderer.invoke('mqtt:disconnect'),
  mqttGetStatus: (): Promise<MqttIpcStatus> => ipcRenderer.invoke('mqtt:getStatus'),
  onMqttEvent: (handler: (event: MqttIpcEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: MqttIpcEvent) => handler(payload);
    ipcRenderer.on('mqtt:event', listener);
    return () => ipcRenderer.removeListener('mqtt:event', listener);
  },
  getAppUpdateState: (): Promise<import('./shared/appUpdate.js').AppUpdateState> =>
    ipcRenderer.invoke('app-update:getState'),
  checkForAppUpdate: (request?: import('./shared/appUpdate.js').CheckForAppUpdateRequest): Promise<import('./shared/appUpdate.js').AppUpdateState> =>
    ipcRenderer.invoke('app-update:check', request),
  downloadAppUpdate: (): Promise<import('./shared/appUpdate.js').AppUpdateState> =>
    ipcRenderer.invoke('app-update:download'),
  installAppUpdate: (): Promise<boolean> =>
    ipcRenderer.invoke('app-update:install'),
  onAppUpdateState: (handler: (state: import('./shared/appUpdate.js').AppUpdateState) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: import('./shared/appUpdate.js').AppUpdateState) => handler(payload);
    ipcRenderer.on('app-update:state', listener);
    return () => ipcRenderer.removeListener('app-update:state', listener);
  },
  getLicenseStatus: (): Promise<EditorLicenseStatusSnapshot> =>
    ipcRenderer.invoke('license:getStatus'),
  activateLicense: (request: EditorLicenseActivateRequest): Promise<EditorLicenseActivateResult> =>
    ipcRenderer.invoke('license:activate', request),
  pickLicenseFileContent: (): Promise<EditorLicensePickFileResult> =>
    ipcRenderer.invoke('license:pickFileContent'),
  selectAndActivateLicenseFile: (): Promise<EditorLicenseActivateResult> =>
    ipcRenderer.invoke('license:selectAndActivateFile'),
  activateLicenseFromFileContent: (
    request: EditorLicenseActivateFromFileRequest,
  ): Promise<EditorLicenseActivateResult> =>
    ipcRenderer.invoke('license:activateFromFileContent', request),
  deactivateLicense: (): Promise<EditorLicenseDeactivateResult> =>
    ipcRenderer.invoke('license:deactivate'),
  onLicenseStatusChanged: (handler: (status: EditorLicenseStatusSnapshot) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: EditorLicenseStatusSnapshot) => handler(payload);
    ipcRenderer.on('license:statusChanged', listener);
    return () => ipcRenderer.removeListener('license:statusChanged', listener);
  },
  editorAgent: {
    getLicenseStatus: () => ipcRenderer.invoke('editor-agent:license:getStatus'),
    activateLicense: (request: EditorAgentLicenseActivateRequest) =>
      ipcRenderer.invoke('editor-agent:license:activate', request),
    pickLicenseFileContent: () => ipcRenderer.invoke('editor-agent:license:pickFileContent'),
    selectAndActivateLicenseFile: () =>
      ipcRenderer.invoke('editor-agent:license:selectAndActivateFile'),
    activateLicenseFromFileContent: (request: EditorAgentLicenseActivateFromFileRequest) =>
      ipcRenderer.invoke('editor-agent:license:activateFromFileContent', request),
    deactivateLicense: () => ipcRenderer.invoke('editor-agent:license:deactivate'),
    onLicenseStatusChanged: (
      handler: (status: EditorAgentLicenseStatusSnapshot) => void,
    ): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: EditorAgentLicenseStatusSnapshot) =>
        handler(payload);
      ipcRenderer.on('editor-agent:license:statusChanged', listener);
      return () => ipcRenderer.removeListener('editor-agent:license:statusChanged', listener);
    },
    getModelConfig: () => ipcRenderer.invoke('editor-agent:model:getConfig'),
    saveModelConfig: (request: EditorAgentModelConfigSaveRequest) =>
      ipcRenderer.invoke('editor-agent:model:saveConfig', request),
    testModelConfig: (request?: EditorAgentModelConfigTestRequest) =>
      ipcRenderer.invoke('editor-agent:model:testConfig', request),
    searchKnowledge: (request: EditorAgentKnowledgeSearchRequest) =>
      ipcRenderer.invoke('editor-agent:knowledge:search', request),
    listKnowledgeDocs: (request?: EditorAgentKnowledgeListDocsRequest) =>
      ipcRenderer.invoke('editor-agent:knowledge:listDocs', request),
    saveKnowledgeDoc: (request: EditorAgentPrivateKnowledgeDocSaveRequest) =>
      ipcRenderer.invoke('editor-agent:knowledge:saveDoc', request),
    deleteKnowledgeDoc: (request: EditorAgentPrivateKnowledgeDocDeleteRequest) =>
      ipcRenderer.invoke('editor-agent:knowledge:deleteDoc', request),
    listSessions: () => ipcRenderer.invoke('editor-agent:session:list'),
    getSession: (request: EditorAgentGetSessionRequest) =>
      ipcRenderer.invoke('editor-agent:session:get', request),
    createSession: (request?: EditorAgentCreateSessionRequest) =>
      ipcRenderer.invoke('editor-agent:session:create', request),
    deleteSession: (request: EditorAgentDeleteSessionRequest) =>
      ipcRenderer.invoke('editor-agent:session:delete', request),
    appendExecutionResult: (request: EditorAgentAppendExecutionResultRequest) =>
      ipcRenderer.invoke('editor-agent:session:appendExecutionResult', request),
    sendChatStream: (request: EditorAgentSendChatStreamRequest) =>
      ipcRenderer.invoke('editor-agent:chat:sendStream', request),
    cancelChatStream: (request: EditorAgentCancelChatStreamRequest) =>
      ipcRenderer.invoke('editor-agent:chat:cancelStream', request),
    runCopilotWorkflow: (request: EditorAgentRunCopilotWorkflowRequest) =>
      ipcRenderer.invoke('editor-agent:copilot:runWorkflow', request),
    onChatStreamEvent: (handler: (event: EditorAgentStreamEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: EditorAgentStreamEvent) =>
        handler(payload);
      ipcRenderer.on('editor-agent:chat:streamEvent', listener);
      return () => ipcRenderer.removeListener('editor-agent:chat:streamEvent', listener);
    },
    registerRendererTools: (request: EditorAgentRegisterRendererToolsRequest) =>
      ipcRenderer.invoke('editor-agent:tools:registerRendererTools', request),
    onRendererToolInvokeRequest: (
      handler: (request: EditorAgentRendererToolInvokeRequest) => void,
    ): (() => void) => {
      const listener = (
        _event: IpcRendererEvent,
        payload: EditorAgentRendererToolInvokeRequest,
      ) => handler(payload);
      ipcRenderer.on('editor-agent:tools:invokeRequest', listener);
      return () => ipcRenderer.removeListener('editor-agent:tools:invokeRequest', listener);
    },
    respondRendererToolInvoke: (response: EditorAgentRendererToolInvokeResponse) =>
      ipcRenderer.invoke('editor-agent:tools:invokeResponse', response),
    issueConfirmation: (request: EditorAgentIssueConfirmationRequest) =>
      ipcRenderer.invoke('editor-agent:confirm:issue', request),
    consumeConfirmation: (request: EditorAgentConsumeConfirmationRequest) =>
      ipcRenderer.invoke('editor-agent:confirm:consume', request),
    cancelConfirmation: (request: EditorAgentCancelConfirmationRequest) =>
      ipcRenderer.invoke('editor-agent:confirm:cancel', request),
    pickReferenceSceneFile: () => ipcRenderer.invoke('editor-agent:cad:pickReferenceSceneFile'),
  } satisfies EditorAgentApi,
  openNewEditorInstance: (): Promise<OpenNewEditorInstanceResult> => ipcRenderer.invoke('app:openNewEditorInstance'),
  getGpuProcessMemoryMetrics: (): Promise<import('./ipc/gpuProcessMemoryIpc.js').GpuProcessMemoryMetrics> =>
    ipcRenderer.invoke('system:get-gpu-process-memory'),
  writeEntityClipboard: (request: WriteEntityClipboardRequest): Promise<WriteEntityClipboardResult> =>
    ipcRenderer.invoke('clipboard:writeEntities', request),
  hasEntityClipboard: (): Promise<boolean> => ipcRenderer.invoke('clipboard:hasEntities'),
  readEntityClipboard: (): Promise<ReadEntityClipboardResult> => ipcRenderer.invoke('clipboard:readEntities'),
  pickGisOfflineTileDirectory: (): Promise<PickGisOfflineTileDirectoryResult> => ipcRenderer.invoke('gis:pickOfflineTileDirectory'),
  pickGisTilesetFile: (): Promise<PickGisTilesetFileResult> => ipcRenderer.invoke('gis:pickTilesetFile'),
  importGisGeoJsonFile: (): Promise<ImportGeoJsonFileResult> => ipcRenderer.invoke('gis:importGeoJsonFile'),
  listPlatformGisLayers: (request?: ListPlatformGisLayersRequest): Promise<ListPlatformGisLayersResult> =>
    ipcRenderer.invoke('gis:listPlatformLayers', request),
  statGisLocalGeoJsonFiles: (
    request: StatGisLocalGeoJsonFilesRequest,
  ): Promise<StatGisLocalGeoJsonFilesResult> =>
    ipcRenderer.invoke('gis:statLocalGeoJsonFiles', request),
  readGisGeoJsonTexts: (
    request: ReadGisGeoJsonTextsRequest,
  ): Promise<ReadGisGeoJsonTextsResult> =>
    ipcRenderer.invoke('gis:readGeoJsonTexts', request),
  inspectGisBlenderToolchain: (): Promise<GisBlenderToolchainStatus> =>
    ipcRenderer.invoke('gis-modeling:inspectToolchain'),
  searchGisModelingSite: (query: string): Promise<SearchGisModelingSiteResult> =>
    ipcRenderer.invoke('gis-modeling:searchSite', query),
  pickLocalOvertureGeoJson: (): Promise<PickLocalOvertureGeoJsonResult> =>
    ipcRenderer.invoke('gis-modeling:pickLocalGeoJson'),
  readGisModelingWorkspaceImageDataUrl: (imagePath: string): Promise<string | null> =>
    ipcRenderer.invoke('gis-modeling:readWorkspaceImageDataUrl', imagePath),
  previewGisBlenderSiteFeed: (
    config: GisBlenderModelingConfig,
  ): Promise<GisBlenderPreviewFeedResult> =>
    ipcRenderer.invoke('gis-modeling:previewSiteFeed', config),
  startGisBlenderModeling: (
    request: StartGisBlenderModelingRequest,
  ): Promise<GisBlenderModelingRunResult> =>
    ipcRenderer.invoke('gis-modeling:startBuild', request),
  cancelGisBlenderModeling: (jobId: string): Promise<boolean> =>
    ipcRenderer.invoke('gis-modeling:cancel', jobId),
  runGisOrthoZeroShiftCheck: (
    request: RunGisOrthoCheckRequest,
  ): Promise<GisBlenderOrthoCheckResult> =>
    ipcRenderer.invoke('gis-modeling:runOrthoCheck', request),
  runGisBlenderDroneVideo: (
    request: GisBlenderDroneVideoRequest,
  ): Promise<GisBlenderDroneVideoResult> =>
    ipcRenderer.invoke('gis-modeling:runDroneVideo', request),
  importGisBlenderGlbToEnvironment: (
    request: ImportGisModelingGlbRequest,
  ): Promise<ImportGisModelingGlbResult> =>
    ipcRenderer.invoke('gis-modeling:importGlbToEnvironment', request),
  exportGisModelingWorkspace: (
    request: ExportGisModelingWorkspaceRequest,
  ): Promise<ExportGisModelingWorkspaceResult> =>
    ipcRenderer.invoke('gis-modeling:exportWorkspace', request),
  openGisModelingWorkspaceFolder: (workspaceDir: string): Promise<boolean> =>
    ipcRenderer.invoke('gis-modeling:openWorkspaceFolder', workspaceDir),
  onGisBlenderModelingProgress: (
    handler: (progress: GisBlenderModelingProgress) => void,
  ): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: GisBlenderModelingProgress) =>
      handler(payload);
    ipcRenderer.on('gis-modeling:progress', listener);
    return () => ipcRenderer.removeListener('gis-modeling:progress', listener);
  },
});
