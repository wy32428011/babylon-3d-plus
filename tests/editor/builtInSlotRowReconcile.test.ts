import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { build } from 'vite';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 预编译同一模块图，避免 Vite SSR 按需传输在大型 Store 依赖图中超时。
const temporary = await mkdtemp(path.join(os.tmpdir(), 'builtin-slot-rows-ssr-'));
after(() => rm(temporary, { recursive: true, force: true }));
const entries = [
  'src/editor/store/editorStore.ts',
  'src/editor/model/SceneDocument.ts',
  'src/editor/store/slices/sceneHierarchyOperations.ts',
  'src/editor/model/builtInSlotBinding.ts',
  'src/editor/commands/entityCommands.ts',
];
const entryFile = path.join(temporary, 'input.ts');
await writeFile(entryFile, entries.map((entry, index) =>
  `export * as module${index} from ${JSON.stringify(path.resolve(entry).replace(/\\/g, '/'))};`).join('\n'));
await build({ configFile: false, logLevel: 'error', ssr: { noExternal: true },
  build: { ssr: entryFile, outDir: path.join(temporary, 'out'), minify: false,
    rollupOptions: { output: { entryFileNames: 'entry.mjs' } } } }).catch(async error => {
  await rm(temporary, { recursive: true, force: true });
  throw error;
});
(globalThis as any).window ??= {};
const loaded = await import(pathToFileURL(path.join(temporary, 'out/entry.mjs')).href);
const {
  applyLayerChangePlatformSideEffects,
  deleteEntitiesInScene,
  reconcileBuiltInSlotEntitiesInScene,
} = loaded.module2 as typeof import('../../src/editor/store/slices/sceneHierarchyOperations');
const {
  findLayerChangePlatformEntity,
  resolveBuiltInSlotFirstCellCenterX,
} = loaded.module3 as typeof import('../../src/editor/model/builtInSlotBinding');
const { createEmptySceneDocument, createFolderEntity, createLocatorEntity, createModelEntity } = loaded.module1 as typeof import('../../src/editor/model/SceneDocument');
const { updateModelAssetCodeCommand } = loaded.module4 as typeof import('../../src/editor/commands/entityCommands');

const CONFIG = {
  enabledParam: 'enableBuiltInSlots',
  rowCountParam: 'builtInSlotRows',
  singleSideParam: 'hideOppositeShelf',
  dimensionMapping: { columns: 'columnCount', layers: 'layerCount' },
  columnDirection: '-x' as const,
};

function fixture() {
  const scene = createEmptySceneDocument('内置货格多排对账');
  const folder = createFolderEntity('货架组');
  scene.entities[folder.id] = folder;
  scene.entityIds.push(folder.id);

  const host = createModelEntity('C:/rack/model.glb', 'editor-asset://local/rack.glb', '多穿货架');
  host.parentId = folder.id;
  folder.childrenIds.push(host.id);
  const modelAsset = host.components.modelAsset!;
  modelAsset.builtInSlotBindingConfig = CONFIG;
  modelAsset.assetCode = 'RACK-1';
  modelAsset.parameterValues = { enableBuiltInSlots: true, builtInSlotRows: '2', columnCount: 5, layerCount: 3 };
  scene.entities[host.id] = host;
  scene.entityIds.push(host.id);
  return { scene, host, folder };
}

function setParameters(scene: ReturnType<typeof fixture>['scene'], hostId: string, values: Record<string, unknown>) {
  const host = scene.entities[hostId];
  const modelAsset = host.components.modelAsset!;
  return {
    ...scene,
    entities: {
      ...scene.entities,
      [hostId]: { ...host, components: { ...host.components, modelAsset: { ...modelAsset, parameterValues: values } } },
    },
  };
}

function slotsOf(scene: ReturnType<typeof fixture>['scene'], hostId: string) {
  return Object.values(scene.entities)
    .filter((entity) => entity.components.locator?.builtInBinding?.hostEntityId === hostId)
    .sort((left, right) => (
      (left.components.locator?.builtInBinding?.rowIndex ?? 0) - (right.components.locator?.builtInBinding?.rowIndex ?? 0)
    ));
}

function run(scene: ReturnType<typeof fixture>['scene'], hostId: string) {
  return reconcileBuiltInSlotEntitiesInScene(scene, hostId, CONFIG);
}

test('启用 2 排时创建两排货格：排索引、排号、命名与层级顺序一致', () => {
  const { scene, host, folder } = fixture();
  const after = run(scene, host.id);

  const slots = slotsOf(after, host.id);
  assert.equal(slots.length, 2);
  assert.deepEqual(slots.map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0, 1]);
  assert.deepEqual(slots.map((slot) => slot.components.locator?.rowNumber), [1, 2]);
  assert.deepEqual(slots.map((slot) => slot.name), ['内置货格 第1排', '内置货格 第2排']);
  assert.deepEqual(slots.map((slot) => slot.components.locator?.assetId), ['RACK-1', 'RACK-1']);
  // 维度按声明从货架参数派生
  assert.deepEqual(slots.map((slot) => slot.components.locator?.columns), [5, 5]);
  assert.deepEqual(slots.map((slot) => slot.components.locator?.layers), [3, 3]);
  // 与宿主同级挂在文件夹下
  assert.deepEqual(slots.map((slot) => slot.parentId), [folder.id, folder.id]);
  assert.deepEqual(after.entities[folder.id].childrenIds, [host.id, ...slots.map((slot) => slot.id)]);
  // 场景顺序：紧跟宿主之后
  const hostIndex = after.entityIds.indexOf(host.id);
  assert.deepEqual(after.entityIds.slice(hostIndex, hostIndex + 3), [host.id, ...slots.map((slot) => slot.id)]);
});

test('2 排升到 4 排保留原有两排的身份，只补齐缺失排', () => {
  const { scene, host } = fixture();
  const twoRows = run(scene, host.id);
  const before = slotsOf(twoRows, host.id).map((slot) => slot.id);

  const fourRows = run(setParameters(twoRows, host.id, { enableBuiltInSlots: true, builtInSlotRows: '4' }), host.id);
  const slots = slotsOf(fourRows, host.id);
  assert.equal(slots.length, 4);
  assert.deepEqual(slots.map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0, 1, 2, 3]);
  assert.deepEqual(slots.map((slot) => slot.id).slice(0, 2), before, '原有排应保持实体 ID 不变');
  assert.deepEqual(slots.map((slot) => slot.components.locator?.rowNumber), [1, 2, 3, 4]);
});

test('4 排降回 2 排删除多余排并清理文件夹子项', () => {
  const { scene, host, folder } = fixture();
  const fourRows = run(setParameters(run(scene, host.id), host.id, {
    enableBuiltInSlots: true, builtInSlotRows: '4',
  }), host.id);
  const removedIds = slotsOf(fourRows, host.id).slice(2).map((slot) => slot.id);

  const twoRows = run(setParameters(fourRows, host.id, { enableBuiltInSlots: true, builtInSlotRows: '2' }), host.id);
  const slots = slotsOf(twoRows, host.id);
  assert.deepEqual(slots.map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0, 1]);
  for (const removedId of removedIds) {
    assert.equal(twoRows.entities[removedId], undefined);
    assert.equal(twoRows.entityIds.includes(removedId), false);
  }
  assert.deepEqual(twoRows.entities[folder.id].childrenIds, [host.id, ...slots.map((slot) => slot.id)]);
});

test('关闭开关删除全部货格，重复对账幂等', () => {
  const { scene, host, folder } = fixture();
  const enabled = run(scene, host.id);

  const disabled = run(setParameters(enabled, host.id, { enableBuiltInSlots: false, builtInSlotRows: '4' }), host.id);
  assert.deepEqual(slotsOf(disabled, host.id), []);
  assert.deepEqual(disabled.entities[folder.id].childrenIds, [host.id]);

  // 无增删改时返回同一 scene 引用，避免无谓的文档快照
  assert.equal(run(enabled, host.id), enabled);
  assert.equal(run(disabled, host.id), disabled);
});

test('隐藏对侧货架与启用内置货格按最终参数对账，操作顺序不影响单侧结果', () => {
  const { scene, host } = fixture();
  const hiddenFirst = run(setParameters(scene, host.id, {
    enableBuiltInSlots: false, builtInSlotRows: '4', hideOppositeShelf: true,
  }), host.id);
  assert.deepEqual(slotsOf(hiddenFirst, host.id), [], '先隐藏但未启用时不得创建货格');

  const singleSideFour = run(setParameters(hiddenFirst, host.id, {
    enableBuiltInSlots: true, builtInSlotRows: '4', hideOppositeShelf: true,
  }), host.id);
  const singleSideFourSlots = slotsOf(singleSideFour, host.id);
  assert.deepEqual(singleSideFourSlots.map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0, 1]);
  assert.deepEqual(singleSideFourSlots.map((slot) => slot.components.locator?.rowNumber), [1, 2]);

  const visibleFour = run(setParameters(singleSideFour, host.id, {
    enableBuiltInSlots: true, builtInSlotRows: '4', hideOppositeShelf: false,
  }), host.id);
  const visibleFourSlots = slotsOf(visibleFour, host.id);
  assert.deepEqual(visibleFourSlots.map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0, 1, 2, 3]);
  assert.deepEqual(visibleFourSlots.slice(0, 2).map((slot) => slot.id), singleSideFourSlots.map((slot) => slot.id),
    '恢复双侧时保留本侧实体身份，只补对侧排');

  const singleSideTwo = run(setParameters(visibleFour, host.id, {
    enableBuiltInSlots: true, builtInSlotRows: '2', hideOppositeShelf: true,
  }), host.id);
  assert.deepEqual(slotsOf(singleSideTwo, host.id).map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0]);

  const visibleTwo = run(setParameters(singleSideTwo, host.id, {
    enableBuiltInSlots: true, builtInSlotRows: '2', hideOppositeShelf: false,
  }), host.id);
  assert.deepEqual(slotsOf(visibleTwo, host.id).map((slot) => slot.components.locator?.builtInBinding?.rowIndex), [0, 1]);
});

test('未声明排数参数时保持单排行为', () => {
  const { scene, host } = fixture();
  const singleRowConfig = { enabledParam: 'enableBuiltInSlots', dimensionMapping: { columns: 'columnCount' } };
  const after = reconcileBuiltInSlotEntitiesInScene(
    setParameters(scene, host.id, { enableBuiltInSlots: true, builtInSlotRows: '4' }),
    host.id,
    singleRowConfig,
  );

  const slots = slotsOf(after, host.id);
  assert.equal(slots.length, 1);
  assert.equal(slots[0].components.locator?.builtInBinding?.rowIndex, 0);
  assert.equal(slots[0].components.locator?.rowNumber, 1);
});

test('列拆分首格居中按净货格长度退让，不包含架体厚度', () => {
  assert.equal(resolveBuiltInSlotFirstCellCenterX(10, 2, 1), 10);
  assert.ok(Math.abs(resolveBuiltInSlotFirstCellCenterX(10, 0.6, 4) - 9.1) < 1e-12);
  assert.ok(Math.abs(resolveBuiltInSlotFirstCellCenterX(10, 0.6, 4, '-x') - 10.9) < 1e-12);
});

test('修改宿主资产编号同时同步内置货格与换层站台，并随撤销一并回滚', () => {
  const { scene, host } = fixture();
  host.components.modelAsset!.layerChangePlatformBindingConfig = {
    enabledParam: 'enableLayerPlatform',
    dimensionMapping: { layers: 'layerCount' },
  };
  const withParams = setParameters(scene, host.id, {
    enableBuiltInSlots: true,
    builtInSlotRows: '2',
    enableLayerPlatform: true,
    columnCount: 5,
    layerCount: 3,
  });
  const prepared = applyLayerChangePlatformSideEffects(
    reconcileBuiltInSlotEntitiesInScene(withParams, host.id, CONFIG),
    host.id,
  );
  const platformBefore = findLayerChangePlatformEntity(prepared, host.id);
  assert.ok(platformBefore, '应创建换层站台实体');
  assert.equal(platformBefore.components.locator?.assetId, 'RACK-1');

  const cmd = updateModelAssetCodeCommand(host.id, 'RACK-1', 'RACK-99');
  const updated = cmd.execute(prepared);
  for (const slot of slotsOf(updated, host.id)) {
    assert.equal(slot.components.locator?.assetId, 'RACK-99');
  }
  assert.equal(findLayerChangePlatformEntity(updated, host.id)?.components.locator?.assetId, 'RACK-99');

  const undone = cmd.undo(updated);
  for (const slot of slotsOf(undone, host.id)) {
    assert.equal(slot.components.locator?.assetId, 'RACK-1');
  }
  assert.equal(findLayerChangePlatformEntity(undone, host.id)?.components.locator?.assetId, 'RACK-1');
});

test('deleteEntitiesInScene 传递删除倒序链式附属实体，并单遍提升多个被删阵列源的首个存活实例', () => {
  const scene = createEmptySceneDocument('级联删除与阵列源提升');
  const host = createModelEntity('C:/a/host.glb', 'editor-asset://local/host.glb', '宿主');
  const mid = createModelEntity('C:/a/mid.glb', 'editor-asset://local/mid.glb', '中层子设备');
  mid.components.devicePartBinding = { hostEntityId: host.id, role: 'part' };
  const leaf = createLocatorEntity();
  leaf.components.locator!.builtInBinding = { hostEntityId: mid.id, rowIndex: 0, originOffset: { x: 0, y: 0, z: 0 } };
  // 故意把 leaf 排在 mid 之前插入，验证传递闭包不受对象遍历顺序影响。
  for (const entity of [leaf, mid, host]) {
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
  }

  const src1 = createModelEntity('C:/a/s1.glb', 'editor-asset://local/s1.glb', '源1');
  const inst1a = createModelEntity('C:/a/s1.glb', 'editor-asset://local/s1.glb', '实例1A');
  const inst1b = createModelEntity('C:/a/s1.glb', 'editor-asset://local/s1.glb', '实例1B');
  inst1a.components.modelArrayInstance = { sourceEntityId: src1.id };
  inst1b.components.modelArrayInstance = { sourceEntityId: src1.id };
  const src2 = createModelEntity('C:/a/s2.glb', 'editor-asset://local/s2.glb', '源2');
  const inst2a = createModelEntity('C:/a/s2.glb', 'editor-asset://local/s2.glb', '实例2A');
  inst2a.components.modelArrayInstance = { sourceEntityId: src2.id };
  for (const entity of [src1, inst1a, inst1b, src2, inst2a]) {
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
  }

  const after = deleteEntitiesInScene(scene, [host.id, src1.id, src2.id]);
  assert.equal(after.entities[host.id], undefined);
  assert.equal(after.entities[mid.id], undefined);
  assert.equal(after.entities[leaf.id], undefined, '倒序传递附属实体必须随宿主一并删除');
  assert.equal(after.entities[inst1a.id]?.components.modelArrayInstance, undefined, '首个存活实例应提升为新源');
  assert.equal(after.entities[inst1b.id]?.components.modelArrayInstance?.sourceEntityId, inst1a.id);
  assert.equal(after.entities[inst2a.id]?.components.modelArrayInstance, undefined);
});
