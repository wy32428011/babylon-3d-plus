import { useEffect, useRef, useSyncExternalStore, type MutableRefObject, type RefObject } from 'react';
import type { BabylonViewport } from '../../../runtime/babylon/createEngine';
import type { SceneRuntime } from '../../../runtime/babylon/SceneRuntime';
import type { TransformGizmoController } from '../../../runtime/babylon/TransformGizmoController';
import type { SceneModelSelectionPointerSnapshot } from '../../../shared/sceneModelSelectionPointer';
import {
  beginCadRegionDrag,
  cancelCadRegionDrag,
  clearCadRegionSelection,
  completeCadRegionDrag,
  getCadRegionSelectionSnapshot,
  setCadRegionSelectionNotice,
  stopCadRegionSelectionMode,
  subscribeCadRegionSelection,
  updateCadRegionDrag,
} from '../../agent/cadRegionSelectionState';
import type { EditorRuntimeMode } from '../../model/editorRuntimeMode';
import {
  cancelEffectPathDrawing,
  getEffectPathDrawing,
  subscribeEffectPathDrawing,
} from '../../model/effectPathDrawing';
import type { SceneDocument } from '../../model/SceneDocument';
import { useEditorStore } from '../../store/editorStore';

const MIN_DRAG_SCREEN_PX = 6;

type UseCadRegionSelectionOptions = {
  sceneSessionId: string;
  runtimeMode: EditorRuntimeMode;
  entities: SceneDocument['entities'];
  runtimeReady: boolean;
  runtimeReadyGeneration: number;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  viewportRef: RefObject<BabylonViewport | null>;
  runtimeRef: RefObject<SceneRuntime | null>;
  gizmoRef: RefObject<TransformGizmoController | null>;
  clickSnapshotRef: MutableRefObject<SceneModelSelectionPointerSnapshot | null>;
};

/**
 * 接管 3D 视口 CAD 图纸区域框选交互与临时 3D 覆盖层生命周期：
 * - 仅在激活态动态加载 `CadRegionSelectionRuntime`（零首屏开销、严格 editorOverlay 隔离）；
 * - 原生 canvas 捕获阶段仅拦截鼠标左键用于 CAD 水平面拖拽拉框，右键旋转/中键平移/滚轮缩放全程畅通；
 * - 切场景、切运行预览或目标 CAD 实体删除时自动清理，防止残留状态或显存泄漏。
 */
export function useCadRegionSelection({
  sceneSessionId,
  runtimeMode,
  entities,
  runtimeReady,
  runtimeReadyGeneration,
  canvasRef,
  viewportRef,
  runtimeRef,
  gizmoRef,
  clickSnapshotRef,
}: UseCadRegionSelectionOptions): void {
  const selection = useSyncExternalStore(
    subscribeCadRegionSelection,
    getCadRegionSelectionSnapshot,
    getCadRegionSelectionSnapshot,
  );

  const overlayRuntimeRef = useRef<
    import('../../../runtime/babylon/overlays/CadRegionSelectionRuntime').CadRegionSelectionRuntime | null
  >(null);
  const overlayLoadSeqRef = useRef(0);
  const entitiesRef = useRef(entities);
  entitiesRef.current = entities;
  const dragPointerRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    maxScreenTravelPx: number;
  } | null>(null);

  // 与特效路径/区域绘制模式双向严格互斥：一旦用户启动特效路径绘制，立即退出 CAD 框选交互态
  useEffect(() => {
    return subscribeEffectPathDrawing(() => {
      if (!getEffectPathDrawing()) return;
      const cur = getCadRegionSelectionSnapshot();
      if (cur.phase === 'selecting' || cur.phase === 'dragging') {
        dragPointerRef.current = null;
        stopCadRegionSelectionMode();
      }
    });
  }, []);

  // 切场景时清空框选会话与覆盖层
  useEffect(() => () => {
    clearCadRegionSelection();
  }, [sceneSessionId]);

  // 退出编辑模式或目标 CAD 实体被删除时自动退出并清理
  useEffect(() => {
    if (selection.phase === 'idle') return;
    if (runtimeMode !== 'edit') {
      clearCadRegionSelection();
      return;
    }
    if (selection.cadEntityId && !entities[selection.cadEntityId]?.components.cadReference) {
      clearCadRegionSelection();
    }
  }, [entities, runtimeMode, selection.cadEntityId, selection.phase]);

  // 视口卸载或重建时安全释放 3D 覆盖层
  useEffect(() => {
    return () => {
      overlayLoadSeqRef.current += 1;
      overlayRuntimeRef.current?.dispose();
      overlayRuntimeRef.current = null;
    };
  }, [runtimeReadyGeneration]);

  // 同步 3D 视口矩形框选覆盖层（仅在存在 regionBounds 且非 idle 时按需动态导入）
  useEffect(() => {
    const viewport = viewportRef.current;
    const shouldRender =
      runtimeReady &&
      runtimeMode === 'edit' &&
      viewport &&
      !viewport.scene.isDisposed &&
      selection.regionBounds !== null &&
      (selection.phase === 'dragging' ||
        selection.phase === 'selected' ||
        (selection.phase === 'selecting' && selection.regionBounds.widthMeters > 0));

    if (!shouldRender || !selection.regionBounds) {
      overlayLoadSeqRef.current += 1;
      overlayRuntimeRef.current?.clear();
      return;
    }

    const mode: 'dragging' | 'selected' =
      selection.phase === 'dragging' ? 'dragging' : 'selected';
    const bounds = selection.regionBounds;
    if (overlayRuntimeRef.current) {
      overlayRuntimeRef.current.update(bounds, mode);
      return;
    }

    const reqSeq = ++overlayLoadSeqRef.current;
    void import('../../../runtime/babylon/overlays/CadRegionSelectionRuntime')
      .then(({ CadRegionSelectionRuntime }) => {
        if (reqSeq !== overlayLoadSeqRef.current) return;
        const curViewport = viewportRef.current;
        if (!curViewport || curViewport.scene.isDisposed) return;
        if (!overlayRuntimeRef.current) {
          overlayRuntimeRef.current = new CadRegionSelectionRuntime(curViewport.scene);
        }
        const latest = getCadRegionSelectionSnapshot();
        if (latest.regionBounds && latest.phase !== 'idle') {
          overlayRuntimeRef.current.update(
            latest.regionBounds,
            latest.phase === 'dragging' ? 'dragging' : 'selected',
          );
        }
      })
      .catch((err) => {
        console.warn('加载 CAD 区域框选 3D 覆盖层失败：', err);
      });
  }, [
    runtimeMode,
    runtimeReady,
    runtimeReadyGeneration,
    selection.phase,
    selection.regionBounds,
    viewportRef,
  ]);

  // 框选绘制态（selecting / dragging）原生 canvas 捕获阶段左键接管 + Esc 退出
  const isInteractiveMode =
    runtimeMode === 'edit' &&
    (selection.phase === 'selecting' || selection.phase === 'dragging');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!isInteractiveMode || !canvas) {
      const pending = dragPointerRef.current;
      if (pending && canvas?.hasPointerCapture(pending.pointerId)) {
        try {
          canvas.releasePointerCapture(pending.pointerId);
        } catch {
          // 忽略已释放指针异常
        }
      }
      dragPointerRef.current = null;
      return;
    }

    clickSnapshotRef.current = null;
    gizmoRef.current?.cancelActiveDrag();
    // 激活 CAD 框选时互斥关闭特效路径绘制与环境临时调整，防止 React 根节点捕获事件或 Esc 快捷键冲突
    if (getEffectPathDrawing()) {
      cancelEffectPathDrawing();
    }
    if (useEditorStore.getState().environmentAdjustmentActive) {
      useEditorStore.getState().setEnvironmentAdjustmentActive(false);
    }
    const prevCursor = canvas.style.cursor;
    canvas.style.cursor = 'crosshair';

    const pickCadPlanePoint = (
      clientX: number,
      clientY: number,
      clampToCanvas: boolean,
    ): { x: number; z: number } | null => {
      const curSnap = getCadRegionSelectionSnapshot();
      const liveCadY = curSnap.cadEntityId
        ? entitiesRef.current[curSnap.cadEntityId]?.components.transform.position.y
        : undefined;
      const effectivePlaneY =
        typeof liveCadY === 'number' && Number.isFinite(liveCadY)
          ? liveCadY
          : curSnap.groundYMeters;
      const hit = runtimeRef.current?.getHorizontalPlanePointAtCanvasPoint(
        clientX,
        clientY,
        canvas,
        effectivePlaneY,
        { clampToCanvas },
      );
      return hit ? { x: hit.x, z: hit.z } : null;
    };

    const onPointerDown = (event: PointerEvent) => {
      const cur = getCadRegionSelectionSnapshot();
      // 保留 Ctrl/Meta+左键 编辑器标准平移视角手势，确保无中键触控板用户也能流畅平移
      if (
        cur.phase !== 'selecting' ||
        event.button !== 0 ||
        !event.isPrimary ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      clickSnapshotRef.current = null;
      gizmoRef.current?.cancelActiveDrag();

      const hit = pickCadPlanePoint(event.clientX, event.clientY, false);
      if (!hit) {
        setCadRegionSelectionNotice('当前视角未能投射到 CAD 所在平面，请俯视或调整视角后再拖拽框选。');
        return;
      }

      if (!beginCadRegionDrag(hit)) return;
      dragPointerRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        maxScreenTravelPx: 0,
      };
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // 部分环境不允许捕获时安全回退
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      const drag = dragPointerRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      const travel = Math.hypot(
        event.clientX - drag.startClientX,
        event.clientY - drag.startClientY,
      );
      if (travel > drag.maxScreenTravelPx) {
        drag.maxScreenTravelPx = travel;
      }

      const hit = pickCadPlanePoint(event.clientX, event.clientY, true);
      if (hit) {
        updateCadRegionDrag(hit);
      }
    };

    const finishDrag = (event: PointerEvent, cancelled: boolean) => {
      const drag = dragPointerRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragPointerRef.current = null;

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (canvas.hasPointerCapture(event.pointerId)) {
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch {
          // 忽略释放异常
        }
      }

      if (cancelled) {
        cancelCadRegionDrag();
        return;
      }

      const travel = Math.max(
        drag.maxScreenTravelPx,
        Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY),
      );
      if (travel < MIN_DRAG_SCREEN_PX) {
        cancelCadRegionDrag();
        setCadRegionSelectionNotice('请按住鼠标左键拖动拉出一个矩形区域（勿单点）。');
        return;
      }

      const hit = pickCadPlanePoint(event.clientX, event.clientY, true);
      if (!hit) {
        const curSnap = getCadRegionSelectionSnapshot();
        const curBounds = curSnap.regionBounds;
        const anchor = curSnap.anchorPoint;
        if (
          curBounds &&
          anchor &&
          curBounds.widthMeters >= 0.25 &&
          curBounds.depthMeters >= 0.25
        ) {
          const endX =
            Math.abs(curBounds.maxX - anchor.x) >= Math.abs(curBounds.minX - anchor.x)
              ? curBounds.maxX
              : curBounds.minX;
          const endZ =
            Math.abs(curBounds.maxZ - anchor.z) >= Math.abs(curBounds.minZ - anchor.z)
              ? curBounds.maxZ
              : curBounds.minZ;
          completeCadRegionDrag({ x: endX, z: endZ });
        } else {
          cancelCadRegionDrag();
        }
        return;
      }
      completeCadRegionDrag(hit);
    };

    const onPointerUp = (event: PointerEvent) => finishDrag(event, false);
    const onPointerCancel = (event: PointerEvent) => finishDrag(event, true);

    const onWindowBlurOrCaptureLost = () => {
      const drag = dragPointerRef.current;
      if (!drag) return;
      dragPointerRef.current = null;
      if (canvas.hasPointerCapture(drag.pointerId)) {
        try {
          canvas.releasePointerCapture(drag.pointerId);
        } catch {
          // 忽略释放异常
        }
      }
      cancelCadRegionDrag();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const cur = getCadRegionSelectionSnapshot();
      if (cur.phase !== 'selecting' && cur.phase !== 'dragging') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      dragPointerRef.current = null;
      stopCadRegionSelectionMode();
    };

    canvas.addEventListener('pointerdown', onPointerDown, { capture: true });
    canvas.addEventListener('pointermove', onPointerMove, { capture: true });
    canvas.addEventListener('pointerup', onPointerUp, { capture: true });
    canvas.addEventListener('pointercancel', onPointerCancel, { capture: true });
    canvas.addEventListener('lostpointercapture', onWindowBlurOrCaptureLost);
    // 窗口级兜底：防止 setPointerCapture 不可用或拖出视口/切窗失焦时永久卡死在 dragging
    window.addEventListener('pointermove', onPointerMove, { capture: true });
    window.addEventListener('pointerup', onPointerUp, { capture: true });
    window.addEventListener('pointercancel', onPointerCancel, { capture: true });
    window.addEventListener('blur', onWindowBlurOrCaptureLost);
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      canvas.style.cursor = prevCursor;
      canvas.removeEventListener('pointerdown', onPointerDown, { capture: true });
      canvas.removeEventListener('pointermove', onPointerMove, { capture: true });
      canvas.removeEventListener('pointerup', onPointerUp, { capture: true });
      canvas.removeEventListener('pointercancel', onPointerCancel, { capture: true });
      canvas.removeEventListener('lostpointercapture', onWindowBlurOrCaptureLost);
      window.removeEventListener('pointermove', onPointerMove, { capture: true });
      window.removeEventListener('pointerup', onPointerUp, { capture: true });
      window.removeEventListener('pointercancel', onPointerCancel, { capture: true });
      window.removeEventListener('blur', onWindowBlurOrCaptureLost);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [canvasRef, clickSnapshotRef, gizmoRef, isInteractiveMode, runtimeRef]);
}
