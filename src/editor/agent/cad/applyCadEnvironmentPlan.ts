import type {
  EditorAgentConfirmationPreviewItem,
  ExecutionResultCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import type { Command } from '../../commands/Command.ts';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory.ts';
import { createSceneUndoRecorder } from '../../commands/scenePatch.ts';
import { createDefaultAgvMapComponent, sanitizeAgvMapDefinition } from '../../model/agvMap.ts';
import {
  getBuiltInSlotBindingConfig,
  getLayerChangePlatformBindingConfig,
} from '../../model/builtInSlotBinding.ts';
import type { EntityComponents, MeshKind } from '../../model/components.ts';
import type { Entity } from '../../model/Entity.ts';
import { sanitizeLightWallFence } from '../../model/lightWallFence.ts';
import { vector3, type Vector3Data } from '../../model/math.ts';
import { createModelEntity, type SceneDocument } from '../../model/SceneDocument.ts';
import {
  createModelLengthUnitInfo,
  DEFAULT_MODEL_LENGTH_UNIT_INFO,
} from '../../model/sceneUnits.ts';
import {
  applyBuiltInSlotSideEffects,
  applyLayerChangePlatformSideEffects,
} from '../../store/slices/sceneHierarchyOperations.ts';
import type {
  CadEnvironmentPlan,
  CadPlanGroupKey,
  CadPlannedEntitySpec,
} from './generateCadEnvironmentPlan.ts';

export interface CadBuiltEntityGraph {
  rootFolder: Entity;
  groupFolders: Entity[];
  businessEntities: Entity[];
  allEntitiesInOrder: Entity[];
}

export interface ApplyCadEnvironmentPlanExecutionResult extends CommandResult {
  command: Command;
  rootFolderId: string;
  createdEntityIds: string[];
  executionCard: ExecutionResultCardPayload;
}

const VALID_MESH_KINDS: ReadonlySet<MeshKind> = new Set(['cube', 'sphere', 'plane']);
const VALID_GROUP_KEYS: ReadonlySet<CadPlanGroupKey> = new Set([
  'floor',
  'wall_column',
  'rack',
  'conveyor',
  'zone',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertFinite(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`CAD 搭建方案字段「${fieldName}」不是有效的有限数值。`);
  }
  return value;
}

function assertVector3(value: unknown, fieldName: string): Vector3Data {
  if (!isPlainRecord(value)) {
    throw new Error(`CAD 搭建方案字段「${fieldName}」不是有效的三维向量。`);
  }
  return {
    x: assertFinite(value.x, `${fieldName}.x`),
    y: assertFinite(value.y, `${fieldName}.y`),
    z: assertFinite(value.z, `${fieldName}.z`),
  };
}

function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`CAD 搭建方案字段「${fieldName}」必须是非空字符串。`);
  }
  return value.trim();
}

/**
 * 校验并还原跨 IPC `confirmToken` 冻结的 `CadEnvironmentPlan` 载荷，
 * 确保 L2 写入 `SceneDocument` 前所有数值、枚举和层级 ID 均合法有效。
 */
export function parseFrozenCadEnvironmentPlan(raw: unknown): CadEnvironmentPlan {
  const candidate =
    isPlainRecord(raw) && isPlainRecord(raw.plan)
      ? raw.plan
      : isPlainRecord(raw) && isPlainRecord(raw.frozenPlan)
        ? raw.frozenPlan
        : raw;

  if (!isPlainRecord(candidate) || candidate.schemaVersion !== 1) {
    throw new Error('无效或不受支持的冻结 CAD 环境搭建方案载荷。');
  }

  assertNonEmptyString(candidate.planId, 'planId');
  assertNonEmptyString(candidate.cadEntityId, 'cadEntityId');
  assertNonEmptyString(candidate.drawingName, 'drawingName');
  assertNonEmptyString(candidate.rootFolderId, 'rootFolderId');
  assertNonEmptyString(candidate.rootFolderName, 'rootFolderName');
  assertNonEmptyString(candidate.sourceUnitName, 'sourceUnitName');
  const unitScaleToMeters = assertFinite(candidate.unitScaleToMeters, 'unitScaleToMeters');
  if (unitScaleToMeters <= 0) {
    throw new Error('CAD 搭建方案的米制换算系数必须大于 0。');
  }

  if (!Array.isArray(candidate.groups) || !Array.isArray(candidate.entities)) {
    throw new Error('CAD 搭建方案缺少分组或实体列表。');
  }

  for (const group of candidate.groups) {
    if (!isPlainRecord(group) || !VALID_GROUP_KEYS.has(group.key as CadPlanGroupKey)) {
      throw new Error('CAD 搭建方案包含非法的分类子分组。');
    }
    assertNonEmptyString(group.folderId, 'group.folderId');
    assertNonEmptyString(group.folderName, 'group.folderName');
    if (!Array.isArray(group.entityIds)) {
      throw new Error('CAD 搭建方案分组 entityIds 必须是数组。');
    }
  }

  for (const entity of candidate.entities) {
    if (!isPlainRecord(entity)) {
      throw new Error('CAD 搭建方案包含非法的实体描述项。');
    }
    assertNonEmptyString(entity.id, 'entity.id');
    assertNonEmptyString(entity.name, 'entity.name');
    assertVector3(entity.position, 'entity.position');
    if (entity.kind === 'agv_spawner') {
      assertNonEmptyString(entity.spawnerCode, 'entity.spawnerCode');
      if (!sanitizeAgvMapDefinition(entity.agvMap)) {
        throw new Error('CAD 搭建方案包含非法的 AGV 拓扑地图定义。');
      }
      continue;
    }
    if (entity.kind === 'light_wall') {
      assertFinite(entity.heightMeters, 'entity.heightMeters');
      assertFinite(entity.opacity, 'entity.opacity');
      if (!Array.isArray(entity.points) || entity.points.length < 3) {
        throw new Error('CAD 搭建方案的安全光墙轮廓至少需要 3 个顶点。');
      }
      continue;
    }
    assertVector3(entity.rotation, 'entity.rotation');
    if (entity.kind === 'mesh') {
      if (!VALID_MESH_KINDS.has(entity.meshKind as MeshKind)) {
        throw new Error(`CAD 搭建方案包含不受支持的网格类型：${String(entity.meshKind)}`);
      }
      assertVector3(entity.scale, 'entity.scale');
      assertNonEmptyString(entity.materialColor, 'entity.materialColor');
    } else if (entity.kind === 'locator') {
      assertNonEmptyString(entity.assetId, 'entity.assetId');
      assertFinite(entity.cellLengthMeters, 'entity.cellLengthMeters');
      assertFinite(entity.cellWidthMeters, 'entity.cellWidthMeters');
      assertFinite(entity.cellHeightMeters, 'entity.cellHeightMeters');
      assertFinite(entity.columns, 'entity.columns');
      assertFinite(entity.layers, 'entity.layers');
    } else if (entity.kind === 'model') {
      assertNonEmptyString(entity.assetCode, 'entity.assetCode');
      assertVector3(entity.scale, 'entity.scale');
      if (!isPlainRecord(entity.modelSpec)) {
        throw new Error('CAD 搭建方案的模型实体缺少 modelSpec。');
      }
      assertNonEmptyString(entity.modelSpec.sourcePath, 'modelSpec.sourcePath');
      assertNonEmptyString(entity.modelSpec.sourceUrl, 'modelSpec.sourceUrl');
    } else {
      throw new Error(`CAD 搭建方案包含未知的实体种类：${String(entity.kind)}`);
    }
  }

  return candidate as unknown as CadEnvironmentPlan;
}

function createFolderNode(
  id: string,
  name: string,
  parentId: string | null,
  childrenIds: string[],
): Entity {
  return {
    id,
    name,
    isFolder: true,
    visible: true,
    locked: false,
    parentId,
    childrenIds: [...childrenIds],
    components: {
      transform: {
        position: vector3(0, 0, 0),
        rotation: vector3(0, 0, 0),
        scale: vector3(1, 1, 1),
      },
    },
  };
}

function createPlannedBusinessEntity(
  spec: CadPlannedEntitySpec,
  resolvedId: string,
  parentFolderId: string,
): Entity {
  if (spec.kind === 'mesh') {
    const components: EntityComponents = {
      transform: {
        position: { ...spec.position },
        rotation: { ...spec.rotation },
        scale: { ...spec.scale },
      },
      meshRenderer: {
        meshKind: spec.meshKind,
        materialColor: spec.materialColor,
      },
    };
    return {
      id: resolvedId,
      name: spec.name,
      isFolder: false,
      visible: true,
      locked: false,
      parentId: parentFolderId,
      childrenIds: [],
      components,
    };
  }

  if (spec.kind === 'agv_spawner') {
    const validMap = sanitizeAgvMapDefinition(spec.agvMap);
    const components: EntityComponents = {
      transform: {
        position: { ...spec.position },
        rotation: vector3(0, 0, 0),
        scale: vector3(1, 1, 1),
      },
      deviceSpawner: {
        spawnerCode: spec.spawnerCode,
        templateEntityId: null,
        timeoutSeconds: 30,
        templateRules: [],
      },
      agvMap: {
        ...createDefaultAgvMapComponent(),
        ...(validMap ? { importedMap: validMap } : {}),
        xAxis: 'x',
        yAxis: 'z',
        scale: 1,
      },
    };
    return {
      id: resolvedId,
      name: spec.name,
      isFolder: false,
      visible: true,
      locked: false,
      parentId: parentFolderId,
      childrenIds: [],
      components,
    };
  }

  if (spec.kind === 'light_wall') {
    const fence = sanitizeLightWallFence({
      height: spec.heightMeters,
      opacity: spec.opacity,
      points: spec.points,
    });
    const components: EntityComponents = {
      transform: {
        position: { ...spec.position },
        rotation: vector3(0, 0, 0),
        scale: vector3(1, 1, 1),
      },
      poiEffect: {
        effectKind: 'light-wall-fence',
        lightWall: fence,
        enabled: true,
        primaryColor: spec.primaryColor || '#00e5ff',
        secondaryColor: '#38bdf8',
        intensity: 1.2,
        speed: 1,
        density: 1,
      },
    };
    return {
      id: resolvedId,
      name: spec.name,
      isFolder: false,
      visible: true,
      locked: false,
      parentId: parentFolderId,
      childrenIds: [],
      components,
    };
  }

  if (spec.kind === 'locator') {
    const components: EntityComponents = {
      transform: {
        position: { ...spec.position },
        rotation: { ...spec.rotation },
        scale: vector3(1, 1, 1),
      },
      locator: {
        assetId: spec.assetId,
        storageDepth: 'near',
        length: Math.max(0.05, spec.cellLengthMeters),
        width: Math.max(0.05, spec.cellWidthMeters),
        height: Math.max(0.05, spec.cellHeightMeters),
        columns: Math.max(1, Math.min(100, Math.round(spec.columns))),
        layers: Math.max(1, Math.min(100, Math.round(spec.layers))),
        startColumn: 1,
        startLayer: 1,
        columnReversed: false,
        columnGap: 0,
        layerGap: 0,
        deviceAssetCode: '',
        aisleCode: spec.aisleCode,
        rowNumber: Math.max(1, Math.round(spec.rowNumber)),
      },
    };
    return {
      id: resolvedId,
      name: spec.name,
      isFolder: false,
      visible: true,
      locked: false,
      parentId: parentFolderId,
      childrenIds: [],
      components,
    };
  }

  const modelSpec = spec.modelSpec;
  let unitInfo = DEFAULT_MODEL_LENGTH_UNIT_INFO;
  try {
    unitInfo = createModelLengthUnitInfo(modelSpec.lengthUnit);
  } catch {
    // 非法源单位安全回退默认米制
  }
  const baseModelEntity = createModelEntity(
    modelSpec.sourcePath,
    modelSpec.sourceUrl,
    spec.name,
    unitInfo,
    spec.position,
    modelSpec.parameterConfig,
    modelSpec.scriptAssets,
    modelSpec.parameterScriptMetadata,
    modelSpec.animationScriptMetadata,
    modelSpec.defaultAssetCodePrefix,
    modelSpec.assetRevision,
    modelSpec.dataDrivenConfig,
    modelSpec.builtInSlotBindingConfig,
    modelSpec.layerChangePlatformBindingConfig,
    modelSpec.runtimeCapabilities,
    modelSpec.deviceType,
    modelSpec.metaExtensions,
  );
  return {
    ...baseModelEntity,
    id: resolvedId,
    name: spec.name,
    parentId: parentFolderId,
    components: {
      ...baseModelEntity.components,
      transform: {
        position: { ...spec.position },
        rotation: { ...spec.rotation },
        scale: { ...spec.scale },
      },
      modelAsset: {
        ...baseModelEntity.components.modelAsset!,
        assetCode: spec.assetCode,
        ...(modelSpec.parameterValues
          ? { parameterValues: JSON.parse(JSON.stringify(modelSpec.parameterValues)) }
          : {}),
      },
    },
  };
}

function allocateNonCollidingId(
  preferredId: string,
  occupied: Set<string>,
): string {
  if (!occupied.has(preferredId)) {
    occupied.add(preferredId);
    return preferredId;
  }
  let suffix = 2;
  while (occupied.has(`${preferredId}_${suffix}`)) {
    suffix += 1;
  }
  const allocated = `${preferredId}_${suffix}`;
  occupied.add(allocated);
  return allocated;
}

/**
 * 将 `CadEnvironmentPlan` 转换为完整的层级实体图（`CAD环境搭建_<图纸名>` 根分组 + 五类子分组 + 三维实体）。
 * 若当前场景已存在重名 ID（如同一方案重复执行第二次），会确定性分配去重后缀并在该 Command 生命周期内永久固化。
 */
export function buildEntitiesFromCadEnvironmentPlan(
  plan: CadEnvironmentPlan,
  existingEntityIds: ReadonlySet<string> = new Set(),
): CadBuiltEntityGraph {
  const validated = parseFrozenCadEnvironmentPlan(plan);
  const occupied = new Set<string>(existingEntityIds);

  const rootFolderId = allocateNonCollidingId(validated.rootFolderId, occupied);
  const groupFolderIdByKey = new Map<CadPlanGroupKey, string>();
  const resolvedEntityIdByPlanId = new Map<string, string>();

  for (const group of validated.groups) {
    groupFolderIdByKey.set(group.key, allocateNonCollidingId(group.folderId, occupied));
  }
  for (const entitySpec of validated.entities) {
    resolvedEntityIdByPlanId.set(
      entitySpec.id,
      allocateNonCollidingId(entitySpec.id, occupied),
    );
  }

  const specByPlanId = new Map(validated.entities.map((spec) => [spec.id, spec]));
  const groupFolders: Entity[] = [];
  const businessEntities: Entity[] = [];

  for (const group of validated.groups) {
    const groupFolderId = groupFolderIdByKey.get(group.key)!;
    const childIds: string[] = [];

    for (const plannedChildId of group.entityIds) {
      const spec = specByPlanId.get(plannedChildId);
      const resolvedChildId = resolvedEntityIdByPlanId.get(plannedChildId);
      if (!spec || !resolvedChildId) continue;
      childIds.push(resolvedChildId);
      businessEntities.push(createPlannedBusinessEntity(spec, resolvedChildId, groupFolderId));
    }

    if (childIds.length > 0) {
      groupFolders.push(createFolderNode(groupFolderId, group.folderName, rootFolderId, childIds));
    }
  }

  const rootFolder = createFolderNode(
    rootFolderId,
    validated.rootFolderName,
    null,
    groupFolders.map((folder) => folder.id),
  );

  return {
    rootFolder,
    groupFolders,
    businessEntities,
    allEntitiesInOrder: [rootFolder, ...groupFolders, ...businessEntities],
  };
}

/** 生成用于签发 L2 `confirmToken` 确认卡片的摘要预览项。 */
export function buildCadPlanConfirmationPreviewItems(
  plan: CadEnvironmentPlan,
): EditorAgentConfirmationPreviewItem[] {
  const items: EditorAgentConfirmationPreviewItem[] = [
    { label: '目标图纸', value: plan.drawingName },
    {
      label: '米制范围',
      value: `${plan.boundsMeters.width.toFixed(2)}m × ${plan.boundsMeters.depth.toFixed(2)}m × ${plan.boundsMeters.height.toFixed(2)}m`,
    },
    { label: '根分组', value: plan.rootFolderName },
    {
      label: '墙高 / 墙厚',
      value: `${plan.options.wallHeightMeters.toFixed(2)}m / ${plan.options.wallThicknessMeters.toFixed(2)}m`,
    },
    { label: '待创建三维实体', value: `${plan.counts.totalEntities} 个` },
  ];
  return items;
}

/**
 * 创建可单步撤销/重做的 CAD 环境搭建 `Command`。
 * - 首次 `execute` 时按当前场景去重并冻结整棵创建实体树；
 * - `undo`（`Ctrl+Z`）通过 `SceneUndoRecorder` 原子移除全部新增分组与实体，100% 恢复原场景；
 * - `redo`（`Ctrl+Y`）复用冻结的实体树，确保恢复后的所有实体 ID、层级与米制 Transform 100% 恒定一致！
 */
export function createApplyCadEnvironmentPlanCommand(
  planInput: CadEnvironmentPlan,
): Command & { getBuiltGraph: () => CadBuiltEntityGraph | null } {
  const validatedPlan = parseFrozenCadEnvironmentPlan(planInput);
  const recorder = createSceneUndoRecorder();
  let frozenGraph: CadBuiltEntityGraph | null = null;
  let frozenFinalAddedOrder: string[] | null = null;
  let frozenFinalAddedMap: Record<string, Entity> | null = null;

  return {
    label: `CAD 环境搭建：${validatedPlan.drawingName}`,
    getBuiltGraph: () => frozenGraph,
    execute: (scene: SceneDocument): SceneDocument => {
      if (frozenFinalAddedOrder && frozenFinalAddedMap && frozenGraph) {
        const nextEntities: Record<string, Entity> = { ...scene.entities };
        const nextEntityIds = [...scene.entityIds];
        for (const id of frozenFinalAddedOrder) {
          if (!nextEntities[id]) {
            nextEntityIds.push(id);
          }
          nextEntities[id] = structuredClone(frozenFinalAddedMap[id]);
        }
        const nextScene: SceneDocument = {
          ...scene,
          entityIds: nextEntityIds,
          entities: nextEntities,
          selectedEntityId: frozenGraph.rootFolder.id,
        };
        recorder.capture(scene, nextScene);
        return nextScene;
      }

      if (!frozenGraph) {
        frozenGraph = buildEntitiesFromCadEnvironmentPlan(
          validatedPlan,
          new Set(scene.entityIds),
        );
      }

      if (frozenGraph.businessEntities.length === 0) {
        recorder.capture(scene, scene);
        return scene;
      }

      const nextEntities: Record<string, Entity> = { ...scene.entities };
      const nextEntityIds = [...scene.entityIds];

      for (const entity of frozenGraph.allEntitiesInOrder) {
        if (!nextEntities[entity.id]) {
          nextEntityIds.push(entity.id);
        }
        nextEntities[entity.id] = entity;
      }

      let nextScene: SceneDocument = {
        ...scene,
        entityIds: nextEntityIds,
        entities: nextEntities,
        selectedEntityId: frozenGraph.rootFolder.id,
      };
      for (const ent of frozenGraph.businessEntities) {
        if (getBuiltInSlotBindingConfig(ent)) {
          nextScene = applyBuiltInSlotSideEffects(nextScene, ent.id);
        }
        if (getLayerChangePlatformBindingConfig(ent)) {
          nextScene = applyLayerChangePlatformSideEffects(nextScene, ent.id);
        }
      }
      const preExistingIds = new Set(scene.entityIds);
      const addedOrder: string[] = [];
      const addedMap: Record<string, Entity> = {};
      for (const id of nextScene.entityIds) {
        if (!preExistingIds.has(id) && nextScene.entities[id]) {
          addedOrder.push(id);
          addedMap[id] = structuredClone(nextScene.entities[id]);
        }
      }
      frozenFinalAddedOrder = addedOrder;
      frozenFinalAddedMap = addedMap;
      recorder.capture(scene, nextScene);
      return nextScene;
    },
    undo: (scene: SceneDocument): SceneDocument => recorder.undo(scene),
  };
}

/**
 * L2 确认后通过 `CommandHistory` 执行冻结的 `CadEnvironmentPlan`，并返回更新后的 `{ scene, history }` 与 `execution_result` 卡片。
 */
export function applyCadEnvironmentPlan(
  scene: SceneDocument,
  history: CommandHistory,
  planInput: CadEnvironmentPlan,
  metadata: {
    confirmationId?: string | null;
    toolName?: string;
    executedAt?: string;
  } = {},
): ApplyCadEnvironmentPlanExecutionResult {
  const validatedPlan = parseFrozenCadEnvironmentPlan(planInput);
  const command = createApplyCadEnvironmentPlanCommand(validatedPlan);
  const result = executeCommand(scene, history, command);
  const graph = command.getBuiltGraph();
  const createdEntityIds = graph ? graph.allEntitiesInOrder.map((e) => e.id) : [];
  const rootFolderId = graph?.rootFolder.id ?? validatedPlan.rootFolderId;

  const executionCard: ExecutionResultCardPayload = {
    cardType: 'execution_result',
    executionId: `exec_${validatedPlan.planId}`,
    confirmationId: metadata.confirmationId ?? null,
    toolName: metadata.toolName ?? 'apply_cad_environment_plan',
    title: `已完成 CAD 环境搭建：${validatedPlan.drawingName}`,
    ok: createdEntityIds.length > 0,
    summary:
      createdEntityIds.length > 0
        ? `已在分组「${validatedPlan.rootFolderName}」下创建 ${validatedPlan.groups.length} 个分类目录与 ${validatedPlan.counts.totalEntities} 个三维场景实体（地面 ${validatedPlan.counts.floors}、墙体 ${validatedPlan.counts.walls}、立柱 ${validatedPlan.counts.columns}、货架库位 ${validatedPlan.counts.racks}、输送通道 ${validatedPlan.counts.conveyors}、分区 ${validatedPlan.counts.zones}）。`
        : '当前方案无可生成的三维实体，场景未发生变更。',
    affectedEntityIds: createdEntityIds,
    metrics: [
      {
        label: '车间米制范围',
        value: `${validatedPlan.boundsMeters.width.toFixed(1)}m × ${validatedPlan.boundsMeters.depth.toFixed(1)}m`,
      },
      { label: '新建三维实体', value: `${validatedPlan.counts.totalEntities}` },
      { label: '新建总节点（含分组）', value: `${createdEntityIds.length}` },
    ],
    undoAvailable: createdEntityIds.length > 0,
    undoHint: '可随时按 Ctrl+Z 单步完整撤销本次 CAD 环境搭建，按 Ctrl+Y 重做恢复。',
    executedAt: metadata.executedAt ?? new Date().toISOString(),
  };

  return {
    ...result,
    command,
    rootFolderId,
    createdEntityIds,
    executionCard,
  };
}
