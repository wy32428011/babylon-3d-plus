import type {
  EditorAgentFeatureCode,
  EditorAgentToolDefinition,
  OptimizationFindingItem,
  OptimizationSafeActionDescriptor,
  OptimizationSeverity,
  SceneOptimizationReportCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import {
  cloneSceneGisConfig,
  normalizeSceneGisConfig,
} from '../../../../electron/shared/sceneGisContract.ts';
import {
  normalizeSceneAppearanceConfig,
  normalizeSceneLightingConfig,
  type SceneAppearanceConfig,
  type SceneLightingConfig,
} from '../../../../electron/shared/sceneLightingConfig.ts';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import type { Entity } from '../../model/Entity';
import { createEditModeModelThinInstancePlan } from '../../model/editModeModelThinInstances';
import { createEntityHierarchyStateMap } from '../../model/entityHierarchy';
import {
  getSceneSkyboxSettings,
  sanitizeSceneViewDistance,
  type SceneDocument,
  type SceneShadowQuality,
} from '../../model/SceneDocument';
import {
  hasModelDataDrivenMotionKey,
  isGeoTelemetryCoordinateMode,
  isSpecializedTelemetryDeviceType,
  normalizeTelemetryDeviceType,
} from '../../model/telemetryBinding';

export interface SceneSamplerTelemetryItem {
  materialName: string;
  requiredSamplers: number;
  limit: number;
  severity: 'near-limit' | 'over-limit';
}

export interface SceneGisTelemetrySnapshot {
  readonly enabled: boolean;
  readonly basemap?: {
    readonly visible?: boolean;
    readonly activeZoom?: number;
    readonly desiredTileCount?: number;
    readonly visibleTileCount?: number;
    readonly cachedTileCount?: number;
    readonly cachedBytes?: number;
    readonly failedTileCount?: number;
  };
  readonly tilesets?: {
    readonly layerCount?: number;
    readonly visibleLayerCount?: number;
    readonly totalTiles?: number;
    readonly loadedTiles?: number;
    readonly visibleTiles?: number;
    readonly cachedBytes?: number;
    readonly failedTileCount?: number;
  };
  readonly vectors?: {
    readonly layerCount?: number;
    readonly visibleLayerCount?: number;
    readonly totalPoints?: number;
    readonly totalLines?: number;
    readonly totalPolygons?: number;
  };
  readonly dynamicWorldExtentMeters?: number;
}

export interface SceneRuntimeTelemetrySnapshot {
  fps?: number | null;
  drawCalls?: number | null;
  activeMeshes?: number | null;
  totalMeshes?: number | null;
  totalVertices?: number | null;
  totalTriangles?: number | null;
  shadowMapBytes?: number | null;
  samplerDiagnostics?: readonly SceneSamplerTelemetryItem[];
  bakeStatus?: 'valid' | 'expired' | 'missing' | 'disabled';
  gis?: SceneGisTelemetrySnapshot | null;
}

export interface AuditSceneOptimizationOptions {
  scene: SceneDocument;
  runtimeTelemetry?: SceneRuntimeTelemetrySnapshot | null;
  reportId?: string;
}

export type SceneOptimizationSafeActionKind =
  | 'cap_shadow_budget'
  | 'disable_excess_scene_lights'
  | 'enable_warehouse_shadow_filters'
  | 'switch_to_warehouse_realtime_lighting'
  | 'trim_postprocess_and_view_distance'
  | 'pause_day_night_for_bake'
  | 'downgrade_iframe_screens_to_texture'
  | 'tune_gis_streaming_budget';

export interface SceneOptimizationTuningRequest {
  actionKind: SceneOptimizationSafeActionKind;
  targetShadowQuality?: 'performance' | 'balanced';
  maxActiveSceneLights?: number;
  targetViewDistanceMeters?: number;
  skipSmallCastersMeters?: number;
  targetEntityIds?: readonly string[];
  targetMaxScreenSpaceError?: number;
  targetMaxCacheMiB?: number;
  targetBasemapRadiusMeters?: number;
}

export interface SceneOptimizationFieldDiff {
  path: string;
  before: unknown;
  after: unknown;
}

export interface SceneOptimizationTuningPreview {
  valid: boolean;
  actionKind: SceneOptimizationSafeActionKind;
  title: string;
  summary: string;
  fieldDiffs: SceneOptimizationFieldDiff[];
  warnings: string[];
  frozenRequest: SceneOptimizationTuningRequest;
}

export interface SceneOptimizationAuditResult {
  card: SceneOptimizationReportCardPayload;
}

export const SCENE_OPTIMIZATION_TOOL_NAMES = {
  diagnose: 'diagnose_scene_optimization',
  previewAction: 'preview_scene_optimization_action',
  applyAction: 'apply_scene_optimization_action',
} as const;

/** 与 SceneShadowRuntime.SHADOW_QUALITY_CONFIG 严格对齐的原生阴影贴图尺寸预算。 */
const SHADOW_QUALITY_BUDGET: Record<
  SceneShadowQuality,
  { mapSize: number; directionalCascades: number }
> = {
  performance: { mapSize: 512, directionalCascades: 1 },
  balanced: { mapSize: 1024, directionalCascades: 1 },
  quality: { mapSize: 2048, directionalCascades: 3 },
};

const SEVERITY_ORDER: Record<OptimizationSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
  info: 3,
};

const MAX_RECOMMENDED_DYNAMIC_LIGHTS = 6;
const MAX_RECOMMENDED_SHADOW_CASTERS = 3;
const HIGH_SHADOW_BUDGET_PX = 16_777_216; // 例如超过 16M 阴影贴图像素（如 quality 3级联 + 局部多面投影）
const RECOMMENDED_MAX_VIEW_DISTANCE_METERS = 4000;
const EXCESSIVE_VIEW_DISTANCE_METERS = 10_000;

function createReportId(prefix: string): string {
  const randomPart = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${randomPart}`;
}

function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isEntityIntrinsicallyDynamic(entity: Entity): boolean {
  if (entity.components.lighting?.mobility === 'dynamic') return true;
  if (entity.components.lighting?.mobility === 'static') return false;
  if (entity.components.deviceSpawner || entity.components.paintingLineGenerator) return true;
  const modelAsset = entity.components.modelAsset;
  if (modelAsset) {
    if (hasModelDataDrivenMotionKey(modelAsset.dataDrivenConfig)) return true;
    const devType =
      modelAsset.dataDrivenConfig?.device.devType ??
      normalizeTelemetryDeviceType(modelAsset.deviceType);
    if (isSpecializedTelemetryDeviceType(devType)) return true;
  }
  const binding = entity.components.telemetryBinding;
  if (
    binding?.enabled &&
    (isSpecializedTelemetryDeviceType(binding.deviceType) ||
      isGeoTelemetryCoordinateMode(binding.coordinateMode))
  ) {
    return true;
  }
  return false;
}

function classifySceneEntityMobility(scene: SceneDocument): {
  staticEntities: number;
  dynamicEntities: number;
} {
  const dynamicMemo = new Map<string, boolean>();
  const visiting = new Set<string>();

  const checkDynamic = (entityId: string): boolean => {
    const cached = dynamicMemo.get(entityId);
    if (cached !== undefined) return cached;
    const entity = scene.entities[entityId];
    if (!entity) return false;
    if (visiting.has(entityId)) return false;
    visiting.add(entityId);

    // 真实动态祖先的约束始终有效（遵循 docs/hybrid-lighting.md：静态例外不能抵消父级运动）
    const parentIsDynamic = entity.parentId ? checkDynamic(entity.parentId) : false;
    const result = parentIsDynamic || isEntityIntrinsicallyDynamic(entity);
    visiting.delete(entityId);
    dynamicMemo.set(entityId, result);
    return result;
  };

  let staticEntities = 0;
  let dynamicEntities = 0;
  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    if (!entity || entity.isFolder) continue;
    const hasRenderableSurface = Boolean(
      entity.components.modelAsset || entity.components.meshRenderer,
    );
    if (!hasRenderableSurface && !entity.components.deviceSpawner && !entity.components.paintingLineGenerator) {
      continue;
    }
    if (checkDynamic(entityId)) {
      dynamicEntities += 1;
    } else {
      staticEntities += 1;
    }
  }

  if (scene.sceneSettings.environment && scene.sceneSettings.environment.visible !== false) {
    staticEntities += 1;
  }

  return { staticEntities, dynamicEntities };
}

/**
 * L0 全场景性能、光照阴影预算与混合烘焙诊断顾问。
 * 严格遵守项目红线：
 * 1. 绝不编造任何虚假“健康分”或伪造未测 FPS/显存；
 * 2. 绝不静默启用或写入默认关闭的运行时实验标志（readonlyGeometrySharing / sparseMatrixUploads / lightingGiBatching）；
 * 3. 所有 L2 调优补丁仅针对 SceneDocument 合法持久化字段，通过 CommandHistory 单步可撤销提交。
 */
export function auditSceneOptimization(
  options: AuditSceneOptimizationOptions,
): SceneOptimizationAuditResult {
  const { scene, runtimeTelemetry } = options;
  const lighting = normalizeSceneLightingConfig(scene.sceneSettings.lighting);
  const appearance = normalizeSceneAppearanceConfig(scene.sceneSettings.appearance);
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);
  const disabledLightSet = new Set(lighting.disabledLightIds);

  const findings: OptimizationFindingItem[] = [];
  const inEditorActions: OptimizationSafeActionDescriptor[] = [];
  const hybridLightingGuidance: string[] = [];
  const warnings: string[] = [];

  let totalEntities = 0;
  let modelEntities = 0;
  let meshEntities = 0;
  let locatorCount = 0;
  let spawnerCount = 0;
  let activePoiEffects = 0;
  let chartMarkerCount = 0;
  const iframeScreenEntities: Entity[] = [];
  let textureScreenCount = 0;
  let floatingBoardCount = 0;
  let totalFloatingBoardMaxIframes = 0;
  let hasActiveDayNightEffect = false;

  const activeSceneLightEntities: Entity[] = [];
  const activePointLights: Entity[] = [];
  const activeSpotLights: Entity[] = [];
  const activeDirectionalLights: Entity[] = [];
  const cameraEntitiesWithClipWarning: Entity[] = [];

  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    if (!entity) continue;
    if (!entity.isFolder) {
      totalEntities += 1;
    }

    const isVisible = hierarchyStates.get(entityId)?.visible !== false;
    if (entity.components.modelAsset) modelEntities += 1;
    if (entity.components.meshRenderer) meshEntities += 1;
    if (entity.components.locator) locatorCount += 1;
    if (entity.components.deviceSpawner || entity.components.paintingLineGenerator) {
      spawnerCount += 1;
    }

    if (isVisible && entity.components.poiEffect?.enabled) {
      activePoiEffects += 1;
      if (entity.components.poiEffect.effectKind === 'day-night') {
        hasActiveDayNightEffect = true;
      }
    }
    if (isVisible && entity.components.chartMarker) {
      chartMarkerCount += 1;
    }
    if (isVisible && entity.components.dataPlatformScreen) {
      if (entity.components.dataPlatformScreen.renderMode === 'iframe') {
        iframeScreenEntities.push(entity);
      } else {
        textureScreenCount += 1;
      }
    }
    if (isVisible && entity.components.deviceFloatingBoard?.enabled) {
      floatingBoardCount += 1;
      const mode = entity.components.deviceFloatingBoard.displayMode;
      if (mode === 'screen' || mode === 'hybrid') {
        totalFloatingBoardMaxIframes += entity.components.deviceFloatingBoard.maxActiveIframes;
      }
    }

    if (entity.components.camera) {
      const cam = entity.components.camera;
      if (cam.near <= 0 || cam.near < 0.05 || cam.far / Math.max(cam.near, 1e-6) > 50_000) {
        cameraEntitiesWithClipWarning.push(entity);
      }
    }

    const light = entity.components.light;
    if (light && isVisible && !disabledLightSet.has(entityId) && light.intensity > 0) {
      activeSceneLightEntities.push(entity);
      if (light.lightKind === 'point') activePointLights.push(entity);
      else if (light.lightKind === 'spot') activeSpotLights.push(entity);
      else if (light.lightKind === 'directional') activeDirectionalLights.push(entity);
    }
  }

  // 计算有效动态光源与实时阴影贴图预算
  const managedMainActive =
    lighting.main.source === 'managed' && lighting.main.enabled && lighting.main.intensity > 0;
  const fillLightActive = lighting.fill.intensity > 0;
  const effectiveSceneLights =
    lighting.main.source === 'managed'
      ? activeSceneLightEntities.filter((e) => e.components.light?.lightKind !== 'directional')
      : activeSceneLightEntities;

  const dynamicLights =
    (managedMainActive ? 1 : 0) +
    (fillLightActive ? 1 : 0) +
    effectiveSceneLights.length;

  const shadowBudgetSpec = SHADOW_QUALITY_BUDGET[lighting.shadows.quality];
  let shadowCastingLights = 0;
  let totalShadowMapBudgetPx = 0;

  if (lighting.shadows.enabled) {
    if (managedMainActive) {
      shadowCastingLights += 1;
      totalShadowMapBudgetPx +=
        shadowBudgetSpec.mapSize *
        shadowBudgetSpec.mapSize *
        shadowBudgetSpec.directionalCascades;
    } else if (lighting.main.source === 'scene') {
      for (let i = 0; i < activeDirectionalLights.length; i += 1) {
        shadowCastingLights += 1;
        totalShadowMapBudgetPx +=
          shadowBudgetSpec.mapSize *
          shadowBudgetSpec.mapSize *
          shadowBudgetSpec.directionalCascades;
      }
    }
    // 点光源在 Babylon 原生投影中每个包含 6 张立方体面贴图；聚光灯包含 1 张；半球光与矩形面光原生不生成实时阴影
    for (let i = 0; i < activePointLights.length; i += 1) {
      shadowCastingLights += 1;
      totalShadowMapBudgetPx += 6 * shadowBudgetSpec.mapSize * shadowBudgetSpec.mapSize;
    }
    for (let i = 0; i < activeSpotLights.length; i += 1) {
      shadowCastingLights += 1;
      totalShadowMapBudgetPx += shadowBudgetSpec.mapSize * shadowBudgetSpec.mapSize;
    }
  }

  const { staticEntities, dynamicEntities } = classifySceneEntityMobility(scene);

  const postProcessActiveCount =
    (appearance.bloomEnabled ? 1 : 0) +
    (appearance.bloomEnabled && appearance.bloomMsaaEnabled ? 1 : 0) +
    (appearance.ssaoMode ? 1 : 0) +
    (appearance.toneMappingEnabled ? 1 : 0) +
    (appearance.fogEnabled ? 1 : 0) +
    (appearance.glowIntensity > 0 ? 1 : 0);

  const viewportScreenActive = scene.sceneSettings.viewportScreen ? 1 : 0;
  const markerAndOverlayCount =
    activePoiEffects +
    chartMarkerCount +
    iframeScreenEntities.length +
    textureScreenCount +
    floatingBoardCount +
    viewportScreenActive;

  const writeFeatures: EditorAgentFeatureCode[] = ['agent.optimize', 'agent.tools.write'];

  // 1. 运行时 FPS / DrawCalls / 采样器实测遥测告警（仅在提供真实遥测时输出）
  if (
    typeof runtimeTelemetry?.fps === 'number' &&
    Number.isFinite(runtimeTelemetry.fps) &&
    runtimeTelemetry.fps < 30
  ) {
    findings.push({
      id: 'runtime_low_fps',
      severity: runtimeTelemetry.fps < 20 ? 'high' : 'medium',
      category: '实时帧率与绘制吞吐',
      targetEntityIds: [],
      targetLabel: '当前运行视口',
      detail: `视口实时采样帧率为 ${roundTo(runtimeTelemetry.fps, 1)} FPS${typeof runtimeTelemetry.drawCalls === 'number' ? `，单帧 Draw Calls 达 ${runtimeTelemetry.drawCalls}` : ''}。`,
      metricText: `${roundTo(runtimeTelemetry.fps, 1)} FPS${typeof runtimeTelemetry.drawCalls === 'number' ? ` / ${runtimeTelemetry.drawCalls} Draw Calls` : ''}`,
      recommendation:
        '优先收敛实时多光源阴影预算、开启仓储分层阴影过滤，并对重复静态模型执行 ThinInstance 合批归一。',
      actionKind: 'in_editor_safe',
    });
  } else if (
    typeof runtimeTelemetry?.drawCalls === 'number' &&
    Number.isFinite(runtimeTelemetry.drawCalls) &&
    runtimeTelemetry.drawCalls > 1500
  ) {
    findings.push({
      id: 'runtime_high_draw_calls',
      severity: runtimeTelemetry.drawCalls > 3000 ? 'high' : 'medium',
      category: 'Draw Call 提交密度',
      targetEntityIds: [],
      targetLabel: '全场景绘制队列',
      detail: `当前单帧 Draw Calls 达到 ${runtimeTelemetry.drawCalls}${typeof runtimeTelemetry.activeMeshes === 'number' ? `（激活网格 ${runtimeTelemetry.activeMeshes} 个）` : ''}，CPU 渲染状态切换开销较高。`,
      metricText: `${runtimeTelemetry.drawCalls} Draw Calls`,
      recommendation:
        '结合「模型优化方案诊断」归一重复静态模型合批，收敛相机远裁剪距离并减少实时级联/点光源多遍阴影绘制。',
      actionKind: 'in_editor_safe',
    });
  }

  // 检查未持久化的模型薄实例收益空间
  const thinPlan = createEditModeModelThinInstancePlan(scene);
  let unpersistedThinCount = 0;
  for (const entityId of scene.entityIds) {
    const currentSource = scene.entities[entityId]?.components.modelArrayInstance?.sourceEntityId;
    const plannedSource = thinPlan.entities[entityId]?.components.modelArrayInstance?.sourceEntityId;
    if (plannedSource && currentSource !== plannedSource) {
      unpersistedThinCount += 1;
    }
  }
  if (unpersistedThinCount > 0) {
    findings.push({
      id: 'scene_thin_instance_gap',
      severity: unpersistedThinCount >= 10 ? 'medium' : 'low',
      category: '静态与参数化模型合批分布',
      targetEntityIds: [],
      targetLabel: `${thinPlan.groupCount} 组合批候选`,
      detail: `场景内有 ${unpersistedThinCount} 个重复模型实体满足编辑态合批条件但尚未持久化 modelArrayInstance 引用。`,
      metricText: `${unpersistedThinCount} 个待归一实例`,
      recommendation: '可在「模型优化方案诊断」中一键执行重复模型 ThinInstance 合批归一。',
      actionKind: 'in_editor_safe',
    });
  }

  // 2. 动态光源与采样器上限审计
  const hasSamplerOverLimit = (runtimeTelemetry?.samplerDiagnostics?.length ?? 0) > 0;
  if (dynamicLights > MAX_RECOMMENDED_DYNAMIC_LIGHTS || hasSamplerOverLimit) {
    const localLights = [...activePointLights, ...activeSpotLights];
    const excessLights = localLights.slice(Math.max(0, MAX_RECOMMENDED_DYNAMIC_LIGHTS - 2));
    findings.push({
      id: 'excess_dynamic_lights',
      severity: hasSamplerOverLimit || dynamicLights > 8 ? 'high' : 'medium',
      category: '动态光源与材质采样器预算',
      targetEntityIds: excessLights.map((item) => item.id),
      targetLabel: `${dynamicLights} 盏活动光源`,
      detail: hasSamplerOverLimit
        ? `材质采样器接近或超出 WebGL 硬件纹理单元上限（涉及 ${runtimeTelemetry!.samplerDiagnostics!.map((s) => s.materialName).join('、')}），过多活动局部灯会导致 Shader 编译失败或丢光。`
        : `场景同时参与照明的活动光源达 ${dynamicLights} 盏（含 ${activePointLights.length} 盏点光源、${activeSpotLights.length} 盏聚光灯），易触发 PBRMaterial 同时受光与纹理采样器上限。`,
      metricText: `${dynamicLights} 盏活动光源`,
      recommendation:
        '通过 `sceneSettings.lighting.disabledLightIds` 停用次要装饰局部灯（保留实体对象可见性与发光外观，不删除业务实体），或将固定环境照明交由离线 GI 烘焙处理。',
      actionKind: excessLights.length > 0 ? 'in_editor_safe' : 'asset_pipeline',
    });

    if (excessLights.length > 0) {
      inEditorActions.push({
        actionId: 'action_disable_excess_scene_lights',
        title: '限制超额局部灯参与实时照明',
        summary: `将 ${excessLights.length} 盏超出同时受光预算的局部灯加入 disabledLightIds（不删除实体、不改变业务可见性，支持 Ctrl+Z 单步撤销）。`,
        toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
        requiredFeatures: writeFeatures,
        args: {
          actionKind: 'disable_excess_scene_lights',
          maxActiveSceneLights: 4,
          targetEntityIds: excessLights.map((item) => item.id),
        },
        targetCount: excessLights.length,
      });
    }
  }

  // 3. 实时阴影生成器与分辨率预算审计
  if (
    lighting.shadows.enabled &&
    (shadowCastingLights > MAX_RECOMMENDED_SHADOW_CASTERS ||
      totalShadowMapBudgetPx > HIGH_SHADOW_BUDGET_PX ||
      (lighting.shadows.quality === 'quality' && activePointLights.length > 0))
  ) {
    const budgetMp = roundTo(totalShadowMapBudgetPx / 1_000_000, 2);
    findings.push({
      id: 'shadow_map_budget_overrun',
      severity:
        totalShadowMapBudgetPx > HIGH_SHADOW_BUDGET_PX || activePointLights.length >= 2
          ? 'high'
          : 'medium',
      category: '实时阴影贴图分辨率预算',
      targetEntityIds: [...activePointLights, ...activeSpotLights].map((item) => item.id),
      targetLabel: `${shadowCastingLights} 盏实时投影光源 (${lighting.shadows.quality})`,
      detail: `当前开启 ${lighting.shadows.quality} 档阴影（单面 ${shadowBudgetSpec.mapSize}²${lighting.shadows.quality === 'quality' ? '，主方向光 3 级联 CascadedShadowGenerator' : ''}${activePointLights.length > 0 ? `，${activePointLights.length} 盏点光源各渲染 6 个 Cube 面` : ''}），实时阴影贴图总预算达 ${budgetMp} MP。`,
      metricText: `${shadowCastingLights} 盏投影灯 / ${budgetMp} MP 阴影预算`,
      recommendation:
        '将阴影档位从 quality 调整为 balanced（1024² 单张阴影图 + 静态整图缓存复用），或停用非关键点光源实时投影。',
      actionKind: 'in_editor_safe',
    });

    inEditorActions.push({
      actionId: 'action_cap_shadow_budget',
      title: '收敛实时阴影质量档位与覆盖范围',
      summary: `将阴影档位调整为 balanced (1024² + 原生静态整图刷新复用) 并约束方向光阴影距离上限（支持 Ctrl+Z 单步撤销）。`,
      toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'cap_shadow_budget',
        targetShadowQuality: 'balanced',
      },
      targetCount: 1,
    });
  }

  // 4. 混合光照、Blender/Cycles 烘焙与智慧仓储实时光影策略审计
  const isWarehouseLikeScene =
    dynamicEntities >= 2 || spawnerCount > 0 || locatorCount >= 2 || modelEntities >= 15;
  const missingWarehouseFilters =
    lighting.shadows.enabled &&
    isWarehouseLikeScene &&
    (lighting.shadows.managementMode !== 'automatic' ||
      !lighting.shadows.skipGeneratedCargoCasters ||
      !lighting.shadows.skipSmallCastersMeters);

  if (lighting.bake.enabled && lighting.allowDayNightCycle && hasActiveDayNightEffect) {
    findings.push({
      id: 'bake_day_night_conflict',
      severity: 'high',
      category: '混合光照烘焙输入稳定性',
      targetEntityIds: [],
      targetLabel: '昼夜循环与间接光烘焙',
      detail:
        '场景同时开启了间接光烘焙（bake.enabled）、允许昼夜循环（allowDayNightCycle）与活动的昼夜切换特效；动态变化的灯光会导致静态 GI 输入签名失配。',
      metricText: 'bake.enabled + allowDayNightCycle 冲突',
      recommendation:
        '按《混合光照指南》，开始烘焙前须先关闭 `allowDayNightCycle` 并应用配置，系统不会静默冻结业务周期伪造稳定输入。',
      actionKind: 'in_editor_safe',
    });

    inEditorActions.push({
      actionId: 'action_pause_day_night_for_bake',
      title: '关闭昼夜循环光照接管以稳定烘焙输入',
      summary: '将 sceneSettings.lighting.allowDayNightCycle 设为 false，确保 Blender/Cycles 烘焙照明输入固定（支持 Ctrl+Z 单步撤销）。',
      toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'pause_day_night_for_bake',
      },
      targetCount: 1,
    });
  }

  const skybox = getSceneSkyboxSettings(scene);
  if (
    lighting.bake.enabled &&
    skybox?.sourceAvailable === false &&
    lighting.environment?.source !== 'sandbox' &&
    lighting.environmentIntensity > 0
  ) {
    findings.push({
      id: 'bake_skybox_source_unavailable',
      severity: 'high',
      category: '天空盒烘焙源资产可用性',
      targetEntityIds: [],
      targetLabel: 'DIST 运行态天空盒',
      detail:
        '当前天空盒标记为 `sourceAvailable: false`（仅含预过滤运行态 ENV，缺少 HDR/EXR 原始图），而环境照明来源仍指向场景天空盒，重新触发 Cycles 烘焙将直接报错。',
      metricText: 'sourceAvailable = false',
      recommendation:
        '请在原始 SOURCE 工程中执行离线烘焙，或在光照管理器中将「环境照明来源」切换为内置标准/仓储预过滤环境。',
      actionKind: 'asset_pipeline',
    });
  }

  if (
    lighting.bake.enabled &&
    (!lighting.result || runtimeTelemetry?.bakeStatus === 'missing' || runtimeTelemetry?.bakeStatus === 'expired')
  ) {
    const isExpired = Boolean(lighting.result) || runtimeTelemetry?.bakeStatus === 'expired';
    findings.push({
      id: 'bake_missing_or_expired',
      severity: isExpired ? 'medium' : 'low',
      category: '混合光照烘焙与仓储实时光影选型',
      targetEntityIds: [],
      targetLabel: '场景光照配置',
      detail: isExpired
        ? '当前场景关联的 Blender/Cycles 静态间接光（GI）结果已过期，静态表面暂未反映最新几何或灯光输入。'
        : isWarehouseLikeScene
          ? `当前场景包含 ${dynamicEntities} 个动态设备/产生器与 ${locatorCount} 个货格线框，启用了 bake.enabled 但尚未生成烘焙产物。对于货架密集、AGV/堆垛机高频运动的仓储场景，纯实时光影方案更高效且零 Blender 依赖。`
          : '场景开启了间接光烘焙开关（bake.enabled），但尚未生成离线 GI 图集与光照探针资产。',
      metricText: isExpired ? 'GI 状态：已过期' : 'GI 状态：未烘焙',
      recommendation: isWarehouseLikeScene
        ? '推荐一键切换为「智慧仓储零 Blender 实时光影方案」（关闭离线烘焙，开启分层阴影过滤、跳过动态生成货物/细小零件投影与半分辨率 SSAO2）；若需展厅级静态间接光，请在光照与烘焙管理器中配置 Blender 4+ 执行烘焙。'
        : '打开工具栏「光照与烘焙管理器」执行烘焙前检查并启动本机 Blender 4+ / Cycles 烘焙，或切换为实时光影模式。',
      actionKind: isWarehouseLikeScene && !isExpired ? 'in_editor_safe' : 'asset_pipeline',
    });

    if (isWarehouseLikeScene && !isExpired) {
      inEditorActions.push({
        actionId: 'action_switch_to_warehouse_realtime_lighting',
        title: '应用智慧仓储实时光影与分层阴影过滤',
        summary:
          '关闭未生成的离线烘焙开关，启用自动分层阴影过滤（跳过细小件 <0.8m 与动态生成货物投影、排除建筑外壳遮挡、开启移动底盘软影）及半分辨率 SSAO2（支持 Ctrl+Z 单步撤销）。',
        toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
        requiredFeatures: writeFeatures,
        args: {
          actionKind: 'switch_to_warehouse_realtime_lighting',
          skipSmallCastersMeters: 0.8,
        },
        targetCount: 1,
      });
    }
  } else if (missingWarehouseFilters) {
    findings.push({
      id: 'warehouse_shadow_filters_disabled',
      severity: 'medium',
      category: '仓储分层阴影投射过滤',
      targetEntityIds: [],
      targetLabel: '场景自动阴影策略',
      detail:
        '当前密集模型/仓储设备场景开启了实时阴影，但未启用细小零件过滤与动态货物投影跳过，运行期海量托盘与立库细件将逐帧重绘阴影贴图。',
      metricText: `${modelEntities} 模型 / ${spawnerCount} 产生器 / ${locatorCount} 货格`,
      recommendation:
        '开启自动阴影管理下的 `skipGeneratedCargoCasters`、`skipSmallCastersMeters: 0.8` 与 `excludeEnvironmentShellCasters`。',
      actionKind: 'in_editor_safe',
    });

    inEditorActions.push({
      actionId: 'action_enable_warehouse_shadow_filters',
      title: '启用仓储细小件与动态货物阴影过滤',
      summary:
        '开启 automatic 阴影过滤（忽略 <0.8m 细小静态件及运行期动态生成货箱投影，排除厂房外壳屋顶遮挡，支持 Ctrl+Z 单步撤销）。',
      toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'enable_warehouse_shadow_filters',
        skipSmallCastersMeters: 0.8,
      },
      targetCount: 1,
    });
  }

  // 5. 后处理、POI 特效、悬浮看板、IFrame 大屏与相机远裁剪面审计（启用 GIS 时大视距由 gisCameraAdaptation 动态托管，豁免室内 4000m 视距裁剪告警）
  const gisConfig = normalizeSceneGisConfig(scene.sceneSettings.gis);
  const gisEnabled = gisConfig?.enabled === true;
  const viewDistance = scene.sceneSettings.camera.viewDistance;
  const heavyPostProcess =
    (appearance.bloomEnabled && appearance.bloomMsaaEnabled === true) ||
    appearance.ssaoMode === 'high';
  const excessiveViewDistance = !gisEnabled && viewDistance >= EXCESSIVE_VIEW_DISTANCE_METERS;

  if (heavyPostProcess || excessiveViewDistance) {
    findings.push({
      id: 'postprocess_and_clip_plane',
      severity: heavyPostProcess && excessiveViewDistance ? 'high' : 'medium',
      category: '后处理管线与相机裁剪视距',
      targetEntityIds: [],
      targetLabel: '场景外观与相机设置',
      detail: [
        heavyPostProcess
          ? `当前启用了高开销后处理（${appearance.bloomMsaaEnabled ? 'Bloom 4x MSAA 离屏抗锯齿' : ''}${appearance.bloomMsaaEnabled && appearance.ssaoMode === 'high' ? ' + ' : ''}${appearance.ssaoMode === 'high' ? '全分辨率高精度 SSAO2' : ''}）`
          : '',
        excessiveViewDistance
          ? `相机可视距离（viewDistance）设为 ${viewDistance} m，过大的远裁剪面会稀释深度缓冲精度并阻止远景网格裁剪`
          : '',
      ]
        .filter(Boolean)
        .join('；') + '。',
      metricText: `后处理 ${postProcessActiveCount} 项 / 视距 ${viewDistance} m`,
      recommendation: gisEnabled
        ? '关闭 Bloom 离屏 MSAA（保留默认 FXAA）并将 SSAO2 调整为半分辨率 balanced 档（GIS 大视距继续由 gisCameraAdaptation 动态自适应托管）。'
        : '关闭 Bloom 离屏 MSAA（保留默认 FXAA）、将 SSAO2 调整为半分辨率 balanced 档，并将室内/园区相机视距收敛至 3000–5000 m。',
      actionKind: 'in_editor_safe',
    });

    inEditorActions.push({
      actionId: 'action_trim_postprocess_and_view_distance',
      title: gisEnabled ? '优化重型离屏后处理采样' : '优化离屏后处理采样与相机远裁剪视距',
      summary: gisEnabled
        ? '收敛重型离屏后处理（关闭 Bloom MSAA，SSAO2 降至 balanced，保留 GIS 动态大视距不变，支持 Ctrl+Z 单步撤销）。'
        : `收敛重型离屏后处理（关闭 Bloom MSAA，SSAO2 降至 balanced）并将过大的相机可视距离收敛至 ${RECOMMENDED_MAX_VIEW_DISTANCE_METERS} m（支持 Ctrl+Z 单步撤销）。`,
      toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'trim_postprocess_and_view_distance',
        ...(gisEnabled ? {} : { targetViewDistanceMeters: RECOMMENDED_MAX_VIEW_DISTANCE_METERS }),
      },
      targetCount: 1,
    });
  }

  // 5.5 GIS 瓦片底图与 3D Tiles 倾斜摄影流式预算与运行态健康诊断
  if (gisEnabled && gisConfig) {
    const visibleTilesets = gisConfig.tilesetLayers.filter((l) => l.visible);
    const lowSseLayers = visibleTilesets.filter((l) => l.maxScreenSpaceError < 8);
    const highCacheLayers = visibleTilesets.filter((l) => l.maxCacheMiB > 512);
    const totalConfiguredCacheMiB = visibleTilesets.reduce((s, l) => s + l.maxCacheMiB, 0);
    const oversizedBasemapRadius =
      gisConfig.basemap.visible && gisConfig.basemap.radiusMeters > 20_000;

    const rtGis = runtimeTelemetry?.gis?.enabled ? runtimeTelemetry.gis : null;
    const rtTilesetCachedMiB = rtGis?.tilesets?.cachedBytes
      ? roundTo(rtGis.tilesets.cachedBytes / (1024 * 1024), 1)
      : null;
    const rtBasemapCachedMiB = rtGis?.basemap?.cachedBytes
      ? roundTo(rtGis.basemap.cachedBytes / (1024 * 1024), 1)
      : null;
    const rtFailedBasemapTiles = rtGis?.basemap?.failedTileCount ?? 0;
    const rtFailedTilesetTiles = rtGis?.tilesets?.failedTileCount ?? 0;
    const totalFailedTiles = rtFailedBasemapTiles + rtFailedTilesetTiles;
    const runtimeCacheHigh =
      (rtTilesetCachedMiB !== null &&
        totalConfiguredCacheMiB > 0 &&
        rtTilesetCachedMiB >= Math.max(384, totalConfiguredCacheMiB * 0.9)) ||
      (rtBasemapCachedMiB !== null && rtBasemapCachedMiB >= 220);

    const canTuneGisConfig =
      lowSseLayers.length > 0 ||
      highCacheLayers.length > 0 ||
      totalConfiguredCacheMiB > 1024 ||
      oversizedBasemapRadius;

    if (canTuneGisConfig || runtimeCacheHigh) {
      const detailParts: string[] = [];
      if (lowSseLayers.length > 0) {
        detailParts.push(
          `${lowSseLayers.length} 个 3D Tiles 图层的最大屏幕空间误差过低（SSE < 8：${lowSseLayers.map((l) => `${l.name}=${l.maxScreenSpaceError}`).join('、')}），迫使远景提前加载海量精细叶子 B3DM 瓦片`,
        );
      }
      if (highCacheLayers.length > 0 || totalConfiguredCacheMiB > 1024) {
        detailParts.push(
          `可见 3D Tiles 显存缓存上限偏高（累计 ${totalConfiguredCacheMiB} MiB）`,
        );
      }
      if (oversizedBasemapRadius) {
        detailParts.push(
          `瓦片底图覆盖半径达 ${gisConfig.basemap.radiusMeters} m（> 20 km）`,
        );
      }
      if (runtimeCacheHigh) {
        detailParts.push(
          `视口实时 GIS 缓存占用较高（${[
            rtBasemapCachedMiB !== null ? `底图 ${rtBasemapCachedMiB} MiB` : '',
            rtTilesetCachedMiB !== null ? `倾斜摄影 ${rtTilesetCachedMiB} MiB` : '',
          ]
            .filter(Boolean)
            .join('，')}）`,
        );
      }

      findings.push({
        id: 'gis_streaming_budget_overrun',
        severity: lowSseLayers.some((l) => l.maxScreenSpaceError <= 4) ? 'high' : 'medium',
        category: 'GIS 3D Tiles 与瓦片流式显存预算',
        targetEntityIds: [],
        targetLabel: `GIS 实景图层（3D Tiles ${visibleTilesets.length} 层）`,
        detail: `${detailParts.join('；')}。`,
        metricText: [
          lowSseLayers.length > 0 ? `低 SSE ${lowSseLayers.length} 层` : '',
          `缓存预算 ${totalConfiguredCacheMiB} MiB`,
          rtTilesetCachedMiB !== null ? `实测 ${rtTilesetCachedMiB} MiB` : '',
        ]
          .filter(Boolean)
          .join(' / '),
        recommendation:
          '建议将 3D Tiles 最大屏幕空间误差（maxScreenSpaceError）收敛至 16、单层缓存上限控制在 256–384 MiB，并将园区底图覆盖半径控制在 5000–15000 m。',
        actionKind: canTuneGisConfig ? 'in_editor_safe' : 'asset_pipeline',
      });

      if (canTuneGisConfig) {
        inEditorActions.push({
          actionId: 'action_tune_gis_streaming_budget',
          title: '收敛 GIS 3D Tiles 屏幕空间误差与流式缓存预算',
          summary:
            '将过低的 3D Tiles maxScreenSpaceError 提升至 16、单层超高缓存收敛至 384 MiB 并限制超大底图半径至 <=15km（原地热更新零重下，支持 Ctrl+Z 单步撤销）。',
          toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
          requiredFeatures: writeFeatures,
          args: {
            actionKind: 'tune_gis_streaming_budget',
            targetMaxScreenSpaceError: 16,
            targetMaxCacheMiB: 384,
            targetBasemapRadiusMeters: 15_000,
          },
          targetCount: Math.max(1, lowSseLayers.length + highCacheLayers.length),
        });
      }
    }

    if (totalFailedTiles > 0) {
      findings.push({
        id: 'gis_failed_tiles_accumulation',
        severity: totalFailedTiles >= 12 ? 'medium' : 'low',
        category: 'GIS 瓦片网络/离线流式加载健康度',
        targetEntityIds: [],
        targetLabel: '当前运行态 GIS 图源',
        detail: `视口实时监测到 GIS 失败瓦片堆积共 ${totalFailedTiles} 块（底图失败 ${rtFailedBasemapTiles} 块，3D Tiles 失败 ${rtFailedTilesetTiles} 块），已进入退避冷却队列。`,
        metricText: `失败瓦片 ${totalFailedTiles} 块`,
        recommendation:
          '请核查底图 maxZoom 是否超出离线包实际最大层级、天地图 tk 或内网中台图源连通性，恢复后可在「场景设置 → 地理与 GIS」点击一键重试失败瓦片。',
        actionKind: 'asset_pipeline',
      });
    }
  }

  if (cameraEntitiesWithClipWarning.length > 0) {
    findings.push({
      id: 'camera_entity_clip_ratio',
      severity: 'low',
      category: '相机实体近远裁剪面精度',
      targetEntityIds: cameraEntitiesWithClipWarning.map((item) => item.id),
      targetLabel: `${cameraEntitiesWithClipWarning.length} 个相机组件实体`,
      detail:
        '部分相机组件的 near 过小（<0.05m）或 far/near 比值超过 50,000，在 24-bit 深度缓冲下易产生远景共面闪烁（Z-fighting）。',
      metricText: `${cameraEntitiesWithClipWarning.length} 个相机实体`,
      recommendation: '建议将相机组件 near 设为 >= 0.1 m，并将 far 控制在实际园区对角线范围内。',
      actionKind: 'asset_pipeline',
    });
  }

  if (iframeScreenEntities.length > 2) {
    findings.push({
      id: 'excess_iframe_screens',
      severity: iframeScreenEntities.length >= 5 ? 'high' : 'medium',
      category: '3D 场景内嵌大屏与悬浮覆盖层',
      targetEntityIds: iframeScreenEntities.map((item) => item.id),
      targetLabel: `${iframeScreenEntities.length} 个 IFrame 实时大屏实体`,
      detail: `场景中同时存在 ${iframeScreenEntities.length} 个采用 \`renderMode: "iframe"\` 的数据中台大屏实体，多浏览器子帧 DOM/ECharts 并发重绘会抢占主线程帧预算。`,
      metricText: `${iframeScreenEntities.length} 个活跃 IFrame 大屏`,
      recommendation:
        '将次要展示大屏切换为 `renderMode: "texture"` 纹理缩略图降级模式，仅对核心交互大屏保留 IFrame。',
      actionKind: 'in_editor_safe',
    });

    inEditorActions.push({
      actionId: 'action_downgrade_iframe_screens',
      title: '将次要场景内嵌大屏降级为轻量纹理模式',
      summary: `保留前 2 个交互大屏，将其余 ${iframeScreenEntities.length - 2} 个内嵌大屏切换为 texture 渲染模式（支持 Ctrl+Z 单步撤销）。`,
      toolName: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
      requiredFeatures: writeFeatures,
      args: {
        actionKind: 'downgrade_iframe_screens_to_texture',
        targetEntityIds: iframeScreenEntities.slice(2).map((item) => item.id),
      },
      targetCount: iframeScreenEntities.length - 2,
    });
  }

  if (activePoiEffects > 20 || totalFloatingBoardMaxIframes > 6) {
    findings.push({
      id: 'high_overlay_effect_density',
      severity: 'medium',
      category: 'POI 特效与设备跟随立标密度',
      targetEntityIds: [],
      targetLabel: `${activePoiEffects} 个特效 / ${floatingBoardCount} 条跟随立标规则`,
      detail: `当前启用了 ${activePoiEffects} 个动态 POI 特效与 ${floatingBoardCount} 条设备跟随立标规则（累计最大并发弹窗 IFrame 上限 ${totalFloatingBoardMaxIframes}）。`,
      metricText: `${markerAndOverlayCount} 个叠加层与特效`,
      recommendation:
        '控制同屏常驻粒子/扫光特效密度，在设备跟随立标中优先选用 `card` 轻量指标卡或点击按需弹窗（`click-popup`），收敛 `lodFarMeters`。',
      actionKind: 'asset_pipeline',
    });
  }

  // 天空盒与 IBL 环境检查
  if (!skybox && !lighting.environment) {
    findings.push({
      id: 'missing_ibl_environment',
      severity: 'info',
      category: '天空盒与 PBR 环境反射 (IBL)',
      targetEntityIds: [],
      targetLabel: '场景环境照明',
      detail:
        '当前既未配置场景天空盒，也未显式指定内置预过滤环境（sandbox / warehouse），PBR 金属材质可能缺少高光环境反射层次。',
      recommendation:
        '可在场景属性中选择「明亮洁净仓 / 科技暗黑大屏 / Babylon 默认」内置离线预过滤 `.env` 环境贴图。',
      actionKind: 'asset_pipeline',
    });
  }

  // 严格遵循 docs/hybrid-lighting.md 与 docs/babylon-model-runtime-optimization.md 的权威指导说明
  hybridLightingGuidance.push(
    '直接光、金属高光与实时投影统一使用 Babylon 原生光源及 ShadowGenerator / CascadedShadowGenerator；半球光与矩形面光保留原生边界，不伪造实时投影。',
  );
  if (isWarehouseLikeScene) {
    hybridLightingGuidance.push(
      '高动态仓储立库场景（密集货架 + AGV/堆垛机/穿梭车）优先推荐零 Blender 实时光影（分层阴影过滤 + 半分辨率 SSAO2 + 移动底盘软影），避免海量横梁展开光照 UV 触发图集预算上限。',
    );
  } else {
    hybridLightingGuidance.push(
      '固定厂房展厅场景可通过「光照与烘焙管理器」调用本机 Blender 4+ / Cycles 离线生成静态间接漫反射图集与光照探针，Viewer 直接消费成品资产无需安装 Blender。',
    );
  }
  hybridLightingGuidance.push(
    '工程红线保护：`readonlyGeometrySharing`、`sparseMatrixUploads`、`lightingGiBatching` 等默认关闭的运行时实验开关仅用于会话级 A/B 对照，智能体绝不静默启用或写入 `.scene.json`。',
  );

  if (lighting.bake.enabled && lighting.bake.atlasSize === 4096 && lighting.bake.texelsPerMeter > 64) {
    warnings.push(
      `当前烘焙参数设置了 4096 图集与 ${lighting.bake.texelsPerMeter} px/m 高采样密度，请注意核对 ${lighting.bake.maxTextureMiB} MiB 贴图预算上限。`,
    );
  }

  findings.sort((left, right) => {
    const diff = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    return diff !== 0 ? diff : left.id.localeCompare(right.id);
  });

  const highCount = findings.filter((item) => item.severity === 'high').length;
  const mediumCount = findings.filter((item) => item.severity === 'medium').length;
  const summary =
    findings.length === 0
      ? `已完成全场景审计（${totalEntities} 个实体、${dynamicLights} 盏活动光源、${shadowCastingLights} 盏投影光源），当前光影、后处理与视图预算配置均衡。`
      : `已完成全场景审计（${totalEntities} 个实体、${modelEntities} 个模型、${dynamicLights} 盏活动光源），检出 ${findings.length} 项优化建议（高优 ${highCount} 项、中优 ${mediumCount} 项），提供 ${inEditorActions.length} 项可单步撤销的场景配置调优动作。`;

  const card: SceneOptimizationReportCardPayload = {
    cardType: 'scene_optimization_report',
    reportId: options.reportId ?? createReportId('scene_opt'),
    title: '全场景渲染与光影优化方案诊断报告',
    summary,
    metrics: {
      totalEntities,
      modelEntities,
      meshEntities,
      dynamicLights,
      shadowCastingLights,
      totalShadowMapBudgetPx,
      staticEntities,
      dynamicEntities,
      postProcessActiveCount,
      markerAndOverlayCount,
      fps: runtimeTelemetry?.fps ?? null,
      drawCalls: runtimeTelemetry?.drawCalls ?? null,
      activeMeshes: runtimeTelemetry?.activeMeshes ?? null,
    },
    findings,
    hybridLightingGuidance,
    inEditorActions,
    ...(warnings.length > 0 ? { warnings } : {}),
  };

  return { card };
}

function computeSceneOptimizationMutation(
  scene: SceneDocument,
  request: SceneOptimizationTuningRequest,
): {
  nextScene: SceneDocument;
  fieldDiffs: SceneOptimizationFieldDiff[];
  warnings: string[];
  title: string;
} {
  const currentLighting = normalizeSceneLightingConfig(scene.sceneSettings.lighting);
  const currentAppearance = normalizeSceneAppearanceConfig(scene.sceneSettings.appearance);
  const fieldDiffs: SceneOptimizationFieldDiff[] = [];
  const warnings: string[] = [];

  if (request.actionKind === 'cap_shadow_budget') {
    const targetQuality = request.targetShadowQuality ?? 'balanced';
    let changed = false;
    const nextShadows: SceneLightingConfig['shadows'] = { ...currentLighting.shadows };

    if (currentLighting.shadows.quality === 'quality') {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.quality',
        before: currentLighting.shadows.quality,
        after: targetQuality,
      });
      nextShadows.quality = targetQuality;
      changed = true;
    } else if (
      currentLighting.shadows.quality === 'balanced' &&
      targetQuality === 'performance'
    ) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.quality',
        before: currentLighting.shadows.quality,
        after: 'performance',
      });
      nextShadows.quality = 'performance';
      changed = true;
    }

    if (currentLighting.shadows.distanceMeters > 240) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.distanceMeters',
        before: currentLighting.shadows.distanceMeters,
        after: 180,
      });
      nextShadows.distanceMeters = 180;
      changed = true;
    }

    if (!changed) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title: '收敛实时阴影质量档位与覆盖范围',
      };
    }

    const nextLighting = normalizeSceneLightingConfig({
      ...currentLighting,
      shadows: nextShadows,
    });
    return {
      nextScene: {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          lighting: nextLighting,
        },
      },
      fieldDiffs,
      warnings,
      title: '收敛实时阴影质量档位与覆盖范围',
    };
  }

  if (request.actionKind === 'disable_excess_scene_lights') {
    const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);
    const existingDisabled = new Set(currentLighting.disabledLightIds);
    const candidateIds: string[] = [];

    if (request.targetEntityIds && request.targetEntityIds.length > 0) {
      for (const id of request.targetEntityIds) {
        const entity = scene.entities[id];
        if (entity?.components.light && !existingDisabled.has(id)) {
          candidateIds.push(id);
        }
      }
    } else {
      const keepLimit = Math.max(1, Math.trunc(request.maxActiveSceneLights ?? 4));
      const activeLocalLights: string[] = [];
      for (const id of scene.entityIds) {
        const entity = scene.entities[id];
        const light = entity?.components.light;
        if (
          !entity ||
          !light ||
          existingDisabled.has(id) ||
          hierarchyStates.get(id)?.visible === false ||
          light.intensity <= 0
        ) {
          continue;
        }
        if (light.lightKind === 'point' || light.lightKind === 'spot') {
          activeLocalLights.push(id);
        }
      }
      candidateIds.push(...activeLocalLights.slice(keepLimit));
    }

    if (candidateIds.length === 0) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title: '限制超额局部灯参与实时照明',
      };
    }

    const nextDisabledIds = [...currentLighting.disabledLightIds, ...candidateIds];
    const nextLighting = normalizeSceneLightingConfig({
      ...currentLighting,
      disabledLightIds: nextDisabledIds,
    });
    fieldDiffs.push({
      path: 'sceneSettings.lighting.disabledLightIds',
      before: currentLighting.disabledLightIds,
      after: nextLighting.disabledLightIds,
    });

    return {
      nextScene: {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          lighting: nextLighting,
        },
      },
      fieldDiffs,
      warnings,
      title: '限制超额局部灯参与实时照明',
    };
  }

  if (
    request.actionKind === 'enable_warehouse_shadow_filters' ||
    request.actionKind === 'switch_to_warehouse_realtime_lighting'
  ) {
    const threshold = Math.max(0.1, Math.min(10, request.skipSmallCastersMeters ?? 0.8));
    const nextShadows: SceneLightingConfig['shadows'] = {
      ...currentLighting.shadows,
      enabled: true,
      managementMode: 'automatic',
      skipSmallCastersMeters: threshold,
      skipGeneratedCargoCasters: true,
      excludeEnvironmentShellCasters: true,
      respectEntityShadowOverrides: true,
      mobileBlobShadows: true,
    };

    const nextBake =
      request.actionKind === 'switch_to_warehouse_realtime_lighting'
        ? { ...currentLighting.bake, enabled: false }
        : currentLighting.bake;

    const nextAppearanceRaw: SceneAppearanceConfig =
      request.actionKind === 'switch_to_warehouse_realtime_lighting' && !currentAppearance.ssaoMode
        ? { ...currentAppearance, ssaoMode: 'balanced' }
        : currentAppearance;

    const nextLighting = normalizeSceneLightingConfig({
      ...currentLighting,
      shadows: nextShadows,
      bake: nextBake,
    });
    const nextAppearance = normalizeSceneAppearanceConfig(nextAppearanceRaw);

    if (currentLighting.bake.enabled !== nextLighting.bake.enabled) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.bake.enabled',
        before: currentLighting.bake.enabled,
        after: nextLighting.bake.enabled,
      });
    }
    if (currentLighting.shadows.managementMode !== nextLighting.shadows.managementMode) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.managementMode',
        before: currentLighting.shadows.managementMode ?? 'rules',
        after: nextLighting.shadows.managementMode,
      });
    }
    if (
      currentLighting.shadows.skipSmallCastersMeters !==
      nextLighting.shadows.skipSmallCastersMeters
    ) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.skipSmallCastersMeters',
        before: currentLighting.shadows.skipSmallCastersMeters ?? null,
        after: nextLighting.shadows.skipSmallCastersMeters,
      });
    }
    if (
      currentLighting.shadows.skipGeneratedCargoCasters !==
      nextLighting.shadows.skipGeneratedCargoCasters
    ) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.skipGeneratedCargoCasters',
        before: currentLighting.shadows.skipGeneratedCargoCasters ?? false,
        after: true,
      });
    }
    if (
      currentLighting.shadows.excludeEnvironmentShellCasters !==
      nextLighting.shadows.excludeEnvironmentShellCasters
    ) {
      fieldDiffs.push({
        path: 'sceneSettings.lighting.shadows.excludeEnvironmentShellCasters',
        before: currentLighting.shadows.excludeEnvironmentShellCasters ?? false,
        after: true,
      });
    }
    if (currentAppearance.ssaoMode !== nextAppearance.ssaoMode) {
      fieldDiffs.push({
        path: 'sceneSettings.appearance.ssaoMode',
        before: currentAppearance.ssaoMode ?? 'off',
        after: nextAppearance.ssaoMode ?? 'off',
      });
    }

    if (fieldDiffs.length === 0) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title:
          request.actionKind === 'switch_to_warehouse_realtime_lighting'
            ? '应用智慧仓储实时光影与分层阴影过滤'
            : '启用仓储细小件与动态货物阴影过滤',
      };
    }

    return {
      nextScene: {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          lighting: nextLighting,
          appearance: nextAppearance,
        },
      },
      fieldDiffs,
      warnings,
      title:
        request.actionKind === 'switch_to_warehouse_realtime_lighting'
          ? '应用智慧仓储实时光影与分层阴影过滤'
          : '启用仓储细小件与动态货物阴影过滤',
    };
  }

  if (request.actionKind === 'pause_day_night_for_bake') {
    if (!currentLighting.allowDayNightCycle) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title: '关闭昼夜循环光照接管以稳定烘焙输入',
      };
    }
    const nextLighting = normalizeSceneLightingConfig({
      ...currentLighting,
      allowDayNightCycle: false,
    });
    fieldDiffs.push({
      path: 'sceneSettings.lighting.allowDayNightCycle',
      before: true,
      after: false,
    });
    return {
      nextScene: {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          lighting: nextLighting,
        },
      },
      fieldDiffs,
      warnings,
      title: '关闭昼夜循环光照接管以稳定烘焙输入',
    };
  }

  if (request.actionKind === 'trim_postprocess_and_view_distance') {
    const rawAppearance: Record<string, unknown> = { ...currentAppearance };
    if (currentAppearance.bloomMsaaEnabled === true) {
      rawAppearance.bloomMsaaEnabled = false;
      fieldDiffs.push({
        path: 'sceneSettings.appearance.bloomMsaaEnabled',
        before: true,
        after: false,
      });
    }
    if (currentAppearance.ssaoMode === 'high') {
      rawAppearance.ssaoMode = 'balanced';
      fieldDiffs.push({
        path: 'sceneSettings.appearance.ssaoMode',
        before: 'high',
        after: 'balanced',
      });
    }

    const gisActive = scene.sceneSettings.gis?.enabled === true;
    let nextCamera = scene.sceneSettings.camera;
    if (!gisActive || request.targetViewDistanceMeters !== undefined) {
      const targetDistance = sanitizeSceneViewDistance(
        request.targetViewDistanceMeters ?? RECOMMENDED_MAX_VIEW_DISTANCE_METERS,
      );
      if (scene.sceneSettings.camera.viewDistance > targetDistance) {
        fieldDiffs.push({
          path: 'sceneSettings.camera.viewDistance',
          before: scene.sceneSettings.camera.viewDistance,
          after: targetDistance,
        });
        nextCamera = {
          ...scene.sceneSettings.camera,
          viewDistance: targetDistance,
        };
      }
    }

    if (fieldDiffs.length === 0) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title: '优化离屏后处理采样与相机远裁剪视距',
      };
    }

    return {
      nextScene: {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          appearance: normalizeSceneAppearanceConfig(rawAppearance),
          camera: nextCamera,
        },
      },
      fieldDiffs,
      warnings,
      title: '优化离屏后处理采样与相机远裁剪视距',
    };
  }

  if (request.actionKind === 'tune_gis_streaming_budget') {
    const currentGis = normalizeSceneGisConfig(scene.sceneSettings.gis);
    if (!currentGis || !currentGis.enabled) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title: '收敛 GIS 3D Tiles 屏幕空间误差与流式缓存预算',
      };
    }

    const nextGis = cloneSceneGisConfig(currentGis)!;
    const targetSse = Math.max(8, Math.min(64, Math.round(request.targetMaxScreenSpaceError ?? 16)));
    const targetCacheMiB = Math.max(64, Math.min(1024, Math.round(request.targetMaxCacheMiB ?? 384)));
    const targetRadius = Math.max(
      1000,
      Math.min(30_000, Math.round(request.targetBasemapRadiusMeters ?? 15_000)),
    );

    nextGis.tilesetLayers = nextGis.tilesetLayers.map((layer, idx) => {
      if (!layer.visible) return layer;
      let updated = layer;
      if (updated.maxScreenSpaceError < 8 && updated.maxScreenSpaceError < targetSse) {
        fieldDiffs.push({
          path: `sceneSettings.gis.tilesetLayers[${idx}].maxScreenSpaceError`,
          before: updated.maxScreenSpaceError,
          after: targetSse,
        });
        updated = { ...updated, maxScreenSpaceError: targetSse };
      }
      if (updated.maxCacheMiB > 512 && updated.maxCacheMiB > targetCacheMiB) {
        fieldDiffs.push({
          path: `sceneSettings.gis.tilesetLayers[${idx}].maxCacheMiB`,
          before: updated.maxCacheMiB,
          after: targetCacheMiB,
        });
        updated = { ...updated, maxCacheMiB: targetCacheMiB };
      }
      return updated;
    });

    // 若多层累计缓存 > 1024 MiB 且单层尚未触发 > 512，按单层 targetCacheMiB 适度收敛超过 targetCacheMiB 的可见层
    const visibleTotalAfter = nextGis.tilesetLayers
      .filter((l) => l.visible)
      .reduce((s, l) => s + l.maxCacheMiB, 0);
    if (visibleTotalAfter > 1024) {
      nextGis.tilesetLayers = nextGis.tilesetLayers.map((layer, idx) => {
        if (!layer.visible || layer.maxCacheMiB <= targetCacheMiB) return layer;
        fieldDiffs.push({
          path: `sceneSettings.gis.tilesetLayers[${idx}].maxCacheMiB`,
          before: layer.maxCacheMiB,
          after: targetCacheMiB,
        });
        return { ...layer, maxCacheMiB: targetCacheMiB };
      });
    }

    if (nextGis.basemap.visible && nextGis.basemap.radiusMeters > 20_000 && nextGis.basemap.radiusMeters > targetRadius) {
      fieldDiffs.push({
        path: 'sceneSettings.gis.basemap.radiusMeters',
        before: nextGis.basemap.radiusMeters,
        after: targetRadius,
      });
      nextGis.basemap = {
        ...nextGis.basemap,
        radiusMeters: targetRadius,
      };
    }

    if (fieldDiffs.length === 0) {
      return {
        nextScene: scene,
        fieldDiffs,
        warnings,
        title: '收敛 GIS 3D Tiles 屏幕空间误差与流式缓存预算',
      };
    }

    return {
      nextScene: {
        ...scene,
        sceneSettings: {
          ...scene.sceneSettings,
          gis: nextGis,
        },
      },
      fieldDiffs,
      warnings,
      title: '收敛 GIS 3D Tiles 屏幕空间误差与流式缓存预算',
    };
  }

  // downgrade_iframe_screens_to_texture
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);
  const targetSet =
    request.targetEntityIds && request.targetEntityIds.length > 0
      ? new Set(request.targetEntityIds)
      : null;

  const entities: Record<string, Entity> = { ...scene.entities };
  let iframeSeen = 0;

  for (const entityId of scene.entityIds) {
    const entity = scene.entities[entityId];
    const screen = entity?.components.dataPlatformScreen;
    if (!entity || !screen || screen.renderMode !== 'iframe') continue;
    iframeSeen += 1;

    const shouldDowngrade = targetSet ? targetSet.has(entityId) : iframeSeen > 2;
    if (!shouldDowngrade) continue;
    if (hierarchyStates.get(entityId)?.locked === true) {
      warnings.push(`跳过已锁定大屏实体：${entity.name}`);
      continue;
    }

    entities[entityId] = {
      ...entity,
      components: {
        ...entity.components,
        dataPlatformScreen: {
          ...screen,
          renderMode: 'texture',
        },
      },
    };
    fieldDiffs.push({
      path: `entities.${entityId}.components.dataPlatformScreen.renderMode`,
      before: 'iframe',
      after: 'texture',
    });
  }

  return {
    nextScene: fieldDiffs.length > 0 ? { ...scene, entities } : scene,
    fieldDiffs,
    warnings,
    title: '将次要场景内嵌大屏降级为轻量纹理模式',
  };
}

/**
 * L1 零修改预览场景优化调优补丁（绝不触碰任何默认关闭的运行时实验开关）。
 */
export function previewSceneOptimizationAction(
  scene: SceneDocument,
  request: SceneOptimizationTuningRequest,
): SceneOptimizationTuningPreview {
  const result = computeSceneOptimizationMutation(scene, request);
  const valid = result.fieldDiffs.length > 0;
  const frozenRequest: SceneOptimizationTuningRequest = {
    actionKind: request.actionKind,
    ...(request.targetShadowQuality ? { targetShadowQuality: request.targetShadowQuality } : {}),
    ...(request.maxActiveSceneLights !== undefined
      ? { maxActiveSceneLights: request.maxActiveSceneLights }
      : {}),
    ...(request.targetViewDistanceMeters !== undefined
      ? { targetViewDistanceMeters: request.targetViewDistanceMeters }
      : {}),
    ...(request.skipSmallCastersMeters !== undefined
      ? { skipSmallCastersMeters: request.skipSmallCastersMeters }
      : {}),
    ...(request.targetEntityIds ? { targetEntityIds: [...request.targetEntityIds] } : {}),
    ...(request.targetMaxScreenSpaceError !== undefined
      ? { targetMaxScreenSpaceError: request.targetMaxScreenSpaceError }
      : {}),
    ...(request.targetMaxCacheMiB !== undefined
      ? { targetMaxCacheMiB: request.targetMaxCacheMiB }
      : {}),
    ...(request.targetBasemapRadiusMeters !== undefined
      ? { targetBasemapRadiusMeters: request.targetBasemapRadiusMeters }
      : {}),
  };

  return {
    valid,
    actionKind: request.actionKind,
    title: result.title,
    summary: valid
      ? `将安全调整 ${result.fieldDiffs.length} 项持久化场景设置，支持 Ctrl+Z 单步无损撤销。`
      : '当前场景设置已处于目标优化状态，无需额外改动。',
    fieldDiffs: result.fieldDiffs,
    warnings: result.warnings,
    frozenRequest,
  };
}

/**
 * 构造单步可撤销的场景优化调优 Command（仅改写 SceneDocument 正式合法字段）。
 */
export function createSceneOptimizationCommand(
  request: SceneOptimizationTuningRequest,
): Command {
  const recorder = createSceneUndoRecorder();
  const labelMap: Record<SceneOptimizationSafeActionKind, string> = {
    cap_shadow_budget: '智能体优化：收敛实时阴影预算',
    disable_excess_scene_lights: '智能体优化：停用超额局部灯实时照明',
    enable_warehouse_shadow_filters: '智能体优化：启用仓储分层阴影过滤',
    switch_to_warehouse_realtime_lighting: '智能体优化：应用智慧仓储实时光影',
    trim_postprocess_and_view_distance: '智能体优化：优化后处理与相机视距',
    pause_day_night_for_bake: '智能体优化：关闭昼夜光照接管',
    downgrade_iframe_screens_to_texture: '智能体优化：内嵌大屏降级纹理渲染',
    tune_gis_streaming_budget: '智能体优化：收敛 GIS 流式瓦片与显存预算',
  };

  return {
    label: labelMap[request.actionKind],
    execute: (currentScene) => {
      const result = computeSceneOptimizationMutation(currentScene, request);
      recorder.capture(currentScene, result.nextScene);
      return result.nextScene;
    },
    undo: recorder.undo,
  };
}

/**
 * L2 执行经用户 confirmToken 确认的场景优化配置补丁，写入 CommandHistory。
 */
export function applySceneOptimizationAction(
  scene: SceneDocument,
  history: CommandHistory,
  request: SceneOptimizationTuningRequest,
): CommandResult & { preview: SceneOptimizationTuningPreview } {
  const preview = previewSceneOptimizationAction(scene, request);
  if (!preview.valid) {
    return { scene, history, preview };
  }
  const command = createSceneOptimizationCommand(preview.frozenRequest);
  const executed = executeCommand(scene, history, command);
  return {
    ...executed,
    preview,
  };
}

export const SCENE_OPTIMIZATION_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: SCENE_OPTIMIZATION_TOOL_NAMES.diagnose,
    title: '场景优化方案诊断',
    description:
      '审计全场景实体/模型分布、动态光源与实时 ShadowGenerator/CascadedShadowGenerator 阴影贴图预算、动静光照分类、Blender/Cycles 混合烘焙与仓储实时光影策略、后处理/特效/大屏开销及相机裁剪面，输出结构化报告卡片。',
    riskTier: 'L0',
    requiredFeatures: ['agent.optimize'],
    parametersSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
  {
    name: SCENE_OPTIMIZATION_TOOL_NAMES.previewAction,
    title: '预览场景优化调优补丁',
    description:
      '零修改预览针对 SceneDocument 合法光影/阴影/后处理/视距字段的优化补丁（绝不启用默认关闭的运行时实验开关）。',
    riskTier: 'L1',
    requiredFeatures: ['agent.optimize'],
    parametersSchema: {
      type: 'object',
      properties: {
        actionKind: {
          type: 'string',
          enum: [
            'cap_shadow_budget',
            'disable_excess_scene_lights',
            'enable_warehouse_shadow_filters',
            'switch_to_warehouse_realtime_lighting',
            'trim_postprocess_and_view_distance',
            'pause_day_night_for_bake',
            'downgrade_iframe_screens_to_texture',
            'tune_gis_streaming_budget',
          ],
        },
        targetShadowQuality: {
          type: 'string',
          enum: ['performance', 'balanced'],
        },
        maxActiveSceneLights: {
          type: 'number',
        },
        targetViewDistanceMeters: {
          type: 'number',
        },
        skipSmallCastersMeters: {
          type: 'number',
        },
        targetMaxScreenSpaceError: {
          type: 'number',
        },
        targetMaxCacheMiB: {
          type: 'number',
        },
        targetBasemapRadiusMeters: {
          type: 'number',
        },
        targetEntityIds: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      required: ['actionKind'],
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
  {
    name: SCENE_OPTIMIZATION_TOOL_NAMES.applyAction,
    title: '应用场景优化调优补丁',
    description:
      '在用户二次确认后，通过 CommandHistory 原子提交合法 SceneDocument 优化配置，支持 Ctrl+Z 单步撤销。',
    riskTier: 'L2',
    requiredFeatures: ['agent.optimize', 'agent.tools.write'],
    parametersSchema: {
      type: 'object',
      properties: {
        actionKind: {
          type: 'string',
          enum: [
            'cap_shadow_budget',
            'disable_excess_scene_lights',
            'enable_warehouse_shadow_filters',
            'switch_to_warehouse_realtime_lighting',
            'trim_postprocess_and_view_distance',
            'pause_day_night_for_bake',
            'downgrade_iframe_screens_to_texture',
            'tune_gis_streaming_budget',
          ],
        },
        targetShadowQuality: {
          type: 'string',
          enum: ['performance', 'balanced'],
        },
        maxActiveSceneLights: {
          type: 'number',
        },
        targetViewDistanceMeters: {
          type: 'number',
        },
        skipSmallCastersMeters: {
          type: 'number',
        },
        targetMaxScreenSpaceError: {
          type: 'number',
        },
        targetMaxCacheMiB: {
          type: 'number',
        },
        targetBasemapRadiusMeters: {
          type: 'number',
        },
        targetEntityIds: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      required: ['actionKind'],
      additionalProperties: false,
    },
    executesIn: 'renderer',
  },
];
