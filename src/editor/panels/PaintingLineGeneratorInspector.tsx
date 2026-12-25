import { useEffect, useState, useSyncExternalStore, type DragEvent, type KeyboardEvent, type ReactElement } from 'react';
import {
  BUILT_IN_ASSET_DRAG_MIME_TYPE,
  decodeModelAssetDragPayload,
  MODEL_ASSET_DRAG_MIME_TYPE,
  type AssetEntry,
} from '../assets/AssetDatabase';
import { readConveyorSurfaceArrowStyleDrop } from '../assets/conveyorSurfaceArrowDrag';
import { isConveyorArrowEffectKind } from '../model/conveyorArrowEffect';
import {
  CONVEYOR_SURFACE_ARROW_STYLES,
  isConveyorSurfaceArrowStyle,
} from '../model/conveyorSurfaceArrows';
import { getPoiEffectDefinition } from '../model/poiEffect';
import {
  createDefaultPaintingLineGeneratorConfig,
  isPaintingLineCarrierEntity,
  isPaintingLineCarrierSource,
  PAINTING_LINE_MAX_SKID_TYPE_RULES,
  sanitizePaintingLineGeneratorConfig,
  validatePaintingLineTargetBinding,
  validatePaintingLineMapBinding,
  type PaintingLineCargoPaintConfig,
  type PaintingLineGeneratorConfig,
  type PaintingLineMotionArrowsConfig,
  type PaintingLineRouteKind,
  type PaintingLineSkidTypeRule,
} from '../model/paintingLineGenerator';
import {
  PAINTING_LINE_MAX_CARGO_COLOR_RULES,
  type PaintingLineCargoColorRule,
} from '../model/paintingLineCargoPaint';
import { createModelGeneratorTargetFromAsset } from '../model/modelGenerator';
import type { ModelGeneratorModelTarget } from '../model/components';
import { useEditorStore } from '../store/editorStore';
import { getPaintingLineRigDeclaration } from '../model/paintingLineRig';
import { getPaintingLineMapDeclaration, isPaintingLineMapEntity, resolvePaintingLineTrackPoints } from '../model/paintingLineMap';
import { paintingLineSimulationSession } from '../../runtime/paintingLineSimulationSession';
import { createId } from '../../shared/ids';

type Props = {
  component: PaintingLineGeneratorConfig;
  disabled: boolean;
};

const ROUTE_LABELS: Record<Exclude<PaintingLineRouteKind, 'model'>, string> = {
  straight: '直线示例',
  's-curve': 'S 弯示例',
  oval: '闭合环线示例',
};

const COLOR_RULE_PRESETS = ['#e53935', '#1e88e5', '#fdd835', '#43a047', '#8e24aa', '#fb8c00', '#00acc1', '#ffffff'];

function hasCarrierModelPayload(event: DragEvent<HTMLElement>): boolean {
  return event.dataTransfer.types.includes(MODEL_ASSET_DRAG_MIME_TYPE);
}

export function PaintingLineGeneratorInspector({ component, disabled }: Props) {
  const [activeDropZone, setActiveDropZone] = useState<string | null>(null);
  const [arrowDragActive, setArrowDragActive] = useState(false);
  const [arrowDropMessage, setArrowDropMessage] = useState('');
  const [keywordDraft, setKeywordDraft] = useState('');
  const selectedEntityId = useEditorStore(state => state.scene.selectedEntityId);
  const entities = useEditorStore(state => state.scene.entities);
  const scene = useEditorStore(state => state.scene);
  const sceneSessionId = useEditorStore(state => state.sceneSessionId);
  const runtimeMode = useEditorStore(state => state.runtimeMode);
  const importCarrier = useEditorStore(state => state.importPaintingLineCarrier);
  const updateComponent = useEditorStore(state => state.updateSelectedPaintingLineGenerator);
  const pushLog = useEditorStore(state => state.pushLog);
  const config = sanitizePaintingLineGeneratorConfig(component);
  const generatorId = selectedEntityId ?? '';
  const generator = generatorId ? entities[generatorId] : undefined;
  const simulating = useSyncExternalStore(
    paintingLineSimulationSession.subscribe,
    () => paintingLineSimulationSession.isActive(generatorId),
    () => false,
  );
  const diagnostic = useSyncExternalStore(
    paintingLineSimulationSession.subscribe,
    () => paintingLineSimulationSession.getDiagnostic(generatorId),
    () => '',
  );
  const targets = scene.entityIds.filter(id => (
    isPaintingLineCarrierEntity(entities[id])
    && !validatePaintingLineTargetBinding(scene, generatorId, id)
  ));
  const bindingError = config.targetEntityId
    ? validatePaintingLineTargetBinding(scene, generatorId, config.targetEntityId)
    : null;
  const missingTarget = !!config.targetEntityId && !entities[config.targetEntityId];
  const mapOptions = scene.entityIds.filter(id => isPaintingLineMapEntity(entities[id]));
  const mapError = validatePaintingLineMapBinding(scene, generatorId, config.route);
  const mapAsset = config.route.mapEntityId
    ? entities[config.route.mapEntityId]?.components.modelAsset
    : undefined;
  const mapDeclaration = getPaintingLineMapDeclaration(mapAsset);
  const mapTrack = mapDeclaration?.tracks.find(track => track.id === config.route.trackId)
    ?? mapDeclaration?.tracks[0] ?? null;
  const resolvedMapTrack = mapDeclaration
    ? resolvePaintingLineTrackPoints(mapDeclaration, config.route.trackId)
    : null;
  const mapSelectValue = config.route.kind === 'model'
    ? `model:${config.route.mapEntityId ?? ''}`
    : config.route.kind;

  useEffect(() => {
    setActiveDropZone(null);
    setArrowDragActive(false);
    setArrowDropMessage('');
    setKeywordDraft('');
    if (runtimeMode !== 'edit' || disabled) paintingLineSimulationSession.stop(generatorId);
    return () => { paintingLineSimulationSession.stop(generatorId); };
  }, [generatorId, sceneSessionId, runtimeMode, disabled]);

  function commit(next: PaintingLineGeneratorConfig, label: string): void {
    updateComponent(sanitizePaintingLineGeneratorConfig(next), label);
  }

  function updateRoute(patch: Partial<PaintingLineGeneratorConfig['route']>, label: string): void {
    commit({ ...config, route: { ...config.route, ...patch } }, label);
  }

  function updateDrive(patch: Partial<PaintingLineGeneratorConfig['drive']>, label: string): void {
    commit({ ...config, drive: { ...config.drive, ...patch } }, label);
  }

  function updateCargoPaint(patch: Partial<PaintingLineCargoPaintConfig>, label: string): void {
    commit({ ...config, cargoPaint: { ...config.cargoPaint, ...patch } }, label);
  }

  function updateMotionArrows(patch: Partial<PaintingLineMotionArrowsConfig>, label: string): void {
    commit({ ...config, motionArrows: { ...config.motionArrows, ...patch } }, label);
  }

  const arrowConfig = config.motionArrows;
  const arrowDisabled = disabled || !arrowConfig.enabled;
  const fullStripArrowStyle = isConveyorArrowEffectKind(arrowConfig.style);
  const repeatedArrowStyle = !fullStripArrowStyle || [
    'conveyor-arrow-chevron',
    'conveyor-arrow-segmented',
    'conveyor-arrow-double',
  ].includes(arrowConfig.style);

  function updateSkidTypeRules(rules: PaintingLineSkidTypeRule[], label: string): void {
    commit({ ...config, skidTypeRules: rules }, label);
  }

  function updateSkidTypeRule(index: number, patch: Partial<PaintingLineSkidTypeRule>, label: string): void {
    updateSkidTypeRules(
      config.skidTypeRules.map((rule, ruleIndex) => ruleIndex === index ? { ...rule, ...patch } : rule),
      label,
    );
  }

  function addSkidTypeRule(): void {
    if (config.skidTypeRules.length >= PAINTING_LINE_MAX_SKID_TYPE_RULES) return;
    updateSkidTypeRules([...config.skidTypeRules, {
      id: createId('painting_line_skid_type'),
      workpieceType: '',
      target: null,
    }], '添加涂装线小车类型规则');
  }

  function moveSkidTypeRule(index: number, offset: -1 | 1): void {
    const nextIndex = index + offset;
    if (nextIndex < 0 || nextIndex >= config.skidTypeRules.length) return;
    const rules = [...config.skidTypeRules];
    [rules[index], rules[nextIndex]] = [rules[nextIndex], rules[index]];
    updateSkidTypeRules(rules, '调整涂装线小车类型规则顺序');
  }

  function removeSkidTypeRule(index: number): void {
    updateSkidTypeRules(config.skidTypeRules.filter((_, ruleIndex) => ruleIndex !== index), '删除涂装线小车类型规则');
  }

  function updateColorRule(index: number, patch: Partial<PaintingLineCargoColorRule>, label: string): void {
    updateCargoPaint({
      colorRules: config.cargoPaint.colorRules.map((rule, ruleIndex) => (
        ruleIndex === index ? { ...rule, ...patch } : rule
      )),
    }, label);
  }

  function addColorRule(): void {
    if (config.cargoPaint.colorRules.length >= PAINTING_LINE_MAX_CARGO_COLOR_RULES) return;
    const color = COLOR_RULE_PRESETS[config.cargoPaint.colorRules.length % COLOR_RULE_PRESETS.length];
    updateCargoPaint({
      colorRules: [...config.cargoPaint.colorRules, {
        id: createId('painting_line_cargo_color'),
        value: '',
        color,
      }],
    }, '添加涂装线货物颜色映射');
  }

  function commitKeywordDraft(): void {
    const keyword = keywordDraft.trim();
    setKeywordDraft('');
    if (!keyword) return;
    if (config.cargoPaint.meshKeywords.some(item => item.toLowerCase() === keyword.toLowerCase())) return;
    updateCargoPaint({ meshKeywords: [...config.cargoPaint.meshKeywords, keyword] }, '添加货物匹配关键字');
  }

  function handleKeywordKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commitKeywordDraft();
  }

  function changeMap(selection: string): void {
    paintingLineSimulationSession.stop(generatorId);
    if (selection.startsWith('model:')) {
      const mapEntityId = selection.slice('model:'.length) || null;
      const declaration = getPaintingLineMapDeclaration(entities[mapEntityId ?? '']?.components.modelAsset);
      const track = declaration?.tracks[0];
      commit({
        ...config,
        route: {
          ...config.route,
          kind: 'model',
          mapEntityId,
          trackId: track?.id ?? null,
        },
        drive: { ...config.drive, playback: track?.closed ? 'loop' : 'ping-pong' },
      }, '选择涂装线线体地图');
      return;
    }
    const kind = selection as PaintingLineRouteKind;
    const defaults = createDefaultPaintingLineGeneratorConfig(kind);
    commit({
      ...config,
      route: {
        ...defaults.route,
        heightMeters: config.route.heightMeters,
        showPath: config.route.showPath,
      },
      drive: { ...config.drive, playback: defaults.drive.playback },
    }, '切换涂装线内置地图');
  }

  function readCarrierAssetFromDrop(event: DragEvent<HTMLDivElement>): AssetEntry | null {
    if (disabled || !hasCarrierModelPayload(event)) return null;
    event.preventDefault();
    event.stopPropagation();
    setActiveDropZone(null);
    const asset = decodeModelAssetDragPayload(event.dataTransfer.getData(MODEL_ASSET_DRAG_MIME_TYPE));
    if (!asset || asset.libraryKind !== 'model' || !isPaintingLineCarrierSource(asset)) {
      pushLog('涂装线小车模板只接受 meta.json 含有效 paintingLineRig 装配声明的模型。');
      return null;
    }
    return asset;
  }

  function handleDefaultDrop(event: DragEvent<HTMLDivElement>): void {
    const asset = readCarrierAssetFromDrop(event);
    if (!asset) return;
    if (generator && importCarrier(generator.id, asset, generator.components.transform.position)) {
      paintingLineSimulationSession.stop(generator.id);
    }
  }

  function handleRuleTargetDrop(event: DragEvent<HTMLDivElement>, ruleIndex: number): void {
    const asset = readCarrierAssetFromDrop(event);
    if (!asset) return;
    const target = createModelGeneratorTargetFromAsset(asset);
    if (!target || target.kind !== 'model') {
      pushLog('无法从所选模型创建涂装线小车类型模板。');
      return;
    }
    updateSkidTypeRule(ruleIndex, { target }, '更新涂装线小车类型模板');
  }

  function renderTargetSlot(options: {
    id: string;
    label: string;
    ariaLabel: string;
    clearAriaLabel: string;
    target: ModelGeneratorModelTarget | null;
    subtitle: string;
    emptyText: string;
    clearTitle: string;
    onClear: () => void;
    onDrop: (event: DragEvent<HTMLDivElement>) => void;
  }): ReactElement {
    const { target } = options;
    return (
      <div className="model-generator-target-row">
        <span className="model-generator-target-label">{options.label}</span>
        <div
          aria-label={options.ariaLabel}
          className={activeDropZone === options.id
            ? 'model-generator-target-slot model-generator-target-slot-active'
            : 'model-generator-target-slot'}
          onDragEnter={event => {
            if (disabled || !hasCarrierModelPayload(event)) return;
            event.preventDefault();
            setActiveDropZone(options.id);
          }}
          onDragOver={event => {
            if (disabled || !hasCarrierModelPayload(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setActiveDropZone(options.id);
          }}
          onDragLeave={event => {
            const related = event.relatedTarget;
            if (related instanceof Node && event.currentTarget.contains(related)) return;
            if (activeDropZone === options.id) setActiveDropZone(null);
          }}
          onDrop={options.onDrop}
          title={target?.modelAsset.sourcePath ?? options.emptyText}
        >
          {target ? <>
            <span className="model-generator-target-preview" aria-hidden="true">
              {target.thumbnailUrl
                ? <img alt="" src={target.thumbnailUrl} onError={event => { event.currentTarget.style.display = 'none'; }} />
                : <span>Model</span>}
            </span>
            <span className="model-generator-target-text">
              <strong>{target.displayName}</strong>
              <small>{options.subtitle}</small>
            </span>
            <button
              aria-label={options.clearAriaLabel}
              className="model-generator-clear-button"
              disabled={disabled}
              onClick={options.onClear}
              title={options.clearTitle}
              type="button"
            >×</button>
          </> : <span className="model-generator-target-empty">{options.emptyText}</span>}
        </div>
      </div>
    );
  }

  function startSimulation(): void {
    if (disabled || runtimeMode !== 'edit' || !config.targetEntityId || bindingError || mapError) return;
    paintingLineSimulationSession.start(sceneSessionId, generatorId);
  }

  return <>
    <fieldset className="transform-fieldset">
      <legend>涂装线地图</legend>
      <p className="muted">可使用内置示例，或选择场景中带有下层主路线声明的涂装线线体；线体位姿变化会同步到小车路线。</p>
      <label className="inspector-row"><span>地图选择</span>
        <select aria-label="涂装线内置路线" disabled={disabled} value={mapSelectValue}
          onChange={event => changeMap(event.target.value)}>
          <optgroup label="内置示例">
            {(Object.keys(ROUTE_LABELS) as Exclude<PaintingLineRouteKind, 'model'>[]).map(kind => <option key={kind} value={kind}>{ROUTE_LABELS[kind]}</option>)}
          </optgroup>
          <optgroup label="场景线体">
            {mapOptions.map(id => <option key={id} value={`model:${id}`}>{entities[id].name || id}</option>)}
            {config.route.kind === 'model' && config.route.mapEntityId && !mapOptions.includes(config.route.mapEntityId)
              && <option value={`model:${config.route.mapEntityId}`}>{entities[config.route.mapEntityId]?.name ?? '线体已缺失'}（当前绑定）</option>}
          </optgroup>
        </select>
      </label>
      {config.route.kind === 'model' ? <>
        {mapDeclaration && mapTrack && <>
          <label className="inspector-row"><span>行走路线</span>
            <select aria-label="涂装线模型主路线" disabled={disabled} value={mapTrack.id}
              onChange={event => {
                const trackId = event.target.value;
                const track = mapDeclaration.tracks.find(candidate => candidate.id === trackId);
                paintingLineSimulationSession.stop(generatorId);
                commit({
                  ...config,
                  route: { ...config.route, trackId },
                  drive: { ...config.drive, playback: track?.closed ? 'loop' : 'ping-pong' },
                }, '切换涂装线下层主路线');
              }}>
              {mapDeclaration.tracks.map(track => <option key={track.id} value={track.id}>{track.name}</option>)}
            </select>
          </label>
          <p className="muted">来源节点：{mapDeclaration.sourceNode}；参考层：下层轮轴中心线；{mapTrack.closed ? '闭合路线' : '开放路线'}。</p>
          {mapDeclaration.version === 2 && 'segmentIds' in mapTrack && <>
            <p className="muted">
              业务图：{mapDeclaration.segments.length} 段；当前路线：{mapTrack.segmentIds.length} 段；GLB 哈希：{mapDeclaration.sourceGlbSha256.slice(0, 12)}…
            </p>
            {resolvedMapTrack && resolvedMapTrack.connections.length > 0 && <div role="status">
              <p className="muted">以下业务连接的几何端点不重合，运行时仅作显式汇合过渡，不焊接线段：</p>
              {resolvedMapTrack.connections.map(connection => <p className="digital-twin-effect-error" key={`${connection.before}-${connection.after}`}>
                {connection.before} → {connection.after}：{connection.gapMeters.toFixed(3)} m
              </p>)}
            </div>}
          </>}
          <p className="muted">主路线为 DC3 → ST22，DC3/DC4 选择 FB，DC5 选择 FS。轨道解析与元数据导出请选中线体后操作。</p>
        </>}
        {mapError && <p className="digital-twin-effect-error" role="status">{mapError}</p>}
      </> : <>
        <NumberField label={config.route.kind === 'straight' ? '路线长度 (m)' : config.route.kind === 's-curve' ? '首尾直线长度 (m)' : '环线直线段长度 (m)'}
          value={config.route.straightLengthMeters} min={0.1} max={10000} disabled={disabled}
          onChange={value => updateRoute({ straightLengthMeters: value }, '更新涂装线直线长度')} />
        {config.route.kind !== 'straight' && <NumberField label="转弯半径 (m)" value={config.route.radiusMeters}
          min={0.6} max={1000} disabled={disabled}
          onChange={value => updateRoute({ radiusMeters: value }, '更新涂装线转弯半径')} />}
        <NumberField label="轮轴中心高度 (m)" value={config.route.heightMeters} min={-10000} max={10000} disabled={disabled}
          onChange={value => updateRoute({ heightMeters: value }, '更新涂装线轮轴高度')} />
      </>}
      <label className="mqtt-config-dialog-checkbox">
        <input type="checkbox" disabled={disabled} checked={config.route.showPath}
          onChange={event => updateRoute({ showPath: event.target.checked }, '切换涂装线地图显示')} />
        显示运行路线辅助线
      </label>
    </fieldset>

    <fieldset className="transform-fieldset model-generator-fieldset">
      <legend>小车生成</legend>
      {renderTargetSlot({
        id: 'default-target',
        label: '共享生成模板',
        ariaLabel: '共享生成模板拖放槽',
        clearAriaLabel: '清空共享生成模板',
        target: config.defaultTarget,
        subtitle: '项目模型 · 涂装线小车模板',
        emptyText: '从模型库拖入涂装线小车',
        clearTitle: '清空模板并解除模拟实例绑定，不删除场景中的小车',
        onClear: () => {
          paintingLineSimulationSession.stop(generatorId);
          commit({ ...config, defaultTarget: null, targetEntityId: null }, '清空涂装线共享生成模板');
        },
        onDrop: handleDefaultDrop,
      })}
      <p className="muted model-generator-unit-hint">默认模板用于本地模拟，以及停止器模式下未命中车型规则时的兜底生成。</p>
      <label className="inspector-row"><span>模拟实例</span>
        <select aria-label="涂装线被驱动模型" disabled={disabled} value={config.targetEntityId ?? ''}
          onChange={event => {
            paintingLineSimulationSession.stop(generatorId);
            const targetEntityId = event.target.value || null;
            const targetRig = getPaintingLineRigDeclaration(entities[targetEntityId ?? '']?.components.modelAsset);
            const route = !config.targetEntityId && targetRig
              ? { ...config.route, heightMeters: targetRig.defaultAxleHeightMeters }
              : config.route;
            commit({ ...config, targetEntityId, route }, '绑定涂装线模拟小车');
          }}>
          <option value="">未绑定</option>
          {config.targetEntityId && !targets.includes(config.targetEntityId)
            && <option value={config.targetEntityId}>{entities[config.targetEntityId]?.name ?? '目标已缺失'}（当前绑定）</option>}
          {targets.map(id => <option key={id} value={id}>{entities[id].name || id}</option>)}
        </select>
      </label>
      {bindingError && <p className="digital-twin-effect-error" role="status">
        {missingTarget ? '绑定目标已删除，原绑定 ID 已保留；请重新选择。' : bindingError}
      </p>}
    </fieldset>

    <fieldset className="transform-fieldset model-generator-fieldset">
      <legend>车型与货物颜色</legend>
      <div className="model-generator-section-header">
        <span>小车类型规则</span>
        <button
          type="button"
          aria-label="添加小车类型规则"
          disabled={disabled || config.skidTypeRules.length >= PAINTING_LINE_MAX_SKID_TYPE_RULES}
          onClick={addSkidTypeRule}
          title="按 occupiedSkidWorkpieceTypes 类型值添加小车模型规则"
        >+</button>
      </div>
      <p className="muted">停止器模式按 occupiedSkidWorkpieceTypes 与车号下标匹配类型值（忽略大小写）；未命中或未上报时使用共享生成模板。规则模型仅保存模板，不导入场景实体。</p>
      {config.skidTypeRules.length === 0
        && <p className="muted model-generator-empty-hint">暂无类型规则，全部小车使用共享生成模板。</p>}
      {config.skidTypeRules.map((rule, index) => (
        <div className="model-generator-rule-card" key={rule.id}>
          <div className="model-generator-card-header">
            <span>车型规则 {index + 1}</span>
            <span className="model-generator-inline-actions">
              <button type="button" disabled={disabled || index === 0} aria-label={`上移小车类型规则 ${index + 1}`}
                onClick={() => moveSkidTypeRule(index, -1)} title="上移规则">↑</button>
              <button type="button" disabled={disabled || index === config.skidTypeRules.length - 1}
                aria-label={`下移小车类型规则 ${index + 1}`}
                onClick={() => moveSkidTypeRule(index, 1)} title="下移规则">↓</button>
              <button type="button" disabled={disabled} aria-label={`删除小车类型规则 ${index + 1}`}
                onClick={() => removeSkidTypeRule(index)} title="删除规则">−</button>
            </span>
          </div>
          <label className="inspector-row"><span>类型值</span>
            <input type="text" aria-label={`小车类型值 ${index + 1}`} maxLength={128} placeholder="如 1、2 或类型编码"
              value={rule.workpieceType} disabled={disabled}
              onChange={event => updateSkidTypeRule(index, { workpieceType: event.target.value }, '更新涂装线小车类型值')} />
          </label>
          {renderTargetSlot({
            id: `skid-type-target-${rule.id}`,
            label: '小车模型',
            ariaLabel: `小车类型模型拖放槽 ${index + 1}`,
            clearAriaLabel: `清空小车类型模板 ${index + 1}`,
            target: rule.target,
            subtitle: '项目模型 · 类型小车模板',
            emptyText: '从模型库拖入该类型的小车模型',
            clearTitle: '清空该类型的小车模板，回退共享生成模板',
            onClear: () => updateSkidTypeRule(index, { target: null }, '清空涂装线小车类型模板'),
            onDrop: event => handleRuleTargetDrop(event, index),
          })}
        </div>
      ))}

      <div className="model-generator-section-header">
        <span>货物颜色</span>
      </div>
      <label className="mqtt-config-dialog-checkbox">
        <input type="checkbox" aria-label="按报文给货物着色" disabled={disabled} checked={config.cargoPaint.enabled}
          onChange={event => updateCargoPaint({ enabled: event.target.checked }, '切换涂装线货物着色')} />
        按 occupiedSkidPaintColors 给所挂货物着色
      </label>
      {config.cargoPaint.enabled && <>
        <div className="inspector-row">
          <span>默认货物颜色</span>
          <span className="model-generator-inline-actions" style={{ alignItems: 'center' }}>
            <input type="color" aria-label="默认货物颜色" disabled={disabled}
              style={{ width: 56, minWidth: 56 }}
              value={config.cargoPaint.defaultColor ?? '#ffffff'}
              onChange={event => updateCargoPaint({ defaultColor: event.target.value }, '更新默认货物颜色')} />
            <small className="muted">{config.cargoPaint.defaultColor ?? '保持原色'}</small>
            <button type="button" aria-label="默认货物颜色保持原色"
              disabled={disabled || config.cargoPaint.defaultColor === null}
              onClick={() => updateCargoPaint({ defaultColor: null }, '恢复货物默认原色')}
              title="报文未提供可识别颜色时保持模型原色">原色</button>
          </span>
        </div>
        <p className="muted">货物匹配关键字按网格名或材质名忽略大小写包含匹配；默认「运输」匹配材质「运输 1」所在的货物本体。关键字为空时不着色。</p>
        <div className="model-generator-inline-actions" role="group" aria-label="货物匹配关键字列表">
          {config.cargoPaint.meshKeywords.map(keyword => (
            <button key={keyword} type="button" disabled={disabled}
              aria-label={`移除货物关键字 ${keyword}`}
              title={`移除关键字 ${keyword}`}
              onClick={() => updateCargoPaint({
                meshKeywords: config.cargoPaint.meshKeywords.filter(item => item !== keyword),
              }, '移除货物匹配关键字')}>
              {keyword} ×
            </button>
          ))}
          {config.cargoPaint.meshKeywords.length === 0 && <span className="muted">未设置关键字</span>}
        </div>
        <label className="inspector-row"><span>添加关键字</span>
          <input type="text" aria-label="货物匹配关键字输入" maxLength={64} disabled={disabled}
            placeholder="输入关键字后回车或失焦添加" value={keywordDraft}
            onChange={event => setKeywordDraft(event.target.value)}
            onKeyDown={handleKeywordKeyDown}
            onBlur={commitKeywordDraft} />
        </label>
        <div className="model-generator-section-header">
          <span>颜色映射规则</span>
          <button type="button" aria-label="添加颜色映射规则"
            disabled={disabled || config.cargoPaint.colorRules.length >= PAINTING_LINE_MAX_CARGO_COLOR_RULES}
            onClick={addColorRule} title="把报文中的颜色编码映射为指定颜色">+</button>
        </div>
        <p className="muted">可直接识别 #RRGGBB、rgb(r,g,b) 及常见中英文颜色名（如 红、红色、red、blue）；报文发送数字或编码时请在此添加映射，映射优先。</p>
        {config.cargoPaint.colorRules.map((rule, index) => (
          <div className="model-generator-rule-card" key={rule.id}>
            <div className="model-generator-card-header">
              <span>颜色映射 {index + 1}</span>
              <span className="model-generator-inline-actions">
                <button type="button" disabled={disabled} aria-label={`删除颜色映射 ${index + 1}`}
                  onClick={() => updateCargoPaint({
                    colorRules: config.cargoPaint.colorRules.filter((_, ruleIndex) => ruleIndex !== index),
                  }, '删除涂装线颜色映射')} title="删除颜色映射">−</button>
              </span>
            </div>
            <label className="inspector-row"><span>报文颜色值</span>
              <input type="text" aria-label={`颜色映射值 ${index + 1}`} maxLength={128} disabled={disabled}
                placeholder="如 1、RED、浅灰" value={rule.value}
                onChange={event => updateColorRule(index, { value: event.target.value }, '更新货物颜色映射值')} />
            </label>
            <label className="inspector-row"><span>显示颜色</span>
              <span className="model-generator-inline-actions" style={{ alignItems: 'center' }}>
                <input type="color" aria-label={`颜色映射颜色 ${index + 1}`} disabled={disabled} value={rule.color}
                  style={{ width: 56, minWidth: 56 }}
                  onChange={event => updateColorRule(index, { color: event.target.value }, '更新货物颜色映射颜色')} />
                <small className="muted">{rule.color}</small>
              </span>
            </label>
          </div>
        ))}
      </>}
    </fieldset>

    <fieldset className="transform-fieldset">
      <legend>运行与模拟</legend>
      <div className="model-generator-inline-actions" role="group" aria-label="涂装线模拟运行">
        <button
          type="button"
          disabled={disabled || runtimeMode !== 'edit' || !config.targetEntityId || !!bindingError || !!mapError}
          aria-pressed={simulating}
          onClick={() => simulating ? paintingLineSimulationSession.stop(generatorId) : startSimulation()}
        >{simulating ? '停止模拟' : '模拟运行'}</button>
      </div>
      <p className="muted" role="status" aria-live="polite">
        {runtimeMode === 'preview' ? '当前处于运行预览。' : diagnostic || (config.targetEntityId ? '点击“模拟运行”测试当前地图。' : '请先拖入共享模板并绑定模拟实例。')}
      </p>
      <p className="muted">模拟在编辑态本地运行，从初始行程重新开始；停止、切换选择或重开场景后恢复模型，不保存逐帧位置，也不进行 MQTT 预检。</p>
      <label className="inspector-row"><span>正式驱动方式</span>
        <select aria-label="涂装线驱动方式" disabled={disabled} value={config.drive.mode}
          onChange={event => updateDrive({ mode: event.target.value as PaintingLineGeneratorConfig['drive']['mode'] }, '切换涂装线驱动方式')}>
          <option value="demo">内置演示（无需 MQTT）</option>
          <option value="external">外部设备行程</option>
          <option value="stopper">停止器 MQTT（stopper_tz）</option>
        </select>
      </label>
      {config.drive.mode === 'stopper' && <>
        <NumberField label="小车额外间距 (m)" value={config.drive.vehicleGapMeters}
          min={0} max={20} disabled={disabled}
          onChange={value => updateDrive({ vehicleGapMeters: value }, '更新涂装线小车额外间距')} />
        <p className="muted">按小车实测外廓总长计算的最大净空上限；区间较短或队列较密时会自动缩小，最小贴合外廓且不穿模。</p>
        <p className="muted">停止器报文三个数组按下标一一对应：occupiedSkidNos（车号）、occupiedSkidWorkpieceTypes（小车类型）、occupiedSkidPaintColors（货物颜色）。</p>
      </>}
      <NumberField label="初始行程 (m)" value={config.drive.initialDistanceMeters} min={0} max={1000000} disabled={disabled}
        onChange={value => updateDrive({ initialDistanceMeters: value }, '更新涂装线初始行程')} />
      <NumberField label="模拟速度 (m/s)" value={config.drive.speedMetersPerSecond}
        min={0} max={20} disabled={disabled}
        onChange={value => updateDrive({ speedMetersPerSecond: value }, '更新涂装线运行速度')} />
      <label className="inspector-row"><span>初始方向</span>
        <select aria-label="涂装线初始方向" disabled={disabled} value={String(config.drive.direction)}
          onChange={event => updateDrive({ direction: event.target.value === '-1' ? -1 : 1 }, '更新涂装线运行方向')}>
          <option value="1">沿路线正向</option><option value="-1">沿路线反向</option>
        </select>
      </label>
      <label className="inspector-row"><span>播放方式</span>
        <select aria-label="涂装线播放方式" disabled={disabled || config.route.kind === 'oval' || mapTrack?.closed === true} value={config.drive.playback}
          onChange={event => updateDrive({ playback: event.target.value as PaintingLineGeneratorConfig['drive']['playback'] }, '更新涂装线播放方式')}>
          {config.route.kind === 'oval' || mapTrack?.closed === true
            ? <option value="loop">连续循环</option>
            : <><option value="ping-pong">往返</option><option value="once">单次到端点停止</option></>}
        </select>
      </label>
      {config.drive.mode === 'external' && <p className="muted">正式运行等待外部设备写入累计行程；编辑态“模拟运行”仍使用上述本地速度，不会改写驱动方式。</p>}
    </fieldset>

    <fieldset className="transform-fieldset" data-testid="painting-line-motion-arrows">
      <legend>行驶箭头特效</legend>
      <label className="mqtt-config-dialog-checkbox">
        <input
          type="checkbox"
          aria-label="启用行驶箭头"
          disabled={disabled}
          checked={arrowConfig.enabled}
          onChange={event => updateMotionArrows({ enabled: event.target.checked }, '切换涂装线行驶箭头特效')}
        />
        启用行驶箭头
      </label>
      <p className="muted">小车接到行驶指令移动时沿剩余行驶路线显示流动箭头，同路线多车跟驰自动避让重叠，到站停驻或进入提升机后平滑淡出。</p>
      {arrowConfig.enabled && <>
        <div
          data-testid="painting-line-motion-arrow-style-drop"
          className={arrowDragActive
            ? 'model-generator-target-slot model-generator-target-slot-active'
            : 'model-generator-target-slot'}
          aria-label="涂装线箭头样式拖放区"
          onDragOver={event => {
            event.preventDefault();
            event.stopPropagation();
            const accepted = !arrowDisabled
              && event.dataTransfer.types.includes(BUILT_IN_ASSET_DRAG_MIME_TYPE)
              && !event.dataTransfer.types.includes('Files');
            event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
            setArrowDragActive(accepted);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
              setArrowDragActive(false);
            }
          }}
          onDrop={event => {
            event.preventDefault();
            event.stopPropagation();
            setArrowDragActive(false);
            const style = readConveyorSurfaceArrowStyleDrop(event.dataTransfer, arrowDisabled);
            if (style) {
              updateMotionArrows({ style }, '更新涂装线行驶箭头样式');
              setArrowDropMessage(`已应用${getPoiEffectDefinition(style).name}样式`);
            } else if (!arrowDisabled) {
              setArrowDropMessage('仅接受特效库中的箭头样式。');
            }
          }}
        >
          <span className="model-generator-target-text" style={{ gridColumn: '1 / -1' }}>
            <strong>箭头样式：{getPoiEffectDefinition(arrowConfig.style).name}</strong>
            <small>从特效库拖入箭头卡片切换样式，保留颜色、尺寸与高度设置</small>
          </span>
        </div>
        <label className="inspector-row"><span>箭头样式</span>
          <select
            aria-label="涂装线行驶箭头样式"
            disabled={arrowDisabled}
            value={arrowConfig.style}
            onChange={event => {
              if (isConveyorSurfaceArrowStyle(event.target.value)) {
                updateMotionArrows({ style: event.target.value }, '更新涂装线行驶箭头样式');
              }
            }}
          >
            {CONVEYOR_SURFACE_ARROW_STYLES.map(style => (
              <option key={style} value={style}>{getPoiEffectDefinition(style).name}</option>
            ))}
          </select>
        </label>
        {arrowDropMessage && <p className="muted" role="status">{arrowDropMessage}</p>}
        <details>
          <summary>外观与动画</summary>
          <label className="inspector-row"><span>箭头颜色</span>
            <input
              type="color"
              aria-label="涂装线箭头颜色"
              disabled={arrowDisabled}
              value={arrowConfig.color}
              onChange={event => updateMotionArrows({ color: event.target.value }, '更新涂装线箭头颜色')}
            />
          </label>
          <NumberField label="发光强度" value={arrowConfig.intensity} min={0} max={10} disabled={arrowDisabled}
            onChange={intensity => updateMotionArrows({ intensity }, '更新涂装线箭头发光强度')} />
          <NumberField label="透明度" value={arrowConfig.opacity} min={0} max={1} disabled={arrowDisabled}
            onChange={opacity => updateMotionArrows({ opacity }, '更新涂装线箭头透明度')} />
          <NumberField label="条带宽度 (m)" value={arrowConfig.width} min={0.05} max={10} disabled={arrowDisabled}
            onChange={width => updateMotionArrows({ width }, '更新涂装线箭头条带宽度')} />
          <NumberField label="高度偏移 (m)" value={arrowConfig.heightOffsetMeters} min={-10} max={10} disabled={arrowDisabled}
            onChange={heightOffsetMeters => updateMotionArrows({ heightOffsetMeters }, '更新涂装线箭头高度偏移')} />
          <NumberField label="前瞻长度 (m，0自动)" value={arrowConfig.maxLengthMeters} min={0} max={1000} disabled={arrowDisabled}
            onChange={maxLengthMeters => updateMotionArrows({ maxLengthMeters }, '更新涂装线箭头前瞻长度')} />
          {!fullStripArrowStyle && <NumberField label="箭头长度 (m)" value={arrowConfig.arrowLength} min={0.02} max={100} disabled={arrowDisabled}
            onChange={arrowLength => updateMotionArrows({ arrowLength }, '更新涂装线箭头长度')} />}
          <NumberField label="箭头宽度 (m)" value={arrowConfig.arrowWidth} min={0.02} max={100} disabled={arrowDisabled}
            onChange={arrowWidth => updateMotionArrows({ arrowWidth }, '更新涂装线箭头宽度')} />
          {repeatedArrowStyle && <NumberField
            label={fullStripArrowStyle ? '目标间距 (m)' : '中心间距 (m)'}
            value={arrowConfig.spacing}
            min={fullStripArrowStyle ? 0.04 : arrowConfig.arrowLength + 0.02}
            max={10000}
            disabled={arrowDisabled}
            onChange={spacing => updateMotionArrows({ spacing }, '更新涂装线箭头间距')}
          />}
          <NumberField
            label={fullStripArrowStyle ? '流动速度（倍率）' : '流动速度 (m/s)'}
            value={arrowConfig.speed}
            min={0}
            max={100}
            disabled={arrowDisabled}
            onChange={speed => updateMotionArrows({ speed }, '更新涂装线箭头流动速度')}
          />
          <label className="mqtt-config-dialog-checkbox">
            <input
              type="checkbox"
              aria-label="启用涂装线箭头呼吸效果"
              disabled={arrowDisabled}
              checked={arrowConfig.breathingEnabled}
              onChange={event => updateMotionArrows({ breathingEnabled: event.target.checked }, '切换涂装线箭头呼吸效果')}
            />
            启用呼吸效果
          </label>
          <NumberField label="呼吸周期 (s)" value={arrowConfig.breathingPeriod} min={0.25} max={30}
            disabled={arrowDisabled || !arrowConfig.breathingEnabled}
            onChange={breathingPeriod => updateMotionArrows({ breathingPeriod }, '更新涂装线箭头呼吸周期')} />
          <NumberField label="呼吸强度" value={arrowConfig.breathingStrength} min={0} max={1}
            disabled={arrowDisabled || !arrowConfig.breathingEnabled}
            onChange={breathingStrength => updateMotionArrows({ breathingStrength }, '更新涂装线箭头呼吸强度')} />
        </details>
      </>}
    </fieldset>
  </>;
}

function NumberField({ label, value, min, max, disabled, onChange }: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return <label className="number-row"><span>{label}</span>
    <input type="number" aria-label={label} disabled={disabled} value={Number(value.toFixed(6))}
      min={min} max={max} step={0.1} onChange={event => {
        if (!event.target.value || !Number.isFinite(Number(event.target.value))) return;
        onChange(Number(event.target.value));
      }} />
  </label>;
}
