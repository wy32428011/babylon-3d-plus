import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { hasEditorAgentFeature } from '../../../../electron/shared/editorAgent';
import { useEditorStore } from '../../store/editorStore';
import { IconAgentSpark } from '../../ui/PrismIcons';
import {
  clearActiveCadReferenceSceneProfile,
  getCadReferenceSceneSnapshot,
  loadAndActivateCadReferenceScene,
  subscribeCadReferenceSceneState,
} from '../cadReferenceSceneState';
import {
  clearCadRegionSelection,
  formatCadSelectionRegionText,
  getCadRegionSelectionSnapshot,
  requestCadRegionPlacement,
  resolveTargetCadEntityForSelection,
  startCadRegionSelection,
  stopCadRegionSelectionMode,
  subscribeCadRegionSelection,
} from '../cadRegionSelectionState';
import { useAgentLicenseLiteStore } from '../store/agentLicenseLiteStore';
import {
  AGENT_DOCKED_DEFAULT_WIDTH,
  AGENT_DRAWER_DEFAULT_WIDTH,
  AGENT_PANEL_MIN_HEIGHT,
  AGENT_PANEL_MIN_WIDTH,
  clampFloatingWindowRect,
  clampSidePanelWidth,
  computeFloatingResizeRect,
  useEditorAgentStore,
  type AgentDisplayMode,
  type AgentFloatingRect,
  type AgentResizeDirection,
} from '../store/editorAgentStore';
import { subscribeParametricWorkbenchSession } from '../workbenchSessionBridge';
import {
  triggerFocusCadDrawingTopView,
  triggerFocusCadRegionBounds,
} from '../ViewportDiagnosticBridge';
import {
  buildEditorSceneContextSummary,
  formatAgentRemainingDays,
  getQuickCopilotActionRequiredFeatures,
  hasQuickCopilotActionFeatures,
  QUICK_COPILOT_ACTIONS,
  type QuickCopilotActionMeta,
} from './agentUiUtils';
import { EditorAgentCardRenderer } from './cards/EditorAgentCards';
import styles from './EditorAgentUi.module.css';
import { MarkdownBlocks } from './MarkdownBlocks';

const DISPLAY_MODE_OPTIONS: ReadonlyArray<{
  mode: AgentDisplayMode;
  shortLabel: string;
  title: string;
}> = [
  { mode: 'drawer', shortLabel: '抽屉', title: '右侧浮层抽屉模式（可拖拉左边缘调宽）' },
  { mode: 'docked', shortLabel: '停靠', title: '嵌入工作区右侧并排显示（可拖拉左边缘调宽，零遮挡视口）' },
  { mode: 'floating', shortLabel: '悬浮', title: '独立自由悬浮窗（可拖动标题栏，四边四角自由拖拉缩放）' },
];

const FLOATING_RESIZE_HANDLES: ReadonlyArray<{
  dir: AgentResizeDirection;
  className: string;
  label: string;
}> = [
  { dir: 'n', className: 'resizeHandleN', label: '向上或向下拖动调整窗口高度' },
  { dir: 's', className: 'resizeHandleS', label: '向上或向下拖动调整窗口高度' },
  { dir: 'w', className: 'resizeHandleW', label: '向左或向右拖动调整窗口宽度' },
  { dir: 'e', className: 'resizeHandleE', label: '向左或向右拖动调整窗口宽度' },
  { dir: 'nw', className: 'resizeHandleNW', label: '拖动左上角同时调整窗口宽度和高度' },
  { dir: 'ne', className: 'resizeHandleNE', label: '拖动右上角同时调整窗口宽度和高度' },
  { dir: 'sw', className: 'resizeHandleSW', label: '拖动左下角同时调整窗口宽度和高度' },
  { dir: 'se', className: 'resizeHandleSE', label: '拖动右下角同时调整窗口宽度和高度' },
];

/**
 * 数字孪生 3D 编辑器智能体统一对话与副驾驶面板（V2 全功能增强）：
 * - 支持抽屉 (drawer) / 停靠 (docked) / 自由悬浮窗 (floating) 三种模式无缝切换；
 * - 内置 10 大数字孪生全链路确定性工作流、思维链折叠展示、知识库引用溯源及 3D 视口截图多模态对话；
 * - 原生 DOM 键盘事件隔离，杜绝输入框按键穿透触发底层 3D 场景删除、移动或撤销。
 */
export interface EditorAgentDrawerProps {
  /** 当前是否成功挂载在宿主右侧停靠槽位 (#editor-agent-dock-slot) 中；若宿主无停靠槽位则自动回退为右侧固定浮层抽屉。 */
  dockedInPortal?: boolean;
}

export function EditorAgentDrawer({ dockedInPortal = false }: EditorAgentDrawerProps = {}) {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const setDrawerOpen = useAgentLicenseLiteStore((s) => s.setDrawerOpen);
  const setLicenseDialogOpen = useAgentLicenseLiteStore((s) => s.setLicenseDialogOpen);

  const displayMode = useEditorAgentStore((s) => s.displayMode);
  const setDisplayMode = useEditorAgentStore((s) => s.setDisplayMode);
  const drawerWidth = useEditorAgentStore((s) => s.drawerWidth);
  const setDrawerWidth = useEditorAgentStore((s) => s.setDrawerWidth);
  const dockedWidth = useEditorAgentStore((s) => s.dockedWidth);
  const setDockedWidth = useEditorAgentStore((s) => s.setDockedWidth);
  const floatingPos = useEditorAgentStore((s) => s.floatingPos);
  const setFloatingPos = useEditorAgentStore((s) => s.setFloatingPos);
  const floatingSize = useEditorAgentStore((s) => s.floatingSize);
  const setFloatingRect = useEditorAgentStore((s) => s.setFloatingRect);
  const panelMaximized = useEditorAgentStore((s) => s.panelMaximized);
  const setPanelMaximized = useEditorAgentStore((s) => s.setPanelMaximized);
  const resetPanelSize = useEditorAgentStore((s) => s.resetPanelSize);
  const sessions = useEditorAgentStore((s) => s.sessions);
  const activeSessionId = useEditorAgentStore((s) => s.activeSessionId);
  const messages = useEditorAgentStore((s) => s.messages);
  const sessionListOpen = useEditorAgentStore((s) => s.sessionListOpen);
  const setSessionListOpen = useEditorAgentStore((s) => s.setSessionListOpen);
  const composerDraft = useEditorAgentStore((s) => s.composerDraft);
  const setComposerDraft = useEditorAgentStore((s) => s.setComposerDraft);
  const attachViewportScreenshot = useEditorAgentStore((s) => s.attachViewportScreenshot);
  const setAttachViewportScreenshot = useEditorAgentStore((s) => s.setAttachViewportScreenshot);
  const streaming = useEditorAgentStore((s) => s.streaming);
  const runningStageLabel = useEditorAgentStore((s) => s.runningStageLabel);
  const lastError = useEditorAgentStore((s) => s.lastError);
  const clearError = useEditorAgentStore((s) => s.clearError);
  const modelConfig = useEditorAgentStore((s) => s.modelConfig);
  const setModelConfigDialogOpen = useEditorAgentStore((s) => s.setModelConfigDialogOpen);
  const setKnowledgeDialogOpen = useEditorAgentStore((s) => s.setKnowledgeDialogOpen);
  const clearUnread = useEditorAgentStore((s) => s.clearUnread);
  const selectSession = useEditorAgentStore((s) => s.selectSession);
  const createNewSession = useEditorAgentStore((s) => s.createNewSession);
  const deleteSession = useEditorAgentStore((s) => s.deleteSession);
  const sendPrompt = useEditorAgentStore((s) => s.sendPrompt);
  const runQuickWorkflow = useEditorAgentStore((s) => s.runQuickWorkflow);
  const cancelActiveStream = useEditorAgentStore((s) => s.cancelActiveStream);

  const scene = useEditorStore((s) => s.scene);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const runtimeMode = useEditorStore((s) => s.runtimeMode);
  const hierarchySelectionIds = useEditorStore((s) => s.hierarchySelectionIds);
  const cadRegionSelection = useSyncExternalStore(
    subscribeCadRegionSelection,
    getCadRegionSelectionSnapshot,
    getCadRegionSelectionSnapshot,
  );
  const cadReferenceSceneState = useSyncExternalStore(
    subscribeCadReferenceSceneState,
    getCadReferenceSceneSnapshot,
    getCadReferenceSceneSnapshot,
  );
  const [wbTick, setWbTick] = useState(0);
  useEffect(() => subscribeParametricWorkbenchSession(() => setWbTick((v) => v + 1)), []);

  const effectiveDisplayMode: AgentDisplayMode =
    displayMode === 'docked' && !dockedInPortal ? 'drawer' : displayMode;

  const sceneContext = useMemo(
    () => {
      void wbTick;
      void cadRegionSelection.phase;
      void cadRegionSelection.regionBounds;
      void cadReferenceSceneState.summary;
      return buildEditorSceneContextSummary(scene, hierarchySelectionIds, {
        sceneSessionId,
        runtimeMode,
      });
    },
    [
      cadReferenceSceneState.summary,
      cadRegionSelection.phase,
      cadRegionSelection.regionBounds,
      hierarchySelectionIds,
      runtimeMode,
      scene,
      sceneSessionId,
      wbTick,
    ],
  );

  const [showAllWorkflows, setShowAllWorkflows] = useState(true);
  const [showCadQuickOptions, setShowCadQuickOptions] = useState(false);
  const [cadRegionNotice, setCadRegionNotice] = useState<string | null>(null);
  const [cadWallHeight, setCadWallHeight] = useState(6);
  const [cadWallThickness, setCadWallThickness] = useState(0.24);
  const [cadGenerateFloor, setCadGenerateFloor] = useState(true);
  const refSceneFileInputRef = useRef<HTMLInputElement>(null);

  const handlePickReferenceSceneFile = useCallback(async () => {
    setCadRegionNotice(null);
    const agentApi =
      typeof window !== 'undefined' ? window.editorApi?.editorAgent : undefined;
    if (agentApi?.pickReferenceSceneFile) {
      try {
        const res = await agentApi.pickReferenceSceneFile();
        if (res.canceled) return;
        if (!res.content || res.errorMessage) {
          setCadRegionNotice(res.errorMessage ?? '读取参考样板场景失败。');
          return;
        }
        const learned = loadAndActivateCadReferenceScene(res.content, {
          sourceLabel: res.fileName ?? '参考样板场景',
        });
        setCadRegionNotice(
          `已关联参考样板「${learned.sceneName}」（${learned.modelTemplates.length} 类模型，主标高 Y=${learned.dominantGroundYMeters.toFixed(3)}m）。`,
        );
      } catch (error) {
        setCadRegionNotice(
          error instanceof Error ? error.message : '加载参考样板场景失败。',
        );
      }
      return;
    }
    refSceneFileInputRef.current?.click();
  }, []);

  const handleUseCurrentSceneAsReference = useCallback(() => {
    try {
      const learned = loadAndActivateCadReferenceScene(scene, {
        sourceLabel: `当前场景：${scene.name || '未命名场景'}`,
      });
      setCadRegionNotice(
        `已将当前场景「${learned.sceneName}」设为参考样板（${learned.modelTemplates.length} 类模型，主标高 Y=${learned.dominantGroundYMeters.toFixed(3)}m）。`,
      );
    } catch (error) {
      setCadRegionNotice(error instanceof Error ? error.message : '设置参考样板失败。');
    }
  }, [scene]);

  const rootRef = useRef<HTMLElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const resizeFrameRef = useRef<number | null>(null);
  const [activeResizeKey, setActiveResizeKey] = useState<string | null>(null);
  const [liveA11yAnnouncement, setLiveA11yAnnouncement] = useState('');
  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight || 900 : 900,
  }));

  const dragWindowRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    width: number;
    height: number;
  } | null>(null);

  const sideResizeRef = useRef<{
    pointerId: number;
    mode: 'drawer' | 'docked';
    startClientX: number;
    startWidth: number;
  } | null>(null);

  const floatingResizeRef = useRef<{
    pointerId: number;
    direction: AgentResizeDirection;
    startClientX: number;
    startClientY: number;
    startRect: AgentFloatingRect;
  } | null>(null);

  const scheduleCanvasResizeNotify = useCallback(() => {
    if (typeof window === 'undefined' || resizeFrameRef.current !== null) return;
    resizeFrameRef.current = window.requestAnimationFrame(() => {
      resizeFrameRef.current = null;
      window.dispatchEvent(new Event('resize'));
    });
  }, []);

  useEffect(
    () => () => {
      if (typeof window !== 'undefined' && resizeFrameRef.current !== null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onWindowResize = () => {
      const vw = window.innerWidth || 1440;
      const vh = window.innerHeight || 900;
      setViewportSize({ width: vw, height: vh });
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, []);

  useEffect(() => {
    clearUnread();
  }, [clearUnread, messages.length]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streaming]);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return undefined;
    const stopToEditor = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setDrawerOpen(false);
        return;
      }
      event.stopPropagation();
    };
    node.addEventListener('keydown', stopToEditor);
    node.addEventListener('keyup', stopToEditor);
    return () => {
      node.removeEventListener('keydown', stopToEditor);
      node.removeEventListener('keyup', stopToEditor);
    };
  }, [setDrawerOpen]);

  const resolvedDrawerWidth = useMemo(() => {
    const target = panelMaximized
      ? Math.max(920, Math.floor(viewportSize.width * 0.76))
      : drawerWidth;
    return clampSidePanelWidth(target, 'drawer', viewportSize.width);
  }, [drawerWidth, panelMaximized, viewportSize.width]);

  const resolvedDockedWidth = useMemo(() => {
    const target = panelMaximized
      ? Math.max(820, Math.floor(viewportSize.width * 0.56))
      : dockedWidth;
    return clampSidePanelWidth(target, 'docked', viewportSize.width);
  }, [dockedWidth, panelMaximized, viewportSize.width]);

  const resolvedFloatingRect = useMemo<AgentFloatingRect>(() => {
    if (panelMaximized) {
      return clampFloatingWindowRect(
        {
          x: Math.round(viewportSize.width * 0.06),
          y: 54,
          width: Math.round(viewportSize.width * 0.88),
          height: Math.round(viewportSize.height - 68),
        },
        viewportSize.width,
        viewportSize.height,
      );
    }
    return clampFloatingWindowRect(
      {
        x: floatingPos.x,
        y: floatingPos.y,
        width: floatingSize.width,
        height: floatingSize.height,
      },
      viewportSize.width,
      viewportSize.height,
    );
  }, [
    floatingPos.x,
    floatingPos.y,
    floatingSize.height,
    floatingSize.width,
    panelMaximized,
    viewportSize.height,
    viewportSize.width,
  ]);

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (effectiveDisplayMode !== 'floating' || event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button, input, select, textarea, a')) return;
      if (panelMaximized) {
        setPanelMaximized(false);
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      dragWindowRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: resolvedFloatingRect.x,
        startY: resolvedFloatingRect.y,
        width: resolvedFloatingRect.width,
        height: resolvedFloatingRect.height,
      };
    },
    [effectiveDisplayMode, panelMaximized, resolvedFloatingRect, setPanelMaximized],
  );

  const handleHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragWindowRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const clamped = clampFloatingWindowRect(
        {
          x: drag.startX + event.clientX - drag.startClientX,
          y: drag.startY + event.clientY - drag.startClientY,
          width: drag.width,
          height: drag.height,
        },
        window.innerWidth || 1440,
        window.innerHeight || 900,
      );
      setFloatingPos({ x: clamped.x, y: clamped.y });
    },
    [setFloatingPos],
  );

  const handleHeaderPointerUp = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragWindowRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragWindowRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const handleSideResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (effectiveDisplayMode === 'floating' || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const mode = effectiveDisplayMode === 'docked' ? 'docked' : 'drawer';
      const currentW = mode === 'docked' ? resolvedDockedWidth : resolvedDrawerWidth;
      event.currentTarget.setPointerCapture(event.pointerId);
      sideResizeRef.current = {
        pointerId: event.pointerId,
        mode,
        startClientX: event.clientX,
        startWidth: currentW,
      };
      setActiveResizeKey('side-left');
    },
    [effectiveDisplayMode, resolvedDockedWidth, resolvedDrawerWidth],
  );

  const handleSideResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = sideResizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      const deltaLeft = state.startClientX - event.clientX;
      const nextWidth = state.startWidth + deltaLeft;
      if (state.mode === 'docked') {
        setDockedWidth(nextWidth);
        scheduleCanvasResizeNotify();
      } else {
        setDrawerWidth(nextWidth);
      }
    },
    [scheduleCanvasResizeNotify, setDockedWidth, setDrawerWidth],
  );

  const handleSideResizeEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = sideResizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      const wasDocked = state.mode === 'docked';
      sideResizeRef.current = null;
      setActiveResizeKey(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (wasDocked) {
        scheduleCanvasResizeNotify();
      }
      setLiveA11yAnnouncement('智能体面板宽度已调整');
    },
    [scheduleCanvasResizeNotify],
  );

  const handleSideResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (effectiveDisplayMode === 'floating') return;
      const step = event.shiftKey ? 64 : 24;
      const isDocked = effectiveDisplayMode === 'docked';
      const currentW = isDocked ? resolvedDockedWidth : resolvedDrawerWidth;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (isDocked) {
          setDockedWidth(currentW + step);
          scheduleCanvasResizeNotify();
        } else {
          setDrawerWidth(currentW + step);
        }
        setLiveA11yAnnouncement('智能体面板已加宽');
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (isDocked) {
          setDockedWidth(currentW - step);
          scheduleCanvasResizeNotify();
        } else {
          setDrawerWidth(currentW - step);
        }
        setLiveA11yAnnouncement('智能体面板已收窄');
      } else if (event.key === 'Home') {
        event.preventDefault();
        if (isDocked) {
          setDockedWidth(AGENT_DOCKED_DEFAULT_WIDTH);
          scheduleCanvasResizeNotify();
        } else {
          setDrawerWidth(AGENT_DRAWER_DEFAULT_WIDTH);
        }
        setLiveA11yAnnouncement('智能体面板已恢复默认宽度');
      }
    },
    [
      effectiveDisplayMode,
      resolvedDockedWidth,
      resolvedDrawerWidth,
      scheduleCanvasResizeNotify,
      setDockedWidth,
      setDrawerWidth,
    ],
  );

  const handleFloatingResizePointerDown = useCallback(
    (direction: AgentResizeDirection, event: ReactPointerEvent<HTMLDivElement>) => {
      if (effectiveDisplayMode !== 'floating' || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      floatingResizeRef.current = {
        pointerId: event.pointerId,
        direction,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startRect: { ...resolvedFloatingRect },
      };
      setActiveResizeKey(`float-${direction}`);
    },
    [effectiveDisplayMode, resolvedFloatingRect],
  );

  const handleFloatingResizePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = floatingResizeRef.current;
      if (!state || state.pointerId !== event.pointerId) return;
      const nextRect = computeFloatingResizeRect(
        state.startRect,
        state.direction,
        event.clientX - state.startClientX,
        event.clientY - state.startClientY,
        window.innerWidth || 1440,
        window.innerHeight || 900,
      );
      setFloatingRect(nextRect);
    },
    [setFloatingRect],
  );

  const handleFloatingResizeEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const state = floatingResizeRef.current;
    if (!state || state.pointerId !== event.pointerId) return;
    floatingResizeRef.current = null;
    setActiveResizeKey(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setLiveA11yAnnouncement('智能体悬浮窗口尺寸已调整');
  }, []);

  const handleStartCadRegionSelect = useCallback(
    (autoLaunchPlacementOnComplete: boolean) => {
      if (!hasEditorAgentFeature(licenseStatus, 'agent.cad.build')) {
        setLicenseDialogOpen(true);
        return;
      }
      if (runtimeMode !== 'edit') {
        setCadRegionNotice('请先退出运行预览回到编辑模式，再在 CAD 图纸上框选区域。');
        return;
      }
      if (
        cadRegionSelection.phase === 'selecting' ||
        cadRegionSelection.phase === 'dragging'
      ) {
        stopCadRegionSelectionMode();
        setCadRegionNotice(null);
        return;
      }
      const target = resolveTargetCadEntityForSelection(scene);
      if (!target) {
        setCadRegionNotice('当前场景尚未导入 CAD/DXF 参考图，请先从工具栏导入 CAD 图纸。');
        return;
      }
      setCadRegionNotice(null);
      if (panelMaximized) {
        setPanelMaximized(false);
      }
      startCadRegionSelection({
        cadEntityId: target.cadEntityId,
        drawingName: target.drawingName,
        groundYMeters: target.groundYMeters,
        autoLaunchPlacementOnComplete,
      });
    },
    [
      cadRegionSelection.phase,
      licenseStatus,
      panelMaximized,
      runtimeMode,
      scene,
      setLicenseDialogOpen,
      setPanelMaximized,
    ],
  );

  const handleTriggerQuickAction = useCallback(
    (action: QuickCopilotActionMeta) => {
      if (!hasQuickCopilotActionFeatures(licenseStatus, action)) {
        setLicenseDialogOpen(true);
        return;
      }
      const { workflowId, prompt } = action;
      const params: Record<string, unknown> = {};
      if (workflowId === 'cad_env_build') {
        params.wallHeightMeters = cadWallHeight;
        params.wallThicknessMeters = cadWallThickness;
        params.generateFloor = cadGenerateFloor;
      } else if (
        workflowId === 'cad_equipment_place' &&
        cadRegionSelection.phase === 'selected' &&
        cadRegionSelection.regionBounds
      ) {
        // 已有 CAD 框选区域时，统一先询问用户选择要放入该区域的模型，避免绕过选模直接自动摆放
        requestCadRegionPlacement('drawer_button', cadRegionSelection.regionBounds);
        return;
      } else if (workflowId === 'model_optimize') {
        params.scope = (sceneContext.selectedEntityIds?.length ?? 0) > 0 ? 'selected' : 'scene';
        params.selectedEntityIds = sceneContext.selectedEntityIds ?? [];
      } else if (workflowId === 'parametric_adjust') {
        params.selectedEntityIds = sceneContext.selectedEntityIds ?? [];
      } else if (workflowId === 'smart_layout_array') {
        params.operationMode =
          (sceneContext.selectedEntityIds?.length ?? 0) > 0 ? 'grid_array' : 'orthogonal_align';
      }
      void runQuickWorkflow(workflowId, prompt, params, sceneContext);
    },
    [
      cadGenerateFloor,
      cadRegionSelection.phase,
      cadRegionSelection.regionBounds,
      cadWallHeight,
      cadWallThickness,
      licenseStatus,
      runQuickWorkflow,
      sceneContext,
      setLicenseDialogOpen,
    ],
  );

  const handleSend = useCallback(() => {
    if (!composerDraft.trim() || streaming) return;
    if (!hasEditorAgentFeature(licenseStatus, 'agent.chat')) {
      setLicenseDialogOpen(true);
      return;
    }
    void sendPrompt(composerDraft, sceneContext);
  }, [composerDraft, licenseStatus, sceneContext, sendPrompt, setLicenseDialogOpen, streaming]);

  const handleComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  const shellClass = [
    styles.panelShell,
    effectiveDisplayMode === 'docked'
      ? styles.modeDocked
      : effectiveDisplayMode === 'floating'
        ? styles.modeFloating
        : styles.modeDrawer,
    activeResizeKey ? styles.panelResizing : '',
  ]
    .filter(Boolean)
    .join(' ');

  const panelInlineStyle = useMemo(() => {
    if (effectiveDisplayMode === 'floating') {
      return {
        left: resolvedFloatingRect.x,
        top: resolvedFloatingRect.y,
        width: resolvedFloatingRect.width,
        height: resolvedFloatingRect.height,
      };
    }
    if (effectiveDisplayMode === 'docked') {
      return {
        width: resolvedDockedWidth,
      };
    }
    return {
      width: resolvedDrawerWidth,
    };
  }, [
    effectiveDisplayMode,
    resolvedDockedWidth,
    resolvedDrawerWidth,
    resolvedFloatingRect,
  ]);

  const isExternalLlmActive = Boolean(modelConfig?.enabled && modelConfig.baseUrl && modelConfig.modelName);
  const isExpiringSoon =
    licenseStatus?.status === 'EXPIRING_SOON' || Boolean(licenseStatus?.expiringSoon);
  const knowledgeUnlocked = hasEditorAgentFeature(licenseStatus, 'agent.knowledge');
  const visionUnlocked = hasEditorAgentFeature(licenseStatus, 'agent.vision');
  const cadBuildUnlocked = hasEditorAgentFeature(licenseStatus, 'agent.cad.build');
  const isSelectingCadRegion =
    cadRegionSelection.phase === 'selecting' || cadRegionSelection.phase === 'dragging';
  const hasLockedCadRegion =
    cadRegionSelection.phase === 'selected' && Boolean(cadRegionSelection.regionBounds);
  const visibleWorkflows = showAllWorkflows
    ? QUICK_COPILOT_ACTIONS
    : QUICK_COPILOT_ACTIONS.filter((a) => a.primary);

  return (
    <aside
      ref={rootRef}
      aria-label="数字孪生 3D 编辑器智能体助手"
      className={shellClass}
      data-agent-display-mode={effectiveDisplayMode}
      data-agent-panel-maximized={panelMaximized ? 'true' : 'false'}
      data-editor-agent-panel="true"
      style={panelInlineStyle}
    >
      <div className={styles.srOnlyLive} aria-live="polite">
        {liveA11yAnnouncement}
      </div>

      {effectiveDisplayMode !== 'floating' ? (
        <div
          aria-label="拖动或按左右方向键调整智能体窗口宽度，双击恢复默认宽度"
          aria-orientation="vertical"
          aria-valuemin={AGENT_PANEL_MIN_WIDTH}
          aria-valuenow={
            effectiveDisplayMode === 'docked' ? resolvedDockedWidth : resolvedDrawerWidth
          }
          className={
            activeResizeKey === 'side-left'
              ? `${styles.sideResizeHandle} ${styles.resizeHandleActive}`
              : styles.sideResizeHandle
          }
          data-agent-resize-handle="side-left"
          onDoubleClick={() => resetPanelSize()}
          onKeyDown={handleSideResizeKeyDown}
          onLostPointerCapture={handleSideResizeEnd}
          onPointerCancel={handleSideResizeEnd}
          onPointerDown={handleSideResizePointerDown}
          onPointerMove={handleSideResizePointerMove}
          onPointerUp={handleSideResizeEnd}
          role="separator"
          tabIndex={0}
          title="左右拖动调整面板宽度（双击恢复默认宽度）"
        >
          <span className={styles.sideResizeGrip} aria-hidden="true" />
        </div>
      ) : (
        FLOATING_RESIZE_HANDLES.map((h) => {
          const handleCls = styles[h.className] ?? '';
          const activeCls =
            activeResizeKey === `float-${h.dir}` ? styles.resizeHandleActive : '';
          return (
            <div
              key={h.dir}
              aria-label={h.label}
              className={`${styles.floatingResizeHandle} ${handleCls} ${activeCls}`.trim()}
              data-agent-resize-handle={`floating-${h.dir}`}
              onDoubleClick={() => resetPanelSize()}
              onLostPointerCapture={handleFloatingResizeEnd}
              onPointerCancel={handleFloatingResizeEnd}
              onPointerDown={(e) => handleFloatingResizePointerDown(h.dir, e)}
              onPointerMove={handleFloatingResizePointerMove}
              onPointerUp={handleFloatingResizeEnd}
              title={`${h.label}（双击恢复默认大小）`}
            >
              {h.dir === 'se' ? (
                <span className={styles.cornerResizeGrip} aria-hidden="true" />
              ) : null}
            </div>
          );
        })
      )}

      <header
        className={
          effectiveDisplayMode === 'floating'
            ? `${styles.header} ${styles.headerDraggable}`
            : styles.header
        }
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('button, input, select, textarea, a')) {
            return;
          }
          setPanelMaximized(!panelMaximized);
        }}
        onLostPointerCapture={handleHeaderPointerUp}
        onPointerCancel={handleHeaderPointerUp}
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerUp}
      >
        <div className={styles.headerBrand}>
          <IconAgentSpark active warning={isExpiringSoon} />
          <div className={styles.headerTitleWrap}>
            <span className={styles.headerTitle}>星枢 AI 智能体副驾驶</span>
            <span className={styles.headerSub}>
              <span
                className={
                  isExternalLlmActive
                    ? styles.statusDot
                    : `${styles.statusDot} ${styles.statusDotLocal}`
                }
              />
              <span>
                {isExternalLlmActive
                  ? `${modelConfig?.modelName}`
                  : '本地确定性副驾驶就绪'}
              </span>
            </span>
          </div>
        </div>

        <div className={styles.headerTools}>
          <button
            className={sessionListOpen ? `${styles.iconBtn} ${styles.iconBtnActive}` : styles.iconBtn}
            onClick={() => setSessionListOpen(!sessionListOpen)}
            title="历史对话列表"
            type="button"
          >
            会话 ({sessions.length})
          </button>
          <button
            className={styles.iconBtn}
            disabled={streaming}
            onClick={() => void createNewSession()}
            title="新建智能体会话"
            type="button"
          >
            + 新建
          </button>
          <button
            className={styles.iconBtn}
            onClick={() => {
              if (!knowledgeUnlocked) {
                setLicenseDialogOpen(true);
                return;
              }
              setKnowledgeDialogOpen(true);
            }}
            title={
              knowledgeUnlocked
                ? '管理内置规范与企业私有设备编码台账知识库'
                : '需开通 agent.knowledge 功能包'
            }
            type="button"
          >
            知识库
          </button>
          <button
            className={styles.iconBtn}
            onClick={() => setModelConfigDialogOpen(true)}
            title="配置 OpenAI 兼容内网/公网主备大模型与多模态网关"
            type="button"
          >
            模型
          </button>
          {DISPLAY_MODE_OPTIONS.map((opt) => (
            <button
              key={opt.mode}
              className={
                displayMode === opt.mode
                  ? `${styles.iconBtn} ${styles.iconBtnActive}`
                  : styles.iconBtn
              }
              onClick={() => setDisplayMode(opt.mode)}
              title={opt.title}
              type="button"
            >
              {opt.shortLabel}
            </button>
          ))}
          <button
            aria-label={panelMaximized ? '还原智能体窗口大小' : '宽屏展开智能体窗口'}
            className={panelMaximized ? `${styles.iconBtn} ${styles.iconBtnActive}` : styles.iconBtn}
            onClick={() => setPanelMaximized(!panelMaximized)}
            title={
              panelMaximized
                ? '还原自定义尺寸（也可拖拉边缘自由调节，双击边缘恢复默认）'
                : `宽屏展开以查看完整方案与长表格（最小 ${AGENT_PANEL_MIN_WIDTH}×${AGENT_PANEL_MIN_HEIGHT}，支持自由拖拉边缘）`
            }
            type="button"
          >
            {panelMaximized ? '还原' : '宽屏'}
          </button>
          <button
            aria-label="收起智能体面板"
            className={styles.iconBtn}
            onClick={() => setDrawerOpen(false)}
            title="收起面板 (Esc / Ctrl+Shift+A)"
            type="button"
          >
            ×
          </button>
        </div>
      </header>

      {isExpiringSoon && licenseStatus ? (
        <div className={styles.expiryStrip}>
          <span>
            智能体授权即将到期（
            {formatAgentRemainingDays(licenseStatus.remainingDays, licenseStatus.status)}）
          </span>
          <button
            className={styles.iconBtn}
            onClick={() => setLicenseDialogOpen(true)}
            type="button"
          >
            续期管理
          </button>
        </div>
      ) : null}

      {sessionListOpen ? (
        <section className={styles.sessionDrawer} aria-label="历史会话列表">
          {sessions.length === 0 ? (
            <span style={{ fontSize: 11.5, color: '#94a3b8' }}>暂无历史会话记录</span>
          ) : (
            sessions.map((item) => (
              <div
                key={item.sessionId}
                className={
                  item.sessionId === activeSessionId
                    ? `${styles.sessionItem} ${styles.sessionItemActive}`
                    : styles.sessionItem
                }
                onClick={() => void selectSession(item.sessionId)}
              >
                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                  <strong
                    style={{
                      fontSize: 12,
                      color: '#e2e8f0',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.title}
                  </strong>
                  <span style={{ fontSize: 10.5, color: '#64748b' }}>
                    {item.messageCount} 条消息
                  </span>
                </div>
                <button
                  className={styles.iconBtn}
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteSession(item.sessionId);
                  }}
                  title="删除会话"
                  type="button"
                >
                  删除
                </button>
              </div>
            ))
          )}
        </section>
      ) : null}

      <section className={styles.copilotBar} aria-label="数字孪生全链路副驾驶快捷工作流">
        <div className={styles.copilotBarHeader}>
          <span>
            {sceneContext.activeParametricWorkbench
              ? '参数化工作台与数字孪生工作流（支持 Ctrl+Z 撤销）'
              : '数字孪生全链路工作流（L1 预览 → L2 确认 → Ctrl+Z 撤销）'}
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={
                isSelectingCadRegion || hasLockedCadRegion
                  ? `${styles.iconBtn} ${styles.iconBtnActive}`
                  : styles.iconBtn
              }
              data-cad-region-select-btn="true"
              disabled={streaming}
              onClick={() => handleStartCadRegionSelect(true)}
              title={
                cadBuildUnlocked
                  ? '在 3D 视口导入的 CAD 图纸上直接按住左键框选目标区域，松手后将询问您选择要放入场景的模型'
                  : '需开通 agent.cad.build 功能包'
              }
              type="button"
            >
              {isSelectingCadRegion
                ? '取消框选'
                : hasLockedCadRegion
                  ? '📐 重框CAD区域'
                  : '📐 框选CAD区域摆模型'}
            </button>
            <button
              className={styles.iconBtn}
              onClick={() => setShowCadQuickOptions((v) => !v)}
              type="button"
            >
              {showCadQuickOptions ? '收起CAD' : 'CAD参数'}
            </button>
            <button
              className={styles.iconBtn}
              onClick={() => setShowAllWorkflows((v) => !v)}
              type="button"
            >
              {showAllWorkflows ? '仅显示常用' : `全部 (${QUICK_COPILOT_ACTIONS.length})`}
            </button>
          </div>
        </div>

        {showCadQuickOptions ? (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr auto',
              gap: 6,
              alignItems: 'center',
              padding: '6px 8px',
              borderRadius: 6,
              background: 'rgb(11 17 28 / 78%)',
              border: '1px solid rgb(148 179 219 / 16%)',
              fontSize: 11,
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>墙高(m)</span>
              <input
                min="1"
                max="40"
                step="0.5"
                style={{ width: 52, background: '#090e17', color: '#eef4fc', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                type="number"
                value={cadWallHeight}
                onChange={(e) => setCadWallHeight(Math.max(0.5, Number(e.target.value) || 6))}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <span>墙厚(m)</span>
              <input
                min="0.05"
                max="2"
                step="0.02"
                style={{ width: 52, background: '#090e17', color: '#eef4fc', border: '1px solid #334155', borderRadius: 4, padding: '2px 4px' }}
                type="number"
                value={cadWallThickness}
                onChange={(e) => setCadWallThickness(Math.max(0.05, Number(e.target.value) || 0.24))}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                checked={cadGenerateFloor}
                type="checkbox"
                onChange={(e) => setCadGenerateFloor(e.target.checked)}
              />
              <span>生成地面</span>
            </label>
            <div
              data-cad-reference-scene-bar="true"
              style={{
                gridColumn: '1 / -1',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 6,
                paddingTop: 6,
                borderTop: '1px solid rgb(148 179 219 / 14%)',
              }}
            >
              <input
                ref={refSceneFileInputRef}
                accept=".json,.scene.json"
                style={{ display: 'none' }}
                type="file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  if (file.size <= 0 || file.size > 64 * 1024 * 1024) {
                    setCadRegionNotice('参考样板场景文件为空或超过 64MB 安全上限。');
                    return;
                  }
                  void file
                    .text()
                    .then((text) => {
                      if (text.includes('\u0000')) {
                        setCadRegionNotice('所选文件包含非法空字节，不是合法 UTF-8 JSON 场景文件。');
                        return;
                      }
                      const learned = loadAndActivateCadReferenceScene(text, {
                        sourceLabel: file.name,
                      });
                      setCadRegionNotice(
                        `已关联参考样板「${learned.sceneName}」（${learned.modelTemplates.length} 类模型，主标高 Y=${learned.dominantGroundYMeters.toFixed(3)}m）。`,
                      );
                    })
                    .catch((error: unknown) => {
                      setCadRegionNotice(
                        error instanceof Error ? error.message : '读取参考样板失败。',
                      );
                    });
                }}
              />
              {cadReferenceSceneState.summary ? (
                <>
                  <span style={{ color: '#93c5fd', fontSize: 11 }}>
                    ✦ 参考样板：{cadReferenceSceneState.summary.sceneName}（
                    {cadReferenceSceneState.summary.modelGroupCount} 类模型 · Y=
                    {cadReferenceSceneState.summary.dominantGroundYMeters.toFixed(3)}m ·{' '}
                    {cadReferenceSceneState.summary.textAnchorCount} 锚点）
                  </span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      className={styles.iconBtn}
                      data-cad-reference-scene-pick-btn="true"
                      onClick={() => void handlePickReferenceSceneFile()}
                      type="button"
                    >
                      更换样板
                    </button>
                    <button
                      className={styles.iconBtn}
                      data-cad-reference-scene-clear-btn="true"
                      onClick={() => {
                        clearActiveCadReferenceSceneProfile();
                        setCadRegionNotice('已清除 CAD 参考样板关联。');
                      }}
                      type="button"
                    >
                      清除
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span style={{ color: '#94a3b8', fontSize: 11 }}>
                    参考样板：未关联（导入 .scene.json 可自动校准模型官方名、标高、缩放与参数默认值）
                  </span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      className={styles.iconBtn}
                      data-cad-reference-scene-pick-btn="true"
                      onClick={() => void handlePickReferenceSceneFile()}
                      type="button"
                    >
                      导入样板 (.scene.json)
                    </button>
                    <button
                      className={styles.iconBtn}
                      data-cad-reference-scene-current-btn="true"
                      onClick={handleUseCurrentSceneAsReference}
                      type="button"
                    >
                      用当前场景作样板
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        ) : null}

        {!showCadQuickOptions && cadReferenceSceneState.summary ? (
          <div
            data-cad-reference-scene-badge="true"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '4px 8px',
              borderRadius: 6,
              background: 'rgb(15 23 42 / 72%)',
              border: '1px solid rgb(56 189 248 / 30%)',
              fontSize: 11,
              color: '#bae6fd',
            }}
          >
            <span>
              ✦ 参考样板：{cadReferenceSceneState.summary.sceneName}（
              {cadReferenceSceneState.summary.modelGroupCount} 类模型 · Y=
              {cadReferenceSceneState.summary.dominantGroundYMeters.toFixed(3)}m）
            </span>
            <button
              className={styles.iconBtn}
              onClick={() => clearActiveCadReferenceSceneProfile()}
              type="button"
            >
              清除
            </button>
          </div>
        ) : null}

        <div className={styles.copilotGrid}>
          {visibleWorkflows.map((action) => {
            const requiredFeatures = getQuickCopilotActionRequiredFeatures(action);
            const missingFeatures = requiredFeatures.filter(
              (feature) => !hasEditorAgentFeature(licenseStatus, feature),
            );
            const unlocked = missingFeatures.length === 0;
            return (
              <button
                key={action.workflowId}
                className={styles.copilotChip}
                data-workflow-id={action.workflowId}
                disabled={streaming}
                onClick={() => handleTriggerQuickAction(action)}
                title={
                  unlocked
                    ? action.subtitle
                    : `当前智能体授权未开通 ${missingFeatures.join(' / ')}，点击查看授权`
                }
                type="button"
              >
                <span className={styles.copilotChipTitle}>
                  <span>{action.title}</span>
                  {!unlocked ? (
                    <span style={{ fontSize: 10, color: '#fbbf24' }}>[需升级授权]</span>
                  ) : null}
                </span>
                <span className={styles.copilotChipDesc}>{action.subtitle}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div className={styles.messageStream} role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className={styles.emptyWelcome}>
            <strong style={{ color: '#e0f2fe', fontSize: 13 }}>
              欢迎使用数字孪生 3D 编辑器智能体 2.0
            </strong>
            <span>
              您可以直接点击上方全链路工作流，或用自然语言下达建厂、阵列、装配、巡检与发布验收指令：
            </span>
            <span>• “按 CAD 图纸生成 8 米车间（含门洞切分、AGV 仿真路网与安全光墙）”</span>
            <span>• 点击上方「📐 框选CAD区域摆模型」，在图纸上拉出矩形区域后选择想要放入的模型即可定向摆放</span>
            <span>• “将选中的货架生成 2 排 × 6 列矩阵阵列，巷道净宽 1.8 米并自动递增唯一资产编码”</span>
            <span>• “一键配对堆垛机与两侧货格巷道号，并挂载本地已同步的中台大屏点击交互”</span>
            <span>• “生成全工段黄金区域视角、平滑自动巡检航线，并执行烘焙与发布前合规体检”</span>
            <span style={{ color: '#7dd3fc', fontSize: 11 }}>
              安全红线保障：所有场景修改均须经过一次性 confirmToken 二次确认，并严格通过 CommandHistory 支持 Ctrl+Z 一步原子撤销。
            </span>
          </div>
        ) : null}

        {messages.map((msg) =>
          msg.role === 'user' ? (
            <div key={msg.messageId} className={styles.msgRowUser}>
              <div className={styles.msgBubbleUser}>
                <div>{msg.content}</div>
                {msg.attachedViewportImageDataUrl ? (
                  <img
                    alt="附带视口快照"
                    src={msg.attachedViewportImageDataUrl}
                    style={{
                      marginTop: 6,
                      maxWidth: 160,
                      maxHeight: 96,
                      borderRadius: 4,
                      border: '1px solid rgb(125 211 252 / 35%)',
                    }}
                  />
                ) : null}
              </div>
            </div>
          ) : (
            <div key={msg.messageId} className={styles.msgRowAssistant}>
              {msg.reasoningContent ? (
                <details
                  style={{
                    fontSize: 11,
                    color: '#94a3b8',
                    background: 'rgb(11 17 28 / 65%)',
                    border: '1px solid rgb(148 179 219 / 15%)',
                    borderRadius: 6,
                    padding: '5px 8px',
                  }}
                >
                  <summary style={{ cursor: 'pointer', color: '#7dd3fc' }}>
                    深度思考推理过程
                  </summary>
                  <div style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>
                    {msg.reasoningContent}
                  </div>
                </details>
              ) : null}

              {msg.toolCalls && msg.toolCalls.length > 0 ? (
                <div className={styles.toolTraceList}>
                  {msg.toolCalls.map((trace) => (
                    <span key={trace.callId} className={styles.toolPill}>
                      {trace.status === 'running' ? (
                        <span className={styles.toolPillDotRunning} />
                      ) : (
                        <span>{trace.status === 'completed' ? '✓' : '✕'}</span>
                      )}
                      <code>[{trace.riskTier}]</code>
                      <span>{trace.toolName}</span>
                    </span>
                  ))}
                </div>
              ) : null}

              {msg.content ? (
                <div className={styles.msgBubbleAssistant}>
                  <MarkdownBlocks content={msg.content} />
                </div>
              ) : null}

              {msg.citations && msg.citations.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {msg.citations.map((cit) => (
                    <span
                      key={cit.chunkId}
                      className={styles.toolPill}
                      title={cit.sourceDoc}
                      style={{ fontSize: 10.5 }}
                    >
                      <code>[{cit.sourceKind === 'PRIVATE' ? '私有台账' : '内置规范'}]</code>
                      <span>{cit.title}</span>
                    </span>
                  ))}
                </div>
              ) : null}

              {msg.uiCards?.map((card, cardIdx) => (
                <EditorAgentCardRenderer
                  key={`${msg.messageId}-card-${cardIdx}`}
                  card={card}
                />
              ))}
            </div>
          ),
        )}

        {streaming && runningStageLabel ? (
          <div className={styles.toolPill} style={{ alignSelf: 'flex-start' }}>
            <span className={styles.toolPillDotRunning} />
            <span>{runningStageLabel}</span>
          </div>
        ) : null}

        {lastError ? (
          <div className={styles.warningBox} role="alert">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>{lastError}</span>
              <button className={styles.iconBtn} onClick={clearError} type="button">
                关闭
              </button>
            </div>
          </div>
        ) : null}

        <div ref={streamEndRef} />
      </div>

      <footer className={styles.composerArea}>
        {cadRegionNotice ? (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 6,
              padding: '5px 8px',
              borderRadius: 6,
              background: 'rgba(120, 53, 15, 0.36)',
              border: '1px solid rgba(251, 191, 36, 0.45)',
              color: '#fde68a',
              fontSize: 11,
            }}
          >
            <span>{cadRegionNotice}</span>
            <button
              className={styles.iconBtn}
              onClick={() => setCadRegionNotice(null)}
              type="button"
            >
              关闭
            </button>
          </div>
        ) : null}

        {isSelectingCadRegion ? (
          <div
            data-cad-selecting-banner="true"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
              padding: '6px 8px',
              borderRadius: 6,
              background: 'rgba(14, 116, 144, 0.24)',
              border: '1px solid rgba(56, 189, 248, 0.55)',
              color: '#e0f2fe',
              fontSize: 11,
            }}
          >
            <span>
              📐 正在图纸「{cadRegionSelection.drawingName ?? 'CAD图纸'}」上框选区域：请在 3D 视口按住左键拖拽矩形
              {cadRegionSelection.phase === 'dragging' && cadRegionSelection.regionBounds
                ? `（${cadRegionSelection.regionBounds.widthMeters.toFixed(1)}×${cadRegionSelection.regionBounds.depthMeters.toFixed(1)}m）`
                : ''}
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button
                className={styles.iconBtn}
                onClick={() => triggerFocusCadDrawingTopView(cadRegionSelection.cadEntityId)}
                type="button"
              >
                俯视CAD
              </button>
              <button
                className={styles.iconBtn}
                onClick={() => stopCadRegionSelectionMode()}
                type="button"
              >
                取消
              </button>
            </div>
          </div>
        ) : null}

        {hasLockedCadRegion && cadRegionSelection.regionBounds ? (
          <div
            data-cad-selected-region-bar="true"
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 6,
              padding: '6px 8px',
              borderRadius: 6,
              background: 'rgba(6, 78, 59, 0.34)',
              border: '1px solid rgba(16, 185, 129, 0.55)',
              color: '#d1fae5',
              fontSize: 11,
            }}
          >
            <span>
              ✦ 已框选 CAD 区域：{formatCadSelectionRegionText(cadRegionSelection.regionBounds)}
            </span>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              <button
                className={`${styles.iconBtn} ${styles.iconBtnActive}`}
                data-cad-selected-place-btn="true"
                disabled={streaming}
                onClick={() =>
                  requestCadRegionPlacement('drawer_button', cadRegionSelection.regionBounds)
                }
                title="选择要放入该 CAD 框选区域的模型并生成摆放方案"
                type="button"
              >
                在此区域摆模型
              </button>
              <button
                className={styles.iconBtn}
                disabled={streaming}
                onClick={() => handleStartCadRegionSelect(true)}
                type="button"
              >
                重框
              </button>
              <button
                className={styles.iconBtn}
                onClick={() => triggerFocusCadRegionBounds(cadRegionSelection.regionBounds!)}
                type="button"
              >
                聚焦
              </button>
              <button
                className={styles.iconBtn}
                onClick={() => clearCadRegionSelection()}
                type="button"
              >
                清除
              </button>
            </div>
          </div>
        ) : null}

        <div className={styles.contextBar}>
          <span>
            {sceneContext.activeParametricWorkbench
              ? '当前视图：参数化建模工作台'
              : `场景：${sceneContext.sceneName}（${sceneContext.totalEntities} 实体 · ${
                  sceneContext.cadEntityCount ?? 0
                } CAD · ${sceneContext.parametricEntityCount ?? 0} 参数化）`}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {(sceneContext.cadEntityCount ?? 0) > 0 && !sceneContext.activeParametricWorkbench ? (
              <button
                className={
                  isSelectingCadRegion || hasLockedCadRegion
                    ? `${styles.iconBtn} ${styles.iconBtnActive}`
                    : styles.iconBtn
                }
                disabled={streaming}
                onClick={() => handleStartCadRegionSelect(true)}
                title="在 3D 视口 CAD 图纸上框选区域，框选完成后将询问您选择要放入场景的模型"
                type="button"
              >
                {isSelectingCadRegion ? '框选中…' : hasLockedCadRegion ? '已框CAD区' : '框选CAD区'}
              </button>
            ) : null}
            <button
              className={
                attachViewportScreenshot
                  ? `${styles.iconBtn} ${styles.iconBtnActive}`
                  : styles.iconBtn
              }
              onClick={() => {
                if (!visionUnlocked) {
                  setLicenseDialogOpen(true);
                  return;
                }
                setAttachViewportScreenshot(!attachViewportScreenshot);
              }}
              title={
                visionUnlocked
                  ? '发送本条消息时自动附带当前 3D 视口限幅截图供多模态模型识图'
                  : '需开通 agent.vision 视口多模态识图功能包'
              }
              type="button"
            >
              {attachViewportScreenshot ? '已附视口图' : '附视口截图'}
            </button>
            <span>
              {(sceneContext.selectedEntityNames?.length ?? 0) > 0
                ? `已选：${sceneContext.selectedEntityNames!.slice(0, 2).join('、')}${
                    sceneContext.selectedEntityNames!.length > 2
                      ? ` 等 ${sceneContext.selectedEntityNames!.length} 项`
                      : ''
                  }`
                : '未选中对象'}
            </span>
          </div>
        </div>

        <div className={styles.composerRow}>
          <textarea
            aria-label="向数字孪生智能体输入指令"
            className={styles.composerInput}
            disabled={streaming}
            onChange={(e) => setComposerDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            placeholder="输入建厂、矩阵阵列、遥测大屏装配、巡检镜头或发布体检指令（Enter 发送，Shift+Enter 换行）…"
            rows={2}
            value={composerDraft}
          />
          {streaming ? (
            <button
              className={`${styles.primaryBtn} ${styles.stopBtn}`}
              onClick={() => void cancelActiveStream()}
              type="button"
            >
              停止
            </button>
          ) : (
            <button
              className={styles.primaryBtn}
              disabled={!composerDraft.trim()}
              onClick={handleSend}
              type="button"
            >
              发送
            </button>
          )}
        </div>
      </footer>
    </aside>
  );
}
