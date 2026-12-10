import { useEffect, useState, useSyncExternalStore, type DragEvent } from 'react';
import { decodeModelAssetDragPayload, MODEL_ASSET_DRAG_MIME_TYPE, type AssetEntry } from '../assets/AssetDatabase';
import {
  createDefaultPaintingLineGeneratorConfig,
  isPaintingLineCarrierEntity,
  isPaintingLineCarrierSource,
  sanitizePaintingLineGeneratorConfig,
  validatePaintingLineTargetBinding,
  validatePaintingLineMapBinding,
  type PaintingLineGeneratorConfig,
  type PaintingLineRouteKind,
} from '../model/paintingLineGenerator';
import { useEditorStore } from '../store/editorStore';
import { getPaintingLineRigDeclaration } from '../model/paintingLineRig';
import { getPaintingLineMapDeclaration, isPaintingLineMapEntity, resolvePaintingLineTrackPoints } from '../model/paintingLineMap';
import { paintingLineSimulationSession } from '../../runtime/paintingLineSimulationSession';
import type { PaintingLineMapParseRequest } from '../../../electron/shared/paintingLineMapContract';

type Props = {
  component: PaintingLineGeneratorConfig;
  disabled: boolean;
};

const ROUTE_LABELS: Record<Exclude<PaintingLineRouteKind, 'model'>, string> = {
  straight: '直线示例',
  's-curve': 'S 弯示例',
  oval: '闭合环线示例',
};

const MODEL_ROUTE: PaintingLineMapParseRequest['route'] = {
  start: 'DC3',
  end: 'ST22',
  branches: { DC3: 'FB', DC4: 'FB', DC5: 'FS' },
};

export function PaintingLineGeneratorInspector({ component, disabled }: Props) {
  const [dropActive, setDropActive] = useState(false);
  const [parsingMap, setParsingMap] = useState(false);
  const [exportingMap, setExportingMap] = useState(false);
  const [parseReport, setParseReport] = useState<string[]>([]);
  const selectedEntityId = useEditorStore(state => state.scene.selectedEntityId);
  const entities = useEditorStore(state => state.scene.entities);
  const scene = useEditorStore(state => state.scene);
  const sceneSessionId = useEditorStore(state => state.sceneSessionId);
  const runtimeMode = useEditorStore(state => state.runtimeMode);
  const importCarrier = useEditorStore(state => state.importPaintingLineCarrier);
  const refreshModelInstancesFromAssets = useEditorStore(state => state.refreshModelInstancesFromAssets);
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
    setDropActive(false);
    setParseReport([]);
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

  function handleDrop(event: DragEvent<HTMLDivElement>): void {
    if (disabled || !event.dataTransfer.types.includes(MODEL_ASSET_DRAG_MIME_TYPE)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropActive(false);
    const asset = decodeModelAssetDragPayload(event.dataTransfer.getData(MODEL_ASSET_DRAG_MIME_TYPE));
    if (!asset || asset.libraryKind !== 'model' || !isPaintingLineCarrierSource(asset)) {
      pushLog('共享生成模板只接受 meta.json 含有效 paintingLineRig 装配声明的模型。');
      return;
    }
    if (generator && importCarrier(generator.id, asset, generator.components.transform.position)) {
      paintingLineSimulationSession.stop(generator.id);
    }
  }

  async function parseMap(): Promise<void> {
    if (disabled || parsingMap || !mapAsset?.sourcePath) return;
    const packagePath = mapAsset.sourcePath.replace(/[\\/][^\\/]*$/, '');
    paintingLineSimulationSession.stop(generatorId);
    setParsingMap(true);
    setParseReport([]);
    try {
      const result = await window.editorApi.parsePaintingLineMap({ packagePath, route: MODEL_ROUTE });
      refreshModelInstancesFromAssets([result.asset as AssetEntry]);
      setParseReport([
        result.refreshed
          ? `已更新 ${result.declaration.segments.length} 个业务线段及主路线。`
          : 'GLB 哈希与当前声明一致，无需写入。',
        ...result.warnings,
      ]);
      pushLog(result.refreshed ? '涂装线轨道解析完成，模型包与场景地图已刷新。' : '涂装线轨道声明已是最新。');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setParseReport([`解析失败：${message}`]);
      pushLog(`涂装线轨道解析失败：${message}`);
    } finally {
      setParsingMap(false);
    }
  }

  async function exportMap(): Promise<void> {
    if (disabled || exportingMap || !mapAsset?.sourcePath || mapDeclaration?.version !== 2) return;
    const packagePath = mapAsset.sourcePath.replace(/[\\/][^\\/]*$/, '');
    setExportingMap(true);
    try {
      const result = await window.editorApi.exportPaintingLineMap({
        packagePath,
        expectedSourceGlbSha256: mapDeclaration.sourceGlbSha256,
      });
      if (!result.canceled && result.filePath) {
        setParseReport([`已导出完整模型包元数据：${result.filePath}`]);
        pushLog(`涂装线 meta.json 已导出：${result.filePath}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setParseReport([`导出失败：${message}`]);
      pushLog(`涂装线 meta.json 导出失败：${message}`);
    } finally {
      setExportingMap(false);
    }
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
          <div className="model-generator-inline-actions">
            <button type="button" disabled={disabled || parsingMap || exportingMap || !mapAsset?.sourcePath} onClick={() => void parseMap()}>
              {parsingMap ? '正在后台解析…' : '重新解析轨道'}
            </button>
            <button type="button" disabled={disabled || parsingMap || exportingMap || mapDeclaration.version !== 2}
              title="导出包含 paintingLineMap 的完整 meta.json，供人工上传中台"
              onClick={() => void exportMap()}>
              {exportingMap ? '正在导出…' : '导出 meta.json'}
            </button>
          </div>
          <p className="muted">GLB 修改后由用户确认解析；主路线为 DC3 → ST22，DC3/DC4 选择 FB，DC5 选择 FS。不会在打开旧场景时自动写盘。</p>
          {parseReport.length > 0 && <div role="status" aria-live="polite">
            {parseReport.map((message, index) => <p className={index === 0 ? 'muted' : 'digital-twin-effect-error'} key={message}>{message}</p>)}
          </div>}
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
      <div className="model-generator-target-row">
        <span className="model-generator-target-label">共享生成模板</span>
        <div
          aria-label="共享生成模板拖放槽"
          className={dropActive ? 'model-generator-target-slot model-generator-target-slot-active' : 'model-generator-target-slot'}
          onDragEnter={event => {
            if (disabled || !event.dataTransfer.types.includes(MODEL_ASSET_DRAG_MIME_TYPE)) return;
            event.preventDefault();
            setDropActive(true);
          }}
          onDragOver={event => {
            if (disabled || !event.dataTransfer.types.includes(MODEL_ASSET_DRAG_MIME_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setDropActive(true);
          }}
          onDragLeave={event => {
            const related = event.relatedTarget;
            if (related instanceof Node && event.currentTarget.contains(related)) return;
            setDropActive(false);
          }}
          onDrop={handleDrop}
          title={config.defaultTarget?.modelAsset.sourcePath ?? '从模型库拖入涂装线小车；同时准备一辆用于模拟的独立实例'}
        >
          {config.defaultTarget ? <>
            <span className="model-generator-target-preview" aria-hidden="true">
              {config.defaultTarget.thumbnailUrl
                ? <img alt="" src={config.defaultTarget.thumbnailUrl} onError={event => { event.currentTarget.style.display = 'none'; }} />
                : <span>Model</span>}
            </span>
            <span className="model-generator-target-text">
              <strong>{config.defaultTarget.displayName}</strong>
              <small>项目模型 · 涂装线小车模板</small>
            </span>
            <button
              aria-label="清空共享生成模板"
              className="model-generator-clear-button"
              disabled={disabled}
              onClick={() => {
                paintingLineSimulationSession.stop(generatorId);
                commit({ ...config, defaultTarget: null, targetEntityId: null }, '清空涂装线共享生成模板');
              }}
              title="清空模板并解除模拟实例绑定，不删除场景中的小车"
              type="button"
            >×</button>
          </> : <span className="model-generator-target-empty">从模型库拖入涂装线小车</span>}
        </div>
      </div>
      <p className="muted model-generator-unit-hint">模板保存完整资产快照，供后续数据生成规则复用；当前先绑定一辆独立小车验证被动铰接运动，不直接接收 MQTT。</p>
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
        </select>
      </label>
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
