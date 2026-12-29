import { matchesClickEventModelIdentity } from '../../../../electron/shared/clickEventModelIdentity.ts';
import type {
  CadUnresolvedEvidenceItem,
  EditorAgentToolDefinition,
  ParametricAdjustmentPreviewCardPayload,
  ParametricChangePreviewItem,
  WarehouseCadAuditReportCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import { findBuiltInSlotEntities, getBuiltInSlotBindingConfig } from '../../model/builtInSlotBinding.ts';
import { getChartMarkerClickEvents } from '../../model/chartMarker.ts';
import type { Entity } from '../../model/Entity.ts';
import { isEntityEffectivelyLocked } from '../../model/entityHierarchy.ts';
import type { ModelParameterDefinition } from '../../model/modelParameters.ts';
import type { SceneDocument } from '../../model/SceneDocument.ts';
import type { ModelRuntimeTelemetrySnapshot } from '../diagnostics/modelOptimizationAdvisor.ts';
import {
  inspectManagedAssetReference,
  isExternalUnmanagedAssetPath,
  type ManagedAssetPathOptions,
} from '../managedAssetPath.ts';
import type {
  FrozenParametricAdjustmentBatch,
  FrozenParametricMutationItem,
} from '../parametric/parametricAdjustmentEngine.ts';
import { transformCadLocalToSceneMeters, type CadDrawingAnalysis } from './analyzeImportedCad.ts';
import { extractCadEquipmentFeatures } from './cadEquipmentExtractor.ts';
import { auditCadSceneAlignment } from './cadModelAlignmentEngine.ts';

export interface WarehouseHandoffBaffleFinding {
  entityId: string;
  entityName: string;
  assetCode: string;
  nearStackerEntityId: string | null;
  nearStackerName: string | null;
  reason: string;
  openBaffleKeys: Array<{ key: string; label: string; currentValue: boolean }>;
  compliant: boolean;
}

export interface WarehouseAuditCheckItem {
  id: string;
  category:
    | 'handoff_baffle'
    | 'rack_slot_click'
    | 'chart_marker_ref'
    | 'generator_target'
    | 'scene_integrity'
    | 'cad_calibration'
    | 'unresolved_evidence';
  severity: 'blocker' | 'warn' | 'pass';
  title: string;
  detail: string;
  entityIds: string[];
}

export interface WarehouseCadSceneAuditReport {
  sceneId: string;
  sceneName: string;
  cadDrawingName: string | null;
  handoffStations: WarehouseHandoffBaffleFinding[];
  nonCompliantHandoffEntityIds: string[];
  checks: WarehouseAuditCheckItem[];
  unresolvedEvidence: CadUnresolvedEvidenceItem[];
  /** 明确区分静态 JSON 无法替代、必须在编辑器视口或运行预览实测的待核验项。 */
  pendingManualVerifications: string[];
  summary: string;
}

export interface PreviewFixHandoffBafflesOptions {
  scene: SceneDocument;
  entityIds?: readonly string[];
  previewId?: string;
}

export interface PreviewFixHandoffBafflesResult {
  card: ParametricAdjustmentPreviewCardPayload;
  frozenBatch: FrozenParametricAdjustmentBatch | null;
}

const BAFFLE_KEY_REGEX = /^(?:show_?plate_?[ab]|show_?baffle_?[ab]|side_?guard_?[ab])$/i;
const BAFFLE_LABEL_REGEX = /显示挡板\s*[ab]|挡板\s*[ab]|两侧挡边/iu;
const STACKER_TEXT_REGEX = /srm|stacker|crane|ddj|堆垛机|巷道机/iu;
const CHAIN_CONVEYOR_TEXT_REGEX = /chain|链条机|链条输送|交接站台|上下架站台/iu;
const HANDOFF_ENTITY_HINT_REGEX = /交接|上下架|上架|下架|入库口|出库口|站台|handoff/iu;

function isAbsoluteExternalPath(
  rawPath: string | undefined,
  options?: ManagedAssetPathOptions,
): boolean {
  return isExternalUnmanagedAssetPath(rawPath, options);
}

function isStackerEntity(entity: Entity): boolean {
  const ma = entity.components.modelAsset;
  if (!ma) return false;
  const text = `${entity.name} ${ma.deviceType ?? ''} ${ma.sourcePath} ${ma.assetCode}`.toLowerCase();
  if (STACKER_TEXT_REGEX.test(text)) return true;
  if (ma.dataDrivenConfig?.device.devType === 'stacker') return true;
  if (ma.parameterConfig?.parameters.some((p) => p.key === 'bodyLength')) return true;
  return false;
}

function getBaffleBooleanParameters(entity: Entity): ModelParameterDefinition[] {
  const params = entity.components.modelAsset?.parameterConfig?.parameters ?? [];
  return params.filter(
    (p) =>
      p.type === 'boolean' &&
      (BAFFLE_KEY_REGEX.test(p.key) || BAFFLE_LABEL_REGEX.test(p.label)),
  );
}

function isChainConveyorCandidate(entity: Entity): boolean {
  const ma = entity.components.modelAsset;
  if (!ma) return false;
  if (getBaffleBooleanParameters(entity).length > 0) return true;
  const text = `${entity.name} ${ma.deviceType ?? ''} ${ma.sourcePath}`;
  return CHAIN_CONVEYOR_TEXT_REGEX.test(text);
}

function resolveEntityWorldPoseXZ(
  entity: Entity,
  entities: Readonly<Record<string, Entity>>,
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): { x: number; z: number; yaw: number } {
  let pos = { ...entity.components.transform.position };
  let yaw = Number.isFinite(entity.components.transform.rotation.y)
    ? entity.components.transform.rotation.y
    : 0;
  const visited = new Set<string>([entity.id]);
  let parentId = entity.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = entities[parentId];
    if (!parent) break;
    if (!parent.isFolder) {
      pos = transformCadLocalToSceneMeters(pos.x, pos.y, pos.z, parent.components.transform);
      yaw += Number.isFinite(parent.components.transform.rotation.y)
        ? parent.components.transform.rotation.y
        : 0;
    }
    parentId = parent.parentId;
  }

  const wb = runtimeTelemetry?.entities?.[entity.id]?.worldBounds;
  if (wb) {
    return { x: wb.center.x, z: wb.center.z, yaw };
  }
  return { x: pos.x, z: pos.z, yaw };
}

function resolveParamLengthUnitScaleToMeters(unit: string | undefined): number {
  const normalized = (unit ?? '').trim().toLowerCase();
  if (normalized === 'mm' || normalized === '毫米') return 0.001;
  if (normalized === 'cm' || normalized === '厘米') return 0.01;
  if (normalized === 'dm' || normalized === '分米') return 0.1;
  return 1;
}

function resolveStackerLocalAxisAngle(entity: Entity): number {
  const axis: string | undefined =
    entity.components.modelAsset?.dataDrivenConfig?.device?.modelForwardAxis;
  if (axis === '-x') return Math.PI;
  if (axis === 'z' || axis === '+z') return Math.PI / 2;
  if (axis === '-z') return -Math.PI / 2;
  return 0;
}

function estimateStackerRailSegmentXZ(
  entity: Entity,
  entities: Readonly<Record<string, Entity>>,
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): {
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  lengthMeters: number;
} {
  const worldPose = resolveEntityWorldPoseXZ(entity, entities, runtimeTelemetry);
  const ma = entity.components.modelAsset;
  const bodyLenParam = ma?.parameterConfig?.parameters.find((p) => p.key === 'bodyLength');
  const unitScale = resolveParamLengthUnitScaleToMeters(bodyLenParam?.unit);
  const bodyLenRaw = ma?.parameterValues?.bodyLength;
  const bodyLenDef = bodyLenParam?.defaultValue;
  const scaledRaw =
    typeof bodyLenRaw === 'number' && Number.isFinite(bodyLenRaw) ? bodyLenRaw * unitScale : 0;
  const scaledDef =
    typeof bodyLenDef === 'number' && Number.isFinite(bodyLenDef) ? bodyLenDef * unitScale : 0;
  const lengthMeters = scaledRaw > 1 ? scaledRaw : scaledDef > 1 ? scaledDef : 18;

  // 尊重模型前进轴 modelForwardAxis，并按 Babylon 左手系 R_y(yaw) 旋转得到轨道世界方向向量
  const localAxis = resolveStackerLocalAxisAngle(entity);
  const lx = Math.cos(localAxis);
  const lz = Math.sin(localAxis);
  const cos = Math.cos(worldPose.yaw);
  const sin = Math.sin(worldPose.yaw);
  const ux = lx * cos + lz * sin;
  const uz = -lx * sin + lz * cos;
  const half = lengthMeters / 2;
  return {
    startX: worldPose.x - ux * half,
    startZ: worldPose.z - uz * half,
    endX: worldPose.x + ux * half,
    endZ: worldPose.z + uz * half,
    lengthMeters,
  };
}

function inspectStackerHandoffStations(
  scene: SceneDocument,
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null,
): WarehouseHandoffBaffleFinding[] {
  const stackers = scene.entityIds
    .map((id) => scene.entities[id])
    .filter((e): e is Entity => Boolean(e && !e.isFolder && isStackerEntity(e)));

  const chains = scene.entityIds
    .map((id) => scene.entities[id])
    .filter((e): e is Entity => Boolean(e && !e.isFolder && isChainConveyorCandidate(e)));

  const findings: WarehouseHandoffBaffleFinding[] = [];
  for (const chain of chains) {
    const pos = resolveEntityWorldPoseXZ(chain, scene.entities, runtimeTelemetry);
    let matchedStacker: Entity | null = null;
    let matchedReason: string | null = null;

    for (const srm of stackers) {
      const seg = estimateStackerRailSegmentXZ(srm, scene.entities, runtimeTelemetry);
      const rx = seg.endX - seg.startX;
      const rz = seg.endZ - seg.startZ;
      const rLen = Math.max(0.5, Math.hypot(rx, rz));
      const ux = rx / rLen;
      const uz = rz / rLen;
      const vx = -uz;
      const vz = ux;

      const dx = pos.x - seg.startX;
      const dz = pos.z - seg.startZ;
      const u = dx * ux + dz * uz;
      const v = Math.abs(dx * vx + dz * vz);

      const distPastStart = -u;
      const distPastEnd = u - rLen;
      if (v <= 2.8 && distPastStart >= -1.8 && distPastStart <= 5.5) {
        matchedStacker = srm;
        matchedReason = `位于堆垛机「${srm.name}」轨道起点端交接区（纵距 ${Math.max(0, distPastStart).toFixed(2)}m、横偏 ${v.toFixed(2)}m）`;
        break;
      }
      if (v <= 2.8 && distPastEnd >= -1.8 && distPastEnd <= 5.5) {
        matchedStacker = srm;
        matchedReason = `位于堆垛机「${srm.name}」轨道末端交接区（纵距 ${Math.max(0, distPastEnd).toFixed(2)}m、横偏 ${v.toFixed(2)}m）`;
        break;
      }
    }

    if (!matchedStacker && HANDOFF_ENTITY_HINT_REGEX.test(chain.name)) {
      matchedReason = '实体命名明确标注为堆垛机上下架交接站台';
    }

    if (!matchedReason) continue;

    const baffleParams = getBaffleBooleanParameters(chain);
    const paramValues = chain.components.modelAsset?.parameterValues ?? {};
    const openBaffleKeys: Array<{ key: string; label: string; currentValue: boolean }> = [];
    for (const param of baffleParams) {
      const rawVal = param.key in paramValues ? paramValues[param.key] : param.defaultValue;
      const curBool = typeof rawVal === 'boolean' ? rawVal : Boolean(param.defaultValue);
      if (curBool !== false) {
        openBaffleKeys.push({
          key: param.key,
          label: param.label,
          currentValue: curBool,
        });
      }
    }

    findings.push({
      entityId: chain.id,
      entityName: chain.name,
      assetCode: chain.components.modelAsset?.assetCode ?? '',
      nearStackerEntityId: matchedStacker?.id ?? null,
      nearStackerName: matchedStacker?.name ?? null,
      reason: matchedReason,
      openBaffleKeys,
      compliant: openBaffleKeys.length === 0,
    });
  }

  return findings;
}

/**
 * L0 立库 CAD 场景建模与交接站台综合复核（严格遵循 `zending-cad-workflow` 规范）：
 * 1. 交接站台必查：核验堆垛机上下架交接站台链条机的「显示挡板A」(showPlateA) 与「显示挡板B」(showPlateB) 是否均已关闭；
 * 2. 横梁式货架点击规则核查：检查 `click-cell`（点击单元）与货架「启用内置货格」及普通 `click` 兜底规则的配套完整性；
 * 3. 图表立标（chartMarker）聚焦目标实体引用核查；
 * 4. 模型生成器（modelGenerator / deviceSpawner）默认目标与空载规则目标解析核查；
 * 5. CAD 水平面/切变校准、对齐偏差与未匹配证据项（unresolved）汇总；
 * 6. 诚实列出必须经 ZENDING 视口/运行预览实测的待核验项目（满载扫掠、RGV 短停、翻转线、LED 门架与绕库巡检闭环）。
 */
export function auditWarehouseCadScene(options: {
  scene: SceneDocument;
  drawing?: CadDrawingAnalysis | null;
  runtimeTelemetry?: ModelRuntimeTelemetrySnapshot | null;
  projectRoot?: string | null;
}): WarehouseCadSceneAuditReport {
  const { scene, drawing = null, projectRoot = null } = options;
  const pathOptions: ManagedAssetPathOptions | undefined = projectRoot
    ? { projectRoot }
    : undefined;
  const checks: WarehouseAuditCheckItem[] = [];

  // 1. 交接站台挡板 A/B 必查
  const handoffStations = inspectStackerHandoffStations(scene, options.runtimeTelemetry);
  const nonCompliantHandoffs = handoffStations.filter((h) => !h.compliant);
  const nonCompliantHandoffEntityIds = nonCompliantHandoffs.map((h) => h.entityId);

  if (nonCompliantHandoffs.length > 0) {
    const sampleNames = nonCompliantHandoffs
      .slice(0, 5)
      .map(
        (h) =>
          `${h.entityName}(${h.openBaffleKeys.map((k) => k.label).join('/')}=开)`,
      )
      .join('、');
    checks.push({
      id: 'wh_chk_handoff_baffle',
      category: 'handoff_baffle',
      severity: 'blocker',
      title: '堆垛机交接站台链条机未关闭两侧挡板（显示挡板A/B）',
      detail: `检出 ${nonCompliantHandoffs.length} / ${handoffStations.length} 台堆垛机上下架交接站台链条机仍开启挡板：${sampleNames}。按立库规范交接站台默认须同时关闭「显示挡板A」(showPlateA) 与「显示挡板B」(showPlateB)，避免堆垛机叉货干涉；可调用 preview_fix_handoff_baffles 一键生成可撤销修复预览。`,
      entityIds: nonCompliantHandoffEntityIds,
    });
  } else if (handoffStations.length > 0) {
    checks.push({
      id: 'wh_chk_handoff_baffle_ok',
      category: 'handoff_baffle',
      severity: 'pass',
      title: '堆垛机交接站台链条机两侧挡板均已关闭',
      detail: `已复核 ${handoffStations.length} 台堆垛机上下架交接站台链条机，「显示挡板A」与「显示挡板B」均为关闭状态。`,
      entityIds: handoffStations.map((h) => h.entityId),
    });
  } else {
    checks.push({
      id: 'wh_chk_handoff_baffle_none',
      category: 'handoff_baffle',
      severity: 'warn',
      title: '未自动检出堆垛机交接站台链条机',
      detail:
        '当前场景未同时匹配到堆垛机与邻近链条机；若已摆放交接站台但改过名称或尚未摆放堆垛机，请人工核查每台交接链条机的「显示挡板A」「显示挡板B」是否关闭。',
      entityIds: [],
    });
  }

  // 2. 横梁式货架内置货格与 clickEventBinding（点击单元 / 普通点击）配套核查
  const rackClickIssues: string[] = [];
  const rackClickEntityIds: string[] = [];
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const binding = ent?.components.clickEventBinding;
    if (!ent || ent.isFolder || !binding) continue;
    const hasClickCell = binding.events.some((ev) => ev.eventType === 'click-cell');
    const hasPlainClick = binding.events.some((ev) => ev.eventType === 'click');
    if (!hasClickCell) continue;

    if (!hasPlainClick) {
      rackClickIssues.push(
        `点击绑定「${ent.name}」仅配置了「点击单元(click-cell)」而缺少普通「点击(click)」事件，点中无货格定位的整排货架时不会触发高亮或聚焦`,
      );
      rackClickEntityIds.push(ent.id);
    }

    const matchingRacks = scene.entityIds
      .map((rid) => scene.entities[rid])
      .filter((re): re is Entity => {
        const ma = re?.components.modelAsset;
        if (!re || re.isFolder || !ma || !getBuiltInSlotBindingConfig(re)) return false;
        return binding.deviceSlots.some(
          (slot) => slot.deviceType && matchesClickEventModelIdentity(ma, slot.deviceType),
        );
      });
    const racksWithoutActiveSlots = matchingRacks.filter((re) => {
      const slotCfg = getBuiltInSlotBindingConfig(re);
      const enabledParam = slotCfg?.enabledParam;
      const paramDisabled =
        enabledParam &&
        re.components.modelAsset?.parameterValues &&
        enabledParam in re.components.modelAsset.parameterValues &&
        re.components.modelAsset.parameterValues[enabledParam] === false;
      return Boolean(paramDisabled) || findBuiltInSlotEntities(scene, re.id).length === 0;
    });
    if (racksWithoutActiveSlots.length > 0) {
      rackClickIssues.push(
        `点击绑定「${ent.name}」配置了「点击单元(click-cell)」，但有 ${racksWithoutActiveSlots.length} 台对应横梁式货架尚未启用/派生内置货格`,
      );
      for (const r of racksWithoutActiveSlots) rackClickEntityIds.push(r.id);
    }
  }
  if (rackClickIssues.length > 0) {
    checks.push({
      id: 'wh_chk_rack_slot_click',
      category: 'rack_slot_click',
      severity: 'warn',
      title: '货架点击单元事件与内置货格配套提醒',
      detail: rackClickIssues.join('；'),
      entityIds: [...new Set(rackClickEntityIds)],
    });
  } else {
    checks.push({
      id: 'wh_chk_rack_slot_click_ok',
      category: 'rack_slot_click',
      severity: 'pass',
      title: '货架内置货格与点击绑定规则一致',
      detail: '未发现「点击单元」绑定缺少货架内置货格或缺少整排兜底点击事件的配置冲突。',
      entityIds: [],
    });
  }

  // 3. 图表立标（chartMarker）聚焦目标实体引用核查（兼容新版 clickEvents 与旧版 clickAction）
  const danglingMarkerIds: string[] = [];
  const danglingMarkerDetails: string[] = [];
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    const cm = ent?.components.chartMarker;
    if (!ent || ent.isFolder || !cm) continue;
    const clickEvents = getChartMarkerClickEvents(cm, ent.id);
    for (const ev of clickEvents) {
      for (const act of ev.actions) {
        if (
          act.type === 'focus' &&
          act.targetEntityId &&
          !scene.entities[act.targetEntityId]
        ) {
          danglingMarkerIds.push(ent.id);
          danglingMarkerDetails.push(
            `图表立标「${ent.name}」指向不存在的目标实体 ${act.targetEntityId}`,
          );
        }
      }
    }
  }
  if (danglingMarkerIds.length > 0) {
    checks.push({
      id: 'wh_chk_chart_marker_ref',
      category: 'chart_marker_ref',
      severity: 'warn',
      title: '检测到图表立标聚焦目标悬空引用',
      detail: `${danglingMarkerDetails.slice(0, 4).join('；')}。模型变更或删除后请及时重新指定点击聚焦目标。`,
      entityIds: [...new Set(danglingMarkerIds)],
    });
  } else {
    checks.push({
      id: 'wh_chk_chart_marker_ref_ok',
      category: 'chart_marker_ref',
      severity: 'pass',
      title: '图表立标点击聚焦目标引用完整',
      detail: '所有可见定位标签的对象聚焦引用均指向有效实体。',
      entityIds: [],
    });
  }

  // 4. 模型生成器（modelGenerator）与设备产生器（deviceSpawner）目标解析核查
  const generatorIssueIds: string[] = [];
  const generatorIssueDetails: string[] = [];
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;
    const mg = ent.components.modelGenerator;
    if (mg) {
      const checkTarget = (label: string, target: typeof mg.defaultTarget) => {
        if (!target) {
          generatorIssueIds.push(ent.id);
          generatorIssueDetails.push(`模型生成器「${ent.name}」的${label}为空`);
          return;
        }
        if (target.kind === 'model') {
          const ref = inspectManagedAssetReference(
            target.modelAsset.sourcePath,
            target.modelAsset.sourceUrl,
            pathOptions,
          );
          if (ref.status === 'broken_or_unsafe') {
            generatorIssueIds.push(ent.id);
            generatorIssueDetails.push(
              `模型生成器「${ent.name}」的${label}缺少有效模型路径/URL 或包含非法越界路径`,
            );
          } else if (
            ref.status === 'external_unmanaged' ||
            isAbsoluteExternalPath(target.modelAsset.sourcePath, pathOptions)
          ) {
            generatorIssueIds.push(ent.id);
            generatorIssueDetails.push(
              `模型生成器「${ent.name}」的${label}指向项目外绝对路径（${ref.externalTarget ?? target.modelAsset.sourcePath}），发布时可能无法解析`,
            );
          }
        }
      };
      if (mg.defaultTarget) checkTarget('默认模型目标', mg.defaultTarget);
      for (const rule of mg.rules) {
        checkTarget(`规则(${rule.attributeName}=${rule.attributeValue})`, rule.target);
      }
    }
    const ds = ent.components.deviceSpawner;
    if (ds) {
      if (!ds.templateEntityId || !scene.entities[ds.templateEntityId]) {
        generatorIssueIds.push(ent.id);
        generatorIssueDetails.push(`设备产生器「${ent.name}」引用的模板实体缺失或已被删除`);
      }
      for (const tr of ds.templateRules) {
        if (tr.templateEntityId && !scene.entities[tr.templateEntityId]) {
          generatorIssueIds.push(ent.id);
          generatorIssueDetails.push(
            `设备产生器「${ent.name}」规则(${tr.attributeName}=${tr.attributeValue})指向不存在的模板实体`,
          );
        }
      }
    }
  }
  if (generatorIssueIds.length > 0) {
    checks.push({
      id: 'wh_chk_generator_target',
      category: 'generator_target',
      severity: 'warn',
      title: '模型/设备生成器规则目标待核对',
      detail: `${generatorIssueDetails.slice(0, 4).join('；')}。历史中台资源失效时应核对同款本地 GLB 并按原生本地格式重新引用。`,
      entityIds: [...new Set(generatorIssueIds)],
    });
  } else {
    checks.push({
      id: 'wh_chk_generator_target_ok',
      category: 'generator_target',
      severity: 'pass',
      title: '模型生成器与设备产生器目标引用完整',
      detail: '所有已配置默认目标、空载等属性规则均指向有效本地或场景目标。',
      entityIds: [],
    });
  }

  // 4b. 原生场景文档层级链接一致性核查（entityIds / entities / parentId / childrenIds）
  const integrityIssues: string[] = [];
  const integrityEntityIds: string[] = [];
  const entityIdSet = new Set(scene.entityIds);
  for (const id of scene.entityIds) {
    if (!scene.entities[id]) {
      integrityIssues.push(`entityIds 包含不存在的实体引用 ${id}`);
      integrityEntityIds.push(id);
    }
  }
  for (const [id, ent] of Object.entries(scene.entities)) {
    if (!entityIdSet.has(id)) {
      integrityIssues.push(`entities 中的实体「${ent.name}」(${id}) 未登记在 entityIds 列表中`);
      integrityEntityIds.push(id);
    }
    if (ent.parentId) {
      const parent = scene.entities[ent.parentId];
      if (!parent) {
        integrityIssues.push(`实体「${ent.name}」的 parentId(${ent.parentId}) 指向不存在的父节点`);
        integrityEntityIds.push(id);
      } else if (!parent.childrenIds.includes(id)) {
        integrityIssues.push(`父节点「${parent.name}」的 childrenIds 缺少子实体「${ent.name}」`);
        integrityEntityIds.push(id);
      }
    }
    for (const childId of ent.childrenIds) {
      const child = scene.entities[childId];
      if (!child) {
        integrityIssues.push(`节点「${ent.name}」的 childrenIds 包含不存在的子实体 ${childId}`);
        integrityEntityIds.push(id);
      } else if (child.parentId !== id) {
        integrityIssues.push(`子节点「${child.name}」的 parentId 与父节点「${ent.name}」不一致`);
        integrityEntityIds.push(childId);
      }
    }
  }
  if (integrityIssues.length > 0) {
    checks.push({
      id: 'wh_chk_scene_integrity',
      category: 'scene_integrity',
      severity: 'warn',
      title: '原生场景 entityIds / 父子层级链接存在不一致',
      detail: `${integrityIssues.slice(0, 4).join('；')}。建议通过原生文件夹整理层级并另存工作副本后重新回读验证。`,
      entityIds: [...new Set(integrityEntityIds)],
    });
  } else {
    checks.push({
      id: 'wh_chk_scene_integrity_ok',
      category: 'scene_integrity',
      severity: 'pass',
      title: '原生场景 entityIds 与父子层级链接一致',
      detail: `已核对 ${scene.entityIds.length} 个节点的 entityIds、entities 及 parentId/childrenIds 双向引用。`,
      entityIds: [],
    });
  }

  // 5. CAD 校准状态与未匹配证据项核查
  let unresolvedEvidence: CadUnresolvedEvidenceItem[] = [];
  if (drawing) {
    const cal = drawing.calibration;
    if (cal && (!cal.isHorizontal || cal.hasShearOrMirror || cal.diagnostics.length > 0)) {
      checks.push({
        id: 'wh_chk_cad_calibration',
        category: 'cad_calibration',
        severity: 'warn',
        title: 'CAD 参考图世界位姿/缩放校准告警',
        detail: cal.diagnostics.join('；'),
        entityIds: [drawing.cadEntityId],
      });
    } else {
      checks.push({
        id: 'wh_chk_cad_calibration_ok',
        category: 'cad_calibration',
        severity: 'pass',
        title: 'CAD 参考图水平面与比例校准正常',
        detail: `源单位 ${drawing.unitInfo.sourceUnitName}（×${drawing.unitInfo.unitScaleToMeters}），无水平倾斜或非均匀切变。`,
        entityIds: [drawing.cadEntityId],
      });
    }

    const extracted = extractCadEquipmentFeatures(drawing, { includeConveyorSegments: true });
    unresolvedEvidence = extracted.unresolved ?? [];
    const alignAudit = auditCadSceneAlignment({
      scene,
      drawing,
      runtimeTelemetry: options.runtimeTelemetry,
    });
    if (unresolvedEvidence.length > 0 || alignAudit.misalignedModels > 0 || alignAudit.unplacedCadFeatures > 0) {
      checks.push({
        id: 'wh_chk_unresolved_evidence',
        category: 'unresolved_evidence',
        severity: 'warn',
        title: '图纸未匹配证据项与贴合空缺待复核',
        detail: `CAD 对齐偏差 ${alignAudit.misalignedModels} 台、未摆放图元 ${alignAudit.unplacedCadFeatures} 处、未匹配证据项（孤立编号/未匹配块/图例）${unresolvedEvidence.length} 处。`,
        entityIds: alignAudit.issues.map((i) => i.entityId),
      });
    } else {
      checks.push({
        id: 'wh_chk_unresolved_evidence_ok',
        category: 'unresolved_evidence',
        severity: 'pass',
        title: 'CAD 设备对齐与证据项核对通过',
        detail: alignAudit.summary,
        entityIds: [],
      });
    }
  }

  const pendingManualVerifications = [
    '【待视口实测】俯视叠合核对 CAD 与设备朝向、再切透视核对环境模型/楼板/围栏/走道与落脚处实际地坪标高。',
    '【待运行预览】堆垛机全轨行程、升降及货格/交接站台伸叉，核查叉体、载荷、护栏与货架梁实体间隙及托盘搭梁宽度。',
    '【待运行预览】RGV 与输送线满载入库接驳：逐站确认停靠位置、缠膜机转台带货扫掠、翻转线铰轴运动包络及 LED 门架最低净口。',
    '【待运行预览】绕库自动巡检完整一圈（含闭环末段）及手动漫游起点净空，记录各设备实际货物去向与最小净空。',
  ];

  const blockerCount = checks.filter((c) => c.severity === 'blocker').length;
  const warnCount = checks.filter((c) => c.severity === 'warn').length;

  return {
    sceneId: scene.id,
    sceneName: scene.name,
    cadDrawingName: drawing?.drawingName ?? null,
    handoffStations,
    nonCompliantHandoffEntityIds,
    checks,
    unresolvedEvidence,
    pendingManualVerifications,
    summary:
      blockerCount > 0
        ? `立库 CAD 场景复核发现 ${blockerCount} 项必查阻断项（其中 ${nonCompliantHandoffs.length} 台堆垛机交接站台链条机尚未关闭显示挡板A/B）与 ${warnCount} 项提醒，另有 ${pendingManualVerifications.length} 项需在运行预览实测。`
        : `立库 CAD 场景静态复核无阻断项（${warnCount} 项提醒，${handoffStations.length} 台交接站台挡板均已关闭），另有 ${pendingManualVerifications.length} 项动态接驳与净空需在 ZENDING 运行预览实测确认。`,
  };
}

/** 将立库 CAD 场景复核报告封装为结构化 UI 业务卡片（客观统计与实测清单，零虚假健康分）。 */
export function buildWarehouseCadAuditReportCard(
  report: WarehouseCadSceneAuditReport,
): WarehouseCadAuditReportCardPayload {
  const blockerCount = report.checks.filter((c) => c.severity === 'blocker').length;
  const warningCount = report.checks.filter((c) => c.severity === 'warn').length;
  const passedCount = report.checks.filter((c) => c.severity === 'pass').length;
  return {
    cardType: 'warehouse_cad_audit_report',
    reportId: `wh_audit_${Date.now().toString(36)}`,
    title: '立库 CAD 场景建模与交接站台综合复核报告',
    summary: report.summary,
    sceneName: report.sceneName,
    cadDrawingName: report.cadDrawingName,
    metrics: {
      blockerCount,
      warningCount,
      passedCount,
      handoffTotalCount: report.handoffStations.length,
      handoffNonCompliantCount: report.nonCompliantHandoffEntityIds.length,
      unresolvedEvidenceCount: report.unresolvedEvidence.length,
      pendingManualCount: report.pendingManualVerifications.length,
    },
    handoffStations: report.handoffStations.map((st) => ({
      entityId: st.entityId,
      entityName: st.entityName,
      assetCode: st.assetCode,
      nearStackerEntityId: st.nearStackerEntityId,
      nearStackerName: st.nearStackerName,
      reason: st.reason,
      openBaffleLabels: st.openBaffleKeys.map((k) => k.label || k.key),
      compliant: st.compliant,
    })),
    nonCompliantHandoffEntityIds: [...report.nonCompliantHandoffEntityIds],
    checks: report.checks.map((c) => ({
      id: c.id,
      category: c.category,
      severity: c.severity,
      title: c.title,
      detail: c.detail,
      entityIds: [...c.entityIds],
    })),
    unresolvedEvidence: [...report.unresolvedEvidence],
    pendingManualVerifications: [...report.pendingManualVerifications],
  };
}

/**
 * L1 零副作用预检：批量关闭堆垛机交接站台链条机的「显示挡板A」(showPlateA) 与「显示挡板B」(showPlateB)。
 * 产出标准 `ParametricAdjustmentPreviewCardPayload` + `FrozenParametricAdjustmentBatch`，
 * 确认后直接经权威 L2 工具 `apply_parametric_adjustments` 单步原子写入并支持 Ctrl+Z 撤销。
 */
export function previewFixHandoffBaffles(
  options: PreviewFixHandoffBafflesOptions,
): PreviewFixHandoffBafflesResult {
  const { scene } = options;
  const explicitIds = options.entityIds?.length ? new Set(options.entityIds) : null;
  const handoffs = inspectStackerHandoffStations(scene);
  const targets: Array<{
    entity: Entity;
    reason: string;
    openKeys: Array<{ key: string; label: string; currentValue: boolean }>;
  }> = [];
  const skippedLockedNames: string[] = [];

  if (explicitIds) {
    for (const id of explicitIds) {
      const ent = scene.entities[id];
      if (!ent || ent.isFolder) continue;
      if (isEntityEffectivelyLocked(scene.entities, ent)) {
        skippedLockedNames.push(ent.name);
        continue;
      }
      const baffleParams = getBaffleBooleanParameters(ent);
      const pv = ent.components.modelAsset?.parameterValues ?? {};
      const openKeys: Array<{ key: string; label: string; currentValue: boolean }> = [];
      for (const p of baffleParams) {
        const cur = p.key in pv ? Boolean(pv[p.key]) : Boolean(p.defaultValue);
        if (cur !== false) {
          openKeys.push({ key: p.key, label: p.label, currentValue: cur });
        }
      }
      if (openKeys.length > 0) {
        const found = handoffs.find((h) => h.entityId === id);
        targets.push({
          entity: ent,
          reason: found?.reason ?? '用户指定关闭堆垛机交接站台两侧挡板',
          openKeys,
        });
      }
    }
  } else {
    for (const h of handoffs) {
      if (h.compliant) continue;
      const ent = scene.entities[h.entityId];
      if (!ent || ent.isFolder) continue;
      if (isEntityEffectivelyLocked(scene.entities, ent)) {
        skippedLockedNames.push(ent.name);
        continue;
      }
      targets.push({
        entity: ent,
        reason: h.reason,
        openKeys: h.openBaffleKeys,
      });
    }
  }

  const changes: ParametricChangePreviewItem[] = [];
  const mutations: FrozenParametricMutationItem[] = [];
  const warnings: string[] = [];
  if (skippedLockedNames.length > 0) {
    warnings.push(
      `已跳过 ${skippedLockedNames.length} 台处于锁定状态（含祖先文件夹锁定）的交接站台链条机：${skippedLockedNames.slice(0, 4).join('、')}；请先解除锁定后再关闭挡板A/B。`,
    );
  }

  for (const t of targets) {
    for (const bk of t.openKeys) {
      changes.push({
        entityId: t.entity.id,
        entityName: t.entity.name,
        parameterKey: bk.key,
        parameterLabel: bk.label,
        parameterType: 'boolean',
        unit: null,
        oldValue: bk.currentValue,
        newValue: false,
        cadBasisText: `${t.reason} · 规范关闭两侧挡板`,
        valid: true,
      });
      mutations.push({
        kind: 'scene_model_entity',
        entityId: t.entity.id,
        parameterKey: bk.key,
        oldValue: bk.currentValue,
        newValue: false,
      });
    }
  }

  if (mutations.length === 0) {
    warnings.push(
      '当前范围内所有识别到的堆垛机交接站台链条机两侧挡板均已关闭（或未检测到含「显示挡板A/B」参数的未锁定链条机）。',
    );
  } else {
    warnings.push(
      '仅针对堆垛机上下架交接站台关闭「显示挡板A」「显示挡板B」，其他普通输送段不受影响；执行后请在视口逐台复核。',
    );
  }

  const previewId = options.previewId?.trim() || `wh_baffle_${Date.now().toString(36)}`;
  const frozenBatch: FrozenParametricAdjustmentBatch | null =
    mutations.length > 0
      ? {
          schema: 'zending.editor-agent.parametric-batch',
          version: 1,
          previewId,
          targetSystem: 'scene_entity',
          mutations,
        }
      : null;

  const card: ParametricAdjustmentPreviewCardPayload = {
    cardType: 'parametric_adjustment_preview',
    previewId,
    title: '批量关闭堆垛机交接站台两侧挡板（显示挡板A/B）',
    summary:
      mutations.length > 0
        ? `将关闭 ${targets.length} 台堆垛机交接站台链条机共 ${mutations.length} 项挡板开关（showPlateA / showPlateB → 关），确认后单步原子执行并支持 Ctrl+Z 撤销。`
        : '所有堆垛机交接站台两侧挡板均已符合关闭规范，无需修改。',
    targetSystem: 'scene_entity',
    valid: mutations.length > 0,
    changes,
    warnings,
    ...(frozenBatch ? { frozenAdjustments: frozenBatch } : {}),
  };

  return { card, frozenBatch };
}

/** 供渲染进程 `toolRegistry` 注册的 ZENDING 立库 CAD 场景复核与交接站台挡板修复工具定义。 */
export const CAD_WAREHOUSE_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: 'audit_warehouse_cad_scene',
    title: '立库 CAD 场景建模与交接站台综合复核',
    description:
      '按 ZENDING 立库建模规范只读复核当前场景：必查堆垛机上下架交接站台链条机的「显示挡板A/B」(showPlateA/showPlateB) 是否关闭，核验横梁式货架内置货格与 click-cell/click 点击绑定配套、图表立标聚焦目标引用、模型生成器规则目标、CAD 水平面/切变校准与未匹配证据项，并诚实输出需运行预览实测的动态/净空待核验清单。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'preview_fix_handoff_baffles',
    title: '预览批量关闭堆垛机交接站台两侧挡板A/B',
    description:
      '零副作用扫描场景中堆垛机上下架交接站台链条机（或指定实体），生成关闭「显示挡板A」(showPlateA=false) 与「显示挡板B」(showPlateB=false) 的 parametric_adjustment_preview 卡片并签发一次性 confirmToken，确认后经 apply_parametric_adjustments 单步原子写入并支持 Ctrl+Z 撤销（不影响普通输送段）。',
    riskTier: 'L1',
    requiredFeatures: ['agent.chat', 'agent.cad.build', 'agent.parametric'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        entityIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选指定待关闭挡板的交接站台链条机实体 ID；留空时自动检测全场堆垛机交接站台。',
        },
      },
      additionalProperties: false,
    },
  },
];
