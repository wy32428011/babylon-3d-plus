import { useSyncExternalStore } from 'react';
import {
  clearCadRegionSelection,
  formatCadSelectionRegionText,
  getCadRegionSelectionSnapshot,
  requestCadRegionPlacement,
  resolveTargetCadEntityForSelection,
  startCadRegionSelection,
  stopCadRegionSelectionMode,
  subscribeCadRegionSelection,
} from '../../agent/cadRegionSelectionState';
import {
  triggerFocusCadDrawingTopView,
  triggerFocusCadRegionBounds,
} from '../../agent/ViewportDiagnosticBridge';
import { useEditorStore } from '../../store/editorStore';

export interface CadRegionSelectionHudProps {
  isRuntimePreview: boolean;
}

const HUD_SAFE_WRAPPER_STYLE: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  left: 12,
  right: 124,
  zIndex: 6,
  display: 'flex',
  justifyContent: 'center',
  pointerEvents: 'none',
};

const HUD_CONTAINER_STYLE: React.CSSProperties = {
  maxWidth: '100%',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  padding: '7px 12px',
  borderRadius: 10,
  background: 'rgba(8, 17, 30, 0.9)',
  border: '1px solid rgba(16, 185, 129, 0.6)',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
  backdropFilter: 'blur(8px)',
  color: '#ecfdf5',
  fontSize: 12,
  pointerEvents: 'auto',
};

const HUD_BTN_STYLE: React.CSSProperties = {
  border: '1px solid rgba(148, 179, 219, 0.35)',
  background: 'rgba(30, 41, 59, 0.85)',
  color: '#e2e8f0',
  borderRadius: 6,
  padding: '3px 9px',
  fontSize: 11.5,
  cursor: 'pointer',
  lineHeight: 1.4,
};

const HUD_PRIMARY_BTN_STYLE: React.CSSProperties = {
  ...HUD_BTN_STYLE,
  border: '1px solid rgba(52, 211, 153, 0.8)',
  background: 'linear-gradient(135deg, #059669, #0284c7)',
  color: '#ffffff',
  fontWeight: 600,
};

/** 3D 视口顶部悬浮 CAD 区域框选交互提示与快捷执行条（编辑态且框选激活或已锁定区域时显示）。 */
export function CadRegionSelectionHud({ isRuntimePreview }: CadRegionSelectionHudProps) {
  const selection = useSyncExternalStore(
    subscribeCadRegionSelection,
    getCadRegionSelectionSnapshot,
    getCadRegionSelectionSnapshot,
  );

  if (isRuntimePreview || selection.phase === 'idle') {
    return null;
  }

  const isSelecting = selection.phase === 'selecting' || selection.phase === 'dragging';
  const bounds = selection.regionBounds;

  return (
    <div style={HUD_SAFE_WRAPPER_STYLE}>
      <div
        aria-live="polite"
        data-cad-region-selection-hud={selection.phase}
        onPointerDown={(e) => e.stopPropagation()}
        role="status"
        style={HUD_CONTAINER_STYLE}
      >
        {isSelecting ? (
          <>
            <span style={{ fontWeight: 600, color: '#6ee7b7' }}>
              📐 CAD 区域框选模式
            </span>
            <span style={{ color: '#cbd5e1' }}>
              在图纸「{selection.drawingName ?? 'CAD图纸'}」上按住左键拖拽拉出目标区域（右键旋转 · 中键/Ctrl+左键平移 · 滚轮缩放 · Esc 取消）
            </span>
            {selection.phase === 'dragging' && bounds ? (
              <span
                style={{
                  padding: '1px 7px',
                  borderRadius: 999,
                  background: 'rgba(14, 165, 233, 0.25)',
                  border: '1px solid rgba(56, 189, 248, 0.6)',
                  color: '#e0f2fe',
                  fontWeight: 600,
                }}
              >
                {bounds.widthMeters.toFixed(1)}m × {bounds.depthMeters.toFixed(1)}m
              </span>
            ) : null}
            {selection.notice ? (
              <span style={{ color: '#fde68a', fontSize: 11.5 }}>{selection.notice}</span>
            ) : null}
            <button
              onClick={() => triggerFocusCadDrawingTopView(selection.cadEntityId)}
              style={HUD_BTN_STYLE}
              title="将 3D 视角平滑切至 CAD 图纸正上方俯视，便于精准框选"
              type="button"
            >
              俯视 CAD
            </button>
            <button
              onClick={() => stopCadRegionSelectionMode()}
              style={HUD_BTN_STYLE}
              type="button"
            >
              取消框选
            </button>
          </>
        ) : bounds ? (
          <>
            <span style={{ fontWeight: 600, color: '#6ee7b7' }}>
              ✦ 已框选 CAD 区域（{selection.drawingName ?? bounds.drawingName ?? 'CAD图纸'}）
            </span>
            <code style={{ fontSize: 11.5, color: '#bae6fd' }}>
              {formatCadSelectionRegionText(bounds)}
            </code>
            {selection.notice ? (
              <span style={{ color: '#fde68a', fontSize: 11.5 }}>{selection.notice}</span>
            ) : null}
            <button
              data-cad-hud-place-btn="true"
              disabled={selection.placementBusy}
              onClick={() => requestCadRegionPlacement('hud_button', bounds)}
              style={
                selection.placementBusy
                  ? { ...HUD_PRIMARY_BTN_STYLE, opacity: 0.6, cursor: 'not-allowed' }
                  : HUD_PRIMARY_BTN_STYLE
              }
              title="选择要放入此 CAD 框选区域的模型，并由智能体生成摆放方案"
              type="button"
            >
              {selection.placementBusy ? '智能体生成中…' : '用智能体在此区域摆模型'}
            </button>
            <button
              disabled={selection.placementBusy}
              onClick={() => {
                const liveTarget = resolveTargetCadEntityForSelection(
                  useEditorStore.getState().scene,
                  selection.cadEntityId ?? bounds.cadEntityId,
                );
                const targetId = liveTarget?.cadEntityId ?? selection.cadEntityId ?? bounds.cadEntityId;
                if (!targetId) return;
                startCadRegionSelection({
                  cadEntityId: targetId,
                  drawingName:
                    liveTarget?.drawingName ??
                    selection.drawingName ??
                    bounds.drawingName ??
                    'CAD图纸',
                  groundYMeters: liveTarget?.groundYMeters ?? selection.groundYMeters,
                  autoLaunchPlacementOnComplete: true,
                });
              }}
              style={HUD_BTN_STYLE}
              type="button"
            >
              重新框选
            </button>
            <button
              onClick={() => triggerFocusCadRegionBounds(bounds)}
              style={HUD_BTN_STYLE}
              type="button"
            >
              聚焦选区
            </button>
            <button
              onClick={() => clearCadRegionSelection()}
              style={HUD_BTN_STYLE}
              type="button"
            >
              清除
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
