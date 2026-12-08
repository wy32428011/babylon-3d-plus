import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import '@babylonjs/loaders/glTF/2.0/index.js';

const carrierRig = JSON.parse(readFileSync(
  'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/meta.json',
  'utf8',
)).paintingLineRig;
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
let createDefaultPaintingLineGeneratorConfig;
let createPaintingLineTrack;
let kinematics;
let paintingLineSimulationSession;
try {
  ({ PoiEffectRuntime } = await import(new URL('runtime/babylon/effects/PoiEffectRuntime.ts', SOURCE_ROOT).href));
  ({ paintingLineSimulationSession } = await import(new URL('runtime/paintingLineSimulationSession.ts', SOURCE_ROOT).href));
  ({ createDefaultPaintingLineGeneratorConfig } = await import(new URL('editor/model/paintingLineGenerator.ts', SOURCE_ROOT).href));
  ({ createPaintingLineTrack } = await import(new URL('runtime/babylon/effects/painting-line/paintingLineTrack.ts', SOURCE_ROOT).href));
  kinematics = await import(new URL('runtime/babylon/effects/painting-line/paintingLineKinematics.ts', SOURCE_ROOT).href);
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
  const contentRoot = new TransformNode('car_modelContentRoot', scene);
  contentRoot.parent = modelRoot;
  const modelData = readFileSync('SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb').toString('base64');
  const imported = await SceneLoader.ImportMeshAsync(null, '', `data:model/gltf-binary;base64,${modelData}`, scene, null, '.glb');
  imported.meshes[0].parent = contentRoot;
  modelRoot.position.set(20, 2, 3);
  modelRoot.rotation.y = 0.2;
  let running = false;
  let milliseconds = 0;
  let rigDeclaration = carrierRig;
  const runtime = new PoiEffectRuntime(scene, id => id === 'car' ? modelRoot : null, () => running, false, {
    resolvePaintingLineRig: () => rigDeclaration,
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
    scene, runtime, generator, modelRoot, tick,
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
  assert.ok(Math.abs(measured.baseLengthMeters - 2) < 0.000001, JSON.stringify(measured));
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
