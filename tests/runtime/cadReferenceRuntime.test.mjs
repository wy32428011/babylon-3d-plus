import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

let output, modules;
async function getModules() {
  if (modules) return modules;
  // 与就绪测试共用预编译真实模块的方式，避免巨型模块图的 SSR 按需加载超时。
  output = await mkdtemp(path.resolve('node_modules/.cad-runtime-'));
  await build({ configFile: false, logLevel: 'error', ssr: { noExternal: ['@linkiez/dxf-renew', /^lodash\//] },
    build: { ssr: true, outDir: output, rollupOptions: { input: {
      runtime: 'src/runtime/babylon/scene-runtime/SceneCadReferenceController.ts',
      status: 'src/editor/cad/cadReferenceLoadStatus.ts',
      bounds: 'src/runtime/babylon/scene-runtime/SceneWorldBoundsController.ts',
      engine: 'src/runtime/babylon/createEngine.ts',
      cameraController: 'src/runtime/babylon/ArcRotateCameraViewController.ts',
      cameraStandard: 'src/runtime/babylon/cameraControlStandard.ts',
      store: 'src/editor/store/editorStore.ts',
      sceneDoc: 'src/editor/model/SceneDocument.ts',
    }, output: { entryFileNames: '[name].mjs' } } } });
  const [runtime, status, bounds, engine, cameraController, cameraStandard, store, sceneDoc, core] = await Promise.all([
    import(pathToFileURL(path.join(output, 'runtime.mjs')).href),
    import(pathToFileURL(path.join(output, 'status.mjs')).href),
    import(pathToFileURL(path.join(output, 'bounds.mjs')).href),
    import(pathToFileURL(path.join(output, 'engine.mjs')).href),
    import(pathToFileURL(path.join(output, 'cameraController.mjs')).href),
    import(pathToFileURL(path.join(output, 'cameraStandard.mjs')).href),
    import(pathToFileURL(path.join(output, 'store.mjs')).href),
    import(pathToFileURL(path.join(output, 'sceneDoc.mjs')).href),
    import('@babylonjs/core'),
  ]);
  return modules = {
    ...runtime,
    ...status,
    ...bounds,
    ...engine,
    ...cameraController,
    ...cameraStandard,
    ...store,
    ...sceneDoc,
    ...core,
  };
}
function fixture(m, id) {
  const engine = new m.NullEngine(), scene = new m.Scene(engine);
  new m.FreeCamera('camera', new m.Vector3(0, 4, -4), scene);
  const entry = { sourceUrl: 'cad://fixture', unitScaleToMeters: 1, root: new m.TransformNode(id, scene), lineMeshes: [], loadToken: 1, lineColor: '#00ffff', opacity: 0.8, geometryReady: false, cancelLoad: null, abortController: new AbortController(), unregisterCancellation() {} };
  // 直接构造拥有 CAD 生命周期的真实领域对象，夹具只注入它声明的协作能力。
  const context = { scene, pushLog() {} };
  const runtime = { assets: { modelLoadSequence: 0 }, transforms: { clearEntityArrayPreviewIfSource() {}, refreshGroupTransformPreviewTargets() {} },
    presentation: { applyTransform() {}, readColor: value => m.Color3.FromHexString(value) }, document: { context, isEntityVisible: () => true } };
  runtime.cad = new m.SceneCadReferenceController(context, runtime);
  runtime.bounds = new m.SceneWorldBoundsController(context, {});
  Object.assign(runtime.cad, { cadReferences: new Map([[id, entry]]), applyCadReferenceInteractivity() {} });
  Object.assign(runtime.transforms, { clearEntityArrayPreviewIfSource() {}, refreshGroupTransformPreviewTargets() {} });
  return { engine, scene, entry, runtime };
}
function geometry() {
  const positions = new Float32Array([1000, 0, 0, 1001, 0, 1]), counts = new Uint32Array([2]);
  const matrix = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, -1000,0.01,0,1]);
  return { layers: ['A', 'B'].map((name, index) => ({ name, positions, polylinePointCounts: counts, instanceMatrices: index === 0 ? matrix : Float32Array.from(matrix, (value, offset) => offset === 12 ? -990 : value), instanceCount: 1, entityCount: 1, polylineCount: 1, pointCount: 2, isChunk: true, geometryKey: 'shared-prototype:0' })) };
}

test('流式 CAD 合并全部显示组矩阵，GPU 属性不覆盖，首帧后就绪且删除释放几何', async () => {
  const m = await getModules(), f = fixture(m, 'cad-shared');
  try {
    const load = f.runtime.cad.applyCadReferenceGeometry('cad-shared', f.entry, geometry());
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(f.entry.lineMeshes.length, 1);
    assert.equal(f.entry.lineMeshes[0].thinInstanceCount, 2);
    assert.equal(f.entry.geometryReady, false);
    assert.equal(m.getCadReferenceLoadStatus('cad-shared').state, 'rendering');
    assert.deepEqual(Array.from(f.entry.lineMeshes[0].getVertexBuffer('world3').getFloatData(2)), [-1000, 0.009999999776482582, 0, 1, -990, 0.009999999776482582, 0, 1]);
    const buffer = f.entry.lineMeshes[0].getVerticesData(m.VertexBuffer.PositionKind);
    assert.equal(buffer.length, 6);
    const frames = setInterval(() => f.scene.render(), 5);
    try { await load; } finally { clearInterval(frames); }
    assert.equal(f.entry.geometryReady, true);
    assert.equal(m.getCadReferenceLoadStatus('cad-shared').state, 'ready');
    const bounds = f.runtime.bounds.getCadReferenceWorldBounds(f.entry);
    assert.equal(bounds.minimum.x, 0, 'CAD 聚焦必须包含实例平移，不能使用原型坐标');
    assert.equal(bounds.maximum.x, 11);
    assert.equal(bounds.maximum.z, 1);
    f.runtime.cad.disposeCadReference('cad-shared', f.entry);
    assert.equal(f.scene.meshes.length, 0);
    assert.equal(f.scene.geometries.length, 0);
    assert.equal(m.getCadReferenceLoadStatus('cad-shared'), null);
  } finally { f.scene.dispose(); f.engine.dispose(); }
});

test('CAD 构建取消可解除暂停的 RAF，过期任务不得挂回场景', async () => {
  const m = await getModules(), f = fixture(m, 'cad-canceled');
  const previousRaf = globalThis.requestAnimationFrame, previousCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1; globalThis.cancelAnimationFrame = () => {};
  try {
    const load = f.runtime.cad.applyCadReferenceGeometry('cad-canceled', f.entry, geometry());
    f.runtime.cad.disposeCadReference('cad-canceled', f.entry);
    await assert.rejects(load, error => error.name === 'AbortError');
    assert.equal(f.scene.meshes.length, 0);
    assert.equal(f.runtime.cad.cadReferences.size, 0);
    assert.equal(f.entry.geometryReady, false);
  } finally { globalThis.requestAnimationFrame = previousRaf; globalThis.cancelAnimationFrame = previousCancel; f.scene.dispose(); f.engine.dispose(); }
});

test('重开 CAD 取消后编辑其它实体不能自动重启后台解析', async () => {
  const m = await getModules(), f = fixture(m, 'cad-reopen');
  const id = 'cad-reopen';
  f.runtime.cad.cadReferences.clear();
  Object.assign(f.runtime.assets, { modelLoadSequence: 0 });
  Object.assign(f.runtime.document.context, { pushLog() {} });
  Object.assign(f.runtime.presentation, { applyTransform() {} });
  Object.assign(f.runtime.cad, { applyCadReferenceStyle() {} });
  let starts = 0, rejectLoad;
  const logs = []; f.runtime.cad.context.pushLog = message => logs.push(message);
  f.runtime.cad.loadCadReferenceGeometry = () => { starts++; return new Promise((_resolve, reject) => { rejectLoad = reject; }); };
  const entity = { id, components: { transform: {}, cadReference: { sourceUrl: 'cad://fixture', unitScaleToMeters: 1, lineColor: '#00ffff', opacity: 0.8 } } };
  try {
    f.runtime.cad.syncCadReferenceEntity(entity);
    assert.equal(starts, 1);
    m.cancelCadReferenceLoad(id);
    assert.equal(f.runtime.cad.cadReferences.has(id), true, '取消保留终止记录');
    assert.equal(m.getCadReferenceLoadStatus(id).state, 'canceled');
    const abort = new Error('已取消'); abort.name = 'AbortError'; rejectLoad(abort);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(m.getCadReferenceLoadStatus(id).state, 'canceled', '后台异步拒绝不得覆盖取消终态');
    assert.deepEqual(logs, [], '取消不能被记录为加载失败');
    f.runtime.cad.syncCadReferenceEntity(entity);
    assert.equal(starts, 1, '后续 sync 不能重新启动 1.46GB 解析');
    f.runtime.cad.disposeCadReference(id, f.runtime.cad.cadReferences.get(id));
  } finally { f.scene.dispose(); f.engine.dispose(); }
});

test('超过 65,535 顶点的 CAD 批次自动使用 Uint32Array 索引，避免 16-bit 回绕', async () => {
  const m = await getModules(), f = fixture(m, 'cad-u32');
  try {
    const largeVertexCount = 66_000;
    const largePositions = new Float32Array(largeVertexCount * 3);
    for (let index = 0; index < largeVertexCount; index += 1) {
      largePositions[index * 3] = index * 0.1;
      largePositions[index * 3 + 1] = 0.01;
      largePositions[index * 3 + 2] = 0;
    }
    const largeMesh = f.runtime.cad.createCadReferenceLineBatch(
      'cad-u32',
      f.entry,
      'LARGE',
      0,
      largePositions,
      new Uint32Array([largeVertexCount]),
    );
    assert.ok(largeMesh);
    const largeIndices = largeMesh.getIndices();
    assert.ok(largeIndices instanceof Uint32Array, '超 65,535 顶点的批次必须使用 Uint32Array');
    assert.equal(largeIndices.length, (largeVertexCount - 1) * 2);
    assert.equal(largeIndices[0], 0);
    assert.equal(largeIndices[largeIndices.length - 1], largeVertexCount - 1);

    const smallPositions = new Float32Array([0, 0.01, 0, 1, 0.01, 0]);
    const smallMesh = f.runtime.cad.createCadReferenceLineBatch(
      'cad-u32',
      f.entry,
      'SMALL',
      1,
      smallPositions,
      new Uint32Array([2]),
    );
    assert.ok(smallMesh);
    assert.ok(smallMesh.getIndices() instanceof Uint16Array, '常规批次继续使用紧凑 Uint16Array');

    const emptyMesh = f.runtime.cad.createCadReferenceLineBatch(
      'cad-u32',
      f.entry,
      'EMPTY',
      2,
      new Float32Array([0, 0.01, 0]),
      new Uint32Array([1]),
    );
    assert.equal(emptyMesh, null, '零线段批次不创建空 LinesMesh');
  } finally { f.scene.dispose(); f.engine.dispose(); }
});

test('thinInstance LinesMesh 首帧前同步 color uniform，且纯黑图层在深色视口回退可见默认色', async () => {
  const m = await getModules(), f = fixture(m, 'cad-style');
  f.entry.lineColor = '#35d6ff';
  f.entry.opacity = 0.72;
  try {
    const positions = new Float32Array([0, 0.01, 0, 10, 0.01, 0]);
    const counts = new Uint32Array([2]);
    const matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const darkMesh = f.runtime.cad.createCadReferenceLineBatch('cad-style', f.entry, 'DARK', 0, positions, counts, matrix);
    const blueMesh = f.runtime.cad.createCadReferenceLineBatch('cad-style', f.entry, 'BLUE', 1, positions, counts, matrix);
    const whiteMesh = f.runtime.cad.createCadReferenceLineBatch('cad-style', f.entry, 'WHITE', 2, positions, counts, matrix);
    f.entry.layerColors = new Map([
      ['DARK', '#000000'],
      ['BLUE', '#0000ff'],
      ['WHITE', '#ffffff'],
    ]);

    f.runtime.cad.applyCadReferenceLineMeshStyle(f.entry);

    const defaultColor = m.Color3.FromHexString('#35d6ff');
    assert.ok(darkMesh.color.equalsWithEpsilon(defaultColor, 1e-4), '纯黑图层应回退默认可见线色');
    assert.ok(blueMesh.color.equalsWithEpsilon(m.Color3.FromHexString('#0000ff'), 1e-4), '标准 ACI 蓝色应保留原色');
    assert.ok(whiteMesh.color.equalsWithEpsilon(m.Color3.FromHexString('#ffffff'), 1e-4), '亮色图层应保留原色');

    const uniformColor = whiteMesh.material._colors4?.color;
    assert.ok(uniformColor, 'thinInstance LinesMesh 渲染前必须已同步 ShaderMaterial color uniform');
    assert.ok(Math.abs(uniformColor.r - 1) < 1e-4 && Math.abs(uniformColor.a - 0.72) < 1e-4);

    f.entry.lineColor = '#101010';
    f.runtime.cad.applyCadReferenceLineMeshStyle(f.entry);
    assert.ok(
      darkMesh.color.equalsWithEpsilon(m.Color3.FromHexString('#101010'), 1e-4),
      '用户手动覆盖线色时必须尊重自定义颜色',
    );
  } finally { f.scene.dispose(); f.engine.dispose(); }
});

test('存在极端离群图元时 CAD 世界包围盒优先按 contentBounds 经根节点变换计算', async () => {
  const m = await getModules(), f = fixture(m, 'cad-outliers');
  try {
    const positions = new Float32Array([
      -5409.14, 0.01, -3820.49, 5409.14, 0.01, 3820.49,
      76970.34, 0.01, 25087.81, 76971.34, 0.01, 25087.81,
    ]);
    const counts = new Uint32Array([2, 2]);
    const contentBounds = {
      min: { x: -5409.14, y: 0.01, z: -3820.49 },
      max: { x: 5409.14, y: 0.01, z: 3820.49 },
      size: { x: 10818.28, y: 0, z: 7640.98 },
      center: { x: 0, y: 0.01, z: 0 },
    };
    const load = f.runtime.cad.applyCadReferenceGeometry('cad-outliers', f.entry, {
      layers: [{ name: 'MAIN', positions, polylinePointCounts: counts, entityCount: 2, polylineCount: 2, pointCount: 4 }],
      contentBounds,
    });
    const frames = setInterval(() => f.scene.render(), 5);
    try { await load; } finally { clearInterval(frames); }

    f.entry.root.position.set(100, 0, -50);
    const bounds = f.runtime.bounds.getCadReferenceWorldBounds(f.entry);
    assert.ok(Math.abs(bounds.minimum.x - (-5309.14)) < 1e-2);
    assert.ok(Math.abs(bounds.maximum.x - 5509.14) < 1e-2);
    assert.ok(Math.abs(bounds.minimum.z - (-3870.49)) < 1e-2);
    assert.ok(Math.abs(bounds.maximum.z - 3770.49) < 1e-2);
  } finally { f.scene.dispose(); f.engine.dispose(); }
});

test('多公里级 CAD 聚焦自动抬升 maxZ、upperRadiusLimit 与自由透视俯视角，同时保留标准视角硬锁', async () => {
  const m = await getModules();
  const engine = new m.NullEngine({ renderWidth: 1280, renderHeight: 720, textureSize: 256, deterministicLockstep: false, lockstepMaxSteps: 4 });
  const scene = new m.Scene(engine);
  const camera = new m.ArcRotateCamera('camera', m.EDITOR_CAMERA_DEFAULT_ALPHA, m.EDITOR_CAMERA_DEFAULT_BETA, m.EDITOR_CAMERA_DEFAULT_RADIUS, m.Vector3.Zero(), scene);
  camera.maxZ = 12_000;
  camera.upperRadiusLimit = 12_000;
  scene.activeCamera = camera;
  const controller = new m.ArcRotateCameraViewController(camera, engine, scene);
  const hugeCadBounds = {
    center: { x: 0, y: 0.01, z: 0 },
    radiusMeters: Math.hypot(10_818.28, 7_640.97) / 2,
  };
  try {
    m.focusArcRotateCameraViewOnBounds(controller, camera, engine, hugeCadBounds, {
      animate: false,
      maxRadiusMeters: Number.POSITIVE_INFINITY,
      useModelFocusAngle: false,
      maxOrbitBetaRadians: m.resolveDigitalTwinCameraFocusBeta(),
      ensureBoundsVisible: true,
    });
    assert.equal(controller.getNavigationMode(), 'orbit');
    assert.ok(camera.radius > 15_000, '10.8 km CAD 必须拉远到完整取景距离');
    assert.ok(camera.upperRadiusLimit >= camera.radius, 'upperRadiusLimit 必须同步放宽');
    assert.ok(camera.maxZ >= camera.radius + hugeCadBounds.radiusMeters, 'maxZ 必须覆盖 CAD 最远角点');
    assert.ok(
      Math.abs(camera.beta - m.resolveDigitalTwinCameraFocusBeta()) < 1e-6,
      '自由透视下默认低仰角应自动抬升至 45° 清晰俯视角',
    );

    controller.setCameraOrientation('top', { animate: false });
    const lockedBeta = camera.beta;
    m.focusArcRotateCameraViewOnBounds(controller, camera, engine, hugeCadBounds, {
      animate: false,
      maxRadiusMeters: Number.POSITIVE_INFINITY,
      useModelFocusAngle: false,
      maxOrbitBetaRadians: m.resolveDigitalTwinCameraFocusBeta(),
      ensureBoundsVisible: true,
    });
    assert.equal(controller.getNavigationMode(), 'standard', '标准视角锁定中聚焦 CAD 不得解锁');
    assert.equal(camera.beta, lockedBeta);
  } finally {
    controller.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test('普通 CAD 导入就绪后自动触发选中实体场景聚焦请求', async () => {
  const m = await getModules();
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const sourceUrl = 'editor-asset://local/regular-auto-focus.dxf';
  const dxf = [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '50000', '21', '30000',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
  let unsubscribe = () => {};
  try {
    m.useEditorStore.setState({
      scene: m.createEmptySceneDocument('普通CAD自动聚焦'),
      runtimeMode: 'edit',
      history: { undoStack: [], redoStack: [] },
      hierarchySelectionIds: [],
      cadImportProgress: null,
      sceneFocusRequest: null,
      logs: [],
    });
    globalThis.window = {
      editorApi: {
        importCadFile: async () => ({
          canceled: false,
          filePath: 'C:/example/regular-auto-focus.dxf',
          sourceUrl,
          fileSizeBytes: Buffer.byteLength(dxf, 'utf8'),
        }),
      },
    };
    globalThis.fetch = async (url) => {
      assert.equal(url, sourceUrl);
      return new Response(dxf);
    };

    let published = false;
    unsubscribe = m.useEditorStore.subscribe((state) => {
      if (published) return;
      const cadEntity = Object.values(state.scene.entities).find(
        (entity) => entity.components.cadReference?.sourceUrl === sourceUrl,
      );
      if (!cadEntity) return;
      published = true;
      m.publishCadReferenceLoadStatus({
        entityId: cadEntity.id,
        sourceUrl,
        state: 'ready',
        percent: 100,
        detail: 'CAD 参考图已显示。',
      });
    });

    await m.useEditorStore.getState().importCadReference();

    const after = m.useEditorStore.getState();
    const imported = Object.values(after.scene.entities).find(
      (entity) => entity.components.cadReference?.sourceUrl === sourceUrl,
    );
    assert.ok(imported, '应创建普通 CAD 实体');
    assert.equal(after.scene.selectedEntityId, imported.id);
    assert.deepEqual(
      after.sceneFocusRequest?.entityIds,
      [imported.id],
      '普通 CAD 导入完成后应自动触发场景聚焦',
    );
  } finally {
    unsubscribe();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test.after(async () => {
  if (!output) return;
  assert.equal(path.dirname(output), path.resolve('node_modules'));
  assert.ok(path.basename(output).startsWith('.cad-runtime-'));
  await rm(output, { recursive: true, force: true });
});
