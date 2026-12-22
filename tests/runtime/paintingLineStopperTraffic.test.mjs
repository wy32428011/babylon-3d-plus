import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
import '@babylonjs/loaders/glTF/2.0/index.js';

const dracoContext = vm.createContext({ window: {}, console, WebAssembly, TextDecoder, URL });
vm.runInContext(readFileSync('public/babylon-decoders/draco/draco_wasm_wrapper_gltf.js', 'utf8'), dracoContext);
DracoDecoder._Default = new DracoDecoder({
  numWorkers: 0,
  wasmUrl: 'embedded',
  wasmBinaryUrl: 'embedded',
  jsModule: dracoContext.DracoDecoderModule,
  wasmBinary: readFileSync('public/babylon-decoders/draco/draco_decoder_gltf.wasm'),
});

const carrierRig = JSON.parse(readFileSync(
  'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/meta.json',
  'utf8',
)).paintingLineRig;
const paintingLineMap = JSON.parse(readFileSync(
  'SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/meta.json',
  'utf8',
)).paintingLineMap;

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

let PaintingLineStopperTrafficController;
let PaintingLineTrafficGraph;
let readPaintingLineStopperState;
let PaintingLineTrafficRuntime;
let deviceTelemetryStore;
let ingestDeviceTelemetryMessage;
let PoiEffectRuntime;
let loadPaintingLineRuntime;
let createDefaultPaintingLineGeneratorConfig;
let createDeviceTelemetrySnapshot;
let DeviceTelemetryStore;
let getLatestPaintingLineStopperSnapshot;
let findPaintingLineMapGenerators;
let readGeneratedUnitClickTarget;
let PaintingLineCarrierBatchRenderer;
let resolvePaintingLineCargoColor;
let normalizePaintingLineHexColor;
let sanitizePaintingLineGeneratorConfig;
let resolvePaintingLineSkidTypeTarget;
let declarationReads = 0;
try {
  ({
    PaintingLineStopperTrafficController,
    PaintingLineTrafficGraph,
    readPaintingLineStopperState,
  } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineStopperTraffic.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineTrafficRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineTrafficRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineCarrierBatchRenderer } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineCarrierBatchRenderer.ts',
    SOURCE_ROOT,
  ).href));
  ({ deviceTelemetryStore, ingestDeviceTelemetryMessage, createDeviceTelemetrySnapshot, DeviceTelemetryStore } = await import(new URL(
    'runtime/mqtt/deviceTelemetry.ts',
    SOURCE_ROOT,
  ).href));
  ({ getLatestPaintingLineStopperSnapshot, findPaintingLineMapGenerators } = await import(new URL(
    'editor/model/paintingLineStopperTelemetry.ts',
    SOURCE_ROOT,
  ).href));
  ({ readGeneratedUnitClickTarget } = await import(new URL(
    'runtime/babylon/scene-runtime/sceneRuntimeTypes.ts',
    SOURCE_ROOT,
  ).href));
  ({ PoiEffectRuntime, loadPaintingLineRuntime } = await import(new URL(
    'runtime/babylon/effects/PoiEffectRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ createDefaultPaintingLineGeneratorConfig, sanitizePaintingLineGeneratorConfig, resolvePaintingLineSkidTypeTarget } = await import(new URL(
    'editor/model/paintingLineGenerator.ts',
    SOURCE_ROOT,
  ).href));
  ({ resolvePaintingLineCargoColor, normalizePaintingLineHexColor } = await import(new URL(
    'editor/model/paintingLineCargoPaint.ts',
    SOURCE_ROOT,
  ).href));
  await loadPaintingLineRuntime();
} finally {
  hooks.deregister();
}

function segment(id, from, to, points, branch) {
  return {
    id,
    sourceNode: id,
    from,
    to,
    kind: 'segment',
    ...(branch ? { branch } : {}),
    geometry: {
      kind: points.length > 2 ? 'composite' : 'line',
      path: points.map(point => point.join(',')).join(';'),
    },
  };
}

function createDeclaration() {
  const segments = [
    segment('ST0_ST1', 'ST0', 'ST1', [[-10, 0, 0], [0, 0, 0]]),
    segment('ST1_DC1', 'ST1', 'DC1', [[0, 0, 0], [10, 0, 0]]),
    segment('DC1FB_ST2', 'DC1', 'ST2', [[10, 0, 0], [20, 0, 0]], 'FB'),
    segment('DC1FS_ST3', 'DC1', 'ST3', [[10, 0, 0], [10, 0, 10]], 'FS'),
    segment('ST2_ST4', 'ST2', 'ST4', [[20, 0, 0], [30, 0, 0]]),
    segment('ST3_ST4', 'ST3', 'ST4', [[10, 0, 10], [30, 0, 0]]),
  ];
  return {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'fixture.glb',
    sourceGlbSha256: 'a'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments,
    tracks: [{
      id: 'main',
      name: '测试路线',
      closed: false,
      segmentIds: ['ST0_ST1', 'ST1_DC1', 'DC1FB_ST2', 'ST2_ST4'],
    }],
  };
}

function state(assetCode, occupiedSkidNos) {
  return { assetCode, occupiedSkidNos };
}

function resolveGlbPath(dir, preferredFileName) {
  const legacyPath = `${dir}/${preferredFileName}`;
  if (existsSync(legacyPath)) return legacyPath;
  const candidate = readdirSync(dir).find(name => name.endsWith('.glb'));
  assert.ok(candidate, `模型目录缺少 GLB：${dir}`);
  return `${dir}/${candidate}`;
}

function readGlbBase64(path) {
  return readFileSync(path).toString('base64');
}

const MATERIAL_MODEL_DIR = 'SharedResources/Assets/Models/Model-2133117905625784321-涂装物料';
const CARRIER_MODEL_DIR = 'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车';

function createController(isVehicleKnown = () => false) {
  const created = [];
  const disposed = [];
  const controller = new PaintingLineStopperTrafficController(
    new PaintingLineTrafficGraph(createDeclaration()),
    {
      createVehicle: vehicle => created.push(vehicle.skidNo),
      disposeVehicle: vehicle => disposed.push(vehicle.skidNo),
      isVehicleKnown,
    },
    { speedMetersPerSecond: 2, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1, 1], 2);
  return { controller, created, disposed };
}

function initialize(controller) {
  controller.tick(0.01);
  for (const vehicle of controller.getVehicles()) controller.markPositionInitialized(vehicle);
}

function vehicle(controller, skidNo) {
  return controller.getVehicles().find(candidate => candidate.skidNo === skidNo);
}

test('停止器协议只接受有限小车编号数组并保持队列顺序', () => {
  assert.deepEqual(readPaintingLineStopperState({
    deviceType: 'stopper_tz',
    assetCode: 'ST12',
    fields: { occupiedSkidNos: [' A ', 102, 'A'] },
  }), { assetCode: 'ST12', occupiedSkidNos: ['A', '102'] });
  for (const occupiedSkidNos of [null, 'A', ['A', null], [Number.NaN], [{}]]) {
    assert.equal(readPaintingLineStopperState({
      deviceType: 'stopper_tz', assetCode: 'ST12', fields: { occupiedSkidNos },
    }), null);
  }
  assert.equal(readPaintingLineStopperState({
    deviceType: 'stacker', assetCode: 'ST12', fields: { occupiedSkidNos: ['A'] },
  }), null);
  assert.equal(readPaintingLineStopperState({
    deviceType: 'stopper_tz', assetCode: 'DC1', fields: { occupiedSkidNos: ['A'] },
  }), null);
});

test('长点停止器从出口释放，到达时走完长点到控制端', () => {
  const declaration = createDeclaration();
  declaration.segments.push({
    ...segment('ST1', 'ST1', 'ST1', [[0, 0, 0], [0, 0, 2]]),
    kind: 'junction',
  });
  const graph = new PaintingLineTrafficGraph(declaration);
  const states = new Map([['ST1', state('ST1', ['A'])]]);
  const arrival = graph.createDepartureRoute('ST0', 'A', states);
  assert.deepEqual(arrival.segmentIds.slice(0, 2), ['ST0_ST1', 'ST1']);
  const departure = graph.createDepartureRoute('ST1', 'A', new Map());
  assert.equal(departure.segmentIds.includes('ST1'), false);
  assert.equal(departure.segmentIds[0], 'ST1_DC1');
  const initialQueue = graph.createArrivalRoute('ST1');
  assert.deepEqual(initialQueue.segmentIds, ['ST0_ST1', 'ST1']);
});

test('首次消息建立排队，不释放；后续有效变化只释放旧队首', () => {
  const { controller, created } = createController();
  controller.sync([state('ST1', ['A', 'B'])]);
  initialize(controller);
  assert.deepEqual(created, ['A', 'B']);
  assert.equal(vehicle(controller, 'A').state, 'queued');
  assert.equal(vehicle(controller, 'B').state, 'queued');
  const frontDistance = vehicle(controller, 'A').distanceMeters;
  const followerDistance = vehicle(controller, 'B').distanceMeters;
  assert.ok(Math.abs(frontDistance - followerDistance - 3.5) < 1e-7);

  controller.sync([state('ST1', ['B'])]);
  assert.equal(vehicle(controller, 'A').state, 'moving');
  assert.equal(vehicle(controller, 'B').state, 'queued');
  const releasedDistance = vehicle(controller, 'A').distanceMeters;
  const followerBefore = vehicle(controller, 'B').distanceMeters;
  controller.tick(0.1);
  assert.ok(vehicle(controller, 'A').distanceMeters > releasedDistance);
  assert.ok(vehicle(controller, 'B').distanceMeters > followerBefore);

  controller.sync([state('ST1', ['B'])]);
  assert.equal(vehicle(controller, 'A').distanceMeters, releasedDistance + 0.2);
  controller.sync([state('ST1', ['B'])]);
  controller.tick(0.1);
  assert.ok(Math.abs(vehicle(controller, 'A').distanceMeters - (releasedDistance + 0.4)) < 1e-7);
});

test('道岔按下一停止器中的相同小车编号选择 FS 分支', () => {
  const { controller } = createController();
  controller.sync([state('ST1', ['A'])]);
  initialize(controller);
  controller.sync([state('ST1', []), state('ST3', [])]);
  assert.equal(vehicle(controller, 'A').state, 'moving');
  controller.sync([state('ST1', []), state('ST3', ['A'])]);
  const released = vehicle(controller, 'A');
  assert.equal(released.state, 'moving');
  assert.equal(released.route.destinationStopperId, 'ST3');
  assert.equal(released.route.destinationReported, true);
  assert.ok(released.route.segmentIds.includes('DC1FS_ST3'));
  assert.equal(released.route.segmentIds.includes('DC1FB_ST2'), false);
});

test('车辆尚未过岔可按新数据改路，过岔后保持原分支', () => {
  const { controller } = createController();
  controller.sync([state('ST1', ['A'])]);
  initialize(controller);
  controller.sync([state('ST1', []), state('ST2', [])]);
  assert.ok(vehicle(controller, 'A').route.segmentIds.includes('DC1FB_ST2'));

  controller.sync([state('ST1', []), state('ST2', []), state('ST3', ['A'])]);
  assert.ok(vehicle(controller, 'A').route.segmentIds.includes('DC1FS_ST3'));

  controller.setVehicleDistance(vehicle(controller, 'A'), 11);
  controller.sync([state('ST1', []), state('ST2', ['A']), state('ST3', [])]);
  assert.ok(vehicle(controller, 'A').route.segmentIds.includes('DC1FS_ST3'));
});

test('编号未登记时驶离，后续新编号只在目标停止器上游补入一次', () => {
  const { controller, created, disposed } = createController();
  controller.sync([state('ST1', ['A'])]);
  initialize(controller);
  controller.sync([state('ST1', [])]);
  const released = vehicle(controller, 'A');
  assert.equal(released.route.destinationStopperId, 'ST2');
  assert.equal(released.route.destinationReported, false);
  assert.ok(released.route.segmentIds.includes('DC1FB_ST2'));
  for (let index = 0; index < 80 && vehicle(controller, 'A'); index += 1) controller.tick(0.25);
  assert.equal(vehicle(controller, 'A'), undefined);
  assert.deepEqual(disposed, ['A']);

  controller.sync([state('ST1', []), state('ST2', ['C'])]);
  assert.deepEqual(created, ['A', 'C']);
  assert.equal(vehicle(controller, 'C').state, 'queued');
  assert.equal(vehicle(controller, 'C').stopperId, 'ST2');
  controller.sync([state('ST1', []), state('ST2', ['C'])]);
  assert.deepEqual(created, ['A', 'C']);
});

test('连续释放的多辆小车保持实测外廓加额外间距', () => {
  const { controller } = createController();
  controller.sync([state('ST1', ['A', 'B'])]);
  initialize(controller);
  controller.sync([state('ST1', ['B']), state('ST2', ['A'])]);
  controller.setVehicleDistance(vehicle(controller, 'A'), 2);
  controller.sync([state('ST1', []), state('ST2', ['A', 'B'])]);
  const second = vehicle(controller, 'B');
  assert.equal(second.state, 'moving');
  const initialSecondDistance = second.distanceMeters;
  controller.tick(0.25);
  assert.equal(second.distanceMeters, initialSecondDistance, '前车间距不足时后车保持');

  controller.setVehicleDistance(vehicle(controller, 'A'), 5);
  controller.tick(0.25);
  assert.ok(second.distanceMeters > initialSecondDistance);
  assert.ok(vehicle(controller, 'A').distanceMeters - second.distanceMeters >= 3.5 - 1e-7);
});

test('清空全部停止器数据会释放车辆和队列状态', () => {
  const { controller, disposed } = createController();
  controller.sync([state('ST1', ['A', 'B'])]);
  assert.equal(controller.getVehicles().length, 2);
  controller.sync([]);
  assert.equal(controller.getVehicles().length, 0);
  assert.deepEqual(disposed.sort(), ['A', 'B']);
  assert.equal(controller.getStates().size, 0);
});

test('场景级编号已被其它产生器占用时不重复生成，释放后可接管', () => {
  const first = createController();
  first.controller.sync([state('ST1', ['A'])]);
  const second = createController(skidNo => first.controller.hasVehicle(skidNo));
  second.controller.sync([state('ST2', ['A'])]);
  assert.deepEqual(second.created, []);
  first.controller.reset();
  second.controller.sync([state('ST2', ['A'])]);
  assert.deepEqual(second.created, ['A']);
});

test('重复编号由最下游停止器持有，上游压缩队列并转移已有车辆', () => {
  const { controller, created } = createController();
  controller.sync([state('ST1', ['A', 'B', 'C']), state('ST2', ['B'])]);
  initialize(controller);
  assert.equal(vehicle(controller, 'A').stopperId, 'ST1');
  assert.equal(vehicle(controller, 'B').stopperId, 'ST2');
  assert.equal(vehicle(controller, 'C').stopperId, 'ST1');
  assert.ok(Math.abs(vehicle(controller, 'A').distanceMeters
    - vehicle(controller, 'C').distanceMeters - 3.5) < 1e-7, '上游不得为下游车辆保留空位');

  const previousCDistance = vehicle(controller, 'C').distanceMeters;
  controller.sync([state('ST1', ['A', 'B', 'C']), state('ST2', ['B']), state('ST4', ['A'])]);
  initialize(controller);
  assert.equal(vehicle(controller, 'A').stopperId, 'ST4', '更下游的 ST4 应接管 A');
  assert.equal(vehicle(controller, 'A').positionInitialized, true);
  for (let index = 0; index < 20; index += 1) controller.tick(0.25);
  assert.ok(Math.abs(vehicle(controller, 'C').distanceMeters - previousCDistance - 3.5) < 1e-7,
    'A 转移后 C 应补到 ST1 队首');
  assert.equal(created.length, 3, '转移所有权不得重新创建车辆模型');
});

test('真实业务图中 ST18 优先持有与 ST16 重复的小车', () => {
  const controller = new PaintingLineStopperTrafficController(new PaintingLineTrafficGraph(paintingLineMap), {
    createVehicle: () => {}, disposeVehicle: () => {},
  }, { speedMetersPerSecond: 0.6, gapMeters: 0.5 });
  controller.setVehicleEnvelope([1, 1], 2);
  controller.sync([
    state('ST16', ['60', '58', '245']),
    state('ST18', ['244', '142', '177', '60', '250']),
  ]);
  initialize(controller);
  assert.equal(vehicle(controller, '60').stopperId, 'ST18');
  assert.deepEqual(controller.getVehicles().filter(item => item.stopperId === 'ST18')
    .map(item => item.skidNo).sort(), ['142', '177', '244', '250', '60']);
  const upstream = controller.getVehicles().filter(item => item.stopperId === 'ST16');
  assert.deepEqual(upstream.map(item => item.skidNo).sort(), ['245', '58']);
  assert.deepEqual(upstream.map(item => (
    item.route.track.lengthMeters - 3.05 - item.distanceMeters
  )).sort((left, right) => left - right), [0, 3.5], 'ST16 只能为实际持有的 58、245 分配连续车位');
});

test('真实线体业务图沿 DC4 长点选择下一停止器所在分支', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  assert.equal(paintingLineMap.segments.length, 257);
  const route = graph.createDepartureRoute('ST12', 'SKID-A', new Map([
    ['ST16', state('ST16', ['SKID-A'])],
  ]));
  assert.ok(route);
  assert.equal(route.destinationStopperId, 'ST16');
  assert.equal(route.destinationReported, true);
  assert.deepEqual(route.segmentIds.slice(0, 3), ['ST12_DC4', 'DC4', 'DC4FB_ST16']);
  const arrival = graph.createArrivalRoute('ST17');
  assert.equal(arrival.segmentIds.at(-1), 'ST17');
});

test('ST122 的十一辆小车使用单向弧线且不被队列截断', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const route = graph.createArrivalRoute('ST122');
  assert.deepEqual(route.segmentIds, ['ST121_ST122']);
  assert.ok(route.track.lengthMeters > 40 && route.track.lengthMeters < 60);
  const occupiedSkidNos = Array.from({ length: 11 }, (_, index) => String(1001 + index));
  const controller = new PaintingLineStopperTrafficController(graph, {
    createVehicle: () => {}, disposeVehicle: () => {},
  }, { speedMetersPerSecond: 0.6, gapMeters: 0.5 });
  controller.sync([{ assetCode: 'ST122', occupiedSkidNos }]);
  assert.equal(controller.getVehicles().length, 11);
  assert.deepEqual(controller.getVehicles().map(vehicle => vehicle.skidNo), occupiedSkidNos);
  for (const vehicle of controller.getVehicles()) {
    const sample = vehicle.route.track.sampleAtDistance(vehicle.distanceMeters);
    assert.ok(Number.isFinite(sample.position.x) && Number.isFinite(sample.position.z));
  }
});

test('合批原网格退出激活评估，释放批次后恢复原状态', () => {
  const scene = new Scene(new NullEngine());
  const root = new TransformNode('carrier', scene);
  const mesh = MeshBuilder.CreateBox('carrier_part', { size: 1 }, scene);
  mesh.parent = root;
  mesh.layerMask = 0x1000;
  mesh.isPickable = true;
  mesh.setEnabled(true);
  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  renderer.sync([{
    key: 'A', root, dirty: true,
    minimumWorld: new Vector3(-0.5, -0.5, -0.5), maximumWorld: new Vector3(0.5, 0.5, 0.5),
  }]);
  assert.equal(mesh.isEnabled(), false);
  assert.equal(mesh.layerMask, 0);
  assert.equal(mesh.isPickable, false);
  assert.equal(renderer.getMetrics().batchCount, 1);
  renderer.dispose();
  assert.equal(mesh.isEnabled(), true);
  assert.equal(mesh.layerMask, 0x1000);
  assert.equal(mesh.isPickable, true);
  scene.dispose();
});

test('可见车辆集合变化时保留货物批次并更新实例身份', () => {
  const scene = new Scene(new NullEngine());
  const roots = ['A', 'B'].map((key, index) => {
    const root = new TransformNode(`carrier_${key}`, scene);
    root.position.x = index * 100;
    const mesh = MeshBuilder.CreateBox('cargo', { size: 1 }, scene);
    mesh.parent = root;
    mesh.metadata = { generatedUnitEntityId: `${key}_cargo` };
    root.computeWorldMatrix(true);
    return root;
  });
  roots[0].getChildMeshes()[0].geometry.applyToMesh(roots[1].getChildMeshes()[0]);
  const entries = roots.map((root, index) => ({
    key: String.fromCharCode(65 + index), root, dirty: true,
    minimumWorld: new Vector3(index * 100 - 0.5, -0.5, -0.5),
    maximumWorld: new Vector3(index * 100 + 0.5, 0.5, 0.5),
  }));
  const renderer = new PaintingLineCarrierBatchRenderer(scene);
  renderer.sync([entries[0]]);
  const batch = scene.meshes.find(mesh => mesh.metadata?.paintingLineCarrierBatch);
  assert.ok(batch);
  assert.equal(batch.thinInstanceCount, 1);
  assert.equal(batch.metadata.generatedUnitInstances[0].generatedUnitEntityId, 'A_cargo');
  renderer.sync(entries);
  assert.equal(scene.meshes.find(mesh => mesh.metadata?.paintingLineCarrierBatch), batch);
  assert.equal(batch.thinInstanceCount, 2);
  renderer.sync([entries[1]]);
  assert.equal(scene.meshes.find(mesh => mesh.metadata?.paintingLineCarrierBatch), batch);
  assert.equal(batch.thinInstanceCount, 1);
  assert.equal(batch.metadata.generatedUnitInstances[0].generatedUnitEntityId, 'B_cargo');
  assert.deepEqual([...batch.thinInstanceGetWorldMatrices()[0].getTranslation().asArray()], [100, 0, 0]);
  renderer.dispose();
  assert.equal(roots.every(root => root.getChildMeshes()[0].isEnabled()), true);
  scene.dispose();
});

test('真实 GLB 多车接收 MQTT 后独立装配、释放并清理', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const modelData = readGlbBase64(resolveGlbPath(
    MATERIAL_MODEL_DIR,
    'ZYF_EQ_TZXC_Optimized_LowPoly_Draco.glb',
  ));
  const container = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${modelData}`,
    scene,
    null,
    '.glb',
  );
  const ownerRoot = new TransformNode('painting_line_generator', scene);
  const roots = new Map();
  declarationReads = 0;
  const runtime = new PaintingLineTrafficRuntime(
    scene,
    ownerRoot,
    createDeclaration(),
    skidNo => {
      const root = new TransformNode(`${skidNo}_carrierRoot`, scene);
      const instantiated = container.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
      for (const node of instantiated.rootNodes) node.parent = root;
      for (const node of root.getDescendants(false)) {
        node.name = node.name.split('.').at(-1) ?? node.name;
        node.metadata = {
          generatorEntityId: 'painting-line-generator',
          sourceAssetCode: skidNo,
          generatedUnitEntityId: `${skidNo}_runtime`,
        };
      }
      roots.set(skidNo, root);
      return {
        getRoot: () => root.isDisposed() ? null : root,
        getRigDeclaration: () => { declarationReads += 1; return carrierRig; },
        getError: () => null,
        dispose: () => { instantiated.dispose(); if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 2, vehicleGapMeters: 0.5 },
    { kind: 'model' },
  );
  t.after(() => {
    runtime.dispose();
    container.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });
  const publish = (queue, sequence) => ingestDeviceTelemetryMessage(
    'dt/factory/logistics/stopper_tz/ST1/twindatadriven/joint',
    JSON.stringify({ seq: sequence, data: [{ p: 'occupiedSkidNos', v: queue }] }),
    { receivedAt: sequence },
  );

  publish(['A', 'B'], 1);
  let status = runtime.tick(0.01);
  assert.equal(status.state, 'ready', JSON.stringify({ status, nodes: roots.get('A')?.getDescendants(false).map(node => `${node.name}:${node.getClassName()}`) }));
  assert.equal(runtime.getVehicleCount(), 2);
  for (const skidNo of ['A', 'B']) {
    const root = roots.get(skidNo);
    const baseCenter = root.getDescendants(false).find(node => node.name.endsWith('_paintingLineBaseCenter'));
    assert.ok(baseCenter, `${skidNo} 未建立独立装配枢轴`);
    const rail = root.getDescendants(false).find(node => node.name === 'Rail_01_M');
    assert.equal(rail.parent.name, 'Rail_01_R');
    const renderableSources = root.getChildMeshes(false).filter(mesh => mesh.getTotalVertices() > 0);
    assert.ok(renderableSources.every(mesh => mesh.layerMask === 0 && !mesh.isPickable && !mesh.isEnabled() && !scene.meshes.includes(mesh)),
      '全部可合批原网格（含镜像单面链节）必须退出激活评估、移出 scene.meshes 并停止重复绘制');
    const nativeChains = root.getChildMeshes(false).filter(mesh => mesh.name.includes('Link_'));
    if (nativeChains.length > 0) assert.equal(nativeChains.length, 68);
  }
  const expectedSourceMeshCount = [...roots.values()].reduce(
    (total, root) => total + root.getChildMeshes(false).filter(mesh => mesh.getTotalVertices() > 0).length,
    0,
  );
  const perfMetrics = runtime.getPerformanceMetrics();
  assert.equal(perfMetrics.appliedVehicleCount, 2);
  assert.equal(perfMetrics.telemetrySyncCount, 1);
  assert.equal(perfMetrics.instanceCount, 2);
  assert.equal(perfMetrics.sourceMeshCount, expectedSourceMeshCount);
  assert.ok(perfMetrics.batchCount > 0 && perfMetrics.batchCount <= 55, '同几何同材质归并后批次数应显著低于原零件总数');
  assert.equal(declarationReads, 2);
  publish(['A', 'B'], 1);
  runtime.tick(0);
  assert.equal(runtime.getPerformanceMetrics().telemetrySyncCount, 1, '重复心跳不得重新调度完整队列');
  const batches = scene.meshes.filter(mesh => mesh.metadata?.paintingLineCarrierBatch === true);
  assert.equal(batches.length, perfMetrics.batchCount);
  const chainBatches = batches.filter(mesh => mesh.name.includes('_Link_'));
  if (chainBatches.length > 0) {
    assert.ok(chainBatches.every(mesh => mesh.material.backFaceCulling === true));
    assert.equal(chainBatches.reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0), 68 * 2,
      '两种链节 Geometry 的负方向批次必须保留全部实例');
  }
  assert.equal(batches.reduce((sum, mesh) => sum + mesh.thinInstanceCount, 0), expectedSourceMeshCount,
    '合批实例总数必须覆盖全部可合批源网格');
  assert.ok(batches.every(mesh => mesh.getChildMeshes(false).length === 0),
    '零件批次不得重复克隆已由其它批次承载的子网格');
  const singlePartBatch = batches.find(mesh => mesh.thinInstanceCount >= 2) ?? batches[0];
  assert.equal(singlePartBatch.metadata.generatedUnitInstances[0].sourceAssetCode, 'A');
  assert.equal(singlePartBatch.metadata.generatedUnitInstances[singlePartBatch.thinInstanceCount - 1].sourceAssetCode, 'B');
  assert.deepEqual(readGeneratedUnitClickTarget(singlePartBatch), {
    bindingEntityId: 'painting-line-generator', assetCode: 'A', highlightEntityId: 'A_runtime', unitKind: 'cargo',
  }, '多选拾取预筛选必须承认薄实例批次');
  assert.deepEqual(readGeneratedUnitClickTarget(singlePartBatch, singlePartBatch.thinInstanceCount - 1), {
    bindingEntityId: 'painting-line-generator', assetCode: 'B', highlightEntityId: 'B_runtime', unitKind: 'cargo',
  });
  const stopperBatch = { metadata: {
    paintingLineStopperBatch: true,
    generatedUnitInstances: [{
      generatorEntityId: 'painting-line-generator', paintingLineStopperId: 'ST17', paintingLineMapEntityId: 'map',
      generatedUnitEntityId: 'stopper-17-runtime', sourceAssetCode: 'ST17',
    }],
  } };
  assert.deepEqual(readGeneratedUnitClickTarget(stopperBatch, 0), {
    bindingEntityId: 'painting-line-generator', assetCode: 'ST17', highlightEntityId: 'stopper-17-runtime',
    unitKind: 'painting-line-stopper', mapEntityId: 'map', stopperId: 'ST17',
  });
  let bufferUpdates = 0;
  let boundingUpdates = 0;
  const bufferUpdated = batches[0].thinInstanceBufferUpdated.bind(batches[0]);
  const boundingUpdated = batches[0].thinInstanceRefreshBoundingInfo.bind(batches[0]);
  batches[0].thinInstanceBufferUpdated = (...args) => { bufferUpdates += 1; return bufferUpdated(...args); };
  batches[0].thinInstanceRefreshBoundingInfo = (...args) => { boundingUpdates += 1; return boundingUpdated(...args); };
  runtime.tick(0);
  assert.equal(declarationReads, 2, '车辆就绪后不得逐帧重复读取装配声明');
  assert.equal(runtime.getPerformanceMetrics().appliedVehicleCount, 0, '静止车辆不得重复执行装配和矩阵写入');
  assert.equal(bufferUpdates, 0, '静止帧不得重复上传实例矩阵');
  assert.equal(boundingUpdates, 0, '静止帧不得重算实例包围盒');
  const camera = new FreeCamera('batch_visibility_camera', new Vector3(0, 0, -100), scene);
  camera.setTarget(new Vector3(0, 0, -200));
  runtime.tick(0);
  assert.equal(runtime.getPerformanceMetrics().instanceCount, 0, '视锥外车辆不得提交实例');
  camera.setTarget(Vector3.Zero());
  runtime.tick(0);
  assert.equal(runtime.getPerformanceMetrics().instanceCount, 2);

  publish(['B'], 2);
  status = runtime.tick(0.1);
  assert.equal(status.state, 'ready', status.message);
  assert.equal(runtime.getVehicleCount(), 2);
  assert.ok(runtime.getVehicleDistance('A') < 1, '释放车辆从当前停止器出口起步');
  const followerDistance = runtime.getVehicleDistance('B');
  runtime.tick(0.1);
  assert.ok(runtime.getVehicleDistance('B') >= followerDistance);

  runtime.dispose();
  assert.equal(scene.meshes.some(mesh => mesh.metadata?.paintingLineCarrierBatch === true), false);
  for (const root of roots.values()) assert.equal(root.isDisposed(), true);
  assert.equal(container.rootNodes[0].isDisposed(), false);
  assert.equal(container.rootNodes[0].getDescendants(false).some(node => node.name.endsWith('_paintingLineBaseCenter')), false);
});

test('控制点侧边栏按线体反查产生器并选择最近接收的停止器快照', () => {
  const scene = {
    entityIds: ['generator-a', 'generator-b', 'other'],
    entities: {
      'generator-a': { name: '涂装线 A', components: { paintingLineGenerator: {
        route: { kind: 'model', mapEntityId: 'map' }, drive: { mode: 'stopper' },
      } } },
      'generator-b': { name: '涂装线 B', components: { paintingLineGenerator: {
        route: { kind: 'model', mapEntityId: 'map' }, drive: { mode: 'demo' },
      } } },
      other: { name: '其它线体', components: { paintingLineGenerator: {
        route: { kind: 'model', mapEntityId: 'other-map' }, drive: { mode: 'stopper' },
      } } },
    },
  };
  assert.deepEqual(findPaintingLineMapGenerators(scene, 'map'), [
    { id: 'generator-a', name: '涂装线 A', mode: 'stopper' },
    { id: 'generator-b', name: '涂装线 B', mode: 'demo' },
  ]);

  const store = new DeviceTelemetryStore();
  const publish = (sourceId, receivedAt, occupiedSkidNos, assetCode = 'ST17') => store.upsert(
    createDeviceTelemetrySnapshot({
      sourceId,
      topic: `dt/factory/logistics/stopper_tz/${assetCode}/twindatadriven/joint`,
      deviceType: 'stopper_tz',
      assetCode,
      payloadDeviceCode: assetCode,
      spawnerCode: null,
      sourceTimestamp: null,
      sequence: null,
      fields: { occupiedSkidNos },
    }, receivedAt),
  );
  publish('source-a', 100, ['A']);
  publish('source-b', 200, ['B', 'C']);
  publish('source-a', 150, ['D']);
  publish('source-c', 300, ['OTHER'], 'ST18');
  const latest = getLatestPaintingLineStopperSnapshot('ST17', store);
  assert.equal(latest.sourceId, 'source-b');
  assert.deepEqual(latest.fields.occupiedSkidNos, ['B', 'C']);
  assert.equal(getLatestPaintingLineStopperSnapshot('ST99', store), null);
});

test('涂装线 POI 组件经 MQTT 驱动真实多车并释放运行实例', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const sourceRoot = new TransformNode('poi_source_carrier', scene);
  const contentRoot = new TransformNode('poi_source_content', scene);
  contentRoot.parent = sourceRoot;
  const modelData = readGlbBase64(resolveGlbPath(
    MATERIAL_MODEL_DIR,
    'ZYF_EQ_TZXC_Optimized_LowPoly_Draco.glb',
  ));
  const imported = await SceneLoader.ImportMeshAsync(
    null,
    '',
    `data:model/gltf-binary;base64,${modelData}`,
    scene,
    null,
    '.glb',
  );
  imported.meshes[0].parent = contentRoot;
  const mapRoot = new TransformNode('poi_map', scene);
  const mapDeclaration = createDeclaration();
  const roots = new Map();
  const runtime = new PoiEffectRuntime(scene, () => null, () => true, false, {
    resolvePaintingLineMap: id => id === 'map' ? { root: mapRoot, declaration: mapDeclaration } : null,
    createCarrier: (generatorId, skidNo) => {
      assert.equal(generatorId, 'generator');
      const root = sourceRoot.clone(`${skidNo}_poiCarrier`, null, false);
      assert.ok(root);
      for (const node of root.getDescendants(false)) node.name = node.name.split('.').at(-1) ?? node.name;
      roots.set(skidNo, root);
      return {
        getRoot: () => root.isDisposed() ? null : root,
        getRigDeclaration: () => { declarationReads += 1; return carrierRig; },
        getError: () => null,
        dispose: () => { if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
  });
  const component = createDefaultPaintingLineGeneratorConfig('model');
  component.route.mapEntityId = 'map';
  component.route.trackId = 'main';
  component.drive.mode = 'stopper';
  component.drive.speedMetersPerSecond = 2;
  component.defaultTarget = {
    kind: 'model',
    assetId: 'carrier',
    displayName: '涂装线小车',
    modelAsset: {
      sourcePath: 'carrier.glb',
      sourceUrl: 'editor-asset://local/carrier.glb',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: carrierRig },
    },
  };
  runtime.syncPaintingLine({
    id: 'generator',
    components: {
      paintingLineGenerator: component,
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
    },
  }, false, true, true);
  t.after(() => {
    runtime.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });
  const publish = (queue, sequence) => ingestDeviceTelemetryMessage(
    'dt/factory/logistics/stopper_tz/ST1/twindatadriven/joint',
    JSON.stringify({ seq: sequence, data: [{ p: 'occupiedSkidNos', v: queue }] }),
    { receivedAt: sequence },
  );
  publish(['A', 'B'], 1);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  const initialStatus = runtime.getPaintingLineStatus('generator');
  const debugTraffic = runtime.entries.get('generator')?.resources.paintingLine?.traffic;
  assert.equal(initialStatus.state, 'ready', JSON.stringify({ initialStatus, debug: debugTraffic?.controller?.getVehicles().map(vehicle => ({ skidNo: vehicle.skidNo, distance: vehicle.distanceMeters, length: vehicle.route.track.lengthMeters, initialized: vehicle.positionInitialized })), restSpan: debugTraffic?.controller?.vehicleRestSpanMeters }));
  assert.equal(roots.size, 2);
  const before = roots.get('A').getDescendants(false)
    .find(node => node.name.endsWith('_paintingLineBaseCenter')).position.clone();
  publish(['B'], 2);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  const releaseStatus = runtime.getPaintingLineStatus('generator');
  assert.equal(releaseStatus.state, 'ready', releaseStatus.message);
  const after = roots.get('A').getDescendants(false)
    .find(node => node.name.endsWith('_paintingLineBaseCenter')).position;
  assert.ok(Math.abs(after.x - before.x) > 0.1, JSON.stringify({ before: before.asArray(), after: after.asArray(), releaseStatus }));
  runtime.dispose();
  for (const root of roots.values()) assert.equal(root.isDisposed(), true);
  assert.equal(sourceRoot.isDisposed(), false);
});

test('停止器扩展字段 occupiedSkidWorkpieceTypes / occupiedSkidPaintColors 与去重车号下标对齐', () => {
  const parsed = readPaintingLineStopperState({
    deviceType: 'stopper_tz',
    assetCode: 'ST12',
    fields: {
      occupiedSkidNos: [' A ', 102, 'A', 'B'],
      occupiedSkidWorkpieceTypes: [1, ' 重型 ', '重复项类型忽略', null],
      occupiedSkidPaintColors: ['#FF0000', ' 蓝色 ', 'red', 'yellow'],
    },
  });
  assert.deepEqual(parsed, {
    assetCode: 'ST12',
    occupiedSkidNos: ['A', '102', 'B'],
    occupiedSkidWorkpieceTypes: ['1', '重型', null],
    occupiedSkidPaintColors: ['#FF0000', '蓝色', 'yellow'],
  });
  assert.deepEqual(readPaintingLineStopperState({
    deviceType: 'stopper_tz', assetCode: 'ST12', fields: { occupiedSkidNos: ['A'] },
  }), { assetCode: 'ST12', occupiedSkidNos: ['A'] }, '旧报文缺少扩展数组时不附加 undefined 键');
  assert.deepEqual(readPaintingLineStopperState({
    deviceType: 'stopper_tz', assetCode: 'ST12',
    fields: { occupiedSkidNos: ['A', 'B'], occupiedSkidWorkpieceTypes: 'bad', occupiedSkidPaintColors: ['red', Number.NaN] },
  }), { assetCode: 'ST12', occupiedSkidNos: ['A', 'B'], occupiedSkidPaintColors: ['red', null] });
});

test('货物颜色解析优先级、内置色名/Hex 与小车类型回退规则', () => {
  const paint = sanitizePaintingLineGeneratorConfig({
    cargoPaint: {
      enabled: true,
      defaultColor: '#AABBCC',
      colorRules: [{ id: 'r1', value: ' 7 ', color: '#FF0000' }, { id: 'r2', value: 'bad', color: 'oops' }],
      meshKeywords: ['运输', 'Chain', '运输'],
    },
  }).cargoPaint;
  assert.equal(paint.defaultColor, '#aabbcc');
  assert.equal(paint.colorRules.length, 1, '非法颜色映射在清洗时过滤');
  assert.deepEqual(paint.meshKeywords, ['运输', 'Chain']);
  assert.equal(resolvePaintingLineCargoColor(7, paint), '#ff0000');
  assert.equal(resolvePaintingLineCargoColor('#0F0', paint), '#00ff00');
  assert.equal(resolvePaintingLineCargoColor('蓝色', paint), '#0066ff');
  assert.equal(resolvePaintingLineCargoColor('RED', paint), '#ff0000');
  assert.equal(resolvePaintingLineCargoColor('rgb(0, 255, 0)', paint), '#00ff00');
  assert.equal(resolvePaintingLineCargoColor('未定义编码', paint), '#aabbcc');
  assert.equal(resolvePaintingLineCargoColor(null, paint), '#aabbcc');
  assert.equal(normalizePaintingLineHexColor('0x112233'), '#112233');
  assert.equal(resolvePaintingLineCargoColor('red', { ...paint, enabled: false }), null);

  const fallback = { kind: 'model', assetId: 'fallback', modelAsset: { sourcePath: 'f.glb' } };
  const ruleTarget = { kind: 'model', assetId: 'type-a', modelAsset: { sourcePath: 'a.glb' } };
  const rules = [{ id: 't1', workpieceType: ' TypeA ', target: ruleTarget }];
  assert.equal(resolvePaintingLineSkidTypeTarget('typea', rules, fallback), ruleTarget);
  assert.equal(resolvePaintingLineSkidTypeTarget('unknown', rules, fallback), fallback);
  assert.equal(resolvePaintingLineSkidTypeTarget(null, rules, fallback), fallback);
});

test('停止器队列不变时同步更新车型与货物颜色，跨站途中保持外观并优先取持有停止器数据', () => {
  const { controller, created, disposed } = createController();
  controller.sync([{
    assetCode: 'ST1', occupiedSkidNos: ['A', 'B'],
    occupiedSkidWorkpieceTypes: ['T1', 'T1'], occupiedSkidPaintColors: ['#ff0000', '#00ff00'],
  }]);
  initialize(controller);
  const vehicleA = vehicle(controller, 'A');
  assert.equal(vehicleA.workpieceType, 'T1');
  assert.equal(vehicleA.paintColorValue, '#ff0000');

  controller.sync([{
    assetCode: 'ST1', occupiedSkidNos: ['A', 'B'],
    occupiedSkidWorkpieceTypes: ['T2', 'T1'], occupiedSkidPaintColors: ['blue', '#00ff00'],
  }]);
  assert.equal(vehicleA.workpieceType, 'T2', '队列顺序未变但类型变化仍需更新');
  assert.equal(vehicleA.paintColorValue, 'blue', '队列顺序未变但颜色变化仍需更新');
  assert.deepEqual(created, ['A', 'B']);
  assert.deepEqual(disposed, []);

  controller.sync([{
    assetCode: 'ST1', occupiedSkidNos: ['B'],
    occupiedSkidWorkpieceTypes: ['T1'], occupiedSkidPaintColors: ['#00ff00'],
  }]);
  assert.equal(vehicleA.state, 'moving');
  assert.equal(vehicleA.workpieceType, 'T2', '未在任何停止器登记的行驶途中保持最近外观');
  assert.equal(vehicleA.paintColorValue, 'blue');

  controller.sync([
    { assetCode: 'ST1', occupiedSkidNos: ['B'], occupiedSkidWorkpieceTypes: ['T1'], occupiedSkidPaintColors: ['#00ff00'] },
    { assetCode: 'ST2', occupiedSkidNos: ['A'], occupiedSkidWorkpieceTypes: ['T3'], occupiedSkidPaintColors: ['yellow'] },
  ]);
  assert.equal(vehicleA.workpieceType, 'T3');
  assert.equal(vehicleA.paintColorValue, 'yellow');

  controller.sync([
    { assetCode: 'ST1', occupiedSkidNos: ['B', 'A'], occupiedSkidWorkpieceTypes: ['T1', 'UP'], occupiedSkidPaintColors: ['#00ff00', '#111111'] },
    { assetCode: 'ST2', occupiedSkidNos: ['A'], occupiedSkidWorkpieceTypes: ['OWN'], occupiedSkidPaintColors: [] },
  ]);
  assert.equal(vehicleA.workpieceType, 'OWN', '同一车号被多停止器登记时优先下游持有停止器的非空类型');
  assert.equal(vehicleA.paintColorValue, '#111111', '持有停止器颜色项缺失时回退其它登记停止器的非空颜色');

  controller.sync([
    { assetCode: 'ST1', occupiedSkidNos: ['B'], occupiedSkidWorkpieceTypes: ['T1'], occupiedSkidPaintColors: ['#00ff00'] },
    { assetCode: 'ST2', occupiedSkidNos: ['A'] },
  ]);
  assert.equal(vehicleA.workpieceType, null, '持有停止器未提供类型数组时清空为回退类型');
  assert.equal(vehicleA.paintColorValue, null);
  controller.dispose();
});

test('涂装线多车按报文类型选择模型、按颜色给货物合批着色且不改源材质', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const loadContainer = async dir => {
    const glbPath = resolveGlbPath(dir, 'unused.glb');
    return SceneLoader.LoadAssetContainerAsync('', `data:model/gltf-binary;base64,${readGlbBase64(glbPath)}`, scene, null, '.glb');
  };
  const materialContainer = await loadContainer(MATERIAL_MODEL_DIR);
  const carrierContainer = await loadContainer(CARRIER_MODEL_DIR);
  const ownerRoot = new TransformNode('painting_line_generator_appearance', scene);
  const declaration = createDeclaration();
  declaration.segments = declaration.segments.map(seg => seg.id === 'ST0_ST1'
    ? { ...seg, geometry: { kind: 'line', path: '-80,0,0;0,0,0' } }
    : seg);

  const factoryCalls = [];
  const handlesByRoot = [];
  const factory = (skidNo, target) => {
    factoryCalls.push({ skidNo, target });
    const container = target.assetId === 'carrier-only' ? carrierContainer : materialContainer;
    const root = new TransformNode(`${skidNo}_appearanceRoot_${factoryCalls.length}`, scene);
    const instantiated = container.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
    for (const node of instantiated.rootNodes) node.parent = root;
    for (const node of root.getDescendants(false)) {
      node.name = node.name.split('.').at(-1) ?? node.name;
      node.metadata = {
        generatorEntityId: 'painting-line-generator', sourceAssetCode: skidNo, generatedUnitEntityId: `${skidNo}_runtime`,
      };
    }
    const record = { skidNo, target, root, disposed: false };
    handlesByRoot.push(record);
    return {
      getRoot: () => root.isDisposed() ? null : root,
      getRigDeclaration: () => carrierRig,
      getError: () => null,
      dispose: () => {
        record.disposed = true;
        instantiated.dispose();
        if (!root.isDisposed()) root.dispose(false, false);
      },
    };
  };

  const materialTarget = {
    kind: 'model', assetId: 'material-model', displayName: '涂装物料',
    modelAsset: {
      sourcePath: 'material.glb', sourceUrl: 'editor-asset://local/material.glb', lengthUnit: 'meter', unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: carrierRig },
    },
  };
  const carrierOnlyTarget = {
    kind: 'model', assetId: 'carrier-only', displayName: '纯小车',
    modelAsset: {
      sourcePath: 'carrier-only.glb', sourceUrl: 'editor-asset://local/carrier-only.glb', lengthUnit: 'meter', unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: carrierRig },
    },
  };
  const drive = { speedMetersPerSecond: 0.5, vehicleGapMeters: 0.5 };
  const cargoPaint = {
    enabled: true,
    defaultColor: null,
    colorRules: [{ id: 'c-code', value: '7', color: '#00ff00' }],
    meshKeywords: ['运输'],
  };
  const runtime = new PaintingLineTrafficRuntime(scene, ownerRoot, declaration, factory, drive, materialTarget, {
    skidTypeRules: [{ id: 'r-empty', workpieceType: '空车', target: carrierOnlyTarget }],
    cargoPaint,
  });
  t.after(() => {
    runtime.dispose();
    materialContainer.dispose();
    carrierContainer.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });

  let sequence = 100;
  const publish = fields => ingestDeviceTelemetryMessage(
    'dt/factory/logistics/stopper_tz/ST1/twindatadriven/joint',
    JSON.stringify({ seq: ++sequence, data: Object.entries(fields).map(([p, v]) => ({ p, v })) }),
    { receivedAt: sequence },
  );
  const runFrames = (count = 4) => { for (let i = 0; i < count; i += 1) runtime.tick(0.016); };
  const cargoBatches = () => scene.meshes.filter(mesh => mesh.metadata?.paintingLineCarrierBatch === true
    && (mesh.material?.name === '运输 1' || mesh.material?.name.includes('运输 1_paint_')));

  publish({
    occupiedSkidNos: ['S1', 'S2', 'S3', 'S4'],
    occupiedSkidWorkpieceTypes: ['空车', 'other', null, 'other'],
    occupiedSkidPaintColors: ['#ff0000', 'red', '#ff0000', '7'],
  });
  runFrames();
  const status = runtime.tick(0);
  assert.equal(status.state, 'ready', status.message);
  assert.equal(runtime.getVehicleCount(), 4);
  assert.equal(factoryCalls.length, 4);
  assert.equal(factoryCalls.find(call => call.skidNo === 'S1')?.target, carrierOnlyTarget);
  assert.equal(factoryCalls.find(call => call.skidNo === 'S2')?.target, materialTarget);

  const initialBatches = cargoBatches();
  const redBatch = initialBatches.find(mesh => mesh.material?.name === '运输 1_paint_#ff0000');
  const greenBatch = initialBatches.find(mesh => mesh.material?.name === '运输 1_paint_#00ff00');
  assert.ok(redBatch && greenBatch, `缺少预期货物颜色批次：${initialBatches.map(mesh => mesh.material?.name)}`);
  assert.equal(redBatch.thinInstanceCount, 2, '同为红色的两车应共用同一货物材质批次');
  assert.deepEqual(redBatch.metadata.generatedUnitInstances.map(item => item.sourceAssetCode), ['S2', 'S3']);
  assert.equal(greenBatch.thinInstanceCount, 1);
  assert.equal(greenBatch.metadata.generatedUnitInstances[0].sourceAssetCode, 'S4');
  assert.ok(Math.abs(redBatch.material.albedoColor.r - 1) < 1e-6 && redBatch.material.albedoColor.g < 1e-6);
  assert.ok(Math.abs(greenBatch.material.albedoColor.g - 1) < 1e-6 && greenBatch.material.albedoColor.r < 1e-6);

  const s2Root = handlesByRoot.find(item => item.skidNo === 'S2').root;
  const s2CargoSource = s2Root.getChildMeshes(false).find(mesh => mesh.name === 'Base_primitive3');
  assert.ok(s2CargoSource, '涂装物料模型应包含 Base_primitive3 货物网格');
  assert.equal(s2CargoSource.material.name, '运输 1', '合批着色不得改写源网格 material 引用');
  assert.ok(s2CargoSource.material.albedoColor.r < 0.05, '源货物材质 albedoColor 保持原值');
  const s1Root = handlesByRoot.find(item => item.skidNo === 'S1').root;
  assert.ok(s1Root.getChildMeshes(false).every(mesh => mesh.name !== 'Base_primitive3'),
    '纯小车模型无货物网格，即使报文带颜色也不产生货物着色实例');

  publish({
    occupiedSkidNos: ['S1', 'S2', 'S3', 'S4'],
    occupiedSkidWorkpieceTypes: ['空车', 'other', null, 'other'],
    occupiedSkidPaintColors: ['#ffffff', '#112233', 'rgb(17, 34, 51)', 'unknown-color'],
  });
  runFrames();
  assert.equal(factoryCalls.length, 4, '仅货物颜色变化不得销毁重建小车模型实例');
  assert.equal(handlesByRoot.filter(item => item.disposed).length, 0);
  assert.equal(redBatch.isDisposed(), true, '不再使用的旧颜色批次网格应释放');
  assert.equal(greenBatch.isDisposed(), true);
  const afterColorBatches = cargoBatches();
  const blueBatch = afterColorBatches.find(mesh => mesh.material?.name === '运输 1_paint_#112233');
  assert.ok(blueBatch, '新颜色应生成 #112233 货物批次');
  assert.equal(blueBatch.thinInstanceCount, 2);
  assert.deepEqual(blueBatch.metadata.generatedUnitInstances.map(item => item.sourceAssetCode), ['S2', 'S3']);
  const originalCargoBatch = afterColorBatches.find(mesh => mesh.material?.name === '运输 1');
  assert.ok(originalCargoBatch, '颜色恢复为 null 默认时应回到原材质批次');
  assert.equal(originalCargoBatch.thinInstanceCount, 1);
  assert.equal(originalCargoBatch.metadata.generatedUnitInstances[0].sourceAssetCode, 'S4');
  assert.equal(afterColorBatches.length, 2);

  publish({
    occupiedSkidNos: ['S1', 'S2', 'S3', 'S4'],
    occupiedSkidWorkpieceTypes: ['other', 'other', null, 'other'],
    occupiedSkidPaintColors: ['#ffffff', '#112233', 'rgb(17, 34, 51)', 'unknown-color'],
  });
  runFrames(8);
  assert.equal(factoryCalls.length, 5, '仅 S1 类型变化时只重建 S1 的模型');
  const s1Calls = factoryCalls.filter(call => call.skidNo === 'S1');
  assert.equal(s1Calls.at(-1).target, materialTarget);
  const s1Records = handlesByRoot.filter(item => item.skidNo === 'S1');
  assert.equal(s1Records.length, 2);
  assert.equal(s1Records[0].disposed, true, '旧车型句柄应释放');
  assert.equal(s1Records[1].disposed, false);
  assert.equal(handlesByRoot.filter(item => item.skidNo !== 'S1' && item.disposed).length, 0, '其它车型未变的小车不重建');
  assert.equal(runtime.getVehicleCount(), 4);

  runtime.update(drive, {
    skidTypeRules: [],
    cargoPaint: { ...cargoPaint, defaultColor: '#ff8800' },
  });
  runFrames();
  const orangeBatch = scene.meshes.find(mesh => mesh.metadata?.paintingLineCarrierBatch
    && mesh.material?.name === '运输 1_paint_#ff8800');
  assert.ok(orangeBatch, '运行时 update 更新默认货物颜色应立即生效');
  assert.ok(orangeBatch.metadata.generatedUnitInstances.every(item => item.sourceAssetCode === 'S4'),
    'S2/S3 已有报文颜色不受默认颜色变化影响，S4 使用新默认色');

  const tintedMaterialsBeforeDispose = scene.materials.filter(mat => mat.name.includes('_paint_'));
  assert.ok(tintedMaterialsBeforeDispose.length > 0);
  runtime.dispose();
  assert.ok(scene.materials.every(mat => !mat.name.includes('_paint_')), '运行时释放后不得残留克隆货物材质');
  assert.equal(scene.meshes.some(mesh => mesh.metadata?.paintingLineCarrierBatch === true), false);
  assert.ok(handlesByRoot.every(item => item.root.isDisposed()));
  assert.equal(materialContainer.rootNodes[0].isDisposed(), false);
});
