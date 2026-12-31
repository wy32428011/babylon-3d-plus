import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { IconAgentSpark } from '../../ui/PrismIcons';
import { useEditorAgentStore } from '../store/editorAgentStore';
import styles from './EditorAgentUi.module.css';

const ORB_SIZE = 52;
const EDGE_MARGIN = 18;
const TOP_CLAMP = 62;
const BOTTOM_CLAMP = 44;
const DRAG_THRESHOLD = 4;
const PEEK_IDLE_MS = 3600;
const ORB_STORAGE_KEY = 'zending-editor-agent-orb-anchor';

interface OrbAnchor {
  side: 'left' | 'right';
  yRatio: number;
}

function readStoredOrbAnchor(): OrbAnchor {
  if (typeof window === 'undefined') return { side: 'right', yRatio: 0.82 };
  try {
    const raw = window.localStorage.getItem(ORB_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OrbAnchor>;
      if (
        (parsed.side === 'left' || parsed.side === 'right') &&
        typeof parsed.yRatio === 'number' &&
        Number.isFinite(parsed.yRatio)
      ) {
        return {
          side: parsed.side,
          yRatio: Math.min(1, Math.max(0, parsed.yRatio)),
        };
      }
    }
  } catch {
    // 忽略本地存储读取异常
  }
  return { side: 'right', yRatio: 0.82 };
}

function anchorToCoords(anchor: OrbAnchor): { x: number; y: number } {
  if (typeof window === 'undefined') return { x: 24, y: 500 };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x =
    anchor.side === 'left' ? EDGE_MARGIN : Math.max(EDGE_MARGIN, vw - ORB_SIZE - EDGE_MARGIN);
  const usable = Math.max(1, vh - ORB_SIZE - TOP_CLAMP - BOTTOM_CLAMP);
  const y = Math.round(TOP_CLAMP + anchor.yRatio * usable);
  return { x, y };
}

export interface EditorAgentFloatingOrbProps {
  onOpenDrawer: () => void;
}

/**
 * 智能体星核悬浮球（仅在 zending-3d-editor-agent 离线授权激活且面板收起时挂载）：
 * - 支持左右贴边拖拽与窗口尺寸自适应；
 * - 闲置自动半隐贴边礼让 3D 视口与右侧属性栏，悬停即刻弹出；
 * - 实时展示流式运行星环、阶段气泡、未读数与待确认 L2 审批琥珀色角标。
 */
export function EditorAgentFloatingOrb({ onOpenDrawer }: EditorAgentFloatingOrbProps) {
  const streaming = useEditorAgentStore((s) => s.streaming);
  const runningStageLabel = useEditorAgentStore((s) => s.runningStageLabel);
  const unreadCount = useEditorAgentStore((s) => s.unreadCount);
  const messages = useEditorAgentStore((s) => s.messages);
  const confirmationStates = useEditorAgentStore((s) => s.confirmationStates);

  const pendingApprovalCount = useMemo(() => {
    let count = 0;
    for (const msg of messages) {
      for (const card of msg.uiCards ?? []) {
        if (card.cardType === 'action_confirmation') {
          const st = confirmationStates[card.confirmationId] ?? card.status;
          if (st === 'PENDING') count += 1;
        }
      }
    }
    return count;
  }, [confirmationStates, messages]);

  const [anchor, setAnchor] = useState<OrbAnchor>(() => readStoredOrbAnchor());
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [hovered, setHovered] = useState(false);
  const [peeking, setPeeking] = useState(false);

  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);

  const [, forceResizeTick] = useState(0);
  useEffect(() => {
    const onResize = () => forceResizeTick((v) => v + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (hovered || dragPos !== null || streaming || pendingApprovalCount > 0) {
      setPeeking(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setPeeking(true), PEEK_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [dragPos, hovered, pendingApprovalCount, streaming]);

  const pos = dragPos ?? anchorToCoords(anchor);

  const handlePointerDown = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const current = anchorToCoords(anchor);
      dragRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startX: current.x,
        startY: current.y,
        moved: false,
      };
      setPeeking(false);
    },
    [anchor],
  );

  const handlePointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startClientX;
    const dy = event.clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    const maxX = Math.max(EDGE_MARGIN, window.innerWidth - ORB_SIZE - EDGE_MARGIN);
    const maxY = Math.max(TOP_CLAMP, window.innerHeight - ORB_SIZE - BOTTOM_CLAMP);
    setDragPos({
      x: Math.min(Math.max(drag.startX + dx, EDGE_MARGIN), maxX),
      y: Math.min(Math.max(drag.startY + dy, TOP_CLAMP), maxY),
    });
  }, []);

  const handlePointerUp = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }

      if (!drag.moved) {
        setDragPos(null);
        onOpenDrawer();
        event.currentTarget.blur();
        return;
      }

      const finalX = dragPos?.x ?? drag.startX;
      const finalY = dragPos?.y ?? drag.startY;
      const side: 'left' | 'right' =
        finalX + ORB_SIZE / 2 < window.innerWidth / 2 ? 'left' : 'right';
      const usable = Math.max(1, window.innerHeight - ORB_SIZE - TOP_CLAMP - BOTTOM_CLAMP);
      const yRatio = Math.min(1, Math.max(0, (finalY - TOP_CLAMP) / usable));
      const nextAnchor: OrbAnchor = { side, yRatio };
      setAnchor(nextAnchor);
      setDragPos(null);
      try {
        window.localStorage.setItem(ORB_STORAGE_KEY, JSON.stringify(nextAnchor));
      } catch {
        // 忽略本地存储写入异常
      }
    },
    [dragPos, onOpenDrawer],
  );

  const badgeCount = pendingApprovalCount > 0 ? pendingApprovalCount : unreadCount;
  const classNames = [
    styles.orb,
    dragPos ? styles.orbDragging : '',
    peeking ? (anchor.side === 'left' ? styles.orbPeekingLeft : styles.orbPeekingRight) : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      aria-label="打开数字孪生智能体副驾驶 (Ctrl+Shift+A)"
      className={classNames}
      data-editor-agent-orb="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerCancel={handlePointerUp}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      style={{ left: pos.x, top: pos.y }}
      title={
        pendingApprovalCount > 0
          ? `数字孪生智能体 · ${pendingApprovalCount} 项受控操作待确认`
          : '打开数字孪生智能体副驾驶 (Ctrl+Shift+A)'
      }
      type="button"
    >
      <span
        className={
          streaming ? `${styles.orbRing} ${styles.orbRingRunning}` : styles.orbRing
        }
      />
      <span className={styles.orbGlass} />
      <span className={styles.orbCore}>
        <IconAgentSpark active warning={pendingApprovalCount > 0} />
      </span>

      {badgeCount > 0 ? (
        <span
          className={
            pendingApprovalCount > 0
              ? `${styles.orbBadge} ${styles.orbBadgeWarning}`
              : styles.orbBadge
          }
        >
          {badgeCount > 99 ? '99+' : badgeCount}
        </span>
      ) : null}

      {streaming && runningStageLabel ? (
        <span
          className={
            anchor.side === 'left'
              ? `${styles.orbStagePill} ${styles.orbStagePillLeft}`
              : styles.orbStagePill
          }
        >
          {runningStageLabel}
        </span>
      ) : null}
    </button>
  );
}
