import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  hasEditorAgentFeature,
  type EditorAgentCopilotWorkflowId,
} from '../../../../electron/shared/editorAgent';
import { useEditorStore } from '../../store/editorStore';
import { IconAgentSpark } from '../../ui/PrismIcons';
import { useAgentLicenseLiteStore } from '../store/agentLicenseLiteStore';
import {
  useEditorAgentStore,
  type AgentDisplayMode,
} from '../store/editorAgentStore';
import { subscribeParametricWorkbenchSession } from '../workbenchSessionBridge';
import {
  buildEditorSceneContextSummary,
  formatAgentRemainingDays,
  QUICK_COPILOT_ACTIONS,
} from './agentUiUtils';
import { EditorAgentCardRenderer } from './cards/EditorAgentCards';
import styles from './EditorAgentUi.module.css';
import { MarkdownBlocks } from './MarkdownBlocks';

const DISPLAY_MODE_OPTIONS: ReadonlyArray<{
  mode: AgentDisplayMode;
  shortLabel: string;
  title: string;
}> = [
  { mode: 'drawer', shortLabel: '抽屉', title: '右侧浮层抽屉模式' },
  { mode: 'docked', shortLabel: '停靠', title: '嵌入工作区右侧并排显示（零遮挡视口）' },
  { mode: 'floating', shortLabel: '悬浮', title: '独立自由悬浮窗（可拖动标题栏）' },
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
  const floatingPos = useEditorAgentStore((s) => s.floatingPos);
  const setFloatingPos = useEditorAgentStore((s) => s.setFloatingPos);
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
  const [wbTick, setWbTick] = useState(0);
  useEffect(() => subscribeParametricWorkbenchSession(() => setWbTick((v) => v + 1)), []);

  const effectiveDisplayMode: AgentDisplayMode =
    displayMode === 'docked' && !dockedInPortal ? 'drawer' : displayMode;

  const sceneContext = useMemo(
    () => {
      void wbTick;
      return buildEditorSceneContextSummary(scene, hierarchySelectionIds, {
        sceneSessionId,
        runtimeMode,
      });
    },
    [hierarchySelectionIds, runtimeMode, scene, sceneSessionId, wbTick],
  );

  const [showAllWorkflows, setShowAllWorkflows] = useState(true);
  const [showCadQuickOptions, setShowCadQuickOptions] = useState(false);
  const [cadWallHeight, setCadWallHeight] = useState(6);
  const [cadWallThickness, setCadWallThickness] = useState(0.24);
  const [cadGenerateFloor, setCadGenerateFloor] = useState(true);

  const rootRef = useRef<HTMLElement>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const dragWindowRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);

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

  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (effectiveDisplayMode !== 'floating' || event.button !== 0) return;
      if ((event.target as HTMLElement).closest('button')) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      dragWindowRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: floatingPos.x,
        startY: floatingPos.y,
      };
    },
    [effectiveDisplayMode, floatingPos.x, floatingPos.y],
  );

  const handleHeaderPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragWindowRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const nextX = Math.max(8, Math.min(window.innerWidth - 320, drag.startX + event.clientX - drag.startClientX));
      const nextY = Math.max(48, Math.min(window.innerHeight - 120, drag.startY + event.clientY - drag.startClientY));
      setFloatingPos({ x: nextX, y: nextY });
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

  const handleTriggerQuickAction = useCallback(
    (workflowId: EditorAgentCopilotWorkflowId, prompt: string, requiredFeature: Parameters<typeof hasEditorAgentFeature>[1]) => {
      if (!hasEditorAgentFeature(licenseStatus, requiredFeature)) {
        setLicenseDialogOpen(true);
        return;
      }
      const params: Record<string, unknown> = {};
      if (workflowId === 'cad_env_build') {
        params.wallHeightMeters = cadWallHeight;
        params.wallThicknessMeters = cadWallThickness;
        params.generateFloor = cadGenerateFloor;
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
  ].join(' ');

  const isExternalLlmActive = Boolean(modelConfig?.enabled && modelConfig.baseUrl && modelConfig.modelName);
  const isExpiringSoon =
    licenseStatus?.status === 'EXPIRING_SOON' || Boolean(licenseStatus?.expiringSoon);
  const knowledgeUnlocked = hasEditorAgentFeature(licenseStatus, 'agent.knowledge');
  const visionUnlocked = hasEditorAgentFeature(licenseStatus, 'agent.vision');
  const visibleWorkflows = showAllWorkflows
    ? QUICK_COPILOT_ACTIONS
    : QUICK_COPILOT_ACTIONS.filter((a) => a.primary);

  return (
    <aside
      ref={rootRef}
      aria-label="数字孪生 3D 编辑器智能体助手"
      className={shellClass}
      data-agent-display-mode={effectiveDisplayMode}
      data-editor-agent-panel="true"
      style={
        effectiveDisplayMode === 'floating'
          ? { left: floatingPos.x, top: floatingPos.y }
          : undefined
      }
    >
      <header
        className={
          effectiveDisplayMode === 'floating'
            ? `${styles.header} ${styles.headerDraggable}`
            : styles.header
        }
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
          </div>
        ) : null}

        <div className={styles.copilotGrid}>
          {visibleWorkflows.map((action) => {
            const unlocked = hasEditorAgentFeature(licenseStatus, action.requiredFeature);
            return (
              <button
                key={action.workflowId}
                className={styles.copilotChip}
                data-workflow-id={action.workflowId}
                disabled={streaming}
                onClick={() =>
                  handleTriggerQuickAction(
                    action.workflowId,
                    action.prompt,
                    action.requiredFeature,
                  )
                }
                title={
                  unlocked
                    ? action.subtitle
                    : `当前智能体授权未开通 ${action.requiredFeature}，点击查看授权`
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
        <div className={styles.contextBar}>
          <span>
            {sceneContext.activeParametricWorkbench
              ? '当前视图：参数化建模工作台'
              : `场景：${sceneContext.sceneName}（${sceneContext.totalEntities} 实体 · ${
                  sceneContext.cadEntityCount ?? 0
                } CAD · ${sceneContext.parametricEntityCount ?? 0} 参数化）`}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
