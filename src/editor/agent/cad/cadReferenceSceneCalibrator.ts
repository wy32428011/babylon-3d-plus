import type {
  CadEquipmentCategory,
  CadReferenceSceneProfileSummary,
} from '../../../../electron/shared/editorAgent.ts';
import type { AssetEntry } from '../../assets/AssetDatabase.ts';
import type { Entity } from '../../model/Entity.ts';
import type { ModelParameterValues } from '../../model/modelParameters.ts';
import type { SceneDocument } from '../../model/SceneDocument.ts';
import {
  extractOfficialModelNameFromPath,
  isLikelyInstanceCodeName,
  resolveOfficialModelName,
} from '../managedAssetPath.ts';

export type ReferenceSceneDocumentLike = Pick<
  SceneDocument,
  'id' | 'name' | 'entityIds' | 'entities'
>;

export type ReferenceForwardAxis = '+x' | '-x' | '+z' | '-z';
export type ReferenceRailOriginMode = 'center' | 'start_end';

export interface CadReferenceSceneModelTemplate {
  templateId: string;
  officialName: string;
  modelPackageId: string | null;
  category: CadEquipmentCategory;
  sourcePath: string;
  sourceUrl: string;
  deviceType?: string;
  instanceCount: number;
  typicalGroundYMeters: number;
  typicalScale: { x: number; y: number; z: number };
  hasNonUnitScale: boolean;
  dominantYawDeg: number[];
  inferredForwardAxis: ReferenceForwardAxis | null;
  railOriginMode: ReferenceRailOriginMode | null;
  parameterDefaults: ModelParameterValues;
  typicalDimensionsMeters: {
    length?: number;
    depth?: number;
    height?: number;
  };
  learnedAliases: string[];
  /** 从样板实体完整抽取的 AssetEntry 快照（供元数据和参数结构参考）。 */
  assetEntry: AssetEntry;
}

export interface CadReferenceTextAnchorRule {
  anchorText: string;
  officialName: string;
  templateId: string;
  category: CadEquipmentCategory;
  priority: number;
  typicalDimensionsMeters: {
    length?: number;
    depth?: number;
    height?: number;
  };
}

export interface CadReferenceSceneProfile {
  profileId: string;
  sceneName: string;
  sourceLabel: string;
  loadedAt: string;
  entityCount: number;
  modelEntityCount: number;
  dominantGroundYMeters: number;
  elevationTiersMeters: number[];
  modelTemplates: CadReferenceSceneModelTemplate[];
  textAnchorMappings: CadReferenceTextAnchorRule[];
  handoffBaffleHabit: 'both_closed' | 'stacker_side_closed' | 'mixed' | 'unknown';
}

const MODEL_PACKAGE_ID_REGEX = /Model-(\d+)-/i;

function round4(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function round3(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : 0;
}

function extractModelPackageId(rawPath: string | undefined | null): string | null {
  if (!rawPath) return null;
  const match = MODEL_PACKAGE_ID_REGEX.exec(rawPath);
  return match?.[1] ?? null;
}

function normalizeModelGroupKey(
  officialName: string,
  sourcePath: string,
  packageId: string | null,
): string {
  if (packageId) return `pkg::${packageId}`;
  const cleanName = officialName.trim().toLowerCase();
  if (cleanName && cleanName !== '模型') return `name::${cleanName}`;
  return `path::${sourcePath.trim().replace(/\\/g, '/').toLowerCase()}`;
}

function inferCategoryFromModelMetadata(params: {
  officialName: string;
  deviceType?: string;
  devType?: string;
  sourcePath: string;
  parameterKeys: readonly string[];
}): CadEquipmentCategory {
  const hay = [
    params.officialName,
    params.deviceType ?? '',
    params.devType ?? '',
    params.sourcePath,
  ]
    .join(' ')
    .toLowerCase();
  const keySet = new Set(params.parameterKeys.map((k) => k.toLowerCase()));

  if (/堆垛机|stacker|srm|巷道机|自换层/iu.test(hay) || keySet.has('bodylength')) {
    return 'stacker';
  }
  if (/提升机|升降机|升降台|lifter|elevator|hoist|换层/iu.test(hay)) {
    return 'lift';
  }
  if (
    /rgv|穿梭车|多穿小车|四向车|子母车|有轨车|shuttle/iu.test(hay) ||
    keySet.has('tracklength') ||
    keySet.has('vehiclelength')
  ) {
    return 'shuttle_rgv';
  }
  if (
    /货架|立库|库位|料架|多穿|新能源货架|rack|shelf|asrs/iu.test(hay) &&
    !/工作台/u.test(params.officialName)
  ) {
    return 'rack';
  }
  if (
    /输送|辊道|滚筒|辊筒|链条|皮带|移载|顶升|转向|conveyor|roller|chain/iu.test(hay) ||
    keySet.has('showplatea') ||
    keySet.has('transferspacing')
  ) {
    return 'conveyor';
  }
  if (/agv|充电桩|充电站|停泊位/iu.test(hay)) {
    return 'agv_station';
  }
  if (
    /工位一体机|一体机|工作台|作业台|电柜|配电柜|控制柜|触摸屏|机械臂|机器人|码垛|缠膜|robot|workstation/iu.test(
      hay,
    )
  ) {
    return 'robot_workstation';
  }
  if (/围栏|护栏|框架|厂房|墙|建筑/iu.test(hay)) {
    return 'building_shell';
  }
  return 'generic_equipment';
}

function computeClusteredModeNumber(values: readonly number[], binSize: number): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return 0;
  if (finite.length === 1) return round4(finite[0]);

  const bins = new Map<number, number[]>();
  for (const val of finite) {
    const key = Math.round(val / binSize);
    const list = bins.get(key) ?? [];
    list.push(val);
    bins.set(key, list);
  }
  let bestList: number[] = finite as number[];
  let bestCount = -1;
  for (const list of bins.values()) {
    if (list.length > bestCount) {
      bestCount = list.length;
      bestList = list;
    }
  }
  const sorted = [...bestList].sort((a, b) => a - b);
  return round4(sorted[Math.floor(sorted.length / 2)]);
}

function computeModePrimitive<T extends string | boolean>(values: readonly T[]): T | undefined {
  if (values.length === 0) return undefined;
  const counts = new Map<T, number>();
  let best = values[0];
  let bestCount = 0;
  for (const val of values) {
    const next = (counts.get(val) ?? 0) + 1;
    counts.set(val, next);
    if (next > bestCount) {
      bestCount = next;
      best = val;
    }
  }
  return best;
}

function resolveEntityWorldY(entity: Entity, entities: Readonly<Record<string, Entity>>): number {
  const rawPosY = entity.components?.transform?.position?.y;
  let y = typeof rawPosY === 'number' && Number.isFinite(rawPosY) ? rawPosY : 0;
  const visited = new Set<string>([entity.id]);
  let parentId = entity.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = entities[parentId];
    if (!parent) break;
    if (!parent.isFolder) {
      const parentScaleY = parent.components?.transform?.scale?.y;
      const parentPosY = parent.components?.transform?.position?.y;
      if (typeof parentScaleY === 'number' && Number.isFinite(parentScaleY) && parentScaleY !== 0) {
        y *= parentScaleY;
      }
      if (typeof parentPosY === 'number' && Number.isFinite(parentPosY)) {
        y += parentPosY;
      }
    }
    parentId = parent.parentId;
  }
  return round4(y);
}

function resolveUnitMultiplierToMeters(unit: string | undefined): number {
  const norm = (unit ?? '').trim().toLowerCase();
  if (norm === 'mm' || norm === '毫米') return 0.001;
  if (norm === 'cm' || norm === '厘米') return 0.01;
  if (norm === 'dm' || norm === '分米') return 0.1;
  return 1;
}

/** 按中文标签优先原则提取参考样板模型的典型长/宽/高（米）。 */
function summarizeTypicalDimensionsFromParams(
  entity: Entity,
  defaults: ModelParameterValues,
): { length?: number; depth?: number; height?: number } {
  const params = entity.components.modelAsset?.parameterConfig?.parameters ?? [];
  if (params.length === 0) return {};

  let length: number | undefined;
  let depth: number | undefined;
  let height: number | undefined;
  let columnCount: number | undefined;
  let cellWidth: number | undefined;
  let cellDepth: number | undefined;
  let slotCountLength: number | undefined;
  let slotLength: number | undefined;
  let slotWidth: number | undefined;
  let aisleWidth: number | undefined;

  for (const p of params) {
    if (p.type !== 'number') continue;
    const raw = typeof defaults[p.key] === 'number' ? (defaults[p.key] as number) : p.defaultValue;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) continue;
    const scale = resolveUnitMultiplierToMeters(p.unit);
    const valMeters = round3(raw * scale);
    const keyLower = p.key.toLowerCase();
    const labelClean = (p.label ?? '').replace(/[（(][^）)]*[）)]/gu, '').trim();

    if (/platform|leg|foot|feet|post|motor|density|speed|spacing|gap|font|logo|beamdistance|buffer|fireproof|position|cargoplate/iu.test(keyLower)) {
      continue;
    }

    if (keyLower === 'columncount' || labelClean === '列数') {
      columnCount = raw;
      continue;
    }
    if (keyLower === 'cellwidth' || labelClean === '列宽') {
      cellWidth = valMeters;
      continue;
    }
    if (keyLower === 'celldepth' || labelClean === '货格深度') {
      cellDepth = valMeters;
      continue;
    }
    if (keyLower === 'slotcountlength' || /长度方向货格个数/u.test(labelClean)) {
      slotCountLength = raw;
      continue;
    }
    if (keyLower === 'slotlength' || labelClean === '货格长度') {
      slotLength = valMeters;
      continue;
    }
    if (keyLower === 'slotwidth' || labelClean === '货格宽度') {
      slotWidth = valMeters;
      continue;
    }
    if (keyLower === 'aislewidth' || labelClean === '过道宽度') {
      aisleWidth = valMeters;
      continue;
    }

    if (
      /^(?:长度|主体长度|轨道长度|小车长度|总长|线长)$/u.test(labelClean) ||
      (!labelClean && /^(?:length|bodylength|tracklength|carlength|vehiclelength)$/i.test(keyLower))
    ) {
      if (length === undefined || keyLower === 'tracklength' || keyLower === 'bodylength') {
        length = valMeters;
      }
      continue;
    }
    if (
      /^(?:宽度|深度|进深|小车宽度|有效宽)$/u.test(labelClean) ||
      (!labelClean && /^(?:width|depth|carwidth|vehiclewidth)$/i.test(keyLower))
    ) {
      if (depth === undefined) depth = valMeters;
      else if (length === undefined) {
        // 提升机仅有 width + depth 时，较大值作主边
        const prev = depth;
        length = Math.max(prev, valMeters);
        depth = Math.min(prev, valMeters);
      }
      continue;
    }
    if (
      /^(?:高度|主体高度|总高|高度a|小车高度)$/u.test(labelClean) ||
      (!labelClean && /^(?:height|bodyheight|carheight|heighta)$/i.test(keyLower))
    ) {
      if (height === undefined) height = valMeters;
    }
  }

  if (length === undefined && columnCount && cellWidth) {
    length = round3(columnCount * (cellWidth + 0.052));
  }
  if (depth === undefined && cellDepth) {
    depth = cellDepth;
  }
  if (length === undefined && slotCountLength && slotLength) {
    length = round3(slotCountLength * slotLength);
  }
  if (depth === undefined && slotWidth) {
    depth = round3(aisleWidth ? slotWidth * 2 + aisleWidth : slotWidth);
  }

  return {
    ...(length !== undefined ? { length } : {}),
    ...(depth !== undefined ? { depth } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

/** 结合参考样板内堆垛机和邻近货架排的空间相对分布，自动推断堆垛机真实轨道局部轴向与端头/中心基准。 */
function inferStackerAxisFromSceneTopology(
  stackerEntities: readonly Entity[],
  allEntities: Readonly<Record<string, Entity>>,
): { axis: ReferenceForwardAxis | null; originMode: ReferenceRailOriginMode | null } {
  const hasStandardPlusZEndSignature = stackerEntities.some((s) => {
    const ma = s.components?.modelAsset;
    const sp = `${ma?.sourcePath ?? ''} ${JSON.stringify(ma?.parameterScriptMetadata ?? '')}`;
    return (
      /EQ_双立柱单工堆垛机|EQ_双立柱堆垛机|newstacker|stacker\.model\.ts/iu.test(sp) ||
      Boolean(ma?.dataDrivenConfig?.specializedMotion?.travel)
    );
  });

  for (const s of stackerEntities) {
    const declared: string | undefined =
      s.components?.modelAsset?.dataDrivenConfig?.device?.modelForwardAxis;
    if (declared === 'x' || declared === '+x') return { axis: '+x', originMode: 'center' };
    if (declared === '-x') return { axis: '-x', originMode: 'center' };
    if (declared === 'z' || declared === '+z') {
      return { axis: '+z', originMode: hasStandardPlusZEndSignature ? 'start_end' : 'center' };
    }
    if (declared === '-z') return { axis: '-z', originMode: 'center' };
  }

  // 标准双立柱单工堆垛机（EQ_双立柱单工堆垛机 / newstacker / stacker.model.ts / specializedMotion.travel）
  // 实测轨道从局部原点端头沿局部 +Z 延伸 [0, +bodyLength]，优先确认以避免被远处无关货架拓扑误判为 center
  if (hasStandardPlusZEndSignature) {
    return { axis: '+z', originMode: 'start_end' };
  }

  const racks = Object.values(allEntities).filter((e) => {
    if (!e || e.isFolder || !e.components.modelAsset) return false;
    const ma = e.components.modelAsset;
    const text = `${e.name} ${ma.deviceType ?? ''} ${ma.sourcePath}`;
    return /货架|rack|shelf|asrs/iu.test(text) && !/工作台/u.test(text);
  });
  if (racks.length === 0 || stackerEntities.length === 0) {
    return { axis: null, originMode: null };
  }

  let scorePlusZEnd = 0;
  let scorePlusZCenter = 0;
  let scorePlusXCenter = 0;
  let scorePlusXEnd = 0;

  for (const s of stackerEntities) {
    const sp = s.components.transform.position;
    const yaw = Number.isFinite(s.components.transform.rotation.y)
      ? s.components.transform.rotation.y
      : 0;
    const lenRaw = s.components.modelAsset?.parameterValues?.bodyLength;
    const len = typeof lenRaw === 'number' && lenRaw > 2 ? lenRaw : 20;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    // Babylon 左手系 R_y(yaw): local +X -> (cos, -sin), local +Z -> (sin, cos)
    const zUx = sin;
    const zUz = cos;
    const zVx = -zUz;
    const zVz = zUx;
    const xUx = cos;
    const xUz = -sin;
    const xVx = -xUz;
    const xVz = xUx;

    for (const r of racks) {
      const rp = r.components.transform.position;
      const dx = rp.x - sp.x;
      const dz = rp.z - sp.z;

      const zu = dx * zUx + dz * zUz;
      const zv = Math.abs(dx * zVx + dz * zVz);
      if (zv >= 0.8 && zv <= 4.2) {
        if (zu >= -4 && zu <= len + 4) scorePlusZEnd += 1;
        if (zu >= -len / 2 - 4 && zu <= len / 2 + 4) scorePlusZCenter += 1;
        // 货架多位于单侧起点附近（zu > -4 且几乎不出现 zu < -4）强力指向端头基准
        if (zu >= -4 && zu <= 6) scorePlusZEnd += 1.5;
        if (zu < -4 && zu >= -len / 2 - 4) scorePlusZCenter += 1.5;
      }

      const xu = dx * xUx + dz * xUz;
      const xv = Math.abs(dx * xVx + dz * xVz);
      if (xv >= 0.8 && xv <= 4.2) {
        if (xu >= -4 && xu <= len + 4) scorePlusXEnd += 1;
        if (xu >= -len / 2 - 4 && xu <= len / 2 + 4) scorePlusXCenter += 1;
        if (xu >= -4 && xu <= 6) scorePlusXEnd += 1.5;
        if (xu < -4 && xu >= -len / 2 - 4) scorePlusXCenter += 1.5;
      }
    }
  }

  const maxZ = Math.max(scorePlusZEnd, scorePlusZCenter);
  const maxX = Math.max(scorePlusXEnd, scorePlusXCenter);
  if (maxZ === 0 && maxX === 0) return { axis: null, originMode: null };
  if (maxZ >= maxX) {
    return {
      axis: '+z',
      originMode: scorePlusZEnd >= scorePlusZCenter ? 'start_end' : 'center',
    };
  }
  return {
    axis: '+x',
    originMode: scorePlusXEnd >= scorePlusXCenter ? 'start_end' : 'center',
  };
}

function buildTextAliasesForTemplate(
  officialName: string,
  entityNames: readonly string[],
  category: CadEquipmentCategory,
): string[] {
  const aliases = new Set<string>();
  const addAlias = (raw: string) => {
    const clean = raw.trim();
    if (!clean || clean.length < 2 || clean.length > 24) return;
    if (isLikelyInstanceCodeName(clean)) return;
    aliases.add(clean);
  };

  addAlias(officialName);
  // 拆分带下划线的官方名（如 链条机_链条 -> 链条机；工厂_物料提升机 -> 物料提升机）
  for (const part of officialName.split(/[_-]+/u)) {
    const p = part.trim();
    if (p.length >= 2 && p !== '工厂' && p !== '修改' && p !== '标准' && p !== '通用') {
      addAlias(p);
    }
  }

  // 常见中文短别名补充（完全基于官方名本身词形，不绑定任何项目 ID）
  if (officialName.includes('工位一体机')) addAlias('一体机');
  if (officialName === '电柜') {
    addAlias('配电柜');
    addAlias('电控柜');
    addAlias('控制柜');
  }
  if (officialName.includes('多穿货架')) {
    addAlias('多穿');
    addAlias('四向车货架');
  }
  if (officialName.includes('物料提升机')) addAlias('提升机');
  if (officialName.includes('辊筒移载')) addAlias('移载机');
  if (officialName.includes('辊道输送线')) {
    addAlias('辊道');
    addAlias('滚筒输送线');
  }
  if (officialName.includes('双立柱堆垛机')) addAlias('堆垛机');
  if (officialName.includes('围栏')) {
    addAlias('安全围栏');
    addAlias('安全背网');
  }
  if (officialName.includes('工作台') && category === 'robot_workstation') {
    addAlias('作业台');
  }

  for (const entName of entityNames) {
    const stripped = entName.replace(/\d+$/u, '').trim();
    if (stripped.length >= 2 && /[\u4e00-\u9fa5]/u.test(stripped) && !isLikelyInstanceCodeName(stripped)) {
      addAlias(stripped);
    }
  }

  return [...aliases];
}

/** 从原始 `.scene.json` 字符串或对象中安全解析轻量场景文档结构（不修改原输入）。 */
export function parseSceneDocumentFromReferenceJson(
  raw: string | Record<string, unknown>,
): ReferenceSceneDocumentLike {
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('参考样板场景格式无效：顶层必须为 JSON 对象。');
  }
  const obj = parsed as Record<string, unknown>;
  const candidate =
    (obj.scene && typeof obj.scene === 'object' && !Array.isArray(obj.scene)
      ? obj.scene
      : obj.document && typeof obj.document === 'object' && !Array.isArray(obj.document)
        ? obj.document
        : obj) as Partial<SceneDocument>;

  if (!candidate.entities || typeof candidate.entities !== 'object' || Array.isArray(candidate.entities)) {
    throw new Error('参考样板场景缺少有效的 entities 节点表。');
  }
  const entityIds = Array.isArray(candidate.entityIds)
    ? candidate.entityIds.filter((id): id is string => typeof id === 'string')
    : Object.keys(candidate.entities);

  return {
    id: typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id : 'ref_scene',
    name: typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name : '参考样板场景',
    entityIds,
    entities: candidate.entities as Record<string, Entity>,
  };
}

function createStableProfileId(name: string, count: number): string {
  let hash = 2166136261;
  const seed = `${name}:${count}`;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `refprof_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * 从一份已搭建好的 `.scene.json` 自动学习参考样板校准档案：
 * - 官方中文模型名（从 `Model-<id>-<官方名>-<hash>` 等受控元数据解析，屏蔽实例编号改名）
 * - 每类模型的常用参数默认值（众数/中位数）
 * - 主落地标高 `Y` 与分模型标高 `Y`
 * - 非单位缩放（例如 `0.01`）与朝向习惯
 * - 堆垛机默认轨道前进轴与交接站台单/双侧挡板习惯
 * - CAD 中文设备标注锚点映射表
 */
export function learnCadReferenceSceneProfile(
  input: string | ReferenceSceneDocumentLike | Record<string, unknown>,
  options: { sourceLabel?: string; loadedAt?: string } = {},
): CadReferenceSceneProfile {
  const scene: ReferenceSceneDocumentLike =
    typeof input === 'string'
      ? parseSceneDocumentFromReferenceJson(input)
      : 'entities' in input &&
          typeof input.entities === 'object' &&
          input.entities !== null &&
          !Array.isArray(input.entities) &&
          Array.isArray((input as Partial<ReferenceSceneDocumentLike>).entityIds) &&
          !('scene' in input)
        ? (input as ReferenceSceneDocumentLike)
        : parseSceneDocumentFromReferenceJson(input as Record<string, unknown>);

  const allModelEntities: Entity[] = [];
  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || !ent.components?.modelAsset?.sourcePath) continue;
    allModelEntities.push(ent);
  }

  interface GroupAccumulator {
    key: string;
    officialName: string;
    packageId: string | null;
    entities: Entity[];
  }
  const groupMap = new Map<string, GroupAccumulator>();
  for (const ent of allModelEntities) {
    const ma = ent.components.modelAsset!;
    const officialName = resolveOfficialModelName({
      sourcePath: ma.sourcePath,
      sourceUrl: ma.sourceUrl,
      entityName: ent.name,
      parameterScriptMetadata: ma.parameterScriptMetadata,
      fallbackName: '模型',
    });
    const packageId =
      extractModelPackageId(ma.sourcePath) ?? extractModelPackageId(ma.sourceUrl);
    const key = normalizeModelGroupKey(officialName, ma.sourcePath, packageId);
    const existing = groupMap.get(key);
    if (existing) {
      existing.entities.push(ent);
    } else {
      groupMap.set(key, {
        key,
        officialName,
        packageId,
        entities: [ent],
      });
    }
  }

  // 全场景主落地标高 Y 聚类（按 5mm 精分箱，且优先使用核心机电设备而非围栏/悬空标识计算主地坪标高）
  const allWorldYs = allModelEntities.map((e) => resolveEntityWorldY(e, scene.entities));
  const coreEquipWorldYs: number[] = [];
  for (const ent of allModelEntities) {
    const ma = ent.components.modelAsset!;
    const offName = resolveOfficialModelName({
      sourcePath: ma.sourcePath,
      sourceUrl: ma.sourceUrl,
      entityName: ent.name,
      parameterScriptMetadata: ma.parameterScriptMetadata,
      fallbackName: '模型',
    });
    if (/围栏|护栏|排号|LED|框架/iu.test(offName)) continue;
    coreEquipWorldYs.push(resolveEntityWorldY(ent, scene.entities));
  }
  const dominantGroundYMeters =
    coreEquipWorldYs.length >= 5
      ? computeClusteredModeNumber(coreEquipWorldYs, 0.005)
      : allWorldYs.length > 0
        ? computeClusteredModeNumber(allWorldYs, 0.005)
        : 0;

  const tierBins = new Map<number, number[]>();
  for (const y of allWorldYs) {
    const bin = Math.round(y / 0.15);
    const list = tierBins.get(bin) ?? [];
    list.push(y);
    tierBins.set(bin, list);
  }
  const elevationTiersMeters = [...tierBins.values()]
    .filter((list) => list.length >= 2)
    .map((list) => computeClusteredModeNumber(list, 0.02))
    .sort((a, b) => a - b)
    .filter((val, idx, arr) => idx === 0 || Math.abs(val - arr[idx - 1]) >= 0.25);
  if (elevationTiersMeters.length === 0 && allWorldYs.length > 0) {
    elevationTiersMeters.push(dominantGroundYMeters);
  }

  const modelTemplates: CadReferenceSceneModelTemplate[] = [];
  let bothClosedBaffleCount = 0;
  let singleClosedBaffleCount = 0;

  for (const group of groupMap.values()) {
    const rep = group.entities[0];
    const ma = rep.components.modelAsset!;
    const paramDefs = ma.parameterConfig?.parameters ?? [];
    const category = inferCategoryFromModelMetadata({
      officialName: group.officialName,
      deviceType: ma.deviceType,
      devType: ma.dataDrivenConfig?.device?.devType,
      sourcePath: ma.sourcePath,
      parameterKeys: paramDefs.map((p) => p.key),
    });

    const ys = group.entities.map((e) => resolveEntityWorldY(e, scene.entities));
    const typicalGroundYMeters = computeClusteredModeNumber(ys, 0.02);

    const sx = computeClusteredModeNumber(
      group.entities.map((e) => e.components?.transform?.scale?.x || 1),
      0.001,
    );
    const sy = computeClusteredModeNumber(
      group.entities.map((e) => e.components?.transform?.scale?.y || 1),
      0.001,
    );
    const sz = computeClusteredModeNumber(
      group.entities.map((e) => e.components?.transform?.scale?.z || 1),
      0.001,
    );
    const typicalScale = {
      x: sx > 0 ? sx : 1,
      y: sy > 0 ? sy : 1,
      z: sz > 0 ? sz : 1,
    };
    const hasNonUnitScale =
      Math.abs(typicalScale.x - 1) > 0.01 ||
      Math.abs(typicalScale.y - 1) > 0.01 ||
      Math.abs(typicalScale.z - 1) > 0.01;

    const yawCounts = new Map<number, number>();
    for (const e of group.entities) {
      const rawDeg = ((e.components?.transform?.rotation?.y || 0) * 180) / Math.PI;
      let normDeg = ((rawDeg + 180) % 360 + 360) % 360 - 180;
      if (Math.abs(normDeg + 180) < 2.5) normDeg = 180;
      const quantized = Math.round(normDeg / 5) * 5;
      yawCounts.set(quantized, (yawCounts.get(quantized) ?? 0) + 1);
    }
    const dominantYawDeg = [...yawCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([deg]) => deg);

    // 逐参数学习默认值（数字取众数/中位数，布尔和字符串取众数）
    const parameterDefaults: ModelParameterValues = {};
    for (const p of paramDefs) {
      if (p.type === 'number') {
        const nums: number[] = [];
        for (const e of group.entities) {
          const v = e.components.modelAsset?.parameterValues?.[p.key];
          if (typeof v === 'number' && Number.isFinite(v)) nums.push(v);
        }
        if (nums.length > 0) {
          parameterDefaults[p.key] = computeClusteredModeNumber(nums, 0.01);
        } else if (typeof p.defaultValue === 'number') {
          parameterDefaults[p.key] = p.defaultValue;
        }
      } else if (p.type === 'boolean') {
        const bools: boolean[] = [];
        for (const e of group.entities) {
          const v = e.components.modelAsset?.parameterValues?.[p.key];
          if (typeof v === 'boolean') bools.push(v);
        }
        const modeVal = computeModePrimitive(bools);
        if (modeVal !== undefined) parameterDefaults[p.key] = modeVal;
      } else if (p.type === 'string' || p.type === 'color' || p.type === 'texture') {
        const strs: string[] = [];
        for (const e of group.entities) {
          const v = e.components.modelAsset?.parameterValues?.[p.key];
          if (typeof v === 'string') strs.push(v);
        }
        const modeVal = computeModePrimitive(strs);
        if (modeVal !== undefined) parameterDefaults[p.key] = modeVal;
      }
    }

    // 统计链条机挡板习惯
    if (paramDefs.some((p) => p.key === 'showPlateA') && paramDefs.some((p) => p.key === 'showPlateB')) {
      for (const e of group.entities) {
        const pv = e.components.modelAsset?.parameterValues ?? {};
        const a = typeof pv.showPlateA === 'boolean' ? pv.showPlateA : true;
        const b = typeof pv.showPlateB === 'boolean' ? pv.showPlateB : true;
        if (a === false && b === false) bothClosedBaffleCount += 1;
        else if (a !== b) singleClosedBaffleCount += 1;
      }
    }

    const stackerTopo =
      category === 'stacker'
        ? inferStackerAxisFromSceneTopology(group.entities, scene.entities)
        : (() => {
            const declared = ma.dataDrivenConfig?.device?.modelForwardAxis;
            if (declared === 'x') return { axis: '+x' as ReferenceForwardAxis, originMode: null };
            if (declared === '-x') return { axis: '-x' as ReferenceForwardAxis, originMode: null };
            if (declared === 'z') return { axis: '+z' as ReferenceForwardAxis, originMode: null };
            if (declared === '-z') return { axis: '-z' as ReferenceForwardAxis, originMode: null };
            return { axis: null, originMode: null };
          })();

    const typicalDimensionsMeters = summarizeTypicalDimensionsFromParams(rep, parameterDefaults);
    const learnedAliases = buildTextAliasesForTemplate(
      group.officialName,
      group.entities.map((e) => e.name),
      category,
    );

    const templateId = `reftpl_${group.packageId ?? createStableProfileId(group.officialName, group.entities.length)}`;
    const assetEntry: AssetEntry = {
      id: `ref_asset_${templateId}`,
      name: group.officialName,
      displayName: group.officialName,
      path: ma.sourcePath,
      sourceUrl: ma.sourceUrl,
      kind: 'model',
      libraryKind: 'model',
      ...(ma.assetRevision ? { assetRevision: ma.assetRevision } : {}),
      ...(ma.deviceType ? { deviceType: ma.deviceType } : {}),
      lengthUnit: ma.lengthUnit ?? 'meter',
      unitScaleToMeters: ma.unitScaleToMeters ?? 1,
      ...(ma.scriptAssets?.length ? { scriptAssets: ma.scriptAssets } : {}),
      ...(ma.parameterScriptMetadata?.length
        ? { parameterScriptMetadata: ma.parameterScriptMetadata }
        : {}),
      ...(ma.animationScriptMetadata?.length
        ? { animationScriptMetadata: ma.animationScriptMetadata }
        : {}),
      ...(ma.parameterConfig ? { parameterConfig: ma.parameterConfig } : {}),
      ...(ma.dataDrivenConfig ? { dataDrivenConfig: ma.dataDrivenConfig } : {}),
      ...(ma.builtInSlotBindingConfig
        ? { builtInSlotBindingConfig: ma.builtInSlotBindingConfig }
        : {}),
      ...(ma.layerChangePlatformBindingConfig
        ? { layerChangePlatformBindingConfig: ma.layerChangePlatformBindingConfig }
        : {}),
      ...(ma.runtimeCapabilities ? { runtimeCapabilities: ma.runtimeCapabilities } : {}),
      ...(ma.metaExtensions ? { metaExtensions: ma.metaExtensions } : {}),
    };

    modelTemplates.push({
      templateId,
      officialName: group.officialName,
      modelPackageId: group.packageId,
      category,
      sourcePath: ma.sourcePath,
      sourceUrl: ma.sourceUrl,
      ...(ma.deviceType ? { deviceType: ma.deviceType } : {}),
      instanceCount: group.entities.length,
      typicalGroundYMeters,
      typicalScale,
      hasNonUnitScale,
      dominantYawDeg,
      inferredForwardAxis: stackerTopo.axis,
      railOriginMode: stackerTopo.originMode,
      parameterDefaults,
      typicalDimensionsMeters,
      learnedAliases,
      assetEntry,
    });
  }

  modelTemplates.sort((a, b) => b.instanceCount - a.instanceCount);

  // 构建 CAD 中文文字锚点映射表（按词长降序、实例频次降序去重，避免短词抢占长词）
  const anchorSeen = new Set<string>();
  const textAnchorMappings: CadReferenceTextAnchorRule[] = [];
  for (const tpl of modelTemplates) {
    // 跳过“排号”“框架”这类纯标识或通用装饰件自动触发文字锚点误匹配
    if (/^(?:排号|框架)$/u.test(tpl.officialName)) continue;
    for (const alias of tpl.learnedAliases) {
      const key = alias.trim().toLowerCase();
      if (!key || anchorSeen.has(key)) continue;
      anchorSeen.add(key);
      textAnchorMappings.push({
        anchorText: alias,
        officialName: tpl.officialName,
        templateId: tpl.templateId,
        category: tpl.category,
        priority: alias === tpl.officialName ? 100 + alias.length : 60 + alias.length,
        typicalDimensionsMeters: tpl.typicalDimensionsMeters,
      });
    }
  }
  textAnchorMappings.sort((a, b) => b.anchorText.length - a.anchorText.length || b.priority - a.priority);

  const handoffBaffleHabit: CadReferenceSceneProfile['handoffBaffleHabit'] =
    bothClosedBaffleCount > 0 && singleClosedBaffleCount > 0
      ? 'mixed'
      : singleClosedBaffleCount > 0
        ? 'stacker_side_closed'
        : bothClosedBaffleCount > 0
          ? 'both_closed'
          : 'unknown';

  return {
    profileId: createStableProfileId(scene.name, allModelEntities.length),
    sceneName: scene.name,
    sourceLabel: options.sourceLabel?.trim() || scene.name,
    loadedAt: options.loadedAt ?? new Date().toISOString(),
    entityCount: scene.entityIds.length,
    modelEntityCount: allModelEntities.length,
    dominantGroundYMeters,
    elevationTiersMeters,
    modelTemplates,
    textAnchorMappings,
    handoffBaffleHabit,
  };
}

/** 将完整参考样板档案压缩为适合写入上下文与 UI 展示的轻量摘要。 */
export function summarizeCadReferenceSceneProfile(
  profile: CadReferenceSceneProfile,
): CadReferenceSceneProfileSummary {
  return {
    profileId: profile.profileId,
    sceneName: profile.sceneName,
    sourceLabel: profile.sourceLabel,
    loadedAt: profile.loadedAt,
    entityCount: profile.entityCount,
    modelEntityCount: profile.modelEntityCount,
    modelGroupCount: profile.modelTemplates.length,
    dominantGroundYMeters: profile.dominantGroundYMeters,
    elevationTiersMeters: [...profile.elevationTiersMeters],
    nonUnitScaleModels: profile.modelTemplates
      .filter((t) => t.hasNonUnitScale)
      .slice(0, 8)
      .map((t) => ({
        officialName: t.officialName,
        scale: [t.typicalScale.x, t.typicalScale.y, t.typicalScale.z],
      })),
    textAnchorCount: profile.textAnchorMappings.length,
    handoffBaffleHabit: profile.handoffBaffleHabit,
    sampleOfficialNames: profile.modelTemplates.slice(0, 12).map((t) => t.officialName),
  };
}

/** 在参考样板中查找与某个模型库资产最匹配的样板模型配置模板（路径/包ID/官方中文名）。 */
export function findReferenceTemplateForAsset(
  profile: CadReferenceSceneProfile | null | undefined,
  asset: {
    path?: string | null;
    sourceUrl?: string | null;
    displayName?: string | null;
    name?: string | null;
    parameterScriptMetadata?: unknown;
  },
): CadReferenceSceneModelTemplate | null {
  if (!profile || profile.modelTemplates.length === 0) return null;

  const normPath = (asset.path ?? '').trim().replace(/\\/g, '/').toLowerCase();
  const pkgId =
    extractModelPackageId(asset.path) ?? extractModelPackageId(asset.sourceUrl);
  const officialName = resolveOfficialModelName({
    sourcePath: asset.path,
    sourceUrl: asset.sourceUrl,
    displayName: asset.displayName,
    entityName: asset.name,
    parameterScriptMetadata: asset.parameterScriptMetadata,
    fallbackName: '',
  }).toLowerCase();
  const pathOfficial = extractOfficialModelNameFromPath(asset.path)?.toLowerCase() ?? '';

  if (normPath) {
    const byPath = profile.modelTemplates.find(
      (t) => t.sourcePath.trim().replace(/\\/g, '/').toLowerCase() === normPath,
    );
    if (byPath) return byPath;
  }
  if (pkgId) {
    const byPkg = profile.modelTemplates.find((t) => t.modelPackageId === pkgId);
    if (byPkg) return byPkg;
  }
  if (pathOfficial) {
    const byPathOfficial = profile.modelTemplates.find(
      (t) => t.officialName.trim().toLowerCase() === pathOfficial,
    );
    if (byPathOfficial) return byPathOfficial;
  }
  if (officialName) {
    const exact = profile.modelTemplates.find(
      (t) => t.officialName.trim().toLowerCase() === officialName,
    );
    if (exact) return exact;
    const aliasHit = profile.modelTemplates.find((t) =>
      t.learnedAliases.some((a) => a.trim().toLowerCase() === officialName),
    );
    if (aliasHit) return aliasHit;
  }
  return null;
}

const REF_ANCHOR_PACKAGING_NOISE_REGEX =
  /木箱|台\/箱|套\/箱|日产能|两班|用量|利旧|办公室|门卫|大厅|参观点|停车位|水龙头|压缩空气|不良品|铁屑|洗手池|饮水机|安全出口|物流门|图例|设计说明|备注/iu;

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 根据 CAD 文字标注在参考样板中匹配最精准的设备锚点规则（按最长词优先，英文短词严守单词边界并过滤包装木箱/说明噪声）。 */
export function matchReferenceTextAnchor(
  profile: CadReferenceSceneProfile | null | undefined,
  rawText: string,
): CadReferenceTextAnchorRule | null {
  if (!profile || profile.textAnchorMappings.length === 0) return null;
  const clean = rawText.replace(/\s+/gu, ' ').trim();
  if (!clean) return null;
  if (REF_ANCHOR_PACKAGING_NOISE_REGEX.test(clean)) return null;
  const lower = clean.toLowerCase();

  for (const rule of profile.textAnchorMappings) {
    const needle = rule.anchorText.trim().toLowerCase();
    if (!needle) continue;
    const isAsciiOnly = /^[a-z0-9_-]+$/i.test(needle);
    if (isAsciiOnly) {
      const boundary = new RegExp(`(?:^|[^a-z0-9])${escapeRegexLiteral(needle)}(?:$|[^a-z0-9])`, 'i');
      if (boundary.test(clean)) {
        return rule;
      }
    } else if (lower === needle || lower.includes(needle)) {
      return rule;
    }
  }
  return null;
}
