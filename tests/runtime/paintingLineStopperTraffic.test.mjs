import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import '@babylonjs/loaders/glTF/2.0/index.js';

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
  ({ deviceTelemetryStore, ingestDeviceTelemetryMessage, createDeviceTelemetrySnapshot, DeviceTelemetryStore } = await import(new URL(
    'runtime/mqtt/deviceTelemetry.ts',
    SOURCE_ROOT,
  ).href));
  ({ getLatestPaintingLineStopperSnapshot, findPaintingLineMapGenerators } = await import(new URL(
    'editor/model/paintingLineStopperTelemetry.ts',
    SOURCE_ROOT,
  ).href));
  ({ PoiEffectRuntime, loadPaintingLineRuntime } = await import(new URL(
    'runtime/babylon/effects/PoiEffectRuntime.ts',
    SOURCE_ROOT,
  ).href));
  ({ createDefaultPaintingLineGeneratorConfig } = await import(new URL(
    'editor/model/paintingLineGenerator.ts',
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
  controller.sync([state('ST1', ['A']), state('ST3', ['A'])]);
  initialize(controller);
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
  controller.sync([state('ST1', ['A']), state('ST2', ['A'])]);
  initialize(controller);
  controller.sync([state('ST1', []), state('ST2', ['A'])]);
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
  controller.sync([state('ST1', ['A', 'B']), state('ST2', ['A', 'B'])]);
  initialize(controller);
  controller.sync([state('ST1', ['B']), state('ST2', ['A', 'B'])]);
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

test('真实 GLB 多车接收 MQTT 后独立装配、释放并清理', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const sourceRoot = new TransformNode('source_carrier', scene);
  const contentRoot = new TransformNode('source_content', scene);
  contentRoot.parent = sourceRoot;
  const modelData = readFileSync(
    'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb',
  ).toString('base64');
  const imported = await SceneLoader.ImportMeshAsync(
    null,
    '',
    `data:model/gltf-binary;base64,${modelData}`,
    scene,
    null,
    '.glb',
  );
  imported.meshes[0].parent = contentRoot;
  const ownerRoot = new TransformNode('painting_line_generator', scene);
  const roots = new Map();
  const runtime = new PaintingLineTrafficRuntime(
    scene,
    ownerRoot,
    createDeclaration(),
    skidNo => {
      const root = sourceRoot.clone(`${skidNo}_carrierRoot`, null, false);
      assert.ok(root);
      for (const node of root.getDescendants(false)) {
        node.name = node.name.split('.').at(-1) ?? node.name;
      }
      roots.set(skidNo, root);
      return {
        getRoot: () => root.isDisposed() ? null : root,
        getRigDeclaration: () => carrierRig,
        getError: () => null,
        dispose: () => { if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 2, vehicleGapMeters: 0.5 },
    { kind: 'model' },
  );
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
  let status = runtime.tick(0.01);
  assert.equal(status.state, 'ready', JSON.stringify({ status, nodes: roots.get('A')?.getDescendants(false).map(node => `${node.name}:${node.getClassName()}`) }));
  assert.equal(runtime.getVehicleCount(), 2);
  for (const skidNo of ['A', 'B']) {
    const root = roots.get(skidNo);
    const baseCenter = root.getDescendants(false).find(node => node.name.endsWith('_paintingLineBaseCenter'));
    assert.ok(baseCenter, `${skidNo} 未建立独立装配枢轴`);
    const rail = root.getDescendants(false).find(node => node.name === 'Rail_01_M');
    assert.equal(rail.parent.name, 'Rail_01_R');
  }

  publish(['B'], 2);
  status = runtime.tick(0.1);
  assert.equal(status.state, 'ready', status.message);
  assert.equal(runtime.getVehicleCount(), 2);
  assert.ok(runtime.getVehicleDistance('A') < 1, '释放车辆从当前停止器出口起步');
  const followerDistance = runtime.getVehicleDistance('B');
  runtime.tick(0.1);
  assert.ok(runtime.getVehicleDistance('B') >= followerDistance);

  runtime.dispose();
  for (const root of roots.values()) assert.equal(root.isDisposed(), true);
  assert.equal(sourceRoot.isDisposed(), false);
  assert.equal(sourceRoot.getDescendants(false).some(node => node.name.endsWith('_paintingLineBaseCenter')), false);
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
  const modelData = readFileSync(
    'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb',
  ).toString('base64');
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
  const roots = new Map();
  const runtime = new PoiEffectRuntime(scene, () => null, () => true, false, {
    resolvePaintingLineMap: id => id === 'map' ? { root: mapRoot, declaration: createDeclaration() } : null,
    createCarrier: (generatorId, skidNo) => {
      assert.equal(generatorId, 'generator');
      const root = sourceRoot.clone(`${skidNo}_poiCarrier`, null, false);
      assert.ok(root);
      for (const node of root.getDescendants(false)) node.name = node.name.split('.').at(-1) ?? node.name;
      roots.set(skidNo, root);
      return {
        getRoot: () => root.isDisposed() ? null : root,
        getRigDeclaration: () => carrierRig,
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
