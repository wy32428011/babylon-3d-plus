import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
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
const mapMetadata = JSON.parse(readFileSync(
  'SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/meta.json',
  'utf8',
));
const TEST_MEASUREMENTS = { pairLengthsMeters: [1.12, 1.12], baseLengthMeters: 2 };

const SOURCE_ROOT = new URL('../../src/', import.meta.url);
const PROJECT_ROOT = new URL('../../', import.meta.url);
const isProjectSource = url => url?.startsWith(SOURCE_ROOT.href) || url?.startsWith(new URL('electron/', PROJECT_ROOT).href);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && isProjectSource(context.parentURL)) {
      const candidate = new URL(specifier, context.parentURL);
      const typescriptCandidate = new URL(candidate.href.endsWith('.js')
        ? candidate.href.slice(0, -3) + '.ts'
        : `${candidate.href}.ts`);
      if (!existsSync(candidate) && existsSync(typescriptCandidate)) return nextResolve(typescriptCandidate.href, context);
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

let PoiEffectRuntime;
let loadPaintingLineRuntime;
let createDefaultPaintingLineGeneratorConfig;
let createPaintingLineTrack;
let createPaintingLinePolylineTrack;
let PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS;
let kinematics;
let paintingLineSimulationSession;
let resolvePaintingLineTrackPoints;
let paintingLineMapParser;
let paintingLineBusinessGeometry;
let normalizeModelMetaExtensions;
let analyzePaintingLineBusiness;
let PaintingLineDeviceMarkerRuntime;
let EditorPaintingLineDeviceRuntime;
try {
  ({ PoiEffectRuntime, loadPaintingLineRuntime } = await import(new URL('runtime/babylon/effects/PoiEffectRuntime.ts', SOURCE_ROOT).href));
  ({ paintingLineSimulationSession } = await import(new URL('runtime/paintingLineSimulationSession.ts', SOURCE_ROOT).href));
  ({ createDefaultPaintingLineGeneratorConfig } = await import(new URL('editor/model/paintingLineGenerator.ts', SOURCE_ROOT).href));
  ({ resolvePaintingLineTrackPoints } = await import(new URL('editor/model/paintingLineMap.ts', SOURCE_ROOT).href));
  paintingLineMapParser = await import(new URL('electron/shared/paintingLineMapParser.ts', PROJECT_ROOT).href);
  paintingLineBusinessGeometry = await import(new URL('electron/shared/paintingLineBusinessGeometry.ts', PROJECT_ROOT).href);
  ({ normalizeModelMetaExtensions } = await import(new URL('electron/shared/modelMetaExtensions.ts', PROJECT_ROOT).href));
  ({ analyzePaintingLineBusiness } = await import(new URL('editor/model/paintingLineBusiness.ts', SOURCE_ROOT).href));
  ({ PaintingLineDeviceMarkerRuntime } = await import(new URL('runtime/babylon/effects/painting-line/PaintingLineDeviceMarkerRuntime.ts', SOURCE_ROOT).href));
  ({ EditorPaintingLineDeviceRuntime } = await import(new URL('editor/panels/scene-view/EditorPaintingLineDeviceRuntime.ts', SOURCE_ROOT).href));
  ({
    createPaintingLineTrack,
    createPaintingLinePolylineTrack,
    PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS,
  } = await import(new URL('runtime/babylon/effects/painting-line/paintingLineTrack.ts', SOURCE_ROOT).href));
  kinematics = await import(new URL('runtime/babylon/effects/painting-line/paintingLineKinematics.ts', SOURCE_ROOT).href);
  await loadPaintingLineRuntime();
} finally {
  hooks.deregister();
}

function config(kind, patch = {}) {
  const component = createDefaultPaintingLineGeneratorConfig(kind);
  component.targetEntityId = 'car';
  component.route.heightMeters = Number(carrierRig.defaultAxleHeightMeters);
  component.defaultTarget = {
    kind: 'model',
    assetId: 'painting-carrier',
    displayName: '涂装线小车',
    modelAsset: {
      sourcePath: 'fixtures/arbitrary-model-name.glb',
      sourceUrl: 'editor-asset://local/arbitrary-model-name.glb',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: carrierRig },
    },
  };
  Object.assign(component.drive, patch);
  return component;
}

function entity(id, component, position = { x: 0, y: 0, z: 0 }) {
  return {
    id,
    components: {
      paintingLineGenerator: component,
      transform: {
        position,
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
    },
  };
}

async function createHarness(t, kind = 'straight', drivePatch = {}) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const modelRoot = new TransformNode('car_modelRoot', scene);
  const mapRoot = new TransformNode('map_modelRoot', scene);
  const contentRoot = new TransformNode('car_modelContentRoot', scene);
  contentRoot.parent = modelRoot;
  const materialDir = 'SharedResources/Assets/Models/Model-2133117905625784321-涂装物料';
  const legacyModelPath = `${materialDir}/ZYF_EQ_TZXC_Optimized_LowPoly_Draco.glb`;
  const modelFile = existsSync(legacyModelPath)
    ? legacyModelPath
    : `${materialDir}/${readdirSync(materialDir).find(name => name.endsWith('.glb'))}`;
  const modelData = readFileSync(modelFile).toString('base64');
  const imported = await SceneLoader.ImportMeshAsync(null, '', `data:model/gltf-binary;base64,${modelData}`, scene, null, '.glb');
  imported.meshes[0].parent = contentRoot;
  modelRoot.position.set(20, 2, 3);
  modelRoot.rotation.y = 0.2;
  let running = false;
  let milliseconds = 0;
  let rigDeclaration = carrierRig;
  const runtime = new PoiEffectRuntime(scene, id => id === 'car' ? modelRoot : null, () => running, false, {
    resolvePaintingLineRig: () => rigDeclaration,
    resolvePaintingLineMap: id => id === 'map' ? { root: mapRoot, declaration: mapMetadata.paintingLineMap } : null,
  });
  runtime.now = () => milliseconds;
  const generator = entity('generator', config(kind, drivePatch), { x: 1, y: 0, z: 2 });
  runtime.syncPaintingLine(generator, false, true, true);
  const tick = (elapsed = 0) => {
    milliseconds += elapsed;
    scene.onBeforeRenderObservable.notifyObservers(scene);
  };
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });
  return {
    scene, runtime, generator, modelRoot, mapRoot, tick,
    setRunning(value) { running = value; },
    setRig(value) { rigDeclaration = value; },
  };
}

function worldWheelCenters(scene) {
  return ['Rail_01_M', 'Rail_02_M', 'Rail_03_M', 'Rail_04_M'].map(name => {
    const mesh = scene.getMeshByName(`${name}_primitive1`);
    mesh.computeWorldMatrix(true);
    const boundingBox = mesh.getBoundingInfo().boundingBox;
    return Vector3.TransformCoordinates(boundingBox.center, mesh.getWorldMatrix());
  });
}

test('三种内置路线正反向均保持轮组刚性约束和切线连续性', () => {
  for (const kind of ['straight', 's-curve', 'oval']) {
    const track = createPaintingLineTrack(createDefaultPaintingLineGeneratorConfig(kind).route);
    assert.ok(track.lengthMeters > 0);
    for (let index = 0; index <= 100; index += 1) {
      const sample = track.sampleAtDistance(track.lengthMeters * index / 100);
      assert.ok(Math.abs(Math.hypot(sample.tangent.x, sample.tangent.z) - 1) < 1e-12);
    }
    const range = kinematics.getPaintingLineLeadRange(track, TEST_MEASUREMENTS);
    for (const reverse of [false, true]) {
      let previous;
      for (let index = 0; index <= 100; index += 1) {
        const step = reverse ? 100 - index : index;
        const lead = track.closed ? track.lengthMeters * step / 100 : range.max * step / 100;
        const result = kinematics.solvePaintingLineCarrier(track, lead, TEST_MEASUREMENTS, previous);
        assert.equal(result.ok, true, `${kind}: ${result.ok ? '' : result.reason}`);
        previous = result.solution.distances;
        assert.ok(result.solution.maxResidualMeters <= 0.000001);
      }
    }
  }
});

test('关联线段端点投票统一业务方向而不采用单段几何朝向', () => {
  const segment = (id, from, to, path) => ({
    id, sourceNode: id, from, to, kind: 'segment',
    geometry: { kind: 'line', path },
  });
  const result = paintingLineBusinessGeometry.resolvePaintingLineBusinessGeometry([
    segment('ST1_ST2', 'ST1', 'ST2', '1,0,0;0,0,0'),
    segment('ST2_ST3', 'ST2', 'ST3', '2,0,0;1,0,0'),
    segment('ST3_ST4', 'ST3', 'ST4', '3,0,0;2,0,0'),
  ]);
  assert.deepEqual(result.segments.map(entry => entry.geometry.path), [
    '0.000000000,0.000000000,0.000000000;1.000000000,0.000000000,0.000000000',
    '1.000000000,0.000000000,0.000000000;2.000000000,0.000000000,0.000000000',
    '2.000000000,0.000000000,0.000000000;3.000000000,0.000000000,0.000000000',
  ]);
  assert.deepEqual(result.controls.get('ST2').position, { x: 1, y: 0, z: 0 });
  assert.equal(result.controls.get('ST2').matchStatus, 'matched');
  assert.deepEqual(result.controls.get('ST3').position, { x: 2, y: 0, z: 0 });
});

test('业务路线的小几何接缝不会生成侧向微线段', () => {
  const segment = (id, from, to, path) => ({
    id, sourceNode: id, from, to, kind: 'segment', geometry: { kind: 'line', path },
  });
  const declaration = {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'fixture.glb',
    sourceGlbSha256: '0'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: [
      segment('ST1_ST2', 'ST1', 'ST2', '0.000000000,0.000000000,0.000000000;1.000000000,0.000000000,0.000000000'),
      segment('ST2_ST3', 'ST2', 'ST3', '1.020000000,0.000000000,0.005000000;2.000000000,0.000000000,0.000000000'),
    ],
    tracks: [{ id: 'main', name: 'main', closed: false, segmentIds: ['ST1_ST2', 'ST2_ST3'] }],
  };
  const resolved = resolvePaintingLineTrackPoints(declaration, 'main');
  assert.deepEqual(resolved.points, [
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 2, y: 0, z: 0 },
  ]);
  assert.deepEqual(resolved.connections, []);
});

test('Draco GLB 解析恢复连续中心线，并贯通长点和中间道岔', async () => {
  const sourceGlbFile = mapMetadata.paintingLineMap.sourceGlbFile;
  const bytes = readFileSync(`SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/${sourceGlbFile}`);
  const { declaration, warnings } = await paintingLineMapParser.parsePaintingLineMap(bytes, sourceGlbFile, {
    start: 'DC3', end: 'ST22', branches: { DC3: 'FB', DC4: 'FB', DC5: 'FS' },
  });
  assert.equal(declaration.segments.length, 257);
  assert.equal(declaration.sourceGlbSha256, createHash('sha256').update(bytes).digest('hex'));
  assert.ok(normalizeModelMetaExtensions({ paintingLineMap: declaration }));
  const businessFields = ({ id, sourceNode, from, to, kind, branch }) => ({ id, sourceNode, from, to, kind, branch });
  assert.deepEqual(declaration.segments.map(businessFields), mapMetadata.paintingLineMap.segments.map(businessFields));
  assert.deepEqual(declaration.tracks, mapMetadata.paintingLineMap.tracks);
  assert.deepEqual(declaration.segments.map(segment => segment.geometry.kind),
    mapMetadata.paintingLineMap.segments.map(segment => segment.geometry.kind));
  assert.equal(declaration.segments.filter(segment => segment.kind === 'junction').length > 0, true);
  assert.equal(declaration.segments.find(segment => segment.id === 'DC3').from, 'DC3');
  assert.equal(declaration.segments.find(segment => segment.id === 'DC3').to, 'DC3');
  assert.equal(declaration.segments.find(segment => segment.id === 'DC3FB_ST12').branch, 'FB');
  assert.ok(declaration.segments.some(segment => segment.geometry.kind === 'line'));
  const byId = new Map(declaration.segments.map(segment => [segment.id, segment]));
  const path = id => byId.get(id).geometry.path.split(';').map(record => record.split(',').map(Number));
  const allPoints = declaration.segments.flatMap(segment => path(segment.id));
  assert.ok(allPoints.every(point => Math.abs(point[1] - 4.207037687) < 0.000001
    || Math.abs(point[1] - 8.597037554) < 0.000001));
  assert.equal(byId.has('ST123_ST124'), true);
  const calibratedLine = path('ST21_ST22');
  assert.ok(Math.abs(calibratedLine[0][0] + 48.047386109) < 0.000001);
  assert.ok(Math.abs(calibratedLine[0][2] + 138.241190229) < 0.000001);
  assert.ok(Math.abs(calibratedLine[1][0] + 48.035261681) < 0.000001);
  const distance = (left, right) => Math.hypot(...left.map((value, axis) => value - right[axis]));
  const polylineLength = points => points.slice(1).reduce((sum, point, index) => sum + distance(point, points[index]), 0);
  const continuousSegments = {
    ST121_ST122: [44.5, 49.2],
    DC25_ST199: [23.2, 25.7],
    ST18_ST19: [21.3, 23.7],
    ST39_ST40: [76.6, 84.8],
    ST108: [50.9, 56.3],
    ST133_ST134: [37.5, 41.6],
    DC16FS_ST146: [20.0, 22.2],
    ST167_ST168: [20.8, 23.1],
    ST163_ST164: [22.9, 25.4],
  };
  for (const [id, [minimum, maximum]] of Object.entries(continuousSegments)) {
    const points = path(id);
    const length = polylineLength(points);
    assert.ok(length >= minimum && length <= maximum, `${id}: ${length}`);
    assert.ok(length / distance(points[0], points.at(-1)) < 1.2, `${id} 存在折返`);
  }
  const st108 = path('ST108');
  assert.ok(st108[0][0] < -51.4, 'ST108 缺少道岔前的入口段');
  assert.ok(distance(st108.at(-1), path('ST108_DC11')[0]) < 0.02);
  const st197 = path('ST197');
  const st197Length = polylineLength(st197);
  assert.ok(st197Length > 12.9 && st197Length < 14.3, `ST197: ${st197Length}`);
  assert.ok(st197[0][0] < -21.8 && st197[0][2] < 144, 'ST197 缺少第一道岔前的入口段');
  assert.ok(st197.at(-1)[0] > -14.92 && st197.at(-1)[2] > 152.6, 'ST197 缺少第二道岔后的出口段');
  assert.ok(distance(st197.at(-1), path('ST197_ST132')[0]) < 0.02);
  const st125St126 = path('ST125_ST126');
  const st126St172 = path('ST126_ST172');
  const st122St172 = path('ST122_ST172');
  const st172Dc1 = path('ST172_DC1');
  assert.ok(distance(st125St126.at(-1), st126St172[0]) < 0.04);
  const st172 = st122St172.at(-1).map((value, axis) => (value + st172Dc1[0][axis]) / 2);
  assert.ok(distance(st126St172.at(-1), st172) < 0.5);
  const st17 = path('ST17');
  assert.ok(st17[0][0] < st17.at(-1)[0]);
  for (let index = 1; index < declaration.tracks[0].segmentIds.length; index += 1) {
    assert.equal(byId.get(declaration.tracks[0].segmentIds[index - 1]).to, byId.get(declaration.tracks[0].segmentIds[index]).from);
  }
  const throughJunction = paintingLineMapParser.resolvePaintingLineSegmentRoute(declaration.segments, {
    start: 'ST97', end: 'ST109', branches: { DC11: 'FB' },
  });
  assert.deepEqual(throughJunction.map(segment => segment.id), [
    'ST97_ST108', 'ST108', 'ST108_DC11', 'DC11FB_ST109',
  ]);
  assert.equal(warnings.length, 5);
  assert.match(warnings.join('\n'), /未强行焊接/);
  const alternate = await paintingLineMapParser.parsePaintingLineMap(bytes, sourceGlbFile, {
    start: 'DC3', end: 'ST22', branches: { DC3: 'FS', DC4: 'FB', DC5: 'FS' },
  }).then(result => result.declaration);
  assert.ok(alternate.tracks[0].segmentIds.includes('DC3FS_ST9'));
  assert.ok(alternate.tracks[0].segmentIds.includes('ST11_DC4'));
  await assert.rejects(paintingLineMapParser.parsePaintingLineMap(bytes, sourceGlbFile, {
    start: 'DC3', end: 'ST22', branches: { DC3: 'FB', DC4: 'FB', DC5: 'FB' },
  }), /无法按业务端点/);
});

test('线体业务图派生停止器、道岔、长点控制位置和待改模诊断', () => {
  const analysis = analyzePaintingLineBusiness(mapMetadata.paintingLineMap);
  assert.equal(analysis.devices.length, 223);
  assert.equal(analysis.devices.filter(device => device.kind === 'stopper').length, 198);
  assert.equal(analysis.devices.filter(device => device.kind === 'switch').length, 25);
  const st17 = analysis.devices.find(device => device.id === 'ST17');
  assert.equal(st17.controlPlacement, 'junction-exit');
  assert.equal(st17.junctionSegmentId, 'ST17');
  assert.deepEqual(st17.outgoingSegmentIds, ['ST17_ST18']);
  const st108 = analysis.devices.find(device => device.id === 'ST108');
  assert.deepEqual(st108.outgoingSegmentIds, ['ST108_DC11']);
  assert.ok(Math.abs(st108.position.x + 46.419309275) < 0.000001);
  assert.ok(Math.abs(st108.position.z - 104.571060181) < 0.000001);
  const st197 = analysis.devices.find(device => device.id === 'ST197');
  assert.equal(st197.controlPlacement, 'junction-exit');
  assert.deepEqual(st197.outgoingSegmentIds, ['ST197_ST132']);
  assert.ok(Math.abs(st197.position.x + 14.907913419) < 0.000001);
  assert.ok(Math.abs(st197.position.z - 152.627237067) < 0.000001);
  const st118 = analysis.devices.find(device => device.id === 'ST118');
  assert.deepEqual(st118.outgoingSegmentIds, ['ST118_ST120']);
  assert.equal(st118.issueCodes.length, 0);
  assert.equal(analysis.issues.some(issue => issue.code === 'duplicate-segment-name'), false);
  const st94 = analysis.devices.find(device => device.id === 'ST94');
  assert.equal(st94.directionStatus, 'business-endpoint-match');
  assert.equal(st94.geometryMatchStatus, 'matched');
  assert.ok(st94.geometryGapMeters < 0.02);
  assert.equal(st94.issueCodes.length, 0);
  const dc11 = analysis.devices.find(device => device.id === 'DC11');
  assert.equal(dc11.branches.FB, 'DC11FB_ST109');
  assert.equal(dc11.branches.FS, 'DC11FS_DC18');
  assert.equal(dc11.issueCodes.includes('switch-missing-branch'), false);
});

test('线体 ST/DC 标记可拾取、选择、隐藏并完整释放', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mapRoot = new TransformNode('map_root', scene);
  const runtime = new PaintingLineDeviceMarkerRuntime(scene, false);
  runtime.setDocument({
    entityIds: ['map'],
    entities: {
      map: { id: 'map', visible: true, components: { modelAsset: { metaExtensions: { paintingLineMap: mapMetadata.paintingLineMap } } } },
    },
  });
  runtime.tick(id => id === 'map' ? { root: mapRoot, declaration: mapMetadata.paintingLineMap } : null);
  assert.equal(runtime.getDeviceCount('map'), 223);
  const pin = scene.getMeshByName('map_ST17_paintingLineDevice');
  assert.ok(pin);
  assert.deepEqual(runtime.readPick(pin), { entityId: 'map', deviceId: 'ST17' });
  assert.equal(pin.parent.parent, mapRoot);
  assert.equal(pin.renderingGroupId, 0);
  assert.equal(scene.getMeshByName('map_ST17_paintingLineDeviceStem').renderingGroupId, 0);
  runtime.setSelected({ entityId: 'map', deviceId: 'ST17' });
  assert.ok(pin.scaling.x > 1);
  runtime.setHidden(true);
  assert.equal(pin.isEnabled(), false);
  runtime.dispose();
  assert.equal(scene.meshes.length, 0);
  scene.dispose();
  engine.dispose();
});

test('线体旋转、平移和缩放时控制点 label 保持对应世界位置', () => {
  const previousOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.context = {
        clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {},
      };
    }
    getContext() { return this.context; }
  };
  let engine;
  let scene;
  try {
    engine = new NullEngine();
    scene = new Scene(engine);
    new FreeCamera('camera', new Vector3(0, 5, -30), scene);
    const mapRoot = new TransformNode('map_root', scene);
    const runtime = new PaintingLineDeviceMarkerRuntime(scene, true);
    runtime.setDocument({
      entityIds: ['map'],
      entities: {
        map: { id: 'map', visible: true, components: { modelAsset: { metaExtensions: { paintingLineMap: mapMetadata.paintingLineMap } } } },
      },
    });
    const resolveMap = id => id === 'map' ? { root: mapRoot, declaration: mapMetadata.paintingLineMap } : null;
    runtime.tick(resolveMap);
    const pin = scene.getMeshByName('map_ST17_paintingLineDevice');
    const label = scene.getMeshByName('map_ST17_paintingLineDeviceLabel');
    const dc11Label = scene.getMeshByName('map_DC11_paintingLineDeviceLabel');
    assert.ok(pin);
    assert.ok(label);
    assert.ok(dc11Label);
    assert.equal(pin.renderingGroupId, 0);
    assert.equal(label.renderingGroupId, 0);
    const devices = analyzePaintingLineBusiness(mapMetadata.paintingLineMap).devices;
    const st17 = devices.find(device => device.id === 'ST17');
    const dc11 = devices.find(device => device.id === 'DC11');
    assert.ok(st17 && dc11);
    const assertLabelPosition = () => {
      runtime.tick(resolveMap);
      scene.render();
      mapRoot.computeWorldMatrix(true);
      const worldMatrix = mapRoot.getWorldMatrix();
      const expected = Vector3.TransformCoordinates(
        new Vector3(st17.position.x, st17.position.y + 2.2, st17.position.z),
        worldMatrix,
      );
      assert.ok(Vector3.Distance(label.absolutePosition, expected) < 0.0001,
        `停止器 label=${label.absolutePosition.asArray()} expected=${expected.asArray()}`);
      assert.ok(Math.abs(pin.position.y - (st17.position.y + 0.7)) < 0.0001, '停止器圆球保持原高度');
      const expectedDc = Vector3.TransformCoordinates(
        new Vector3(dc11.position.x, dc11.position.y + 2.2, dc11.position.z),
        worldMatrix,
      );
      assert.ok(Vector3.Distance(dc11Label.absolutePosition, expectedDc) < 0.0001, '道岔 label 同步抬升至 2.2m');
      assert.ok(Vector3.Distance(label.scaling, mapRoot.absoluteScaling) < 0.0001);
    };
    assertLabelPosition();
    mapRoot.rotation.y = Math.PI / 2;
    mapRoot.position.set(3, 1, -2);
    mapRoot.scaling.set(1.5, 2, 0.75);
    assertLabelPosition();
    runtime.setHidden(true);
    assert.equal(label.isEnabled(), false);
    runtime.setHidden(false);
    assert.equal(label.isEnabled(), true);
    runtime.dispose();
    assert.equal(label.isDisposed(), true);
    assert.equal(scene.meshes.length, 0);
  } finally {
    scene?.dispose();
    engine?.dispose();
    if (previousOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = previousOffscreenCanvas;
  }
});

test('线体控制点可跨选区持久显示，全部路径可独立加粗高亮', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mapRoot = new TransformNode('map_modelRoot', scene);
  const carryTrack = new TransformNode('EQ_04_CarryTrack', scene);
  carryTrack.parent = mapRoot;
  const source = MeshBuilder.CreateBox('ST126_ST172', {}, scene);
  source.parent = carryTrack;
  const document = {
    entityIds: ['map'],
    entities: {
      map: { id: 'map', visible: true, components: { modelAsset: { metaExtensions: { paintingLineMap: mapMetadata.paintingLineMap } } } },
    },
  };
  const runtime = new EditorPaintingLineDeviceRuntime(scene, false);
  runtime.setDocument(document);
  const display = (selectedEntityId, persistentDeviceEntityIds = [], pathEntityIds = [], hiddenDeviceEntityIds = []) => {
    runtime.setDisplay({ selectedEntityId, persistentDeviceEntityIds, pathEntityIds, hiddenDeviceEntityIds });
    scene.onBeforeRenderObservable.notifyObservers(scene);
  };
  const paths = () => scene.meshes.filter(mesh => typeof mesh.metadata?.paintingLineSegmentId === 'string');
  display('map');
  assert.ok(scene.getMeshByName('map_ST17_paintingLineDevice'));
  assert.equal(paths().length, 0);
  display('map', [], [], ['map']);
  assert.equal(scene.getMeshByName('map_ST17_paintingLineDevice'), null);
  display('map');
  assert.ok(scene.getMeshByName('map_ST17_paintingLineDevice'));
  display(null, ['map'], ['map']);
  assert.ok(scene.getMeshByName('map_ST17_paintingLineDevice'));
  assert.equal(paths().length, mapMetadata.paintingLineMap.segments.length);
  const path = scene.getMeshByName('map_ST126_ST172_paintingLinePath');
  assert.ok(path);
  assert.equal(path.isPickable, false);
  assert.equal(path.metadata.editorEntityId, 'map');
  assert.equal(path.renderingGroupId, 0);
  assert.equal(scene.getMeshByName('map_ST17_paintingLineDevice').renderingGroupId, 0);
  assert.equal(path.material.emissiveColor.r, 0);
  assert.ok(path.material.emissiveColor.g > 0.89);
  assert.equal(path.material.emissiveColor.b, 1);
  runtime.setSelected({ entityId: 'map', segmentId: 'ST126_ST172' });
  assert.equal(path.material.emissiveColor.r, 1);
  assert.ok(path.material.emissiveColor.g > 0.94);
  assert.equal(path.material.emissiveColor.b, 0);
  const sourceHighlight = scene.effectLayers.find(layer => layer.name === 'map_paintingLineSourceSelection');
  assert.equal(sourceHighlight.shouldRender(), true);
  runtime.setSelected({ entityId: 'map', deviceId: 'ST17' });
  assert.equal(sourceHighlight.shouldRender(), false);
  assert.equal(path.material.emissiveColor.r, 0);
  assert.ok(scene.getMeshByName('map_ST17_paintingLineDevice').scaling.x > 1);
  display(null, [], ['map']);
  assert.equal(scene.getMeshByName('map_ST17_paintingLineDevice'), null);
  assert.equal(paths().length, mapMetadata.paintingLineMap.segments.length);
  display(null, ['map'], ['map']);
  const overlayRoot = scene.getTransformNodeByName('map_paintingLineDevices');
  runtime.setHidden(true);
  assert.equal(overlayRoot.isEnabled(), false);
  runtime.setHidden(false);
  assert.equal(overlayRoot.isEnabled(), true);
  display(null);
  assert.equal(scene.getMeshByName('map_ST17_paintingLineDevice'), null);
  assert.equal(paths().length, 0);
  runtime.dispose();
  assert.deepEqual(scene.meshes.map(mesh => mesh.name), ['ST126_ST172']);
  assert.equal(scene.effectLayers.some(layer => layer.shouldRender()), false);
  scene.dispose();
  engine.dispose();
});

test('线体包下层主路线全行程保持四轮组刚性约束', () => {
  const declaration = resolvePaintingLineTrackPoints(mapMetadata.paintingLineMap, 'main');
  assert.ok(declaration);
  assert.equal(declaration.track.id, 'main');
  assert.equal(declaration.connections.filter(connection => connection.gapMeters > 0.1).length, 5);
  const track = createPaintingLinePolylineTrack(declaration.points, declaration.track.closed);
  assert.ok(track.lengthMeters > 120);
  assert.equal(track.closed, false);
  const range = kinematics.getPaintingLineLeadRange(track, TEST_MEASUREMENTS);
  for (const reverse of [false, true]) {
    let previous;
    for (let index = 0; index <= 1000; index += 1) {
      const step = reverse ? 1000 - index : index;
      const lead = range.max * step / 1000;
      const result = kinematics.solvePaintingLineCarrier(track, lead, TEST_MEASUREMENTS, previous);
      assert.equal(result.ok, true, `主路线 ${lead}: ${result.ok ? '' : result.reason}`);
      previous = result.solution.distances;
      assert.ok(result.solution.maxResidualMeters <= 0.000001);
    }
  }
});

test('开放路线端点停止与往返不会越界', () => {
  const track = createPaintingLineTrack(createDefaultPaintingLineGeneratorConfig('straight').route);
  const range = kinematics.getPaintingLineLeadRange(track, TEST_MEASUREMENTS);
  const once = kinematics.advancePaintingLineDrive(range.max - 0.1, 1, track, 'once', TEST_MEASUREMENTS);
  assert.equal(once.distanceMeters, range.max);
  assert.equal(once.finished, true);
  const pingPong = kinematics.advancePaintingLineDrive(range.max - 0.1, 0.3, track, 'ping-pong', TEST_MEASUREMENTS);
  assert.equal(pingPong.direction, -1);
  assert.ok(Math.abs(pingPong.distanceMeters - (range.max - 0.2)) < 1e-12);
});

test('真实小车按直线装配，轮轴落在轨迹上，退出后恢复原层级和位姿', async t => {
  const harness = await createHarness(t);
  const { scene, runtime, modelRoot, tick } = harness;
  tick();
  assert.equal(modelRoot.position.x, 20, '编辑态不接管模型');
  harness.setRunning(true);
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator').state, 'ready');
  const measured = runtime.getPaintingLineMeasurements('generator');
  assert.ok(Math.abs(measured.pairLengthsMeters[0] - 1.1200103759765625) < 0.0001, JSON.stringify(measured));
  assert.ok(Math.abs(measured.pairLengthsMeters[1] - 1.12005615234375) < 0.0001, JSON.stringify(measured));
  assert.ok(Math.abs(measured.baseLengthMeters - 2) < 0.0001, JSON.stringify(measured));
  assert.equal(scene.getTransformNodeByName('Rail_01_M').parent.name, 'Rail_01_R');
  assert.equal(scene.getTransformNodeByName('Rail_04_M').parent.name, 'Rail_02_R');
  assert.equal(scene.getTransformNodeByName('Rail_01_R').parent.name, 'car_modelRoot_paintingLineBaseCenter');
  const distances = runtime.getPaintingLineDistances('generator');
  const track = createPaintingLineTrack(createDefaultPaintingLineGeneratorConfig('straight').route);
  const centers = worldWheelCenters(scene);
  for (let index = 0; index < 4; index += 1) {
    const expected = track.sampleAtDistance(distances[index]).position;
    assert.ok(Math.abs(centers[index].x - (expected.x + 1)) < 0.0001,
      JSON.stringify({ index, actual: centers[index].asArray(), expected: [expected.x + 1, 1.7141716480255127, expected.z + 2] }));
    assert.ok(Math.abs(centers[index].y - 1.7141716480255127) < 0.0001);
    assert.ok(Math.abs(centers[index].z - (expected.z + 2)) < 0.0001);
  }
  tick(1000);
  assert.ok(runtime.getPaintingLineDistances('generator')[0] > 0, '演示模式按帧推进行程');
  harness.setRunning(false);
  tick();
  assert.equal(modelRoot.position.x, 20);
  assert.equal(modelRoot.position.y, 2);
  assert.equal(modelRoot.position.z, 3);
  assert.equal(modelRoot.rotationQuaternion, null);
  assert.ok(Math.abs(modelRoot.rotation.y - 0.2) < 1e-12);
  assert.equal(scene.getTransformNodeByName('Rail_01_M').parent.name, 'ZYF_EQ_TZXC');
  assert.equal(scene.getTransformNodeByName('car_modelRoot_paintingLineBaseCenter'), null);
});

test('S 弯和闭合环线的真实节点保持轮轨位置和统一缩放', async t => {
  for (const kind of ['s-curve', 'oval']) {
    const harness = await createHarness(t, kind, { mode: 'external' });
    const { scene, runtime, tick } = harness;
    const track = createPaintingLineTrack(createDefaultPaintingLineGeneratorConfig(kind).route);
    const lead = track.closed
      ? track.lengthMeters * 0.37
      : kinematics.getPaintingLineLeadRange(track, TEST_MEASUREMENTS).max * 0.53;
    runtime.setPaintingLineTravelDistance('generator', lead);
    harness.setRunning(true);
    tick();
    assert.equal(runtime.getPaintingLineStatus('generator').state, 'external');
    const distances = runtime.getPaintingLineDistances('generator');
    const centers = worldWheelCenters(scene);
    for (let index = 0; index < 4; index += 1) {
      const expected = track.sampleAtDistance(distances[index]).position;
      assert.ok(Math.abs(centers[index].x - (expected.x + 1)) < 0.0001);
      assert.ok(Math.abs(centers[index].y - 1.7141716480255127) < 0.0001,
        JSON.stringify({ index, actual: centers[index].asArray(), measured: runtime.getPaintingLineMeasurements('generator') }));
      assert.ok(Math.abs(centers[index].z - (expected.z + 2)) < 0.0001);
    }
    for (const name of ['Rail_01_R', 'Rail_02_R', 'Rail_01_M', 'Rail_02_M', 'Rail_03_M', 'Rail_04_M']) {
      const scaling = scene.getTransformNodeByName(name).scaling;
      assert.ok(Math.abs(scaling.x - 1) < 1e-5);
      assert.ok(Math.abs(scaling.y - 1) < 1e-5);
      assert.ok(Math.abs(scaling.z - 1) < 1e-5);
    }
  }
});

test('场景线体主路线随线体统一缩放、旋转和移动驱动真实小车', async t => {
  const harness = await createHarness(t, 'straight', { mode: 'external' });
  const { scene, runtime, generator, mapRoot, tick } = harness;
  mapRoot.position.set(10, 1, -4);
  mapRoot.rotation.y = 0.3;
  mapRoot.scaling.setAll(1.2);
  generator.components.paintingLineGenerator.route = {
    ...generator.components.paintingLineGenerator.route,
    kind: 'model', mapEntityId: 'map', trackId: 'main',
  };
  runtime.syncPaintingLine(generator, false, true, true);
  runtime.setPaintingLineTravelDistance('generator', 50);
  harness.setRunning(true);
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator').state, 'external');
  const declaration = resolvePaintingLineTrackPoints(mapMetadata.paintingLineMap, 'main');
  const track = createPaintingLinePolylineTrack(declaration.points, declaration.track.closed);
  const distances = runtime.getPaintingLineDistances('generator');
  const centers = worldWheelCenters(scene);
  mapRoot.computeWorldMatrix(true);
  for (let index = 0; index < 4; index += 1) {
    const sample = track.sampleAtDistance(distances[index] / 1.2);
    const expected = Vector3.TransformCoordinates(
      new Vector3(sample.position.x, track.heightMeters + PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS, sample.position.z),
      mapRoot.getWorldMatrix(),
    );
    assert.ok(Math.abs(centers[index].x - expected.x) < 0.001, JSON.stringify({ index, actual: centers[index].asArray(), expected: expected.asArray() }));
    assert.ok(Math.abs(centers[index].y - expected.y) < 0.001);
    assert.ok(Math.abs(centers[index].z - expected.z) < 0.001);
  }
  const before = centers.map(center => center.asArray());
  mapRoot.position.x += 2;
  tick();
  const moved = worldWheelCenters(scene);
  for (let index = 0; index < 4; index += 1) {
    assert.ok(Math.abs(moved[index].x - before[index][0] - 2) < 0.001);
  }
});

test('外部行程不自动推进，重复目标由首个产生器独占并可在释放后转移', async t => {
  const harness = await createHarness(t, 's-curve', { mode: 'external' });
  const { runtime, tick } = harness;
  const second = entity('generator-2', config('s-curve', { mode: 'external' }), { x: 10, y: 0, z: 10 });
  runtime.syncPaintingLine(second, false, true, true);
  harness.setRunning(true);
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator').state, 'external');
  assert.equal(runtime.getPaintingLineStatus('generator-2').state, 'error');
  runtime.setPaintingLineTravelDistance('generator', 2.5);
  tick();
  assert.equal(runtime.getPaintingLineDistances('generator')[0], 2.5);
  runtime.appendPaintingLineTravelDistance('generator', 0.25);
  tick(1000);
  assert.equal(runtime.getPaintingLineDistances('generator')[0], 2.75);
  runtime.disposeMissing(new Set(['generator-2']));
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator-2').state, 'external');
  assert.equal(runtime.getPaintingLineStatus('generator'), null);
});

test('编辑态模拟无需运行预览或 MQTT，重跑复位且停止恢复模型', async t => {
  const harness = await createHarness(t, 'straight', { mode: 'external', initialDistanceMeters: 1 });
  const { runtime, modelRoot, tick } = harness;
  t.after(() => paintingLineSimulationSession.remove('generator'));
  tick();
  assert.equal(modelRoot.position.x, 20);

  paintingLineSimulationSession.start('scene-session', 'generator');
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator').state, 'ready');
  assert.equal(runtime.getPaintingLineDistances('generator')[0], 1);
  tick(1000);
  assert.ok(runtime.getPaintingLineDistances('generator')[0] > 1);
  assert.match(paintingLineSimulationSession.getDiagnostic('generator'), /不读取 MQTT/);
  assert.equal(harness.generator.components.paintingLineGenerator.drive.mode, 'external');

  paintingLineSimulationSession.stop('generator');
  tick();
  assert.equal(modelRoot.position.x, 20);
  assert.equal(modelRoot.position.y, 2);
  assert.equal(sceneNodeParent(harness.scene, 'Rail_01_M'), 'ZYF_EQ_TZXC');

  paintingLineSimulationSession.start('scene-session', 'generator');
  tick();
  assert.equal(runtime.getPaintingLineDistances('generator')[0], 1);
});

test('运行时缺少模型包装配声明会停止接管，声明恢复后再装配', async t => {
  const harness = await createHarness(t);
  const { runtime, modelRoot, tick } = harness;
  harness.setRig(null);
  harness.setRunning(true);
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator').state, 'error');
  assert.match(runtime.getPaintingLineStatus('generator').message, /paintingLineRig/);
  assert.equal(modelRoot.position.x, 20);

  harness.setRig(carrierRig);
  tick();
  assert.equal(runtime.getPaintingLineStatus('generator').state, 'ready');
  harness.setRunning(false);
  tick();
  assert.equal(modelRoot.position.x, 20);
});

function sceneNodeParent(scene, name) {
  return scene.getTransformNodeByName(name)?.parent?.name;
}
