import type { Scene } from '@babylonjs/core/scene.js';
import { useEditorStore } from '../../store/editorStore';
import { paintingLineOverlayStore } from '../../model/paintingLineOverlay';
import { EditorPaintingLineDeviceRuntime } from './EditorPaintingLineDeviceRuntime';
import { registerPaintingLine } from '../../model/paintingLineSelection';
import type { PaintingLineMapPick } from '../../../runtime/babylon/effects/painting-line/PaintingLineDeviceMarkerRuntime';
import { getPaintingLineMapDeclaration } from '../../model/paintingLineMap';
import { resolvePaintingLineSourceSegmentId, collectPaintingLineSourceMeshes } from '../../model/paintingLineSourceSelection';
import { analyzePaintingLineBusiness } from '../../model/paintingLineBusiness';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createPointWorldBounds, getMeshWorldBounds, mergeWorldBounds, type RuntimeWorldBounds } from '../../../runtime/babylon/runtimeNodeGeometry';
import type { SceneFocusPerformanceMetrics } from '../../../runtime/babylon/ScenePerformanceMonitor';

type OverlaySession = {
  scene: Scene;
  sceneSessionId: string;
  runtime: EditorPaintingLineDeviceRuntime;
  unsubscribe: () => void;
};

let current: OverlaySession | null = null;

function pickPaintingLineMapItemAtCanvasPoint(
  scene: Scene | undefined,
  clientX: number,
  clientY: number,
  canvas: HTMLCanvasElement,
): PaintingLineMapPick | null {
  if (!scene) return null;
  const state = useEditorStore.getState();
  const declarations = new Map(state.scene.entityIds.flatMap(entityId => {
    const declaration = getPaintingLineMapDeclaration(state.scene.entities[entityId]?.components.modelAsset);
    return declaration?.version === 2 ? [[entityId, declaration] as const] : [];
  }));
  const rect = canvas.getBoundingClientRect();
  const picks = scene.multiPick(clientX - rect.left, clientY - rect.top, mesh => (
    !mesh.isDisposed() && mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0 && mesh.isPickable
    && (typeof mesh.metadata?.paintingLineDeviceId === 'string'
      || declarations.has(mesh.metadata?.editorEntityId))
  )) ?? [];
  picks.sort((left, right) => left.distance - right.distance);
  for (const picked of picks) {
    const metadata = picked.pickedMesh?.metadata;
    if (typeof metadata?.paintingLineDeviceId === 'string') {
      return { entityId: metadata.editorEntityId, deviceId: metadata.paintingLineDeviceId };
    }
    const entityId = metadata?.editorEntityId;
    const declaration = declarations.get(entityId);
    const segmentId = picked.pickedMesh && declaration
      ? resolvePaintingLineSourceSegmentId(picked.pickedMesh, declaration, picked.faceId)
      : null;
    if (entityId && segmentId) return { entityId, segmentId };
  }
  return null;
}

function resolveFocusBounds(scene: Scene, entityId: string | null, selection: string | null): SceneFocusPerformanceMetrics | null {
  const state = useEditorStore.getState();
  const declaration = getPaintingLineMapDeclaration(entityId ? state.scene.entities[entityId]?.components.modelAsset : null);
  const mapRoot = scene.getTransformNodeByName(`${entityId}_modelRoot`);
  if (declaration?.version !== 2 || !mapRoot) return null;
  let bounds: RuntimeWorldBounds | null = null;
  if (selection?.startsWith('segment:')) {
    const segmentId = selection.slice(8);
    for (const mesh of collectPaintingLineSourceMeshes(mapRoot, declaration, segmentId)) {
      const meshBounds = getMeshWorldBounds(mesh);
      if (meshBounds) bounds = bounds ? mergeWorldBounds(bounds, meshBounds) : meshBounds;
    }
  } else {
    const device = analyzePaintingLineBusiness(declaration).devices.find(candidate => candidate.id === selection);
    if (device) {
      mapRoot.computeWorldMatrix(true);
      bounds = createPointWorldBounds(Vector3.TransformCoordinates(
        new Vector3(device.position.x, device.position.y, device.position.z), mapRoot.getWorldMatrix(),
      ));
    }
  }
  if (!bounds) return null;
  const center = bounds.minimum.add(bounds.maximum).scale(0.5);
  const size = bounds.maximum.subtract(bounds.minimum);
  return {
    center: { x: center.x, y: center.y, z: center.z },
    sizeMeters: { x: size.x, y: size.y, z: size.z },
    radiusMeters: Math.max(0.5, size.length() / 2),
    geometryReady: true,
    requestedEntityCount: 1,
    resolvedEntityCount: 1,
    geometryReadyEntityCount: 1,
    missingEntityCount: 0,
    notReadyEntityCount: 0,
    missingEntityIds: [],
    notReadyEntityIds: [],
    focusedAt: new Date().toISOString(),
  };
}

registerPaintingLine(pickPaintingLineMapItemAtCanvasPoint, resolveFocusBounds);

function disposeCurrent(): void {
  if (!current) return;
  current.unsubscribe();
  current.runtime.dispose();
  current = null;
}

export function ensureEditorPaintingLineOverlay(scene: Scene, sceneSessionId: string): void {
  if (current?.scene === scene && current.sceneSessionId === sceneSessionId) return;
  disposeCurrent();
  paintingLineOverlayStore.reset();
  const runtime = new EditorPaintingLineDeviceRuntime(scene);
  const sync = () => {
    const state = useEditorStore.getState();
    if (state.sceneSessionId !== sceneSessionId) {
      disposeCurrent();
      return;
    }
    const selectedEntityId = state.scene.selectedEntityId;
    const overlayIds = paintingLineOverlayStore.ids();
    runtime.setDocument(state.scene);
    runtime.setDisplay({
      selectedEntityId,
      persistentDeviceEntityIds: overlayIds.filter(id => paintingLineOverlayStore.get(id)?.persistentDevices === true),
      hiddenDeviceEntityIds: overlayIds.filter(id => paintingLineOverlayStore.get(id)?.persistentDevices === false),
      pathEntityIds: overlayIds.filter(id => paintingLineOverlayStore.get(id)?.showPaths),
    });
    const selection = state.selectedPaintingLineDeviceId;
    runtime.setSelected(selection && selectedEntityId
      ? selection.startsWith('segment:')
        ? { entityId: selectedEntityId, segmentId: selection.slice(8) }
        : { entityId: selectedEntityId, deviceId: selection }
      : null);
    runtime.setHidden(state.runtimeMode === 'preview');
  };
  const unsubscribe = useEditorStore.subscribe(sync);
  const unsubscribeOverlays = paintingLineOverlayStore.subscribe(sync);
  current = {
    scene,
    sceneSessionId,
    runtime,
    unsubscribe: () => { unsubscribe(); unsubscribeOverlays(); },
  };
  sync();
}
