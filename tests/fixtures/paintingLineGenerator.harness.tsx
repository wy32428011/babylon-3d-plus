import React from 'react';
import { createRoot } from 'react-dom/client';
import { ArcRotateCamera, EngineStore, Vector3 } from '@babylonjs/core';
import { SceneViewPanel } from '../../src/editor/panels/SceneViewPanel';
import { InspectorPanel } from '../../src/editor/panels/InspectorPanel';
import { ProjectPanel } from '../../src/editor/panels/ProjectPanel';
import { useEditorStore } from '../../src/editor/store/editorStore';
import { createEmptySceneDocument } from '../../src/editor/model/SceneDocument';
import { serializeScene } from '../../src/editor/project/SceneSerializer';
import { installDeploymentAssetManifest } from '../../src/runtime/assets/editorAssetUrl';
import { createPaintingLineTrack } from '../../src/runtime/babylon/effects/painting-line/paintingLineTrack';
import carrierMetadata from '../../SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/meta.json';
import '../../src/styles/global.css';

const modelPath = (window as unknown as { paintingLineModelPath: string }).paintingLineModelPath;
const sourceUrl = 'editor-asset://local/' + encodeURIComponent(modelPath);
installDeploymentAssetManifest({ [sourceUrl]: location.origin + '/__painting_line_asset__' });
const carrierAsset = {
  id: 'painting-line-carrier', name: 'ZYF_EQ_TZXC.glb', displayName: '涂装线小车',
  path: modelPath, sourceUrl, kind: 'model' as const, libraryKind: 'model' as const,
  lengthUnit: 'meter' as const, unitScaleToMeters: 1,
  metaExtensions: { paintingLineRig: carrierMetadata.paintingLineRig },
};
Object.assign(window, {
  editorApi: {
    listProjectAssets: async () => ({ projectRoot: 'C:/fixture', assets: [carrierAsset], skyboxes: [], orphanedSkyboxes: [] }),
    listSyncedImages: async () => [],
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

function currentGeneratorId() {
  const scene = useEditorStore.getState().scene;
  return scene.entityIds.find(id => scene.entities[id].components.paintingLineGenerator)!;
}
function currentConfig() {
  return useEditorStore.getState().scene.entities[currentGeneratorId()].components.paintingLineGenerator!;
}
function carrierId() { return currentConfig().targetEntityId!; }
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
function camera() {
  const targetScene = scene();
  if (!targetScene) return;
  const camera = targetScene.activeCamera as ArcRotateCamera;
  const kind = currentConfig().route.kind;
  camera.setTarget(new Vector3(kind === 'oval' ? 0 : 1, 1, kind === 'straight' ? 0 : 2));
  camera.alpha = -1.15;
  camera.beta = 1.05;
  camera.radius = kind === 'oval' ? 24 : 18;
}

Object.assign(window, { paintingLineHarness: {
  store: useEditorStore,
  carrierAsset,
  scene,
  currentConfig,
  generatorId: currentGeneratorId,
  carrierId,
  ready: () => {
    const id = carrierId();
    return !!id && !!scene()?.getTransformNodeByName(`${id}_modelRoot`)?.getChildMeshes()
      .some(mesh => mesh.getTotalVertices() > 0);
  },
  wheelCenters,
  routeError: () => {
    const track = createPaintingLineTrack(currentConfig().route);
    const samples = Array.from({ length: 50001 }, (_, index) => track.sampleAtDistance(track.lengthMeters * index / 50000).position);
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
  renderer: () => {
    const engine = scene()?.getEngine();
    return engine && 'getGlInfo' in engine ? engine.getGlInfo().renderer : 'unknown';
  },
  dispose: () => root.unmount(),
} });
