import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  hasEditorAgentFeature,
  type CadRegionModelChoiceSubmission,
} from '../../../../electron/shared/editorAgent';
import { useEditorStore } from '../../store/editorStore';
import { buildCadRegionPlacementDispatch } from '../cadRegionModelPicker';
import {
  clearCadRegionSelection,
  getCadRegionSelectionSnapshot,
  resolveTargetCadEntityForSelection,
  setCadRegionPlacementBusy,
  setCadRegionSelectionNotice,
  startCadRegionSelection,
  subscribeCadRegionPlacementRequest,
  subscribeCadRegionSelection,
} from '../cadRegionSelectionState';
import {
  getWindowEditorAgentApi,
  resolveAgentEntryVisibility,
  useAgentLicenseLiteStore,
} from '../store/agentLicenseLiteStore';
import { useEditorAgentStore } from '../store/editorAgentStore';
import { clearActiveCadPlacementRegionHighlight } from '../ViewportDiagnosticBridge';
import { buildEditorSceneContextSummary } from './agentUiUtils';
import { CadRegionModelPickerDialog } from './CadRegionModelPickerDialog';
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
  const pendingCadRegionModelPrompt = useEditorAgentStore(
    (s) => s.pendingCadRegionModelPrompt,
  );
  const openCadRegionModelPrompt = useEditorAgentStore((s) => s.openCadRegionModelPrompt);
  const closeCadRegionModelPrompt = useEditorAgentStore((s) => s.closeCadRegionModelPrompt);
  const bootstrapWorkspace = useEditorAgentStore((s) => s.bootstrapWorkspace);
  const handleStreamEvent = useEditorAgentStore((s) => s.handleStreamEvent);
  const runtimeMode = useEditorStore((s) => s.runtimeMode);
  const sceneSessionId = useEditorStore((s) => s.sceneSessionId);
  const cadRegionSelection = useSyncExternalStore(
    subscribeCadRegionSelection,
    getCadRegionSelectionSnapshot,
    getCadRegionSelectionSnapshot,
  );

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
      closeCadRegionModelPrompt();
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
        setCadRegionSelectionNotice('请先退出运行预览回到编辑模式，再选择模型放入该 CAD 区域。');
        return;
      }
      const agentState = useEditorAgentStore.getState();
      if (agentState.streaming) {
        setCadRegionSelectionNotice('智能体正在执行上一个任务，请稍候完成后再选择模型放入此区域。');
        return;
      }
      setCadRegionSelectionNotice(null);
      openCadRegionModelPrompt(event);
    });

    return () => {
      unsubPlacement();
      closeCadRegionModelPrompt();
      clearCadRegionSelection();
    };
  }, [
    closeCadRegionModelPrompt,
    openCadRegionModelPrompt,
    setLicenseDialogOpen,
    visibility.licensed,
  ]);

  useEffect(() => {
    if (runtimeMode !== 'edit' || cadRegionSelection.phase === 'idle') {
      closeCadRegionModelPrompt();
    }
  }, [cadRegionSelection.phase, closeCadRegionModelPrompt, runtimeMode]);

  useEffect(() => {
    closeCadRegionModelPrompt();
  }, [closeCadRegionModelPrompt, sceneSessionId]);

  const handleConfirmRegionModelChoice = useCallback(
    (choice: CadRegionModelChoiceSubmission) => {
      const event = useEditorAgentStore.getState().pendingCadRegionModelPrompt;
      if (!event) return;
      const latestLicense = useAgentLicenseLiteStore.getState().licenseStatus;
      if (!hasEditorAgentFeature(latestLicense, 'agent.cad.build')) {
        closeCadRegionModelPrompt();
        setLicenseDialogOpen(true);
        return;
      }
      const editorState = useEditorStore.getState();
      if (editorState.runtimeMode !== 'edit') {
        closeCadRegionModelPrompt();
        setCadRegionSelectionNotice('请先退出运行预览回到编辑模式，再调用智能体在此区域摆放模型。');
        return;
      }
      const agentState = useEditorAgentStore.getState();
      if (agentState.streaming) {
        setCadRegionSelectionNotice('智能体正在执行上一个任务，请稍候完成后再提交。');
        return;
      }

      closeCadRegionModelPrompt();
      setCadRegionSelectionNotice(null);
      setDrawerOpen(true);

      const baseSceneContext = buildEditorSceneContextSummary(
        editorState.scene,
        editorState.hierarchySelectionIds,
        {
          sceneSessionId: editorState.sceneSessionId,
          runtimeMode: editorState.runtimeMode,
        },
      );
      const sceneContext = {
        ...baseSceneContext,
        activeCadSelectionRegion: event.regionBounds,
      };
      const dispatch = buildCadRegionPlacementDispatch({ event, choice });
      if (dispatch.dispatchKind === 'chat') {
        void agentState.sendPrompt(dispatch.promptLabel, sceneContext);
      } else {
        void agentState.runQuickWorkflow(
          'cad_equipment_place',
          dispatch.promptLabel,
          dispatch.workflowParams,
          sceneContext,
        );
      }
    },
    [closeCadRegionModelPrompt, setDrawerOpen, setLicenseDialogOpen],
  );

  const handleReselectRegionFromPicker = useCallback(() => {
    const event = useEditorAgentStore.getState().pendingCadRegionModelPrompt;
    closeCadRegionModelPrompt();
    const editorState = useEditorStore.getState();
    const liveTarget = resolveTargetCadEntityForSelection(
      editorState.scene,
      event?.cadEntityId ?? event?.regionBounds.cadEntityId,
    );
    if (!liveTarget) {
      setCadRegionSelectionNotice('当前场景中未找到可用的 CAD 图纸，请先导入 CAD 图纸后再框选。');
      return;
    }
    if (useEditorAgentStore.getState().panelMaximized) {
      useEditorAgentStore.getState().setPanelMaximized(false);
    }
    startCadRegionSelection({
      cadEntityId: liveTarget.cadEntityId,
      drawingName: liveTarget.drawingName,
      groundYMeters: liveTarget.groundYMeters,
      autoLaunchPlacementOnComplete: true,
    });
  }, [closeCadRegionModelPrompt]);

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
      {pendingCadRegionModelPrompt ? (
        <CadRegionModelPickerDialog
          busy={streaming}
          event={pendingCadRegionModelPrompt}
          onClose={closeCadRegionModelPrompt}
          onConfirm={handleConfirmRegionModelChoice}
          onReselectRegion={handleReselectRegionFromPicker}
        />
      ) : null}
    </>
  );
}
