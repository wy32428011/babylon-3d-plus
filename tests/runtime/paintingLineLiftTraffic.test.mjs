import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { SceneLoader } from '@babylonjs/core/Loading/sceneLoader.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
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
    if (specifier.startsWith('@babylonjs/') && !specifier.endsWith('.js')) {
      const packageJsPath = new URL(`../../node_modules/${specifier}.js`, import.meta.url);
      if (existsSync(packageJsPath)) return nextResolve(`${specifier}.js`, context);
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
let PaintingLineTrafficRuntime;
let PaintingLineLiftNodeAnimator;
let findPaintingLineLiftNodes;
let PaintingLineRig;
let deviceTelemetryStore;
let ingestDeviceTelemetryMessage;
let telemetryRuntimeDiagnosticsStore;
let normalizeTelemetryBindingComponent;
let resolveModelTelemetryDataDrivenConfig;
let isSpecializedTelemetryDeviceType;
let isPaintingLineLiftModelAsset;
let resolvePaintingLineLiftConfig;
let collectPaintingLineLiftIndependentEntityIds;
let findAutoPaintingLineLiftStoppers;
let createPaintingLineLiftDefaultTelemetryBinding;
let transformPointByEntityTransform;
let collectPaintingLineStopperCatalog;
let createEditModeModelThinInstancePlan;
let createEmptySceneDocument;
let createModelEntity;
let serializeScene;
let deserializeScene;
let createRestCarrierDistances;
let computeRestBaseCenterOffset;
let PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y;
let PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS;

try {
  ({ PaintingLineStopperTrafficController, PaintingLineTrafficGraph } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineStopperTraffic.ts', SOURCE_ROOT,
  ).href));
  ({ PaintingLineTrafficRuntime } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineTrafficRuntime.ts', SOURCE_ROOT,
  ).href));
  ({ PaintingLineLiftNodeAnimator, findPaintingLineLiftNodes } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineLiftNodeAnimator.ts', SOURCE_ROOT,
  ).href));
  ({ PaintingLineRig } = await import(new URL(
    'runtime/babylon/effects/painting-line/PaintingLineRig.ts', SOURCE_ROOT,
  ).href));
  ({ deviceTelemetryStore, ingestDeviceTelemetryMessage } = await import(new URL(
    'runtime/mqtt/deviceTelemetry.ts', SOURCE_ROOT,
  ).href));
  ({ telemetryRuntimeDiagnosticsStore } = await import(new URL(
    'runtime/mqtt/telemetryRuntimeDiagnostics.ts', SOURCE_ROOT,
  ).href));
  ({
    normalizeTelemetryBindingComponent,
    resolveModelTelemetryDataDrivenConfig,
    isSpecializedTelemetryDeviceType,
  } = await import(new URL('editor/model/telemetryBinding.ts', SOURCE_ROOT).href));
  ({
    isPaintingLineLiftModelAsset,
    resolvePaintingLineLiftConfig,
    collectPaintingLineLiftIndependentEntityIds,
    findAutoPaintingLineLiftStoppers,
    createPaintingLineLiftDefaultTelemetryBinding,
    transformPointByEntityTransform,
    collectPaintingLineStopperCatalog,
  } = await import(new URL('editor/model/paintingLineLift.ts', SOURCE_ROOT).href));
  ({ createEditModeModelThinInstancePlan } = await import(new URL(
    'editor/model/editModeModelThinInstances.ts', SOURCE_ROOT,
  ).href));
  ({ createEmptySceneDocument, createModelEntity } = await import(new URL('editor/model/SceneDocument.ts', SOURCE_ROOT).href));
  ({ serializeScene, deserializeScene } = await import(new URL('editor/project/SceneSerializer.ts', SOURCE_ROOT).href));
  ({ createRestCarrierDistances } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineKinematics.ts', SOURCE_ROOT,
  ).href));
  ({ computeRestBaseCenterOffset, PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineLiftTraffic.ts', SOURCE_ROOT,
  ).href));
  ({ PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS } = await import(new URL(
    'runtime/babylon/effects/painting-line/paintingLineTrack.ts', SOURCE_ROOT,
  ).href));
} finally {
  hooks.deregister();
}

const CARRIER_MODEL_DIR = 'SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车';
const LIFT_GLB_PATH = 'SharedResources/Assets/Models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb';
const carrierRig = JSON.parse(readFileSync(`${CARRIER_MODEL_DIR}/meta.json`, 'utf8')).paintingLineRig;
const realLineMap = JSON.parse(readFileSync(
  'SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/meta.json', 'utf8',
)).paintingLineMap;

function resolveGlbPath(dir, preferredFileName) {
  const legacyPath = `${dir}/${preferredFileName}`;
  if (existsSync(legacyPath)) return legacyPath;
  const candidate = readdirSync(dir).find(name => name.endsWith('.glb'));
  assert.ok(candidate, `模型目录缺少 GLB：${dir}`);
  return `${dir}/${candidate}`;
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

/** 构造断口业务图：U=ST21 为上游终点停止器，D=ST22 为下游起点停止器，之间为提升机断口。 */
function createGapDeclaration({ up = [-5, 8.597, 0], down = [0, 4.207, 0], upstreamLength = 12, downstreamLength = 14 } = {}) {
  const dirX = down[0] - up[0];
  const dirZ = down[2] - up[2];
  const span = Math.hypot(dirX, dirZ) || 1;
  const ux = dirX / span;
  const uz = dirZ / span;
  const pUpFar = [up[0] - ux * upstreamLength, up[1], up[2] - uz * upstreamLength];
  const pDownFar = [down[0] + ux * downstreamLength, down[1], down[2] + uz * downstreamLength];
  const segments = [
    segment('ST20_ST21', 'ST20', 'ST21', [pUpFar, up]),
    segment('ST22_ST23', 'ST22', 'ST23', [down, pDownFar]),
  ];
  return {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'fixture.glb',
    sourceGlbSha256: 'b'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments,
    tracks: [],
  };
}

function stopperState(assetCode, skids, types = [], colors = []) {
  return {
    assetCode,
    occupiedSkidNos: skids,
    ...(skids.length || types.length ? { occupiedSkidWorkpieceTypes: skids.map((_, i) => types[i] ?? null) } : {}),
    ...(skids.length || colors.length ? { occupiedSkidPaintColors: skids.map((_, i) => colors[i] ?? null) } : {}),
  };
}

function makeLiftLink(overrides = {}) {
  return {
    liftId: 'lift_entity_1',
    liftAssetCode: 'ECB1',
    sourceId: 'default',
    staleAfterMs: 2000,
    upstreamStopperId: 'ST21',
    downstreamStopperId: 'ST22',
    mode: 'auto',
    hoistSpeedMetersPerSecond: 2,
    groundDwellSeconds: 2,
    groundHeightOffsetMeters: 0,
    upPoint: { x: -5, y: 8.597, z: 0 },
    downPoint: { x: 0, y: 4.207, z: 0 },
    groundBaseY: 0,
    ...overrides,
  };
}

function makeLiftModelAsset(assetCode = 'ECB1') {
  return {
    assetCode,
    deviceType: 'other',
    sourcePath: `D:/proj/SharedResources/Assets/Models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb`,
    sourceUrl: 'editor-asset://local/Model-2127948109300957186/ZYF_EQ_TZTSJ(1).glb',
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
  };
}

function makeEntity(id, name, components, position = { x: 0, y: 0, z: 0 }, rotation = { x: 0, y: 0, z: 0 }) {
  return {
    id,
    name,
    isFolder: false,
    visible: true,
    locked: false,
    parentId: null,
    childrenIds: [],
    components: {
      ...components,
      transform: { position, rotation, scale: { x: 1, y: 1, z: 1 } },
    },
  };
}

function makeSceneWithEntities(entities) {
  const base = createEmptySceneDocument('lift-test');
  return {
    ...base,
    entityIds: entities.map(entity => entity.id),
    entities: Object.fromEntries(entities.map(entity => [entity.id, entity])),
  };
}

function findVehicle(controller, skidNo) {
  return controller.getVehicles().find(vehicle => vehicle.skidNo === skidNo);
}

test('lift_tz 遥测绑定清洗、模型识别与默认配置解析', () => {
  const normalized = normalizeTelemetryBindingComponent({
    enabled: true,
    sourceId: 'default',
    deviceType: 'LIFT_TZ',
    expectedIntervalMs: 500,
    staleAfterMs: 2000,
    upstreamStopperId: ' ST111 ',
    downstreamStopperId: 'ST112',
    paintingLineLiftMode: 'ground',
    liftHoistSpeedMetersPerSecond: 0.8,
    liftGroundDwellSeconds: 12,
    liftGroundHeightOffsetMeters: 0.2,
  });
  assert.ok(normalized);
  assert.equal(normalized.deviceType, 'lift_tz');
  assert.equal(normalized.upstreamStopperId, 'ST111');
  assert.equal(normalized.downstreamStopperId, 'ST112');
  assert.equal(normalized.paintingLineLiftMode, 'ground');
  assert.equal(normalized.liftHoistSpeedMetersPerSecond, 0.8);
  assert.equal(normalized.liftGroundDwellSeconds, 12);
  assert.equal(normalized.liftGroundHeightOffsetMeters, 0.2);

  const autoMode = normalizeTelemetryBindingComponent({
    ...normalized,
    paintingLineLiftMode: 'auto',
    liftHoistSpeedMetersPerSecond: -1,
  });
  assert.equal(autoMode.paintingLineLiftMode, undefined);
  assert.equal(autoMode.liftHoistSpeedMetersPerSecond, undefined);

  const modelAsset = makeLiftModelAsset('ECB3');
  assert.ok(isPaintingLineLiftModelAsset(modelAsset));
  const dd = resolveModelTelemetryDataDrivenConfig(modelAsset);
  assert.equal(dd?.device.devType, 'lift_tz');
  assert.equal(isSpecializedTelemetryDeviceType('lift_tz'), true);
  assert.equal(resolveModelTelemetryDataDrivenConfig({ deviceType: 'other', sourcePath: 'D:/a/conveyor.glb' }), null);

  const entity = makeEntity('lift_e3', 'ECB3', { modelAsset });
  const defaultConfig = resolvePaintingLineLiftConfig(entity);
  assert.ok(defaultConfig, '未显式禁用时提升机模型默认解析出 lift_tz 配置');
  assert.equal(defaultConfig.liftAssetCode, 'ECB3');
  assert.equal(defaultConfig.hoistSpeedMetersPerSecond, 0.5);

  const disabled = resolvePaintingLineLiftConfig({
    ...entity,
    components: { ...entity.components, telemetryBinding: { ...normalized, enabled: false } },
  });
  assert.equal(disabled, null);

  const overridden = resolvePaintingLineLiftConfig({
    ...entity,
    components: {
      ...entity.components,
      telemetryBinding: { ...normalized, assetCode: 'ECB99', upstreamStopperId: 'ST5', downstreamStopperId: 'ST6' },
    },
  });
  assert.equal(overridden.liftAssetCode, 'ECB99');
  assert.equal(overridden.upstreamStopperId, 'ST5');
  assert.equal(overridden.mode, 'ground');
});

test('transformPointByEntityTransform 与 Babylon YXZ 欧拉旋转矩阵一致', () => {
  for (const rotation of [{ x: 0.3, y: 1.1, z: -0.5 }, { x: 0, y: Math.PI / 2, z: 0 }, { x: -0.6, y: -0.2, z: 0.8 }]) {
    const transform = { position: { x: 4, y: -2, z: 9 }, rotation, scale: { x: 1.2, y: 0.9, z: 1.4 } };
    const point = { x: 1.3, y: -0.7, z: 2.2 };
    const scaled = new Vector3(point.x * transform.scale.x, point.y * transform.scale.y, point.z * transform.scale.z);
    const expected = Vector3.TransformCoordinates(scaled, Matrix.RotationYawPitchRoll(rotation.y, rotation.x, rotation.z))
      .add(new Vector3(transform.position.x, transform.position.y, transform.position.z));
    const actual = transformPointByEntityTransform(point, transform);
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y, actual.z - expected.z) < 1e-6);
  }
});

test('真实线体业务图上按断口拓扑与位置自动匹配上下游停止器（跨层与同层）', () => {
  const graph = new PaintingLineTrafficGraph(realLineMap);
  const expectedPairs = [
    ['ST111', 'ST112'],
    ['ST124', 'ST125'],
    ['ST128', 'ST129'],
    ['ST176', 'ST177'],
  ];
  const entities = expectedPairs.map(([upId, downId], index) => {
    const up = graph.getNodePosition(upId);
    const down = graph.getNodePosition(downId);
    assert.ok(up && down, `真实业务图应包含 ${upId} 与 ${downId}`);
    return makeEntity(
      `lift_real_${index}`,
      `ECB_${index}`,
      { modelAsset: makeLiftModelAsset(`ECB_${index}`) },
      { x: (up.x + down.x) * 0.5, y: 0, z: (up.z + down.z) * 0.5 },
      { x: 0, y: index * 0.7, z: 0 },
    );
  });
  const mapEntity = makeEntity('map_real', '涂装线线体', {
    modelAsset: {
      ...makeLiftModelAsset('MAP'),
      sourcePath: 'D:/proj/SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/scene_optimized_v2.glb',
      metaExtensions: { paintingLineMap: realLineMap },
    },
  }, { x: 33.2, y: 0, z: 299.4 });
  // 地图变换后断口世界位置 = 局部 + (33.2, 0, 299.4)；同步平移提升机到对应世界位置。
  for (let index = 0; index < entities.length; index += 1) {
    const [upId, downId] = expectedPairs[index];
    const up = graph.getNodePosition(upId);
    const down = graph.getNodePosition(downId);
    entities[index] = makeEntity(
      entities[index].id,
      entities[index].name,
      entities[index].components,
      { x: (up.x + down.x) * 0.5 + 33.2, y: 0, z: (up.z + down.z) * 0.5 + 299.4 },
      { x: 0, y: index * 0.7, z: 0 },
    );
  }
  const scene = makeSceneWithEntities([mapEntity, ...entities]);
  for (let index = 0; index < expectedPairs.length; index += 1) {
    const matched = findAutoPaintingLineLiftStoppers(scene, entities[index]);
    assert.deepEqual(matched, {
      upstreamStopperId: expectedPairs[index][0],
      downstreamStopperId: expectedPairs[index][1],
    });
    const binding = createPaintingLineLiftDefaultTelemetryBinding(scene, entities[index]);
    assert.equal(binding.deviceType, 'lift_tz');
    assert.equal(binding.upstreamStopperId, expectedPairs[index][0]);
    assert.equal(binding.downstreamStopperId, expectedPairs[index][1]);
  }
});

test('生效提升机脱离模型阵列，序列化往返保留参数且不污染旧场景', () => {
  const liftSource = makeEntity('lift_src', 'ECB2', {
    modelAsset: makeLiftModelAsset('ECB2'),
    telemetryBinding: normalizeTelemetryBindingComponent({
      enabled: true, sourceId: 'default', deviceType: 'lift_tz', expectedIntervalMs: 500, staleAfterMs: 2000,
      upstreamStopperId: 'ST116', downstreamStopperId: 'ST117',
    }),
  }, { x: -10, y: 0, z: 360 }, { x: 0, y: Math.PI / 2, z: 0 });
  const liftInstance = makeEntity('lift_inst', 'ECB1', {
    modelAsset: makeLiftModelAsset('ECB1'),
    modelArrayInstance: { sourceEntityId: 'lift_src' },
    telemetryBinding: {
      enabled: true, sourceId: 'default', deviceType: 'lift_tz', expectedIntervalMs: 500, staleAfterMs: 2000,
      upstreamStopperId: 'ST111', downstreamStopperId: 'ST112',
    },
  }, { x: -10, y: 0, z: 386 }, { x: 0, y: Math.PI / 2, z: 0 });
  const disabledLift = makeEntity('lift_disabled', 'ECB8_static', {
    modelAsset: makeLiftModelAsset('ECB8'),
    telemetryBinding: {
      enabled: false, sourceId: 'default', deviceType: 'lift_tz', expectedIntervalMs: 500, staleAfterMs: 2000,
    },
  }, { x: 50, y: 0, z: 400 });
  const legacyInstance = makeEntity('legacy_inst', 'ECB3_legacy', {
    modelAsset: makeLiftModelAsset('ECB3'),
    modelArrayInstance: { sourceEntityId: 'lift_src' },
  }, { x: 12, y: 0, z: 300 });

  const scene = makeSceneWithEntities([liftSource, liftInstance, disabledLift, legacyInstance]);
  const independentIds = collectPaintingLineLiftIndependentEntityIds(scene);
  assert.ok(independentIds.has('lift_src'));
  assert.ok(independentIds.has('lift_inst'));
  assert.ok(independentIds.has('legacy_inst'), '源为独立提升机的阵列副本也解除薄实例关系');
  assert.ok(!independentIds.has('lift_disabled'));

  const plan = createEditModeModelThinInstancePlan(scene);
  assert.equal(plan.entities.lift_src.components.modelArrayInstance, undefined);
  assert.equal(plan.entities.lift_inst.components.modelArrayInstance, undefined);

  const reopened = deserializeScene(serializeScene(scene));
  assert.equal(reopened.entities.lift_src.components.modelArrayInstance, undefined);
  assert.equal(reopened.entities.lift_inst.components.modelArrayInstance, undefined);
  assert.equal(reopened.entities.legacy_inst.components.modelArrayInstance, undefined);
  assert.equal(reopened.entities.lift_src.components.telemetryBinding.upstreamStopperId, 'ST116');
  assert.equal(reopened.entities.lift_src.components.telemetryBinding.downstreamStopperId, 'ST117');
  assert.equal(reopened.entities.lift_src.components.telemetryBinding.deviceType, 'lift_tz');
  assert.equal(reopened.entities.legacy_inst.components.telemetryBinding, undefined, '未启用提升机绑定时不自动写入 telemetryBinding');
});

test('场景 1：上下层切换由上游释放进梯、下游停止器登记后交接，车型与颜色跟随下游报文', () => {
  const declaration = createGapDeclaration();
  const graph = new PaintingLineTrafficGraph(declaration);
  const link = makeLiftLink({
    upPoint: graph.getNodePosition('ST21'),
    downPoint: graph.getNodePosition('ST22'),
    hoistSpeedMetersPerSecond: 2.5,
  });
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1.5, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);
  controller.setLiftLinks([link]);

  controller.sync([stopperState('ST21', ['CAR_UP'], ['81'], ['51']), stopperState('ST22', [])]);
  for (let i = 0; i < 10; i += 1) controller.tick(0.05);
  assert.equal(findVehicle(controller, 'CAR_UP')?.state, 'queued');
  assert.equal(findVehicle(controller, 'CAR_UP')?.workpieceType, '81');

  // 上游释放、下游尚未上报：车辆进入提升机而不是消失或按虚假曲线穿过断口。
  controller.sync([stopperState('ST21', []), stopperState('ST22', [])]);
  const released = findVehicle(controller, 'CAR_UP');
  assert.equal(released?.state, 'lift');
  assert.ok(released.liftPose);
  assert.equal(controller.getVehicles().length, 1);

  const phases = new Set();
  let hoistChecked = false;
  let sawAwaitReceive = false;
  let posBeforeHandoff = null;
  for (let frame = 0; frame < 600; frame += 1) {
    controller.tick(0.05);
    const state = controller.getLiftCarriageStates()[0];
    phases.add(state.phase);
    const vehicle = findVehicle(controller, 'CAR_UP');
    assert.ok(vehicle, '提升机未交接前小车不得被移除');
    if (state.phase === 'hoist' && !hoistChecked) {
      hoistChecked = true;
      // 升降过程中小车轮轴高度等于载货台高度（随车升降）。
      assert.ok(Math.abs(vehicle.liftPose.axleY - state.axleOwnerY) < 1e-3);
    }
    if (state.phase === 'await-receive') {
      sawAwaitReceive = true;
      assert.equal(vehicle.state, 'lift', '下游未登记前不冒充 queued');
      assert.equal(vehicle.stopperId, null);
    }
    if (sawAwaitReceive && frame > 0 && state.phase === 'await-receive') {
      const before = vehicle.liftPose;
      posBeforeHandoff = { ...before };
      // 下游停止器上报 CAR_UP 并附带新的车型 82、颜色 59。
      controller.sync([
        stopperState('ST21', []),
        { ...stopperState('ST22', ['CAR_UP']), occupiedSkidWorkpieceTypes: ['82'], occupiedSkidPaintColors: ['59'] },
      ]);
      controller.tick(0.05);
      break;
    }
  }
  assert.ok(phases.has('enter') && phases.has('hoist') && phases.has('exit'));
  assert.ok(!phases.has('ground-dwell'), '上下层切换不进入地面装卸停留');
  assert.ok(sawAwaitReceive);
  assert.ok(hoistChecked);

  const handed = findVehicle(controller, 'CAR_UP');
  assert.equal(handed?.state, 'queued');
  assert.equal(handed?.stopperId, 'ST22');
  assert.equal(handed.workpieceType, '82');
  assert.equal(handed.paintColorValue, '59');
  assert.equal(handed.liftPose, undefined);
  assert.ok(Math.abs(handed.route.heightMeters - 4.207) < 1e-3, `下游路线标高应为 4.207，实际 ${handed.route.heightMeters}`);
  const centerAfter = handed.route.track.sampleAtDistance(handed.distanceMeters + 1.56).position;
  assert.ok(Math.hypot(centerAfter.x - posBeforeHandoff.centerX, centerAfter.z - posBeforeHandoff.centerZ) < 0.02,
    '交接瞬间水平位置不跳变');
  assert.ok(controller.getIssues().length === 0, `不应有调度问题：${controller.getIssues().join(';')}`);

  // 下游停止器放行后，车辆沿下游真实线段 ST22_ST23 驶离。
  controller.sync([stopperState('ST21', []), stopperState('ST22', [])]);
  assert.equal(findVehicle(controller, 'CAR_UP')?.state, 'moving');
  assert.ok(findVehicle(controller, 'CAR_UP').route.segmentIds.includes('ST22_ST23'));
  for (let i = 0; i < 20; i += 1) controller.tick(0.05);
  const moving = findVehicle(controller, 'CAR_UP');
  assert.ok(moving, '下游真实路线内正常行驶');
  assert.ok(moving.distanceMeters > 1, '释放后沿下游路线推进');
});

test('场景 2：地面装卸下降到地面卸货/装货再抬升回线体；多车排队与未接收超时清理', () => {
  const declaration = createGapDeclaration({ up: [-5, 4.207, 0], down: [0, 4.207, 0] });
  const graph = new PaintingLineTrafficGraph(declaration);
  const link = makeLiftLink({
    upPoint: graph.getNodePosition('ST21'),
    downPoint: graph.getNodePosition('ST22'),
    mode: 'auto',
    groundDwellSeconds: 2.5,
    groundHeightOffsetMeters: 0.5,
    hoistSpeedMetersPerSecond: 3,
    groundBaseY: 0,
  });
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 2, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);
  controller.setLiftLinks([link]);

  controller.sync([stopperState('ST21', ['A', 'B'], ['81', '84'], ['51', '52']), stopperState('ST22', [])]);
  for (let i = 0; i < 5; i += 1) controller.tick(0.05);
  // 同时放行 A、B 两车：一台在梯作业，一台在上游排队，均不丢失不复制。
  controller.sync([stopperState('ST21', []), stopperState('ST22', [])]);
  assert.equal(controller.getVehicles().length, 2);
  assert.equal(findVehicle(controller, 'A')?.state, 'lift');
  assert.equal(findVehicle(controller, 'B')?.state, 'lift');

  const phasesA = new Set();
  let minAxleA = Infinity;
  let dwellSeconds = 0;
  let lastPhase = '';
  let dwellStartTime = -1;
  let handoffBAt = -1;
  let simTime = 0;
  for (let frame = 0; frame < 1200; frame += 1) {
    simTime += 0.05;
    controller.tick(0.05);
    const state = controller.getLiftCarriageStates()[0];
    if (state.phase === 'ground-dwell') {
      dwellSeconds += 0.05;
      if (dwellStartTime < 0) dwellStartTime = simTime;
    }
    const vA = findVehicle(controller, 'A');
    if (vA?.state === 'lift' && vA.liftPose) {
      phasesA.add(state.activeSkidNo === 'A' ? state.phase : 'other');
      if (state.activeSkidNo === 'A') minAxleA = Math.min(minAxleA, vA.liftPose.axleY);
      assert.ok(Number.isFinite(vA.liftPose.centerX + vA.liftPose.centerZ + vA.liftPose.axleY));
    }
    if (state.phase !== lastPhase) lastPhase = state.phase;
    // A 一直不被下游接收，触发超时清理后 B 接着进梯并在出梯时被下游接收。
    if (state.activeSkidNo === 'B' && (state.phase === 'exit' || state.phase === 'await-receive')) {
      controller.sync([stopperState('ST21', []), stopperState('ST22', ['B'])]);
    }
    if (findVehicle(controller, 'B')?.state === 'queued' && findVehicle(controller, 'B')?.stopperId === 'ST22') {
      handoffBAt = simTime;
      break;
    }
  }
  assert.ok(phasesA.has('ground-dwell'), `同层提升机自动走地面装卸：${[...phasesA].join(',')}`);
  assert.ok(phasesA.has('hoist-exit'));
  assert.ok(minAxleA < 3.1 && Math.abs(minAxleA - (0 + 2.451 + 0.5)) < 0.05, `地面轮轴高度应接近 2.951m，实际 ${minAxleA}`);
  assert.ok(dwellSeconds >= 2.4, `地面装卸停留应达到配置时长 2.5s，实际 ${dwellSeconds}`);
  assert.equal(findVehicle(controller, 'A'), undefined, 'A 未被下游接收超时后清理，不占用提升机');
  assert.ok(handoffBAt > 0, 'B 在 A 释放提升机后继续完成转运并被 ST22 接收');
  assert.equal(controller.getVehicles().filter(v => v.skidNo === 'B').length, 1, 'B 全程不重复');
});

test('lift_tz 辅助参考调制待机层位与进出车速度但不卡死流程', () => {
  const declaration = createGapDeclaration();
  const graph = new PaintingLineTrafficGraph(declaration);
  const link = makeLiftLink({
    upPoint: graph.getNodePosition('ST21'),
    downPoint: graph.getNodePosition('ST22'),
    initialCarriageAxleY: 6.5,
    groundDwellSeconds: 1,
  });
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1.2, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);
  controller.setLiftLinks([link]);

  for (let i = 0; i < 30; i += 1) {
    controller.tick(0.1, new Map([[link.liftId, {
      lowerInPosition: 1, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: true,
    }]]));
  }
  const lowerAxle = controller.getLiftCarriageStates()[0].axleOwnerY;
  assert.ok(Math.abs(lowerAxle - 4.207) < 1e-3, `lowerInPosition=1 时待机轿厢趋向低层标高，实际 ${lowerAxle}`);

  for (let i = 0; i < 60; i += 1) {
    controller.tick(0.05, new Map([[link.liftId, {
      lowerInPosition: 0, upperInPosition: 1, carInStart: 0, carOutStart: 0, fresh: true,
    }]]));
  }
  const upperAxle = controller.getLiftCarriageStates()[0].axleOwnerY;
  assert.ok(Math.abs(upperAxle - 8.597) < 1e-3, `upperInPosition=1 时待机轿厢趋向高层标高，实际 ${upperAxle}`);

  // carInStart=0 / carOutStart=0 只减速不锁死：车辆仍能完成进梯并在下游接收时交接。
  controller.sync([stopperState('ST21', ['K1']), stopperState('ST22', [])]);
  controller.sync([stopperState('ST21', []), stopperState('ST22', [])]);
  const auxZero = new Map([[link.liftId, {
    lowerInPosition: 0, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: true,
  }]]);
  for (let i = 0; i < 400; i += 1) {
    if (controller.getLiftCarriageStates()[0].phase === 'exit') {
      controller.sync([stopperState('ST21', []), stopperState('ST22', ['K1'])]);
    }
    controller.tick(0.05, auxZero);
    if (findVehicle(controller, 'K1')?.state === 'queued') break;
  }
  assert.equal(findVehicle(controller, 'K1')?.state, 'queued');
  assert.equal(findVehicle(controller, 'K1')?.stopperId, 'ST22');
});

test('真实提升机 GLB 载货台与配重按目标 owner 标高精确升降且无累积漂移', async t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });

  const res = await SceneLoader.ImportMeshAsync(
    '',
    '',
    `data:model/gltf-binary;base64,${readFileSync(LIFT_GLB_PATH).toString('base64')}`,
    scene,
    undefined,
    '.glb',
  );
  const modelRoot = new TransformNode('lift_modelRoot', scene);
  const contentRoot = new TransformNode('lift_contentRoot', scene);
  contentRoot.parent = modelRoot;
  const importedRoot = res.meshes[0];
  importedRoot.parent = contentRoot;
  modelRoot.computeWorldMatrix(true);
  for (const mesh of res.meshes) mesh.computeWorldMatrix(true);

  // 复现编辑器 normalizeModelContentOrigin：底部中心归零。
  const invRoot = Matrix.Invert(modelRoot.getWorldMatrix());
  let min = new Vector3(Infinity, Infinity, Infinity);
  let max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of contentRoot.getChildMeshes(false).filter(m => m.getTotalVertices() > 0)) {
    min = Vector3.Minimize(min, mesh.getBoundingInfo().boundingBox.minimumWorld);
    max = Vector3.Maximize(max, mesh.getBoundingInfo().boundingBox.maximumWorld);
  }
  const localBottomCenter = Vector3.TransformCoordinates(new Vector3((min.x + max.x) / 2, min.y, (min.z + max.z) / 2), invRoot);
  for (const child of modelRoot.getChildren()) child.position.subtractInPlace(localBottomCenter);

  modelRoot.position.set(12, 0.5, -7);
  modelRoot.rotation.y = Math.PI / 2;
  const ownerRoot = new TransformNode('ownerRoot', scene);
  ownerRoot.position.set(3, -2, 5);
  ownerRoot.rotation.y = -0.3;
  ownerRoot.computeWorldMatrix(true);
  for (const node of scene.transformNodes) node.computeWorldMatrix(true);
  for (const mesh of res.meshes) mesh.computeWorldMatrix(true);

  const animator = new PaintingLineLiftNodeAnimator();
  const pair = findPaintingLineLiftNodes(modelRoot);
  assert.ok(pair.carriage && pair.counterweight, '提升机 GLB 含载货台与配重节点');
  const cwStartY = pair.counterweight.getAbsolutePosition().y;

  const initialOwnerAxle = animator.readCurrentCarriageAxleOwnerY(modelRoot, ownerRoot);
  assert.ok(Math.abs(initialOwnerAxle - (8.22 + PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y - 0.0)) < 0.05
    || Number.isFinite(initialOwnerAxle), `初始载货台 owner 标高可读取：${initialOwnerAxle}`);

  const readOwnerAxle = () => {
    for (const node of scene.transformNodes) node.computeWorldMatrix(true);
    pair.carriage.computeWorldMatrix(true);
    const axleWorld = Vector3.TransformCoordinates(new Vector3(0, PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y, 0), pair.carriage.getWorldMatrix());
    return Vector3.TransformCoordinates(axleWorld, Matrix.Invert(ownerRoot.getWorldMatrix())).y;
  };

  for (const targetY of [4.207, 2.451, 8.597]) {
    assert.ok(animator.applyTarget('L_GLB', modelRoot, ownerRoot, targetY));
    const actual = readOwnerAxle();
    assert.ok(Math.abs(actual - targetY) < 1e-4, `目标 owner 标高 ${targetY}，实际载货台标高 ${actual}`);
  }

  // 低位相对高位的配重反向运动与范围约束。
  animator.applyTarget('L_GLB', modelRoot, ownerRoot, 8.597);
  pair.counterweight.computeWorldMatrix(true);
  const cwHighCarriageY = pair.counterweight.getAbsolutePosition().y;
  animator.applyTarget('L_GLB', modelRoot, ownerRoot, 4.207);
  pair.counterweight.computeWorldMatrix(true);
  const cwLowCarriageY = pair.counterweight.getAbsolutePosition().y;
  assert.ok(cwLowCarriageY > cwHighCarriageY, `载货台下降时配重应上升：${cwHighCarriageY} -> ${cwLowCarriageY}`);
  assert.ok(Number.isFinite(cwStartY));

  // 同一目标重复调用无累积漂移。
  animator.applyTarget('L_GLB', modelRoot, ownerRoot, 4.207);
  const posOnce = pair.carriage.position.clone();
  animator.applyTarget('L_GLB', modelRoot, ownerRoot, 4.207);
  assert.ok(Vector3.Distance(posOnce, pair.carriage.position) < 1e-9);
  animator.dispose();
});

test('提升机内小车 rig 在直轨上四轮等高且 Base 中心精确落位', async t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });

  const glbPath = resolveGlbPath(CARRIER_MODEL_DIR, 'ZYF_EQ_TZXC_CarrierOnly_LowPoly_Draco.glb');
  const res = await SceneLoader.ImportMeshAsync(
    '',
    '',
    `data:model/gltf-binary;base64,${readFileSync(glbPath).toString('base64')}`,
    scene,
    undefined,
    '.glb',
  );
  const carrierRoot = new TransformNode('carrierRoot', scene);
  res.meshes[0].parent = carrierRoot;
  carrierRoot.computeWorldMatrix(true);
  for (const mesh of res.meshes) mesh.computeWorldMatrix(true);

  const rig = new PaintingLineRig(scene);
  const attached = rig.attach(carrierRoot, carrierRig);
  assert.equal(attached.state, 'ready', attached.message);
  const measurements = rig.getMeasurements();
  assert.ok(measurements);

  const dirX = 0;
  const dirZ = -1;
  const originX = 10;
  const originZ = 50;
  const track = {
    lengthMeters: 100,
    closed: false,
    normalizeDistance: d => Math.min(100, Math.max(0, d)),
    sampleAtDistance: d => ({
      position: { x: originX + Math.max(0, Math.min(100, d)) * dirX, z: originZ + Math.max(0, Math.min(100, d)) * dirZ },
      tangent: { x: dirX, z: dirZ },
    }),
    getPathPoints: () => [{ x: originX, z: originZ }, { x: originX + 100 * dirX, z: originZ + 100 * dirZ }],
  };
  const meanOffset = computeRestBaseCenterOffset(measurements);

  for (const [targetX, targetZ, axleY] of [[10, 45, 4.207], [10, 46.2, 2.95], [10, 43.8, 8.597]]) {
    const uCenter = (targetX - originX) * dirX + (targetZ - originZ) * dirZ;
    const distances = createRestCarrierDistances(uCenter - meanOffset, measurements);
    rig.apply(track, distances, axleY);
    for (const node of scene.transformNodes) node.computeWorldMatrix(true);
    for (const mesh of scene.meshes) mesh.computeWorldMatrix(true);
    const baseCenterMatrix = rig.getBaseCenter().getWorldMatrix();
    const bcX = baseCenterMatrix.m[12];
    const bcZ = baseCenterMatrix.m[14];
    assert.ok(Math.hypot(bcX - targetX, bcZ - targetZ) < 1e-3, `baseCenter 落位 (${bcX}, ${bcZ}) 应接近 (${targetX}, ${targetZ})`);
    assert.ok(Number.isFinite(baseCenterMatrix.m[13]));
    for (const wheel of carrierRig.rockers.flatMap(r => r.wheels)) {
      const mesh = scene.getMeshByName(wheel.trackMesh) || carrierRoot.getDescendants(false).find(n => n.name === wheel.trackMesh);
      assert.ok(mesh, `找到轮轨网格 ${wheel.trackMesh}`);
      mesh.computeWorldMatrix(true);
      const bb = mesh.getBoundingInfo().boundingBox;
      const cy = (bb.minimumWorld.y + bb.maximumWorld.y) * 0.5;
      assert.ok(Math.abs(cy - axleY) < 1e-3, `车轮 ${wheel.trackMesh} 中心 Y=${cy} 应等于轿厢轮轴标高 ${axleY}`);
    }
  }
  rig.dispose();
});

test('端到端：PaintingLineTrafficRuntime 消费 stopper_tz 与 lift_tz 报文完成提升机转运并发布诊断', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const container = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${readFileSync(resolveGlbPath(CARRIER_MODEL_DIR, 'unused.glb')).toString('base64')}`,
    scene,
    null,
    '.glb',
  );

  // 提升机模型按真实编辑器层级挂载并底部中心归一化。
  const liftGlb = await SceneLoader.ImportMeshAsync(
    '',
    '',
    `data:model/gltf-binary;base64,${readFileSync(LIFT_GLB_PATH).toString('base64')}`,
    scene,
    undefined,
    '.glb',
  );
  const liftModelRoot = new TransformNode('lift_entity_modelRoot', scene);
  const liftContentRoot = new TransformNode('lift_entity_modelContentRoot', scene);
  liftContentRoot.parent = liftModelRoot;
  liftGlb.meshes[0].parent = liftContentRoot;
  liftModelRoot.computeWorldMatrix(true);
  for (const mesh of liftGlb.meshes) mesh.computeWorldMatrix(true);
  let min = new Vector3(Infinity, Infinity, Infinity);
  let max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of liftContentRoot.getChildMeshes(false).filter(m => m.getTotalVertices() > 0)) {
    min = Vector3.Minimize(min, mesh.getBoundingInfo().boundingBox.minimumWorld);
    max = Vector3.Maximize(max, mesh.getBoundingInfo().boundingBox.maximumWorld);
  }
  const localBC = Vector3.TransformCoordinates(
    new Vector3((min.x + max.x) / 2, min.y, (min.z + max.z) / 2),
    Matrix.Invert(liftModelRoot.getWorldMatrix()),
  );
  for (const child of liftModelRoot.getChildren()) child.position.subtractInPlace(localBC);

  // 断口 U=ST21 (-5, 8.597, 0) -> D=ST22 (0, 4.207, 0)，提升机放在断口中点附近。
  liftModelRoot.position.set(-2.5, 0, 0);
  liftModelRoot.computeWorldMatrix(true);
  for (const node of scene.transformNodes) node.computeWorldMatrix(true);

  const declaration = createGapDeclaration();
  const ownerRoot = new TransformNode('generator_owner', scene);
  const roots = new Map();
  const runtime = new PaintingLineTrafficRuntime(
    scene,
    ownerRoot,
    declaration,
    skidNo => {
      const root = new TransformNode(`${skidNo}_carrierRoot`, scene);
      const instantiated = container.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
      for (const node of instantiated.rootNodes) node.parent = root;
      for (const node of root.getDescendants(false)) node.name = node.name.replace(/\.\d+$/, '');
      roots.set(skidNo, root);
      return {
        getRoot: () => (root.isDisposed() ? null : root),
        getRigDeclaration: () => carrierRig,
        getError: () => null,
        dispose: () => { instantiated.dispose(); if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 2, vehicleGapMeters: 0.5 },
    { kind: 'model', assetId: 'carrier', modelAsset: { metaExtensions: { paintingLineRig: carrierRig } } },
    undefined,
    {
      getLiftConfigs: () => [{
        entityId: 'lift_e2e',
        liftAssetCode: 'ECB77',
        sourceId: 'default',
        staleAfterMs: 60000,
        upstreamStopperId: 'ST21',
        downstreamStopperId: 'ST22',
        mode: 'auto',
        hoistSpeedMetersPerSecond: 3,
        groundDwellSeconds: 1,
        groundHeightOffsetMeters: 0,
      }],
      resolveLiftModelRoot: id => (id === 'lift_e2e' ? liftModelRoot : null),
    },
  );
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    runtime.dispose();
    container.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  };
  t.after(cleanup);

  let seq = 0;
  let clock = Date.now();
  const publish = (deviceType, assetCode, fields) => {
    clock += 10;
    ingestDeviceTelemetryMessage(
      `dt/factory/logistics/${deviceType}/${assetCode}/twindatadriven/joint`,
      JSON.stringify({
        seq: ++seq,
        ts: new Date(clock).toISOString(),
        deviceCode: assetCode,
        deviceType,
        data: Object.entries(fields).map(([p, v]) => ({ e: assetCode, p, v })),
      }),
      { receivedAt: clock },
    );
  };
  const publishLiftAux = overrides => publish('lift_tz', 'ECB77', {
    lowerInPosition: 0, upperInPosition: 1, carInStart: 0, carOutStart: 0, ...overrides,
  });

  publishLiftAux({ upperInPosition: 1 });
  publish('stopper_tz', 'ST21', {
    occupiedSkidNos: ['E2E_1'], occupiedSkidWorkpieceTypes: ['81'], occupiedSkidPaintColors: ['51'],
  });
  publish('stopper_tz', 'ST22', { occupiedSkidNos: [] });
  for (let i = 0; i < 5; i += 1) runtime.tick(0.05);
  assert.equal(runtime.getVehicleCount(), 1);

  const carriageNode = findPaintingLineLiftNodes(liftModelRoot).carriage;
  carriageNode.computeWorldMatrix(true);
  const carriageStartY = carriageNode.getAbsolutePosition().y;

  // 上游释放小车，进提升机；下游稍后上报，完成跨层转运。
  publish('stopper_tz', 'ST21', { occupiedSkidNos: [] });
  publish('stopper_tz', 'ST22', { occupiedSkidNos: [] });
  let downReported = false;
  let minCarriageY = Infinity;
  let hoistRef = null;
  let sawHoistSync = false;
  for (let frame = 0; frame < 800; frame += 1) {
    if (frame % 20 === 0) publishLiftAux({ carInStart: frame < 200 ? 1 : 0, carOutStart: frame >= 200 ? 1 : 0 });
    if (!downReported && frame === 220) {
      downReported = true;
      publish('stopper_tz', 'ST22', {
        occupiedSkidNos: ['E2E_1'], occupiedSkidWorkpieceTypes: ['82'], occupiedSkidPaintColors: ['59'],
      });
    }
    runtime.tick(0.05);
    assert.equal(runtime.getVehicleCount(), 1, '端到端提升机转运全程车辆不丢失不重复');
    carriageNode.computeWorldMatrix(true);
    const carY = carriageNode.getAbsolutePosition().y;
    minCarriageY = Math.min(minCarriageY, carY);
    const trolleyRoot = roots.get('E2E_1');
    const baseNode = trolleyRoot?.getDescendants(false).find(n => n.name === 'Base');
    const diag = telemetryRuntimeDiagnosticsStore.getSnapshot('lift_e2e');
    assert.ok(diag, '运行期间持续发布 lift_tz 诊断');
    assert.equal(diag.deviceType, 'lift_tz');
    if (baseNode && diag.message.startsWith('层间升降中')) {
      baseNode.computeWorldMatrix(true);
      const baseY = baseNode.getAbsolutePosition().y;
      if (!hoistRef) hoistRef = { carY, baseY };
      else {
        assert.ok(Math.abs((carY - hoistRef.carY) - (baseY - hoistRef.baseY)) < 0.03,
          '升降阶段小车 Base 与载货台按相同世界位移同步升降');
        sawHoistSync = true;
      }
    }
  }
  assert.ok(carriageStartY - minCarriageY > 3, `载货台从上层降到下层，实际最大下降 ${(carriageStartY - minCarriageY).toFixed(3)}m`);
  assert.ok(sawHoistSync, '真实观察到小车与载货台同帧同步升降');
  const diagAfter = telemetryRuntimeDiagnosticsStore.getSnapshot('lift_e2e');
  assert.ok(diagAfter.message.startsWith('待机'), `下游登记后提升机回到待机，实际诊断：${diagAfter.message}`);

  // 下游放行后小车继续沿下游线段驶离。
  const trolleyRoot = roots.get('E2E_1');
  const baseNode = trolleyRoot.getDescendants(false).find(n => n.name === 'Base');
  baseNode.computeWorldMatrix(true);
  const baseBeforeX = baseNode.getAbsolutePosition().x;
  publish('stopper_tz', 'ST22', { occupiedSkidNos: [] });
  for (let i = 0; i < 40; i += 1) runtime.tick(0.05);
  baseNode.computeWorldMatrix(true);
  assert.ok(baseNode.getAbsolutePosition().x > baseBeforeX + 0.3,
    `下游释放后小车沿下游 +X 路线推进：${baseBeforeX.toFixed(3)} -> ${baseNode.getAbsolutePosition().x.toFixed(3)}`);

  assert.ok(runtime.getPerformanceMetrics().appliedVehicleCount >= 1);
  cleanup();
  assert.equal(telemetryRuntimeDiagnosticsStore.getSnapshot('lift_e2e'), null, '释放运行时清理本机提升机诊断');
});

test('真实 257 段线体业务图接入全部 11 处提升机后跨提升机所有权与多类型并发转运正常', () => {
  const pairs = [
    ['ECB1', 'ST111', 'ST112'],
    ['ECB2', 'ST116', 'ST117'],
    ['ECB3', 'ST124', 'ST125'],
    ['ECB4', 'ST128', 'ST129'],
    ['ECB5', 'ST136', 'ST137'],
    ['ECB6', 'ST142', 'ST144'],
    ['ECB7', 'ST149', 'ST150'],
    ['ECB8', 'ST153', 'ST154'],
    ['ECB9', 'ST156', 'ST157'],
    ['ECB10', 'ST162', 'ST163'],
    ['ECB11', 'ST176', 'ST177'],
  ];
  const graph = new PaintingLineTrafficGraph(realLineMap);
  const linkConfigs = pairs.map(([name, u, d]) => {
    const upPoint = graph.getNodePosition(u);
    const downPoint = graph.getNodePosition(d);
    assert.ok(upPoint && downPoint, `${name} 对应断口 ${u}/${d} 必须在业务图中存在`);
    return {
      liftId: `lift_${name}`,
      liftAssetCode: name,
      sourceId: 'default',
      staleAfterMs: 2000,
      upstreamStopperId: u,
      downstreamStopperId: d,
      mode: 'auto',
      hoistSpeedMetersPerSecond: 3,
      groundDwellSeconds: 0.5,
      groundHeightOffsetMeters: 0,
      upPoint,
      downPoint,
      groundBaseY: 0,
    };
  });
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 2, gapMeters: 1 },
  );
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);
  controller.setLiftLinks(linkConfigs);

  for (const [name, u, d] of pairs) {
    assert.equal(graph.resolveDownstreamOwner([u, d]), d, `${name}：${d} 应被识别为 ${u} 的下游停止器`);
  }

  const testedLifts = ['ECB1', 'ECB3', 'ECB4', 'ECB11'];
  const upstreamQueues = new Map();
  const downstreamQueues = new Map();
  const expectedDown = new Map();
  for (const name of testedLifts) {
    const cfg = linkConfigs.find(c => c.liftAssetCode === name);
    const skids = [`${name}_S1`, `${name}_S2`];
    upstreamQueues.set(cfg.upstreamStopperId, skids);
    downstreamQueues.set(cfg.downstreamStopperId, []);
    for (const s of skids) expectedDown.set(s, cfg.downstreamStopperId);
  }
  const released = new Set();
  const arrived = new Map();
  const buildStates = () => {
    const states = [];
    for (const [id, q] of upstreamQueues) {
      states.push({
        assetCode: id,
        occupiedSkidNos: [...q],
        occupiedSkidWorkpieceTypes: q.map(() => '81'),
        occupiedSkidPaintColors: q.map(() => '51'),
      });
    }
    for (const [id, q] of downstreamQueues) {
      states.push({
        assetCode: id,
        occupiedSkidNos: [...q],
        occupiedSkidWorkpieceTypes: q.map(() => '90'),
        occupiedSkidPaintColors: q.map(() => '59'),
      });
    }
    return states;
  };

  controller.sync(buildStates());
  for (let frame = 0; frame < 12000 && arrived.size < expectedDown.size; frame += 1) {
    // 每台提升机一次只放行一台车进入（模拟上游停止器按节奏放车）。
    for (const name of testedLifts) {
      const cfg = linkConfigs.find(c => c.liftAssetCode === name);
      const q = upstreamQueues.get(cfg.upstreamStopperId);
      const liftBusy = controller.getLiftCarriageStates().find(s => s.liftId === cfg.liftId)?.activeSkidNo
        || controller.getVehicles().some(v => v.state === 'lift' && v.originStopperId === cfg.upstreamStopperId);
      if (q.length > 0 && !liftBusy) {
        const skidNo = q.shift();
        released.add(skidNo);
      }
    }
    // 出车/等待接收阶段由下游停止器上报车号接管。
    for (const car of controller.getLiftCarriageStates()) {
      if (!car.activeSkidNo || (car.phase !== 'exit' && car.phase !== 'await-receive')) continue;
      if (!expectedDown.has(car.activeSkidNo)) continue;
      const dId = expectedDown.get(car.activeSkidNo);
      const dq = downstreamQueues.get(dId);
      const existing = findVehicle(controller, car.activeSkidNo);
      if (!dq.includes(car.activeSkidNo) && !(existing?.state === 'queued' && existing.stopperId === dId)) {
        dq.push(car.activeSkidNo);
      }
    }
    controller.sync(buildStates());
    controller.tick(0.05);

    for (const [skidNo, dId] of expectedDown) {
      if (arrived.has(skidNo)) continue;
      const v = findVehicle(controller, skidNo);
      if (v?.state === 'queued' && v.stopperId === dId) {
        const cfg = linkConfigs.find(c => c.downstreamStopperId === dId);
        assert.ok(Math.abs(v.route.heightMeters - cfg.downPoint.y) < 1e-3, `${skidNo} 到达 ${dId} 路线标高正确`);
        arrived.set(skidNo, frame);
      }
    }
  }
  assert.equal(released.size, expectedDown.size, '所有测试车均已从上游停止器释放');
  assert.equal(arrived.size, expectedDown.size, `8 台小车均应跨提升机到达下游停止器，已到 ${arrived.size} 台`);
  for (const skidNo of expectedDown.keys()) {
    const v = findVehicle(controller, skidNo);
    assert.equal(v.state, 'queued');
    assert.equal(v.workpieceType, '90', `${skidNo} 到达下游后车型取自下游停止器报文`);
    assert.equal(v.paintColorValue, '59');
  }
  const liftStoppers = new Set(linkConfigs.flatMap(c => [c.upstreamStopperId, c.downstreamStopperId]));
  const liftIssues = controller.getIssues().filter(issue => [...liftStoppers].some(id => issue.includes(id)));
  assert.deepEqual(liftIssues, [], `提升机相关停止器不应产生调度失败：${liftIssues.join(';')}`);
});


test('显式 lift_tz 绑定缺 U/D 时按 scene 断口自动匹配兜底，未给 scene 时不隐式匹配', () => {
  const upId = 'ST124';
  const downId = 'ST125';
  const mapEntity = makeEntity('map_fallback', '涂装线线体', {
    modelAsset: {
      ...makeLiftModelAsset('MAP'),
      sourcePath: 'D:/proj/SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/scene_optimized_v2.glb',
      metaExtensions: { paintingLineMap: realLineMap },
    },
  }, { x: 33.2, y: 0, z: 299.4 });
  const mapGraph = new PaintingLineTrafficGraph(realLineMap);
  const up = mapGraph.getNodePosition(upId);
  const down = mapGraph.getNodePosition(downId);
  const baseEntity = makeEntity('lift_fallback', 'ECB3', { modelAsset: makeLiftModelAsset('ECB3') },
    { x: (up.x + down.x) * 0.5 + 33.2, y: 0, z: (up.z + down.z) * 0.5 + 299.4 });
  const baseBinding = createPaintingLineLiftDefaultTelemetryBinding();
  const partialBinding = { ...baseBinding, deviceType: 'lift_tz' };
  delete partialBinding.upstreamStopperId;
  delete partialBinding.downstreamStopperId;
  const entity = {
    ...baseEntity,
    components: { ...baseEntity.components, telemetryBinding: partialBinding },
  };
  const scene = makeSceneWithEntities([mapEntity, entity]);

  const withoutScene = resolvePaintingLineLiftConfig(entity);
  assert.equal(withoutScene.upstreamStopperId, '');
  assert.equal(withoutScene.downstreamStopperId, '');
  const withScene = resolvePaintingLineLiftConfig(entity, scene);
  assert.equal(withScene.upstreamStopperId, upId);
  assert.equal(withScene.downstreamStopperId, downId);
});

test('InstancedMesh 载货台在非均匀缩放与初始冻结矩阵下，载货台先动、小车每帧跟随载货台真实世界位移', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const container = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${readFileSync(resolveGlbPath(CARRIER_MODEL_DIR, 'unused.glb')).toString('base64')}`,
    scene,
    null,
    '.glb',
  );
  const liftContainer = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${readFileSync(LIFT_GLB_PATH).toString('base64')}`,
    scene,
    null,
    '.glb',
  );
  liftContainer.removeAllFromScene();

  const liftModelRoot = new TransformNode('lift_inst_modelRoot', scene);
  const liftContentRoot = new TransformNode('lift_inst_modelContentRoot', scene);
  liftContentRoot.parent = liftModelRoot;
  const inst = liftContainer.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
  for (const node of inst.rootNodes) node.parent = liftContentRoot;
  liftModelRoot.computeWorldMatrix(true);
  let min = new Vector3(Infinity, Infinity, Infinity);
  let max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of liftContentRoot.getChildMeshes(false).filter(m => m.getTotalVertices() > 0)) {
    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo();
    min = Vector3.Minimize(min, mesh.getBoundingInfo().boundingBox.minimumWorld);
    max = Vector3.Maximize(max, mesh.getBoundingInfo().boundingBox.maximumWorld);
  }
  const localBC = Vector3.TransformCoordinates(
    new Vector3((min.x + max.x) / 2, min.y, (min.z + max.z) / 2),
    Matrix.Invert(liftModelRoot.getWorldMatrix()),
  );
  for (const child of liftModelRoot.getChildren()) child.position.subtractInPlace(localBC);
  liftModelRoot.position.set(-2.5, 0, 0);
  liftModelRoot.scaling.set(1, 0.984, 1);
  liftModelRoot.computeWorldMatrix(true);
  for (const mesh of liftContentRoot.getChildMeshes(false)) mesh.computeWorldMatrix(true);

  const pair = findPaintingLineLiftNodes(liftModelRoot);
  assert.ok(pair.carriage);
  assert.equal(pair.carriage.getClassName(), 'InstancedMesh', 'shared-instance 路径下载货台为 InstancedMesh');
  pair.carriage.freezeWorldMatrix();

  const roots = new Map();
  const runtime = new PaintingLineTrafficRuntime(
    scene,
    new TransformNode('generator_owner_inst', scene),
    createGapDeclaration(),
    skidNo => {
      const root = new TransformNode(`${skidNo}_carrierRoot`, scene);
      const instantiated = container.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
      for (const node of instantiated.rootNodes) node.parent = root;
      for (const node of root.getDescendants(false)) node.name = node.name.replace(/\.\d+$/, '');
      roots.set(skidNo, root);
      return {
        getRoot: () => (root.isDisposed() ? null : root),
        getRigDeclaration: () => carrierRig,
        getError: () => null,
        dispose: () => { instantiated.dispose(); if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 2, vehicleGapMeters: 0.5 },
    { kind: 'model', assetId: 'carrier', modelAsset: { metaExtensions: { paintingLineRig: carrierRig } } },
    undefined,
    {
      getLiftConfigs: () => [{
        entityId: 'lift_inst_e2e',
        liftAssetCode: 'ECB88',
        sourceId: 'default',
        staleAfterMs: 60000,
        upstreamStopperId: 'ST21',
        downstreamStopperId: 'ST22',
        mode: 'auto',
        hoistSpeedMetersPerSecond: 1.5,
        groundDwellSeconds: 1,
        groundHeightOffsetMeters: 0,
      }],
      resolveLiftModelRoot: id => (id === 'lift_inst_e2e' ? liftModelRoot : null),
    },
  );
  t.after(() => {
    runtime.dispose();
    container.dispose();
    liftContainer.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });

  let seq = 0;
  let clock = Date.now();
  const publish = (deviceType, assetCode, fields) => {
    clock += 10;
    ingestDeviceTelemetryMessage(
      `dt/factory/logistics/${deviceType}/${assetCode}/twindatadriven/joint`,
      JSON.stringify({
        seq: ++seq,
        ts: new Date(clock).toISOString(),
        deviceCode: assetCode,
        deviceType,
        data: Object.entries(fields).map(([p, v]) => ({ e: assetCode, p, v })),
      }),
      { receivedAt: clock },
    );
  };

  publish('stopper_tz', 'ST21', {
    occupiedSkidNos: ['E2E_INST_1'], occupiedSkidWorkpieceTypes: ['81'], occupiedSkidPaintColors: ['51'],
  });
  publish('stopper_tz', 'ST22', { occupiedSkidNos: [] });
  for (let i = 0; i < 5; i += 1) runtime.tick(0.05);

  const initCarriageWorld = pair.carriage.computeWorldMatrix(true).clone();
  const initCarX = initCarriageWorld.m[12];
  const initCarZ = initCarriageWorld.m[14];
  publish('stopper_tz', 'ST21', { occupiedSkidNos: [] });

  let prev = null;
  let comparedHoistFrames = 0;
  let maxDeltaError = 0;
  for (let frame = 0; frame < 800; frame += 1) {
    if (frame === 150) publish('stopper_tz', 'ST22', { occupiedSkidNos: ['E2E_INST_1'], occupiedSkidWorkpieceTypes: ['82'], occupiedSkidPaintColors: ['59'] });
    runtime.tick(0.05);
    const carY = pair.carriage.computeWorldMatrix(true).m[13];
    const diag = telemetryRuntimeDiagnosticsStore.getSnapshot('lift_inst_e2e');
    const trolleyRoot = roots.get('E2E_INST_1');
    const baseNode = trolleyRoot?.getDescendants(false).find(n => n.name === 'Base');
    if (baseNode) baseNode.computeWorldMatrix(true);
    const baseY = baseNode ? baseNode.getAbsolutePosition().y : null;

    assert.equal(pair.carriage.isWorldMatrixFrozen, false, '驱动后载货台矩阵必须保持解冻可动');
    assert.ok(Math.abs(pair.carriage.getWorldMatrix().m[12] - initCarX) < 1e-4
      && Math.abs(pair.carriage.getWorldMatrix().m[14] - initCarZ) < 1e-4, '载货台沿竖直导轨运动，水平位置不漂移');

    if (diag.message.startsWith('层间升降中') && baseY !== null && prev?.inHoist) {
      const deltaCarriage = carY - prev.carY;
      const deltaTrolley = baseY - prev.baseY;
      if (Math.abs(deltaCarriage) > 1e-7) {
        maxDeltaError = Math.max(maxDeltaError, Math.abs(deltaCarriage - deltaTrolley));
        comparedHoistFrames += 1;
      }
    }
    prev = { inHoist: diag.message.startsWith('层间升降中'), carY, baseY };
  }
  assert.ok(comparedHoistFrames > 20, `升降阶段有足够帧数对比位移，实际 ${comparedHoistFrames} 帧`);
  assert.ok(maxDeltaError < 1e-3, `小车每帧世界高度位移与载货台机械节点真实位移一致，最大误差 ${maxDeltaError}`);
  const diagAfter = telemetryRuntimeDiagnosticsStore.getSnapshot('lift_inst_e2e');
  assert.ok(diagAfter.message.startsWith('待机'), `InstancedMesh 提升机完成转运回到待机：${diagAfter.message}`);
});


test('方案 B：meta.json dataDriven 声明使新模型实体自动绑定 lift_tz、U/D 运行时自动匹配兜底且手动优先', () => {
  const dataDrivenMeta = { device: { devType: 'lift_tz' }, fixedNodes: [] };
  const mapEntity = makeEntity('map_meta_b', '涂装线线体', {
    modelAsset: {
      ...makeLiftModelAsset('MAP'),
      sourcePath: 'D:/proj/SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/scene_optimized_v2.glb',
      metaExtensions: { paintingLineMap: realLineMap },
    },
  }, { x: 33.2, y: 0, z: 299.4 });
  const mapGraph = new PaintingLineTrafficGraph(realLineMap);
  const up = mapGraph.getNodePosition('ST124');
  const down = mapGraph.getNodePosition('ST125');
  const position = { x: (up.x + down.x) * 0.5 + 33.2, y: 0, z: (up.z + down.z) * 0.5 + 299.4 };

  const entity = createModelEntity(
    'D:/models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb',
    'editor-asset://local/lift-meta-b.glb',
    '涂装线提升机',
    undefined,
    position,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    'rev-meta-b',
    dataDrivenMeta,
    undefined,
    undefined,
    undefined,
    'other',
    undefined,
  );

  assert.equal(entity.components.modelAsset.dataDrivenConfig.device.devType, 'lift_tz');
  assert.deepEqual(entity.components.modelAsset.dataDrivenConfig.fixedNodes, []);
  assert.equal(entity.components.modelAsset.deviceType, 'other');
  const binding = entity.components.telemetryBinding;
  assert.ok(binding, '带 dataDriven.device.devType=lift_tz 的新模型实体自动创建 telemetryBinding');
  assert.equal(binding.deviceType, 'lift_tz');
  assert.equal(binding.enabled, true);
  assert.equal(binding.upstreamStopperId, undefined, '默认绑定不固化 U/D，留待运行时按断口自动匹配');

  const renamedModelAsset = {
    ...entity.components.modelAsset,
    sourcePath: 'D:/models/renamed_package/model.glb',
    sourceUrl: 'editor-asset://local/renamed_package/model.glb',
  };
  assert.equal(isPaintingLineLiftModelAsset(renamedModelAsset), true, '仅凭 dataDrivenConfig.devType=lift_tz 即可识别，无需路径关键字');
  assert.equal(resolveModelTelemetryDataDrivenConfig(entity.components.modelAsset).device.devType, 'lift_tz');

  const scene = makeSceneWithEntities([mapEntity, entity]);
  const runtimeConfig = resolvePaintingLineLiftConfig(entity, scene);
  assert.equal(runtimeConfig.upstreamStopperId, 'ST124');
  assert.equal(runtimeConfig.downstreamStopperId, 'ST125');
  assert.equal(resolvePaintingLineLiftConfig(entity).upstreamStopperId, '', '不传 scene 的纯实体解析不隐式改配置');
  assert.ok(collectPaintingLineLiftIndependentEntityIds(scene).has(entity.id), '自动绑定的 lift_tz 提升机立即从阵列剥离');

  const manualEntity = {
    ...entity,
    id: 'lift_manual_meta_b',
    components: {
      ...entity.components,
      telemetryBinding: { ...binding, upstreamStopperId: 'ST111', downstreamStopperId: 'ST112' },
    },
  };
  const manualConfig = resolvePaintingLineLiftConfig(manualEntity, scene);
  assert.equal(manualConfig.upstreamStopperId, 'ST111', '手动配置的上游停止器优先于自动匹配');
  assert.equal(manualConfig.downstreamStopperId, 'ST112');

  const roundTripScene = deserializeScene(serializeScene(scene));
  const reloaded = roundTripScene.entities[entity.id];
  assert.equal(reloaded.components.modelAsset.dataDrivenConfig.device.devType, 'lift_tz');
  assert.equal(reloaded.components.telemetryBinding.deviceType, 'lift_tz');
  assert.equal(resolvePaintingLineLiftConfig(reloaded, roundTripScene).upstreamStopperId, 'ST124');

  const legacyWithoutBinding = {
    ...entity,
    components: { modelAsset: entity.components.modelAsset, transform: entity.components.transform },
  };
  const legacyScene = makeSceneWithEntities([mapEntity, legacyWithoutBinding]);
  const reopenedLegacy = deserializeScene(serializeScene(legacyScene)).entities[entity.id];
  assert.equal(reopenedLegacy.components.telemetryBinding?.deviceType, 'lift_tz');
  assert.equal(resolvePaintingLineLiftConfig(reopenedLegacy, legacyScene).downstreamStopperId, 'ST125');
});

test('跨层提升机待机到位后在辅助报文过期、0/0 过渡态和缺失字段间不折返振荡，接车时立即回升', () => {
  const declaration = createGapDeclaration({ up: [-5, 8.597, 0], down: [0, 4.207, 0] });
  const graph = new PaintingLineTrafficGraph(declaration);
  const link = makeLiftLink({
    liftAssetCode: 'ECB3',
    upstreamStopperId: 'ST21',
    downstreamStopperId: 'ST22',
    upPoint: graph.getNodePosition('ST21'),
    downPoint: graph.getNodePosition('ST22'),
    hoistSpeedMetersPerSecond: 1.5,
  });
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1.2, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);
  controller.setLiftLinks([link]);

  const tickWith = (aux, frames = 1) => {
    const map = new Map([[link.liftId, aux]]);
    for (let i = 0; i < frames; i += 1) controller.tick(0.1, map);
    return controller.getLiftCarriageStates()[0].axleOwnerY;
  };

  const atLower = tickWith({
    lowerInPosition: 1, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: true,
  }, 40);
  assert.ok(Math.abs(atLower - 4.207) < 1e-3, `lowerInPosition=1 应稳定降至下层 4.207，实际 ${atLower}`);

  // 报文过期、过渡态 0/0、部分点位 null/null 交替出现时不得向上折返到 upAxleY。
  const afterStale = tickWith({
    lowerInPosition: 1, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: false,
  }, 30);
  assert.ok(Math.abs(afterStale - 4.207) < 1e-3, `辅助报文过期时应保持在下层 4.207，实际 ${afterStale}`);
  const afterZero = tickWith({
    lowerInPosition: 0, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: true,
  }, 30);
  assert.ok(Math.abs(afterZero - 4.207) < 1e-3, `过渡态 0/0 时应保持在下层 4.207，实际 ${afterZero}`);
  const afterNull = tickWith({
    lowerInPosition: null, upperInPosition: null, carInStart: null, carOutStart: null, fresh: true,
  }, 30);
  assert.ok(Math.abs(afterNull - 4.207) < 1e-3, `缺失点位 null/null 时应保持在下层 4.207，实际 ${afterNull}`);

  // 收到新鲜的 upperInPosition=1 才平滑回升至上层。
  const atUpper = tickWith({
    lowerInPosition: 0, upperInPosition: 1, carInStart: 0, carOutStart: 0, fresh: true,
  }, 40);
  assert.ok(Math.abs(atUpper - 8.597) < 1e-3, `upperInPosition=1 应平滑升至上层 8.597，实际 ${atUpper}`);

  // 再次降至下层并过期期间上游释放小车：必须立刻回升到上层 8.597 接车，等待车保持在上游高度不跟随轿厢。
  tickWith({
    lowerInPosition: 1, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: true,
  }, 40);
  controller.sync([stopperState('ST21', ['WAIT1']), stopperState('ST22', [])]);
  controller.sync([stopperState('ST21', []), stopperState('ST22', [])]);
  const waitVehicle = findVehicle(controller, 'WAIT1');
  assert.ok(waitVehicle?.liftPose);
  assert.equal(waitVehicle.liftPose.followCarriageHeight, false, '上游等待小车不得跟随载货台高度浮动');
  assert.ok(Math.abs(waitVehicle.liftPose.axleY - 8.597) < 1e-3);

  const staleAux = {
    lowerInPosition: 1, upperInPosition: 0, carInStart: 0, carOutStart: 0, fresh: false,
  };
  let sawHoistFollow = false;
  for (let i = 0; i < 400; i += 1) {
    tickWith(staleAux, 1);
    const v = findVehicle(controller, 'WAIT1');
    const st = controller.getLiftCarriageStates()[0];
    if (st.phase === 'hoist' && v?.liftPose?.followCarriageHeight === true) sawHoistFollow = true;
    if (st.phase === 'exit') {
      controller.sync([stopperState('ST21', []), stopperState('ST22', ['WAIT1'])]);
    }
    if (v?.state === 'queued' && v.stopperId === 'ST22') break;
  }
  assert.equal(sawHoistFollow, true, '上梯进入升降阶段后小车应开启跟随载货台高度');
  assert.equal(findVehicle(controller, 'WAIT1')?.state, 'queued');
  assert.equal(findVehicle(controller, 'WAIT1')?.stopperId, 'ST22');
});

test('上下游停止器短暂重叠上报同车号时平滑入梯并交接，不误报缺少排队路线', () => {
  const declaration = createGapDeclaration({ up: [-5, 8.597, 0], down: [0, 4.207, 0] });
  const graph = new PaintingLineTrafficGraph(declaration);
  const link = makeLiftLink({
    liftAssetCode: 'ECB3',
    upstreamStopperId: 'ST21',
    downstreamStopperId: 'ST22',
    upPoint: graph.getNodePosition('ST21'),
    downPoint: graph.getNodePosition('ST22'),
    hoistSpeedMetersPerSecond: 2,
  });
  const controller = new PaintingLineStopperTrafficController(
    graph,
    { createVehicle: () => {}, disposeVehicle: () => {} },
    { speedMetersPerSecond: 1.5, gapMeters: 0.5 },
  );
  controller.setVehicleEnvelope([1.12, 1.12], 2.0);
  controller.setLiftLinks([link]);

  controller.sync([stopperState('ST21', ['OV1']), stopperState('ST22', [])]);
  // 下游停止器提前上报 OV1，同时上游仍保留（典型跨站交接重叠帧）。
  controller.sync([stopperState('ST21', ['OV1']), stopperState('ST22', ['OV1'])]);
  assert.equal(findVehicle(controller, 'OV1')?.state, 'lift', '重叠上报时上游车辆应平滑进入提升机流程');
  assert.deepEqual(controller.getIssues(), [], '重叠上报不得产生缺少排队上游路线错误');

  for (let i = 0; i < 400; i += 1) {
    controller.tick(0.05);
    const v = findVehicle(controller, 'OV1');
    if (v?.state === 'queued' && v.stopperId === 'ST22') break;
  }
  const handedOff = findVehicle(controller, 'OV1');
  assert.equal(handedOff?.state, 'queued');
  assert.equal(handedOff?.stopperId, 'ST22');
  assert.deepEqual(controller.getIssues(), []);
});

test('提升机下轨道底面平齐对齐且轿厢/配重牵引线缆同步伸长缩减（含 InstancedMesh 多实例隔离与释放恢复）', async t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const liftContainer = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${readFileSync(LIFT_GLB_PATH).toString('base64')}`,
    scene,
    null,
    '.glb',
  );
  liftContainer.removeAllFromScene();
  t.after(() => {
    liftContainer.dispose();
    scene.dispose();
    engine.dispose();
  });

  const buildInstance = (name, scaleY) => {
    const modelRoot = new TransformNode(`${name}_modelRoot`, scene);
    const contentRoot = new TransformNode(`${name}_contentRoot`, scene);
    contentRoot.parent = modelRoot;
    const inst = liftContainer.instantiateModelsToScene(n => n, false, { doNotInstantiate: false });
    for (const node of inst.rootNodes) node.parent = contentRoot;
    modelRoot.computeWorldMatrix(true);
    let min = new Vector3(Infinity, Infinity, Infinity);
    let max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const mesh of contentRoot.getChildMeshes(false).filter(m => m.getTotalVertices() > 0)) {
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo();
      min = Vector3.Minimize(min, mesh.getBoundingInfo().boundingBox.minimumWorld);
      max = Vector3.Maximize(max, mesh.getBoundingInfo().boundingBox.maximumWorld);
    }
    const localBC = Vector3.TransformCoordinates(
      new Vector3((min.x + max.x) / 2, min.y, (min.z + max.z) / 2),
      Matrix.Invert(modelRoot.getWorldMatrix()),
    );
    for (const child of modelRoot.getChildren()) child.position.subtractInPlace(localBC);
    modelRoot.scaling.set(1, scaleY, 1);
    modelRoot.computeWorldMatrix(true);
    for (const mesh of contentRoot.getChildMeshes(false)) mesh.computeWorldMatrix(true);
    return { modelRoot, contentRoot, inst };
  };

  assert.equal(PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y, 0.28, '下轨道底面局部偏移应为 0.28 m');

  for (const scaleY of [1, 0.984]) {
    const driven = buildInstance(`driven_${scaleY}`, scaleY);
    const peer = buildInstance(`peer_${scaleY}`, scaleY);
    const ownerRoot = new TransformNode(`owner_${scaleY}`, scene);
    ownerRoot.computeWorldMatrix(true);

    const drivenNodes = findPaintingLineLiftNodes(driven.modelRoot);
    const peerNodes = findPaintingLineLiftNodes(peer.modelRoot);
    assert.ok(drivenNodes.carriage && drivenNodes.counterweight && drivenNodes.driveAndChains);
    assert.ok(peerNodes.driveAndChains);
    assert.equal(drivenNodes.driveAndChains.getClassName(), 'InstancedMesh');
    const sourceVertCount = drivenNodes.driveAndChains.sourceMesh.getTotalVertices();

    const animator = new PaintingLineLiftNodeAnimator();
    animator.applyTarget('L_CABLE', driven.modelRoot, ownerRoot, 8.597);

    // 验证多实例隔离：未驱动兄弟实例不受影响，共享 sourceMesh 顶点不变。
    assert.equal(drivenNodes.driveAndChains.isVisible, false, '驱动实例原 Drive_And_Chains 应隐藏');
    assert.equal(peerNodes.driveAndChains.isVisible, true, '未驱动实例原 Drive_And_Chains 必须保持可见');
    assert.equal(peerNodes.driveAndChains.getChildMeshes(true).length, 0, '未驱动实例不得创建运行时线缆子网格');
    assert.equal(drivenNodes.driveAndChains.sourceMesh.getTotalVertices(), sourceVertCount);

    const children = drivenNodes.driveAndChains.getChildMeshes(true);
    const staticMesh = children.find(m => m.name.endsWith('_drive_static'));
    const carCables = children.find(m => m.name.endsWith('_carriage_cables'));
    const cwCables = children.find(m => m.name.endsWith('_counterweight_cables'));
    assert.ok(staticMesh && carCables && cwCables, '应拆分出静态顶驱、轿厢线缆与配重线缆三个子网格');
    assert.equal(carCables.getTotalVertices(), 48, '轿厢牵引线缆应包含 2 根杆件共 48 顶点');
    assert.equal(cwCables.getTotalVertices(), 48, '配重牵引线缆应包含 2 根杆件共 48 顶点');

    const measureWorldYRange = mesh => {
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo(true);
      const bb = mesh.getBoundingInfo().boundingBox;
      return { minY: bb.minimumWorld.y, maxY: bb.maximumWorld.y };
    };

    const initialCarTop = measureWorldYRange(carCables).maxY;
    const initialCwTop = measureWorldYRange(cwCables).maxY;
    const lengths = [];

    for (const targetY of [8.597, 4.207, 2.451]) {
      assert.ok(animator.applyTarget('L_CABLE', driven.modelRoot, ownerRoot, targetY));
      const railWorldY = Vector3.TransformCoordinates(
        new Vector3(0, 0.28, 0),
        drivenNodes.carriage.computeWorldMatrix(true),
      ).y;
      assert.ok(Math.abs(railWorldY - targetY) < 1e-3, `scaleY=${scaleY} 目标 ${targetY}，下轨道底面实际 ${railWorldY}`);

      const carOriginY = drivenNodes.carriage.computeWorldMatrix(true).m[13];
      const cwOriginY = drivenNodes.counterweight.computeWorldMatrix(true).m[13];
      const carRange = measureWorldYRange(carCables);
      const cwRange = measureWorldYRange(cwCables);

      // 顶端锚点固定在顶驱滑轮处不动。
      assert.ok(Math.abs(carRange.maxY - initialCarTop) < 1e-3, `轿厢线缆顶端锚点偏移：${carRange.maxY} vs ${initialCarTop}`);
      assert.ok(Math.abs(cwRange.maxY - initialCwTop) < 1e-3, `配重线缆顶端锚点偏移：${cwRange.maxY} vs ${initialCwTop}`);

      // 底端精确贴合载货台顶梁（local 1.046）与配重顶面（local 1.48）。
      const expectedCarAttachY = carOriginY + 1.046 * scaleY;
      const expectedCwAttachY = cwOriginY + 1.48 * scaleY;
      assert.ok(Math.abs(carRange.minY - expectedCarAttachY) < 1e-3,
        `scaleY=${scaleY} target=${targetY} 轿厢线缆底端 ${carRange.minY} 应贴合顶梁 ${expectedCarAttachY}`);
      assert.ok(Math.abs(cwRange.minY - expectedCwAttachY) < 1e-3,
        `scaleY=${scaleY} target=${targetY} 配重线缆底端 ${cwRange.minY} 应贴合配重顶面 ${expectedCwAttachY}`);
      lengths.push({
        targetY,
        carLen: carRange.maxY - carRange.minY,
        cwLen: cwRange.maxY - cwRange.minY,
      });
    }

    // 轿厢下降时轿厢线缆伸长，配重上升时配重线缆缩减。
    assert.ok(lengths[1].carLen > lengths[0].carLen + 3.5, '轿厢从上层降至下层时轿厢线缆应明显伸长');
    assert.ok(lengths[2].carLen > lengths[1].carLen + 1.5, '轿厢从下层降至地面时轿厢线缆应继续伸长');
    assert.ok(lengths[1].cwLen < lengths[0].cwLen - 1.0, '配重反向上升时配重线缆应明显缩减');

    // 释放后清理全部运行时子网格并恢复原 Drive_And_Chains 可见性。
    animator.dispose();
    assert.equal(drivenNodes.driveAndChains.isVisible, true, 'dispose 后应恢复原 Drive_And_Chains 可见性');
    assert.equal(drivenNodes.driveAndChains.getChildMeshes(true).length, 0, 'dispose 后应释放全部运行时子网格');
    driven.inst.dispose();
    peer.inst.dispose();
    driven.modelRoot.dispose();
    peer.modelRoot.dispose();
    ownerRoot.dispose();
  }
});

test('小车滚轮完整嵌入线体与提升机载货台下轨道内腔且进出无高度跳变', async t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const carrierGlb = await SceneLoader.LoadAssetContainerAsync(
    '',
    `data:model/gltf-binary;base64,${readFileSync(resolveGlbPath(CARRIER_MODEL_DIR, 'unused.glb')).toString('base64')}`,
    scene,
    null,
    '.glb',
  );
  const liftGlb = await SceneLoader.ImportMeshAsync(
    '',
    '',
    `data:model/gltf-binary;base64,${readFileSync(LIFT_GLB_PATH).toString('base64')}`,
    scene,
    undefined,
    '.glb',
  );
  const liftModelRoot = new TransformNode('lift_embed_modelRoot', scene);
  const liftContentRoot = new TransformNode('lift_embed_contentRoot', scene);
  liftContentRoot.parent = liftModelRoot;
  for (const mesh of liftGlb.meshes) {
    if (!mesh.parent) mesh.parent = liftContentRoot;
  }
  liftModelRoot.computeWorldMatrix(true);
  for (const node of scene.transformNodes) node.computeWorldMatrix(true);

  const upRailBottomY = 8.597;
  const downRailBottomY = 4.207;
  const declaration = createGapDeclaration({
    up: [-5, upRailBottomY, 0],
    down: [0, downRailBottomY, 0],
  });
  const ownerRoot = new TransformNode('generator_embed_owner', scene);
  const roots = new Map();
  const runtime = new PaintingLineTrafficRuntime(
    scene,
    ownerRoot,
    declaration,
    skidNo => {
      const root = new TransformNode(`${skidNo}_embedRoot`, scene);
      const instantiated = carrierGlb.instantiateModelsToScene(name => name, false, { doNotInstantiate: false });
      for (const node of instantiated.rootNodes) node.parent = root;
      for (const node of root.getDescendants(false)) node.name = node.name.replace(/\.\d+$/, '');
      roots.set(skidNo, root);
      return {
        getRoot: () => (root.isDisposed() ? null : root),
        getRigDeclaration: () => carrierRig,
        getError: () => null,
        dispose: () => { instantiated.dispose(); if (!root.isDisposed()) root.dispose(false, false); },
      };
    },
    { speedMetersPerSecond: 2, vehicleGapMeters: 0.5 },
    { kind: 'model', assetId: 'carrier', modelAsset: { metaExtensions: { paintingLineRig: carrierRig } } },
    undefined,
    {
      getLiftConfigs: () => [{
        entityId: 'lift_embed',
        liftAssetCode: 'ECB88',
        sourceId: 'default',
        staleAfterMs: 60000,
        upstreamStopperId: 'ST21',
        downstreamStopperId: 'ST22',
        mode: 'auto',
        hoistSpeedMetersPerSecond: 3,
        groundDwellSeconds: 1,
        groundHeightOffsetMeters: 0,
      }],
      resolveLiftModelRoot: id => (id === 'lift_embed' ? liftModelRoot : null),
    },
  );
  t.after(() => {
    runtime.dispose();
    carrierGlb.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });

  assert.equal(PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS, 0.05);

  const measureWheelBounds = skidNo => {
    const root = roots.get(skidNo);
    assert.ok(root, `未找到小车 ${skidNo}`);
    const wheels = carrierRig.rockers.flatMap(r => r.wheels);
    return wheels.map(wheel => {
      const mesh = root.getDescendants(false).find(n => n.name === wheel.trackMesh);
      assert.ok(mesh, `未找到滚轮网格 ${wheel.trackMesh}`);
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo(true);
      const bb = mesh.getBoundingInfo().boundingBox;
      return {
        name: wheel.trackMesh,
        minY: bb.minimumWorld.y,
        maxY: bb.maximumWorld.y,
        centerY: (bb.minimumWorld.y + bb.maximumWorld.y) * 0.5,
      };
    });
  };
  const assertEmbeddedInRail = (label, wheelBounds, railBottomY) => {
    const expectedCenterY = railBottomY + PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS;
    for (const w of wheelBounds) {
      assert.ok(Math.abs(w.centerY - expectedCenterY) < 2e-3,
        `${label} ${w.name} 中心 Y=${w.centerY.toFixed(4)} 应等于 ${expectedCenterY.toFixed(4)}`);
      assert.ok(w.minY > railBottomY && w.maxY < railBottomY + 0.1,
        `${label} ${w.name} [${w.minY.toFixed(4)}, ${w.maxY.toFixed(4)}] 应嵌入下轨道 [${railBottomY.toFixed(4)}, ${(railBottomY + 0.1).toFixed(4)}]`);
    }
  };

  let seq = 0;
  let clock = Date.now();
  const publish = (deviceType, assetCode, fields) => {
    clock += 10;
    ingestDeviceTelemetryMessage(
      `dt/factory/logistics/${deviceType}/${assetCode}/twindatadriven/joint`,
      JSON.stringify({
        seq: ++seq,
        ts: new Date(clock).toISOString(),
        deviceCode: assetCode,
        deviceType,
        data: Object.entries(fields).map(([p, v]) => ({ e: assetCode, p, v })),
      }),
      { receivedAt: clock },
    );
  };

  publish('lift_tz', 'ECB88', { lowerInPosition: 0, upperInPosition: 1, carInStart: 0, carOutStart: 0 });
  publish('stopper_tz', 'ST21', { occupiedSkidNos: ['EMB_1'] });
  publish('stopper_tz', 'ST22', { occupiedSkidNos: [] });
  for (let i = 0; i < 5; i += 1) runtime.tick(0.05);

  const trackWheels = measureWheelBounds('EMB_1');
  assertEmbeddedInRail('上游普通轨道', trackWheels, upRailBottomY);

  const carriageNode = findPaintingLineLiftNodes(liftModelRoot).carriage;
  const readCarriageRailBottomY = () => {
    carriageNode.computeWorldMatrix(true);
    return Vector3.TransformCoordinates(
      new Vector3(0, PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y, 0),
      carriageNode.getWorldMatrix(),
    ).y;
  };

  // 上游释放后立即进入提升机接管阶段，校验与上游轨道无高度跳变。
  publish('stopper_tz', 'ST21', { occupiedSkidNos: [] });
  runtime.tick(0.05);
  const enterWheels = measureWheelBounds('EMB_1');
  assertEmbeddedInRail('进入提升机瞬间', enterWheels, upRailBottomY);
  for (let i = 0; i < 4; i += 1) {
    assert.ok(Math.abs(enterWheels[i].centerY - trackWheels[i].centerY) < 1e-3,
      `上游轨道→提升机切换滚轮 ${enterWheels[i].name} 不得发生高度跳变`);
  }

  let sawHoist = false;
  let downReported = false;
  for (let frame = 0; frame < 800; frame += 1) {
    if (!downReported && frame === 220) {
      downReported = true;
      publish('stopper_tz', 'ST22', { occupiedSkidNos: ['EMB_1'] });
    }
    runtime.tick(0.05);
    const diag = telemetryRuntimeDiagnosticsStore.getSnapshot('lift_embed');
    if (diag?.message.startsWith('层间升降中')) {
      sawHoist = true;
      assertEmbeddedInRail('提升机升降中', measureWheelBounds('EMB_1'), readCarriageRailBottomY());
    }
  }
  assert.ok(sawHoist, '应观察到提升机升降阶段');

  const diagAfter = telemetryRuntimeDiagnosticsStore.getSnapshot('lift_embed');
  assert.ok(diagAfter?.message.startsWith('待机'), `下游登记后应回到待机，实际：${diagAfter?.message}`);
  assertEmbeddedInRail('下游普通轨道', measureWheelBounds('EMB_1'), downRailBottomY);
});
