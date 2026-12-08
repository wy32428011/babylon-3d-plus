import type { Entity } from '../model/Entity';
import type { EditorState } from '../store/slices/editorStoreTypes';
import {
  buildHierarchyTopology,
  materializeHierarchyRows,
  type HierarchyRow,
  type HierarchyTopologyEntry,
} from './hierarchyRows';

function areStringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function areStringSetsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const value of left) {
    if (!right.has(value)) return false;
  }
  return true;
}

/**
 * 比较单个实体在 Hierarchy 面板中的全部可见结构与状态字段：
 * 当仅发生 transform/灯光/模型参数/遥测变更时返回 true，避免重复 DFS 与无谓面板重绘。
 */
export function areEntityHierarchyDisplayFieldsEqual(
  left: Entity | undefined,
  right: Entity | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.id === right.id
    && left.name === right.name
    && left.parentId === right.parentId
    && left.isFolder === right.isFolder
    && left.visible === right.visible
    && left.locked === right.locked
    && left.composition === right.composition
    && Boolean(left.components.skybox) === Boolean(right.components.skybox)
    && Boolean(left.components.manualRoamSpawn) === Boolean(right.components.manualRoamSpawn)
    && Boolean(left.components.modelAsset) === Boolean(right.components.modelAsset)
    && Boolean(left.components.locator) === Boolean(right.components.locator)
    && areStringArraysEqual(left.childrenIds, right.childrenIds);
}

/** 判断两份场景快照在 Hierarchy 层级展示维度是否完全一致。 */
export function isHierarchyStructureUnchanged(
  prevEntityIds: readonly string[],
  prevEntities: Record<string, Entity>,
  nextEntityIds: readonly string[],
  nextEntities: Record<string, Entity>,
): boolean {
  if (prevEntityIds === nextEntityIds && prevEntities === nextEntities) return true;
  if (prevEntityIds !== nextEntityIds) return false;
  for (let index = 0; index < nextEntityIds.length; index += 1) {
    const entityId = nextEntityIds[index];
    if (!areEntityHierarchyDisplayFieldsEqual(prevEntities[entityId], nextEntities[entityId])) {
      return false;
    }
  }
  return true;
}

export type HierarchyStructureSyncResult = {
  folderIds: string[];
  structureVersion: number;
  reusedStructure: boolean;
};

export type CachedHierarchyRowsResult = {
  folderIds: string[];
  topology: readonly HierarchyTopologyEntry[];
  rows: HierarchyRow[];
  structureVersion: number;
  reusedTopology: boolean;
};

/**
 * 层级结构指纹缓存：
 * - 当 `entityIds` 引用不变且全部实体的层级展示字段未变化时，复用 `folderIds` 与有序拓扑 `{ entityId, depth }[]`；
 * - 任一实体改名、改父子、显隐、锁定、增删或 `entityIds` 变更时立刻失效并重新计算拓扑。
 */
export function createHierarchyStructureCache() {
  let cachedEntityIds: readonly string[] | null = null;
  let cachedEntityIdsLength = -1;
  let cachedEntities: Record<string, Entity> | null = null;
  let cachedFolderIds: string[] = [];
  let structureVersion = 0;

  let cachedTopologyVersion = -1;
  let cachedNormalizedQuery = '';
  let cachedCollapsedFolderIds: ReadonlySet<string> | null = null;
  let cachedTopology: HierarchyTopologyEntry[] = [];
  let cachedRowsEntitiesRef: Record<string, Entity> | null = null;
  let cachedRows: HierarchyRow[] = [];

  function syncStructure(
    entityIds: readonly string[],
    entities: Record<string, Entity>,
  ): HierarchyStructureSyncResult {
    if (
      cachedEntityIds !== null
      && cachedEntities !== null
      && cachedEntityIdsLength === entityIds.length
      && isHierarchyStructureUnchanged(cachedEntityIds, cachedEntities, entityIds, entities)
    ) {
      cachedEntities = entities;
      return { folderIds: cachedFolderIds, structureVersion, reusedStructure: true };
    }
    cachedEntityIds = entityIds;
    cachedEntityIdsLength = entityIds.length;
    cachedEntities = entities;
    cachedFolderIds = entityIds.filter((entityId) => entities[entityId]?.isFolder === true);
    structureVersion += 1;
    return { folderIds: cachedFolderIds, structureVersion, reusedStructure: false };
  }

  return {
    syncStructure,
    getRows(
      entityIds: readonly string[],
      entities: Record<string, Entity>,
      searchText: string,
      collapsedFolderIds: ReadonlySet<string>,
    ): CachedHierarchyRowsResult {
      const synced = syncStructure(entityIds, entities);
      const normalizedQuery = searchText.trim().toLocaleLowerCase();
      const canReuseTopology = cachedTopologyVersion === synced.structureVersion
        && cachedNormalizedQuery === normalizedQuery
        && cachedCollapsedFolderIds !== null
        && areStringSetsEqual(cachedCollapsedFolderIds, collapsedFolderIds);

      if (canReuseTopology) {
        if (cachedRowsEntitiesRef !== entities) {
          cachedRows = materializeHierarchyRows(cachedTopology, entities);
          cachedRowsEntitiesRef = entities;
        }
        return {
          folderIds: synced.folderIds,
          topology: cachedTopology,
          rows: cachedRows,
          structureVersion: synced.structureVersion,
          reusedTopology: true,
        };
      }

      cachedTopology = buildHierarchyTopology(entityIds, entities, searchText, collapsedFolderIds);
      cachedTopologyVersion = synced.structureVersion;
      cachedNormalizedQuery = normalizedQuery;
      cachedCollapsedFolderIds = new Set(collapsedFolderIds);
      cachedRows = materializeHierarchyRows(cachedTopology, entities);
      cachedRowsEntitiesRef = entities;
      return {
        folderIds: synced.folderIds,
        topology: cachedTopology,
        rows: cachedRows,
        structureVersion: synced.structureVersion,
        reusedTopology: false,
      };
    },
  };
}

export type HierarchyPanelStructureSlice = {
  entityIds: string[];
  entities: Record<string, Entity>;
  folderIds: string[];
  structureVersion: number;
};

/**
 * 为 HierarchyPanel 提供带层级指纹去重的 Zustand 精细 selector：
 * 仅修改 transform/灯光/模型参数等非层级字段时返回上次恒等切片，阻断整棵模型树面板重渲染。
 */
export function createHierarchyPanelStructureSelector(): (state: EditorState) => HierarchyPanelStructureSlice {
  const cache = createHierarchyStructureCache();
  let prevSlice: HierarchyPanelStructureSlice | null = null;
  return (state: EditorState): HierarchyPanelStructureSlice => {
    const { entityIds, entities } = state.scene;
    if (prevSlice && prevSlice.entityIds === entityIds && prevSlice.entities === entities) {
      return prevSlice;
    }
    const synced = cache.syncStructure(entityIds, entities);
    if (prevSlice && synced.reusedStructure) {
      return prevSlice;
    }
    prevSlice = {
      entityIds,
      entities,
      folderIds: synced.folderIds,
      structureVersion: synced.structureVersion,
    };
    return prevSlice;
  };
}
