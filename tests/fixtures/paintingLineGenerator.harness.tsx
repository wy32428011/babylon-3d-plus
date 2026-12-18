import React from 'react';
import { createRoot } from 'react-dom/client';
import { ArcRotateCamera, EngineStore, MeshBuilder, TransformNode, Vector3 } from '@babylonjs/core';
import { SceneViewPanel } from '../../src/editor/panels/SceneViewPanel';
import { InspectorPanel } from '../../src/editor/panels/InspectorPanel';
import { ProjectPanel } from '../../src/editor/panels/ProjectPanel';
import { useEditorStore } from '../../src/editor/store/editorStore';
import { createEmptySceneDocument } from '../../src/editor/model/SceneDocument';
import { serializeScene } from '../../src/editor/project/SceneSerializer';
import { installDeploymentAssetManifest } from '../../src/runtime/assets/editorAssetUrl';
import { createPaintingLinePolylineTrack, createPaintingLineTrack } from '../../src/runtime/babylon/effects/painting-line/paintingLineTrack';
import { getPaintingLineMapDeclaration, resolvePaintingLineTrackPoints } from '../../src/editor/model/paintingLineMap';
import { decodePaintingLinePath } from '../../electron/shared/paintingLineMapContract';
import { analyzePaintingLineBusiness } from '../../src/editor/model/paintingLineBusiness';
import { deviceTelemetryStore, ingestDeviceTelemetryMessage } from '../../src/runtime/mqtt/deviceTelemetry';
import carrierMetadata from '../../SharedResources/Assets/Models/Model-2133117905625784321-涂装物料/meta.json';
import mapMetadata from '../../SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/meta.json';
import '../../src/styles/global.css';

const modelPath = (window as unknown as { paintingLineModelPath: string }).paintingLineModelPath;
const sourceUrl = 'editor-asset://local/' + encodeURIComponent(modelPath);
const mapPath = (window as unknown as { paintingLineMapPath: string }).paintingLineMapPath;
const mapSourceUrl = 'editor-asset://local/' + encodeURIComponent(mapPath);
installDeploymentAssetManifest({
  [sourceUrl]: location.origin + '/__painting_line_asset__',
  [mapSourceUrl]: location.origin + '/__painting_line_map_asset__',
});
const carrierAsset = {
  id: 'painting-line-carrier', name: 'ZYF_EQ_TZXC_Optimized_LowPoly_Draco.glb', displayName: '涂装线小车',
  path: modelPath, sourceUrl, kind: 'model' as const, libraryKind: 'model' as const,
  lengthUnit: 'meter' as const, unitScaleToMeters: 1,
  metaExtensions: { paintingLineRig: carrierMetadata.paintingLineRig },
};
const mapAsset = {
  id: 'painting-line-map', name: 'ZYF_EQ_TZJFX(4).glb', displayName: '涂装线线体',
  path: mapPath, sourceUrl: mapSourceUrl, kind: 'model' as const, libraryKind: 'model' as const,
  lengthUnit: 'meter' as const, unitScaleToMeters: 1,
  metaExtensions: { paintingLineMap: mapMetadata.paintingLineMap },
};
Object.assign(window, {
  paintingLineApiCalls: [] as Array<{ type: string; request: unknown }>,
  editorApi: {
    listProjectAssets: async () => ({ projectRoot: 'C:/fixture', assets: [carrierAsset, mapAsset], skyboxes: [], orphanedSkyboxes: [] }),
    listSyncedImages: async () => [],
    parsePaintingLineMap: async (request: unknown) => {
      (window as unknown as { paintingLineApiCalls: Array<{ type: string; request: unknown }> }).paintingLineApiCalls.push({ type: 'parse', request });
      return { asset: mapAsset, declaration: mapMetadata.paintingLineMap, refreshed: false, warnings: [] };
    },
    exportPaintingLineMap: async (request: unknown) => {
      (window as unknown as { paintingLineApiCalls: Array<{ type: string; request: unknown }> }).paintingLineApiCalls.push({ type: 'export', request });
      return { canceled: false, filePath: 'C:/fixture/exported-meta.json' };
    },
  },
});
const sceneDocument = createEmptySceneDocument('涂装线产生器真实渲染验收');
sceneDocument.mqttConfig = { ...sceneDocument.mqttConfig, enabled: false, simulatorEnabled: false };
useEditorStore.getState().loadSceneFromContent(serializeScene(sceneDocument), 'painting-line.scene.json');
useEditorStore.setState({ sceneResourcePolicy: 'preserve-snapshot' });
const root = createRoot(document.getElementById('root')!);
root.render(<div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 430px', height: '100vh' }}>
  <div style={{ display: 'grid', gridTemplateRows: 'minmax(0,1fr) 260px', minHeight: 0 }}>
    <SceneViewPanel /><ProjectPanel />
  </div>
  <aside style={{ overflow: 'auto', padding: 12 }}><InspectorPanel /></aside>
</div>);
window.addEventListener('keydown', event => {
  if (event.key.toLowerCase() !== 'f' || event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]')) return;
  useEditorStore.getState().requestSceneFocusForSelection();
});

function currentGeneratorId() {
  const scene = useEditorStore.getState().scene;
  return scene.entityIds.find(id => scene.entities[id].components.paintingLineGenerator)!;
}
function currentConfig() {
  return useEditorStore.getState().scene.entities[currentGeneratorId()].components.paintingLineGenerator!;
}
function carrierId() { return currentConfig().targetEntityId!; }
function mapId() { return currentConfig().route.mapEntityId!; }
function scene() {
  return EngineStore.Instances.flatMap(engine => engine.scenes)
    .find(scene => scene.transformNodes.some(node => node.name === `${currentGeneratorId()}_poiEffectRoot`));
}
function wheelCenters() {
  const targetScene = scene()!;
  return ['Rail_01_M', 'Rail_02_M', 'Rail_03_M', 'Rail_04_M'].map(name => {
    const mesh = targetScene.getMeshByName(`${name}_primitive1`)!;
    mesh.computeWorldMatrix(true);
    return Vector3.TransformCoordinates(mesh.getBoundingInfo().boundingBox.center, mesh.getWorldMatrix()).asArray();
  });
}
function createSourceTrackFixture(entityId: string, segmentId: string) {
  const targetScene = scene()!;
  const root = targetScene.getTransformNodeByName(`${entityId}_modelRoot`)!;
  const carryTrack = new TransformNode('EQ_04_CarryTrack', targetScene);
  carryTrack.parent = root;
  const segment = mapMetadata.paintingLineMap.segments.find(candidate => candidate.id === segmentId)!;
  const points = decodePaintingLinePath(segment.geometry.path)!;
  const point = points[Math.floor(points.length / 2)];
  const source = MeshBuilder.CreateBox(segmentId, { width: 1.2, height: 0.12, depth: 1.2 }, targetScene);
  source.parent = carryTrack;
  source.position.set(point.x, point.y, point.z);
  source.metadata = { editorEntityId: entityId };
  source.isPickable = true;
}
function segmentScreenPoint(entityId: string, segmentId: string) {
  const targetScene = scene()!;
  const segment = mapMetadata.paintingLineMap.segments.find(candidate => candidate.id === segmentId)!;
  const points = decodePaintingLinePath(segment.geometry.path)!;
  const point = points[Math.floor(points.length / 2)];
  const root = targetScene.getTransformNodeByName(`${entityId}_modelRoot`)!;
  const engine = targetScene.getEngine();
  const projected = Vector3.Project(
    new Vector3(point.x, point.y + 0.14, point.z),
    root.getWorldMatrix(),
    targetScene.getTransformMatrix(),
    targetScene.activeCamera!.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()),
  );
  const rect = engine.getRenderingCanvas()!.getBoundingClientRect();
  return { x: rect.left + projected.x, y: rect.top + projected.y };
}
function stopperScreenPoint(entityId: string, stopperId: string) {
  const targetScene = scene()!;
  const device = analyzePaintingLineBusiness(getPaintingLineMapDeclaration(mapAsset)!).devices
    .find(candidate => candidate.id === stopperId)!;
  const root = targetScene.getTransformNodeByName(`${entityId}_modelRoot`)!;
  const engine = targetScene.getEngine();
  const projected = Vector3.Project(
    new Vector3(device.position.x, device.position.y + 0.7, device.position.z),
    root.getWorldMatrix(),
    targetScene.getTransformMatrix(),
    targetScene.activeCamera!.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()),
  );
  const rect = engine.getRenderingCanvas()!.getBoundingClientRect();
  return { x: rect.left + projected.x, y: rect.top + projected.y };
}
function camera() {
  const targetScene = scene();
  if (!targetScene) return;
  const camera = targetScene.activeCamera as ArcRotateCamera;
  const kind = currentConfig().route.kind;
  if (kind === 'model') {
    const points = resolvePaintingLineTrackPoints(mapMetadata.paintingLineMap, 'main')!.points;
    const track = createPaintingLinePolylineTrack(points, false);
    const point = track.sampleAtDistance(currentConfig().drive.initialDistanceMeters).position;
    camera.setTarget(new Vector3(point.x, 1.5, point.z));
    camera.alpha = -1.15;
    camera.beta = 1.0;
    camera.radius = 14;
    return;
  }
  camera.setTarget(new Vector3(kind === 'oval' ? 0 : 1, 1, kind === 'straight' ? 0 : 2));
  camera.alpha = -1.15;
  camera.beta = 1.05;
  camera.radius = kind === 'oval' ? 24 : 18;
}

function publishStopper(assetCode: string, occupiedSkidNos: string[], sequence: number) {
  return ingestDeviceTelemetryMessage(
    `dt/factory/logistics/stopper_tz/${assetCode}/twindatadriven/joint`,
    JSON.stringify({ seq: sequence, data: [{ p: 'occupiedSkidNos', v: occupiedSkidNos }] }),
    { receivedAt: sequence },
  );
}

Object.assign(window, { paintingLineHarness: {
  store: useEditorStore,
  carrierAsset,
  mapAsset,
  scene,
  currentConfig,
  generatorId: currentGeneratorId,
  carrierId,
  mapId,
  importMap: () => {
    useEditorStore.getState().importModelAsset(mapAsset, { x: 0, y: 0, z: 0 });
    const id = useEditorStore.getState().scene.selectedEntityId;
    useEditorStore.getState().selectEntity(currentGeneratorId());
    return id;
  },
  mapReady: () => {
    const id = mapId();
    return !!id && !!scene()?.getTransformNodeByName(`${id}_modelRoot`)?.getChildMeshes()
      .some(mesh => mesh.getTotalVertices() > 0);
  },
  ready: () => {
    const id = carrierId();
    return !!id && !!scene()?.getTransformNodeByName(`${id}_modelRoot`)?.getChildMeshes()
      .some(mesh => mesh.getTotalVertices() > 0);
  },
  wheelCenters,
  segmentScreenPoint,
  stopperScreenPoint,
  createSourceTrackFixture,
  routeError: () => {
    const config = currentConfig();
    const declaration = resolvePaintingLineTrackPoints(mapMetadata.paintingLineMap, 'main')!;
    const track = config.route.kind === 'model'
      ? createPaintingLinePolylineTrack(declaration.points, declaration.track.closed)
      : createPaintingLineTrack(config.route);
    const count = config.route.kind === 'model' ? 5000 : 50000;
    const samples = Array.from({ length: count + 1 }, (_, index) => track.sampleAtDistance(track.lengthMeters * index / count).position);
    return wheelCenters().map(center => Math.min(...samples.map(point => Math.hypot(center[0] - point.x, center[2] - point.z))));
  },
  parents: () => ['Rail_01_M', 'Rail_01_R', 'Base'].map(name => scene()?.getTransformNodeByName(name)?.parent?.name),
  camera,
  save: () => serializeScene(useEditorStore.getState().scene),
  reopen: (content: string) => {
    useEditorStore.getState().loadSceneFromContent(content, 'painting-line-reopened.scene.json');
    useEditorStore.setState({ sceneResourcePolicy: 'preserve-snapshot' });
  },
  selectGenerator: () => useEditorStore.getState().selectEntity(currentGeneratorId()),
  publishStopper,
  clearTelemetry: () => deviceTelemetryStore.clear(),
  renderer: () => {
    const engine = scene()?.getEngine();
    return engine && 'getGlInfo' in engine ? engine.getGlInfo().renderer : 'unknown';
  },
  dispose: () => root.unmount(),
} });
