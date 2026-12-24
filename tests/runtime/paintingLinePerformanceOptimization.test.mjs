import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import '@babylonjs/core/Culling/ray.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';

const SOURCE_ROOT = new URL('../../src/', import.meta.url);
const PROJECT_ROOT = new URL('../../', import.meta.url);
const isProjectSource = url => url?.startsWith(SOURCE_ROOT.href)
  || url?.startsWith(new URL('electron/', PROJECT_ROOT).href);

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && isProjectSource(context.parentURL)) {
      const candidate = new URL(specifier, context.parentURL);
      const typescriptCandidate = new URL(candidate.href.endsWith('.js')
        ? candidate.href.slice(0, -3) + '.ts'
        : `${candidate.href}.ts`);
      if (!existsSync(candidate) && existsSync(typescriptCandidate)) {
        return nextResolve(typescriptCandidate.href, context);
      }
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith('@babylonjs/') && !specifier.endsWith('.js')) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  },
  load(url, context, nextLoad) {
    if (isProjectSource(url) && /\.(png|svg|jpg|webp)$/.test(url)) {
      return { format: 'module', source: `export default ${JSON.stringify(url)}`, shortCircuit: true };
    }
    if (isProjectSource(url) && url.endsWith('.ts')) {
      const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      return { format: 'module', source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

let isPaintingLineCarrierSourceMeshSuppressed;
let markPaintingLineCarrierSourceMeshSuppressed;
let setPaintingLineStaticHighlightOverride;
let ensureSyncedWorldMatrix;
let createPaintingLineTrack;
let createPaintingLinePolylineTrack;
let solvePaintingLineCarrier;
let PaintingLineCarrierBatchRenderer;
let PaintingLineDeviceMarkerRuntime;
let EditorPaintingLineDeviceRuntime;
let PaintingLineStopperInteractionRuntime;
let createPaintingLineStopperRuntimeEntityId;
let PaintingLineGeneratorRuntime;
let PoiEffectRuntime;
let loadPaintingLineRuntime;
let readGeneratedUnitClickTarget;
let ScenePickingAndSelectionController;
let SceneWorldBoundsController;
let ModelAssetRuntimeController;
let buildClickEventAssetClickedPayload;
let resolveGeneratedUnitClick;
let isDigitalTwinClickPayload;
let PaintingLineTrafficRuntime;
let PaintingLineTrafficGraph;
let PaintingLineStopperTrafficController;
let createPaintingLineStaticMeshBatch;
let resolvePaintingLineSourceSegmentId;
let collectPaintingLineSourceMeshes;
let SceneTransmissionRuntime;
let LocatorFetchRuntime;
let SceneLocatorFetchController;
let AgvMapRuntime;
let createDefaultAgvMapComponent;
let createDefaultPaintingLineGeneratorConfig;
let deviceTelemetryStore;
let ingestDeviceTelemetryMessage;

try {
  ({
    isPaintingLineCarrierSourceMeshSuppressed,
    markPaintingLineCarrierSourceMeshSuppressed,
    setPaintingLineStaticHighlightOverride,
  } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineBatchSuppression.ts',
    SOURCE_ROOT,
  ).href));
  ({ createPaintingLineStaticMeshBatch } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineStaticMeshBatcher.ts',
    SOURCE_ROOT,
  ).href));
  ({ resolvePaintingLineSourceSegmentId, collectPaintingLineSourceMeshes } = await import(new URL(
    'editor/model/paintingLineSourceSelection.ts',
    SOURCE_ROOT,
  ).href));
  ({ SceneTransmissionRuntime } = await import(new URL(
    'runtime/babylon/SceneTransmissionRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ LocatorFetchRuntime } = await import(new URL(
    'runtime/babylon/LocatorFetchRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ SceneLocatorFetchController } = await import(new URL(
    'runtime/babylon/scene-runtime/SceneLocatorFetchController.ts',
    SOURCE_ROOT,
  ).href));
  ({ AgvMapRuntime } = await import(new URL(
    'runtime/babylon/agv/AgvMapRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ createDefaultAgvMapComponent } = await import(new URL(
    'editor/model/agvMap.ts',
    SOURCE_ROOT,
  ).href));
  ({ ensureSyncedWorldMatrix } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineRuntimeTransforms.ts',
    SOURCE_ROOT,
  ).href));
  ({ createPaintingLineTrack, createPaintingLinePolylineTrack } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineTrack.ts',
    SOURCE_ROOT,
  ).href));
  ({ solvePaintingLineCarrier } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineKinematics.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineCarrierBatchRenderer } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineDeviceMarkerRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineDeviceMarkerRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ EditorPaintingLineDeviceRuntime } = await import(new URL(
    'editor/panels/scene-view/EditorPaintingLineDeviceRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineStopperInteractionRuntime, createPaintingLineStopperRuntimeEntityId } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineStopperInteractionRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineGeneratorRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineGeneratorRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ PoiEffectRuntime, loadPaintingLineRuntime } = await import(new URL(
    'runtime/babylon/effects/PoiEffectRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ readGeneratedUnitClickTarget } = await import(new URL(
    'runtime/babylon/scene-runtime/sceneRuntimeTypes.ts',
    SOURCE_ROOT,
  ).href));
  ({ ScenePickingAndSelectionController } = await import(new URL(
    'runtime/babylon/scene-runtime/ScenePickingAndSelectionController.ts',
    SOURCE_ROOT,
  ).href));
  ({ SceneWorldBoundsController } = await import(new URL(
    'runtime/babylon/scene-runtime/SceneWorldBoundsController.ts',
    SOURCE_ROOT,
  ).href));
  ({ ModelAssetRuntimeController } = await import(new URL(
    'runtime/babylon/scene-runtime/ModelAssetRuntimeController.ts',
    SOURCE_ROOT,
  ).href));
  ({ buildClickEventAssetClickedPayload, resolveGeneratedUnitClick } = await import(new URL(
    'editor/model/clickEventBinding.ts',
    SOURCE_ROOT,
  ).href));
  ({ isDigitalTwinClickPayload } = await import(new URL(
    'shared/digitalTwinBridgeProtocolCore.ts',
    SOURCE_ROOT,
  ).href));
  await loadPaintingLineRuntime();
  ({ PaintingLineTrafficGraph, PaintingLineStopperTrafficController } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineStopperTraffic.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineTrafficRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineTrafficRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ createDefaultPaintingLineGeneratorConfig } = await import(new URL(
    'editor/model/paintingLineGenerator.ts',
    SOURCE_ROOT,
  ).href));
  ({ deviceTelemetryStore, ingestDeviceTelemetryMessage } = await import(new URL(
    'runtime/mqtt/deviceTelemetry.ts',
    SOURCE_ROOT,
  ).href));
} finally {
  hooks.deregister();
}

function withMockOffscreenCanvas(fn) {
  const previous = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.context = {
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
      };
    }
    getContext() { return this.context; }
  };
  try {
    return fn();
  } finally {
    globalThis.OffscreenCanvas = previous;
  }
}

function createSyntheticDeclaration() {
  const segment = (id, from, to, points) => ({
    id,
    sourceNode: id,
    from,
    to,
    kind: 'segment',
    geometry: {
      kind: points.length > 2 ? 'composite' : 'line',
      path: points.map(point => point.join(',')).join(';'),
    },
  });
  return {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'synthetic.glb',
    sourceGlbSha256: 'b'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: [
      segment('ST0_ST1', 'ST0', 'ST1', [[0, 0, 0], [10, 0, 0]]),
      segment('ST1_ST2', 'ST1', 'ST2', [[10, 0, 0], [20, 0, 0]]),
      segment('ST2_ST3', 'ST2', 'ST3', [[20, 0, 0], [30, 0, 0]]),
    ],
    tracks: [{
      id: 'main',
      name: '合成主路线',
      closed: false,
      segmentIds: ['ST0_ST1', 'ST1_ST2', 'ST2_ST3'],
    }],
  };
}

function createSyntheticCarrier(scene, namePrefix, sharedMaterial) {
  const root = new TransformNode(`${namePrefix}_root`, scene);
  const frame = new TransformNode(`${namePrefix}_frame`, scene);
  frame.parent = root;
  const base = new TransformNode('Base', scene);
  base.parent = frame;
  const body = MeshBuilder.CreateBox('BodyMesh', { width: 2.2, height: 0.4, depth: 0.8 }, scene);
  body.material = sharedMaterial;
  body.parent = base;
  body.position.set(0, 0.35, 0);

  const r1 = new TransformNode('R1', scene);
  r1.parent = frame;
  r1.position.set(-1, 0, 0);
  const r2 = new TransformNode('R2', scene);
  r2.parent = frame;
  r2.position.set(1, 0, 0);

  const wheelPositions = [-1.5, -0.5, 0.5, 1.5];
  for (let index = 0; index < 4; index += 1) {
    const mNode = new TransformNode(`M${index + 1}`, scene);
    mNode.parent = frame;
    mNode.position.set(wheelPositions[index], 0, 0);
    const wheel = MeshBuilder.CreateBox(`W${index + 1}`, { size: 0.25 }, scene);
    wheel.material = sharedMaterial;
    wheel.parent = mNode;
    wheel.position.set(0, 0.125, 0);
  }

  const declaration = {
    version: 1,
    baseNode: 'Base',
    rockers: [
      {
        node: 'R1',
        wheels: [
          { node: 'M1', trackMesh: 'W1' },
          { node: 'M2', trackMesh: 'W2' },
        ],
      },
      {
        node: 'R2',
        wheels: [
          { node: 'M3', trackMesh: 'W3' },
          { node: 'M4', trackMesh: 'W4' },
        ],
      },
    ],
  };
  return { root, declaration };
}

test('PolylineTrack 邻域缓存、samplePositionToRef 与四轮运动学求解保持 1e-7m 精度等价', () => {
  const openPoints = [];
  for (let i = 0; i <= 120; i += 1) {
    const t = i / 120;
    const angle = t * Math.PI * 1.5;
    openPoints.push({ x: Math.cos(angle) * 12 + t * 20, y: 0, z: Math.sin(angle) * 12 });
  }
  const closedPoints = [];
  for (let i = 0; i < 120; i += 1) {
    const angle = (i / 120) * Math.PI * 2;
    closedPoints.push({ x: Math.cos(angle) * 14, y: 0, z: Math.sin(angle) * 10 });
  }
  const tracks = [
    createPaintingLinePolylineTrack(openPoints, false),
    createPaintingLinePolylineTrack(closedPoints, true),
    createPaintingLineTrack({ kind: 'straight', straightLengthMeters: 30, radiusMeters: 4 }),
    createPaintingLineTrack({ kind: 'oval', straightLengthMeters: 16, radiusMeters: 6 }),
    createPaintingLineTrack({ kind: 's-curve', straightLengthMeters: 12, radiusMeters: 6 }),
  ];
  const out = { x: 0, z: 0 };
  const measurements = { pairLengthsMeters: [1.12, 1.12], baseLengthMeters: 2.0 };
  for (const track of tracks) {
    // 正向、反向与随机跳跃采样核对 samplePositionToRef 与 sampleAtDistance().position 完全一致
    const probes = [0, 0.37, 2.5, track.lengthMeters * 0.5, track.lengthMeters * 0.85, track.lengthMeters - 0.1, 1.2, 0.05];
    for (const distance of probes) {
      const expected = track.sampleAtDistance(distance).position;
      track.samplePositionToRef(distance, out);
      assert.ok(Math.abs(out.x - expected.x) <= 1e-12 && Math.abs(out.z - expected.z) <= 1e-12);
    }
    let previous;
    for (let step = 0; step <= 20; step += 1) {
      const lead = (track.lengthMeters - 4) * (step / 20);
      const solved = solvePaintingLineCarrier(track, lead, measurements, previous);
      assert.equal(solved.ok, true, `正向前进求解失败: lead=${lead}`);
      assert.ok(solved.solution.maxResidualMeters <= 1e-7);
      previous = solved.solution.distances;
    }
    for (let step = 20; step >= 0; step -= 1) {
      const lead = (track.lengthMeters - 4) * (step / 20);
      const solved = solvePaintingLineCarrier(track, lead, measurements, previous);
      assert.equal(solved.ok, true, `反向后退求解失败: lead=${lead}`);
      assert.ok(solved.solution.maxResidualMeters <= 1e-7);
      previous = solved.solution.distances;
    }
  }
});

test('PaintingLineDeviceMarkerRuntime 静止帧零强算、材质冻结、取消选段释放 DepthRenderer，Editor 侧缓存 mapRoot', () => {
  withMockOffscreenCanvas(() => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    new FreeCamera('camera', new Vector3(0, 10, -25), scene);
    const declaration = createSyntheticDeclaration();
    const mapRoot = new TransformNode('map-1_modelRoot', scene);
    const segmentSource = MeshBuilder.CreateBox('ST0_ST1', { size: 1 }, scene);
    segmentSource.parent = mapRoot;

    const doc = {
      entityIds: ['map-1'],
      entities: {
        'map-1': {
          id: 'map-1',
          visible: true,
          components: { modelAsset: { metaExtensions: { paintingLineMap: declaration } } },
        },
      },
    };

    const markerRuntime = new PaintingLineDeviceMarkerRuntime(scene, true);
    const editorRuntime = new EditorPaintingLineDeviceRuntime(scene, false);
    try {
      markerRuntime.setDocument(doc);
      markerRuntime.setEntityVisibility('map-1', { markers: true, paths: true });
      const resolveMap = id => id === 'map-1' ? { root: mapRoot, declaration } : null;

      markerRuntime.tick(resolveMap);
      scene.render();
      const pin = scene.getMeshByName('map-1_ST1_paintingLineDevice');
      const label = scene.getMeshByName('map-1_ST1_paintingLineDeviceLabel');
      const pathMesh = scene.getMeshByName('map-1_ST0_ST1_paintingLinePath');
      assert.ok(pin && label && pathMesh);
      assert.equal(pin.alwaysSelectAsActiveMesh, false);
      assert.equal(label.alwaysSelectAsActiveMesh, false);
      assert.equal(pathMesh.alwaysSelectAsActiveMesh, false);
      assert.equal(pin.receiveShadows, false);
      assert.equal(label.receiveShadows, false);
      assert.equal(pathMesh.receiveShadows, false);
      assert.equal(pin.metadata?.editorOverlay, true);
      assert.equal(label.metadata?.editorOverlay, true);
      assert.equal(pathMesh.metadata?.editorOverlay, true);
      assert.equal(pin.material.isFrozen, true);
      assert.equal(label.material.isFrozen, true);

      // 静止帧连续 tick 10 次不应递增 mapRoot._childUpdateId
      ensureSyncedWorldMatrix(mapRoot);
      const childUpdateIdBefore = mapRoot._childUpdateId;
      for (let frame = 0; frame < 10; frame += 1) {
        markerRuntime.tick(resolveMap);
      }
      assert.equal(mapRoot._childUpdateId, childUpdateIdBefore, '静止帧不应强算 mapRoot 导致 _childUpdateId 递增');

      // 移动 mapRoot 后 label 必须精确跟随
      mapRoot.position.set(5, 2, -3);
      markerRuntime.tick(resolveMap);
      assert.ok(mapRoot._childUpdateId > childUpdateIdBefore);
      const expected = Vector3.TransformCoordinates(
        new Vector3(pin.position.x, pin.position.y + 1.5, pin.position.z),
        mapRoot.getWorldMatrix(),
      );
      assert.ok(Vector3.Distance(label.position, expected) < 1e-4);

      // 选中线段后再取消选区应释放未使用的 DepthRenderer
      markerRuntime.setSelected({ entityId: 'map-1', segmentId: 'ST0_ST1' });
      markerRuntime.setSelected(null);
      const activeDepthRenderers = Object.values(scene._depthRenderer ?? {}).filter(Boolean);
      assert.equal(activeDepthRenderers.length, 0, '取消涂装线选段后不应遗留激活的 DepthRenderer');

      // EditorPaintingLineDeviceRuntime 应缓存 mapRoot，静止帧不重复调用 getTransformNodeByName
      let lookupCount = 0;
      const originalGetNode = scene.getTransformNodeByName.bind(scene);
      scene.getTransformNodeByName = name => {
        if (name === 'map-1_modelRoot') lookupCount += 1;
        return originalGetNode(name);
      };
      editorRuntime.setDocument(doc);
      editorRuntime.setDisplay({
        selectedEntityId: 'map-1',
        persistentDeviceEntityIds: [],
        hiddenDeviceEntityIds: [],
        pathEntityIds: [],
      });
      for (let frame = 0; frame < 10; frame += 1) {
        scene.onBeforeRenderObservable.notifyObservers(scene);
      }
      assert.equal(lookupCount, 1, '稳态帧应命中 cachedMapRoots，不重复扫描全场景 TransformNode');
    } finally {
      editorRuntime.dispose();
      markerRuntime.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

test('PaintingLineStopperInteractionRuntime 相机移动原地 updateVerticesData 零 VBO 重建，拾取盒关闭颜色写入', () => {
  withMockOffscreenCanvas(() => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('camera', new Vector3(0, 8, -20), scene);
    camera.setTarget(new Vector3(15, 0, 0));
    const mapRoot = new TransformNode('stopper_map', scene);
    const declaration = createSyntheticDeclaration();
    const runtime = new PaintingLineStopperInteractionRuntime(scene, 'gen-1');
    try {
      const options = { mapEntityId: 'map-1', mapRoot, declaration, enabled: true };
      runtime.sync(options);
      scene.render();

      const pickMesh = scene.getMeshByName('gen-1_paintingLineStopperPicks');
      const pinMesh = scene.getMeshByName('gen-1_paintingLineStopperMarkers');
      const labelMesh = scene.getMeshByName('gen-1_paintingLineStopperLabels_0');
      assert.ok(pickMesh && pinMesh && labelMesh);
      assert.equal(pickMesh.material.disableDepthWrite, true);
      assert.equal(pickMesh.material.disableColorWrite, true);
      assert.equal(pickMesh.material.isFrozen, true);
      assert.equal(pinMesh.material.isFrozen, true);
      assert.equal(labelMesh.material.isFrozen, true);
      assert.equal(pinMesh.alwaysSelectAsActiveMesh, false);
      assert.equal(labelMesh.alwaysSelectAsActiveMesh, false);
      assert.equal(pinMesh.receiveShadows, false);
      assert.equal(labelMesh.receiveShadows, false);
      assert.equal(pinMesh.metadata?.paintingLineStopperBatch, true);

      let setCalls = 0;
      let updateCalls = 0;
      const origSet = labelMesh.setVerticesData.bind(labelMesh);
      const origUpdate = labelMesh.updateVerticesData.bind(labelMesh);
      labelMesh.setVerticesData = (...args) => { setCalls += 1; return origSet(...args); };
      labelMesh.updateVerticesData = (...args) => { updateCalls += 1; return origUpdate(...args); };

      // 静止帧连续 sync 不触发任何顶点更新
      for (let i = 0; i < 5; i += 1) runtime.sync(options);
      assert.equal(setCalls, 0);
      assert.equal(updateCalls, 0);

      // 相机移动 3 次必须全部走原地 updateVerticesData，0 次 setVerticesData
      for (let i = 1; i <= 3; i += 1) {
        camera.position.x = i * 4;
        camera.computeWorldMatrix(true);
        runtime.sync(options);
      }
      assert.equal(setCalls, 0, '相机移动时不应重建 VBO (setVerticesData)');
      assert.equal(updateCalls, 3, '相机移动时应原地 updateVerticesData');
    } finally {
      runtime.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

test('PaintingLineStopperInteractionRuntime 在 mapRoot 初始禁用后启用时仍正确计算标签世界坐标与包围盒', () => {
  withMockOffscreenCanvas(() => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('camera', new Vector3(0, 8, -20), scene);
    camera.setTarget(new Vector3(15, 0, 0));
    const mapRoot = new TransformNode('stopper_map_disabled', scene);
    mapRoot.position.set(10, 2, 5);
    mapRoot.setEnabled(false);
    const declaration = createSyntheticDeclaration();
    const runtime = new PaintingLineStopperInteractionRuntime(scene, 'gen-disabled');
    try {
      const options = { mapEntityId: 'map-1', mapRoot, declaration, enabled: true };
      runtime.sync(options);
      const labelMesh = scene.getMeshByName('gen-disabled_paintingLineStopperLabels_0');
      const pinMesh = scene.getMeshByName('gen-disabled_paintingLineStopperMarkers');
      const pickMesh = scene.getMeshByName('gen-disabled_paintingLineStopperPicks');
      assert.ok(labelMesh && pinMesh && pickMesh);
      assert.equal(labelMesh.isEnabled(), false);
      assert.equal(pinMesh.isEnabled(), false);
      assert.equal(pickMesh.isEnabled(), false);

      // 保持 mapRoot 变换不变仅恢复启用，不得因禁用期缓存了矩阵而让标签停留在原点。
      mapRoot.setEnabled(true);
      runtime.sync(options);
      assert.equal(labelMesh.isEnabled(), true);
      assert.equal(pinMesh.isEnabled(), true);
      assert.equal(pickMesh.isEnabled(), true);

      const expectedBounds = runtime.getStopperWorldBounds(
        createPaintingLineStopperRuntimeEntityId('gen-disabled', declaration.segments[0].from),
      );
      assert.ok(expectedBounds);
      const expectedFirstX = (expectedBounds.minimum.x + expectedBounds.maximum.x) / 2;
      const expectedFirstY = (expectedBounds.minimum.y + expectedBounds.maximum.y) / 2;
      const expectedFirstZ = (expectedBounds.minimum.z + expectedBounds.maximum.z) / 2;

      const center = labelMesh.getBoundingInfo().boundingBox.centerWorld;
      assert.ok(center.x >= expectedFirstX, `标签包围盒 X 应位于停止器世界坐标而非原点，实际为 ${center.x}`);
      assert.ok(center.y > expectedFirstY, `标签包围盒 Y 应位于停止器世界坐标而非原点，实际为 ${center.y}`);
      assert.ok(Math.abs(center.z - expectedFirstZ) < 1e-4 || center.z >= expectedFirstZ, `标签包围盒 Z 应位于停止器世界坐标而非原点，实际为 ${center.z}`);

      const positions = labelMesh.getVerticesData('position');
      assert.ok(positions && positions.length >= 12);
      const firstQuadCenterX = (positions[0] + positions[3] + positions[6] + positions[9]) / 4;
      const firstQuadCenterY = (positions[1] + positions[4] + positions[7] + positions[10]) / 4;
      const firstQuadCenterZ = (positions[2] + positions[5] + positions[8] + positions[11]) / 4;
      assert.ok(Math.abs(firstQuadCenterX - expectedFirstX) < 1e-4, `首块标签顶点 X 应位于停止器世界坐标 ${expectedFirstX}，实际为 ${firstQuadCenterX}`);
      assert.ok(firstQuadCenterY > expectedFirstY, `首块标签顶点 Y 应高于球体中心 ${expectedFirstY}，实际为 ${firstQuadCenterY}`);
      assert.ok(Math.abs(firstQuadCenterZ - expectedFirstZ) < 1e-4, `首块标签顶点 Z 应位于停止器世界坐标 ${expectedFirstZ}，实际为 ${firstQuadCenterZ}`);
    } finally {
      runtime.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

test('PaintingLineStopperInteractionRuntime 早于 GLB 挂载时不受 normalizeModelContentOrigin 平移偏移', () => {
  withMockOffscreenCanvas(() => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('camera', new Vector3(0, 8, -20), scene);
    camera.setTarget(new Vector3(15, 0, 0));
    const mapRoot = new TransformNode('stopper_map_race', scene);
    const contentRoot = new TransformNode('stopper_map_content', scene);
    contentRoot.parent = mapRoot;
    const declaration = createSyntheticDeclaration();
    const runtime = new PaintingLineStopperInteractionRuntime(scene, 'gen-race');
    try {
      const options = { mapEntityId: 'map-race', mapRoot, declaration, enabled: true };
      runtime.sync(options);

      // 模拟大 GLB 稍后加载完成且内容网格偏离原点。
      const body = MeshBuilder.CreateBox('track_body', { width: 4, height: 2, depth: 4 }, scene);
      body.parent = contentRoot;
      body.position.set(25, 4, -12);

      const controller = Object.create(ModelAssetRuntimeController.prototype);
      assert.equal(controller.normalizeModelContentOrigin({ root: mapRoot, contentRoot }), 'bounds-bottom');

      const pinMesh = scene.getMeshByName('gen-race_paintingLineStopperMarkers');
      const pickMesh = scene.getMeshByName('gen-race_paintingLineStopperPicks');
      const labelMesh = scene.getMeshByName('gen-race_paintingLineStopperLabels_0');
      assert.ok(pinMesh && pickMesh && labelMesh);
      assert.ok(Vector3.Distance(pinMesh.position, Vector3.Zero()) < 1e-6);
      assert.ok(Vector3.Distance(pickMesh.position, Vector3.Zero()) < 1e-6);

      const stopperId = declaration.segments[0].from;
      const bounds = runtime.getStopperWorldBounds(createPaintingLineStopperRuntimeEntityId('gen-race', stopperId));
      assert.ok(bounds);
      const pinMatrices = pinMesh.thinInstanceGetWorldMatrices();
      const firstPinCenter = pinMatrices[0].getTranslation();
      const boundsCenter = bounds.minimum.add(bounds.maximum).scale(0.5);
      assert.ok(
        Vector3.Distance(firstPinCenter, boundsCenter) < 1e-4,
        `停止器球体世界位置应与聚焦包围盒中心一致，actual=${firstPinCenter.toString()} expected=${boundsCenter.toString()}`,
      );
    } finally {
      runtime.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

test('PaintingLineCarrierBatchRenderer 20 车容量复用、稀疏上传、偏心包围盒刷新与同 renderId 同步', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(0, 12, -35), scene);
  camera.setTarget(new Vector3(0, 0, 0));
  scene.render();

  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  const sharedMaterial = new StandardMaterial('carrier_mat', scene);
  const templateBox = MeshBuilder.CreateBox('part_body', { size: 1 }, scene);
  templateBox.material = sharedMaterial;
  // 制造偏心几何体，验证 isInstanceOutsideBounds 正确变换 localCenter
  templateBox.bakeTransformIntoVertices(Matrix.Translation(2, 0, 0));
  templateBox.setEnabled(false);

  const entries = [];
  for (let i = 0; i < 20; i += 1) {
    const root = new TransformNode(`carrier_${i}`, scene);
    root.position.set((i - 10) * 1.2, 0, 0);
    const part = templateBox.clone('part_body', root);
    part.setEnabled(true);
    part.metadata = { skidNo: `SKID_${i}` };
    root.computeWorldMatrix(true);
    part.computeWorldMatrix(true);
    entries.push({
      key: `SKID_${i}`,
      root,
      dirty: true,
      minimumWorld: new Vector3(root.position.x - 1, -1, -1),
      maximumWorld: new Vector3(root.position.x + 3, 1, 1),
    });
  }

  try {
    renderer.sync(entries);
    const batchMesh = scene.meshes.find(mesh => mesh.metadata?.paintingLineCarrierBatch === true);
    assert.ok(batchMesh);
    assert.equal(batchMesh.thinInstanceCount, 20);
    // 被接管的原车网格必须标记为 suppressed
    const firstSourcePart = entries[0].root.getChildMeshes(false)[0];
    assert.equal(isPaintingLineCarrierSourceMeshSuppressed(firstSourcePart), true);

    let setBufferCalls = 0;
    let fullUpdateCalls = 0;
    let partialUpdateCalls = 0;
    let refreshBoundsCalls = 0;
    const origSetBuffer = batchMesh.thinInstanceSetBuffer.bind(batchMesh);
    const origFullUpdate = batchMesh.thinInstanceBufferUpdated.bind(batchMesh);
    const origPartialUpdate = batchMesh.thinInstancePartialBufferUpdate.bind(batchMesh);
    const origRefreshBounds = batchMesh.thinInstanceRefreshBoundingInfo.bind(batchMesh);
    batchMesh.thinInstanceSetBuffer = (...args) => { setBufferCalls += 1; return origSetBuffer(...args); };
    batchMesh.thinInstanceBufferUpdated = (...args) => { fullUpdateCalls += 1; return origFullUpdate(...args); };
    batchMesh.thinInstancePartialBufferUpdate = (...args) => { partialUpdateCalls += 1; return origPartialUpdate(...args); };
    batchMesh.thinInstanceRefreshBoundingInfo = (...args) => { refreshBoundsCalls += 1; return origRefreshBounds(...args); };

    // A. 单车进出视锥（20 -> 19 -> 20）必须复用预分配容量，0 次 thinInstanceSetBuffer
    entries[19].minimumWorld.set(500, 0, 500);
    entries[19].maximumWorld.set(502, 2, 502);
    renderer.sync(entries);
    assert.equal(batchMesh.thinInstanceCount, 19);
    assert.equal(setBufferCalls, 0, '视锥裁切缩容不应重新创建 GPU Buffer');

    entries[19].minimumWorld.set(9.8, -1, -1);
    entries[19].maximumWorld.set(13.8, 1, 1);
    renderer.sync(entries);
    assert.equal(batchMesh.thinInstanceCount, 20);
    assert.equal(setBufferCalls, 0, '视锥裁切回升在容量内不应重新创建 GPU Buffer');

    // B. 仅 1 辆车在既有包围盒内部微移：走稀疏局部上传，不触发全量上传，不刷新包围盒
    fullUpdateCalls = 0;
    partialUpdateCalls = 0;
    refreshBoundsCalls = 0;
    entries[10].root.position.x += 0.2;
    entries[10].dirty = true;
    renderer.sync(entries);
    assert.equal(partialUpdateCalls, 1, '单车变化应走局部缓冲上传');
    assert.equal(fullUpdateCalls, 0, '单车变化不应全量上传矩阵缓冲');
    assert.equal(refreshBoundsCalls, 0, '仍在既有包围盒内不应刷新包围盒');

    // C. 同 renderId 下连续第二次移动且移出包围盒：必须同步最新矩阵并触发包围盒刷新
    entries[10].root.position.set(18, 0, 0);
    entries[10].dirty = true;
    renderer.sync(entries);
    assert.equal(partialUpdateCalls, 2);
    assert.equal(refreshBoundsCalls, 1, '车辆移出旧包围盒必须立刻刷新批次包围盒');
    const matrixData = batchMesh._thinInstanceDataStorage.matrixData;
    assert.ok(Math.abs(matrixData[10 * 16 + 12] - 18) < 1e-4, '同 renderId 连续移动矩阵必须实时同步');

    renderer.dispose();
    assert.equal(isPaintingLineCarrierSourceMeshSuppressed(firstSourcePart), false, '释放后应解除原网格阴影抑制');
  } finally {
    renderer.dispose();
    templateBox.dispose();
    sharedMaterial.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineGeneratorRuntime 与 PaintingLineTrafficRuntime 静止帧零强算、行驶时零全树包围盒递归且支持动态缩放', () => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(15, 10, -30), scene);
  camera.setTarget(new Vector3(15, 0, 0));
  const sharedMaterial = new StandardMaterial('synthetic_carrier_mat', scene);
  const declaration = createSyntheticDeclaration();
  const mapRoot = new TransformNode('gen_map_root', scene);
  const ownerRoot = new TransformNode('gen_owner_root', scene);
  const singleCarrier = createSyntheticCarrier(scene, 'single', sharedMaterial);

  const config = createDefaultPaintingLineGeneratorConfig('model');
  config.route.mapEntityId = 'map-1';
  config.route.trackId = 'main';
  config.drive.mode = 'demo';
  config.drive.speedMetersPerSecond = 2;
  config.targetEntityId = 'carrier-1';

  const generatorRuntime = new PaintingLineGeneratorRuntime(
    'gen-demo',
    scene,
    ownerRoot,
    id => id === 'carrier-1' ? singleCarrier.root : null,
    id => id === 'carrier-1' ? singleCarrier.declaration : null,
    id => id === 'map-1' ? { root: mapRoot, declaration } : null,
    () => true,
    new Map(),
    config,
    null,
  );

  const createdRoots = [];
  const trafficRuntime = new PaintingLineTrafficRuntime(
    scene,
    ownerRoot,
    declaration,
    skidNo => {
      const built = createSyntheticCarrier(scene, `traffic_${skidNo}`, sharedMaterial);
      createdRoots.push(built.root);
      return {
        getRoot: () => built.root.isDisposed() ? null : built.root,
        getRigDeclaration: () => built.declaration,
        getError: () => null,
        dispose: () => { if (!built.root.isDisposed()) built.root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 2, vehicleGapMeters: 0.5 },
    { kind: 'model', assetId: 'synthetic', displayName: '合成小车' },
  );

  try {
    // 1. GeneratorRuntime 静止 mapRoot 下连续 tick 不强算 mapRoot._childUpdateId
    generatorRuntime.tick(0.05);
    ensureSyncedWorldMatrix(mapRoot);
    const mapUpdateIdBefore = mapRoot._childUpdateId;
    for (let i = 0; i < 10; i += 1) generatorRuntime.tick(0.05);
    assert.equal(mapRoot._childUpdateId, mapUpdateIdBefore, 'mapRoot 静止时 GeneratorRuntime 不应强算其世界矩阵');
    assert.equal(generatorRuntime.getStatus().state, 'ready');

    // 移动 mapRoot 后必须立即重算并跟进
    mapRoot.position.set(4, 0, 2);
    generatorRuntime.tick(0.05);
    assert.ok(mapRoot._childUpdateId > mapUpdateIdBefore);

    // 2. TrafficRuntime 行驶时不逐帧调用 getHierarchyBoundingVectors，且支持 ownerRoot 动态缩放
    const publish = (queue, seq) => ingestDeviceTelemetryMessage(
      'dt/factory/logistics/stopper_tz/ST1/twindatadriven/joint',
      JSON.stringify({ seq, data: [{ p: 'occupiedSkidNos', v: queue }] }),
      { receivedAt: seq },
    );
    publish(['A'], 1);
    trafficRuntime.tick(0.05);
    assert.equal(createdRoots.length, 1);

    const carRoot = createdRoots[0];
    let hierarchyBoundsCalls = 0;
    const origHierarchyBounds = carRoot.getHierarchyBoundingVectors.bind(carRoot);
    carRoot.getHierarchyBoundingVectors = (...args) => {
      hierarchyBoundsCalls += 1;
      return origHierarchyBounds(...args);
    };

    publish([], 2);
    for (let i = 0; i < 10; i += 1) {
      trafficRuntime.tick(0.05);
    }
    assert.equal(hierarchyBoundsCalls, 0, '车辆行驶帧不应全树递归 getHierarchyBoundingVectors');

    const visual = [...trafficRuntime.visuals.values()][0];
    const radiusBeforeScale = (visual.maximumWorld.x - visual.minimumWorld.x) * 0.5;
    ownerRoot.scaling.setAll(2);
    trafficRuntime.tick(0.05);
    const radiusAfterScale = (visual.maximumWorld.x - visual.minimumWorld.x) * 0.5;
    assert.ok(Math.abs(radiusAfterScale / radiusBeforeScale - 2) < 0.05, 'ownerRoot 缩放后保守包围盒半径应按比例同步更新');
  } finally {
    trafficRuntime.dispose();
    generatorRuntime.dispose();
    deviceTelemetryStore.clear();
    sharedMaterial.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineStaticMeshBatcher 无损合并静态碎片、支持 InstancedMesh/LINES、faceId 选段反查与临时高亮还原', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mapRoot = new TransformNode('map-static_modelRoot', scene);
  const contentRoot = new TransformNode('map-static_modelContentRoot', scene);
  contentRoot.parent = mapRoot;
  mapRoot.position.set(10, 2, -5);
  mapRoot.rotation.y = Math.PI / 4;

  const carryMat = new PBRMaterial('Mat_Track_Carry_White', scene);
  const switchMatA = new PBRMaterial('Mat_Switch_A', scene);
  const switchMatB = new PBRMaterial('Mat_Switch_B', scene);
  const lineMat = new StandardMaterial('default_line_mat', scene);
  lineMat.fillMode = Constants.MATERIAL_LineListDrawMode;
  const glassMat = new PBRMaterial('Mat_Room_Glass', scene);
  glassMat.subSurface.isRefractionEnabled = true;

  const carryGroup = new TransformNode('EQ_04_CarryTrack', scene);
  carryGroup.parent = contentRoot;
  const lineGroup = new TransformNode('EQ_04_Centerlines', scene);
  lineGroup.parent = contentRoot;
  const switchGroup = new TransformNode('EQ_04_Switches', scene);
  switchGroup.parent = contentRoot;

  // 1. 构造 12 段轨道（6 个普通 Mesh + 6 个共享 InstancedMesh），每段带独立位置与旋转
  const segments = [];
  const trackTemplate = MeshBuilder.CreateBox('track_template', { width: 4, height: 0.3, depth: 0.4 }, scene);
  trackTemplate.material = carryMat;
  trackTemplate.setEnabled(false);

  const segmentMeshes = [];
  let originalTriangles = 0;
  for (let i = 0; i < 12; i += 1) {
    const id = `ST${i}_ST${i + 1}`;
    segments.push({
      id,
      sourceNode: id,
      from: `ST${i}`,
      to: `ST${i + 1}`,
      kind: 'segment',
      geometry: { kind: 'line', path: `${i * 5},0,0;${(i + 1) * 5},0,0` },
    });
    const mesh = i < 6
      ? MeshBuilder.CreateBox(id, { width: 4, height: 0.3, depth: 0.4 }, scene)
      : trackTemplate.createInstance(id);
    if (i < 6) mesh.material = carryMat;
    mesh.parent = carryGroup;
    mesh.position.set(i * 5, 4.1, (i % 3) * 2);
    mesh.rotation.y = (i % 4) * 0.25;
    segmentMeshes.push(mesh);
    originalTriangles += trackTemplate.getTotalIndices() / 3;
  }

  // 2. 构造 20 条 LINES 中心线
  for (let i = 0; i < 20; i += 1) {
    const lineMesh = new Mesh(`CL_${i}`, scene);
    lineMesh.setVerticesData('position', [0, 0, 0, 5, 0, 0], false);
    lineMesh.setIndices([0, 1]);
    lineMesh.material = lineMat;
    lineMesh.overrideRenderingFillMode = Constants.MATERIAL_LineListDrawMode;
    lineMesh.parent = lineGroup;
    lineMesh.position.set(i * 5, 4.11, 0);
  }

  // 3. 构造 16 个静态道岔碎片（2 材质）
  for (let i = 0; i < 16; i += 1) {
    const part = MeshBuilder.CreateBox(`SW_${i}`, { size: 0.5 }, scene);
    part.material = i % 2 === 0 ? switchMatA : switchMatB;
    part.parent = switchGroup;
    part.position.set(i * 4, 4.2, -3);
    originalTriangles += part.getTotalIndices() / 3;
  }

  // 4. 构造 1 块带折射的玻璃网格（应自动跳过合批，保持原样）
  const glassMesh = MeshBuilder.CreateBox('Room_Glass', { width: 3, height: 3, depth: 0.1 }, scene);
  glassMesh.material = glassMat;
  glassMesh.parent = contentRoot;
  glassMesh.position.set(20, 2, 10);
  originalTriangles += glassMesh.getTotalIndices() / 3;

  const declaration = {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'synthetic.glb',
    sourceGlbSha256: 'c'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments,
    tracks: [{ id: 'main', name: '主线', closed: false, segmentIds: segments.map(s => s.id) }],
  };

  // 记录合批前 segmentMeshes[7]（InstancedMesh）的一个世界顶点坐标做无损几何校验
  mapRoot.computeWorldMatrix(true);
  contentRoot.computeWorldMatrix(true);
  segmentMeshes[7].computeWorldMatrix(true);
  const sampleVertexBefore = Vector3.TransformCoordinates(
    new Vector3(
      trackTemplate.getVerticesData('position')[0],
      trackTemplate.getVerticesData('position')[1],
      trackTemplate.getVerticesData('position')[2],
    ),
    segmentMeshes[7].getWorldMatrix(),
  );

  const batch = createPaintingLineStaticMeshBatch({
    scene,
    mapRoot,
    contentRoot,
    declaration,
    entityId: 'map-static',
  });

  try {
    assert.ok(batch);
    const metrics = batch.getMetrics();
    assert.equal(metrics.sourceMeshCount, 49);
    assert.equal(metrics.batchedSourceMeshCount, 48, '48 个静态/线段/轨道网格应全部合批');
    assert.equal(metrics.skippedMeshCount, 1, '带折射的玻璃网格应保持独立');
    assert.ok(metrics.mergedMeshCount <= 4, `合批网格数应压至 <= 4，实际 ${metrics.mergedMeshCount}`);
    assert.ok(metrics.finalDrawCallCount <= 5, `总 Draw Call 应从 49 降至 <= 5，实际 ${metrics.finalDrawCallCount}`);

    // 验证合并后总三角面数 100% 守恒
    let mergedTriangles = glassMesh.getTotalIndices() / 3;
    for (const m of batch.batchMeshes) {
      const fm = m.overrideRenderingFillMode ?? m.material?.fillMode ?? Constants.MATERIAL_TriangleFillMode;
      if (fm === Constants.MATERIAL_TriangleFillMode) mergedTriangles += m.getTotalIndices() / 3;
    }
    assert.equal(mergedTriangles, originalTriangles, '合批前后总三角面数必须精确守恒');

    // 验证源网格全部保留在层级树中且处于隐藏抑制状态，玻璃网格未受影响
    assert.equal(glassMesh.isVisible, true);
    assert.equal(isPaintingLineCarrierSourceMeshSuppressed(glassMesh), false);
    for (const segMesh of segmentMeshes) {
      assert.equal(segMesh.isVisible, false);
      assert.equal(segMesh.isEnabled(false), false);
      assert.equal(isPaintingLineCarrierSourceMeshSuppressed(segMesh), true);
    }

    // 验证合批 carryTrack 网格的 faceId 反查 100% 准确且烘焙坐标无损
    const carryBatchMesh = batch.batchMeshes.find(m => Array.isArray(m.metadata?.paintingLineSegmentFaceRanges));
    assert.ok(carryBatchMesh);
    const ranges = carryBatchMesh.metadata.paintingLineSegmentFaceRanges;
    assert.equal(ranges.length, 12);
    const seg7Range = ranges.find(r => r.segmentId === 'ST7_ST8');
    assert.ok(seg7Range);
    assert.equal(resolvePaintingLineSourceSegmentId(carryBatchMesh, declaration, seg7Range.startFace), 'ST7_ST8');
    assert.equal(resolvePaintingLineSourceSegmentId(carryBatchMesh, declaration, seg7Range.endFace), 'ST7_ST8');

    // 验证烘焙进 carryBatchMesh 的 ST7_ST8 顶点在 mapRoot 变换下与合批前误差 < 1e-4
    carryBatchMesh.computeWorldMatrix(true);
    const batchPos = carryBatchMesh.getVerticesData('position');
    const batchIndices = carryBatchMesh.getIndices();
    const seg7VertexIndex = batchIndices[seg7Range.startFace * 3];
    const sampleVertexAfter = Vector3.TransformCoordinates(
      new Vector3(batchPos[seg7VertexIndex * 3], batchPos[seg7VertexIndex * 3 + 1], batchPos[seg7VertexIndex * 3 + 2]),
      carryBatchMesh.getWorldMatrix(),
    );
    assert.ok(Vector3.Distance(sampleVertexBefore, sampleVertexAfter) < 1e-4, 'InstancedMesh 烘焙顶点世界位置必须与原网格一致');

    // 验证选段高亮临时唤醒 1 段原网格，取消选段后重新隐藏
    const foundSeg7 = collectPaintingLineSourceMeshes(mapRoot, declaration, 'ST7_ST8');
    assert.deepEqual(foundSeg7, [segmentMeshes[7]]);
    setPaintingLineStaticHighlightOverride(mapRoot, foundSeg7);
    assert.equal(segmentMeshes[7].isEnabled(false), true);
    assert.equal(segmentMeshes[7].isVisible, true);
    assert.equal(segmentMeshes[0].isEnabled(false), false);
    setPaintingLineStaticHighlightOverride(mapRoot, []);
    assert.equal(segmentMeshes[7].isEnabled(false), false);
    assert.equal(segmentMeshes[7].isVisible, false);

    // 验证释放后源网格 100% 恢复，共享源材质未销毁
    batch.dispose();
    assert.equal(scene.materials.includes(carryMat), true, '释放合批网格不得误删共享源材质');
    for (const segMesh of segmentMeshes) {
      assert.equal(segMesh.isEnabled(false), true);
      assert.equal(segMesh.isVisible, true);
      assert.equal(isPaintingLineCarrierSourceMeshSuppressed(segMesh), false);
    }
  } finally {
    batch?.dispose();
    trackTemplate.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('SceneTransmissionRuntime 折射网格在视锥外自动暂停离屏全场景重绘，入镜立刻恢复且剔除已抑制源网格', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('camera', new Vector3(0, 5, -20), scene);
  camera.setTarget(new Vector3(0, 0, 0));
  scene.render();

  const opaqueVisible = MeshBuilder.CreateBox('opaque_visible', { size: 2 }, scene);
  const opaqueSuppressed = MeshBuilder.CreateBox('opaque_suppressed', { size: 2 }, scene);
  markPaintingLineCarrierSourceMeshSuppressed(opaqueSuppressed, true);

  const glass = MeshBuilder.CreateBox('Room_03_Green_GrindSeal_Glass', { size: 2 }, scene);
  glass.position.set(500, 0, 500);
  glass.computeWorldMatrix(true);

  const opaqueTarget = new RenderTargetTexture('opaqueSceneTexture', 256, scene, true);
  opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
  const opaqueCache = [opaqueVisible, opaqueSuppressed];
  const transparentCache = [glass];
  opaqueTarget.renderList = opaqueCache;
  scene._transmissionHelper = {
    getOpaqueTarget: () => opaqueTarget,
    _opaqueMeshesCache: opaqueCache,
    _transparentMeshesCache: transparentCache,
  };

  const transmissionRuntime = new SceneTransmissionRuntime(scene);
  try {
    // 1. 玻璃在视锥外：暂停离屏折射渲染（_shouldRender === false），且 renderList 自动排除被抑制源网格
    scene.onBeforeRenderTargetsRenderObservable.notifyObservers(scene);
    assert.equal(opaqueTarget.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONCE);
    assert.equal(opaqueTarget._shouldRender(), false, '折射网格在视锥外时当帧必须跳过离屏重绘');
    assert.deepEqual([...opaqueTarget.renderList], [opaqueVisible], '折射通道必须排除被合批/薄实例抑制的原网格');
    assert.equal(transmissionRuntime.getMetrics().opaqueTargetSkippedFrames, 1);

    // 2. 玻璃进入相机视野：立刻恢复逐帧全画质实时渲染
    glass.position.set(0, 0, 0);
    glass.computeWorldMatrix(true);
    scene.onBeforeRenderTargetsRenderObservable.notifyObservers(scene);
    assert.equal(opaqueTarget.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME);
    assert.equal(opaqueTarget._shouldRender(), true, '折射网格入镜首帧必须立即恢复实时渲染');
    assert.equal(transmissionRuntime.getMetrics().opaqueTargetRenderedFrames, 1);

    // 3. 解除抑制后，renderList 自动恢复同步
    markPaintingLineCarrierSourceMeshSuppressed(opaqueSuppressed, false);
    scene.onBeforeRenderTargetsRenderObservable.notifyObservers(scene);
    assert.deepEqual([...opaqueTarget.renderList], [opaqueVisible, opaqueSuppressed]);

    // 4. 玻璃隐藏时再次暂停；dispose 后恢复原状态
    glass.setEnabled(false);
    scene.onBeforeRenderTargetsRenderObservable.notifyObservers(scene);
    assert.equal(opaqueTarget.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONCE);
    assert.equal(opaqueTarget._shouldRender(), false);

    transmissionRuntime.dispose();
    assert.equal(opaqueTarget.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME);
    assert.equal(opaqueTarget.renderList, opaqueCache);
  } finally {
    markPaintingLineCarrierSourceMeshSuppressed(opaqueSuppressed, false);
    transmissionRuntime.dispose();
    opaqueTarget.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineStaticMeshBatcher 支持真实 glTF __root__ 负行列式镜像合批、绕序翻转与 scene.meshes 移出还原', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mapRoot = new TransformNode('gltf_map_modelRoot', scene);
  const contentRoot = new TransformNode('gltf_map_modelContentRoot', scene);
  contentRoot.parent = mapRoot;
  // 模拟 Babylon glTF Loader 默认生成的右手转左手镜像根节点
  const gltfRoot = new TransformNode('__root__', scene);
  gltfRoot.scaling.set(1, 1, -1);
  gltfRoot.parent = contentRoot;

  const trackMat = new PBRMaterial('Mat_GLTF_SingleSided', scene);
  trackMat.backFaceCulling = true;
  const lineMat = new StandardMaterial('Mat_GLTF_Lines', scene);
  lineMat.fillMode = Constants.MATERIAL_LineListDrawMode;

  const carryGroup = new TransformNode('EQ_04_CarryTrack', scene);
  carryGroup.parent = gltfRoot;
  const segments = [];
  const sourceMeshes = [];
  for (let i = 0; i < 6; i += 1) {
    const id = `GLTF_SEG_${i}`;
    segments.push({
      id,
      sourceNode: id,
      from: `A${i}`,
      to: `A${i + 1}`,
      kind: 'segment',
      geometry: { kind: 'line', path: `${i * 4},0,0;${(i + 1) * 4},0,0` },
    });
    const box = MeshBuilder.CreateBox(id, { width: 2, height: 0.4, depth: 0.5 }, scene);
    box.material = trackMat;
    box.sideOrientation = Material.ClockWiseSideOrientation;
    // 附带切线缓冲以验证镜像变换下 tangent.w 手性取反
    const vCount = box.getTotalVertices();
    const tangents = new Float32Array(vCount * 4);
    for (let v = 0; v < vCount; v += 1) {
      tangents[v * 4] = 1;
      tangents[v * 4 + 3] = 1;
    }
    box.setVerticesData('tangent', tangents, false, 4);
    box.parent = carryGroup;
    box.position.set(i * 4, 1, 2);
    sourceMeshes.push(box);
  }

  const lineA = new Mesh('CL_GLTF_0', scene);
  lineA.setVerticesData('position', [0, 0, 0, 2, 0, 1], false);
  lineA.setIndices([0, 1]);
  lineA.material = lineMat;
  lineA.overrideRenderingFillMode = Constants.MATERIAL_LineListDrawMode;
  lineA.parent = gltfRoot;

  const lineB = new Mesh('CL_GLTF_1', scene);
  lineB.setVerticesData('position', [2, 0, 1, 4, 0, 2], false);
  lineB.setIndices([0, 1]);
  lineB.material = lineMat;
  lineB.overrideRenderingFillMode = Constants.MATERIAL_LineListDrawMode;
  lineB.parent = gltfRoot;

  const declaration = {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'gltf.glb',
    sourceGlbSha256: 'd'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments,
    tracks: [{ id: 'main', name: '主线', closed: false, segmentIds: segments.map(s => s.id) }],
  };

  mapRoot.computeWorldMatrix(true);
  sourceMeshes[0].computeWorldMatrix(true);
  assert.ok(sourceMeshes[0].getWorldMatrix().determinant() < 0, '前置：glTF __root__ 下源网格必须为负行列式');
  const origIndices0 = [...sourceMeshes[0].getIndices()];
  const sceneCountBefore = scene.meshes.length;

  const batch = createPaintingLineStaticMeshBatch({
    scene,
    mapRoot,
    contentRoot,
    declaration,
    entityId: 'gltf_map',
  });

  try {
    assert.ok(batch, '真实 glTF 负行列式模型必须成功合批，不得全部跳过');
    assert.equal(batch.getMetrics().batchedSourceMeshCount, 8);
    assert.equal(batch.getMetrics().mergedMeshCount, 2, '6 个轨道块 + 2 条中心线应合并为 2 个批次');

    // 验证已合批源网格从 scene.meshes 移出，彻底退出每帧激活遍历
    for (const src of sourceMeshes) {
      assert.equal(scene.meshes.includes(src), false, '已合批源网格必须从 scene.meshes 移出');
    }
    assert.equal(scene.meshes.length, sceneCountBefore - 8 + 2);

    // 验证合并后的三角形绕序按负行列式精确翻转、保留源 sideOrientation (CW) 且切线 w 取反
    const carryBatch = batch.batchMeshes.find(m => Array.isArray(m.metadata?.paintingLineSegmentFaceRanges));
    assert.ok(carryBatch);
    assert.equal(carryBatch.sideOrientation, Material.ClockWiseSideOrientation);
    const mergedIndices = carryBatch.getIndices();
    assert.equal(mergedIndices[0], origIndices0[0]);
    assert.equal(mergedIndices[1], origIndices0[2], '负行列式三角形必须交换 (i1, i2) 保持正面朝向');
    assert.equal(mergedIndices[2], origIndices0[1], '负行列式三角形必须交换 (i1, i2) 保持正面朝向');
    const mergedTangents = carryBatch.getVerticesData('tangent');
    assert.ok(mergedTangents && mergedTangents[3] === -1, '负行列式镜像变换后切线手性 w 必须取反');

    // 选段高亮临时唤醒单段源网格时放回 scene.meshes，取消选段再次移出
    const foundSeg2 = collectPaintingLineSourceMeshes(mapRoot, declaration, 'GLTF_SEG_2');
    assert.deepEqual(foundSeg2, [sourceMeshes[2]], '移出 scene.meshes 后仍可通过 mapRoot 子树反查源段');
    setPaintingLineStaticHighlightOverride(mapRoot, foundSeg2);
    assert.equal(scene.meshes.includes(sourceMeshes[2]), true);
    assert.equal(sourceMeshes[2].isEnabled(false), true);
    setPaintingLineStaticHighlightOverride(mapRoot, []);
    assert.equal(scene.meshes.includes(sourceMeshes[2]), false);

    // dispose 后所有源网格完整放回 scene.meshes
    batch.dispose();
    for (const src of sourceMeshes) {
      assert.equal(scene.meshes.includes(src), true);
      assert.equal(src.isEnabled(false), true);
    }
  } finally {
    batch?.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineCarrierBatchRenderer 绕序翻转保留单面背面剔除、零材质克隆归并并移出隐藏源网格', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const singleSidedMat = new PBRMaterial('Mat_Link_Single', scene);
  singleSidedMat.backFaceCulling = true;
  const origMatSide = singleSidedMat.sideOrientation;
  const doubleSidedMat = new PBRMaterial('Mat_Frame_Double', scene);
  doubleSidedMat.backFaceCulling = false;

  // 共享模板源（模拟 SharedModelAssetCache 实例化出的 InstancedMesh 源）
  const linkTemplate = MeshBuilder.CreateBox('Link_Template', { width: 0.2, height: 0.15, depth: 0.3 }, scene);
  linkTemplate.material = singleSidedMat;
  linkTemplate.sideOrientation = Material.ClockWiseSideOrientation;
  linkTemplate.setEnabled(false);

  const wheelTemplate = MeshBuilder.CreateBox('Wheel_Template', { width: 0.25, height: 0.25, depth: 0.25 }, scene);
  wheelTemplate.material = doubleSidedMat;
  wheelTemplate.sideOrientation = Material.ClockWiseSideOrientation;
  wheelTemplate.setEnabled(false);

  const vehicleCount = 12;
  const linksPerCar = 10;
  const wheelsPerCar = 4;
  const entries = [];
  const allCarMeshes = [];

  for (let car = 0; car < vehicleCount; car += 1) {
    const root = new TransformNode(`car_${car}`, scene);
    root.position.set(car * 3, 0, 0);
    const gltfRoot = new TransformNode('__root__', scene);
    gltfRoot.scaling.set(1, 1, -1);
    gltfRoot.parent = root;
    const meta = {
      generatorEntityId: 'gen_1',
      sourceAssetCode: `SKID_${car}`,
      generatedUnitEntityId: `car_runtime_${car}`,
    };
    for (let l = 0; l < linksPerCar; l += 1) {
      const link = linkTemplate.createInstance(`Link_${String(l).padStart(2, '0')}`);
      link.parent = gltfRoot;
      link.position.set(l * 0.22, 0.5, 0.1);
      link.metadata = meta;
      allCarMeshes.push(link);
    }
    for (let w = 0; w < wheelsPerCar; w += 1) {
      const wheel = wheelTemplate.createInstance(`Wheel_${w}`);
      wheel.parent = gltfRoot;
      wheel.position.set(w * 0.6, 0.2, -0.2);
      wheel.metadata = meta;
      allCarMeshes.push(wheel);
    }
    root.computeWorldMatrix(true);
    entries.push({
      key: `SKID_${car}`,
      root,
      dirty: true,
      minimumWorld: new Vector3(car * 3 - 2, -1, -2),
      maximumWorld: new Vector3(car * 3 + 4, 2, 2),
    });
  }

  // 记录第 5 辆车第 3 节链节的精确原始世界矩阵与原始索引绕序
  const origLinkIndices = [...linkTemplate.getIndices()];
  const probeLink = allCarMeshes[5 * (linksPerCar + wheelsPerCar) + 3];
  probeLink.computeWorldMatrix(true);
  const expectedWorldBefore = probeLink.getWorldMatrix().clone();
  assert.ok(expectedWorldBefore.determinant() < 0, '前置：镜像链节必须为负行列式');

  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  try {
    renderer.sync(entries);

    // 1. 12 车 × (10 节链节 + 4 车轮) = 168 个源网格应合并成仅 2 个薄实例批次
    const metrics = renderer.getMetrics();
    assert.equal(metrics.batchCount, 2, `同几何同材质应归并为 2 个批次，实际 ${metrics.batchCount}`);
    assert.equal(metrics.instanceCount, vehicleCount);
    assert.equal(metrics.sourceMeshCount, vehicleCount * (linksPerCar + wheelsPerCar));

    const batchMeshes = scene.meshes.filter(m => m.metadata?.paintingLineCarrierBatch === true);
    assert.equal(batchMeshes.length, 2);
    const linkBatch = batchMeshes.find(m => m.name.includes('_Link_'));
    const wheelBatch = batchMeshes.find(m => m.name.includes('_Wheel_'));
    assert.ok(linkBatch, '镜像单面链节必须创建独立薄实例批次');
    assert.ok(wheelBatch, '双面车轮必须创建原材料薄实例载体');
    assert.equal(linkBatch.thinInstanceCount, vehicleCount * linksPerCar);
    assert.equal(wheelBatch.thinInstanceCount, vehicleCount * wheelsPerCar);
    assert.equal(linkBatch.material, singleSidedMat, '镜像单面零件应直接复用共享单面材质，无需克隆双面材质');
    assert.equal(linkBatch.material.backFaceCulling, true, '镜像单面批次必须保留硬件背面剔除');
    assert.equal(singleSidedMat.sideOrientation, origMatSide, '共享材质的 sideOrientation 不得被篡改');
    const mergedLinkIndices = linkBatch.getIndices();
    assert.ok(mergedLinkIndices && mergedLinkIndices.length === origLinkIndices.length);
    assert.equal(mergedLinkIndices[0], origLinkIndices[0]);
    assert.equal(mergedLinkIndices[1], origLinkIndices[2], '负行列式批次必须交换三角形 (i1, i2) 绕序');
    assert.equal(mergedLinkIndices[2], origLinkIndices[1], '负行列式批次必须交换三角形 (i1, i2) 绕序');
    assert.deepEqual([...linkTemplate.getIndices()], origLinkIndices, '独立几何翻转不得篡改共享模板源索引');

    // 2. 所有被薄实例接管的 168 个源网格（含全部镜像单面链节）必须从 scene.meshes 移出
    for (const src of allCarMeshes) {
      assert.equal(scene.meshes.includes(src), false, '已接管源小车网格必须从 scene.meshes 移出');
      assert.equal(src.isEnabled(false), false);
      assert.equal(isPaintingLineCarrierSourceMeshSuppressed(src), true);
    }

    // 3. 验证镜像链节薄实例最终世界矩阵 M_inst * W_batch 与原源网格世界矩阵一致
    const probeIndex = 5 * linksPerCar + 3;
    const instMatrix = Matrix.FromArray(linkBatch._thinInstanceDataStorage.matrixData, probeIndex * 16);
    const effectiveWorld = instMatrix.multiply(linkBatch.getWorldMatrix());
    for (let i = 0; i < 16; i += 1) {
      assert.ok(
        Math.abs(effectiveWorld.m[i] - expectedWorldBefore.m[i]) < 1e-5,
        `镜像链节薄实例世界矩阵第 ${i} 项偏差过大: ${effectiveWorld.m[i]} vs ${expectedWorldBefore.m[i]}`,
      );
    }
    assert.equal(linkBatch.metadata.generatedUnitInstances[probeIndex].sourceAssetCode, 'SKID_5');

    // 4. 移动第 5 辆车父节点后，即使源链节已移出 scene.meshes，其世界矩阵仍能正确同步到薄实例
    entries[5].root.position.x += 12.5;
    entries[5].dirty = true;
    renderer.sync(entries);
    const movedInst = Matrix.FromArray(linkBatch._thinInstanceDataStorage.matrixData, probeIndex * 16);
    const movedWorld = movedInst.multiply(linkBatch.getWorldMatrix());
    assert.ok(
      Math.abs(movedWorld.m[12] - (expectedWorldBefore.m[12] + 12.5)) < 1e-4,
      '移出 scene.meshes 后移动父节点，薄实例世界位置必须精确同步',
    );

    // 5. dispose 后全部源网格恢复并放回 scene.meshes
    renderer.dispose();
    for (const src of allCarMeshes) {
      assert.equal(scene.meshes.includes(src), true);
      assert.equal(src.isEnabled(false), true);
      assert.equal(isPaintingLineCarrierSourceMeshSuppressed(src), false);
    }
  } finally {
    renderer.dispose();
    linkTemplate.dispose();
    wheelTemplate.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('SceneTransmissionRuntime 通过 getCustomRenderList 仅渲染主相机视锥活跃不透明集', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('main_cam', new Vector3(0, 5, -20), scene);
  camera.setTarget(new Vector3(0, 0, 0));
  const otherCamera = new FreeCamera('other_cam', new Vector3(0, 50, -50), scene);

  const inViewA = MeshBuilder.CreateBox('in_view_a', { size: 2 }, scene);
  const inViewB = MeshBuilder.CreateBox('in_view_b', { size: 2 }, scene);
  inViewB.position.set(3, 0, 0);
  const inViewSuppressed = MeshBuilder.CreateBox('in_view_suppressed', { size: 2 }, scene);
  markPaintingLineCarrierSourceMeshSuppressed(inViewSuppressed, true);

  const outOfViewMeshes = [];
  for (let i = 0; i < 5; i += 1) {
    const far = MeshBuilder.CreateBox(`out_of_view_${i}`, { size: 2 }, scene);
    far.position.set(0, 0, -200 - i * 20);
    outOfViewMeshes.push(far);
  }
  const glass = MeshBuilder.CreateBox('Room_Glass', { size: 2 }, scene);
  glass.position.set(0, 0, -2);

  const opaqueTarget = new RenderTargetTexture('opaqueSceneTexture', 256, scene, true);
  opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
  const opaqueCache = [inViewA, inViewB, inViewSuppressed, ...outOfViewMeshes];
  opaqueTarget.renderList = opaqueCache;
  scene._transmissionHelper = {
    getOpaqueTarget: () => opaqueTarget,
    _opaqueMeshesCache: opaqueCache,
    _transparentMeshesCache: [glass],
  };

  const transmissionRuntime = new SceneTransmissionRuntime(scene);
  try {
    scene.render();
    assert.equal(typeof opaqueTarget.getCustomRenderList, 'function');
    const customList = opaqueTarget.getCustomRenderList(0, opaqueCache, opaqueCache.length);
    assert.ok(Array.isArray(customList));
    assert.deepEqual(
      customList.map(m => m.name).sort(),
      ['in_view_a', 'in_view_b'],
      '屏幕空间折射通道必须裁掉主相机背后/视锥外的 5 个不透明物体及已抑制源网格',
    );
    assert.equal(transmissionRuntime.getMetrics().lastActiveOpaqueCount, 2);

    // 绑定到非主相机时必须安全回退 null，不误裁非主相机视角
    opaqueTarget.activeCamera = otherCamera;
    assert.equal(opaqueTarget.getCustomRenderList(0, opaqueCache, opaqueCache.length), null);

    transmissionRuntime.dispose();
    assert.equal(opaqueTarget.getCustomRenderList, null);
  } finally {
    markPaintingLineCarrierSourceMeshSuppressed(inViewSuppressed, false);
    transmissionRuntime.dispose();
    opaqueTarget.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('LocatorFetchRuntime 无损合并同材质同属性模板子网格，大幅减少批次与材质克隆数', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const frameMat = new PBRMaterial('ZYF_EQ_QXGJ_frame', scene);
  const accentMat = new PBRMaterial('ZYF_EQ_QXGJ_accent', scene);
  const glbRoot = new TransformNode('__root__', scene);
  glbRoot.scaling.set(1, 1, -1);

  const templateMeshes = [];
  let expectedTriangles = 0;
  for (let i = 0; i < 12; i += 1) {
    const part = MeshBuilder.CreateBox(`frame_${i}`, { width: 0.4, height: 0.4, depth: 0.4 }, scene);
    part.parent = glbRoot;
    part.position.set(i * 0.5, 0.2, 0);
    part.sideOrientation = Material.ClockWiseSideOrientation;
    part.material = frameMat;
    templateMeshes.push(part);
    expectedTriangles += part.getTotalIndices() / 3;
  }
  for (let i = 0; i < 3; i += 1) {
    const part = MeshBuilder.CreateBox(`accent_${i}`, { width: 0.3, height: 0.3, depth: 0.3 }, scene);
    part.parent = glbRoot;
    part.position.set(i * 0.5, 0.8, 0);
    part.sideOrientation = Material.ClockWiseSideOrientation;
    part.material = accentMat;
    templateMeshes.push(part);
    expectedTriangles += part.getTotalIndices() / 3;
  }

  const runtime = new LocatorFetchRuntime(scene, 'loc_merge');
  try {
    const modelTarget = {
      kind: 'model',
      assetId: 'qxgj',
      displayName: '清洗挂具',
      modelAsset: { sourcePath: 'qxgj.glb', sourceUrl: 'qxgj.glb', assetRevision: null },
    };
    const records = [
      { containerCode: 'C1', containerType: 'box', isEmpty: false, locType: '', row: '1', column: 1, layer: 1, tier: 0, stackingRow: '1', stackingColumn: 1, stackingLayer: 1 },
      { containerCode: 'C2', containerType: 'box', isEmpty: false, locType: '', row: '1', column: 2, layer: 1, tier: 0, stackingRow: '1', stackingColumn: 2, stackingLayer: 1 },
    ];
    await runtime.applyRecords(
      records,
      { entityId: 'loc_merge' },
      { rowNumber: 1, assetId: 'L1' },
      { defaultTarget: modelTarget, rules: [] },
      (_loc, col) => Matrix.Translation(col * 3, 0, 0),
      async () => ({
        meshes: templateMeshes,
        dispose: () => {
          for (const m of templateMeshes) m.dispose();
          glbRoot.dispose();
        },
      }),
    );

    const batches = scene.meshes.filter(m => m.name.startsWith('fetch_batch_loc_merge_'));
    assert.equal(batches.length, 2, '12 个 frame + 3 个 accent 子网格应按材质无损合并为 2 个批次');
    assert.ok(batches.every(m => m.thinInstanceCount === 2));
    assert.ok(batches.every(m => m.sideOrientation === Material.ClockWiseSideOrientation));
    assert.equal(runtime.getTriangleStatistics().triangleCount, expectedTriangles * 2, '合批后总三角面数必须 100% 守恒');
  } finally {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineCarrierBatchRenderer 视锥边缘增减车时静止车整块复用矩阵缓存，且 >=65 实例内联 Arvo 包围盒与原生精确等价', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(15, 10, -40), scene);
  camera.setTarget(new Vector3(15, 0, 0));
  scene.render();

  const mat = new PBRMaterial('Mat_Chain_Fast', scene);
  mat.backFaceCulling = true;
  const linkTemplate = MeshBuilder.CreateBox('Fast_Link', { width: 0.3, height: 0.2, depth: 0.4 }, scene);
  linkTemplate.bakeTransformIntoVertices(Matrix.Translation(0.4, -0.15, 0.25));
  linkTemplate.material = mat;
  linkTemplate.sideOrientation = Material.ClockWiseSideOrientation;
  linkTemplate.setEnabled(false);

  const entries = [];
  const carParts = [];
  for (let car = 0; car < 10; car += 1) {
    const root = new TransformNode(`fast_car_${car}`, scene);
    root.position.set(car * 3, (car % 3) * 0.5, 0);
    root.rotation.y = car * 0.17;
    const gltfRoot = new TransformNode('__root__', scene);
    gltfRoot.scaling.set(1, 1, -1);
    gltfRoot.parent = root;
    const parts = [];
    for (let p = 0; p < 10; p += 1) {
      const inst = linkTemplate.createInstance(`Link_${p}`);
      inst.parent = gltfRoot;
      inst.position.set(p * 0.2, 0.1 * p, -0.05 * p);
      inst.metadata = { sourceAssetCode: `CAR_${car}` };
      parts.push(inst);
    }
    root.computeWorldMatrix(true);
    carParts.push(parts);
    entries.push({
      key: `CAR_${car}`,
      root,
      dirty: true,
      minimumWorld: new Vector3(car * 3 - 2, -2, -2),
      maximumWorld: new Vector3(car * 3 + 4, 3, 3),
    });
  }

  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  try {
    // 1. 10 车 × 10 链节 = 100 实例（>=65），验证内联 Arvo 极速包围盒与 Babylon 原生完全一致
    renderer.sync(entries);
    const batchMesh = scene.meshes.find(m => m.metadata?.paintingLineCarrierBatch === true);
    assert.ok(batchMesh);
    assert.equal(batchMesh.thinInstanceCount, 100);
    const fastMinWorld = batchMesh.getBoundingInfo().boundingBox.minimumWorld.clone();
    const fastMaxWorld = batchMesh.getBoundingInfo().boundingBox.maximumWorld.clone();

    batchMesh.thinInstanceRefreshBoundingInfo(false);
    const nativeMinWorld = batchMesh.getBoundingInfo().boundingBox.minimumWorld;
    const nativeMaxWorld = batchMesh.getBoundingInfo().boundingBox.maximumWorld;
    assert.ok(Vector3.Distance(fastMinWorld, nativeMinWorld) < 1e-5, '内联 Arvo 世界包围盒下界必须与原生精确一致');
    assert.ok(Vector3.Distance(fastMaxWorld, nativeMaxWorld) < 1e-5, '内联 Arvo 世界包围盒上界必须与原生精确一致');

    // 2. 拦截静止车辆（第 0 辆车）零件的 computeWorldMatrix / getWorldMatrix：第 9 辆车移出视锥触发 rebuild 时静止车应 0 次矩阵重算
    let stationaryMatrixReads = 0;
    for (const part of carParts[0]) {
      const origGetWorld = part.getWorldMatrix.bind(part);
      part.getWorldMatrix = (...args) => {
        stationaryMatrixReads += 1;
        return origGetWorld(...args);
      };
    }

    entries[9].minimumWorld.set(999, 999, 999);
    entries[9].maximumWorld.set(1001, 1001, 1001);
    renderer.sync(entries);
    assert.equal(batchMesh.thinInstanceCount, 90);
    assert.equal(stationaryMatrixReads, 0, '边缘车进出视锥触发 rebuild 时，静止车必须整块复用缓存矩阵，零世界矩阵读取');
  } finally {
    renderer.dispose();
    linkTemplate.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('SceneTransmissionRuntime 屏幕空间 2D 折射投影框保守裁剪掉远离玻璃的同视锥不透明网格，近平面交叉时安全回退', () => {
  const engine = new NullEngine();
  engine.setSize(1280, 720);
  const scene = new Scene(engine);
  const camera = new FreeCamera('main_cam', new Vector3(0, 0, -30), scene);
  camera.setTarget(new Vector3(0, 0, 0));

  const glassMat = new PBRMaterial('Mat_Room_Glass', scene);
  glassMat.roughness = 0.06;
  glassMat.subSurface.isRefractionEnabled = true;

  // 玻璃放在视野最左侧小区域（约 NDC x < -0.55）
  const glass = MeshBuilder.CreateBox('Room_03_Green_GrindSeal_Glass', { width: 1.5, height: 1.5, depth: 0.2 }, scene);
  glass.material = glassMat;
  glass.position.set(-16, 0, 0);

  // 位于玻璃正后方（屏幕投影重叠）的不透明物体：必须保留
  const behindGlass = MeshBuilder.CreateBox('opaque_behind_glass', { size: 1.5 }, scene);
  behindGlass.position.set(-17, 0, 4);

  // 同样在主相机视锥内，但位于视野最右侧（约 NDC x > +0.55，远离玻璃外扩安全框）的 3 个不透明物体：必须被屏幕框裁掉
  const farRightMeshes = [];
  for (let i = 0; i < 3; i += 1) {
    const m = MeshBuilder.CreateBox(`opaque_far_right_${i}`, { size: 1.2 }, scene);
    m.position.set(16 + i * 1.5, 0, 2);
    farRightMeshes.push(m);
  }

  const opaqueTarget = new RenderTargetTexture('opaqueSceneTexture', 256, scene, true);
  opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
  const opaqueCache = [behindGlass, ...farRightMeshes];
  opaqueTarget.renderList = opaqueCache;
  scene._transmissionHelper = {
    getOpaqueTarget: () => opaqueTarget,
    _opaqueMeshesCache: opaqueCache,
    _transparentMeshesCache: [glass],
  };

  const transmissionRuntime = new SceneTransmissionRuntime(scene);
  try {
    scene.render();
    // 确认主相机视锥同时看到了左侧与右侧的全部不透明物体
    const mainActiveNames = [];
    for (let i = 0; i < scene.getActiveMeshes().length; i += 1) {
      mainActiveNames.push(scene.getActiveMeshes().data[i].name);
    }
    assert.equal(mainActiveNames.includes('opaque_behind_glass'), true);
    assert.equal(mainActiveNames.includes('opaque_far_right_0'), true);

    const customList = opaqueTarget.getCustomRenderList(0, opaqueCache, opaqueCache.length);
    assert.deepEqual(
      customList.map(m => m.name),
      ['opaque_behind_glass'],
      '屏幕投影远离玻璃外扩安全框的右侧不透明物体不应进入 opaqueSceneTexture 重绘',
    );
    assert.equal(transmissionRuntime.getMetrics().screenBoundsCulledOpaqueCount, 3);

    // 将相机移到紧贴并跨过玻璃近裁剪面：必须自动放弃 2D 框裁剪，保守保留全部活跃不透明物体
    camera.position.set(-16, 0, -0.05);
    camera.setTarget(new Vector3(0, 0, 10));
    scene.render();
    const fallbackList = opaqueTarget.getCustomRenderList(0, opaqueCache, opaqueCache.length);
    assert.equal(transmissionRuntime.getMetrics().screenBoundsCulledOpaqueCount, 0, '玻璃跨过近平面时必须零漏裁回退');
    assert.ok(fallbackList.length >= 1);
  } finally {
    transmissionRuntime.dispose();
    opaqueTarget.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('LocatorFetchRuntime 长货架排自动静态 20m 空间分块裁剪，且 SceneLocatorFetchController 跨排并发合并模板解码', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(5, 4, -18), scene);
  camera.setTarget(new Vector3(5, 0, 0));

  const runtime = new LocatorFetchRuntime(scene, 'long_row');
  try {
    // 1. 100 个货箱沿 X 轴 0..99m 排布（>=64 实例且跨度 99m >= 24m）：自动静态切分为 5 个 ~20m 分片，共享同 1 份材质
    const records = Array.from({ length: 100 }, (_, index) => ({
      containerCode: `BOX_${index}`,
      containerType: 'box',
      isEmpty: false,
      locType: '',
      row: '1',
      column: index + 1,
      layer: 1,
      tier: 0,
      stackingRow: '1',
      stackingColumn: index + 1,
      stackingLayer: 1,
    }));
    const cargoMat = new PBRMaterial('SuLiao_D', scene);
    const modelTarget = {
      kind: 'model',
      assetId: 'suliao',
      displayName: '塑料箱',
      modelAsset: { sourcePath: 'suliao.glb', sourceUrl: 'suliao.glb', assetRevision: null },
    };
    await runtime.applyRecords(
      records,
      { entityId: 'long_row' },
      { rowNumber: 1, assetId: 'L_LONG' },
      { defaultTarget: modelTarget, rules: [] },
      (_loc, col) => Matrix.Translation((col - 1) * 1.0, 0, 0),
      async () => {
        const box = MeshBuilder.CreateBox('tmpl_box', { size: 0.8 }, scene);
        box.material = cargoMat;
        return { meshes: [box], dispose: () => box.dispose() };
      },
    );

    const partitionMeshes = scene.meshes.filter(m => m.name.startsWith('fetch_batch_long_row_'));
    assert.equal(partitionMeshes.length, 5, `100m 长货架排应静态划分为 5 个 20m 分片，实际 ${partitionMeshes.length}`);
    const uniqueMaterials = new Set(partitionMeshes.map(m => m.material));
    assert.equal(uniqueMaterials.size, 1, '同一部件的所有空间分片必须共享同 1 份克隆材质');
    const totalInstances = partitionMeshes.reduce((sum, m) => sum + m.thinInstanceCount, 0);
    assert.equal(totalInstances, 100);
    assert.equal(runtime.getTriangleStatistics().triangleCount, 100 * 12, '空间分片不得改变逻辑总面数统计');

    // 相机仅看排头 X≈5m 时，远处 X>=40m 的分片必须被 Babylon 原生视锥剔除
    scene.render();
    const activePartitions = partitionMeshes.filter(m => scene.getActiveMeshes().contains(m));
    assert.ok(
      activePartitions.length < partitionMeshes.length,
      `局部视角下远处货架分片必须被视锥裁掉: active=${activePartitions.length}/${partitionMeshes.length}`,
    );

    // 2. 验证 SceneLocatorFetchController.loadCachedModelTemplateForFetch 跨多排并发仅解码 1 次且移出 scene.meshes
    let underlyingLoads = 0;
    let underlyingDisposes = 0;
    const controller = new SceneLocatorFetchController(
      { scene, pushLog: () => undefined, callbackReceiver: null },
      {
        assets: {},
        outputs: { modelGenerators: new Map(), defaultCargoGeneratorId: null },
        presentation: {},
        document: { disposed: false, syncedEntities: new Map() },
        locators: { locators: new Map(), getLocatorBoxWorldMatrix: () => Matrix.Identity() },
        telemetry: {},
        readiness: { invalidateModelStatistics: () => undefined },
      },
    );
    controller.loadModelTemplateForFetch = async () => {
      underlyingLoads += 1;
      await new Promise(resolve => setTimeout(resolve, 5));
      const m = MeshBuilder.CreateBox(`cached_tmpl_${underlyingLoads}`, { size: 1 }, scene);
      return {
        meshes: [m],
        dispose: () => {
          underlyingDisposes += 1;
          m.dispose();
        },
      };
    };

    const concurrent = await Promise.all(
      Array.from({ length: 8 }, () => controller.loadCachedModelTemplateForFetch(modelTarget)),
    );
    assert.equal(underlyingLoads, 1, '8 排并发请求同一货物模板必须合并为 1 次底层加载解码');
    for (const lease of concurrent) {
      assert.ok(lease);
      assert.equal(scene.meshes.includes(lease.meshes[0]), false, '缓存模板网格必须移出 scene.meshes');
      lease.dispose();
    }
    assert.equal(underlyingDisposes, 0, '单排提取完毕调用 lease.dispose 不得提前销毁跨排共享模板');
    controller.resetPreview();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(underlyingDisposes, 1, '退出预览 resetPreview 时必须统一释放缓存模板');
    controller.dispose();
  } finally {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('AgvMapRuntime >256 点位自动 48m 空间分块视锥剔除，且 PaintingLineDeviceMarkerRuntime 球标实例化共享几何', () => {
  const previousOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.context = { clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} };
    }
    getContext() { return this.context; }
  };
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(10, 8, -20), scene);
  camera.setTarget(new Vector3(10, 0, 10));

  const agv = new AgvMapRuntime(scene, 'agv_large');
  const markerRuntime = new PaintingLineDeviceMarkerRuntime(scene, true);
  try {
    // 1. 400 个 AGV 点位分布在 200m x 200m（20x20 间距 12m）：自动切分为多个 48m 空间块并冻结材质
    const nodes = [];
    for (let ix = 0; ix < 20; ix += 1) {
      for (let iz = 0; iz < 20; iz += 1) {
        nodes.push({ id: `N_${ix}_${iz}`, name: `N_${ix}_${iz}`, x: ix * 12, y: iz * 12 });
      }
    }
    agv.sync({
      ...createDefaultAgvMapComponent(),
      mapId: 'large-imported',
      importedMap: {
        schemaVersion: 1,
        id: 'large-imported',
        name: 'LargeImported',
        nodes,
        tracks: [{ id: 'T1', fromNodeId: 'N_0_0', toNodeId: 'N_1_0' }],
      },
      showTrajectories: true,
    }, true);

    const nodeBatches = scene.meshes.filter(m => m.name.startsWith('large-imported_businessNodes_'));
    assert.ok(nodeBatches.length > 4, `400 个大跨度 AGV 点位应拆分为多个 48m 空间块，实际 ${nodeBatches.length}`);
    assert.equal(nodeBatches[0].material.isFrozen, true, 'AGV 点位纯色材质必须冻结');
    const totalAgvInstances = nodeBatches.reduce((sum, m) => sum + m.thinInstanceCount, 0);
    assert.equal(totalAgvInstances, 400);
    scene.render();
    const activeNodeBatches = nodeBatches.filter(m => scene.getActiveMeshes().contains(m));
    assert.ok(activeNodeBatches.length < nodeBatches.length, '局部相机视角下远处 AGV 点位分块必须被视锥剔除');

    // 2. PaintingLineDeviceMarkerRuntime 球标采用 InstancedMesh 且文字牌共享同 1 个平面 Geometry
    const decl = createSyntheticDeclaration();
    markerRuntime.setDocument({
      entityIds: ['map1'],
      entities: {
        map1: { id: 'map1', visible: true, components: { modelAsset: { metaExtensions: { paintingLineMap: decl } } } },
      },
    });
    const mapRoot = new TransformNode('map1_modelRoot', scene);
    markerRuntime.tick(id => id === 'map1' ? { root: mapRoot, declaration: decl } : null);

    const pinST1 = scene.getMeshByName('map1_ST1_paintingLineDevice');
    const pinST2 = scene.getMeshByName('map1_ST2_paintingLineDevice');
    assert.ok(pinST1 && pinST2);
    assert.equal(pinST1.getClassName(), 'InstancedMesh', '设备球标应使用硬件实例化 InstancedMesh');
    assert.equal(pinST1.sourceMesh, pinST2.sourceMesh, '同类设备球标必须共享隐藏源模板球');
    assert.deepEqual(markerRuntime.readPick(pinST1), { entityId: 'map1', deviceId: 'ST1' });
    markerRuntime.setSelected({ entityId: 'map1', deviceId: 'ST1' });
    assert.ok(pinST1.scaling.x > 1.5);
    assert.equal(pinST2.scaling.x, 1);

    const labelST1 = scene.getMeshByName('map1_ST1_paintingLineDeviceLabel');
    const labelST2 = scene.getMeshByName('map1_ST2_paintingLineDeviceLabel');
    assert.ok(labelST1 && labelST2);
    assert.equal(labelST1.geometry, labelST2.geometry, '多个设备文字牌必须共享同 1 份平面 Geometry VBO');
  } finally {
    markerRuntime.dispose();
    agv.dispose();
    scene.dispose();
    engine.dispose();
    if (previousOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previousOffscreenCanvas;
  }
});

test('ensureSyncedWorldMatrix 自顶向下增量同步不触发祖先强算、不误杀同级节点，且支持同 renderId 连续修改', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const root = new TransformNode('root', scene);
  const parent = new TransformNode('parent', scene);
  parent.parent = root;
  const children = [];
  for (let i = 0; i < 8; i += 1) {
    const child = new TransformNode(`child_${i}`, scene);
    child.parent = parent;
    child.position.set(i, 0, 0);
    children.push(child);
  }
  try {
    root.position.set(10, 0, 0);
    // 依次同步所有兄弟节点：parent._childUpdateId 仅递增 1 次，且全部兄弟最终均处于 synchronized 状态
    ensureSyncedWorldMatrix(children[0]);
    const parentUpdateIdAfterFirst = parent._childUpdateId;
    for (let i = 1; i < children.length; i += 1) {
      ensureSyncedWorldMatrix(children[i]);
    }
    assert.equal(
      parent._childUpdateId,
      parentUpdateIdAfterFirst,
      '同步后续兄弟节点时不得强制递增父节点 _childUpdateId',
    );
    assert.ok(
      children.every(c => c.isSynchronized()),
      '同步全部兄弟节点后所有节点均应保持 isSynchronized() === true',
    );
    assert.ok(Math.abs(children[5].getWorldMatrix().m[12] - 15) < 1e-5);

    // 同一 renderId 内再次平移 root，所有子节点必须精确跟随更新
    root.position.set(25, 0, 0);
    for (const child of children) ensureSyncedWorldMatrix(child);
    assert.ok(Math.abs(children[5].getWorldMatrix().m[12] - 30) < 1e-5);
    assert.ok(children.every(c => c.isSynchronized()));
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineCarrierBatchRenderer 大车队启用刚性关节几何合并与空间分块，大幅压缩批次并支持玻璃 2D 屏幕框剔除', () => {
  const engine = new NullEngine();
  engine.setSize(1280, 720);
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 60, -180), scene);
  camera.setTarget(new Vector3(0, 0, 0));
  camera.maxZ = 2000;

  const chainMat = new PBRMaterial('Mat_Chain_Merge', scene);
  chainMat.backFaceCulling = true;
  const frameMat = new PBRMaterial('Mat_Frame_Merge', scene);
  frameMat.backFaceCulling = false;

  const linkTpl = MeshBuilder.CreateBox('Merge_Link', { width: 0.2, height: 0.15, depth: 0.25 }, scene);
  linkTpl.material = chainMat;
  linkTpl.sideOrientation = Material.ClockWiseSideOrientation;
  linkTpl.setEnabled(false);

  const wheelTpl = MeshBuilder.CreateBox('Merge_Wheel', { width: 0.3, height: 0.3, depth: 0.3 }, scene);
  wheelTpl.material = frameMat;
  wheelTpl.sideOrientation = Material.ClockWiseSideOrientation;
  wheelTpl.setEnabled(false);

  // 28 辆车分布于 X ∈ [-130, +140]（跨度 270m >= 90m），每车 Base 下 6 节刚性链节 + WheelJoint 下 1 车轮
  const carCount = 28;
  const linksPerCar = 6;
  const entries = [];
  const sampleLinkBeforeList = [];
  for (let i = 0; i < carCount; i += 1) {
    const x = -130 + i * 10;
    const root = new TransformNode(`fleet_car_${i}`, scene);
    root.position.set(x, 0, 0);
    const gltfRoot = new TransformNode('__root__', scene);
    gltfRoot.scaling.set(1, 1, -1);
    gltfRoot.parent = root;
    const baseJoint = new TransformNode('baseCenter', scene);
    baseJoint.parent = gltfRoot;
    baseJoint.rotation.y = (i % 5) * 0.2;
    const wheelJoint = new TransformNode('wheelJoint', scene);
    wheelJoint.parent = baseJoint;
    wheelJoint.position.set(0, 0.5, 0);

    const meta = { sourceAssetCode: `FLEET_${i}` };
    for (let l = 0; l < linksPerCar; l += 1) {
      const link = linkTpl.createInstance(`Link_${l}`);
      link.parent = baseJoint;
      link.position.set(l * 0.25, 0.2, 0.1);
      link.metadata = meta;
      if (i === 10 && l === 3) {
        link.computeWorldMatrix(true);
        sampleLinkBeforeList.push({
          vertex: Vector3.TransformCoordinates(
            new Vector3(
              linkTpl.getVerticesData('position')[0],
              linkTpl.getVerticesData('position')[1],
              linkTpl.getVerticesData('position')[2],
            ),
            link.getWorldMatrix(),
          ),
          baseJoint,
          root,
        });
      }
    }
    const wheel = wheelTpl.createInstance('Wheel_0');
    wheel.parent = wheelJoint;
    wheel.metadata = meta;
    root.computeWorldMatrix(true);
    entries.push({
      key: `FLEET_${i}`,
      root,
      dirty: true,
      minimumWorld: new Vector3(x - 2, -1, -2),
      maximumWorld: new Vector3(x + 3, 2, 2),
      dynamicJoints: [root, baseJoint, wheelJoint],
    });
  }

  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  try {
    renderer.sync(entries);
    const batches = scene.meshes.filter(m => m.metadata?.paintingLineCarrierBatch === true);
    const totalThinInstances = batches.reduce((sum, m) => sum + m.thinInstanceCount, 0);
    const totalTriangles = batches.reduce((sum, m) => sum + (m.getTotalIndices() / 3) * m.thinInstanceCount, 0);
    const expectedTriangles = carCount * (linksPerCar * (linkTpl.getTotalIndices() / 3) + (wheelTpl.getTotalIndices() / 3));

    // 1. 刚性 Base 下 6 节链节合并为 1 实例 + 1 车轮 = 每车仅 2 个薄实例（原为 7 个），总三角面 100% 守恒
    assert.equal(totalThinInstances, carCount * 2, `28 车刚性合并后总薄实例应为 56，实际 ${totalThinInstances}`);
    assert.equal(totalTriangles, expectedTriangles, '刚性合并后总三角面数必须精确守恒');
    // 2. 跨度 270m 自动空间分块：批次数应大于 2（2 模板 × 3~4 空间块）
    assert.ok(batches.length >= 6 && batches.length <= 12, `270m 车队应拆分为 3~6 个空间块，实际批次 ${batches.length}`);

    // 3. 验证移动关节后 7 关节快路径更新精确（无需遍历原链节网格）
    const probe = sampleLinkBeforeList[0];
    probe.root.position.x += 5;
    entries[10].dirty = true;
    renderer.sync(entries);
    const mergedLinkBatches = batches.filter(m => m.name.includes('rigid_template'));
    assert.ok(mergedLinkBatches.length >= 3, '空间分块后每个空间块应共享刚性合并模板');
    let foundCar10 = false;
    for (const mb of mergedLinkBatches) {
      const idx = mb.metadata.generatedUnitInstances.findIndex(item => item?.sourceAssetCode === 'FLEET_10');
      if (idx >= 0) {
        foundCar10 = true;
        const instMat = Matrix.FromArray(mb._thinInstanceDataStorage.matrixData, idx * 16);
        assert.ok(Math.abs(instMat.m[12] - (-30 + 5)) < 1e-4, '关节快路径平移后实例矩阵世界 X 必须精确更新');
      }
    }
    assert.equal(foundCar10, true);

    // 4. 在最左侧 X=-130 放一块小玻璃，验证右侧空间块被 SceneTransmissionRuntime 2D NDC 框精准裁掉
    const glassMat = new PBRMaterial('Glass_Spatial', scene);
    glassMat.roughness = 0.05;
    glassMat.subSurface.isRefractionEnabled = true;
    const glass = MeshBuilder.CreateBox('Spatial_Glass', { width: 8, height: 6, depth: 1 }, scene);
    glass.material = glassMat;
    glass.position.set(-130, 0, -5);
    const opaqueTarget = new RenderTargetTexture('opaqueSceneTexture', 256, scene, true);
    opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
    opaqueTarget.renderList = [...batches];
    scene._transmissionHelper = {
      getOpaqueTarget: () => opaqueTarget,
      _opaqueMeshesCache: [...batches],
      _transparentMeshesCache: [glass],
    };
    const transmissionRuntime = new SceneTransmissionRuntime(scene);
    try {
      scene.render();
      const rttList = opaqueTarget.getCustomRenderList(0, batches, batches.length);
      assert.ok(
        rttList.length < batches.length,
        `空间分块后远离玻璃的小车批次必须被 2D NDC 框裁掉: rtt=${rttList.length}/${batches.length}`,
      );
      assert.ok(transmissionRuntime.getMetrics().screenBoundsCulledOpaqueCount > 0);
    } finally {
      transmissionRuntime.dispose();
      opaqueTarget.dispose();
    }
  } finally {
    renderer.dispose();
    linkTpl.dispose();
    wheelTpl.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('SceneTransmissionRuntime 自动压降默认离屏规格，相机运动期间降频节流且静止首帧立即恢复', () => {
  const engine = new NullEngine();
  engine.setSize(1280, 720);
  const scene = new Scene(engine);
  const camera = new FreeCamera('motion_cam', new Vector3(0, 5, -25), scene);
  camera.setTarget(new Vector3(0, 0, 0));

  const glass = MeshBuilder.CreateBox('Motion_Glass', { size: 3 }, scene);
  const box = MeshBuilder.CreateBox('Motion_Opaque', { size: 2 }, scene);
  box.position.set(0, 0, 4);

  const opaqueTarget = new RenderTargetTexture('opaqueSceneTexture', 1024, scene, true);
  opaqueTarget.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME;
  const opaqueCache = [box];
  opaqueTarget.renderList = opaqueCache;

  const updatedHistory = [];
  const helperMock = {
    _options: { renderSize: 1024, samples: 4 },
    updateOptions(opts) {
      updatedHistory.push({ ...opts });
      this._options = { ...this._options, ...opts };
    },
    getOpaqueTarget: () => opaqueTarget,
    _opaqueMeshesCache: opaqueCache,
    _transparentMeshesCache: [glass],
  };
  scene._transmissionHelper = helperMock;

  const transmissionRuntime = new SceneTransmissionRuntime(scene);
  try {
    // 1. 首帧自动压降默认 1024²/4xMSAA 至 512²/1x，且全频渲染
    scene.render();
    assert.equal(updatedHistory.length, 1);
    assert.equal(helperMock._options.renderSize, 512);
    assert.equal(helperMock._options.samples, 1);
    assert.equal(opaqueTarget.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME);
    assert.equal(transmissionRuntime.getMetrics().cameraMotionThrottled, false);

    // 2. 相机旋转/平移期间自动降频（refreshRate > 1）
    camera.position.set(6, 5, -25);
    camera.setTarget(new Vector3(0, 0, 0));
    scene.render();
    assert.ok(opaqueTarget.refreshRate > 1, '相机运动期间离屏折射应降频节流');
    assert.equal(transmissionRuntime.getMetrics().cameraMotionThrottled, true);

    // 3. 相机停止移动后首帧立即恢复逐帧全频渲染
    scene.render();
    assert.equal(opaqueTarget.refreshRate, RenderTargetTexture.REFRESHRATE_RENDER_ONEVERYFRAME);
    assert.equal(transmissionRuntime.getMetrics().cameraMotionThrottled, false);

    // 4. dispose 还原原始 helper 选项与刷新率
    transmissionRuntime.dispose();
    assert.equal(helperMock._options.renderSize, 1024);
    assert.equal(helperMock._options.samples, 4);
  } finally {
    transmissionRuntime.dispose();
    opaqueTarget.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineStopperTrafficController 离站路线缓存与 replanMovingVehicles 复用原 route 对象引用', () => {
  const declaration = createSyntheticDeclaration();
  const graph = new PaintingLineTrafficGraph(declaration);
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => undefined, disposeVehicle: () => undefined },
    { speedMetersPerSecond: 1, gapMeters: 0.5 },
  );

  // ST1 初始有车 A，随后释放 A 进入行驶态
  controller.sync([{ assetCode: 'ST1', occupiedSkidNos: ['A'] }]);
  controller.sync([{ assetCode: 'ST1', occupiedSkidNos: [] }]);
  const vehicle = controller.getVehicles().find(v => v.skidNo === 'A');
  assert.ok(vehicle && vehicle.state === 'moving');
  const initialRoute = vehicle.route;

  // ST2 新增另一辆车 B（不改变 A 的起终点）：replanMovingVehicles 必须复用原 route 引用，不重建折线对象
  controller.sync([
    { assetCode: 'ST1', occupiedSkidNos: [] },
    { assetCode: 'ST2', occupiedSkidNos: ['B'] },
  ]);
  assert.equal(vehicle.route, initialRoute, '起终点未变时应直接复用原 route 引用');

  // 同一 (origin, destination) 再次查询图缓存也必须返回相同实例
  const cachedRoute = graph.createDepartureRoute('ST1', 'A', controller.getStates());
  assert.equal(cachedRoute, initialRoute, 'PaintingLineTrafficGraph 应对同起终点离站路线复用缓存');
  controller.dispose();
});

test('readGeneratedUnitClickTarget 对批次索引做非负整数边界保护，负数/越界/null 安全返回 null', () => {
  const batchMesh = {
    metadata: {
      paintingLineStopperBatch: true,
      generatedUnitInstances: [
        {
          generatorEntityId: 'gen-1',
          paintingLineStopperId: 'ST1',
          paintingLineMapEntityId: 'map-1',
          generatedUnitEntityId: createPaintingLineStopperRuntimeEntityId('gen-1', 'ST1'),
          sourceAssetCode: 'ST1',
        },
        {
          generatorEntityId: 'gen-1',
          paintingLineStopperId: 'ST2',
          paintingLineMapEntityId: 'map-1',
          generatedUnitEntityId: createPaintingLineStopperRuntimeEntityId('gen-1', 'ST2'),
          sourceAssetCode: 'ST2',
        },
      ],
    },
  };
  // 预筛选调用（不传索引）兼容读取首项
  assert.equal(readGeneratedUnitClickTarget(batchMesh)?.stopperId, 'ST1');
  assert.equal(readGeneratedUnitClickTarget(batchMesh, 0)?.stopperId, 'ST1');
  assert.equal(readGeneratedUnitClickTarget(batchMesh, 1)?.stopperId, 'ST2');
  // 负数、越界、小数、NaN、null 均安全返回 null，不得误回退索引 0
  for (const invalid of [-1, -5, 2, 99, 0.5, Number.NaN, Number.POSITIVE_INFINITY, null]) {
    assert.equal(readGeneratedUnitClickTarget(batchMesh, invalid), null, `invalid=${String(invalid)}`);
  }
  // 缺少实例数组（例如高亮代理）安全返回 null
  assert.equal(
    readGeneratedUnitClickTarget({ metadata: { paintingLineStopperBatch: true, paintingLineStopperHighlightProxy: true } }),
    null,
  );
});

test('点击合批停止器广告牌文字标签（thinInstanceIndex=-1, faceId>=0）与球体/拾取盒均命中对应 ST 并生成合法 event.assetClicked', () => {
  withMockOffscreenCanvas(() => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('stopper_pick_cam', new Vector3(10, 1.2, -5), scene);
    camera.setTarget(new Vector3(10, 1.2, 0));
    const mapRoot = new TransformNode('stopper_pick_map', scene);
    const declaration = createSyntheticDeclaration();
    const poiRuntime = new PoiEffectRuntime(scene, () => null, () => true, false, {
      resolvePaintingLineMap: id => (id === 'map-1' ? { root: mapRoot, declaration } : null),
    });
    const generatorConfig = createDefaultPaintingLineGeneratorConfig('model');
    generatorConfig.route.mapEntityId = 'map-1';
    generatorConfig.route.trackId = 'main';
    const clickEventBinding = {
      deviceSlots: [],
      events: [{
        id: 'stopper-click',
        eventType: 'click',
        target: 'painting-line-stopper',
        effects: ['highlight', 'focus', 'show-chart'],
        chart: { id: 'chart-stopper', projectId: 'proj-1', screenId: 'scr-1', name: '停止器大屏' },
      }],
    };
    const sceneDocument = {
      entityIds: ['gen-1'],
      entities: {
        'gen-1': {
          id: 'gen-1',
          name: '涂装线产生器',
          components: {
            paintingLineGenerator: generatorConfig,
            clickEventBinding,
            transform: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0 },
              scale: { x: 1, y: 1, z: 1 },
            },
          },
        },
      },
    };
    const selectionController = new ScenePickingAndSelectionController(
      { scene },
      {
        document: { hasGeneratedUnitClickBinding: () => true },
      },
    );
    const canvas = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: engine.getRenderWidth(),
        bottom: engine.getRenderHeight(),
      }),
    };
    try {
      poiRuntime.syncPaintingLine(sceneDocument.entities['gen-1'], false, true, true);
      scene.onBeforeRenderObservable.notifyObservers(scene);
      scene.render();

      const labelMesh = scene.getMeshByName('gen-1_paintingLineStopperLabels_0');
      const pickMesh = scene.getMeshByName('gen-1_paintingLineStopperPicks');
      const pinMesh = scene.getMeshByName('gen-1_paintingLineStopperMarkers');
      assert.ok(labelMesh && pickMesh && pinMesh);
      assert.equal(labelMesh.metadata?.paintingLineStopperFaceMapped, true);

      const project = (point) => Vector3.Project(
        point,
        Matrix.Identity(),
        scene.getTransformMatrix(),
        camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()),
      );

      // 1) 点击 ST2 (x=20, y=0, z=0) 的广告牌文字标签 (y+2.2)
      camera.position.set(20, 2.2, -5);
      camera.setTarget(new Vector3(20, 2.2, 0));
      scene.onBeforeRenderObservable.notifyObservers(scene);
      scene.render();
      const st2LabelScreen = project(new Vector3(20, 2.2, 0));
      const rawLabelPicks = scene.multiPick(st2LabelScreen.x, st2LabelScreen.y, mesh => mesh === labelMesh) ?? [];
      assert.equal(rawLabelPicks.length, 1);
      assert.equal(rawLabelPicks[0].thinInstanceIndex, -1, 'Babylon 非 thinInstance 标签网格应返回 thinInstanceIndex=-1');
      assert.ok(rawLabelPicks[0].faceId >= 0);

      const labelPicked = selectionController.pickGeneratedUnitClickTargetAtCanvasPoint(
        st2LabelScreen.x,
        st2LabelScreen.y,
        canvas,
      );
      assert.ok(labelPicked, '点击停止器文字标签必须命中对应停止器');
      assert.equal(labelPicked.hit.stopperId, 'ST2');
      assert.equal(labelPicked.hit.assetCode, 'ST2');
      assert.equal(labelPicked.hit.unitKind, 'painting-line-stopper');
      assert.equal(labelPicked.hit.highlightEntityId, createPaintingLineStopperRuntimeEntityId('gen-1', 'ST2'));

      const resolution = resolveGeneratedUnitClick(sceneDocument, labelPicked.hit);
      assert.ok(resolution && resolution.kind === 'trigger');
      const payload = buildClickEventAssetClickedPayload(sceneDocument, resolution);
      assert.deepEqual(payload, {
        assetCode: 'ST2',
        entityId: createPaintingLineStopperRuntimeEntityId('gen-1', 'ST2'),
        deviceType: 'stopper_tz',
        chartId: 'chart-stopper',
        unit: { kind: 'painting-line-stopper', assetCode: 'ST2' },
      });
      assert.equal(isDigitalTwinClickPayload(payload), true);

      // 2) 点击 ST1 (x=10, y=0, z=0) 的文字标签与球体/拾取盒
      camera.position.set(10, 1.0, -5);
      camera.setTarget(new Vector3(10, 1.0, 0));
      scene.onBeforeRenderObservable.notifyObservers(scene);
      scene.render();
      const st1LabelScreen = project(new Vector3(10, 2.2, 0));
      const st1LabelHit = selectionController.pickGeneratedUnitClickTargetAtCanvasPoint(
        st1LabelScreen.x,
        st1LabelScreen.y,
        canvas,
      );
      assert.equal(st1LabelHit?.hit.stopperId, 'ST1');

      const st1PinScreen = project(new Vector3(10, 0.7, 0));
      const st1PinHit = selectionController.pickGeneratedUnitClickTargetAtCanvasPoint(
        st1PinScreen.x,
        st1PinScreen.y,
        canvas,
      );
      assert.equal(st1PinHit?.hit.stopperId, 'ST1');
      assert.equal(st1PinHit?.hit.assetCode, 'ST1');
    } finally {
      poiRuntime.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

test('合批停止器恢复单球高亮代理生命周期与聚焦世界包围盒', () => {
  withMockOffscreenCanvas(() => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera('stopper_hl_cam', new Vector3(0, 8, -20), scene);
    camera.setTarget(new Vector3(10, 0, 0));
    const mapRoot = new TransformNode('stopper_hl_map', scene);
    mapRoot.position.set(5, 2, -3);
    mapRoot.scaling.set(2, 2, 2);
    const declaration = createSyntheticDeclaration();
    const poiRuntime = new PoiEffectRuntime(scene, () => null, () => true, false, {
      resolvePaintingLineMap: id => (id === 'map-1' ? { root: mapRoot, declaration } : null),
    });
    const generatorConfig = createDefaultPaintingLineGeneratorConfig('model');
    generatorConfig.route.mapEntityId = 'map-1';
    generatorConfig.route.trackId = 'main';
    const entity = {
      id: 'gen-1',
      name: '涂装线产生器',
      components: {
        paintingLineGenerator: generatorConfig,
        clickEventBinding: {
          deviceSlots: [],
          events: [{ id: 'e1', eventType: 'click', target: 'painting-line-stopper', effects: ['highlight', 'focus'] }],
        },
        transform: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
      },
    };

    const recordedGroups = [];
    let clearedCount = 0;
    const selectionController = new ScenePickingAndSelectionController(
      { scene },
      {
        document: {
          syncedEntities: new Map(),
          appendBuiltInSlotEntityIdsForHost: () => {},
          syncEntityPresentation: () => {},
          resolveSpawnedDeviceModel: () => null,
        },
        presentation: { meshes: new Map() },
        arrays: {
          modelArrayTelemetryProxies: new Map(),
          resolveModelArrayBatchForEntityId: () => null,
        },
        assets: { models: new Map() },
        outputs: { generatedOutputOwners: new Map() },
        effects: { poiEffectRuntime: poiRuntime },
        environment: { lightingRuntime: { getSelectionMeshes: (_id, meshes) => meshes ?? [] } },
        telemetry: {
          motionStaticBatchRuntime: {
            isSuspended: () => false,
            getBatchesForEntity: () => [],
          },
        },
      },
    );
    selectionController.modelSelectionOutlineLayer = {
      setSelectionGroups: groups => {
        // 确认提交给描边层的网格在更新期间尚未被提前 dispose
        assert.ok(groups.every(group => group.every(mesh => !mesh.isDisposed())));
        recordedGroups.push(groups.map(group => group.map(mesh => mesh.name)));
      },
      clearSelection: () => { clearedCount += 1; },
      dispose: () => {},
    };

    const boundsController = new SceneWorldBoundsController(
      { scene },
      {
        assets: { models: new Map() },
        arrays: { modelArrayInstanceEntities: new Map() },
        document: {
          resolveRuntimeModelByEntityId: () => null,
          syncedEntities: new Map(),
          resolveSpawnedDeviceModel: () => null,
        },
        locators: { locators: new Map() },
        outputs: {
          modelGenerators: new Map(),
          generatedOutputOwners: new Map(),
          deviceSpawnerMarkers: new Map(),
        },
        cad: { cadReferences: new Map() },
        presentation: { meshes: new Map(), lights: new Map() },
        environment: { skyboxRuntime: { hasEntity: () => false } },
        effects: {
          poiEffectRuntime: poiRuntime,
          clickEventBindingRuntime: { getWorldBoundsMeshes: () => [] },
        },
        patrol: { manualRoamSpawnRuntime: { getWorldBoundsMeshes: () => [] } },
        variants: { modelArrayParameterVariantByEntityId: new Map() },
      },
    );

    const st1RuntimeId = createPaintingLineStopperRuntimeEntityId('gen-1', 'ST1');
    const st2RuntimeId = createPaintingLineStopperRuntimeEntityId('gen-1', 'ST2');

    try {
      poiRuntime.syncPaintingLine(entity, false, true, true);
      scene.onBeforeRenderObservable.notifyObservers(scene);
      scene.render();

      // 未选中时无高亮代理网格
      assert.equal(scene.meshes.some(mesh => mesh.metadata?.paintingLineStopperHighlightProxy === true), false);

      // 聚焦包围盒：ST2 局部 (20, 0.7, 0) 经 scaling=(2,2,2) + position=(5,2,-3) -> 世界 (45, 3.4, -3)
      assert.equal(boundsController.isEntityWorldBoundsReady(st2RuntimeId), true);
      const focusBounds = boundsController.getEntitiesFocusBounds([st2RuntimeId]);
      assert.ok(focusBounds);
      assert.equal(focusBounds.geometryReady, true);
      assert.ok(Math.abs(focusBounds.center.x - 45) < 1e-4, JSON.stringify(focusBounds.center));
      assert.ok(Math.abs(focusBounds.center.y - 3.4) < 1e-4, JSON.stringify(focusBounds.center));
      assert.ok(Math.abs(focusBounds.center.z - (-3)) < 1e-4, JSON.stringify(focusBounds.center));

      // 选中 ST2 -> 仅创建 1 个单球高亮代理并送入描边层，命名与旧 _marker 隔离
      selectionController.setLocalHighlightEntityIds([st2RuntimeId]);
      assert.equal(scene.getMeshByName(`${st2RuntimeId}_marker`), null);
      const st2Proxy = scene.getMeshByName(`${st2RuntimeId}_highlight_proxy`);
      assert.ok(st2Proxy && !st2Proxy.isDisposed());
      assert.equal(st2Proxy.isPickable, false);
      assert.equal(st2Proxy.receiveShadows, false);
      assert.equal(st2Proxy.metadata?.paintingLineStopperBatch, true);
      assert.deepEqual(recordedGroups.at(-1), [[`${st2RuntimeId}_highlight_proxy`]]);

      // 保持 ST2 选中高亮态下隐藏线体 -> 聚焦包围盒立即不可用，重刷选区后代理被回收且描边层清空
      mapRoot.setEnabled(false);
      scene.onBeforeRenderObservable.notifyObservers(scene);
      assert.equal(boundsController.isEntityWorldBoundsReady(st2RuntimeId), false);
      assert.equal(boundsController.getEntitiesFocusBounds([st2RuntimeId]), null);
      const clearedBeforeHiddenRebuild = clearedCount;
      selectionController.rebuildModelSelectionOutline();
      assert.equal(st2Proxy.isDisposed(), true);
      assert.equal(clearedCount, clearedBeforeHiddenRebuild + 1);
      assert.equal(scene.meshes.some(mesh => mesh.metadata?.paintingLineStopperHighlightProxy === true), false);

      // 恢复线体可见并重刷选区 -> 高亮代理与聚焦包围盒恢复
      mapRoot.setEnabled(true);
      scene.onBeforeRenderObservable.notifyObservers(scene);
      selectionController.rebuildModelSelectionOutline();
      const restoredSt2Proxy = scene.getMeshByName(`${st2RuntimeId}_highlight_proxy`);
      assert.ok(restoredSt2Proxy && !restoredSt2Proxy.isDisposed() && restoredSt2Proxy.isEnabled());
      assert.equal(boundsController.isEntityWorldBoundsReady(st2RuntimeId), true);
      assert.deepEqual(recordedGroups.at(-1), [[`${st2RuntimeId}_highlight_proxy`]]);

      // 切换到 ST1 -> 旧 ST2 代理在描边层更新后释放，仅保留 ST1 代理
      selectionController.setLocalHighlightEntityIds([st1RuntimeId]);
      assert.equal(restoredSt2Proxy.isDisposed(), true);
      const st1Proxy = scene.getMeshByName(`${st1RuntimeId}_highlight_proxy`);
      assert.ok(st1Proxy && !st1Proxy.isDisposed());
      assert.deepEqual(recordedGroups.at(-1), [[`${st1RuntimeId}_highlight_proxy`]]);

      // 取消选择 -> 代理释放、描边层清空、场景无残留代理
      selectionController.setLocalHighlightEntityIds([]);
      assert.equal(st1Proxy.isDisposed(), true);
      assert.ok(clearedCount >= 2);
      assert.equal(scene.meshes.some(mesh => mesh.metadata?.paintingLineStopperHighlightProxy === true), false);
    } finally {
      poiRuntime.dispose();
      scene.dispose();
      engine.dispose();
    }
  });
});

test('PaintingLineCarrierBatchRenderer 稳定帧跳过模板重扫，同模式增删走 Swap-and-Pop 原地修补', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  try {
    const sharedMat = new StandardMaterial('carrier_swap_mat', scene);
    const sourceBox = MeshBuilder.CreateBox('carrier_swap_src', { size: 1 }, scene);
    sourceBox.material = sharedMat;
    sourceBox.setEnabled(false);
    const makeCarrier = (key, x) => {
      const root = new TransformNode(`root_${key}`, scene);
      root.position.set(x, 0, 0);
      const body = sourceBox.createInstance(`body_${key}`);
      body.parent = root;
      body.metadata = { generatedUnitId: key };
      root.computeWorldMatrix(true);
      body.computeWorldMatrix(true);
      return {
        key,
        root,
        dirty: true,
        minimumWorld: new Vector3(x - 0.5, -0.5, -0.5),
        maximumWorld: new Vector3(x + 0.5, 0.5, 0.5),
      };
    };

    const c1 = makeCarrier('S1', 0);
    const c2 = makeCarrier('S2', 4);
    const c3 = makeCarrier('S3', 8);
    const c4 = makeCarrier('S4', 12);

    renderer.sync([c1, c2, c3]);
    const initialBatch = scene.meshes.find(mesh => mesh.name.startsWith('painting_line_carrier_batch_'));
    assert.ok(initialBatch);
    assert.equal(initialBatch.thinInstanceCount, 3);

    const origMatches = renderer.matchesTemplate;
    let matchesCalls = 0;
    renderer.matchesTemplate = (...args) => {
      matchesCalls += 1;
      return origMatches.apply(renderer, args);
    };
    renderer.sync([c1, c2, c3]);
    assert.equal(matchesCalls, 0, '稳定布局且模板版本未变时应跳过 matchesTemplate 重扫');

    // 移除中间车辆 c2 并追加 c4：复用同一批次 Mesh，槽位身份与矩阵同步精确一致。
    renderer.sync([c1, c3, c4]);
    const patchedBatch = scene.meshes.find(mesh => mesh.name.startsWith('painting_line_carrier_batch_'));
    assert.equal(patchedBatch, initialBatch, '同模式少量增删应走 Swap-and-Pop 复用同一批次 Mesh');
    assert.equal(patchedBatch.thinInstanceCount, 3);
    const ids = patchedBatch.metadata.generatedUnitInstances.map(item => item.generatedUnitId);
    assert.deepEqual(ids.sort(), ['S1', 'S3', 'S4']);
    const matrices = patchedBatch.thinInstanceGetWorldMatrices();
    assert.equal(matrices.length, 3);
    const expectedXById = { S1: 0, S3: 8, S4: 12 };
    for (let i = 0; i < 3; i += 1) {
      const id = patchedBatch.metadata.generatedUnitInstances[i].generatedUnitId;
      assert.ok(Math.abs(matrices[i].m[12] - expectedXById[id]) < 1e-4, `槽位 ${i}(${id}) X 坐标不匹配`);
    }
  } finally {
    renderer.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('SceneLocatorFetchController 并发多排合并补发请求，并跨排引用计数共享冻结批次材质', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url));
    if (requestedUrls.length === 1) await firstGate;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
      text: async () => JSON.stringify({ data: { result: [] } }),
      arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ data: { result: [] } })).buffer,
    };
  };

  try {
    const locators = new Map([
      ['loc_1', { entityId: 'loc_1', rowNumber: 1 }],
      ['loc_2', { entityId: 'loc_2', rowNumber: 2 }],
      ['loc_3', { entityId: 'loc_3', rowNumber: 3 }],
    ]);
    const syncedEntities = new Map([
      ['loc_1', { components: { locator: { rowNumber: 1, fetchDrive: { enabled: true } } } }],
      ['loc_2', { components: { locator: { rowNumber: 2, fetchDrive: { enabled: true } } } }],
      ['loc_3', { components: { locator: { rowNumber: 3, fetchDrive: { enabled: true } } } }],
    ]);
    const controller = new SceneLocatorFetchController(
      { scene, pushLog: () => undefined, callbackReceiver: null },
      {
        assets: {},
        outputs: { modelGenerators: new Map(), defaultCargoGeneratorId: null },
        presentation: {},
        document: { disposed: false, syncedEntities },
        locators: { locators, getLocatorBoxWorldMatrix: () => Matrix.Identity() },
        telemetry: {},
        readiness: { invalidateModelStatistics: () => undefined },
      },
    );
    controller.fetchConfigSnapshot = { url: 'http://127.0.0.1/inventory', method: 'GET', syncIntervalSeconds: 0 };

    // 1. 并发触发 3 个排同步：第 1 排立即发出，第 2/3 排合并为 1 次补发（共 2 次请求而非 3 次）。
    controller.handleFetchRowSync(1);
    controller.handleFetchRowSync(2);
    controller.handleFetchRowSync(3);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(requestedUrls.length, 1, '首排同步在途时其余排应进入队列合并');
    releaseFirst();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(requestedUrls.length, 2, '队列中的第 2/3 排应合并为 1 次补发请求');
    assert.match(requestedUrls[1], /rows=2/);
    assert.match(requestedUrls[1], /rows=3/);

    // 2. 验证 sharedMaterialPool 跨排引用计数共享冻结材质，归零后自动解冻并销毁。
    const sourceMat = new StandardMaterial('shared_fetch_src', scene);
    let disposeCalls = 0;
    const origClone = sourceMat.clone.bind(sourceMat);
    sourceMat.clone = (name) => {
      const cloned = origClone(name);
      const origDispose = cloned.dispose.bind(cloned);
      cloned.dispose = (...args) => {
        disposeCalls += 1;
        return origDispose(...args);
      };
      return cloned;
    };
    const m1 = controller.sharedMaterialPool.acquire(sourceMat, '0');
    const m2 = controller.sharedMaterialPool.acquire(sourceMat, '0');
    assert.equal(m1, m2, '跨排应复用同一份共享批次材质');
    assert.equal(m1.isFrozen, true, '无异步阻塞贴图的共享批次材质应自动冻结');
    controller.sharedMaterialPool.release(m1);
    assert.equal(disposeCalls, 0, '仍有引用时不得提前销毁共享材质');
    controller.sharedMaterialPool.release(m2);
    assert.equal(disposeCalls, 1, '引用归零后应自动解冻并销毁共享材质');
    controller.dispose();
  } finally {
    globalThis.fetch = originalFetch;
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineCarrierBatchRenderer 材质覆盖隔离 InstancedMesh、刚性归并按颜色分组且版本不变不重建', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  const frameMaterial = new PBRMaterial('frame_mat_override_test', scene);
  const cargoMaterial = new PBRMaterial('cargo_mat_override_test', scene);
  const redMaterial = cargoMaterial.clone('cargo_red_override_test');
  redMaterial.albedoColor.set(1, 0, 0);
  const blueMaterial = cargoMaterial.clone('cargo_blue_override_test');
  blueMaterial.albedoColor.set(0, 0, 1);

  const cargoTemplate = MeshBuilder.CreateBox('cargo_tpl_override', { size: 0.5 }, scene);
  cargoTemplate.material = cargoMaterial;
  const frameTemplate = MeshBuilder.CreateBox('frame_tpl_override', { size: 0.8 }, scene);
  frameTemplate.material = frameMaterial;

  const entries = [];
  const cargoSources = [];
  const instSources = [];
  for (let i = 0; i < 20; i += 1) {
    const root = new TransformNode(`carrier_override_${i}`, scene);
    root.position.set((i - 10) * 2, 0, 0);
    const joint = new TransformNode(`baseCenter_override_${i}`, scene);
    joint.parent = root;
    const cargo = cargoTemplate.clone(`cargo_${i}`, joint);
    cargo.position.set(0, 0, -0.4);
    cargo.layerMask = 0x12345678;
    const inst = cargoTemplate.createInstance(`cargo_inst_${i}`);
    inst.parent = joint;
    inst.position.set(0, 0, 0.4);
    inst.layerMask = 0x12345678;
    const frame = frameTemplate.clone(`frame_${i}`, joint);
    frame.position.set(0, 0.8, 0);
    root.computeWorldMatrix(true);
    cargo.computeWorldMatrix(true);
    inst.computeWorldMatrix(true);
    frame.computeWorldMatrix(true);
    cargoSources.push(cargo);
    instSources.push(inst);
    entries.push({
      key: `SKID_${i}`,
      root,
      dynamicJoints: [root, joint],
      dirty: true,
      materialVersion: i < 10 ? 1 : 0,
      materialOverrides: i < 10 ? new Map([[cargo, redMaterial], [inst, redMaterial]]) : undefined,
      minimumWorld: new Vector3(root.position.x - 1, -1, -1),
      maximumWorld: new Vector3(root.position.x + 1, 2, 1),
    });
  }

  const batchMeshes = () => scene.meshes.filter(mesh => mesh.metadata?.paintingLineCarrierBatch === true && !mesh.isDisposed());
  const totalInstancesForMaterial = material => batchMeshes()
    .filter(mesh => mesh.material === material)
    .reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0);

  try {
    renderer.sync(entries);
    assert.ok(entries.slice(0, 10).every((_, i) => cargoSources[i].material === cargoMaterial && instSources[i].material === cargoMaterial),
      '材质覆盖不得改写源网格（含 InstancedMesh）的 material');
    assert.equal(totalInstancesForMaterial(redMaterial), 10, '10 辆红货车的普通货物网格与实例货物网格应刚性归并为 10 个实例');
    assert.ok(batchMeshes().filter(mesh => mesh.material === redMaterial).every(mesh => mesh.layerMask === 0x12345678),
      '首次批次保留源网格原 layerMask');
    assert.equal(totalInstancesForMaterial(cargoMaterial), 10, '其余 10 辆原车货物保持原材料批次');
    assert.equal(totalInstancesForMaterial(frameMaterial), 20, '车架部件不受货物覆盖影响且合并为 20 个实例');

    const blueEntries = entries.slice(0, 10);
    for (const entry of blueEntries) {
      entry.materialOverrides = new Map(
        entry.root.getChildMeshes(false)
          .filter(mesh => mesh.material === cargoMaterial)
          .map(mesh => [mesh, blueMaterial]),
      );
      entry.materialVersion = 2;
    }
    renderer.sync(entries);
    assert.equal(totalInstancesForMaterial(redMaterial), 0, 'materialVersion 变化后旧红色覆盖批次应被替换');
    assert.equal(totalInstancesForMaterial(blueMaterial), 10, '同一批 root 修改 materialOverrides Map 后按新版本重建为蓝色批次');
    assert.ok(batchMeshes().filter(mesh => mesh.material === blueMaterial).every(mesh => mesh.layerMask === 0x12345678),
      '已隐藏源网格重建模板时必须从 originalStates 恢复原 layerMask，不能继承被抑制的 0');
    assert.equal(totalInstancesForMaterial(cargoMaterial), 10);

    const blueBatches = batchMeshes().filter(mesh => mesh.material === blueMaterial);
    const blueInstance = blueBatches[0];
    let bufferUploads = 0;
    const origBufferUpdated = blueInstance.thinInstanceBufferUpdated.bind(blueInstance);
    blueInstance.thinInstanceBufferUpdated = (...args) => { bufferUploads += 1; return origBufferUpdated(...args); };
    for (const entry of entries) entry.dirty = false;
    renderer.sync(entries);
    assert.equal(bufferUploads, 0, 'materialVersion 与变换均未变化时不重复上传实例矩阵或重建批次');
    assert.ok(blueBatches.every(mesh => !mesh.isDisposed()));

    // 容量足够但可见实例数先缩后升时，thinInstanceBufferUpdated 必须以新实例数上传（覆盖先上传旧 count 再赋新 count 的顺序回归）。
    const camera = new FreeCamera('override_layer_camera', new Vector3(0, 0, -80), scene);
    camera.setTarget(Vector3.Zero());
    scene.activeCamera = camera;
    for (const entry of blueEntries.slice(1)) {
      entry.root.position.set(10000, 0, 0);
      entry.minimumWorld.set(9999, -1, -1);
      entry.maximumWorld.set(10001, 2, 1);
      entry.dirty = true;
    }
    renderer.sync(entries);
    const shrunkBlueInstances = batchMeshes().filter(mesh => mesh.material === blueMaterial)
      .reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0);
    assert.equal(shrunkBlueInstances, 1, '前置：视锥外剔除后蓝色批次只剩 1 个可见实例');

    const blueTarget = batchMeshes().find(mesh => mesh.material === blueMaterial);
    const countsAtUpload = [];
    const origBlueUpdated = blueTarget.thinInstanceBufferUpdated.bind(blueTarget);
    blueTarget.thinInstanceBufferUpdated = (...args) => {
      countsAtUpload.push(blueTarget.thinInstanceCount);
      return origBlueUpdated(...args);
    };
    for (const entry of blueEntries.slice(1)) {
      const x = (Number(entry.key.slice(5)) - 10) * 2;
      entry.root.position.set(x, 0, 0);
      entry.minimumWorld.set(x - 1, -1, -1);
      entry.maximumWorld.set(x + 1, 2, 1);
      entry.dirty = true;
    }
    renderer.sync(entries);
    assert.ok(countsAtUpload.length > 0 && countsAtUpload.every(count => count === 10),
      `扩容未超 capacity 时上传时的实例数必须为新行数 10，实际 ${JSON.stringify(countsAtUpload)}`);
    scene.activeCamera = null;
    camera.dispose();

    renderer.dispose();
    assert.ok(cargoSources.every(mesh => mesh.material === cargoMaterial && mesh.isEnabled()));
    assert.ok(instSources.every(mesh => mesh.isEnabled()));
  } finally {
    renderer.dispose();
    cargoTemplate.dispose();
    frameTemplate.dispose();
    redMaterial.dispose();
    blueMaterial.dispose();
    cargoMaterial.dispose();
    frameMaterial.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('PaintingLineCarrierBatchRenderer 大批次 Swap-and-Pop 移除多非尾槽位并移动前序槽位时脏行严格递增不报错', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  try {
    const sharedMat = new StandardMaterial('carrier_sparse_swap_mat', scene);
    const sourceBox = MeshBuilder.CreateBox('carrier_sparse_swap_src', { size: 1 }, scene);
    sourceBox.material = sharedMat;
    sourceBox.setEnabled(false);
    const makeCarrier = (key, x) => {
      const root = new TransformNode(`sparse_root_${key}`, scene);
      root.position.set(x, 0, 0);
      const body = sourceBox.createInstance(`sparse_body_${key}`);
      body.parent = root;
      body.metadata = { generatedUnitId: key };
      root.computeWorldMatrix(true);
      body.computeWorldMatrix(true);
      return {
        key,
        root,
        dirty: true,
        minimumWorld: new Vector3(x - 0.5, -0.5, -0.5),
        maximumWorld: new Vector3(x + 0.5, 0.5, 0.5),
      };
    };

    const carriers = Array.from({ length: 20 }, (_, i) => makeCarrier(`C${i}`, i * 3));
    renderer.sync(carriers);
    const initialBatch = scene.meshes.find(mesh => mesh.name.startsWith('painting_line_carrier_batch_'));
    assert.ok(initialBatch);
    assert.equal(initialBatch.thinInstanceCount, 20);

    // 移动前序保留槽位 C1，同时移除多个非尾部槽位（2、10、15），并新增 2 辆车，确保脏行乱序插入后仍能正确稀疏上传。
    carriers[1].root.position.set(3.5, 1, 0);
    carriers[1].root.computeWorldMatrix(true);
    carriers[1].dirty = true;
    const added = [makeCarrier('C20', 60), makeCarrier('C21', 63)];
    const next = [
      ...carriers.filter((_, idx) => idx !== 2 && idx !== 10 && idx !== 15),
      ...added,
    ];
    for (const entry of next) {
      if (entry.key !== 'C1' && entry.key !== 'C20' && entry.key !== 'C21') entry.dirty = false;
    }

    assert.doesNotThrow(() => renderer.sync(next));
    const patchedBatch = scene.meshes.find(mesh => mesh.name.startsWith('painting_line_carrier_batch_'));
    assert.equal(patchedBatch, initialBatch, '应走 Swap-and-Pop 原地修补复用同一批次 Mesh');
    assert.equal(patchedBatch.thinInstanceCount, 19);
    const expectedX = new Map(next.map(entry => [entry.key, entry.root.position.x]));
    const matrices = patchedBatch.thinInstanceGetWorldMatrices();
    assert.equal(matrices.length, 19);
    const actualIds = [];
    for (let i = 0; i < 19; i += 1) {
      const id = patchedBatch.metadata.generatedUnitInstances[i].generatedUnitId;
      actualIds.push(id);
      assert.ok(Math.abs(matrices[i].m[12] - expectedX.get(id)) < 1e-4, `槽位 ${i}(${id}) X 坐标不匹配`);
    }
    assert.deepEqual(actualIds.sort(), next.map(entry => entry.key).sort());
  } finally {
    renderer.dispose();
    scene.dispose();
    engine.dispose();
  }
});
