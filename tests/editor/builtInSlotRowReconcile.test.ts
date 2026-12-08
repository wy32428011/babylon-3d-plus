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
  'src/editor/model/sceneDerivedIndex.ts',
  'src/editor/panels/inspectorPanelSelectors.ts',
  'src/editor/panels/projectPanelSelectors.ts',
  'src/editor/hierarchy/hierarchyStructureCache.ts',
  'src/editor/hierarchy/hierarchyRows.ts',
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
(globalThis as typeof globalThis & { window?: Record<string, unknown> }).window ??= {};
const loaded = await import(pathToFileURL(path.join(temporary, 'out/entry.mjs')).href);
const { useEditorStore } = loaded.module0 as typeof import('../../src/editor/store/editorStore');
const {
  applyLayerChangePlatformSideEffects,
  deleteEntitiesInScene,
  reconcileBuiltInSlotEntitiesInScene,
} = loaded.module2 as typeof import('../../src/editor/store/slices/sceneHierarchyOperations');
const {
  findBuiltInSlotEntities,
  findLayerChangePlatformEntity,
  resolveBuiltInSlotFirstCellCenterX,
} = loaded.module3 as typeof import('../../src/editor/model/builtInSlotBinding');
const {
  createEmptySceneDocument,
  createFolderEntity,
  createLocatorEntity,
  createModelEntity,
  createSkyboxEntity,
} = loaded.module1 as typeof import('../../src/editor/model/SceneDocument');
const {
  deleteEntityCommand,
  updateModelAssetCodeCommand,
} = loaded.module4 as typeof import('../../src/editor/commands/entityCommands');
const { getSceneDerivedEntityIndex } = loaded.module5 as typeof import('../../src/editor/model/sceneDerivedIndex');
const { createInspectorPanelSelector } = loaded.module6 as typeof import('../../src/editor/panels/inspectorPanelSelectors');
const {
  createProjectPanelSkyboxSelector,
  selectProjectPanelActiveEnvironmentVariantUrl,
  selectProjectPanelHasEnvironment,
  selectProjectPanelSceneId,
} = loaded.module7 as typeof import('../../src/editor/panels/projectPanelSelectors');
const {
  createHierarchyPanelStructureSelector,
  createHierarchyStructureCache,
} = loaded.module8 as typeof import('../../src/editor/hierarchy/hierarchyStructureCache');
const { buildHierarchyRows } = loaded.module9 as typeof import('../../src/editor/hierarchy/hierarchyRows');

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

test('SceneDocument WeakMap 派生索引同引用 O(1) 缓存命中、大场景等价及不可变更新自动失效', () => {
  const scene = createEmptySceneDocument('派生索引一致性');
  const folder = createFolderEntity('A区');
  const host = createModelEntity('C:/a/rack.glb', 'editor-asset://local/rack.glb', '货架A');
  host.parentId = folder.id;
  host.components.modelAsset!.assetCode = 'RACK-001';
  folder.childrenIds.push(host.id);
  const slotRow1 = createLocatorEntity();
  slotRow1.components.locator!.assetId = 'RACK-001';
  slotRow1.components.locator!.builtInBinding = { hostEntityId: host.id, rowIndex: 1, originOffset: { x: 0, y: 0, z: 0 } };
  const slotRow0 = createLocatorEntity();
  slotRow0.components.locator!.assetId = 'RACK-001';
  slotRow0.components.locator!.builtInBinding = { hostEntityId: host.id, rowIndex: 0, originOffset: { x: 0, y: 0, z: 0 } };
  const platform = createLocatorEntity();
  platform.components.locator!.builtInBinding = { hostEntityId: host.id, kind: 'layerChangePlatform', originOffset: { x: 0, y: 0, z: 0 } };
  for (const entity of [folder, host, slotRow1, slotRow0, platform]) {
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
  }
  for (let index = 0; index < 1500; index += 1) {
    const filler = createModelEntity('C:/a/box.glb', 'editor-asset://local/box.glb', `杂项-${index}`);
    filler.components.modelAsset!.assetCode = `BOX-${index}`;
    scene.entities[filler.id] = filler;
    scene.entityIds.push(filler.id);
  }

  const first = getSceneDerivedEntityIndex(scene);
  const second = getSceneDerivedEntityIndex(scene);
  assert.equal(first.childrenByParentId, second.childrenByParentId, '同不可变文档引用应直接复用缓存 Map');
  assert.equal(first.dependentsByHostId, second.dependentsByHostId);
  assert.equal(first.entitiesByAssetCode, second.entitiesByAssetCode);
  assert.deepEqual(findBuiltInSlotEntities(scene, host.id).map((item) => item.id), [slotRow0.id, slotRow1.id]);
  assert.equal(findLayerChangePlatformEntity(scene, host.id)?.id, platform.id);
  assert.equal(first.childrenByParentId.get(folder.id)?.map((item) => item.id).join(','), host.id);
  assert.equal(first.entitiesByAssetCode.get('RACK-001')?.length, 3);

  // deleteEntityCommand 删除文件夹时精准提升子实体并保留撤销一致性。
  const deleteFolderCmd = deleteEntityCommand(folder.id);
  const afterDelete = deleteFolderCmd.execute(scene);
  assert.equal(afterDelete.entities[folder.id], undefined);
  assert.equal(afterDelete.entities[host.id]?.parentId, null);
  assert.notEqual(getSceneDerivedEntityIndex(afterDelete).childrenByParentId, first.childrenByParentId);
  assert.equal(getSceneDerivedEntityIndex(afterDelete).childrenByParentId.get(folder.id), undefined);
  const afterUndo = deleteFolderCmd.undo(afterDelete);
  assert.equal(afterUndo.entities[host.id]?.parentId, folder.id);
  assert.deepEqual(afterUndo.entities[folder.id]?.childrenIds, [host.id]);

  // 防御性验证：原地向旧 scene 追加实体时，指纹守卫立即察觉并重建索引。
  const extra = createModelEntity('C:/a/extra.glb', 'editor-asset://local/extra.glb', '原地追加');
  extra.components.modelAsset!.assetCode = 'EXTRA-1';
  scene.entities[extra.id] = extra;
  scene.entityIds.push(extra.id);
  assert.equal(getSceneDerivedEntityIndex(scene).entitiesByAssetCode.get('EXTRA-1')?.[0]?.id, extra.id);
});

test('InspectorPanel 精细 selector 阻断相机/光照/非选中实体更新引发的无谓重渲染，并精准响应真实变更', () => {
  const scene = createEmptySceneDocument('精细订阅测试');
  const folder = createFolderEntity('父文件夹');
  const selected = createModelEntity('C:/a/selected.glb', 'editor-asset://local/selected.glb', '选中模型');
  selected.parentId = folder.id;
  folder.childrenIds.push(selected.id);
  const bystander = createModelEntity('C:/a/other.glb', 'editor-asset://local/other.glb', '无关模型');
  const skybox = createSkyboxEntity({
    enabled: true,
    packagePath: 'C:/a',
    sourcePath: 'C:/a/sky.hdr',
    sourceUrl: 'editor-asset://local/sky.hdr',
    format: 'hdr',
    resolution: 512,
    rotationY: 0,
    intensity: 1,
  });
  for (const entity of [folder, selected, bystander, skybox]) {
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
  }
  scene.selectedEntityId = selected.id;
  useEditorStore.setState({ scene, hierarchySelectionIds: [selected.id], selectedSpawnedDeviceId: null });

  const selector = createInspectorPanelSelector();
  const snap0 = selector(useEditorStore.getState());
  assert.equal(snap0.selectedEntity?.id, selected.id);
  assert.equal(snap0.skyboxEnvironmentIntensity, null);

  // 1) 修改全局光照强度、相机设置与非选中实体位置/名称 -> 快照引用完全不变（0 次无效重渲染）。
  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      sceneSettings: {
        ...state.scene.sceneSettings,
        lighting: { ...state.scene.sceneSettings.lighting, environmentIntensity: 2.5 },
      },
      entities: {
        ...state.scene.entities,
        [bystander.id]: { ...state.scene.entities[bystander.id], name: '无关模型-改名' },
      },
    },
  }));
  const snapAfterUnrelated = selector(useEditorStore.getState());
  assert.equal(snapAfterUnrelated, snap0, '光照与非选中实体变化不得触发普通模型 Inspector 重渲染');

  // 2) 锁定选中实体的祖先文件夹 -> 精准返回新快照。
  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      entities: {
        ...state.scene.entities,
        [folder.id]: { ...state.scene.entities[folder.id], locked: true },
      },
    },
  }));
  const snapAfterAncestorLock = selector(useEditorStore.getState());
  assert.notEqual(snapAfterAncestorLock, snap0);
  assert.equal(snapAfterAncestorLock.isSelectedEntityLocked, true);

  // 3) 切换选中到天空盒实体后，全局 environmentIntensity 变化才触发刷新。
  useEditorStore.setState((state) => ({
    scene: { ...state.scene, selectedEntityId: skybox.id },
    hierarchySelectionIds: [skybox.id],
  }));
  const snapSkybox0 = selector(useEditorStore.getState());
  assert.equal(snapSkybox0.skyboxEnvironmentIntensity, 2.5);
  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      sceneSettings: {
        ...state.scene.sceneSettings,
        lighting: { ...state.scene.sceneSettings.lighting, environmentIntensity: 1.2 },
      },
    },
  }));
  const snapSkybox1 = selector(useEditorStore.getState());
  assert.notEqual(snapSkybox1, snapSkybox0);
  assert.equal(snapSkybox1.skyboxEnvironmentIntensity, 1.2);

  // 4) 群组处于 blocked 态时，若继续增删其他子实体的锁定状态导致 lockedEntityIds 变化，必须产生新快照。
  const groupFolder = createFolderEntity('多子项群组');
  const childA = createModelEntity('C:/a/ca.glb', 'editor-asset://local/ca.glb', '子项A');
  const childB = createModelEntity('C:/a/cb.glb', 'editor-asset://local/cb.glb', '子项B');
  childA.parentId = groupFolder.id;
  childA.locked = true;
  childB.parentId = groupFolder.id;
  childB.locked = false;
  groupFolder.childrenIds.push(childA.id, childB.id);
  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      selectedEntityId: groupFolder.id,
      entityIds: [...state.scene.entityIds, groupFolder.id, childA.id, childB.id],
      entities: {
        ...state.scene.entities,
        [groupFolder.id]: groupFolder,
        [childA.id]: childA,
        [childB.id]: childB,
      },
    },
    hierarchySelectionIds: [groupFolder.id],
  }));
  const snapBlocked1 = selector(useEditorStore.getState());
  assert.equal(snapBlocked1.groupSelection.status, 'blocked');
  assert.deepEqual(snapBlocked1.groupSelection.lockedEntityIds, [childA.id]);

  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      entities: {
        ...state.scene.entities,
        [childB.id]: { ...state.scene.entities[childB.id], locked: true },
      },
    },
  }));
  const snapBlocked2 = selector(useEditorStore.getState());
  assert.notEqual(snapBlocked2, snapBlocked1, 'blocked 态下 lockedEntityIds 变化必须刷新快照');
  assert.equal(snapBlocked2.groupSelection.status, 'blocked');
  assert.deepEqual(snapBlocked2.groupSelection.lockedEntityIds, [childA.id, childB.id]);
});

test('ProjectPanel 精细 selector 浅比较记忆化天空盒，阻断无关实体/光照编辑触发重渲染', () => {
  const scene = createEmptySceneDocument('项目面板精细订阅');
  const model = createModelEntity('C:/a/rack.glb', 'editor-asset://local/rack.glb', '货架');
  const skybox = createSkyboxEntity({
    enabled: true,
    packagePath: 'C:/a',
    sourcePath: 'C:/a/sky.hdr',
    sourceUrl: 'editor-asset://local/sky.hdr',
    format: 'hdr',
    resolution: 512,
    rotationY: 0,
    intensity: 1,
  });
  for (const entity of [model, skybox]) {
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
  }
  useEditorStore.setState({ scene });

  const selectSkybox = createProjectPanelSkyboxSelector();
  const skybox0 = selectSkybox(useEditorStore.getState());
  assert.ok(skybox0);
  assert.equal(selectProjectPanelSceneId(useEditorStore.getState()), scene.id);
  assert.equal(selectProjectPanelHasEnvironment(useEditorStore.getState()), false);
  assert.equal(selectProjectPanelActiveEnvironmentVariantUrl(useEditorStore.getState()), null);

  // 移动模型与调节场景灯光生成新 SceneDocument 引用，但天空盒配置未变 -> 返回上次恒等引用。
  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      sceneSettings: {
        ...state.scene.sceneSettings,
        lighting: { ...state.scene.sceneSettings.lighting, environmentIntensity: 1.8 },
      },
      entities: {
        ...state.scene.entities,
        [model.id]: {
          ...state.scene.entities[model.id],
          components: {
            ...state.scene.entities[model.id].components,
            transform: {
              ...state.scene.entities[model.id].components.transform,
              position: { x: 12, y: 0, z: -4 },
            },
          },
        },
      },
    },
  }));
  const skybox1 = selectSkybox(useEditorStore.getState());
  assert.equal(skybox1, skybox0, '无关模型变换/光照变化不得改变天空盒快照引用');

  // 实际变更天空盒分辨率时应返回新引用。
  useEditorStore.setState((state) => ({
    scene: {
      ...state.scene,
      entities: {
        ...state.scene.entities,
        [skybox.id]: {
          ...state.scene.entities[skybox.id],
          components: {
            ...state.scene.entities[skybox.id].components,
            skybox: { ...state.scene.entities[skybox.id].components.skybox!, resolution: 1024 },
          },
        },
      },
    },
  }));
  const skybox2 = selectSkybox(useEditorStore.getState());
  assert.notEqual(skybox2, skybox0);
  assert.equal(skybox2?.resolution, 1024);
});

test('HierarchyPanel 层级结构指纹缓存在仅变换/参数变更时复用拓扑与面板切片，结构变化立即失效且与全量构建等价', () => {
  const scene = createEmptySceneDocument('层级结构缓存');
  const folder = createFolderEntity('一楼库区');
  const itemA = createModelEntity('C:/a/a.glb', 'editor-asset://local/a.glb', '堆垛机A');
  const itemB = createModelEntity('C:/a/b.glb', 'editor-asset://local/b.glb', '输送线B');
  itemA.parentId = folder.id;
  itemB.parentId = folder.id;
  folder.childrenIds.push(itemA.id, itemB.id);
  for (const entity of [folder, itemA, itemB]) {
    scene.entities[entity.id] = entity;
    scene.entityIds.push(entity.id);
  }
  for (let index = 0; index < 400; index += 1) {
    const extra = createModelEntity('C:/a/e.glb', 'editor-asset://local/e.glb', `货位-${index}`);
    scene.entities[extra.id] = extra;
    scene.entityIds.push(extra.id);
  }
  useEditorStore.setState({ scene });

  const structureSelector = createHierarchyPanelStructureSelector();
  const cache = createHierarchyStructureCache();
  const collapsed = new Set<string>();

  const slice0 = structureSelector(useEditorStore.getState());
  const rows0 = cache.getRows(slice0.entityIds, slice0.entities, '', collapsed);
  assert.equal(rows0.reusedTopology, false);
  assert.deepEqual(
    rows0.rows.map((row) => [row.entity.id, row.depth]),
    buildHierarchyRows(slice0.entityIds, slice0.entities, '', collapsed).map((row) => [row.entity.id, row.depth]),
  );

  // 1) 高频修改实体 transform（层级展示字段未变）-> selector 返回恒等切片、cache 直接复用拓扑与 folderIds。
  const movedEntities = {
    ...scene.entities,
    [itemA.id]: {
      ...scene.entities[itemA.id],
      components: {
        ...scene.entities[itemA.id].components,
        transform: {
          ...scene.entities[itemA.id].components.transform,
          position: { x: 9.5, y: 1.2, z: -3.4 },
        },
      },
    },
  };
  useEditorStore.setState((state) => ({ scene: { ...state.scene, entities: movedEntities } }));
  const sliceAfterTransform = structureSelector(useEditorStore.getState());
  assert.equal(sliceAfterTransform, slice0, '仅变换更新不应触发 HierarchyPanel 结构切片变化');
  const rowsAfterTransform = cache.getRows(scene.entityIds, movedEntities, '', collapsed);
  assert.equal(rowsAfterTransform.reusedTopology, true);
  assert.equal(rowsAfterTransform.folderIds, rows0.folderIds);
  assert.equal(rowsAfterTransform.topology, rows0.topology);

  // 2) 改名/显隐/锁定变化 -> 立即失效重算，且搜索投影与无缓存 buildHierarchyRows 完全一致。
  const renamedEntities = {
    ...movedEntities,
    [itemA.id]: { ...movedEntities[itemA.id], name: '堆垛机A-已改名', locked: true },
  };
  useEditorStore.setState((state) => ({ scene: { ...state.scene, entities: renamedEntities } }));
  const sliceAfterRename = structureSelector(useEditorStore.getState());
  assert.notEqual(sliceAfterRename, slice0);
  const rowsAfterRename = cache.getRows(scene.entityIds, renamedEntities, '已改名', collapsed);
  assert.equal(rowsAfterRename.reusedTopology, false);
  assert.deepEqual(
    rowsAfterRename.rows.map((row) => [row.entity.id, row.depth, row.entity.name]),
    buildHierarchyRows(scene.entityIds, renamedEntities, '已改名', collapsed).map((row) => [row.entity.id, row.depth, row.entity.name]),
  );
});
