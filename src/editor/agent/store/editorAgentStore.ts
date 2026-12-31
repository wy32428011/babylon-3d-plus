import { create } from 'zustand';
import type {
  ActionConfirmationCardPayload,
  CadAlignmentPreviewCardPayload,
  CadEnvPlanCardPayload,
  CadEquipmentPlacementPlanCardPayload,
  CinematicsPatrolPreviewCardPayload,
  EditorAgentApi,
  EditorAgentChatMessage,
  EditorAgentCopilotWorkflowId,
  EditorAgentFeatureCode,
  EditorAgentIssueConfirmationRequest,
  EditorAgentModelConfigSnapshot,
  EditorAgentSceneContextSummary,
  EditorAgentSessionSummary,
  EditorAgentStreamEvent,
  EditorAgentToolCallTrace,
  EditorAgentUiCard,
  ExecutionResultCardPayload,
  GisSetupPreviewCardPayload,
  LayoutArrayPreviewCardPayload,
  OptimizationSafeActionDescriptor,
  ParametricAdjustmentPreviewCardPayload,
  TwinWiringPreviewCardPayload,
  WorkbenchAuthoringPreviewCardPayload,
} from '../../../../electron/shared/editorAgent';
import { createId } from '../../../shared/ids';
import type { CadRegionPlacementTriggerEvent } from '../cadRegionSelectionState';
import { extractAgentIpcErrorMessage } from '../ui/agentUiUtils';
import { getSceneViewportDiagnosticBridge } from '../ViewportDiagnosticBridge';
import { getWindowEditorAgentApi, useAgentLicenseLiteStore } from './agentLicenseLiteStore';

export type AgentDisplayMode = 'drawer' | 'docked' | 'floating';

export type AgentResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export interface AgentFloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const AGENT_PANEL_MIN_WIDTH = 340;
export const AGENT_PANEL_MIN_HEIGHT = 360;
export const AGENT_DRAWER_DEFAULT_WIDTH = 480;
export const AGENT_DOCKED_DEFAULT_WIDTH = 460;
export const AGENT_FLOATING_DEFAULT_SIZE = { width: 520, height: 720 } as const;
const AGENT_TOOLBAR_TOP_SAFE_PX = 48;
const AGENT_VIEWPORT_EDGE_PAD_PX = 8;

/**
 * 钳制右侧抽屉 (drawer) 或右侧停靠栏 (docked) 的宽度：
 * - drawer 浮层最高可拉开至视口宽度 - 48px；
 * - docked 分栏保留左侧层级树 + 中间 3D 视口 + Inspector 的安全最小宽度。
 */
export function clampSidePanelWidth(
  width: number,
  mode: 'drawer' | 'docked',
  viewportWidth = 1440,
): number {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const reservedPx = mode === 'docked' ? 680 : 48;
  const maxW = Math.max(AGENT_PANEL_MIN_WIDTH, Math.floor(safeVw - reservedPx));
  const candidate = Number.isFinite(width)
    ? width
    : mode === 'docked'
      ? AGENT_DOCKED_DEFAULT_WIDTH
      : AGENT_DRAWER_DEFAULT_WIDTH;
  return Math.round(Math.min(maxW, Math.max(AGENT_PANEL_MIN_WIDTH, candidate)));
}

/** 钳制自由悬浮窗的坐标与宽高，确保标题栏与四边始终留在可视窗口内。 */
export function clampFloatingWindowRect(
  rect: AgentFloatingRect,
  viewportWidth = 1440,
  viewportHeight = 900,
): AgentFloatingRect {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const safeVh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  const maxW = Math.max(
    AGENT_PANEL_MIN_WIDTH,
    Math.floor(safeVw - AGENT_VIEWPORT_EDGE_PAD_PX * 2),
  );
  const maxH = Math.max(
    AGENT_PANEL_MIN_HEIGHT,
    Math.floor(safeVh - AGENT_TOOLBAR_TOP_SAFE_PX - AGENT_VIEWPORT_EDGE_PAD_PX),
  );
  const width = Math.round(
    Math.min(
      maxW,
      Math.max(
        AGENT_PANEL_MIN_WIDTH,
        Number.isFinite(rect.width) ? rect.width : AGENT_FLOATING_DEFAULT_SIZE.width,
      ),
    ),
  );
  const height = Math.round(
    Math.min(
      maxH,
      Math.max(
        AGENT_PANEL_MIN_HEIGHT,
        Number.isFinite(rect.height) ? rect.height : AGENT_FLOATING_DEFAULT_SIZE.height,
      ),
    ),
  );
  const maxLeft = Math.max(
    AGENT_VIEWPORT_EDGE_PAD_PX,
    safeVw - width - AGENT_VIEWPORT_EDGE_PAD_PX,
  );
  const maxTop = Math.max(
    AGENT_TOOLBAR_TOP_SAFE_PX,
    safeVh - height - AGENT_VIEWPORT_EDGE_PAD_PX,
  );
  const x = Math.round(
    Math.max(
      AGENT_VIEWPORT_EDGE_PAD_PX,
      Math.min(maxLeft, Number.isFinite(rect.x) ? rect.x : 80),
    ),
  );
  const y = Math.round(
    Math.max(
      AGENT_TOOLBAR_TOP_SAFE_PX,
      Math.min(maxTop, Number.isFinite(rect.y) ? rect.y : 72),
    ),
  );
  return { x, y, width, height };
}

/**
 * 自由悬浮窗 8 方向（四边 n/s/e/w + 四角 ne/nw/se/sw）缩放几何纯函数：
 * 拖拉左边缘或上边缘时严格锚定右边缘/下边缘不动，达到最小尺寸或视口边界时绝不推走窗口。
 */
export function computeFloatingResizeRect(
  startRect: AgentFloatingRect,
  direction: AgentResizeDirection,
  deltaX: number,
  deltaY: number,
  viewportWidth = 1440,
  viewportHeight = 900,
): AgentFloatingRect {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1440;
  const safeVh = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 900;
  const rightEdge = startRect.x + startRect.width;
  const bottomEdge = startRect.y + startRect.height;

  let x = startRect.x;
  let y = startRect.y;
  let width = startRect.width;
  let height = startRect.height;

  if (direction.includes('e')) {
    const maxW = Math.max(
      AGENT_PANEL_MIN_WIDTH,
      safeVw - AGENT_VIEWPORT_EDGE_PAD_PX - startRect.x,
    );
    width = Math.min(maxW, Math.max(AGENT_PANEL_MIN_WIDTH, startRect.width + deltaX));
  } else if (direction.includes('w')) {
    const maxLeft = Math.max(
      AGENT_VIEWPORT_EDGE_PAD_PX,
      rightEdge - AGENT_PANEL_MIN_WIDTH,
    );
    x = Math.max(
      AGENT_VIEWPORT_EDGE_PAD_PX,
      Math.min(maxLeft, startRect.x + deltaX),
    );
    width = Math.max(AGENT_PANEL_MIN_WIDTH, rightEdge - x);
  }

  if (direction.includes('s')) {
    const maxH = Math.max(
      AGENT_PANEL_MIN_HEIGHT,
      safeVh - AGENT_VIEWPORT_EDGE_PAD_PX - startRect.y,
    );
    height = Math.min(maxH, Math.max(AGENT_PANEL_MIN_HEIGHT, startRect.height + deltaY));
  } else if (direction.includes('n')) {
    const maxTop = Math.max(
      AGENT_TOOLBAR_TOP_SAFE_PX,
      bottomEdge - AGENT_PANEL_MIN_HEIGHT,
    );
    y = Math.max(
      AGENT_TOOLBAR_TOP_SAFE_PX,
      Math.min(maxTop, startRect.y + deltaY),
    );
    height = Math.max(AGENT_PANEL_MIN_HEIGHT, bottomEdge - y);
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export type LocalConfirmationViewState =
  | 'PENDING'
  | 'EXECUTING'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'FAILED';

export interface ConfirmedL2ExecutionOutcome {
  ok: boolean;
  title: string;
  summary: string;
  affectedEntityIds?: string[];
  metrics?: Array<{ label: string; value: string }>;
  undoAvailable: boolean;
  undoHint?: string;
}

export type ConfirmedL2Precheck = (input: {
  confirmationId: string;
  toolName: string;
  sceneSessionId?: string | null;
}) => { ok: true } | { ok: false; errorMessage: string };

export type ConfirmedL2ToolExecutor = (input: {
  toolName: string;
  frozenArgs: Record<string, unknown>;
  confirmationId: string;
}) => Promise<ConfirmedL2ExecutionOutcome> | ConfirmedL2ExecutionOutcome;

export type LocalFallbackWorkflowRunner = (input: {
  workflowId: EditorAgentCopilotWorkflowId;
  params?: Record<string, unknown>;
  sessionId: string;
}) => Promise<{
  content: string;
  uiCards: EditorAgentUiCard[];
  pendingConfirmation?: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null;
}>;

let registeredL2Precheck: ConfirmedL2Precheck | null = null;
let registeredL2Executor: ConfirmedL2ToolExecutor | null = null;
let registeredLocalWorkflowRunner: LocalFallbackWorkflowRunner | null = null;

export function registerConfirmedL2Precheck(precheck: ConfirmedL2Precheck | null): void {
  registeredL2Precheck = precheck;
}

export function registerConfirmedL2ToolExecutor(executor: ConfirmedL2ToolExecutor | null): void {
  registeredL2Executor = executor;
}

export function registerLocalFallbackWorkflowRunner(
  runner: LocalFallbackWorkflowRunner | null,
): void {
  registeredLocalWorkflowRunner = runner;
}

export interface AgentStreamReductionSlice {
  activeSessionId: string | null;
  messages: EditorAgentChatMessage[];
  activeStreamId: string | null;
  streaming: boolean;
  runningStageLabel: string | null;
  unreadCount: number;
  lastError: string | null;
}

/**
 * 纯函数流式事件归约器：
 * 负责将主进程推送的 delta / reasoning_delta / citations / tool_call_start / tool_call_result / ui_card / done / error 合并到会话消息列表。
 */
export function reduceAgentStreamEvent(
  state: AgentStreamReductionSlice,
  event: EditorAgentStreamEvent,
  drawerOpen: boolean,
): Partial<AgentStreamReductionSlice> {
  if (state.activeSessionId && event.sessionId !== state.activeSessionId) {
    if (event.type === 'done' && !drawerOpen) {
      return { unreadCount: state.unreadCount + 1 };
    }
    return {};
  }

  const ensureAssistantMessage = (
    list: EditorAgentChatMessage[],
    messageId: string,
  ): EditorAgentChatMessage[] => {
    if (list.some((item) => item.messageId === messageId)) {
      return list;
    }
    return [
      ...list,
      {
        messageId,
        sessionId: event.sessionId,
        role: 'assistant',
        content: '',
        toolCalls: [],
        uiCards: [],
        createdAt: new Date().toISOString(),
      },
    ];
  };

  switch (event.type) {
    case 'delta': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      return {
        activeSessionId: event.sessionId,
        activeStreamId: event.streamId,
        streaming: true,
        runningStageLabel: '正在生成方案…',
        messages: base.map((msg) =>
          msg.messageId === event.messageId
            ? { ...msg, content: msg.content + event.delta }
            : msg,
        ),
      };
    }
    case 'reasoning_delta': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      return {
        activeSessionId: event.sessionId,
        activeStreamId: event.streamId,
        streaming: true,
        runningStageLabel: '正在深度思考推理…',
        messages: base.map((msg) =>
          msg.messageId === event.messageId
            ? {
                ...msg,
                reasoningContent: (msg.reasoningContent ?? '') + event.delta,
              }
            : msg,
        ),
      };
    }
    case 'citations': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      return {
        messages: base.map((msg) => {
          if (msg.messageId !== event.messageId) return msg;
          const existing = msg.citations ?? [];
          const seen = new Set(existing.map((c) => c.chunkId));
          const merged = [...existing];
          for (const item of event.citations) {
            if (!seen.has(item.chunkId)) {
              seen.add(item.chunkId);
              merged.push(item);
            }
          }
          return { ...msg, citations: merged };
        }),
      };
    }
    case 'tool_call_start': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      const trace: EditorAgentToolCallTrace = {
        callId: event.callId,
        toolName: event.toolName,
        riskTier: event.riskTier,
        status: 'running',
        summary: event.argsSummary,
        startedAt: new Date().toISOString(),
      };
      return {
        activeSessionId: event.sessionId,
        activeStreamId: event.streamId,
        streaming: true,
        runningStageLabel: `正在执行 ${event.toolName}…`,
        messages: base.map((msg) =>
          msg.messageId === event.messageId
            ? {
                ...msg,
                toolCalls: [
                  ...(msg.toolCalls ?? []).filter((item) => item.callId !== event.callId),
                  trace,
                ],
              }
            : msg,
        ),
      };
    }
    case 'tool_call_result': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      return {
        messages: base.map((msg) =>
          msg.messageId === event.messageId
            ? {
                ...msg,
                toolCalls: (msg.toolCalls ?? []).map((item) =>
                  item.callId === event.callId
                    ? {
                        ...item,
                        status: event.ok ? 'completed' : 'failed',
                        summary: event.summary,
                        finishedAt: new Date().toISOString(),
                      }
                    : item,
                ),
              }
            : msg,
        ),
      };
    }
    case 'ui_card': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      const incomingCard = event.card;
      const incomingConfirmationId =
        incomingCard.cardType === 'action_confirmation'
          ? incomingCard.confirmationId
          : null;
      return {
        messages: base.map((msg) => {
          if (msg.messageId !== event.messageId) return msg;
          const existingCards = msg.uiCards ?? [];
          const isDuplicateConfirmation =
            incomingConfirmationId !== null &&
            existingCards.some(
              (c) =>
                c.cardType === 'action_confirmation' &&
                c.confirmationId === incomingConfirmationId,
            );
          if (isDuplicateConfirmation) return msg;
          return {
            ...msg,
            uiCards: [...existingCards, incomingCard],
          };
        }),
      };
    }
    case 'done': {
      const hasMsg = state.messages.some((item) => item.messageId === event.messageId);
      const nextMessages = hasMsg
        ? state.messages.map((msg) => {
            if (msg.messageId !== event.messageId) return msg;
            return {
              ...msg,
              ...event.message,
              reasoningContent: event.message.reasoningContent || msg.reasoningContent,
              citations: event.message.citations?.length
                ? event.message.citations
                : msg.citations,
              toolCalls: event.message.toolCalls?.length
                ? event.message.toolCalls
                : msg.toolCalls,
              uiCards: event.message.uiCards?.length ? event.message.uiCards : msg.uiCards,
            };
          })
        : [...state.messages, event.message];
      return {
        activeSessionId: event.sessionId,
        messages: nextMessages,
        activeStreamId: null,
        streaming: false,
        runningStageLabel: null,
        unreadCount: drawerOpen ? 0 : state.unreadCount + 1,
      };
    }
    case 'error': {
      const base = ensureAssistantMessage(state.messages, event.messageId);
      return {
        messages: base.map((msg) =>
          msg.messageId === event.messageId
            ? {
                ...msg,
                errorMessage: event.errorMessage,
                content:
                  msg.content ||
                  `请求未完成（${event.errorCode}）：${event.errorMessage}`,
              }
            : msg,
        ),
        activeStreamId: null,
        streaming: false,
        runningStageLabel: null,
        lastError: event.errorMessage,
      };
    }
  }
}

export type PreviewConfirmableCard =
  | WorkbenchAuthoringPreviewCardPayload
  | LayoutArrayPreviewCardPayload
  | TwinWiringPreviewCardPayload
  | GisSetupPreviewCardPayload
  | CinematicsPatrolPreviewCardPayload;

export interface EditorAgentStoreState extends AgentStreamReductionSlice {
  displayMode: AgentDisplayMode;
  drawerWidth: number;
  dockedWidth: number;
  floatingPos: { x: number; y: number };
  floatingSize: { width: number; height: number };
  panelMaximized: boolean;
  sessions: EditorAgentSessionSummary[];
  sessionListOpen: boolean;
  composerDraft: string;
  attachViewportScreenshot: boolean;
  modelConfig: EditorAgentModelConfigSnapshot | null;
  modelConfigDialogOpen: boolean;
  knowledgeDialogOpen: boolean;
  pendingCadRegionModelPrompt: CadRegionPlacementTriggerEvent | null;
  confirmationStates: Record<string, LocalConfirmationViewState>;
  confirmationErrors: Record<string, string>;

  setDisplayMode: (mode: AgentDisplayMode) => void;
  setDrawerWidth: (width: number) => void;
  setDockedWidth: (width: number) => void;
  setFloatingPos: (pos: { x: number; y: number }) => void;
  setFloatingSize: (size: { width: number; height: number }) => void;
  setFloatingRect: (rect: AgentFloatingRect) => void;
  setPanelMaximized: (maximized: boolean) => void;
  resetPanelSize: () => void;
  setSessionListOpen: (open: boolean) => void;
  setComposerDraft: (draft: string) => void;
  setAttachViewportScreenshot: (attach: boolean) => void;
  setModelConfig: (config: EditorAgentModelConfigSnapshot | null) => void;
  setModelConfigDialogOpen: (open: boolean) => void;
  setKnowledgeDialogOpen: (open: boolean) => void;
  openCadRegionModelPrompt: (event: CadRegionPlacementTriggerEvent) => void;
  closeCadRegionModelPrompt: () => void;
  clearUnread: () => void;
  clearError: () => void;

  bootstrapWorkspace: (api?: EditorAgentApi | null) => Promise<void>;
  refreshSessions: (api?: EditorAgentApi | null) => Promise<void>;
  selectSession: (sessionId: string, api?: EditorAgentApi | null) => Promise<void>;
  createNewSession: (title?: string, api?: EditorAgentApi | null) => Promise<string | null>;
  deleteSession: (sessionId: string, api?: EditorAgentApi | null) => Promise<void>;

  handleStreamEvent: (event: EditorAgentStreamEvent) => void;
  sendPrompt: (
    prompt: string,
    sceneContext?: EditorAgentSceneContextSummary,
    api?: EditorAgentApi | null,
  ) => Promise<void>;
  runQuickWorkflow: (
    workflowId: EditorAgentCopilotWorkflowId,
    promptLabel: string,
    params?: Record<string, unknown>,
    sceneContext?: EditorAgentSceneContextSummary,
    api?: EditorAgentApi | null,
  ) => Promise<void>;
  cancelActiveStream: (api?: EditorAgentApi | null) => Promise<void>;

  updateCadPlanCardInMessages: (
    planId: string,
    nextCard: CadEnvPlanCardPayload,
    api?: EditorAgentApi | null,
  ) => void;
  updateCadAlignmentCardInMessages: (
    previewId: string,
    nextCard: CadAlignmentPreviewCardPayload,
    api?: EditorAgentApi | null,
  ) => void;
  updateCadEquipmentPlacementCardInMessages: (
    planId: string,
    nextCard: CadEquipmentPlacementPlanCardPayload,
    api?: EditorAgentApi | null,
  ) => void;

  issueCardConfirmation: (
    request: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> & {
      supersedeConfirmToken?: string | null;
      sourcePreviewId?: string | null;
    },
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;
  issueConfirmationForCadPlan: (
    card: CadEnvPlanCardPayload,
    sceneSessionId?: string | null,
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;
  issueConfirmationForCadAlignment: (
    card: CadAlignmentPreviewCardPayload,
    sceneSessionId?: string | null,
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;
  issueConfirmationForCadEquipmentPlacement: (
    card: CadEquipmentPlacementPlanCardPayload,
    sceneSessionId?: string | null,
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;
  issueConfirmationForParametricPreview: (
    card: ParametricAdjustmentPreviewCardPayload,
    sceneSessionId?: string | null,
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;
  issueConfirmationForPreviewCard: (
    card: PreviewConfirmableCard,
    sceneSessionId?: string | null,
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;
  issueConfirmationForSafeAction: (
    action: OptimizationSafeActionDescriptor,
    sceneSessionId?: string | null,
    api?: EditorAgentApi | null,
  ) => Promise<ActionConfirmationCardPayload | null>;

  confirmAndExecute: (
    card: Pick<
      ActionConfirmationCardPayload,
      'confirmationId' | 'confirmToken' | 'toolName' | 'title' | 'sceneSessionId'
    >,
    api?: EditorAgentApi | null,
  ) => Promise<ExecutionResultCardPayload | null>;
  cancelConfirmationCard: (
    card: Pick<ActionConfirmationCardPayload, 'confirmationId' | 'confirmToken'>,
    api?: EditorAgentApi | null,
  ) => Promise<void>;
}

const DISPLAY_MODE_STORAGE_KEY = 'zending-editor-agent-display-mode';
const PANEL_GEOMETRY_STORAGE_KEY = 'zending-editor-agent-panel-geometry-v1';

interface PersistedPanelGeometry {
  drawerWidth: number;
  dockedWidth: number;
  floatingPos: { x: number; y: number };
  floatingSize: { width: number; height: number };
}

function readInitialDisplayMode(): AgentDisplayMode {
  if (typeof window === 'undefined') return 'drawer';
  try {
    const raw = window.localStorage.getItem(DISPLAY_MODE_STORAGE_KEY);
    if (raw === 'drawer' || raw === 'docked' || raw === 'floating') return raw;
  } catch {
    // 忽略本地存储读取异常
  }
  return 'drawer';
}

function readInitialPanelGeometry(): PersistedPanelGeometry {
  const defaults: PersistedPanelGeometry = {
    drawerWidth: AGENT_DRAWER_DEFAULT_WIDTH,
    dockedWidth: AGENT_DOCKED_DEFAULT_WIDTH,
    floatingPos: { x: 80, y: 72 },
    floatingSize: { ...AGENT_FLOATING_DEFAULT_SIZE },
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(PANEL_GEOMETRY_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedPanelGeometry>;
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const drawerWidth = clampSidePanelWidth(
      typeof parsed.drawerWidth === 'number' ? parsed.drawerWidth : defaults.drawerWidth,
      'drawer',
      vw,
    );
    const dockedWidth = clampSidePanelWidth(
      typeof parsed.dockedWidth === 'number' ? parsed.dockedWidth : defaults.dockedWidth,
      'docked',
      vw,
    );
    const clampedFloating = clampFloatingWindowRect(
      {
        x: typeof parsed.floatingPos?.x === 'number' ? parsed.floatingPos.x : defaults.floatingPos.x,
        y: typeof parsed.floatingPos?.y === 'number' ? parsed.floatingPos.y : defaults.floatingPos.y,
        width:
          typeof parsed.floatingSize?.width === 'number'
            ? parsed.floatingSize.width
            : defaults.floatingSize.width,
        height:
          typeof parsed.floatingSize?.height === 'number'
            ? parsed.floatingSize.height
            : defaults.floatingSize.height,
      },
      vw,
      vh,
    );
    return {
      drawerWidth,
      dockedWidth,
      floatingPos: { x: clampedFloating.x, y: clampedFloating.y },
      floatingSize: { width: clampedFloating.width, height: clampedFloating.height },
    };
  } catch {
    return defaults;
  }
}

function persistPanelGeometry(state: Pick<
  EditorAgentStoreState,
  'drawerWidth' | 'dockedWidth' | 'floatingPos' | 'floatingSize'
>): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PersistedPanelGeometry = {
      drawerWidth: state.drawerWidth,
      dockedWidth: state.dockedWidth,
      floatingPos: state.floatingPos,
      floatingSize: state.floatingSize,
    };
    window.localStorage.setItem(PANEL_GEOMETRY_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 忽略存储限制
  }
}

const initialGeometry = readInitialPanelGeometry();

export const useEditorAgentStore = create<EditorAgentStoreState>((set, get) => ({
  displayMode: readInitialDisplayMode(),
  drawerWidth: initialGeometry.drawerWidth,
  dockedWidth: initialGeometry.dockedWidth,
  floatingPos: initialGeometry.floatingPos,
  floatingSize: initialGeometry.floatingSize,
  panelMaximized: false,
  sessions: [],
  activeSessionId: null,
  messages: [],
  sessionListOpen: false,
  composerDraft: '',
  attachViewportScreenshot: false,
  activeStreamId: null,
  streaming: false,
  runningStageLabel: null,
  unreadCount: 0,
  lastError: null,
  modelConfig: null,
  modelConfigDialogOpen: false,
  knowledgeDialogOpen: false,
  pendingCadRegionModelPrompt: null,
  confirmationStates: {},
  confirmationErrors: {},

  setDisplayMode: (displayMode) => {
    set({ displayMode, panelMaximized: false });
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(DISPLAY_MODE_STORAGE_KEY, displayMode);
      } catch {
        // 忽略存储限制
      }
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  },
  setDrawerWidth: (width) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440;
    const drawerWidth = clampSidePanelWidth(width, 'drawer', vw);
    set({ drawerWidth, panelMaximized: false });
    persistPanelGeometry({ ...get(), drawerWidth });
  },
  setDockedWidth: (width) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440;
    const dockedWidth = clampSidePanelWidth(width, 'docked', vw);
    set({ dockedWidth, panelMaximized: false });
    persistPanelGeometry({ ...get(), dockedWidth });
  },
  setFloatingPos: (floatingPos) => {
    set({ floatingPos });
    persistPanelGeometry({ ...get(), floatingPos });
  },
  setFloatingSize: (floatingSize) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight || 900 : 900;
    const clamped = clampFloatingWindowRect(
      { ...get().floatingPos, ...floatingSize },
      vw,
      vh,
    );
    const nextPos = { x: clamped.x, y: clamped.y };
    const nextSize = { width: clamped.width, height: clamped.height };
    set({ floatingPos: nextPos, floatingSize: nextSize, panelMaximized: false });
    persistPanelGeometry({ ...get(), floatingPos: nextPos, floatingSize: nextSize });
  },
  setFloatingRect: (rect) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440;
    const vh = typeof window !== 'undefined' ? window.innerHeight || 900 : 900;
    const clamped = clampFloatingWindowRect(rect, vw, vh);
    const floatingPos = { x: clamped.x, y: clamped.y };
    const floatingSize = { width: clamped.width, height: clamped.height };
    set({ floatingPos, floatingSize, panelMaximized: false });
    persistPanelGeometry({ ...get(), floatingPos, floatingSize });
  },
  setPanelMaximized: (panelMaximized) => {
    set({ panelMaximized });
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  },
  resetPanelSize: () => {
    const next = {
      drawerWidth: AGENT_DRAWER_DEFAULT_WIDTH,
      dockedWidth: AGENT_DOCKED_DEFAULT_WIDTH,
      floatingSize: { ...AGENT_FLOATING_DEFAULT_SIZE },
      panelMaximized: false,
    };
    set(next);
    persistPanelGeometry({ ...get(), ...next });
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new Event('resize'));
      });
    }
  },
  setSessionListOpen: (sessionListOpen) => set({ sessionListOpen }),
  setComposerDraft: (composerDraft) => set({ composerDraft }),
  setAttachViewportScreenshot: (attachViewportScreenshot) => set({ attachViewportScreenshot }),
  setModelConfig: (modelConfig) => set({ modelConfig }),
  setModelConfigDialogOpen: (modelConfigDialogOpen) => set({ modelConfigDialogOpen }),
  setKnowledgeDialogOpen: (knowledgeDialogOpen) => set({ knowledgeDialogOpen }),
  openCadRegionModelPrompt: (pendingCadRegionModelPrompt) =>
    set({ pendingCadRegionModelPrompt }),
  closeCadRegionModelPrompt: () => set({ pendingCadRegionModelPrompt: null }),
  clearUnread: () => set({ unreadCount: 0 }),
  clearError: () => set({ lastError: null }),

  bootstrapWorkspace: async (explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) return;
    try {
      const [config, sessions] = await Promise.all([
        api.getModelConfig().catch(() => null),
        api.listSessions().catch(() => [] as EditorAgentSessionSummary[]),
      ]);
      set({ modelConfig: config, sessions });
      const currentActive = get().activeSessionId;
      const targetId =
        currentActive && sessions.some((s) => s.sessionId === currentActive)
          ? currentActive
          : sessions[0]?.sessionId ?? null;
      if (targetId) {
        const detail = await api.getSession({ sessionId: targetId }).catch(() => null);
        if (detail) {
          set({ activeSessionId: detail.sessionId, messages: detail.messages });
        }
      }
    } catch (error) {
      set({ lastError: extractAgentIpcErrorMessage(error) });
    }
  },

  refreshSessions: async (explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) return;
    try {
      const sessions = await api.listSessions();
      set({ sessions });
    } catch {
      // 静默忽略会话列表刷新异常
    }
  },

  selectSession: async (sessionId, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) {
      set({ activeSessionId: sessionId, sessionListOpen: false });
      return;
    }
    try {
      const detail = await api.getSession({ sessionId });
      if (detail) {
        set({
          activeSessionId: detail.sessionId,
          messages: detail.messages,
          sessionListOpen: false,
          lastError: null,
        });
      }
    } catch (error) {
      set({ lastError: extractAgentIpcErrorMessage(error, '读取历史对话失败。') });
    }
  },

  createNewSession: async (title, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) {
      const localId = createId('agent_session');
      const now = new Date().toISOString();
      const summary: EditorAgentSessionSummary = {
        sessionId: localId,
        title: title || '新建智能体会话',
        createdAt: now,
        updatedAt: now,
        messageCount: 0,
      };
      set((state) => ({
        sessions: [summary, ...state.sessions],
        activeSessionId: localId,
        messages: [],
        sessionListOpen: false,
        lastError: null,
      }));
      return localId;
    }
    try {
      const created = await api.createSession({ title });
      set((state) => ({
        sessions: [
          created,
          ...state.sessions.filter((item) => item.sessionId !== created.sessionId),
        ],
        activeSessionId: created.sessionId,
        messages: created.messages ?? [],
        sessionListOpen: false,
        lastError: null,
      }));
      return created.sessionId;
    } catch (error) {
      set({ lastError: extractAgentIpcErrorMessage(error, '创建新会话失败。') });
      return null;
    }
  },

  deleteSession: async (sessionId, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (api) {
      await api.deleteSession({ sessionId }).catch(() => false);
    }
    const remaining = get().sessions.filter((s) => s.sessionId !== sessionId);
    const deletingActive = get().activeSessionId === sessionId;
    set({
      sessions: remaining,
      ...(deletingActive
        ? {
            activeSessionId: remaining[0]?.sessionId ?? null,
            messages: [],
          }
        : {}),
    });
    if (deletingActive && remaining[0] && api) {
      await get().selectSession(remaining[0].sessionId, api);
    }
  },

  handleStreamEvent: (event) => {
    const drawerOpen = useAgentLicenseLiteStore.getState().drawerOpen;
    set((state) => reduceAgentStreamEvent(state, event, drawerOpen));
    if (event.type === 'done') {
      void get().refreshSessions();
    }
  },

  sendPrompt: async (rawPrompt, sceneContext, explicitApi) => {
    const prompt = rawPrompt.trim();
    if (!prompt || get().streaming) return;
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) {
      set({ lastError: '当前运行环境未连接 Electron 智能体主进程服务。' });
      return;
    }

    let sessionId = get().activeSessionId;
    if (!sessionId) {
      sessionId = await get().createNewSession(prompt.slice(0, 24), api);
    }

    const shouldCaptureViewport = get().attachViewportScreenshot;
    let viewportImageDataUrl: string | null = null;
    if (shouldCaptureViewport) {
      const captured = await getSceneViewportDiagnosticBridge()
        ?.captureViewportScreenshot?.({ maxEdgePx: 1024, quality: 0.82 })
        .catch(() => null);
      viewportImageDataUrl = captured?.dataUrl ?? null;
    }

    const now = new Date().toISOString();
    const userMsg: EditorAgentChatMessage = {
      messageId: createId('agent_user_msg'),
      sessionId: sessionId ?? 'pending',
      role: 'user',
      content: prompt,
      ...(viewportImageDataUrl ? { attachedViewportImageDataUrl: viewportImageDataUrl } : {}),
      createdAt: now,
    };

    set((state) => ({
      composerDraft: '',
      attachViewportScreenshot: false,
      lastError: null,
      streaming: true,
      runningStageLabel: viewportImageDataUrl ? '正在结合视口截图思考…' : '正在思考…',
      messages: [...state.messages, userMsg],
    }));

    try {
      const res = await api.sendChatStream({
        sessionId,
        prompt,
        sceneContext,
        projectScopeId: sceneContext?.sceneId ?? null,
        viewportImageDataUrl,
      });
      if (!res.ok) {
        set({
          streaming: false,
          runningStageLabel: null,
          lastError: res.errorMessage ?? '发送智能体消息失败。',
        });
        return;
      }
      set((state) => {
        const hasPlaceholder = state.messages.some(
          (m) => m.messageId === res.assistantMessageId,
        );
        return {
          activeSessionId: res.sessionId,
          activeStreamId: res.streamId,
          messages: hasPlaceholder
            ? state.messages
            : [
                ...state.messages,
                {
                  messageId: res.assistantMessageId,
                  sessionId: res.sessionId,
                  role: 'assistant',
                  content: '',
                  toolCalls: [],
                  uiCards: [],
                  createdAt: new Date().toISOString(),
                },
              ],
        };
      });
    } catch (error) {
      set({
        streaming: false,
        runningStageLabel: null,
        lastError: extractAgentIpcErrorMessage(error, '智能体对话请求失败。'),
      });
    }
  },

  runQuickWorkflow: async (workflowId, promptLabel, params, sceneContext, explicitApi) => {
    if (get().streaming) return;
    const api = explicitApi ?? getWindowEditorAgentApi();

    let sessionId = get().activeSessionId;
    if (!sessionId) {
      sessionId = await get().createNewSession(promptLabel.slice(0, 24), api);
    }
    const effectiveSessionId = sessionId ?? createId('agent_session');
    const now = new Date().toISOString();
    const userMsg: EditorAgentChatMessage = {
      messageId: createId('agent_user_msg'),
      sessionId: effectiveSessionId,
      role: 'user',
      content: promptLabel,
      createdAt: now,
    };

    set((state) => ({
      activeSessionId: effectiveSessionId,
      lastError: null,
      streaming: true,
      runningStageLabel: '正在执行场景副驾驶工作流…',
      messages: [...state.messages, userMsg],
    }));

    if (api) {
      try {
        const res = await api.runCopilotWorkflow({
          sessionId: effectiveSessionId,
          workflowId,
          params,
          sceneContext,
        });
        if (res.ok) {
          set((state) => {
            const exists = state.messages.some(
              (m) => m.messageId === res.assistantMessageId,
            );
            return {
              activeSessionId: res.sessionId,
              activeStreamId: res.streamId,
              messages: exists
                ? state.messages
                : [
                    ...state.messages,
                    {
                      messageId: res.assistantMessageId,
                      sessionId: res.sessionId,
                      role: 'assistant',
                      content: '',
                      toolCalls: [],
                      uiCards: [],
                      createdAt: new Date().toISOString(),
                    },
                  ],
            };
          });
          return;
        }
        if (!registeredLocalWorkflowRunner) {
          set({
            streaming: false,
            runningStageLabel: null,
            lastError: res.errorMessage ?? '启动智能副驾驶工作流失败。',
          });
          return;
        }
      } catch (error) {
        if (!registeredLocalWorkflowRunner) {
          set({
            streaming: false,
            runningStageLabel: null,
            lastError: extractAgentIpcErrorMessage(error, '启动智能副驾驶工作流失败。'),
          });
          return;
        }
      }
    }

    if (registeredLocalWorkflowRunner) {
      try {
        const fallbackResult = await registeredLocalWorkflowRunner({
          workflowId,
          params,
          sessionId: effectiveSessionId,
        });
        const cards = [...fallbackResult.uiCards];
        if (fallbackResult.pendingConfirmation && api) {
          const issued = await api.issueConfirmation({
            sessionId: effectiveSessionId,
            ...fallbackResult.pendingConfirmation,
          });
          if (issued.ok && issued.card) {
            cards.push(issued.card);
          }
        }
        const assistantMsg: EditorAgentChatMessage = {
          messageId: createId('agent_assistant_msg'),
          sessionId: effectiveSessionId,
          role: 'assistant',
          content: fallbackResult.content,
          uiCards: cards,
          createdAt: new Date().toISOString(),
        };
        set((state) => ({
          streaming: false,
          activeStreamId: null,
          runningStageLabel: null,
          messages: [...state.messages, assistantMsg],
        }));
      } catch (error) {
        set({
          streaming: false,
          activeStreamId: null,
          runningStageLabel: null,
          lastError: extractAgentIpcErrorMessage(error, '本地副驾驶诊断执行失败。'),
        });
      }
    } else {
      set({
        streaming: false,
        runningStageLabel: null,
        lastError: '当前运行环境未连接 Electron 智能体主进程服务。',
      });
    }
  },

  cancelActiveStream: async (explicitApi) => {
    const streamId = get().activeStreamId;
    const api = explicitApi ?? getWindowEditorAgentApi();
    set({ streaming: false, activeStreamId: null, runningStageLabel: null });
    if (streamId && api) {
      await api.cancelChatStream({ streamId }).catch(() => false);
    }
  },

  updateCadPlanCardInMessages: (planId, nextCard, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    const tokensToCancel = new Set<string>();
    const confirmationIdsToCancel = new Set<string>();

    set((state) => {
      const nextMessages = state.messages.map((msg) => {
        const hasTargetCadCard = (msg.uiCards ?? []).some(
          (c) => c.cardType === 'cad_env_plan' && c.planId === planId,
        );
        if (!hasTargetCadCard) return msg;

        for (const c of msg.uiCards ?? []) {
          if (c.cardType === 'cad_env_plan' && c.planId === planId && c.confirmToken) {
            tokensToCancel.add(c.confirmToken);
          }
          if (
            c.cardType === 'action_confirmation' &&
            c.toolName === 'apply_cad_environment_plan' &&
            c.status === 'PENDING' &&
            state.confirmationStates[c.confirmationId] !== 'CONFIRMED'
          ) {
            if (c.confirmToken) tokensToCancel.add(c.confirmToken);
            confirmationIdsToCancel.add(c.confirmationId);
          }
        }

        return {
          ...msg,
          uiCards: msg.uiCards?.map((c) => {
            if (c.cardType === 'cad_env_plan' && c.planId === planId) {
              return { ...nextCard, confirmToken: null, confirmationExpiresAt: null };
            }
            if (
              c.cardType === 'action_confirmation' &&
              (confirmationIdsToCancel.has(c.confirmationId) ||
                (c.confirmToken && tokensToCancel.has(c.confirmToken)))
            ) {
              return { ...c, status: 'CANCELLED' as const };
            }
            return c;
          }),
        };
      });

      const nextConfirmationStates = { ...state.confirmationStates };
      for (const cid of confirmationIdsToCancel) {
        nextConfirmationStates[cid] = 'CANCELLED';
      }

      return {
        messages: nextMessages,
        confirmationStates: nextConfirmationStates,
      };
    });

    if (api && tokensToCancel.size > 0) {
      for (const tok of tokensToCancel) {
        void api.cancelConfirmation({ confirmToken: tok }).catch(() => null);
      }
    }
  },

  updateCadAlignmentCardInMessages: (previewId, nextCard, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    const tokensToCancel = new Set<string>();
    const confirmationIdsToCancel = new Set<string>();

    set((state) => {
      const nextMessages = state.messages.map((msg) => {
        const hasTarget = (msg.uiCards ?? []).some(
          (c) => c.cardType === 'cad_alignment_preview' && c.previewId === previewId,
        );
        if (!hasTarget) return msg;

        for (const c of msg.uiCards ?? []) {
          if (
            c.cardType === 'cad_alignment_preview' &&
            c.previewId === previewId &&
            c.confirmToken
          ) {
            tokensToCancel.add(c.confirmToken);
          }
          if (
            c.cardType === 'action_confirmation' &&
            c.toolName === 'apply_align_models_to_cad' &&
            c.status === 'PENDING' &&
            state.confirmationStates[c.confirmationId] !== 'CONFIRMED'
          ) {
            if (c.confirmToken) tokensToCancel.add(c.confirmToken);
            confirmationIdsToCancel.add(c.confirmationId);
          }
        }

        return {
          ...msg,
          uiCards: msg.uiCards?.map((c) => {
            if (c.cardType === 'cad_alignment_preview' && c.previewId === previewId) {
              return { ...nextCard, confirmToken: null, confirmationExpiresAt: null };
            }
            if (
              c.cardType === 'action_confirmation' &&
              (confirmationIdsToCancel.has(c.confirmationId) ||
                (c.confirmToken && tokensToCancel.has(c.confirmToken)))
            ) {
              return { ...c, status: 'CANCELLED' as const };
            }
            return c;
          }),
        };
      });

      const nextConfirmationStates = { ...state.confirmationStates };
      for (const cid of confirmationIdsToCancel) {
        nextConfirmationStates[cid] = 'CANCELLED';
      }
      return { messages: nextMessages, confirmationStates: nextConfirmationStates };
    });

    if (api && tokensToCancel.size > 0) {
      for (const tok of tokensToCancel) {
        void api.cancelConfirmation({ confirmToken: tok }).catch(() => null);
      }
    }
  },

  updateCadEquipmentPlacementCardInMessages: (planId, nextCard, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    const tokensToCancel = new Set<string>();
    const confirmationIdsToCancel = new Set<string>();

    set((state) => {
      const nextMessages = state.messages.map((msg) => {
        const hasTarget = (msg.uiCards ?? []).some(
          (c) => c.cardType === 'cad_equipment_placement_plan' && c.planId === planId,
        );
        if (!hasTarget) return msg;

        for (const c of msg.uiCards ?? []) {
          if (
            c.cardType === 'cad_equipment_placement_plan' &&
            c.planId === planId &&
            c.confirmToken
          ) {
            tokensToCancel.add(c.confirmToken);
          }
          if (
            c.cardType === 'action_confirmation' &&
            c.toolName === 'apply_cad_equipment_placement' &&
            c.status === 'PENDING' &&
            state.confirmationStates[c.confirmationId] !== 'CONFIRMED'
          ) {
            if (c.confirmToken) tokensToCancel.add(c.confirmToken);
            confirmationIdsToCancel.add(c.confirmationId);
          }
        }

        return {
          ...msg,
          uiCards: msg.uiCards?.map((c) => {
            if (c.cardType === 'cad_equipment_placement_plan' && c.planId === planId) {
              return { ...nextCard, confirmToken: null, confirmationExpiresAt: null };
            }
            if (
              c.cardType === 'action_confirmation' &&
              (confirmationIdsToCancel.has(c.confirmationId) ||
                (c.confirmToken && tokensToCancel.has(c.confirmToken)))
            ) {
              return { ...c, status: 'CANCELLED' as const };
            }
            return c;
          }),
        };
      });

      const nextConfirmationStates = { ...state.confirmationStates };
      for (const cid of confirmationIdsToCancel) {
        nextConfirmationStates[cid] = 'CANCELLED';
      }
      return { messages: nextMessages, confirmationStates: nextConfirmationStates };
    });

    if (api && tokensToCancel.size > 0) {
      for (const tok of tokensToCancel) {
        void api.cancelConfirmation({ confirmToken: tok }).catch(() => null);
      }
    }
  },

  issueCardConfirmation: async (request, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) {
      set({ lastError: '签发 L2 确认单需要在 Electron 桌面环境中使用。' });
      return null;
    }
    try {
      const { supersedeConfirmToken, sourcePreviewId, ...issuePayload } = request;
      const sessionId = get().activeSessionId;
      const result = await api.issueConfirmation({
        sessionId,
        ...issuePayload,
      });
      if (!result.ok || !result.card) {
        set({
          lastError: result.errorMessage ?? '生成受控写操作确认单失败，请检查智能体写权限功能包或配额上限。',
        });
        return null;
      }
      const confirmCard = result.card;
      const supersededTokens = new Set<string>();
      if (supersedeConfirmToken) {
        supersededTokens.add(supersedeConfirmToken);
      }

      set((state) => {
        // 优先定位源预览卡所在的消息，避免跨轮对话后挂错消息；找不到则挂在最后一条 assistant 消息
        let targetIdx = -1;
        for (let i = state.messages.length - 1; i >= 0; i -= 1) {
          const msg = state.messages[i];
          if (msg.role !== 'assistant' || !msg.uiCards) continue;
          const matchesPreview = msg.uiCards.some((c) => {
            if (supersedeConfirmToken && 'confirmToken' in c && c.confirmToken === supersedeConfirmToken) {
              return true;
            }
            if (!sourcePreviewId) return false;
            return (
              ('planId' in c && c.planId === sourcePreviewId) ||
              ('previewId' in c && c.previewId === sourcePreviewId)
            );
          });
          if (matchesPreview) {
            targetIdx = i;
            break;
          }
        }
        if (targetIdx < 0) {
          const lastIdx = state.messages.length - 1;
          if (lastIdx >= 0 && state.messages[lastIdx].role === 'assistant') {
            targetIdx = lastIdx;
          }
        }

        const nextConfirmationStates = {
          ...state.confirmationStates,
          [confirmCard.confirmationId]: 'PENDING' as const,
        };

        if (targetIdx >= 0) {
          const updated = [...state.messages];
          const target = updated[targetIdx];
          const nextCards = (target.uiCards ?? []).map((c) => {
            if (
              c.cardType === 'action_confirmation' &&
              c.confirmationId !== confirmCard.confirmationId &&
              c.toolName === confirmCard.toolName &&
              c.status === 'PENDING' &&
              state.confirmationStates[c.confirmationId] !== 'CONFIRMED'
            ) {
              if (c.confirmToken) supersededTokens.add(c.confirmToken);
              nextConfirmationStates[c.confirmationId] = 'CANCELLED';
              return { ...c, status: 'CANCELLED' as const };
            }
            if (
              sourcePreviewId &&
              (('planId' in c && c.planId === sourcePreviewId) ||
                ('previewId' in c && c.previewId === sourcePreviewId))
            ) {
              return {
                ...c,
                confirmToken: confirmCard.confirmToken,
                confirmationExpiresAt: confirmCard.expiresAt,
              };
            }
            return c;
          });
          const alreadyHas = nextCards.some(
            (c) =>
              c.cardType === 'action_confirmation' &&
              c.confirmationId === confirmCard.confirmationId,
          );
          if (!alreadyHas) {
            nextCards.push(confirmCard);
          }
          updated[targetIdx] = {
            ...target,
            uiCards: nextCards,
          };
          return {
            messages: updated,
            confirmationStates: nextConfirmationStates,
            lastError: null,
          };
        }

        const msg: EditorAgentChatMessage = {
          messageId: createId('agent_confirm_msg'),
          sessionId: sessionId ?? 'local',
          role: 'assistant',
          content: '已为您生成受控写操作确认单，核对无误后点击「确认执行」即可应用（支持 Ctrl+Z 一步撤销）：',
          uiCards: [confirmCard],
          createdAt: new Date().toISOString(),
        };
        return {
          messages: [...state.messages, msg],
          confirmationStates: nextConfirmationStates,
          lastError: null,
        };
      });

      for (const oldTok of supersededTokens) {
        if (oldTok && oldTok !== confirmCard.confirmToken) {
          void api.cancelConfirmation({ confirmToken: oldTok }).catch(() => null);
        }
      }
      return confirmCard;
    } catch (error) {
      set({ lastError: extractAgentIpcErrorMessage(error, '签发受控写操作确认单失败。') });
      return null;
    }
  },

  issueConfirmationForCadPlan: async (card, sceneSessionId, explicitApi) => {
    const requiredFeatures: EditorAgentFeatureCode[] = ['agent.tools.write', 'agent.cad.build'];
    return get().issueCardConfirmation(
      {
        supersedeConfirmToken: card.confirmToken ?? null,
        sourcePreviewId: card.planId,
        sceneSessionId: sceneSessionId ?? null,
        entityImpactCount: card.counts.totalEntities,
        toolName: 'apply_cad_environment_plan',
        title: `按 CAD 方案搭建三维环境（${card.drawingName}）`,
        summary: `将在场景中创建「CAD环境搭建_${card.drawingName}」层级组及约 ${card.counts.totalEntities} 个米制三维对象（宽 ${card.boundsMeters.width.toFixed(2)}m × 深 ${card.boundsMeters.depth.toFixed(2)}m）。`,
        requiredFeatures,
        frozenArgs: {
          planId: card.planId,
          cadEntityId: card.cadEntityId ?? null,
          drawingName: card.drawingName,
          plan: card.frozenPlan ?? card,
        },
        previewItems: [
          { label: '图纸与比例', value: `${card.drawingName}（${card.sourceUnitName} → m，×${card.unitScaleToMeters}）` },
          { label: '空间尺寸 (m)', value: `${card.boundsMeters.width.toFixed(2)} × ${card.boundsMeters.depth.toFixed(2)} × ${card.boundsMeters.height.toFixed(2)} m` },
          {
            label: '预计生成实体',
            value: `${card.counts.totalEntities} 个（地面 ${card.counts.floors} / 墙体 ${card.counts.walls} / 立柱 ${card.counts.columns} / 货架 ${card.counts.racks} / 通道 ${card.counts.conveyors}${card.counts.agvSpawners ? ` / AGV路网 ${card.counts.agvSpawners}` : ''}${card.counts.securityFences ? ` / 光墙 ${card.counts.securityFences}` : ''}）`,
          },
        ],
        undoHint: '执行后作为单个原子命令写入 CommandHistory，按 Ctrl+Z 可一键完整撤销全部生成的 CAD 环境对象。',
      },
      explicitApi,
    );
  },

  issueConfirmationForCadAlignment: async (card, sceneSessionId, explicitApi) => {
    if (!card.frozenPlan || card.items.length === 0) {
      set({ lastError: '当前对齐方案无可执行的实体变更项。' });
      return null;
    }
    return get().issueCardConfirmation(
      {
        supersedeConfirmToken: card.confirmToken ?? null,
        sourcePreviewId: card.previewId,
        sceneSessionId: sceneSessionId ?? null,
        entityImpactCount: card.items.length,
        toolName: 'apply_align_models_to_cad',
        title: `确认执行模型 ↔ CAD 对齐（${card.drawingName}）`,
        summary: card.summary,
        requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
        frozenArgs: { frozenPlan: card.frozenPlan },
        previewItems: [
          { label: '目标图纸', value: card.drawingName },
          { label: '对齐实体数', value: `${card.items.length} 个` },
          { label: '平均位移', value: `${card.metrics.avgShiftMeters.toFixed(2)} m` },
          ...(card.metrics.parametricAdjustedCount > 0
            ? [{ label: '联动参数拟合', value: `${card.metrics.parametricAdjustedCount} 台` }]
            : []),
        ],
        undoHint: '按 Ctrl+Z 可一步完整恢复对齐前坐标、旋转与参数。',
      },
      explicitApi,
    );
  },

  issueConfirmationForCadEquipmentPlacement: async (card, sceneSessionId, explicitApi) => {
    const totalCount = card.counts.totalPlannedModels + card.counts.totalPlannedPlaceholders;
    if (!card.frozenPlan || totalCount === 0) {
      set({ lastError: '当前摆放方案无可创建的设备实体，请先在卡片中为未匹配设备组选择模型或切换占位体块后刷新。' });
      return null;
    }
    const frozenRecord = card.frozenPlan as {
      rootFolderName?: string;
      preferredAssetName?: string | null;
      regionBounds?: {
        minX: number;
        maxX: number;
        minZ: number;
        maxZ: number;
        widthMeters: number;
        depthMeters: number;
      } | null;
    };
    const regionBounds = card.options.regionBounds ?? frozenRecord.regionBounds ?? null;
    const confirmedPreferredAssetName =
      typeof frozenRecord.preferredAssetName === 'string' && frozenRecord.preferredAssetName.trim()
        ? frozenRecord.preferredAssetName.trim()
        : null;
    return get().issueCardConfirmation(
      {
        supersedeConfirmToken: card.confirmToken ?? null,
        sourcePreviewId: card.planId,
        sceneSessionId: sceneSessionId ?? null,
        entityImpactCount: totalCount,
        toolName: 'apply_cad_equipment_placement',
        title: regionBounds
          ? `确认在 CAD 框选区域摆放模型设备（${card.drawingName}）`
          : `确认按 CAD 摆放模型设备（${card.drawingName}）`,
        summary: card.summary,
        requiredFeatures: ['agent.tools.write', 'agent.cad.build'],
        frozenArgs: { frozenPlan: card.frozenPlan },
        previewItems: [
          { label: '目标图纸', value: card.drawingName },
          ...(regionBounds
            ? [
                {
                  label: '框选范围',
                  value: `${regionBounds.widthMeters.toFixed(1)}m × ${regionBounds.depthMeters.toFixed(1)}m (X: ${regionBounds.minX.toFixed(1)}~${regionBounds.maxX.toFixed(1)}m, Z: ${regionBounds.minZ.toFixed(1)}~${regionBounds.maxZ.toFixed(1)}m)`,
                },
              ]
            : []),
          ...(confirmedPreferredAssetName
            ? [{ label: '指定模型', value: confirmedPreferredAssetName }]
            : []),
          ...(typeof frozenRecord.rootFolderName === 'string' && frozenRecord.rootFolderName.trim()
            ? [{ label: '归属分组', value: frozenRecord.rootFolderName.trim() }]
            : []),
          { label: '真实模型设备', value: `${card.counts.totalPlannedModels} 台` },
          ...(card.counts.totalPlannedPlaceholders > 0
            ? [{ label: '3D 占位体块', value: `${card.counts.totalPlannedPlaceholders} 个` }]
            : []),
          ...(card.counts.totalParametricFitted > 0
            ? [{ label: '自动参数拟合', value: `${card.counts.totalParametricFitted} 台` }]
            : []),
        ],
        undoHint: '按 createModelEntity 规范单步写入场景（含遥测与货格元数据），按 Ctrl+Z 可一步撤销。',
      },
      explicitApi,
    );
  },

  issueConfirmationForParametricPreview: async (card, sceneSessionId, explicitApi) => {
    if (!card.valid) {
      set({ lastError: '当前参数调整预览存在校验未通过项，请先修正参数范围后再执行。' });
      return null;
    }
    const validChanges = card.changes.filter((c) => c.valid);
    const requiredFeatures: EditorAgentFeatureCode[] = ['agent.tools.write', 'agent.parametric'];
    return get().issueCardConfirmation(
      {
        supersedeConfirmToken: card.confirmToken ?? null,
        sourcePreviewId: card.previewId,
        sceneSessionId: card.targetSystem === 'parametric_workbench' ? null : (sceneSessionId ?? null),
        entityImpactCount: validChanges.length,
        toolName: 'apply_parametric_adjustments',
        title: card.title || '应用模型参数化调整',
        summary: `将原子更新 ${validChanges.length} 项模型参数（保持场景米制单位契约）。`,
        requiredFeatures,
        frozenArgs: {
          previewId: card.previewId,
          targetSystem: card.targetSystem,
          changes: validChanges,
          frozenAdjustments: card.frozenAdjustments ?? null,
        },
        previewItems: validChanges.slice(0, 5).map((item) => ({
          label: `${item.entityName} · ${item.parameterLabel}`,
          value: `${String(item.oldValue)} → ${String(item.newValue)}${item.unit ? ` ${item.unit}` : ''}`,
        })),
        undoHint: '参数修改通过 CommandHistory 提交至权威 SceneDocument，可按 Ctrl+Z 一步撤销恢复原值。',
      },
      explicitApi,
    );
  },

  issueConfirmationForPreviewCard: async (card, sceneSessionId, explicitApi) => {
    if (!card.valid || !card.frozenPlan) {
      set({ lastError: '当前预览方案未通过校验或无可执行的变更项。' });
      return null;
    }

    switch (card.cardType) {
      case 'workbench_authoring_preview':
        return get().issueCardConfirmation(
          {
            supersedeConfirmToken: card.confirmToken ?? null,
            sourcePreviewId: card.previewId,
            sceneSessionId: null,
            entityImpactCount: card.draftParameters.length + card.draftRules.length,
            toolName: 'apply_workbench_authoring_plan',
            title: card.title,
            summary: card.summary,
            requiredFeatures: ['agent.tools.write', 'agent.parametric'],
            frozenArgs: { frozenPlan: card.frozenPlan },
            previewItems: [
              { label: '目标工程', value: card.projectName },
              { label: '新增/更新参数', value: `${card.draftParameters.length} 项` },
              { label: '新增几何规则', value: `${card.draftRules.length} 条` },
            ],
            undoHint: '写入独立参数化工作台撤销栈，在工作台中按 Ctrl+Z 可单步撤销。',
          },
          explicitApi,
        );
      case 'layout_array_preview':
        return get().issueCardConfirmation(
          {
            supersedeConfirmToken: card.confirmToken ?? null,
            sourcePreviewId: card.previewId,
            sceneSessionId: sceneSessionId ?? null,
            entityImpactCount: card.metrics.createdCount + card.metrics.updatedCount,
            toolName: 'apply_smart_layout_and_array',
            title: card.title,
            summary: card.summary,
            requiredFeatures: ['agent.tools.write', 'agent.layout.array'],
            frozenArgs: { frozenPlan: card.frozenPlan },
            previewItems: [
              { label: '新增阵列实体', value: `${card.metrics.createdCount} 个` },
              { label: '更新位姿/归组', value: `${card.metrics.updatedCount} 个` },
              ...(card.sampleAssetCodes.length > 0
                ? [{ label: '示例资产编码', value: card.sampleAssetCodes.slice(0, 4).join('、') }]
                : []),
            ],
            undoHint: '作为单条原子 Command 写入 CommandHistory，按 Ctrl+Z 可一键完整撤销。',
          },
          explicitApi,
        );
      case 'twin_wiring_preview':
        return get().issueCardConfirmation(
          {
            supersedeConfirmToken: card.confirmToken ?? null,
            sourcePreviewId: card.previewId,
            sceneSessionId: sceneSessionId ?? null,
            entityImpactCount:
              card.metrics.compositePartsAdded +
              card.metrics.aislePairsMatched +
              card.metrics.telemetryBindingsAdded +
              card.metrics.screenClicksBound +
              card.metrics.alarmAndEffectsAdded,
            toolName: 'apply_twin_wiring_plan',
            title: card.title,
            summary: card.summary,
            requiredFeatures: ['agent.tools.write', 'agent.twin.wiring'],
            frozenArgs: { frozenPlan: card.frozenPlan },
            previewItems: [
              { label: '复合部件 / 巷道配对', value: `${card.metrics.compositePartsAdded} 部件 / ${card.metrics.aislePairsMatched} 项` },
              { label: '遥测驱动 / 大屏交互', value: `${card.metrics.telemetryBindingsAdded} 台 / ${card.metrics.screenClicksBound} 屏` },
              { label: '告警与特效挂载', value: `${card.metrics.alarmAndEffectsAdded} 项` },
            ],
            undoHint: '所有遥测、巷道号与交互组件均通过 CommandHistory 提交，按 Ctrl+Z 可一步撤销。',
          },
          explicitApi,
        );
      case 'gis_setup_preview':
        return get().issueCardConfirmation(
          {
            supersedeConfirmToken: card.confirmToken ?? null,
            sourcePreviewId: card.previewId,
            sceneSessionId: sceneSessionId ?? null,
            entityImpactCount: Math.max(1, card.metrics.extractedFenceCount),
            toolName: 'apply_scene_gis_setup_plan',
            title: card.title,
            summary: card.summary,
            requiredFeatures: ['agent.tools.write', 'agent.twin.wiring'],
            frozenArgs: { frozenPlan: card.frozenPlan },
            previewItems: [
              {
                label: '地理锚点与基准',
                value: `(${card.anchor.longitude.toFixed(6)}°, ${card.anchor.latitude.toFixed(6)}°, ${card.anchor.crs})`,
              },
              {
                label: '图层与地基融合',
                value: `${card.metrics.basemapLabel} · 3D Tiles ${card.metrics.tilesetLayerCount} 层 · 挖洞 ${card.metrics.cutoutPolygonCount} / 压平 ${card.metrics.flattenPolygonCount}`,
              },
              ...(card.metrics.solarAzimuthDeg !== null && card.metrics.solarAzimuthDeg !== undefined
                ? [
                    {
                      label: '真实物理太阳角',
                      value: `方位 ${card.metrics.solarAzimuthDeg}° / 高度 ${card.metrics.solarElevationDeg}°`,
                    },
                  ]
                : []),
              ...(card.metrics.extractedFenceCount > 0
                ? [{ label: '提取光墙围栏实体', value: `${card.metrics.extractedFenceCount} 个` }]
                : []),
            ],
            undoHint: '锚点/图层、太阳角与光墙实体打包为单条复合原子 Command，按一次 Ctrl+Z 即可全部撤销。',
          },
          explicitApi,
        );
      case 'cinematics_patrol_preview':
        return get().issueCardConfirmation(
          {
            supersedeConfirmToken: card.confirmToken ?? null,
            sourcePreviewId: card.previewId,
            sceneSessionId: sceneSessionId ?? null,
            entityImpactCount: card.metrics.regionViewsCount + (card.metrics.patrolWaypointsCount > 0 ? 1 : 0) + 1,
            toolName: 'apply_cinematics_and_patrol_plan',
            title: card.title,
            summary: card.summary,
            requiredFeatures: ['agent.tools.write', 'agent.cinematics.patrol'],
            frozenArgs: { frozenPlan: card.frozenPlan },
            previewItems: [
              { label: '黄金区域视角', value: `${card.metrics.regionViewsCount} 个` },
              { label: '自动巡检航点', value: `${card.metrics.patrolWaypointsCount} 站（约 ${card.metrics.estimatedPatrolDurationSec}s）` },
              { label: '安全漫游出生点', value: card.metrics.roamSpawnStatus },
            ],
            undoHint: '视角、巡检路线与出生点通过单条 Command 提交，按 Ctrl+Z 可一键回滚。',
          },
          explicitApi,
        );
    }
  },

  issueConfirmationForSafeAction: async (action, sceneSessionId, explicitApi) => {
    const requiredFeatures: EditorAgentFeatureCode[] = Array.from(
      new Set<EditorAgentFeatureCode>(['agent.tools.write', ...action.requiredFeatures]),
    );
    return get().issueCardConfirmation(
      {
        sceneSessionId: sceneSessionId ?? null,
        entityImpactCount: action.targetCount,
        toolName: action.toolName,
        title: action.title,
        summary: action.summary,
        requiredFeatures,
        frozenArgs: action.args,
        previewItems: [
          { label: '目标对象数量', value: `${action.targetCount} 项` },
          { label: '执行工具', value: action.toolName },
        ],
        undoHint: '仅修改显式受支持的 SceneDocument 配置并记入撤销栈，按 Ctrl+Z 可立即单步回滚。',
      },
      explicitApi,
    );
  },

  confirmAndExecute: async (card, explicitApi) => {
    const currentState = get().confirmationStates[card.confirmationId];
    if (currentState === 'EXECUTING' || currentState === 'CONFIRMED') return null;

    const api = explicitApi ?? getWindowEditorAgentApi();
    if (!api) {
      set({ lastError: '核销 confirmToken 需要在 Electron 桌面环境中使用。' });
      return null;
    }
    if (!registeredL2Executor) {
      set({ lastError: '渲染进程 L2 受控执行器尚未就绪，请稍后重试。' });
      return null;
    }

    // 无损前置保护：在向主进程消费一次性 confirmToken 之前检查编辑态/预览态与跨场景会话，失败不作废 Token！
    if (registeredL2Precheck) {
      const prechecked = registeredL2Precheck({
        confirmationId: card.confirmationId,
        toolName: card.toolName,
        sceneSessionId: card.sceneSessionId,
      });
      if (!prechecked.ok) {
        set((state) => ({
          confirmationStates: {
            ...state.confirmationStates,
            [card.confirmationId]: 'PENDING',
          },
          confirmationErrors: {
            ...state.confirmationErrors,
            [card.confirmationId]: prechecked.errorMessage,
          },
          lastError: prechecked.errorMessage,
        }));
        return null;
      }
    }

    set((state) => ({
      confirmationStates: {
        ...state.confirmationStates,
        [card.confirmationId]: 'EXECUTING',
      },
      confirmationErrors: {
        ...state.confirmationErrors,
        [card.confirmationId]: '',
      },
      lastError: null,
    }));

    try {
      const consumed = await api.consumeConfirmation({ confirmToken: card.confirmToken });
      if (!consumed.ok || !consumed.frozenArgs) {
        const isExpired = consumed.errorCode?.includes('EXPIRED');
        const msg = consumed.errorMessage ?? '确认单已失效或已被使用，请重新生成方案。';
        set((state) => ({
          confirmationStates: {
            ...state.confirmationStates,
            [card.confirmationId]: isExpired ? 'EXPIRED' : 'FAILED',
          },
          confirmationErrors: {
            ...state.confirmationErrors,
            [card.confirmationId]: msg,
          },
          lastError: msg,
        }));
        return null;
      }

      const outcome = await registeredL2Executor({
        toolName: consumed.confirmation?.toolName ?? card.toolName,
        frozenArgs: consumed.frozenArgs,
        confirmationId: card.confirmationId,
      });

      const resultCard: ExecutionResultCardPayload = {
        cardType: 'execution_result',
        executionId: createId('agent_exec'),
        confirmationId: card.confirmationId,
        toolName: consumed.confirmation?.toolName ?? card.toolName,
        title: outcome.title || card.title,
        ok: outcome.ok,
        summary: outcome.summary,
        affectedEntityIds: outcome.affectedEntityIds,
        metrics: outcome.metrics,
        undoAvailable: outcome.undoAvailable,
        undoHint:
          outcome.undoHint ??
          (outcome.undoAvailable
            ? '已写入编辑器撤销栈，按 Ctrl+Z 可单步完整撤销本次更改，Ctrl+Y 可重做。'
            : undefined),
        executedAt: new Date().toISOString(),
      };

      const sessionId = get().activeSessionId;
      if (sessionId) {
        await api
          .appendExecutionResult({
            sessionId,
            card: resultCard,
            confirmedToken: card.confirmToken,
          })
          .catch(() => null);
      }

      set((state) => {
        const nextMessages = [...state.messages];
        const lastIdx = nextMessages.length - 1;
        if (lastIdx >= 0 && nextMessages[lastIdx].role === 'assistant') {
          const updatedCards = (nextMessages[lastIdx].uiCards ?? []).map((c) =>
            c.cardType === 'action_confirmation' && c.confirmationId === card.confirmationId
              ? { ...c, status: 'CONFIRMED' as const }
              : c,
          );
          nextMessages[lastIdx] = {
            ...nextMessages[lastIdx],
            uiCards: [...updatedCards, resultCard],
          };
        } else {
          nextMessages.push({
            messageId: createId('agent_exec_msg'),
            sessionId: sessionId ?? 'local',
            role: 'assistant',
            content: outcome.summary,
            uiCards: [resultCard],
            createdAt: resultCard.executedAt,
          });
        }

        return {
          messages: nextMessages,
          confirmationStates: {
            ...state.confirmationStates,
            [card.confirmationId]: outcome.ok ? 'CONFIRMED' : 'FAILED',
          },
        };
      });

      return resultCard;
    } catch (error) {
      const msg = extractAgentIpcErrorMessage(error, '执行受控写操作失败。');
      set((state) => ({
        confirmationStates: {
          ...state.confirmationStates,
          [card.confirmationId]: 'FAILED',
        },
        confirmationErrors: {
          ...state.confirmationErrors,
          [card.confirmationId]: msg,
        },
        lastError: msg,
      }));
      return null;
    }
  },

  cancelConfirmationCard: async (card, explicitApi) => {
    const api = explicitApi ?? getWindowEditorAgentApi();
    if (api) {
      await api.cancelConfirmation({ confirmToken: card.confirmToken }).catch(() => null);
    }
    set((state) => ({
      confirmationStates: {
        ...state.confirmationStates,
        [card.confirmationId]: 'CANCELLED',
      },
      messages: state.messages.map((msg) => ({
        ...msg,
        uiCards: msg.uiCards?.map((c) =>
          c.cardType === 'action_confirmation' && c.confirmationId === card.confirmationId
            ? { ...c, status: 'CANCELLED' as const }
            : c,
        ),
      })),
    }));
  },
}));
