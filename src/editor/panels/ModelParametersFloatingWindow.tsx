import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getTruncatedLabelText } from '../../shared/ui/truncatedLabelTitle';
import { isEntityEffectivelyLocked } from '../model/entityHierarchy';
import { useEditorStore } from '../store/editorStore';
import { ModelParametersInspector } from './ModelParametersInspector';
import {
  clampFloatingRect,
  createDefaultFloatingRect,
  MODEL_PARAMETERS_FLOATING_STORAGE_KEY,
  moveFloatingRect,
  parseStoredFloatingRect,
  resizeFloatingRect,
  serializeFloatingRect,
  type FloatingResizeDirection,
  type FloatingViewportBounds,
  type FloatingWindowRect,
} from './modelParametersFloatingGeometry';
import './ModelParametersFloatingWindow.css';

type ModelParametersFloatingWindowProps = {
  readOnly?: boolean;
  focusRequestTick?: number;
  onClose: () => void;
};

type InteractionSession =
  | {
    kind: 'drag';
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startRect: FloatingWindowRect;
  }
  | {
    kind: 'resize';
    direction: FloatingResizeDirection;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startRect: FloatingWindowRect;
  };

const RESIZE_DIRECTIONS: readonly FloatingResizeDirection[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** 会话级兜底缓存，即使在禁用了 localStorage 的受限环境也能记住上次位置与大小。 */
let sessionFallbackRect: FloatingWindowRect | null = null;

function readViewportBounds(): FloatingViewportBounds {
  if (typeof window === 'undefined') {
    return { width: 1280, height: 720 };
  }
  return {
    width: window.innerWidth || 1280,
    height: window.innerHeight || 720,
  };
}

function loadInitialFloatingRect(): FloatingWindowRect {
  const viewport = readViewportBounds();
  if (sessionFallbackRect) {
    return clampFloatingRect(sessionFallbackRect, viewport);
  }
  if (typeof window !== 'undefined') {
    try {
      const stored = parseStoredFloatingRect(
        window.localStorage.getItem(MODEL_PARAMETERS_FLOATING_STORAGE_KEY),
        viewport,
      );
      if (stored) return stored;
    } catch {
      // 忽略隐私模式或受限存储异常，回退默认尺寸。
    }
  }
  return createDefaultFloatingRect(viewport);
}

function persistFloatingRect(rect: FloatingWindowRect): void {
  sessionFallbackRect = rect;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(MODEL_PARAMETERS_FLOATING_STORAGE_KEY, serializeFloatingRect(rect));
  } catch {
    // 存储配额满或不可写时仅保留会话内缓存。
  }
}

function handleFloatingLabelMouseOver(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  const label = target.closest('label > span:first-child, .texture-parameter-label');
  if (!(label instanceof HTMLElement)) return;
  const text = getTruncatedLabelText(label);
  if (text) label.title = text;
}

export function ModelParametersFloatingWindow({
  readOnly = false,
  focusRequestTick = 0,
  onClose,
}: ModelParametersFloatingWindowProps) {
  const {
    selectedEntity,
    selectedSpawnedDeviceId,
    isSelectedEntityLocked,
    isMultiSelection,
  } = useEditorStore(
    useShallow((state) => {
      const selectedId = state.scene.selectedEntityId;
      const entity = selectedId ? state.scene.entities[selectedId] ?? null : null;
      return {
        selectedEntity: entity,
        selectedSpawnedDeviceId: state.selectedSpawnedDeviceId,
        isSelectedEntityLocked: entity ? isEntityEffectivelyLocked(state.scene.entities, entity) : false,
        isMultiSelection: state.hierarchySelectionIds.length > 1,
      };
    }),
  );

  const [rect, setRect] = useState<FloatingWindowRect>(() => loadInitialFloatingRect());
  const rectRef = useRef<FloatingWindowRect>(rect);
  const [isInteracting, setIsInteracting] = useState(false);
  const [focusPulse, setFocusPulse] = useState(false);
  const sessionRef = useRef<InteractionSession | null>(null);

  useEffect(() => {
    rectRef.current = rect;
  }, [rect]);

  // 浏览器或 Electron 窗口缩放时自动把浮窗钳制回安全可视区域。
  useEffect(() => {
    function handleWindowResize(): void {
      setRect((current) => {
        const clamped = clampFloatingRect(current, readViewportBounds());
        persistFloatingRect(clamped);
        return clamped;
      });
    }
    window.addEventListener('resize', handleWindowResize);
    return () => window.removeEventListener('resize', handleWindowResize);
  }, []);

  // 右侧 Inspector 点击“定位浮窗”时纠偏回可见区并播放高亮提示。
  useEffect(() => {
    if (focusRequestTick <= 0) return;
    setRect((current) => {
      const clamped = clampFloatingRect(current, readViewportBounds());
      persistFloatingRect(clamped);
      return clamped;
    });
    setFocusPulse(true);
    const timer = window.setTimeout(() => setFocusPulse(false), 600);
    return () => window.clearTimeout(timer);
  }, [focusRequestTick]);

  // 拖动与 8 方向缩放期间挂接全局 pointer 事件，避免光标快速越界导致断拖。
  useEffect(() => {
    if (!isInteracting) return;

    function handlePointerMove(event: PointerEvent): void {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;

      const deltaX = event.clientX - session.startClientX;
      const deltaY = event.clientY - session.startClientY;
      const viewport = readViewportBounds();
      const nextRect = session.kind === 'drag'
        ? moveFloatingRect(session.startRect, deltaX, deltaY, viewport)
        : resizeFloatingRect(session.startRect, session.direction, deltaX, deltaY, viewport);

      rectRef.current = nextRect;
      setRect(nextRect);
    }

    function finishInteraction(event: PointerEvent): void {
      const session = sessionRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      sessionRef.current = null;
      setIsInteracting(false);
      persistFloatingRect(rectRef.current);
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishInteraction);
    window.addEventListener('pointercancel', finishInteraction);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishInteraction);
      window.removeEventListener('pointercancel', finishInteraction);
    };
  }, [isInteracting]);

  const handleHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('button, input, select, textarea, a')) return;

    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件或不支持 pointer capture 时依赖 window 监听器继续拖拽。
    }
    sessionRef.current = {
      kind: 'drag',
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect: rectRef.current,
    };
    setIsInteracting(true);
  }, []);

  const handleResizePointerDown = useCallback((
    direction: FloatingResizeDirection,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 合成事件或不支持 pointer capture 时依赖 window 监听器继续缩放。
    }
    sessionRef.current = {
      kind: 'resize',
      direction,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect: rectRef.current,
    };
    setIsInteracting(true);
  }, []);

  const handleResetLayout = useCallback(() => {
    const defaultRect = createDefaultFloatingRect(readViewportBounds());
    rectRef.current = defaultRect;
    setRect(defaultRect);
    persistFloatingRect(defaultRect);
  }, []);

  const isSingleModelEntity = Boolean(
    selectedEntity && !selectedSpawnedDeviceId && !isMultiSelection && !selectedEntity.isFolder,
  );
  const modelAsset = isSingleModelEntity ? selectedEntity?.components.modelAsset : undefined;
  const parameterConfig = modelAsset?.parameterConfig;
  const parameterCount = parameterConfig?.parameters.length ?? 0;
  const isDisabled = readOnly || isSelectedEntityLocked;

  let emptyTitle = '未选中模型';
  let emptyDescription = '请在 3D 视口或左侧层级中选择一个带参数化配置的模型，浮窗将自动同步显示。';
  if (selectedSpawnedDeviceId) {
    emptyTitle = '当前为运行态派生设备';
    emptyDescription = '运行态派生设备不支持编辑静态模型参数，请选择场景中的模型实体。';
  } else if (isMultiSelection || selectedEntity?.isFolder) {
    emptyTitle = '当前为群组选择';
    emptyDescription = '请单独选中一个带参数化配置的模型实体以编辑参数。';
  } else if (selectedEntity && !parameterConfig) {
    emptyTitle = `「${selectedEntity.name}」没有参数化配置`;
    emptyDescription = '当前选中对象未声明模型参数，切换到其他参数化模型时将自动加载。';
  }

  return (
    <section
      aria-label="模型参数配置浮窗"
      className="mp-floating-window"
      data-focus-pulse={focusPulse ? 'true' : undefined}
      data-interacting={isInteracting ? 'true' : undefined}
      data-testid="model-parameters-floating-window"
      onMouseOverCapture={(event) => handleFloatingLabelMouseOver(event.target)}
      role="region"
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      }}
    >
      <header
        className="mp-floating-header"
        data-testid="model-parameters-floating-header"
        onDoubleClick={handleResetLayout}
        onPointerDown={handleHeaderPointerDown}
        title="按住拖动移动位置，双击重置默认位置与大小"
      >
        <div className="mp-floating-title-group">
          <span aria-hidden="true" className="mp-floating-grip">
            <svg fill="none" height="14" viewBox="0 0 12 14" width="12">
              <circle cx="3" cy="3" fill="currentColor" r="1.2" />
              <circle cx="9" cy="3" fill="currentColor" r="1.2" />
              <circle cx="3" cy="7" fill="currentColor" r="1.2" />
              <circle cx="9" cy="7" fill="currentColor" r="1.2" />
              <circle cx="3" cy="11" fill="currentColor" r="1.2" />
              <circle cx="9" cy="11" fill="currentColor" r="1.2" />
            </svg>
          </span>
          <h3 className="mp-floating-title">模型参数</h3>
          {selectedEntity && isSingleModelEntity ? (
            <span className="mp-floating-entity-chip" title={selectedEntity.name}>
              {selectedEntity.name}
              {parameterCount > 0 ? ` · ${parameterCount} 项` : ''}
            </span>
          ) : null}
          {isDisabled && parameterConfig ? (
            <span className="mp-floating-status-badge">
              {readOnly ? '预览只读' : '已锁定'}
            </span>
          ) : null}
        </div>
        <div className="mp-floating-header-actions">
          <button
            aria-label="重置浮窗位置与大小"
            className="mp-floating-action-btn"
            onClick={handleResetLayout}
            title="重置默认位置与大小"
            type="button"
          >
            <svg aria-hidden="true" fill="none" height="13" viewBox="0 0 16 16" width="13">
              <path
                d="M3 8a5 5 0 1 1 1.46 3.54M3 12V8.5h3.5"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.5"
              />
            </svg>
          </button>
          <button
            aria-label="将模型参数收回右侧面板"
            className="mp-floating-action-btn"
            onClick={onClose}
            title="收回右侧检查器面板"
            type="button"
          >
            <svg aria-hidden="true" fill="none" height="13" viewBox="0 0 16 16" width="13">
              <rect height="11" rx="1.6" stroke="currentColor" strokeWidth="1.4" width="12" x="2" y="2.5" />
              <path d="M9.5 2.5v11" stroke="currentColor" strokeWidth="1.4" />
              <path d="m6.5 6 2 2-2 2" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.4" />
            </svg>
            <span>收回</span>
          </button>
          <button
            aria-label="关闭模型参数浮窗"
            className="mp-floating-action-btn mp-floating-action-btn-close"
            onClick={onClose}
            title="关闭浮窗并返回右侧面板"
            type="button"
          >
            <svg aria-hidden="true" fill="none" height="13" viewBox="0 0 16 16" width="13">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" />
            </svg>
          </button>
        </div>
      </header>

      <div className="mp-floating-body">
        {selectedEntity && modelAsset && parameterConfig ? (
          <ModelParametersInspector
            key={selectedEntity.id}
            disabled={isDisabled}
            floating
            modelAsset={modelAsset}
          />
        ) : (
          <div className="mp-floating-empty">
            <p className="mp-floating-empty-title">{emptyTitle}</p>
            <p className="mp-floating-empty-desc">{emptyDescription}</p>
          </div>
        )}
      </div>

      <footer className="mp-floating-footer">
        <span className="mp-floating-footer-hint" title={modelAsset?.sourcePath}>
          {modelAsset?.sourcePath
            ? modelAsset.sourcePath
            : '拖动标题栏可移动位置，拖动四边或四角可自由调整大小'}
        </span>
        <span className="mp-floating-footer-size">
          {rect.width} × {rect.height}
        </span>
      </footer>

      {RESIZE_DIRECTIONS.map((direction) => (
        <div
          key={direction}
          aria-hidden="true"
          className={`mp-resize-handle mp-resize-handle-${direction}`}
          data-resize-direction={direction}
          onPointerDown={(event) => handleResizePointerDown(direction, event)}
        />
      ))}
    </section>
  );
}
