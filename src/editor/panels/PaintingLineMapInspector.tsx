import { useEffect, useSyncExternalStore } from 'react';
import { EngineStore } from '@babylonjs/core/Engines/engineStore.js';
import type { ModelAssetComponent } from '../model/components';
import { getPaintingLineMapDeclaration } from '../model/paintingLineMap';
import { analyzePaintingLineBusiness } from '../model/paintingLineBusiness';
import { useEditorStore } from '../store/editorStore';
import { ensureEditorPaintingLineOverlay } from './scene-view/EditorPaintingLineOverlay';
import { paintingLineOverlayStore } from '../model/paintingLineOverlay';
import { decodePaintingLinePath } from '../../../electron/shared/paintingLineMapContract';

type Props = {
  entityId: string;
  modelAsset: ModelAssetComponent;
  selectedDeviceId: string | null;
  onSelectDevice: (deviceId: string | null) => void;
};

export function PaintingLineMapInspector({ entityId, modelAsset, selectedDeviceId, onSelectDevice }: Props) {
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
  if (!declaration || declaration.version !== 2) return null;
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
