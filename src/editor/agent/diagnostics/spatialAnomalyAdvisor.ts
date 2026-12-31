import type {
  EditorAgentFeatureCode,
  EditorAgentToolDefinition,
  OptimizationSafeActionDescriptor,
  SpatialAnomalyItem,
  SpatialAnomalyReportCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import type { Entity } from '../../model/Entity';
import {
  createEntityHierarchyStateMap,
  isEntityEffectivelyLocked,
} from '../../model/entityHierarchy';
import type { Vector3Data } from '../../model/math';
import type { SceneDocument } from '../../model/SceneDocument';
import type { ModelRuntimeTelemetrySnapshot } from './modelOptimizationAdvisor';

export const SPATIAL_ANOMALY_TOOL_NAMES = {
  audit: 'audit_spatial_anomalies',
  previewFix: 'preview_spatial_anomaly_fix',
  applyFix: 'apply_spatial_anomaly_fix',
} as const;

export type SpatialAnomalyFixKind =
  | 'snap_floating_to_ground'
  | 'remove_duplicate_ghosts'
  | 'snap_and_dedupe_all';

export interface SpatialEntityWorldBox {
  entityId: string;
  min: Vector3Data;
  max: Vector3Data;
  size: Vector3Data;
  center: Vector3Data;
}

export interface SpatialAnomalyFixRequest {
  fixKind: SpatialAnomalyFixKind;
  groundYMeters?: number;
  targetEntityIds?: readonly string[];
}

export interface SpatialAnomalyAuditOptions {
  scene: SceneDocument;
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  groundYMeters?: number;
  aisleClearanceHalfWidthMeters?: number;
}

function roundM(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

/** 计算实体的世界坐标位移（累加父级链位移），并提供有界米制 AABB 推导（优先采用 Babylon 实时 worldBounds）。 */
export function resolveEntityWorldPosition(
  scene: Pick<SceneDocument, 'entities'>,
  entity: Entity,
): Vector3Data {
  let x = entity.components.transform.position.x;
  let y = entity.components.transform.position.y;
  let z = entity.components.transform.position.z;
  const visited = new Set<string>([entity.id]);
  let parentId = entity.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = scene.entities[parentId];
    if (!parent) break;
    x += parent.components.transform.position.x;
    y += parent.components.transform.position.y;
    z += parent.components.transform.position.z;
    parentId = parent.parentId;
  }
  return { x: roundM(x), y: roundM(y), z: roundM(z) };
}

export function estimateEntityWorldBox(
  scene: Pick<SceneDocument, 'entities'>,
  entity: Entity,
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): SpatialEntityWorldBox | null {
  const live = modelTelemetry?.entities?.[entity.id]?.worldBounds;
  if (live) {
    return {
      entityId: entity.id,
      min: { ...live.min },
      max: { ...live.max },
      size: { ...live.size },
      center: { ...live.center },
    };
  }

  const worldPos = resolveEntityWorldPosition(scene, entity);
  const scale = entity.components.transform.scale;
  const yaw = entity.components.transform.rotation.y || 0;

  if (entity.components.meshRenderer) {
    const kind = entity.components.meshRenderer.meshKind;
    // Babylon 内置平面基础宽深为 2m，cube/sphere 为 1m（中心在 transform.position）
    const baseXZ = kind === 'plane' ? 2 : 1;
    const baseY = kind === 'plane' ? 0.01 : 1;
    const sx = Math.abs(scale.x) * baseXZ;
    const sy = Math.abs(scale.y) * baseY;
    const sz = Math.abs(scale.z) * baseXZ;
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const wx = roundM(sx * c + sz * s);
    const wz = roundM(sx * s + sz * c);
    return {
      entityId: entity.id,
      min: {
        x: roundM(worldPos.x - wx / 2),
        y: roundM(worldPos.y - sy / 2),
        z: roundM(worldPos.z - wz / 2),
      },
      max: {
        x: roundM(worldPos.x + wx / 2),
        y: roundM(worldPos.y + sy / 2),
        z: roundM(worldPos.z + wz / 2),
      },
      size: { x: wx, y: roundM(sy), z: wz },
      center: { ...worldPos },
    };
  }

  if (entity.components.locator) {
    const loc = entity.components.locator;
    const totalLen = Math.max(0.2, loc.columns * loc.length + Math.max(0, loc.columns - 1) * loc.columnGap);
    const totalWid = Math.max(0.2, loc.width);
    const totalHei = Math.max(0.2, loc.layers * loc.height + Math.max(0, loc.layers - 1) * loc.layerGap);
    const localCenterOffset = ((loc.columns - 1) * (loc.length + loc.columnGap)) / 2;
    const cx = worldPos.x + localCenterOffset * Math.cos(yaw);
    const cz = worldPos.z - localCenterOffset * Math.sin(yaw);
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const wx = roundM(totalLen * c + totalWid * s);
    const wz = roundM(totalLen * s + totalWid * c);
    return {
      entityId: entity.id,
      min: {
        x: roundM(cx - wx / 2),
        y: roundM(worldPos.y),
        z: roundM(cz - wz / 2),
      },
      max: {
        x: roundM(cx + wx / 2),
        y: roundM(worldPos.y + totalHei),
        z: roundM(cz + wz / 2),
      },
      size: { x: wx, y: roundM(totalHei), z: wz },
      center: { x: roundM(cx), y: roundM(worldPos.y + totalHei / 2), z: roundM(cz) },
    };
  }

  if (entity.components.modelAsset) {
    const params = entity.components.modelAsset.parameterValues ?? {};
    const readDim = (pattern: RegExp, fallback: number): number => {
      for (const [k, val] of Object.entries(params)) {
        if (pattern.test(k) && typeof val === 'number' && Number.isFinite(val) && val > 0) {
          return val > 50 ? val * 0.001 : val;
        }
      }
      return fallback;
    };
    const sx = readDim(/length|len|长/i, 1.6) * Math.abs(scale.x || 1);
    const sy = readDim(/height|高/i, 1.8) * Math.abs(scale.y || 1);
    const sz = readDim(/width|depth|宽|深/i, 1.1) * Math.abs(scale.z || 1);
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const wx = roundM(sx * c + sz * s);
    const wz = roundM(sx * s + sz * c);
    // 编辑器工业模型契约：原点默认位于模型底面中心 (local Y = 0)
    return {
      entityId: entity.id,
      min: {
        x: roundM(worldPos.x - wx / 2),
        y: roundM(worldPos.y),
        z: roundM(worldPos.z - wz / 2),
      },
      max: {
        x: roundM(worldPos.x + wx / 2),
        y: roundM(worldPos.y + sy),
        z: roundM(worldPos.z + wz / 2),
      },
      size: { x: wx, y: roundM(sy), z: wz },
      center: { x: worldPos.x, y: roundM(worldPos.y + sy / 2), z: worldPos.z },
    };
  }

  return null;
}

function inferGroundYMeters(
  scene: SceneDocument,
  boxes: Map<string, SpatialEntityWorldBox>,
  explicitGroundY?: number,
): number {
  if (typeof explicitGroundY === 'number' && Number.isFinite(explicitGroundY)) {
    return roundM(explicitGroundY);
  }
  for (const id of scene.entityIds) {
    const entity = scene.entities[id];
    if (!entity || entity.isFolder) continue;
    if (
      entity.components.meshRenderer &&
      /地面|地坪|floor|slab|ground/i.test(entity.name)
    ) {
      const box = boxes.get(id);
      if (box && box.size.x >= 4 && box.size.z >= 4 && box.size.y <= 1.5) {
        return roundM(box.max.y);
      }
    }
  }
  return 0;
}

function isFloorOrElevatedFixture(entity: Entity, box: SpatialEntityWorldBox): boolean {
  const nameLower = entity.name.toLowerCase();
  if (/地面|地坪|floor|slab|ground|门楣|过梁|lintel|吊顶|天车|行车|灯|light|camera|相机|分区|zone/.test(nameLower)) {
    return true;
  }
  if (
    entity.components.meshRenderer?.meshKind === 'plane' ||
    (entity.components.meshRenderer?.meshKind === 'cube' &&
      box.size.y <= 0.25 &&
      box.size.x >= 3 &&
      box.size.z >= 3)
  ) {
    return true;
  }
  return false;
}

function pointToSegmentDistanceXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= 1e-9) return Math.hypot(px - ax, pz - az);
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function buildDuplicateSignature(entity: Entity): string | null {
  if (entity.components.modelAsset) {
    const src = (
      entity.components.modelAsset.sourceUrl ||
      entity.components.modelAsset.sourcePath
    )
      .trim()
      .toLowerCase();
    return src ? `model:${src}` : null;
  }
  if (entity.components.meshRenderer) {
    return `mesh:${entity.components.meshRenderer.meshKind}`;
  }
  if (entity.components.locator) {
    const l = entity.components.locator;
    return `locator:${l.columns}x${l.layers}:${l.length}x${l.width}`;
  }
  return null;
}

/**
 * L0 三维空间几何异常体检：
 * 检测浮空悬空设备、原位重复粘贴（< 1mm）的幽灵实体以及侵入 AGV 通道包络线的穿模冲突。
 */
export function auditSpatialAnomalies(
  options: SpatialAnomalyAuditOptions,
): {
  card: SpatialAnomalyReportCardPayload;
  floatingDropByEntityId: Record<string, number>;
  duplicateGhostEntityIds: string[];
} {
  const { scene, modelTelemetry } = options;
  const hierarchyStates = createEntityHierarchyStateMap(scene.entityIds, scene.entities);
  const boxes = new Map<string, SpatialEntityWorldBox>();

  const candidateEntities: Entity[] = [];
  for (const id of scene.entityIds) {
    const entity = scene.entities[id];
    if (!entity || entity.isFolder) continue;
    if (hierarchyStates.get(id)?.visible === false) continue;
    const box = estimateEntityWorldBox(scene, entity, modelTelemetry);
    if (box) {
      boxes.set(id, box);
      candidateEntities.push(entity);
    }
  }

  const groundYMeters = inferGroundYMeters(scene, boxes, options.groundYMeters);
  const anomalies: SpatialAnomalyItem[] = [];
  const floatingDropByEntityId: Record<string, number> = {};
  const duplicateGhostEntityIds: string[] = [];

  // 1. 浮空悬空设备检测 (0.03m < min.y - groundY <= 3.5m)
  for (const entity of candidateEntities) {
    if (isEntityEffectivelyLocked(scene.entities, entity)) continue;
    const box = boxes.get(entity.id)!;
    if (isFloorOrElevatedFixture(entity, box)) continue;
    const gapY = roundM(box.min.y - groundYMeters);
    if (gapY > 0.03 && gapY <= 3.5) {
      floatingDropByEntityId[entity.id] = gapY;
      anomalies.push({
        id: `float_${entity.id}`,
        kind: 'floating',
        severity: gapY >= 0.25 ? 'high' : 'medium',
        entityIds: [entity.id],
        label: `${entity.name}（悬空 +${gapY.toFixed(3)}m）`,
        detail: `实体底面标高为 ${box.min.y.toFixed(3)}m，高于车间基准地面 (${groundYMeters.toFixed(3)}m) ${gapY.toFixed(3)}m，影响阴影贴合与货物交接高度。`,
        metricText: `ΔY = +${(gapY * 1000).toFixed(0)} mm`,
      });
    }
  }

  // 2. 原位完全重叠幽灵实体检测 (位置误差 < 1mm 且姿态/缩放一致)
  const seenAnchors: Array<{
    sig: string;
    primary: Entity;
    pos: Vector3Data;
    rot: Vector3Data;
    scale: Vector3Data;
  }> = [];

  for (const entity of candidateEntities) {
    const sig = buildDuplicateSignature(entity);
    if (!sig) continue;
    const pos = resolveEntityWorldPosition(scene, entity);
    const rot = entity.components.transform.rotation;
    const scale = entity.components.transform.scale;

    const matchedAnchor = seenAnchors.find(
      (anchor) =>
        anchor.sig === sig &&
        Math.hypot(anchor.pos.x - pos.x, anchor.pos.y - pos.y, anchor.pos.z - pos.z) < 0.001 &&
        Math.hypot(anchor.rot.x - rot.x, anchor.rot.y - rot.y, anchor.rot.z - rot.z) < 0.002 &&
        Math.hypot(
          anchor.scale.x - scale.x,
          anchor.scale.y - scale.y,
          anchor.scale.z - scale.z,
        ) < 0.002,
    );

    if (matchedAnchor) {
      if (!isEntityEffectivelyLocked(scene.entities, entity)) {
        duplicateGhostEntityIds.push(entity.id);
      }
      anomalies.push({
        id: `ghost_${entity.id}`,
        kind: 'duplicate_ghost',
        severity: 'high',
        entityIds: [matchedAnchor.primary.id, entity.id],
        label: `${entity.name} 与 ${matchedAnchor.primary.name} 原位重叠`,
        detail: `两个相同资产实例位于完全相同坐标 (${pos.x.toFixed(3)}, ${pos.y.toFixed(3)}, ${pos.z.toFixed(3)}) m（误差 < 1mm），会导致共面闪烁（Z-fighting）并浪费双倍渲染开销。`,
        metricText: '偏移 < 1 mm',
      });
    } else {
      seenAnchors.push({ sig, primary: entity, pos, rot, scale });
    }
  }

  // 3. AGV 行驶通道与立柱/货架/墙体穿模干涉检测
  const clearance = Math.max(0.2, options.aisleClearanceHalfWidthMeters ?? 0.55);
  const agvSegments: Array<{ trackName: string; ax: number; az: number; bx: number; bz: number }> = [];
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const agvMap = ent?.components.agvMap?.importedMap;
    if (!ent || !agvMap) continue;
    const basePos = resolveEntityWorldPosition(scene, ent);
    const scale = ent.components.agvMap!.scale || 1;
    const nodeById = new Map(agvMap.nodes.map((n) => [n.id, n]));
    for (const track of agvMap.tracks) {
      const pts =
        track.points && track.points.length >= 2
          ? track.points
          : (() => {
              const fn = nodeById.get(track.fromNodeId);
              const tn = nodeById.get(track.toNodeId);
              return fn && tn ? [fn, tn] : [];
            })();
      for (let i = 0; i < pts.length - 1; i += 1) {
        agvSegments.push({
          trackName: track.name || track.id,
          ax: basePos.x + pts[i].x * scale,
          az: basePos.z + pts[i].y * scale,
          bx: basePos.x + pts[i + 1].x * scale,
          bz: basePos.z + pts[i + 1].y * scale,
        });
      }
    }
  }

  let aisleCollisionCount = 0;
  if (agvSegments.length > 0) {
    for (const entity of candidateEntities) {
      const box = boxes.get(entity.id)!;
      if (isFloorOrElevatedFixture(entity, box)) continue;
      if (box.min.y > groundYMeters + 2.2) continue;
      if (entity.components.agvMap || entity.components.deviceSpawner) continue;

      const halfRadiusXZ = Math.min(box.size.x, box.size.z) * 0.45;
      for (const seg of agvSegments) {
        const dist = pointToSegmentDistanceXZ(
          box.center.x,
          box.center.z,
          seg.ax,
          seg.az,
          seg.bx,
          seg.bz,
        );
        if (dist < clearance + halfRadiusXZ) {
          aisleCollisionCount += 1;
          anomalies.push({
            id: `collision_${entity.id}`,
            kind: 'aisle_collision',
            severity: 'high',
            entityIds: [entity.id],
            label: `${entity.name} 侵入 AGV 通道「${seg.trackName}」`,
            detail: `实体中心距 AGV 轨迹中心线仅 ${dist.toFixed(2)}m（小于包络安全净距 ${(clearance + halfRadiusXZ).toFixed(2)}m），车辆通行将发生穿模碰撞。`,
            metricText: `净距 ${dist.toFixed(2)} m`,
          });
          break;
        }
      }
    }
  }

  const writeFeatures: EditorAgentFeatureCode[] = ['agent.optimize', 'agent.tools.write'];
  const inEditorActions: OptimizationSafeActionDescriptor[] = [];
  const floatingIds = Object.keys(floatingDropByEntityId);

  if (floatingIds.length > 0) {
    inEditorActions.push({
      actionId: 'spatial_snap_floating',
      title: '一键将浮空设备精准落位贴地',
      summary: `将 ${floatingIds.length} 个悬空实体的底面精准吸附至车间基准地面 Y=${groundYMeters.toFixed(3)}m（支持 Ctrl+Z 单步撤销）。`,
      toolName: SPATIAL_ANOMALY_TOOL_NAMES.applyFix,
      requiredFeatures: writeFeatures,
      args: {
        fixKind: 'snap_floating_to_ground',
        groundYMeters,
        targetEntityIds: floatingIds,
      },
      targetCount: floatingIds.length,
    });
  }

  if (duplicateGhostEntityIds.length > 0) {
    inEditorActions.push({
      actionId: 'spatial_remove_ghosts',
      title: '一键安全清理原位重叠幽灵副本',
      summary: `保留主业务实体，移除 ${duplicateGhostEntityIds.length} 个原位重复粘贴（<1mm）的幽灵副本（支持 Ctrl+Z 单步撤销）。`,
      toolName: SPATIAL_ANOMALY_TOOL_NAMES.applyFix,
      requiredFeatures: writeFeatures,
      args: {
        fixKind: 'remove_duplicate_ghosts',
        targetEntityIds: duplicateGhostEntityIds,
      },
      targetCount: duplicateGhostEntityIds.length,
    });
  }

  const totalIssues = floatingIds.length + duplicateGhostEntityIds.length + aisleCollisionCount;
  const card: SpatialAnomalyReportCardPayload = {
    cardType: 'spatial_anomaly_report',
    reportId: `spatial_${Date.now().toString(36)}`,
    title: '三维空间几何体检报告（浮空 · 重叠 · 穿模）',
    summary:
      totalIssues === 0
        ? `已体检 ${candidateEntities.length} 个三维空间实体（基准地面 Y=${groundYMeters.toFixed(2)}m），未发现浮空设备、原位幽灵副本或 AGV 通道穿模冲突。`
        : `已体检 ${candidateEntities.length} 个三维实体（基准地面 Y=${groundYMeters.toFixed(2)}m）：检出浮空设备 ${floatingIds.length} 个、原位重叠幽灵 ${duplicateGhostEntityIds.length} 个、AGV 通道干涉 ${aisleCollisionCount} 处。`,
    metrics: {
      auditedCount: candidateEntities.length,
      groundYMeters,
      floatingCount: floatingIds.length,
      duplicateGhostCount: duplicateGhostEntityIds.length,
      aisleCollisionCount,
    },
    anomalies,
    inEditorActions,
    warnings: [],
  };

  return {
    card,
    floatingDropByEntityId,
    duplicateGhostEntityIds,
  };
}

/** L1 预览空间异常修复方案。 */
export function previewSpatialAnomalyFix(
  scene: SceneDocument,
  request: SpatialAnomalyFixRequest,
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): {
  valid: boolean;
  title: string;
  summary: string;
  affectedEntityIds: string[];
  frozenRequest: SpatialAnomalyFixRequest;
} {
  const audited = auditSpatialAnomalies({
    scene,
    modelTelemetry,
    groundYMeters: request.groundYMeters,
  });
  const filterSet =
    request.targetEntityIds && request.targetEntityIds.length > 0
      ? new Set(request.targetEntityIds)
      : null;

  const snapIds =
    request.fixKind === 'snap_floating_to_ground' || request.fixKind === 'snap_and_dedupe_all'
      ? Object.keys(audited.floatingDropByEntityId).filter((id) => !filterSet || filterSet.has(id))
      : [];
  const ghostIds =
    request.fixKind === 'remove_duplicate_ghosts' || request.fixKind === 'snap_and_dedupe_all'
      ? audited.duplicateGhostEntityIds.filter((id) => !filterSet || filterSet.has(id))
      : [];

  const affected = [...new Set([...snapIds, ...ghostIds])];
  if (affected.length === 0) {
    return {
      valid: false,
      title: '无待修复的空间异常实体',
      summary: '当前场景或指定范围内未检测到需要贴地或去重的未锁定实体。',
      affectedEntityIds: [],
      frozenRequest: request,
    };
  }

  const parts: string[] = [];
  if (snapIds.length > 0) parts.push(`贴地落位 ${snapIds.length} 个浮空实体`);
  if (ghostIds.length > 0) parts.push(`清理 ${ghostIds.length} 个原位重叠幽灵实体`);

  return {
    valid: true,
    title: `空间几何修复：${parts.join(' + ')}`,
    summary: `将原子执行：${parts.join('，')}（基准地面 Y=${audited.card.metrics.groundYMeters.toFixed(3)}m，支持 Ctrl+Z 一步撤销）。`,
    affectedEntityIds: affected,
    frozenRequest: {
      fixKind: request.fixKind,
      groundYMeters: audited.card.metrics.groundYMeters,
      targetEntityIds: affected,
    },
  };
}

/** L2 经 CommandHistory 单步可撤销执行空间贴地吸附与原位幽灵清理。 */
export function applySpatialAnomalyFix(
  scene: SceneDocument,
  history: CommandHistory,
  request: SpatialAnomalyFixRequest,
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): CommandResult & {
  ok: boolean;
  title: string;
  summary: string;
  affectedEntityIds: string[];
} {
  const audited = auditSpatialAnomalies({
    scene,
    modelTelemetry,
    groundYMeters: request.groundYMeters,
  });
  const filterSet =
    request.targetEntityIds && request.targetEntityIds.length > 0
      ? new Set(request.targetEntityIds)
      : null;

  const snapEntries =
    request.fixKind === 'snap_floating_to_ground' || request.fixKind === 'snap_and_dedupe_all'
      ? Object.entries(audited.floatingDropByEntityId).filter(
          ([id]) => !filterSet || filterSet.has(id),
        )
      : [];
  const ghostSet = new Set(
    request.fixKind === 'remove_duplicate_ghosts' || request.fixKind === 'snap_and_dedupe_all'
      ? audited.duplicateGhostEntityIds.filter((id) => !filterSet || filterSet.has(id))
      : [],
  );

  const affected = [...new Set([...snapEntries.map(([id]) => id), ...ghostSet])];
  if (affected.length === 0) {
    return {
      scene,
      history,
      ok: false,
      title: '空间几何修复未执行',
      summary: '未找到可执行的浮空或重叠幽灵实体。',
      affectedEntityIds: [],
    };
  }

  const recorder = createSceneUndoRecorder();
  const label = `智能体空间几何修复（${affected.length} 项）`;
  const command: Command = {
    label,
    execute: (current: SceneDocument): SceneDocument => {
      const nextEntities: Record<string, Entity> = { ...current.entities };

      for (const [id, dropY] of snapEntries) {
        if (ghostSet.has(id)) continue;
        const target = nextEntities[id];
        if (!target) continue;
        nextEntities[id] = {
          ...target,
          components: {
            ...target.components,
            transform: {
              ...target.components.transform,
              position: {
                ...target.components.transform.position,
                y: roundM(target.components.transform.position.y - dropY),
              },
            },
          },
        };
      }

      if (ghostSet.size > 0) {
        for (const ghostId of ghostSet) {
          const ghost = nextEntities[ghostId];
          if (ghost?.parentId && nextEntities[ghost.parentId]) {
            const parent = nextEntities[ghost.parentId];
            nextEntities[ghost.parentId] = {
              ...parent,
              childrenIds: parent.childrenIds.filter((cid) => cid !== ghostId),
            };
          }
          delete nextEntities[ghostId];
        }
      }

      const nextEntityIds = current.entityIds.filter((id) => !ghostSet.has(id));
      const nextSelected =
        current.selectedEntityId && ghostSet.has(current.selectedEntityId)
          ? snapEntries[0]?.[0] ?? nextEntityIds[0] ?? null
          : current.selectedEntityId;

      const nextScene: SceneDocument = {
        ...current,
        entityIds: nextEntityIds,
        entities: nextEntities,
        selectedEntityId: nextSelected,
      };
      recorder.capture(current, nextScene);
      return nextScene;
    },
    undo: (current: SceneDocument): SceneDocument => recorder.undo(current),
  };

  const result = executeCommand(scene, history, command);
  const remainingAffected = affected.filter((id) => Boolean(result.scene.entities[id]));

  return {
    ...result,
    ok: true,
    title: '已完成三维空间几何修复',
    summary: `已精准贴地 ${snapEntries.length} 个浮空实体，清理 ${ghostSet.size} 个原位重叠幽灵副本（按 Ctrl+Z 可一步无损撤销）。`,
    affectedEntityIds: remainingAffected,
  };
}

export const SPATIAL_ANOMALY_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: SPATIAL_ANOMALY_TOOL_NAMES.audit,
    title: '三维空间几何体检（浮空 · 重叠 · 穿模）',
    description:
      '只读扫描场景中悬空于地面的浮空设备、原位重复粘贴（<1mm）的幽灵实体以及侵入 AGV 轨迹通道的立柱/货架穿模冲突，输出 spatial_anomaly_report 卡片。',
    riskTier: 'L0',
    requiredFeatures: ['agent.optimize'],
    executesIn: 'renderer',
    domain: 'spatial',
    parametersSchema: {
      type: 'object',
      properties: {
        groundYMeters: { type: 'number', description: '可选基准地面标高（米），省略时自动识别车间地面。' },
        aisleClearanceHalfWidthMeters: { type: 'number', description: 'AGV 通道半宽安全包络（米，默认 0.55）。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: SPATIAL_ANOMALY_TOOL_NAMES.previewFix,
    title: '预览空间浮空贴地与幽灵去重修复方案',
    description: '预览浮空实体精准落位贴地或原位重叠幽灵实体清理方案并生成 L2 确认单。',
    riskTier: 'L1',
    requiredFeatures: ['agent.optimize'],
    executesIn: 'renderer',
    domain: 'spatial',
    parametersSchema: {
      type: 'object',
      properties: {
        fixKind: {
          type: 'string',
          enum: ['snap_floating_to_ground', 'remove_duplicate_ghosts', 'snap_and_dedupe_all'],
        },
        groundYMeters: { type: 'number' },
        targetEntityIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['fixKind'],
    },
  },
  {
    name: SPATIAL_ANOMALY_TOOL_NAMES.applyFix,
    title: '执行空间浮空贴地与幽灵去重修复（需人工二次确认）',
    description: '消费 confirmToken 后经 CommandHistory 单步可撤销执行空间贴地与幽灵去重修复。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.optimize'],
    executesIn: 'renderer',
    domain: 'spatial',
    parametersSchema: {
      type: 'object',
      properties: {
        fixKind: {
          type: 'string',
          enum: ['snap_floating_to_ground', 'remove_duplicate_ghosts', 'snap_and_dedupe_all'],
        },
        groundYMeters: { type: 'number' },
        targetEntityIds: { type: 'array', items: { type: 'string' } },
      },
      required: ['fixKind'],
    },
  },
];
