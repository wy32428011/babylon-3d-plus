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
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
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
    return nextResolve(specifier, context);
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
let PaintingLineGeneratorRuntime;
let PaintingLineTrafficRuntime;
let createPaintingLineStaticMeshBatch;
let resolvePaintingLineSourceSegmentId;
let collectPaintingLineSourceMeshes;
let SceneTransmissionRuntime;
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
  ({ PaintingLineStopperInteractionRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineStopperInteractionRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineGeneratorRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineGeneratorRuntime.ts',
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
        new Vector3(pin.position.x, pin.position.y + 0.5, pin.position.z),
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
