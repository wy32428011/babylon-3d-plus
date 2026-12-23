import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import {
  ArcRotateCamera,
  CascadedShadowGenerator,
  Constants,
  DirectionalLight,
  FreeCamera,
  HemisphericLight,
  InternalTexture,
  InternalTextureSource,
  MeshBuilder,
  NullEngine,
  PBRMaterial,
  PointLight,
  RawTexture,
  RenderingGroup,
  Scene,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexBuffer,
} from '@babylonjs/core';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(`${specifier}.js`, context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(root.href)
      && !context.parentURL.includes('/node_modules/')
    ) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return { url: new URL(`${candidate.href}.ts`).href, shortCircuit: true };
      }
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(root.href) && /\.(?:png|jpe?g|webp|svg|css)$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(root.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

let EntityArrayThinInstanceBatch;
let configureBatchFrontToBackRendering;
let DeviceFloatingBoardRuntime;
let createDeviceFloatingBoardEntity;
let normalizeDeviceFloatingBoard;
let createEmptySceneDocument;
let SceneLightingRuntime;
let LightingProbeSampler;
let getLightingGeometrySignature;
let getSceneLightingBakeSignature;
let normalizeSceneLightingConfig;
let normalizeSceneAppearanceConfig;
let SceneShadowRuntime;
let MobileBlobShadowRuntime;

try {
  ({ EntityArrayThinInstanceBatch } = await import('../../src/runtime/babylon/EntityArrayThinInstanceBatch.ts'));
  ({ configureBatchFrontToBackRendering } = await import('../../src/runtime/babylon/thinInstanceMatrixBuilder.ts'));
  ({ DeviceFloatingBoardRuntime } = await import('../../src/runtime/babylon/DeviceFloatingBoardRuntime.ts'));
  ({ createDeviceFloatingBoardEntity, normalizeDeviceFloatingBoard } = await import('../../src/editor/model/deviceFloatingBoard.ts'));
  ({ createEmptySceneDocument } = await import('../../src/editor/model/SceneDocument.ts'));
  ({ SceneLightingRuntime } = await import('../../src/runtime/babylon/SceneLightingRuntime.ts'));
  ({ LightingProbeSampler } = await import('../../src/runtime/babylon/lightingProbes.ts'));
  ({ getLightingGeometrySignature } = await import('../../src/runtime/babylon/lightingRuntimeCapture.ts'));
  ({ getSceneLightingBakeSignature } = await import('../../electron/shared/sceneLightingBakeContract.ts'));
  ({ normalizeSceneLightingConfig, normalizeSceneAppearanceConfig } = await import('../../electron/shared/sceneLightingConfig.ts'));
  ({ SceneShadowRuntime } = await import('../../src/runtime/babylon/SceneShadowRuntime.ts'));
  ({ MobileBlobShadowRuntime } = await import('../../src/runtime/babylon/MobileBlobShadowRuntime.ts'));
} finally {
  hooks.deregister();
}

test('P0-5.1: thinInstanceMatrixBuilder 不再以无效 frontToBackSortCompare 覆盖不透明/alphaTest 排序，保持原生材质分组', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  engine.getCaps().instancedArrays = true;
  const camera = new FreeCamera('cam', new Vector3(0, 4, -10), scene);
  scene.activeCamera = camera;
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  let setRenderingOrderCalls = 0;
  const originalSetRenderingOrder = scene.setRenderingOrder.bind(scene);
  scene.setRenderingOrder = (...args) => {
    setRenderingOrderCalls += 1;
    return originalSetRenderingOrder(...args);
  };

  const source = MeshBuilder.CreateBox('array-src', { size: 1 }, scene);
  source.material = new StandardMaterial('array-mat', scene);
  const batch = EntityArrayThinInstanceBatch.create('array-src', [source], { interactive: true });
  assert.ok(batch);
  t.after(() => batch.dispose());

  // 直接调用保留导出的兼容函数也不得篡改渲染排序
  configureBatchFrontToBackRendering({ mesh: batch.meshes[0] }, true);
  assert.equal(setRenderingOrderCalls, 0, '交互式阵列批次不得调用 setRenderingOrder 覆写为失效的 frontToBackSortCompare');

  // 验证渲染组默认仍按材质 ID 分组（PainterSortCompare）
  const matA = new StandardMaterial('matA', scene);
  const matB = new StandardMaterial('matB', scene);
  const m1 = MeshBuilder.CreateBox('m1', { size: 1 }, scene);
  const m2 = MeshBuilder.CreateBox('m2', { size: 1 }, scene);
  const m3 = MeshBuilder.CreateBox('m3', { size: 1 }, scene);
  m1.material = matB;
  m2.material = matA;
  m3.material = matB;
  scene.render();
  const group = scene._renderingManager._renderingGroups[0];
  assert.ok(group);
  assert.equal(group._opaqueSortCompareFn, RenderingGroup.PainterSortCompare);
  assert.equal(group._alphaTestSortCompareFn, RenderingGroup.PainterSortCompare);
  assert.notEqual(group._opaqueSortCompareFn, RenderingGroup.frontToBackSortCompare);
});

test('P0-5.2: DeviceFloatingBoardRuntime 静止帧跳过全部 GPU 缓冲上传，移动/显隐/扩容时精确增量更新', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera('cam', new Vector3(0, 8, -14), scene);
  camera.setTarget(new Vector3(0, 0, 10));
  scene.activeCamera = camera;
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });

  const makeDevice = (index) => {
    const rootNode = new TransformNode(`agv_${index}`, scene);
    rootNode.position.set((index % 10 - 4.5) * 2, 0, 4 + Math.floor(index / 10) * 2);
    return {
      targetId: `agv_${index}`,
      origin: 'scene',
      assetCode: `AGV-${index}`,
      deviceNo: `AGV-${index}`,
      deviceType: 'agv',
      sourceId: 'default',
      spawnerCode: '',
      root: rootNode,
      meshCount: 2,
      visible: true,
      measureWorldBounds: () => ({
        minimum: new Vector3(rootNode.position.x - 0.5, rootNode.position.y, rootNode.position.z - 0.5),
        maximum: new Vector3(rootNode.position.x + 0.5, rootNode.position.y + 1.0, rootNode.position.z + 0.5),
      }),
    };
  };

  const devices = Array.from({ length: 6 }, (_, i) => makeDevice(i));
  const doc = createEmptySceneDocument('立标脏检测测试');
  const ruleEntity = createDeviceFloatingBoardEntity({ x: 0, y: 0, z: 0 });
  ruleEntity.components.deviceFloatingBoard = normalizeDeviceFloatingBoard({
    deviceType: 'agv',
    displayMode: 'card',
    dataMode: 'mqtt',
    floatHeight: 0.8,
    appearance: 'line',
    appearanceColor: '#00cbe6',
  });
  doc.entities[ruleEntity.id] = ruleEntity;
  doc.entityIds.push(ruleEntity.id);

  const runtime = new DeviceFloatingBoardRuntime(scene, {
    isRuleVisible: () => true,
    listDevices: () => devices,
  });
  t.after(() => runtime.dispose());
  runtime.sync(doc);

  const quadMesh = scene.getMeshByName('device_floating_board_batch');
  const stemMesh = scene.getMeshByName('device_floating_board_stem_batch');
  assert.ok(quadMesh && stemMesh);

  const counters = {
    quadSetBuffer: 0,
    quadUpdated: [],
    stemSetBuffer: 0,
    stemUpdated: [],
  };
  const origQuadSet = quadMesh.thinInstanceSetBuffer.bind(quadMesh);
  const origQuadUpdated = quadMesh.thinInstanceBufferUpdated.bind(quadMesh);
  const origStemSet = stemMesh.thinInstanceSetBuffer.bind(stemMesh);
  const origStemUpdated = stemMesh.thinInstanceBufferUpdated.bind(stemMesh);
  quadMesh.thinInstanceSetBuffer = (...args) => { counters.quadSetBuffer += 1; return origQuadSet(...args); };
  quadMesh.thinInstanceBufferUpdated = (kind) => { counters.quadUpdated.push(kind); return origQuadUpdated(kind); };
  stemMesh.thinInstanceSetBuffer = (...args) => { counters.stemSetBuffer += 1; return origStemSet(...args); };
  stemMesh.thinInstanceBufferUpdated = (kind) => { counters.stemUpdated.push(kind); return origStemUpdated(kind); };

  // 首帧完成一次性完整缓冲绑定（4 + 1）
  runtime.update(1000, false);
  assert.equal(counters.quadSetBuffer, 4);
  assert.equal(counters.stemSetBuffer, 1);
  assert.equal(quadMesh.thinInstanceCount, 6);
  assert.equal(stemMesh.thinInstanceCount, 6);

  // 静止多帧：0 次 setBuffer、0 次 bufferUpdated
  counters.quadSetBuffer = 0;
  counters.quadUpdated.length = 0;
  counters.stemSetBuffer = 0;
  counters.stemUpdated.length = 0;
  for (let frame = 1; frame <= 5; frame += 1) {
    runtime.update(1000 + frame * 16, false);
  }
  assert.equal(counters.quadSetBuffer, 0, '静止帧不得重复 thinInstanceSetBuffer');
  assert.equal(counters.stemSetBuffer, 0, '静止帧引线不得重复 thinInstanceSetBuffer');
  assert.deepEqual(counters.quadUpdated, [], '静止帧不得触发任何卡片 GPU 缓冲上传');
  assert.deepEqual(counters.stemUpdated, [], '静止帧不得触发任何引线 GPU 缓冲上传');

  // 单台设备移动：不重建缓冲（0 setBuffer），仅原地更新受影响的 matrix/boardAnchor（不上传未变的 size/uv）
  devices[0].root.position.x += 2.5;
  runtime.update(1200, false);
  assert.equal(counters.quadSetBuffer, 0, '未扩容移动不得重建卡片 VBO');
  assert.equal(counters.stemSetBuffer, 0, '未扩容移动不得重建引线 VBO');
  assert.deepEqual(counters.quadUpdated.sort(), ['boardAnchor', 'matrix']);
  assert.deepEqual(counters.stemUpdated, ['matrix']);
  assert.ok(Math.abs(quadMesh.thinInstanceGetWorldMatrices()[0].getTranslation().x - devices[0].root.position.x) < 1e-4);

  // 入场隐藏再恢复：正确切换显隐且数量精确还原
  runtime.setModelEntranceHidden(true);
  runtime.update(1216, false);
  assert.equal(quadMesh.isEnabled(), false);
  assert.equal(quadMesh.thinInstanceCount, 0);
  runtime.setModelEntranceHidden(false);
  runtime.update(1232, false);
  assert.equal(quadMesh.isEnabled(), true);
  assert.equal(quadMesh.thinInstanceCount, 6);

  // 扩容至 70 台（超过默认 64 容量）：自动重绑完整缓冲，随后静止帧归零上传
  for (let i = 6; i < 70; i += 1) devices.push(makeDevice(i));
  counters.quadSetBuffer = 0;
  counters.stemSetBuffer = 0;
  runtime.update(1248, false);
  assert.equal(counters.quadSetBuffer, 4, '扩容后应重新绑定卡片缓冲');
  assert.equal(counters.stemSetBuffer, 1, '扩容后应重新绑定引线缓冲');
  assert.equal(quadMesh.thinInstanceCount, 70);
  counters.quadSetBuffer = 0;
  counters.quadUpdated.length = 0;
  counters.stemSetBuffer = 0;
  counters.stemUpdated.length = 0;
  runtime.update(1264, false);
  assert.equal(counters.quadSetBuffer, 0);
  assert.deepEqual(counters.quadUpdated, []);
  assert.deepEqual(counters.stemUpdated, []);
});

test('P0-5.3: createEngine 显式传入 Scene 三项查表加速选项且真实 Scene 生效', () => {
  const source = readFileSync(new URL('../../src/runtime/babylon/createEngine.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('createEngine.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const sceneNewCalls = [];
  function visit(node) {
    if (ts.isNewExpression(node) && node.expression.getText(ast) === 'Scene') {
      sceneNewCalls.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(sceneNewCalls.length, 1, 'createEngine.ts 应存在唯一的 new Scene 调用');
  const optionsArg = sceneNewCalls[0].arguments?.[1];
  assert.ok(optionsArg && ts.isObjectLiteralExpression(optionsArg), 'new Scene 必须显式传入 SceneOptions 对象');
  const props = new Map();
  for (const prop of optionsArg.properties) {
    if (ts.isPropertyAssignment(prop)) {
      props.set(prop.name.getText(ast), prop.initializer.getText(ast));
    }
  }
  assert.equal(props.get('useMaterialMeshMap'), 'true');
  assert.equal(props.get('useClonedMeshMap'), 'true');
  assert.equal(props.get('useGeometryUniqueIdsMap'), 'true');

  // 真实 Babylon 9.12 Scene 实例验证
  const engine = new NullEngine();
  const scene = new Scene(engine, {
    useMaterialMeshMap: true,
    useClonedMeshMap: true,
    useGeometryUniqueIdsMap: true,
  });
  try {
    assert.equal(scene.useMaterialMeshMap, true);
    assert.equal(scene.useClonedMeshMap, true);
    assert.ok(scene._geometriesByUniqueId && typeof scene._geometriesByUniqueId === 'object');
    const mat = new StandardMaterial('fast-dispose-mat', scene);
    for (let i = 0; i < 20; i += 1) {
      const box = MeshBuilder.CreateBox(`b_${i}`, { size: 1 }, scene);
      box.material = mat;
    }
    assert.equal(scene.meshes.length, 20);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('P0-5.4: SceneLightingRuntime 稳态帧消除矩阵强算/灯光哈希/策略字符串拼接，并严守全部失效与过滤语义', async (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  new ArcRotateCamera('cam', 0, 1, 12, Vector3.Zero(), scene);
  const hemi = new HemisphericLight('ambient', Vector3.Up(), scene);
  hemi.intensity = 0.7;
  const lightParent = new TransformNode('light-parent', scene);
  const point = new PointLight('pt', new Vector3(1, 3, 0), scene);
  point.parent = lightParent;

  const doc = {
    name: 'p0-lighting-hotpath',
    sceneSettings: {
      environment: null,
      skybox: null,
      appearance: normalizeSceneAppearanceConfig(undefined),
      lighting: normalizeSceneLightingConfig({
        bake: { enabled: true, quality: 'preview', atlasSize: 1024, texelsPerMeter: 8, probeSpacing: 4, maxTextureMiB: 16 },
      }),
    },
    entities: {},
    entityIds: [],
  };
  const makeEntity = (id, mobility) => ({
    id,
    name: id,
    parentId: null,
    childrenIds: [],
    components: {
      meshRenderer: { type: 'box' },
      lighting: { mobility },
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    },
  });
  const staticEntity = makeEntity('fixed-1', 'static');
  const dynamicEntity = makeEntity('moving-1', 'dynamic');
  doc.entities = { [staticEntity.id]: staticEntity, [dynamicEntity.id]: dynamicEntity };
  doc.entityIds = [staticEntity.id, dynamicEntity.id];

  const staticParent = new TransformNode('static-parent', scene);
  const fixed = MeshBuilder.CreateBox('fixed', { size: 1 }, scene);
  fixed.parent = staticParent;
  fixed.material = new StandardMaterial('fixed-mat', scene);
  const moving = MeshBuilder.CreateBox('moving', { size: 1 }, scene);
  moving.position.x = 3;
  moving.material = new StandardMaterial('moving-mat', scene);
  point.includedOnlyMeshes = [fixed];

  let fixedMatrixGetterCalls = 0;
  const sources = [
    {
      mesh: fixed,
      entry: {
        key: 'fixed-1/$mesh',
        entityId: 'fixed-1',
        nodeKey: '$mesh',
        name: 'fixed',
        mobility: 'static',
        reason: 'test',
        castShadows: true,
        receiveShadows: true,
        bakeIndirect: true,
        parentDynamic: false,
      },
      getWorldMatrix: () => {
        fixedMatrixGetterCalls += 1;
        return fixed.computeWorldMatrix(true);
      },
    },
    {
      mesh: moving,
      entry: {
        key: 'moving-1/$mesh',
        entityId: 'moving-1',
        nodeKey: '$mesh',
        name: 'moving',
        mobility: 'dynamic',
        reason: 'test',
        castShadows: true,
        receiveShadows: true,
        bakeIndirect: false,
        parentDynamic: false,
      },
      getWorldMatrix: () => moving.computeWorldMatrix(true),
    },
  ];
  const geometry = {
    version: 1,
    positions: Array.from(fixed.getVerticesData(VertexBuffer.PositionKind)),
    normals: Array.from(fixed.getVerticesData(VertexBuffer.NormalKind)),
    indices: Array.from(fixed.getIndices()),
    uvs: Array.from(fixed.getVerticesData(VertexBuffer.UVKind)),
    bakeUvs: Array.from(fixed.getVerticesData(VertexBuffer.UVKind)),
  };

  const runtime = new SceneLightingRuntime(scene, {
    getSources: () => sources,
    setShadowRoles: () => {},
    pushLog: () => {},
    classificationCoalesceMinMs: 0,
    loadResources: async () => {
      const texture = new RawTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene, false, false);
      texture.gammaSpace = false;
      return {
        geometries: new Map([['geometry', geometry]]),
        textures: new Map([['lightmap', texture]]),
        probes: new LightingProbeSampler({
          version: 1,
          encoding: 'ambient-cube',
          spacing: 4,
          probes: [{ position: [3, 1, 0], irradiance: Array(18).fill(0.3) }],
        }),
        dispose() {
          texture.dispose();
        },
      };
    },
  });
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  runtime.sync(doc);
  const makeSnapshot = () => ({
    version: 1,
    signature: getSceneLightingBakeSignature(doc),
    geometrySignature: getLightingGeometrySignature(sources),
    createdAt: new Date().toISOString(),
    engineVersion: 'test',
    probeAssetId: 'probes',
    assets: [
      { id: 'geometry', kind: 'geometry', url: 'memory://geometry', byteLength: 1 },
      { id: 'lightmap', kind: 'lightmap', url: 'memory://lightmap', byteLength: 1, rgbmRange: 1 },
      { id: 'probes', kind: 'probes', url: 'memory://probes', byteLength: 1 },
    ],
    surfaces: [{ key: 'fixed-1/$mesh/primitive:0', entityId: 'fixed-1', nodeKey: '$mesh', geometryAssetId: 'geometry', lightmapAssetId: 'lightmap' }],
    statistics: { meshCount: 1, triangleCount: 12, atlasCount: 1, probeCount: 1, textureBytes: 4, durationMs: 1 },
  });
  await runtime.applySnapshot(makeSnapshot());

  // 稳态帧：统计静态网格 computeWorldMatrix(true)、source.getWorldMatrix、灯光父节点 computeWorldMatrix(true) 及代理策略更新次数
  let fixedForceMatrixCalls = 0;
  let lightParentForceMatrixCalls = 0;
  let policyUpdateCalls = 0;
  const origFixedCompute = fixed.computeWorldMatrix.bind(fixed);
  const origLightParentCompute = lightParent.computeWorldMatrix.bind(lightParent);
  const origUpdatePolicies = runtime.updateProxyLightPolicies.bind(runtime);
  fixed.computeWorldMatrix = (force, cam) => {
    if (force) fixedForceMatrixCalls += 1;
    return origFixedCompute(force, cam);
  };
  lightParent.computeWorldMatrix = (force, cam) => {
    if (force) lightParentForceMatrixCalls += 1;
    return origLightParentCompute(force, cam);
  };
  runtime.updateProxyLightPolicies = () => {
    policyUpdateCalls += 1;
    return origUpdatePolicies();
  };

  fixedMatrixGetterCalls = 0;
  for (let frame = 0; frame < 5; frame += 1) {
    scene.onBeforeRenderObservable.notifyObservers(scene);
  }
  assert.equal(runtime.getError(), null);
  assert.equal(fixedForceMatrixCalls, 0, '静止静态网格不得每帧强算 computeWorldMatrix(true)');
  assert.equal(fixedMatrixGetterCalls, 0, '静止已同步静态网格不得每帧重复调用 getWorldMatrix');
  assert.equal(lightParentForceMatrixCalls, 0, '静止灯光父节点不得每帧强算 computeWorldMatrix(true)');
  assert.equal(policyUpdateCalls, 0, '灯光过滤未变化时稳态帧不得触发 updateProxyLightPolicies');

  // 原地修改 includedOnlyMeshes：零分配比对必须立即检出并触发策略更新
  point.includedOnlyMeshes.push(moving);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(policyUpdateCalls, 1, '原地 push includedOnlyMeshes 必须当帧检出');
  const [proxy] = runtime.getSelectionMeshes('fixed-1');
  assert.ok(proxy && point.canAffectMesh(proxy));

  // 修改灯光父节点位置：零分配灯光快照必须立即检出并触发 GI 失效
  lightParent.position.x = 5;
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.match(runtime.getError() ?? '', /灯光或环境照明发生变化/);

  // 恢复灯光并重绑，验证静态祖先位移仍即时失效
  lightParent.position.x = 0;
  lightParent.computeWorldMatrix(true);
  await runtime.applySnapshot(makeSnapshot());
  assert.equal(runtime.getError(), null);
  staticParent.position.z = 2;
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.match(runtime.getError() ?? '', /静态对象.*姿态/);
});

test('P0-5.5A: SceneShadowRuntime 对 CSM 在 hybrid 模式下安全管理原生 freezeShadowCastersBoundingInfo 且零阴影裁切', (t) => {
  const engine = new NullEngine({ renderWidth: 640, renderHeight: 360 });
  engine._features.supportCSM = true;
  engine._features.supportShadowSamplers = true;
  engine.createDepthStencilTexture = () => new InternalTexture(engine, InternalTextureSource.DepthStencil);
  const scene = new Scene(engine);
  const camera = new FreeCamera('csm-cam', new Vector3(0, 12, -20), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  const runtime = new SceneShadowRuntime(scene);
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  const floor = MeshBuilder.CreateGround('csm-floor', { width: 20, height: 20 }, scene);
  const rack = MeshBuilder.CreateBox('csm-rack', { size: 2 }, scene);
  rack.position.set(0, 1, 0);
  const agv = MeshBuilder.CreateBox('csm-agv', { size: 1 }, scene);
  agv.position.set(2, 0.5, 2);
  const mat = new PBRMaterial('csm-mat', scene);
  floor.material = rack.material = agv.material = mat;

  const sun = new DirectionalLight('csm-sun', new Vector3(-1, -2, 1), scene);
  const staticRole = { mobility: 'static', castShadows: true, receiveShadows: true };
  const dynamicRole = { mobility: 'dynamic', castShadows: true, receiveShadows: true };
  runtime.setHybridMeshRoles(new Map([[floor, staticRole], [rack, staticRole], [agv, dynamicRole]]));
  runtime.applySettings({
    enabled: true,
    mode: 'hybrid',
    quality: 'quality',
    darkness: 0.25,
    catcherEnabled: false,
    sunAzimuthDegrees: 56,
    sunElevationDegrees: 63,
    sunIntensity: 1.5,
    distanceMeters: 120,
    bias: 0.002,
    normalBias: 0.03,
    fillIntensity: 0.2,
    iblIntensityMax: 0.45,
  });
  runtime.setManagedLight(sun);

  const generator = sun.getShadowGenerator(camera);
  assert.ok(generator instanceof CascadedShadowGenerator);

  // 首帧进入冻结并移除每帧全量扫描 observer
  scene.render();
  assert.equal(generator.freezeShadowCastersBoundingInfo, true, 'hybrid CSM 稳态下应启用原生 freezeShadowCastersBoundingInfo');

  let recomputeCalls = 0;
  const origCompute = generator._computeShadowCastersBoundingInfo.bind(generator);
  generator._computeShadowCastersBoundingInfo = () => {
    recomputeCalls += 1;
    return origCompute();
  };

  // 动态 AGV 在现有静态厂房外框 [-10..10] 内移动：0 次全表 _computeShadowCastersBoundingInfo 重算
  for (let x = -4; x <= 4; x += 2) {
    agv.position.x = x;
    scene.render();
  }
  assert.equal(recomputeCalls, 0, '动态物体位于已冻结外框内移动时不得全表重算投射体包围盒');

  // 动态 AGV 移出已冻结外框（x = 35）：立即自动刷新包围盒，绝不裁切阴影
  agv.position.x = 35;
  scene.render();
  assert.ok(recomputeCalls >= 1, '动态物体越出已冻结外框时必须自动刷新 CSM 包围盒');
  assert.ok(generator.shadowCastersBoundingInfo.maximum.x >= 35.4, '刷新后的 CSM 外框必须覆盖移动后的动态投射体');

  // 静态物体移出外框：同样即时刷新
  const beforeStaticMove = recomputeCalls;
  rack.position.z = 40;
  scene.render();
  assert.ok(recomputeCalls > beforeStaticMove, '静态物体位移必须触发 CSM 外框刷新');
  assert.ok(generator.shadowCastersBoundingInfo.maximum.z >= 40.9);

  // 切回无动静分类的 realtime 模式：安全解冻，不盲目冻结未知运动集合
  runtime.applySettings({
    enabled: true,
    mode: 'realtime',
    quality: 'quality',
    darkness: 0.25,
    catcherEnabled: false,
    sunAzimuthDegrees: 56,
    sunElevationDegrees: 63,
    sunIntensity: 1.5,
    distanceMeters: 120,
    bias: 0.002,
    normalBias: 0.03,
    fillIntensity: 0.2,
    iblIntensityMax: 0.45,
  });
  scene.render();
  const realtimeGenerator = sun.getShadowGenerator(camera);
  assert.ok(realtimeGenerator instanceof CascadedShadowGenerator);
  assert.equal(realtimeGenerator.freezeShadowCastersBoundingInfo, false, '非 hybrid 未知动静模式必须保持未冻结防止裁切');
});

test('P0-5.5B: MobileBlobShadowRuntime ThinInstance 单批次合批、静止零强算零上传与多设备所有权隔离', (t) => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const runtime = new MobileBlobShadowRuntime(scene);
  t.after(() => {
    runtime.dispose();
    scene.dispose();
    engine.dispose();
  });

  const makeAgv = (index) => {
    const agvRoot = new TransformNode(`agv_root_${index}`, scene);
    agvRoot.position.set(index * 3, 0, index * 2);
    const agvBody = MeshBuilder.CreateBox(`agv_body_${index}`, { width: 1.2, height: 0.4, depth: 1.8 }, scene);
    agvBody.parent = agvRoot;
    agvBody.position.y = 0.2;
    return {
      root: agvRoot,
      contentRoot: agvRoot,
      meshes: [agvBody],
      rgvCapable: false,
      stackerCapable: false,
      telemetryBinding: { deviceType: 'agv' },
      entitySnapshot: null,
    };
  };

  const models = Array.from({ length: 10 }, (_, i) => makeAgv(i));
  const meshesBefore = scene.meshes.length;
  runtime.sync(true, () => models);

  // 10 台 AGV 合并为 1 个共享几何/材质 ThinInstance 网格（1 DrawCall）
  assert.equal(runtime.getActiveBlobCount(), 10);
  assert.equal(scene.meshes.length, meshesBefore + 1, '10 台移动设备底盘软影必须合并为单个 ThinInstance 载体 Mesh');
  const batchMesh = scene.getMeshByName('__MobileBlobShadow');
  assert.ok(batchMesh);
  assert.equal(batchMesh.thinInstanceCount, 10);

  // 监控每台 AGV 的 computeWorldMatrix(true) 与载体 GPU 上传
  let forceWorldMatrixCalls = 0;
  for (const m of models) {
    const orig = m.root.computeWorldMatrix.bind(m.root);
    m.root.computeWorldMatrix = (force, cam) => {
      if (force) forceWorldMatrixCalls += 1;
      return orig(force, cam);
    };
  }
  let setBufferCalls = 0;
  let updatedCalls = 0;
  const origSetBuf = batchMesh.thinInstanceSetBuffer.bind(batchMesh);
  const origBufUpd = batchMesh.thinInstanceBufferUpdated.bind(batchMesh);
  batchMesh.thinInstanceSetBuffer = (...args) => { setBufferCalls += 1; return origSetBuf(...args); };
  batchMesh.thinInstanceBufferUpdated = (kind) => { updatedCalls += 1; return origBufUpd(kind); };

  // 静止 5 帧：0 次 computeWorldMatrix(true)，0 次 GPU 缓冲上传
  for (let frame = 0; frame < 5; frame += 1) {
    scene.onBeforeRenderObservable.notifyObservers(scene);
  }
  assert.equal(forceWorldMatrixCalls, 0, '静止设备不得每帧调用 root.computeWorldMatrix(true)');
  assert.equal(setBufferCalls, 0, '静止帧不得调用 thinInstanceSetBuffer');
  assert.equal(updatedCalls, 0, '静止帧不得调用 thinInstanceBufferUpdated');

  // 仅移动第 3 台 AGV：仅该台重算矩阵，且仅触发 1 次原地 bufferUpdated（0 次 setBuffer）
  models[3].root.position.set(25, 0, -12);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(forceWorldMatrixCalls, 1, '仅移动的 1 台设备应重算世界矩阵');
  assert.equal(setBufferCalls, 0, '移动设备不得重建 VBO');
  assert.equal(updatedCalls, 1, '移动后应原地更新 ThinInstance 缓冲');
  const pos3 = batchMesh.thinInstanceGetWorldMatrices()[3].getTranslation();
  assert.ok(Math.abs(pos3.x - 25) < 1e-4 && Math.abs(pos3.z - (-12)) < 1e-4);

  // 单台隐藏与单台移除：其余设备显隐与位置完全隔离
  models[0].root.setEnabled(false);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(runtime.getActiveBlobCount(), 9);
  assert.equal(batchMesh.thinInstanceCount, 9);
  // 移除最后 1 台并扩容新增 12 台（触发容量 16 -> 32）
  const removed = models.pop();
  removed.root.dispose();
  for (let i = 10; i < 22; i += 1) models.push(makeAgv(i));
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(runtime.getActiveBlobCount(), 20);
  assert.equal(batchMesh.thinInstanceCount, 20);
  assert.equal(setBufferCalls, 1, '超过初始 16 容量扩容时应仅重绑 1 次完整缓冲');

  // 关闭时彻底释放载体 Mesh、材质、纹理与观察者
  runtime.sync(false, () => models);
  assert.equal(runtime.getActiveBlobCount(), 0);
  assert.equal(scene.getMeshByName('__MobileBlobShadow'), null);
  assert.equal(scene.getMaterialByName('__MobileBlobShadowMaterial'), null);
});
