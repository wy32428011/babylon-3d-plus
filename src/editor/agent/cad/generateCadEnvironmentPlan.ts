import type {
  CadEnvPlanCardPayload,
  CadEnvPlanLayerOption,
  CadEnvPlanModelAssetOption,
  CadEnvPlanPreviewItem,
  CadSemanticRole,
} from '../../../../electron/shared/editorAgent.ts';
import type { AssetEntry } from '../../assets/AssetDatabase.ts';
import type { AgvBusinessNode, AgvMapDefinition, AgvMapStation, AgvMapTrack } from '../../model/agvMap.ts';
import type {
  LightWallFencePoint,
  MeshKind,
  ModelAssetTemplate,
  ModelScriptAsset,
} from '../../model/components.ts';
import { validateLightWallPoints } from '../../model/lightWallFence.ts';
import type { Vector3Data } from '../../model/math.ts';
import type {
  ModelParameterConfig,
  ModelParameterValues,
} from '../../model/modelParameters.ts';
import type { SceneDocument } from '../../model/SceneDocument.ts';
import {
  createModelLengthUnitInfo,
  DEFAULT_MODEL_LENGTH_UNIT_INFO,
  type ModelSourceLengthUnit,
} from '../../model/sceneUnits.ts';
import {
  extractSemanticFeaturesFromLayers,
  type CadAnalyzedLayer,
  type CadDrawingAnalysis,
  type CadSceneAnalysisReport,
} from './analyzeImportedCad.ts';
import {
  createCadLayerRuleRegistry,
  type CadSemanticRule,
} from './cadLayerClassifier.ts';

export const DEFAULT_CAD_WALL_HEIGHT_METERS = 6;
export const DEFAULT_CAD_WALL_THICKNESS_METERS = 0.24;
export const DEFAULT_CAD_WALL_COLOR = '#cbd5e1';
export const DEFAULT_CAD_COLUMN_COLOR = '#94a3b8';
export const DEFAULT_CAD_FLOOR_COLOR = '#334155';
export const DEFAULT_CAD_FLOOR_THICKNESS_METERS = 0.06;
export const DEFAULT_CAD_FLOOR_PADDING_METERS = 0.5;
export const DEFAULT_CAD_RACK_HEIGHT_METERS = 4.8;
export const DEFAULT_CAD_RACK_LAYERS = 4;
export const DEFAULT_CAD_CONVEYOR_ELEVATION_METERS = 0.75;
export const DEFAULT_CAD_CONVEYOR_WIDTH_METERS = 0.9;
export const DEFAULT_CAD_CONVEYOR_COLOR = '#0ea5e9';
export const DEFAULT_CAD_ZONE_COLOR = '#1d4ed8';
export const DEFAULT_CAD_MAX_ENTITIES_PER_CATEGORY = 400;

export type CadPlanGroupKey = 'floor' | 'wall_column' | 'rack' | 'conveyor' | 'zone';

export const CAD_PLAN_GROUP_NAMES: Readonly<Record<CadPlanGroupKey, string>> = {
  floor: '车间地面',
  wall_column: '墙体与立柱',
  rack: '库位与货架',
  conveyor: '输送与通道',
  zone: '功能分区',
};

/** 纯 JSON 可序列化的模型模板快照，用于跨 IPC confirmToken 冻结后在 L2 还原完整 modelAsset 实体。 */
export interface CadPlanModelAssetSpec {
  displayName: string;
  sourcePath: string;
  sourceUrl: string;
  assetRevision?: string;
  deviceType?: string;
  defaultAssetCodePrefix?: string;
  lengthUnit: ModelSourceLengthUnit;
  unitScaleToMeters: number;
  scriptAssets?: ModelScriptAsset[];
  parameterScriptMetadata?: unknown[];
  animationScriptMetadata?: unknown[];
  runtimeCapabilities?: unknown;
  parameterConfig?: ModelParameterConfig;
  parameterValues?: ModelParameterValues;
  dataDrivenConfig?: unknown;
  builtInSlotBindingConfig?: unknown;
  layerChangePlatformBindingConfig?: unknown;
  metaExtensions?: unknown;
}

export type CadRoleAssetMapping =
  | {
      kind: 'builtin_mesh';
      meshKind?: MeshKind;
      materialColor?: string;
    }
  | {
      kind: 'locator';
      layers?: number;
      heightMeters?: number;
      aisleCodePrefix?: string;
    }
  | {
      kind: 'model_asset';
      template: CadPlanModelAssetSpec;
    };

export type CadPlannedEntitySpec =
  | {
      id: string;
      name: string;
      group: CadPlanGroupKey;
      category: CadEnvPlanPreviewItem['category'];
      sourceLayerName: string;
      kind: 'mesh';
      meshKind: MeshKind;
      materialColor: string;
      position: Vector3Data;
      rotation: Vector3Data;
      scale: Vector3Data;
    }
  | {
      id: string;
      name: string;
      group: CadPlanGroupKey;
      category: 'rack_storage';
      sourceLayerName: string;
      kind: 'locator';
      assetId: string;
      position: Vector3Data;
      rotation: Vector3Data;
      cellLengthMeters: number;
      cellWidthMeters: number;
      cellHeightMeters: number;
      columns: number;
      layers: number;
      rowNumber: number;
      aisleCode: string;
    }
  | {
      id: string;
      name: string;
      group: CadPlanGroupKey;
      category: CadEnvPlanPreviewItem['category'];
      sourceLayerName: string;
      kind: 'model';
      assetCode: string;
      position: Vector3Data;
      rotation: Vector3Data;
      scale: Vector3Data;
      modelSpec: CadPlanModelAssetSpec;
    }
  | {
      id: string;
      name: string;
      group: CadPlanGroupKey;
      category: 'agv_network';
      sourceLayerName: string;
      kind: 'agv_spawner';
      spawnerCode: string;
      position: Vector3Data;
      agvMap: AgvMapDefinition;
    }
  | {
      id: string;
      name: string;
      group: CadPlanGroupKey;
      category: 'security_fence';
      sourceLayerName: string;
      kind: 'light_wall';
      position: Vector3Data;
      heightMeters: number;
      opacity: number;
      primaryColor: string;
      points: LightWallFencePoint[];
    };

export interface CadPlannedGroupSpec {
  key: CadPlanGroupKey;
  folderId: string;
  folderName: string;
  entityIds: string[];
}

export interface CadEnvironmentPlan {
  schemaVersion: 1;
  planId: string;
  cadEntityId: string;
  drawingName: string;
  rootFolderId: string;
  rootFolderName: string;
  sourceUnitName: string;
  unitScaleToMeters: number;
  boundsMeters: {
    width: number;
    depth: number;
    height: number;
    min: [number, number, number];
    max: [number, number, number];
  };
  options: {
    wallHeightMeters: number;
    wallThicknessMeters: number;
    columnHeightMeters: number;
    generateFloor: boolean;
    floorColor: string;
    elevationOffsetMeters?: number;
    enableDoorCutouts?: boolean;
    enableAgvSpawner?: boolean;
    enableSecurityFences?: boolean;
  };
  counts: {
    floors: number;
    walls: number;
    columns: number;
    racks: number;
    conveyors: number;
    zones: number;
    doorOpenings?: number;
    agvSpawners?: number;
    securityFences?: number;
    totalEntities: number;
  };
  groups: CadPlannedGroupSpec[];
  entities: CadPlannedEntitySpec[];
  warnings: string[];
}

export interface GenerateCadEnvironmentPlanOptions {
  cadEntityId?: string | null;
  planId?: string;
  wallHeightMeters?: number;
  wallThicknessMeters?: number;
  wallColor?: string;
  columnHeightMeters?: number;
  columnColor?: string;
  generateFloor?: boolean;
  floorColor?: string;
  floorThicknessMeters?: number;
  floorPaddingMeters?: number;
  rackHeightMeters?: number;
  rackLayers?: number;
  conveyorElevationMeters?: number;
  conveyorWidthMeters?: number;
  conveyorColor?: string;
  zoneColor?: string;
  /** 楼层竖向标高偏移（米），如二层夹层可填 6.0，默认 0。 */
  elevationOffsetMeters?: number;
  /** 是否根据门洞图层自动切分左墙 + 门楣过梁 + 右墙，默认 true。 */
  enableDoorCutouts?: boolean;
  doorHeightMeters?: number;
  /** 是否将 AGV 路网图层生成为可仿真 AgvSpawner + AgvMap 实体。 */
  enableAgvSpawner?: boolean;
  /** 是否将安全围栏多段线生成为流光电子光墙，默认 true。 */
  enableSecurityFences?: boolean;
  securityFenceHeightMeters?: number;
  customRules?: readonly CadSemanticRule[];
  layerRoleOverrides?: Readonly<Record<string, CadSemanticRole>>;
  /** 按角色显式绑定项目资产库模型路径（供卡片交互重映射直接使用）。 */
  roleModelAssetPaths?: Partial<
    Record<'rack_storage' | 'conveyor_path' | 'wall' | 'column', string>
  >;
  assetMappings?: Partial<
    Record<'rack_storage' | 'conveyor_path' | 'wall' | 'column', CadRoleAssetMapping>
  >;
  /** 可选场景与项目资产库模型列表，用于自动匹配货架/输送线三维参数化或静态模型。 */
  availableLibraryAssets?: readonly AssetEntry[];
  sceneForAssetMatching?: Pick<SceneDocument, 'entityIds' | 'entities'> | null;
  maxEntitiesPerCategory?: number;
}

export interface GenerateCadEnvironmentPlanResult {
  plan: CadEnvironmentPlan;
  card: CadEnvPlanCardPayload;
}

function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function roundMeters(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function normalizeHexColor(value: string | undefined, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function sanitizePlanSlug(input: string): string {
  const cleaned = input.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24);
  return cleaned || 'cad';
}

function createShortCode(seed: string, index: number): string {
  let hash = 2166136261;
  const text = `${seed}:${index}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
  return hex.slice(0, 8);
}

/** 从项目资产条目提取可安全持久化的模型模板配置。 */
export function createCadModelSpecFromAssetEntry(asset: AssetEntry): CadPlanModelAssetSpec | null {
  if (asset.kind !== 'model' || !asset.path || !asset.sourceUrl) return null;
  let unitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO;
  if (asset.lengthUnit) {
    try {
      unitInfo = createModelLengthUnitInfo(asset.lengthUnit);
    } catch {
      unitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO;
    }
  }
  return {
    displayName: asset.displayName?.trim() || asset.name.replace(/\.(gltf|glb)$/i, '') || '模型',
    sourcePath: asset.path,
    sourceUrl: asset.sourceUrl,
    ...(asset.assetRevision ? { assetRevision: asset.assetRevision } : {}),
    ...(asset.deviceType ? { deviceType: asset.deviceType } : {}),
    ...(asset.defaultAssetCode ? { defaultAssetCodePrefix: asset.defaultAssetCode } : {}),
    lengthUnit: unitInfo.lengthUnit,
    unitScaleToMeters: unitInfo.unitScaleToMeters,
    ...(asset.scriptAssets?.length ? { scriptAssets: asset.scriptAssets } : {}),
    ...(asset.parameterScriptMetadata?.length
      ? { parameterScriptMetadata: asset.parameterScriptMetadata }
      : {}),
    ...(asset.animationScriptMetadata?.length
      ? { animationScriptMetadata: asset.animationScriptMetadata }
      : {}),
    ...(asset.runtimeCapabilities ? { runtimeCapabilities: asset.runtimeCapabilities } : {}),
    ...(asset.parameterConfig ? { parameterConfig: asset.parameterConfig } : {}),
    ...(asset.dataDrivenConfig ? { dataDrivenConfig: asset.dataDrivenConfig } : {}),
    ...(asset.builtInSlotBindingConfig
      ? { builtInSlotBindingConfig: asset.builtInSlotBindingConfig }
      : {}),
    ...(asset.layerChangePlatformBindingConfig
      ? { layerChangePlatformBindingConfig: asset.layerChangePlatformBindingConfig }
      : {}),
    ...(asset.metaExtensions ? { metaExtensions: asset.metaExtensions } : {}),
  };
}

/** 从场景已有模型实体提取可复用的模型模板配置。 */
export function createCadModelSpecFromTemplate(
  displayName: string,
  template: ModelAssetTemplate,
  defaultAssetCodePrefix?: string,
): CadPlanModelAssetSpec {
  return {
    displayName: displayName.trim() || '模型',
    sourcePath: template.sourcePath,
    sourceUrl: template.sourceUrl,
    ...(template.assetRevision ? { assetRevision: template.assetRevision } : {}),
    ...(template.deviceType ? { deviceType: template.deviceType } : {}),
    ...(defaultAssetCodePrefix ? { defaultAssetCodePrefix } : {}),
    lengthUnit: template.lengthUnit,
    unitScaleToMeters: template.unitScaleToMeters,
    ...(template.scriptAssets?.length ? { scriptAssets: template.scriptAssets } : {}),
    ...(template.parameterConfig ? { parameterConfig: template.parameterConfig } : {}),
    ...(template.parameterValues ? { parameterValues: { ...template.parameterValues } } : {}),
  };
}

function autoMatchRoleModelSpec(
  role: 'rack_storage' | 'conveyor_path',
  scene?: Pick<SceneDocument, 'entityIds' | 'entities'> | null,
  libraryAssets?: readonly AssetEntry[],
): CadPlanModelAssetSpec | null {
  const pattern =
    role === 'rack_storage'
      ? /rack|shelf|shelves|storage|asrs|货架|立库|库位|料架/iu
      : /conveyor|conv|roller|chain|输送|滚筒|链条|线体/iu;

  if (libraryAssets) {
    for (const asset of libraryAssets) {
      if (asset.kind !== 'model' || asset.libraryKind === 'environment') continue;
      const haystack = `${asset.displayName ?? ''} ${asset.name} ${asset.deviceType ?? ''}`;
      if (pattern.test(haystack)) {
        const spec = createCadModelSpecFromAssetEntry(asset);
        if (spec) return spec;
      }
    }
  }

  if (scene) {
    for (const entityId of scene.entityIds) {
      const entity = scene.entities[entityId];
      const modelAsset = entity?.components.modelAsset;
      if (!entity || !modelAsset) continue;
      const haystack = `${entity.name} ${modelAsset.deviceType ?? ''} ${modelAsset.assetCode}`;
      if (pattern.test(haystack)) {
        const prefix = modelAsset.assetCode.split('-')[0] || undefined;
        return createCadModelSpecFromTemplate(entity.name, modelAsset, prefix);
      }
    }
  }

  return null;
}

function buildAdjustedParameterValues(
  spec: CadPlanModelAssetSpec,
  dimensions: {
    lengthMeters: number;
    depthMeters: number;
    heightMeters: number;
    columns?: number;
    layers?: number;
  },
): ModelParameterValues | undefined {
  if (!spec.parameterConfig?.parameters.length) return spec.parameterValues;
  const nextValues: ModelParameterValues = { ...(spec.parameterValues ?? {}) };

  for (const param of spec.parameterConfig.parameters) {
    const labelKey = `${param.key} ${param.label}`.toLowerCase();
    if (!(param.key in nextValues)) {
      nextValues[param.key] = param.defaultValue;
    }
    if (param.type !== 'number') continue;

    const unitIsMm = param.unit === 'mm' || param.unit === '毫米';
    const unitIsCm = param.unit === 'cm' || param.unit === '厘米';
    const unitScale = unitIsMm ? 1000 : unitIsCm ? 100 : 1;

    let candidate: number | null = null;
    if (param.unit === '列' || /(?:column|col|bay|列数)/iu.test(labelKey)) {
      if (dimensions.columns !== undefined) candidate = dimensions.columns;
    } else if (param.unit === '层' || /(?:layer|level|tier|层数)/iu.test(labelKey)) {
      if (dimensions.layers !== undefined) candidate = dimensions.layers;
    } else if (/(?:length|len|长度|总长)/iu.test(labelKey)) {
      candidate = dimensions.lengthMeters * unitScale;
    } else if (/(?:width|depth|宽度|进深|深度)/iu.test(labelKey)) {
      candidate = dimensions.depthMeters * unitScale;
    } else if (/(?:height|高度|总高)/iu.test(labelKey)) {
      candidate = dimensions.heightMeters * unitScale;
    }

    if (candidate !== null && Number.isFinite(candidate)) {
      let clamped = candidate;
      if (typeof param.min === 'number') clamped = Math.max(param.min, clamped);
      if (typeof param.max === 'number') clamped = Math.min(param.max, clamped);
      if (typeof param.step === 'number' && param.step > 0) {
        const base = typeof param.min === 'number' ? param.min : 0;
        clamped = base + Math.round((clamped - base) / param.step) * param.step;
      }
      nextValues[param.key] = roundMeters(clamped);
    }
  }

  return nextValues;
}

function selectTargetDrawing(
  input: CadSceneAnalysisReport | CadDrawingAnalysis,
  cadEntityId?: string | null,
): CadDrawingAnalysis {
  if ('cadEntityId' in input) return input;
  if (cadEntityId) {
    const matched = input.drawings.find((d) => d.cadEntityId === cadEntityId);
    if (matched) return matched;
  }
  if (input.primaryDrawing) return input.primaryDrawing;
  throw new Error(
    input.warnings[0] ?? '当前场景尚未导入可用的 CAD/DXF 参考图，无法生成环境搭建方案。',
  );
}

/**
 * L1 纯函数 CAD 环境搭建方案生成器（零 `SceneDocument` 变更！）。
 * 根据 L0 分析结果与可配置参数（墙高、墙厚、立柱高、地面生成、图层角色重映射与资产映射）
 * 生成确定性可冻结的 `CadEnvironmentPlan` 与 `cad_env_plan` UI 卡片载荷。
 */
export function generateCadEnvironmentPlan(
  analysisInput: CadSceneAnalysisReport | CadDrawingAnalysis,
  options: GenerateCadEnvironmentPlanOptions = {},
): GenerateCadEnvironmentPlanResult {
  const baseDrawing = selectTargetDrawing(analysisInput, options.cadEntityId);

  const wallHeightMeters = roundMeters(
    clampNumber(options.wallHeightMeters, 0.5, 120, DEFAULT_CAD_WALL_HEIGHT_METERS),
  );
  const wallThicknessMeters = roundMeters(
    clampNumber(options.wallThicknessMeters, 0.05, 5, DEFAULT_CAD_WALL_THICKNESS_METERS),
  );
  const columnHeightMeters = roundMeters(
    clampNumber(options.columnHeightMeters, 0.5, 120, wallHeightMeters),
  );
  const generateFloor = options.generateFloor !== false;
  const floorColor = normalizeHexColor(options.floorColor, DEFAULT_CAD_FLOOR_COLOR);
  const floorThicknessMeters = roundMeters(
    clampNumber(options.floorThicknessMeters, 0.01, 2, DEFAULT_CAD_FLOOR_THICKNESS_METERS),
  );
  const floorPaddingMeters = roundMeters(
    clampNumber(options.floorPaddingMeters, 0, 50, DEFAULT_CAD_FLOOR_PADDING_METERS),
  );
  const wallColor = normalizeHexColor(options.wallColor, DEFAULT_CAD_WALL_COLOR);
  const columnColor = normalizeHexColor(options.columnColor, DEFAULT_CAD_COLUMN_COLOR);
  const rackHeightMeters = roundMeters(
    clampNumber(options.rackHeightMeters, 0.8, 60, DEFAULT_CAD_RACK_HEIGHT_METERS),
  );
  const rackLayers = Math.round(
    clampNumber(options.rackLayers, 1, 30, DEFAULT_CAD_RACK_LAYERS),
  );
  const conveyorElevationMeters = roundMeters(
    clampNumber(
      options.conveyorElevationMeters,
      0.05,
      20,
      DEFAULT_CAD_CONVEYOR_ELEVATION_METERS,
    ),
  );
  const conveyorWidthMeters = roundMeters(
    clampNumber(options.conveyorWidthMeters, 0.2, 10, DEFAULT_CAD_CONVEYOR_WIDTH_METERS),
  );
  const conveyorColor = normalizeHexColor(options.conveyorColor, DEFAULT_CAD_CONVEYOR_COLOR);
  const zoneColor = normalizeHexColor(options.zoneColor, DEFAULT_CAD_ZONE_COLOR);
  const elevationOffsetMeters = roundMeters(
    clampNumber(options.elevationOffsetMeters, -500, 1000, 0),
  );
  const enableDoorCutouts = options.enableDoorCutouts !== false;
  const doorHeightMeters = roundMeters(
    clampNumber(
      options.doorHeightMeters,
      1.2,
      Math.max(1.2, wallHeightMeters - 0.1),
      Math.min(2.4, Math.max(1.6, wallHeightMeters * 0.72)),
    ),
  );
  const enableSecurityFences = options.enableSecurityFences !== false;
  const securityFenceHeightMeters = roundMeters(
    clampNumber(options.securityFenceHeightMeters, 0.5, 12, 2.2),
  );
  const maxPerCategory = Math.round(
    clampNumber(options.maxEntitiesPerCategory, 1, 2000, DEFAULT_CAD_MAX_ENTITIES_PER_CATEGORY),
  );

  const warnings = [...baseDrawing.warnings];

  // 若传入了新的 layerRoleOverrides 或 customRules，在不修改原分析对象的前提下纯函数重分类图层并提取要素
  let activeLayers: readonly CadAnalyzedLayer[] = baseDrawing.layers;
  let wallSegments = baseDrawing.wallSegments;
  let columns = baseDrawing.columns;
  let racks = baseDrawing.racks;
  let conveyorPaths = baseDrawing.conveyorPaths;
  let zones = baseDrawing.zones;
  let floorBounds = baseDrawing.effectiveBoundsMeters;

  if (options.layerRoleOverrides || options.customRules) {
    const registry = createCadLayerRuleRegistry({
      customRules: options.customRules,
      layerRoleOverrides: options.layerRoleOverrides,
    });
    activeLayers = baseDrawing.layers.map((layer) => ({
      ...layer,
      classification: registry.classify(
        layer.layerName,
        baseDrawing.hasDetailedGeometry || layer.annotations.length > 0
          ? layer.metrics
          : undefined,
      ),
    }));
    const agvOnlyPaths = baseDrawing.conveyorPaths.filter((p) => p.source === 'agvMap');
    const reExtracted = extractSemanticFeaturesFromLayers(
      activeLayers,
      baseDrawing.annotations,
      agvOnlyPaths,
      baseDrawing.effectiveBoundsMeters,
      baseDrawing.hasDetailedGeometry,
    );
    wallSegments = reExtracted.wallSegments;
    columns = reExtracted.columns;
    racks = reExtracted.racks;
    conveyorPaths = reExtracted.conveyorPaths;
    zones = reExtracted.zones;
    floorBounds = reExtracted.floorBounds;
  }

  const slug = sanitizePlanSlug(baseDrawing.cadEntityId);
  const planSeed =
    options.planId?.trim() ||
    `cadplan_${slug}_${createShortCode(`${baseDrawing.cadEntityId}:${baseDrawing.drawingName}:${elevationOffsetMeters}`, 0).toLowerCase()}`;
  const rootFolderId = `folder_${planSeed}_root`;
  const elevationSuffix =
    Math.abs(elevationOffsetMeters) > 1e-4
      ? `_${elevationOffsetMeters > 0 ? `+${elevationOffsetMeters}m` : `${elevationOffsetMeters}m`}`
      : '';
  const rootFolderName = `CAD环境搭建_${baseDrawing.drawingName}${elevationSuffix}`;
  const groundY = roundMeters(baseDrawing.groundYMeters + elevationOffsetMeters);

  // 解析卡片内交互挑选的真实模型映射（roleModelAssetPaths -> CadRoleAssetMapping）
  const resolveExplicitModelMapping = (
    role: 'rack_storage' | 'conveyor_path' | 'wall' | 'column',
  ): CadRoleAssetMapping | undefined => {
    if (options.assetMappings?.[role]) return options.assetMappings[role];
    const requestedPath = options.roleModelAssetPaths?.[role]?.trim();
    if (!requestedPath || !options.availableLibraryAssets) return undefined;
    const hit = options.availableLibraryAssets.find(
      (a) => a.kind === 'model' && (a.path === requestedPath || a.sourceUrl === requestedPath),
    );
    if (!hit) return undefined;
    const spec = createCadModelSpecFromAssetEntry(hit);
    return spec ? { kind: 'model_asset', template: spec } : undefined;
  };

  // 提取门洞开口（door_opening 图层）供墙体自动切洞留出通行口
  const doorOpenings: Array<{ x: number; z: number; widthMeters: number; layerName: string }> = [];
  if (enableDoorCutouts) {
    for (const layer of activeLayers) {
      if (layer.classification.role !== 'door_opening') continue;
      for (const inst of layer.instances) {
        const w = clampNumber(Math.max(inst.widthMeters, inst.depthMeters), 0.8, 8, 1.5);
        doorOpenings.push({
          x: inst.centerX,
          z: inst.centerZ,
          widthMeters: roundMeters(w),
          layerName: layer.layerName,
        });
      }
      for (const poly of layer.polylines) {
        const span = Math.max(poly.widthMeters, poly.depthMeters, poly.lengthMeters * 0.65);
        if (span < 0.6 || span > 12) continue;
        doorOpenings.push({
          x: poly.centerX,
          z: poly.centerZ,
          widthMeters: roundMeters(clampNumber(span, 0.8, 8, 1.5)),
          layerName: layer.layerName,
        });
      }
    }
  }

  const entities: CadPlannedEntitySpec[] = [];
  const groupBuckets: Record<CadPlanGroupKey, string[]> = {
    floor: [],
    wall_column: [],
    rack: [],
    conveyor: [],
    zone: [],
  };

  const pushPlannedEntity = (spec: CadPlannedEntitySpec) => {
    entities.push(spec);
    groupBuckets[spec.group].push(spec.id);
  };

  // 1. 车间地面（薄立方体地坪板，顶面严格贴齐 y = groundY）
  let floorCount = 0;
  const floorWidth = roundMeters(Math.max(2, floorBounds.size.x + floorPaddingMeters * 2));
  const floorDepth = roundMeters(Math.max(2, floorBounds.size.z + floorPaddingMeters * 2));
  if (generateFloor) {
    const floorId = `entity_${planSeed}_floor_1`;
    pushPlannedEntity({
      id: floorId,
      name: `车间地面_${baseDrawing.drawingName}`,
      group: 'floor',
      category: 'floor',
      sourceLayerName:
        activeLayers.find((l) => l.classification.role === 'floor_boundary')?.layerName ??
        '图纸主体边界',
      kind: 'mesh',
      meshKind: 'cube',
      materialColor: floorColor,
      position: {
        x: floorBounds.center.x,
        y: roundMeters(groundY - floorThicknessMeters / 2),
        z: floorBounds.center.z,
      },
      rotation: { x: 0, y: 0, z: 0 },
      scale: {
        x: floorWidth,
        y: floorThicknessMeters,
        z: floorDepth,
      },
    });
    floorCount = 1;
  }

  // 2. 墙体（支持 door_opening 自动切分为左墙 + 门楣过梁 + 右墙）与立柱
  const wallMapping = resolveExplicitModelMapping('wall');
  const cappedWalls = wallSegments.slice(0, maxPerCategory);
  if (wallSegments.length > maxPerCategory) {
    warnings.push(
      `墙体线段共 ${wallSegments.length} 段，已按单类安全上限截取前 ${maxPerCategory} 段生成实体。`,
    );
  }
  let wallCount = 0;
  let doorCutoutAppliedCount = 0;
  const doorHitTolerance = Math.max(0.6, wallThicknessMeters * 2.5);

  const emitWallPiece = (params: {
    idSuffix: string;
    name: string;
    layerName: string;
    midX: number;
    midZ: number;
    bottomY: number;
    pieceHeight: number;
    pieceLength: number;
    rotationY: number;
    indexSeed: number;
    categoryOverride?: CadEnvPlanPreviewItem['category'];
  }) => {
    const entityId = `entity_${planSeed}_wall_${params.idSuffix}`;
    if (wallMapping?.kind === 'model_asset' && params.categoryOverride !== 'door_opening') {
      const code = `WALL-${createShortCode(entityId, params.indexSeed)}`;
      pushPlannedEntity({
        id: entityId,
        name: params.name,
        group: 'wall_column',
        category: 'wall',
        sourceLayerName: params.layerName,
        kind: 'model',
        assetCode: code,
        position: { x: params.midX, y: params.bottomY, z: params.midZ },
        rotation: { x: 0, y: params.rotationY, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        modelSpec: {
          ...wallMapping.template,
          parameterValues: buildAdjustedParameterValues(wallMapping.template, {
            lengthMeters: params.pieceLength,
            depthMeters: wallThicknessMeters,
            heightMeters: params.pieceHeight,
          }),
        },
      });
    } else {
      const color =
        wallMapping?.kind === 'builtin_mesh' && wallMapping.materialColor
          ? normalizeHexColor(wallMapping.materialColor, wallColor)
          : wallColor;
      pushPlannedEntity({
        id: entityId,
        name: params.name,
        group: 'wall_column',
        category: params.categoryOverride ?? 'wall',
        sourceLayerName: params.layerName,
        kind: 'mesh',
        meshKind: 'cube',
        materialColor: color,
        position: {
          x: params.midX,
          y: roundMeters(params.bottomY + params.pieceHeight / 2),
          z: params.midZ,
        },
        rotation: { x: 0, y: params.rotationY, z: 0 },
        scale: {
          x: roundMeters(params.pieceLength),
          y: roundMeters(params.pieceHeight),
          z: wallThicknessMeters,
        },
      });
    }
    wallCount += 1;
  };

  for (const [idx, seg] of cappedWalls.entries()) {
    const dx = seg.end.x - seg.start.x;
    const dz = seg.end.z - seg.start.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.15) continue;
    const ux = dx / segLen;
    const uz = dz / segLen;

    // 检查是否有门洞投影落在该墙段上
    const rawIntervals: Array<[number, number]> = [];
    if (doorOpenings.length > 0 && segLen >= 1.2) {
      for (const door of doorOpenings) {
        const relX = door.x - seg.start.x;
        const relZ = door.z - seg.start.z;
        const t = relX * ux + relZ * uz;
        const perp = Math.abs(-relX * uz + relZ * ux);
        if (perp <= doorHitTolerance && t >= 0.1 && t <= segLen - 0.1) {
          const halfW = Math.min(door.widthMeters / 2, segLen * 0.46);
          const s0 = Math.max(0, t - halfW);
          const s1 = Math.min(segLen, t + halfW);
          if (s1 - s0 >= 0.5) {
            rawIntervals.push([s0, s1]);
          }
        }
      }
    }

    if (rawIntervals.length === 0) {
      emitWallPiece({
        idSuffix: `${idx + 1}`,
        name: `墙体_${String(idx + 1).padStart(2, '0')}`,
        layerName: seg.layerName,
        midX: roundMeters((seg.start.x + seg.end.x) / 2),
        midZ: roundMeters((seg.start.z + seg.end.z) / 2),
        bottomY: groundY,
        pieceHeight: wallHeightMeters,
        pieceLength: seg.lengthMeters,
        rotationY: seg.rotationY,
        indexSeed: idx,
      });
      continue;
    }

    // 合并重叠门洞区间并切分为：左墙 / 中间墙 + 门楣过梁 + 右墙
    rawIntervals.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [s0, s1] of rawIntervals) {
      const last = merged.at(-1);
      if (last && s0 <= last[1] + 0.15) {
        last[1] = Math.max(last[1], s1);
      } else {
        merged.push([s0, s1]);
      }
    }

    let cursor = 0;
    let partIdx = 1;
    for (const [openStart, openEnd] of merged) {
      if (openStart - cursor >= 0.2) {
        const pieceLen = openStart - cursor;
        const centerT = (cursor + openStart) / 2;
        emitWallPiece({
          idSuffix: `${idx + 1}_p${partIdx}`,
          name: `墙体_${String(idx + 1).padStart(2, '0')}_段${partIdx}`,
          layerName: seg.layerName,
          midX: roundMeters(seg.start.x + ux * centerT),
          midZ: roundMeters(seg.start.z + uz * centerT),
          bottomY: groundY,
          pieceHeight: wallHeightMeters,
          pieceLength: pieceLen,
          rotationY: seg.rotationY,
          indexSeed: idx * 10 + partIdx,
        });
        partIdx += 1;
      }

      const lintelHeight = roundMeters(wallHeightMeters - doorHeightMeters);
      const openLen = openEnd - openStart;
      if (lintelHeight >= 0.18 && openLen >= 0.4) {
        const centerT = (openStart + openEnd) / 2;
        emitWallPiece({
          idSuffix: `${idx + 1}_lintel${partIdx}`,
          name: `门楣过梁_${String(idx + 1).padStart(2, '0')}_${partIdx}`,
          layerName: seg.layerName,
          midX: roundMeters(seg.start.x + ux * centerT),
          midZ: roundMeters(seg.start.z + uz * centerT),
          bottomY: roundMeters(groundY + doorHeightMeters),
          pieceHeight: lintelHeight,
          pieceLength: openLen,
          rotationY: seg.rotationY,
          indexSeed: idx * 10 + partIdx,
          categoryOverride: 'door_opening',
        });
      }
      doorCutoutAppliedCount += 1;
      partIdx += 1;
      cursor = openEnd;
    }

    if (segLen - cursor >= 0.2) {
      const pieceLen = segLen - cursor;
      const centerT = (cursor + segLen) / 2;
      emitWallPiece({
        idSuffix: `${idx + 1}_p${partIdx}`,
        name: `墙体_${String(idx + 1).padStart(2, '0')}_段${partIdx}`,
        layerName: seg.layerName,
        midX: roundMeters(seg.start.x + ux * centerT),
        midZ: roundMeters(seg.start.z + uz * centerT),
        bottomY: groundY,
        pieceHeight: wallHeightMeters,
        pieceLength: pieceLen,
        rotationY: seg.rotationY,
        indexSeed: idx * 10 + partIdx,
      });
    }
  }

  const columnMapping = resolveExplicitModelMapping('column');
  const cappedColumns = columns.slice(0, maxPerCategory);
  if (columns.length > maxPerCategory) {
    warnings.push(
      `立柱共 ${columns.length} 根，已按单类安全上限截取前 ${maxPerCategory} 根生成实体。`,
    );
  }
  let columnCount = 0;
  for (const [idx, col] of cappedColumns.entries()) {
    const entityId = `entity_${planSeed}_col_${idx + 1}`;
    const name = `立柱_${String(idx + 1).padStart(2, '0')}`;
    if (columnMapping?.kind === 'model_asset') {
      const code = `COL-${createShortCode(entityId, idx)}`;
      pushPlannedEntity({
        id: entityId,
        name,
        group: 'wall_column',
        category: 'column',
        sourceLayerName: col.layerName,
        kind: 'model',
        assetCode: code,
        position: { x: col.position.x, y: groundY, z: col.position.z },
        rotation: { x: 0, y: col.rotationY, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        modelSpec: {
          ...columnMapping.template,
          parameterValues: buildAdjustedParameterValues(columnMapping.template, {
            lengthMeters: col.widthMeters,
            depthMeters: col.depthMeters,
            heightMeters: columnHeightMeters,
          }),
        },
      });
    } else {
      const color =
        columnMapping?.kind === 'builtin_mesh' && columnMapping.materialColor
          ? normalizeHexColor(columnMapping.materialColor, columnColor)
          : columnColor;
      pushPlannedEntity({
        id: entityId,
        name,
        group: 'wall_column',
        category: 'column',
        sourceLayerName: col.layerName,
        kind: 'mesh',
        meshKind:
          columnMapping?.kind === 'builtin_mesh' && columnMapping.meshKind
            ? columnMapping.meshKind
            : 'cube',
        materialColor: color,
        position: {
          x: col.position.x,
          y: roundMeters(groundY + columnHeightMeters / 2),
          z: col.position.z,
        },
        rotation: { x: 0, y: col.rotationY, z: 0 },
        scale: {
          x: col.widthMeters,
          y: columnHeightMeters,
          z: col.depthMeters,
        },
      });
    }
    columnCount += 1;
  }

  // 3. 库位与货架（优先使用显式 assetMapping 或自动匹配的工程货架模型；无外部 GLB 时生成精准对齐的原生 Locator 虚拟货格线框）
  const autoRackModel = autoMatchRoleModelSpec(
    'rack_storage',
    options.sceneForAssetMatching,
    options.availableLibraryAssets,
  );
  const rackMapping: CadRoleAssetMapping =
    resolveExplicitModelMapping('rack_storage') ??
    (autoRackModel
      ? { kind: 'model_asset', template: autoRackModel }
      : { kind: 'locator', layers: rackLayers, heightMeters: rackHeightMeters });

  const cappedRacks = racks.slice(0, maxPerCategory);
  if (racks.length > maxPerCategory) {
    warnings.push(
      `货架/库位共 ${racks.length} 组，已按单类安全上限截取前 ${maxPerCategory} 组生成实体。`,
    );
  }
  let rackCount = 0;
  let rackAssetLabel = '虚拟库位定位线框 (Locator)';
  for (const [idx, rack] of cappedRacks.entries()) {
    const entityId = `entity_${planSeed}_rack_${idx + 1}`;
    const name = rack.name || `货架库位_${String(idx + 1).padStart(2, '0')}`;

    if (rackMapping.kind === 'model_asset') {
      rackAssetLabel = `模型资产 (${rackMapping.template.displayName})`;
      const prefix = rackMapping.template.defaultAssetCodePrefix || 'RACK';
      const code = `${prefix}-${createShortCode(entityId, idx)}`;
      pushPlannedEntity({
        id: entityId,
        name,
        group: 'rack',
        category: 'rack_storage',
        sourceLayerName: rack.layerName,
        kind: 'model',
        assetCode: code,
        position: { x: rack.position.x, y: groundY, z: rack.position.z },
        rotation: { x: 0, y: rack.rotationY, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        modelSpec: {
          ...rackMapping.template,
          parameterValues: buildAdjustedParameterValues(rackMapping.template, {
            lengthMeters: rack.lengthMeters,
            depthMeters: rack.depthMeters,
            heightMeters: rackHeightMeters,
            columns: rack.inferredColumns,
            layers: rackLayers,
          }),
        },
      });
    } else if (rackMapping.kind === 'builtin_mesh') {
      rackAssetLabel = '内置三维货架体块 (Cube)';
      pushPlannedEntity({
        id: entityId,
        name,
        group: 'rack',
        category: 'rack_storage',
        sourceLayerName: rack.layerName,
        kind: 'mesh',
        meshKind: rackMapping.meshKind ?? 'cube',
        materialColor: normalizeHexColor(rackMapping.materialColor, '#f59e0b'),
        position: {
          x: rack.position.x,
          y: roundMeters(groundY + rackHeightMeters / 2),
          z: rack.position.z,
        },
        rotation: { x: 0, y: rack.rotationY, z: 0 },
        scale: {
          x: rack.lengthMeters,
          y: rackHeightMeters,
          z: rack.depthMeters,
        },
      });
    } else {
      const targetLayers = Math.max(1, Math.min(30, rackMapping.layers ?? rackLayers));
      const totalHeight = Math.max(0.5, rackMapping.heightMeters ?? rackHeightMeters);
      const cols = Math.max(1, rack.inferredColumns);
      const cellLength = roundMeters(Math.max(0.2, rack.lengthMeters / cols));
      const cellWidth = roundMeters(Math.max(0.2, rack.depthMeters));
      const cellHeight = roundMeters(Math.max(0.2, totalHeight / targetLayers));
      // Locator 第 0 列中心在本地 x=0，整排中心在 localCenterX = (cols - 1) * cellLength / 2
      const localCenterX = ((cols - 1) * cellLength) / 2;
      const anchorX = roundMeters(rack.position.x - localCenterX * Math.cos(rack.rotationY));
      const anchorZ = roundMeters(rack.position.z + localCenterX * Math.sin(rack.rotationY));
      const aislePrefix = rackMapping.aisleCodePrefix?.trim() || 'A';

      pushPlannedEntity({
        id: entityId,
        name,
        group: 'rack',
        category: 'rack_storage',
        sourceLayerName: rack.layerName,
        kind: 'locator',
        assetId: `LOC-${createShortCode(entityId, idx)}`,
        position: { x: anchorX, y: groundY, z: anchorZ },
        rotation: { x: 0, y: rack.rotationY, z: 0 },
        cellLengthMeters: cellLength,
        cellWidthMeters: cellWidth,
        cellHeightMeters: cellHeight,
        columns: cols,
        layers: targetLayers,
        rowNumber: idx + 1,
        aisleCode: `${aislePrefix}${String(Math.floor(idx / 2) + 1).padStart(2, '0')}`,
      });
    }
    rackCount += 1;
  }

  // 4. 输送与通道 + 可仿真 AgvSpawner 路网
  const autoConveyorModel = autoMatchRoleModelSpec(
    'conveyor_path',
    options.sceneForAssetMatching,
    options.availableLibraryAssets,
  );
  const conveyorMapping: CadRoleAssetMapping =
    resolveExplicitModelMapping('conveyor_path') ??
    (autoConveyorModel
      ? { kind: 'model_asset', template: autoConveyorModel }
      : { kind: 'builtin_mesh', meshKind: 'cube', materialColor: conveyorColor });

  // 提取专属于可仿真 AgvSpawner 的轨迹（agv_network 图层或显式开启 enableAgvSpawner 时的 agvMap 轨迹）
  const agvNetworkLayers = activeLayers.filter((l) => l.classification.role === 'agv_network');
  const shouldBuildAgvSpawner =
    agvNetworkLayers.length > 0 || Boolean(options.enableAgvSpawner);
  const agvTrackPointPolylines: Array<{ name: string; layerName: string; points: Array<{ x: number; z: number }> }> = [];

  for (const layer of agvNetworkLayers) {
    for (const [pIdx, poly] of layer.polylines.entries()) {
      if (poly.points.length >= 2 && poly.lengthMeters >= 0.5) {
        agvTrackPointPolylines.push({
          name: `AGV路段_${pIdx + 1}`,
          layerName: layer.layerName,
          points: poly.points,
        });
      }
    }
  }
  const isAgvLayerName = (layerName: string): boolean =>
    /(?:^|[-_.\s])agv(?:$|[-_.\s])|agv[-_.\s]?(?:route|path|line|track|net)|导引|磁条/i.test(
      layerName,
    );

  if (options.enableAgvSpawner) {
    for (const p of conveyorPaths) {
      if ((p.source === 'agvMap' || isAgvLayerName(p.layerName)) && p.points.length >= 2) {
        agvTrackPointPolylines.push({
          name: p.name,
          layerName: p.layerName,
          points: p.points,
        });
      }
    }
  }

  let agvSpawnerCount = 0;
  let agvTotalNodeCount = 0;
  if (shouldBuildAgvSpawner && agvTrackPointPolylines.length > 0) {
    const nodes: AgvBusinessNode[] = [];
    const tracks: AgvMapTrack[] = [];
    const stations: AgvMapStation[] = [];
    const SNAP_METERS = 0.2;

    const findOrCreateAgvNode = (pt: { x: number; z: number }): AgvBusinessNode => {
      for (const existing of nodes) {
        if (Math.hypot(existing.x - pt.x, existing.y - pt.z) <= SNAP_METERS) {
          return existing;
        }
      }
      const id = `N${String(nodes.length + 1).padStart(3, '0')}`;
      const created: AgvBusinessNode = {
        id,
        name: `路网节点_${id}`,
        x: roundMeters(pt.x),
        y: roundMeters(pt.z),
      };
      nodes.push(created);
      return created;
    };

    for (const [tIdx, poly] of agvTrackPointPolylines.entries()) {
      const fromNode = findOrCreateAgvNode(poly.points[0]);
      const toNode = findOrCreateAgvNode(poly.points[poly.points.length - 1]);
      if (fromNode.id === toNode.id && poly.points.length < 3) continue;
      tracks.push({
        id: `T${String(tIdx + 1).padStart(3, '0')}`,
        fromNodeId: fromNode.id,
        toNodeId: toNode.id,
        name: poly.name,
        bidirectional: true,
        points: poly.points.map((pt) => ({ x: roundMeters(pt.x), y: roundMeters(pt.z) })),
      });
    }

    // 将度数 === 1 的端点识别为收发作业站点
    const degreeByNode = new Map<string, number>();
    for (const tr of tracks) {
      degreeByNode.set(tr.fromNodeId, (degreeByNode.get(tr.fromNodeId) ?? 0) + 1);
      degreeByNode.set(tr.toNodeId, (degreeByNode.get(tr.toNodeId) ?? 0) + 1);
    }
    for (const node of nodes) {
      if ((degreeByNode.get(node.id) ?? 0) <= 1 && stations.length < 64) {
        const stId = `ST${String(stations.length + 1).padStart(2, '0')}`;
        stations.push({
          id: stId,
          name: `作业站点_${stId}`,
          nodeId: node.id,
          x: node.x,
          y: node.y,
        });
      }
    }

    if (nodes.length > 0 && tracks.length > 0) {
      const spawnerEntityId = `entity_${planSeed}_agv_spawner_1`;
      const agvMapDef: AgvMapDefinition = {
        schemaVersion: 1,
        id: `agv_map_${planSeed}`,
        name: `${baseDrawing.drawingName}_AGV路网`,
        nodes,
        tracks,
        ...(stations.length > 0 ? { stations } : {}),
      };
      pushPlannedEntity({
        id: spawnerEntityId,
        name: `AGV车队仿真路网_${baseDrawing.drawingName}`,
        group: 'conveyor',
        category: 'agv_network',
        sourceLayerName: agvTrackPointPolylines[0].layerName,
        kind: 'agv_spawner',
        spawnerCode: 'AGV_FLEET_01',
        position: { x: 0, y: groundY, z: 0 },
        agvMap: agvMapDef,
      });
      agvSpawnerCount = 1;
      agvTotalNodeCount = nodes.length;
    }
  }

  const remainingConveyorPaths =
    options.enableAgvSpawner && agvSpawnerCount > 0
      ? conveyorPaths.filter((p) => p.source !== 'agvMap' && !isAgvLayerName(p.layerName))
      : conveyorPaths;

  let conveyorCount = 0;
  let conveyorAssetLabel =
    conveyorMapping.kind === 'model_asset'
      ? `模型资产 (${conveyorMapping.template.displayName})`
      : '内置输送线/导引通道体块';

  for (const pathItem of remainingConveyorPaths) {
    if (conveyorCount >= maxPerCategory) {
      warnings.push(`输送与通道段数超过上限 ${maxPerCategory}，已截断后续线段。`);
      break;
    }
    for (let segIdx = 0; segIdx < pathItem.points.length - 1; segIdx += 1) {
      if (conveyorCount >= maxPerCategory) break;
      const start = pathItem.points[segIdx];
      const end = pathItem.points[segIdx + 1];
      const dx = end.x - start.x;
      const dz = end.z - start.z;
      const segLength = roundMeters(Math.hypot(dx, dz));
      if (segLength < 0.25) continue;

      const rotY = roundMeters(Math.atan2(-dz, dx));
      const midX = roundMeters((start.x + end.x) / 2);
      const midZ = roundMeters((start.z + end.z) / 2);
      const entityId = `entity_${planSeed}_conv_${conveyorCount + 1}`;
      const isAgv = pathItem.source === 'agvMap';
      const segSuffix = pathItem.points.length > 2 ? `_${segIdx + 1}` : '';
      const name = `${pathItem.name}${segSuffix}`;

      if (conveyorMapping.kind === 'model_asset' && !isAgv) {
        const prefix = conveyorMapping.template.defaultAssetCodePrefix || 'CONV';
        const code = `${prefix}-${createShortCode(entityId, conveyorCount)}`;
        pushPlannedEntity({
          id: entityId,
          name,
          group: 'conveyor',
          category: 'conveyor_path',
          sourceLayerName: pathItem.layerName,
          kind: 'model',
          assetCode: code,
          position: { x: midX, y: groundY, z: midZ },
          rotation: { x: 0, y: rotY, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
          modelSpec: {
            ...conveyorMapping.template,
            parameterValues: buildAdjustedParameterValues(conveyorMapping.template, {
              lengthMeters: segLength,
              depthMeters: conveyorWidthMeters,
              heightMeters: conveyorElevationMeters,
            }),
          },
        });
      } else {
        if (isAgv && conveyorMapping.kind !== 'model_asset') {
          conveyorAssetLabel = '内置输送线与 AGV 导引通道带';
        }
        const bandHeight = isAgv ? 0.02 : 0.16;
        const centerY = isAgv
          ? roundMeters(groundY + 0.015)
          : roundMeters(groundY + Math.max(bandHeight / 2, conveyorElevationMeters - bandHeight / 2));
        const bandColor = isAgv
          ? '#38bdf8'
          : conveyorMapping.kind === 'builtin_mesh' && conveyorMapping.materialColor
            ? normalizeHexColor(conveyorMapping.materialColor, conveyorColor)
            : conveyorColor;

        pushPlannedEntity({
          id: entityId,
          name,
          group: 'conveyor',
          category: 'conveyor_path',
          sourceLayerName: pathItem.layerName,
          kind: 'mesh',
          meshKind: 'cube',
          materialColor: bandColor,
          position: { x: midX, y: centerY, z: midZ },
          rotation: { x: 0, y: rotY, z: 0 },
          scale: {
            x: segLength,
            y: bandHeight,
            z: isAgv ? roundMeters(Math.min(0.6, conveyorWidthMeters)) : conveyorWidthMeters,
          },
        });
      }
      conveyorCount += 1;
    }
  }

  // 5. 功能分区（使用内置水平 Plane 地面色块面片；Plane 基准边长为 2m，因此 scale = 尺寸 / 2）
  const cappedZones = zones.slice(0, maxPerCategory);
  let zoneCount = 0;
  for (const [idx, zone] of cappedZones.entries()) {
    const entityId = `entity_${planSeed}_zone_${idx + 1}`;
    pushPlannedEntity({
      id: entityId,
      name: zone.name.startsWith('功能分区') ? zone.name : `功能分区_${zone.name}`,
      group: 'zone',
      category: 'zone_annotation',
      sourceLayerName: zone.layerName,
      kind: 'mesh',
      meshKind: 'plane',
      materialColor: zoneColor,
      position: {
        x: zone.center.x,
        y: roundMeters(groundY + 0.006),
        z: zone.center.z,
      },
      rotation: { x: 0, y: zone.rotationY, z: 0 },
      scale: {
        x: roundMeters(Math.max(0.2, zone.widthMeters / 2)),
        y: 1,
        z: roundMeters(Math.max(0.2, zone.depthMeters / 2)),
      },
    });
    zoneCount += 1;
  }

  // 6. 电子安全光墙围栏（security_fence 图层 -> PoiEffect light-wall-fence）
  let securityFenceCount = 0;
  if (enableSecurityFences) {
    for (const layer of activeLayers) {
      if (layer.classification.role !== 'security_fence') continue;
      for (const [pIdx, poly] of layer.polylines.entries()) {
        if (securityFenceCount >= maxPerCategory) break;
        if (poly.points.length < 3) continue;
        const rawPts = [...poly.points];
        if (
          rawPts.length > 3 &&
          Math.hypot(
            rawPts[0].x - rawPts[rawPts.length - 1].x,
            rawPts[0].z - rawPts[rawPts.length - 1].z,
          ) <= 0.05
        ) {
          rawPts.pop();
        }
        if (rawPts.length < 3 || rawPts.length > 128) continue;
        const cx = roundMeters(rawPts.reduce((s, p) => s + p.x, 0) / rawPts.length);
        const cz = roundMeters(rawPts.reduce((s, p) => s + p.z, 0) / rawPts.length);
        const localPts: LightWallFencePoint[] = rawPts.map((pt) => ({
          x: roundMeters(pt.x - cx),
          z: roundMeters(pt.z - cz),
        }));
        if (validateLightWallPoints(localPts) !== null) continue;

        const fenceId = `entity_${planSeed}_fence_${securityFenceCount + 1}`;
        pushPlannedEntity({
          id: fenceId,
          name: `安全电子光墙_${String(securityFenceCount + 1).padStart(2, '0')}`,
          group: 'zone',
          category: 'security_fence',
          sourceLayerName: layer.layerName,
          kind: 'light_wall',
          position: { x: cx, y: groundY, z: cz },
          heightMeters: securityFenceHeightMeters,
          opacity: 0.75,
          primaryColor: '#00e5ff',
          points: localPts,
        });
        securityFenceCount += 1;
        void pIdx;
      }
    }
  }

  const orderedGroupKeys: readonly CadPlanGroupKey[] = [
    'floor',
    'wall_column',
    'rack',
    'conveyor',
    'zone',
  ];
  const groups: CadPlannedGroupSpec[] = orderedGroupKeys
    .filter((key) => groupBuckets[key].length > 0)
    .map((key) => ({
      key,
      folderId: `folder_${planSeed}_${key}`,
      folderName: CAD_PLAN_GROUP_NAMES[key],
      entityIds: groupBuckets[key],
    }));

  const maxSceneHeight = roundMeters(
    Math.max(
      wallCount > 0 ? wallHeightMeters : 0,
      columnCount > 0 ? columnHeightMeters : 0,
      rackCount > 0 ? rackHeightMeters : 0,
      conveyorCount > 0 ? conveyorElevationMeters : 0,
      floorCount > 0 ? floorThicknessMeters : 0,
    ),
  );

  const minBounds: [number, number, number] = [
    roundMeters(floorBounds.center.x - floorWidth / 2),
    roundMeters(groundY - (generateFloor ? floorThicknessMeters : 0)),
    roundMeters(floorBounds.center.z - floorDepth / 2),
  ];
  const maxBounds: [number, number, number] = [
    roundMeters(floorBounds.center.x + floorWidth / 2),
    roundMeters(groundY + maxSceneHeight),
    roundMeters(floorBounds.center.z + floorDepth / 2),
  ];

  const items: CadEnvPlanPreviewItem[] = [];
  if (floorCount > 0) {
    items.push({
      id: 'preview_floor',
      category: 'floor',
      label: '车间地坪底板',
      layerName:
        activeLayers.find((l) => l.classification.role === 'floor_boundary')?.layerName ??
        '主体包络范围',
      count: floorCount,
      dimensionsMeters: `${floorWidth.toFixed(2)}m × ${floorDepth.toFixed(2)}m × ${floorThicknessMeters.toFixed(2)}m`,
      assetMapping: `内置地坪网格 (${floorColor})`,
    });
  }
  if (wallCount > 0) {
    const wallLayers = [...new Set(cappedWalls.map((w) => w.layerName))].join(', ');
    const totalWallLen = cappedWalls.reduce((sum, w) => sum + w.lengthMeters, 0);
    items.push({
      id: 'preview_wall',
      category: 'wall',
      label: '建筑墙体与隔断',
      layerName: wallLayers,
      count: wallCount,
      dimensionsMeters: `总长 ${totalWallLen.toFixed(1)}m / 高 ${wallHeightMeters.toFixed(2)}m / 厚 ${wallThicknessMeters.toFixed(2)}m`,
      assetMapping:
        wallMapping?.kind === 'model_asset'
          ? `模型资产 (${wallMapping.template.displayName})`
          : `内置三维墙体 (${wallColor})`,
    });
  }
  if (columnCount > 0) {
    const colLayers = [...new Set(cappedColumns.map((c) => c.layerName))].join(', ');
    const sampleCol = cappedColumns[0];
    items.push({
      id: 'preview_column',
      category: 'column',
      label: '厂房结构立柱',
      layerName: colLayers,
      count: columnCount,
      dimensionsMeters: `截面约 ${sampleCol.widthMeters.toFixed(2)}m × ${sampleCol.depthMeters.toFixed(2)}m / 高 ${columnHeightMeters.toFixed(2)}m`,
      assetMapping:
        columnMapping?.kind === 'model_asset'
          ? `模型资产 (${columnMapping.template.displayName})`
          : `内置结构立柱 (${columnColor})`,
    });
  }
  if (rackCount > 0) {
    const rackLayersText = [...new Set(cappedRacks.map((r) => r.layerName))].join(', ');
    const sampleRack = cappedRacks[0];
    items.push({
      id: 'preview_rack',
      category: 'rack_storage',
      label: '库位与货架组',
      layerName: rackLayersText,
      count: rackCount,
      dimensionsMeters: `典型 ${sampleRack.lengthMeters.toFixed(2)}m × ${sampleRack.depthMeters.toFixed(2)}m × ${rackHeightMeters.toFixed(2)}m`,
      assetMapping: rackAssetLabel,
    });
  }
  if (conveyorCount > 0) {
    const convLayersText = [...new Set(conveyorPaths.map((c) => c.layerName))].join(', ');
    const totalConvLen = conveyorPaths.reduce((sum, c) => sum + c.totalLengthMeters, 0);
    items.push({
      id: 'preview_conveyor',
      category: 'conveyor_path',
      label: '输送线与导引路径',
      layerName: convLayersText,
      count: conveyorCount,
      dimensionsMeters: `总路径长 ${totalConvLen.toFixed(1)}m / 宽 ${conveyorWidthMeters.toFixed(2)}m`,
      assetMapping: conveyorAssetLabel,
    });
  }
  if (zoneCount > 0) {
    const zoneLayersText = [...new Set(cappedZones.map((z) => z.layerName))].join(', ');
    items.push({
      id: 'preview_zone',
      category: 'zone_annotation',
      label: '功能分区标识面',
      layerName: zoneLayersText,
      count: zoneCount,
      dimensionsMeters: cappedZones
        .slice(0, 3)
        .map((z) => z.name)
        .join('、'),
      assetMapping: `地面功能分区面片 (${zoneColor})`,
    });
  }
  if (doorCutoutAppliedCount > 0) {
    items.push({
      id: 'preview_doors',
      category: 'door_opening',
      label: '通行门洞切墙与过梁',
      layerName: [...new Set(doorOpenings.map((d) => d.layerName))].join(', '),
      count: doorCutoutAppliedCount,
      dimensionsMeters: `通行净高 ${doorHeightMeters.toFixed(2)}m`,
      assetMapping: '左墙 + 门楣过梁 + 右墙贯通切分',
    });
  }
  if (agvSpawnerCount > 0) {
    items.push({
      id: 'preview_agv_spawner',
      category: 'agv_network',
      label: '可仿真 AGV 拓扑路网',
      layerName: agvTrackPointPolylines[0]?.layerName ?? 'AGV_MAP',
      count: agvSpawnerCount,
      dimensionsMeters: `${agvTotalNodeCount} 个路网节点 / ${agvTrackPointPolylines.length} 条导引轨迹`,
      assetMapping: 'DeviceSpawner + AgvMap 原生仿真组件',
    });
  }
  if (securityFenceCount > 0) {
    items.push({
      id: 'preview_security_fence',
      category: 'security_fence',
      label: '电子安全光墙围栏',
      layerName: activeLayers
        .filter((l) => l.classification.role === 'security_fence')
        .map((l) => l.layerName)
        .join(', '),
      count: securityFenceCount,
      dimensionsMeters: `光墙高度 ${securityFenceHeightMeters.toFixed(2)}m`,
      assetMapping: 'PoiEffect (light-wall-fence)',
    });
  }

  const totalBusinessEntities = entities.length;
  const counts = {
    floors: floorCount,
    walls: wallCount,
    columns: columnCount,
    racks: rackCount,
    conveyors: conveyorCount,
    zones: zoneCount,
    ...(doorCutoutAppliedCount > 0 ? { doorOpenings: doorCutoutAppliedCount } : {}),
    ...(agvSpawnerCount > 0 ? { agvSpawners: agvSpawnerCount } : {}),
    ...(securityFenceCount > 0 ? { securityFences: securityFenceCount } : {}),
    totalEntities: totalBusinessEntities,
  };

  const plan: CadEnvironmentPlan = {
    schemaVersion: 1,
    planId: planSeed,
    cadEntityId: baseDrawing.cadEntityId,
    drawingName: baseDrawing.drawingName,
    rootFolderId,
    rootFolderName,
    sourceUnitName: baseDrawing.unitInfo.sourceUnitName,
    unitScaleToMeters: baseDrawing.unitInfo.unitScaleToMeters,
    boundsMeters: {
      width: floorWidth,
      depth: floorDepth,
      height: maxSceneHeight,
      min: minBounds,
      max: maxBounds,
    },
    options: {
      wallHeightMeters,
      wallThicknessMeters,
      columnHeightMeters,
      generateFloor,
      floorColor,
      ...(Math.abs(elevationOffsetMeters) > 1e-4 ? { elevationOffsetMeters } : {}),
      enableDoorCutouts,
      enableAgvSpawner: shouldBuildAgvSpawner,
      enableSecurityFences,
    },
    counts,
    groups,
    entities,
    warnings,
  };

  const summaryParts: string[] = [];
  if (floorCount > 0) summaryParts.push(`地面 ${floorCount} 块`);
  if (wallCount > 0) summaryParts.push(`墙体 ${wallCount} 段`);
  if (doorCutoutAppliedCount > 0) summaryParts.push(`门洞切口 ${doorCutoutAppliedCount} 处`);
  if (columnCount > 0) summaryParts.push(`立柱 ${columnCount} 根`);
  if (rackCount > 0) summaryParts.push(`货架/库位 ${rackCount} 组`);
  if (conveyorCount > 0) summaryParts.push(`输送/路径 ${conveyorCount} 段`);
  if (agvSpawnerCount > 0) summaryParts.push(`可仿真 AGV 路网 ${agvSpawnerCount} 套`);
  if (securityFenceCount > 0) summaryParts.push(`安全光墙 ${securityFenceCount} 道`);
  if (zoneCount > 0) summaryParts.push(`分区 ${zoneCount} 个`);

  const availableLayers: CadEnvPlanLayerOption[] = activeLayers.map((l) => ({
    layerName: l.layerName,
    role: l.classification.role,
    elementCount:
      l.polylines.length + l.instances.length + l.annotations.length || l.metrics.entityCount,
  }));

  const availableModelAssets: CadEnvPlanModelAssetOption[] = (
    options.availableLibraryAssets ?? []
  )
    .filter((a) => a.kind === 'model' && a.libraryKind !== 'environment' && a.path && a.sourceUrl)
    .slice(0, 60)
    .map((a) => ({
      assetPath: a.path,
      sourceUrl: a.sourceUrl,
      displayName: a.displayName?.trim() || a.name,
      ...(a.deviceType ? { deviceType: a.deviceType } : {}),
    }));

  const card: CadEnvPlanCardPayload = {
    cardType: 'cad_env_plan',
    planId: plan.planId,
    title: `CAD 环境搭建方案：${baseDrawing.drawingName}${elevationSuffix}`,
    summary:
      summaryParts.length > 0
        ? `范围 ${floorWidth.toFixed(1)}m × ${floorDepth.toFixed(1)}m（源单位 ${baseDrawing.unitInfo.sourceUnitName} → m${Math.abs(elevationOffsetMeters) > 1e-4 ? `，标高 ${elevationOffsetMeters}m` : ''}），预计生成 ${summaryParts.join('、')}（共 ${totalBusinessEntities} 个三维实体）。`
        : `图纸范围 ${floorWidth.toFixed(1)}m × ${floorDepth.toFixed(1)}m，当前配置未匹配到可生成的三维图元，可在卡片内下拉修改图层角色后刷新预览。`,
    cadEntityId: baseDrawing.cadEntityId,
    drawingName: baseDrawing.drawingName,
    sourceUnitName: baseDrawing.unitInfo.sourceUnitName,
    unitScaleToMeters: baseDrawing.unitInfo.unitScaleToMeters,
    boundsMeters: plan.boundsMeters,
    options: plan.options,
    counts: plan.counts,
    items,
    warnings,
    availableLayers,
    ...(availableModelAssets.length > 0 ? { availableModelAssets } : {}),
    ...(options.layerRoleOverrides ? { layerRoleOverrides: { ...options.layerRoleOverrides } } : {}),
    ...(options.roleModelAssetPaths ? { roleModelAssetPaths: { ...options.roleModelAssetPaths } } : {}),
    frozenPlan: plan,
  };

  return { plan, card };
}
