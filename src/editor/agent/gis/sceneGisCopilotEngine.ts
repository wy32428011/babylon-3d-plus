import {
  computeSolarAngles,
  convertGeoCrs,
  geoToLocalMeters,
  localMetersToGeo,
  type GeoCoordinateSystem,
} from '../../../../electron/shared/geoTransform.ts';
import type {
  EditorAgentToolDefinition,
  GisSetupCoordinateConversionItem,
  GisSetupLayerActionItem,
  GisSetupPreviewCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import type {
  GisPlatformProjectGeoDTO,
  GisPublicLayerOptionDTO,
} from '../../../../electron/shared/gisPlatformLayerContract.ts';
import {
  cloneSceneGisConfig,
  createDefaultSceneGisConfig,
  DEFAULT_GIS_VECTOR_LAYER_STYLE,
  GIS_MAX_TILESET_LAYERS,
  GIS_MAX_VECTOR_LAYERS,
  normalizeGisGeoAnchor,
  normalizeSceneGisConfig,
  resolveSceneGisConfig,
  sanitizeGisUrl,
  type GisBasemapFilterPreset,
  type GisCoordinateSystem,
  type GisCutoutPoint2D,
  type GisGeoAnchor,
  type GisTilesetLayerConfig,
  type GisVectorLayerConfig,
  type GisVectorPolygonMode,
  type SceneGisConfig,
} from '../../../../electron/shared/sceneGisContract.ts';
import { createId } from '../../../shared/ids.ts';
import type { Command } from '../../commands/Command.ts';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory.ts';
import {
  createLightWallFencesFromGisCommand,
  syncSceneGisSolarAnglesCommand,
  updateSceneGisCommand,
} from '../../commands/sceneGisCommands.ts';
import type { Entity } from '../../model/Entity.ts';
import { sanitizeLightWallFence } from '../../model/lightWallFence.ts';
import { createPoiEffectEntity, type SceneDocument } from '../../model/SceneDocument.ts';
import {
  extractGeoJsonPolygonsForLightWallFence,
  type ExtractedGeoJsonFencePolygon,
} from '../../model/sceneGisFenceExtract.ts';
import {
  applyPlatformLayerOptionToSceneGis,
  classifyPlatformGisLayerType,
  resolvePlatformBasemapTemplateUrl,
} from '../../model/sceneGisPlatformLayers.ts';
import { GIS_BASEMAP_PRESETS } from '../../model/sceneGisPresets.ts';
import { isGeoTelemetryCoordinateMode } from '../../model/telemetryBinding.ts';
import type { ModelRuntimeTelemetrySnapshot } from '../diagnostics/modelOptimizationAdvisor.ts';

export const SCENE_GIS_COPILOT_TOOL_NAMES = {
  inspect: 'inspect_scene_gis_and_platform_layers',
  preview: 'preview_scene_gis_setup_plan',
  apply: 'apply_scene_gis_setup_plan',
} as const;

export interface GisEnvironmentBoundsLike {
  readonly minimum: { readonly x: number; readonly y: number; readonly z: number };
  readonly maximum: { readonly x: number; readonly y: number; readonly z: number };
}

export interface PlatformGisCatalogSnapshot {
  readonly baseUrl: string;
  readonly projectId: string | null;
  readonly layers: readonly GisPublicLayerOptionDTO[];
  readonly projectGeo?: GisPlatformProjectGeoDTO | null;
  readonly errorMessage?: string | null;
}

export type SceneGisFootprintSource =
  | 'environment_bounds'
  | 'cad_footprint'
  | 'static_building_models'
  | 'none';

export interface SceneGisFootprintResolution {
  readonly source: SceneGisFootprintSource;
  readonly label: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly widthMeters: number;
  readonly depthMeters: number;
  readonly groundYMeters: number;
  readonly polygon: GisCutoutPoint2D[] | null;
}

export interface SceneGisInspectionReport {
  readonly hasExplicitGisConfig: boolean;
  readonly enabled: boolean;
  readonly anchor: GisGeoAnchor;
  readonly basemap: {
    readonly visible: boolean;
    readonly providerKind: string;
    readonly presetId: string | null;
    readonly crs: GisCoordinateSystem;
    readonly hasPublishedUrlTemplate: boolean;
    readonly cutoutPolygonCount: number;
  };
  readonly tilesetLayerCount: number;
  readonly localTilesetMissingPublishedUrlCount: number;
  readonly vectorLayerCount: number;
  readonly crsConsistency: {
    readonly anchorCrs: GisCoordinateSystem;
    readonly basemapCrs: GisCoordinateSystem;
    readonly vectorCrsMismatches: string[];
    readonly autoReprojected: boolean;
    readonly note: string;
  };
  readonly footprint: SceneGisFootprintResolution;
  readonly outdoorGps: {
    readonly geoModelEntityIds: string[];
    readonly geoSpawnerEntityIds: string[];
    readonly geofenceAlarmEntityIds: string[];
    readonly activeLightWallFenceCount: number;
    readonly activeVectorGeofenceLayerCount: number;
    readonly hasGeofenceCoverage: boolean;
  };
  readonly platform: {
    readonly connected: boolean;
    readonly baseUrl: string | null;
    readonly projectId: string | null;
    readonly projectGeo: GisPlatformProjectGeoDTO | null;
    readonly availableLayers: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly kind: 'basemap' | 'tileset' | 'geojson';
      readonly layerType: string;
      readonly crs: GisCoordinateSystem;
      readonly tmsFlipY: boolean;
      readonly publicUrl: string;
    }>;
    readonly statusNote: string;
  };
}

export interface GisCoordinateConvertRequestItem {
  readonly label?: string;
  readonly longitude?: number;
  readonly latitude?: number;
  readonly altitudeMeters?: number;
  readonly crs?: GeoCoordinateSystem;
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
}

export interface PreviewSceneGisSetupPlanOptions {
  readonly scene: SceneDocument;
  readonly environmentBounds?: GisEnvironmentBoundsLike | null;
  readonly modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  readonly platformCatalog?: PlatformGisCatalogSnapshot | null;
  readonly geoJsonTextsByUrl?: Readonly<Record<string, string>>;
  readonly enabled?: boolean;
  readonly anchor?: Partial<GisGeoAnchor>;
  readonly syncPlatformProjectGeo?: boolean;
  readonly basemapPresetId?: string;
  readonly basemapUrlTemplate?: string;
  readonly publishedBasemapUrlTemplate?: string;
  readonly basemapFilterPreset?: GisBasemapFilterPreset;
  readonly basemapRadiusMeters?: number;
  readonly platformLayerIds?: readonly string[];
  readonly autoAttachPlatformLayers?: boolean;
  readonly tilesetUrl?: string;
  readonly tilesetName?: string;
  readonly publishedTilesetUrl?: string;
  readonly geoJsonUrl?: string;
  readonly geoJsonName?: string;
  readonly inlineGeoJson?: string;
  readonly vectorPolygonMode?: GisVectorPolygonMode;
  readonly autoGenerateCutout?: boolean;
  readonly cutoutPaddingMeters?: number;
  readonly autoFlattenTilesets?: boolean;
  readonly flattenElevationMeters?: number;
  readonly syncSolarAngles?: boolean;
  readonly solarDateTimeIso?: string;
  readonly extractFencesFromGeoJson?: boolean;
  readonly fenceGeoJsonText?: string;
  readonly fenceHeightMeters?: number;
  readonly fenceColor?: string;
  readonly fenceOpacity?: number;
  readonly pointsToConvert?: readonly GisCoordinateConvertRequestItem[];
  readonly promptHint?: string;
}

export interface FrozenGisFenceEntitySpec {
  readonly id: string;
  readonly name: string;
  readonly center: { readonly x: number; readonly z: number };
  readonly elevation: number;
  readonly height: number;
  readonly color: string;
  readonly opacity: number;
  readonly points: readonly { readonly x: number; readonly z: number }[];
}

export interface FrozenGisSetupPlan {
  readonly schema: 'zending.editor-agent.gis-setup-plan';
  readonly version: 1;
  readonly previewId: string;
  readonly updateGisConfig: boolean;
  readonly nextGisConfig: SceneGisConfig;
  readonly solarSync: {
    readonly sceneAzimuthDegrees: number;
    readonly effectiveElevationDegrees: number;
    readonly rawAzimuthDegrees: number;
    readonly rawElevationDegrees: number;
    readonly isDaylight: boolean;
    readonly dateUtcIso: string;
  } | null;
  readonly fencesToCreate: readonly FrozenGisFenceEntitySpec[];
}

const GIS_MAX_EXTRACTED_FENCES = 64;
const BUILDING_OR_GROUND_NAME_REGEX =
  /厂房|车间|建筑|仓库|立库|外框|外壳|地坪|地面|底板|围墙|墙体|floor|ground|slab|wall|building|workshop|warehouse|hall|shell/i;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function makeRectPolygonXZ(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  pad: number,
): GisCutoutPoint2D[] {
  const x0 = round2(minX - pad);
  const x1 = round2(maxX + pad);
  const z0 = round2(minZ - pad);
  const z1 = round2(maxZ + pad);
  return [
    { x: x0, z: z0 },
    { x: x1, z: z0 },
    { x: x1, z: z1 },
    { x: x0, z: z1 },
  ];
}

function resolveEntityWorldTranslation(
  scene: SceneDocument,
  entity: Entity,
  visited = new Set<string>(),
): { x: number; y: number; z: number } {
  const pos = entity.components.transform.position;
  if (!entity.parentId || visited.has(entity.id)) {
    return { x: pos.x, y: pos.y, z: pos.z };
  }
  const parent = scene.entities[entity.parentId];
  if (!parent) {
    return { x: pos.x, y: pos.y, z: pos.z };
  }
  visited.add(entity.id);
  const pPos = resolveEntityWorldTranslation(scene, parent, visited);
  return {
    x: pPos.x + pos.x * (parent.components.transform.scale.x || 1),
    y: pPos.y + pos.y * (parent.components.transform.scale.y || 1),
    z: pPos.z + pos.z * (parent.components.transform.scale.z || 1),
  };
}

function isEntityAndAncestorsVisible(scene: SceneDocument, entity: Entity): boolean {
  let current: Entity | undefined = entity;
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    if (!current.visible) return false;
    seen.add(current.id);
    current = current.parentId ? scene.entities[current.parentId] : undefined;
  }
  return true;
}

/**
 * 多级回退推导厂房/园区地基 XZ 包围盒（供底图 `cutoutPolygons` 挖洞与 3D Tiles `flattenPolygons` 压平共用）：
 * 1. 优先场景环境模型运行时世界包围盒（`environment_bounds`）；
 * 2. 回退聚合场景内可见 CAD 图纸边界（`cad_footprint`）；
 * 3. 回退聚合静态厂房/地坪网格或静态主体模型的世界 XZ 包围盒（`static_building_models`）。
 */
export function resolveSceneGisFootprintBounds(input: {
  readonly scene: SceneDocument;
  readonly environmentBounds?: GisEnvironmentBoundsLike | null;
  readonly modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  readonly paddingMeters?: number;
}): SceneGisFootprintResolution {
  const { scene, environmentBounds, modelTelemetry } = input;
  const pad =
    typeof input.paddingMeters === 'number' && Number.isFinite(input.paddingMeters)
      ? Math.max(0, Math.min(50, input.paddingMeters))
      : 0.5;

  // 第 1 级：环境模型（environment）世界包围盒
  if (environmentBounds) {
    const { minimum, maximum } = environmentBounds;
    if (
      Number.isFinite(minimum.x) &&
      Number.isFinite(maximum.x) &&
      Number.isFinite(minimum.z) &&
      Number.isFinite(maximum.z) &&
      maximum.x - minimum.x >= 1 &&
      maximum.z - minimum.z >= 1
    ) {
      const groundY = Number.isFinite(minimum.y) ? round2(minimum.y) : 0;
      const poly = makeRectPolygonXZ(minimum.x, maximum.x, minimum.z, maximum.z, pad);
      return {
        source: 'environment_bounds',
        label: '场景环境模型 (environment) 包围盒',
        minX: poly[0].x,
        maxX: poly[1].x,
        minZ: poly[0].z,
        maxZ: poly[2].z,
        widthMeters: round2(poly[1].x - poly[0].x),
        depthMeters: round2(poly[2].z - poly[0].z),
        groundYMeters: groundY,
        polygon: poly,
      };
    }
  }

  // 第 2 级：回退聚合可见 CAD 参考图纸世界 XZ 包围盒
  let cadMinX = Infinity;
  let cadMaxX = -Infinity;
  let cadMinZ = Infinity;
  let cadMaxZ = -Infinity;
  let cadMinY = Infinity;
  let cadFound = false;

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const cad = ent?.components.cadReference;
    if (!ent || ent.isFolder || !cad || !isEntityAndAncestorsVisible(scene, ent)) continue;
    const b = cad.bounds;
    if (
      !b ||
      !Number.isFinite(b.min.x) ||
      !Number.isFinite(b.max.x) ||
      !Number.isFinite(b.min.z) ||
      !Number.isFinite(b.max.z)
    ) {
      continue;
    }
    const worldPos = resolveEntityWorldTranslation(scene, ent);
    const sx = ent.components.transform.scale.x || 1;
    const sz = ent.components.transform.scale.z || 1;
    const yaw = ent.components.transform.rotation.y || 0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const corners = [
      { x: b.min.x * sx, z: b.min.z * sz },
      { x: b.max.x * sx, z: b.min.z * sz },
      { x: b.max.x * sx, z: b.max.z * sz },
      { x: b.min.x * sx, z: b.max.z * sz },
    ];
    for (const c of corners) {
      // Babylon 左手系绕 +Y 旋转
      const wx = worldPos.x + c.x * cosY + c.z * sinY;
      const wz = worldPos.z - c.x * sinY + c.z * cosY;
      cadMinX = Math.min(cadMinX, wx);
      cadMaxX = Math.max(cadMaxX, wx);
      cadMinZ = Math.min(cadMinZ, wz);
      cadMaxZ = Math.max(cadMaxZ, wz);
    }
    cadMinY = Math.min(cadMinY, worldPos.y + (Number.isFinite(b.min.y) ? b.min.y : 0));
    cadFound = true;
  }

  if (cadFound && cadMaxX - cadMinX >= 1 && cadMaxZ - cadMinZ >= 1) {
    const poly = makeRectPolygonXZ(cadMinX, cadMaxX, cadMinZ, cadMaxZ, pad);
    return {
      source: 'cad_footprint',
      label: 'CAD 参考图地基/外墙轮廓包围盒',
      minX: poly[0].x,
      maxX: poly[1].x,
      minZ: poly[0].z,
      maxZ: poly[2].z,
      widthMeters: round2(poly[1].x - poly[0].x),
      depthMeters: round2(poly[2].z - poly[0].z),
      groundYMeters: Number.isFinite(cadMinY) ? round2(cadMinY) : 0,
      polygon: poly,
    };
  }

  // 第 3 级：回退聚合静态厂房/地坪网格或静态主体模型世界 XZ 包围盒
  const collectStaticBounds = (onlyBuildingKeywords: boolean) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let minY = Infinity;
    let count = 0;

    for (const id of scene.entityIds) {
      const ent = scene.entities[id];
      if (!ent || ent.isFolder || !isEntityAndAncestorsVisible(scene, ent)) continue;
      if (ent.components.deviceSpawner || ent.components.paintingLineGenerator) continue;
      const tb = ent.components.telemetryBinding;
      if (tb?.enabled && isGeoTelemetryCoordinateMode(tb.coordinateMode)) continue;
      const ma = ent.components.modelAsset;
      const mr = ent.components.meshRenderer;
      if (!ma && !mr) continue;

      if (onlyBuildingKeywords) {
        const hay = `${ent.name} ${ma?.sourcePath ?? ''}`;
        const isGroundPlane =
          mr?.meshKind === 'plane' ||
          (mr?.meshKind === 'cube' &&
            Math.abs(ent.components.transform.scale.x) >= 4 &&
            Math.abs(ent.components.transform.scale.z) >= 4 &&
            Math.abs(ent.components.transform.scale.y) <= 1.5);
        if (!isGroundPlane && !BUILDING_OR_GROUND_NAME_REGEX.test(hay)) {
          continue;
        }
      }

      const wb = modelTelemetry?.entities?.[id]?.worldBounds;
      if (
        wb &&
        Number.isFinite(wb.min.x) &&
        Number.isFinite(wb.max.x) &&
        Number.isFinite(wb.min.z) &&
        Number.isFinite(wb.max.z)
      ) {
        minX = Math.min(minX, wb.min.x);
        maxX = Math.max(maxX, wb.max.x);
        minZ = Math.min(minZ, wb.min.z);
        maxZ = Math.max(maxZ, wb.max.z);
        if (Number.isFinite(wb.min.y)) minY = Math.min(minY, wb.min.y);
        count += 1;
        continue;
      }

      const worldPos = resolveEntityWorldTranslation(scene, ent);
      if (mr) {
        const halfX = Math.max(0.5, Math.abs(ent.components.transform.scale.x || 1) * 0.5);
        const halfZ = Math.max(0.5, Math.abs(ent.components.transform.scale.z || 1) * 0.5);
        const halfY =
          mr.meshKind === 'plane' ? 0 : Math.abs(ent.components.transform.scale.y || 1) * 0.5;
        const yaw = ent.components.transform.rotation.y || 0;
        const cosY = Math.abs(Math.cos(yaw));
        const sinY = Math.abs(Math.sin(yaw));
        const extX = halfX * cosY + halfZ * sinY;
        const extZ = halfX * sinY + halfZ * cosY;
        minX = Math.min(minX, worldPos.x - extX);
        maxX = Math.max(maxX, worldPos.x + extX);
        minZ = Math.min(minZ, worldPos.z - extZ);
        maxZ = Math.max(maxZ, worldPos.z + extZ);
        minY = Math.min(minY, worldPos.y - halfY);
        count += 1;
      } else if (ma) {
        const estHalfX = Math.max(1, Math.abs(ent.components.transform.scale.x || 1) * 1.5);
        const estHalfZ = Math.max(1, Math.abs(ent.components.transform.scale.z || 1) * 1.5);
        minX = Math.min(minX, worldPos.x - estHalfX);
        maxX = Math.max(maxX, worldPos.x + estHalfX);
        minZ = Math.min(minZ, worldPos.z - estHalfZ);
        maxZ = Math.max(maxZ, worldPos.z + estHalfZ);
        minY = Math.min(minY, worldPos.y);
        count += 1;
      }
    }

    if (count > 0 && maxX - minX >= 1 && maxZ - minZ >= 1) {
      return { minX, maxX, minZ, maxZ, minY: Number.isFinite(minY) ? minY : 0 };
    }
    return null;
  };

  const staticBounds = collectStaticBounds(true) ?? collectStaticBounds(false);
  if (staticBounds) {
    const poly = makeRectPolygonXZ(
      staticBounds.minX,
      staticBounds.maxX,
      staticBounds.minZ,
      staticBounds.maxZ,
      pad,
    );
    return {
      source: 'static_building_models',
      label: '静态厂房/地坪主体世界 XZ 包围盒',
      minX: poly[0].x,
      maxX: poly[1].x,
      minZ: poly[0].z,
      maxZ: poly[2].z,
      widthMeters: round2(poly[1].x - poly[0].x),
      depthMeters: round2(poly[2].z - poly[0].z),
      groundYMeters: round2(staticBounds.minY),
      polygon: poly,
    };
  }

  return {
    source: 'none',
    label: '当前场景暂无环境模型、CAD 图纸或静态厂房主体包围盒',
    minX: 0,
    maxX: 0,
    minZ: 0,
    maxZ: 0,
    widthMeters: 0,
    depthMeters: 0,
    groundYMeters: 0,
    polygon: null,
  };
}

/** L0：全面盘点当前场景 GIS 配准状态、三级回退挖洞/压平轮廓、室外 GPS 围栏覆盖与中台托管图层/项目锚点。 */
export function inspectSceneGisAndPlatformLayers(input: {
  readonly scene: SceneDocument;
  readonly environmentBounds?: GisEnvironmentBoundsLike | null;
  readonly modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  readonly platformCatalog?: PlatformGisCatalogSnapshot | null;
}): SceneGisInspectionReport {
  const { scene, environmentBounds, modelTelemetry, platformCatalog } = input;
  const configured = normalizeSceneGisConfig(scene.sceneSettings?.gis);
  const gis = resolveSceneGisConfig(configured);
  const footprint = resolveSceneGisFootprintBounds({
    scene,
    environmentBounds,
    modelTelemetry,
  });

  const vectorCrsMismatches = gis.vectorLayers
    .filter((v) => v.visible && v.crs !== gis.anchor.crs)
    .map((v) => `${v.name}(${v.crs})`);
  const basemapCrsDiff = gis.basemap.crs !== gis.anchor.crs;
  const autoReprojected = basemapCrsDiff || vectorCrsMismatches.length > 0;
  const crsNote = autoReprojected
    ? `场景锚点为 ${gis.anchor.crs}，${
        basemapCrsDiff ? `底图为 ${gis.basemap.crs}` : ''
      }${basemapCrsDiff && vectorCrsMismatches.length > 0 ? '、' : ''}${
        vectorCrsMismatches.length > 0 ? `矢量层 ${vectorCrsMismatches.join('、')}` : ''
      }；引擎已通过不动点迭代执行 WGS-84 ↔ GCJ-02 双向精确纠偏（注意 3D Tiles 倾斜摄影须与锚点保持同一基准避免数百米偏移）。`
    : `锚点、底图与矢量图层均统一采用 ${gis.anchor.crs} 坐标系。`;

  const geoModelEntityIds: string[] = [];
  const geoSpawnerEntityIds: string[] = [];
  const geofenceAlarmEntityIds: string[] = [];
  let activeLightWallFenceCount = 0;

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;
    const tb = ent.components.telemetryBinding;
    if (tb?.enabled && isGeoTelemetryCoordinateMode(tb.coordinateMode)) {
      geoModelEntityIds.push(id);
      if (tb.geoGeofenceAlarmEnabled) geofenceAlarmEntityIds.push(id);
    }
    const sp = ent.components.deviceSpawner;
    if (sp && isGeoTelemetryCoordinateMode(sp.coordinateMode)) {
      geoSpawnerEntityIds.push(id);
      if (sp.geoGeofenceAlarmEnabled) geofenceAlarmEntityIds.push(id);
    }
    if (
      isEntityAndAncestorsVisible(scene, ent) &&
      ent.components.poiEffect?.enabled !== false &&
      ent.components.poiEffect?.effectKind === 'light-wall-fence'
    ) {
      activeLightWallFenceCount += 1;
    }
  }

  const activeVectorGeofenceLayerCount = gis.enabled
    ? gis.vectorLayers.filter((v) => v.visible).length
    : 0;
  const hasGeofenceCoverage =
    activeLightWallFenceCount > 0 || activeVectorGeofenceLayerCount > 0;

  const localTilesetMissingPublishedUrlCount = gis.tilesetLayers.filter(
    (t) => t.visible && t.sourceKind === 'local-file' && !t.publishedUrl?.trim(),
  ).length;

  const availableLayers = (platformCatalog?.layers ?? []).map((layer) => ({
    id: layer.id,
    name: layer.name,
    kind: classifyPlatformGisLayerType(layer.layerType),
    layerType: layer.layerType,
    crs: layer.crs,
    tmsFlipY: layer.tmsFlipY,
    publicUrl: layer.publicUrl,
  }));

  const platformStatusNote = platformCatalog
    ? platformCatalog.errorMessage
      ? `数据中台 GIS 查询提示：${platformCatalog.errorMessage}`
      : `已连接数据中台（${platformCatalog.baseUrl || '同源'}），可用公共图层 ${availableLayers.length} 个${
          platformCatalog.projectGeo
            ? `，已读取绑定项目「${platformCatalog.projectGeo.projectName ?? platformCatalog.projectGeo.projectId}」地理锚点 (${platformCatalog.projectGeo.longitude.toFixed(6)}, ${platformCatalog.projectGeo.latitude.toFixed(6)}, ${platformCatalog.projectGeo.crs})`
            : '（当前项目暂未在中台录入 dt_project_geo 坐标）'
        }。`
    : '当前未连接或尚未配置数据中台服务地址，仍可使用内置底图预设、显式经纬度与本地受控 GIS 资产完成配准。';

  return {
    hasExplicitGisConfig: configured !== undefined,
    enabled: gis.enabled,
    anchor: { ...gis.anchor },
    basemap: {
      visible: gis.basemap.visible,
      providerKind: gis.basemap.providerKind,
      presetId: gis.basemap.presetId ?? null,
      crs: gis.basemap.crs,
      hasPublishedUrlTemplate: Boolean(gis.basemap.publishedUrlTemplate?.trim()),
      cutoutPolygonCount: gis.basemap.cutoutPolygons?.length ?? 0,
    },
    tilesetLayerCount: gis.tilesetLayers.length,
    localTilesetMissingPublishedUrlCount,
    vectorLayerCount: gis.vectorLayers.length,
    crsConsistency: {
      anchorCrs: gis.anchor.crs,
      basemapCrs: gis.basemap.crs,
      vectorCrsMismatches,
      autoReprojected,
      note: crsNote,
    },
    footprint,
    outdoorGps: {
      geoModelEntityIds,
      geoSpawnerEntityIds,
      geofenceAlarmEntityIds,
      activeLightWallFenceCount,
      activeVectorGeofenceLayerCount,
      hasGeofenceCoverage,
    },
    platform: {
      connected: Boolean(platformCatalog && !platformCatalog.errorMessage),
      baseUrl: platformCatalog?.baseUrl ?? null,
      projectId: platformCatalog?.projectId ?? null,
      projectGeo: platformCatalog?.projectGeo ?? null,
      availableLayers,
      statusNote: platformStatusNote,
    },
  };
}

function parseAnchorFromPromptHint(
  hintRaw: string,
): Partial<GisGeoAnchor> | null {
  if (!hintRaw.trim()) return null;
  const patch: Partial<GisGeoAnchor> = {};
  let matched = false;

  if (/gcj-?02|火星坐标|高德坐标/i.test(hintRaw)) {
    patch.crs = 'GCJ02';
    matched = true;
  } else if (/wgs-?84/i.test(hintRaw)) {
    patch.crs = 'WGS84';
    matched = true;
  }

  const explicitLngMatch =
    hintRaw.match(/(?:经度|东经|lng|lon|longitude)\s*[:：=]?\s*([+-]?\d+(?:\.\d+)?)/i);
  const explicitLatMatch =
    hintRaw.match(/(?:纬度|北纬|lat|latitude)\s*[:：=]?\s*([+-]?\d+(?:\.\d+)?)/i);

  if (explicitLngMatch && explicitLatMatch) {
    const lng = Number(explicitLngMatch[1]);
    const lat = Number(explicitLatMatch[1]);
    if (Number.isFinite(lng) && Math.abs(lng) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 85.05) {
      patch.longitude = lng;
      patch.latitude = lat;
      matched = true;
    }
  } else {
    const pairMatch = hintRaw.match(
      /(?:锚点|坐标|定位|经纬度)[^0-9+-]{0,12}([+-]?\d{2,3}\.\d{2,8})\s*[,，/\s]\s*([+-]?\d{1,2}\.\d{2,8})/,
    );
    if (pairMatch) {
      const a = Number(pairMatch[1]);
      const b = Number(pairMatch[2]);
      if (Number.isFinite(a) && Math.abs(a) <= 180 && Number.isFinite(b) && Math.abs(b) <= 85.05) {
        patch.longitude = a;
        patch.latitude = b;
        matched = true;
      }
    }
  }

  const altMatch = hintRaw.match(/(?:海拔|高程|altitude)\s*[:：=]?\s*([+-]?\d+(?:\.\d+)?)\s*(?:m|米)?/i);
  if (altMatch && Number.isFinite(Number(altMatch[1]))) {
    patch.altitudeMeters = Number(altMatch[1]);
    matched = true;
  }

  const yawMatch = hintRaw.match(/(?:北偏角|正北偏角|northYaw)\s*[:：=]?\s*([+-]?\d+(?:\.\d+)?)\s*(?:°|度)?/i);
  if (yawMatch && Number.isFinite(Number(yawMatch[1]))) {
    patch.northYawDegrees = Number(yawMatch[1]);
    matched = true;
  }

  return matched ? patch : null;
}

function parsePresetFromPromptHint(hintLower: string): string | undefined {
  if (/高德|卫星影像|amap/.test(hintLower)) return 'amap-sat';
  if (/天地图|tianditu/.test(hintLower)) return 'tianditu-img';
  if (/openstreetmap|osm标准|标准路网|osm-standard/.test(hintLower)) return 'osm-standard';
  if (/暗色底图|暗夜底图|carto|osm-dark/.test(hintLower)) return 'osm-dark';
  if (/内网相对瓦片|platform-relative/.test(hintLower)) return 'platform-relative';
  return undefined;
}

function defaultAfternoonUtcForLongitude(longitude: number): Date {
  // 取夏至后晴朗午后地方太阳时约 14:00 对应的 UTC 时刻，保证默认预览处于明亮白昼且带清晰斜向建筑投影
  const utcHoursFloat = 14 - longitude / 15;
  const baseMs = Date.UTC(2026, 5, 21, 0, 0, 0) + Math.round(utcHoursFloat * 3_600_000);
  return new Date(baseMs);
}

function buildCoordinateConversions(
  anchor: GisGeoAnchor,
  items: readonly GisCoordinateConvertRequestItem[],
): GisSetupCoordinateConversionItem[] {
  const results: GisSetupCoordinateConversionItem[] = [];
  items.forEach((item, index) => {
    if (
      typeof item.longitude === 'number' &&
      Number.isFinite(item.longitude) &&
      typeof item.latitude === 'number' &&
      Number.isFinite(item.latitude)
    ) {
      const srcCrs: GeoCoordinateSystem = item.crs === 'GCJ02' ? 'GCJ02' : 'WGS84';
      const alt =
        typeof item.altitudeMeters === 'number' && Number.isFinite(item.altitudeMeters)
          ? item.altitudeMeters
          : anchor.altitudeMeters;
      const local = geoToLocalMeters(anchor, {
        longitude: item.longitude,
        latitude: item.latitude,
        altitudeMeters: alt,
        crs: srcCrs,
      });
      const wgs = convertGeoCrs(item.longitude, item.latitude, srcCrs, 'WGS84');
      const gcj = convertGeoCrs(item.longitude, item.latitude, srcCrs, 'GCJ02');
      results.push({
        label: item.label?.trim() || `地理点位 #${index + 1}`,
        direction: 'geo_to_local',
        wgs84: {
          longitude: round6(wgs.longitude),
          latitude: round6(wgs.latitude),
          altitudeMeters: round2(alt),
        },
        gcj02: {
          longitude: round6(gcj.longitude),
          latitude: round6(gcj.latitude),
          altitudeMeters: round2(alt),
        },
        localMeters: {
          x: round3(local.x),
          y: round3(local.y),
          z: round3(local.z),
        },
      });
    } else if (
      typeof item.x === 'number' &&
      Number.isFinite(item.x) &&
      typeof item.z === 'number' &&
      Number.isFinite(item.z)
    ) {
      const ly = typeof item.y === 'number' && Number.isFinite(item.y) ? item.y : 0;
      const anchorCrsGeo = localMetersToGeo(
        anchor,
        { x: item.x, y: ly, z: item.z },
        anchor.crs,
      );
      const wgs = convertGeoCrs(
        anchorCrsGeo.longitude,
        anchorCrsGeo.latitude,
        anchor.crs,
        'WGS84',
      );
      const gcj = convertGeoCrs(
        anchorCrsGeo.longitude,
        anchorCrsGeo.latitude,
        anchor.crs,
        'GCJ02',
      );
      results.push({
        label: item.label?.trim() || `场景局部点 #${index + 1}`,
        direction: 'local_to_geo',
        wgs84: {
          longitude: round6(wgs.longitude),
          latitude: round6(wgs.latitude),
          altitudeMeters: round2(anchorCrsGeo.altitudeMeters),
        },
        gcj02: {
          longitude: round6(gcj.longitude),
          latitude: round6(gcj.latitude),
          altitudeMeters: round2(anchorCrsGeo.altitudeMeters),
        },
        localMeters: {
          x: round3(item.x),
          y: round3(ly),
          z: round3(item.z),
        },
      });
    }
  });
  return results;
}

export function hasGisFenceExtractionPromptIntent(promptHint: string): boolean {
  const lower = promptHint.toLowerCase().replace(/安全光墙/g, '');
  return /(?:提取|生成|转为|转成|转换|创建).*(?:光墙|围栏实体|电子围栏实体)|(?:光墙围栏|光墙实体|围栏实体).*(?:提取|生成|转为|转成|转换|创建)|(?:geojson|红线|矢量图层).*(?:光墙|围栏实体)/i.test(
    lower,
  );
}

/**
 * L1：零副作用编排场景 GIS 实景配准方案（锚点配准 + 底图/中台图层装配 + 离线发布 URL 回填 + 三级回退挖洞/压平 + NOAA 真实太阳角 + GeoJSON 提取光墙围栏 + 坐标换算）。
 */
export function previewSceneGisSetupPlan(options: PreviewSceneGisSetupPlanOptions): {
  card: GisSetupPreviewCardPayload;
  frozenPlan: FrozenGisSetupPlan | null;
} {
  const { scene, environmentBounds, modelTelemetry, platformCatalog } = options;
  const hintRaw = options.promptHint ?? '';
  const hintLower = hintRaw.toLowerCase();
  const previewId = `gis_setup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  const existingNormalized = normalizeSceneGisConfig(scene.sceneSettings?.gis);
  let nextGis: SceneGisConfig = existingNormalized
    ? cloneSceneGisConfig(existingNormalized)!
    : createDefaultSceneGisConfig(true);
  nextGis.enabled = options.enabled ?? true;

  const actionsSummary: GisSetupLayerActionItem[] = [];
  const warnings: string[] = [];

  // 1. 地理锚点配准（显式参数 / 自然语言坐标 > 中台 projectGeo 一键同步 > 保留现有 > 默认锚点）
  const parsedPromptAnchor = parseAnchorFromPromptHint(hintRaw);
  const explicitAnchorPatch: Partial<GisGeoAnchor> | null =
    options.anchor && Object.keys(options.anchor).length > 0
      ? { ...parsedPromptAnchor, ...options.anchor }
      : parsedPromptAnchor;

  let anchorSource: GisSetupPreviewCardPayload['anchorSource'] = existingNormalized
    ? 'existing_scene'
    : 'default_fallback';

  if (explicitAnchorPatch) {
    nextGis.anchor = normalizeGisGeoAnchor({
      ...nextGis.anchor,
      ...explicitAnchorPatch,
    });
    anchorSource = 'explicit';
    actionsSummary.push({
      category: 'anchor',
      label: '显式地理锚点配准',
      detail: `原点 (0,0,0) → (${nextGis.anchor.longitude.toFixed(6)}°, ${nextGis.anchor.latitude.toFixed(6)}°), 海拔 ${nextGis.anchor.altitudeMeters}m, 北偏角 ${nextGis.anchor.northYawDegrees}°, ${nextGis.anchor.crs}`,
    });
  } else if (options.syncPlatformProjectGeo !== false && platformCatalog?.projectGeo) {
    const pg = platformCatalog.projectGeo;
    nextGis.anchor = normalizeGisGeoAnchor({
      ...nextGis.anchor,
      longitude: pg.longitude,
      latitude: pg.latitude,
      altitudeMeters: pg.altitudeMeters,
      crs: pg.crs,
    });
    anchorSource = 'platform_project_geo';
    actionsSummary.push({
      category: 'anchor',
      label: `同步中台项目地理锚点${pg.projectName ? `「${pg.projectName}」` : ''}`,
      detail: `原点 (0,0,0) → (${nextGis.anchor.longitude.toFixed(6)}°, ${nextGis.anchor.latitude.toFixed(6)}°), 海拔 ${nextGis.anchor.altitudeMeters}m, ${nextGis.anchor.crs} (projectId=${pg.projectId})`,
    });
  } else if (existingNormalized) {
    actionsSummary.push({
      category: 'anchor',
      label: '沿用场景既有地理锚点',
      detail: `(${nextGis.anchor.longitude.toFixed(6)}°, ${nextGis.anchor.latitude.toFixed(6)}°), 海拔 ${nextGis.anchor.altitudeMeters}m, 北偏角 ${nextGis.anchor.northYawDegrees}°, ${nextGis.anchor.crs}`,
    });
  } else {
    actionsSummary.push({
      category: 'anchor',
      label: '初始化默认地理锚点',
      detail: `(${nextGis.anchor.longitude.toFixed(6)}°, ${nextGis.anchor.latitude.toFixed(6)}°, ${nextGis.anchor.crs})；可在中台录入园区坐标或在对话中指定经纬度精准对齐`,
    });
    warnings.push(
      '当前未传入显式经纬度且中台绑定项目尚未录入 dt_project_geo 坐标，已采用默认参考锚点初始化。',
    );
  }

  // 2. 底图预设与自定义底图配置
  const effectivePresetId = options.basemapPresetId ?? parsePresetFromPromptHint(hintLower);
  if (effectivePresetId) {
    const preset = GIS_BASEMAP_PRESETS.find((p) => p.id === effectivePresetId);
    if (preset && preset.id !== 'custom') {
      nextGis.basemap = {
        ...nextGis.basemap,
        visible: true,
        presetId: preset.id,
        providerKind: preset.providerKind,
        crs: preset.crs,
        urlTemplate: preset.urlTemplate,
        localRootUrl: undefined,
        minZoom: preset.minZoom,
        maxZoom: preset.maxZoom,
      };
      actionsSummary.push({
        category: 'basemap',
        label: `切换底图预设：${preset.label}`,
        detail: `${preset.crs} · Z${preset.minZoom}–Z${preset.maxZoom}`,
      });
      if (preset.id === 'tianditu-img' && preset.urlTemplate.includes('YOUR_TIANDITU_TOKEN')) {
        warnings.push('天地图影像预设包含 YOUR_TIANDITU_TOKEN 占位符，请在场景 GIS 面板替换为真实业务 tk。');
      }
    }
  }

  if (typeof options.basemapUrlTemplate === 'string' && options.basemapUrlTemplate.trim()) {
    const safeUrl = sanitizeGisUrl(options.basemapUrlTemplate, '', { allowEditorAsset: false });
    if (safeUrl) {
      nextGis.basemap = {
        ...nextGis.basemap,
        visible: true,
        presetId: 'custom',
        providerKind: /^https?:\/\//i.test(safeUrl) ? 'online-xyz' : 'platform-relative-xyz',
        urlTemplate: safeUrl,
        localRootUrl: undefined,
      };
      actionsSummary.push({
        category: 'basemap',
        label: '绑定自定义瓦片底图 URL',
        detail: safeUrl,
      });
    } else {
      warnings.push('所提供的自定义底图 URL 协议不安全或包含非法路径段，已被安全清洗策略拒绝。');
    }
  }

  if (options.basemapFilterPreset) {
    nextGis.basemap = {
      ...nextGis.basemap,
      filterPreset: options.basemapFilterPreset,
    };
  }
  if (
    typeof options.basemapRadiusMeters === 'number' &&
    Number.isFinite(options.basemapRadiusMeters)
  ) {
    nextGis.basemap = {
      ...nextGis.basemap,
      radiusMeters: Math.max(200, Math.min(50_000, Math.round(options.basemapRadiusMeters))),
    };
  }

  // 3. 中台公共 GIS 图层装配（瓦片底图自动处理 tmsFlipY {-y}、3D Tiles、GeoJSON）与离线图层 publishedUrl 回填
  const catalogLayers = platformCatalog?.layers ?? [];
  const requestedIds = options.platformLayerIds
    ? new Set(options.platformLayerIds.map((id) => String(id).trim()).filter(Boolean))
    : null;
  const shouldAutoAttachPlatform =
    options.autoAttachPlatformLayers ??
    (requestedIds !== null || (catalogLayers.length > 0 && !/不拉取中台|不用中台图层/.test(hintLower)));

  const platformBasemapCandidates = catalogLayers.filter(
    (l) => classifyPlatformGisLayerType(l.layerType) === 'basemap',
  );
  const platformTilesetCandidates = catalogLayers.filter(
    (l) => classifyPlatformGisLayerType(l.layerType) === 'tileset',
  );

  // 3.1 本地离线底图优先回填 publishedUrlTemplate，避免冲掉桌面离线极速目录
  if (nextGis.basemap.providerKind === 'offline-local-xyz') {
    const explicitPubTpl = options.publishedBasemapUrlTemplate
      ? sanitizeGisUrl(options.publishedBasemapUrlTemplate, '', { allowEditorAsset: false })
      : '';
    const matchedPlatformBasemap = requestedIds
      ? platformBasemapCandidates.find((l) => requestedIds.has(l.id))
      : platformBasemapCandidates[0];
    const resolvedPubTpl =
      explicitPubTpl ||
      (matchedPlatformBasemap
        ? resolvePlatformBasemapTemplateUrl(
            matchedPlatformBasemap.publicUrl,
            matchedPlatformBasemap.tmsFlipY,
          )
        : '');
    if (resolvedPubTpl && nextGis.basemap.publishedUrlTemplate !== resolvedPubTpl) {
      nextGis.basemap = {
        ...nextGis.basemap,
        publishedUrlTemplate: resolvedPubTpl,
      };
      actionsSummary.push({
        category: 'basemap',
        label: '回填本地离线底图的发布托管 URL (publishedUrlTemplate)',
        detail: `桌面保留离线目录预览，DIST 发布自动切换至 ${resolvedPubTpl}`,
      });
    }
  } else if (options.publishedBasemapUrlTemplate) {
    const safePub = sanitizeGisUrl(options.publishedBasemapUrlTemplate, '', {
      allowEditorAsset: false,
    });
    if (safePub) {
      nextGis.basemap = { ...nextGis.basemap, publishedUrlTemplate: safePub };
    }
  }

  // 3.2 装配选定或自动匹配的平台托管图层
  if (shouldAutoAttachPlatform && catalogLayers.length > 0) {
    let attachedBasemap = false;
    for (const option of catalogLayers) {
      if (requestedIds && !requestedIds.has(option.id)) continue;
      const kind = classifyPlatformGisLayerType(option.layerType);

      if (kind === 'basemap') {
        // 若用户刚显式指定了在线底图预设，或当前是本地离线目录（已在上方回填 publishedUrlTemplate），不强行覆盖底图源
        if (
          !requestedIds &&
          (Boolean(effectivePresetId) ||
            Boolean(options.basemapUrlTemplate) ||
            nextGis.basemap.providerKind === 'offline-local-xyz' ||
            attachedBasemap)
        ) {
          continue;
        }
        const applied = applyPlatformLayerOptionToSceneGis(nextGis, option);
        nextGis = applied.next;
        attachedBasemap = true;
        actionsSummary.push({
          category: 'basemap',
          label: `装配中台瓦片底图「${option.name}」`,
          detail: `${option.crs} · ${nextGis.basemap.urlTemplate}${option.tmsFlipY ? '（已自动转换 TMS {-y}）' : ''}`,
        });
      } else if (kind === 'tileset') {
        // 若存在本地 local-file 3D Tiles 缺 publishedUrl 且名称匹配或唯一，优先为其回填 publishedUrl
        const localMissingIdx = nextGis.tilesetLayers.findIndex(
          (t) =>
            t.sourceKind === 'local-file' &&
            !t.publishedUrl?.trim() &&
            (t.name === option.name || platformTilesetCandidates.length === 1),
        );
        if (localMissingIdx >= 0 && !requestedIds) {
          const targetLocal = nextGis.tilesetLayers[localMissingIdx];
          nextGis.tilesetLayers = nextGis.tilesetLayers.map((t, idx) =>
            idx === localMissingIdx ? { ...t, publishedUrl: option.publicUrl } : t,
          );
          actionsSummary.push({
            category: 'tileset',
            label: `为本地 3D Tiles「${targetLocal.name}」回填发布托管 URL`,
            detail: option.publicUrl,
          });
        } else {
          const applied = applyPlatformLayerOptionToSceneGis(nextGis, option);
          nextGis = applied.next;
          actionsSummary.push({
            category: 'tileset',
            label: `装配中台 3D Tiles 倾斜摄影「${option.name}」`,
            detail: option.publicUrl,
          });
        }
      } else {
        const applied = applyPlatformLayerOptionToSceneGis(nextGis, option);
        nextGis = applied.next;
        actionsSummary.push({
          category: 'geojson',
          label: `装配中台 GeoJSON 矢量图层「${option.name}」`,
          detail: `${option.crs} · ${option.publicUrl}`,
        });
      }
    }
  }

  // 3.3 显式新增 3D Tiles / 回填本地 3D Tiles publishedUrl / 显式新增 GeoJSON 图层
  if (options.publishedTilesetUrl) {
    const safePubTs = sanitizeGisUrl(options.publishedTilesetUrl, '', { allowEditorAsset: false });
    if (safePubTs) {
      let backfilled = false;
      nextGis.tilesetLayers = nextGis.tilesetLayers.map((layer) => {
        if (layer.sourceKind === 'local-file' && !layer.publishedUrl?.trim() && !backfilled) {
          backfilled = true;
          actionsSummary.push({
            category: 'tileset',
            label: `为本地 3D Tiles「${layer.name}」回填 publishedUrl`,
            detail: safePubTs,
          });
          return { ...layer, publishedUrl: safePubTs };
        }
        return layer;
      });
    }
  }

  if (options.tilesetUrl && options.tilesetUrl.trim()) {
    const safeTsUrl = sanitizeGisUrl(options.tilesetUrl, '', { allowEditorAsset: false });
    if (safeTsUrl && nextGis.tilesetLayers.length < GIS_MAX_TILESET_LAYERS) {
      const existingIdx = nextGis.tilesetLayers.findIndex((l) => l.url === safeTsUrl);
      const tsName = options.tilesetName?.trim() || `倾斜摄影 ${nextGis.tilesetLayers.length + 1}`;
      if (existingIdx >= 0) {
        nextGis.tilesetLayers = nextGis.tilesetLayers.map((l, idx) =>
          idx === existingIdx ? { ...l, name: tsName, visible: true } : l,
        );
      } else {
        const newLayer: GisTilesetLayerConfig = {
          id: `agent-ts-${nextGis.tilesetLayers.length + 1}`,
          name: tsName,
          visible: true,
          sourceKind: 'url',
          url: safeTsUrl,
          sourceUpAxis: 'z-up',
          geoAlignMode: 'auto-anchor',
          offsetMeters: { x: 0, y: 0, z: 0 },
          yawDegrees: 0,
          scale: 1,
          maxScreenSpaceError: 16,
          maxCacheMiB: 256,
        };
        nextGis.tilesetLayers = [...nextGis.tilesetLayers, newLayer];
      }
      actionsSummary.push({
        category: 'tileset',
        label: `配置 3D Tiles 倾斜摄影「${tsName}」`,
        detail: safeTsUrl,
      });
    }
  }

  if (
    (options.geoJsonUrl && options.geoJsonUrl.trim()) ||
    (options.inlineGeoJson && options.inlineGeoJson.trim())
  ) {
    const vecName = options.geoJsonName?.trim() || `园区矢量图层 ${nextGis.vectorLayers.length + 1}`;
    const polyMode: GisVectorPolygonMode =
      options.vectorPolygonMode ??
      (/光墙|围栏/.test(hintLower) ? 'light-wall-fence' : 'extrude');
    if (options.inlineGeoJson && options.inlineGeoJson.trim()) {
      const newVec: GisVectorLayerConfig = {
        id: `agent-vec-${nextGis.vectorLayers.length + 1}`,
        name: vecName,
        visible: true,
        sourceKind: 'inline',
        inlineGeoJson: options.inlineGeoJson.trim(),
        crs: nextGis.anchor.crs,
        elevationOffsetMeters: 0,
        style: {
          ...DEFAULT_GIS_VECTOR_LAYER_STYLE,
          polygonMode: polyMode,
        },
      };
      if (nextGis.vectorLayers.length < GIS_MAX_VECTOR_LAYERS) {
        nextGis.vectorLayers = [...nextGis.vectorLayers, newVec];
        actionsSummary.push({
          category: 'geojson',
          label: `挂载内联 GeoJSON 矢量图层「${vecName}」`,
          detail: `模式：${polyMode}（${nextGis.anchor.crs}）`,
        });
      }
    } else if (options.geoJsonUrl) {
      const safeGeoUrl = sanitizeGisUrl(options.geoJsonUrl, '', { allowEditorAsset: false });
      if (safeGeoUrl && nextGis.vectorLayers.length < GIS_MAX_VECTOR_LAYERS) {
        const existingIdx = nextGis.vectorLayers.findIndex((v) => v.sourceUrl === safeGeoUrl);
        if (existingIdx < 0) {
          nextGis.vectorLayers = [
            ...nextGis.vectorLayers,
            {
              id: `agent-vec-${nextGis.vectorLayers.length + 1}`,
              name: vecName,
              visible: true,
              sourceKind: 'url',
              sourceUrl: safeGeoUrl,
              crs: nextGis.anchor.crs,
              elevationOffsetMeters: 0,
              style: {
                ...DEFAULT_GIS_VECTOR_LAYER_STYLE,
                polygonMode: polyMode,
              },
            },
          ];
        }
        actionsSummary.push({
          category: 'geojson',
          label: `挂载 GeoJSON 矢量图层「${vecName}」`,
          detail: safeGeoUrl,
        });
      }
    }
  }

  // 4. 多源回退地基自动挖洞（cutoutPolygons）与 3D Tiles 压平（flattenPolygons）
  const footprint = resolveSceneGisFootprintBounds({
    scene,
    environmentBounds,
    modelTelemetry,
    paddingMeters: options.cutoutPaddingMeters,
  });

  const hasExistingCutout = (nextGis.basemap.cutoutPolygons?.length ?? 0) > 0;
  const wantCutout =
    options.autoGenerateCutout ??
    (Boolean(footprint.polygon) &&
      (!hasExistingCutout || /挖洞|cutout|地基|遮挡室内|防z-fighting/i.test(hintLower)));

  if (wantCutout && footprint.polygon) {
    nextGis.basemap = {
      ...nextGis.basemap,
      cutoutPolygons: [footprint.polygon.map((pt) => ({ ...pt }))],
    };
    actionsSummary.push({
      category: 'cutout_flatten',
      label: `生成底图厂房地基挖洞（来源：${footprint.label}）`,
      detail: `X[${footprint.minX}, ${footprint.maxX}]m × Z[${footprint.minZ}, ${footprint.maxZ}]m（${footprint.widthMeters}m × ${footprint.depthMeters}m）`,
    });
  }

  const wantFlatten =
    options.autoFlattenTilesets ??
    (Boolean(footprint.polygon) &&
      nextGis.tilesetLayers.length > 0 &&
      (nextGis.tilesetLayers.some((l) => (l.flattenPolygons?.length ?? 0) === 0) ||
        /压平|flatten|平整/i.test(hintLower)));

  if (wantFlatten && footprint.polygon && nextGis.tilesetLayers.length > 0) {
    const targetElev =
      typeof options.flattenElevationMeters === 'number' &&
      Number.isFinite(options.flattenElevationMeters)
        ? round2(options.flattenElevationMeters)
        : footprint.groundYMeters;
    nextGis.tilesetLayers = nextGis.tilesetLayers.map((layer) => ({
      ...layer,
      flattenPolygons: [
        {
          points: footprint.polygon!.map((pt) => ({ ...pt })),
          targetElevationMeters: targetElev,
        },
      ],
    }));
    actionsSummary.push({
      category: 'cutout_flatten',
      label: `为 ${nextGis.tilesetLayers.length} 个 3D Tiles 图层配置厂房范围压平`,
      detail: `目标高程 Y=${targetElev}m，范围 ${footprint.widthMeters}m × ${footprint.depthMeters}m`,
    });
  }

  // 5. 按锚点与时刻计算 NOAA 真实太阳角
  const wantSolar =
    options.syncSolarAngles ?? !/不同步太阳|不改太阳|不调整光照|关闭太阳同步/.test(hintLower);
  let solarSync: FrozenGisSetupPlan['solarSync'] = null;
  if (wantSolar) {
    const parsedInputDate = options.solarDateTimeIso ? new Date(options.solarDateTimeIso) : null;
    const dateUtc =
      parsedInputDate && Number.isFinite(parsedInputDate.getTime())
        ? parsedInputDate
        : defaultAfternoonUtcForLongitude(nextGis.anchor.longitude);
    const solar = computeSolarAngles(
      nextGis.anchor.longitude,
      nextGis.anchor.latitude,
      dateUtc,
      nextGis.anchor.northYawDegrees,
      nextGis.anchor.crs,
    );
    const effectiveElevation = round2(Math.max(5, Math.min(89, solar.elevationDegrees)));
    const sceneAzimuth = round2(solar.sceneAzimuthDegrees);
    solarSync = {
      sceneAzimuthDegrees: sceneAzimuth,
      effectiveElevationDegrees: effectiveElevation,
      rawAzimuthDegrees: round2(solar.azimuthDegrees),
      rawElevationDegrees: round2(solar.elevationDegrees),
      isDaylight: solar.isDaylight,
      dateUtcIso: dateUtc.toISOString(),
    };
    actionsSummary.push({
      category: 'solar',
      label: '按地理锚点同步 NOAA 真实物理太阳角',
      detail: `场景主光方位角 ${sceneAzimuth}°、高度角 ${effectiveElevation}°${
        solar.isDaylight ? '' : `（原夜间高度角 ${solar.elevationDegrees.toFixed(1)}° 已安全钳位防黑屏）`
      }`,
    });
  }

  // 6. 从 GeoJSON 面提取独立可选中编辑的 LightWallFence 光墙围栏实体
  const wantExtractFences =
    options.extractFencesFromGeoJson ??
    (Boolean(options.fenceGeoJsonText) || hasGisFenceExtractionPromptIntent(hintLower));

  const extractedPolygons: ExtractedGeoJsonFencePolygon[] = [];
  if (wantExtractFences) {
    if (options.fenceGeoJsonText && options.fenceGeoJsonText.trim()) {
      extractedPolygons.push(
        ...extractGeoJsonPolygonsForLightWallFence(
          options.fenceGeoJsonText,
          nextGis.anchor,
          nextGis.anchor.crs,
        ),
      );
    } else {
      for (const vec of nextGis.vectorLayers) {
        const rawText =
          vec.sourceKind === 'inline' && vec.inlineGeoJson
            ? vec.inlineGeoJson
            : vec.sourceUrl && options.geoJsonTextsByUrl?.[vec.sourceUrl]
              ? options.geoJsonTextsByUrl[vec.sourceUrl]
              : null;
        if (!rawText) continue;
        extractedPolygons.push(
          ...extractGeoJsonPolygonsForLightWallFence(rawText, nextGis.anchor, vec.crs),
        );
      }
    }
    if (extractedPolygons.length === 0) {
      warnings.push(
        '请求提取光墙围栏实体，但未在所给/内联 GeoJSON 中解析到有效的 Polygon 或 MultiPolygon 闭合外环。',
      );
    }
  }

  if (extractedPolygons.length > GIS_MAX_EXTRACTED_FENCES) {
    warnings.push(
      `GeoJSON 共包含 ${extractedPolygons.length} 个面要素，单次最多提取前 ${GIS_MAX_EXTRACTED_FENCES} 个光墙围栏实体。`,
    );
  }

  const fenceHeight =
    typeof options.fenceHeightMeters === 'number' && Number.isFinite(options.fenceHeightMeters)
      ? Math.max(0.5, Math.min(200, options.fenceHeightMeters))
      : 6;
  const fenceOpacity =
    typeof options.fenceOpacity === 'number' && Number.isFinite(options.fenceOpacity)
      ? Math.max(0.1, Math.min(1, options.fenceOpacity))
      : 0.75;
  const fenceColor =
    typeof options.fenceColor === 'string' && /^#[0-9a-f]{6}$/i.test(options.fenceColor)
      ? options.fenceColor.toLowerCase()
      : '#22d3ee';

  const fencesToCreate: FrozenGisFenceEntitySpec[] = extractedPolygons
    .slice(0, GIS_MAX_EXTRACTED_FENCES)
    .map((poly, idx) => ({
      id: createId('entity_gis_fence'),
      name: poly.name || `GIS光墙围栏 ${idx + 1}`,
      center: { x: poly.center.x, z: poly.center.z },
      elevation: footprint.groundYMeters,
      height: fenceHeight,
      color: fenceColor,
      opacity: fenceOpacity,
      points: poly.points.map((pt) => ({ x: pt.x, z: pt.z })),
    }));

  if (fencesToCreate.length > 0) {
    actionsSummary.push({
      category: 'light_wall_fence',
      label: `从 GeoJSON 提取 ${fencesToCreate.length} 个独立 LightWallFence 光墙围栏实体`,
      detail: `高度 ${fenceHeight}m · 颜色 ${fenceColor}（可直接用于室外 GPS 电子围栏越界检测与单独点选编辑）`,
    });
  }

  // 7. 可选经纬度 ↔ 场景局部米制坐标双向精确换算
  const coordinateConversions =
    options.pointsToConvert && options.pointsToConvert.length > 0
      ? buildCoordinateConversions(nextGis.anchor, options.pointsToConvert)
      : [];
  if (coordinateConversions.length > 0) {
    actionsSummary.push({
      category: 'coord_convert',
      label: `完成 ${coordinateConversions.length} 组经纬度 ↔ 场景米制坐标换算`,
      detail: coordinateConversions
        .slice(0, 3)
        .map(
          (c) =>
            `${c.label}: (${c.wgs84.longitude}, ${c.wgs84.latitude}) ↔ (${c.localMeters.x}m, ${c.localMeters.y}m, ${c.localMeters.z}m)`,
        )
        .join('；'),
    });
  }

  const normalizedFinalGis = normalizeSceneGisConfig(nextGis) ?? nextGis;
  const flattenPolygonCount = normalizedFinalGis.tilesetLayers.reduce(
    (sum, l) => sum + (l.flattenPolygons?.length ?? 0),
    0,
  );
  const cutoutPolygonCount = normalizedFinalGis.basemap.cutoutPolygons?.length ?? 0;

  const presetLabel =
    GIS_BASEMAP_PRESETS.find((p) => p.id === normalizedFinalGis.basemap.presetId)?.label ??
    (normalizedFinalGis.basemap.providerKind === 'offline-local-xyz'
      ? '本地离线 XYZ 目录'
      : normalizedFinalGis.basemap.providerKind === 'platform-relative-xyz'
        ? '中台/同源瓦片底图'
        : '自定义在线 XYZ 底图');

  const frozenPlan: FrozenGisSetupPlan = {
    schema: 'zending.editor-agent.gis-setup-plan',
    version: 1,
    previewId,
    updateGisConfig: true,
    nextGisConfig: normalizedFinalGis,
    solarSync,
    fencesToCreate,
  };

  const summaryParts = [
    `已编排 GIS 实景配准方案：锚点 (${normalizedFinalGis.anchor.longitude.toFixed(5)}°, ${normalizedFinalGis.anchor.latitude.toFixed(5)}°, ${normalizedFinalGis.anchor.crs})`,
    `底图「${presetLabel}」`,
  ];
  if (normalizedFinalGis.tilesetLayers.length > 0) {
    summaryParts.push(`3D Tiles ${normalizedFinalGis.tilesetLayers.length} 层`);
  }
  if (normalizedFinalGis.vectorLayers.length > 0) {
    summaryParts.push(`GeoJSON ${normalizedFinalGis.vectorLayers.length} 层`);
  }
  if (cutoutPolygonCount > 0) {
    summaryParts.push(`地基挖洞 ${cutoutPolygonCount} 处`);
  }
  if (flattenPolygonCount > 0) {
    summaryParts.push(`压平 ${flattenPolygonCount} 处`);
  }
  if (solarSync) {
    summaryParts.push(`真实太阳角 (${solarSync.sceneAzimuthDegrees}°/${solarSync.effectiveElevationDegrees}°)`);
  }
  if (fencesToCreate.length > 0) {
    summaryParts.push(`提取光墙实体 ${fencesToCreate.length} 个`);
  }

  const card: GisSetupPreviewCardPayload = {
    cardType: 'gis_setup_preview',
    previewId,
    title: 'GIS 实景底图、中台图层与地理锚点配准方案',
    summary: `${summaryParts.join('，')}。确认后将以单条复合原子命令写入场景（支持一次 Ctrl+Z 完整回滚）。`,
    valid: true,
    anchorSource,
    anchor: { ...normalizedFinalGis.anchor },
    footprintSource: footprint.source,
    metrics: {
      basemapLabel: presetLabel,
      tilesetLayerCount: normalizedFinalGis.tilesetLayers.length,
      vectorLayerCount: normalizedFinalGis.vectorLayers.length,
      cutoutPolygonCount,
      flattenPolygonCount,
      extractedFenceCount: fencesToCreate.length,
      solarAzimuthDeg: solarSync?.sceneAzimuthDegrees ?? null,
      solarElevationDeg: solarSync?.effectiveElevationDegrees ?? null,
    },
    actionsSummary,
    ...(coordinateConversions.length > 0 ? { coordinateConversions } : {}),
    warnings,
    frozenPlan: frozenPlan as unknown as Record<string, unknown>,
  };

  return { card, frozenPlan };
}

function buildFrozenLightWallFenceEntity(spec: FrozenGisFenceEntitySpec): Entity {
  const base = createPoiEffectEntity('light-wall-fence', {
    x: spec.center.x,
    y: spec.elevation,
    z: spec.center.z,
  });
  return {
    ...base,
    id: spec.id,
    name: spec.name,
    components: {
      ...base.components,
      poiEffect: base.components.poiEffect
        ? {
            ...base.components.poiEffect,
            primaryColor: spec.color,
            lightWall: sanitizeLightWallFence({
              height: spec.height,
              opacity: spec.opacity,
              points: spec.points.map((pt) => ({ x: pt.x, z: pt.z })),
            }),
          }
        : base.components.poiEffect,
    },
  };
}

/**
 * L2：核销 confirmToken 后，将 GIS 锚点/图层更新、真实太阳角同步与光墙围栏实体生成封装为**单条复合原子 Command** 提交 CommandHistory，
 * 确保一次 `Ctrl+Z` 完整回滚全部变更（旧无 GIS 场景回滚后恢复 `sceneSettings.gis === undefined` 零残留）。
 */
export function applySceneGisSetupPlan(
  scene: SceneDocument,
  history: CommandHistory,
  rawFrozenPlan: unknown,
): CommandResult & {
  ok: boolean;
  title: string;
  summary: string;
  affectedEntityIds: string[];
} {
  const candidate =
    rawFrozenPlan &&
    typeof rawFrozenPlan === 'object' &&
    'frozenPlan' in (rawFrozenPlan as Record<string, unknown>)
      ? (rawFrozenPlan as Record<string, unknown>).frozenPlan
      : rawFrozenPlan;
  const plan = candidate as Partial<FrozenGisSetupPlan> | null;

  if (!plan || plan.schema !== 'zending.editor-agent.gis-setup-plan' || !plan.nextGisConfig) {
    return {
      scene,
      history,
      ok: false,
      title: 'GIS 实景配准方案无效',
      summary: '冻结的 GIS 配准载荷格式无效或已损坏，请重新生成预览方案。',
      affectedEntityIds: [],
    };
  }

  const normalizedNextGis = normalizeSceneGisConfig(plan.nextGisConfig);
  if (!normalizedNextGis) {
    return {
      scene,
      history,
      ok: false,
      title: 'GIS 配置校验未通过',
      summary: '目标 GIS 配置未能通过安全契约归一化校验，已拦截写入。',
      affectedEntityIds: [],
    };
  }

  const fenceSpecs = Array.isArray(plan.fencesToCreate) ? plan.fencesToCreate : [];
  const fenceEntities = fenceSpecs.map(buildFrozenLightWallFenceEntity);
  const createdFenceIds = fenceEntities.map((e) => e.id);

  let gisSubCmd: Command | null = null;
  let solarSubCmd: Command | null = null;
  let fenceSubCmd: Command | null = null;

  const compositeCommand: Command = {
    label: '智能体配准 GIS 实景底图、太阳角与光墙围栏',
    execute: (current: SceneDocument): SceneDocument => {
      gisSubCmd ??= updateSceneGisCommand(
        current.sceneSettings?.gis,
        normalizedNextGis,
        '修改 GIS 地理融合配置',
      );
      if (plan.solarSync) {
        solarSubCmd ??= syncSceneGisSolarAnglesCommand(
          plan.solarSync.sceneAzimuthDegrees,
          plan.solarSync.effectiveElevationDegrees,
          '按 GIS 锚点同步真实太阳角',
        );
      }
      if (fenceEntities.length > 0) {
        fenceSubCmd ??= createLightWallFencesFromGisCommand(
          fenceEntities,
          `从 GeoJSON 生成 ${fenceEntities.length} 个光墙围栏实体`,
        );
      }

      let next = current;
      if (plan.updateGisConfig !== false && gisSubCmd) {
        next = gisSubCmd.execute(next);
      }
      if (solarSubCmd) {
        next = solarSubCmd.execute(next);
      }
      if (fenceSubCmd) {
        next = fenceSubCmd.execute(next);
      }
      return next;
    },
    undo: (current: SceneDocument): SceneDocument => {
      let prev = current;
      if (fenceSubCmd) {
        prev = fenceSubCmd.undo(prev);
      }
      if (solarSubCmd) {
        prev = solarSubCmd.undo(prev);
      }
      if (plan.updateGisConfig !== false && gisSubCmd) {
        prev = gisSubCmd.undo(prev);
      }
      return prev;
    },
  };

  const executed = executeCommand(scene, history, compositeCommand);
  const parts = [
    `已启用场景 GIS 锚点 (${normalizedNextGis.anchor.longitude.toFixed(5)}°, ${normalizedNextGis.anchor.latitude.toFixed(5)}°, ${normalizedNextGis.anchor.crs})`,
  ];
  if (plan.solarSync) {
    parts.push(
      `同步主光真实太阳角 (${plan.solarSync.sceneAzimuthDegrees}°/${plan.solarSync.effectiveElevationDegrees}°)`,
    );
  }
  if (createdFenceIds.length > 0) {
    parts.push(`生成 ${createdFenceIds.length} 个光墙围栏实体`);
  }

  return {
    ...executed,
    ok: true,
    title: '已完成 GIS 实景地理配准与图层装配',
    summary: `${parts.join('，')}（已封装为单条原子命令，按 Ctrl+Z 可一键全部撤销）。`,
    affectedEntityIds: createdFenceIds,
  };
}

export const SCENE_GIS_COPILOT_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: SCENE_GIS_COPILOT_TOOL_NAMES.inspect,
    title: '盘点场景 GIS 状态、挖洞轮廓、电子围栏与中台托管图层',
    description:
      '只读盘点当前场景地理锚点、WGS-84/GCJ-02 坐标系一致性、多级回退厂房挖洞/压平候选包围盒（environment → CAD → 静态厂房主体）、室外 GPS 与电子围栏覆盖度，并拉取数据中台可用 GIS 图层与项目地理坐标 projectGeo。',
    riskTier: 'L0',
    requiredFeatures: ['agent.twin.wiring'],
    executesIn: 'renderer',
    domain: 'gis',
    parametersSchema: {
      type: 'object',
      properties: {
        projectId: {
          type: 'string',
          description: '可选指定查询的数据中台项目雪花 ID 字符串；留空自动使用当前绑定项目',
        },
        layerType: {
          type: 'string',
          description: '可选按图层类型筛选中台 GIS 图层',
        },
      },
    },
  },
  {
    name: SCENE_GIS_COPILOT_TOOL_NAMES.preview,
    title: '生成 GIS 实景底图、中台图层、自动挖洞压平与太阳角配准预览方案',
    description:
      '零副作用组合预览：①地理锚点配准（显式经纬度或一键同步中台 projectGeo）；②底图预设或中台瓦片/3D Tiles/GeoJSON 图层装配（自动处理 tmsFlipY {-y} 并为本地离线图层回填 publishedUrl）；③多源回退厂房地基自动挖洞 cutoutPolygons 与 3D Tiles 压平 flattenPolygons；④NOAA 真实太阳角计算；⑤从 GeoJSON 面提取独立 LightWallFence 实体或执行经纬度↔米制坐标换算，输出 gis_setup_preview 卡片。',
    riskTier: 'L1',
    requiredFeatures: ['agent.twin.wiring'],
    executesIn: 'renderer',
    domain: 'gis',
    parametersSchema: {
      type: 'object',
      properties: {
        anchor: {
          type: 'object',
          description: '可选显式地理锚点坐标',
          properties: {
            longitude: { type: 'number' },
            latitude: { type: 'number' },
            altitudeMeters: { type: 'number' },
            northYawDegrees: { type: 'number' },
            crs: { type: 'string', enum: ['WGS84', 'GCJ02'] },
          },
        },
        syncPlatformProjectGeo: {
          type: 'boolean',
          description: '未显式指定经纬度时是否自动同步中台绑定项目的 projectGeo 坐标（默认 true）',
        },
        basemapPresetId: {
          type: 'string',
          enum: ['osm-dark', 'osm-standard', 'amap-sat', 'tianditu-img', 'platform-relative'],
          description: '可选内置瓦片底图预设 ID',
        },
        basemapUrlTemplate: { type: 'string', description: '可选自定义 XYZ/TMS 瓦片 URL 模板' },
        publishedBasemapUrlTemplate: {
          type: 'string',
          description: '可选为本地离线瓦片目录回填发布态托管 URL 模板',
        },
        basemapFilterPreset: {
          type: 'string',
          enum: ['original', 'dark-tech', 'tech-blue', 'grayscale'],
        },
        basemapRadiusMeters: { type: 'number', description: '底图覆盖半径（米，200..50000）' },
        platformLayerIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选指定要装配的数据中台 GIS 图层雪花 ID 字符串列表',
        },
        autoAttachPlatformLayers: {
          type: 'boolean',
          description: '是否自动装配中台返回的可用托管图层（默认 true）',
        },
        tilesetUrl: { type: 'string', description: '可选新增 3D Tiles tileset.json URL' },
        tilesetName: { type: 'string' },
        publishedTilesetUrl: { type: 'string', description: '可选为本地 3D Tiles 回填发布态 URL' },
        geoJsonUrl: { type: 'string', description: '可选新增 GeoJSON URL' },
        geoJsonName: { type: 'string' },
        inlineGeoJson: { type: 'string', description: '可选新增内联 GeoJSON 文本' },
        vectorPolygonMode: {
          type: 'string',
          enum: ['flat', 'extrude', 'light-wall-fence'],
        },
        autoGenerateCutout: {
          type: 'boolean',
          description: '是否按三级回退厂房包围盒自动生成底图地基挖洞（默认自动）',
        },
        cutoutPaddingMeters: { type: 'number', description: '挖洞外扩边距（米，默认 0.5）' },
        autoFlattenTilesets: {
          type: 'boolean',
          description: '是否按厂房包围盒自动压平 3D Tiles 倾斜摄影（默认自动）',
        },
        flattenElevationMeters: { type: 'number' },
        syncSolarAngles: {
          type: 'boolean',
          description: '是否按地理锚点计算并同步 NOAA 真实物理太阳角（默认 true）',
        },
        solarDateTimeIso: {
          type: 'string',
          description: '可选用于计算真实太阳角的 ISO 时间字符串',
        },
        extractFencesFromGeoJson: {
          type: 'boolean',
          description: '是否从 GeoJSON 面要素提取独立 LightWallFence 光墙围栏实体',
        },
        fenceGeoJsonText: {
          type: 'string',
          description: '可选专门用于提取 LightWallFence 的 GeoJSON 文本',
        },
        fenceHeightMeters: { type: 'number' },
        fenceColor: { type: 'string' },
        pointsToConvert: {
          type: 'array',
          description: '可选经纬度与场景局部米制坐标双向换算点列表',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              longitude: { type: 'number' },
              latitude: { type: 'number' },
              altitudeMeters: { type: 'number' },
              crs: { type: 'string', enum: ['WGS84', 'GCJ02'] },
              x: { type: 'number' },
              y: { type: 'number' },
              z: { type: 'number' },
            },
          },
        },
        promptHint: { type: 'string', description: '用户原始自然语言指令提示' },
      },
    },
  },
  {
    name: SCENE_GIS_COPILOT_TOOL_NAMES.apply,
    title: '执行 GIS 实景配准、真实太阳角与光墙围栏装配方案（需人工二次确认）',
    description:
      '核销一次性 confirmToken 后，将 GIS 锚点/图层配置、真实太阳角同步与光墙围栏实体生成打包为单条复合原子 Command 写入 SceneDocument（支持一次 Ctrl+Z 全部撤销）。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.twin.wiring'],
    executesIn: 'renderer',
    domain: 'gis',
    parametersSchema: {
      type: 'object',
      properties: {
        frozenPlan: { type: 'object' },
      },
      required: ['frozenPlan'],
    },
  },
];
