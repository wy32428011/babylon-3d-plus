import type { Entity } from './Entity';
import type { SceneDocument } from './SceneDocument';

export type SceneDerivedEntityIndex = {
  /** 按父节点 ID 索引直属子实体（null 表示根级节点），按 scene.entityIds 顺序。 */
  readonly childrenByParentId: ReadonlyMap<string | null, readonly Entity[]>;
  /** 按子实体 ID 反向索引在 childrenIds 中引用它的文件夹 ID。 */
  readonly folderIdsByChildId: ReadonlyMap<string, readonly string[]>;
  /** 按宿主实体 ID 索引附属实体（builtInBinding / devicePartBinding / compositeDevice）。 */
  readonly dependentsByHostId: ReadonlyMap<string, readonly Entity[]>;
  /** 按宿主实体 ID 索引按 rowIndex 升序排列的内置货格实体（不含换层站台）。 */
  readonly builtInSlotsByHostId: ReadonlyMap<string, readonly Entity[]>;
  /** 按宿主实体 ID 索引换层站台实体（每台宿主最多一个）。 */
  readonly layerChangePlatformByHostId: ReadonlyMap<string, Entity>;
  /** 按 trim 后的业务资产编号（modelAsset.assetCode / locator.assetId）索引实体。 */
  readonly entitiesByAssetCode: ReadonlyMap<string, readonly Entity[]>;
  /** 按阵列源实体 ID 索引阵列实例实体，按 scene.entityIds 顺序。 */
  readonly arrayInstancesBySourceId: ReadonlyMap<string, readonly Entity[]>;
  /** 带 clickEventBinding 组件的实体列表。 */
  readonly clickEventBindingEntities: readonly Entity[];
  /** 场景已占用的实体及旧版内联阵列项名称集合。 */
  readonly occupiedNames: ReadonlySet<string>;
  /** 场景已占用的业务资产编号集合。 */
  readonly occupiedAssetNumbers: ReadonlySet<string>;
};

type HierarchySubIndex = {
  childrenByParentId: Map<string | null, Entity[]>;
  folderIdsByChildId: Map<string, string[]>;
};

type DependentsSubIndex = {
  dependentsByHostId: Map<string, Entity[]>;
  builtInSlotsByHostId: Map<string, Entity[]>;
  layerChangePlatformByHostId: Map<string, Entity>;
};

type LookupSubIndex = {
  entitiesByAssetCode: Map<string, Entity[]>;
  arrayInstancesBySourceId: Map<string, Entity[]>;
  clickEventBindingEntities: Entity[];
  occupiedNames: Set<string>;
  occupiedAssetNumbers: Set<string>;
};

type CachedSceneEntry = {
  entitiesRef: Record<string, Entity>;
  entityIdsRef: readonly string[];
  entityIdsLength: number;
  firstEntityId: string | undefined;
  lastEntityId: string | undefined;
  hierarchy?: HierarchySubIndex;
  dependents?: DependentsSubIndex;
  lookup?: LookupSubIndex;
};

const sceneIndexCache = new WeakMap<SceneDocument, CachedSceneEntry>();
const EMPTY_ENTITY_IDS: readonly string[] = Object.freeze([]);

function pushToMapBucket<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

/** 按 scene.entityIds 顺序迭代全部实体，并兜底覆盖仅存在于 scene.entities 的条目（兼容缺 entityIds 的轻量夹具）。 */
function forEachSceneEntity(scene: SceneDocument, visitor: (entity: Entity) => void): void {
  const entityIds = Array.isArray(scene.entityIds) ? scene.entityIds : EMPTY_ENTITY_IDS;
  const entities = scene.entities;
  if (!entities) return;
  const seen = new Set<string>();
  for (const entityId of entityIds) {
    if (seen.has(entityId)) continue;
    const entity = entities[entityId];
    if (!entity) continue;
    seen.add(entityId);
    visitor(entity);
  }
  for (const entityId in entities) {
    if (seen.has(entityId)) continue;
    const entity = entities[entityId];
    if (entity) visitor(entity);
  }
}

function getCacheEntry(scene: SceneDocument): CachedSceneEntry {
  const entityIds = Array.isArray(scene.entityIds) ? scene.entityIds : EMPTY_ENTITY_IDS;
  const entityIdsLength = entityIds.length;
  const firstEntityId = entityIdsLength > 0 ? entityIds[0] : undefined;
  const lastEntityId = entityIdsLength > 0 ? entityIds[entityIdsLength - 1] : undefined;
  const cached = sceneIndexCache.get(scene);
  if (
    cached
    && cached.entitiesRef === scene.entities
    && cached.entityIdsRef === entityIds
    && cached.entityIdsLength === entityIdsLength
    && cached.firstEntityId === firstEntityId
    && cached.lastEntityId === lastEntityId
  ) {
    return cached;
  }
  const entry: CachedSceneEntry = {
    entitiesRef: scene.entities,
    entityIdsRef: entityIds,
    entityIdsLength,
    firstEntityId,
    lastEntityId,
  };
  sceneIndexCache.set(scene, entry);
  return entry;
}

function ensureHierarchySubIndex(scene: SceneDocument): HierarchySubIndex {
  const entry = getCacheEntry(scene);
  if (entry.hierarchy) return entry.hierarchy;
  const childrenByParentId = new Map<string | null, Entity[]>();
  const folderIdsByChildId = new Map<string, string[]>();
  forEachSceneEntity(scene, (entity) => {
    pushToMapBucket(childrenByParentId, entity.parentId ?? null, entity);
    if (entity.isFolder) {
      for (const childId of entity.childrenIds) {
        pushToMapBucket(folderIdsByChildId, childId, entity.id);
      }
    }
  });
  entry.hierarchy = { childrenByParentId, folderIdsByChildId };
  return entry.hierarchy;
}

function ensureDependentsSubIndex(scene: SceneDocument): DependentsSubIndex {
  const entry = getCacheEntry(scene);
  if (entry.dependents) return entry.dependents;
  const dependentsByHostId = new Map<string, Entity[]>();
  const builtInSlotsByHostId = new Map<string, Entity[]>();
  const layerChangePlatformByHostId = new Map<string, Entity>();
  forEachSceneEntity(scene, (entity) => {
    const components = entity.components;
    if (!components) return;
    const builtInBinding = components.locator?.builtInBinding;
    const hostEntityId = builtInBinding?.hostEntityId
      ?? components.devicePartBinding?.hostEntityId
      ?? components.compositeDevice?.hostEntityId;
    if (!hostEntityId) return;
    pushToMapBucket(dependentsByHostId, hostEntityId, entity);
    if (!builtInBinding) return;
    if (builtInBinding.kind === 'layerChangePlatform') {
      if (!layerChangePlatformByHostId.has(hostEntityId)) {
        layerChangePlatformByHostId.set(hostEntityId, entity);
      }
    } else {
      pushToMapBucket(builtInSlotsByHostId, hostEntityId, entity);
    }
  });
  for (const slots of builtInSlotsByHostId.values()) {
    if (slots.length > 1) {
      slots.sort((left, right) => (
        (left.components.locator?.builtInBinding?.rowIndex ?? 0)
        - (right.components.locator?.builtInBinding?.rowIndex ?? 0)
      ));
    }
  }
  entry.dependents = { dependentsByHostId, builtInSlotsByHostId, layerChangePlatformByHostId };
  return entry.dependents;
}

function ensureLookupSubIndex(scene: SceneDocument): LookupSubIndex {
  const entry = getCacheEntry(scene);
  if (entry.lookup) return entry.lookup;
  const entitiesByAssetCode = new Map<string, Entity[]>();
  const arrayInstancesBySourceId = new Map<string, Entity[]>();
  const clickEventBindingEntities: Entity[] = [];
  const occupiedNames = new Set<string>();
  const occupiedAssetNumbers = new Set<string>();
  forEachSceneEntity(scene, (entity) => {
    if (typeof entity.name === 'string') occupiedNames.add(entity.name);
    const components = entity.components;
    if (!components) return;
    const rawAssetNumber = components.modelAsset
      ? components.modelAsset.assetCode
      : components.locator?.assetId;
    const assetNumber = typeof rawAssetNumber === 'string' ? rawAssetNumber.trim() : '';
    if (assetNumber) {
      pushToMapBucket(entitiesByAssetCode, assetNumber, entity);
      occupiedAssetNumbers.add(assetNumber);
    }
    const arraySourceId = components.modelArrayInstance?.sourceEntityId;
    if (arraySourceId) pushToMapBucket(arrayInstancesBySourceId, arraySourceId, entity);
    if (components.clickEventBinding) clickEventBindingEntities.push(entity);
    for (const item of components.modelArray?.items ?? []) {
      if (typeof item.name === 'string') occupiedNames.add(item.name);
      const itemAssetCode = typeof item.assetCode === 'string' ? item.assetCode.trim() : '';
      if (itemAssetCode) occupiedAssetNumbers.add(itemAssetCode);
    }
  });
  entry.lookup = {
    entitiesByAssetCode,
    arrayInstancesBySourceId,
    clickEventBindingEntities,
    occupiedNames,
    occupiedAssetNumbers,
  };
  return entry.lookup;
}

export function getSceneChildrenByParentId(scene: SceneDocument): ReadonlyMap<string | null, readonly Entity[]> {
  return ensureHierarchySubIndex(scene).childrenByParentId;
}

export function getSceneFolderIdsByChildId(scene: SceneDocument): ReadonlyMap<string, readonly string[]> {
  return ensureHierarchySubIndex(scene).folderIdsByChildId;
}

export function getSceneDependentsByHostId(scene: SceneDocument): ReadonlyMap<string, readonly Entity[]> {
  return ensureDependentsSubIndex(scene).dependentsByHostId;
}

export function getSceneBuiltInSlotsByHostId(scene: SceneDocument): ReadonlyMap<string, readonly Entity[]> {
  return ensureDependentsSubIndex(scene).builtInSlotsByHostId;
}

export function getSceneLayerChangePlatformByHostId(scene: SceneDocument): ReadonlyMap<string, Entity> {
  return ensureDependentsSubIndex(scene).layerChangePlatformByHostId;
}

export function getSceneEntitiesByAssetCode(scene: SceneDocument): ReadonlyMap<string, readonly Entity[]> {
  return ensureLookupSubIndex(scene).entitiesByAssetCode;
}

export function getSceneArrayInstancesBySourceId(scene: SceneDocument): ReadonlyMap<string, readonly Entity[]> {
  return ensureLookupSubIndex(scene).arrayInstancesBySourceId;
}

export function getSceneClickEventBindingEntities(scene: SceneDocument): readonly Entity[] {
  return ensureLookupSubIndex(scene).clickEventBindingEntities;
}

export function getSceneOccupiedIdentifiers(scene: SceneDocument): {
  readonly occupiedNames: ReadonlySet<string>;
  readonly occupiedAssetNumbers: ReadonlySet<string>;
} {
  const lookup = ensureLookupSubIndex(scene);
  return { occupiedNames: lookup.occupiedNames, occupiedAssetNumbers: lookup.occupiedAssetNumbers };
}

/** 获取指定 SceneDocument 的完整只读派生实体索引（同不可变文档引用 O(1) 命中并随 GC 自动回收）。 */
export function getSceneDerivedEntityIndex(scene: SceneDocument): SceneDerivedEntityIndex {
  const hierarchy = ensureHierarchySubIndex(scene);
  const dependents = ensureDependentsSubIndex(scene);
  const lookup = ensureLookupSubIndex(scene);
  return {
    childrenByParentId: hierarchy.childrenByParentId,
    folderIdsByChildId: hierarchy.folderIdsByChildId,
    dependentsByHostId: dependents.dependentsByHostId,
    builtInSlotsByHostId: dependents.builtInSlotsByHostId,
    layerChangePlatformByHostId: dependents.layerChangePlatformByHostId,
    entitiesByAssetCode: lookup.entitiesByAssetCode,
    arrayInstancesBySourceId: lookup.arrayInstancesBySourceId,
    clickEventBindingEntities: lookup.clickEventBindingEntities,
    occupiedNames: lookup.occupiedNames,
    occupiedAssetNumbers: lookup.occupiedAssetNumbers,
  };
}
