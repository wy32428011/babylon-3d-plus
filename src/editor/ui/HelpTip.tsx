import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import './HelpTip.css';

export type HelpTipProps = {
  /** 无障碍名称，说明该图标按钮将揭示哪项说明。 */
  label: string;
  /** 气泡内可选标题。 */
  title?: string;
  /** 气泡正文内容（支持多段文本或要点列表）。 */
  children: ReactNode;
  /** 图标样式：info 为「i」圆圈，help 为「?」圆圈。 */
  variant?: 'info' | 'help';
  /** 附加类名。 */
  className?: string;
};

type AnchorCssProperties = CSSProperties & {
  anchorName?: string;
  positionAnchor?: string;
};

type PopoverElement = HTMLDivElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

const HOVER_OPEN_DELAY_MS = 120;
const HOVER_CLOSE_DELAY_MS = 160;

let lastInteractionWasKeyboard = false;
let inputModalityListenersBound = false;

function ensureInputModalityListeners(): void {
  if (inputModalityListenersBound || typeof document === 'undefined') return;
  inputModalityListenersBound = true;
  document.addEventListener(
    'keydown',
    (event) => {
      if (
        event.key === 'Tab' ||
        event.key === 'ArrowUp' ||
        event.key === 'ArrowDown' ||
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowRight'
      ) {
        lastInteractionWasKeyboard = true;
      }
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    () => {
      lastInteractionWasKeyboard = false;
    },
    true,
  );
}

/**
 * 通用轻量图标 Toggletip 说明组件：
 * - 基于原生 Popover API（popover="auto"）+ CSS Anchor Positioning（Top-Layer 防裁剪与边缘自动翻转）；
 * - 同时支持悬停、键盘聚焦与点击锁定，满足 WCAG 1.4.13（可悬停、可按 Esc 关闭、持续可见）；
 * - 在 <dialog> 模态框内按 Esc 仅关闭当前提示框，绝不误关外层模态框，且鼠标停留在触发图标上时不会自动弹回；
 * - 永不修改业务状态，在只读或运行预览态下依然可正常查看说明。
 */
export function HelpTip({
  label,
  title,
  children,
  variant = 'info',
  className,
}: HelpTipProps) {
  const reactId = useId();
  const safeToken = reactId.replace(/[^a-zA-Z0-9_-]/g, '');
  const tipId = `help-tip-${safeToken}`;
  const anchorToken = `--help-tip-anchor-${safeToken}`;

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<PopoverElement | null>(null);
  const openRef = useRef(false);
  const pinnedRef = useRef(false);
  const pointerOverTriggerRef = useRef(false);
  const suppressHoverUntilLeaveRef = useRef(false);
  const suppressFocusUntilBlurRef = useRef(false);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const [open, setOpen] = useState(false);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const showTip = useCallback(() => {
    const el = popoverRef.current;
    if (!el) return;
    if (typeof el.showPopover === 'function') {
      try {
        if (!el.matches(':popover-open')) {
          el.showPopover();
        }
        openRef.current = true;
      } catch {
        openRef.current = true;
        setOpen(true);
      }
      return;
    }
    openRef.current = true;
    setOpen(true);
  }, []);

  const hideTip = useCallback(() => {
    clearTimers();
    pinnedRef.current = false;
    const el = popoverRef.current;
    if (!el) {
      openRef.current = false;
      setOpen(false);
      return;
    }
    if (typeof el.hidePopover === 'function') {
      try {
        if (el.matches(':popover-open')) {
          el.hidePopover();
        }
        openRef.current = false;
      } catch {
        openRef.current = false;
        setOpen(false);
      }
      return;
    }
    openRef.current = false;
    setOpen(false);
  }, [clearTimers]);

  const scheduleHoverOpen = useCallback(() => {
    if (suppressHoverUntilLeaveRef.current) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (openRef.current || openTimerRef.current !== null) return;
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null;
      if (!suppressHoverUntilLeaveRef.current) {
        showTip();
      }
    }, HOVER_OPEN_DELAY_MS);
  }, [showTip]);

  const scheduleHoverClose = useCallback(() => {
    if (pinnedRef.current) return;
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (!pinnedRef.current) {
        hideTip();
      }
    }, HOVER_CLOSE_DELAY_MS);
  }, [hideTip]);

  const cancelHoverClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return undefined;
    const handleToggle = (event: Event) => {
      const toggleEvent = event as Event & { newState?: string };
      const nextOpen =
        toggleEvent.newState === 'open' ||
        (toggleEvent.newState === undefined && el.matches(':popover-open'));
      openRef.current = nextOpen;
      setOpen(nextOpen);
      if (!nextOpen) {
        pinnedRef.current = false;
      }
    };
    el.addEventListener('toggle', handleToggle);
    return () => {
      el.removeEventListener('toggle', handleToggle);
    };
  }, []);

  const dismissByEscape = useCallback(() => {
    suppressHoverUntilLeaveRef.current = pointerOverTriggerRef.current;
    suppressFocusUntilBlurRef.current =
      typeof document !== 'undefined' && document.activeElement === triggerRef.current;
    hideTip();
  }, [hideTip]);

  useEffect(() => {
    if (!open) return undefined;
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !openRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      dismissByEscape();
    };
    document.addEventListener('keydown', handleDocumentKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown, true);
    };
  }, [open, dismissByEscape]);

  useEffect(() => {
    ensureInputModalityListeners();
    return () => {
      clearTimers();
    };
  }, [clearTimers]);

  const triggerStyle: AnchorCssProperties = { anchorName: anchorToken };
  const popoverStyle: AnchorCssProperties = { positionAnchor: anchorToken };

  return (
    <span className={['help-tip', className].filter(Boolean).join(' ')}>
      <button
        ref={triggerRef}
        type="button"
        className={`help-tip-trigger${open ? ' is-open' : ''}`}
        aria-label={label}
        aria-expanded={open}
        aria-controls={tipId}
        popoverTarget={tipId}
        popoverTargetAction="show"
        style={triggerStyle}
        onClick={(event) => {
          event.stopPropagation();
          clearTimers();
          if (pinnedRef.current && openRef.current) {
            event.preventDefault();
            suppressHoverUntilLeaveRef.current = pointerOverTriggerRef.current;
            suppressFocusUntilBlurRef.current =
              typeof document !== 'undefined' && document.activeElement === triggerRef.current;
            hideTip();
            return;
          }
          suppressHoverUntilLeaveRef.current = false;
          suppressFocusUntilBlurRef.current = false;
          pinnedRef.current = true;
          if (!openRef.current) {
            showTip();
          }
        }}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
            pointerOverTriggerRef.current = true;
            scheduleHoverOpen();
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
            pointerOverTriggerRef.current = false;
            suppressHoverUntilLeaveRef.current = false;
            scheduleHoverClose();
          }
        }}
        onFocus={(event) => {
          if (suppressFocusUntilBlurRef.current) return;
          if (lastInteractionWasKeyboard && event.currentTarget.matches(':focus-visible')) {
            cancelHoverClose();
            showTip();
          }
        }}
        onBlur={() => {
          suppressFocusUntilBlurRef.current = false;
          if (!pinnedRef.current) {
            scheduleHoverClose();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && openRef.current) {
            event.preventDefault();
            event.stopPropagation();
            dismissByEscape();
          }
        }}
      >
        {variant === 'help' ? (
          <svg
            viewBox="0 0 16 16"
            width="13"
            height="13"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="8" cy="8" r="6.5" />
            <path d="M6.2 6.2a1.85 1.85 0 0 1 3.45.92c0 1.2-1.65 1.45-1.65 2.48" />
            <circle cx="8" cy="11.75" r="0.65" fill="currentColor" stroke="none" />
          </svg>
        ) : (
          <svg
            viewBox="0 0 16 16"
            width="13"
            height="13"
            aria-hidden="true"
            focusable="false"
          >
            <circle cx="8" cy="8" r="6.5" />
            <path d="M8 7.2v4.1" />
            <circle cx="8" cy="4.75" r="0.7" fill="currentColor" stroke="none" />
          </svg>
        )}
      </button>

      <div
        ref={popoverRef}
        id={tipId}
        role="tooltip"
        popover="auto"
        className={`help-tip-popover${open ? ' is-open-fallback' : ''}`}
        style={popoverStyle}
        onClick={(event) => event.stopPropagation()}
        onPointerEnter={cancelHoverClose}
        onPointerLeave={scheduleHoverClose}
      >
        <div className="help-tip-card">
          {title ? <div className="help-tip-title">{title}</div> : null}
          <div className="help-tip-body">{children}</div>
        </div>
      </div>
    </span>
  );
}
