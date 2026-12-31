import type {
  CinematicsPatrolPreviewCardPayload,
  EditorAgentToolDefinition,
} from '../../../../electron/shared/editorAgent.ts';
import { createId } from '../../../shared/ids';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import {
  AUTO_PATROL_MIN_WAYPOINT_DISTANCE_METERS,
  createAutoPatrolWaypointFromWorldPose,
  createDefaultAutoPatrolComponent,
  createDefaultAutoPatrolEvent,
  validateAutoPatrolRoute,
} from '../../model/autoPatrolInspection';
import type { AutoPatrolWaypoint, TransformComponent } from '../../model/components';
import type { Entity } from '../../model/Entity';
import { collectFolderRuntimeEntityIds } from '../../model/entityHierarchy';
import { findManualRoamSpawnEntity } from '../../model/manualRoamSpawn';
import { vector3, type Vector3Data } from '../../model/math';
import type { SceneCameraPose, SceneDocument } from '../../model/SceneDocument';
import {
  normalizeSceneModelEntranceSettings,
  type SceneModelEntranceEffect,
  type SceneModelEntranceSettings,
} from '../../model/sceneModelEntrance';
import { getOpeningPackageProblem } from '../../../shared/opening/openingPackage';
import {
  createDefaultSceneOpeningGisFlyIn,
  normalizeSceneOpeningAnimation,
  type SceneOpeningAnimationSettings,
} from '../../model/sceneOpeningAnimation';
import {
  normalizeSceneRegionViews,
  type SceneRegionView,
} from '../../model/sceneRegionViews';
import {
  estimateEntityWorldBox,
  type SpatialEntityWorldBox,
} from '../diagnostics/spatialAnomalyAdvisor';
import type { ModelRuntimeTelemetrySnapshot } from '../diagnostics/modelOptimizationAdvisor';

export const CINEMATICS_PATROL_TOOL_NAMES = {
  inspect: 'inspect_cinematics_and_roam_state',
  preview: 'preview_cinematics_and_patrol_plan',
  apply: 'apply_cinematics_and_patrol_plan',
} as const;

export interface DetectedSceneZone {
  id: string;
  name: string;
  min: Vector3Data;
  max: Vector3Data;
  size: Vector3Data;
  center: Vector3Data;
}

export interface CinematicsPatrolPlanOptions {
  scene: SceneDocument;
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  generateRegionViews?: boolean;
  generateAutoPatrol?: boolean;
  patrolSpeedMetersPerSecond?: number;
  dwellSecondsPerStop?: number;
  ensureSafeRoamSpawn?: boolean;
  enableEntranceAnimation?: boolean;
  entranceEffect?: SceneModelEntranceEffect;
  enableOpeningAnimation?: boolean;
  promptHint?: string;
}

export interface FrozenCinematicsPatrolPlan {
  schema: 'zending.editor-agent.cinematics-patrol-plan';
  version: 1;
  previewId: string;
  nextRegionViews: SceneRegionView[] | null;
  patrolEntityToUpsert: Entity | null;
  roamSpawnAction:
    | { kind: 'none' }
    | { kind: 'create'; entity: Entity }
    | { kind: 'relocate'; entityId: string; position: Vector3Data; rotationY: number };
  nextModelEntrance: SceneModelEntranceSettings | null;
  nextOpeningAnimation?: SceneOpeningAnimationSettings | null;
}

function roundM(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function mergeWorldBoxes(boxes: readonly SpatialEntityWorldBox[]): SpatialEntityWorldBox | null {
  if (boxes.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const b of boxes) {
    if (b.min.x < minX) minX = b.min.x;
    if (b.min.y < minY) minY = b.min.y;
    if (b.min.z < minZ) minZ = b.min.z;
    if (b.max.x > maxX) maxX = b.max.x;
    if (b.max.y > maxY) maxY = b.max.y;
    if (b.max.z > maxZ) maxZ = b.max.z;
  }

  return {
    entityId: 'merged',
    min: { x: roundM(minX), y: roundM(minY), z: roundM(minZ) },
    max: { x: roundM(maxX), y: roundM(maxY), z: roundM(maxZ) },
    size: {
      x: roundM(Math.max(0.5, maxX - minX)),
      y: roundM(Math.max(0.5, maxY - minY)),
      z: roundM(Math.max(0.5, maxZ - minZ)),
    },
    center: {
      x: roundM((minX + maxX) / 2),
      y: roundM((minY + maxY) / 2),
      z: roundM((minZ + maxZ) / 2),
    },
  };
}

function extractSceneZonesAndBounds(
  scene: SceneDocument,
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): {
  overallBox: SpatialEntityWorldBox;
  groundY: number;
  zones: DetectedSceneZone[];
  obstacleBoxes: SpatialEntityWorldBox[];
} {
  const allBoxes: SpatialEntityWorldBox[] = [];
  const boxById = new Map<string, SpatialEntityWorldBox>();
  const obstacleBoxes: SpatialEntityWorldBox[] = [];
  let groundY = 0;

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;
    const box = estimateEntityWorldBox(scene, ent, modelTelemetry);
    if (!box) continue;
    allBoxes.push(box);
    boxById.set(id, box);

    const isFloor =
      ent.components.meshRenderer &&
      (/地面|地坪|floor|slab|ground/i.test(ent.name) ||
        (ent.components.meshRenderer.meshKind === 'cube' &&
          box.size.y <= 0.25 &&
          box.size.x >= 3 &&
          box.size.z >= 3));
    if (isFloor) {
      groundY = roundM(box.max.y);
      continue;
    }
    if (ent.components.meshRenderer?.meshKind === 'plane') {
      continue;
    }
    obstacleBoxes.push(box);
  }

  const overallBox: SpatialEntityWorldBox =
    mergeWorldBoxes(allBoxes) ?? {
      entityId: 'fallback_overall',
      min: { x: -15, y: 0, z: -10 },
      max: { x: 15, y: 6, z: 10 },
      size: { x: 30, y: 6, z: 20 },
      center: { x: 0, y: 2, z: 0 },
    };

  const zones: DetectedSceneZone[] = [];
  const usedNames = new Set<string>();

  // 1. 优先提取显式功能分区面片 (功能分区_*)
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;
    if (ent.components.meshRenderer?.meshKind === 'plane' && /分区|区域|工段|zone/i.test(ent.name)) {
      const box = boxById.get(id);
      if (!box) continue;
      const cleanName = ent.name.replace(/^功能分区_/, '').trim().slice(0, 48) || ent.name;
      if (usedNames.has(cleanName)) continue;
      usedNames.add(cleanName);
      zones.push({
        id: ent.id,
        name: cleanName,
        min: box.min,
        max: { ...box.max, y: roundM(groundY + 4) },
        size: { ...box.size, y: 4 },
        center: { x: box.center.x, y: roundM(groundY + 1.5), z: box.center.z },
      });
    }
  }

  // 2. 提取业务文件夹分组（若为包含子分组的 CAD环境搭建_* 顶层容器则下钻至子工段目录，避免与全场全景总览重复）
  for (const id of scene.entityIds) {
    const folder = scene.entities[id];
    if (!folder || !folder.isFolder) continue;
    const hasSubFolders = folder.childrenIds.some((cid) => Boolean(scene.entities[cid]?.isFolder));
    if (folder.parentId === null && /^CAD环境搭建_/.test(folder.name) && hasSubFolders) {
      continue;
    }
    if (/车间地面|墙体与立柱/.test(folder.name) && zones.length > 0) continue;
    const childIds = collectFolderRuntimeEntityIds(scene.entities, folder.id);
    const childBoxes = childIds
      .map((cid) => boxById.get(cid))
      .filter((b): b is SpatialEntityWorldBox => Boolean(b));
    const merged = mergeWorldBoxes(childBoxes);
    if (!merged) continue;
    const cleanName = folder.name.replace(/^CAD环境搭建_/, '').trim().slice(0, 48) || folder.name;
    if (usedNames.has(cleanName)) continue;
    usedNames.add(cleanName);
    zones.push({
      id: folder.id,
      name: cleanName,
      min: merged.min,
      max: merged.max,
      size: merged.size,
      center: merged.center,
    });
    if (zones.length >= 12) break;
  }

  // 3. 若无分区也无文件夹，按全场四象限/主轴生成全景与核心工段点位
  if (zones.length === 0) {
    const spanX = overallBox.size.x;
    const spanZ = overallBox.size.z;
    zones.push(
      {
        id: 'zone_west',
        name: '西侧入库作业段',
        min: overallBox.min,
        max: overallBox.center,
        size: { x: roundM(spanX / 2), y: overallBox.size.y, z: spanZ },
        center: {
          x: roundM(overallBox.min.x + spanX * 0.25),
          y: roundM(groundY + 1.6),
          z: overallBox.center.z,
        },
      },
      {
        id: 'zone_center',
        name: '中央核心产线段',
        min: overallBox.min,
        max: overallBox.max,
        size: overallBox.size,
        center: {
          x: overallBox.center.x,
          y: roundM(groundY + 1.8),
          z: overallBox.center.z,
        },
      },
      {
        id: 'zone_east',
        name: '东侧出库分拣段',
        min: overallBox.center,
        max: overallBox.max,
        size: { x: roundM(spanX / 2), y: overallBox.size.y, z: spanZ },
        center: {
          x: roundM(overallBox.max.x - spanX * 0.25),
          y: roundM(groundY + 1.6),
          z: overallBox.center.z,
        },
      },
    );
  }

  return { overallBox, groundY, zones, obstacleBoxes };
}

function computeGoldenOverviewPose(
  targetCenter: Vector3Data,
  size: Vector3Data,
  azimuthOffsetRad = 0,
): SceneCameraPose {
  const horizDiag = Math.hypot(size.x, size.z);
  const radius = roundM(Math.max(8, horizDiag * 1.15 + size.y * 0.6));
  return {
    alpha: roundM(-Math.PI / 2.6 + azimuthOffsetRad),
    beta: 1.02, // ~58.4° 黄金鸟瞰俯角，兼顾纵深与立面层次
    radius,
    target: {
      x: roundM(targetCenter.x),
      y: roundM(targetCenter.y),
      z: roundM(targetCenter.z),
    },
  };
}

function isPointCollidingWithObstacles(
  x: number,
  z: number,
  groundY: number,
  obstacles: readonly SpatialEntityWorldBox[],
  clearanceMeters = 0.65,
): boolean {
  for (const box of obstacles) {
    if (box.min.y > groundY + 2.0 || box.max.y < groundY + 0.15) continue;
    if (
      x >= box.min.x - clearanceMeters &&
      x <= box.max.x + clearanceMeters &&
      z >= box.min.z - clearanceMeters &&
      z <= box.max.z + clearanceMeters
    ) {
      return true;
    }
  }
  return false;
}

function findSafeRoamSpawnPose(
  overallBox: SpatialEntityWorldBox,
  groundY: number,
  obstacles: readonly SpatialEntityWorldBox[],
): { position: Vector3Data; rotationY: number } {
  // 候选点：优先在车间南侧/西侧主入口通道内侧搜索无碰撞开阔地面，其次外推至主入口前广场
  const cx = overallBox.center.x;
  const cz = overallBox.center.z;
  const candidates: Array<{ x: number; z: number }> = [
    { x: cx, z: roundM(overallBox.min.z + 1.8) },
    { x: roundM(overallBox.min.x + 1.8), z: cz },
    { x: cx, z: roundM(overallBox.min.z - 2.2) },
    { x: roundM(overallBox.min.x - 2.2), z: cz },
    { x: cx, z: cz },
  ];

  // 补充沿 X/Z 的网格搜索候选
  for (let r = 2; r <= 12; r += 2) {
    candidates.push(
      { x: roundM(cx - r), z: roundM(overallBox.min.z + 2) },
      { x: roundM(cx + r), z: roundM(overallBox.min.z + 2) },
      { x: roundM(cx - r), z: roundM(overallBox.min.z - 2.5) },
      { x: roundM(cx + r), z: roundM(overallBox.min.z - 2.5) },
    );
  }

  let chosen = { x: cx, z: roundM(overallBox.min.z - 3) };
  for (const pt of candidates) {
    if (!isPointCollidingWithObstacles(pt.x, pt.z, groundY, obstacles, 0.7)) {
      chosen = pt;
      break;
    }
  }

  const dx = cx - chosen.x;
  const dz = cz - chosen.z;
  const rotationY = roundM(Math.atan2(dx, dz));
  return {
    position: { x: roundM(chosen.x), y: roundM(groundY), z: roundM(chosen.z) },
    rotationY,
  };
}

/** L0：盘点当前场景工段包围盒、区域视角、自动巡检路线与人物漫游出生点碰撞/悬空状态。 */
export function inspectCinematicsAndRoamState(options: {
  scene: SceneDocument;
  modelTelemetry?: ModelRuntimeTelemetrySnapshot | null;
}) {
  const { scene, modelTelemetry } = options;
  const { overallBox, groundY, zones, obstacleBoxes } = extractSceneZonesAndBounds(
    scene,
    modelTelemetry,
  );
  const existingRoam = findManualRoamSpawnEntity(scene);
  let roamStatus: 'missing' | 'floating' | 'colliding' | 'safe' = 'missing';
  if (existingRoam) {
    const pos = existingRoam.components.transform.position;
    if (Math.abs(pos.y - groundY) > 0.25) {
      roamStatus = 'floating';
    } else if (isPointCollidingWithObstacles(pos.x, pos.z, groundY, obstacleBoxes, 0.45)) {
      roamStatus = 'colliding';
    } else {
      roamStatus = 'safe';
    }
  }

  const patrolRoutes = Object.values(scene.entities).filter((e) =>
    Boolean(e.components.autoPatrol),
  );

  return {
    groundYMeters: groundY,
    overallBoundsMeters: overallBox,
    detectedZones: zones.map((z) => ({ id: z.id, name: z.name, center: z.center, size: z.size })),
    existingRegionViewsCount: scene.sceneSettings?.regionViews?.length ?? 0,
    existingPatrolRouteCount: patrolRoutes.length,
    roamSpawn: {
      exists: Boolean(existingRoam),
      entityId: existingRoam?.id ?? null,
      status: roamStatus,
    },
    entranceAnimationEnabled: Boolean(scene.sceneSettings?.modelEntrance?.enabled),
    openingAnimationEnabled: Boolean(scene.sceneSettings?.openingAnimation?.enabled),
  };
}

/** L1：生成黄金无遮挡区域视角、平滑自动巡检航线、分层入场动画与安全漫游出生点方案。 */
export function previewCinematicsAndPatrolPlan(
  options: CinematicsPatrolPlanOptions,
): {
  card: CinematicsPatrolPreviewCardPayload;
  frozenPlan: FrozenCinematicsPatrolPlan | null;
} {
  const { scene, modelTelemetry } = options;
  const hint = (options.promptHint ?? '').toLowerCase();
  const previewId = `cine_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const { overallBox, groundY, zones, obstacleBoxes } = extractSceneZonesAndBounds(
    scene,
    modelTelemetry,
  );
  const warnings: string[] = [];

  // 1. 生成黄金无遮挡 regionViews（全场全景 + 各工段视角）
  const wantRegionViews = options.generateRegionViews !== false;
  let nextRegionViews: SceneRegionView[] | null = null;
  if (wantRegionViews) {
    const rawViews: SceneRegionView[] = [
      {
        id: 'rv_agent_panorama',
        name: '全场全景总览',
        camera: {
          savedPose: computeGoldenOverviewPose(overallBox.center, overallBox.size, 0),
          savedOrientation: 'orbit',
          savedProjection: 'perspective',
        },
      },
    ];
    zones.slice(0, 10).forEach((zone, idx) => {
      rawViews.push({
        id: `rv_agent_zone_${idx + 1}`,
        name: zone.name.slice(0, 72),
        camera: {
          savedPose: computeGoldenOverviewPose(
            zone.center,
            zone.size,
            ((idx % 3) - 1) * 0.28,
          ),
          savedOrientation: 'orbit',
          savedProjection: 'perspective',
        },
      });
    });
    const normalized = normalizeSceneRegionViews(rawViews);
    nextRegionViews = normalized.views;
    if (normalized.issues.length > 0) {
      warnings.push(...normalized.issues);
    }
  }

  // 2. 生成平滑 Catmull-Rom 自动巡检航线实体 (AutoPatrolComponent)
  const wantPatrol = options.generateAutoPatrol !== false;
  let patrolEntityToUpsert: Entity | null = null;
  const waypointsPreview: CinematicsPatrolPreviewCardPayload['waypointsPreview'] = [];
  let estimatedPatrolDurationSec = 0;

  if (wantPatrol) {
    const speed = Math.min(5, Math.max(0.4, options.patrolSpeedMetersPerSecond ?? 1.5));
    const dwell = Math.min(30, Math.max(1, options.dwellSecondsPerStop ?? 3));
    const routeTransform: TransformComponent = {
      position: vector3(0, 0, 0),
      rotation: vector3(0, 0, 0),
      scale: vector3(1, 1, 1),
    };

    const existingPatrol = Object.values(scene.entities).find((e) =>
      Boolean(e.components.autoPatrol),
    );
    const routeId = existingPatrol?.id ?? createId('entity_patrol');

    const orderedStops: Array<{ label: string; pose: SceneCameraPose }> = [
      {
        label: '全景入场起点',
        pose: computeGoldenOverviewPose(overallBox.center, overallBox.size, -0.35),
      },
      ...zones.slice(0, 8).map((z, idx) => ({
        label: z.name,
        pose: computeGoldenOverviewPose(z.center, z.size, idx * 0.32),
      })),
    ];

    // 确保至少 2 个航点且相邻航点相机空间距离 >= 0.8m（满足 AUTO_PATROL_MIN_WAYPOINT_DISTANCE_METERS = 0.5m）
    if (orderedStops.length < 2) {
      orderedStops.push({
        label: '全景巡航终点',
        pose: computeGoldenOverviewPose(
          {
            x: roundM(overallBox.center.x + Math.max(4, overallBox.size.x * 0.25)),
            y: overallBox.center.y,
            z: overallBox.center.z,
          },
          overallBox.size,
          0.45,
        ),
      });
    }

    const waypoints: AutoPatrolWaypoint[] = [];
    for (const [idx, stop] of orderedStops.entries()) {
      const wpId = `wp_agent_${idx + 1}`;
      let stopPose = stop.pose;
      let baseWp = createAutoPatrolWaypointFromWorldPose(stopPose, routeTransform, wpId);
      if (waypoints.length > 0) {
        const pairIssues = validateAutoPatrolRoute(
          { waypoints: [waypoints[waypoints.length - 1], baseWp] },
          routeTransform,
          { minimumWaypointDistanceMeters: AUTO_PATROL_MIN_WAYPOINT_DISTANCE_METERS },
        );
        if (pairIssues.length > 0) {
          stopPose = {
            ...stopPose,
            alpha: roundM(stopPose.alpha + 0.45),
            radius: roundM(stopPose.radius + Math.max(1.5, AUTO_PATROL_MIN_WAYPOINT_DISTANCE_METERS * 2)),
          };
          baseWp = createAutoPatrolWaypointFromWorldPose(stopPose, routeTransform, wpId);
        }
      }
      const travelSec = idx === 0 ? 3 : 5;
      waypoints.push({
        ...baseWp,
        travelDurationSeconds: travelSec,
        dwellSeconds: dwell,
        arrivalActions: [],
      });
      estimatedPatrolDurationSec += travelSec + dwell;
      waypointsPreview.push({
        index: idx + 1,
        label: stop.label,
        targetText: `(${stopPose.target.x.toFixed(1)}, ${stopPose.target.y.toFixed(1)}, ${stopPose.target.z.toFixed(1)}) m`,
        dwellSeconds: dwell,
      });
    }

    const patrolComp = createDefaultAutoPatrolComponent();
    patrolComp.enabled = true;
    patrolComp.isDefault = true;
    patrolComp.pathType = 'smooth';
    patrolComp.playbackMode = 'loop';
    patrolComp.useRouteSpeed = true;
    patrolComp.speedMetersPerSecond = speed;
    patrolComp.waypoints = waypoints;
    const routeValidationIssues = validateAutoPatrolRoute(patrolComp, routeTransform);
    for (const issue of routeValidationIssues) {
      warnings.push(`自动巡检航线提示：${issue.message}`);
    }
    const firstEvent = createDefaultAutoPatrolEvent(patrolComp, 'evt_agent_arrival_1');
    firstEvent.name = `${orderedStops[0].label}看板播报`;
    patrolComp.events = [firstEvent];

    patrolEntityToUpsert = {
      id: routeId,
      name: existingPatrol?.name || '智能体自动巡检主航线',
      isFolder: false,
      visible: true,
      locked: false,
      parentId: existingPatrol?.parentId ?? null,
      childrenIds: [],
      components: {
        transform: routeTransform,
        autoPatrol: patrolComp,
      },
    };
  }

  // 3. 手动漫游安全出生点检测与自动布设/脱困
  const wantRoam = options.ensureSafeRoamSpawn !== false;
  const existingRoam = findManualRoamSpawnEntity(scene);
  let roamSpawnAction: FrozenCinematicsPatrolPlan['roamSpawnAction'] = { kind: 'none' };
  let roamSpawnStatus: CinematicsPatrolPreviewCardPayload['metrics']['roamSpawnStatus'] =
    'unchanged';

  if (wantRoam) {
    const safePose = findSafeRoamSpawnPose(overallBox, groundY, obstacleBoxes);
    if (!existingRoam) {
      roamSpawnStatus = 'created';
      roamSpawnAction = {
        kind: 'create',
        entity: {
          id: createId('entity_roam_spawn'),
          name: '手动漫游安全出生点',
          isFolder: false,
          visible: true,
          locked: false,
          parentId: null,
          childrenIds: [],
          components: {
            transform: {
              position: safePose.position,
              rotation: vector3(0, safePose.rotationY, 0),
              scale: vector3(1, 1, 1),
            },
            manualRoamSpawn: {},
          },
        },
      };
    } else {
      const curPos = existingRoam.components.transform.position;
      const isFloating = Math.abs(curPos.y - groundY) > 0.25;
      const isColliding = isPointCollidingWithObstacles(
        curPos.x,
        curPos.z,
        groundY,
        obstacleBoxes,
        0.45,
      );
      if (isFloating || isColliding) {
        roamSpawnStatus = 'relocated';
        roamSpawnAction = {
          kind: 'relocate',
          entityId: existingRoam.id,
          position: safePose.position,
          rotationY: safePose.rotationY,
        };
        warnings.push(
          `检测到现有手动漫游出生点「${existingRoam.name}」${isFloating ? '悬空于地面' : '位于墙/货架障碍物碰撞包络内'}，将自动移至主入口安全开阔位 (${safePose.position.x.toFixed(1)}, ${safePose.position.y.toFixed(1)}, ${safePose.position.z.toFixed(1)}) m。`,
        );
      } else {
        roamSpawnStatus = 'safe';
      }
    }
  }

  // 4. 可选模型分层扫描入场动画与地理俯冲开场动画
  const wantEntrance =
    options.enableEntranceAnimation ?? /(入场动画|扫描入场|entrance)/.test(hint);
  const nextModelEntrance: SceneModelEntranceSettings | null = wantEntrance
    ? normalizeSceneModelEntranceSettings({
        ...(scene.sceneSettings?.modelEntrance ?? {}),
        enabled: true,
        effect: options.entranceEffect ?? 'scan',
        durationSeconds: 2.5,
        color: '#00ccff',
      })
    : null;

  const wantOpening =
    options.enableOpeningAnimation ??
    /(开场动画|地理俯冲|地理飞行|地球飞入|下钻开场|地球开场|gis-fly-in|opening)/i.test(hint);
  const existingOpening = scene.sceneSettings?.openingAnimation;
  const hasValidOpeningPackage =
    existingOpening?.template === 'package' && !getOpeningPackageProblem(existingOpening.package);
  const preferGisFlyInOpening =
    !hasValidOpeningPackage ||
    scene.sceneSettings?.gis?.enabled === true ||
    /(地理飞行|地球飞入|地理俯冲|下钻|gis-fly-in|gis)/i.test(hint);

  let nextOpeningAnimation: SceneOpeningAnimationSettings | null = null;
  if (wantOpening) {
    if (preferGisFlyInOpening) {
      const defaultFlyIn = createDefaultSceneOpeningGisFlyIn(scene.sceneSettings?.gis?.anchor);
      const effectiveTitle = scene.name ? scene.name.slice(0, 60) : defaultFlyIn.title;
      nextOpeningAnimation = normalizeSceneOpeningAnimation({
        ...(existingOpening ?? {}),
        enabled: true,
        template: 'gis-fly-in',
        allowSkip: true,
        title: effectiveTitle,
        afterOpening: wantPatrol ? 'auto-patrol' : 'stay',
        gisFlyIn: {
          ...defaultFlyIn,
          ...(existingOpening?.gisFlyIn ?? {}),
          crs:
            scene.sceneSettings?.gis?.anchor.crs === 'GCJ02'
              ? 'GCJ02'
              : (existingOpening?.gisFlyIn?.crs ?? defaultFlyIn.crs),
          title: effectiveTitle,
        },
      });
    } else {
      nextOpeningAnimation = normalizeSceneOpeningAnimation({
        ...(existingOpening ?? {}),
        enabled: true,
        ...(scene.name ? { title: scene.name.slice(0, 60) } : {}),
        afterOpening: wantPatrol ? 'auto-patrol' : 'stay',
      });
    }
  }

  const frozenPlan: FrozenCinematicsPatrolPlan = {
    schema: 'zending.editor-agent.cinematics-patrol-plan',
    version: 1,
    previewId,
    nextRegionViews,
    patrolEntityToUpsert,
    roamSpawnAction,
    nextModelEntrance,
    ...(nextOpeningAnimation ? { nextOpeningAnimation } : {}),
  };

  const card: CinematicsPatrolPreviewCardPayload = {
    cardType: 'cinematics_patrol_preview',
    previewId,
    title: '镜头导演、自动巡检航线与漫游出生点方案',
    summary: `已规划 ${nextRegionViews?.length ?? 0} 个工段黄金区域视角、${waypointsPreview.length} 个平滑自动巡检航点（预计单圈 ${estimatedPatrolDurationSec}s）${nextOpeningAnimation ? '、已启用地理俯冲开场动画' : ''}${nextModelEntrance ? '、已启用扫描入场动画' : ''}，漫游出生点状态：${
      roamSpawnStatus === 'created'
        ? '自动新建安全出生点'
        : roamSpawnStatus === 'relocated'
          ? '碰撞脱困移至安全位'
          : roamSpawnStatus === 'safe'
            ? '已在安全开阔位'
            : '保持不变'
    }。`,
    valid: true,
    routeEntityId: patrolEntityToUpsert?.id ?? null,
    metrics: {
      regionViewsCount: nextRegionViews?.length ?? 0,
      patrolWaypointsCount: waypointsPreview.length,
      estimatedPatrolDurationSec,
      roamSpawnStatus,
      entranceAnimationEnabled: Boolean(
        nextModelEntrance?.enabled ?? scene.sceneSettings?.modelEntrance?.enabled,
      ),
    },
    waypointsPreview,
    warnings,
    frozenPlan: frozenPlan as unknown as Record<string, unknown>,
  };

  return { card, frozenPlan };
}

/** L2：单步可撤销写入区域视角、自动巡检路线、分层入场动画与安全漫游出生点。 */
export function applyCinematicsAndPatrolPlan(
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
  const plan = candidate as Partial<FrozenCinematicsPatrolPlan> | null;

  if (!plan || plan.schema !== 'zending.editor-agent.cinematics-patrol-plan') {
    return {
      scene,
      history,
      ok: false,
      title: '镜头与巡检方案无效',
      summary: '冻结的镜头导演与自动巡检载荷格式无效，请重新生成预览。',
      affectedEntityIds: [],
    };
  }

  const recorder = createSceneUndoRecorder();
  let lastAffected: string[] = [];

  const command: Command = {
    label: '智能体编排区域视角、自动巡检与漫游出生点',
    execute: (current: SceneDocument): SceneDocument => {
      const affected: string[] = [];
      const nextEntities: Record<string, Entity> = { ...current.entities };
      const nextEntityIds = [...current.entityIds];

      if (plan.patrolEntityToUpsert) {
        const patrol = structuredClone(plan.patrolEntityToUpsert);
        if (!nextEntities[patrol.id]) {
          nextEntityIds.push(patrol.id);
        }
        nextEntities[patrol.id] = patrol;
        affected.push(patrol.id);
      }

      if (plan.roamSpawnAction?.kind === 'create') {
        const roam = structuredClone(plan.roamSpawnAction.entity);
        if (!nextEntities[roam.id]) {
          nextEntityIds.push(roam.id);
        }
        nextEntities[roam.id] = roam;
        affected.push(roam.id);
      } else if (plan.roamSpawnAction?.kind === 'relocate') {
        const target = nextEntities[plan.roamSpawnAction.entityId];
        if (target) {
          nextEntities[target.id] = {
            ...target,
            components: {
              ...target.components,
              transform: {
                ...target.components.transform,
                position: { ...plan.roamSpawnAction.position },
                rotation: vector3(0, plan.roamSpawnAction.rotationY, 0),
              },
            },
          };
          affected.push(target.id);
        }
      }

      const nextSettings = {
        ...current.sceneSettings,
        ...(plan.nextRegionViews
          ? { regionViews: structuredClone(plan.nextRegionViews) }
          : {}),
        ...(plan.nextModelEntrance
          ? { modelEntrance: structuredClone(plan.nextModelEntrance) }
          : {}),
        ...(plan.nextOpeningAnimation
          ? { openingAnimation: structuredClone(plan.nextOpeningAnimation) }
          : {}),
      };

      lastAffected = [...new Set(affected)];
      const nextScene: SceneDocument = {
        ...current,
        entityIds: nextEntityIds,
        entities: nextEntities,
        sceneSettings: nextSettings,
        selectedEntityId: lastAffected[0] ?? current.selectedEntityId,
      };
      recorder.capture(current, nextScene);
      return nextScene;
    },
    undo: (current: SceneDocument): SceneDocument => recorder.undo(current),
  };

  const res = executeCommand(scene, history, command);
  return {
    ...res,
    ok: true,
    title: '已完成镜头视角、巡检航线与漫游出生点布设',
    summary: `已写入 ${plan.nextRegionViews?.length ?? 0} 个区域视角${plan.patrolEntityToUpsert ? `、巡检路线「${plan.patrolEntityToUpsert.name}」` : ''}${plan.nextOpeningAnimation ? '、地理俯冲开场动画' : ''}${plan.roamSpawnAction?.kind !== 'none' ? '及安全漫游出生点' : ''}（支持 Ctrl+Z 一步撤销）。`,
    affectedEntityIds: lastAffected,
  };
}

export const CINEMATICS_PATROL_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: CINEMATICS_PATROL_TOOL_NAMES.inspect,
    title: '盘点工段包围盒、区域视角、自动巡检与漫游出生点状态',
    description:
      '只读盘点场景工段/分区米制包围盒、顶栏 regionViews、自动巡检路线与手动漫游出生点（检测是否缺失、悬空或卡在障碍物碰撞体内）。',
    riskTier: 'L0',
    requiredFeatures: ['agent.cinematics.patrol'],
    executesIn: 'renderer',
    domain: 'cinematics',
    parametersSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: CINEMATICS_PATROL_TOOL_NAMES.preview,
    title: '生成黄金区域视角、自动巡检航线与安全漫游出生点预览方案',
    description:
      '按工段包围盒自动计算黄金俯视 regionViews、平滑 Catmull-Rom 自动巡检航线、可选分层扫描入场动画及主入口安全漫游出生点，输出 cinematics_patrol_preview 卡片。',
    riskTier: 'L1',
    requiredFeatures: ['agent.cinematics.patrol'],
    executesIn: 'renderer',
    domain: 'cinematics',
    parametersSchema: {
      type: 'object',
      properties: {
        generateRegionViews: { type: 'boolean', description: '是否生成顶栏区域切换视角（默认 true）' },
        generateAutoPatrol: { type: 'boolean', description: '是否生成自动巡检航线（默认 true）' },
        patrolSpeedMetersPerSecond: { type: 'number', description: '巡检移动速度（m/s，默认 1.5）' },
        dwellSecondsPerStop: { type: 'number', description: '每个工段停留时长（秒，默认 3）' },
        ensureSafeRoamSpawn: { type: 'boolean', description: '是否自动布设或修复安全漫游出生点（默认 true）' },
        enableEntranceAnimation: { type: 'boolean', description: '是否开启模型扫描入场动画' },
        entranceEffect: {
          type: 'string',
          enum: ['fade', 'scan', 'dissolve', 'hologram', 'particles', 'assembly', 'radial', 'stagger'],
        },
        enableOpeningAnimation: { type: 'boolean', description: '是否开启地理俯冲开场动画（可自动衔接巡检路线）' },
        promptHint: { type: 'string' },
      },
    },
  },
  {
    name: CINEMATICS_PATROL_TOOL_NAMES.apply,
    title: '写入区域视角、自动巡检航线与漫游出生点（需人工二次确认）',
    description: '核销 confirmToken 后经 CommandHistory 单步可撤销应用区域视角、巡检路线与安全漫游出生点。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.cinematics.patrol'],
    executesIn: 'renderer',
    domain: 'cinematics',
    parametersSchema: {
      type: 'object',
      properties: {
        frozenPlan: { type: 'object' },
      },
      required: ['frozenPlan'],
    },
  },
];
