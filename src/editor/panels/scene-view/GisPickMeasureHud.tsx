import { useSyncExternalStore } from 'react';
import {
  clearGisViewportToolPoints,
  getGisViewportToolSnapshot,
  setGisViewportToolMode,
  setGisViewportToolNotice,
  stopGisViewportTool,
  subscribeGisViewportTool,
  undoLastGisViewportPickedPoint,
} from '../gisViewportToolState';

const WRAPPER_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  left: 12,
  right: 124,
  zIndex: 7,
  display: 'flex',
  justifyContent: 'center',
  pointerEvents: 'none',
};

const PANEL_STYLE: React.CSSProperties = {
  maxWidth: '100%',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  padding: '7px 12px',
  borderRadius: 10,
  background: 'rgba(10, 19, 34, 0.92)',
  border: '1px solid rgba(56, 189, 248, 0.65)',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
  backdropFilter: 'blur(8px)',
  color: '#e0f2fe',
  fontSize: 12,
  pointerEvents: 'auto',
};

const BTN_STYLE: React.CSSProperties = {
  border: '1px solid rgba(148, 179, 219, 0.35)',
  background: 'rgba(30, 41, 59, 0.85)',
  color: '#e2e8f0',
  borderRadius: 6,
  padding: '3px 9px',
  fontSize: 11.5,
  cursor: 'pointer',
  lineHeight: 1.4,
};

const ACTIVE_BTN_STYLE: React.CSSProperties = {
  ...BTN_STYLE,
  border: '1px solid rgba(56, 189, 248, 0.85)',
  background: 'rgba(2, 132, 199, 0.55)',
  color: '#ffffff',
  fontWeight: 600,
};

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters)) return '0.00 m';
  return meters >= 1000 ? `${(meters / 1000).toFixed(3)} km` : `${meters.toFixed(2)} m`;
}

function formatAreaSquareMeters(sqMeters: number): string {
  if (!Number.isFinite(sqMeters) || sqMeters <= 0) return '0.00 m²';
  if (sqMeters >= 1_000_000) return `${(sqMeters / 1_000_000).toFixed(4)} km²`;
  if (sqMeters >= 10_000) return `${(sqMeters / 10_000).toFixed(3)} 公顷 (${sqMeters.toFixed(0)} m²)`;
  return `${sqMeters.toFixed(2)} m²`;
}

/** 视口顶部悬浮 GIS 经纬度反查、地理测距与面积量测交互条（临时工具，不污染场景文档，Esc 退出）。 */
export function GisPickMeasureHud() {
  const tool = useSyncExternalStore(
    subscribeGisViewportTool,
    getGisViewportToolSnapshot,
    getGisViewportToolSnapshot,
  );

  if (tool.mode === 'off') return null;

  const latest = tool.points[tool.points.length - 1] ?? null;
  const lastSegment = tool.segmentDistancesMeters[tool.segmentDistancesMeters.length - 1];
  const isMultiPointMode = tool.mode === 'measure' || tool.mode === 'area';

  const handleCopyLatest = (): void => {
    if (!latest) return;
    let text = `WGS84: ${latest.wgs84.longitude.toFixed(6)}, ${latest.wgs84.latitude.toFixed(6)}, ${latest.wgs84.altitudeMeters.toFixed(2)}m | GCJ02: ${latest.gcj02.longitude.toFixed(6)}, ${latest.gcj02.latitude.toFixed(6)}`;
    if (tool.mode === 'measure' && tool.points.length >= 2) {
      text += ` | 总距: ${formatDistanceMeters(tool.totalDistanceMeters)}`;
    } else if (tool.mode === 'area' && tool.points.length >= 3) {
      text += ` | 面积: ${formatAreaSquareMeters(tool.areaSquareMeters)} | 周长: ${formatDistanceMeters(tool.perimeterMeters)}`;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        setGisViewportToolNotice('已复制测量结果到剪贴板');
      }).catch(() => {
        setGisViewportToolNotice('复制失败，请手动记录坐标');
      });
    }
  };

  return (
    <div style={WRAPPER_STYLE}>
      <div
        aria-live="polite"
        data-gis-pick-measure-hud={tool.mode}
        onPointerDown={(event) => event.stopPropagation()}
        role="status"
        style={PANEL_STYLE}
      >
        <strong style={{ color: '#38bdf8' }}>
          {tool.mode === 'pick' ? 'GIS 经纬度拾取' : tool.mode === 'area' ? 'GIS 面积量测' : 'GIS 地理测距'}
        </strong>
        <button
          onClick={() => setGisViewportToolMode('pick')}
          style={tool.mode === 'pick' ? ACTIVE_BTN_STYLE : BTN_STYLE}
          type="button"
        >
          单点坐标
        </button>
        <button
          onClick={() => setGisViewportToolMode('measure')}
          style={tool.mode === 'measure' ? ACTIVE_BTN_STYLE : BTN_STYLE}
          type="button"
        >
          连续测距
        </button>
        <button
          onClick={() => setGisViewportToolMode('area')}
          style={tool.mode === 'area' ? ACTIVE_BTN_STYLE : BTN_STYLE}
          type="button"
        >
          面积量测
        </button>

        {latest ? (
          <code style={{ fontSize: 11.5, color: '#bae6fd' }}>
            WGS84({latest.wgs84.longitude.toFixed(6)}, {latest.wgs84.latitude.toFixed(6)})
            {' · '}
            GCJ02({latest.gcj02.longitude.toFixed(6)}, {latest.gcj02.latitude.toFixed(6)})
            {' · '}
            海拔 {latest.wgs84.altitudeMeters.toFixed(2)}m
            {' · '}
            局部({latest.localMeters.x.toFixed(1)}, {latest.localMeters.y.toFixed(1)}, {latest.localMeters.z.toFixed(1)}m)
          </code>
        ) : (
          <span style={{ color: '#cbd5e1' }}>
            {tool.mode === 'area'
              ? '左键依次点击多边形顶点（至少 3 点自动闭合算面积 · Backspace/短右键撤点 · Esc 退出）'
              : '左键点击场景模型或地面即可反算经纬度与海拔（右键拖拽旋转 · 短右键/Backspace 撤点 · Esc 退出）'}
          </span>
        )}

        {tool.mode === 'measure' && tool.points.length >= 2 ? (
          <span
            style={{
              padding: '1px 8px',
              borderRadius: 999,
              background: 'rgba(14, 165, 233, 0.28)',
              border: '1px solid rgba(56, 189, 248, 0.6)',
              color: '#f0f9ff',
              fontWeight: 600,
            }}
          >
            点数 {tool.points.length} · 末段 {formatDistanceMeters(lastSegment ?? 0)} · 总距 {formatDistanceMeters(tool.totalDistanceMeters)}
          </span>
        ) : null}

        {tool.mode === 'area' && tool.points.length >= 2 ? (
          <span
            style={{
              padding: '1px 8px',
              borderRadius: 999,
              background: 'rgba(16, 185, 129, 0.28)',
              border: '1px solid rgba(52, 211, 153, 0.65)',
              color: '#ecfdf5',
              fontWeight: 600,
            }}
          >
            顶点 {tool.points.length}
            {tool.points.length >= 3
              ? ` · 面积 ${formatAreaSquareMeters(tool.areaSquareMeters)} · 周长 ${formatDistanceMeters(tool.perimeterMeters)}`
              : ' · 再点 1 个顶点即可闭合计算面积'}
          </span>
        ) : null}

        {tool.notice ? (
          <span style={{ color: '#fde68a', fontSize: 11.5 }}>{tool.notice}</span>
        ) : null}

        {isMultiPointMode && tool.points.length > 0 ? (
          <button
            onClick={() => undoLastGisViewportPickedPoint()}
            style={BTN_STYLE}
            title="撤销上一个采点（快捷键 Backspace 或短按右键）"
            type="button"
          >
            撤销上一点
          </button>
        ) : null}
        {latest ? (
          <button onClick={handleCopyLatest} style={BTN_STYLE} type="button">
            {isMultiPointMode ? '复制结果' : '复制坐标'}
          </button>
        ) : null}
        {tool.points.length > 0 ? (
          <button onClick={() => clearGisViewportToolPoints()} style={BTN_STYLE} type="button">
            清空
          </button>
        ) : null}
        <button onClick={() => stopGisViewportTool()} style={BTN_STYLE} type="button">
          退出 (Esc)
        </button>
      </div>
    </div>
  );
}
