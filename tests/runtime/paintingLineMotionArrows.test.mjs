import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const SOURCE_ROOT = new URL('../../src/', import.meta.url);
const PROJECT_ROOT = new URL('../../', import.meta.url);
const isProjectSource = url => url?.startsWith(SOURCE_ROOT.href)
  || url?.startsWith(new URL('electron/', PROJECT_ROOT).href);

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && isProjectSource(context.parentURL)) {
      const candidate = new URL(specifier, context.parentURL);
      const tsCandidate = new URL(candidate.href.endsWith('.js')
        ? candidate.href.slice(0, -3) + '.ts'
        : `${candidate.href}.ts`);
      if (!existsSync(candidate) && existsSync(tsCandidate)) {
        return nextResolve(tsCandidate.href, context);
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

let PaintingLineMotionArrowRenderer;
let buildPaintingLineArrowRibbonData;
let PAINTING_LINE_ARROW_FRAGMENT_SOURCE;
let PaintingLineGeneratorRuntime;
let PaintingLineTrafficRuntime;
let createPaintingLineTrack;
let createDefaultPaintingLineGeneratorConfig;
let createDefaultPaintingLineMotionArrowsConfig;
let deviceTelemetryStore;
let createDeviceTelemetrySnapshot;
let encodePaintingLinePath;
let isManualRoamCollisionExcludedMesh;
let paintingLineSimulationSession;

try {
  ({
    PaintingLineMotionArrowRenderer,
    buildPaintingLineArrowRibbonData,
    PAINTING_LINE_ARROW_FRAGMENT_SOURCE,
  } = await import(new URL('runtime/babylon/effects/painting-line/PaintingLineMotionArrowRenderer.ts', SOURCE_ROOT).href));
  ({ PaintingLineGeneratorRuntime } = await import(new URL('runtime/babylon/effects/painting-line/PaintingLineGeneratorRuntime.ts', SOURCE_ROOT).href));
  ({ PaintingLineTrafficRuntime } = await import(new URL('runtime/babylon/effects/painting-line/PaintingLineTrafficRuntime.ts', SOURCE_ROOT).href));
  ({ createPaintingLineTrack } = await import(new URL('runtime/babylon/effects/painting-line/paintingLineTrack.ts', SOURCE_ROOT).href));
  ({ createDefaultPaintingLineGeneratorConfig } = await import(new URL('editor/model/paintingLineGenerator.ts', SOURCE_ROOT).href));
  ({ createDefaultPaintingLineMotionArrowsConfig } = await import(new URL('editor/model/paintingLineMotionArrows.ts', SOURCE_ROOT).href));
  ({ deviceTelemetryStore, createDeviceTelemetrySnapshot } = await import(new URL('runtime/mqtt/deviceTelemetry.ts', SOURCE_ROOT).href));
  ({ encodePaintingLinePath } = await import(new URL('electron/shared/paintingLineMapContract.ts', PROJECT_ROOT).href));
  ({ isManualRoamCollisionExcludedMesh } = await import(new URL('runtime/roam/manualRoamCollisionPolicy.ts', SOURCE_ROOT).href));
  ({ paintingLineSimulationSession } = await import(new URL('runtime/paintingLineSimulationSession.ts', SOURCE_ROOT).href));
} finally {
  hooks.deregister();
}

const SYNTHETIC_RIG = {
  version: 1,
  kind: 'four-wheel-linked-carrier',
  baseNode: 'Base',
  rockers: [
    {
      node: 'Rail_01_R',
      wheels: [
        { node: 'Rail_01_M', trackMesh: 'Wheel_01' },
        { node: 'Rail_02_M', trackMesh: 'Wheel_02' },
      ],
    },
    {
      node: 'Rail_02_R',
      wheels: [
        { node: 'Rail_03_M', trackMesh: 'Wheel_03' },
        { node: 'Rail_04_M', trackMesh: 'Wheel_04' },
      ],
    },
  ],
  axes: { forward: 'x', up: 'y', joint: 'y' },
  trackReference: 'wheel-axle-center',
  defaultAxleHeightMeters: 1.5,
};

function createSyntheticCarrier(scene, name) {
  const root = new TransformNode(name, scene);
  const frame = new TransformNode(`${name}_frame`, scene);
  frame.parent = root;
  const base = MeshBuilder.CreateBox('Base', { width: 2.2, height: 0.2, depth: 0.4 }, scene);
  base.parent = frame;
  base.position.set(0, 1.0, 0);
  const r1 = new TransformNode('Rail_01_R', scene);
  r1.parent = frame;
  r1.position.set(-1.0, 0.2, 0);
  const r2 = new TransformNode('Rail_02_R', scene);
  r2.parent = frame;
  r2.position.set(1.0, 0.2, 0);
  const mCoords = [
    ['Rail_01_M', 'Wheel_01', -1.5, 0],
    ['Rail_02_M', 'Wheel_02', -0.5, 0],
    ['Rail_03_M', 'Wheel_03', 0.5, 0],
    ['Rail_04_M', 'Wheel_04', 1.5, 0],
  ];
  for (const [mName, wName, x, z] of mCoords) {
    const m = new TransformNode(mName, scene);
    m.parent = frame;
    m.position.set(x, 0.1, z);
    const w = MeshBuilder.CreateBox(wName, { width: 0.12, height: 0.08, depth: 0.12 }, scene);
    w.parent = m;
    w.position.set(0, -0.1, 0);
  }
  return root;
}

function getShaderFloat(material, name) {
  return material._floats?.[name];
}

function findArrowMeshes(scene) {
  return scene.meshes.filter(mesh => mesh.metadata?.paintingLineMotionArrow === true);
}

function createTwoSegmentDeclaration() {
  const seg = (id, from, to, pts) => ({
    id,
    sourceNode: id,
    from,
    to,
    kind: 'segment',
    geometry: { kind: 'line', path: encodePaintingLinePath(pts) },
  });
  return {
    version: 2,
    kind: 'carry-track-business-graph',
    parserVersion: 1,
    sourceNode: 'EQ_04_CarryTrack',
    sourceGlbFile: 'fixture.glb',
    sourceGlbSha256: '0'.repeat(64),
    referenceLayer: 'lower',
    coordinateSpace: 'normalized-model-meters',
    segments: [
      seg('ST1_ST2', 'ST1', 'ST2', [{ x: 0, y: 0, z: 0 }, { x: 18, y: 0, z: 0 }]),
      seg('ST2_ST3', 'ST2', 'ST3', [{ x: 18, y: 0, z: 0 }, { x: 40, y: 0, z: 0 }]),
      seg('ST3_ST4', 'ST3', 'ST4', [{ x: 40, y: 0, z: 0 }, { x: 60, y: 0, z: 0 }]),
    ],
    tracks: [{ id: 'main', name: 'main', closed: false, segmentIds: ['ST1_ST2', 'ST2_ST3', 'ST3_ST4'] }],
  };
}

function publishStopper(assetCode, skidNos, sequence) {
  deviceTelemetryStore.upsert(createDeviceTelemetrySnapshot({
    sourceId: 'src-arrow-test',
    deviceType: 'stopper_tz',
    assetCode,
    topic: `tz/${assetCode}`,
    fields: { occupiedSkidNos: skidNos },
    receivedAt: 1000 + sequence * 10,
    sequence,
    sourceTimestamp: 1000 + sequence * 10,
  }));
}

test('曲线条带几何在直线/S弯/闭合环线上满足高度、法线、UV单调与shader uniform契约', () => {
  for (const uniform of ['visibleMinU', 'visibleMaxU', 'meshLength', 'closedTrack', 'breathingFactor', 'arrowStyle']) {
    assert.ok(PAINTING_LINE_ARROW_FRAGMENT_SOURCE.includes(`uniform float ${uniform};`), `缺少 uniform ${uniform}`);
  }
  for (const kind of ['straight', 's-curve', 'oval']) {
    const cfg = createDefaultPaintingLineGeneratorConfig(kind);
    const track = createPaintingLineTrack(cfg.route);
    const data = buildPaintingLineArrowRibbonData(track, 0.65, 1.85);
    assert.ok(data, `${kind} 应生成有效条带`);
    assert.ok(data.sampleCount >= 2 && data.sampleCount <= 321);
    assert.equal(data.positions.length, data.sampleCount * 6);
    assert.equal(data.normals.length, data.sampleCount * 6);
    assert.equal(data.uvs.length, data.sampleCount * 4);
    assert.equal(data.indices.length, (data.sampleCount - 1) * 6);
    for (let i = 0; i < data.sampleCount; i += 1) {
      assert.equal(data.positions[i * 6 + 1], 1.85);
      assert.equal(data.positions[i * 6 + 4], 1.85);
      assert.equal(data.normals[i * 6 + 1], 1);
      assert.equal(data.normals[i * 6 + 4], 1);
      assert.ok(Number.isFinite(data.positions[i * 6]) && Number.isFinite(data.positions[i * 6 + 2]));
      const u = data.uvs[i * 4];
      assert.ok(u >= 0 && u <= 1);
      if (i > 0) assert.ok(u > data.uvs[(i - 1) * 4], `${kind} UV.x 应严格递增`);
    }
  }
  const tinyTrack = createPaintingLineTrack({ ...createDefaultPaintingLineGeneratorConfig('straight').route, straightLengthMeters: 0.02 });
  assert.equal(buildPaintingLineArrowRibbonData(tinyTrack, 0.65, 0), null, '过短轨道不应生成条带');
});

test('渲染器按路线缓存顶点、行驶只改uniform，停用后120ms淡出销毁并被阴影/碰撞排除', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const ownerRoot = new TransformNode('owner', scene);
  const renderer = new PaintingLineMotionArrowRenderer(scene, ownerRoot, 'gen1');
  t.after(() => { renderer.dispose(); scene.dispose(); engine.dispose(); });

  const track = createPaintingLineTrack(createDefaultPaintingLineGeneratorConfig('straight').route);
  const arrowCfg = createDefaultPaintingLineMotionArrowsConfig();

  renderer.beginFrame();
  assert.equal(renderer.updateActive('car1', {
    routeKey: 'r1', track, startDistanceMeters: 1, endDistanceMeters: 10, direction: 1, heightMeters: 2.0, config: arrowCfg,
  }), true);
  renderer.endFrame(arrowCfg, 0.05);

  const mesh = renderer.getMeshByKey('car1');
  assert.ok(mesh);
  // 首帧所有 float uniform 与 arrowColor 必须已实际写入且为有限值（防止 NaN 比较跳过上传导致 WebGL 全部 discard）
  for (const uniform of [
    'opacity', 'breathingFactor', 'phase', 'arrowStyle', 'stripLength', 'stripWidth',
    'arrowLength', 'arrowWidth', 'spacing', 'direction', 'visibleMinU', 'visibleMaxU',
    'meshLength', 'closedTrack',
  ]) {
    const val = getShaderFloat(mesh.material, uniform);
    assert.ok(typeof val === 'number' && Number.isFinite(val), `首帧 uniform ${uniform} 应已写入且有限，实际为 ${val}`);
  }
  assert.equal(getShaderFloat(mesh.material, 'opacity'), arrowCfg.opacity);
  assert.equal(getShaderFloat(mesh.material, 'breathingFactor'), 1);
  assert.ok(mesh.material._colors3?.arrowColor, '首帧 arrowColor uniform 应已写入');
  assert.equal(mesh.parent, ownerRoot);
  assert.equal(mesh.isPickable, false);
  assert.equal(mesh.checkCollisions, false);
  assert.equal(mesh.receiveShadows, false);
  assert.equal(mesh.renderingGroupId, 0);
  assert.equal(mesh.metadata.paintingLineMotionArrow, true);
  assert.equal(mesh.material.backFaceCulling, false);
  assert.equal(mesh.material.disableDepthWrite, true);
  assert.equal(mesh.material.depthFunction, Constants.LEQUAL);
  assert.equal(isManualRoamCollisionExcludedMesh(mesh), true, '漫游碰撞应排除涂装线行驶箭头');

  const shadowSource = readFileSync(new URL('runtime/babylon/SceneShadowRuntime.ts', SOURCE_ROOT), 'utf8');
  assert.match(shadowSource, /paintingLineMotionArrow\s*!==\s*true/, '阴影系统应排除涂装线行驶箭头');

  const originalVertexSetter = mesh.setVerticesData.bind(mesh);
  let vertexWrites = 0;
  mesh.setVerticesData = (...args) => { vertexWrites += 1; return originalVertexSetter(...args); };

  renderer.beginFrame();
  renderer.updateActive('car1', {
    routeKey: 'r1', track, startDistanceMeters: 3, endDistanceMeters: 10, direction: 1, heightMeters: 2.0, config: arrowCfg,
  });
  renderer.endFrame(arrowCfg, 0.05);
  assert.equal(vertexWrites, 0, '同路线推进时不应重建顶点缓冲');
  assert.ok(Math.abs(getShaderFloat(mesh.material, 'visibleMinU') - 3 / 12) < 1e-6);

  // 未激活进入 120ms 淡出
  renderer.beginFrame();
  renderer.endFrame(arrowCfg, 0.06);
  assert.equal(renderer.getActiveCount(), 1);
  assert.ok(getShaderFloat(mesh.material, 'opacity') < arrowCfg.opacity);

  renderer.beginFrame();
  renderer.endFrame(arrowCfg, 0.07);
  assert.equal(renderer.getActiveCount(), 0);
  assert.equal(mesh.isDisposed(), true);
  assert.equal(findArrowMeshes(scene).length, 0);
});

test('停止器多车模式：排队不显示、行驶显示且跟驰不重叠、到站淡出释放', t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new FreeCamera('cam', new Vector3(30, 20, -40), scene);
  const ownerRoot = new TransformNode('owner', scene);
  const cfg = createDefaultPaintingLineGeneratorConfig('model');
  cfg.drive.mode = 'stopper';
  cfg.drive.speedMetersPerSecond = 4;
  cfg.drive.vehicleGapMeters = 0.5;
  cfg.defaultTarget = {
    kind: 'model', assetId: 'c1', displayName: '小车',
    modelAsset: {
      sourcePath: 'fixtures/c.glb', sourceUrl: 'editor-asset://local/c.glb',
      lengthUnit: 'meter', unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: SYNTHETIC_RIG },
    },
  };
  const createdRoots = [];
  const runtime = new PaintingLineTrafficRuntime(
    scene, ownerRoot, createTwoSegmentDeclaration(),
    (skidNo) => {
      const root = createSyntheticCarrier(scene, `car_${skidNo}`);
      createdRoots.push(root);
      return {
        getRoot: () => root,
        getRigDeclaration: () => SYNTHETIC_RIG,
        getError: () => null,
        dispose: () => { if (!root.isDisposed()) root.dispose(false, true); },
      };
    },
    cfg.drive,
    cfg.defaultTarget,
    { motionArrows: cfg.motionArrows },
    null,
    0.05,
    1,
    'gen_stopper',
  );
  t.after(() => {
    runtime.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });

  // 两辆车停驻在 ST2 排队：不应显示行驶箭头
  publishStopper('ST2', ['A', 'B'], 1);
  publishStopper('ST3', [], 2);
  runtime.tick(0.05);
  runtime.tick(0.05);
  assert.equal(findArrowMeshes(scene).length, 0, '排队车辆不应显示行驶箭头');

  // 先释放队首 A 前往 ST3，推进一段距离后再释放 B，模拟真实 FIFO 发车
  publishStopper('ST2', ['B'], 3);
  publishStopper('ST3', ['A'], 4);
  runtime.tick(0.1);
  runtime.tick(0.2);
  runtime.tick(0.2);
  runtime.tick(0.2);
  publishStopper('ST2', [], 5);
  publishStopper('ST3', ['A', 'B'], 6);
  runtime.tick(0.2);
  runtime.tick(0.1);
  runtime.tick(0.1);
  const arrowA = scene.getMeshByName('__paintingLineMotionArrow_gen_stopper_A');
  const arrowB = scene.getMeshByName('__paintingLineMotionArrow_gen_stopper_B');
  assert.ok(arrowA && arrowB, '接到行驶指令的两辆车均应显示箭头');
  // 按实际里程确定前车和后车，避免依赖释放顺序假定
  const distA0 = runtime.getVehicleDistance('A');
  const distB0 = runtime.getVehicleDistance('B');
  const leadArrow = distA0 >= distB0 ? arrowA : arrowB;
  const trailArrow = distA0 >= distB0 ? arrowB : arrowA;
  const minULead0 = getShaderFloat(leadArrow.material, 'visibleMinU');
  const maxULead0 = getShaderFloat(leadArrow.material, 'visibleMaxU');
  const minUTrail0 = getShaderFloat(trailArrow.material, 'visibleMinU');
  const maxUTrail0 = getShaderFloat(trailArrow.material, 'visibleMaxU');
  const lenLead = getShaderFloat(leadArrow.material, 'meshLength');
  const lenTrail = getShaderFloat(trailArrow.material, 'meshLength');
  assert.ok(
    maxUTrail0 * lenTrail <= minULead0 * lenLead + 0.05,
    `同路线后车箭头终点应被前车裁切，避免重叠: lead=[${minULead0 * lenLead},${maxULead0 * lenLead}]/${lenLead}, trail=[${minUTrail0 * lenTrail},${maxUTrail0 * lenTrail}]/${lenTrail}`,
  );

  // 继续前进，前车 visibleMinU 随之增大
  runtime.tick(0.2);
  const minULead1 = getShaderFloat(leadArrow.material, 'visibleMinU');
  const maxULead1 = getShaderFloat(leadArrow.material, 'visibleMaxU');
  assert.ok(
    minULead1 > minULead0,
    `前车行驶中已走过的箭头应收缩消隐: minULead0=${minULead0}, minULead1=${minULead1}`,
  );
  assert.ok(Math.abs(maxULead1 - maxULead0) < 0.05);

  // 禁用开关立即清空
  runtime.update(cfg.drive, { motionArrows: { ...cfg.motionArrows, enabled: false } });
  assert.equal(findArrowMeshes(scene).length, 0, '禁用后应立即销毁箭头');

  // 重新开启并推进至两车到站 queued，确认淡出销毁
  runtime.update(cfg.drive, { motionArrows: { ...cfg.motionArrows, enabled: true } });
  runtime.tick(0.05);
  assert.ok(findArrowMeshes(scene).length > 0);
  for (let i = 0; i < 60; i += 1) runtime.tick(0.2);
  const remaining = findArrowMeshes(scene);
  assert.equal(
    remaining.length,
    0,
    `所有小车到站停驻并经过淡出后箭头应销毁: remaining=${remaining.map(m => m.name).join(',')}, distA=${runtime.getVehicleDistance('A')}, distB=${runtime.getVehicleDistance('B')}`,
  );
});

test('单车演示/模拟模式支持往返反向翻转、闭合环线跨接缝回绕及退出清理', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const ownerRoot = new TransformNode('owner', scene);
  const carrierRoot = createSyntheticCarrier(scene, 'single_car');
  let canRun = true;
  const cfg = createDefaultPaintingLineGeneratorConfig('oval');
  cfg.targetEntityId = 'car1';
  cfg.route.heightMeters = 1.5;
  cfg.drive.mode = 'demo';
  cfg.drive.speedMetersPerSecond = 2.0;
  cfg.drive.initialDistanceMeters = createPaintingLineTrack(cfg.route).lengthMeters - 4.0;

  const runtime = new PaintingLineGeneratorRuntime(
    'gen_single', scene, ownerRoot,
    id => id === 'car1' ? carrierRoot : null,
    () => SYNTHETIC_RIG,
    () => null,
    () => canRun,
    new Map(),
    cfg,
  );
  t.after(() => {
    paintingLineSimulationSession.remove('gen_single');
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  // 闭合环线靠近接缝处行驶：visibleMaxU > 1 触发回绕
  runtime.tick(0.1);
  runtime.tick(0.1);
  const ovalMesh = scene.getMeshByName('__paintingLineMotionArrow_gen_single_single');
  assert.ok(ovalMesh, '闭合环线演示行驶中应显示箭头');
  assert.equal(getShaderFloat(ovalMesh.material, 'closedTrack'), 1);
  assert.ok(getShaderFloat(ovalMesh.material, 'visibleMaxU') > 1.0, '接近闭合接缝时 visibleMaxU 应大于 1.0 实现无缝回绕');
  assert.equal(getShaderFloat(ovalMesh.material, 'direction'), 1);

  // 切换直线往返并触发反向
  const straightCfg = createDefaultPaintingLineGeneratorConfig('straight');
  straightCfg.targetEntityId = 'car1';
  straightCfg.route.heightMeters = 1.5;
  straightCfg.drive.mode = 'demo';
  straightCfg.drive.playback = 'ping-pong';
  straightCfg.drive.speedMetersPerSecond = 3.0;
  straightCfg.drive.initialDistanceMeters = 8.8;
  runtime.update(straightCfg);
  runtime.tick(0.1); // 首帧建立 lastArrowDistance
  runtime.tick(0.2); // 撞到 max 并反弹方向为 -1
  runtime.tick(0.1); // 持续反向移动
  const straightMesh = scene.getMeshByName('__paintingLineMotionArrow_gen_single_single');
  assert.ok(straightMesh);
  assert.equal(getShaderFloat(straightMesh.material, 'direction'), -1, '往返反向行驶后箭头 direction 应翻转为 -1');

  // 停止运行应立即清理
  canRun = false;
  runtime.tick(0.05);
  assert.equal(findArrowMeshes(scene).length, 0, '退出运行态后应立即销毁单车箭头');
});

test('停止器多车：下游已有前车且受阻停驻时箭头淡出销毁，放行后恢复，到站后清零且后车补位', t => {
  deviceTelemetryStore.clear();
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new FreeCamera('cam', new Vector3(30, 20, -40), scene);
  const ownerRoot = new TransformNode('owner', scene);
  const cfg = createDefaultPaintingLineGeneratorConfig('model');
  cfg.drive.mode = 'stopper';
  cfg.drive.speedMetersPerSecond = 4;
  cfg.drive.vehicleGapMeters = 1.5;
  cfg.defaultTarget = {
    kind: 'model', assetId: 'c1', displayName: '小车',
    modelAsset: {
      sourcePath: 'fixtures/c.glb', sourceUrl: 'editor-asset://local/c.glb',
      lengthUnit: 'meter', unitScaleToMeters: 1,
      metaExtensions: { paintingLineRig: SYNTHETIC_RIG },
    },
  };
  const runtime = new PaintingLineTrafficRuntime(
    scene, ownerRoot, createTwoSegmentDeclaration(),
    (skidNo) => {
      const root = createSyntheticCarrier(scene, `car_${skidNo}`);
      return {
        getRoot: () => root,
        getRigDeclaration: () => SYNTHETIC_RIG,
        getError: () => null,
        dispose: () => { if (!root.isDisposed()) root.dispose(false, true); },
      };
    },
    cfg.drive,
    cfg.defaultTarget,
    { motionArrows: cfg.motionArrows },
    null,
    0.05,
    1,
    'gen_blocked',
  );
  t.after(() => {
    runtime.dispose();
    deviceTelemetryStore.clear();
    scene.dispose();
    engine.dispose();
  });

  // 1. 下游 ST3 已有前车 C0，ST2 有 C1/C2 排队
  publishStopper('ST2', ['C1', 'C2'], 1);
  publishStopper('ST3', ['C0'], 2);
  runtime.tick(0.05);
  runtime.tick(0.05);
  const c1InitDist = runtime.getVehicleDistance('C1');
  const c2InitDist = runtime.getVehicleDistance('C2');
  assert.equal(findArrowMeshes(scene).length, 0);

  // 2. C1 离开 ST2 但 ST3 尚未上报 C1（仅 ST2 移除 C1），C1 驶近并被 C0 阻挡停驻后箭头应淡出销毁
  publishStopper('ST2', ['C2'], 3);
  for (let i = 0; i < 40; i += 1) runtime.tick(0.2);
  assert.equal(
    findArrowMeshes(scene).length,
    0,
    '下游未上报但被前车阻挡停驻的小车，箭头应淡出销毁',
  );
  const c2AfterAdvance = runtime.getVehicleDistance('C2');
  assert.ok(
    c2AfterAdvance > c2InitDist + 0.5,
    `C1 离开 ST2 后 C2 应向前补位: init=${c2InitDist}, after=${c2AfterAdvance}`,
  );
  assert.ok(c1InitDist !== null && c2AfterAdvance <= c1InitDist + 0.05);

  // 3. C0 从 ST3 放行前往 ST4，C1 恢复前进时箭头应重新出现，到站停驻后再次消失
  publishStopper('ST3', [], 4);
  publishStopper('ST4', ['C0'], 5);
  runtime.tick(0.1);
  runtime.tick(0.1);
  assert.ok(
    scene.getMeshByName('__paintingLineMotionArrow_gen_blocked_C1'),
    '前车放行后恢复行驶的小车应重新显示箭头',
  );
  publishStopper('ST3', ['C1'], 6);
  for (let i = 0; i < 60; i += 1) runtime.tick(0.2);
  assert.equal(findArrowMeshes(scene).length, 0, 'C0 与 C1 到站停驻并淡出后箭头应全部销毁');
});
