import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { EngineStore } from '@babylonjs/core/Engines/engineStore.js';
import type { AssetEntry } from '../assets/AssetDatabase';
import type { ModelAssetComponent } from '../model/components';
import { getPaintingLineMapDeclaration } from '../model/paintingLineMap';
import { analyzePaintingLineBusiness } from '../model/paintingLineBusiness';
import { useEditorStore } from '../store/editorStore';
import { ensureEditorPaintingLineOverlay } from './scene-view/EditorPaintingLineOverlay';
import { paintingLineOverlayStore } from '../model/paintingLineOverlay';
import { decodePaintingLinePath, type PaintingLineMapParseRequest } from '../../../electron/shared/paintingLineMapContract';
import { paintingLineSimulationSession } from '../../runtime/paintingLineSimulationSession';
import { deviceTelemetryStore } from '../../runtime/mqtt/deviceTelemetry';
import {
  findPaintingLineMapGenerators,
  getLatestPaintingLineStopperSnapshot,
} from '../model/paintingLineStopperTelemetry';

type Props = {
  entityId: string;
  modelAsset: ModelAssetComponent;
  selectedDeviceId: string | null;
  disabled: boolean;
  onSelectDevice: (deviceId: string | null) => void;
};

const MODEL_ROUTE: PaintingLineMapParseRequest['route'] = {
  start: 'DC3',
  end: 'ST22',
  branches: { DC3: 'FB', DC4: 'FB', DC5: 'FS' },
};

function PaintingLineTrackDataInspector({ entityId, modelAsset, disabled }: Pick<Props, 'entityId' | 'modelAsset' | 'disabled'>) {
  const [parsingMap, setParsingMap] = useState(false);
  const [exportingMap, setExportingMap] = useState(false);
  const [parseReport, setParseReport] = useState<string[]>([]);
  const refreshModelInstancesFromAssets = useEditorStore(state => state.refreshModelInstancesFromAssets);
  const pushLog = useEditorStore(state => state.pushLog);
  const declaration = getPaintingLineMapDeclaration(modelAsset);

  function stopMapSimulations(): void {
    const scene = useEditorStore.getState().scene;
    for (const id of scene.entityIds) {
      if (scene.entities[id]?.components.paintingLineGenerator?.route.mapEntityId === entityId) {
        paintingLineSimulationSession.stop(id);
      }
    }
  }

  async function parseMap(): Promise<void> {
    if (disabled || parsingMap || !modelAsset.sourcePath) return;
    const packagePath = modelAsset.sourcePath.replace(/[\\/][^\\/]*$/, '');
    stopMapSimulations();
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
    if (disabled || exportingMap || !modelAsset.sourcePath || declaration?.version !== 2) return;
    const packagePath = modelAsset.sourcePath.replace(/[\\/][^\\/]*$/, '');
    setExportingMap(true);
    try {
      const result = await window.editorApi.exportPaintingLineMap({
        packagePath,
        expectedSourceGlbSha256: declaration.sourceGlbSha256,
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

  return <fieldset className="transform-fieldset">
    <legend>轨道数据</legend>
    <p className="muted">{declaration?.version === 2
      ? `业务图：${declaration.segments.length} 段；GLB 哈希：${declaration.sourceGlbSha256.slice(0, 12)}…`
      : '当前为旧版轨道声明，可重新解析升级为 v2 业务图。'}</p>
    <div className="model-generator-inline-actions">
      <button type="button" disabled={disabled || parsingMap || exportingMap || !modelAsset.sourcePath} onClick={() => void parseMap()}>
        {parsingMap ? '正在后台解析…' : '重新解析轨道'}
      </button>
      <button type="button" disabled={disabled || parsingMap || exportingMap || !modelAsset.sourcePath || declaration?.version !== 2}
        title="导出包含 paintingLineMap 的完整 meta.json，供人工上传中台"
        onClick={() => void exportMap()}>
        {exportingMap ? '正在导出…' : '导出 meta.json'}
      </button>
    </div>
    <p className="muted">GLB 修改后由用户确认解析；主路线为 DC3 → ST22，DC3/DC4 选择 FB，DC5 选择 FS。不会在打开旧场景时自动写盘。</p>
    {parseReport.length > 0 && <div role="status" aria-live="polite">
      {parseReport.map((message, index) => <p className={index === 0 ? 'muted' : 'digital-twin-effect-error'} key={message}>{message}</p>)}
    </div>}
  </fieldset>;
}

function PaintingLineStopperTelemetryInspector({ entityId, stopperId }: { entityId: string; stopperId: string }) {
  const scene = useEditorStore(state => state.scene);
  const generators = findPaintingLineMapGenerators(scene, entityId);
  const subscribeStopperTelemetry = useCallback((listener: () => void) => (
    deviceTelemetryStore.subscribe((snapshot) => {
      if (!snapshot || (snapshot.deviceType.toLowerCase() === 'stopper_tz' && snapshot.assetCode === stopperId)) {
        listener();
      }
    })
  ), [stopperId]);
  const snapshot = useSyncExternalStore(
    subscribeStopperTelemetry,
    () => getLatestPaintingLineStopperSnapshot(stopperId),
    () => null,
  );
  const occupiedSkidNos = snapshot?.fields.occupiedSkidNos;
  const queue = Array.isArray(occupiedSkidNos) ? occupiedSkidNos.map(String).join(' → ') : '';
  return <div className="telemetry-runtime-diagnostics">
    <strong>停止器 MQTT</strong>
    <p className="muted">接收产生器：{generators.length > 0
      ? generators.map(generator => `${generator.name}${generator.mode === 'stopper' ? '' : '（未启用停止器模式）'}`).join('、')
      : '当前线体未关联产生器'}</p>
    {snapshot ? <>
      <p className="muted">状态：{snapshot.faulted ? '故障' : '已接收'}；sourceId：{snapshot.sourceId}</p>
      <p className="muted">deviceType：{snapshot.deviceType} / assetCode：{snapshot.assetCode}</p>
      <p className="muted">最后接收：{formatTelemetryTimestamp(snapshot.receivedAt)}</p>
      <p className="muted">topic：{snapshot.topic}</p>
      <p className="muted">sequence：{snapshot.sequence ?? '—'} / sourceTimestamp：{formatTelemetryTimestamp(snapshot.sourceTimestamp)}</p>
      <p className="muted">排队小车（队首 → 队尾）：{queue || '空'}</p>
      <div className="telemetry-runtime-fields-wrap">
        <span>标准化 fields</span>
        <pre className="telemetry-runtime-fields">{JSON.stringify(snapshot.fields, null, 2)}</pre>
      </div>
      {snapshot.message && <p className="muted">设备 message：{snapshot.message}</p>}
    </> : <p className="muted">等待 stopper_tz / {stopperId} 的 MQTT 消息。</p>}
    <p className="muted">消息由涂装线产生器统一接收，此处只读显示最新快照。</p>
  </div>;
}

function formatTelemetryTimestamp(value: number | null): string {
  return value === null ? '—' : new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export function PaintingLineMapInspector({ entityId, modelAsset, selectedDeviceId, disabled, onSelectDevice }: Props) {
  const declaration = getPaintingLineMapDeclaration(modelAsset);
  const overlay = useSyncExternalStore(
    paintingLineOverlayStore.subscribe,
    () => paintingLineOverlayStore.get(entityId),
    () => undefined,
  );
  useEffect(() => {
    if (declaration?.version !== 2) return;
    const scene = EngineStore.Instances.flatMap(engine => engine.scenes).find(candidate => candidate.activeCamera);
    if (scene) ensureEditorPaintingLineOverlay(scene, useEditorStore.getState().sceneSessionId);
  });

  if (!declaration) return null;
  if (declaration.version !== 2) {
    return <PaintingLineTrackDataInspector entityId={entityId} modelAsset={modelAsset} disabled={disabled} />;
  }
  const analysis = analyzePaintingLineBusiness(declaration);
  const stoppers = analysis.devices.filter(device => device.kind === 'stopper');
  const switches = analysis.devices.filter(device => device.kind === 'switch');
  const selectedSegmentId = selectedDeviceId?.startsWith('segment:') ? selectedDeviceId.slice(8) : null;
  const selected = analysis.devices.find(device => device.id === (selectedSegmentId ? null : selectedDeviceId)) ?? null;
  const selectedSegment = declaration.segments.find(segment => segment.id === selectedSegmentId) ?? null;
  const selectedSegmentPoints = selectedSegment ? decodePaintingLinePath(selectedSegment.geometry.path) : null;
  const selectedSegmentLength = selectedSegmentPoints?.slice(1).reduce((sum, point, index) => {
    const previous = selectedSegmentPoints[index];
    return sum + Math.hypot(point.x - previous.x, point.y - previous.y, point.z - previous.z);
  }, 0) ?? 0;
  const selectedIssues = selected
    ? analysis.issues.filter(issue => issue.nodeId === selected.id
      || issue.segmentIds.some(id => selected.incomingSegmentIds.includes(id) || selected.outgoingSegmentIds.includes(id)))
    : [];

  return <>
  <PaintingLineTrackDataInspector entityId={entityId} modelAsset={modelAsset} disabled={disabled} />
  <fieldset className="transform-fieldset">
    <legend>线体设备（ST/DC）</legend>
    <p className="muted">选中线体时显示 ST/DC 标记：{stoppers.length} 个停止器、{switches.length} 个道岔。方向由关联线段的端点匹配确定。</p>
    <label className="mqtt-config-dialog-checkbox">
      <input type="checkbox" checked={overlay?.persistentDevices ?? false}
        onChange={event => paintingLineOverlayStore.set(entityId, { persistentDevices: event.target.checked })} />
      持久显示 ST/DC 控制点（取消选中后保留）
    </label>
    <label className="mqtt-config-dialog-checkbox">
      <input type="checkbox" checked={overlay?.showPaths ?? false}
        onChange={event => paintingLineOverlayStore.set(entityId, { showPaths: event.target.checked })} />
      显示高亮路径线段（全部 {declaration.segments.length} 段）
    </label>
    <p className="muted">路径使用抬升的加粗发光圆管，便于与原始线体重叠对照；两个开关仅影响编辑器辅助显示。</p>
    <label className="inspector-row"><span>设备节点</span>
      <select aria-label="线体ST/DC设备" value={selected?.id ?? ''}
        onChange={event => onSelectDevice(event.target.value || null)}>
        <option value="">请选择场景标记或设备</option>
        <optgroup label="ST 停止器">
          {stoppers.map(device => <option key={device.id} value={device.id}>
            {device.id}{device.issueCodes.length ? '（待校核）' : ''}
          </option>)}
        </optgroup>
        <optgroup label="DC 道岔">
          {switches.map(device => <option key={device.id} value={device.id}>
            {device.id}{device.issueCodes.length ? '（预留/待校核）' : ''}
          </option>)}
        </optgroup>
      </select>
    </label>
    {selected ? <div className="model-asset-meta">
      <p className="muted">类型：{selected.kind === 'switch' ? '道岔（出岔口控制）' : '停止器（限制通过）'}</p>
      <p className="muted">控制点：{selected.controlPlacement === 'junction-exit' ? '长点最后出口端' : '轨迹段终点'}</p>
      <p className="muted">局部坐标 (m)：X {selected.position.x.toFixed(3)}，Y {selected.position.y.toFixed(3)}，Z {selected.position.z.toFixed(3)}</p>
      <p className="muted">方向状态：根据业务关联线段的两两端点匹配确定，未使用单段几何朝向推断。</p>
      {selected.geometryMatchStatus === 'unresolved' && <p className="muted">
        几何诊断：关联端点相距 {selected.geometryGapMeters.toFixed(3)} m，当前坐标取匹配端点中点；不作为改模结论。
      </p>}
      {selected.junctionSegmentId && <p className="muted">长点段：{selected.junctionSegmentId}</p>}
      <p className="muted">进入段：{selected.incomingSegmentIds.join('、') || '无（线体边界/后续接口）'}</p>
      <p className="muted">离开段：{selected.outgoingSegmentIds.join('、') || '无（线体边界/后续接口）'}</p>
      {selected.kind === 'switch' && <>
        <p className="muted">FB：{selected.branches.FB ?? '未配置'}</p>
        <p className="muted">FS：{selected.branches.FS ?? '预留接口'}</p>
      </>}
      {selectedIssues.map(issue => <div key={`${issue.code}-${issue.nodeId}`} role="status">
        <p className="digital-twin-effect-error">{issue.message}</p>
        <p className="muted">后续改模：{issue.modelChange}</p>
      </div>)}
      {selected.kind === 'stopper' && <PaintingLineStopperTelemetryInspector entityId={entityId} stopperId={selected.id} />}
    </div> : <p className="muted">点击线体上的 ST/DC 标记，或从列表选择后查看属性。</p>}
    {analysis.issues.length > 0 && <p className="muted">待改模/预留记录共 {analysis.issues.length} 项；这些问题不会自动修正当前模型。</p>}
  </fieldset>
  <fieldset className="transform-fieldset">
    <legend>路径线段</legend>
    <p className="muted">点击原始模型 EQ_04_CarryTrack 的子节点，或从列表选择线段。原始节点映射到的高亮路径显示为黄色，线体本身不显示整体选中高亮。</p>
    <label className="inspector-row"><span>线段名称</span>
      <select aria-label="线体路径线段" value={selectedSegment?.id ?? ''} onChange={event => {
        const segmentId = event.target.value;
        if (!segmentId) {
          onSelectDevice(null);
          return;
        }
        paintingLineOverlayStore.set(entityId, { showPaths: true });
        onSelectDevice(`segment:${segmentId}`);
      }}>
        <option value="">请选择路径线段</option>
        {declaration.segments.map(segment => <option key={segment.id} value={segment.id}>{segment.id}</option>)}
      </select>
    </label>
    {selectedSegment && selectedSegmentPoints ? <div className="model-asset-meta">
      <p className="muted">段名：{selectedSegment.id}</p>
      <p className="muted">原始节点：{selectedSegment.sourceNode}</p>
      <p className="muted">业务方向：{selectedSegment.from} → {selectedSegment.to}</p>
      <p className="muted">类型：{selectedSegment.kind === 'junction' ? '合流长点' : '普通线段'}；几何：{selectedSegment.geometry.kind === 'line' ? '直线' : '复合曲线'}{selectedSegment.branch ? `；${selectedSegment.branch} 分支` : ''}</p>
      <p className="muted">长度：{selectedSegmentLength.toFixed(3)} m；采样点：{selectedSegmentPoints.length} 个</p>
      <p className="muted">起点 (m)：X {selectedSegmentPoints[0].x.toFixed(3)}，Y {selectedSegmentPoints[0].y.toFixed(3)}，Z {selectedSegmentPoints[0].z.toFixed(3)}</p>
      <p className="muted">终点 (m)：X {selectedSegmentPoints.at(-1)!.x.toFixed(3)}，Y {selectedSegmentPoints.at(-1)!.y.toFixed(3)}，Z {selectedSegmentPoints.at(-1)!.z.toFixed(3)}</p>
    </div> : <p className="muted">选择后可查看段名、业务起终点、几何类型、长度和局部坐标。</p>}
  </fieldset>
  </>;
}
