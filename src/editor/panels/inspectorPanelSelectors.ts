import type { Entity } from '../model/Entity';
import {
  findBuiltInSlotEntities,
  findLayerChangePlatformEntity,
} from '../model/builtInSlotBinding';
import { getDevicePartDeclaration } from '../model/devicePartBinding';
import {
  isEntityEffectivelyLocked,
  resolveHierarchyGroupTransformSelection,
  type HierarchyGroupTransformSelection,
} from '../model/entityHierarchy';
import { containsManualRoamSpawnEntity } from '../model/manualRoamSpawn';
import type { ModelSubDeviceConfig } from '../model/telemetryBinding';
import type {
  EditorState,
  SelectedGroupSpatialInfo,
  SelectedModelMeasurement,
} from '../store/slices/editorStoreTypes';

export type InspectorPanelViewModel = {
  sceneSessionId: string;
  selectedSpawnedDeviceId: string | null;
  selectedEntity: Entity | null;
  isSelectedEntityLocked: boolean;
  groupSelection: HierarchyGroupTransformSelection;
  groupContainsManualRoamSpawn: boolean;
  groupSpatialInfo: SelectedGroupSpatialInfo | null;
  modelMeasurement: SelectedModelMeasurement | null;
  skyboxEnvironmentIntensity: number | null;
  devicePartHostName: string | null;
  devicePartDeclaration: ModelSubDeviceConfig | null;
  builtInSlotEntities: readonly Entity[];
  layerChangePlatformEntity: Entity | null;
};

const EMPTY_ENTITIES: readonly Entity[] = Object.freeze([]);
const UNAVAILABLE_GROUP_SELECTION: HierarchyGroupTransformSelection = Object.freeze({
  status: 'unavailable',
  groupId: null,
  selectionIds: [],
  primaryEntityId: null,
  entityIds: [],
  lockedEntityIds: [],
});

function areShallowArraysEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function areGroupSelectionsEqual(
  left: HierarchyGroupTransformSelection,
  right: HierarchyGroupTransformSelection,
): boolean {
  if (left === right) return true;
  if (
    left.status !== right.status
    || left.groupId !== right.groupId
    || left.primaryEntityId !== right.primaryEntityId
    || !areShallowArraysEqual(left.selectionIds, right.selectionIds)
    || !areShallowArraysEqual(left.entityIds, right.entityIds)
  ) {
    return false;
  }
  if (left.status !== 'ready' && right.status !== 'ready') {
    return areShallowArraysEqual(left.lockedEntityIds, right.lockedEntityIds);
  }
  return true;
}

/** 从完整 EditorState 中提取 InspectorPanel 所需的最小精细切片，隔离无关场景变更。 */
export function selectInspectorPanelViewModel(state: EditorState): InspectorPanelViewModel {
  const { scene, hierarchySelectionIds } = state;
  const selectedEntity = scene.selectedEntityId ? scene.entities[scene.selectedEntityId] ?? null : null;
  const isSelectedEntityLocked = selectedEntity
    ? isEntityEffectivelyLocked(scene.entities, selectedEntity)
    : false;
  const needsGroupSelection = Boolean(selectedEntity)
    && (selectedEntity!.isFolder === true || hierarchySelectionIds.length > 1);
  const groupSelection = needsGroupSelection
    ? resolveHierarchyGroupTransformSelection(scene, hierarchySelectionIds)
    : UNAVAILABLE_GROUP_SELECTION;
  const groupContainsManualRoamSpawn = groupSelection.status === 'ready'
    && containsManualRoamSpawnEntity(scene, groupSelection.entityIds);
  const groupSpatialInfo = groupSelection.groupId
    && state.selectedGroupSpatialInfo?.groupId === groupSelection.groupId
    ? state.selectedGroupSpatialInfo
    : null;
  const modelMeasurement = selectedEntity
    && state.selectedModelMeasurement?.entityId === selectedEntity.id
    ? state.selectedModelMeasurement
    : null;
  const skyboxEnvironmentIntensity = selectedEntity?.components.skybox
    ? scene.sceneSettings.lighting.environmentIntensity
    : null;
  const devicePart = selectedEntity?.components.devicePartBinding;
  const devicePartHostName = devicePart
    ? (scene.entities[devicePart.hostEntityId]?.name ?? null)
    : null;
  const devicePartDeclaration = selectedEntity && devicePart
    ? getDevicePartDeclaration(scene, selectedEntity)
    : null;
  const hasModelAsset = Boolean(selectedEntity?.components.modelAsset);
  const builtInSlotEntities = hasModelAsset
    ? findBuiltInSlotEntities(scene, selectedEntity!.id)
    : EMPTY_ENTITIES;
  const layerChangePlatformEntity = hasModelAsset
    ? findLayerChangePlatformEntity(scene, selectedEntity!.id)
    : null;

  return {
    sceneSessionId: state.sceneSessionId,
    selectedSpawnedDeviceId: state.selectedSpawnedDeviceId,
    selectedEntity,
    isSelectedEntityLocked,
    groupSelection,
    groupContainsManualRoamSpawn,
    groupSpatialInfo,
    modelMeasurement,
    skyboxEnvironmentIntensity,
    devicePartHostName,
    devicePartDeclaration,
    builtInSlotEntities,
    layerChangePlatformEntity,
  };
}

/** 判断两次 InspectorPanel 精细切片是否结构等价，用于阻断无关状态变动触发重渲染。 */
export function areInspectorPanelViewModelsEqual(
  left: InspectorPanelViewModel,
  right: InspectorPanelViewModel,
): boolean {
  if (left === right) return true;
  return left.sceneSessionId === right.sceneSessionId
    && left.selectedSpawnedDeviceId === right.selectedSpawnedDeviceId
    && left.selectedEntity === right.selectedEntity
    && left.isSelectedEntityLocked === right.isSelectedEntityLocked
    && left.groupContainsManualRoamSpawn === right.groupContainsManualRoamSpawn
    && left.groupSpatialInfo === right.groupSpatialInfo
    && left.modelMeasurement === right.modelMeasurement
    && left.skyboxEnvironmentIntensity === right.skyboxEnvironmentIntensity
    && left.devicePartHostName === right.devicePartHostName
    && left.devicePartDeclaration === right.devicePartDeclaration
    && left.layerChangePlatformEntity === right.layerChangePlatformEntity
    && areGroupSelectionsEqual(left.groupSelection, right.groupSelection)
    && areShallowArraysEqual(left.builtInSlotEntities, right.builtInSlotEntities);
}

/** 创建带引用缓存的 Zustand/useSyncExternalStore 兼容精细 selector。 */
export function createInspectorPanelSelector(): (state: EditorState) => InspectorPanelViewModel {
  let prevState: EditorState | null = null;
  let prevSnapshot: InspectorPanelViewModel | null = null;
  return (state: EditorState) => {
    if (state === prevState && prevSnapshot) return prevSnapshot;
    const next = selectInspectorPanelViewModel(state);
    prevState = state;
    if (prevSnapshot && areInspectorPanelViewModelsEqual(prevSnapshot, next)) {
      return prevSnapshot;
    }
    prevSnapshot = next;
    return next;
  };
}
