import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readUtf8File } from '../shared/strictUtf8.js';

export const DIST_COLD_HOT_MANIFEST_FORMAT = 'zending-dist-cold-hot-manifest';
export const DIST_COLD_HOT_MANIFEST_VERSION = 1;
export const DEFAULT_COLD_HOT_CELL_SIZE_METERS = 40;
export const DEFAULT_COLD_HOT_MAX_ENTITIES_PER_CHUNK = 256;
export const DEFAULT_COLD_CHUNKS_SUBDIR = 'cold-chunks';
export const DEFAULT_HOT_MANIFEST_FILE_NAME = 'hot-manifest.json';
export const SCENE_META_COLD_CHUNK_KEY = 'chunk_scene_meta';

export type Vector3Tuple = [number, number, number];

export type Vector3Like = {
  x: number;
  y: number;
  z: number;
};

export type TransformLike = {
  position: Vector3Like;
  rotation: Vector3Like;
  scale: Vector3Like;
  [key: string]: unknown;
};

export type BoundsTuple = {
  min: Vector3Tuple;
  max: Vector3Tuple;
};

export type SceneEntityLike = {
  id: string;
  name: string;
  isFolder?: boolean;
  visible?: boolean;
  locked?: boolean;
  parentId: string | null;
  childrenIds: string[];
  components: Record<string, unknown>;
  [key: string]: unknown;
};

export type SceneDocumentLike = {
  id: string;
  name: string;
  entityIds: string[];
  entities: Record<string, SceneEntityLike>;
  selectedEntityId: string | null;
  mqttConfig?: Record<string, unknown>;
  sceneSettings: Record<string, unknown>;
  fetchConfig?: Record<string, unknown>;
  [key: string]: unknown;
};

export type SceneFileEnvelopeLike = {
  version: number;
  scene: SceneDocumentLike;
  [key: string]: unknown;
};

export type DistColdHotSplitMode = 'spatial-grid' | 'entity-batch';

export type DistColdHotSplitOptions = {
  /** 显式 opt-in 开关，默认 false（绝不改变默认发布包行为）。 */
  enabled?: boolean;
  /** 冷分片切分策略：默认按 2D XZ 空间网格切分并在超限时分批。 */
  mode?: DistColdHotSplitMode;
  /** 空间网格步长（米），默认 40。 */
  cellSizeMeters?: number;
  /** 单个冷分片最大实体数，默认 256。 */
  maxEntitiesPerChunk?: number;
  /** 冷分片输出子目录（相对路径），默认 cold-chunks。 */
  coldChunksSubdir?: string;
  /** 热清单文件名，默认 hot-manifest.json。 */
  hotManifestFileName?: string;
};

export type HotEntityAssetRef =
  | {
      kind: 'model';
      sourcePath: string;
      sourceUrl: string;
      assetCode: string;
      lengthUnit: string;
      unitScaleToMeters: number;
      assetRevision?: string;
      /** 仅在 modelAsset 本身缺失常见标量键时记录原存在键，确保 100% 字段级无损还原。 */
      presentHotKeys?: string[];
    }
  | {
      kind: 'mesh';
      meshKind: string;
      materialColor: string;
    }
  | {
      kind: 'array-instance';
      sourceEntityId: string;
    }
  | {
      kind: 'skybox';
      sourceUrl: string;
      format?: string;
    }
  | {
      kind: 'cad-reference';
      sourceUrl: string;
    }
  | {
      kind: 'light';
      lightKind: string;
    }
  | {
      kind: 'camera';
    }
  | {
      kind: 'folder';
    }
  | {
      kind: 'generic';
    };

export type HotEntityEntry = {
  id: string;
  name: string;
  assetRef: HotEntityAssetRef | null;
  transform: TransformLike | null;
  bounds: BoundsTuple;
  chunkKey: string;
  parentId: string | null;
  childrenIds: string[];
  isFolder?: boolean;
  visible?: boolean;
  locked?: boolean;
  /** 标记原实体对象本身是否拥有 components 字段（正常实体均有）。 */
  hasComponents?: boolean;
  /** 标记该实体原 modelAsset 是否存在（便于极轻热项无损合并冷字典）。 */
  hasModelAsset?: boolean;
};

export type DistColdChunkIndexEntry = {
  chunkKey: string;
  kind: 'entity-spatial' | 'entity-batch' | 'scene-cold';
  uri: string;
  entityCount: number;
  boundsMin: Vector3Tuple | null;
  boundsMax: Vector3Tuple | null;
  byteLength: number;
  sha256: string;
};

export type DistHotSceneManifest = {
  format: typeof DIST_COLD_HOT_MANIFEST_FORMAT;
  version: typeof DIST_COLD_HOT_MANIFEST_VERSION;
  optIn: true;
  sourceDocumentSha256: string;
  splitPolicy: {
    mode: DistColdHotSplitMode;
    cellSizeMeters: number;
    maxEntitiesPerChunk: number;
    coldChunksSubdir: string;
  };
  /** 若输入为 { version, scene } 场景文件外层包，记录外层版本与还原标记。 */
  envelope?: {
    wrapped: true;
    version: number;
  };
  id: string;
  name: string;
  selectedEntityId: string | null;
  entityIds: string[];
  camera: unknown;
  environment: unknown;
  skybox: unknown;
  lighting: unknown;
  appearance?: unknown;
  sensitivity?: unknown;
  /** 记录 sceneSettings 中哪些热键原本存在，避免还原时凭空多出 undefined 键。 */
  presentHotSceneSettingKeys: string[];
  /** 记录实体映射中是否存在 entityIds 未覆盖的孤立键，保持 100% 严格一致。 */
  extraEntityMapKeys?: string[];
  chunkIndex: DistColdChunkIndexEntry[];
  entities: HotEntityEntry[];
};

export type ColdEntityMetadataEntry = {
  entityId: string;
  /** 实体顶层除 id/name/isFolder/visible/locked/parentId/childrenIds/components 外的全部字段。 */
  extraTopLevelFields?: Record<string, unknown>;
  /** components.modelAsset 除极轻定位热字段外的参数表、脚本、数据驱动、metaExtensions、inspection 等冷字典。 */
  modelAssetCold?: Record<string, unknown>;
  /** 除 transform 与已拆 modelAsset 之外的所有低频组件（点击绑定、大屏、巡检、产生器、遥测、业务元数据等）。 */
  coldComponents?: Record<string, unknown>;
};

export type ColdSceneMetadataPayload = {
  mqttConfig?: Record<string, unknown>;
  fetchConfig?: Record<string, unknown>;
  hasMqttConfig: boolean;
  hasFetchConfig: boolean;
  /** sceneSettings 中除热骨架之外的全部字段（regionViews/openingAnimation/modelEntrance/historyReplay/viewportScreen 等）。 */
  coldSceneSettings: Record<string, unknown>;
  /** 原 SceneDocument 顶层额外扩展字段。 */
  extraDocumentFields?: Record<string, unknown>;
  /** 若输入为 { version, scene } 包装，保存其除 version/scene 外的额外字段。 */
  extraEnvelopeFields?: Record<string, unknown>;
  /** 原始顶层是否包含 selectedEntityId / sceneSettings 字段标记。 */
  hasSceneSettings: boolean;
};

export type ColdMetadataChunk = {
  format: typeof DIST_COLD_HOT_MANIFEST_FORMAT;
  version: typeof DIST_COLD_HOT_MANIFEST_VERSION;
  chunkKey: string;
  kind: 'entity-spatial' | 'entity-batch' | 'scene-cold';
  entities?: Record<string, ColdEntityMetadataEntry>;
  sceneMeta?: ColdSceneMetadataPayload;
};

export type DistColdHotSplitStats = {
  entityCount: number;
  coldChunkCount: number;
  originalJsonBytes: number;
  hotManifestJsonBytes: number;
  coldChunksTotalJsonBytes: number;
  hotToOriginalRatio: number;
};

export type DistColdHotSplitResult = {
  hotManifest: DistHotSceneManifest;
  coldChunks: Record<string, ColdMetadataChunk>;
  stats: DistColdHotSplitStats;
};

export type WriteDistColdHotDirectoryResult = {
  outputDir: string;
  hotManifestPath: string;
  coldChunkPaths: Record<string, string>;
  totalWrittenFiles: number;
  stats: DistColdHotSplitStats;
};

export type ReadDistColdHotDirectoryOptions = {
  hotManifestFileName?: string;
  /** 仅按需读取指定冷分片；省略时读取全部清单登记的冷分片。 */
  chunkKeys?: readonly string[];
  /** 是否校验每个冷分片的 SHA-256 完整性，默认 true。 */
  verifyIntegrity?: boolean;
  signal?: AbortSignal;
};

const HOT_SCENE_SETTING_KEYS = [
  'camera',
  'environment',
  'skybox',
  'lighting',
  'appearance',
  'sensitivity',
] as const;

const HOT_SCENE_SETTING_KEY_SET = new Set<string>(HOT_SCENE_SETTING_KEYS);

const ENTITY_HOT_TOP_KEYS = new Set([
  'id',
  'name',
  'isFolder',
  'visible',
  'locked',
  'parentId',
  'childrenIds',
  'components',
]);

const MODEL_ASSET_HOT_KEYS = [
  'sourcePath',
  'sourceUrl',
  'assetCode',
  'lengthUnit',
  'unitScaleToMeters',
  'assetRevision',
] as const;

const MODEL_ASSET_HOT_KEY_SET = new Set<string>(MODEL_ASSET_HOT_KEYS);

const KNOWN_DOCUMENT_TOP_KEYS = new Set([
  'id',
  'name',
  'entityIds',
  'entities',
  'selectedEntityId',
  'mqttConfig',
  'sceneSettings',
  'fetchConfig',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function normalizePositiveInteger(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} 必须为 ${min} 至 ${max} 之间的整数。`);
  }
  return value;
}

function normalizePositiveNumber(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} 必须为 ${min} 至 ${max} 之间的有限正数。`);
  }
  return value;
}

function normalizeSafeRelativePath(raw: string | undefined, fallback: string, label: string): string {
  const value = (raw ?? '').trim() || fallback;
  if (path.isAbsolute(value) || value.includes('..') || value.includes('\\')) {
    throw new Error(`${label} 不能包含绝对路径或路径穿越片段：${value}`);
  }
  const trimmed = value.replace(/^\/+|\/+$/g, '');
  if (!trimmed) throw new Error(`${label} 不能为空。`);
  return trimmed;
}

function isSceneFileEnvelope(input: unknown): input is SceneFileEnvelopeLike {
  return isPlainRecord(input)
    && typeof input.version === 'number'
    && isPlainRecord(input.scene)
    && typeof input.scene.id === 'string'
    && isPlainRecord(input.scene.entities);
}

function readFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function extractEntityBounds(entity: SceneEntityLike): BoundsTuple {
  const components = isPlainRecord(entity.components) ? entity.components : {};
  const transform = isPlainRecord(components.transform) ? components.transform : null;
  const pos = transform && isPlainRecord(transform.position) ? transform.position : null;
  const scale = transform && isPlainRecord(transform.scale) ? transform.scale : null;

  const px = readFiniteNumber(pos?.x, 0);
  const py = readFiniteNumber(pos?.y, 0);
  const pz = readFiniteNumber(pos?.z, 0);

  const cadRef = isPlainRecord(components.cadReference) ? components.cadReference : null;
  const cadBounds = cadRef && isPlainRecord(cadRef.bounds) ? cadRef.bounds : null;
  if (
    cadBounds
    && isPlainRecord(cadBounds.min)
    && isPlainRecord(cadBounds.max)
  ) {
    return {
      min: [
        px + readFiniteNumber(cadBounds.min.x, 0),
        py + readFiniteNumber(cadBounds.min.y, 0),
        pz + readFiniteNumber(cadBounds.min.z, 0),
      ],
      max: [
        px + readFiniteNumber(cadBounds.max.x, 0),
        py + readFiniteNumber(cadBounds.max.y, 0),
        pz + readFiniteNumber(cadBounds.max.z, 0),
      ],
    };
  }

  const locator = isPlainRecord(components.locator) ? components.locator : null;
  if (locator) {
    const length = Math.max(0.1, readFiniteNumber(locator.length, 1));
    const width = Math.max(0.1, readFiniteNumber(locator.width, 1));
    const height = Math.max(0.1, readFiniteNumber(locator.height, 1));
    const cols = Math.max(1, readFiniteNumber(locator.columns, 1));
    const layers = Math.max(1, readFiniteNumber(locator.layers, 1));
    const colGap = Math.max(0, readFiniteNumber(locator.columnGap, 0));
    const layerGap = Math.max(0, readFiniteNumber(locator.layerGap, 0));
    const halfX = (cols * length + Math.max(0, cols - 1) * colGap) * 0.5;
    const halfZ = width * 0.5;
    const totalY = layers * height + Math.max(0, layers - 1) * layerGap;
    return {
      min: [px - halfX, py, pz - halfZ],
      max: [px + halfX, py + totalY, pz + halfZ],
    };
  }

  const sx = Math.max(0.5, Math.abs(readFiniteNumber(scale?.x, 1)));
  const sy = Math.max(0.5, Math.abs(readFiniteNumber(scale?.y, 1)));
  const sz = Math.max(0.5, Math.abs(readFiniteNumber(scale?.z, 1)));
  return {
    min: [px - sx * 0.5, py - sy * 0.5, pz - sz * 0.5],
    max: [px + sx * 0.5, py + sy * 0.5, pz + sz * 0.5],
  };
}

function extractHotAssetRefAndSplitModelAsset(
  entity: SceneEntityLike,
  components: Record<string, unknown>,
): {
  assetRef: HotEntityAssetRef | null;
  hasModelAsset: boolean;
  modelAssetCold: Record<string, unknown> | undefined;
} {
  if (Object.hasOwn(components, 'modelAsset') && isPlainRecord(components.modelAsset)) {
    const modelAsset = components.modelAsset;
    const presentHotKeys: string[] = [];
    const modelAssetCold: Record<string, unknown> = {};
    for (const key of MODEL_ASSET_HOT_KEYS) {
      if (Object.hasOwn(modelAsset, key)) {
        presentHotKeys.push(key);
      }
    }
    for (const [key, value] of Object.entries(modelAsset)) {
      if (!MODEL_ASSET_HOT_KEY_SET.has(key)) {
        modelAssetCold[key] = deepClone(value);
      }
    }
    const assetRef: HotEntityAssetRef = {
      kind: 'model',
      sourcePath: typeof modelAsset.sourcePath === 'string' ? modelAsset.sourcePath : '',
      sourceUrl: typeof modelAsset.sourceUrl === 'string' ? modelAsset.sourceUrl : '',
      assetCode: typeof modelAsset.assetCode === 'string' ? modelAsset.assetCode : '',
      lengthUnit: typeof modelAsset.lengthUnit === 'string' ? modelAsset.lengthUnit : 'm',
      unitScaleToMeters: readFiniteNumber(modelAsset.unitScaleToMeters, 1),
      ...(Object.hasOwn(modelAsset, 'assetRevision') && typeof modelAsset.assetRevision === 'string'
        ? { assetRevision: modelAsset.assetRevision }
        : {}),
      presentHotKeys,
    };
    // 若标量键缺失或类型异常（如显式 undefined / 非法数值），保留到冷区防止无损还原失真。
    for (const key of presentHotKeys) {
      const origVal = modelAsset[key];
      const hotRecord = assetRef as Record<string, unknown>;
      if (!Object.hasOwn(hotRecord, key) || !Object.is(origVal, hotRecord[key])) {
        modelAssetCold[key] = deepClone(origVal);
      }
    }
    return {
      assetRef,
      hasModelAsset: true,
      modelAssetCold: Object.keys(modelAssetCold).length > 0 ? modelAssetCold : undefined,
    };
  }

  if (entity.isFolder) {
    return { assetRef: { kind: 'folder' }, hasModelAsset: false, modelAssetCold: undefined };
  }
  if (isPlainRecord(components.meshRenderer)) {
    return {
      assetRef: {
        kind: 'mesh',
        meshKind: typeof components.meshRenderer.meshKind === 'string' ? components.meshRenderer.meshKind : 'cube',
        materialColor: typeof components.meshRenderer.materialColor === 'string'
          ? components.meshRenderer.materialColor
          : '#ffffff',
      },
      hasModelAsset: false,
      modelAssetCold: undefined,
    };
  }
  if (isPlainRecord(components.modelArrayInstance) && typeof components.modelArrayInstance.sourceEntityId === 'string') {
    return {
      assetRef: {
        kind: 'array-instance',
        sourceEntityId: components.modelArrayInstance.sourceEntityId,
      },
      hasModelAsset: false,
      modelAssetCold: undefined,
    };
  }
  if (isPlainRecord(components.skybox)) {
    return {
      assetRef: {
        kind: 'skybox',
        sourceUrl: typeof components.skybox.sourceUrl === 'string' ? components.skybox.sourceUrl : '',
        ...(typeof components.skybox.format === 'string' ? { format: components.skybox.format } : {}),
      },
      hasModelAsset: false,
      modelAssetCold: undefined,
    };
  }
  if (isPlainRecord(components.cadReference)) {
    return {
      assetRef: {
        kind: 'cad-reference',
        sourceUrl: typeof components.cadReference.sourceUrl === 'string' ? components.cadReference.sourceUrl : '',
      },
      hasModelAsset: false,
      modelAssetCold: undefined,
    };
  }
  if (isPlainRecord(components.light)) {
    return {
      assetRef: {
        kind: 'light',
        lightKind: typeof components.light.lightKind === 'string' ? components.light.lightKind : 'point',
      },
      hasModelAsset: false,
      modelAssetCold: undefined,
    };
  }
  if (isPlainRecord(components.camera)) {
    return { assetRef: { kind: 'camera' }, hasModelAsset: false, modelAssetCold: undefined };
  }
  return { assetRef: { kind: 'generic' }, hasModelAsset: false, modelAssetCold: undefined };
}

function mergeBounds(target: BoundsTuple | null, next: BoundsTuple): BoundsTuple {
  if (!target) {
    return {
      min: [next.min[0], next.min[1], next.min[2]],
      max: [next.max[0], next.max[1], next.max[2]],
    };
  }
  return {
    min: [
      Math.min(target.min[0], next.min[0]),
      Math.min(target.min[1], next.min[1]),
      Math.min(target.min[2], next.min[2]),
    ],
    max: [
      Math.max(target.max[0], next.max[0]),
      Math.max(target.max[1], next.max[1]),
      Math.max(target.max[2], next.max[2]),
    ],
  };
}

/**
 * 解析 DIST 冷热元数据分离 opt-in 开关。
 * 红线 R5：严格默认关闭，仅在调用方显式传入 `{ enabled: true }` 时开启，绝不改变默认发布包行为。
 */
export function resolveDistColdHotSplitEnabled(options?: { enabled?: boolean }): boolean {
  return options?.enabled === true;
}

/**
 * 将完整 `SceneDocument`（或外层 `{ version, scene }` 场景文件包）无损拆分为：
 * 1. `hotManifest`：首屏渲染必需骨架（版本、相机、环境、天空盒、光照、分块索引、每个实体的极轻定位项）；
 * 2. `coldChunks`：按 2D XZ 空间网格或实体批号拆分的参数表、外置脚本详细配置、点击绑定/大屏配置、业务元数据等低频大字典。
 */
export function splitSceneDocumentForDist(
  sceneDocumentOrEnvelope: SceneDocumentLike | SceneFileEnvelopeLike,
  options: DistColdHotSplitOptions = {},
): DistColdHotSplitResult {
  const wrapped = isSceneFileEnvelope(sceneDocumentOrEnvelope);
  const doc: SceneDocumentLike = wrapped ? sceneDocumentOrEnvelope.scene : sceneDocumentOrEnvelope;
  if (!isPlainRecord(doc) || typeof doc.id !== 'string' || !isPlainRecord(doc.entities) || !Array.isArray(doc.entityIds)) {
    throw new Error('输入不是有效的 SceneDocument 对象，无法执行 DIST 冷热元数据分离。');
  }

  const mode: DistColdHotSplitMode = options.mode === 'entity-batch' ? 'entity-batch' : 'spatial-grid';
  const cellSizeMeters = normalizePositiveNumber(
    options.cellSizeMeters,
    DEFAULT_COLD_HOT_CELL_SIZE_METERS,
    1,
    10_000,
    'cellSizeMeters',
  );
  const maxEntitiesPerChunk = normalizePositiveInteger(
    options.maxEntitiesPerChunk,
    DEFAULT_COLD_HOT_MAX_ENTITIES_PER_CHUNK,
    1,
    100_000,
    'maxEntitiesPerChunk',
  );
  const coldChunksSubdir = normalizeSafeRelativePath(
    options.coldChunksSubdir,
    DEFAULT_COLD_CHUNKS_SUBDIR,
    'coldChunksSubdir',
  );

  const originalJsonText = JSON.stringify(sceneDocumentOrEnvelope);
  const sourceDocumentSha256 = sha256Text(originalJsonText);

  // 1. 拆分场景级热骨架与场景级冷元数据
  const hasSceneSettings = Object.hasOwn(doc, 'sceneSettings') && isPlainRecord(doc.sceneSettings);
  const sceneSettings = hasSceneSettings ? doc.sceneSettings : {};
  const presentHotSceneSettingKeys: string[] = [];
  const coldSceneSettings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(sceneSettings)) {
    if (HOT_SCENE_SETTING_KEY_SET.has(key)) {
      presentHotSceneSettingKeys.push(key);
    } else {
      coldSceneSettings[key] = deepClone(value);
    }
  }

  const extraDocumentFields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    if (!KNOWN_DOCUMENT_TOP_KEYS.has(key)) {
      extraDocumentFields[key] = deepClone(value);
    }
  }

  let extraEnvelopeFields: Record<string, unknown> | undefined;
  if (wrapped) {
    const envelopeExtras: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(sceneDocumentOrEnvelope)) {
      if (key !== 'version' && key !== 'scene') {
        envelopeExtras[key] = deepClone(value);
      }
    }
    if (Object.keys(envelopeExtras).length > 0) {
      extraEnvelopeFields = envelopeExtras;
    }
  }

  const sceneMetaPayload: ColdSceneMetadataPayload = {
    hasMqttConfig: Object.hasOwn(doc, 'mqttConfig'),
    ...(Object.hasOwn(doc, 'mqttConfig') ? { mqttConfig: deepClone(doc.mqttConfig) } : {}),
    hasFetchConfig: Object.hasOwn(doc, 'fetchConfig'),
    ...(Object.hasOwn(doc, 'fetchConfig') ? { fetchConfig: deepClone(doc.fetchConfig) } : {}),
    coldSceneSettings,
    ...(Object.keys(extraDocumentFields).length > 0 ? { extraDocumentFields } : {}),
    ...(extraEnvelopeFields ? { extraEnvelopeFields } : {}),
    hasSceneSettings,
  };

  // 2. 按有序实体集合进行冷热分离（同时兼容 entities 中存在 entityIds 未涵盖的额外键）
  const orderedEntityKeys: string[] = [];
  const visitedEntityKeys = new Set<string>();
  for (const entityId of doc.entityIds) {
    if (Object.hasOwn(doc.entities, entityId) && !visitedEntityKeys.has(entityId)) {
      orderedEntityKeys.push(entityId);
      visitedEntityKeys.add(entityId);
    }
  }
  const extraEntityMapKeys: string[] = [];
  for (const key of Object.keys(doc.entities)) {
    if (!visitedEntityKeys.has(key)) {
      orderedEntityKeys.push(key);
      visitedEntityKeys.add(key);
      extraEntityMapKeys.push(key);
    }
  }

  const cellEntityCounts = new Map<string, number>();
  const hotEntities: HotEntityEntry[] = [];
  const entityColdChunks = new Map<
    string,
    {
      kind: 'entity-spatial' | 'entity-batch';
      bounds: BoundsTuple | null;
      entities: Record<string, ColdEntityMetadataEntry>;
      count: number;
    }
  >();

  for (let index = 0; index < orderedEntityKeys.length; index += 1) {
    const entityKey = orderedEntityKeys[index];
    const entity = doc.entities[entityKey];
    if (!isPlainRecord(entity)) continue;

    const hasComponents = Object.hasOwn(entity, 'components') && isPlainRecord(entity.components);
    const components = hasComponents ? entity.components : {};
    const transform = isPlainRecord(components.transform)
      ? (deepClone(components.transform) as TransformLike)
      : null;
    const bounds = extractEntityBounds(entity);

    let chunkKey: string;
    let chunkKind: 'entity-spatial' | 'entity-batch';
    if (mode === 'entity-batch') {
      const batchIndex = Math.floor(index / maxEntitiesPerChunk);
      chunkKey = `batch_${batchIndex}`;
      chunkKind = 'entity-batch';
    } else {
      const centerX = (bounds.min[0] + bounds.max[0]) * 0.5;
      const centerZ = (bounds.min[2] + bounds.max[2]) * 0.5;
      const gx = Math.floor(centerX / cellSizeMeters);
      const gz = Math.floor(centerZ / cellSizeMeters);
      const baseCellKey = `cell_${gx}_${gz}`;
      const cellIdx = cellEntityCounts.get(baseCellKey) ?? 0;
      cellEntityCounts.set(baseCellKey, cellIdx + 1);
      const subBatch = Math.floor(cellIdx / maxEntitiesPerChunk);
      chunkKey = subBatch === 0 ? baseCellKey : `${baseCellKey}_b${subBatch}`;
      chunkKind = 'entity-spatial';
    }

    const { assetRef, hasModelAsset, modelAssetCold } = extractHotAssetRefAndSplitModelAsset(entity, components);

    const extraTopLevelFields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entity)) {
      if (!ENTITY_HOT_TOP_KEYS.has(key)) {
        extraTopLevelFields[key] = deepClone(value);
      }
    }

    const coldComponents: Record<string, unknown> = {};
    for (const [compKey, compValue] of Object.entries(components)) {
      if (compKey === 'transform' && transform !== null) continue;
      if (compKey === 'modelAsset' && hasModelAsset) continue;
      coldComponents[compKey] = deepClone(compValue);
    }

    const hotEntry: HotEntityEntry = {
      id: entity.id,
      name: entity.name,
      assetRef,
      transform,
      bounds,
      chunkKey,
      parentId: entity.parentId,
      childrenIds: deepClone(entity.childrenIds),
      ...(Object.hasOwn(entity, 'isFolder') ? { isFolder: entity.isFolder } : {}),
      ...(Object.hasOwn(entity, 'visible') ? { visible: entity.visible } : {}),
      ...(Object.hasOwn(entity, 'locked') ? { locked: entity.locked } : {}),
      ...(!hasComponents ? { hasComponents: false } : {}),
      ...(hasModelAsset ? { hasModelAsset: true } : {}),
    };
    hotEntities.push(hotEntry);

    let coldBucket = entityColdChunks.get(chunkKey);
    if (!coldBucket) {
      coldBucket = {
        kind: chunkKind,
        bounds: null,
        entities: {},
        count: 0,
      };
      entityColdChunks.set(chunkKey, coldBucket);
    }
    coldBucket.bounds = mergeBounds(coldBucket.bounds, bounds);
    coldBucket.count += 1;
    coldBucket.entities[entityKey] = {
      entityId: entity.id,
      ...(Object.keys(extraTopLevelFields).length > 0 ? { extraTopLevelFields } : {}),
      ...(modelAssetCold ? { modelAssetCold } : {}),
      ...(Object.keys(coldComponents).length > 0 ? { coldComponents } : {}),
    };
  }

  // 3. 组装 coldChunks 与 chunkIndex
  const coldChunks: Record<string, ColdMetadataChunk> = {};
  const chunkIndex: DistColdChunkIndexEntry[] = [];
  let coldChunksTotalJsonBytes = 0;

  const registerChunk = (
    chunk: ColdMetadataChunk,
    entityCount: number,
    bounds: BoundsTuple | null,
  ): void => {
    const serialized = `${JSON.stringify(chunk, null, 2)}\n`;
    const byteLength = Buffer.byteLength(serialized, 'utf8');
    coldChunksTotalJsonBytes += byteLength;
    coldChunks[chunk.chunkKey] = chunk;
    chunkIndex.push({
      chunkKey: chunk.chunkKey,
      kind: chunk.kind,
      uri: `${coldChunksSubdir}/${chunk.chunkKey}.json`,
      entityCount,
      boundsMin: bounds ? bounds.min : null,
      boundsMax: bounds ? bounds.max : null,
      byteLength,
      sha256: sha256Text(serialized),
    });
  };

  registerChunk(
    {
      format: DIST_COLD_HOT_MANIFEST_FORMAT,
      version: DIST_COLD_HOT_MANIFEST_VERSION,
      chunkKey: SCENE_META_COLD_CHUNK_KEY,
      kind: 'scene-cold',
      sceneMeta: sceneMetaPayload,
    },
    0,
    null,
  );

  for (const [chunkKey, bucket] of [...entityColdChunks.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    registerChunk(
      {
        format: DIST_COLD_HOT_MANIFEST_FORMAT,
        version: DIST_COLD_HOT_MANIFEST_VERSION,
        chunkKey,
        kind: bucket.kind,
        entities: bucket.entities,
      },
      bucket.count,
      bucket.bounds,
    );
  }

  const hotManifest: DistHotSceneManifest = {
    format: DIST_COLD_HOT_MANIFEST_FORMAT,
    version: DIST_COLD_HOT_MANIFEST_VERSION,
    optIn: true,
    sourceDocumentSha256,
    splitPolicy: {
      mode,
      cellSizeMeters,
      maxEntitiesPerChunk,
      coldChunksSubdir,
    },
    ...(wrapped ? { envelope: { wrapped: true as const, version: sceneDocumentOrEnvelope.version } } : {}),
    id: doc.id,
    name: doc.name,
    selectedEntityId: doc.selectedEntityId,
    entityIds: deepClone(doc.entityIds),
    camera: Object.hasOwn(sceneSettings, 'camera') ? deepClone(sceneSettings.camera) : null,
    environment: Object.hasOwn(sceneSettings, 'environment') ? deepClone(sceneSettings.environment) : null,
    skybox: Object.hasOwn(sceneSettings, 'skybox') ? deepClone(sceneSettings.skybox) : null,
    lighting: Object.hasOwn(sceneSettings, 'lighting') ? deepClone(sceneSettings.lighting) : null,
    ...(Object.hasOwn(sceneSettings, 'appearance') ? { appearance: deepClone(sceneSettings.appearance) } : {}),
    ...(Object.hasOwn(sceneSettings, 'sensitivity') ? { sensitivity: deepClone(sceneSettings.sensitivity) } : {}),
    presentHotSceneSettingKeys,
    ...(extraEntityMapKeys.length > 0 ? { extraEntityMapKeys } : {}),
    chunkIndex,
    entities: hotEntities,
  };

  const originalJsonBytes = Buffer.byteLength(originalJsonText, 'utf8');
  const hotManifestJsonBytes = Buffer.byteLength(JSON.stringify(hotManifest), 'utf8');

  return {
    hotManifest,
    coldChunks,
    stats: {
      entityCount: hotEntities.length,
      coldChunkCount: chunkIndex.length,
      originalJsonBytes,
      hotManifestJsonBytes,
      coldChunksTotalJsonBytes,
      hotToOriginalRatio: originalJsonBytes > 0 ? hotManifestJsonBytes / originalJsonBytes : 0,
    },
  };
}

/**
 * 从热清单与冷分片字典 100% 字段级无损还原完整 `SceneDocument`（或外层 `{ version, scene }` 包）。
 */
export function reconstructSceneDocumentFromColdHot(
  hotManifest: DistHotSceneManifest,
  coldChunks: Readonly<Record<string, ColdMetadataChunk>>,
): SceneDocumentLike | SceneFileEnvelopeLike {
  if (
    !isPlainRecord(hotManifest)
    || hotManifest.format !== DIST_COLD_HOT_MANIFEST_FORMAT
    || hotManifest.version !== DIST_COLD_HOT_MANIFEST_VERSION
  ) {
    throw new Error('不支持或损坏的 DIST 冷热热清单格式。');
  }
  if (!isPlainRecord(coldChunks)) {
    throw new Error('coldChunks 必须为有效的冷分片字典对象。');
  }

  for (const indexEntry of hotManifest.chunkIndex) {
    if (!Object.hasOwn(coldChunks, indexEntry.chunkKey) || !isPlainRecord(coldChunks[indexEntry.chunkKey])) {
      throw new Error(`还原 SceneDocument 失败：缺少冷元数据分片 ${indexEntry.chunkKey}。`);
    }
  }

  const sceneMetaChunk = coldChunks[SCENE_META_COLD_CHUNK_KEY];
  const sceneMeta = sceneMetaChunk?.sceneMeta;
  if (!sceneMeta) {
    throw new Error(`还原 SceneDocument 失败：缺少场景级冷元数据块 ${SCENE_META_COLD_CHUNK_KEY}。`);
  }

  const entities: Record<string, SceneEntityLike> = {};
  for (const hotEntity of hotManifest.entities) {
    const chunk = coldChunks[hotEntity.chunkKey];
    if (!chunk || !chunk.entities || !Object.hasOwn(chunk.entities, hotEntity.id)) {
      throw new Error(`还原实体 ${hotEntity.id} 失败：冷分片 ${hotEntity.chunkKey} 中缺少对应元数据。`);
    }
    const coldEntity = chunk.entities[hotEntity.id];
    const entity: Record<string, unknown> = {
      id: hotEntity.id,
      name: hotEntity.name,
    };
    if (Object.hasOwn(hotEntity, 'isFolder')) entity.isFolder = hotEntity.isFolder;
    if (Object.hasOwn(hotEntity, 'visible')) entity.visible = hotEntity.visible;
    if (Object.hasOwn(hotEntity, 'locked')) entity.locked = hotEntity.locked;
    entity.parentId = hotEntity.parentId;
    entity.childrenIds = deepClone(hotEntity.childrenIds);

    if (coldEntity.extraTopLevelFields) {
      for (const [key, value] of Object.entries(coldEntity.extraTopLevelFields)) {
        entity[key] = deepClone(value);
      }
    }

    if (hotEntity.hasComponents !== false) {
      const components: Record<string, unknown> = {};
      if (hotEntity.transform !== null) {
        components.transform = deepClone(hotEntity.transform);
      }
      if (hotEntity.hasModelAsset && hotEntity.assetRef?.kind === 'model') {
        const modelAsset: Record<string, unknown> = {};
        const presentKeys = hotEntity.assetRef.presentHotKeys ?? [
          'sourcePath',
          'sourceUrl',
          'assetCode',
          'lengthUnit',
          'unitScaleToMeters',
          ...(Object.hasOwn(hotEntity.assetRef, 'assetRevision') ? ['assetRevision'] : []),
        ];
        for (const key of presentKeys) {
          if (Object.hasOwn(hotEntity.assetRef, key)) {
            modelAsset[key] = deepClone((hotEntity.assetRef as Record<string, unknown>)[key]);
          }
        }
        if (coldEntity.modelAssetCold) {
          for (const [key, value] of Object.entries(coldEntity.modelAssetCold)) {
            modelAsset[key] = deepClone(value);
          }
        }
        components.modelAsset = modelAsset;
      }
      if (coldEntity.coldComponents) {
        for (const [compKey, compValue] of Object.entries(coldEntity.coldComponents)) {
          components[compKey] = deepClone(compValue);
        }
      }
      entity.components = components;
    }

    entities[hotEntity.id] = entity as SceneEntityLike;
  }

  const sceneSettings: Record<string, unknown> = {};
  const presentHotKeySet = new Set(hotManifest.presentHotSceneSettingKeys ?? []);
  const hotSettingLookup: Record<string, unknown> = {
    camera: hotManifest.camera,
    environment: hotManifest.environment,
    skybox: hotManifest.skybox,
    lighting: hotManifest.lighting,
    appearance: hotManifest.appearance,
    sensitivity: hotManifest.sensitivity,
  };
  for (const key of HOT_SCENE_SETTING_KEYS) {
    if (presentHotKeySet.has(key)) {
      sceneSettings[key] = deepClone(hotSettingLookup[key]);
    }
  }
  for (const [key, value] of Object.entries(sceneMeta.coldSceneSettings ?? {})) {
    sceneSettings[key] = deepClone(value);
  }

  const reconstructedDoc: Record<string, unknown> = {
    id: hotManifest.id,
    name: hotManifest.name,
    entityIds: deepClone(hotManifest.entityIds),
    entities,
    selectedEntityId: hotManifest.selectedEntityId,
  };
  if (sceneMeta.hasMqttConfig) {
    reconstructedDoc.mqttConfig = deepClone(sceneMeta.mqttConfig);
  }
  if (sceneMeta.hasSceneSettings) {
    reconstructedDoc.sceneSettings = sceneSettings;
  }
  if (sceneMeta.hasFetchConfig) {
    reconstructedDoc.fetchConfig = deepClone(sceneMeta.fetchConfig);
  }
  if (sceneMeta.extraDocumentFields) {
    for (const [key, value] of Object.entries(sceneMeta.extraDocumentFields)) {
      reconstructedDoc[key] = deepClone(value);
    }
  }

  if (hotManifest.envelope?.wrapped) {
    const envelope: Record<string, unknown> = {
      version: hotManifest.envelope.version,
      scene: reconstructedDoc,
    };
    if (sceneMeta.extraEnvelopeFields) {
      for (const [key, value] of Object.entries(sceneMeta.extraEnvelopeFields)) {
        envelope[key] = deepClone(value);
      }
    }
    return envelope as SceneFileEnvelopeLike;
  }

  return reconstructedDoc as SceneDocumentLike;
}

function resolveInsideDirectory(rootDir: string, relativePath: string, label: string): string {
  const normalized = normalizeSafeRelativePath(relativePath, '', label);
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, normalized);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${label} 越出目标目录边界：${relativePath}`);
  }
  return resolvedTarget;
}

/**
 * 将冷热拆分产物写入磁盘（UTF-8 无 BOM），目录结构由 `hotManifest.chunkIndex[].uri` 严格驱动。
 */
export async function writeDistColdHotManifestToDirectory(
  outputDir: string,
  splitResult: DistColdHotSplitResult,
  options: { hotManifestFileName?: string; signal?: AbortSignal } = {},
): Promise<WriteDistColdHotDirectoryResult> {
  const resolvedOutputDir = path.resolve(outputDir);
  await fs.mkdir(resolvedOutputDir, { recursive: true });

  const hotManifestFileName = normalizeSafeRelativePath(
    options.hotManifestFileName,
    DEFAULT_HOT_MANIFEST_FILE_NAME,
    'hotManifestFileName',
  );
  const hotManifestPath = resolveInsideDirectory(resolvedOutputDir, hotManifestFileName, 'hotManifestFileName');
  await fs.mkdir(path.dirname(hotManifestPath), { recursive: true });
  await fs.writeFile(
    hotManifestPath,
    `${JSON.stringify(splitResult.hotManifest, null, 2)}\n`,
    { encoding: 'utf8', signal: options.signal },
  );

  const coldChunkPaths: Record<string, string> = {};
  for (const entry of splitResult.hotManifest.chunkIndex) {
    const chunk = splitResult.coldChunks[entry.chunkKey];
    if (!chunk) {
      throw new Error(`写入 DIST 冷分片失败：缺少冷分片数据 ${entry.chunkKey}。`);
    }
    const targetPath = resolveInsideDirectory(resolvedOutputDir, entry.uri, `chunkIndex[${entry.chunkKey}].uri`);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(
      targetPath,
      `${JSON.stringify(chunk, null, 2)}\n`,
      { encoding: 'utf8', signal: options.signal },
    );
    coldChunkPaths[entry.chunkKey] = targetPath;
  }

  return {
    outputDir: resolvedOutputDir,
    hotManifestPath,
    coldChunkPaths,
    totalWrittenFiles: 1 + Object.keys(coldChunkPaths).length,
    stats: splitResult.stats,
  };
}

/**
 * 从磁盘严格读取热清单与指定（或全部）冷分片；统一走 `readUtf8File` 严守 UTF-8 完整性红线。
 */
export async function readDistColdHotManifestFromDirectory(
  inputDir: string,
  options: ReadDistColdHotDirectoryOptions = {},
): Promise<{
  hotManifest: DistHotSceneManifest;
  coldChunks: Record<string, ColdMetadataChunk>;
}> {
  const resolvedInputDir = path.resolve(inputDir);
  const hotManifestFileName = normalizeSafeRelativePath(
    options.hotManifestFileName,
    DEFAULT_HOT_MANIFEST_FILE_NAME,
    'hotManifestFileName',
  );
  const hotManifestPath = resolveInsideDirectory(resolvedInputDir, hotManifestFileName, 'hotManifestFileName');
  const hotText = await readUtf8File(hotManifestPath, `DIST 热清单(${hotManifestFileName})`, {
    signal: options.signal,
  });
  const hotManifest = JSON.parse(hotText) as DistHotSceneManifest;
  if (
    !isPlainRecord(hotManifest)
    || hotManifest.format !== DIST_COLD_HOT_MANIFEST_FORMAT
    || hotManifest.version !== DIST_COLD_HOT_MANIFEST_VERSION
  ) {
    throw new Error(`DIST 热清单格式不受支持：${hotManifestPath}`);
  }

  const requestedKeys = options.chunkKeys ? new Set(options.chunkKeys) : null;
  const verifyIntegrity = options.verifyIntegrity !== false;
  const coldChunks: Record<string, ColdMetadataChunk> = {};

  for (const entry of hotManifest.chunkIndex) {
    if (requestedKeys && !requestedKeys.has(entry.chunkKey)) continue;
    const chunkPath = resolveInsideDirectory(resolvedInputDir, entry.uri, `chunkIndex[${entry.chunkKey}].uri`);
    const chunkText = await readUtf8File(chunkPath, `DIST 冷分片(${entry.chunkKey})`, {
      signal: options.signal,
    });
    if (verifyIntegrity && entry.sha256) {
      const actualHash = sha256Text(chunkText);
      if (actualHash !== entry.sha256) {
        throw new Error(
          `DIST 冷分片 ${entry.chunkKey} 完整性校验失败：期望 ${entry.sha256}，实际 ${actualHash}。`,
        );
      }
    }
    coldChunks[entry.chunkKey] = JSON.parse(chunkText) as ColdMetadataChunk;
  }

  return { hotManifest, coldChunks };
}

/** 便捷组合：从磁盘严格读取冷热拆分目录并 100% 无损还原为 `SceneDocument`。 */
export async function reconstructSceneDocumentFromDirectory(
  inputDir: string,
  options: Omit<ReadDistColdHotDirectoryOptions, 'chunkKeys'> = {},
): Promise<SceneDocumentLike | SceneFileEnvelopeLike> {
  const { hotManifest, coldChunks } = await readDistColdHotManifestFromDirectory(inputDir, options);
  return reconstructSceneDocumentFromColdHot(hotManifest, coldChunks);
}
