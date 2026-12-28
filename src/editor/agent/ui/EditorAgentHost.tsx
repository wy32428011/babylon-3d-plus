import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { hasEditorAgentFeature } from '../../../../electron/shared/editorAgent';
import { useEditorStore } from '../../store/editorStore';
import {
  clearCadRegionSelection,
  formatCadSelectionRegionText,
  setCadRegionPlacementBusy,
  setCadRegionSelectionNotice,
  subscribeCadRegionPlacementRequest,
} from '../cadRegionSelectionState';
import {
  getWindowEditorAgentApi,
  resolveAgentEntryVisibility,
  useAgentLicenseLiteStore,
} from '../store/agentLicenseLiteStore';
import { useEditorAgentStore } from '../store/editorAgentStore';
import { clearActiveCadPlacementRegionHighlight } from '../ViewportDiagnosticBridge';
import { buildEditorSceneContextSummary } from './agentUiUtils';
import { EditorAgentDrawer } from './EditorAgentDrawer';
import { EditorAgentFloatingOrb } from './EditorAgentFloatingOrb';
import { EditorAgentKnowledgeDialog } from './EditorAgentKnowledgeDialog';
import { EditorAgentModelConfigDialog } from './EditorAgentModelConfigDialog';

export const EDITOR_AGENT_DOCK_SLOT_ID = 'editor-agent-dock-slot';

/**
 * 智能体运行时宿主（仅在智能体离线授权 licensed === true 时异步懒加载挂载）：
 * - 负责连接渲染侧工具注册表 toolRegistry、流式消息订阅与 Ctrl+Shift+A 全局唤起快捷键；
 * - 一旦智能体授权未激活、过期或停用，本组件从 React 树彻底卸载，不留任何 DOM、悬浮球或快捷键监听。
 */
export function EditorAgentHost() {
  const licenseStatus = useAgentLicenseLiteStore((s) => s.licenseStatus);
  const drawerOpen = useAgentLicenseLiteStore((s) => s.drawerOpen);
  const setDrawerOpen = useAgentLicenseLiteStore((s) => s.setDrawerOpen);
  const setLicenseDialogOpen = useAgentLicenseLiteStore((s) => s.setLicenseDialogOpen);
  const toggleDrawer = useAgentLicenseLiteStore((s) => s.toggleDrawer);

  const displayMode = useEditorAgentStore((s) => s.displayMode);
  const streaming = useEditorAgentStore((s) => s.streaming);
  const modelConfigDialogOpen = useEditorAgentStore((s) => s.modelConfigDialogOpen);
  const setModelConfigDialogOpen = useEditorAgentStore((s) => s.setModelConfigDialogOpen);
  const knowledgeDialogOpen = useEditorAgentStore((s) => s.knowledgeDialogOpen);
  const setKnowledgeDialogOpen = useEditorAgentStore((s) => s.setKnowledgeDialogOpen);
  const bootstrapWorkspace = useEditorAgentStore((s) => s.bootstrapWorkspace);
  const handleStreamEvent = useEditorAgentStore((s) => s.handleStreamEvent);

  const [dockTarget, setDockTarget] = useState<HTMLElement | null>(null);

  const visibility = resolveAgentEntryVisibility(licenseStatus, drawerOpen);

  useEffect(() => {
    if (!visibility.licensed) return undefined;
    void bootstrapWorkspace();

    const api = getWindowEditorAgentApi();
    const unsubStream = api?.onChatStreamEvent?.((event) => {
      handleStreamEvent(event);
    });

    let disposeTools: (() => void) | null = null;
    let cancelled = false;
    void import('../toolRegistry')
      .then((mod) => {
        if (cancelled) return;
        disposeTools = mod.installEditorAgentRendererTools();
      })
      .catch((error: unknown) => {
        console.error('加载智能体工具注册表失败：', error);
      });

    return () => {
      cancelled = true;
      unsubStream?.();
      disposeTools?.();
    };
  }, [bootstrapWorkspace, handleStreamEvent, visibility.licensed]);

  useEffect(() => {
    if (!visibility.enableShortcut) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'a'
      ) {
        if (document.querySelector('dialog[open]')) return;
        event.preventDefault();
        event.stopPropagation();
        toggleDrawer();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [toggleDrawer, visibility.enableShortcut]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    setDockTarget(document.getElementById(EDITOR_AGENT_DOCK_SLOT_ID));
  }, [displayMode, drawerOpen]);

  useEffect(() => {
    setCadRegionPlacementBusy(streaming);
    return () => {
      setCadRegionPlacementBusy(false);
    };
  }, [streaming]);

  useEffect(() => {
    if (!visibility.licensed) {
      clearCadRegionSelection();
      return undefined;
    }

    const unsubPlacement = subscribeCadRegionPlacementRequest((event) => {
      const latestLicense = useAgentLicenseLiteStore.getState().licenseStatus;
      if (!hasEditorAgentFeature(latestLicense, 'agent.cad.build')) {
        setLicenseDialogOpen(true);
        return;
      }
      const editorState = useEditorStore.getState();
      if (editorState.runtimeMode !== 'edit') {
        setCadRegionSelectionNotice('请先退出运行预览回到编辑模式，再调用智能体在此区域摆放模型。');
        return;
      }
      setDrawerOpen(true);
      const agentState = useEditorAgentStore.getState();
      if (agentState.streaming) {
        setCadRegionSelectionNotice('智能体正在执行上一个任务，请稍候完成后再点击“用智能体在此区域摆模型”。');
        return;
      }
      setCadRegionSelectionNotice(null);
      const sceneContext = buildEditorSceneContextSummary(
        editorState.scene,
        editorState.hierarchySelectionIds,
        {
          sceneSessionId: editorState.sceneSessionId,
          runtimeMode: editorState.runtimeMode,
        },
      );
      const regionText = formatCadSelectionRegionText(event.regionBounds);
      const promptLabel = `请在已框选的 CAD 区域（${regionText}）内识别设备，自动匹配模型库并生成带参数自适应的模型摆放方案。`;
      void agentState.runQuickWorkflow(
        'cad_equipment_place',
        promptLabel,
        {
          regionBounds: event.regionBounds,
          ...(event.cadEntityId ? { cadEntityId: event.cadEntityId } : {}),
        },
        sceneContext,
      );
    });

    return () => {
      unsubPlacement();
      clearCadRegionSelection();
    };
  }, [setDrawerOpen, setLicenseDialogOpen, visibility.licensed]);

  useEffect(() => {
    if (!visibility.showDrawer) {
      clearActiveCadPlacementRegionHighlight();
    }
    return () => {
      clearActiveCadPlacementRegionHighlight();
    };
  }, [visibility.showDrawer]);

  if (!visibility.licensed) return null;

  const renderDrawer = () => {
    if (!visibility.showDrawer) return null;
    if (displayMode === 'docked' && dockTarget) {
      return createPortal(<EditorAgentDrawer dockedInPortal />, dockTarget);
    }
    return <EditorAgentDrawer dockedInPortal={false} />;
  };

  return (
    <>
      {visibility.showFloatingOrb ? (
        <EditorAgentFloatingOrb onOpenDrawer={() => setDrawerOpen(true)} />
      ) : null}
      {renderDrawer()}
      {modelConfigDialogOpen ? (
        <EditorAgentModelConfigDialog
          open={modelConfigDialogOpen}
          onClose={() => setModelConfigDialogOpen(false)}
        />
      ) : null}
      {knowledgeDialogOpen ? (
        <EditorAgentKnowledgeDialog
          open={knowledgeDialogOpen}
          onClose={() => setKnowledgeDialogOpen(false)}
        />
      ) : null}
    </>
  );
}
