import assert from 'node:assert/strict';
import test from 'node:test';

import { Color3, Material, Matrix, Mesh, MeshBuilder, NullEngine, Scene, StandardMaterial, TransformNode, Vector3 } from '@babylonjs/core';

import { LocatorFetchRuntime, type FetchContainerRecord } from '../../src/runtime/babylon/LocatorFetchRuntime';
import { createFetchInventoryRequest, parseFetchInventoryResponse } from '../../src/runtime/babylon/scene-runtime/SceneLocatorFetchController';
import type { LocatorRuntimeEntry } from '../../src/runtime/babylon/SceneRuntime';
import type { LocatorComponent, ModelGeneratorComponent, ModelGeneratorTarget } from '../../src/editor/model/components';

function createRecord(column: number, layer: number, overrides: Partial<FetchContainerRecord> = {}): FetchContainerRecord {
  return {
    containerCode: `C_${column}_${layer}`,
    containerType: 'box',
    isEmpty: false,
    locType: '',
    row: '1',
    column,
    layer,
    tier: 0,
    stackingRow: '1',
    stackingColumn: column,
    stackingLayer: layer,
    ...overrides,
  };
}

const locatorEntry = { entityId: 'loc1' } as unknown as LocatorRuntimeEntry;
const locatorComponent = { rowNumber: 1, assetId: 'L1' } as unknown as LocatorComponent;

function findBatchMeshes(scene: Scene): Mesh[] {
  return scene.meshes.filter((mesh): mesh is Mesh => mesh instanceof Mesh && mesh.name.startsWith('fetch_batch_loc1_'));
}

test('内置立方体目标：批次几何底部中心锚定原点，实例矩阵即格口矩阵', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    const cellMatrix = Matrix.Translation(10, 2, 5);
    await runtime.applyRecords(
      [createRecord(3, 2)],
      locatorEntry,
      locatorComponent,
      null,
      () => cellMatrix,
      () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 1);
    const batchMesh = batchMeshes[0];
    const { minimum, maximum } = batchMesh.geometry!.extend;
    assert.ok(Math.abs(minimum.y) < 1e-6, `批次几何 y 最低必须为 0（底部贴原点），实际 ${minimum.y}`);
    assert.ok(Math.abs(maximum.y - 1) < 1e-6, `批次几何 y 最高必须为 1，实际 ${maximum.y}`);
    assert.ok(Math.abs((minimum.x + maximum.x) / 2) < 1e-6, '批次几何 x 必须居中于原点');
    assert.equal(batchMesh.thinInstanceCount, 1);
    const translation = batchMesh.thinInstanceGetWorldMatrices()[0].getTranslation();
    assert.ok(Vector3.Distance(translation, new Vector3(10, 2, 5)) < 1e-6,
      `实例平移必须即格口底面中心 (10,2,5)，实际 (${translation})`);
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('isEmpty 不影响渲染：业务标志不控制数字孪生，空货位记录同样渲染', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1), createRecord(2, 1, { isEmpty: true }), createRecord(3, 1, { isEmpty: true })],
      locatorEntry,
      locatorComponent,
      null,
      () => Matrix.Identity(),
      () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 1);
    assert.equal(batchMeshes[0].thinInstanceCount, 3, 'isEmpty 是业务标志：3 条记录全部渲染');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('isEmpty 拆分显示：空货位命中规则覆盖模型，非空货位回退共享模板', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const emptySlotTarget: ModelGeneratorTarget = {
      kind: 'mesh', meshKind: 'sphere', displayName: '空货位', materialColor: '#8ab4f8',
    };
    const generatorComponent: ModelGeneratorComponent = {
      defaultTarget: { kind: 'mesh', meshKind: 'cube', displayName: '货物', materialColor: '#8ab4f8' },
      rules: [{ id: 'rule_empty', attributeName: 'isEmpty', attributeValue: 'true', target: emptySlotTarget }],
    };

    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1, { isEmpty: true }), createRecord(2, 1, { isEmpty: false })],
      locatorEntry,
      locatorComponent,
      generatorComponent,
      (_locator, column) => Matrix.Translation(column * 10, 0, 0),
      () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 2, '空/非空货位各渲染一个批次');
    const sphereBatch = batchMeshes.find((mesh) => mesh.getTotalVertices() > 24);
    const cubeBatch = batchMeshes.find((mesh) => mesh.getTotalVertices() === 24);
    assert.ok(sphereBatch && cubeBatch, '空货位必须是球体批次，非空货位必须是立方体批次');
    const sphereX = sphereBatch.thinInstanceGetWorldMatrices()[0].getTranslation().x;
    const cubeX = cubeBatch.thinInstanceGetWorldMatrices()[0].getTranslation().x;
    assert.ok(Math.abs(sphereX - 10) < 1e-6, `空货位实例必须落在 1 号格口，实际 x=${sphereX}`);
    assert.ok(Math.abs(cubeX - 20) < 1e-6, `非空货位实例必须落在 2 号格口，实际 x=${cubeX}`);
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('字符串或缺失 isEmpty 归一后按非空渲染：字符串 "false" 不再被误丢弃', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [
        createRecord(1, 1, { isEmpty: 'false' as unknown as boolean }),
        createRecord(2, 1, { isEmpty: 'true' as unknown as boolean }),
        createRecord(3, 1, { isEmpty: undefined as unknown as boolean }),
      ],
      locatorEntry,
      locatorComponent,
      null,
      () => Matrix.Identity(),
      () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 1, '无生成器时记录回退内置立方体单批');
    assert.equal(batchMeshes[0].thinInstanceCount, 3,
      'isEmpty 是业务标志不影响渲染：字符串 "false"/"true" 与缺失 isEmpty 全部渲染');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('留存格口持久抑制：普通同步与 clearSuppressedCells 都不渲染，释放后恢复', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    const apply = () => runtime.applyRecords(
      [createRecord(1, 1)],
      locatorEntry,
      locatorComponent,
      null,
      () => Matrix.Identity(),
      () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );

    await apply();
    assert.equal(findBatchMeshes(scene).length, 1, '前置：未抑制时正常渲染');

    runtime.retainCell(1, 1);
    await apply();
    assert.equal(findBatchMeshes(scene).length, 0, '留存格口不得被 fetch 渲染');

    runtime.clearSuppressedCells();
    await apply();
    assert.equal(findBatchMeshes(scene).length, 0, '单排同步解除瞬态抑制时不得解除留存抑制');

    runtime.releaseRetainedCell(1, 1);
    await apply();
    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 1, '释放后渲染权交还 fetch');
    assert.equal(batchMeshes[0].thinInstanceCount, 1);
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('多材质模型目标：逐 mesh 建批不合并顶点，各自材质保留', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const materialA = new StandardMaterial('matA', scene);
    materialA.diffuseColor = new Color3(1, 0, 0);
    const materialB = new StandardMaterial('matB', scene);
    materialB.diffuseColor = new Color3(0, 0, 1);
    const boxA = MeshBuilder.CreateBox('boxA', { size: 1 }, scene);
    boxA.position = new Vector3(5, 0.25, 0);
    boxA.material = materialA;
    const boxB = MeshBuilder.CreateBox('boxB', { size: 1 }, scene);
    boxB.position = new Vector3(-2, 1.5, 3);
    boxB.material = materialB;

    const modelTarget: ModelGeneratorTarget = {
      kind: 'model',
      assetId: 'asset1',
      displayName: 'M',
      modelAsset: { sourcePath: 'p', sourceUrl: 'u', assetRevision: null },
    } as unknown as ModelGeneratorTarget;
    const generatorComponent: ModelGeneratorComponent = { defaultTarget: modelTarget, rules: [] };

    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1)],
      locatorEntry,
      locatorComponent,
      generatorComponent,
      () => Matrix.Identity(),
      () => Promise.resolve({
        meshes: [boxA, boxB],
        dispose: () => { boxA.dispose(); boxB.dispose(); },
      }),
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 2, '每个模板 mesh 一个批次 mesh，不合并');
    const materials = batchMeshes.map((mesh) => mesh.material as StandardMaterial | null);
    assert.ok(materials[0] && materials[1], '每个批次 mesh 必须带材质');
    assert.notEqual(materials[0], materials[1], '两个批次材质不得共享');
    assert.ok(!materials.includes(materialA) && !materials.includes(materialB), '批次材质必须是克隆体');
    const colors = materials.map((material) => material!.diffuseColor.toHexString()).sort();
    assert.deepEqual(colors, ['#0000FF', '#FF0000'], '各 mesh 材质颜色必须各自保留');

    const xCenters = batchMeshes
      .map((mesh) => (mesh.geometry!.extend.minimum.x + mesh.geometry!.extend.maximum.x) / 2)
      .sort((a, b) => a - b);
    assert.ok(Math.abs(xCenters[0] - (-2)) < 1e-6, `boxB 顶点世界偏移必须保留（x 中心 -2），实际 ${xCenters[0]}`);
    assert.ok(Math.abs(xCenters[1] - 5) < 1e-6, `boxA 顶点世界偏移必须保留（x 中心 5），实际 ${xCenters[1]}`);
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('GLB 镜像模板：批次 mesh 继承源 sideOrientation（CW），索引绕向已随镜像烘焙翻转', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    // 模拟 glTF loader 产物：__root__ 带 z=-1 镜像，mesh.sideOrientation 被设为 CW
    const glbRoot = new TransformNode('__root__', scene);
    glbRoot.scaling = new Vector3(1, 1, -1);
    const box = MeshBuilder.CreateBox('cargo', { size: 1 }, scene);
    box.parent = glbRoot;
    box.sideOrientation = Material.ClockWiseSideOrientation;
    box.material = new StandardMaterial('cargoMat', scene);
    const sourceIndices = [...box.geometry!.getIndices()!];

    const modelTarget: ModelGeneratorTarget = {
      kind: 'model',
      assetId: 'asset1',
      displayName: 'M',
      modelAsset: { sourcePath: 'p', sourceUrl: 'u', assetRevision: null },
    } as unknown as ModelGeneratorTarget;
    const generatorComponent: ModelGeneratorComponent = { defaultTarget: modelTarget, rules: [] };

    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1)],
      locatorEntry,
      locatorComponent,
      generatorComponent,
      () => Matrix.Identity(),
      () => Promise.resolve({
        meshes: [box],
        dispose: () => { box.dispose(); glbRoot.dispose(); },
      }),
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 1);
    // 烘焙时 VertexData.transform 对负行列式翻转索引绕向，批次 mesh 复制源 sideOrientation 与之抵消；
    // 缺了 sideOrientation 拷贝时镜像模板渲染内外面颠倒（GLB 货格阵列曾踩中）
    assert.equal(batchMeshes[0].sideOrientation, Material.ClockWiseSideOrientation);
    const batchIndices = [...batchMeshes[0].geometry!.getIndices()!];
    assert.equal(batchIndices.length, sourceIndices.length);
    for (let i = 0; i < sourceIndices.length; i += 3) {
      assert.equal(batchIndices[i], sourceIndices[i]);
      assert.equal(batchIndices[i + 1], sourceIndices[i + 2], `三角形 ${i / 3} 绕向必须翻转`);
      assert.equal(batchIndices[i + 2], sourceIndices[i + 1], `三角形 ${i / 3} 绕向必须翻转`);
    }
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

/** 等一拍宏任务：suppressCell 触发的重放是 fire-and-forget，避免与后续断言竞争。 */
const flushReplay = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const rejectTemplateLoad = () => Promise.reject(new Error('内置几何体目标不应走模型模板加载'));

test('服务端确认该格已空后解除抑制：该格后续入库重新可见', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(3, 2)], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
    );

    runtime.suppressCell(3, 2);
    await flushReplay();
    assert.equal(findBatchMeshes(scene).length, 0, '设备接管该格口期间不渲染 fetch 货物');

    // 服务端确认该格已空（本排无该格记录）→ 视为交接完成，解除抑制
    await runtime.applyRecords(
      [], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
      { releaseAbsentSuppressedCells: true },
    );
    await runtime.applyRecords(
      [createRecord(3, 2)], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
      { releaseAbsentSuppressedCells: true },
    );

    const batchMeshes = findBatchMeshes(scene);
    assert.equal(batchMeshes.length, 1);
    assert.equal(batchMeshes[0].thinInstanceCount, 1, '解除抑制后该格新入库货物必须重新渲染');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('该排仍有待清算保留货箱时，服务端空数据不解除抑制', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(3, 2)], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
    );

    runtime.suppressCell(3, 2);
    await flushReplay();

    // 放货完成瞬间：本排存在保留货箱、单排同步未回，服务端此刻的空数据不可信
    await runtime.applyRecords(
      [], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
      { releaseAbsentSuppressedCells: false },
    );
    await runtime.applyRecords(
      [createRecord(3, 2)], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
      { releaseAbsentSuppressedCells: false },
    );

    assert.equal(findBatchMeshes(scene).length, 0, '待清算期间解除抑制会与保留货箱双显');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('抑制时的重放沿用旧数据，不会按“本排无记录”误解除抑制', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    // 旧数据：本排没有任何记录
    await runtime.applyRecords(
      [], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
    );

    runtime.suppressCell(3, 2);
    await flushReplay();

    // 若重放错误地按“无记录即解除”判定，此处会渲染出接手期间的货物
    await runtime.applyRecords(
      [createRecord(3, 2)], locatorEntry, locatorComponent, null, () => Matrix.Identity(), rejectTemplateLoad,
      { releaseAbsentSuppressedCells: true },
    );

    assert.equal(findBatchMeshes(scene).length, 0, '重放不得解除抑制');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('全部 isEmpty 的记录走正常逻辑：业务标志不影响渲染，也不触发无记录跳过', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1), createRecord(2, 1)], locatorEntry, locatorComponent, null,
      () => Matrix.Identity(), () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );
    assert.equal(findBatchMeshes(scene)[0].thinInstanceCount, 2, '初始渲染 2 箱');

    // 本排全部 isEmpty：不触发跳过，也不抑制渲染——isEmpty 只是业务标志，2 箱照常显示
    await runtime.applyRecords(
      [createRecord(1, 1, { isEmpty: true }), createRecord(2, 1, { isEmpty: true })],
      locatorEntry, locatorComponent, null,
      () => Matrix.Identity(), () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );
    assert.equal(findBatchMeshes(scene)[0].thinInstanceCount, 2, '全 isEmpty 也正常渲染，不跳过不清空');

    // 混合记录正常重建
    await runtime.applyRecords(
      [createRecord(1, 1, { isEmpty: true }), createRecord(2, 1)],
      locatorEntry, locatorComponent, null,
      () => Matrix.Identity(), () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );
    assert.equal(findBatchMeshes(scene)[0].thinInstanceCount, 2, '混合记录正常渲染全部记录');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
test('全空排忽略渲染结果：本排无记录也不强制清空既有货物', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1)], locatorEntry, locatorComponent, null,
      () => Matrix.Identity(), () => Promise.reject(new Error('内置几何体目标不应走模型模板加载')),
    );
    assert.equal(findBatchMeshes(scene)[0].thinInstanceCount, 1);

    await runtime.applyRecords(
      [], locatorEntry, locatorComponent, null,
      () => Matrix.Identity(), () => Promise.reject(new Error('不应重建批次')),
    );
    const batches = findBatchMeshes(scene);
    assert.equal(batches.length, 1, '本排无记录时保留既有批次');
    assert.equal(batches[0].thinInstanceCount, 1, '本排无记录时保留既有实例');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test('POST 库存请求保持 JSON rows 请求体和 API Key 请求头', () => {
  const controller = new AbortController();
  const request = createFetchInventoryRequest({
    url: 'https://example.test/inventory',
    apiKey: 'secret',
    method: 'POST',
    syncIntervalSeconds: 60,
  }, ['2'], controller.signal);

  assert.equal(request.url, 'https://example.test/inventory');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.body, JSON.stringify({ rows: ['2'] }));
  assert.deepEqual(request.init.headers, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-API-Key': 'secret',
  });
  assert.equal(request.init.signal, controller.signal);
});

test('GET 单排库存请求使用 rows 查询参数并保留已有查询条件', () => {
  const request = createFetchInventoryRequest({
    url: 'https://example.test/inventory?source=wms&rows=99#result',
    apiKey: 'secret',
    method: 'GET',
    syncIntervalSeconds: 60,
  }, ['2', '3'], new AbortController().signal);
  const url = new URL(request.url);

  assert.equal(url.searchParams.get('source'), 'wms');
  assert.deepEqual(url.searchParams.getAll('rows'), ['2', '3']);
  assert.equal(url.hash, '#result');
  assert.equal(request.init.method, 'GET');
  assert.equal(request.init.body, undefined);
  assert.deepEqual(request.init.headers, { 'X-API-Key': 'secret' });
});

test('GET 全量库存请求不传 rows，空 API Key 不发送鉴权头', () => {
  const request = createFetchInventoryRequest({
    url: 'https://example.test/inventory',
    apiKey: '',
    method: 'GET',
    syncIntervalSeconds: 60,
  }, [], new AbortController().signal);
  const url = new URL(request.url);

  assert.equal(url.searchParams.has('rows'), false);
  assert.deepEqual(request.init.headers, {});
  assert.equal(request.init.body, undefined);
});

test('GET 与 POST 库存请求均支持同源相对路径并拒绝协议相对地址', () => {
  const getWithBase = createFetchInventoryRequest({
    url: '/api/v1/dataflow/open/inventory/parent?storageKey=all',
    apiKey: '',
    method: 'GET',
    syncIntervalSeconds: 60,
  }, ['2', '3'], new AbortController().signal, 'https://10.0.0.5:8443/digital-twin/1001/index.html');
  assert.equal(
    getWithBase.url,
    'https://10.0.0.5:8443/api/v1/dataflow/open/inventory/parent?storageKey=all&rows=2&rows=3',
  );
  assert.equal(getWithBase.init.method, 'GET');

  const getWithoutBase = createFetchInventoryRequest({
    url: '/api/v1/dataflow/open/inventory/parent?storageKey=all',
    apiKey: '',
    method: 'GET',
    syncIntervalSeconds: 60,
  }, ['2'], new AbortController().signal);
  assert.equal(
    getWithoutBase.url,
    '/api/v1/dataflow/open/inventory/parent?storageKey=all&rows=2',
  );

  const postWithBase = createFetchInventoryRequest({
    url: '/api/v1/inventory',
    apiKey: '',
    method: 'POST',
    syncIntervalSeconds: 60,
  }, ['2'], new AbortController().signal, 'http://192.168.1.20:8000/digital-twin/1001/index.html');
  assert.equal(postWithBase.url, 'http://192.168.1.20:8000/api/v1/inventory');
  assert.equal(postWithBase.init.method, 'POST');
  assert.equal(postWithBase.init.body, JSON.stringify({ rows: ['2'] }));

  for (const unsafeUrl of ['//evil.com/inventory', '/\\evil.com/inventory']) {
    for (const method of ['GET', 'POST'] as const) {
      assert.throws(
        () => createFetchInventoryRequest({
          url: unsafeUrl,
          apiKey: '',
          method,
          syncIntervalSeconds: 60,
        }, [], new AbortController().signal, 'https://10.0.0.5:8443/digital-twin/1001/'),
        /协议相对|反斜杠|同源/,
        `${method} ${unsafeUrl}`,
      );
    }
  }
});

test('新库存 GET 接口直接读取 data.result，并忽略批次元数据', () => {
  const first = createRecord(35, 6, { row: '3', stackingRow: '3' });
  const second = createRecord(77, 5, { row: '5', stackingRow: '5' });

  assert.deepEqual(parseFetchInventoryResponse({
    success: true,
    code: 'OK',
    data: {
      storageKey: 'ep2',
      batchVersion: '1554',
      totalCount: 2,
      result: [first, second],
    },
  }), [first, second]);
  assert.deepEqual(parseFetchInventoryResponse({ data: { result: [] } }), []);
});

test('库存响应继续兼容旧 data.records 分组结构', () => {
  const first = createRecord(1, 1);
  const second = createRecord(2, 2);

  assert.deepEqual(parseFetchInventoryResponse({
    data: { records: [{ result: [first] }, { result: [second] }, {}] },
  }), [first, second]);
});

test('库存响应缺少受支持的结果数组时返回 null', () => {
  assert.equal(parseFetchInventoryResponse(null), null);
  assert.equal(parseFetchInventoryResponse({ data: null }), null);
  assert.equal(parseFetchInventoryResponse({ data: { result: null } }), null);
  assert.equal(parseFetchInventoryResponse({ data: { records: null } }), null);
});

test('applyRecords clearSuppressedCells=true 单次重建解除瞬态抑制且保留持久留存格口', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const runtime = new LocatorFetchRuntime(scene, 'loc1');
    await runtime.applyRecords(
      [createRecord(1, 1), createRecord(2, 1)],
      locatorEntry,
      locatorComponent,
      null,
      () => Matrix.Identity(),
      rejectTemplateLoad,
    );
    runtime.suppressCell(1, 1);
    runtime.retainCell(2, 1);
    await flushReplay();
    assert.equal(findBatchMeshes(scene).length, 0);

    const versionBefore = runtime.getBatchVersion();
    await runtime.applyRecords(
      [createRecord(1, 1), createRecord(2, 1)],
      locatorEntry,
      locatorComponent,
      null,
      () => Matrix.Identity(),
      rejectTemplateLoad,
      { clearSuppressedCells: true },
    );
    const batches = findBatchMeshes(scene);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].thinInstanceCount, 1, '瞬态抑制格口应恢复显示，持久留存格口仍应被排除');
    assert.equal(runtime.getBatchVersion(), versionBefore + 1, '应在单次 applyRecords 内完成清空与重建');
    runtime.dispose();
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
