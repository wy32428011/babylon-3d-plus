import type { ClickEventBindingComponent, ClickEventBindingDeviceSlot, ClickEventBindingDeviceType, ClickEventBindingEffect, ClickEventBindingEvent, ClickEventBindingEventType } from './components';
import { normalizeDataPlatformScreenUrl } from './dataPlatformScreenUrl';
import { buildDeviceContext, type ModelDeviceContext } from './deviceContext';
import type { SceneDocument } from './SceneDocument';
import { getSceneClickEventBindingEntities } from './sceneDerivedIndex';
import { createId } from '../../shared/ids';
import { getClickEventModelResourceKey, matchesClickEventModelIdentity, normalizeClickEventModelResourceKey } from '../../../electron/shared/clickEventModelIdentity';
import { normalizeDataPlatformModelIdentity, type DataPlatformModelIdentity } from '../../../electron/shared/sceneModelUpdatePlan';
import { stopperClickAdapter } from '../../runtime/babylon/effects/painting-line/paintingLineStopperClickRegistry';

/** 点击事件绑定从项目资源库读取的最小资产快照，避免领域模型反向依赖带图片资源的 UI 资产模块。 */
type ClickEventBindingSourceAsset = {
  id: string;
  name: string;
  path: string;
  sourceUrl: string;
  kind: string;
  libraryKind?: 'model' | 'environment';
  assetRevision?: string;
  thumbnailUrl?: string;
  displayName?: string;
  dataPlatformSourceKey?: string;
  dataPlatformResourceId?: string;
};

/** 身份缺失或暂时不可解析不能清空合法历史槽位，留待中台验证后补齐。 */
function readDeviceModelIdentity(value: unknown): DataPlatformModelIdentity | undefined {
  try { return normalizeDataPlatformModelIdentity(value); } catch { return undefined; }
}

/** 单个绑定允许配置的最大设备类型数。 */
export const CLICK_EVENT_BINDING_MAX_DEVICE_TYPES = 64;

/** 单个绑定允许配置的最大事件数。 */
export const CLICK_EVENT_BINDING_MAX_EVENTS = 16;

/** 绑定触发的聚焦动画时长（毫秒），比相机默认 200ms 更有推进感。 */
export const CLICK_EVENT_FOCUS_DURATION_MS = 600;

/** 点击事件聚焦距离倍率：恰好容纳目标的基础上再退远约一格，避免相机贴脸。 */
export const CLICK_EVENT_FOCUS_RADIUS_SCALE = 1.4;

const AUTHORIZED_CLICK_EVENT_ASSET_URL_PREFIX = 'editor-asset://local/';
const CLICK_EVENT_BINDING_TEXT_MAX_LENGTH = 256;
const CLICK_EVENT_BINDING_ID_MAX_LENGTH = 128;
const DATA_PLATFORM_SCREEN_CHART_ID_PREFIX = 'data-platform-screen:';

const PAINTING_LINE_STOPPER = 'painting-line-stopper';
const CLICK_EVENT_BINDING_EVENT_TYPES: readonly ClickEventBindingEventType[] = ['click', 'click-cell'];
const CLICK_EVENT_BINDING_EFFECTS: readonly ClickEventBindingEffect[] = ['highlight', 'focus', 'follow', 'show-chart', 'open-inspection-detail'];

/** 判断值是否为普通 JSON 对象，避免带原型对象进入场景状态。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

/** 清理字符串字段，非字符串回退为空字符串。 */
function sanitizeText(value: unknown, maxLength = CLICK_EVENT_BINDING_TEXT_MAX_LENGTH): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/** 深拷贝可序列化 JSON 值，用于阻断 UI 与场景文档之间的可变引用。 */
function cloneJsonValue<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value)) as T;
}

/** 旧版点击绑定只保存图表库稳定 ID，从受管大屏 ID 中恢复项目与大屏标识。 */
function parseLegacyDataPlatformScreenChartId(chartId: string): { projectId: string; screenId: string } | null {
  if (!chartId.startsWith(DATA_PLATFORM_SCREEN_CHART_ID_PREFIX)) return null;
  const identifiers = chartId.slice(DATA_PLATFORM_SCREEN_CHART_ID_PREFIX.length).split(':');
  if (identifiers.length !== 2) return null;
  const projectId = sanitizeText(identifiers[0], CLICK_EVENT_BINDING_ID_MAX_LENGTH);
  const screenId = sanitizeText(identifiers[1], CLICK_EVENT_BINDING_ID_MAX_LENGTH);
  return projectId && screenId ? { projectId, screenId } : null;
}

/** 创建一条事件配置，默认点击 + 高亮。 */
export function createClickEventBindingEvent(): ClickEventBindingEvent {
  return {
    id: createId('click_event'),
    eventType: 'click',
    effects: ['highlight'],
  };
}

/** 创建一份空点击事件绑定组件，默认带一条 点击 + 高亮/聚焦 事件。 */
export function createDefaultClickEventBindingComponent(): ClickEventBindingComponent {
  return {
    deviceSlots: [],
    events: [{ ...createClickEventBindingEvent(), effects: ['highlight', 'focus'] }],
  };
}

/**
 * 创建生成器实体（模型生成器/设备产生器/涂装线产生器）默认的点击事件绑定。
 * 作用域是生成器产物本身，不需要设备类型槽位；事件留空表示尚未接管产物点击。
 */
export function createGeneratorClickEventBindingComponent(): ClickEventBindingComponent {
  return { deviceSlots: [], events: [] };
}

/** 从导入模型资产创建设备类型条目；内置基础网格没有模型包来源，不接受。 */
export function createClickEventBindingDeviceTypeFromAsset(
  asset: ClickEventBindingSourceAsset,
): ClickEventBindingDeviceType | null {
  if (asset.kind !== 'model' || asset.libraryKind !== 'model') return null;
  if (!asset.sourceUrl.startsWith(AUTHORIZED_CLICK_EVENT_ASSET_URL_PREFIX)) return null;
  const thumbnailUrl = asset.thumbnailUrl?.startsWith(AUTHORIZED_CLICK_EVENT_ASSET_URL_PREFIX)
    ? asset.thumbnailUrl
    : undefined;
  const [kind, resourceId, modelPath] = getClickEventModelResourceKey(asset.sourceUrl)?.split(':') ?? [];
  const identity = asset.dataPlatformSourceKey && (!asset.dataPlatformResourceId || asset.dataPlatformResourceId === resourceId)
    ? readDeviceModelIdentity({ sourceKey: asset.dataPlatformSourceKey, kind, resourceId, modelPath }) : undefined;

  return {
    id: createId('click_event_device'),
    assetId: asset.id,
    displayName: asset.displayName?.trim() || asset.name.trim() || '导入模型',
    sourcePath: asset.path,
    sourceUrl: asset.sourceUrl,
    ...(asset.assetRevision ? { assetRevision: asset.assetRevision } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(identity ? { dataPlatformModel: identity } : {}),
  };
}

/** 清理单个设备类型条目；缺失匹配主键 sourceUrl 的条目会被过滤。 */
function sanitizeClickEventBindingDeviceType(value: unknown): ClickEventBindingDeviceType | null {
  if (!isPlainObject(value)) return null;
  const sourcePath = sanitizeText(value.sourcePath, 1024);
  const sourceUrl = sanitizeText(value.sourceUrl, 1024);
  if (!sourcePath || !sourceUrl || !sourceUrl.startsWith(AUTHORIZED_CLICK_EVENT_ASSET_URL_PREFIX)) {
    return null;
  }

  const id = sanitizeText(value.id, CLICK_EVENT_BINDING_ID_MAX_LENGTH) || createId('click_event_device');
  // 旧发布包会移除仅用于编辑期追溯的 assetId；点击匹配以 sourceUrl 为准，不能因此丢弃整个绑定。
  const assetId = sanitizeText(value.assetId, CLICK_EVENT_BINDING_ID_MAX_LENGTH) || id;
  const thumbnailUrl = sanitizeText(value.thumbnailUrl, 1024);
  const assetRevision = sanitizeText(value.assetRevision, 128);
  const identity = readDeviceModelIdentity(value.dataPlatformModel);
  const resourceKey = normalizeClickEventModelResourceKey(value.resourceKey) ?? undefined;
  const localPathSha256 = typeof value.localPathSha256 === 'string' && /^[0-9a-f]{64}$/.test(value.localPathSha256)
    ? value.localPathSha256
    : undefined;
  const portablePathSha256 = typeof value.portablePathSha256 === 'string' && /^[0-9a-f]{64}$/.test(value.portablePathSha256)
    ? value.portablePathSha256
    : undefined;

  return {
    id,
    assetId,
    displayName: sanitizeText(value.displayName) || '导入模型',
    sourcePath,
    sourceUrl,
    ...(assetRevision ? { assetRevision } : {}),
    ...(identity ? { dataPlatformModel: identity } : {}),
    ...(resourceKey ? { resourceKey } : {}),
    ...(localPathSha256 ? { localPathSha256 } : {}),
    ...(portablePathSha256 ? { portablePathSha256 } : {}),
    ...(thumbnailUrl && thumbnailUrl.startsWith(AUTHORIZED_CLICK_EVENT_ASSET_URL_PREFIX) ? { thumbnailUrl } : {}),
  };
}

/** 清理单个设备类型槽位；deviceType 为 null 的空槽合法保留，非法条目降级为空槽。 */
function sanitizeClickEventBindingDeviceSlot(value: unknown): ClickEventBindingDeviceSlot | null {
  if (!isPlainObject(value)) return null;
  const id = sanitizeText(value.id, CLICK_EVENT_BINDING_ID_MAX_LENGTH) || createId('click_event_slot');
  if (value.deviceType === null || value.deviceType === undefined) {
    return { id, deviceType: null };
  }
  return { id, deviceType: sanitizeClickEventBindingDeviceType(value.deviceType) };
}

/** 清理单条事件配置；非法事件类型回退 click，效果数组限枚举且去重。chart 仅在含 show-chart 效果时保留。 */
function sanitizeClickEventBindingEvent(value: unknown): ClickEventBindingEvent | null {
  if (!isPlainObject(value)) return null;
  const eventType = CLICK_EVENT_BINDING_EVENT_TYPES.includes(value.eventType as ClickEventBindingEventType)
    ? value.eventType as ClickEventBindingEventType
    : 'click';
  const stopper = value.target === PAINTING_LINE_STOPPER;
  const effects = Array.isArray(value.effects)
    ? CLICK_EVENT_BINDING_EFFECTS.filter((effect) => (value.effects as unknown[]).includes(effect))
    : [];
  let chart: ClickEventBindingEvent['chart'];
  if (effects.includes('show-chart') && isPlainObject(value.chart)) {
    const chartId = sanitizeText(value.chart.id, CLICK_EVENT_BINDING_ID_MAX_LENGTH);
    if (chartId) {
      const projectId = sanitizeText(value.chart.projectId, CLICK_EVENT_BINDING_ID_MAX_LENGTH);
      const screenId = sanitizeText(value.chart.screenId, CLICK_EVENT_BINDING_ID_MAX_LENGTH);
      const screen = projectId && screenId
        ? { projectId, screenId }
        : parseLegacyDataPlatformScreenChartId(chartId);
      const thumbnailUrl = normalizeDataPlatformScreenUrl(value.chart.thumbnailUrl);
      chart = {
        id: chartId,
        ...(screen ?? {}),
        name: sanitizeText(value.chart.name) || '数据中台大屏',
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
      };
    }
  }
  let highlight: ClickEventBindingEvent['highlight'];
  if (effects.includes('highlight') && isPlainObject(value.highlight) && value.highlight.excludeFixedTrack === true) {
    highlight = { excludeFixedTrack: true };
  }
  return {
    id: sanitizeText(value.id, CLICK_EVENT_BINDING_ID_MAX_LENGTH) || createId('click_event'),
    eventType,
    ...(stopper ? { target: PAINTING_LINE_STOPPER } : {}),
    effects,
    ...(chart ? { chart } : {}),
    ...(highlight ? { highlight } : {}),
  };
}

/**
 * 清理点击事件绑定组件，非法槽位与事件会被过滤。
 * 兼容旧版单事件格式：无 events 但存在顶层 eventType/effects 时迁移为单条事件。
 */
export function sanitizeClickEventBindingComponent(value: unknown): ClickEventBindingComponent {
  if (!isPlainObject(value)) return createDefaultClickEventBindingComponent();

  const deviceSlots = Array.isArray(value.deviceSlots)
    ? value.deviceSlots
        .slice(0, CLICK_EVENT_BINDING_MAX_DEVICE_TYPES)
        .map(sanitizeClickEventBindingDeviceSlot)
        .filter((item): item is ClickEventBindingDeviceSlot => item !== null)
    : [];

  let events: ClickEventBindingEvent[];
  if (Array.isArray(value.events)) {
    events = value.events
      .slice(0, CLICK_EVENT_BINDING_MAX_EVENTS)
      .map(sanitizeClickEventBindingEvent)
      .filter((item): item is ClickEventBindingEvent => item !== null);
  } else if (value.eventType !== undefined || value.effects !== undefined) {
    events = [sanitizeClickEventBindingEvent(value)].filter((item): item is ClickEventBindingEvent => item !== null);
  } else {
    events = [];
  }

  return { deviceSlots, events };
}

/** 深拷贝点击事件绑定组件，避免设备类型数组被外部直接修改。 */
export function cloneClickEventBindingComponent(component: ClickEventBindingComponent): ClickEventBindingComponent {
  return cloneJsonValue(component);
}

/**
 * 运行态查找命中的点击事件绑定：精确 URL、同一中台资源的包内模型路径，
 * 或组合固定包成员保留的原始模型类型标识（含解组后成员）均可命中；
 * 多个绑定覆盖同一设备类型时按场景实体顺序取第一个。
 */
export function findClickEventBindingForEntity(
  scene: SceneDocument,
  entityId: string,
): { bindingEntityId: string; component: ClickEventBindingComponent } | null {
  const modelAsset = scene.entities[entityId]?.components.modelAsset;
  if (!modelAsset?.sourceUrl) return null;

  for (const entity of getSceneClickEventBindingEntities(scene)) {
    const component = entity.components.clickEventBinding;
    if (!component) continue;
    if (component.deviceSlots.some((slot) => slot.deviceType && matchesClickEventModelIdentity(modelAsset, slot.deviceType))) {
      return { bindingEntityId: entity.id, component };
    }
  }
  return null;
}

/** 命中货格反解结果：locatorEntityId 为内置货格（虚拟定位线框）实体，坐标为业务 排-列-层。 */
export type ClickEventBindingPickedCell = {
  locatorEntityId: string;
  row: number;
  column: number;
  layer: number;
};

/**
 * 运行/发布态点击决策：场景存在已注册设备类型的绑定时点击行为全接管。screen 为发布 Viewer 可请求宿主切换的大屏标识。
 * reportAssetCode 用于实体自身取不到资产编号的场合（生成器产物）：命中实体不是 modelAsset 载体时覆盖上报编号。
 * generatedUnit 标记命中的是生成器产物：高亮/聚焦落在产物自身，事件载荷据此说明产物身份与承运设备。
 */
/** trigger 决议的具体形状，供生成器产物路径在创建后附加 generatedUnit。 */
export type ClickEventBindingTriggerResolution = { kind: 'trigger'; entityId: string; effects: ClickEventBindingEffect[]; highlightExcludeFixedTrack?: boolean; chartId?: string; screen?: { projectId: string; screenId: string }; reportAssetCode?: string; generatedUnit?: ClickEventGeneratedUnitInfo };

export type ClickEventBindingClickResolution =
  | { kind: 'pass-through' }
  | { kind: 'clear' }
  | { kind: 'ignore' }
  | ClickEventBindingTriggerResolution
  | {
    kind: 'trigger-cell';
    entityId: string;
    locatorEntityId: string;
    cell: { row: number; column: number; layer: number };
    effects: ClickEventBindingEffect[];
    chartId?: string;
    screen?: { projectId: string; screenId: string };
    reportAssetCode?: string;
  };

/**
 * 只有货架类宿主的内置货格才算可点击单元：其绑定声明了列+层维度映射（多格货位）；
 * conveyor 类模型的站台（如 enablePlatform）也是内置绑定但只有单一台面，不算单元。
 */
function isShelfCellLocator(scene: SceneDocument, locatorEntityId: string): boolean {
  const binding = scene.entities[locatorEntityId]?.components.locator?.builtInBinding;
  if (!binding || binding.kind === 'layerChangePlatform') return false;
  const config = scene.entities[binding.hostEntityId]?.components.modelAsset?.builtInSlotBindingConfig;
  return Boolean(config?.dimensionMapping.columns && config.dimensionMapping.layers);
}

/**
 * 判定一次运行/发布态点击的行为：
 * 场景无有效注册（无绑定或全部空槽）→ pass-through 走默认点击；
 * 接管中点空白 → clear 清除高亮；点未注册模型 → ignore 无任何效果；
 * 命中注册设备时点击单元优先：配了 click-cell 且反解到货架类货格 → trigger-cell 按事件效果执行；
 * 否则配了 click → trigger 按事件效果执行；两者都没配 → ignore。
 */
export function resolveClickEventBindingClick(
  scene: SceneDocument,
  pickedEntityId: string | null,
  pickedCell?: ClickEventBindingPickedCell | null,
): ClickEventBindingClickResolution {
  const takeoverActive = getSceneClickEventBindingEntities(scene).some((entity) => (
    entity.components.clickEventBinding?.deviceSlots.some((slot) => slot.deviceType !== null) ?? false
  ));
  if (!takeoverActive) return { kind: 'pass-through' };
  if (!pickedEntityId) return { kind: 'clear' };

  const hit = findClickEventBindingForEntity(scene, pickedEntityId);
  if (!hit) return { kind: 'ignore' };

  const cellEvent = hit.component.events.find((event) => event.eventType === 'click-cell');
  if (cellEvent && pickedCell && isShelfCellLocator(scene, pickedCell.locatorEntityId)) {
    return {
      kind: 'trigger-cell',
      entityId: pickedEntityId,
      locatorEntityId: pickedCell.locatorEntityId,
      cell: { row: pickedCell.row, column: pickedCell.column, layer: pickedCell.layer },
      effects: cellEvent.effects,
      ...(cellEvent.chart ? { chartId: cellEvent.chart.id } : {}),
      ...(cellEvent.chart?.projectId && cellEvent.chart.screenId
        ? { screen: { projectId: cellEvent.chart.projectId, screenId: cellEvent.chart.screenId } }
        : {}),
    };
  }

  const matchedEvent = hit.component.events.find((event) => event.eventType === 'click');
  if (!matchedEvent) return { kind: 'ignore' };
  return createClickEventTriggerResolution(matchedEvent, pickedEntityId);
}

/** 把一条点击事件配置展开为 trigger 决议，效果参数按需带上。 */
export function createClickEventTriggerResolution(
  event: ClickEventBindingEvent,
  entityId: string,
  reportAssetCode?: string,
): ClickEventBindingTriggerResolution {
  const resolution: ClickEventBindingTriggerResolution = { kind: 'trigger', entityId, effects: event.effects };
  if (event.highlight?.excludeFixedTrack === true) resolution.highlightExcludeFixedTrack = true;
  const chart = event.chart;
  if (chart) {
    resolution.chartId = chart.id;
    if (chart.projectId && chart.screenId) {
      resolution.screen = { projectId: chart.projectId, screenId: chart.screenId };
    }
  }
  if (reportAssetCode) resolution.reportAssetCode = reportAssetCode;
  return resolution;
}

/** 生成器产物（货箱或动态设备实例）的运行态点击命中；由 SceneRuntime 拾取提供。 */
export type GeneratedUnitClickHit = {
  /** 携带 clickEventBinding 的生成器实体：模型生成器、设备产生器或涂装线产生器。 */
  bindingEntityId: string;
  /** 上报给宿主页面的资产编号：动态设备实例、停止器为自身编号，货箱为承运设备编号。 */
  assetCode: string;
  /** 高亮与聚焦目标：产物或停止器的运行态合成 id。 */
  highlightEntityId: string;
  /** 产物类别：模型生成器货箱、设备产生器动态实例、涂装线小车或线体停止器。 */
  unitKind: 'cargo' | 'spawned-device' | 'painting-line-stopper';
  /** 货箱箱号；匿名货缺失。 */
  containerCode?: string;
  /** 货箱点击瞬间的承运设备实体 id。 */
  hostEntityId?: string;
  /** 动态设备派生所选中的模板实体 id。 */
  templateEntityId?: string;
  /** 涂装线停止器所属线体实体与业务节点 id。 */
  mapEntityId?: string;
  stopperId?: string;
};

/** 命中生成器产物时附着在决议上的产物身份与承运设备信息，供事件载荷与日志使用。 */
export type ClickEventGeneratedUnitInfo = {
  kind: 'cargo' | 'spawned-device' | 'painting-line-stopper';
  /** 货箱箱号（匿名货缺失）。 */
  containerCode?: string;
  /** 动态设备实例或停止器自身编号。 */
  assetCode?: string;
  /** 货箱点击瞬间的承运设备；动态设备实例与停止器无承运关系时缺失。 */
  host?: { entityId: string; assetCode?: string; name?: string };
  /** 设备/涂装线产生器实体 id。 */
  spawnerEntityId?: string;
  /** 动态设备派生所选中的模板实体 id。 */
  templateEntityId?: string;
  /** 涂装线停止器所属线体及业务节点。 */
  mapEntityId?: string;
  stopperId?: string;
};

/**
 * 判定生成器产物的点击行为：生成器未配置绑定或未配置点击事件时返回 null，点击回落到常规拾取。
 * 生成器绑定的作用域就是本生成器产物，不需要设备类型槽位注册。
 */
export function resolveGeneratedUnitClick(
  scene: SceneDocument,
  hit: GeneratedUnitClickHit,
): ClickEventBindingClickResolution | null {
  if (hit.stopperId) return stopperClickAdapter.s(scene, hit);
  const component = scene.entities[hit.bindingEntityId]?.components.clickEventBinding;
  if (!component) return null;
  const matchedEvent = component.events.find((event) => event.eventType === 'click' && !event.target);
  if (!matchedEvent) return null;
  const assetCode = hit.assetCode.trim();
  const hostEntity = hit.hostEntityId ? scene.entities[hit.hostEntityId] : undefined;
  const hostAssetCode = hostEntity?.components.modelAsset?.assetCode?.trim();
  const generatedUnit: ClickEventGeneratedUnitInfo = hit.unitKind === 'cargo'
    ? {
      kind: 'cargo',
      ...(hit.containerCode ? { containerCode: hit.containerCode } : {}),
      ...(hit.hostEntityId
        ? {
          host: {
            entityId: hit.hostEntityId,
            ...(hostAssetCode ? { assetCode: hostAssetCode } : {}),
            ...(hostEntity?.name ? { name: hostEntity.name } : {}),
          },
        }
        : {}),
    }
    : {
      kind: 'spawned-device',
      ...(assetCode ? { assetCode } : {}),
      ...(hit.bindingEntityId ? { spawnerEntityId: hit.bindingEntityId } : {}),
      ...(hit.templateEntityId ? { templateEntityId: hit.templateEntityId } : {}),
    };
  return {
    ...createClickEventTriggerResolution(matchedEvent, hit.highlightEntityId, assetCode || undefined),
    generatedUnit,
  };
}

/**
 * 命中后需通知宿主页面的点击事件载荷：模型资产编号、货格库位（点击单元时的 排-列-层）与 show-chart 图表id。
 * 命中生成器产物时 unit 说明被点击产物身份（货箱箱号/动态设备编号），host 为点击瞬间的承运设备；
 * assetCode 保持原语义（货箱场景为承运设备编号），host 是其结构化补充。
 */
export type ClickEventAssetClickedPayload = Partial<ModelDeviceContext> & {
  assetCode?: string;
  slot?: { row: number; column: number; layer: number };
  chartId?: string;
  unit?: { kind: 'cargo' | 'spawned-device' | 'painting-line-stopper'; containerCode?: string; assetCode?: string };
  host?: { entityId: string; assetCode?: string; name?: string };
};

/**
 * 由点击决策构造发送给宿主页面的 show-chart 事件载荷；
 * 仅在 trigger/trigger-cell 且效果含 show-chart 时返回载荷，其余情况返回 null。
 */
export function buildClickEventAssetClickedPayload(
  scene: SceneDocument,
  resolution: ClickEventBindingClickResolution,
): ClickEventAssetClickedPayload | null {
  if (resolution.kind !== 'trigger' && resolution.kind !== 'trigger-cell') return null;
  if (!resolution.effects.includes('show-chart')) return null;
  // 生成器产物的上报编号来自拾取上下文（产物自身或宿主设备），不落在命中实体的 modelAsset 上。
  const assetCode = resolution.reportAssetCode?.trim()
    || scene.entities[resolution.entityId]?.components.modelAsset?.assetCode?.trim();
  const generatedUnit = resolution.kind === 'trigger' ? resolution.generatedUnit : undefined;
  const context = buildDeviceContext(scene, resolution.entityId, generatedUnit ? {
    unitKind: generatedUnit.kind,
    assetCode: assetCode ?? '',
    highlightEntityId: resolution.entityId,
    hostEntityId: generatedUnit.host?.entityId,
    spawnerEntityId: generatedUnit.spawnerEntityId,
    templateEntityId: generatedUnit.templateEntityId,
  } : undefined);
  const payload: ClickEventAssetClickedPayload = { ...(context ?? {}) };
  if (assetCode) payload.assetCode = assetCode;
  if (resolution.kind === 'trigger-cell') payload.slot = { ...resolution.cell };
  if (resolution.chartId) payload.chartId = resolution.chartId;
  if (generatedUnit) {
    payload.unit = { kind: generatedUnit.kind };
    if (generatedUnit.containerCode) payload.unit.containerCode = generatedUnit.containerCode;
    if (generatedUnit.assetCode) payload.unit.assetCode = generatedUnit.assetCode;
    if (generatedUnit.host) payload.host = { ...generatedUnit.host };
  }
  return payload;
}
