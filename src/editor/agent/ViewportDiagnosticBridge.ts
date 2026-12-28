import type {
  CadPlacementHighlightRegionPayload,
  CadSelectionRegionBoundsMeters,
} from '../../../electron/shared/editorAgent';
import type { ModelRuntimeTelemetrySnapshot } from './diagnostics/modelOptimizationAdvisor';
import type { SceneRuntimeTelemetrySnapshot } from './diagnostics/sceneOptimizationAdvisor';

export interface ViewportScreenshotCapture {
  dataUrl: string;
  width: number;
  height: number;
  capturedAt: string;
}

export interface ViewportCombinedTelemetry {
  sceneTelemetry: SceneRuntimeTelemetrySnapshot & {
    gpuFrameTimeMs?: number | null;
  };
  modelTelemetry: ModelRuntimeTelemetrySnapshot;
}

export type AgentHostDialogTarget =
  | 'digital-twin-publish'
  | 'deployment-export'
  | 'lighting-manager'
  | 'history-replay';

export interface SceneViewportDiagnosticBridge {
  /** 按需拉取当前 Babylon 视口实时帧率、DrawCall、采样器诊断、逐模型几何/贴图与世界米制包围盒。 */
  collectRuntimeTelemetry: () => ViewportCombinedTelemetry | null;
  /** 按需离屏截取当前 3D 视口画面（自动限幅 <= 1024px WebP/PNG）。 */
  captureViewportScreenshot?: (options?: {
    maxEdgePx?: number;
    quality?: number;
  }) => Promise<ViewportScreenshotCapture | null>;
  /** 一键试播指定自动巡检路线实体。 */
  startPatrolPreview?: (routeEntityId?: string | null) => boolean;
  /** 在 3D 视口内高亮显示指定 CAD 摆放区域与每一处待摆设备 OBB 轮廓，并可选平滑聚焦相机。 */
  highlightCadPlacementRegion?: (
    payload: CadPlacementHighlightRegionPayload,
    options?: { focusCamera?: boolean },
  ) => boolean;
  /** 清除 3D 视口内的 CAD 摆放区域高亮覆盖层。 */
  clearCadPlacementHighlight?: () => void;
  /** 读取当前正处于高亮状态的区域/设备组 highlightKey。 */
  getActiveCadPlacementHighlightKey?: () => string | null;
  /** 将 3D 相机平滑切至俯视视角并聚焦目标 CAD 图纸，方便精确拉框选择。 */
  focusCadDrawingTopView?: (cadEntityId?: string | null) => boolean;
  /** 将 3D 相机平滑聚焦至当前已框选的 CAD 矩形区域。 */
  focusCadRegionBounds?: (bounds: CadSelectionRegionBoundsMeters) => boolean;
}

let activeViewportBridge: SceneViewportDiagnosticBridge | null = null;
let activeDialogOpener: ((target: AgentHostDialogTarget) => boolean) | null = null;
let activeCadHighlightKeySnapshot: string | null = null;
const cadHighlightListeners = new Set<(activeKey: string | null) => void>();

function emitCadHighlightChange(nextKey: string | null): void {
  activeCadHighlightKeySnapshot = nextKey;
  for (const fn of cadHighlightListeners) {
    try {
      fn(nextKey);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

export function subscribeCadPlacementHighlightChange(
  listener: (activeKey: string | null) => void,
): () => void {
  cadHighlightListeners.add(listener);
  return () => {
    cadHighlightListeners.delete(listener);
  };
}

export function getActiveCadPlacementHighlightKeySnapshot(): string | null {
  return activeViewportBridge?.getActiveCadPlacementHighlightKey?.() ?? activeCadHighlightKeySnapshot;
}

export function triggerCadPlacementRegionHighlight(
  payload: CadPlacementHighlightRegionPayload,
  options?: { focusCamera?: boolean; toggleIfSame?: boolean },
): boolean {
  const currentKey = getActiveCadPlacementHighlightKeySnapshot();
  if (options?.toggleIfSame && currentKey === payload.highlightKey) {
    clearActiveCadPlacementRegionHighlight();
    return false;
  }
  const ok = Boolean(activeViewportBridge?.highlightCadPlacementRegion?.(payload, options));
  emitCadHighlightChange(ok ? payload.highlightKey : null);
  return ok;
}

export function clearActiveCadPlacementRegionHighlight(): void {
  activeViewportBridge?.clearCadPlacementHighlight?.();
  emitCadHighlightChange(null);
}

export function triggerFocusCadDrawingTopView(cadEntityId?: string | null): boolean {
  return Boolean(activeViewportBridge?.focusCadDrawingTopView?.(cadEntityId));
}

export function triggerFocusCadRegionBounds(bounds: CadSelectionRegionBoundsMeters): boolean {
  return Boolean(activeViewportBridge?.focusCadRegionBounds?.(bounds));
}

/**
 * 由 SceneViewPanel 在视口就绪后注册按需诊断与截图桥，卸载时自动清理。
 * 本文件保持零 @babylonjs/core 依赖，确保首屏与智能体模块完全解耦。
 */
export function registerSceneViewportDiagnosticBridge(
  bridge: SceneViewportDiagnosticBridge | null,
): () => void {
  activeViewportBridge = bridge;
  if (!bridge) {
    emitCadHighlightChange(null);
  }
  return () => {
    if (activeViewportBridge === bridge) {
      activeViewportBridge = null;
      emitCadHighlightChange(null);
    }
  };
}

export function getSceneViewportDiagnosticBridge(): SceneViewportDiagnosticBridge | null {
  return activeViewportBridge;
}

/** 由 EditorLayout 注册顶层业务弹窗呼出器（供发布守门员卡片一键打开数字孪生发布/导出向导）。 */
export function registerAgentHostDialogOpener(
  opener: ((target: AgentHostDialogTarget) => boolean) | null,
): () => void {
  activeDialogOpener = opener;
  return () => {
    if (activeDialogOpener === opener) {
      activeDialogOpener = null;
    }
  };
}

export function openAgentHostDialog(target: AgentHostDialogTarget): boolean {
  if (!activeDialogOpener) return false;
  return activeDialogOpener(target);
}
