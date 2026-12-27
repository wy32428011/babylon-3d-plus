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
}

let activeViewportBridge: SceneViewportDiagnosticBridge | null = null;
let activeDialogOpener: ((target: AgentHostDialogTarget) => boolean) | null = null;

/**
 * 由 SceneViewPanel 在视口就绪后注册按需诊断与截图桥，卸载时自动清理。
 * 本文件保持零 @babylonjs/core 依赖，确保首屏与智能体模块完全解耦。
 */
export function registerSceneViewportDiagnosticBridge(
  bridge: SceneViewportDiagnosticBridge | null,
): () => void {
  activeViewportBridge = bridge;
  return () => {
    if (activeViewportBridge === bridge) {
      activeViewportBridge = null;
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
