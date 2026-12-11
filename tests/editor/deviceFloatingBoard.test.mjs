import assert from 'node:assert/strict';
import test from 'node:test';
import { createP4SsrTestModules } from '../helpers/p4SsrTestModules.mjs';

test('设备跟随立标创建、编辑校验、撤销重做与持久化', async (t) => {
  const server = await createP4SsrTestModules([
    '/src/editor/model/deviceFloatingBoard.ts',
    '/src/editor/model/deviceFloatingBoardMatching.ts',
    '/src/editor/model/SceneDocument.ts',
    '/src/editor/project/SceneSerializer.ts',
    '/src/editor/store/editorStore.ts',
  ]);
  t.after(() => server.close());
  const previousWindow = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  t.after(() => { globalThis.window = previousWindow; });

  const {
    DEVICE_FLOATING_BOARD_MAX_ROWS,
    createDefaultDeviceFloatingBoard,
    createDeviceFloatingBoardRow,
    normalizeDeviceFloatingBoard,
  } = await server.ssrLoadModule('/src/editor/model/deviceFloatingBoard.ts');
  const {
    matchesDeviceFloatingBoardDeviceType,
    matchesDeviceFloatingBoardTarget,
    readDeviceFloatingBoardField,
  } = await server.ssrLoadModule('/src/editor/model/deviceFloatingBoardMatching.ts');
  const { createEmptySceneDocument } = await server.ssrLoadModule('/src/editor/model/SceneDocument.ts');
  const { serializeScene, deserializeScene } = await server.ssrLoadModule('/src/editor/project/SceneSerializer.ts');
  const { useEditorStore: store } = await server.ssrLoadModule('/src/editor/store/editorStore.ts');

  const agvModelTarget = {
    kind: 'model',
    assetId: 'asset-agv-1',
    displayName: '潜伏式AGV',
    modelAsset: {
      sourcePath: 'C:/models/agv/agv.glb',
      sourceUrl: 'editor-asset://local/agv/agv.glb',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      deviceType: 'agv',
    },
  };

  await t.test('默认配置（透明背景 + 空模型槽）、严格规范化与模型/字段辅助函数行为正确', () => {
    const defaults = createDefaultDeviceFloatingBoard();
    assert.equal(defaults.targetModel, null);
    assert.equal(defaults.deviceType, '');
    assert.equal(defaults.backgroundColor, 'transparent');
    assert.equal(defaults.displayMode, 'hybrid');
    assert.equal(defaults.idParamKind, 'both');
    assert.equal(defaults.batchMode, 'batch');
    assert.equal(defaults.pollIntervalMs, 3000);
    assert.equal(defaults.rows.length, 3);

    // 拖入模型库普通设备时自动派生 deviceType，且支持实色与透明背景切换
    const normalizedFromModel = normalizeDeviceFloatingBoard({
      targetModel: agvModelTarget,
      backgroundColor: 'transparent',
    });
    assert.equal(normalizedFromModel.targetModel?.displayName, '潜伏式AGV');
    assert.equal(normalizedFromModel.deviceType, 'agv');
    assert.equal(normalizedFromModel.backgroundColor, 'transparent');

    // 模型匹配既支持同模型资产（哪怕场景模型未标 deviceType），也支持协议类型匹配
    assert.equal(
      matchesDeviceFloatingBoardTarget(normalizedFromModel, {
        deviceType: '',
        modelAsset: agvModelTarget.modelAsset,
      }),
      true,
    );
    assert.equal(
      matchesDeviceFloatingBoardTarget(normalizedFromModel, {
        deviceType: 'AGV',
        modelAsset: null,
      }),
      true,
    );
    assert.equal(
      matchesDeviceFloatingBoardTarget(normalizedFromModel, {
        deviceType: 'shuttle',
        modelAsset: { sourcePath: 'C:/models/shuttle.glb', sourceUrl: 'editor-asset://local/shuttle.glb' },
      }),
      false,
    );

    const normalized = normalizeDeviceFloatingBoard({
      deviceType: '  AGV_Forklift ',
      backgroundColor: '#071b2e',
      floatHeight: 1.25,
      dataSourceId: '1234567890123456789',
      namespace: ' warehouse_a ',
      screen: {
        projectId: '1001',
        screenId: '2002',
        name: 'AGV 详情卡',
        screenUrl: 'https://example.com/#/bigscreen-designer/published/2002',
      },
      extraIgnoredField: 'should-not-persist',
    });
    assert.equal(normalized.deviceType, 'agv_forklift');
    assert.equal(normalized.backgroundColor, '#071b2e');
    assert.equal(normalized.floatHeight, 1.25);
    assert.equal(normalized.dataSourceId, '1234567890123456789');
    assert.equal(normalized.namespace, 'warehouse_a');
    assert.equal(normalized.screen?.screenId, '2002');
    assert.equal('extraIgnoredField' in normalized, false);

    assert.equal(matchesDeviceFloatingBoardDeviceType('agv', 'AGV'), true);
    assert.equal(matchesDeviceFloatingBoardDeviceType('agv', 'shuttle'), false);
    assert.equal(matchesDeviceFloatingBoardDeviceType('', 'agv'), false);

    const fields = {
      battery: 88,
      'task.code': 'DIRECT-01',
      nested: { step: 'carrying', count: 2 },
    };
    assert.equal(readDeviceFloatingBoardField(fields, 'battery'), 88);
    assert.equal(readDeviceFloatingBoardField(fields, 'task.code'), 'DIRECT-01');
    assert.equal(readDeviceFloatingBoardField(fields, 'nested.step'), 'carrying');
    assert.equal(readDeviceFloatingBoardField(fields, '__proto__.polluted'), undefined);
  });

  await t.test('拒绝非法对象、非模型库目标、越界 LOD、非法数据源 ID、重复或超限指标行', () => {
    assert.throws(() => normalizeDeviceFloatingBoard(null), /普通对象/);
    assert.throws(() => normalizeDeviceFloatingBoard({ targetModel: { kind: 'mesh', meshKind: 'cube', displayName: '立方体', materialColor: '#ffffff' } }), /模型库/);
    assert.throws(() => normalizeDeviceFloatingBoard({ lodNearMeters: 50, lodFarMeters: 20 }), /远景简化距离/);
    assert.throws(() => normalizeDeviceFloatingBoard({ dataSourceId: 'abc' }), /正整数字符串/);
    assert.throws(() => normalizeDeviceFloatingBoard({ pollIntervalMs: 100 }), /轮询间隔/);
    assert.throws(() => normalizeDeviceFloatingBoard({ maxActiveIframes: 9 }), /最大同时活跃大屏数/);
    assert.throws(() => normalizeDeviceFloatingBoard({
      rows: [
        { id: 'dup', label: 'A', field: 'a', unit: '', format: 'text' },
        { id: 'dup', label: 'B', field: 'b', unit: '', format: 'text' },
      ],
    }), /重复/);
    assert.throws(() => normalizeDeviceFloatingBoard({
      rows: Array.from({ length: DEVICE_FLOATING_BOARD_MAX_ROWS + 1 }, () => createDeviceFloatingBoardRow()),
    }), /最多支持/);
    assert.throws(() => normalizeDeviceFloatingBoard({
      titleField: 'constructor.prototype',
    }), /非法路径段/);
  });

  await t.test('Store 创建、修改、撤销重做、剪贴板复制粘贴与旧场景兼容', () => {
    const legacy = createEmptySceneDocument('旧场景');
    const restoredLegacy = deserializeScene(serializeScene(legacy));
    assert.equal(
      Object.values(restoredLegacy.entities).some((entity) => Boolean(entity.components.deviceFloatingBoard)),
      false,
    );

    store.getState().newScene();
    assert.equal(typeof store.getState().createDeviceFloatingBoard, 'function');
    store.getState().createDeviceFloatingBoard({ x: 2, y: 0, z: -3 });
    const id = store.getState().scene.selectedEntityId;
    assert.ok(id);
    const created = store.getState().scene.entities[id];
    assert.equal(created.name, '设备跟随立标');
    assert.deepEqual(created.components.deviceFloatingBoard, createDefaultDeviceFloatingBoard());

    store.getState().updateDeviceFloatingBoard(id, {
      targetModel: agvModelTarget,
      backgroundColor: '#071b2e',
      dataMode: 'data-source',
      dataSourceId: '90071992547409931',
      pollIntervalMs: 4000,
      screen: {
        projectId: '101',
        screenId: '202',
        name: 'AGV看板',
        screenUrl: 'https://example.com/#/bigscreen-designer/published/202',
      },
    });
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.targetModel?.displayName, '潜伏式AGV');
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.deviceType, 'agv');
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.backgroundColor, '#071b2e');
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.dataSourceId, '90071992547409931');

    // 序列化往返保持所有字段与拖入模型引用、透明/实色背景及长数字字符串 ID 无损
    const roundTripped = deserializeScene(serializeScene(store.getState().scene));
    assert.deepEqual(
      roundTripped.entities[id].components.deviceFloatingBoard,
      store.getState().scene.entities[id].components.deviceFloatingBoard,
    );

    // 撤销与重做正常工作
    store.getState().undo();
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.targetModel, null);
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.backgroundColor, 'transparent');
    store.getState().redo();
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.targetModel?.displayName, '潜伏式AGV');
    assert.equal(store.getState().scene.entities[id].components.deviceFloatingBoard.screen?.screenId, '202');

    // 复制粘贴完整克隆组件
    store.getState().copySelectedEntities();
    store.getState().pasteEntityClipboard(null);
    const pastedId = store.getState().scene.selectedEntityId;
    assert.notEqual(pastedId, id);
    assert.deepEqual(
      store.getState().scene.entities[pastedId].components.deviceFloatingBoard,
      store.getState().scene.entities[id].components.deviceFloatingBoard,
    );
  });
});
