import { normalizeEntityLightingSettings } from '../../../../electron/shared/sceneLightingBakeContract.ts';
import type {
  EditorAgentToolDefinition,
  TwinWiringPreviewCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import { createId } from '../../../shared/ids';
import type { AssetEntry } from '../../assets/AssetDatabase';
import type { DataPlatformChartAssetEntry } from '../../assets/dataPlatformChartLibrary';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import { createAlarmManagerEntity } from '../../model/alarmManager';
import {
  createClickEventBindingDeviceTypeFromAsset,
  createDefaultClickEventBindingComponent,
} from '../../model/clickEventBinding';
import type {
  ClickEventBindingComponent,
  ClickEventBindingDeviceSlot,
  ClickEventBindingEffect,
} from '../../model/components';
import { createDefaultConveyorSurfaceArrowsConfig } from '../../model/conveyorSurfaceArrows';
import { createDefaultDeviceFloatingBoard } from '../../model/deviceFloatingBoard';
import { reconcileCompositeDevices } from '../../model/devicePartBinding';
import { createDefaultDigitalTwinEffectConfig } from '../../model/digitalTwinEffect';
import type { Entity } from '../../model/Entity';
import { isEntityEffectivelyLocked } from '../../model/entityHierarchy';
import {
  cloneInspectionWithoutDevice,
  inspectionConfigurationMatches,
  type InspectionBinding,
} from '../../model/inspectionBinding';
import { vector3 } from '../../model/math';
import type { SceneDocument } from '../../model/SceneDocument';
import {
  createDefaultTelemetryBinding,
  isAgvTelemetryDeviceType,
  isGeoTelemetryCoordinateMode,
  isSpecializedTelemetryDeviceType,
  normalizeTelemetryDeviceType,
  normalizeTelemetryGeoFields,
  type TelemetryGeoFieldMapping,
} from '../../model/telemetryBinding';
import { resolveEntityWorldPosition } from '../diagnostics/spatialAnomalyAdvisor';

export const TWIN_WIRING_TOOL_NAMES = {
  audit: 'audit_twin_simulation_and_wiring',
  preview: 'preview_twin_wiring_plan',
  apply: 'apply_twin_wiring_plan',
} as const;

export interface TwinSimulationAuditReport {
  specializedDeviceCount: number;
  emptyAssetCodeEntityIds: string[];
  duplicateAssetCodes: Array<{ code: string; entityIds: string[] }>;
  missingCompositePartHostIds: string[];
  unpairedAisleDeviceIds: string[];
  unpairedLocatorIds: string[];
  danglingSpawnerIds: string[];
  missingTelemetryDeviceIds: string[];
  syncedScreensAvailable: Array<{
    id: string;
    projectId: string;
    screenId: string;
    name: string;
  }>;
  inspectionBoundEntityIds: string[];
  outdoorGpsEntityIds?: string[];
  geofenceAlarmEntityIds?: string[];
  candidateOutdoorVehicleIds?: string[];
  gisEnabled?: boolean;
  hasActiveGeofencePolygons?: boolean;
}

export interface TwinWiringPlanOptions {
  scene: SceneDocument;
  syncedCharts?: readonly DataPlatformChartAssetEntry[];
  libraryAssets?: readonly AssetEntry[];
  selectedEntityIds?: readonly string[];
  targetEntityIds?: readonly string[];
  targetScreenId?: string;
  enableConveyorArrows?: boolean;
  enableAlarmManager?: boolean;
  enableFloatingBoard?: boolean;
  enableBuildingScanEffect?: boolean;
  bindScreenClickEvents?: boolean;
  enableOutdoorGps?: boolean;
  gpsCoordinateMode?: 'geo-wgs84' | 'geo-gcj02';
  gpsFields?: TelemetryGeoFieldMapping;
  gpsModelForwardAxis?: 'x' | '-x' | 'z' | '-z';
  enableGpsTrack?: boolean;
  enableGeofenceAlarm?: boolean;
  promptHint?: string;
}

export interface FrozenTwinGpsAttachmentSpec {
  entityId: string;
  targetKind: 'model' | 'spawner';
  deviceType?: string;
  coordinateMode: 'geo-wgs84' | 'geo-gcj02';
  geoFields?: TelemetryGeoFieldMapping;
  modelForwardAxis?: 'x' | '-x' | 'z' | '-z';
  geoTrackEnabled: boolean;
  geoGeofenceAlarmEnabled: boolean;
  fixMobilityToDynamic?: boolean;
}

export interface FrozenTwinWiringPlan {
  schema: 'zending.editor-agent.twin-wiring-plan';
  version: 1;
  previewId: string;
  reconcileComposite: boolean;
  assetCodeFixes: Record<string, string>;
  aisleAssignments: Array<{
    entityId: string;
    aisleCode: string;
    kind: 'device' | 'locator';
  }>;
  telemetryToAttach: Array<{
    entityId: string;
    deviceType: string;
    aisleCode?: string;
    enableConveyorArrows?: boolean;
  }>;
  gpsTelemetryToAttach?: FrozenTwinGpsAttachmentSpec[];
  inspectionsToAttach?: Array<{
    entityId: string;
    inspection: InspectionBinding;
  }>;
  clickBindingEntityToCreate: Entity | null;
  alarmEntityToCreate: Entity | null;
  floatingBoardEntityToCreate: Entity | null;
  buildingScanEntityToCreate?: Entity | null;
}

const SNOWFLAKE_OR_SAFE_ID_REGEX = /^[A-Za-z0-9_:-]{1,64}$/;

function resolveEntityDevType(entity: Entity): string | undefined {
  const ma = entity.components.modelAsset;
  const raw =
    entity.components.telemetryBinding?.deviceType ||
    ma?.dataDrivenConfig?.device.devType ||
    ma?.deviceType;
  if (raw) {
    const norm = normalizeTelemetryDeviceType(raw);
    if (norm) return norm;
  }
  const nameLower = `${entity.name} ${ma?.sourcePath ?? ''}`.toLowerCase();
  if (/stacker|堆垛机|ddj/.test(nameLower)) return 'stacker';
  if (/shuttle|穿梭车|多穿/.test(nameLower)) return 'shuttle';
  if (/hclift|换层提升/.test(nameLower)) return 'hclift';
  if (/tztsj|涂装线提升/.test(nameLower)) return 'lift_tz';
  if (/lift|提升机|升降机/.test(nameLower)) return 'lift';
  if (/rgv/.test(nameLower)) return 'rgv';
  if (/agv/.test(nameLower)) return 'agv';
  if (/conveyor|输送|滚筒|链条/.test(nameLower)) return 'conveyor';
  if (/robot|机械臂|机器人/.test(nameLower)) return 'robot';
  return undefined;
}

/**
 * L0 产线仿真与数据链路全量体检：
 * 检查 11 类专用设备的 assetCode 唯一性、复合设备子部件、同巷道 aisleCode 配对、产生器模板与本地已同步大屏缓存。
 */
export function auditTwinSimulationAndWiring(options: {
  scene: SceneDocument;
  syncedCharts?: readonly DataPlatformChartAssetEntry[];
}): TwinSimulationAuditReport {
  const { scene, syncedCharts = [] } = options;
  const codeOwners = new Map<string, string[]>();
  const emptyAssetCodeEntityIds: string[] = [];
  const missingCompositePartHostIds: string[] = [];
  const unpairedAisleDeviceIds: string[] = [];
  const unpairedLocatorIds: string[] = [];
  const danglingSpawnerIds: string[] = [];
  const missingTelemetryDeviceIds: string[] = [];
  const inspectionBoundEntityIds: string[] = [];
  const outdoorGpsEntityIds: string[] = [];
  const geofenceAlarmEntityIds: string[] = [];
  const candidateOutdoorVehicleIds: string[] = [];
  let visibleFenceEntityCount = 0;
  let specializedDeviceCount = 0;

  const locatorAisles = new Set<string>();
  const deviceAisles = new Set<string>();

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;

    if (ent.components.locator) {
      const code = ent.components.locator.assetId.trim();
      if (!code) emptyAssetCodeEntityIds.push(id);
      else codeOwners.set(code, [...(codeOwners.get(code) ?? []), id]);
      const aisle = ent.components.locator.aisleCode.trim();
      if (aisle) locatorAisles.add(aisle);
      else unpairedLocatorIds.push(id);
    }

    if (ent.components.deviceSpawner) {
      const tplId = ent.components.deviceSpawner.templateEntityId;
      if (!tplId || !scene.entities[tplId]) {
        danglingSpawnerIds.push(id);
      }
      if (isGeoTelemetryCoordinateMode(ent.components.deviceSpawner.coordinateMode)) {
        outdoorGpsEntityIds.push(id);
        if (ent.components.deviceSpawner.geoGeofenceAlarmEnabled) {
          geofenceAlarmEntityIds.push(id);
        }
      } else {
        candidateOutdoorVehicleIds.push(id);
      }
    }

    if (
      ent.visible &&
      ent.components.poiEffect?.enabled !== false &&
      ent.components.poiEffect?.effectKind === 'light-wall-fence'
    ) {
      visibleFenceEntityCount += 1;
    }

    if (ent.components.modelAsset) {
      const tb = ent.components.telemetryBinding;
      if (tb?.enabled && isGeoTelemetryCoordinateMode(tb.coordinateMode)) {
        outdoorGpsEntityIds.push(id);
        if (tb.geoGeofenceAlarmEnabled) geofenceAlarmEntityIds.push(id);
      } else if (
        /卡车|货车|叉车|拖车|巡检车|无人机|车辆|工程车|船舶|外场|室外|truck|forklift|vehicle|van|drone|trailer|car|agv/i.test(
          `${ent.name} ${ent.components.modelAsset.deviceType ?? ''} ${ent.components.modelAsset.sourcePath}`,
        )
      ) {
        candidateOutdoorVehicleIds.push(id);
      }
      const code = ent.components.modelAsset.assetCode.trim();
      if (!code) emptyAssetCodeEntityIds.push(id);
      else codeOwners.set(code, [...(codeOwners.get(code) ?? []), id]);

      if (ent.components.modelAsset.inspection) {
        inspectionBoundEntityIds.push(id);
      }

      const subDevs = ent.components.modelAsset.dataDrivenConfig?.subDevices ?? [];
      if (subDevs.length > 0) {
        const boundCount = Object.values(scene.entities).filter(
          (child) => child.components.devicePartBinding?.hostEntityId === id,
        ).length;
        if (boundCount < subDevs.length) {
          missingCompositePartHostIds.push(id);
        }
      }

      const devType = resolveEntityDevType(ent);
      if (isSpecializedTelemetryDeviceType(devType)) {
        specializedDeviceCount += 1;
        if (!ent.components.telemetryBinding?.enabled) {
          missingTelemetryDeviceIds.push(id);
        }
        if (devType === 'stacker' || devType === 'shuttle' || devType === 'hclift') {
          const aisle = ent.components.telemetryBinding?.aisleCode?.trim() ?? '';
          if (aisle) deviceAisles.add(aisle);
          else unpairedAisleDeviceIds.push(id);
        }
      }
    }
  }

  // 检查配置了 aisleCode 但对侧完全不存在对应货格/设备的失配项
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;
    const devAisle = ent.components.telemetryBinding?.aisleCode?.trim();
    if (devAisle && !locatorAisles.has(devAisle) && !unpairedAisleDeviceIds.includes(id)) {
      unpairedAisleDeviceIds.push(id);
    }
    const locAisle = ent.components.locator?.aisleCode?.trim();
    if (
      locAisle &&
      deviceAisles.size > 0 &&
      !deviceAisles.has(locAisle) &&
      !unpairedLocatorIds.includes(id)
    ) {
      unpairedLocatorIds.push(id);
    }
  }

  const duplicateAssetCodes: Array<{ code: string; entityIds: string[] }> = [];
  for (const [code, owners] of codeOwners.entries()) {
    if (owners.length > 1) {
      duplicateAssetCodes.push({ code, entityIds: owners });
    }
  }

  // 严格保留数据中台雪花 Long ID 字符串，绝不转 number！
  const syncedScreensAvailable = syncedCharts
    .filter(
      (c) =>
        typeof c.projectId === 'string' &&
        typeof c.screenId === 'string' &&
        SNOWFLAKE_OR_SAFE_ID_REGEX.test(c.projectId.trim()) &&
        SNOWFLAKE_OR_SAFE_ID_REGEX.test(c.screenId.trim()),
    )
    .map((c) => ({
      id: String(c.id),
      projectId: String(c.projectId).trim(),
      screenId: String(c.screenId).trim(),
      name: c.name || c.screenName || '已同步中台大屏',
    }));

  const gisEnabled = scene.sceneSettings?.gis?.enabled === true;
  const visibleGisVectorCount = gisEnabled
    ? (scene.sceneSettings?.gis?.vectorLayers ?? []).filter((v) => v.visible).length
    : 0;
  const hasActiveGeofencePolygons = visibleFenceEntityCount > 0 || visibleGisVectorCount > 0;

  return {
    specializedDeviceCount,
    emptyAssetCodeEntityIds,
    duplicateAssetCodes,
    missingCompositePartHostIds,
    unpairedAisleDeviceIds,
    unpairedLocatorIds,
    danglingSpawnerIds,
    missingTelemetryDeviceIds,
    syncedScreensAvailable,
    inspectionBoundEntityIds,
    outdoorGpsEntityIds,
    geofenceAlarmEntityIds,
    candidateOutdoorVehicleIds,
    gisEnabled,
    hasActiveGeofencePolygons,
  };
}

/**
 * L1 一键智能生成产线遥测、巷道配对、本地已同步中台大屏点击交互及告警/看板/流向箭头装配预览方案。
 * 严格仅消费本地已同步的离线大屏与资产缓存，零 PAT/零在线中台耦合。
 */
export function previewTwinWiringPlan(options: TwinWiringPlanOptions): {
  card: TwinWiringPreviewCardPayload;
  frozenPlan: FrozenTwinWiringPlan | null;
} {
  const { scene, syncedCharts = [], libraryAssets = [] } = options;
  const hint = (options.promptHint ?? '').toLowerCase();
  const previewId = `wiring_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const audit = auditTwinSimulationAndWiring({ scene, syncedCharts });

  const warnings: string[] = [];
  const actionsSummary: TwinWiringPreviewCardPayload['actionsSummary'] = [];

  // 1. 修复空缺与冲突的 assetCode
  const occupiedCodes = new Set<string>();
  for (const ent of Object.values(scene.entities)) {
    const c =
      ent.components.modelAsset?.assetCode?.trim() ||
      ent.components.locator?.assetId?.trim();
    if (c) occupiedCodes.add(c);
  }
  const assetCodeFixes: Record<string, string> = {};
  const allocateUniqueCode = (prefix: string): string => {
    let idx = 1;
    while (occupiedCodes.has(`${prefix}-${String(idx).padStart(3, '0')}`)) {
      idx += 1;
    }
    const allocated = `${prefix}-${String(idx).padStart(3, '0')}`;
    occupiedCodes.add(allocated);
    return allocated;
  };

  for (const emptyId of audit.emptyAssetCodeEntityIds) {
    const ent = scene.entities[emptyId];
    if (!ent || isEntityEffectivelyLocked(scene.entities, ent)) continue;
    const dev = resolveEntityDevType(ent)?.toUpperCase() || (ent.components.locator ? 'LOC' : 'DEV');
    assetCodeFixes[emptyId] = allocateUniqueCode(dev);
  }
  for (const dup of audit.duplicateAssetCodes) {
    for (const dupEntityId of dup.entityIds.slice(1)) {
      const ent = scene.entities[dupEntityId];
      if (!ent || isEntityEffectivelyLocked(scene.entities, ent)) continue;
      assetCodeFixes[dupEntityId] = allocateUniqueCode(dup.code);
    }
  }
  if (Object.keys(assetCodeFixes).length > 0) {
    actionsSummary.push({
      category: '资产编码治理',
      targetLabel: `${Object.keys(assetCodeFixes).length} 个空缺/重复编码实体`,
      detail: `自动分配全场唯一资产编码（如 ${Object.values(assetCodeFixes).slice(0, 3).join('、')}）`,
      entityIds: Object.keys(assetCodeFixes),
    });
  }

  // 2. 复合设备子部件自动补齐 (reconcileCompositeDevices)
  const hasValidSubDeviceDecls = Object.values(scene.entities).some((e) =>
    (e.components.modelAsset?.dataDrivenConfig?.subDevices ?? []).some(
      (sd) => Boolean(sd && typeof sd === 'object' && 'device' in sd && sd.device),
    ),
  );
  const reconcilePreview = hasValidSubDeviceDecls
    ? reconcileCompositeDevices(scene)
    : { scene, createdCount: 0, warnings: [] };
  const reconcileComposite = reconcilePreview.createdCount > 0;
  if (reconcileComposite) {
    actionsSummary.push({
      category: '复合设备部件绑定',
      targetLabel: `${audit.missingCompositePartHostIds.length} 台复合宿主设备`,
      detail: `按模型 dataDriven.subDevices 声明自动补齐 ${reconcilePreview.createdCount} 个逻辑子设备节点与复合设备目录`,
      entityIds: audit.missingCompositePartHostIds,
    });
  }

  // 3. 按空间邻近关系自动配对同巷道堆垛机/穿梭车/换层提升机与两侧 Locator 货格的 aisleCode
  const aisleEntities: Entity[] = [];
  const locators: Entity[] = [];
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || isEntityEffectivelyLocked(scene.entities, ent)) continue;
    if (ent.components.locator) locators.push(ent);
    const devType = resolveEntityDevType(ent);
    if (devType === 'stacker' || devType === 'shuttle' || devType === 'hclift') {
      aisleEntities.push(ent);
    }
  }

  const aisleAssignments: FrozenTwinWiringPlan['aisleAssignments'] = [];
  const assignedAisleByDeviceId = new Map<string, string>();

  aisleEntities.forEach((dev, idx) => {
    const existingAisle = dev.components.telemetryBinding?.aisleCode?.trim();
    const targetAisle = existingAisle || `A${String(idx + 1).padStart(2, '0')}`;
    assignedAisleByDeviceId.set(dev.id, targetAisle);
    if (!existingAisle) {
      aisleAssignments.push({ entityId: dev.id, aisleCode: targetAisle, kind: 'device' });
    }

    const devPos = resolveEntityWorldPosition(scene, dev);
    const yaw = dev.components.transform.rotation.y || 0;
    // 设备巷道延伸方向单位向量（默认沿局部 X 轴）
    const dirX = Math.cos(yaw);
    const dirZ = -Math.sin(yaw);

    for (const loc of locators) {
      const locPos = resolveEntityWorldPosition(scene, loc);
      const dx = locPos.x - devPos.x;
      const dz = locPos.z - devPos.z;
      // 计算垂直于巷道中心线的横向距离
      const lateralDist = Math.abs(-dx * dirZ + dz * dirX);
      const longitudinalDist = Math.abs(dx * dirX + dz * dirZ);
      if (lateralDist <= 4.8 && longitudinalDist <= 80) {
        if (loc.components.locator!.aisleCode.trim() !== targetAisle) {
          aisleAssignments.push({
            entityId: loc.id,
            aisleCode: targetAisle,
            kind: 'locator',
          });
        }
      }
    }
  });

  if (aisleAssignments.length > 0) {
    actionsSummary.push({
      category: '巷道号空间自动配对',
      targetLabel: `${aisleAssignments.length} 个运载设备/库位货格`,
      detail: '按横向 <=4.8m 空间邻近关系自动统一同巷道堆垛机与两侧 Locator 的 aisleCode',
      entityIds: aisleAssignments.map((a) => a.entityId),
    });
  }

  // 4. 专用设备 TelemetryBinding 补齐与输送线表面流向箭头启用
  const wantConveyorArrows =
    options.enableConveyorArrows ??
    (/(箭头|流向|conveyor|输送)/.test(hint) || options.enableConveyorArrows !== false);
  const telemetryToAttach: FrozenTwinWiringPlan['telemetryToAttach'] = [];

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || !ent.components.modelAsset) continue;
    if (isEntityEffectivelyLocked(scene.entities, ent)) continue;
    const devType = resolveEntityDevType(ent);
    if (!isSpecializedTelemetryDeviceType(devType) || !devType) continue;

    const currentTb = ent.components.telemetryBinding;
    const pairedAisle = assignedAisleByDeviceId.get(id);
    const needNewTb = !currentTb || !currentTb.enabled;
    const needArrows =
      wantConveyorArrows && devType === 'conveyor' && !currentTb?.surfaceArrows?.enabled;

    if (needNewTb || needArrows || (pairedAisle && currentTb?.aisleCode !== pairedAisle)) {
      telemetryToAttach.push({
        entityId: id,
        deviceType: devType,
        ...(pairedAisle ? { aisleCode: pairedAisle } : {}),
        ...(devType === 'conveyor' && wantConveyorArrows
          ? { enableConveyorArrows: true }
          : {}),
      });
    }
  }

  if (telemetryToAttach.length > 0) {
    actionsSummary.push({
      category: 'MQTT 遥测驱动与流向箭头',
      targetLabel: `${telemetryToAttach.length} 台专用产线设备`,
      detail: '自动启用 TelemetryBinding 实时遥测映射，并为输送线开启表面动态流向箭头（surfaceArrows）',
      entityIds: telemetryToAttach.map((t) => t.entityId),
    });
  }

  // 4.2 室外 GPS / 北斗定位遥测与电子围栏批量装配（支持普通非专用模型与 DeviceSpawner 产生器）
  const wantOutdoorGps =
    options.enableOutdoorGps === true ||
    Boolean(options.gpsCoordinateMode) ||
    Boolean(options.gpsFields) ||
    options.enableGeofenceAlarm === true ||
    /(gps|北斗|wgs-?84|gcj-?02|火星坐标|经纬度遥测|室外遥测|室外定位|室外车辆|电子围栏|geofence|轨迹尾迹)/i.test(
      hint,
    );

  const gpsTelemetryToAttach: FrozenTwinGpsAttachmentSpec[] = [];
  if (wantOutdoorGps) {
    const resolvedCoordMode: 'geo-wgs84' | 'geo-gcj02' =
      options.gpsCoordinateMode ??
      (/gcj-?02|火星坐标|高德/i.test(hint)
        ? 'geo-gcj02'
        : scene.sceneSettings?.gis?.anchor.crs === 'GCJ02'
          ? 'geo-gcj02'
          : 'geo-wgs84');
    const normalizedGeoFields = normalizeTelemetryGeoFields(options.gpsFields);
    const trackEnabled =
      options.enableGpsTrack ?? !/(关闭轨迹|不要轨迹|无轨迹)/.test(hint);
    const geofenceEnabled =
      options.enableGeofenceAlarm ??
      (/(围栏|越界|geofence)/i.test(hint) || Boolean(audit.hasActiveGeofencePolygons));

    const parsePromptAxis = (): 'x' | '-x' | 'z' | '-z' | undefined => {
      if (options.gpsModelForwardAxis) return options.gpsModelForwardAxis;
      if (/朝向\s*-x|forward\s*-x/i.test(hint)) return '-x';
      if (/朝向\s*\+?x|forward\s*\+?x/i.test(hint)) return 'x';
      if (/朝向\s*-z|forward\s*-z/i.test(hint)) return '-z';
      if (/朝向\s*\+?z|forward\s*\+?z/i.test(hint)) return 'z';
      return undefined;
    };
    const explicitForwardAxis = parsePromptAxis();

    const candidateSet = new Set<string>();
    const addIfEligible = (id: string) => {
      const ent = scene.entities[id];
      if (!ent || ent.isFolder || isEntityEffectivelyLocked(scene.entities, ent)) return;
      if (ent.components.modelAsset || ent.components.deviceSpawner) {
        candidateSet.add(id);
      }
    };

    if (options.targetEntityIds && options.targetEntityIds.length > 0) {
      options.targetEntityIds.forEach(addIfEligible);
    } else if (options.selectedEntityIds && options.selectedEntityIds.length > 0) {
      options.selectedEntityIds.forEach(addIfEligible);
    }

    if (candidateSet.size === 0) {
      for (const id of audit.candidateOutdoorVehicleIds ?? []) {
        addIfEligible(id);
      }
    }
    if (candidateSet.size === 0) {
      for (const id of scene.entityIds) {
        const ent = scene.entities[id];
        if (!ent || ent.isFolder || isEntityEffectivelyLocked(scene.entities, ent)) continue;
        if (ent.components.deviceSpawner) {
          candidateSet.add(id);
        } else if (ent.components.modelAsset) {
          const dev = resolveEntityDevType(ent);
          // 排除明显固定机架（货架/输送线/提升机/堆垛机），将普通模型纳入室外载具装配候选
          if (!dev || dev === 'agv') {
            candidateSet.add(id);
          }
        }
      }
    }

    for (const id of candidateSet) {
      const ent = scene.entities[id];
      if (!ent) continue;
      if (ent.components.deviceSpawner) {
        gpsTelemetryToAttach.push({
          entityId: id,
          targetKind: 'spawner',
          coordinateMode: resolvedCoordMode,
          ...(normalizedGeoFields ? { geoFields: normalizedGeoFields } : {}),
          geoTrackEnabled: trackEnabled,
          geoGeofenceAlarmEnabled: geofenceEnabled,
        });
      } else if (ent.components.modelAsset) {
        const devType =
          resolveEntityDevType(ent) ||
          normalizeTelemetryDeviceType(ent.components.modelAsset.deviceType) ||
          'vehicle';
        const forwardAxis: 'x' | '-x' | 'z' | '-z' =
          explicitForwardAxis ??
          ent.components.telemetryBinding?.modelForwardAxis ??
          (isAgvTelemetryDeviceType(devType) ? 'x' : 'z');
        gpsTelemetryToAttach.push({
          entityId: id,
          targetKind: 'model',
          deviceType: devType,
          coordinateMode: resolvedCoordMode,
          ...(normalizedGeoFields ? { geoFields: normalizedGeoFields } : {}),
          modelForwardAxis: forwardAxis,
          geoTrackEnabled: trackEnabled,
          geoGeofenceAlarmEnabled: geofenceEnabled,
          ...(ent.components.lighting?.mobility === 'static'
            ? { fixMobilityToDynamic: true }
            : {}),
        });
      }
    }

    if (gpsTelemetryToAttach.length > 0) {
      actionsSummary.push({
        category: '室外 GPS / 北斗定位与电子围栏',
        targetLabel: `${gpsTelemetryToAttach.length} 个室外载具/设备产生器`,
        detail: `配置 ${resolvedCoordMode.toUpperCase()} 经纬度实时投影${
          trackEnabled ? ' + 动态轨迹尾迹' : ''
        }${geofenceEnabled ? ' + 电子围栏越界告警' : ''}（自动校准车头朝向轴与动态光照防烘焙黑影）`,
        entityIds: gpsTelemetryToAttach.map((g) => g.entityId),
      });
      warnings.push(
        '室外 GPS 装配提示：确认执行后无需搭建外部 MQTT Broker，可直接点击顶部「运行预览」，在「场景设置 → 地理与 GIS」中启动内置零 Broker「GPS 轨迹一键试跑器」验证平滑航向、轨迹尾迹与电子围栏越界告警。',
      );
      if (!audit.gisEnabled) {
        warnings.push(
          '当前场景尚未启用 GIS 地理锚点（sceneSettings.gis.enabled=false），建议配合「🌍 GIS 实景配准」一键开启地理锚点与底图。',
        );
      }
    }
  }

  // 4.5 离线同源设备爆炸图（InspectionBinding）批量克隆扩散与实例 device 映射补齐（严格守护雪花 Long ID 字符串）
  const inspectionTemplatesBySourceUrl = new Map<string, InspectionBinding>();
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const ma = ent?.components.modelAsset;
    if (!ent || ent.isFolder || !ma?.inspection) continue;
    const key = ma.sourceUrl.trim();
    if (key && !inspectionTemplatesBySourceUrl.has(key)) {
      inspectionTemplatesBySourceUrl.set(key, ma.inspection);
    }
  }

  const inspectionsToAttach: NonNullable<FrozenTwinWiringPlan['inspectionsToAttach']> = [];
  if (inspectionTemplatesBySourceUrl.size > 0) {
    for (const id of scene.entityIds) {
      const ent = scene.entities[id];
      const ma = ent?.components.modelAsset;
      if (!ent || ent.isFolder || !ma || isEntityEffectivelyLocked(scene.entities, ent)) continue;
      const effectiveCode = (assetCodeFixes[id] ?? ma.assetCode ?? '').trim();
      const devType = resolveEntityDevType(ent) || ma.deviceType?.trim() || 'equipment';

      if (ma.inspection) {
        if (!ma.inspection.device && effectiveCode) {
          const cloned = cloneInspectionWithoutDevice(ma.inspection);
          cloned.device = {
            namespace: 'default',
            deviceType: devType,
            deviceNo: effectiveCode,
          };
          inspectionsToAttach.push({ entityId: id, inspection: cloned });
        }
        continue;
      }

      const templateBinding = inspectionTemplatesBySourceUrl.get(ma.sourceUrl.trim());
      if (!templateBinding) continue;
      if (!inspectionConfigurationMatches(templateBinding, ma.parameterValues)) continue;

      const cloned = cloneInspectionWithoutDevice(templateBinding);
      if (effectiveCode) {
        cloned.device = {
          namespace: 'default',
          deviceType: devType,
          deviceNo: effectiveCode,
        };
      }
      inspectionsToAttach.push({ entityId: id, inspection: cloned });
    }
  }

  if (inspectionsToAttach.length > 0) {
    actionsSummary.push({
      category: '离线设备爆炸图批量装配',
      targetLabel: `${inspectionsToAttach.length} 台同源参数化/标准设备`,
      detail: '从本地已绑定爆炸图模板无损扩散 InspectionBinding 并补齐实例 deviceNo（保留 versionId/resourceId 雪花字符串）',
      entityIds: inspectionsToAttach.map((i) => i.entityId),
    });
  }

  // 5. 本地已同步中台大屏点击交互 & 设备爆炸图联动 (ClickEventBinding)
  let clickBindingEntityToCreate: Entity | null = null;
  const existingClickBindings = Object.values(scene.entities).filter((e) =>
    Boolean(e.components.clickEventBinding),
  );
  const wantScreenClick = options.bindScreenClickEvents !== false;
  const matchedChart =
    (options.targetScreenId
      ? syncedCharts.find((c) => String(c.screenId) === String(options.targetScreenId))
      : undefined) ?? syncedCharts[0];

  if (wantScreenClick && existingClickBindings.length === 0) {
    const slots: ClickEventBindingDeviceSlot[] = [];
    const seenSourceUrls = new Set<string>();

    for (const asset of libraryAssets) {
      const dt = createClickEventBindingDeviceTypeFromAsset(asset);
      if (dt && !seenSourceUrls.has(dt.sourceUrl) && slots.length < 16) {
        seenSourceUrls.add(dt.sourceUrl);
        slots.push({ id: createId('click_slot'), deviceType: dt });
      }
    }
    if (slots.length === 0) {
      for (const ent of Object.values(scene.entities)) {
        const ma = ent.components.modelAsset;
        if (!ma || !ma.sourceUrl.startsWith('editor-asset://local/')) continue;
        if (seenSourceUrls.has(ma.sourceUrl) || slots.length >= 16) continue;
        seenSourceUrls.add(ma.sourceUrl);
        slots.push({
          id: createId('click_slot'),
          deviceType: {
            id: createId('click_dev'),
            assetId: ent.id,
            displayName: ent.name,
            sourcePath: ma.sourcePath,
            sourceUrl: ma.sourceUrl,
            ...(ma.assetRevision ? { assetRevision: ma.assetRevision } : {}),
            ...(ma.dataPlatformModel ? { dataPlatformModel: ma.dataPlatformModel } : {}),
          },
        });
      }
    }

    if (
      slots.length > 0 ||
      matchedChart ||
      audit.inspectionBoundEntityIds.length > 0 ||
      inspectionsToAttach.length > 0
    ) {
      const effects: ClickEventBindingEffect[] = ['highlight', 'focus'];
      if (matchedChart) effects.push('show-chart');
      if (audit.inspectionBoundEntityIds.length > 0 || inspectionsToAttach.length > 0) {
        effects.push('open-inspection-detail');
      }

      const clickComp: ClickEventBindingComponent = {
        ...createDefaultClickEventBindingComponent(),
        deviceSlots: slots,
        events: [
          {
            id: createId('click_evt'),
            eventType: 'click',
            effects,
            ...(matchedChart
              ? {
                  chart: {
                    id: String(matchedChart.id),
                    projectId: String(matchedChart.projectId),
                    screenId: String(matchedChart.screenId),
                    name: matchedChart.name || matchedChart.screenName,
                    ...(matchedChart.thumbnailUrl
                      ? { thumbnailUrl: matchedChart.thumbnailUrl }
                      : {}),
                  },
                }
              : {}),
            highlight: { excludeFixedTrack: true },
          },
        ],
      };

      clickBindingEntityToCreate = {
        id: createId('entity_click_bind'),
        name: matchedChart
          ? `设备点击交互_${matchedChart.name || '中台大屏联动'}`
          : '设备点击高亮与爆炸图交互',
        isFolder: false,
        visible: true,
        locked: false,
        parentId: null,
        childrenIds: [],
        components: {
          transform: {
            position: vector3(0, 0, 0),
            rotation: vector3(0, 0, 0),
            scale: vector3(1, 1, 1),
          },
          clickEventBinding: clickComp,
        },
      };

      actionsSummary.push({
        category: '中台大屏与爆炸图点击交互',
        targetLabel: matchedChart
          ? `绑定大屏「${matchedChart.name}」(ID: ${String(matchedChart.screenId)})`
          : '绑定设备点击高亮聚焦与爆炸图详情',
        detail: `关联 ${slots.length} 类设备模型槽位（严格保留雪花 Long ID 字符串精度）`,
      });
    }
  } else if (wantScreenClick && syncedCharts.length === 0) {
    warnings.push(
      '本地离线缓存中暂未同步数据中台大屏，已配置基础高亮/爆炸图交互；在下方项目库同步中台大屏后可一键挂载 show-chart。',
    );
  }

  // 6. 告警视觉管理器 (AlarmManager) 与设备跟随数据牌 (DeviceFloatingBoard)
  const hasAlarmEntity = Object.values(scene.entities).some((e) =>
    Boolean(e.components.alarmManager),
  );
  const wantAlarm =
    options.enableAlarmManager ??
    (!hasAlarmEntity && (/(告警|报警|闪烁|alarm)/.test(hint) || audit.specializedDeviceCount > 0));
  let alarmEntityToCreate: Entity | null = null;

  if (wantAlarm && !hasAlarmEntity) {
    const targetDevIds = Object.values(scene.entities)
      .filter((e) => !e.isFolder && Boolean(e.components.modelAsset))
      .slice(0, 24)
      .map((e) => e.id);
    if (targetDevIds.length > 0) {
      const alarmEnt = createAlarmManagerEntity({ x: 0, y: 2.5, z: 0 });
      alarmEnt.name = '产线设备全局告警闪烁管理器';
      alarmEnt.components.alarmManager!.runningState = 'alarm';
      alarmEnt.components.alarmManager!.targets = targetDevIds.map((entityId) => ({
        id: createId('alarm_target'),
        model: null,
        entityId,
      }));
      alarmEntityToCreate = alarmEnt;
      actionsSummary.push({
        category: '告警闪烁视觉编排',
        targetLabel: alarmEnt.name,
        detail: `监听 ${targetDevIds.length} 台设备运行异常态，触发红色高亮闪烁与镜头聚焦`,
        entityIds: targetDevIds.slice(0, 8),
      });
    }
  }

  const hasFloatingBoard = Object.values(scene.entities).some((e) =>
    Boolean(e.components.deviceFloatingBoard),
  );
  const wantBoard =
    options.enableFloatingBoard ??
    (!hasFloatingBoard && /(看板|跟随|数据牌|立标|floating)/.test(hint));
  let floatingBoardEntityToCreate: Entity | null = null;

  if (wantBoard && !hasFloatingBoard) {
    const boardComp = createDefaultDeviceFloatingBoard();
    boardComp.displayMode = 'card';
    boardComp.deviceType = aisleEntities.length > 0 ? 'stacker' : 'agv';
    floatingBoardEntityToCreate = {
      id: createId('entity_float_board'),
      name: `移动设备跟随实时指标牌_${boardComp.deviceType.toUpperCase()}`,
      isFolder: false,
      visible: true,
      locked: false,
      parentId: null,
      childrenIds: [],
      components: {
        transform: {
          position: vector3(0, 1.5, 0),
          rotation: vector3(0, 0, 0),
          scale: vector3(1, 1, 1),
        },
        deviceFloatingBoard: boardComp,
      },
    };
    actionsSummary.push({
      category: '设备跟随悬浮看板',
      targetLabel: floatingBoardEntityToCreate.name,
      detail: `按 LOD 12~45m 自动在 ${boardComp.deviceType} 设备上方挂载轻量实时状态/任务指标卡`,
    });
  }

  // 7. 外围建筑/环境模型半透明扫光特效 v2（PoiEffect model-scan）
  const hasBuildingScan = Object.values(scene.entities).some(
    (e) => e.components.poiEffect?.effectKind === 'model-scan',
  );
  const wantBuildingScan =
    options.enableBuildingScanEffect ??
    (!hasBuildingScan && /(扫光|半透明|建筑特效|外框|model-scan)/.test(hint));
  let buildingScanEntityToCreate: Entity | null = null;

  if (wantBuildingScan && !hasBuildingScan) {
    const buildingTarget =
      Object.values(scene.entities).find(
        (e) =>
          !e.isFolder &&
          Boolean(e.components.modelAsset) &&
          /(建筑|厂房|外框|外壳|园区|building|shell|hall|workshop)/i.test(
            `${e.name} ${e.components.modelAsset?.sourcePath ?? ''}`,
          ),
      ) ??
      Object.values(scene.entities).find((e) => !e.isFolder && Boolean(e.components.modelAsset));

    if (buildingTarget) {
      const scanVisual = createDefaultDigitalTwinEffectConfig('model-scan');
      scanVisual.targetEntityId = buildingTarget.id;
      scanVisual.axis = 'y';
      scanVisual.duration = 4.5;
      buildingScanEntityToCreate = {
        id: createId('entity_building_scan'),
        name: `外围建筑流光扫描_${buildingTarget.name}`,
        isFolder: false,
        visible: true,
        locked: false,
        parentId: null,
        childrenIds: [],
        components: {
          transform: {
            position: vector3(0, 0, 0),
            rotation: vector3(0, 0, 0),
            scale: vector3(1, 1, 1),
          },
          poiEffect: {
            effectKind: 'model-scan',
            visual: scanVisual,
            enabled: true,
            primaryColor: '#38bdf8',
            secondaryColor: '#0ea5e9',
            intensity: 1.15,
            speed: 1,
            density: 1,
          },
        },
      };
      actionsSummary.push({
        category: '建筑半透明扫光特效 v2',
        targetLabel: buildingScanEntityToCreate.name,
        detail: `为模型「${buildingTarget.name}」挂载沿 Y 轴平滑建筑流光扫描（PoiEffect model-scan）`,
        entityIds: [buildingTarget.id],
      });
    }
  }

  const totalTelemetryBindingsAdded =
    telemetryToAttach.length + gpsTelemetryToAttach.length;

  const totalOperations =
    Object.keys(assetCodeFixes).length +
    (reconcileComposite ? reconcilePreview.createdCount : 0) +
    aisleAssignments.length +
    totalTelemetryBindingsAdded +
    inspectionsToAttach.length +
    (clickBindingEntityToCreate ? 1 : 0) +
    (alarmEntityToCreate ? 1 : 0) +
    (floatingBoardEntityToCreate ? 1 : 0) +
    (buildingScanEntityToCreate ? 1 : 0);

  const valid = totalOperations > 0;
  const frozenPlan: FrozenTwinWiringPlan | null = valid
    ? {
        schema: 'zending.editor-agent.twin-wiring-plan',
        version: 1,
        previewId,
        reconcileComposite,
        assetCodeFixes,
        aisleAssignments,
        telemetryToAttach,
        ...(gpsTelemetryToAttach.length > 0 ? { gpsTelemetryToAttach } : {}),
        ...(inspectionsToAttach.length > 0 ? { inspectionsToAttach } : {}),
        clickBindingEntityToCreate,
        alarmEntityToCreate,
        floatingBoardEntityToCreate,
        ...(buildingScanEntityToCreate ? { buildingScanEntityToCreate } : {}),
      }
    : null;

  const alarmAndEffectsAdded =
    (alarmEntityToCreate ? 1 : 0) +
    (floatingBoardEntityToCreate ? 1 : 0) +
    (buildingScanEntityToCreate ? 1 : 0) +
    inspectionsToAttach.length +
    telemetryToAttach.filter((t) => t.enableConveyorArrows).length +
    gpsTelemetryToAttach.filter((g) => g.geoGeofenceAlarmEnabled).length;

  const card: TwinWiringPreviewCardPayload = {
    cardType: 'twin_wiring_preview',
    previewId,
    title: '数字孪生产线遥测、大屏与特效自动装配方案',
    summary: valid
      ? `共扫描 ${audit.specializedDeviceCount} 台专用设备${gpsTelemetryToAttach.length > 0 ? `与 ${gpsTelemetryToAttach.length} 个室外 GPS 目标` : ''}：准备补齐复合子部件 ${reconcilePreview.createdCount} 个、配对巷道 ${aisleAssignments.length} 项、挂载遥测 ${totalTelemetryBindingsAdded} 台、新增交互与告警看板 ${alarmAndEffectsAdded + (clickBindingEntityToCreate ? 1 : 0)} 项。`
      : '当前场景所有专用产线设备的资产编码、巷道号、遥测绑定及交互组件均已完整就绪，无需重复装配。',
    valid,
    metrics: {
      specializedDevices: audit.specializedDeviceCount,
      compositePartsAdded: reconcilePreview.createdCount,
      aislePairsMatched: aisleAssignments.length,
      telemetryBindingsAdded: totalTelemetryBindingsAdded,
      screenClicksBound: clickBindingEntityToCreate ? 1 : 0,
      alarmAndEffectsAdded,
    },
    actionsSummary,
    warnings,
    ...(frozenPlan ? { frozenPlan: frozenPlan as unknown as Record<string, unknown> } : {}),
  };

  return { card, frozenPlan };
}

/** L2 经 CommandHistory 单步可撤销写入全套产线遥测、巷道号、大屏点击交互与告警特效装配。 */
export function applyTwinWiringPlan(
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
  const plan = candidate as Partial<FrozenTwinWiringPlan> | null;

  if (!plan || plan.schema !== 'zending.editor-agent.twin-wiring-plan') {
    return {
      scene,
      history,
      ok: false,
      title: '产线装配方案无效',
      summary: '冻结的产线遥测装配载荷格式非法，请重新生成预览。',
      affectedEntityIds: [],
    };
  }

  const recorder = createSceneUndoRecorder();
  let frozenAppliedSnapshot: SceneDocument | null = null;
  let frozenAffectedIds: string[] = [];

  const command: Command = {
    label: '智能体产线遥测、大屏与特效自动装配',
    execute: (current: SceneDocument): SceneDocument => {
      // Redo (Ctrl+Y) 确定性保障：首次 execute 后冻结结果图，避免 reconcileCompositeDevices 重做时产生漂移的新随机实体 ID
      if (frozenAppliedSnapshot) {
        const restored = structuredClone(frozenAppliedSnapshot);
        recorder.capture(current, restored);
        return restored;
      }

      const affected: string[] = [];
      const beforeIds = new Set(current.entityIds);
      let working: SceneDocument = plan.reconcileComposite
        ? reconcileCompositeDevices(current).scene
        : {
            ...current,
            entityIds: [...current.entityIds],
            entities: { ...current.entities },
          };

      for (const id of working.entityIds) {
        if (!beforeIds.has(id)) {
          affected.push(id);
        }
      }

      const nextEntities: Record<string, Entity> = { ...working.entities };
      const nextEntityIds = [...working.entityIds];

      // 1. 修复空缺/重复 assetCode（含新补齐的复合逻辑子部件默认编号）
      for (const [entId, fixedCode] of Object.entries(plan.assetCodeFixes ?? {})) {
        const target = nextEntities[entId];
        if (!target) continue;
        if (target.components.modelAsset) {
          nextEntities[entId] = {
            ...target,
            components: {
              ...target.components,
              modelAsset: { ...target.components.modelAsset, assetCode: fixedCode },
            },
          };
          affected.push(entId);
        } else if (target.components.locator) {
          nextEntities[entId] = {
            ...target,
            components: {
              ...target.components,
              locator: { ...target.components.locator, assetId: fixedCode },
            },
          };
          affected.push(entId);
        }
      }

      // 为复合设备子部件自动填充默认 assetCode（${hostCode}_${ROLE}）
      for (const ent of Object.values(nextEntities)) {
        const partBind = ent.components.devicePartBinding;
        if (!partBind) continue;
        const host = nextEntities[partBind.hostEntityId];
        const hostCode = host?.components.modelAsset?.assetCode?.trim();
        if (hostCode && ent.components.telemetryBinding && !ent.components.telemetryBinding.assetCode) {
          nextEntities[ent.id] = {
            ...ent,
            components: {
              ...ent.components,
              telemetryBinding: {
                ...ent.components.telemetryBinding,
                assetCode: `${hostCode}_${partBind.role.toUpperCase()}`,
              },
            },
          };
          affected.push(ent.id);
        }
      }

      // 2. 应用遥测绑定与输送线表面流向箭头
      for (const tbSpec of plan.telemetryToAttach ?? []) {
        const target = nextEntities[tbSpec.entityId];
        if (!target) continue;
        const baseTb =
          target.components.telemetryBinding ??
          createDefaultTelemetryBinding(tbSpec.deviceType);
        nextEntities[tbSpec.entityId] = {
          ...target,
          components: {
            ...target.components,
            telemetryBinding: {
              ...baseTb,
              enabled: true,
              deviceType: tbSpec.deviceType,
              ...(tbSpec.aisleCode ? { aisleCode: tbSpec.aisleCode } : {}),
              ...(tbSpec.enableConveyorArrows
                ? {
                    surfaceArrows: {
                      ...createDefaultConveyorSurfaceArrowsConfig(),
                      enabled: true,
                    },
                  }
                : {}),
            },
          },
        };
        affected.push(tbSpec.entityId);
      }

      // 2.2 应用室外 GPS / 北斗定位遥测与电子围栏配置
      for (const gpsSpec of plan.gpsTelemetryToAttach ?? []) {
        const target = nextEntities[gpsSpec.entityId];
        if (!target) continue;
        if (gpsSpec.targetKind === 'spawner' && target.components.deviceSpawner) {
          nextEntities[gpsSpec.entityId] = {
            ...target,
            components: {
              ...target.components,
              deviceSpawner: {
                ...target.components.deviceSpawner,
                coordinateMode: gpsSpec.coordinateMode,
                ...(gpsSpec.geoFields ? { geoFields: { ...gpsSpec.geoFields } } : {}),
                ...(gpsSpec.geoTrackEnabled ? { geoTrackEnabled: true } : { geoTrackEnabled: undefined }),
                ...(gpsSpec.geoGeofenceAlarmEnabled
                  ? { geoGeofenceAlarmEnabled: true }
                  : { geoGeofenceAlarmEnabled: undefined }),
              },
            },
          };
          affected.push(gpsSpec.entityId);
        } else if (gpsSpec.targetKind === 'model' && target.components.modelAsset) {
          const devType = gpsSpec.deviceType || target.components.modelAsset.deviceType || 'vehicle';
          const baseTb =
            target.components.telemetryBinding ?? createDefaultTelemetryBinding(devType);
          const effectiveCode =
            baseTb.assetCode || target.components.modelAsset.assetCode || undefined;
          nextEntities[gpsSpec.entityId] = {
            ...target,
            components: {
              ...target.components,
              telemetryBinding: {
                ...baseTb,
                enabled: true,
                deviceType: baseTb.deviceType || devType,
                ...(effectiveCode ? { assetCode: effectiveCode } : {}),
                coordinateMode: gpsSpec.coordinateMode,
                ...(gpsSpec.geoFields ? { geoFields: { ...gpsSpec.geoFields } } : {}),
                ...(gpsSpec.modelForwardAxis
                  ? { modelForwardAxis: gpsSpec.modelForwardAxis }
                  : {}),
                ...(gpsSpec.geoTrackEnabled
                  ? { geoTrackEnabled: true }
                  : { geoTrackEnabled: undefined }),
                ...(gpsSpec.geoGeofenceAlarmEnabled
                  ? { geoGeofenceAlarmEnabled: true }
                  : { geoGeofenceAlarmEnabled: undefined }),
              },
              ...(gpsSpec.fixMobilityToDynamic
                ? {
                    lighting: {
                      ...normalizeEntityLightingSettings(target.components.lighting),
                      mobility: 'dynamic',
                    },
                  }
                : {}),
            },
          };
          affected.push(gpsSpec.entityId);
        }
      }

      // 3. 应用同巷道 aisleCode 配对
      for (const pair of plan.aisleAssignments ?? []) {
        const target = nextEntities[pair.entityId];
        if (!target) continue;
        if (pair.kind === 'locator' && target.components.locator) {
          nextEntities[pair.entityId] = {
            ...target,
            components: {
              ...target.components,
              locator: { ...target.components.locator, aisleCode: pair.aisleCode },
            },
          };
          affected.push(pair.entityId);
        } else if (pair.kind === 'device') {
          const baseTb =
            target.components.telemetryBinding ??
            createDefaultTelemetryBinding(resolveEntityDevType(target) ?? 'stacker');
          nextEntities[pair.entityId] = {
            ...target,
            components: {
              ...target.components,
              telemetryBinding: { ...baseTb, enabled: true, aisleCode: pair.aisleCode },
            },
          };
          affected.push(pair.entityId);
        }
      }

      // 3.5 应用离线同源设备爆炸图绑定（保留全部雪花 Long ID 字符串）
      for (const inspItem of plan.inspectionsToAttach ?? []) {
        const target = nextEntities[inspItem.entityId];
        if (!target?.components.modelAsset) continue;
        nextEntities[inspItem.entityId] = {
          ...target,
          components: {
            ...target.components,
            modelAsset: {
              ...target.components.modelAsset,
              inspection: structuredClone(inspItem.inspection),
            },
          },
        };
        affected.push(inspItem.entityId);
      }

      // 4. 插入点击交互、告警管理器、设备跟随数据牌与建筑扫光特效实体
      for (const newEnt of [
        plan.clickBindingEntityToCreate,
        plan.alarmEntityToCreate,
        plan.floatingBoardEntityToCreate,
        plan.buildingScanEntityToCreate,
      ]) {
        if (!newEnt) continue;
        const cloned = structuredClone(newEnt);
        if (!nextEntities[cloned.id]) {
          nextEntityIds.push(cloned.id);
        }
        nextEntities[cloned.id] = cloned;
        affected.push(cloned.id);
      }

      frozenAffectedIds = [...new Set(affected)];
      working = {
        ...working,
        entityIds: nextEntityIds,
        entities: nextEntities,
        selectedEntityId: frozenAffectedIds[0] ?? working.selectedEntityId,
      };
      frozenAppliedSnapshot = structuredClone(working);
      recorder.capture(current, working);
      return working;
    },
    undo: (current: SceneDocument): SceneDocument => recorder.undo(current),
  };

  const res = executeCommand(scene, history, command);
  return {
    ...res,
    ok: true,
    title: '已完成产线遥测、大屏与特效自动装配',
    summary: `已原子更新/创建 ${frozenAffectedIds.length} 个产线设备与交互节点（按 Ctrl+Z 可一步完整撤销）。`,
    affectedEntityIds: frozenAffectedIds,
  };
}

export const TWIN_WIRING_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: TWIN_WIRING_TOOL_NAMES.audit,
    title: '全量体检产线仿真部件、巷道号、遥测与本地大屏资源',
    description:
      '只读体检 11 类专用设备的空缺/重复 assetCode、缺失的复合设备子部件、孤立失配的 aisleCode 巷道号、悬空产生器及本地已同步的中台大屏与爆炸图资源。',
    riskTier: 'L0',
    requiredFeatures: ['agent.twin.wiring'],
    executesIn: 'renderer',
    domain: 'twin_wiring',
    parametersSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: TWIN_WIRING_TOOL_NAMES.preview,
    title: '预览产线部件、巷道配对、中台大屏交互与告警特效自动装配方案',
    description:
      '按空间邻近自动配对堆垛机与两侧货格 aisleCode、补齐复合设备子部件与 TelemetryBinding、挂载本地已同步中台大屏/爆炸图点击交互及告警闪烁/跟随看板/输送流向箭头，输出 twin_wiring_preview 卡片。',
    riskTier: 'L1',
    requiredFeatures: ['agent.twin.wiring'],
    executesIn: 'renderer',
    domain: 'twin_wiring',
    parametersSchema: {
      type: 'object',
      properties: {
        targetScreenId: { type: 'string', description: '可选绑定指定已同步中台大屏的雪花 ID 字符串' },
        enableConveyorArrows: { type: 'boolean', description: '是否为输送线开启表面流向箭头' },
        enableAlarmManager: { type: 'boolean', description: '是否挂载设备全局告警闪烁管理器' },
        enableFloatingBoard: { type: 'boolean', description: '是否挂载移动设备跟随指标数据牌' },
        enableBuildingScanEffect: { type: 'boolean', description: '是否为建筑/厂房模型挂载流光扫描特效（model-scan）' },
        bindScreenClickEvents: { type: 'boolean', description: '是否生成点击高亮与大屏/爆炸图交互组件' },
        enableOutdoorGps: {
          type: 'boolean',
          description: '是否为选定或匹配的普通模型/设备产生器批量配置室外 GPS/北斗遥测与电子围栏',
        },
        targetEntityIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选指定要配置室外 GPS 的目标实体 ID 列表',
        },
        gpsCoordinateMode: {
          type: 'string',
          enum: ['geo-wgs84', 'geo-gcj02'],
          description: '室外 GPS 坐标系（WGS-84 或 GCJ-02）',
        },
        gpsFields: {
          type: 'object',
          description: '可选自定义 GPS 报文键名映射（longitude/latitude/altitude/heading/speed）',
        },
        gpsModelForwardAxis: {
          type: 'string',
          enum: ['x', '-x', 'z', '-z'],
          description: '室外载具模型局部车头正向轴',
        },
        enableGpsTrack: { type: 'boolean', description: '是否开启室外 GPS 运行时轨迹尾迹' },
        enableGeofenceAlarm: { type: 'boolean', description: '是否开启室外 GPS 电子围栏越界告警' },
        promptHint: { type: 'string' },
      },
    },
  },
  {
    name: TWIN_WIRING_TOOL_NAMES.apply,
    title: '执行产线遥测、大屏与特效自动装配（需人工二次确认）',
    description: '核销 confirmToken 后经 CommandHistory 单步可撤销写入全套产线遥测与大屏特效装配。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.twin.wiring'],
    executesIn: 'renderer',
    domain: 'twin_wiring',
    parametersSchema: {
      type: 'object',
      properties: {
        frozenPlan: { type: 'object' },
      },
      required: ['frozenPlan'],
    },
  },
];
