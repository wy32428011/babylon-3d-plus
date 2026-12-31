import {
  formatWarehouseCadAuditReportMarkdown,
  type CadAlignmentAnchor,
  type CadAlignmentMode,
  type CadAlignmentPreviewCardPayload,
  type CadEnvPlanCardPayload,
  type CadEquipmentCategory,
  type CadEquipmentPlacementPlanCardPayload,
  type CadSelectionRegionBoundsMeters,
  type CadSemanticRole,
  type EditorAgentApi,
  type EditorAgentCopilotWorkflowId,
  type EditorAgentIssueConfirmationRequest,
  type EditorAgentRendererToolInvokeRequest,
  type EditorAgentRendererToolInvokeResponse,
  type EditorAgentToolDefinition,
  type EditorAgentUiCard,
} from '../../../electron/shared/editorAgent';
import { resolveGisRuntimeUrl } from '../../../electron/shared/gisRuntimeUrl';
import { resolveRuntimeAssetUrl } from '../../runtime/assets/editorAssetUrl';
import { createId } from '../../shared/ids';
import type { AssetEntry } from '../assets/AssetDatabase';
import type { DataPlatformChartAssetEntry } from '../assets/dataPlatformChartLibrary';
import type { CadReferenceParseResult } from '../cad/cadReferenceCore';
import type { CommandHistory } from '../commands/CommandHistory';
import type { SceneDocument } from '../model/SceneDocument';
import { classifyPlatformGisLayerType } from '../model/sceneGisPlatformLayers';
import type { SceneModelEntranceEffect } from '../model/sceneModelEntrance';
import type { SceneModelStatisticsSnapshot } from '../model/sceneModelStatistics';
import type { TelemetryGeoFieldMapping } from '../model/telemetryBinding';
import {
  getGisPlatformBaseUrlSnapshot,
  publishGisPlatformBaseUrl,
} from '../panels/gisViewportToolState';
import { useEditorStore } from '../store/editorStore';
import {
  clearActiveCadReferenceSceneProfile,
  getActiveCadReferenceSceneProfile,
  loadAndActivateCadReferenceScene,
} from './cadReferenceSceneState';
import {
  getCadRegionSelectionSnapshot,
  normalizeCadSelectionRegionBounds,
} from './cadRegionSelectionState';
import {
  analyzeImportedCad,
  applyCadEnvironmentPlan,
  applyCadEquipmentPlacementPlan,
  applyCadModelAlignmentPlan,
  auditCadSceneAlignment,
  auditWarehouseCadScene,
  buildCadAlignmentConfirmationPreviewItems,
  buildCadEquipmentPlacementConfirmationPreviewItems,
  buildCadPlanConfirmationPreviewItems,
  buildWarehouseCadAuditReportCard,
  CAD_AGENT_TOOL_DEFINITIONS,
  CAD_REFERENCE_SCENE_TOOL_DEFINITIONS,
  CAD_WAREHOUSE_TOOL_DEFINITIONS,
  extractCadEquipmentFeatures,
  generateCadEnvironmentPlan,
  loadCadParseResultsForScene,
  matchModelAssetsForCadGroup,
  previewAlignModelsToCad,
  previewCadEquipmentPlacementPlan,
  previewFitSceneModelsToCad,
  previewFixHandoffBaffles,
  summarizeCadReferenceSceneProfile,
  type CadEquipmentGroupUserOverride,
  type GenerateCadEnvironmentPlanOptions,
  type PreviewAlignModelsToCadOptions,
  type PreviewCadEquipmentPlacementOptions,
} from './cad/index';
import {
  applyCinematicsAndPatrolPlan,
  CINEMATICS_PATROL_TOOL_DEFINITIONS,
  CINEMATICS_PATROL_TOOL_NAMES,
  inspectCinematicsAndRoamState,
  previewCinematicsAndPatrolPlan,
} from './cinematics/cinematicsPatrolEngine';
import {
  applyModelOptimizationAction,
  applySceneOptimizationAction,
  applySpatialAnomalyFix,
  auditModelOptimization,
  auditSceneOptimization,
  auditSpatialAnomalies,
  MODEL_OPTIMIZATION_TOOL_DEFINITIONS,
  MODEL_OPTIMIZATION_TOOL_NAMES,
  previewModelOptimizationAction,
  previewSceneOptimizationAction,
  previewSpatialAnomalyFix,
  SCENE_OPTIMIZATION_TOOL_DEFINITIONS,
  SCENE_OPTIMIZATION_TOOL_NAMES,
  SPATIAL_ANOMALY_TOOL_DEFINITIONS,
  SPATIAL_ANOMALY_TOOL_NAMES,
  type ModelOptimizationActionRequest,
  type ModelOptimizationSafeActionKind,
  type SceneOptimizationSafeActionKind,
  type SceneOptimizationTuningRequest,
  type SpatialAnomalyFixKind,
} from './diagnostics/index';
import {
  applySceneGisSetupPlan,
  hasGisFenceExtractionPromptIntent,
  inspectSceneGisAndPlatformLayers,
  previewSceneGisSetupPlan,
  SCENE_GIS_COPILOT_TOOL_DEFINITIONS,
  SCENE_GIS_COPILOT_TOOL_NAMES,
  type GisCoordinateConvertRequestItem,
  type GisEnvironmentBoundsLike,
  type PlatformGisCatalogSnapshot,
} from './gis/sceneGisCopilotEngine';
import {
  GIS_GEOJSON_MAX_BYTES,
  GIS_MAX_VECTOR_LAYERS,
  isSafeGisUrl,
  normalizeSceneGisConfig,
  sanitizeGisUrl,
  type GisBasemapFilterPreset,
  type GisGeoAnchor,
  type GisVectorPolygonMode,
} from '../../../electron/shared/sceneGisContract';
import {
  applySmartLayoutAndArray,
  inspectSpatialLayoutCandidates,
  previewSmartLayoutAndArray,
  SMART_LAYOUT_TOOL_DEFINITIONS,
  SMART_LAYOUT_TOOL_NAMES,
  type SmartLayoutOperationMode,
  type SmartLayoutPlanRequest,
} from './layout/smartLayoutEngine';
import {
  applyParametricAdjustments,
  applyWorkbenchAuthoringPlan,
  getRegisteredParametricWorkbenchSessionHook,
  inspectParametricTargets,
  inspectWorkbenchGlbStructure,
  PARAMETRIC_ADJUSTMENT_TOOL_DEFINITIONS,
  PARAMETRIC_ADJUSTMENT_TOOL_NAMES,
  previewParametricAdjustments,
  previewWorkbenchAuthoringPlan,
  WORKBENCH_AUTHORING_TOOL_DEFINITIONS,
  WORKBENCH_AUTHORING_TOOL_NAMES,
  type ParametricAdjustmentRequestItem,
  type ParametricWorkbenchSessionHook,
} from './parametric/index';
import {
  applyBakeAndPublishFixes,
  auditBakeAndPublishReadiness,
  previewBakeAndPublishFixes,
  PUBLISH_READINESS_TOOL_DEFINITIONS,
  PUBLISH_READINESS_TOOL_NAMES,
  type PublishReadinessFixKind,
} from './publish/publishReadinessAuditor';
import { getWindowEditorAgentApi } from './store/agentLicenseLiteStore';
import {
  registerConfirmedL2Precheck,
  registerConfirmedL2ToolExecutor,
  registerLocalFallbackWorkflowRunner,
  type ConfirmedL2ExecutionOutcome,
} from './store/editorAgentStore';
import {
  applyTwinWiringPlan,
  auditTwinSimulationAndWiring,
  previewTwinWiringPlan,
  TWIN_WIRING_TOOL_DEFINITIONS,
  TWIN_WIRING_TOOL_NAMES,
} from './twin/twinWiringEngine';
import { getSceneViewportDiagnosticBridge } from './ViewportDiagnosticBridge';
import {
  captureAndDiagnoseViewport,
  VIEWPORT_VISION_TOOL_DEFINITIONS,
  VIEWPORT_VISION_TOOL_NAMES,
} from './vision/viewportVisionAdvisor';

export interface EditorAgentHostSnapshot {
  scene: SceneDocument;
  sceneSessionId?: string;
  history: CommandHistory;
  hierarchySelectionIds: string[];
  runtimeMode: 'edit' | 'preview';
  projectRoot?: string | null;
  projectAssets?: AssetEntry[];
  syncedCharts?: DataPlatformChartAssetEntry[];
  sceneModelStatistics?: SceneModelStatisticsSnapshot | null;
  environmentBounds?: GisEnvironmentBoundsLike | null;
  localGeoJsonFileStats?: Readonly<
    Record<string, { readonly exists: boolean; readonly sizeBytes?: number }>
  >;
}

export interface EditorAgentProjectAssetsSnapshot {
  projectRoot: string | null;
  assets: AssetEntry[];
}

export interface EditorAgentHostAdapter {
  getSnapshot: () => EditorAgentHostSnapshot;
  commitSceneAndHistory: (input: {
    scene: SceneDocument;
    history: CommandHistory;
    affectedEntityIds?: string[];
    logMessage: string;
  }) => void;
  loadCadParseResults?: (
    scene: SceneDocument,
    cadEntityId?: string,
  ) => Promise<Record<string, CadReferenceParseResult>>;
  loadProjectAssetsSnapshot?: () => Promise<EditorAgentProjectAssetsSnapshot>;
  loadProjectRoot?: () => Promise<string | null>;
  loadLibraryAssets?: () => Promise<AssetEntry[]>;
  loadSyncedCharts?: () => Promise<DataPlatformChartAssetEntry[]>;
  loadPlatformGisCatalog?: (request?: {
    projectId?: string;
    layerType?: string;
  }) => Promise<PlatformGisCatalogSnapshot | null>;
  loadGeoJsonTextsByUrl?: (
    urls: readonly string[],
    options?: { platformBaseUrl?: string },
  ) => Promise<Record<string, string>>;
  loadLocalGeoJsonFileStats?: (
    urls: readonly string[],
    options?: { projectRoot?: string | null },
  ) => Promise<Record<string, { exists: boolean; sizeBytes?: number }>>;
  geoJsonTextsByUrl?: Readonly<Record<string, string>>;
  workbench?: ParametricWorkbenchSessionHook | null;
}

const defaultLoadProjectAssetsSnapshotFns = new WeakSet<
  () => Promise<EditorAgentProjectAssetsSnapshot>
>();
const defaultLoadProjectRootFns = new WeakSet<() => Promise<string | null>>();
const defaultLoadLibraryAssetsFns = new WeakSet<() => Promise<AssetEntry[]>>();

function normalizeOptionalProjectRoot(rawRoot: string | null | undefined): string | null {
  return typeof rawRoot === 'string' && rawRoot.trim() ? rawRoot.trim() : null;
}

async function fetchDefaultProjectAssetsSnapshot(): Promise<EditorAgentProjectAssetsSnapshot> {
  if (typeof window === 'undefined') {
    return { projectRoot: null, assets: [] };
  }
  let res: {
    projectRoot?: string | null;
    assets?: AssetEntry[];
    localAssets?: AssetEntry[];
  } | null;
  try {
    const editorApi = window.editorApi;
    const listProjectAssets = editorApi?.listProjectAssets;
    if (!listProjectAssets) {
      return { projectRoot: null, assets: [] };
    }
    res = await listProjectAssets.call(editorApi);
  } catch {
    return { projectRoot: null, assets: [] };
  }
  if (!res) {
    return { projectRoot: null, assets: [] };
  }
  const projectRoot = normalizeOptionalProjectRoot(res.projectRoot);
  const merged = new Map<string, AssetEntry>();
  const rawAssets = Array.isArray(res.assets) ? res.assets : [];
  const rawLocalAssets = Array.isArray(res.localAssets) ? res.localAssets : [];
  for (const item of [...rawAssets, ...rawLocalAssets]) {
    if (!item?.path) continue;
    const key = item.path.trim().replace(/\\/g, '/').toLowerCase();
    if (!merged.has(key)) {
      merged.set(key, item);
    }
  }
  return { projectRoot, assets: [...merged.values()] };
}

async function resolveProjectAssetsAndRoot(
  snapshot: Pick<EditorAgentHostSnapshot, 'projectAssets' | 'projectRoot'>,
  adapter: Pick<
    EditorAgentHostAdapter,
    'loadProjectAssetsSnapshot' | 'loadLibraryAssets' | 'loadProjectRoot'
  >,
  options?: {
    includeAssets?: boolean;
    includeRoot?: boolean;
  },
): Promise<{
  libraryAssets: AssetEntry[] | undefined;
  projectRoot: string | null;
}> {
  const includeAssets = options?.includeAssets ?? true;
  const includeRoot = options?.includeRoot ?? true;
  const needsAssets = includeAssets && snapshot.projectAssets === undefined;
  const needsRoot = includeRoot && snapshot.projectRoot === undefined;

  if (!needsAssets && !needsRoot) {
    return {
      libraryAssets: includeAssets ? snapshot.projectAssets : undefined,
      projectRoot: includeRoot ? normalizeOptionalProjectRoot(snapshot.projectRoot) : null,
    };
  }

  const snapshotLoader = adapter.loadProjectAssetsSnapshot;
  const assetsLoader = adapter.loadLibraryAssets;
  const rootLoader = adapter.loadProjectRoot;
  const isDefaultSnapshotLoader =
    snapshotLoader !== undefined && defaultLoadProjectAssetsSnapshotFns.has(snapshotLoader);
  const isDefaultAssetsLoader =
    assetsLoader !== undefined && defaultLoadLibraryAssetsFns.has(assetsLoader);
  const isDefaultRootLoader =
    rootLoader !== undefined && defaultLoadProjectRootFns.has(rootLoader);

  const useSnapshotForAssets =
    needsAssets &&
    snapshotLoader !== undefined &&
    (isDefaultSnapshotLoader
      ? isDefaultAssetsLoader
      : assetsLoader === undefined || isDefaultAssetsLoader);
  const useSnapshotForRoot =
    needsRoot &&
    snapshotLoader !== undefined &&
    (isDefaultSnapshotLoader
      ? isDefaultRootLoader
      : rootLoader === undefined || isDefaultRootLoader);

  const [assetsSnapshot, customAssets, customRoot] = await Promise.all([
    snapshotLoader && (useSnapshotForAssets || useSnapshotForRoot)
      ? snapshotLoader()
      : Promise.resolve(null),
    needsAssets && !useSnapshotForAssets && assetsLoader
      ? assetsLoader()
      : Promise.resolve(undefined),
    needsRoot && !useSnapshotForRoot && rootLoader
      ? rootLoader()
      : Promise.resolve(undefined),
  ]);

  return {
    libraryAssets: !includeAssets
      ? undefined
      : !needsAssets
        ? snapshot.projectAssets
        : useSnapshotForAssets
          ? assetsSnapshot?.assets
          : customAssets,
    projectRoot: !includeRoot
      ? null
      : !needsRoot
        ? normalizeOptionalProjectRoot(snapshot.projectRoot)
        : useSnapshotForRoot
          ? normalizeOptionalProjectRoot(assetsSnapshot?.projectRoot)
          : normalizeOptionalProjectRoot(customRoot),
  };
}

const DEFAULT_GEOJSON_FETCH_TIMEOUT_MS = 10_000;

async function fetchBoundedGeoJsonText(
  rawUrl: string,
  platformBaseUrl?: string,
): Promise<string | null> {
  const trimmed = rawUrl.trim();
  if (!trimmed || !isSafeGisUrl(trimmed, { allowEditorAsset: true })) {
    return null;
  }
  if (typeof fetch !== 'function') {
    return null;
  }
  const resolvedUrl = resolveGisRuntimeUrl(
    resolveRuntimeAssetUrl(trimmed),
    undefined,
    platformBaseUrl || getGisPlatformBaseUrlSnapshot(),
  );
  if (!resolvedUrl) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_GEOJSON_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(resolvedUrl, { signal: controller.signal });
    if (!response.ok) {
      return null;
    }
    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader) {
      const parsedLen = Number(contentLengthHeader);
      if (Number.isFinite(parsedLen) && parsedLen > GIS_GEOJSON_MAX_BYTES) {
        controller.abort();
        return null;
      }
    }
    if (typeof response.body?.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        totalBytes += value.byteLength;
        if (totalBytes > GIS_GEOJSON_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          controller.abort();
          return null;
        }
        chunks.push(value);
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder('utf-8').decode(merged);
    }
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > GIS_GEOJSON_MAX_BYTES) {
      return null;
    }
    return text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDefaultGeoJsonTextsByUrl(
  urls: readonly string[],
  options?: { platformBaseUrl?: string },
): Promise<Record<string, string>> {
  const uniqueKeys = [
    ...new Set(
      urls
        .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
        .slice(0, Math.max(16, GIS_MAX_VECTOR_LAYERS * 2)),
    ),
  ];
  if (uniqueKeys.length === 0) {
    return {};
  }
  const result: Record<string, string> = {};

  // 优先通过主进程受控 IPC 读取本地 editor-asset://（含项目相对路径）与已配置数据中台同源 GeoJSON（避免打包态 file:// CORS 与 PAT 鉴权丢失）
  if (
    typeof window !== 'undefined' &&
    typeof window.editorApi?.readGisGeoJsonTexts === 'function'
  ) {
    const ipcCandidates = uniqueKeys.filter((raw) => {
      const trimmed = raw.trim();
      return /^editor-asset:/i.test(trimmed) || (trimmed.startsWith('/') && !trimmed.startsWith('//'));
    });
    if (ipcCandidates.length > 0) {
      try {
        const ipcRes = await window.editorApi.readGisGeoJsonTexts({ urls: ipcCandidates });
        if (ipcRes?.texts && typeof ipcRes.texts === 'object') {
          for (const [k, text] of Object.entries(ipcRes.texts)) {
            if (typeof text === 'string' && text.trim()) {
              result[k] = text;
              result[k.trim()] = text;
            }
          }
        }
      } catch {
        // IPC 不可用或模拟抛出时自动降级到下方受控 fetch
      }
    }
  }

  const remainingKeys = uniqueKeys.filter(
    (k) => !result[k] && !result[k.trim()],
  );
  if (remainingKeys.length === 0) {
    return result;
  }

  const concurrency = Math.min(4, remainingKeys.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor < remainingKeys.length) {
        const rawKey = remainingKeys[cursor];
        cursor += 1;
        const text = await fetchBoundedGeoJsonText(rawKey, options?.platformBaseUrl);
        if (text && text.trim()) {
          result[rawKey] = text;
          result[rawKey.trim()] = text;
        }
      }
    }),
  );
  return result;
}

async function probeLocalGeoJsonStatViaFetch(
  rawUrl: string,
): Promise<{ exists: boolean; sizeBytes?: number }> {
  const trimmed = rawUrl.trim();
  if (!trimmed || !isSafeGisUrl(trimmed, { allowEditorAsset: true })) {
    return { exists: false };
  }
  if (typeof fetch !== 'function') {
    return { exists: false };
  }
  const resolvedUrl = resolveRuntimeAssetUrl(trimmed);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_GEOJSON_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(resolvedUrl, { signal: controller.signal });
    if (!response.ok) {
      return { exists: false };
    }
    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
      const parsedLen = Number(contentLengthHeader);
      if (Number.isFinite(parsedLen) && parsedLen >= 0) {
        controller.abort();
        return { exists: true, sizeBytes: Math.trunc(parsedLen) };
      }
    }
    if (typeof response.body?.getReader === 'function') {
      const reader = response.body.getReader();
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > GIS_GEOJSON_MAX_BYTES) {
          await reader.cancel().catch(() => undefined);
          controller.abort();
          return { exists: true, sizeBytes: totalBytes };
        }
      }
      return { exists: true, sizeBytes: totalBytes };
    }
    const buf = await response.arrayBuffer();
    return { exists: true, sizeBytes: buf.byteLength };
  } catch {
    return { exists: false };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDefaultLocalGeoJsonFileStats(
  urls: readonly string[],
): Promise<Record<string, { exists: boolean; sizeBytes?: number }>> {
  const uniqueUrls = [
    ...new Set(
      urls
        .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
        .map((u) => u.trim())
        .slice(0, 64),
    ),
  ];
  if (uniqueUrls.length === 0) {
    return {};
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.editorApi?.statGisLocalGeoJsonFiles === 'function'
  ) {
    try {
      const ipcResult = await window.editorApi.statGisLocalGeoJsonFiles({ urls: uniqueUrls });
      if (ipcResult && ipcResult.stats && typeof ipcResult.stats === 'object') {
        return ipcResult.stats;
      }
    } catch {
      // IPC 不可用时降级到受控协议探测
    }
  }
  if (typeof fetch !== 'function') {
    return {};
  }
  const entries = await Promise.all(
    uniqueUrls.map(async (url) => [url, await probeLocalGeoJsonStatViaFetch(url)] as const),
  );
  return Object.fromEntries(entries);
}

/** 默认宿主适配器：连接编辑器唯一权威 Zustand Store (useEditorStore)、CommandHistory 与本地离线资产/大屏缓存。 */
export function createDefaultEditorAgentHostAdapter(): EditorAgentHostAdapter {
  let inFlightProjectAssetsSnapshot: Promise<EditorAgentProjectAssetsSnapshot> | null = null;
  const loadProjectAssetsSnapshot = (): Promise<EditorAgentProjectAssetsSnapshot> => {
    if (!inFlightProjectAssetsSnapshot) {
      inFlightProjectAssetsSnapshot = fetchDefaultProjectAssetsSnapshot().finally(() => {
        inFlightProjectAssetsSnapshot = null;
      });
    }
    return inFlightProjectAssetsSnapshot.then((snap) => ({
      projectRoot: snap.projectRoot,
      assets: [...snap.assets],
    }));
  };
  const loadProjectRoot = async (): Promise<string | null> =>
    (await loadProjectAssetsSnapshot()).projectRoot;
  const loadLibraryAssets = async (): Promise<AssetEntry[]> =>
    (await loadProjectAssetsSnapshot()).assets;

  defaultLoadProjectAssetsSnapshotFns.add(loadProjectAssetsSnapshot);
  defaultLoadProjectRootFns.add(loadProjectRoot);
  defaultLoadLibraryAssetsFns.add(loadLibraryAssets);

  return {
    getSnapshot: () => {
      const state = useEditorStore.getState();
      return {
        scene: state.scene,
        sceneSessionId: state.sceneSessionId,
        history: state.history,
        hierarchySelectionIds: state.hierarchySelectionIds,
        runtimeMode: state.runtimeMode,
        sceneModelStatistics: state.sceneModelStatistics,
        environmentBounds: state.environmentRuntimeSnapshot?.bounds ?? null,
      };
    },
    commitSceneAndHistory: ({ scene, history, affectedEntityIds, logMessage }) => {
      useEditorStore.setState((state) => {
        const validSelected = (affectedEntityIds ?? []).filter((id) =>
          Boolean(scene.entities[id]),
        );
        const nextSelection =
          validSelected.length > 0
            ? [validSelected[0]]
            : state.hierarchySelectionIds.filter((id) => Boolean(scene.entities[id]));
        const nextLogs = [
          { id: createId('log_agent'), message: logMessage },
          ...state.logs,
        ].slice(0, 200);
        return {
          scene: {
            ...scene,
            selectedEntityId: nextSelection[0] ?? scene.selectedEntityId ?? null,
          },
          history,
          hierarchySelectionIds: nextSelection,
          logs: nextLogs,
        };
      });
    },
    loadCadParseResults: (scene, cadEntityId) =>
      loadCadParseResultsForScene(scene, { cadEntityId }),
    loadProjectAssetsSnapshot,
    loadProjectRoot,
    loadLibraryAssets,
    loadSyncedCharts: async () => {
      if (typeof window === 'undefined') return [];
      const chartApi = (window.editorApi ?? {}) as {
        listDataPlatformCharts?: () => Promise<{ charts?: DataPlatformChartAssetEntry[] } | null>;
      };
      if (!chartApi.listDataPlatformCharts) return [];
      const res = await chartApi.listDataPlatformCharts().catch(() => null);
      return res?.charts ?? [];
    },
    loadPlatformGisCatalog: async (req) => {
      if (typeof window === 'undefined' || !window.editorApi?.listPlatformGisLayers) {
        return null;
      }
      try {
        const res = await window.editorApi.listPlatformGisLayers(req);
        if (res.baseUrl) {
          publishGisPlatformBaseUrl(res.baseUrl);
        }
        return {
          baseUrl: res.baseUrl,
          projectId: res.projectId,
          layers: res.layers,
          projectGeo: res.projectGeo ?? null,
        };
      } catch (error) {
        return {
          baseUrl: '',
          projectId: req?.projectId ?? null,
          layers: [],
          projectGeo: null,
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    },
    loadGeoJsonTextsByUrl: (urls, options) => fetchDefaultGeoJsonTextsByUrl(urls, options),
    loadLocalGeoJsonFileStats: (urls) => fetchDefaultLocalGeoJsonFileStats(urls),
  };
}

const MODEL_SAFE_ACTION_KINDS = new Set<ModelOptimizationSafeActionKind>([
  'normalize_thin_instances',
  'normalize_unit_scale',
  'group_duplicate_models',
  'clean_redundant_array_markers',
]);

const SCENE_SAFE_ACTION_KINDS = new Set<SceneOptimizationSafeActionKind>([
  'cap_shadow_budget',
  'disable_excess_scene_lights',
  'enable_warehouse_shadow_filters',
  'switch_to_warehouse_realtime_lighting',
  'trim_postprocess_and_view_distance',
  'pause_day_night_for_bake',
  'downgrade_iframe_screens_to_texture',
  'tune_gis_streaming_budget',
]);

/** 汇总注册到 Electron 主进程 Orchestrator 的全部能力域渲染进程工具定义（含主进程工作流别名）。 */
export const EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = (() => {
  const base: EditorAgentToolDefinition[] = [
    ...CAD_AGENT_TOOL_DEFINITIONS,
    ...CAD_REFERENCE_SCENE_TOOL_DEFINITIONS,
    ...CAD_WAREHOUSE_TOOL_DEFINITIONS,
    ...MODEL_OPTIMIZATION_TOOL_DEFINITIONS,
    ...SCENE_OPTIMIZATION_TOOL_DEFINITIONS,
    ...SPATIAL_ANOMALY_TOOL_DEFINITIONS,
    ...PARAMETRIC_ADJUSTMENT_TOOL_DEFINITIONS,
    ...WORKBENCH_AUTHORING_TOOL_DEFINITIONS,
    ...SMART_LAYOUT_TOOL_DEFINITIONS,
    ...TWIN_WIRING_TOOL_DEFINITIONS,
    ...SCENE_GIS_COPILOT_TOOL_DEFINITIONS,
    ...CINEMATICS_PATROL_TOOL_DEFINITIONS,
    ...PUBLISH_READINESS_TOOL_DEFINITIONS,
    ...VIEWPORT_VISION_TOOL_DEFINITIONS,
  ];
  const byName = new Map<string, EditorAgentToolDefinition>();
  for (const item of base) {
    byName.set(item.name, item);
  }

  const planCadDef = byName.get('plan_cad_environment');
  if (planCadDef && !byName.has('generate_cad_environment_plan')) {
    byName.set('generate_cad_environment_plan', {
      ...planCadDef,
      name: 'generate_cad_environment_plan',
      domain: 'cad',
    });
  }

  const modelDiagDef = byName.get(MODEL_OPTIMIZATION_TOOL_NAMES.diagnose);
  if (modelDiagDef && !byName.has('audit_model_optimization')) {
    byName.set('audit_model_optimization', {
      ...modelDiagDef,
      name: 'audit_model_optimization',
      domain: 'optimization',
    });
  }

  const sceneDiagDef = byName.get(SCENE_OPTIMIZATION_TOOL_NAMES.diagnose);
  if (sceneDiagDef && !byName.has('audit_scene_optimization')) {
    byName.set('audit_scene_optimization', {
      ...sceneDiagDef,
      name: 'audit_scene_optimization',
      domain: 'optimization',
    });
  }

  if (!byName.has('apply_safe_optimization_action')) {
    byName.set('apply_safe_optimization_action', {
      name: 'apply_safe_optimization_action',
      title: '执行编辑器内安全优化动作',
      description:
        '在用户通过 confirmToken 二次确认后，通过 CommandHistory 执行编辑器内安全可逆优化动作（支持 Ctrl+Z 单步撤销）。',
      riskTier: 'L2',
      requiredFeatures: ['agent.optimize', 'agent.tools.write'],
      executesIn: 'renderer',
      domain: 'optimization',
      parametersSchema: {
        type: 'object',
        properties: {
          actionKind: { type: 'string' },
          targetEntityIds: { type: 'array', items: { type: 'string' } },
          folderName: { type: 'string' },
          targetShadowQuality: { type: 'string', enum: ['performance', 'balanced'] },
          maxActiveSceneLights: { type: 'number' },
          targetViewDistanceMeters: { type: 'number' },
          skipSmallCastersMeters: { type: 'number' },
          targetMaxScreenSpaceError: { type: 'number' },
          targetMaxCacheMiB: { type: 'number' },
          targetBasemapRadiusMeters: { type: 'number' },
        },
        required: ['actionKind'],
      },
    });
  }

  return [...byName.values()];
})();

function extractLayerOverrides(
  raw: unknown,
): Readonly<Record<string, CadSemanticRole>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return raw as Record<string, CadSemanticRole>;
}

function extractRoleModelAssetPaths(
  raw: unknown,
): Partial<Record<'rack_storage' | 'conveyor_path' | 'wall' | 'column', string>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return raw as Partial<Record<'rack_storage' | 'conveyor_path' | 'wall' | 'column', string>>;
}

function extractStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items = raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  return items.length > 0 ? items : undefined;
}

function normalizeParametricRequests(args: Record<string, unknown>): ParametricAdjustmentRequestItem[] {
  const list = Array.isArray(args.requests)
    ? args.requests
    : Array.isArray(args.adjustments)
      ? args.adjustments
      : Array.isArray(args.changes)
        ? args.changes
        : [];
  const normalized: ParametricAdjustmentRequestItem[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const parameterKey =
      typeof item.parameterKey === 'string' ? item.parameterKey.trim() : '';
    if (!parameterKey) continue;
    const val = 'value' in item ? item.value : item.newValue;
    normalized.push({
      ...(typeof item.entityId === 'string' ? { entityId: item.entityId } : {}),
      ...(typeof item.entityName === 'string' ? { entityName: item.entityName } : {}),
      ...(typeof item.assetCode === 'string' ? { assetCode: item.assetCode } : {}),
      ...(typeof item.deviceType === 'string' ? { deviceType: item.deviceType } : {}),
      ...(item.targetScope === 'selected' ||
      item.targetScope === 'all_matching' ||
      item.targetScope === 'workbench'
        ? { targetScope: item.targetScope }
        : {}),
      parameterKey,
      value: val,
    });
  }
  return normalized;
}

function resolveEffectiveWorkbench(
  adapter: EditorAgentHostAdapter,
): ParametricWorkbenchSessionHook | null {
  return adapter.workbench ?? getRegisteredParametricWorkbenchSessionHook();
}

/**
 * 供 CAD 2.0 预览卡片在用户调整图层语义映射、绑定本地资产库模型、修改层高/标高/门洞/AGV/光墙开关后，
 * 原地无损重新生成最新 CAD 环境预览卡片。
 */
export async function recalculateCadEnvironmentPlanForCard(
  options: GenerateCadEnvironmentPlanOptions & { planId?: string },
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): Promise<CadEnvPlanCardPayload | null> {
  const snapshot = adapter.getSnapshot();
  const cadEntityId = options.cadEntityId ?? undefined;
  const parseResultsByEntityId = adapter.loadCadParseResults
    ? await adapter.loadCadParseResults(snapshot.scene, cadEntityId)
    : {};
  const analysis = analyzeImportedCad(snapshot.scene, {
    cadEntityId,
    parseResultsByEntityId,
    layerRoleOverrides: options.layerRoleOverrides,
  });
  if (!analysis.primaryDrawing) return null;
  const { libraryAssets } = await resolveProjectAssetsAndRoot(snapshot, adapter, {
    includeAssets: true,
    includeRoot: false,
  });
  const { card } = generateCadEnvironmentPlan(analysis, {
    ...options,
    availableLibraryAssets: libraryAssets,
    sceneForAssetMatching: snapshot.scene,
  });
  return card;
}

/** 供「模型 ↔ CAD 对齐」卡片在用户切换模式/锚点/旋转/参数拟合/缩放选项后原地无损刷新预览。 */
export async function recalculateCadAlignmentPreviewForCard(
  options: Omit<PreviewAlignModelsToCadOptions, 'scene' | 'drawing' | 'runtimeTelemetry'> & {
    cadEntityId?: string;
  },
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): Promise<CadAlignmentPreviewCardPayload | null> {
  const snapshot = adapter.getSnapshot();
  const parseResultsByEntityId = adapter.loadCadParseResults
    ? await adapter.loadCadParseResults(snapshot.scene, options.cadEntityId)
    : {};
  const analysis = analyzeImportedCad(snapshot.scene, {
    cadEntityId: options.cadEntityId,
    parseResultsByEntityId,
  });
  if (!analysis.primaryDrawing) return null;
  const liveTelemetry = getSceneViewportDiagnosticBridge()?.collectRuntimeTelemetry() ?? null;
  const selectedIds =
    snapshot.hierarchySelectionIds.length > 0
      ? snapshot.hierarchySelectionIds
      : snapshot.scene.selectedEntityId
        ? [snapshot.scene.selectedEntityId]
        : [];
  const { card } = previewAlignModelsToCad({
    ...options,
    scene: snapshot.scene,
    drawing: analysis.primaryDrawing,
    selectedEntityIds: options.selectedEntityIds ?? selectedIds,
    runtimeTelemetry: liveTelemetry?.modelTelemetry ?? null,
    referenceProfile: options.referenceProfile ?? getActiveCadReferenceSceneProfile(),
  });
  return card;
}

function resolveEffectiveCadEntityIdForRegionTool(
  args: Record<string, unknown>,
  scene: SceneDocument,
): string | undefined {
  if (typeof args.cadEntityId === 'string' && args.cadEntityId.trim()) {
    return args.cadEntityId.trim();
  }
  if (args.regionBounds && typeof args.regionBounds === 'object' && !Array.isArray(args.regionBounds)) {
    const rbCadId = (args.regionBounds as Record<string, unknown>).cadEntityId;
    if (typeof rbCadId === 'string' && rbCadId.trim() && scene.entities[rbCadId.trim()]?.components.cadReference) {
      return rbCadId.trim();
    }
  }
  if (args.ignoreActiveRegionSelection !== true) {
    const activeSelection = getCadRegionSelectionSnapshot();
    if (
      activeSelection.phase === 'selected' &&
      activeSelection.regionBounds &&
      activeSelection.cadEntityId &&
      scene.entities[activeSelection.cadEntityId]?.components.cadReference
    ) {
      return activeSelection.cadEntityId;
    }
  }
  return undefined;
}

function resolveEffectiveCadRegionBounds(
  rawArg: unknown,
  ignoreActiveSelection: boolean,
  targetCadEntityId: string,
  targetDrawingName: string,
  groundYMeters: number,
): CadSelectionRegionBoundsMeters | null {
  if (rawArg && typeof rawArg === 'object' && !Array.isArray(rawArg)) {
    const rec = rawArg as Record<string, unknown>;
    const normalized = normalizeCadSelectionRegionBounds({
      minX: typeof rec.minX === 'number' ? rec.minX : undefined,
      maxX: typeof rec.maxX === 'number' ? rec.maxX : undefined,
      minZ: typeof rec.minZ === 'number' ? rec.minZ : undefined,
      maxZ: typeof rec.maxZ === 'number' ? rec.maxZ : undefined,
      groundYMeters: typeof rec.groundYMeters === 'number' ? rec.groundYMeters : groundYMeters,
      cadEntityId: typeof rec.cadEntityId === 'string' ? rec.cadEntityId : targetCadEntityId,
      drawingName: typeof rec.drawingName === 'string' ? rec.drawingName : targetDrawingName,
      label: typeof rec.label === 'string' ? rec.label : null,
    });
    if (normalized) return normalized;
  }

  if (ignoreActiveSelection) return null;
  const activeSelection = getCadRegionSelectionSnapshot();
  if (activeSelection.phase !== 'selected' || !activeSelection.regionBounds) {
    return null;
  }
  if (
    activeSelection.cadEntityId &&
    activeSelection.cadEntityId !== targetCadEntityId
  ) {
    return null;
  }
  return activeSelection.regionBounds;
}

/** 供「CAD 模型设备摆放」卡片在用户修改设备组模型绑定、摆放模式、朝向或参数适配开关后原地无损刷新方案。 */
export async function recalculateCadEquipmentPlacementForCard(
  options: Omit<
    PreviewCadEquipmentPlacementOptions,
    'scene' | 'drawing' | 'availableLibraryAssets'
  > & {
    cadEntityId?: string;
    ignoreActiveRegionSelection?: boolean;
  },
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): Promise<CadEquipmentPlacementPlanCardPayload | null> {
  const snapshot = adapter.getSnapshot();
  const parseResultsByEntityId = adapter.loadCadParseResults
    ? await adapter.loadCadParseResults(snapshot.scene, options.cadEntityId)
    : {};
  const analysis = analyzeImportedCad(snapshot.scene, {
    cadEntityId: options.cadEntityId,
    parseResultsByEntityId,
  });
  if (!analysis.primaryDrawing) return null;
  const { libraryAssets, projectRoot } = await resolveProjectAssetsAndRoot(snapshot, adapter);
  const resolvedRegionBounds = options.ignoreActiveRegionSelection
    ? null
    : options.regionBounds !== undefined
      ? options.regionBounds
      : null;
  const { card } = previewCadEquipmentPlacementPlan({
    ...options,
    regionBounds: resolvedRegionBounds,
    scene: snapshot.scene,
    drawing: analysis.primaryDrawing,
    availableLibraryAssets: libraryAssets,
    projectRoot,
    referenceProfile: options.referenceProfile ?? getActiveCadReferenceSceneProfile(),
  });
  return card;
}

/**
 * 响应主进程 Orchestrator 发起的 L0 / L1 渲染侧工具调用请求。
 * L0/L1 工具保持 100% 纯只读/预览，绝不直接写入 SceneDocument！
 */
export async function invokeEditorAgentRendererTool(
  request: EditorAgentRendererToolInvokeRequest,
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): Promise<EditorAgentRendererToolInvokeResponse> {
  const { invocationId, toolName } = request;
  const args = request.args ?? {};
  const snapshot = adapter.getSnapshot();
  const {
    scene,
    sceneSessionId,
    hierarchySelectionIds,
    sceneModelStatistics,
  } = snapshot;
  const resolveProjectRoot = async (): Promise<string | null> =>
    (
      await resolveProjectAssetsAndRoot(snapshot, adapter, {
        includeAssets: false,
        includeRoot: true,
      })
    ).projectRoot;
  const selectedIds =
    hierarchySelectionIds.length > 0
      ? hierarchySelectionIds
      : scene.selectedEntityId
        ? [scene.selectedEntityId]
        : [];
  const workbench = resolveEffectiveWorkbench(adapter);
  const liveTelemetry = getSceneViewportDiagnosticBridge()?.collectRuntimeTelemetry() ?? null;

  try {
    switch (toolName) {
      case 'load_cad_reference_scene': {
        const useCurrentScene = args.useCurrentScene === true;
        const inlineSceneJson =
          typeof args.sceneJson === 'string' && args.sceneJson.trim()
            ? args.sceneJson.trim()
            : null;
        const sourceLabel =
          typeof args.sourceLabel === 'string' && args.sourceLabel.trim()
            ? args.sourceLabel.trim()
            : undefined;

        let profile;
        if (useCurrentScene) {
          profile = loadAndActivateCadReferenceScene(scene, {
            sourceLabel: sourceLabel ?? `当前场景：${scene.name || '未命名场景'}`,
          });
        } else if (inlineSceneJson) {
          profile = loadAndActivateCadReferenceScene(inlineSceneJson, {
            sourceLabel: sourceLabel ?? '导入参考样板',
          });
        } else {
          const agentApi = getWindowEditorAgentApi();
          if (!agentApi?.pickReferenceSceneFile) {
            const msg =
              '当前环境未提供本地参考样板文件选择器；请传入 useCurrentScene: true 使用当前场景，或传入 sceneJson 文本，或在智能体面板点击「导入参考样板 (.scene.json)」。';
            return { invocationId, ok: false, summary: msg, errorMessage: msg };
          }
          const picked = await agentApi.pickReferenceSceneFile();
          if (picked.canceled) {
            return {
              invocationId,
              ok: false,
              summary: '已取消选择参考样板场景文件。',
              errorMessage: '用户取消选择。',
            };
          }
          if (!picked.content || picked.errorMessage) {
            const msg = picked.errorMessage ?? '读取参考样板场景文件失败。';
            return { invocationId, ok: false, summary: msg, errorMessage: msg };
          }
          profile = loadAndActivateCadReferenceScene(picked.content, {
            sourceLabel: sourceLabel ?? picked.fileName ?? '参考样板场景',
          });
        }

        const summaryObj = summarizeCadReferenceSceneProfile(profile);
        const nonUnitText =
          summaryObj.nonUnitScaleModels.length > 0
            ? `；非单位缩放模型：${summaryObj.nonUnitScaleModels
                .map((m) => `${m.officialName}(${m.scale.join(',')})`)
                .join('、')}`
            : '';
        const summary = `已关联参考样板「${summaryObj.sceneName}」：学习到 ${summaryObj.modelGroupCount} 类官方模型（共 ${summaryObj.modelEntityCount} 台实例）、主落地标高 Y=${summaryObj.dominantGroundYMeters.toFixed(3)}m、${summaryObj.textAnchorCount} 条中文设备文字锚点${nonUnitText}。后续 CAD 全图与框选区域识别/选模/摆放将自动应用此校准档案。`;
        return {
          invocationId,
          ok: true,
          summary,
          data: {
            summary: summaryObj,
            models: profile.modelTemplates.slice(0, 30).map((t) => ({
              officialName: t.officialName,
              category: t.category,
              instanceCount: t.instanceCount,
              typicalGroundYMeters: t.typicalGroundYMeters,
              typicalScale: t.typicalScale,
              inferredForwardAxis: t.inferredForwardAxis,
              railOriginMode: t.railOriginMode,
              learnedAliases: t.learnedAliases.slice(0, 5),
              parameterDefaultKeys: Object.keys(t.parameterDefaults).slice(0, 12),
            })),
          },
        };
      }

      case 'inspect_cad_reference_scene': {
        if (args.clear === true) {
          clearActiveCadReferenceSceneProfile();
          return {
            invocationId,
            ok: true,
            summary: '已解除当前关联的 CAD 参考样板场景，后续操作恢复默认基准配置。',
            data: { cleared: true },
          };
        }
        const active = getActiveCadReferenceSceneProfile();
        if (!active) {
          return {
            invocationId,
            ok: true,
            summary:
              '当前尚未关联 CAD 参考样板场景。可调用 load_cad_reference_scene（或在抽屉 CAD 区导入 .scene.json / 将当前场景设为样板）启用自动校准。',
            data: { active: null },
          };
        }
        const summaryObj = summarizeCadReferenceSceneProfile(active);
        return {
          invocationId,
          ok: true,
          summary: `当前活跃参考样板「${summaryObj.sceneName}」：含 ${summaryObj.modelGroupCount} 类官方模型、主标高 Y=${summaryObj.dominantGroundYMeters.toFixed(3)}m、${summaryObj.textAnchorCount} 条文字锚点。`,
          data: {
            summary: summaryObj,
            models: active.modelTemplates.slice(0, 30).map((t) => ({
              officialName: t.officialName,
              category: t.category,
              instanceCount: t.instanceCount,
              typicalGroundYMeters: t.typicalGroundYMeters,
              typicalScale: t.typicalScale,
              inferredForwardAxis: t.inferredForwardAxis,
              parameterDefaults: t.parameterDefaults,
              learnedAliases: t.learnedAliases,
            })),
          },
        };
      }

      case 'analyze_imported_cad': {
        const cadEntityId =
          typeof args.cadEntityId === 'string' && args.cadEntityId.trim()
            ? args.cadEntityId.trim()
            : undefined;
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const report = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
          layerRoleOverrides: extractLayerOverrides(args.layerRoleOverrides),
        });
        if (!report.primaryDrawing) {
          return {
            invocationId,
            ok: false,
            summary:
              report.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，请先从工具栏导入 CAD 图纸。',
            data: report,
            errorMessage: report.warnings[0] ?? '未找到 CAD 参考图实体。',
          };
        }
        const d = report.primaryDrawing;
        const summary = `已分析图纸「${d.drawingName}」（源单位 ${d.unitInfo.sourceUnitName} → m，×${d.unitInfo.unitScaleToMeters}）：米制跨度 ${d.effectiveBoundsMeters.size.x.toFixed(1)}m × ${d.effectiveBoundsMeters.size.z.toFixed(1)}m，共识别 ${d.layers.length} 个图层（墙体段 ${d.wallSegments.length}、立柱 ${d.columns.length}、货架库位 ${d.racks.length}、输送路径 ${d.conveyorPaths.length}、分区标注 ${d.zones.length}）。`;
        return {
          invocationId,
          ok: true,
          summary,
          data: {
            cadEntityId: d.cadEntityId,
            drawingName: d.drawingName,
            unitSummary: d.unitSummary,
            boundsMeters: d.effectiveBoundsMeters,
            counts: {
              layers: d.layers.length,
              walls: d.wallSegments.length,
              columns: d.columns.length,
              racks: d.racks.length,
              conveyorPaths: d.conveyorPaths.length,
              zones: d.zones.length,
            },
            layers: d.layers.map((l) => ({
              layerName: l.layerName,
              role: l.classification.role,
              confidence: l.classification.confidence,
              polylines: l.polylines.length,
              instances: l.instances.length,
            })),
            warnings: report.warnings,
          },
        };
      }

      case 'generate_cad_environment_plan':
      case 'plan_cad_environment': {
        const cadEntityId =
          typeof args.cadEntityId === 'string' && args.cadEntityId.trim()
            ? args.cadEntityId.trim()
            : undefined;
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const layerRoleOverrides = extractLayerOverrides(args.layerRoleOverrides);
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
          layerRoleOverrides,
        });
        if (!analysis.primaryDrawing) {
          const msg =
            analysis.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，请先从工具栏导入 .dxf 图纸。';
          return {
            invocationId,
            ok: false,
            summary: msg,
            errorMessage: msg,
          };
        }
        const { libraryAssets } = await resolveProjectAssetsAndRoot(snapshot, adapter, {
          includeAssets: true,
          includeRoot: false,
        });
        const planOptions: GenerateCadEnvironmentPlanOptions = {
          cadEntityId,
          ...(typeof args.wallHeightMeters === 'number'
            ? { wallHeightMeters: args.wallHeightMeters }
            : {}),
          ...(typeof args.wallThicknessMeters === 'number'
            ? { wallThicknessMeters: args.wallThicknessMeters }
            : {}),
          ...(typeof args.columnHeightMeters === 'number'
            ? { columnHeightMeters: args.columnHeightMeters }
            : {}),
          ...(typeof args.generateFloor === 'boolean'
            ? { generateFloor: args.generateFloor }
            : {}),
          ...(typeof args.floorColor === 'string' ? { floorColor: args.floorColor } : {}),
          ...(typeof args.rackHeightMeters === 'number'
            ? { rackHeightMeters: args.rackHeightMeters }
            : {}),
          ...(typeof args.rackLayers === 'number' ? { rackLayers: args.rackLayers } : {}),
          ...(typeof args.conveyorElevationMeters === 'number'
            ? { conveyorElevationMeters: args.conveyorElevationMeters }
            : {}),
          ...(typeof args.conveyorWidthMeters === 'number'
            ? { conveyorWidthMeters: args.conveyorWidthMeters }
            : {}),
          ...(typeof args.elevationOffsetMeters === 'number'
            ? { elevationOffsetMeters: args.elevationOffsetMeters }
            : {}),
          ...(typeof args.enableDoorCutouts === 'boolean'
            ? { enableDoorCutouts: args.enableDoorCutouts }
            : {}),
          ...(typeof args.enableAgvSpawner === 'boolean'
            ? { enableAgvSpawner: args.enableAgvSpawner }
            : {}),
          ...(typeof args.enableSecurityFences === 'boolean'
            ? { enableSecurityFences: args.enableSecurityFences }
            : {}),
          layerRoleOverrides,
          roleModelAssetPaths: extractRoleModelAssetPaths(args.roleModelAssetPaths),
          availableLibraryAssets: libraryAssets,
          sceneForAssetMatching: scene,
        };

        const { plan, card } = generateCadEnvironmentPlan(analysis, planOptions);
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          plan.counts.totalEntities > 0
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: plan.counts.totalEntities,
                toolName: 'apply_cad_environment_plan',
                title: `确认搭建 CAD 三维环境：${plan.drawingName}`,
                summary: `将在场景中新建分组「${plan.rootFolderName}」及 ${plan.counts.totalEntities} 个米制三维实体（未确认前不修改场景）。`,
                requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
                frozenArgs: { plan },
                previewItems: buildCadPlanConfirmationPreviewItems(plan),
                undoHint:
                  '执行后作为单条原子 Command 记入 CommandHistory，按 Ctrl+Z 可一键完整撤销全部新增环境对象。',
              }
            : null;

        return {
          invocationId,
          ok: true,
          summary: card.summary,
          data: {
            planId: plan.planId,
            drawingName: plan.drawingName,
            boundsMeters: plan.boundsMeters,
            counts: plan.counts,
            warnings: plan.warnings,
          },
          uiCards: [card],
          pendingConfirmation,
        };
      }

      case 'inspect_cad_equipment_features': {
        const cadEntityId = resolveEffectiveCadEntityIdForRegionTool(args, scene);
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
        });
        if (!analysis.primaryDrawing) {
          const msg =
            analysis.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，请先导入 .dxf 图纸。';
          return { invocationId, ok: false, summary: msg, errorMessage: msg };
        }
        const { libraryAssets: resolvedLibraryAssets, projectRoot } =
          await resolveProjectAssetsAndRoot(snapshot, adapter);
        const libraryAssets = resolvedLibraryAssets ?? [];
        const effectiveRegionBounds = resolveEffectiveCadRegionBounds(
          args.regionBounds,
          args.ignoreActiveRegionSelection === true,
          analysis.primaryDrawing.cadEntityId,
          analysis.primaryDrawing.drawingName,
          analysis.primaryDrawing.groundYMeters,
        );
        const activeReferenceProfile = getActiveCadReferenceSceneProfile();
        const extraction = extractCadEquipmentFeatures(analysis.primaryDrawing, {
          zoneNameFilter:
            typeof args.zoneNameFilter === 'string' ? args.zoneNameFilter : null,
          layerFilter: extractStringArray(args.layerFilter),
          categoryFilter: extractStringArray(args.categoryFilter) as
            | CadEquipmentCategory[]
            | undefined,
          regionBounds: effectiveRegionBounds,
          referenceProfile: activeReferenceProfile,
        });
        const pathOptions = projectRoot ? { projectRoot } : undefined;
        const groupsWithMatches = extraction.groups.map((g) => ({
          groupKey: g.groupKey,
          displayName: g.displayName,
          category: g.category,
          layerName: g.layerName,
          blockName: g.blockName,
          count: g.features.length,
          avgDimensionsMeters: `${g.avgLengthMeters.toFixed(2)}m × ${g.avgDepthMeters.toFixed(2)}m`,
          sampleAssetCodes: g.sampleAssetCodes,
          recommendedModels: matchModelAssetsForCadGroup(
            g,
            libraryAssets,
            pathOptions,
            activeReferenceProfile,
          ).slice(0, 3),
        }));
        return {
          invocationId,
          ok: true,
          summary: effectiveRegionBounds
            ? `已从图纸「${extraction.drawingName}」框选区域（${effectiveRegionBounds.widthMeters.toFixed(1)}×${effectiveRegionBounds.depthMeters.toFixed(1)}m）提取 ${extraction.totalGroups} 类设备共 ${extraction.totalFeatures} 处图元。`
            : `已从图纸「${extraction.drawingName}」提取 ${extraction.totalGroups} 类设备共 ${extraction.totalFeatures} 处图元（含块名、主轴朝向与邻近编号/尺寸标注）。`,
          data: {
            cadEntityId: extraction.cadEntityId,
            drawingName: extraction.drawingName,
            ...(effectiveRegionBounds ? { regionBounds: effectiveRegionBounds } : {}),
            totalGroups: extraction.totalGroups,
            totalFeatures: extraction.totalFeatures,
            ...(extraction.warehouseSummary ? { warehouseSummary: extraction.warehouseSummary } : {}),
            ...(extraction.unresolved?.length ? { unresolvedEvidence: extraction.unresolved } : {}),
            groups: groupsWithMatches,
            warnings: extraction.warnings,
          },
        };
      }

      case 'audit_warehouse_cad_scene': {
        const cadEntityId =
          typeof args.cadEntityId === 'string' && args.cadEntityId.trim()
            ? args.cadEntityId.trim()
            : undefined;
        const [parseResultsByEntityId, projectRoot] = await Promise.all([
          adapter.loadCadParseResults
            ? adapter.loadCadParseResults(scene, cadEntityId)
            : Promise.resolve({}),
          resolveProjectRoot(),
        ]);
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
        });
        const report = auditWarehouseCadScene({
          scene,
          drawing: analysis.primaryDrawing,
          runtimeTelemetry: liveTelemetry?.modelTelemetry ?? null,
          projectRoot,
          referenceProfile: getActiveCadReferenceSceneProfile(),
        });
        const card = buildWarehouseCadAuditReportCard(report);
        return {
          invocationId,
          ok: true,
          summary: report.summary,
          data: report,
          uiCards: [card],
        };
      }

      case 'preview_fix_handoff_baffles': {
        const targetEntityIds = extractStringArray(args.entityIds);
        const baffleMode =
          args.baffleMode === 'close_stacker_side_only' || args.baffleMode === 'close_both'
            ? args.baffleMode
            : undefined;
        const { card, frozenBatch } = previewFixHandoffBaffles({
          scene,
          ...(targetEntityIds?.length ? { entityIds: targetEntityIds } : {}),
          ...(baffleMode ? { baffleMode } : {}),
          referenceProfile: getActiveCadReferenceSceneProfile(),
        });
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          frozenBatch
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: frozenBatch.mutations.length,
                toolName: 'apply_parametric_adjustments',
                title: `确认关闭堆垛机交接站台两侧挡板（${frozenBatch.mutations.length} 项）`,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.parametric'],
                frozenArgs: {
                  previewId: card.previewId,
                  targetSystem: 'scene_entity',
                  changes: card.changes,
                  frozenAdjustments: frozenBatch,
                },
                previewItems: card.changes.slice(0, 6).map((ch) => ({
                  label: `${ch.entityName} · ${ch.parameterLabel}`,
                  value: `${ch.oldValue ? '开' : '关'} → 关`,
                })),
                undoHint: '按 Ctrl+Z 可一步恢复交接站台挡板开关状态。',
              }
            : null;
        return {
          invocationId,
          ok: true,
          summary: card.summary,
          data: {
            previewId: card.previewId,
            valid: card.valid,
            changeCount: card.changes.length,
            warnings: card.warnings,
          },
          uiCards: [card],
          pendingConfirmation,
        };
      }

      case 'audit_cad_scene_alignment': {
        const cadEntityId =
          typeof args.cadEntityId === 'string' && args.cadEntityId.trim()
            ? args.cadEntityId.trim()
            : undefined;
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
        });
        if (!analysis.primaryDrawing) {
          const msg =
            analysis.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，无法执行贴合度核验。';
          return { invocationId, ok: false, summary: msg, errorMessage: msg };
        }
        const audit = auditCadSceneAlignment({
          scene,
          drawing: analysis.primaryDrawing,
          runtimeTelemetry: liveTelemetry?.modelTelemetry ?? null,
          referenceProfile: getActiveCadReferenceSceneProfile(),
        });
        return {
          invocationId,
          ok: true,
          summary: audit.summary,
          data: audit,
        };
      }

      case 'preview_align_models_to_cad': {
        const cadEntityId =
          typeof args.cadEntityId === 'string' && args.cadEntityId.trim()
            ? args.cadEntityId.trim()
            : undefined;
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
        });
        if (!analysis.primaryDrawing) {
          const msg =
            analysis.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，无法执行模型对齐。';
          return { invocationId, ok: false, summary: msg, errorMessage: msg };
        }
        const { card, frozenPlan } = previewAlignModelsToCad({
          scene,
          drawing: analysis.primaryDrawing,
          ...(typeof args.mode === 'string' ? { mode: args.mode as CadAlignmentMode } : {}),
          ...(typeof args.anchor === 'string' ? { anchor: args.anchor as CadAlignmentAnchor } : {}),
          targetEntityIds: extractStringArray(args.targetEntityIds),
          selectedEntityIds: selectedIds,
          ...(typeof args.alignGround === 'boolean' ? { alignGround: args.alignGround } : {}),
          ...(typeof args.autoMatchOrientation === 'boolean'
            ? { autoMatchOrientation: args.autoMatchOrientation }
            : {}),
          ...(typeof args.rotationOffsetDeg === 'number'
            ? { rotationOffsetDeg: args.rotationOffsetDeg }
            : {}),
          ...(typeof args.elevationOffsetMeters === 'number'
            ? { elevationOffsetMeters: args.elevationOffsetMeters }
            : {}),
          ...(typeof args.fitParametricOnAlign === 'boolean'
            ? { fitParametricOnAlign: args.fitParametricOnAlign }
            : {}),
          ...(typeof args.applyScaleToMatchCad === 'boolean'
            ? { applyScaleToMatchCad: args.applyScaleToMatchCad }
            : {}),
          ...(typeof args.maxSnapDistanceMeters === 'number'
            ? { maxSnapDistanceMeters: args.maxSnapDistanceMeters }
            : {}),
          ...(typeof args.targetZoneName === 'string'
            ? { targetZoneName: args.targetZoneName }
            : {}),
          runtimeTelemetry: liveTelemetry?.modelTelemetry ?? null,
          referenceProfile: getActiveCadReferenceSceneProfile(),
        });

        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          frozenPlan
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: frozenPlan.items.length,
                toolName: 'apply_align_models_to_cad',
                title: `确认执行模型 ↔ CAD 对齐：${frozenPlan.drawingName}`,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
                frozenArgs: { frozenPlan },
                previewItems: buildCadAlignmentConfirmationPreviewItems(frozenPlan),
                undoHint: '按 Ctrl+Z 可一步完整恢复所有对齐前位置、旋转与参数。',
              }
            : null;

        return {
          invocationId,
          ok: true,
          summary: card.summary,
          data: {
            previewId: card.previewId,
            mode: card.mode,
            metrics: card.metrics,
            warnings: card.warnings,
          },
          uiCards: [card],
          pendingConfirmation,
        };
      }

      case 'preview_cad_equipment_placement': {
        const cadEntityId = resolveEffectiveCadEntityIdForRegionTool(args, scene);
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
        });
        if (!analysis.primaryDrawing) {
          const msg =
            analysis.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，请先导入 .dxf 图纸。';
          return { invocationId, ok: false, summary: msg, errorMessage: msg };
        }
        const { libraryAssets: resolvedLibraryAssets, projectRoot } =
          await resolveProjectAssetsAndRoot(snapshot, adapter);
        const libraryAssets = resolvedLibraryAssets ?? [];
        const rawOverrides =
          args.groupOverrides &&
          typeof args.groupOverrides === 'object' &&
          !Array.isArray(args.groupOverrides)
            ? (args.groupOverrides as Record<string, CadEquipmentGroupUserOverride>)
            : undefined;

        const effectiveRegionBounds = resolveEffectiveCadRegionBounds(
          args.regionBounds,
          args.ignoreActiveRegionSelection === true,
          analysis.primaryDrawing.cadEntityId,
          analysis.primaryDrawing.drawingName,
          analysis.primaryDrawing.groundYMeters,
        );

        const { card, frozenPlan } = previewCadEquipmentPlacementPlan({
          scene,
          drawing: analysis.primaryDrawing,
          availableLibraryAssets: libraryAssets,
          projectRoot,
          referenceProfile: getActiveCadReferenceSceneProfile(),
          zoneNameFilter:
            typeof args.zoneNameFilter === 'string' ? args.zoneNameFilter : null,
          layerFilter: extractStringArray(args.layerFilter),
          categoryFilter: extractStringArray(args.categoryFilter) as
            | CadEquipmentCategory[]
            | undefined,
          regionBounds: effectiveRegionBounds,
          ...(typeof args.preferredAssetPath === 'string' && args.preferredAssetPath.trim()
            ? { preferredAssetPath: args.preferredAssetPath.trim() }
            : {}),
          ...(args.preferredPlacementMode === 'model_asset' ||
          args.preferredPlacementMode === 'placeholder' ||
          args.preferredPlacementMode === 'skip'
            ? { preferredPlacementMode: args.preferredPlacementMode }
            : {}),
          ...(typeof args.preferredRotationOffsetDeg === 'number' &&
          Number.isFinite(args.preferredRotationOffsetDeg)
            ? { preferredRotationOffsetDeg: args.preferredRotationOffsetDeg }
            : {}),
          ...(typeof args.elevationOffsetMeters === 'number'
            ? { elevationOffsetMeters: args.elevationOffsetMeters }
            : {}),
          ...(typeof args.autoFitParameters === 'boolean'
            ? { autoFitParameters: args.autoFitParameters }
            : {}),
          ...(typeof args.skipExistingWithinMeters === 'number'
            ? { skipExistingWithinMeters: args.skipExistingWithinMeters }
            : {}),
          groupOverrides: rawOverrides,
        });

        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          frozenPlan
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: frozenPlan.placements.length,
                toolName: 'apply_cad_equipment_placement',
                title: effectiveRegionBounds
                  ? `确认在 CAD 框选区域摆放模型设备：${frozenPlan.drawingName}`
                  : `确认按 CAD 摆放模型设备：${frozenPlan.drawingName}`,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
                frozenArgs: { frozenPlan },
                previewItems: buildCadEquipmentPlacementConfirmationPreviewItems(frozenPlan),
                undoHint:
                  '按 createModelEntity 规范批量创建并自动维护货格/遥测元数据，按 Ctrl+Z 可一步撤销。',
              }
            : null;

        return {
          invocationId,
          ok: true,
          summary: card.summary,
          data: {
            planId: card.planId,
            ...(effectiveRegionBounds ? { regionBounds: effectiveRegionBounds } : {}),
            counts: card.counts,
            warnings: card.warnings,
          },
          uiCards: [card],
          pendingConfirmation,
        };
      }

      case 'preview_fit_parameters_to_cad': {
        const cadEntityId =
          typeof args.cadEntityId === 'string' && args.cadEntityId.trim()
            ? args.cadEntityId.trim()
            : undefined;
        const parseResultsByEntityId = adapter.loadCadParseResults
          ? await adapter.loadCadParseResults(scene, cadEntityId)
          : {};
        const analysis = analyzeImportedCad(scene, {
          cadEntityId,
          parseResultsByEntityId,
        });
        if (!analysis.primaryDrawing) {
          const msg =
            analysis.warnings[0] ?? '当前场景尚未导入 CAD/DXF 参考图，无法按图纸拟合设备参数。';
          return { invocationId, ok: false, summary: msg, errorMessage: msg };
        }
        const { card, frozenBatch } = previewFitSceneModelsToCad({
          scene,
          drawing: analysis.primaryDrawing,
          entityIds: extractStringArray(args.entityIds),
          selectedEntityIds: selectedIds,
          zoneNameFilter:
            typeof args.zoneNameFilter === 'string' ? args.zoneNameFilter : null,
          ...(typeof args.maxMatchDistanceMeters === 'number'
            ? { maxMatchDistanceMeters: args.maxMatchDistanceMeters }
            : {}),
          runtimeTelemetry: liveTelemetry?.modelTelemetry ?? null,
          referenceProfile: getActiveCadReferenceSceneProfile(),
        });

        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          frozenBatch
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: frozenBatch.mutations.length,
                toolName: 'apply_parametric_adjustments',
                title: `确认按 CAD 图纸调准设备参数（${frozenBatch.mutations.length} 项）`,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.parametric'],
                frozenArgs: {
                  previewId: card.previewId,
                  targetSystem: 'scene_entity',
                  changes: card.changes,
                  frozenAdjustments: frozenBatch,
                },
                previewItems: card.changes.slice(0, 5).map((ch) => ({
                  label: `${ch.entityName} · ${ch.parameterLabel}`,
                  value:
                    ch.parameterType === 'boolean'
                      ? `${ch.oldValue ? '开' : '关'} → ${ch.newValue ? '开' : '关'}`
                      : `${String(ch.oldValue)} → ${String(ch.newValue)}${ch.unit ? ` ${ch.unit}` : ''}`,
                })),
                undoHint: '按 Ctrl+Z 可一步恢复所有拟合前的参数与关联货格状态。',
              }
            : null;

        return {
          invocationId,
          ok: true,
          summary: card.summary,
          data: {
            previewId: card.previewId,
            valid: card.valid,
            changeCount: card.changes.length,
            warnings: card.warnings,
          },
          uiCards: [card],
          pendingConfirmation,
        };
      }

      case 'audit_model_optimization':
      case MODEL_OPTIMIZATION_TOOL_NAMES.diagnose: {
        const requestedScope =
          args.scope === 'selected' || args.scope === 'scene'
            ? args.scope
            : selectedIds.length > 0
              ? 'selected'
              : 'scene';
        const audit = auditModelOptimization({
          scene,
          scope: requestedScope,
          selectedEntityIds: selectedIds,
          entityIds: extractStringArray(args.entityIds),
          runtimeTelemetry: liveTelemetry?.modelTelemetry ?? null,
        });
        return {
          invocationId,
          ok: true,
          summary: audit.card.summary,
          data: {
            reportId: audit.card.reportId,
            auditedModelCount: audit.card.auditedModelCount,
            metrics: audit.card.metrics,
            findingCount: audit.card.findings.length,
            inEditorActionCount: audit.card.inEditorActions.length,
          },
          uiCards: [audit.card],
        };
      }

      case MODEL_OPTIMIZATION_TOOL_NAMES.previewAction: {
        const actionKind = args.actionKind as ModelOptimizationSafeActionKind;
        const preview = previewModelOptimizationAction(scene, {
          actionKind,
          targetEntityIds: extractStringArray(args.targetEntityIds),
          ...(typeof args.folderName === 'string' ? { folderName: args.folderName } : {}),
        });
        return {
          invocationId,
          ok: preview.valid,
          summary: preview.summary,
          data: preview,
          pendingConfirmation: preview.valid
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: preview.affectedEntityIds.length,
                toolName: MODEL_OPTIMIZATION_TOOL_NAMES.applyAction,
                title: preview.title,
                summary: preview.summary,
                requiredFeatures: ['agent.tools.write', 'agent.optimize'],
                frozenArgs: { ...preview.frozenRequest },
                previewItems: [
                  { label: '目标模型数', value: `${preview.affectedEntityIds.length} 个` },
                  ...(preview.estimatedDrawCallReduction > 0
                    ? [
                        {
                          label: '预计减少绘制批次',
                          value: `${preview.estimatedDrawCallReduction} DC`,
                        },
                      ]
                    : []),
                ],
                undoHint: '执行后支持按 Ctrl+Z 单步无损撤销。',
              }
            : null,
        };
      }

      case 'audit_scene_optimization':
      case SCENE_OPTIMIZATION_TOOL_NAMES.diagnose: {
        const totalTriangles =
          sceneModelStatistics?.phase === 'ready'
            ? sceneModelStatistics.modelTriangleCount +
              sceneModelStatistics.environmentTriangleCount
            : null;
        const mergedSceneTelemetry = liveTelemetry?.sceneTelemetry
          ? {
              ...liveTelemetry.sceneTelemetry,
              totalTriangles: liveTelemetry.sceneTelemetry.totalTriangles ?? totalTriangles,
            }
          : totalTriangles !== null
            ? { totalTriangles }
            : null;
        const audit = auditSceneOptimization({
          scene,
          runtimeTelemetry: mergedSceneTelemetry,
        });
        return {
          invocationId,
          ok: true,
          summary: audit.card.summary,
          data: {
            reportId: audit.card.reportId,
            metrics: audit.card.metrics,
            findingCount: audit.card.findings.length,
            inEditorActionCount: audit.card.inEditorActions.length,
          },
          uiCards: [audit.card],
        };
      }

      case SCENE_OPTIMIZATION_TOOL_NAMES.previewAction: {
        const actionKind = args.actionKind as SceneOptimizationSafeActionKind;
        const tuningReq: SceneOptimizationTuningRequest = {
          actionKind,
          ...(args.targetShadowQuality === 'performance' ||
          args.targetShadowQuality === 'balanced'
            ? { targetShadowQuality: args.targetShadowQuality }
            : {}),
          ...(typeof args.maxActiveSceneLights === 'number'
            ? { maxActiveSceneLights: args.maxActiveSceneLights }
            : {}),
          ...(typeof args.targetViewDistanceMeters === 'number'
            ? { targetViewDistanceMeters: args.targetViewDistanceMeters }
            : {}),
          ...(typeof args.skipSmallCastersMeters === 'number'
            ? { skipSmallCastersMeters: args.skipSmallCastersMeters }
            : {}),
          targetEntityIds: extractStringArray(args.targetEntityIds),
        };
        const preview = previewSceneOptimizationAction(scene, tuningReq);
        return {
          invocationId,
          ok: preview.valid,
          summary: preview.summary,
          data: preview,
          pendingConfirmation: preview.valid
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: Math.max(1, preview.fieldDiffs.length),
                toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
                title: preview.title,
                summary: preview.summary,
                requiredFeatures: ['agent.tools.write', 'agent.optimize'],
                frozenArgs: { ...preview.frozenRequest },
                previewItems: preview.fieldDiffs.slice(0, 5).map((diff) => ({
                  label: diff.path,
                  value: `${String(diff.before)} → ${String(diff.after)}`,
                })),
                undoHint: '仅修改合法持久化场景配置，按 Ctrl+Z 可一键回滚。',
              }
            : null,
        };
      }

      case SPATIAL_ANOMALY_TOOL_NAMES.audit: {
        const audited = auditSpatialAnomalies({
          scene,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
          ...(typeof args.groundYMeters === 'number' ? { groundYMeters: args.groundYMeters } : {}),
          ...(typeof args.aisleClearanceHalfWidthMeters === 'number'
            ? { aisleClearanceHalfWidthMeters: args.aisleClearanceHalfWidthMeters }
            : {}),
        });
        return {
          invocationId,
          ok: true,
          summary: audited.card.summary,
          data: audited.card.metrics,
          uiCards: [audited.card],
        };
      }

      case SPATIAL_ANOMALY_TOOL_NAMES.previewFix: {
        const fixKind = (args.fixKind as SpatialAnomalyFixKind) ?? 'snap_and_dedupe_all';
        const preview = previewSpatialAnomalyFix(
          scene,
          {
            fixKind,
            ...(typeof args.groundYMeters === 'number'
              ? { groundYMeters: args.groundYMeters }
              : {}),
            targetEntityIds: extractStringArray(args.targetEntityIds),
          },
          liveTelemetry?.modelTelemetry ?? null,
        );
        return {
          invocationId,
          ok: preview.valid,
          summary: preview.summary,
          data: preview,
          pendingConfirmation: preview.valid
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: preview.affectedEntityIds.length,
                toolName: SPATIAL_ANOMALY_TOOL_NAMES.applyFix,
                title: preview.title,
                summary: preview.summary,
                requiredFeatures: ['agent.tools.write', 'agent.optimize'],
                frozenArgs: { ...preview.frozenRequest },
                previewItems: [
                  { label: '涉及实体数', value: `${preview.affectedEntityIds.length} 个` },
                  { label: '修复动作', value: preview.frozenRequest.fixKind },
                ],
                undoHint: '执行后按 Ctrl+Z 可一步无损撤销贴地与去重变更。',
              }
            : null,
        };
      }

      case PARAMETRIC_ADJUSTMENT_TOOL_NAMES.inspect: {
        const scope =
          args.scope === 'selected' ||
          args.scope === 'scene' ||
          args.scope === 'workbench' ||
          args.scope === 'all'
            ? args.scope
            : 'all';
        const result = inspectParametricTargets({
          scene,
          scope,
          selectedEntityIds: selectedIds,
          entityIds: extractStringArray(args.entityIds),
          query: typeof args.query === 'string' ? args.query : undefined,
          workbench,
        });
        const targetNames = result.targets
          .slice(0, 6)
          .map((t) => `${t.entityName}(${t.parameters.length}项参数)`)
          .join('、');
        const summary =
          result.totalTargets > 0
            ? `共发现 ${result.totalTargets} 个参数化目标（合计 ${result.totalParameters} 项参数）：${targetNames}${result.totalTargets > 6 ? ' 等' : ''}。`
            : '当前场景及工作台中暂未发现包含可调参数定义的模型实体或生成器。';
        return {
          invocationId,
          ok: true,
          summary,
          data: result,
        };
      }

      case PARAMETRIC_ADJUSTMENT_TOOL_NAMES.preview: {
        const requests = normalizeParametricRequests(args);
        const { card, frozenBatch } = previewParametricAdjustments({
          scene,
          requests,
          selectedEntityIds: selectedIds,
          workbench,
        });
        const validCount = card.changes.filter((c) => c.valid).length;
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          card.valid && frozenBatch && frozenBatch.mutations.length > 0
            ? {
                sceneSessionId:
                  card.targetSystem === 'parametric_workbench' ? null : (sceneSessionId ?? null),
                entityImpactCount: validCount,
                toolName: PARAMETRIC_ADJUSTMENT_TOOL_NAMES.apply,
                title: card.title || '确认应用模型参数化修改',
                summary: `将原子更新 ${validCount} 项参数（严格保持场景米制单位 1.0 = 1m）。`,
                requiredFeatures: ['agent.tools.write', 'agent.parametric'],
                frozenArgs: { frozenBatch, targetSystem: card.targetSystem },
                previewItems: card.changes
                  .filter((c) => c.valid)
                  .slice(0, 5)
                  .map((c) => ({
                    label: `${c.entityName} · ${c.parameterLabel}`,
                    value: `${String(c.oldValue)} → ${String(c.newValue)}${c.unit ? ` ${c.unit}` : ''}`,
                  })),
                undoHint:
                  '修改将通过单条原子 Command 写入 CommandHistory，按 Ctrl+Z 可一步撤销恢复原参数。',
              }
            : null;

        return {
          invocationId,
          ok: card.valid,
          summary: card.summary,
          data: {
            previewId: card.previewId,
            valid: card.valid,
            changeCount: card.changes.length,
            warnings: card.warnings,
          },
          uiCards: [card],
          pendingConfirmation,
          ...(card.valid ? {} : { errorMessage: card.summary }),
        };
      }

      case WORKBENCH_AUTHORING_TOOL_NAMES.inspectStructure: {
        const inspected = inspectWorkbenchGlbStructure(workbench);
        const summary = inspected.hasActiveProject
          ? `已拆解参数化工作台工程「${inspected.projectName}」：共 ${inspected.meshNodeCount} 个几何网格节点，米制主跨度 ${inspected.overallSpanMeters.join(' × ')} m，识别出 ${inspected.partGroups.map((g) => `${g.roleLabel}(${g.nodeIds.length})`).join('、')}。`
          : '当前未打开独立参数化工作台工程，请先进入参数化工作台并导入 GLB 模型。';
        return {
          invocationId,
          ok: inspected.hasActiveProject,
          summary,
          data: inspected,
          ...(inspected.hasActiveProject ? {} : { errorMessage: summary }),
        };
      }

      case WORKBENCH_AUTHORING_TOOL_NAMES.previewPlan: {
        const { card, frozenPlan } = previewWorkbenchAuthoringPlan({
          workbench,
          ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
          ...(typeof args.rollerPitchMeters === 'number'
            ? { rollerPitchMeters: args.rollerPitchMeters }
            : {}),
          ...(typeof args.includeGuardrailToggle === 'boolean'
            ? { includeGuardrailToggle: args.includeGuardrailToggle }
            : {}),
          ...(typeof args.includeColorParameter === 'boolean'
            ? { includeColorParameter: args.includeColorParameter }
            : {}),
        });
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          card.valid && frozenPlan
            ? {
                sceneSessionId: null,
                entityImpactCount: card.draftParameters.length + card.draftRules.length,
                toolName: WORKBENCH_AUTHORING_TOOL_NAMES.applyPlan,
                title: card.title,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.parametric'],
                frozenArgs: { frozenPlan },
                previewItems: [
                  { label: '目标工程', value: card.projectName },
                  { label: '起草参数定义', value: `${card.draftParameters.length} 项` },
                  { label: '起草几何规则', value: `${card.draftRules.length} 条` },
                ],
                undoHint: '在参数化工作台中按 Ctrl+Z 可一步撤销规则写入。',
              }
            : null;
        return {
          invocationId,
          ok: card.valid,
          summary: card.summary,
          data: {
            previewId: card.previewId,
            valid: card.valid,
            parameterCount: card.draftParameters.length,
            ruleCount: card.draftRules.length,
          },
          uiCards: [card],
          pendingConfirmation,
          ...(card.valid ? {} : { errorMessage: card.summary }),
        };
      }

      case SMART_LAYOUT_TOOL_NAMES.inspectCandidates: {
        const inspected = inspectSpatialLayoutCandidates({
          scene,
          sourceEntityIds: extractStringArray(args.sourceEntityIds),
          selectedEntityIds: selectedIds,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
        });
        const summary =
          inspected.candidateCount > 0
            ? `已分析 ${inspected.candidateCount} 个空间候选实体：${inspected.candidates
                .slice(0, 4)
                .map(
                  (c) =>
                    `${c.name}(${c.sizeMeters.x}×${c.sizeMeters.z}m${c.assetCode ? ` [${c.assetCode}]` : ''})`,
                )
                .join('、')}。`
            : '当前未选中可布局的实体，请在层级树或 3D 视口中选择源实体。';
        return {
          invocationId,
          ok: true,
          summary,
          data: inspected,
        };
      }

      case SMART_LAYOUT_TOOL_NAMES.previewPlan: {
        const req: SmartLayoutPlanRequest = {
          ...(args.operationMode === 'grid_array' ||
          args.operationMode === 'conveyor_snap' ||
          args.operationMode === 'orthogonal_align' ||
          args.operationMode === 'group_organize'
            ? { operationMode: args.operationMode as SmartLayoutOperationMode }
            : {}),
          sourceEntityIds: extractStringArray(args.sourceEntityIds),
          selectedEntityIds: selectedIds,
          ...(typeof args.columns === 'number' ? { columns: args.columns } : {}),
          ...(typeof args.rows === 'number' ? { rows: args.rows } : {}),
          ...(args.axisPrimary === 'x' ||
          args.axisPrimary === '-x' ||
          args.axisPrimary === 'z' ||
          args.axisPrimary === '-z'
            ? { axisPrimary: args.axisPrimary }
            : {}),
          ...(args.axisSecondary === 'x' ||
          args.axisSecondary === '-x' ||
          args.axisSecondary === 'z' ||
          args.axisSecondary === '-z'
            ? { axisSecondary: args.axisSecondary }
            : {}),
          ...(typeof args.gapPrimaryMeters === 'number'
            ? { gapPrimaryMeters: args.gapPrimaryMeters }
            : {}),
          ...(typeof args.aisleGapSecondaryMeters === 'number'
            ? { aisleGapSecondaryMeters: args.aisleGapSecondaryMeters }
            : {}),
          ...(typeof args.assetNumberRule === 'string'
            ? { assetNumberRule: args.assetNumberRule }
            : {}),
          ...(typeof args.folderName === 'string' ? { folderName: args.folderName } : {}),
          ...(typeof args.renamePrefix === 'string' ? { renamePrefix: args.renamePrefix } : {}),
          ...(typeof args.promptHint === 'string' ? { promptHint: args.promptHint } : {}),
        };
        const { card, frozenPlan } = previewSmartLayoutAndArray({
          scene,
          request: req,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
        });
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          card.valid && frozenPlan
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: card.metrics.createdCount + card.metrics.updatedCount,
                toolName: SMART_LAYOUT_TOOL_NAMES.applyPlan,
                title: card.title,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.layout.array'],
                frozenArgs: { frozenPlan },
                previewItems: [
                  { label: '新增阵列实体', value: `${card.metrics.createdCount} 个` },
                  { label: '更新位姿/层级', value: `${card.metrics.updatedCount} 个` },
                  ...(card.sampleAssetCodes.length > 0
                    ? [{ label: '示例资产编码', value: card.sampleAssetCodes.slice(0, 4).join('、') }]
                    : []),
                ],
                undoHint: '按 Ctrl+Z 可一键完整撤销本次矩阵阵列或空间对齐。',
              }
            : null;
        return {
          invocationId,
          ok: card.valid,
          summary: card.summary,
          data: card.metrics,
          uiCards: [card],
          pendingConfirmation,
          ...(card.valid ? {} : { errorMessage: card.summary }),
        };
      }

      case TWIN_WIRING_TOOL_NAMES.audit: {
        const syncedCharts =
          snapshot.syncedCharts ??
          (adapter.loadSyncedCharts ? await adapter.loadSyncedCharts() : []);
        const report = auditTwinSimulationAndWiring({ scene, syncedCharts });
        const summary = `产线仿真与装配体检完成：11 类专用设备 ${report.specializedDeviceCount} 台，空缺编码 ${report.emptyAssetCodeEntityIds.length} 项，重复编码 ${report.duplicateAssetCodes.length} 组，缺失复合子部件宿主 ${report.missingCompositePartHostIds.length} 台，巷道未配对设备 ${report.unpairedAisleDeviceIds.length} 台 / 货格 ${report.unpairedLocatorIds.length} 个，本地已同步中台大屏 ${report.syncedScreensAvailable.length} 张。`;
        return {
          invocationId,
          ok: true,
          summary,
          data: report,
        };
      }

      case TWIN_WIRING_TOOL_NAMES.preview: {
        const [syncedCharts, resolvedAssets] = await Promise.all([
          snapshot.syncedCharts
            ? Promise.resolve(snapshot.syncedCharts)
            : adapter.loadSyncedCharts
              ? adapter.loadSyncedCharts()
              : Promise.resolve([]),
          resolveProjectAssetsAndRoot(snapshot, adapter, {
            includeAssets: true,
            includeRoot: false,
          }),
        ]);
        const libraryAssets = resolvedAssets.libraryAssets ?? [];
        const { card, frozenPlan } = previewTwinWiringPlan({
          scene,
          syncedCharts,
          libraryAssets,
          selectedEntityIds: selectedIds,
          ...(extractStringArray(args.targetEntityIds)
            ? { targetEntityIds: extractStringArray(args.targetEntityIds) }
            : {}),
          ...(typeof args.targetScreenId === 'string'
            ? { targetScreenId: args.targetScreenId }
            : {}),
          ...(typeof args.enableConveyorArrows === 'boolean'
            ? { enableConveyorArrows: args.enableConveyorArrows }
            : {}),
          ...(typeof args.enableAlarmManager === 'boolean'
            ? { enableAlarmManager: args.enableAlarmManager }
            : {}),
          ...(typeof args.enableFloatingBoard === 'boolean'
            ? { enableFloatingBoard: args.enableFloatingBoard }
            : {}),
          ...(typeof args.enableBuildingScanEffect === 'boolean'
            ? { enableBuildingScanEffect: args.enableBuildingScanEffect }
            : {}),
          ...(typeof args.bindScreenClickEvents === 'boolean'
            ? { bindScreenClickEvents: args.bindScreenClickEvents }
            : {}),
          ...(typeof args.enableOutdoorGps === 'boolean'
            ? { enableOutdoorGps: args.enableOutdoorGps }
            : {}),
          ...(args.gpsCoordinateMode === 'geo-wgs84' || args.gpsCoordinateMode === 'geo-gcj02'
            ? { gpsCoordinateMode: args.gpsCoordinateMode }
            : {}),
          ...(args.gpsFields && typeof args.gpsFields === 'object' && !Array.isArray(args.gpsFields)
            ? { gpsFields: args.gpsFields as TelemetryGeoFieldMapping }
            : {}),
          ...(args.gpsModelForwardAxis === 'x' ||
          args.gpsModelForwardAxis === '-x' ||
          args.gpsModelForwardAxis === 'z' ||
          args.gpsModelForwardAxis === '-z'
            ? { gpsModelForwardAxis: args.gpsModelForwardAxis }
            : {}),
          ...(typeof args.enableGpsTrack === 'boolean'
            ? { enableGpsTrack: args.enableGpsTrack }
            : {}),
          ...(typeof args.enableGeofenceAlarm === 'boolean'
            ? { enableGeofenceAlarm: args.enableGeofenceAlarm }
            : {}),
          ...(typeof args.promptHint === 'string' ? { promptHint: args.promptHint } : {}),
        });
        const totalImpact =
          card.metrics.compositePartsAdded +
          card.metrics.aislePairsMatched +
          card.metrics.telemetryBindingsAdded +
          card.metrics.screenClicksBound +
          card.metrics.alarmAndEffectsAdded;
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          card.valid && frozenPlan
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: Math.max(1, totalImpact),
                toolName: TWIN_WIRING_TOOL_NAMES.apply,
                title: card.title,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.twin.wiring'],
                frozenArgs: { frozenPlan },
                previewItems: [
                  {
                    label: '复合子部件 / 巷道配对',
                    value: `${card.metrics.compositePartsAdded} 部件 / ${card.metrics.aislePairsMatched} 项`,
                  },
                  {
                    label: '遥测绑定 / 大屏交互',
                    value: `${card.metrics.telemetryBindingsAdded} 台 / ${card.metrics.screenClicksBound} 屏`,
                  },
                  { label: '告警与跟随看板', value: `${card.metrics.alarmAndEffectsAdded} 项` },
                ],
                undoHint: '执行后按 Ctrl+Z 可单步完整撤销全部产线遥测与大屏交互装配。',
              }
            : null;
        return {
          invocationId,
          ok: card.valid,
          summary: card.summary,
          data: card.metrics,
          uiCards: [card],
          pendingConfirmation,
          ...(card.valid ? {} : { errorMessage: card.summary }),
        };
      }

      case SCENE_GIS_COPILOT_TOOL_NAMES.inspect: {
        const platformCatalog = adapter.loadPlatformGisCatalog
          ? await adapter.loadPlatformGisCatalog({
              ...(typeof args.projectId === 'string' && args.projectId.trim()
                ? { projectId: args.projectId.trim() }
                : {}),
              ...(typeof args.layerType === 'string' && args.layerType.trim()
                ? { layerType: args.layerType.trim() }
                : {}),
            })
          : null;
        const report = inspectSceneGisAndPlatformLayers({
          scene,
          environmentBounds: snapshot.environmentBounds ?? null,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
          platformCatalog,
        });
        const summary = [
          `场景 GIS 状态：${report.enabled ? '已启用' : report.hasExplicitGisConfig ? '已配置但未启用' : '未启用（旧场景默认兼容）'}`,
          `锚点 (${report.anchor.longitude.toFixed(5)}°, ${report.anchor.latitude.toFixed(5)}°, ${report.anchor.crs})`,
          `挖洞候选源：${report.footprint.label}`,
          `室外 GPS 驱动：模型 ${report.outdoorGps.geoModelEntityIds.length} 台 / 产生器 ${report.outdoorGps.geoSpawnerEntityIds.length} 个`,
          report.platform.statusNote,
        ].join('；');
        return {
          invocationId,
          ok: true,
          summary,
          data: report,
        };
      }

      case SCENE_GIS_COPILOT_TOOL_NAMES.preview: {
        const platformCatalog = adapter.loadPlatformGisCatalog
          ? await adapter.loadPlatformGisCatalog()
          : null;
        const rawAnchor =
          args.anchor && typeof args.anchor === 'object' && !Array.isArray(args.anchor)
            ? (args.anchor as Partial<GisGeoAnchor>)
            : undefined;
        const pointsToConvert = Array.isArray(args.pointsToConvert)
          ? (args.pointsToConvert.filter(
              (p): p is GisCoordinateConvertRequestItem =>
                Boolean(p && typeof p === 'object' && !Array.isArray(p)),
            ))
          : undefined;

        const promptHintText = typeof args.promptHint === 'string' ? args.promptHint : '';
        const promptHintLower = promptHintText.toLowerCase();
        const hasInlineFenceText =
          typeof args.fenceGeoJsonText === 'string' && args.fenceGeoJsonText.trim().length > 0;
        const shouldLoadGeoJsonForFences =
          !hasInlineFenceText &&
          (args.extractFencesFromGeoJson === true ||
            (args.extractFencesFromGeoJson !== false &&
              hasGisFenceExtractionPromptIntent(promptHintLower)));

        let effectiveGeoJsonTextsByUrl: Readonly<Record<string, string>> | undefined =
          adapter.geoJsonTextsByUrl;
        if (shouldLoadGeoJsonForFences && adapter.loadGeoJsonTextsByUrl) {
          const candidateUrls: string[] = [];
          if (typeof args.geoJsonUrl === 'string' && args.geoJsonUrl.trim()) {
            const safeArgUrl = sanitizeGisUrl(args.geoJsonUrl, '', { allowEditorAsset: false });
            if (safeArgUrl) candidateUrls.push(safeArgUrl);
          }
          const requestedPlatformIds = extractStringArray(args.platformLayerIds);
          const requestedPlatformIdSet = requestedPlatformIds
            ? new Set(requestedPlatformIds)
            : null;
          const catalogLayers = platformCatalog?.layers ?? [];
          const shouldAutoAttachPlatform =
            typeof args.autoAttachPlatformLayers === 'boolean'
              ? args.autoAttachPlatformLayers
              : requestedPlatformIdSet !== null ||
                (catalogLayers.length > 0 && !/不拉取中台|不用中台图层/.test(promptHintLower));
          if (shouldAutoAttachPlatform) {
            for (const layer of catalogLayers) {
              if (classifyPlatformGisLayerType(layer.layerType) !== 'geojson') continue;
              if (
                requestedPlatformIdSet &&
                requestedPlatformIdSet.size > 0 &&
                !requestedPlatformIdSet.has(layer.id)
              ) {
                continue;
              }
              if (layer.publicUrl && layer.publicUrl.trim()) {
                candidateUrls.push(layer.publicUrl);
              }
            }
          }
          const normalizedCurrentGis = normalizeSceneGisConfig(scene.sceneSettings?.gis);
          for (const vec of normalizedCurrentGis?.vectorLayers ?? []) {
            if (vec.sourceKind !== 'inline' && vec.sourceUrl && vec.sourceUrl.trim()) {
              candidateUrls.push(vec.sourceUrl);
            }
          }
          const missingUrls = candidateUrls.filter(
            (url) => !adapter.geoJsonTextsByUrl || !adapter.geoJsonTextsByUrl[url],
          );
          if (missingUrls.length > 0) {
            const loadedTexts = await adapter.loadGeoJsonTextsByUrl(missingUrls, {
              platformBaseUrl: platformCatalog?.baseUrl,
            });
            if (Object.keys(loadedTexts).length > 0 || adapter.geoJsonTextsByUrl) {
              effectiveGeoJsonTextsByUrl = {
                ...loadedTexts,
                ...(adapter.geoJsonTextsByUrl ?? {}),
              };
            }
          }
        }

        const { card, frozenPlan } = previewSceneGisSetupPlan({
          scene,
          environmentBounds: snapshot.environmentBounds ?? null,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
          platformCatalog,
          geoJsonTextsByUrl: effectiveGeoJsonTextsByUrl,
          ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
          ...(rawAnchor ? { anchor: rawAnchor } : {}),
          ...(typeof args.syncPlatformProjectGeo === 'boolean'
            ? { syncPlatformProjectGeo: args.syncPlatformProjectGeo }
            : {}),
          ...(typeof args.basemapPresetId === 'string'
            ? { basemapPresetId: args.basemapPresetId }
            : {}),
          ...(typeof args.basemapUrlTemplate === 'string'
            ? { basemapUrlTemplate: args.basemapUrlTemplate }
            : {}),
          ...(typeof args.publishedBasemapUrlTemplate === 'string'
            ? { publishedBasemapUrlTemplate: args.publishedBasemapUrlTemplate }
            : {}),
          ...(typeof args.basemapFilterPreset === 'string'
            ? { basemapFilterPreset: args.basemapFilterPreset as GisBasemapFilterPreset }
            : {}),
          ...(typeof args.basemapRadiusMeters === 'number'
            ? { basemapRadiusMeters: args.basemapRadiusMeters }
            : {}),
          ...(extractStringArray(args.platformLayerIds)
            ? { platformLayerIds: extractStringArray(args.platformLayerIds) }
            : {}),
          ...(typeof args.autoAttachPlatformLayers === 'boolean'
            ? { autoAttachPlatformLayers: args.autoAttachPlatformLayers }
            : {}),
          ...(typeof args.tilesetUrl === 'string' ? { tilesetUrl: args.tilesetUrl } : {}),
          ...(typeof args.tilesetName === 'string' ? { tilesetName: args.tilesetName } : {}),
          ...(typeof args.publishedTilesetUrl === 'string'
            ? { publishedTilesetUrl: args.publishedTilesetUrl }
            : {}),
          ...(typeof args.geoJsonUrl === 'string' ? { geoJsonUrl: args.geoJsonUrl } : {}),
          ...(typeof args.geoJsonName === 'string' ? { geoJsonName: args.geoJsonName } : {}),
          ...(typeof args.inlineGeoJson === 'string' ? { inlineGeoJson: args.inlineGeoJson } : {}),
          ...(typeof args.vectorPolygonMode === 'string'
            ? { vectorPolygonMode: args.vectorPolygonMode as GisVectorPolygonMode }
            : {}),
          ...(typeof args.autoGenerateCutout === 'boolean'
            ? { autoGenerateCutout: args.autoGenerateCutout }
            : {}),
          ...(typeof args.cutoutPaddingMeters === 'number'
            ? { cutoutPaddingMeters: args.cutoutPaddingMeters }
            : {}),
          ...(typeof args.autoFlattenTilesets === 'boolean'
            ? { autoFlattenTilesets: args.autoFlattenTilesets }
            : {}),
          ...(typeof args.flattenElevationMeters === 'number'
            ? { flattenElevationMeters: args.flattenElevationMeters }
            : {}),
          ...(typeof args.syncSolarAngles === 'boolean'
            ? { syncSolarAngles: args.syncSolarAngles }
            : {}),
          ...(typeof args.solarDateTimeIso === 'string'
            ? { solarDateTimeIso: args.solarDateTimeIso }
            : {}),
          ...(typeof args.extractFencesFromGeoJson === 'boolean'
            ? { extractFencesFromGeoJson: args.extractFencesFromGeoJson }
            : {}),
          ...(typeof args.fenceGeoJsonText === 'string'
            ? { fenceGeoJsonText: args.fenceGeoJsonText }
            : {}),
          ...(typeof args.fenceHeightMeters === 'number'
            ? { fenceHeightMeters: args.fenceHeightMeters }
            : {}),
          ...(typeof args.fenceColor === 'string' ? { fenceColor: args.fenceColor } : {}),
          ...(pointsToConvert ? { pointsToConvert } : {}),
          ...(typeof args.promptHint === 'string' ? { promptHint: args.promptHint } : {}),
        });

        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          card.valid && frozenPlan
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: Math.max(1, card.metrics.extractedFenceCount),
                toolName: SCENE_GIS_COPILOT_TOOL_NAMES.apply,
                title: card.title,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.twin.wiring'],
                frozenArgs: { frozenPlan },
                previewItems: [
                  {
                    label: '地理锚点与坐标系',
                    value: `(${card.anchor.longitude.toFixed(6)}°, ${card.anchor.latitude.toFixed(6)}°, ${card.anchor.crs})`,
                  },
                  {
                    label: '图层与地基融合',
                    value: `${card.metrics.basemapLabel} · 3D Tiles ${card.metrics.tilesetLayerCount} 层 · 挖洞 ${card.metrics.cutoutPolygonCount} / 压平 ${card.metrics.flattenPolygonCount}`,
                  },
                  ...(card.metrics.solarAzimuthDeg !== null &&
                  card.metrics.solarAzimuthDeg !== undefined
                    ? [
                        {
                          label: '真实物理太阳角',
                          value: `方位 ${card.metrics.solarAzimuthDeg}° / 高度 ${card.metrics.solarElevationDeg}°`,
                        },
                      ]
                    : []),
                  ...(card.metrics.extractedFenceCount > 0
                    ? [
                        {
                          label: '提取光墙围栏实体',
                          value: `${card.metrics.extractedFenceCount} 个`,
                        },
                      ]
                    : []),
                ],
                undoHint:
                  '将锚点/图层、真实太阳角与光墙围栏打包为单条复合原子 Command，按一次 Ctrl+Z 即可全部撤销回滚。',
              }
            : null;

        return {
          invocationId,
          ok: card.valid,
          summary: card.summary,
          data: {
            anchor: card.anchor,
            anchorSource: card.anchorSource,
            footprintSource: card.footprintSource,
            metrics: card.metrics,
            coordinateConversions: card.coordinateConversions ?? [],
          },
          uiCards: [card],
          pendingConfirmation,
          ...(card.valid ? {} : { errorMessage: card.summary }),
        };
      }

      case CINEMATICS_PATROL_TOOL_NAMES.inspect: {
        const inspected = inspectCinematicsAndRoamState({
          scene,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
        });
        const roamProblem =
          inspected.roamSpawn.status === 'colliding' || inspected.roamSpawn.status === 'floating';
        const summary = `已盘点场景镜头与漫游状态：识别工段分区 ${inspected.detectedZones.length} 个，现有区域视角 ${inspected.existingRegionViewsCount} 个，自动巡检路线 ${inspected.existingPatrolRouteCount} 条，漫游出生点状态：${inspected.roamSpawn.exists ? (roamProblem ? '碰撞/悬空需脱困' : '正常安全') : '未配置'}。`;
        return {
          invocationId,
          ok: true,
          summary,
          data: inspected,
        };
      }

      case CINEMATICS_PATROL_TOOL_NAMES.preview: {
        const { card, frozenPlan } = previewCinematicsAndPatrolPlan({
          scene,
          modelTelemetry: liveTelemetry?.modelTelemetry ?? null,
          ...(typeof args.generateRegionViews === 'boolean'
            ? { generateRegionViews: args.generateRegionViews }
            : {}),
          ...(typeof args.generateAutoPatrol === 'boolean'
            ? { generateAutoPatrol: args.generateAutoPatrol }
            : {}),
          ...(typeof args.patrolSpeedMetersPerSecond === 'number'
            ? { patrolSpeedMetersPerSecond: args.patrolSpeedMetersPerSecond }
            : {}),
          ...(typeof args.dwellSecondsPerStop === 'number'
            ? { dwellSecondsPerStop: args.dwellSecondsPerStop }
            : {}),
          ...(typeof args.ensureSafeRoamSpawn === 'boolean'
            ? { ensureSafeRoamSpawn: args.ensureSafeRoamSpawn }
            : {}),
          ...(typeof args.enableEntranceAnimation === 'boolean'
            ? { enableEntranceAnimation: args.enableEntranceAnimation }
            : {}),
          ...(typeof args.entranceEffect === 'string'
            ? { entranceEffect: args.entranceEffect as SceneModelEntranceEffect }
            : {}),
          ...(typeof args.enableOpeningAnimation === 'boolean'
            ? { enableOpeningAnimation: args.enableOpeningAnimation }
            : {}),
          ...(typeof args.promptHint === 'string' ? { promptHint: args.promptHint } : {}),
        });
        const pendingConfirmation: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null =
          card.valid && frozenPlan
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount:
                  card.metrics.regionViewsCount +
                  (card.metrics.patrolWaypointsCount > 0 ? 1 : 0) +
                  1,
                toolName: CINEMATICS_PATROL_TOOL_NAMES.apply,
                title: card.title,
                summary: card.summary,
                requiredFeatures: ['agent.tools.write', 'agent.cinematics.patrol'],
                frozenArgs: { frozenPlan },
                previewItems: [
                  { label: '黄金区域视角', value: `${card.metrics.regionViewsCount} 个` },
                  {
                    label: '自动巡检路线',
                    value: `${card.metrics.patrolWaypointsCount} 站（约 ${card.metrics.estimatedPatrolDurationSec}s）`,
                  },
                  { label: '漫游出生点', value: card.metrics.roamSpawnStatus },
                ],
                undoHint: '按 Ctrl+Z 可一步撤销区域视角、自动巡检与漫游出生点变更。',
              }
            : null;
        return {
          invocationId,
          ok: card.valid,
          summary: card.summary,
          data: card.metrics,
          uiCards: [card],
          pendingConfirmation,
          ...(card.valid ? {} : { errorMessage: card.summary }),
        };
      }

      case PUBLISH_READINESS_TOOL_NAMES.audit: {
        const [syncedCharts, projectRoot] = await Promise.all([
          snapshot.syncedCharts
            ? Promise.resolve(snapshot.syncedCharts)
            : adapter.loadSyncedCharts
              ? adapter.loadSyncedCharts()
              : Promise.resolve([]),
          resolveProjectRoot(),
        ]);
        let effectiveLocalGeoJsonFileStats = snapshot.localGeoJsonFileStats;
        if (adapter.loadLocalGeoJsonFileStats) {
          const normalizedGis = normalizeSceneGisConfig(scene.sceneSettings?.gis);
          if (normalizedGis?.enabled) {
            const missingStatUrls = normalizedGis.vectorLayers
              .filter((vec) => vec.sourceKind === 'local-file')
              .map((vec) => vec.sourceUrl?.trim() ?? '')
              .filter(
                (rawUrl) =>
                  rawUrl.length > 0 &&
                  (!snapshot.localGeoJsonFileStats ||
                    !Object.prototype.hasOwnProperty.call(snapshot.localGeoJsonFileStats, rawUrl)),
              );
            if (missingStatUrls.length > 0) {
              const loadedStats = await adapter.loadLocalGeoJsonFileStats(missingStatUrls, {
                projectRoot,
              });
              if (Object.keys(loadedStats).length > 0 || snapshot.localGeoJsonFileStats) {
                effectiveLocalGeoJsonFileStats = {
                  ...loadedStats,
                  ...(snapshot.localGeoJsonFileStats ?? {}),
                };
              }
            }
          }
        }
        const audited = auditBakeAndPublishReadiness({
          scene,
          syncedCharts,
          projectRoot,
          localGeoJsonFileStats: effectiveLocalGeoJsonFileStats,
        });
        return {
          invocationId,
          ok: true,
          summary: audited.card.summary,
          data: {
            readyToPublish: audited.card.readyToPublish,
            metrics: audited.card.metrics,
          },
          uiCards: [audited.card],
        };
      }

      case PUBLISH_READINESS_TOOL_NAMES.previewFixes: {
        const fixKind = (args.fixKind as PublishReadinessFixKind) ?? 'fix_all_publish_blockers';
        const preview = previewBakeAndPublishFixes(scene, { fixKind });
        return {
          invocationId,
          ok: preview.valid,
          summary: preview.summary,
          data: preview,
          pendingConfirmation: preview.valid
            ? {
                sceneSessionId: sceneSessionId ?? null,
                entityImpactCount: preview.targetCount,
                toolName: PUBLISH_READINESS_TOOL_NAMES.applyFixes,
                title: preview.title,
                summary: preview.summary,
                requiredFeatures: ['agent.tools.write', 'agent.publish.audit'],
                frozenArgs: { ...preview.frozenRequest },
                previewItems: [
                  { label: '待修复风险项', value: `${preview.targetCount} 项` },
                  { label: '修复范围', value: preview.frozenRequest.fixKind },
                ],
                undoHint: '仅修复场景元数据与脱敏配置，绝不自动启动烘焙或代执行生产发布，按 Ctrl+Z 可一步撤销。',
              }
            : null,
        };
      }

      case VIEWPORT_VISION_TOOL_NAMES.captureAndDiagnose: {
        const diagnosed = await captureAndDiagnoseViewport({
          scene,
          selectedEntityIds: selectedIds,
          combinedTelemetry: liveTelemetry,
        });
        return {
          invocationId,
          ok: true,
          summary: diagnosed.card.summary,
          data: {
            reportId: diagnosed.card.reportId,
            analysisSource: diagnosed.card.analysisSource,
            findingCount: diagnosed.card.findings.length,
          },
          uiCards: [diagnosed.card],
        };
      }

      default:
        return {
          invocationId,
          ok: false,
          summary: `渲染进程未注册名为 ${toolName} 的工具。`,
          errorMessage: `未知渲染侧工具：${toolName}`,
        };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      invocationId,
      ok: false,
      summary: `执行工具 ${toolName} 失败：${message}`,
      errorMessage: message,
    };
  }
}

/**
 * 在消费主进程一次性 `confirmToken` 之前执行的无损宿主状态检查：
 * 若处于运行预览只读态，或当前打开的场景已切换，直接提示用户而不作废确认单！
 */
export function precheckConfirmedEditorAgentL2Tool(
  input: {
    confirmationId: string;
    toolName: string;
    sceneSessionId?: string | null;
  },
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): { ok: true } | { ok: false; errorMessage: string } {
  const snapshot = adapter.getSnapshot();
  const isWorkbenchOnlyTool = input.toolName === WORKBENCH_AUTHORING_TOOL_NAMES.applyPlan;

  if (!isWorkbenchOnlyTool && snapshot.runtimeMode === 'preview') {
    return {
      ok: false,
      errorMessage:
        '当前编辑器处于运行预览模式（只读），请先点击顶栏「停止」回到编辑态后再点击确认执行（确认单未作废）。',
    };
  }

  if (
    input.sceneSessionId &&
    snapshot.sceneSessionId &&
    input.sceneSessionId !== snapshot.sceneSessionId
  ) {
    return {
      ok: false,
      errorMessage:
        '当前打开的场景已切换，为防止跨场景误写已拦截执行，请在新场景重新生成预览方案。',
    };
  }

  return { ok: true };
}

/**
 * 执行已通过主进程一次性 `confirmToken` 核销的 L2 受控写操作。
 * 严格经由 `CommandHistory` 更新唯一权威源 `SceneDocument`（或工作台撤销栈），保障单步 `Ctrl+Z` / `Ctrl+Y` 撤销重做。
 */
export async function executeConfirmedEditorAgentL2Tool(
  input: {
    toolName: string;
    frozenArgs: Record<string, unknown>;
    confirmationId: string;
  },
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): Promise<ConfirmedL2ExecutionOutcome> {
  const snapshot = adapter.getSnapshot();
  const { toolName, frozenArgs, confirmationId } = input;
  const workbench = resolveEffectiveWorkbench(adapter);

  const isWorkbenchTarget =
    toolName === WORKBENCH_AUTHORING_TOOL_NAMES.applyPlan ||
    (toolName === PARAMETRIC_ADJUSTMENT_TOOL_NAMES.apply &&
      frozenArgs.targetSystem === 'parametric_workbench');

  if (!isWorkbenchTarget && snapshot.runtimeMode === 'preview') {
    return {
      ok: false,
      title: '运行预览只读保护已拦截修改',
      summary: '当前编辑器处于运行预览模式（只读），请先点击顶栏「停止」回到编辑态后再执行场景修改。',
      undoAvailable: false,
    };
  }

  if (
    typeof frozenArgs.__sceneSessionId === 'string' &&
    frozenArgs.__sceneSessionId &&
    snapshot.sceneSessionId &&
    frozenArgs.__sceneSessionId !== snapshot.sceneSessionId
  ) {
    return {
      ok: false,
      title: '场景会话已切换，已拦截跨场景写入',
      summary: '该确认单签发于旧场景会话，当前场景已变更，请在新场景重新发起预览。',
      undoAvailable: false,
    };
  }

  if (toolName === 'apply_cad_environment_plan') {
    let planCandidate: unknown = frozenArgs.plan ?? frozenArgs.frozenPlan ?? null;
    if (!planCandidate) {
      const cadEntityId =
        typeof frozenArgs.cadEntityId === 'string' ? frozenArgs.cadEntityId : undefined;
      const parseResultsByEntityId = adapter.loadCadParseResults
        ? await adapter.loadCadParseResults(snapshot.scene, cadEntityId)
        : {};
      const analysis = analyzeImportedCad(snapshot.scene, {
        cadEntityId,
        parseResultsByEntityId,
      });
      const built = generateCadEnvironmentPlan(analysis, {
        cadEntityId,
        ...(typeof frozenArgs.wallHeightMeters === 'number'
          ? { wallHeightMeters: frozenArgs.wallHeightMeters }
          : {}),
        ...(typeof frozenArgs.wallThicknessMeters === 'number'
          ? { wallThicknessMeters: frozenArgs.wallThicknessMeters }
          : {}),
        ...(typeof frozenArgs.generateFloor === 'boolean'
          ? { generateFloor: frozenArgs.generateFloor }
          : {}),
        availableLibraryAssets: snapshot.projectAssets,
        sceneForAssetMatching: snapshot.scene,
      });
      planCandidate = built.plan;
    }

    const latest = adapter.getSnapshot();
    const applied = applyCadEnvironmentPlan(latest.scene, latest.history, planCandidate as never, {
      confirmationId,
      toolName,
    });
    if (applied.executionCard.ok) {
      adapter.commitSceneAndHistory({
        scene: applied.scene,
        history: applied.history,
        affectedEntityIds: [applied.rootFolderId, ...applied.createdEntityIds],
        logMessage: `[智能体 L2] ${applied.command.label}（共创建 ${applied.createdEntityIds.length} 个节点，可按 Ctrl+Z 撤销）`,
      });
    }
    return {
      ok: applied.executionCard.ok,
      title: applied.executionCard.title,
      summary: applied.executionCard.summary,
      affectedEntityIds: applied.createdEntityIds,
      metrics: applied.executionCard.metrics,
      undoAvailable: applied.executionCard.undoAvailable,
      undoHint: applied.executionCard.undoHint,
    };
  }

  if (toolName === 'apply_align_models_to_cad') {
    const planCandidate = frozenArgs.frozenPlan ?? frozenArgs.plan ?? frozenArgs;
    const applied = applyCadModelAlignmentPlan(
      snapshot.scene,
      snapshot.history,
      planCandidate as never,
      { confirmationId, toolName },
    );
    if (applied.executionCard.ok) {
      adapter.commitSceneAndHistory({
        scene: applied.scene,
        history: applied.history,
        affectedEntityIds: applied.affectedEntityIds,
        logMessage: `[智能体 L2] ${applied.command.label}（可按 Ctrl+Z 撤销）`,
      });
    }
    return {
      ok: applied.executionCard.ok,
      title: applied.executionCard.title,
      summary: applied.executionCard.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: applied.executionCard.metrics,
      undoAvailable: applied.executionCard.undoAvailable,
      undoHint: applied.executionCard.undoHint,
    };
  }

  if (toolName === 'apply_cad_equipment_placement') {
    const planCandidate = frozenArgs.frozenPlan ?? frozenArgs.plan ?? frozenArgs;
    const applied = applyCadEquipmentPlacementPlan(
      snapshot.scene,
      snapshot.history,
      planCandidate as never,
      { confirmationId, toolName },
    );
    if (applied.executionCard.ok) {
      getSceneViewportDiagnosticBridge()?.clearCadPlacementHighlight?.();
      adapter.commitSceneAndHistory({
        scene: applied.scene,
        history: applied.history,
        affectedEntityIds: [applied.rootFolderId, ...applied.createdEntityIds],
        logMessage: `[智能体 L2] ${applied.command.label}（共创建 ${applied.createdEntityIds.length} 个节点，可按 Ctrl+Z 撤销）`,
      });
    }
    return {
      ok: applied.executionCard.ok,
      title: applied.executionCard.title,
      summary: applied.executionCard.summary,
      affectedEntityIds: applied.createdEntityIds,
      metrics: applied.executionCard.metrics,
      undoAvailable: applied.executionCard.undoAvailable,
      undoHint: applied.executionCard.undoHint,
    };
  }

  if (
    toolName === MODEL_OPTIMIZATION_TOOL_NAMES.applyAction ||
    (toolName === 'apply_safe_optimization_action' &&
      MODEL_SAFE_ACTION_KINDS.has(frozenArgs.actionKind as ModelOptimizationSafeActionKind))
  ) {
    const req: ModelOptimizationActionRequest = {
      actionKind: frozenArgs.actionKind as ModelOptimizationSafeActionKind,
      targetEntityIds: extractStringArray(frozenArgs.targetEntityIds),
      ...(typeof frozenArgs.folderName === 'string' ? { folderName: frozenArgs.folderName } : {}),
    };
    const applied = applyModelOptimizationAction(snapshot.scene, snapshot.history, req);
    if (!applied.preview.valid) {
      return {
        ok: false,
        title: applied.preview.title,
        summary: applied.preview.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.preview.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.preview.title}（更新 ${applied.preview.affectedEntityIds.length} 项，支持 Ctrl+Z 撤销）`,
    });
    return {
      ok: true,
      title: applied.preview.title,
      summary: applied.preview.summary,
      affectedEntityIds: applied.preview.affectedEntityIds,
      metrics: [
        { label: '变更模型数', value: `${applied.preview.affectedEntityIds.length}` },
        ...(applied.preview.estimatedDrawCallReduction > 0
          ? [{ label: '预计减少批次', value: `${applied.preview.estimatedDrawCallReduction} DC` }]
          : []),
      ],
      undoAvailable: true,
      undoHint: '已记入 CommandHistory，按 Ctrl+Z 可一步撤销模型优化变更。',
    };
  }

  if (
    toolName === SCENE_OPTIMIZATION_TOOL_NAMES.applyAction ||
    (toolName === 'apply_safe_optimization_action' &&
      SCENE_SAFE_ACTION_KINDS.has(frozenArgs.actionKind as SceneOptimizationSafeActionKind))
  ) {
    const req: SceneOptimizationTuningRequest = {
      actionKind: frozenArgs.actionKind as SceneOptimizationSafeActionKind,
      ...(frozenArgs.targetShadowQuality === 'performance' ||
      frozenArgs.targetShadowQuality === 'balanced'
        ? { targetShadowQuality: frozenArgs.targetShadowQuality }
        : {}),
      ...(typeof frozenArgs.maxActiveSceneLights === 'number'
        ? { maxActiveSceneLights: frozenArgs.maxActiveSceneLights }
        : {}),
      ...(typeof frozenArgs.targetViewDistanceMeters === 'number'
        ? { targetViewDistanceMeters: frozenArgs.targetViewDistanceMeters }
        : {}),
      ...(typeof frozenArgs.skipSmallCastersMeters === 'number'
        ? { skipSmallCastersMeters: frozenArgs.skipSmallCastersMeters }
        : {}),
      ...(typeof frozenArgs.targetMaxScreenSpaceError === 'number'
        ? { targetMaxScreenSpaceError: frozenArgs.targetMaxScreenSpaceError }
        : {}),
      ...(typeof frozenArgs.targetMaxCacheMiB === 'number'
        ? { targetMaxCacheMiB: frozenArgs.targetMaxCacheMiB }
        : {}),
      ...(typeof frozenArgs.targetBasemapRadiusMeters === 'number'
        ? { targetBasemapRadiusMeters: frozenArgs.targetBasemapRadiusMeters }
        : {}),
      targetEntityIds: extractStringArray(frozenArgs.targetEntityIds),
    };
    const applied = applySceneOptimizationAction(snapshot.scene, snapshot.history, req);
    if (!applied.preview.valid) {
      return {
        ok: false,
        title: applied.preview.title,
        summary: applied.preview.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: req.targetEntityIds ? [...req.targetEntityIds] : undefined,
      logMessage: `[智能体 L2] ${applied.preview.title}（调整 ${applied.preview.fieldDiffs.length} 项配置，支持 Ctrl+Z 撤销）`,
    });
    return {
      ok: true,
      title: applied.preview.title,
      summary: applied.preview.summary,
      affectedEntityIds: req.targetEntityIds ? [...req.targetEntityIds] : [],
      metrics: [{ label: '修改配置项', value: `${applied.preview.fieldDiffs.length} 项` }],
      undoAvailable: true,
      undoHint: '仅修改合法持久化场景设置，按 Ctrl+Z 可一步无损回滚。',
    };
  }

  if (toolName === SPATIAL_ANOMALY_TOOL_NAMES.applyFix) {
    const liveTelemetry = getSceneViewportDiagnosticBridge()?.collectRuntimeTelemetry() ?? null;
    const applied = applySpatialAnomalyFix(
      snapshot.scene,
      snapshot.history,
      {
        fixKind: (frozenArgs.fixKind as SpatialAnomalyFixKind) ?? 'snap_and_dedupe_all',
        ...(typeof frozenArgs.groundYMeters === 'number'
          ? { groundYMeters: frozenArgs.groundYMeters }
          : {}),
        targetEntityIds: extractStringArray(frozenArgs.targetEntityIds),
      },
      liveTelemetry?.modelTelemetry ?? null,
    );
    if (!applied.ok) {
      return {
        ok: false,
        title: applied.title,
        summary: applied.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.summary}`,
    });
    return {
      ok: true,
      title: applied.title,
      summary: applied.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [{ label: '已处理空间实体', value: `${applied.affectedEntityIds.length}` }],
      undoAvailable: true,
      undoHint: '按 Ctrl+Z 可单步撤销贴地与重叠幽灵清理。',
    };
  }

  if (toolName === PARAMETRIC_ADJUSTMENT_TOOL_NAMES.apply) {
    let frozenBatch: unknown =
      frozenArgs.frozenBatch ?? frozenArgs.frozenAdjustments ?? null;
    if (!frozenBatch) {
      const requests = normalizeParametricRequests(frozenArgs);
      if (requests.length > 0) {
        const previewed = previewParametricAdjustments({
          scene: snapshot.scene,
          requests,
          selectedEntityIds: snapshot.hierarchySelectionIds,
          workbench,
        });
        frozenBatch = previewed.frozenBatch;
      }
    }
    const applied = applyParametricAdjustments({
      scene: snapshot.scene,
      history: snapshot.history,
      frozenBatch,
      workbench,
    });
    if (!applied.ok) {
      return {
        ok: false,
        title: '参数化调整未执行',
        summary: applied.errorMessage ?? '参数化调整校验未通过。',
        undoAvailable: false,
      };
    }
    if (applied.history !== snapshot.history) {
      adapter.commitSceneAndHistory({
        scene: applied.scene,
        history: applied.history,
        affectedEntityIds: applied.affectedEntityIds,
        logMessage: `[智能体 L2] 已应用 ${applied.appliedChangeCount} 项模型参数化调整（支持 Ctrl+Z 一步撤销）`,
      });
    }
    return {
      ok: true,
      title: '已完成模型参数化调整',
      summary: `已成功更新 ${applied.appliedChangeCount} 项参数（涉及 ${applied.affectedEntityIds.length} 个目标对象，符合米制契约）。`,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [
        { label: '已更新参数项', value: `${applied.appliedChangeCount}` },
        { label: '涉及目标对象', value: `${applied.affectedEntityIds.length}` },
      ],
      undoAvailable: applied.history !== snapshot.history || applied.workbenchUpdated,
      undoHint: '参数变更已写入 CommandHistory，可按 Ctrl+Z 单步撤销、Ctrl+Y 重做。',
    };
  }

  if (toolName === WORKBENCH_AUTHORING_TOOL_NAMES.applyPlan) {
    const applied = applyWorkbenchAuthoringPlan({
      frozenPlan: frozenArgs.frozenPlan ?? frozenArgs,
      workbench,
    });
    return {
      ok: applied.ok,
      title: applied.title,
      summary: applied.summary,
      metrics: applied.ok
        ? [
            { label: '写入参数数', value: `${applied.appliedParameterCount}` },
            { label: '写入几何规则数', value: `${applied.appliedRuleCount}` },
          ]
        : undefined,
      undoAvailable: applied.ok,
      undoHint: '在独立参数化工作台中按 Ctrl+Z 可一步撤销规则写入。',
    };
  }

  if (toolName === SMART_LAYOUT_TOOL_NAMES.applyPlan) {
    const applied = applySmartLayoutAndArray(
      snapshot.scene,
      snapshot.history,
      frozenArgs.frozenPlan ?? frozenArgs,
    );
    if (!applied.ok) {
      return {
        ok: false,
        title: applied.title,
        summary: applied.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.summary}`,
    });
    return {
      ok: true,
      title: applied.title,
      summary: applied.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [{ label: '涉及空间实体', value: `${applied.affectedEntityIds.length}` }],
      undoAvailable: true,
      undoHint: '已通过单条原子 Command 记入撤销栈，按 Ctrl+Z 可一键回滚。',
    };
  }

  if (toolName === TWIN_WIRING_TOOL_NAMES.apply) {
    const applied = applyTwinWiringPlan(
      snapshot.scene,
      snapshot.history,
      frozenArgs.frozenPlan ?? frozenArgs,
    );
    if (!applied.ok) {
      return {
        ok: false,
        title: applied.title,
        summary: applied.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.summary}`,
    });
    return {
      ok: true,
      title: applied.title,
      summary: applied.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [{ label: '已装配设备与组件', value: `${applied.affectedEntityIds.length}` }],
      undoAvailable: true,
      undoHint: '按 Ctrl+Z 可一步撤销全部产线遥测、巷道号与大屏特效装配。',
    };
  }

  if (toolName === SCENE_GIS_COPILOT_TOOL_NAMES.apply) {
    const applied = applySceneGisSetupPlan(
      snapshot.scene,
      snapshot.history,
      frozenArgs.frozenPlan ?? frozenArgs,
    );
    if (!applied.ok) {
      return {
        ok: false,
        title: applied.title,
        summary: applied.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.summary}`,
    });
    return {
      ok: true,
      title: applied.title,
      summary: applied.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [
        { label: '复合原子命令', value: '1 步（支持一次 Ctrl+Z 全回滚）' },
        ...(applied.affectedEntityIds.length > 0
          ? [{ label: '新增光墙围栏实体', value: `${applied.affectedEntityIds.length} 个` }]
          : []),
      ],
      undoAvailable: true,
      undoHint: '锚点/图层、真实太阳角与光墙实体已通过单条复合原子 Command 提交，按 Ctrl+Z 可一键全部撤销。',
    };
  }

  if (toolName === CINEMATICS_PATROL_TOOL_NAMES.apply) {
    const applied = applyCinematicsAndPatrolPlan(
      snapshot.scene,
      snapshot.history,
      frozenArgs.frozenPlan ?? frozenArgs,
    );
    if (!applied.ok) {
      return {
        ok: false,
        title: applied.title,
        summary: applied.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.summary}`,
    });
    return {
      ok: true,
      title: applied.title,
      summary: applied.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [{ label: '已更新节点', value: `${applied.affectedEntityIds.length}` }],
      undoAvailable: true,
      undoHint: '按 Ctrl+Z 可一步撤销区域视角、自动巡检与安全漫游出生点变更。',
    };
  }

  if (toolName === PUBLISH_READINESS_TOOL_NAMES.applyFixes) {
    const applied = applyBakeAndPublishFixes(snapshot.scene, snapshot.history, {
      fixKind: (frozenArgs.fixKind as PublishReadinessFixKind) ?? 'fix_all_publish_blockers',
    });
    if (!applied.ok) {
      return {
        ok: false,
        title: applied.title,
        summary: applied.summary,
        undoAvailable: false,
      };
    }
    adapter.commitSceneAndHistory({
      scene: applied.scene,
      history: applied.history,
      affectedEntityIds: applied.affectedEntityIds,
      logMessage: `[智能体 L2] ${applied.summary}`,
    });
    return {
      ok: true,
      title: applied.title,
      summary: applied.summary,
      affectedEntityIds: applied.affectedEntityIds,
      metrics: [{ label: '已修复实体', value: `${applied.affectedEntityIds.length}` }],
      undoAvailable: true,
      undoHint: '按 Ctrl+Z 可单步撤销光照动静分类、编码去重与 URL 脱敏修改。',
    };
  }

  return {
    ok: false,
    title: '未知受控写操作',
    summary: `未找到名为 ${toolName} 的 L2 受控写操作执行器。`,
    undoAvailable: false,
  };
}

/** 本地确定性副驾驶工作流执行器（供离线回退与单元测试直接调用，覆盖全部 10 大工作流）。 */
export async function runLocalFallbackCopilotWorkflow(
  input: {
    workflowId: EditorAgentCopilotWorkflowId;
    params?: Record<string, unknown>;
    sessionId: string;
  },
  adapter: EditorAgentHostAdapter = createDefaultEditorAgentHostAdapter(),
): Promise<{
  content: string;
  uiCards: EditorAgentUiCard[];
  pendingConfirmation?: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null;
}> {
  const invocationId = createId('local_wf');
  const params = input.params ?? {};

  const invoke = (toolName: string, args: Record<string, unknown> = params) =>
    invokeEditorAgentRendererTool(
      {
        invocationId,
        sessionId: input.sessionId,
        toolName,
        args,
      },
      adapter,
    );

  switch (input.workflowId) {
    case 'cad_env_build': {
      const res = await invoke('generate_cad_environment_plan');
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'cad_model_align': {
      const res = await invoke('preview_align_models_to_cad');
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'cad_equipment_place': {
      const res = await invoke('preview_cad_equipment_placement');
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'cad_warehouse_audit': {
      const res = await invoke('audit_warehouse_cad_scene');
      return {
        content: res.ok
          ? formatWarehouseCadAuditReportMarkdown(res.data, res.summary)
          : res.summary,
        uiCards: res.uiCards ?? [],
      };
    }
    case 'cad_fix_handoff_baffles': {
      const res = await invoke('preview_fix_handoff_baffles');
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'model_optimize': {
      const res = await invoke('audit_model_optimization');
      return { content: res.summary, uiCards: res.uiCards ?? [] };
    }
    case 'scene_optimize': {
      const res = await invoke('audit_scene_optimization');
      return { content: res.summary, uiCards: res.uiCards ?? [] };
    }
    case 'spatial_anomaly_audit': {
      const res = await invoke(SPATIAL_ANOMALY_TOOL_NAMES.audit);
      return { content: res.summary, uiCards: res.uiCards ?? [] };
    }
    case 'parametric_adjust': {
      const wb = resolveEffectiveWorkbench(adapter);
      if (wb?.getProject()) {
        const res = await invoke(WORKBENCH_AUTHORING_TOOL_NAMES.previewPlan);
        return {
          content: res.summary,
          uiCards: res.uiCards ?? [],
          pendingConfirmation: res.pendingConfirmation,
        };
      }
      const hasRequests =
        (Array.isArray(params.requests) && params.requests.length > 0) ||
        (Array.isArray(params.adjustments) && params.adjustments.length > 0);
      const res = await invoke(
        hasRequests
          ? PARAMETRIC_ADJUSTMENT_TOOL_NAMES.preview
          : PARAMETRIC_ADJUSTMENT_TOOL_NAMES.inspect,
      );
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'smart_layout_array': {
      const res = await invoke(SMART_LAYOUT_TOOL_NAMES.previewPlan);
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'twin_wiring_setup': {
      const res = await invoke(TWIN_WIRING_TOOL_NAMES.preview);
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'gis_scene_setup': {
      const res = await invoke(SCENE_GIS_COPILOT_TOOL_NAMES.preview);
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'cinematics_patrol_plan': {
      const res = await invoke(CINEMATICS_PATROL_TOOL_NAMES.preview);
      return {
        content: res.summary,
        uiCards: res.uiCards ?? [],
        pendingConfirmation: res.pendingConfirmation,
      };
    }
    case 'publish_readiness_audit': {
      const res = await invoke(PUBLISH_READINESS_TOOL_NAMES.audit);
      return { content: res.summary, uiCards: res.uiCards ?? [] };
    }
    case 'viewport_vision_diagnose': {
      const res = await invoke(VIEWPORT_VISION_TOOL_NAMES.captureAndDiagnose);
      return { content: res.summary, uiCards: res.uiCards ?? [] };
    }
  }
}

/**
 * 安装渲染侧智能体工具桥与 L2 执行器：
 * - 向 Electron 主进程注册全部渲染侧领域工具定义；
 * - 监听主进程发来的 `onRendererToolInvokeRequest` 并回传 `respondRendererToolInvoke`；
 * - 向 `editorAgentStore` 绑定无损 L2 预检器、`confirmToken` 执行器与本地回退工作流。
 */
export function installEditorAgentRendererTools(options?: {
  api?: EditorAgentApi | null;
  adapter?: EditorAgentHostAdapter;
}): () => void {
  const api = options?.api ?? getWindowEditorAgentApi();
  const adapter = options?.adapter ?? createDefaultEditorAgentHostAdapter();

  registerConfirmedL2Precheck((payload) => precheckConfirmedEditorAgentL2Tool(payload, adapter));
  registerConfirmedL2ToolExecutor((payload) =>
    executeConfirmedEditorAgentL2Tool(payload, adapter),
  );
  registerLocalFallbackWorkflowRunner((payload) =>
    runLocalFallbackCopilotWorkflow(payload, adapter),
  );

  let unsubInvoke: (() => void) | undefined;
  if (api) {
    void api
      .registerRendererTools({
        tools: [...EDITOR_AGENT_RENDERER_TOOL_DEFINITIONS],
      })
      .catch(() => false);

    unsubInvoke = api.onRendererToolInvokeRequest((req) => {
      void invokeEditorAgentRendererTool(req, adapter)
        .then((res) => api.respondRendererToolInvoke(res))
        .catch((error: unknown) =>
          api.respondRendererToolInvoke({
            invocationId: req.invocationId,
            ok: false,
            summary: error instanceof Error ? error.message : String(error),
            errorMessage: error instanceof Error ? error.message : String(error),
          }),
        );
    });
  }

  return () => {
    unsubInvoke?.();
    registerConfirmedL2Precheck(null);
    registerConfirmedL2ToolExecutor(null);
    registerLocalFallbackWorkflowRunner(null);
  };
}
