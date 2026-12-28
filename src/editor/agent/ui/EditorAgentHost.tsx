import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  getWindowEditorAgentApi,
  resolveAgentEntryVisibility,
  useAgentLicenseLiteStore,
} from '../store/agentLicenseLiteStore';
import { useEditorAgentStore } from '../store/editorAgentStore';
import { clearActiveCadPlacementRegionHighlight } from '../ViewportDiagnosticBridge';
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
  const toggleDrawer = useAgentLicenseLiteStore((s) => s.toggleDrawer);

  const displayMode = useEditorAgentStore((s) => s.displayMode);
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
