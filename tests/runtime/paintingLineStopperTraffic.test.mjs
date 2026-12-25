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
let solvePaintingLineCarrier;
let PaintingLineStopperInteractionRuntime;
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
  ({ solvePaintingLineCarrier } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineKinematics.ts',
    SOURCE_ROOT,
  ).href));
  ({ PaintingLineStopperInteractionRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineStopperInteractionRuntime.ts',
    SOURCE_ROOT,
  ).href));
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

test('队尾新增小车不误放行队首，避免小车闪烁与空槽', () => {
  const { controller, created, disposed } = createController();
  controller.sync([state('ST1', ['A'])]);
  initialize(controller);
  const slot0Before = vehicle(controller, 'A').distanceMeters;

  controller.sync([state('ST1', ['A', 'B'])]);
  assert.equal(vehicle(controller, 'A').state, 'queued', '队尾新增 B 时队首 A 必须保持排队状态');
  assert.equal(vehicle(controller, 'A').stopperId, 'ST1');
  assert.equal(vehicle(controller, 'A').distanceMeters, slot0Before);
  assert.deepEqual(created, ['A', 'B']);
  assert.deepEqual(disposed, []);

  controller.tick(0.25);
  assert.equal(vehicle(controller, 'A').state, 'queued');
  assert.equal(vehicle(controller, 'B').state, 'queued');
  assert.ok(Math.abs(vehicle(controller, 'A').distanceMeters - vehicle(controller, 'B').distanceMeters - 3.5) < 1e-6);
});

test('滞后队首及多车同时离开时正确放行并让后续车辆补位到队首', () => {
  const { controller } = createController();
  controller.sync([state('ST1', ['X', 'A', 'B']), state('ST2', ['X'])]);
  initialize(controller);
  assert.equal(vehicle(controller, 'X').stopperId, 'ST2');
  assert.equal(vehicle(controller, 'A').stopperId, 'ST1');
  assert.equal(vehicle(controller, 'B').stopperId, 'ST1');

  const slot0 = vehicle(controller, 'A').distanceMeters;
  // ST1 队首仍是滞后的 X，但 A 已从 ST1 离开：必须释放 A 并让 B 补位到 ST1 队首。
  controller.sync([state('ST1', ['X', 'B']), state('ST2', ['X'])]);
  assert.equal(vehicle(controller, 'A').state, 'moving', '非下标 0 的离站车必须被释放');
  assert.equal(vehicle(controller, 'B').state, 'queued');
  for (let index = 0; index < 30; index += 1) controller.tick(0.25);
  assert.ok(Math.abs(vehicle(controller, 'B').distanceMeters - slot0) < 1e-5, 'B 应自动补位到 ST1 队首');

  // 多车同时离开：C、D 同时离站，E 补位到队首。
  const multi = createController();
  multi.controller.sync([state('ST1', ['C', 'D', 'E'])]);
  initialize(multi.controller);
  const targetSlot0 = vehicle(multi.controller, 'C').distanceMeters;
  multi.controller.sync([state('ST1', ['E'])]);
  assert.equal(vehicle(multi.controller, 'C').state, 'moving');
  assert.equal(vehicle(multi.controller, 'D').state, 'moving');
  assert.equal(vehicle(multi.controller, 'E').state, 'queued');
  for (let index = 0; index < 50; index += 1) multi.controller.tick(0.25);
  assert.ok(Math.abs(vehicle(multi.controller, 'E').distanceMeters - targetSlot0) < 1e-5, 'E 应自动补位到队首');
});

test('滞后上游停止器在环路上不得夺回已释放车辆或劫持去向，清空后可重新入站', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const controller = new PaintingLineStopperTrafficController(graph, {
    createVehicle: () => {}, disposeVehicle: () => {},
  }, { speedMetersPerSecond: 1.0, gapMeters: 0.5 });
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);

  controller.sync([state('ST1', ['A', 'B'])]);
  initialize(controller);
  controller.sync([state('ST1', ['A', 'B']), state('ST2', ['A'])]);
  initialize(controller);
  assert.equal(vehicle(controller, 'A').stopperId, 'ST2');
  assert.equal(vehicle(controller, 'B').stopperId, 'ST1');

  // ST2 放行 A，但 ST1 数据滞后仍上报 ['A', 'B']：A 必须向 ST2 下游行驶，不能被 ST1 夺回或绕环劫持。
  controller.sync([state('ST1', ['A', 'B']), state('ST2', [])]);
  const movingA = vehicle(controller, 'A');
  assert.equal(movingA.state, 'moving');
  assert.equal(movingA.originStopperId, 'ST2');
  assert.notEqual(movingA.route.destinationStopperId, 'ST1', '滞后 ST1 不得成为 A 的目的地');

  // 当 ST1 终于清除滞后 A 后，滞后标记释放；未来 A 再次在 ST1 上报时可正常作为 A 的目的地重新持有。
  controller.sync([state('ST1', ['B']), state('ST2', [])]);
  controller.sync([state('ST1', ['B', 'A'])]);
  assert.equal(vehicle(controller, 'A').route.destinationStopperId, 'ST1', '清除滞后后真实回环入站应允许重新成为目的地');
});

test('多路汇合同时放行保持安全中心间距不重叠，且长点中间汇合不回环', () => {
  const declaration = {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'merge.glb',
    sourceGlbSha256: 'c'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: [
      segment('ST0_ST1', 'ST0', 'ST1', [[-16, 0, 0], [-6, 0, 0]]),
      segment('ST2_ST3', 'ST2', 'ST3', [[-6, 0, 14], [-6, 0, 5]]),
      segment('ST1_ST4', 'ST1', 'ST4', [[-6, 0, 0], [4, 0, 0]]),
      segment('ST3_ST4', 'ST3', 'ST4', [[-6, 0, 5], [4, 0, 0]]),
      segment('ST4_ST5', 'ST4', 'ST5', [[4, 0, 0], [20, 0, 0]]),
    ],
    tracks: [{ id: 'main', name: '汇合测试', closed: false, segmentIds: ['ST0_ST1', 'ST1_ST4', 'ST4_ST5'] }],
  };
  const controller = new PaintingLineStopperTrafficController(
    new PaintingLineTrafficGraph(declaration),
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 2.0, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1, 1], 2);
  controller.sync([state('ST1', ['A']), state('ST3', ['B'])]);
  initialize(controller);
  controller.sync([state('ST1', []), state('ST3', []), state('ST4', ['A', 'B'])]);

  const spacing = controller.getSpacingMeters();
  for (let tick = 0; tick < 60; tick += 1) {
    controller.tick(0.1);
    const a = vehicle(controller, 'A');
    const b = vehicle(controller, 'B');
    if (a && b) {
      const ca = a.route.track.sampleAtDistance(Math.min(a.route.track.lengthMeters, a.distanceMeters + 1.5)).position;
      const cb = b.route.track.sampleAtDistance(Math.min(b.route.track.lengthMeters, b.distanceMeters + 1.5)).position;
      const dist = Math.hypot(ca.x - cb.x, ca.z - cb.z);
      assert.ok(dist >= spacing - 0.05, `汇合过程第 ${tick} 帧发生重叠：dist=${dist.toFixed(3)} < spacing=${spacing}`);
    }
  }

  // 真实线体 ST196_ST197 -> ST197（中间汇入长点）不得产生 9m 反向回环。
  const realGraph = new PaintingLineTrafficGraph(paintingLineMap);
  const st196Route = realGraph.createDepartureRoute('ST196', 'M1', new Map([['ST197', state('ST197', ['M1'])]]));
  assert.ok(st196Route);
  assert.ok(st196Route.track.lengthMeters < 10, `ST196->ST197 应切片至汇入点，实际长度 ${st196Route.track.lengthMeters.toFixed(2)}m`);
  const measurements = { pairLengthsMeters: [1.12, 1.12], baseLengthMeters: 2.0 };
  for (let d = 0.05; d <= st196Route.track.lengthMeters - 3.17; d += 0.25) {
    assert.equal(solvePaintingLineCarrier(st196Route.track, d, measurements).ok, true, `ST196->ST197 d=${d.toFixed(2)} 求解失败`);
  }

  // 真实线体 ST17、ST108、ST197 双支路同时放行不重叠。
  for (const [s1, s2, dest] of [['ST15', 'ST16', 'ST17'], ['ST97', 'ST107', 'ST108'], ['ST191', 'ST196', 'ST197']]) {
    const mergeCtrl = new PaintingLineStopperTrafficController(realGraph, {
      createVehicle: () => {}, disposeVehicle: () => {},
    }, { speedMetersPerSecond: 1.0, gapMeters: 0.5 });
    mergeCtrl.setVehicleEnvelope([1.12, 1.12], 2.0);
    mergeCtrl.sync([state(s1, ['L']), state(s2, ['R'])]);
    initialize(mergeCtrl);
    mergeCtrl.sync([state(s1, []), state(s2, []), state(dest, ['L', 'R'])]);
    const minSpacing = mergeCtrl.getSpacingMeters();
    let prevDist = null;
    let finalDist = 0;
    for (let tick = 0; tick < 80; tick += 1) {
      mergeCtrl.tick(0.15);
      const l = vehicle(mergeCtrl, 'L');
      const r = vehicle(mergeCtrl, 'R');
      if (l && r) {
        const cl = l.route.track.sampleAtDistance(Math.min(l.route.track.lengthMeters, l.distanceMeters + 1.56)).position;
        const cr = r.route.track.sampleAtDistance(Math.min(r.route.track.lengthMeters, r.distanceMeters + 1.56)).position;
        const dist = Math.hypot(cl.x - cr.x, cl.z - cr.z);
        assert.ok(dist > 3.12, `${s1}+${s2}->${dest} 第 ${tick} 帧发生车身重叠：dist=${dist.toFixed(3)}`);
        if (prevDist !== null) {
          const floor = prevDist < minSpacing ? prevDist - 1e-4 : minSpacing - 0.05;
          assert.ok(dist >= floor, `${s1}+${s2}->${dest} 第 ${tick} 帧间距违背：dist=${dist.toFixed(3)} < ${floor.toFixed(3)}`);
        }
        prevDist = dist;
        finalDist = dist;
      }
    }
    assert.ok(finalDist >= minSpacing - 0.05, `${s1}+${s2}->${dest} 最终间距未达安全值：${finalDist.toFixed(3)}`);
  }
});

test('平行独立车道不互相阻塞，上下两层轨道垂直隔离', () => {
  const declaration = {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'layers.glb',
    sourceGlbSha256: 'd'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: [
      segment('A0_A1', 'ST0', 'ST1', [[0, 4.2, 0], [20, 4.2, 0]]),
      segment('B0_B1', 'ST2', 'ST3', [[0, 4.2, 2.5], [20, 4.2, 2.5]]),
      segment('C0_C1', 'ST4', 'ST5', [[0, 8.6, 0.2], [20, 8.6, 0.2]]),
    ],
    tracks: [{ id: 'main', name: '分层平行测试', closed: false, segmentIds: ['A0_A1'] }],
  };
  const controller = new PaintingLineStopperTrafficController(
    new PaintingLineTrafficGraph(declaration),
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 2.0, gapMeters: 2.0 },
  );
  controller.setVehicleEnvelope([1, 1], 2);
  controller.sync([
    state('ST1', ['P1', 'P2']),
    state('ST3', ['Q1', 'Q2']),
    state('ST5', ['U1', 'U2']),
  ]);
  initialize(controller);
  const slot0P = vehicle(controller, 'P1').distanceMeters;
  const slot0Q = vehicle(controller, 'Q1').distanceMeters;
  const slot0U = vehicle(controller, 'U1').distanceMeters;
  controller.sync([state('ST1', ['P2']), state('ST3', ['Q2']), state('ST5', ['U2'])]);
  for (let tick = 0; tick < 30; tick += 1) controller.tick(0.25);
  assert.ok(Math.abs(vehicle(controller, 'P2').distanceMeters - slot0P) < 1e-4, 'P2 应正常补位，不被平行车道 Q2 阻塞');
  assert.ok(Math.abs(vehicle(controller, 'Q2').distanceMeters - slot0Q) < 1e-4, 'Q2 应正常补位，不被平行车道 P2 阻塞');
  assert.ok(Math.abs(vehicle(controller, 'U2').distanceMeters - slot0U) < 1e-4, '上层 U2 应正常补位，不被下层 P2 阻塞');
});

test('未初始化车辆 tick 时保留 findSpawnDistance 安全间隔，不覆盖已有车辆', () => {
  const { controller } = createController();
  controller.sync([state('ST1', ['A'])]);
  initialize(controller);
  controller.sync([state('ST1', ['A', 'B'])]);
  const a = vehicle(controller, 'A');
  const b = vehicle(controller, 'B');
  b.positionInitialized = false;
  controller.setVehicleDistance(b, a.distanceMeters);
  controller.tick(0.01);
  const ca = a.route.track.sampleAtDistance(Math.min(a.route.track.lengthMeters, a.distanceMeters + 1.5)).position;
  const cb = b.route.track.sampleAtDistance(Math.min(b.route.track.lengthMeters, b.distanceMeters + 1.5)).position;
  assert.ok(Math.hypot(ca.x - cb.x, ca.z - cb.z) >= controller.getSpacingMeters() * 0.9 - 1e-5, '未初始化车辆不得覆盖已有车辆');
});

test('真实线体 12 个弯道停止器、短出发段、短队列扩展与断口所有权均可正常求解', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const measurements = { pairLengthsMeters: [1.12, 1.12], baseLengthMeters: 2.0 };

  // 断口两侧真正互不可达时优先有出口的一侧（ST129 优先于断头 ST128，ST144 优先于断头 ST142）
  assert.equal(graph.resolveDownstreamOwner(['ST128', 'ST129']), 'ST129');
  assert.equal(graph.resolveDownstreamOwner(['ST142', 'ST144']), 'ST144');

  // 12 个弯道停止器到站求解成功
  for (const st of ['ST1', 'ST5', 'ST9', 'ST13', 'ST110', 'ST113', 'ST115', 'ST118', 'ST136', 'ST156', 'ST172', 'ST189']) {
    const ctrl = new PaintingLineStopperTrafficController(graph, {
      createVehicle: () => {}, disposeVehicle: () => {},
    }, { speedMetersPerSecond: 0.6, gapMeters: 2.0 });
    ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
    ctrl.sync([state(st, ['V1'])]);
    ctrl.tick(0.016);
    const v = vehicle(ctrl, 'V1');
    assert.ok(v, `${st} 应能生成排队车辆`);
    assert.equal(solvePaintingLineCarrier(v.route.track, v.distanceMeters, measurements).ok, true, `${st} 弯道队首求解失败`);
  }

  // 短单跳出发段（ST23->ST24、ST110->ST111、ST135->ST136、ST155->ST156）可自动前拼上游并求解
  for (const st of ['ST23', 'ST110', 'ST135', 'ST155']) {
    const ctrl = new PaintingLineStopperTrafficController(graph, {
      createVehicle: () => {}, disposeVehicle: () => {},
    }, { speedMetersPerSecond: 0.6, gapMeters: 2.0 });
    ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
    ctrl.sync([state(st, ['V1'])]);
    ctrl.tick(0.016);
    ctrl.markPositionInitialized(vehicle(ctrl, 'V1'));
    ctrl.sync([state(st, [])]);
    const v = vehicle(ctrl, 'V1');
    assert.ok(v && v.state === 'moving', `${st} 释放后应处于 moving 状态`);
    assert.equal(solvePaintingLineCarrier(v.route.track, v.distanceMeters, measurements).ok, true, `${st} 短出发段起步求解失败`);
  }

  // 短入站段 ST1->ST2 多车排队不重叠
  const st2Ctrl = new PaintingLineStopperTrafficController(graph, {
    createVehicle: () => {}, disposeVehicle: () => {},
  }, { speedMetersPerSecond: 0.6, gapMeters: 2.0 });
  st2Ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  st2Ctrl.sync([state('ST1', ['A', 'B'])]);
  initialize(st2Ctrl);
  st2Ctrl.sync([state('ST1', ['B']), state('ST2', ['A'])]);
  st2Ctrl.sync([state('ST1', []), state('ST2', ['A', 'B'])]);
  for (let tick = 0; tick < 80; tick += 1) st2Ctrl.tick(0.25);
  const vA = vehicle(st2Ctrl, 'A');
  const vB = vehicle(st2Ctrl, 'B');
  assert.ok(vA && vB);
  const cA = vA.route.track.sampleAtDistance(Math.min(vA.route.track.lengthMeters, vA.distanceMeters + 1.56)).position;
  const cB = vB.route.track.sampleAtDistance(Math.min(vB.route.track.lengthMeters, vB.distanceMeters + 1.56)).position;
  assert.ok(Math.hypot(cA.x - cB.x, cA.z - cB.z) >= 3.12 + 1.0, 'ST2 多车到达后不应重叠，保持车长加安全余量');
});

test('PaintingLineTrafficRuntime 不把未初始化或求解失败的小车提交到批次渲染（防止原点堆叠闪烁）', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const container = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${readGlbBase64(resolveGlbPath(CARRIER_MODEL_DIR, 'unused.glb'))}`,
    scene,
    null,
    '.glb',
  );
  const ownerRoot = new TransformNode('painting_line_generator_uninit', scene);
  const declaration = createDeclaration();
  declaration.segments = declaration.segments.map(seg => seg.id === 'ST0_ST1'
    ? { ...seg, geometry: { kind: 'line', path: '-1,0,0;0,0,0' } }
    : seg);
  const runtime = new PaintingLineTrafficRuntime(
    scene,
    ownerRoot,
    declaration,
    skidNo => {
      const root = new TransformNode(`${skidNo}_uninitRoot`, scene);
      const instantiated = container.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
      for (const node of instantiated.rootNodes) node.parent = root;
      for (const node of root.getDescendants(false)) node.name = node.name.split('.').at(-1) ?? node.name;
      return {
        getRoot: () => root.isDisposed() ? null : root,
        getRigDeclaration: () => carrierRig,
        getError: () => null,
        dispose: () => { instantiated.dispose(); if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 1, vehicleGapMeters: 0.5 },
    { kind: 'model' },
  );
  t.after(() => {
    runtime.dispose();
    container.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });

  ingestDeviceTelemetryMessage(
    'dt/factory/logistics/stopper_tz/ST1/twindatadriven/joint',
    JSON.stringify({ seq: 1, data: [{ p: 'occupiedSkidNos', v: ['FAIL_CAR'] }] }),
    { receivedAt: 1 },
  );
  const status = runtime.tick(0.016);
  assert.equal(status.state, 'error');
  assert.equal(runtime.getPerformanceMetrics().instanceCount, 0, '未完成位姿初始化的小车不得渲染在原点');
  assert.equal(runtime.getPerformanceMetrics().batchCount, 0);
});

test('ST29_ST39 汇合前短分支释放保留上游前缀，不瞬移重叠主路车辆（场景 A2/C/D）', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const makeCtrl = () => {
    const ctrl = new PaintingLineStopperTrafficController(
      graph,
      { createVehicle: () => {}, disposeVehicle: () => {} },
      { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
    );
    ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
    return ctrl;
  };
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;
  const minCenterDist = ctrl => {
    const list = ctrl.getVehicles();
    let best = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = centerOf(list[i]);
        const b = centerOf(list[j]);
        best = Math.min(best, Math.hypot(a.x - b.x, a.z - b.z));
      }
    }
    return best;
  };

  // A2: ST39 已有 3 辆车排队，B 从 ST29 释放（ST39 尚未上报 B）不瞬移进 ST39 撞 C2
  {
    const ctrl = makeCtrl();
    ctrl.sync([state('ST39', ['C0', 'C1', 'C2']), state('ST29', ['B'])]);
    initialize(ctrl);
    const bBefore = centerOf(vehicle(ctrl, 'B'));
    ctrl.sync([state('ST39', ['C0', 'C1', 'C2']), state('ST29', [])]);
    const bAfterRelease = vehicle(ctrl, 'B');
    assert.ok(bAfterRelease.route.prefixLengthMeters > 0, 'ST29 释放应前拼上游 ST28_ST29 前缀');
    assert.ok(bAfterRelease.route.segmentIds.includes('ST28_ST29'));
    const bPosAfter = centerOf(bAfterRelease);
    assert.ok(Math.hypot(bPosAfter.x - bBefore.x, bPosAfter.z - bBefore.z) < 0.05, '释放瞬间不得向前瞬移');
    for (let i = 0; i < 40; i += 1) {
      ctrl.tick(0.2);
      assert.ok(minCenterDist(ctrl) >= 3.5, 'B 等待汇入主路时不得与主路排队车重叠');
    }
    // ST39 队首 C0 离开后，待 C2 让出安全间距（5.12m），B 应平滑前进补位
    const bDistBeforeAdvance = bAfterRelease.distanceMeters;
    ctrl.sync([state('ST39', ['C1', 'C2']), state('ST29', [])]);
    for (let i = 0; i < 40; i += 1) ctrl.tick(0.2);
    assert.ok(bAfterRelease.distanceMeters > bDistBeforeAdvance, '主路让出空间后 B 应自动前进补位');
    assert.ok(minCenterDist(ctrl) >= 3.5);
  }

  // C: B 已停在 ST29_ST39 前端，M 从 ST38 释放（未上报 ST39）时保留 ST37_ST38 前缀并让行 B
  {
    const ctrl = makeCtrl();
    ctrl.sync([state('ST39', ['C0', 'C1']), state('ST29', ['B']), state('ST38', ['M'])]);
    initialize(ctrl);
    ctrl.sync([state('ST39', ['C0', 'C1']), state('ST29', []), state('ST38', ['M'])]);
    for (let i = 0; i < 40; i += 1) ctrl.tick(0.2);
    ctrl.sync([state('ST39', ['C0', 'C1']), state('ST29', []), state('ST38', [])]);
    assert.ok(vehicle(ctrl, 'M').route.prefixLengthMeters > 0, 'ST38 释放应前拼上游 ST37_ST38 前缀');
    for (let i = 0; i < 40; i += 1) {
      ctrl.tick(0.2);
      assert.ok(minCenterDist(ctrl) >= 4.5, 'M 释放后应等待 B 而非与汇合口车辆重叠');
    }
  }

  // D: ST29 与 ST38 同时释放向 ST39 汇合，全程保持安全间距
  {
    const ctrl = makeCtrl();
    ctrl.sync([state('ST39', ['C0']), state('ST29', ['B']), state('ST38', ['M'])]);
    initialize(ctrl);
    ctrl.sync([state('ST39', ['C0']), state('ST29', []), state('ST38', [])]);
    for (let i = 0; i < 40; i += 1) {
      ctrl.tick(0.2);
      assert.ok(minCenterDist(ctrl) >= 4.5, '双支路同时放行汇入主路不得重叠');
    }
  }
});

test('带前缀的出发路线在 replanMovingVehicles 切换目的地时保持世界坐标不跳变', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;

  ctrl.sync([state('ST39', ['C0']), state('ST29', ['B'])]);
  initialize(ctrl);
  ctrl.sync([state('ST39', ['C0']), state('ST29', [])]);
  for (let i = 0; i < 10; i += 1) ctrl.tick(0.2);
  const vB = vehicle(ctrl, 'B');
  const posBefore = centerOf(vB);
  const prefixBefore = vB.route.prefixLengthMeters;
  assert.ok(prefixBefore > 0);

  // ST39 开始上报 B，触发 replanMovingVehicles
  ctrl.sync([state('ST39', ['C0', 'B']), state('ST29', [])]);
  const posAfter = centerOf(vB);
  assert.ok(vB.route.prefixLengthMeters >= prefixBefore - 1e-6, '改路后应保留前缀长度');
  assert.ok(Math.hypot(posAfter.x - posBefore.x, posAfter.z - posBefore.z) < 0.05, '改路后世界位置不得跳变');
});

test('findSpawnDistance 在短队列占满时自动向上游扩展且未初始化车辆不互相阻塞', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;

  // 在 ST39 一次注入 5 辆未初始化车辆，首帧 tick 后应各自留足间距且不会回退叠在队首
  ctrl.sync([state('ST39', ['S0', 'S1', 'S2', 'S3', 'S4'])]);
  ctrl.tick(0.016);
  const vs = ctrl.getVehicles();
  assert.equal(vs.length, 5);
  for (let i = 0; i < vs.length; i += 1) {
    for (let j = i + 1; j < vs.length; j += 1) {
      const a = centerOf(vs[i]);
      const b = centerOf(vs[j]);
      assert.ok(
        Math.hypot(a.x - b.x, a.z - b.z) >= 4.5,
        `${vs[i].skidNo} 与 ${vs[j].skidNo} 初始生成不应重叠`,
      );
    }
  }
});

test('PaintingLineStopperInteractionRuntime 多行图集 UV 与 DynamicTexture invertY=true 行序一致', () => {
  const previous = globalThis.OffscreenCanvas;
  const draws = [];
  let activeCanvas = null;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      activeCanvas = this;
      const self = this;
      this.context = {
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText(text, x, y) { draws.push({ text, x, y, canvasHeight: self.height }); },
      };
    }
    getContext() { return this.context; }
  };
  try {
    const segments = [];
    for (let i = 1; i <= 40; i += 1) {
      segments.push({
        id: `ST${i}_ST${i + 1}`,
        sourceNode: `ST${i}_ST${i + 1}`,
        from: `ST${i}`,
        to: `ST${i + 1}`,
        kind: 'segment',
        geometry: {
          kind: 'line',
          path: `${(i - 1) * 2},0,0;${i * 2},0,0`,
        },
      });
    }
    const declaration = {
      version: 2,
      kind: 'carry-track-business-graph',
      parserVersion: 1,
      sourceNode: 'EQ_04_CarryTrack',
      sourceGlbFile: 'synthetic-atlas.glb',
      sourceGlbSha256: 'c'.repeat(64),
      referenceLayer: 'lower',
      coordinateSpace: 'normalized-model-meters',
      segments,
      tracks: [{
        id: 'main',
        name: '多行图集测试',
        closed: false,
        segmentIds: segments.map(s => s.id),
      }],
    };
    const checkMode = needPOTTextures => {
      draws.length = 0;
      activeCanvas = null;
      const engine = new NullEngine();
      Object.defineProperty(engine, 'needPOTTextures', { get: () => needPOTTextures, configurable: true });
      const scene = new Scene(engine);
      const mapRoot = new TransformNode('stopper_atlas_map', scene);
      const runtime = new PaintingLineStopperInteractionRuntime(scene, 'gen-atlas');
      try {
        runtime.sync({ mapEntityId: 'map-atlas', mapRoot, declaration, enabled: true });
        const labelMesh = scene.getMeshByName('gen-atlas_paintingLineStopperLabels_0');
        assert.ok(labelMesh);
        const uv = labelMesh.getVerticesData('uv');
        assert.ok(uv);
        const entries = labelMesh.metadata.generatedUnitInstances;
        const columns = Math.min(16, entries.length);
        const rows = Math.ceil(entries.length / columns);
        assert.equal(columns, 16);
        assert.equal(rows, 3);
        assert.equal(draws.length, entries.length);
        const texH = activeCanvas.height;
        if (!needPOTTextures) {
          assert.equal(texH, rows * 80);
        }

        const vRangeFor = index => {
          const base = index * 8;
          const v0 = uv[base + 1];
          const v2 = uv[base + 5];
          return [Math.min(v0, v2), Math.max(v0, v2)];
        };
        const [r0Min, r0Max] = vRangeFor(0);
        assert.ok(Math.abs(r0Max - 1) < 1e-6 && Math.abs(r0Min - (1 - 80 / texH)) < 1e-6);
        const [r1Min, r1Max] = vRangeFor(16);
        assert.ok(Math.abs(r1Max - (1 - 80 / texH)) < 1e-6 && Math.abs(r1Min - (1 - 160 / texH)) < 1e-6);
        const idx39 = entries.findIndex(e => e.paintingLineStopperId === 'ST39');
        assert.ok(idx39 >= 32, 'ST39 应位于最后一行');
        const [lastMin, lastMax] = vRangeFor(idx39);
        assert.ok(Math.abs(lastMax - (1 - 160 / texH)) < 1e-6 && Math.abs(lastMin - (1 - 240 / texH)) < 1e-6);
        assert.ok(r0Min > r1Min && r1Min > lastMin, '第 0 行必须在第 1 行之上，第 1 行必须在最后一行之上');

        if (!needPOTTextures) {
          assert.ok(Math.abs(r0Min - 2 / 3) < 1e-6 && Math.abs(r0Max - 1) < 1e-6);
          assert.ok(Math.abs(lastMin - 0) < 1e-6 && Math.abs(lastMax - 1 / 3) < 1e-6);
        }

        // 每个标签的 fillText 绘制位置经 invertY=true 翻转后必须与其 UV 区间中点一致
        for (let i = 0; i < entries.length; i += 1) {
          const draw = draws[i];
          assert.equal(draw.text, `停止器 ${entries[i].paintingLineStopperId}`);
          const expectedVCenter = 1 - draw.y / draw.canvasHeight;
          const [vMin, vMax] = vRangeFor(i);
          assert.ok(
            Math.abs((vMin + vMax) * 0.5 - expectedVCenter) < 1e-6,
            `${draw.text} UV V 中心与 Canvas 行不匹配`,
          );
        }
      } finally {
        runtime.dispose();
        scene.dispose();
        engine.dispose();
      }
    };
    checkMode(true);
    checkMode(false);
  } finally {
    globalThis.OffscreenCanvas = previous;
  }
});

test('平行分岔支路（DC24FS_ST133 与 DC14FS_ST145）不因已驶过上游节点 DC14 误判阻塞', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;

  ctrl.sync([
    state('ST145', ['F1', 'F2', 'F3', 'F4']),
    state('ST133', ['S1', 'S2', 'S3', 'S4']),
  ]);
  ctrl.tick(0.016);
  for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);

  // ST133 上的车辆路线仅在前置扩展时经过 DC14，与 ST145 平行（间距约 2.65m）不得相互阻塞。
  ctrl.sync([
    state('ST145', ['F1', 'F2', 'F3', 'F4']),
    state('ST133', ['S2', 'S3', 'S4', 'S5']),
  ]);
  for (let i = 0; i < 60; i += 1) {
    ctrl.tick(0.2);
    for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
  }

  const sList = ['S2', 'S3', 'S4', 'S5'].map(id => vehicle(ctrl, id));
  assert.ok(sList.every(Boolean));
  const pS2 = centerOf(sList[0]);
  assert.ok(pS2.x > 4.5, `ST133 队首 S2 应顺利补位到站，不被 ST145 平行车道阻塞，实际 x=${pS2.x.toFixed(2)}`);
  for (let i = 0; i < sList.length; i += 1) {
    for (let j = i + 1; j < sList.length; j += 1) {
      const a = centerOf(sList[i]);
      const b = centerOf(sList[j]);
      assert.ok(
        Math.hypot(a.x - b.x, a.z - b.z) >= 4.5,
        `ST133 同线车辆 ${sList[i].skidNo}/${sList[j].skidNo} 应保持安全间距`,
      );
    }
  }
});

test('DC24FS_ST133 延迟到达与启动延迟加载 envelope 时均不发生重叠', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;
  const states = [
    state('ST130', ['138', '163', '19', '76']),
    state('ST131', ['132', '119', '278', '197', '261']),
    state('ST132', ['208', '24', '190', '172']),
    state('ST133', ['122', '278', '224', '243', '238']),
    state('ST134', ['122', '17', '300', '244', '165', '206', '173', '262', '261', '238']),
    state('ST135', ['300']),
    state('ST145', ['172', '208', '24', '190']),
    state('ST196', ['243', '224']),
    state('ST197', ['190']),
    state('ST198', [
      '104', '247', '241', '198', '352', '153', '168', '105',
      '63', '39', '50', '298', '31', '152', '140', '185',
      '132', '205', '113', '154', '245', '60', '319', '156',
    ]),
  ];

  // Case C: ST134 与周边先到并完成初始化，ST133 随后到达
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  ctrl.sync(states.filter(item => item.assetCode !== 'ST133'));
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  ctrl.tick(0.016);
  for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);

  ctrl.sync(states);
  ctrl.tick(0.016);
  for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
  for (let i = 0; i < 40; i += 1) ctrl.tick(0.1);

  const on133OrUpstream = ctrl.getVehicles().filter(v => {
    const p = centerOf(v);
    return (v.stopperId === 'ST133' || v.stopperId === 'ST134')
      && p.x >= -14 && p.x <= 10 && p.z >= 127 && p.z <= 130;
  });
  assert.ok(on133OrUpstream.length >= 2);
  for (let i = 0; i < on133OrUpstream.length; i += 1) {
    for (let j = i + 1; j < on133OrUpstream.length; j += 1) {
      const a = centerOf(on133OrUpstream[i]);
      const b = centerOf(on133OrUpstream[j]);
      const dist = Math.hypot(a.x - b.x, a.z - b.z);
      assert.ok(
        dist >= 3.4,
        `DC24FS_ST133 车辆 ${on133OrUpstream[i].skidNo}/${on133OrUpstream[j].skidNo} 重叠：dist=${dist.toFixed(3)}`,
      );
    }
  }
});

test('短间距相邻停止器（ST138 -> ST139 -> ST140）各自停靠不回跳重叠', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;

  ctrl.sync([
    state('ST138', ['A']),
    state('ST139', ['B']),
    state('ST140', ['C']),
  ]);
  ctrl.tick(0.016);
  for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
  for (let i = 0; i < 20; i += 1) ctrl.tick(0.1);

  const a = centerOf(vehicle(ctrl, 'A'));
  const b = centerOf(vehicle(ctrl, 'B'));
  const c = centerOf(vehicle(ctrl, 'C'));
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 3.4, 'ST138 与 ST139 间距应 >= 3.4m');
  assert.ok(Math.hypot(b.x - c.x, b.z - c.z) >= 3.4, 'ST139 与 ST140 间距应 >= 3.4m');
  assert.ok(Math.hypot(a.x - c.x, a.z - c.z) >= 3.4, 'ST138 与 ST140 间距应 >= 3.4m');
});

test('长溢出队列在 setVehicleEnvelope 前 sync 时自动扩展上游路线且无重叠', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;

  const st174Cars = Array.from({ length: 14 }, (_, i) => `Q${i + 1}`);
  const st198Cars = Array.from({ length: 24 }, (_, i) => `W${i + 1}`);
  ctrl.sync([
    state('ST174', st174Cars),
    state('ST198', st198Cars),
  ]);
  // 模拟模型加载完成后才设置真实小车外廓尺寸
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0);
  ctrl.tick(0.016);
  for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
  for (let i = 0; i < 20; i += 1) ctrl.tick(0.1);

  for (const stopperId of ['ST174', 'ST198']) {
    const list = ctrl.getVehicles().filter(v => v.stopperId === stopperId);
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = centerOf(list[i]);
        const b = centerOf(list[j]);
        const dist = Math.hypot(a.x - b.x, a.z - b.z);
        assert.ok(
          dist >= 3.4,
          `${stopperId} 溢出队列 ${list[i].skidNo}/${list[j].skidNo} 发生重叠：dist=${dist.toFixed(3)}`,
        );
      }
    }
  }
});

test('真实小车实测 outerLengthMeters 大于轮轴距，空间充裕时中心距等于外廓总长加额外间距', async t => {
  const { PaintingLineRig } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineRig.ts',
    SOURCE_ROOT,
  ).href);
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const modelPath = resolveGlbPath(MATERIAL_MODEL_DIR, 'ZYF_EQ_TZXC_V2_优化.glb');
  const root = new TransformNode('outer_measure_root', scene);
  const imported = await SceneLoader.ImportMeshAsync(null, '', `data:model/gltf-binary;base64,${readGlbBase64(modelPath)}`, scene, null, '.glb');
  imported.meshes[0].parent = root;
  const rig = new PaintingLineRig(scene);
  t.after(() => { rig.dispose(); scene.dispose(); engine.dispose(); });

  const attached = rig.attach(root, carrierRig);
  assert.equal(attached.state, 'ready', attached.message);
  const m = rig.getMeasurements();
  const wheelSpan = m.baseLengthMeters + Math.max(...m.pairLengthsMeters);
  assert.ok(m.outerLengthMeters > wheelSpan + 0.4, `实测外廓(${m.outerLengthMeters})应大于轮轴距(${wheelSpan})`);
  assert.ok(Math.abs(m.outerLengthMeters - 3.616) < 0.02, `实测外廓应约 3.616m，实际 ${m.outerLengthMeters}`);

  const graph = new PaintingLineTrafficGraph(createDeclaration());
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1, gapMeters: 0.5 },
  );
  ctrl.setVehicleEnvelope(m.pairLengthsMeters, m.baseLengthMeters, m.outerLengthMeters);
  assert.ok(Math.abs(ctrl.getVehicleEnvelopeMeters() - m.outerLengthMeters) < 1e-6);
  assert.ok(Math.abs(ctrl.getMinSpacingMeters() - m.outerLengthMeters) < 1e-6);
  assert.ok(Math.abs(ctrl.getSpacingMeters() - (m.outerLengthMeters + 0.5)) < 1e-6);
  assert.ok(Math.abs(ctrl.getQueueSpacingMeters('ST1') - (m.outerLengthMeters + 0.5)) < 1e-6);
});

test('小车额外间距作为最大上限：队列变密时自动缩小至最小贴合外廓', () => {
  const seg = (id, from, to, pts) => ({
    id, sourceNode: id, from, to, kind: 'segment',
    geometry: { kind: 'line', path: pts.map(p => p.map(v => v.toFixed(9)).join(',')).join(';') },
  });
  const decl = {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'fixture.glb',
    sourceGlbSha256: 'b'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: [
      seg('ST0_ST1', 'ST0', 'ST1', [[0, 0, 0], [16, 0, 0]]),
      seg('ST1_ST2', 'ST1', 'ST2', [[16, 0, 0], [32, 0, 0]]),
    ],
    tracks: [{ id: 'main', name: 'main', closed: false, segmentIds: ['ST0_ST1', 'ST1_ST2'] }],
  };
  const graph = new PaintingLineTrafficGraph(decl);
  assert.ok(Math.abs(graph.getStopperBufferLengthMeters('ST1') - 16) < 1e-6);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1, gapMeters: 3.0 },
  );
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0, 3.616);

  ctrl.sync([state('ST1', ['1', '2'])]);
  assert.ok(Math.abs(ctrl.getQueueSpacingMeters('ST1') - 6.616) < 1e-3, '2 车时应保持完整上限 3.616+3.0=6.616m');

  ctrl.sync([state('ST1', ['1', '2', '3'])]);
  const s3 = ctrl.getQueueSpacingMeters('ST1');
  const expected3 = (16 - 3.616 - 0.05) / 2;
  assert.ok(Math.abs(s3 - expected3) < 1e-3, `3 车应自动缩至 ${expected3.toFixed(3)}m，实际 ${s3.toFixed(3)}m`);

  ctrl.sync([state('ST1', ['1', '2', '3', '4'])]);
  const s4 = ctrl.getQueueSpacingMeters('ST1');
  const expected4 = (16 - 3.616 - 0.05) / 3;
  assert.ok(Math.abs(s4 - expected4) < 1e-3, `4 车应自动缩至 ${expected4.toFixed(3)}m，实际 ${s4.toFixed(3)}m`);

  ctrl.sync([state('ST1', ['1', '2', '3', '4', '5'])]);
  assert.ok(Math.abs(ctrl.getQueueSpacingMeters('ST1') - 3.616) < 1e-3, '5 车触底钳制在实测外廓 3.616m 不穿模');
});

test('跨相邻短区间停止器（ST138 -> ST139 -> ST140）使用实测外廓与大上限时自动压缩不重叠', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 0.6, gapMeters: 2.0 },
  );
  ctrl.setVehicleEnvelope([1.12, 1.12], 2.0, 3.616);
  const centerOf = v => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + 1.56),
  ).position;

  ctrl.sync([
    state('ST138', ['A']),
    state('ST139', ['B']),
    state('ST140', ['C']),
  ]);
  ctrl.tick(0.016);
  for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
  for (let i = 0; i < 20; i += 1) ctrl.tick(0.1);

  const a = centerOf(vehicle(ctrl, 'A'));
  const b = centerOf(vehicle(ctrl, 'B'));
  const c = centerOf(vehicle(ctrl, 'C'));
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 3.616 - 0.05, 'ST138 与 ST139 间距应不小于实测外廓');
  assert.ok(Math.hypot(b.x - c.x, b.z - c.z) >= 3.616 - 0.05, 'ST139 与 ST140 间距应不小于实测外廓');
});

test('真实线体短区间与弯道汇合到站切回 queued 且后车跨停止器顺利补位', () => {
  const graph = new PaintingLineTrafficGraph(paintingLineMap);
  const centerOf = (ctrl, v) => v.route.track.sampleAtDistance(
    Math.min(v.route.track.lengthMeters, v.distanceMeters + ctrl.getVehicleRestSpanMeters() * 0.5),
  ).position;

  // 下游已有前车排队且使用较大额外间距时，放行车辆到站必须切回 queued，且后车按最小外廓间距跟进补位
  for (const [stA, stB] of [['ST1', 'ST2'], ['ST3', 'ST5'], ['ST6', 'ST7']]) {
    const ctrl = new PaintingLineStopperTrafficController(
      graph,
      { createVehicle: () => {}, disposeVehicle: () => {} },
      { speedMetersPerSecond: 1.5, gapMeters: 1.5 },
    );
    ctrl.setVehicleEnvelope([0.36, 0.36], 2.76, 3.616);
    ctrl.sync([state(stA, ['C1', 'C2']), state(stB, ['C0'])]);
    for (let i = 0; i < 3; i += 1) {
      for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
      ctrl.tick(0.1);
    }
    const c1Init = centerOf(ctrl, vehicle(ctrl, 'C1'));
    const c2Init = centerOf(ctrl, vehicle(ctrl, 'C2'));

    ctrl.sync([state(stA, ['C2']), state(stB, ['C0', 'C1'])]);
    for (let i = 0; i < 400; i += 1) ctrl.tick(0.1);

    const c1 = vehicle(ctrl, 'C1');
    const c2 = vehicle(ctrl, 'C2');
    assert.equal(c1.state, 'queued', `${stA}->${stB} 有前车时 C1 到站后应切回 queued`);
    assert.equal(c1.stopperId, stB, `${stA}->${stB} C1 所属停止器应更新为 ${stB}`);
    assert.equal(ctrl.isVehicleAdvancing('C1'), false, `${stA}->${stB} C1 到站后不应继续判定为前进中`);

    const c1Final = centerOf(ctrl, c1);
    const c2Final = centerOf(ctrl, c2);
    const c2Advance = Math.hypot(c2Final.x - c2Init.x, c2Final.z - c2Init.z);
    const distC1C2 = Math.hypot(c1Final.x - c2Final.x, c1Final.z - c2Final.z);
    const distC2ToSlot = Math.hypot(c1Init.x - c2Final.x, c1Init.z - c2Final.z);
    assert.ok(
      c2Advance > 0.2 && (distC2ToSlot < 0.08 || Math.abs(distC1C2 - 3.616) < 0.08),
      `${stA}->${stB} C2 应补位至队首或紧贴前车外廓：advance=${c2Advance.toFixed(3)}, toSlot=${distC2ToSlot.toFixed(3)}, c1c2=${distC1C2.toFixed(3)}`,
    );
  }

  // 下游为空时（ST6 -> ST7，gapMeters = 1.5），C1 驶出后 C2 应顺利补位到原队首位置
  const ctrl = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1.5, gapMeters: 1.5 },
  );
  ctrl.setVehicleEnvelope([0.36, 0.36], 2.76, 3.616);
  ctrl.sync([state('ST6', ['C1', 'C2']), state('ST7', [])]);
  for (let i = 0; i < 3; i += 1) {
    for (const v of ctrl.getVehicles()) ctrl.markPositionInitialized(v);
    ctrl.tick(0.1);
  }
  const c1Init = centerOf(ctrl, vehicle(ctrl, 'C1'));
  ctrl.sync([state('ST6', ['C2']), state('ST7', ['C1'])]);
  for (let i = 0; i < 400; i += 1) ctrl.tick(0.1);
  const c1 = vehicle(ctrl, 'C1');
  const c2 = vehicle(ctrl, 'C2');
  const c2Final = centerOf(ctrl, c2);
  assert.equal(c1.state, 'queued');
  assert.equal(c1.stopperId, 'ST7');
  assert.ok(
    Math.hypot(c1Init.x - c2Final.x, c1Init.z - c2Final.z) < 0.05,
    `ST6 下游为空时 C2 应补位到原队首位置，偏差=${Math.hypot(c1Init.x - c2Final.x, c1Init.z - c2Final.z).toFixed(4)}`,
  );
});
