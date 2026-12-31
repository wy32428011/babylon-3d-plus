import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { ModelDataDrivenConfig, TelemetryBindingComponent } from '../model/telemetryBinding';
import {
  collectPaintingLineStopperCatalog,
  findAutoPaintingLineLiftStoppers,
  validatePaintingLineLiftStopperFields,
} from '../model/paintingLineLift';
import {
  createDefaultTelemetryBinding,
  isGeoTelemetryCoordinateMode,
  normalizeTelemetryBindingComponent,
} from '../model/telemetryBinding';
import { deviceTelemetryStore } from '../../runtime/mqtt/deviceTelemetry';
import { telemetryRuntimeDiagnosticsStore, type TelemetryRuntimeDiagnosticSnapshot } from '../../runtime/mqtt/telemetryRuntimeDiagnostics';
import { useEditorStore } from '../store/editorStore';
import type { SceneDocument } from '../model/SceneDocument';
import { SearchableSelect } from '../ui/SearchableSelect';
import { ConveyorSurfaceArrowsInspector } from './ConveyorSurfaceArrowsInspector';
import { StackerMotionArrowsInspector } from './StackerMotionArrowsInspector';
import { RgvMotionArrowsInspector } from './RgvMotionArrowsInspector';
import { LiftMotionArrowsInspector } from './LiftMotionArrowsInspector';
import { RobotJointCalibrationInspector } from './RobotJointCalibrationInspector';
import { TelemetryGeoFieldsEditor } from './TelemetryGeoFieldsEditor';
import { gisGeofenceAlarmStore } from '../../runtime/babylon/gis/gisGeofenceEvaluator';

/** RGV 列绑定/提升机层绑定共用的目标选项：除自身外的 conveyor 设备。 */
function buildConveyorTargetOptions(scene: SceneDocument, excludeEntityId: string): { id: string; name: string }[] {
  return scene.entityIds
    .filter((entityId) => {
      if (entityId === excludeEntityId) return false;
      const entity = scene.entities[entityId];
      return entity?.components.telemetryBinding?.deviceType === 'conveyor';
    })
    .map((entityId) => ({ id: entityId, name: scene.entities[entityId]?.name ?? entityId }));
}

type Props = {
  entityId: string;
  binding: TelemetryBindingComponent | undefined;
  dataDrivenConfig: ModelDataDrivenConfig | null;
  disabled: boolean;
  modelAssetCode: string;
  secondAssetCodeRequired?: boolean;
  onChange: (binding: TelemetryBindingComponent | null) => void;
  onRestoreDefault: () => void;
};

/** 克隆绑定，避免 Inspector 表单直接修改 Zustand 状态引用。 */
function cloneBinding(binding: TelemetryBindingComponent): TelemetryBindingComponent {
  return JSON.parse(JSON.stringify(binding)) as TelemetryBindingComponent;
}

/** 摘要渲染用的宽松对象守卫，不要求原型纯净。 */
function isPlainObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 把单条 specialized motion/cargo 配置压成一行只读摘要：数值平铺，短数组列内容，长数组只报数量，嵌套对象递归压行。 */
function formatSpecializedEntry(config: unknown, depth = 0): string {
  if (!isPlainObjectLike(config)) return '—';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    // 兜底正则信息量低且长，摘要不展示
    if (key === 'fallbackPattern') continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      parts.push(`${key} ${value}`);
    } else if (typeof value === 'string' && value.length > 0) {
      parts.push(`${key} ${value}`);
    } else if (Array.isArray(value)) {
      const items = value.filter((item): item is string => typeof item === 'string' && item.length > 0);
      if (items.length === 0) continue;
      parts.push(items.length <= 4 ? `${key} [${items.join(', ')}]` : `${key} ${items.length} 项`);
    } else if (isPlainObjectLike(value)) {
      if ('min' in value || 'max' in value) {
        parts.push(`${key} ${String(value.min ?? '-∞')}~${String(value.max ?? '+∞')}`);
        continue;
      }
      const entries = Object.entries(value);
      if (entries.length > 0 && entries.every(([, item]) => typeof item === 'number' && Number.isFinite(item))) {
        parts.push(`${key} ${entries.map(([k, v]) => `${k}→${String(v)}`).join(', ')}`);
      } else if (depth === 0) {
        const nested = formatSpecializedEntry(value, depth + 1);
        if (nested !== '—') parts.push(`${key}（${nested}）`);
      }
    }
  }
  return parts.length > 0 ? parts.join(' · ') : '—';
}

/** specialized 模型的 dataDriven 只读摘要：默认映射来自模型包，实例级覆盖在各自绑定编辑器中维护。 */
function SpecializedDataDrivenSummary(props: { config: ModelDataDrivenConfig | null }) {
  const motion = props.config?.specializedMotion ?? {};
  const cargo = props.config?.cargo ?? {};
  const device = props.config?.device;
  const deviceParts: string[] = [];
  if (typeof device?.calibrationRate === 'number') deviceParts.push(`calibrationRate ${device.calibrationRate}`);
  if (typeof device?.rpmToMetersPerSecond === 'number') deviceParts.push(`rpmToMetersPerSecond ${device.rpmToMetersPerSecond}`);
  const motionEntries = Object.entries(motion);
  const cargoEntries = Object.entries(cargo);

  return (
    <div className="telemetry-specialized-summary">
      <p className="muted">
        专用 {device?.devType ?? ''} 驱动接管：默认通道映射由模型包 dataDriven 声明，此处只读；实例级校准在上方对应配置区修改。
      </p>
      {motionEntries.map(([key, value]) => (
        <p className="muted" key={`motion-${key}`}>motion.{key}：{formatSpecializedEntry(value)}</p>
      ))}
      {cargoEntries.map(([key, value]) => (
        <p className="muted" key={`cargo-${key}`}>cargo.{key}：{formatSpecializedEntry(value)}</p>
      ))}
      {deviceParts.length > 0 ? <p className="muted">device：{deviceParts.join(' · ')}</p> : null}
    </div>
  );
}

/** 货箱生成器绑定：独立于遥测绑定入口，所有模型都可选择货箱模板来源。 */
export function CargoGeneratorInspector(props: {
  binding: TelemetryBindingComponent | undefined;
  modelDevType: string | undefined;
  disabled: boolean;
  onChange: (binding: TelemetryBindingComponent | null) => void;
}) {
  const scene = useEditorStore((state) => state.scene);
  const generatorOptions = scene.entityIds
    .map((entityId) => scene.entities[entityId])
    .filter((entity) => entity?.components.modelGenerator)
    .map((entity) => ({ id: entity!.id, name: entity!.name }));
  const cargoGeneratorMissing = Boolean(
    props.binding?.cargoGeneratorId && !generatorOptions.some((option) => option.id === props.binding?.cargoGeneratorId),
  );
  const sceneDefaultGeneratorId = scene.sceneSettings.defaultCargoGeneratorId;
  const sceneDefaultGeneratorName = sceneDefaultGeneratorId
    ? scene.entities[sceneDefaultGeneratorId]?.name ?? null
    : null;
  const unboundLabel = sceneDefaultGeneratorName
    ? `未绑定（跟随场景默认：${sceneDefaultGeneratorName}）`
    : '未绑定（内置立方体）';

  /** 无遥测绑定的模型直接创建默认绑定再写入 cargoGeneratorId。 */
  function handleGeneratorChange(generatorId: string | undefined): void {
    const merged = cloneBinding(props.binding ?? createDefaultTelemetryBinding(props.modelDevType ?? 'device'));
    if (generatorId) merged.cargoGeneratorId = generatorId;
    else delete merged.cargoGeneratorId;
    const next = normalizeTelemetryBindingComponent(merged);
    if (next) props.onChange(next);
  }

  return (
    <fieldset className="transform-fieldset">
      <legend>货箱生成器</legend>
      <label className="inspector-row">
        <span>模板来源</span>
        <SearchableSelect
          disabled={props.disabled}
          options={[{ value: '__none__', label: unboundLabel }, ...generatorOptions.map((option) => ({ value: option.id, label: option.name }))]}
          value={props.binding?.cargoGeneratorId || '__none__'}
          onChange={(value) => handleGeneratorChange(value !== '__none__' ? value : undefined)}
        />
      </label>
      {cargoGeneratorMissing ? <p className="telemetry-runtime-error">绑定的模型生成器已被删除，运行时将回退场景默认或内置立方体。</p> : null}
      <p className="muted">堆垛机/输送线/RGV/提升机 取放货时按所选模型生成器渲染货箱；未绑定时跟随场景设置中的默认模板。</p>
    </fieldset>
  );
}

/** 格式化运行时毫秒时间戳，缺失时展示占位符。 */
function formatTimestamp(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return new Date(value).toLocaleString();
}

/** 将标准化字段压缩为只读 JSON 文本，避免 Inspector 写回文档状态。 */
function formatFields(fields: Record<string, unknown>): string {
  const keys = Object.keys(fields);
  return keys.length === 0 ? '—' : JSON.stringify(fields, null, 2);
}

/** 根据诊断布尔值生成用户可读状态。 */
function formatDiagnosticStatus(diagnostic: TelemetryRuntimeDiagnosticSnapshot | null): string {
  if (!diagnostic) return '等待运行时';
  if (diagnostic.conflict) return '绑定冲突';
  if (diagnostic.stale) return '断流 / stale';
  if (diagnostic.faulted) return '故障';
  if (diagnostic.online) return '在线';
  return '离线';
}

const subscribeDiagnostics = (listener: () => void) => telemetryRuntimeDiagnosticsStore.subscribe(listener);
const subscribeGeofenceAlarms = (listener: () => void) => gisGeofenceAlarmStore.subscribe(listener);

/** 订阅运行时诊断和设备遥测，显示最新只读闭环状态。 */
function TelemetryRuntimeDiagnosticsView(props: Pick<Props, 'entityId' | 'binding' | 'modelAssetCode'>) {
  const effectiveAssetCode = props.binding?.assetCode ?? props.modelAssetCode;
  const bindingSourceId = props.binding?.sourceId;
  const bindingDeviceType = props.binding?.deviceType;
  const subscribeSelectedTelemetry = useCallback((listener: () => void) => {
    if (!bindingDeviceType || !effectiveAssetCode) return () => undefined;
    const normalizedSource = (bindingSourceId ?? '').trim() || 'default';
    const normalizedType = bindingDeviceType.toLowerCase();
    return deviceTelemetryStore.subscribe((snapshot) => {
      if (!snapshot) {
        listener();
        return;
      }
      if (
        snapshot.sourceId === normalizedSource
        && snapshot.deviceType.toLowerCase() === normalizedType
        && snapshot.assetCode === effectiveAssetCode
      ) {
        listener();
      }
    });
  }, [bindingSourceId, bindingDeviceType, effectiveAssetCode]);
  const diagnostic = useSyncExternalStore(
    subscribeDiagnostics,
    () => telemetryRuntimeDiagnosticsStore.getSnapshot(props.entityId),
    () => telemetryRuntimeDiagnosticsStore.getSnapshot(props.entityId),
  );
  const geofenceStatus = useSyncExternalStore(
    subscribeGeofenceAlarms,
    () => gisGeofenceAlarmStore.getSnapshot(props.entityId),
    () => null,
  );
  const deviceSnapshot = useSyncExternalStore(
    subscribeSelectedTelemetry,
    () => (props.binding ? deviceTelemetryStore.getSnapshot(effectiveAssetCode, props.binding.deviceType, props.binding.sourceId) : null),
    () => null,
  );
  const diagnosticFields = diagnostic?.fields ?? {};
  const fields = Object.keys(diagnosticFields).length > 0 ? diagnosticFields : deviceSnapshot?.fields ?? {};
  const errors = diagnostic?.errors ?? [];
  const taskRoute = diagnostic?.agvTaskRoute;
  const routeSummary = taskRoute && taskRoute.nodeIds.length > 12
    ? `${taskRoute.nodeIds.slice(0, 6).join(' → ')} → … → ${taskRoute.nodeIds.slice(-6).join(' → ')}`
    : taskRoute?.nodeIds.join(' → ');

  return (
    <div className="telemetry-runtime-diagnostics">
      <strong>运行时诊断</strong>
      <p className="muted">状态：{formatDiagnosticStatus(diagnostic)}</p>
      <p className="muted">sourceId：{diagnostic?.sourceId ?? props.binding?.sourceId ?? '—'} / deviceType：{diagnostic?.deviceType ?? props.binding?.deviceType ?? '—'} / assetCode：{diagnostic?.assetCode ?? effectiveAssetCode ?? '—'}</p>
      <p className="muted">最后接收：{formatTimestamp(diagnostic?.lastReceivedAt ?? deviceSnapshot?.receivedAt)}</p>
      <p className="muted">topic：{diagnostic?.topic ?? deviceSnapshot?.topic ?? '—'}</p>
      <p className="muted">sequence：{diagnostic?.sequence ?? deviceSnapshot?.sequence ?? '—'} / sourceTimestamp：{formatTimestamp(diagnostic?.sourceTimestamp ?? deviceSnapshot?.sourceTimestamp)}</p>
      {taskRoute ? (
        taskRoute.distance !== null ? (
          <p className="muted" title={taskRoute.nodeIds.join(' → ')}>任务路线：{taskRoute.startNodeId} → {taskRoute.endNodeId}，{taskRoute.trackIds.length} 段 / {taskRoute.distance.toFixed(2)} 地图单位<br />节点：{routeSummary}</p>
        ) : (
          <p className="telemetry-runtime-error">任务路线：{taskRoute.startNodeId} → {taskRoute.endNodeId} 无可达路线，请检查节点是否存在及轨迹方向。</p>
        )
      ) : null}
      <div className="telemetry-runtime-fields-wrap"><span>标准化 fields</span><pre className="telemetry-runtime-fields">{formatFields(fields)}</pre></div>
      {(diagnostic?.message || deviceSnapshot?.message) ? <p className="muted">设备 message：{diagnostic?.message || deviceSnapshot?.message}</p> : null}
      {geofenceStatus ? (
        <p className={geofenceStatus.breached ? 'telemetry-runtime-error' : 'muted'}>
          电子围栏：{geofenceStatus.breached ? '越界告警（位于全部围栏外）' : `正常（位于 ${geofenceStatus.insideFenceNames.join('、') || '围栏内'}）`}
          {geofenceStatus.lastEvent
            ? ` · 最近事件：${geofenceStatus.lastEvent.kind === 'enter' ? '进入' : '离开'}「${geofenceStatus.lastEvent.fenceName}」`
            : ''}
        </p>
      ) : null}
      {diagnostic?.conflict ? <p className="telemetry-runtime-error">重复绑定冲突：同一 sourceId/deviceType/assetCode 命中多个模型，运行时已停止驱动。</p> : null}
      {errors.length > 0 ? <p className="telemetry-runtime-error">映射错误：{errors.join('；')}</p> : null}
    </div>
  );
}

/** RGV 列绑定编辑：协议列号(front_y/back_y) → 场景实体，运行时把实体位姿投影到车体行走轴；同列可绑多台 conveyor，交接对象按 task 订阅状态仲裁。 */
function RgvColumnBindingsEditor(props: {
  entityId: string;
  binding: TelemetryBindingComponent;
  disabled: boolean;
  commit: (patch: Partial<TelemetryBindingComponent>) => void;
}) {
  const scene = useEditorStore((state) => state.scene);
  const entityOptions = buildConveyorTargetOptions(scene, props.entityId);
  const entries = Object.entries(props.binding.columnBindings ?? {})
    .flatMap(([column, targetIds]) => (Array.isArray(targetIds) ? targetIds : [targetIds]).map((targetId) => ({ column: Number(column), targetId })))
    .filter((entry) => Number.isInteger(entry.column) && entry.column > 0)
    .sort((a, b) => a.column - b.column);
  const hasMissingTarget = entries.some((entry) => !entityOptions.some((option) => option.id === entry.targetId));

  /** 以完整表提交，统一走 normalize 丢弃非法行；同列多台按行序分组成数组，空表按删除字段处理。 */
  function commitEntries(next: { column: number; targetId: string }[]): void {
    const columnBindings: Record<string, string[]> = {};
    for (const entry of next) {
      if (!Number.isInteger(entry.column) || entry.column <= 0 || !entry.targetId) continue;
      const key = String(entry.column);
      columnBindings[key] = [...(columnBindings[key] ?? []), entry.targetId];
    }
    props.commit({ columnBindings: Object.keys(columnBindings).length > 0 ? columnBindings : undefined });
  }

  function handleColumnChange(index: number, column: number): void {
    if (!Number.isInteger(column) || column <= 0) return;
    commitEntries(entries.map((entry, other) => (other === index ? { ...entry, column } : entry)));
  }

  function handleTargetChange(index: number, targetId: string): void {
    commitEntries(entries.map((entry, other) => (other === index ? { ...entry, targetId } : entry)));
  }

  function handleRemove(index: number): void {
    commitEntries(entries.filter((_, other) => other !== index));
  }

  function handleAdd(): void {
    const firstOption = entityOptions[0];
    if (!firstOption) return;
    // 新增行取第一个未占用列号；同列多台由用户把列号改成已有列号（handleColumnChange 已允许重复）
    let column = 1;
    while (entries.some((entry) => entry.column === column)) column += 1;
    // 目标设备避让同列重复：选未被任何绑定使用的设备，都被占用时退回首个（同列重复由归一化去重兜底）
    const usedTargetIds = new Set(entries.map((entry) => entry.targetId));
    const target = entityOptions.find((option) => !usedTargetIds.has(option.id)) ?? firstOption;
    commitEntries([...entries, { column, targetId: target.id }]);
  }

  return (
    <div className="rgv-column-bindings">
      <p className="muted">协议列号(front_y/back_y) → 场景实体，运行时把实体位姿投影到 RGV 行走轴并作为货箱交接点。同列可绑多台 conveyor，交接对象由 task 订阅状态仲裁。</p>

      <div className="model-generator-section-header">
        <span>列绑定</span>
        <button
          disabled={props.disabled || entityOptions.length === 0}
          onClick={handleAdd}
          title="添加列绑定"
          type="button"
        >
          +
        </button>
      </div>

      {entries.length === 0 ? (
        <p className="muted model-generator-empty-hint">暂无列绑定，点击 + 添加。</p>
      ) : null}

      {entries.map((entry, index) => {
        return (
          <div className="model-generator-rule-card" key={index}>
            <div className="model-generator-card-header">
              <span>列 {entry.column}</span>
              <span className="model-generator-inline-actions">
                <button disabled={props.disabled} onClick={() => handleRemove(index)} title="删除列绑定" type="button">−</button>
              </span>
            </div>
            <label className="inspector-row">
              <span>列号</span>
              <input
                type="number"
                min="1"
                step="1"
                disabled={props.disabled}
                value={entry.column}
                onChange={(event) => handleColumnChange(index, Number(event.target.value))}
              />
            </label>
            <label className="inspector-row">
              <span>目标设备</span>
              <SearchableSelect
                disabled={props.disabled}
                missingLabel={(value) => `已删除实体（${value}）`}
                options={entityOptions.map((option) => ({ value: option.id, label: option.name }))}
                value={entry.targetId}
                onChange={(value) => handleTargetChange(index, value)}
              />
            </label>
          </div>
        );
      })}

      {hasMissingTarget ? <p className="telemetry-runtime-error">存在指向已删除实体的列绑定，运行时对应列信号将被忽略。</p> : null}
    </div>
  );
}

/** 提升机层绑定编辑：协议层号(level_upper) → 场景 conveyor 实体，运行时载货台 Y 对齐该层绑定输送线支撑面并自动交接；同层可绑多台。 */
function LiftLayerBindingsEditor(props: {
  entityId: string;
  binding: TelemetryBindingComponent;
  disabled: boolean;
  field: 'incomingLayerBindings' | 'outgoingLayerBindings';
  title: string;
  description: string;
  commit: (patch: Partial<TelemetryBindingComponent>) => void;
}) {
  const scene = useEditorStore((state) => state.scene);
  const entityOptions = buildConveyorTargetOptions(scene, props.entityId);
  const entries = Object.entries(props.binding[props.field] ?? {})
    .flatMap(([layer, targetIds]) => (Array.isArray(targetIds) ? targetIds : [targetIds]).map((targetId) => ({ layer: Number(layer), targetId })))
    .filter((entry) => Number.isInteger(entry.layer) && entry.layer > 0)
    .sort((a, b) => a.layer - b.layer);
  const hasMissingTarget = entries.some((entry) => !entityOptions.some((option) => option.id === entry.targetId));

  /** 以完整表提交，统一走 normalize 丢弃非法行；同层多台按行序分组成数组，空表按删除字段处理。 */
  function commitEntries(next: { layer: number; targetId: string }[]): void {
    const layerBindings: Record<string, string[]> = {};
    for (const entry of next) {
      if (!Number.isInteger(entry.layer) || entry.layer <= 0 || !entry.targetId) continue;
      const key = String(entry.layer);
      layerBindings[key] = [...(layerBindings[key] ?? []), entry.targetId];
    }
    props.commit({ [props.field]: Object.keys(layerBindings).length > 0 ? layerBindings : undefined });
  }

  function handleLayerChange(index: number, layer: number): void {
    if (!Number.isInteger(layer) || layer <= 0) return;
    commitEntries(entries.map((entry, other) => (other === index ? { ...entry, layer } : entry)));
  }

  function handleTargetChange(index: number, targetId: string): void {
    commitEntries(entries.map((entry, other) => (other === index ? { ...entry, targetId } : entry)));
  }

  function handleRemove(index: number): void {
    commitEntries(entries.filter((_, other) => other !== index));
  }

  function handleAdd(): void {
    const firstOption = entityOptions[0];
    if (!firstOption) return;
    let layer = 1;
    while (entries.some((entry) => entry.layer === layer)) layer += 1;
    const usedTargetIds = new Set(entries.map((entry) => entry.targetId));
    const target = entityOptions.find((option) => !usedTargetIds.has(option.id)) ?? firstOption;
    commitEntries([...entries, { layer, targetId: target.id }]);
  }

  return (
    <div className="rgv-column-bindings">
      <p className="muted">{props.description}</p>

      <div className="model-generator-section-header">
        <span>{props.title}</span>
        <button
          disabled={props.disabled || entityOptions.length === 0}
          onClick={handleAdd}
          title={`添加${props.title}`}
          type="button"
        >
          +
        </button>
      </div>

      {entries.length === 0 ? (
        <p className="muted model-generator-empty-hint">暂无{props.title}，点击 + 添加。</p>
      ) : null}

      {entries.map((entry, index) => {
        return (
          <div className="model-generator-rule-card" key={index}>
            <div className="model-generator-card-header">
              <span>层 {entry.layer}</span>
              <span className="model-generator-inline-actions">
                <button disabled={props.disabled} onClick={() => handleRemove(index)} title={`删除${props.title}`} type="button">−</button>
              </span>
            </div>
            <label className="inspector-row">
              <span>层号</span>
              <input
                type="number"
                min="1"
                step="1"
                disabled={props.disabled}
                value={entry.layer}
                onChange={(event) => handleLayerChange(index, Number(event.target.value))}
              />
            </label>
            <label className="inspector-row">
              <span>目标设备</span>
              <SearchableSelect
                disabled={props.disabled}
                missingLabel={(value) => `已删除实体（${value}）`}
                options={entityOptions.map((option) => ({ value: option.id, label: option.name }))}
                value={entry.targetId}
                onChange={(value) => handleTargetChange(index, value)}
              />
            </label>
          </div>
        );
      })}

      {hasMissingTarget ? <p className="telemetry-runtime-error">存在指向已删除实体的层绑定，运行时对应层信号将被忽略。</p> : null}
    </div>
  );
}

/** 涂装线提升机（lift_tz）绑定编辑：上下游停止器关联为主，lift_tz 点位作辅助动画参考。 */
function PaintingLineLiftTelemetryEditor(props: {
  entityId: string;
  binding: TelemetryBindingComponent;
  disabled: boolean;
  commit: (patch: Partial<TelemetryBindingComponent>) => void;
}) {
  const scene = useEditorStore((state) => state.scene);
  const catalog = useMemo(() => collectPaintingLineStopperCatalog(scene), [scene]);
  const options = useMemo(() => {
    const mapCounts = new Map<string, number>();
    for (const entry of catalog) mapCounts.set(entry.id, (mapCounts.get(entry.id) ?? 0) + 1);
    const byId = new Map<string, { value: string; label: string; keywords: string[] }>();
    for (const entry of catalog) {
      if (!byId.has(entry.id)) {
        byId.set(entry.id, {
          value: entry.id,
          label: (mapCounts.get(entry.id) ?? 1) > 1 ? `${entry.id}（${entry.mapEntityName}）` : entry.id,
          keywords: [entry.id, entry.mapEntityName],
        });
      }
    }
    for (const id of [props.binding.upstreamStopperId, props.binding.downstreamStopperId]) {
      if (id && !byId.has(id)) {
        byId.set(id, { value: id, label: `${id}（未在线体图中）`, keywords: [id] });
      }
    }
    return [...byId.values()].sort((left, right) => left.value.localeCompare(right.value, undefined, { numeric: true }));
  }, [catalog, props.binding.upstreamStopperId, props.binding.downstreamStopperId]);

  const upstream = props.binding.upstreamStopperId ?? '';
  const downstream = props.binding.downstreamStopperId ?? '';
  const liftEntity = scene.entities[props.entityId];
  const autoMatched = useMemo(
    () => (liftEntity ? findAutoPaintingLineLiftStoppers(scene, liftEntity) : null),
    [scene, liftEntity],
  );
  const effectiveUpstream = upstream || autoMatched?.upstreamStopperId || '';
  const effectiveDownstream = downstream || autoMatched?.downstreamStopperId || '';
  const fieldErrors = validatePaintingLineLiftStopperFields({
    upstreamStopperId: effectiveUpstream,
    downstreamStopperId: effectiveDownstream,
  });

  function handleAutoMatch(): void {
    const entity = scene.entities[props.entityId];
    if (!entity) return;
    const matched = findAutoPaintingLineLiftStoppers(scene, entity);
    if (matched) props.commit(matched);
  }

  return (
    <div className="painting-line-lift-bindings">
      <p className="muted">涂装线提升机：小车进出时机、车号、车型与货物颜色均以上下游停止器（stopper_tz）为准；本机 lift_tz 消息作辅助动画参考。</p>
      <div className="model-generator-inline-actions">
        <button
          type="button"
          disabled={props.disabled || options.length === 0}
          onClick={handleAutoMatch}
          title="按业务图断口端点与提升机空间位置自动匹配相邻上下游停止器"
        >
          自动匹配断口停止器
        </button>
      </div>
      <label className="inspector-row">
        <span>上游停止器</span>
        <SearchableSelect
          ariaLabel="提升机上游停止器"
          disabled={props.disabled}
          options={options}
          value={upstream}
          missingLabel={(value) => `${value}（未在线体图中）`}
          onChange={(value) => props.commit({ upstreamStopperId: value || undefined })}
        />
      </label>
      <label className="inspector-row">
        <span>下游停止器</span>
        <SearchableSelect
          ariaLabel="提升机下游停止器"
          disabled={props.disabled}
          options={options}
          value={downstream}
          missingLabel={(value) => `${value}（未在线体图中）`}
          onChange={(value) => props.commit({ downstreamStopperId: value || undefined })}
        />
      </label>
      {(!upstream || !downstream) && (effectiveUpstream || effectiveDownstream) ? (
        <p className="muted">留空项按断口自动匹配：上游 {effectiveUpstream || '未匹配'} / 下游 {effectiveDownstream || '未匹配'}</p>
      ) : null}
      {fieldErrors.map(error => <p className="telemetry-runtime-error" key={error}>{error}</p>)}
      <label className="inspector-row">
        <span>转运模式</span>
        <select
          disabled={props.disabled}
          value={props.binding.paintingLineLiftMode ?? 'auto'}
          onChange={(event) => props.commit({ paintingLineLiftMode: event.target.value as TelemetryBindingComponent['paintingLineLiftMode'] })}
        >
          <option value="auto">自动（按上下游停止器标高判定）</option>
          <option value="level">上下层切换</option>
          <option value="ground">地面装卸循环</option>
        </select>
      </label>
      <p className="muted">自动模式：上下游停止器标高不同则直接上下层切换；标高相同则下降到地面卸货/装货后抬升回线体层位。</p>
      <label className="number-row">
        <span>载货台升降速度(m/s)</span>
        <input
          type="number"
          disabled={props.disabled}
          min="0.05"
          max="20"
          step="0.05"
          placeholder="默认 0.5"
          value={props.binding.liftHoistSpeedMetersPerSecond ?? ''}
          onChange={(event) => {
            const raw = event.target.value.trim();
            const next = raw === '' ? undefined : Number(raw);
            props.commit({ liftHoistSpeedMetersPerSecond: next !== undefined && Number.isFinite(next) && next > 0 ? next : undefined });
          }}
        />
      </label>
      <label className="number-row">
        <span>地面装卸停留(s)</span>
        <input
          type="number"
          disabled={props.disabled}
          min="0"
          max="600"
          step="0.5"
          placeholder="默认 8"
          value={props.binding.liftGroundDwellSeconds ?? ''}
          onChange={(event) => {
            const raw = event.target.value.trim();
            const next = raw === '' ? undefined : Number(raw);
            props.commit({ liftGroundDwellSeconds: next !== undefined && Number.isFinite(next) && next >= 0 ? next : undefined });
          }}
        />
      </label>
      <label className="number-row">
        <span>地面高度偏移(m)</span>
        <input
          type="number"
          disabled={props.disabled}
          min="-50"
          max="50"
          step="0.05"
          placeholder="默认 0"
          value={props.binding.liftGroundHeightOffsetMeters ?? ''}
          onChange={(event) => {
            const raw = event.target.value.trim();
            const next = raw === '' ? undefined : Number(raw);
            props.commit({ liftGroundHeightOffsetMeters: next !== undefined && Number.isFinite(next) ? next : undefined });
          }}
        />
      </label>
      <p className="muted">lift_tz 辅助点位：lowerInPosition=1 下到位、upperInPosition=1 上到位、carInStart=1 进车启动、carOutStart=1 出车启动。</p>
    </div>
  );
}

/** 数据驱动 Inspector：编辑实体级 telemetryBinding 与实例校准，默认驱动映射由模型包声明。 */export function TelemetryBindingInspector(props: Props) {
  const sceneGisEnabled = useEditorStore((state) => state.scene.sceneSettings.gis?.enabled === true);
  const binding = props.binding;
  const isPaintingLineLift = props.dataDrivenConfig?.device.devType === 'lift_tz';
  if (!binding) {
    return (
      <fieldset className="transform-fieldset">
        <legend>数据驱动</legend>
        <p className="muted">{isPaintingLineLift
          ? '当前为涂装线提升机（lift_tz），默认按模型资产编号匹配 lift_tz 报文；启用绑定并关联上下游停止器后可独立驱动载货台。'
          : '当前模型没有启用遥测绑定。'}</p>
        {props.secondAssetCodeRequired ? <p className="telemetry-runtime-error">请恢复默认绑定并手动填写第二设备号 assetCode；未填写前该逻辑设备不参与 MQTT 驱动。</p> : null}
        <button type="button" disabled={props.disabled} onClick={props.onRestoreDefault}>
          {isPaintingLineLift ? '启用涂装线提升机绑定（自动匹配停止器）' : '恢复模型默认绑定'}
        </button>
        <TelemetryRuntimeDiagnosticsView entityId={props.entityId} binding={props.binding} modelAssetCode={props.modelAssetCode} />
      </fieldset>
    );
  }

  const activeBinding = binding;

  /** 提交绑定补丁前统一归一化。 */
  function commit(patch: Partial<TelemetryBindingComponent>): void {
    const merged = { ...cloneBinding(activeBinding) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        delete (merged as Record<string, unknown>)[key];
      } else {
        (merged as Record<string, unknown>)[key] = value;
      }
    }
    const next = normalizeTelemetryBindingComponent(merged);
    if (next) props.onChange(next);
  }

  return (
    <fieldset className="transform-fieldset telemetry-binding-inspector">
      <legend>数据驱动</legend>
      <label className="mqtt-config-dialog-checkbox">
        <input type="checkbox" disabled={props.disabled} checked={binding.enabled} onChange={(event) => commit({ enabled: event.target.checked })} />
        启用绑定
      </label>
      <label className="inspector-row"><span>sourceId</span><input disabled={props.disabled} value={binding.sourceId} onChange={(event) => commit({ sourceId: event.target.value })} /></label>
      <label className="inspector-row"><span>assetCode 覆盖</span><input disabled={props.disabled} value={binding.assetCode ?? ''} onChange={(event) => commit({ assetCode: event.target.value || undefined })} /></label>
      <label className="number-row"><span>expected(ms)</span><input type="number" disabled={props.disabled} min="1" value={binding.expectedIntervalMs} onChange={(event) => commit({ expectedIntervalMs: Number(event.target.value) })} /></label>
      <label className="number-row"><span>stale(ms)</span><input type="number" disabled={props.disabled} min="1" value={binding.staleAfterMs} onChange={(event) => commit({ staleAfterMs: Number(event.target.value) })} /></label>
      <p className="muted">deviceType：{binding.deviceType}（{binding.deviceType === 'lift_tz' ? '涂装线提升机 lift_tz 驱动' : '由模型包 dataDriven 声明，只读'}）</p>
      <TelemetryGeoFieldsEditor
        coordinateMode={binding.coordinateMode}
        geoFields={binding.geoFields}
        geoTrackEnabled={binding.geoTrackEnabled}
        geoGeofenceAlarmEnabled={binding.geoGeofenceAlarmEnabled}
        sceneGisEnabled={sceneGisEnabled}
        disabled={props.disabled}
        onChange={(patch) => commit(patch)}
      />
      {props.secondAssetCodeRequired && !(binding.assetCode ?? props.modelAssetCode).trim() ? (
        <p className="telemetry-runtime-error">第二设备号未填写。请手动输入 assetCode；未填写前该逻辑设备不参与 MQTT 驱动。</p>
      ) : null}
      <button type="button" disabled={props.disabled} onClick={props.onRestoreDefault}>恢复模型默认绑定</button>
      {binding.deviceType === 'robot' ? (
        <RobotJointCalibrationInspector
          entityId={props.entityId}
          calibration={binding.robotJointCalibration}
          dataDrivenConfig={props.dataDrivenConfig}
          disabled={props.disabled}
          onChange={(robotJointCalibration) => commit({ robotJointCalibration })}
        />
      ) : null}
      {(binding.deviceType.startsWith('agv') || isGeoTelemetryCoordinateMode(binding.coordinateMode)) ? (
        <>
          <label className="inspector-row">
            <span>模型车头朝向轴</span>
            <select
              aria-label="模型车头朝向轴"
              disabled={props.disabled}
              value={
                binding.modelForwardAxis
                ?? props.dataDrivenConfig?.device.modelForwardAxis
                ?? (binding.deviceType.startsWith('agv') ? 'x' : 'z')
              }
              onChange={(event) => commit({ modelForwardAxis: event.target.value as TelemetryBindingComponent['modelForwardAxis'] })}
            >
              <option value="x">+X</option>
              <option value="-x">-X</option>
              <option value="z">+Z</option>
              <option value="-z">-Z</option>
            </select>
          </label>
          <p className="muted">
            {isGeoTelemetryCoordinateMode(binding.coordinateMode)
              ? '用于室外 GPS/北斗航向角与位移推算朝向校准（AGV 默认 +X，普通车辆/设备默认 +Z）。'
              : '模型包通过 dataDriven.device.modelForwardAxis 提供默认值，此处可校准当前模板实例。MQTT r=0 对应场景 +X，顺时针为正；x/y 当前直接驱动场景 X/Z，单位为米。'}
          </p>
        </>
      ) : null}
      {binding.deviceType === 'rgv' ? (
        <RgvColumnBindingsEditor entityId={props.entityId} binding={binding} disabled={props.disabled} commit={commit} />
      ) : null}
      {binding.deviceType === 'hclift' ? (
        <>
          <label className="inspector-row">
            <span>巷道编号</span>
            <input
              disabled={props.disabled}
              value={binding.aisleCode ?? ''}
              onChange={(event) => commit({ aisleCode: event.target.value || undefined })}
            />
          </label>
          <p className="muted">绑定巷道编号：MQTT 目标层靠它匹配同巷道多穿库的换层站台货格定高；留空时仅靠站台 deviceAssetCode 命中本机 assetCode。</p>
        </>
      ) : null}
      {binding.deviceType === 'shuttle' ? (
        <>
          <label className="number-row">
            <span>进出提升机速度(m/s)</span>
            <input
              type="number"
              disabled={props.disabled}
              min="0.001"
              max="100"
              step="0.01"
              placeholder="默认 0.5"
              value={binding.shuttleDeckTravelSpeed ?? ''}
              onChange={(event) => {
                const raw = event.target.value.trim();
                const next = raw === '' ? undefined : Number(raw);
                commit({ shuttleDeckTravelSpeed: next !== undefined && Number.isFinite(next) && next > 0 ? next : undefined });
              }}
            />
          </label>
          <p className="muted">驶入/驶出换层提升机载货台的走行限速；留空默认 0.5 m/s。换层站台（x=-1）等待走行仍按 0.5 m/s 限速。</p>
        </>
      ) : null}
      {binding.deviceType === 'lift' ? (
        <>
          <LiftLayerBindingsEditor
            entityId={props.entityId}
            binding={binding}
            disabled={props.disabled}
            field="incomingLayerBindings"
            title="来料层绑定"
            description="来料层号 → 来料 conveyor 实体；reference_upper_step=1 时按 level_upper 选层，载货台 Y 对齐该层输送线支撑面并自动取货上台。同层可绑多台。"
            commit={commit}
          />
          <LiftLayerBindingsEditor
            entityId={props.entityId}
            binding={binding}
            disabled={props.disabled}
            field="outgoingLayerBindings"
            title="送料层绑定"
            description="送料层号 → 送料 conveyor 实体；reference_upper_step=2 时按 level_upper 选层，载货台 Y 对齐该层输送线支撑面并自动放货下台。同层可绑多台。"
            commit={commit}
          />
        </>
      ) : null}
      {binding.deviceType === 'conveyor' ? (
        <>
          <label className="inspector-row">
            <span>轨迹方向</span>
            <select
              disabled={props.disabled}
              value={binding.trajectoryDirection ?? 'x'}
              onChange={(event) => commit({ trajectoryDirection: event.target.value as TelemetryBindingComponent['trajectoryDirection'] })}
            >
              <option value="x">+x</option>
              <option value="-x">-x</option>
              <option value="z">+z</option>
              <option value="-z">-z</option>
            </select>
          </label>
          <label className="mqtt-config-dialog-checkbox">
            <input
              type="checkbox"
              disabled={props.disabled}
              checked={binding.cargoAutoDispose ?? false}
              onChange={(event) => commit({ cargoAutoDispose: event.target.checked })}
            />
            货物自动销毁（mode=2 且光电无货时）
          </label>
          <label className="mqtt-config-dialog-checkbox">
            <input
              type="checkbox"
              disabled={props.disabled}
              checked={binding.cargoOriginDevice ?? false}
              onChange={(event) => commit({ cargoOriginDevice: event.target.checked })}
            />
            起点设备（探测点无上游设备时自行创建货箱）
          </label>
          <label className="mqtt-config-dialog-checkbox">
            <input
              type="checkbox"
              disabled={props.disabled}
              checked={binding.cargoInitialSync !== false}
              onChange={(event) => commit({ cargoInitialSync: event.target.checked })}
            />
            启动光电同步（默认开启，特殊情况取消勾选）
          </label>
          <p className="muted">默认按前后光电补建首载机上货箱；取消勾选后本机不再补建。仅在停线首条或运行中连续确认有货且报文带 task 时生效。</p>
          <label className="inspector-row">
            <span>在机货任务策略</span>
            <select
              disabled={props.disabled}
              value={binding.cargoTaskPolicy ?? 'preserve'}
              onChange={(event) => commit({
                cargoTaskPolicy: event.target.value === 'overwrite' ? 'overwrite' : undefined,
              })}
            >
              <option value="preserve">保持原任务（默认）</option>
              <option value="overwrite">新任务覆盖在机货</option>
            </select>
          </label>
          <p className="muted">任务下发器选择“新任务覆盖在机货”：本机收到新 task 时直接改写当前货物，不等待复用宽限，也不因上游同任务货物销毁本机货物。</p>
          <label className="number-row">
            <span>货物输送速度(m/s)</span>
            <input
              type="number"
              disabled={props.disabled}
              min="0.001"
              max="100"
              step="0.01"
              placeholder="模型默认"
              value={binding.cargoTravelSpeed ?? ''}
              onChange={(event) => {
                const raw = event.target.value.trim();
                const next = raw === '' ? undefined : Number(raw);
                commit({ cargoTravelSpeed: next !== undefined && Number.isFinite(next) && next > 0 ? next : undefined });
              }}
            />
          </label>
          <p className="muted">留空沿用模型包 dataDriven.cargo.travel.speed 默认值。</p>
          <ConveyorSurfaceArrowsInspector
            entityId={props.entityId}
            config={binding.surfaceArrows}
            disabled={props.disabled}
            trajectoryDirection={binding.trajectoryDirection ?? 'x'}
            onChange={(surfaceArrows) => commit({ surfaceArrows })}
          />
        </>
      ) : null}
      {binding.deviceType === 'stacker' ? (
        <>
          <label className="inspector-row">
            <span>巷道编号</span>
            <input
              disabled={props.disabled}
              value={binding.aisleCode ?? ''}
              onChange={(event) => commit({ aisleCode: event.target.value || undefined })}
            />
          </label>
          <p className="muted">关联巷道编号：找不到本设备（assetCode）绑定的货格时，回退匹配同一巷道编号的货格；留空时不回退。</p>
          <label className="number-row">
            <span>货物竖直间隙(m)</span>
            <input
              type="number"
              disabled={props.disabled}
              step="0.005"
              value={binding.stackerCargoGapY ?? 0}
              onChange={(event) => commit({ stackerCargoGapY: Number(event.target.value) })}
            />
          </label>
          <StackerMotionArrowsInspector
            entityId={props.entityId}
            config={binding.stackerMotionArrows}
            disabled={props.disabled}
            onChange={(stackerMotionArrows) => commit({ stackerMotionArrows })}
          />
        </>
      ) : null}
      {binding.deviceType === 'rgv' ? (
        <RgvMotionArrowsInspector
          entityId={props.entityId}
          config={binding.rgvMotionArrows}
          disabled={props.disabled}
          onChange={(rgvMotionArrows) => commit({ rgvMotionArrows })}
        />
      ) : null}
      {binding.deviceType === 'lift_tz' ? (
        <PaintingLineLiftTelemetryEditor
          entityId={props.entityId}
          binding={binding}
          disabled={props.disabled}
          commit={commit}
        />
      ) : null}
      {binding.deviceType === 'lift' || binding.deviceType === 'hclift' ? (
        <LiftMotionArrowsInspector
          entityId={props.entityId}
          deviceType={binding.deviceType}
          config={binding.liftMotionArrows}
          disabled={props.disabled}
          onChange={(liftMotionArrows) => commit({ liftMotionArrows })}
        />
      ) : null}
      <TelemetryRuntimeDiagnosticsView entityId={props.entityId} binding={binding} modelAssetCode={props.modelAssetCode} />
      <SpecializedDataDrivenSummary config={props.dataDrivenConfig} />
    </fieldset>
  );
}

/** 普通非专用模型（卡车/无人机/船只/人员等 GLB）的室外 GPS/北斗定位配置面板；默认关闭且不写入场景 JSON。 */
export function GenericGeoTelemetryInspector(props: {
  entityId: string;
  binding: TelemetryBindingComponent | undefined;
  disabled: boolean;
  modelAssetCode: string;
  onChange: (binding: TelemetryBindingComponent | null) => void;
}) {
  const sceneGisEnabled = useEditorStore((state) => state.scene.sceneSettings.gis?.enabled === true);
  const binding = props.binding;
  const geoEnabled = Boolean(binding && isGeoTelemetryCoordinateMode(binding.coordinateMode));

  function handleToggleGeo(enabled: boolean): void {
    if (props.disabled) return;
    if (!enabled) {
      props.onChange(null);
      return;
    }
    const next = normalizeTelemetryBindingComponent({
      ...(binding ? cloneBinding(binding) : createDefaultTelemetryBinding('geo', 'z')),
      enabled: true,
      coordinateMode: 'geo-wgs84',
      modelForwardAxis: binding?.modelForwardAxis ?? 'z',
    });
    if (next) props.onChange(next);
  }

  function commit(patch: Partial<TelemetryBindingComponent>): void {
    if (!binding || props.disabled) return;
    const merged = { ...cloneBinding(binding) };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        delete (merged as Record<string, unknown>)[key];
      } else {
        (merged as Record<string, unknown>)[key] = value;
      }
    }
    // 当普通非专用模型将定位坐标系切回本地米制时，清除绑定保持旧场景 JSON 洁净
    if ('coordinateMode' in patch && patch.coordinateMode === undefined) {
      props.onChange(null);
      return;
    }
    const next = normalizeTelemetryBindingComponent(merged);
    if (next) props.onChange(next);
  }

  return (
    <fieldset className="transform-fieldset telemetry-binding-inspector">
      <legend>室外 GPS / 北斗定位</legend>
      <label className="mqtt-config-dialog-checkbox">
        <input
          aria-label="启用室外 GPS 定位"
          type="checkbox"
          disabled={props.disabled}
          checked={geoEnabled}
          onChange={(event) => handleToggleGeo(event.target.checked)}
        />
        启用室外 GPS / 北斗遥测驱动（默认关闭）
      </label>

      {!geoEnabled ? (
        <p className="muted">
          普通 3D 模型（如卡车、无人机、船舶、巡检人员）开启后可订阅 MQTT 经纬度实时驱动位姿、尾迹与电子围栏告警；关闭时不写入场景 JSON。
        </p>
      ) : binding ? (
        <>
          <label className="inspector-row">
            <span>sourceId</span>
            <input
              disabled={props.disabled}
              value={binding.sourceId}
              onChange={(event) => commit({ sourceId: event.target.value })}
            />
          </label>
          <label className="inspector-row">
            <span>deviceType</span>
            <input
              disabled={props.disabled}
              placeholder="默认 geo（须匹配 MQTT topic）"
              value={binding.deviceType}
              onChange={(event) => commit({ deviceType: event.target.value || 'geo' })}
            />
          </label>
          <label className="inspector-row">
            <span>assetCode 覆盖</span>
            <input
              disabled={props.disabled}
              placeholder={props.modelAssetCode || '留空跟随资产编号'}
              value={binding.assetCode ?? ''}
              onChange={(event) => commit({ assetCode: event.target.value || undefined })}
            />
          </label>
          <label className="number-row">
            <span>expected(ms)</span>
            <input
              type="number"
              disabled={props.disabled}
              min="1"
              value={binding.expectedIntervalMs}
              onChange={(event) => commit({ expectedIntervalMs: Number(event.target.value) })}
            />
          </label>
          <label className="number-row">
            <span>stale(ms)</span>
            <input
              type="number"
              disabled={props.disabled}
              min="1"
              value={binding.staleAfterMs}
              onChange={(event) => commit({ staleAfterMs: Number(event.target.value) })}
            />
          </label>
          <label className="inspector-row">
            <span>模型车头朝向轴</span>
            <select
              aria-label="模型车头朝向轴"
              disabled={props.disabled}
              value={binding.modelForwardAxis ?? 'z'}
              onChange={(event) => commit({ modelForwardAxis: event.target.value as TelemetryBindingComponent['modelForwardAxis'] })}
            >
              <option value="z">+Z（常规 GLB 前向）</option>
              <option value="-z">-Z</option>
              <option value="x">+X</option>
              <option value="-x">-X</option>
            </select>
          </label>
          <TelemetryGeoFieldsEditor
            coordinateMode={binding.coordinateMode}
            geoFields={binding.geoFields}
            geoTrackEnabled={binding.geoTrackEnabled}
            geoGeofenceAlarmEnabled={binding.geoGeofenceAlarmEnabled}
            sceneGisEnabled={sceneGisEnabled}
            disabled={props.disabled}
            onChange={(patch) => commit(patch)}
          />
          <TelemetryRuntimeDiagnosticsView
            entityId={props.entityId}
            binding={binding}
            modelAssetCode={props.modelAssetCode}
          />
        </>
      ) : null}
    </fieldset>
  );
}
