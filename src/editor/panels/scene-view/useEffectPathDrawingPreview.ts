import { useEffect, useSyncExternalStore, type MutableRefObject, type RefObject } from 'react';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { BabylonViewport } from '../../../runtime/babylon/createEngine';
import type { SceneRuntime } from '../../../runtime/babylon/SceneRuntime';
import type { TransformGizmoController } from '../../../runtime/babylon/TransformGizmoController';
import type { SceneModelSelectionPointerSnapshot } from '../../../shared/sceneModelSelectionPointer';
import type { EditorRuntimeMode } from '../../model/editorRuntimeMode';
import type { SceneDocument } from '../../model/SceneDocument';
import {
  cancelEffectPathDrawing,
  getEffectPathDrawing,
  subscribeEffectPathDrawing,
} from '../../model/effectPathDrawing';

type UseEffectPathDrawingPreviewOptions = {
  sceneSessionId: string;
  runtimeMode: EditorRuntimeMode;
  selectedEntityId: string | null;
  entities: SceneDocument['entities'];
  viewportCamera: BabylonViewport['camera'] | null;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  viewportRef: RefObject<BabylonViewport | null>;
  runtimeRef: RefObject<SceneRuntime | null>;
  gizmoRef: RefObject<TransformGizmoController | null>;
  clickSnapshotRef: MutableRefObject<SceneModelSelectionPointerSnapshot | null>;
  effectDrawingPointerRef: MutableRefObject<number | null>;
};

/** 维护特效路径/区域 3D 预览网格、Esc 取消与指针捕获清理，离开会话或选中态变更时自动释放资源。 */
export function useEffectPathDrawingPreview({
  sceneSessionId,
  runtimeMode,
  selectedEntityId,
  entities,
  viewportCamera,
  canvasRef,
  viewportRef,
  runtimeRef,
  gizmoRef,
  clickSnapshotRef,
  effectDrawingPointerRef,
}: UseEffectPathDrawingPreviewOptions): void {
  const effectDrawing = useSyncExternalStore(
    subscribeEffectPathDrawing,
    getEffectPathDrawing,
    getEffectPathDrawing,
  );

  useEffect(() => () => cancelEffectPathDrawing(), [sceneSessionId]);

  useEffect(() => {
    if (!effectDrawing) return;
    const entity = entities[effectDrawing.entityId];
    if (
      runtimeMode !== 'edit'
      || selectedEntityId !== effectDrawing.entityId
      || !entity
      || entity.locked
      || entity.components.poiEffect?.effectKind !== effectDrawing.effectKind
    ) {
      cancelEffectPathDrawing();
    }
  }, [effectDrawing, runtimeMode, selectedEntityId, entities]);

  const effectDrawingEntityId = effectDrawing?.entityId;
  useEffect(() => {
    if (effectDrawingEntityId === undefined) {
      const pointerId = effectDrawingPointerRef.current;
      const canvas = canvasRef.current;
      if (pointerId !== null && canvas?.hasPointerCapture(pointerId)) {
        canvas.releasePointerCapture(pointerId);
      }
      effectDrawingPointerRef.current = null;
      return;
    }
    clickSnapshotRef.current = null;
    gizmoRef.current?.cancelActiveDrag();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !getEffectPathDrawing()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelEffectPathDrawing();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [effectDrawingEntityId, canvasRef, clickSnapshotRef, effectDrawingPointerRef, gizmoRef]);

  // 绘制预览只挂在真实特效根节点下；草稿变动、切场景和取消均释放自有资源。
  useEffect(() => {
    const viewport = viewportRef.current;
    const target = effectDrawing
      ? runtimeRef.current?.getGizmoTargetByEntityId(effectDrawing.entityId)
      : null;
    if (!effectDrawing || !viewport || !target || target.isDisposed() || !effectDrawing.points.length) {
      return;
    }
    const previewRoot = new TransformNode('__effectPathDrawingPreview', viewport.scene);
    previewRoot.parent = target;
    const tint = effectDrawing.error ? new Color3(1, 0.3, 0.2) : new Color3(0.15, 0.85, 1);
    const material = new StandardMaterial('__effectPathDrawingMaterial', viewport.scene);
    material.disableLighting = true;
    material.emissiveColor = tint;
    material.disableDepthWrite = true;
    material.depthFunction = Constants.ALWAYS;
    const points = effectDrawing.points.map(
      (point) => new Vector3(point.local.x, point.local.y, point.local.z),
    );
    target.computeWorldMatrix(true);
    const scale = target.absoluteScaling;
    const diameter = 0.3 / Math.max(0.001, Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
    const markers = points.map((point, index) => {
      const marker = MeshBuilder.CreateSphere(
        '__effectPathDrawingPoint_' + index,
        { diameter, segments: 6 },
        viewport.scene,
      );
      marker.parent = previewRoot;
      marker.position.copyFrom(point);
      marker.material = material;
      marker.isPickable = false;
      marker.renderingGroupId = 3;
      marker.metadata = { editorOverlay: true, effectPathDrawing: true };
      return marker;
    });
    const closed = effectDrawing.mode !== 'path'
      || entities[effectDrawing.entityId]?.components.poiEffect?.configuration?.parameters.closed === true;
    const line = points.length >= 2
      ? MeshBuilder.CreateTube(
        '__effectPathDrawingLine',
        { path: closed && points.length >= 3 ? [...points, points[0]] : points, radius: diameter / 7, tessellation: 6 },
        viewport.scene,
      )
      : null;
    if (line) {
      line.parent = previewRoot;
      line.material = material;
      line.isPickable = false;
      line.renderingGroupId = 3;
      line.metadata = { editorOverlay: true, effectPathDrawing: true };
    }
    return () => {
      line?.dispose(false, false);
      for (const marker of markers) marker.dispose(false, false);
      material.dispose();
      previewRoot.dispose();
    };
  }, [effectDrawing, viewportCamera, sceneSessionId, entities, viewportRef, runtimeRef]);
}
